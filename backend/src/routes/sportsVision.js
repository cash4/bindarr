// Sports card Vision-AI identification (Gemini) and custom card creation.
//
// POST /api/sports/identify — sends cropped front (and optional back) card
//   photos to Gemini Vision and returns structured sports-card metadata.
// POST /api/sports/cards    — saves a sports card into card_cache (with
//   captured front/back art in card-art/) and files the copy in collection.
// GET  /api/sports/status   — reports whether GEMINI_API_KEY is configured.
'use strict';

const crypto = require('crypto');
const fs = require('fs');
const path = require('path');
const express = require('express');
const db = require('../db');
const cardArt = require('../cardArt');
const { cardsightFetch: sharedCardsightFetch, getMonthlyUsage: getCardSightUsage } = require('../utils/cardsightRateLimit');
const { readQuantity } = require('../utils/requestBounds');
const { CONDITIONS, isValidPrinting, GRADERS } = require('./collection/shared');
const scanSessionLog = require('../utils/scanSessionLog');

const router = express.Router();

const DEFAULT_MODEL = 'gemini-3.8-flash';
const CARDSIGHT_DEFAULT_BASE = 'https://api.cardsight.ai';
const CARDSIGHT_SEGMENTS = {
  baseball: 'baseball',
  basketball: 'basketball',
  football: 'football',
  hockey: 'hockey',
  soccer: 'soccer',
};
const VALID_SPORTS = ['Baseball', 'Basketball', 'Football', 'Hockey', 'Soccer', 'Other'];
const DATA_URL_RE = /^data:(image\/(?:jpeg|jpg|png|webp));base64,([A-Za-z0-9+/=\s]+)$/i;

let fetchImpl = (...args) => fetch(...args);
router._setFetch = (fn) => { fetchImpl = fn || ((...args) => fetch(...args)); };

const cleanText = (v, max = 160) => String(v == null ? '' : v).trim().slice(0, max);

function parseDataUrl(dataUrl) {
  if (typeof dataUrl !== 'string') return null;
  const m = DATA_URL_RE.exec(dataUrl.trim());
  if (!m) return null;
  const mimeType = m[1].toLowerCase() === 'image/jpg' ? 'image/jpeg' : m[1].toLowerCase();
  const base64 = m[2].replace(/\s+/g, '');
  const buffer = Buffer.from(base64, 'base64');
  if (!buffer.length || buffer.length > cardArt.MAX_UPLOAD_BYTES) return null;
  return { mimeType, base64, buffer };
}

function slugify(text) {
  return String(text || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48) || 'custom';
}

function normalizeVisionCard(raw, hasBack = false) {
  const r = raw && typeof raw === 'object' ? raw : {};
  const sportRaw = cleanText(r.sport, 40);
  const sport = VALID_SPORTS.find(s => s.toLowerCase() === sportRaw.toLowerCase()) || 'Other';
  const year = cleanText(r.year, 10).replace(/[^0-9-]/g, '');
  const brand = cleanText(r.brand, 80);
  const setName = cleanText(r.set_name, 140) || [year, brand, sport !== 'Other' ? sport : ''].filter(Boolean).join(' ');
  const insertName = cleanText(r.insert_name, 80);
  const isInsert = Boolean(r.is_insert || insertName);
  let parallel = cleanText(r.parallel, 80) || 'Base';
  if (insertName && parallel.toLowerCase() === insertName.toLowerCase()) parallel = 'Base';
  const frontBackMatch = !hasBack || r.front_back_match !== false;
  const mismatchReason = frontBackMatch ? '' : cleanText(r.mismatch_reason, 200);
  const confidenceRaw = cleanText(r.confidence, 16).toLowerCase();
  const confidence = !frontBackMatch
    ? 'low'
    : (['high', 'medium', 'low'].includes(confidenceRaw) ? confidenceRaw : 'medium');
  return {
    sport,
    player: cleanText(r.player, 120),
    year,
    brand,
    set_name: setName,
    number: cleanText(r.number, 40).replace(/^#/, ''),
    team: cleanText(r.team, 80),
    parallel,
    insert_name: insertName,
    is_insert: isInsert,
    serial_number: cleanText(r.serial_number, 32),
    is_rookie: !!r.is_rookie,
    is_auto: !!r.is_auto,
    is_relic: !!r.is_relic,
    notes: cleanText(r.notes, 300),
    confidence,
    front_back_match: frontBackMatch,
    mismatch_reason: mismatchReason,
  };
}

function extractJsonObject(text) {
  const s = String(text || '').trim();
  if (!s) return null;
  const fenced = s.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidate = fenced ? fenced[1].trim() : s;
  try {
    return JSON.parse(candidate);
  } catch {
    const start = candidate.indexOf('{');
    const end = candidate.lastIndexOf('}');
    if (start >= 0 && end > start) {
      try { return JSON.parse(candidate.slice(start, end + 1)); } catch { return null; }
    }
    return null;
  }
}

const VISION_PROMPT = [
  'You are identifying a physical sports trading card from photo(s) (image 1 is the front; image 2, if provided, is the back).',
  'Read all visible text carefully: player name, copyright/release year, manufacturer/brand, set name, card number, team, parallel/refractor/insert name, serial numbering (e.g. 42/99), rookie card logo/text, autograph, or jersey/memorabilia patch.',
  'If two images are provided, verify that image 1 (front) and image 2 (back) belong to the SAME player and card. If they appear to be different players or different cards, set "front_back_match": false, explain briefly in "mismatch_reason", and set "confidence": "low".',
  'Return ONLY a single JSON object with these exact keys:',
  '{',
  '  "sport": "Baseball" | "Basketball" | "Football" | "Hockey" | "Soccer" | "Other",',
  '  "player": string,',
  '  "year": string (4-digit year if visible, else ""),',
  '  "brand": string (e.g. "Topps Chrome", "Panini Prizm", "Upper Deck"),',
  '  "set_name": string (e.g. "2024 Topps Chrome Baseball"),',
  '  "number": string (card number without leading #, e.g. "17" or "US175"),',
  '  "team": string,',
  '  "parallel": string ("Base" if standard finish, otherwise finish/color/numbered parallel like "Refractor" or "Gold /50" — do NOT put insert subset names here),',
  '  "insert_name": string (insert subset name like "Own the Game" or "Stars of MLB" if this is an insert, else ""),',
  '  "is_insert": boolean (true if this card is an insert subset rather than the base set),',
  '  "serial_number": string (e.g. "42/99" or ""),',
  '  "is_rookie": boolean,',
  '  "is_auto": boolean,',
  '  "is_relic": boolean,',
  '  "notes": string (short extra detail if helpful, else ""),',
  '  "confidence": "high" | "medium" | "low",',
  '  "front_back_match": boolean,',
  '  "mismatch_reason": string ("" when front_back_match is true)',
  '}',
].join('\n');

function normalizeCardsightConfidence(raw) {
  if (typeof raw === 'number' && Number.isFinite(raw)) {
    if (raw >= 0.85) return 'high';
    if (raw >= 0.55) return 'medium';
    return 'low';
  }
  const s = cleanText(raw, 16).toLowerCase();
  if (['high', 'medium', 'low'].includes(s)) return s;
  return 'low';
}

function normalizeCardsightDetection(det, requestedSport) {
  const card = det?.card && typeof det.card === 'object' ? det.card : {};
  const setObj = card.set && typeof card.set === 'object' ? card.set : {};
  const grading = (det?.grading && typeof det.grading === 'object') ? det.grading
    : (det?.slab && typeof det.slab === 'object' ? det.slab : null);
  const prices = det?.prices && typeof det.prices === 'object' ? det.prices : (card.prices && typeof card.prices === 'object' ? card.prices : null);

  const sportRaw = cleanText(card.segment || card.sport || requestedSport, 40);
  const sport = VALID_SPORTS.find(s => s.toLowerCase() === sportRaw.toLowerCase()) || 'Baseball';
  const year = cleanText(card.year ?? setObj.year ?? card.releaseYear, 10).replace(/[^0-9-]/g, '');
  const brand = cleanText(card.manufacturer || card.brand || setObj.manufacturer, 80);
  const releaseName = cleanText(card.releaseName || setObj.name, 120);
  const rawSetName = cleanText(card.setName, 120);
  const isInsertSubset = Boolean(
    rawSetName
    && !/^base(\s+set)?$/i.test(rawSetName)
    && !releaseName.toLowerCase().includes(rawSetName.toLowerCase())
  );
  const setParts = [];
  if (year && releaseName && !releaseName.includes(year)) setParts.push(year);
  if (releaseName) setParts.push(releaseName);
  if (isInsertSubset) {
    setParts.push(rawSetName);
  }
  const setName = setParts.join(' ').slice(0, 140) || [year, brand, sport !== 'Other' ? sport : ''].filter(Boolean).join(' ');

  const topParallel = Array.isArray(card.parallelSuggestions) && card.parallelSuggestions.length
    ? (card.parallelSuggestions.find(p => String(p?.confidence || '').toLowerCase() === 'high') || card.parallelSuggestions[0])
    : null;
  let parallel = cleanText(
    card.parallelName
      || (typeof card.parallel === 'string' ? card.parallel : card.parallel?.name)
      || (topParallel && String(topParallel.confidence || '').toLowerCase() === 'high' ? topParallel.name : ''),
    80
  ) || 'Base';
  const rarityText = cleanText(card.rarity || card.fields?.RARITY || '', 80);
  const attributes = Array.isArray(card.attributes) ? card.attributes.map(a => String(a).toLowerCase()) : [];
  const isInsert = Boolean(card.isInsert || isInsertSubset || attributes.includes('insert'));
  const insertName = isInsert ? cleanText(card.insertName || (isInsertSubset ? rawSetName : ''), 80) : '';
  if (insertName && parallel.toLowerCase() === insertName.toLowerCase()) parallel = 'Base';
  const isRookie = Boolean(card.isRookie || card.rookie || /rookie|\brc\b/i.test(rarityText) || attributes.some(a => a.includes('rookie') || a === 'rc'));
  const isAuto = Boolean(card.isAuto || card.autograph || /auto/i.test(rarityText) || /auto/i.test(parallel) || attributes.some(a => a.includes('auto')));
  const isRelic = Boolean(card.isRelic || card.memorabilia || /relic|patch|jersey|mem/i.test(rarityText) || attributes.some(a => /relic|patch|mem/.test(a)));

  const rawMarket = prices?.market ?? prices?.average ?? prices?.median ?? prices?.raw ?? null;
  const marketValue = rawMarket != null && Number.isFinite(Number(rawMarket)) && Number(rawMarket) >= 0 ? Number(rawMarket) : null;

  const companyName = typeof grading?.company === 'object' ? grading.company?.name : (grading?.company || grading?.grader || '');
  const slabCompanyRaw = cleanText(grading?.subBrand || companyName, 16).toUpperCase();
  const grader = GRADERS.includes(slabCompanyRaw) ? slabCompanyRaw : 'Raw';
  const rawGradeVal = typeof grading?.grade === 'object' ? grading.grade?.value : grading?.grade;
  const rawGrade = rawGradeVal != null && rawGradeVal !== '' ? Number(rawGradeVal) : NaN;
  const grade = grader !== 'Raw' && Number.isFinite(rawGrade) && rawGrade >= 1 && rawGrade <= 10 ? rawGrade : null;
  const certNumber = grader !== 'Raw' ? cleanText(grading?.certNumber || grading?.cert_number || '', 64) : '';

  const serialRaw = card.serialNumber || card.serial_number || (card.numberedTo ? `/${card.numberedTo}` : '');
  const stockImageUrl = cleanText(
    card.imageUrl || card.image_url || card.image || card.images?.front || det?.imageUrl || '',
    500
  );

  return {
    sport,
    player: cleanText(card.name || card.player || card.playerName, 120),
    year,
    brand,
    set_name: setName,
    number: cleanText(card.number || card.cardNumber, 40).replace(/^#/, ''),
    team: cleanText(card.team || card.teamName || card.fields?.TEAM || '', 80),
    parallel,
    insert_name: insertName,
    is_insert: isInsert,
    serial_number: cleanText(serialRaw, 32),
    is_rookie: isRookie,
    is_auto: isAuto,
    is_relic: isRelic,
    notes: cleanText(card.description || card.notes || '', 300),
    confidence: normalizeCardsightConfidence(det?.confidence),
    front_back_match: true,
    mismatch_reason: '',
    cardsight_id: cleanText(card.id, 80) || null,
    cardsight_parallel_id: cleanText(
      topParallel && String(topParallel.confidence || '').toLowerCase() === 'high' ? topParallel.id : '',
      80
    ) || null,
    stock_image_url: /^https?:\/\//i.test(stockImageUrl) ? stockImageUrl : '',
    market_value: marketValue,
    grader,
    grade,
    cert_number: certNumber,
  };
}

function medianPrice(values) {
  const nums = values.filter(n => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!nums.length) return null;
  const mid = Math.floor(nums.length / 2);
  const val = nums.length % 2 === 1 ? nums[mid] : (nums[mid - 1] + nums[mid]) / 2;
  return Math.round(val * 100) / 100;
}

// Compute a clean USD market estimate from CardSight PricingRecord[].
// Prefers completed auction sales ("auction" = real sold bid price) when at
// least 2 exist; otherwise falls back to the median of all records (including
// Buy It Now "fixed" asks).
function summarizePricingRecords(records) {
  if (!Array.isArray(records) || !records.length) {
    return { price: null, sampleSize: 0, basis: null, suspect: false, suspectReason: null };
  }
  const auctions = records.filter(r => r?.listing_type === 'auction' && Number.isFinite(Number(r.price)) && Number(r.price) > 0);
  if (auctions.length >= 2) {
    const aPrices = auctions.map(r => Number(r.price)).sort((a, b) => a - b);
    const price = medianPrice(aPrices);
    const spread = aPrices[0] > 0 ? aPrices[aPrices.length - 1] / aPrices[0] : 1;
    const suspect = price >= 25 && spread >= 10;
    return {
      price,
      sampleSize: auctions.length,
      basis: 'sold_auctions',
      suspect,
      suspectReason: suspect ? `Wide auction spread ($${aPrices[0].toFixed(0)}–$${aPrices[aPrices.length - 1].toFixed(0)})` : null,
    };
  }
  const allPrices = records.map(r => Number(r?.price)).filter(n => Number.isFinite(n) && n > 0).sort((a, b) => a - b);
  if (!allPrices.length) {
    return { price: null, sampleSize: 0, basis: null, suspect: false, suspectReason: null };
  }
  const price = medianPrice(allPrices);
  const basis = auctions.length ? 'mixed' : 'listings';
  const minP = allPrices[0];
  const maxP = allPrices[allPrices.length - 1];
  let suspect = false;
  let suspectReason = null;
  if (allPrices.length <= 3 && price >= 15) {
    suspect = true;
    suspectReason = `Low sample (${allPrices.length} ${basis === 'listings' ? 'listing' : 'record'}${allPrices.length === 1 ? '' : 's'}, no sold auctions)`;
  } else if (basis === 'listings' && price >= 25) {
    suspect = true;
    suspectReason = `Listings only (${allPrices.length} asking prices, no sold auctions)`;
  } else if (minP > 0 && maxP / minP >= 10 && price >= 15) {
    suspect = true;
    suspectReason = `Wide listing spread ($${minP.toFixed(0)}–$${maxP.toFixed(0)})`;
  }
  return {
    price,
    sampleSize: allPrices.length,
    basis,
    suspect,
    suspectReason,
  };
}

// Fetch pricing from CardSight for a known CardSight card UUID (and optional
// parallel UUID + grader/grade).
async function fetchCardSightPriceById({ cardId, parallelId, grader, grade, apiKey }) {
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  if (!UUID_RE.test(String(cardId || ''))) return null;
  const baseUrl = (cleanText(process.env.CARDSIGHT_BASE_URL, 200) || CARDSIGHT_DEFAULT_BASE).replace(/\/+$/, '');
  const qs = new URLSearchParams({ limit: '30' });
  if (UUID_RE.test(String(parallelId || ''))) qs.set('parallel_id', parallelId);

  try {
    const resp = await cardsightFetch(`${baseUrl}/v1/pricing/${encodeURIComponent(cardId)}?${qs.toString()}`, {
      headers: { 'X-API-Key': apiKey },
      signal: AbortSignal.timeout(12000),
    });
    if (!resp.ok) return null;
    const data = await resp.json();

    // If looking up a graded slab, try matching the grader + grade first.
    if (grader && grader !== 'Raw' && grade != null && Array.isArray(data?.graded)) {
      const gName = String(grader).toUpperCase();
      const gVal = String(grade);
      for (const comp of data.graded) {
        const cName = String(comp?.company || comp?.company_name || comp?.name || '').toUpperCase();
        if (cName && cName !== gName) continue;
        const grades = Array.isArray(comp?.grades) ? comp.grades : [];
        const match = grades.find(g => String(g?.grade_value || '') === gVal);
        if (match?.records?.length) {
          const summary = summarizePricingRecords(match.records);
          if (summary.price != null) return { ...summary, cardsight_id: cardId, graded: true };
        }
      }
    }

    const rawRecords = Array.isArray(data?.raw?.records) ? data.raw.records : [];
    const summary = summarizePricingRecords(rawRecords);
    if (summary.price != null) return { ...summary, cardsight_id: cardId, graded: false };
    return null;
  } catch {
    return null;
  }
}

// Chain CardSight catalog search -> pricing/{card_id}, with fallback to
// Search CardSight's catalog by structured card fields (player, year, set/brand,
// collector number, sport) to resolve a CardSight card UUID for clean catalog
// art, pricing, and matching against imported CardSight checklists.
async function lookupCardSightCatalogCard({ player, year, brand, setName, number, sport, apiKey }) {
  if (!apiKey || !player) return null;
  const baseUrl = (cleanText(process.env.CARDSIGHT_BASE_URL, 200) || CARDSIGHT_DEFAULT_BASE).replace(/\/+$/, '');
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  try {
    const catQs = new URLSearchParams({
      q: [player, number].filter(Boolean).join(' '),
      type: 'card',
      take: '12',
    });
    if (year && /^\d{4}/.test(year)) catQs.set('year', year.slice(0, 4));
    const seg = CARDSIGHT_SEGMENTS[String(sport || '').toLowerCase()];
    if (seg) catQs.set('segment', seg);
    const catResp = await cardsightFetch(`${baseUrl}/v1/catalog/search?${catQs.toString()}`, {
      headers: { 'X-API-Key': apiKey },
      signal: AbortSignal.timeout(10000),
    });
    if (!catResp.ok) return null;
    const catData = await catResp.json();
    const items = Array.isArray(catData?.cards) ? catData.cards
      : (Array.isArray(catData?.results) ? catData.results : (Array.isArray(catData?.data) ? catData.data : []));
    if (!items.length) return null;

    const wantNum = String(number || '').replace(/^#/, '').trim().toLowerCase();
    const wantPlayer = String(player || '').trim().toLowerCase();
    const wantSetWords = `${setName || ''} ${brand || ''}`
      .toLowerCase()
      .split(/[^a-z0-9]+/)
      .filter(w => w.length >= 3 && !['the', 'and', 'base', 'set', 'cards', 'card'].includes(w));

    let bestItem = null;
    let bestScore = -1;
    for (const it of items) {
      const itId = cleanText(it?.id || it?.card_id, 80);
      if (!UUID_RE.test(itId)) continue;
      const itNum = String(it?.number || '').replace(/^#/, '').trim().toLowerCase();
      const itName = String(it?.name || '').toLowerCase();
      const itSet = `${it?.releaseName || ''} ${it?.setName || ''} ${it?.set?.name || ''} ${it?.manufacturer || ''}`.toLowerCase();

      // Player name must match at least last name or full name; if number was
      // provided and candidate has a number, require number match.
      const lastWord = wantPlayer.split(/\s+/).pop() || '';
      if (wantPlayer && !itName.includes(wantPlayer) && (!lastWord || !itName.includes(lastWord))) continue;
      if (wantNum && itNum && itNum !== wantNum) continue;

      let score = 0;
      if (wantPlayer && itName.includes(wantPlayer)) score += 10;
      else score += 4;
      if (wantNum && itNum === wantNum) score += 10;
      for (const w of wantSetWords) {
        if (itSet.includes(w)) score += 3;
      }
      if (score > bestScore) {
        bestScore = score;
        bestItem = { cardsight_id: itId, item: it };
      }
    }
    return bestItem;
  } catch {
    return null;
  }
}

// /v1/pricing/search by listing title for manually entered or Gemini-identified cards.
async function lookupCardSightPrice({ cardsightId, parallelId, player, year, brand, setName, number, parallel, sport, grader, grade, apiKey }) {
  // 1. Direct lookup if we already have a CardSight card UUID.
  if (cardsightId) {
    const direct = await fetchCardSightPriceById({ cardId: cardsightId, parallelId, grader, grade, apiKey });
    if (direct) return direct;
  }

  const baseUrl = (cleanText(process.env.CARDSIGHT_BASE_URL, 200) || CARDSIGHT_DEFAULT_BASE).replace(/\/+$/, '');
  const queryParts = [year, brand || setName, player, number ? `#${number}` : '', parallel && parallel !== 'Base' ? parallel : ''].filter(Boolean);
  const q = queryParts.join(' ').trim();
  if (!q) return null;

  // 2. Chain /v1/catalog/search -> /v1/pricing/{card_id}
  try {
    const catQs = new URLSearchParams({ q: [player, number].filter(Boolean).join(' ') || q, type: 'card', take: '8' });
    if (year && /^\d{4}/.test(year)) catQs.set('year', year.slice(0, 4));
    const seg = CARDSIGHT_SEGMENTS[String(sport || '').toLowerCase()];
    if (seg) catQs.set('segment', seg);
    const catResp = await cardsightFetch(`${baseUrl}/v1/catalog/search?${catQs.toString()}`, {
      headers: { 'X-API-Key': apiKey },
      signal: AbortSignal.timeout(12000),
    });
    if (catResp.ok) {
      const catData = await catResp.json();
      const items = Array.isArray(catData?.cards) ? catData.cards
        : (Array.isArray(catData?.results) ? catData.results : (Array.isArray(catData?.data) ? catData.data : []));
      const wantNum = String(number || '').replace(/^#/, '').toLowerCase();
      const wantPlayer = String(player || '').toLowerCase();
      const best = items.find((it) => {
        const itNum = String(it?.number || '').replace(/^#/, '').toLowerCase();
        const itName = String(it?.name || '').toLowerCase();
        return (!wantNum || itNum === wantNum) && (!wantPlayer || itName.includes(wantPlayer));
      }) || items[0];
      const foundId = best?.id || best?.card_id;
      if (foundId) {
        const byId = await fetchCardSightPriceById({ cardId: foundId, grader, grade, apiKey });
        if (byId) return byId;
      }
    }
  } catch {
    // Fall through to title-based pricing search.
  }

  // 3. Fallback: /v1/pricing/search by listing title
  try {
    const pQs = new URLSearchParams({ q, limit: '20' });
    const pResp = await cardsightFetch(`${baseUrl}/v1/pricing/search?${pQs.toString()}`, {
      headers: { 'X-API-Key': apiKey },
      signal: AbortSignal.timeout(12000),
    });
    if (!pResp.ok) return null;
    const pData = await pResp.json();
    const results = Array.isArray(pData?.results) ? pData.results : [];
    const summary = summarizePricingRecords(results);
    if (summary.price != null) return { ...summary, cardsight_id: cardsightId || null, graded: false };
  } catch {
    // Ignore network error.
  }
  return null;
}

async function identifyWithCardSight({ front, sport, apiKey }) {
  const baseUrl = (cleanText(process.env.CARDSIGHT_BASE_URL, 200) || CARDSIGHT_DEFAULT_BASE).replace(/\/+$/, '');
  // POST /v1/identify/card automatically detects the segment (sport/category)
  // across all sports and supports direct binary image upload (image/jpeg,
  // image/png, image/webp).
  const url = `${baseUrl}/v1/identify/card`;

  try {
    const upstream = await cardsightFetch(url, {
      method: 'POST',
      headers: {
        'X-API-Key': apiKey,
        'Content-Type': front.mimeType,
      },
      body: front.buffer,
      signal: AbortSignal.timeout(20000),
    });
    if (!upstream.ok) {
      const errText = await upstream.text().catch(() => '');
      let detail = `HTTP ${upstream.status}`;
      try {
        const errBody = JSON.parse(errText);
        detail = cleanText(errBody?.error?.message || errBody?.message || errBody?.detail || detail, 200);
      } catch {
        if (errText.trim()) detail = cleanText(`${detail}: ${errText.trim()}`, 200);
      }
      return { ok: false, status: upstream.status, reason: `CardSight error (${detail})` };
    }
    const payload = await upstream.json();
    const csDebug = {
      httpStatus: upstream.status,
      imageBytes: front.buffer.length,
      mimeType: front.mimeType,
      payloadKeys: payload && typeof payload === 'object' ? Object.keys(payload) : [],
      detectedCount: payload?.detectedCount ?? null,
      rawSummary: JSON.stringify(payload).slice(0, 1500),
    };
    const detections = Array.isArray(payload?.detections) ? [...payload.detections] : [];
    if (!detections.length) {
      const detected = payload?.detectedCount;
      return {
        ok: false,
        status: 200,
        reason: detected === 0 ? 'CardSight detected no card in image' : 'CardSight found no catalog match',
        csDebug,
      };
    }
    // zIndex 0 is closest to the camera; prefer foreground card with an identified player name.
    detections.sort((a, b) => ((b?.zIndex ?? 0) - (a?.zIndex ?? 0)));
    const best = detections.find(d => d?.card?.name) || detections[0];
    const card = normalizeCardsightDetection(best, sport);

    // Collect CardSight's primary match + any alternative suggestions (returned
    // by CardSight on Medium/Low confidence) so Gemini can use them as hints
    // and Needs Review can offer 1-tap candidate buttons.
    const suggestions = [];
    const seen = new Set();
    const pushCandidate = (cand) => {
      if (!cand || !cand.player) return;
      const k = cand.cardsight_id || `${cand.player}|${cand.set_name}|${cand.number}`.toLowerCase();
      if (seen.has(k)) return;
      seen.add(k);
      suggestions.push(cand);
    };
    pushCandidate(card);
    if (Array.isArray(best?.card?.suggestions)) {
      for (const s of best.card.suggestions) {
        pushCandidate(normalizeCardsightDetection({ confidence: best.confidence, card: s }, sport));
        if (suggestions.length >= 5) break;
      }
    }

    return { ok: true, status: 200, card, suggestions, csDebug };
  } catch (err) {
    return {
      ok: false,
      status: 502,
      reason: `CardSight unreachable (${cleanText(err.message, 120)})`,
      csDebug: { imageBytes: front.buffer.length, mimeType: front.mimeType, error: cleanText(err.message, 200) },
    };
  }
}

async function identifyWithGemini({ front, back, apiKey, model, hints = [] }) {
  let prompt = VISION_PROMPT;
  if (Array.isArray(hints) && hints.length > 0) {
    const lines = hints.slice(0, 5).map((h, i) => (
      `${i + 1}. ${h.player || '?'} — ${h.set_name || '?'} #${h.number || '?'} (${h.sport || '?'}, ${h.parallel || 'Base'})`
    ));
    prompt = [
      VISION_PROMPT,
      '',
      'Visual matcher hints (low/medium confidence — verify strictly against the actual text printed on the front and back images; trust the printed card text over these hints if they disagree):',
      ...lines,
    ].join('\n');
  }
  const parts = [
    { text: prompt },
    { inline_data: { mime_type: front.mimeType, data: front.base64 } },
  ];
  if (back) {
    parts.push({ inline_data: { mime_type: back.mimeType, data: back.base64 } });
  }
  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const generationConfig = {
      temperature: 0.1,
      responseMimeType: 'application/json',
      // Disable internal thinking tokens on Gemini 2.5/3.x Flash models so
      // simple card OCR responds in ~2-3s instead of spending 10-30s thinking.
      ...(/^gemini-(?:2\.5|3)/i.test(model) ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
    };
    const upstream = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig,
      }),
      signal: AbortSignal.timeout(45000),
    });

    if (!upstream.ok) {
      const errBody = await upstream.json().catch(() => ({}));
      const detail = cleanText(errBody?.error?.message || `HTTP ${upstream.status}`, 200);
      return { ok: false, status: upstream.status === 429 ? 429 : 502, error: `Gemini Vision request failed: ${detail}` };
    }

    const payload = await upstream.json();
    const text = payload?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    const parsed = extractJsonObject(text);
    if (!parsed) {
      return { ok: false, status: 502, error: 'Gemini returned an unreadable response. Try a clearer photo.' };
    }

    return { ok: true, status: 200, card: normalizeVisionCard(parsed, !!back) };
  } catch (err) {
    console.error('Sports Vision identify failed:', err.message);
    return { ok: false, status: 502, error: 'Could not reach Gemini Vision API. Try again shortly.' };
  }
}

router.get('/status', (req, res) => {
  const cardsight = !!cleanText(process.env.CARDSIGHT_API_KEY, 200);
  const gemini = !!cleanText(process.env.GEMINI_API_KEY, 200);
  const model = cleanText(process.env.GEMINI_VISION_MODEL, 80) || DEFAULT_MODEL;
  const provider = cardsight ? 'cardsight' : (gemini ? 'gemini' : null);
  res.json({
    configured: cardsight || gemini,
    cardsight,
    gemini,
    provider,
    model,
    cardsight_usage: cardsight ? getCardSightUsage() : null,
  });
});

// Cache CardSight release/set lookups per session so we only check each set once.
const csSetCoverageCache = new Map(); // key -> { inCatalog, releaseName, releaseId, count }

async function checkCardSightSetCoverage({ year, brand, setName, sport, apiKey }) {
  const query = cleanText(setName || [year, brand].filter(Boolean).join(' '), 120);
  if (!apiKey || !query) return null;
  const seg = CARDSIGHT_SEGMENTS[String(sport || '').toLowerCase()] || '';
  const yr = year && /^\d{4}/.test(String(year)) ? String(year).slice(0, 4) : '';
  const cacheKey = `${seg}|${yr}|${query.toLowerCase()}`;
  if (csSetCoverageCache.has(cacheKey)) return csSetCoverageCache.get(cacheKey);

  const baseUrl = (cleanText(process.env.CARDSIGHT_BASE_URL, 200) || CARDSIGHT_DEFAULT_BASE).replace(/\/+$/, '');
  try {
    const qs = new URLSearchParams({ q: query, type: 'release', take: '5' });
    if (yr) qs.set('year', yr);
    if (seg) qs.set('segment', seg);
    const resp = await cardsightFetch(`${baseUrl}/v1/catalog/search?${qs.toString()}`, {
      headers: { 'X-API-Key': apiKey },
      signal: AbortSignal.timeout(10000),
    });
    if (!resp.ok) return null;
    const data = await resp.json();
    const items = Array.isArray(data?.releases) ? data.releases
      : (Array.isArray(data?.results) ? data.results : (Array.isArray(data?.data) ? data.data : []));
    const first = items[0] || null;
    const result = {
      inCatalog: items.length > 0,
      count: items.length,
      releaseName: first?.name || first?.releaseName || null,
      releaseId: first?.id || null,
    };
    csSetCoverageCache.set(cacheKey, result);
    return result;
  } catch {
    return null;
  }
}

function logCardSightCoverageAsync({ scanLogId, card, apiKey }) {
  if (!apiKey || !card || (!card.set_name && !card.player)) return;
  (async () => {
    try {
      const [setCov, cardHit] = await Promise.all([
        checkCardSightSetCoverage({
          year: card.year, brand: card.brand, setName: card.set_name, sport: card.sport, apiKey,
        }),
        lookupCardSightCatalogCard({
          player: card.player, year: card.year, brand: card.brand,
          setName: card.set_name, number: card.number, sport: card.sport, apiKey,
        }),
      ]);
      const setInCatalog = setCov ? setCov.inCatalog : !!cardHit;
      const cardInCatalog = !!cardHit;
      const diagnosis = cardInCatalog
        ? 'in_catalog_visual_miss'
        : (setInCatalog ? 'set_exists_card_missing' : 'set_not_in_cardsight');
      scanSessionLog.append({
        type: 'cardsight_coverage',
        scanLogId,
        sport: card.sport || null,
        year: card.year || null,
        brand: card.brand || null,
        setName: card.set_name || null,
        player: card.player || null,
        number: card.number || null,
        setInCatalog,
        matchedRelease: setCov?.releaseName || null,
        cardInCatalog,
        cardsightId: cardHit?.cardsight_id || null,
        diagnosis,
      });
    } catch { /* non-critical diagnostic */ }
  })();
}

// Save the last ~20 CardSight miss images to <dbDir>/debug-cardsight/ so we can
// inspect the exact photo sent to CardSight vs the cropped front.
function saveCardSightDebugImages(scanLogId, identifyImg, front) {
  const lp = scanSessionLog.logPath();
  if (!lp) return null;
  try {
    const dir = path.join(path.dirname(lp), 'debug-cardsight');
    fs.mkdirSync(dir, { recursive: true });
    const saved = {};
    if (identifyImg?.buffer) {
      const f = `${scanLogId}-identify.jpg`;
      fs.writeFileSync(path.join(dir, f), identifyImg.buffer);
      saved.identifyFile = f;
    }
    if (front?.buffer) {
      const f = `${scanLogId}-front.jpg`;
      fs.writeFileSync(path.join(dir, f), front.buffer);
      saved.frontFile = f;
    }
    // Keep only the newest 40 files (~20 scans).
    const files = fs.readdirSync(dir)
      .map((name) => ({ name, mtime: fs.statSync(path.join(dir, name)).mtimeMs }))
      .sort((a, b) => b.mtime - a.mtime);
    for (const old of files.slice(40)) {
      try { fs.unlinkSync(path.join(dir, old.name)); } catch { /* ignore */ }
    }
    return saved;
  } catch {
    return null;
  }
}

function summarizeSportsCard(c) {
  if (!c) return null;
  return {
    sport: c.sport || null,
    player: c.player || null,
    year: c.year || null,
    brand: c.brand || null,
    set_name: c.set_name || null,
    number: c.number || null,
    parallel: c.parallel || null,
    confidence: c.confidence || null,
    front_back_match: c.front_back_match ?? null,
    cardsight_id: c.cardsight_id || null,
    market_value: c.market_value ?? null,
    price_basis: c.price_basis || null,
    price_samples: c.price_samples ?? null,
    price_suspect: c.price_suspect ?? null,
    price_suspect_reason: c.price_suspect_reason || null,
  };
}

router.post('/identify', async (req, res) => {
  const startedAt = Date.now();
  const scanLogId = crypto.randomBytes(6).toString('hex');
  const cardsightKey = cleanText(process.env.CARDSIGHT_API_KEY, 200);
  const geminiKey = cleanText(process.env.GEMINI_API_KEY, 200);
  if (!cardsightKey && !geminiKey) {
    return res.status(503).json({
      error: 'Neither CARDSIGHT_API_KEY nor GEMINI_API_KEY is configured on the server.',
      code: 'SPORTS_AI_NOT_CONFIGURED',
    });
  }

  const front = parseDataUrl(req.body?.frontImage);
  if (!front) {
    return res.status(400).json({ error: 'A valid front card image (JPEG, PNG, or WebP) is required.' });
  }
  const identifyImg = req.body?.identifyImage ? parseDataUrl(req.body.identifyImage) : null;
  const back = req.body?.backImage ? parseDataUrl(req.body.backImage) : null;
  if (req.body?.backImage && !back) {
    return res.status(400).json({ error: 'Back card image must be a valid JPEG, PNG, or WebP.' });
  }

  const requestedSport = cleanText(req.body?.sport, 40);
  const preferredProvider = cleanText(req.body?.provider, 20).toLowerCase();
  const model = cleanText(process.env.GEMINI_VISION_MODEL, 80) || DEFAULT_MODEL;

  let csResult = null;
  let csMs = null;
  let geminiMs = null;
  let fallbackReason = '';

  const logIdentify = (payload) => {
    scanSessionLog.append({
      type: 'sports_scan',
      scanLogId,
      userId: req.user?.id ?? null,
      requestedSport: requestedSport || null,
      preferredProvider: preferredProvider || null,
      hasIdentifyImg: !!identifyImg,
      hasBack: !!back,
      elapsedMs: Date.now() - startedAt,
      csMs,
      geminiMs,
      csOk: csResult ? !!csResult.ok : null,
      csConfidence: csResult?.card?.confidence || null,
      csPlayer: csResult?.card?.player || null,
      csReason: csResult && !csResult.ok ? csResult.reason : null,
      csDebug: csResult?.csDebug || null,
      ...payload,
    });
  };

  // 1. Default to CardSight AI when configured (unless caller explicitly requested Gemini).
  // CardSight's own card detector works best with a small margin around the card
  // (`identifyImg`), while the tightly cropped `front` is saved as collection art.
  if (cardsightKey && preferredProvider !== 'gemini') {
    const csT0 = Date.now();
    csResult = await identifyWithCardSight({ front: identifyImg || front, sport: requestedSport, apiKey: cardsightKey });
    csMs = Date.now() - csT0;
    const acceptable = csResult.ok
      && !!csResult.card.player
      && (csResult.card.confidence === 'high' || (!geminiKey && csResult.card.confidence === 'medium'));
    if (acceptable) {
      // Automatically enrich with CardSight pricing when we have a card UUID
      // and pricing wasn't already included in the identify response.
      if (csResult.card.market_value == null && csResult.card.cardsight_id) {
        const priced = await fetchCardSightPriceById({
          cardId: csResult.card.cardsight_id,
          parallelId: csResult.card.cardsight_parallel_id,
          grader: csResult.card.grader,
          grade: csResult.card.grade,
          apiKey: cardsightKey,
        });
        if (priced?.price != null) {
          csResult.card.market_value = priced.price;
          csResult.card.price_basis = priced.basis;
          csResult.card.price_samples = priced.sampleSize;
          csResult.card.price_suspect = !!priced.suspect;
          csResult.card.price_suspect_reason = priced.suspectReason || null;
        }
      }
      const suggestions = csResult.suggestions || [];
      logIdentify({
        provider: 'cardsight',
        model: 'cardsight',
        fallbackUsed: false,
        card: summarizeSportsCard(csResult.card),
        suggestions: suggestions.slice(0, 5).map(summarizeSportsCard),
      });
      return res.json({
        scanLogId,
        provider: 'cardsight',
        model: 'cardsight',
        fallback_used: false,
        card: csResult.card,
        suggestions,
        cardsight_usage: getCardSightUsage(),
      });
    }
    fallbackReason = csResult.ok
      ? `CardSight returned ${csResult.card.confidence} confidence${csResult.card.player ? '' : ' (no player name)'}`
      : csResult.reason;
    const savedDebug = saveCardSightDebugImages(scanLogId, identifyImg, front);
    if (savedDebug && csResult.csDebug) csResult.csDebug.savedFiles = savedDebug;
    console.warn(`Sports identify falling back to Gemini: ${fallbackReason}`);
  }

  // 2. Fallback to Gemini Vision if CardSight wasn't configured or returned unacceptable info.
  const csSuggestions = csResult?.suggestions || [];
  if (geminiKey) {
    const gemT0 = Date.now();
    const gemResult = await identifyWithGemini({ front, back, apiKey: geminiKey, model, hints: csSuggestions });
    geminiMs = Date.now() - gemT0;
    if (gemResult.ok) {
      logIdentify({
        provider: 'gemini',
        model,
        fallbackUsed: !!csResult,
        fallbackReason: fallbackReason || null,
        card: summarizeSportsCard(gemResult.card),
        suggestions: csSuggestions.slice(0, 5).map(summarizeSportsCard),
      });
      return res.json({
        scanLogId,
        provider: 'gemini',
        model,
        fallback_used: !!csResult,
        fallback_reason: fallbackReason || undefined,
        card: gemResult.card,
        suggestions: csSuggestions,
        cardsight_usage: cardsightKey ? getCardSightUsage() : null,
      });
    }
    // If Gemini failed but CardSight at least returned a partial card, return that instead of erroring.
    if (csResult?.ok && csResult.card?.player) {
      logIdentify({
        provider: 'cardsight',
        model: 'cardsight',
        fallbackUsed: false,
        fallbackReason: `gemini_failed:${gemResult.error || gemResult.status}`,
        card: summarizeSportsCard(csResult.card),
        suggestions: csSuggestions.slice(0, 5).map(summarizeSportsCard),
      });
      return res.json({
        scanLogId,
        provider: 'cardsight',
        model: 'cardsight',
        fallback_used: false,
        card: csResult.card,
        suggestions: csSuggestions,
      });
    }
    logIdentify({
      provider: 'gemini',
      model,
      fallbackUsed: !!csResult,
      fallbackReason: fallbackReason || null,
      error: gemResult.error || `HTTP ${gemResult.status}`,
      suggestions: csSuggestions.slice(0, 5).map(summarizeSportsCard),
    });
    return res.status(gemResult.status).json({ error: gemResult.error });
  }

  // Only CardSight is configured and it returned a low-confidence result or error.
  if (csResult?.ok) {
    logIdentify({
      provider: 'cardsight',
      model: 'cardsight',
      fallbackUsed: false,
      card: summarizeSportsCard(csResult.card),
      suggestions: csSuggestions.slice(0, 5).map(summarizeSportsCard),
    });
    return res.json({
      scanLogId,
      provider: 'cardsight',
      model: 'cardsight',
      fallback_used: false,
      card: csResult.card,
      suggestions: csSuggestions,
    });
  }
  const status = csResult?.status === 429 ? 429 : 502;
  logIdentify({
    provider: 'cardsight',
    model: 'cardsight',
    fallbackUsed: false,
    error: csResult?.reason || 'CardSight identification failed.',
  });
  return res.status(status).json({ error: csResult?.reason || 'CardSight identification failed.' });
});

router.post('/price', async (req, res) => {
  const apiKey = cleanText(process.env.CARDSIGHT_API_KEY, 200);
  if (!apiKey) {
    return res.status(503).json({ error: 'CARDSIGHT_API_KEY is not configured on the server.' });
  }
  const b = req.body || {};
  const result = await lookupCardSightPrice({
    cardsightId: cleanText(b.cardsight_id, 80),
    parallelId: cleanText(b.cardsight_parallel_id, 80),
    player: cleanText(b.player, 120),
    year: cleanText(b.year, 10),
    brand: cleanText(b.brand, 80),
    setName: cleanText(b.set_name, 140),
    number: cleanText(b.number, 40).replace(/^#/, ''),
    parallel: cleanText(b.parallel, 80),
    sport: cleanText(b.sport, 40),
    grader: cleanText(b.grader, 16),
    grade: b.grade !== '' && b.grade != null ? Number(b.grade) : null,
    apiKey,
  });
  if (!result) {
    return res.status(404).json({ error: 'No CardSight pricing found for this card.' });
  }
  const saveCardId = cleanText(b.save_card_id, 128);
  const saveEntryId = Number.isInteger(Number(b.save_entry_id)) && Number(b.save_entry_id) > 0 ? Number(b.save_entry_id) : null;
  if (saveCardId || saveEntryId) {
    await db.withTransaction(async () => {
      if (saveCardId) {
        await db.run(
          `UPDATE card_cache
              SET price_trend = ?, price_currency = 'USD', price_source = 'cardsight',
                  price_suspect = ?, price_suspect_reason = ?
            WHERE id = ? AND game = 'sports'`,
          [result.price, result.suspect ? 1 : 0, result.suspectReason || '', saveCardId]
        );
      }
      if (saveEntryId) {
        await db.run(
          `UPDATE collection
              SET market_value = ?, market_value_source = 'CardSight'
            WHERE id = ? AND user_id = ?`,
          [result.price, saveEntryId, req.user.id]
        );
      }
    });
  }
  res.json({
    market_value: result.price,
    sample_size: result.sampleSize,
    basis: result.basis,
    cardsight_id: result.cardsight_id,
    graded: result.graded,
    price_suspect: !!result.suspect,
    price_suspect_reason: result.suspectReason || null,
    source: 'cardsight',
  });
});

router.post('/cards', async (req, res) => {
  try {
    const body = req.body || {};
    const player = cleanText(body.player, 120);
    if (!player) return res.status(400).json({ error: 'Player name is required.' });

    const sportRaw = cleanText(body.sport, 40);
    const sport = VALID_SPORTS.find(s => s.toLowerCase() === sportRaw.toLowerCase()) || 'Other';
    const year = cleanText(body.year, 10).replace(/[^0-9-]/g, '');
    const brand = cleanText(body.brand, 80);
    const setName = cleanText(body.set_name, 140) || [year, brand, sport !== 'Other' ? sport : ''].filter(Boolean).join(' ') || 'Sports Cards';
    const number = cleanText(body.number, 40).replace(/^#/, '');
    const team = cleanText(body.team, 80);
    const insertName = cleanText(body.insert_name, 80);
    const isInsert = Boolean(body.is_insert || insertName);
    let parallel = cleanText(body.parallel, 80) || 'Base';
    if (insertName && parallel.toLowerCase() === insertName.toLowerCase()) parallel = 'Base';
    const serialNumber = cleanText(body.serial_number, 32);

    const parsedQty = readQuantity(body.quantity, { fallback: 1 });
    if (parsedQty.error) return res.status(400).json({ error: parsedQty.error });
    const qty = parsedQty.value;
    const condition = CONDITIONS.includes(body.condition) ? body.condition : 'Near Mint';
    const hasRealParallel = Boolean(parallel && parallel.toLowerCase() !== 'base');
    const printing = isValidPrinting(body.printing)
      ? String(body.printing).trim()
      : (hasRealParallel ? parallel.slice(0, 60) : (isInsert ? 'Insert' : 'Normal'));
    const grader = GRADERS.includes(body.grader) ? body.grader : 'Raw';
    const rawGrade = body.grade !== '' && body.grade != null ? Number(body.grade) : NaN;
    const grade = grader !== 'Raw' && Number.isFinite(rawGrade) && rawGrade >= 1 && rawGrade <= 10 ? rawGrade : null;
    const certNumber = grader !== 'Raw' ? cleanText(body.cert_number, 64) : '';
    if (certNumber && qty > 1) {
      return res.status(400).json({ error: 'A cert number applies to a single graded slab (quantity must be 1).' });
    }
    const purchasePrice = Number.isFinite(Number(body.purchase_price)) && Number(body.purchase_price) >= 0 ? Number(body.purchase_price) : 0;
    const marketValue = body.market_value !== '' && body.market_value != null && Number.isFinite(Number(body.market_value)) && Number(body.market_value) >= 0
      ? Number(body.market_value)
      : null;

    const tags = [];
    if (team) tags.push(team);
    if (isInsert) tags.push('Insert');
    if (insertName) tags.push(insertName);
    if (parallel && parallel !== 'Base') tags.push(parallel);
    if (body.is_rookie) tags.push('Rookie');
    if (body.is_auto) tags.push('Auto');
    if (body.is_relic) tags.push('Relic');
    if (serialNumber) tags.push(`#${serialNumber}`);

    const noteParts = [];
    if (serialNumber) noteParts.push(`Serial: ${serialNumber}`);
    if (body.is_rookie) noteParts.push('RC');
    if (body.is_auto) noteParts.push('Auto');
    if (body.is_relic) noteParts.push('Relic');
    if (team) noteParts.push(team);
    const extraNotes = cleanText(body.notes, 500);
    if (extraNotes) noteParts.push(extraNotes);
    const notes = noteParts.join(' · ');

    const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
    let cardsightId = UUID_RE.test(cleanText(body.cardsight_id, 80)) ? cleanText(body.cardsight_id, 80) : '';
    const cardsightKey = cleanText(process.env.CARDSIGHT_API_KEY, 200);

    // If the card came from Gemini or manual entry without a CardSight UUID,
    // look it up in CardSight's catalog using the user's confirmed fields so we
    // can attach clean catalog art, pricing, and link to any imported checklist.
    if (!cardsightId && cardsightKey && player) {
      const matched = await lookupCardSightCatalogCard({
        player,
        year,
        brand,
        setName,
        number,
        sport,
        apiKey: cardsightKey,
      });
      if (matched?.cardsight_id) cardsightId = matched.cardsight_id;
    }

    const setId = `sports-${slugify(setName)}`;
    // Link to an existing checklist row (either an imported CardSight card by
    // UUID/set_name or a custom sports set by set_id) so Browse flips Missing -> Owned.
    let existing = null;
    if (cardsightId) {
      existing = await db.get(
        `SELECT id, set_id, set_name, image_url, image_url_back, price_trend
           FROM card_cache
          WHERE game = 'sports' AND id = ?
          LIMIT 1`,
        [`cardsight-${cardsightId}`]
      );
    }
    if (!existing && number) {
      existing = await db.get(
        `SELECT id, set_id, set_name, image_url, image_url_back, price_trend
           FROM card_cache
          WHERE game = 'sports'
            AND (LOWER(set_id) = LOWER(?) OR LOWER(set_name) = LOWER(?))
            AND LOWER(number) = LOWER(?)
            AND LOWER(COALESCE(rarity, 'Base')) = LOWER(?)
          LIMIT 1`,
        [setId, setName, number, parallel]
      );
    }
    const cardId = existing ? existing.id : (cardsightId ? `cardsight-${cardsightId}` : `sports-${crypto.randomUUID()}`);

    // If we resolved a CardSight UUID and no market value was entered yet, fetch pricing.
    let resolvedMarketValue = marketValue;
    let priceSuspect = body.price_suspect === true || body.price_suspect === 1 ? 1 : 0;
    let priceSuspectReason = priceSuspect ? cleanText(body.price_suspect_reason, 180) : '';
    if (resolvedMarketValue == null && cardsightId && cardsightKey) {
      const priced = await fetchCardSightPriceById({
        cardId: cardsightId,
        grader,
        grade,
        apiKey: cardsightKey,
      }).catch(() => null);
      if (priced?.price != null) {
        resolvedMarketValue = priced.price;
        priceSuspect = priced.suspect ? 1 : 0;
        priceSuspectReason = priced.suspectReason || '';
      }
    }

    let imageUrl = existing?.image_url || '';
    let imageUrlBack = existing?.image_url_back || null;
    // Prefer clean CardSight catalog art whenever a CardSight card ID (or existing
    // CardSight catalog art) is available, so odd camera crops/glare never replace
    // the card's display art. Fall back to the user's captured front photo when no
    // CardSight image exists (e.g. Gemini-only or custom cards).
    const preferCardSightArt = body.prefer_user_photo !== true;
    if (preferCardSightArt && cardsightId) {
      imageUrl = `/api/card-art/cardsight/${encodeURIComponent(cardsightId)}.jpg`;
    } else if (preferCardSightArt && imageUrl && imageUrl.startsWith('/api/card-art/cardsight/')) {
      // Keep existing CardSight catalog image.
    } else if (body.frontImage) {
      const front = parseDataUrl(body.frontImage);
      if (!front) return res.status(400).json({ error: 'Invalid front image.' });
      await cardArt.save(cardId, front.buffer, { sharpen: true });
      imageUrl = `/api/card-art/${encodeURIComponent(cardId)}.png`;
    } else if (cardsightId && !imageUrl) {
      imageUrl = `/api/card-art/cardsight/${encodeURIComponent(cardsightId)}.jpg`;
    } else if (!imageUrl && typeof body.stock_image_url === 'string' && /^https?:\/\//i.test(body.stock_image_url.trim())) {
      imageUrl = body.stock_image_url.trim().slice(0, 500);
    }
    if (body.backImage) {
      const back = parseDataUrl(body.backImage);
      if (!back) return res.status(400).json({ error: 'Invalid back image.' });
      const backId = `${cardId}_back`;
      await cardArt.save(backId, back.buffer, { sharpen: true });
      imageUrlBack = `/api/card-art/${encodeURIComponent(backId)}.png`;
    }

    const displayName = insertName && hasRealParallel
      ? `${player} (${insertName} - ${parallel})`
      : insertName
        ? `${player} (${insertName})`
        : hasRealParallel
          ? `${player} (${parallel})`
          : player;
    const ids = await db.withTransaction(async () => {
      if (existing) {
        await db.run(
          `UPDATE card_cache
              SET name = COALESCE(NULLIF(?, ''), name),
                  supertype = ?,
                  subtypes = ?,
                  types = ?,
                  image_url = COALESCE(NULLIF(?, ''), image_url),
                  image_url_back = COALESCE(NULLIF(?, ''), image_url_back),
                  price_trend = CASE WHEN ? IS NOT NULL THEN ? ELSE price_trend END,
                  price_suspect = CASE WHEN ? IS NOT NULL THEN ? ELSE price_suspect END,
                  price_suspect_reason = CASE WHEN ? IS NOT NULL THEN ? ELSE price_suspect_reason END
            WHERE id = ?`,
          [
            displayName, sport, JSON.stringify(tags), JSON.stringify([sport]),
            imageUrl, imageUrlBack,
            resolvedMarketValue, resolvedMarketValue,
            resolvedMarketValue, priceSuspect,
            resolvedMarketValue, priceSuspectReason,
            cardId,
          ]
        );
      } else {
        await db.run(
          `INSERT INTO card_cache (
             id, name, supertype, subtypes, types, rarity, set_id, set_name, number,
             image_url, image_url_back, price_trend, price_currency, price_suspect, price_suspect_reason, game, language
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'USD', ?, ?, 'sports', 'English')`,
          [
            cardId, displayName, sport, JSON.stringify(tags), JSON.stringify([sport]),
            parallel, setId, setName, number,
            imageUrl, imageUrlBack, resolvedMarketValue || 0, priceSuspect, priceSuspectReason,
          ]
        );
      }

      if (!existing?.set_id) {
        await upsertSportsSet({ setId, setName, sport, year });
      }

      const marketValueSource = resolvedMarketValue != null && resolvedMarketValue > 0
        ? (cleanText(body.price_source, 40).toLowerCase() === 'cardsight' || cardsightId ? 'CardSight' : 'manual')
        : null;
      const inserted = [];
      for (let i = 0; i < qty; i += 1) {
        const r = await db.run(
          `INSERT INTO collection (
             card_id, user_id, quantity, condition, printing, language,
             purchase_price, market_value, market_value_source, grader, grade, cert_number, notes,
             list_type, game
           ) VALUES (?, ?, 1, ?, ?, 'English', ?, ?, ?, ?, ?, ?, ?, 'collection', 'sports')`,
          [
            cardId, req.user.id, condition, printing,
            purchasePrice, resolvedMarketValue, marketValueSource, grader, grade, certNumber || null, notes,
          ]
        );
        inserted.push(r.lastID);
      }
      return inserted;
    });

    res.status(201).json({
      id: ids[ids.length - 1],
      ids,
      card_id: cardId,
      matched_checklist: !!existing,
      card: {
        id: cardId,
        name: displayName,
        sport,
        set_id: setId,
        set_name: setName,
        number,
        rarity: parallel,
        image_url: imageUrl,
        image_url_back: imageUrlBack,
        price_suspect: !!priceSuspect,
        price_suspect_reason: priceSuspectReason || null,
        game: 'sports',
      },
    });
  } catch (err) {
    if (err && /UNIQUE constraint failed.*cert_number/i.test(err.message)) {
      return res.status(409).json({ error: 'A slab with that grader and cert number is already in your collection.' });
    }
    console.error('Create sports card failed:', err.message);
    res.status(500).json({ error: 'Failed to save sports card.' });
  }
});

// Upsert a sports set into the `sets` table so Browse (Set Completion) lists it
// with an accurate total card count.
function inferSportsDefaultFinish(setName) {
  const s = String(setName || '');
  if (/\b(chrome|finest|sapphire)\b/i.test(s)) return 'Chrome';
  if (/\b(prizm|optic|select|mosaic)\b/i.test(s)) return 'Prizm';
  return '';
}

async function upsertSportsSet({ setId, setName, sport, year }) {
  const countRow = await db.get(
    `SELECT COUNT(*) AS n FROM card_cache WHERE game = 'sports' AND LOWER(set_id) = LOWER(?)`,
    [setId]
  );
  const total = countRow ? countRow.n : 0;
  const releaseDate = year && /^\d{4}/.test(year) ? `${year.slice(0, 4)}-01-01` : '';
  const defaultFinish = inferSportsDefaultFinish(setName);
  await db.run(
    `INSERT INTO sets (id, name, series, printed_total, total, release_date, game, default_finish)
     VALUES (?, ?, ?, ?, ?, ?, 'sports', ?)
     ON CONFLICT(id) DO UPDATE SET
       name = COALESCE(NULLIF(excluded.name, ''), sets.name),
       series = COALESCE(NULLIF(excluded.series, ''), sets.series),
       printed_total = excluded.printed_total,
       total = excluded.total,
       release_date = COALESCE(NULLIF(excluded.release_date, ''), sets.release_date),
       default_finish = COALESCE(NULLIF(sets.default_finish, ''), excluded.default_finish)`,
    [setId, setName, sport || 'Sports', total, total, releaseDate, defaultFinish]
  );
}

// RFC-4180 CSV parser (handles quoted fields, escaped "", and CRLF/LF).
function parseCsvRows(text) {
  const src = String(text || '').replace(/^\uFEFF/, '');
  const rows = [];
  let row = [];
  let field = '';
  let inQuotes = false;
  for (let i = 0; i < src.length; i += 1) {
    const ch = src[i];
    if (inQuotes) {
      if (ch === '"' && src[i + 1] === '"') {
        field += '"';
        i += 1;
      } else if (ch === '"') {
        inQuotes = false;
      } else {
        field += ch;
      }
    } else if (ch === '"') {
      inQuotes = true;
    } else if (ch === ',') {
      row.push(field.trim());
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i += 1;
      row.push(field.trim());
      if (row.some(cell => cell !== '')) rows.push(row);
      row = [];
      field = '';
    } else {
      field += ch;
    }
  }
  row.push(field.trim());
  if (row.some(cell => cell !== '')) rows.push(row);
  return rows;
}

const MAX_CHECKLIST_ROWS = 5000;

function findColumn(headers, candidates) {
  const norm = headers.map(h => h.toLowerCase().replace(/[^a-z0-9#]+/g, ' ').trim());
  for (const cand of candidates) {
    const idx = norm.indexOf(cand);
    if (idx !== -1) return idx;
  }
  return -1;
}

// Import a CSV checklist to build a Sports set in Browse (Set Completion).
// Accepts flexible column headers (TCDB, Beckett, Cardboard Connection, or custom):
//   number / # / card # / no, player / name / card name / description,
//   optional: team, parallel / variant / rarity, rookie / rc / notes, owned / qty.
router.post('/sets/import-csv', async (req, res) => {
  try {
    const body = req.body || {};
    const setName = cleanText(body.set_name, 140);
    if (!setName) return res.status(400).json({ error: 'Set name is required.' });
    const sportRaw = cleanText(body.sport, 40);
    const sport = VALID_SPORTS.find(s => s.toLowerCase() === sportRaw.toLowerCase()) || 'Baseball';
    const year = cleanText(body.year, 10).replace(/[^0-9-]/g, '');
    const csvText = typeof body.csv === 'string' ? body.csv : '';
    if (!csvText.trim()) return res.status(400).json({ error: 'CSV content is required.' });

    const rows = parseCsvRows(csvText);
    if (rows.length < 2) {
      return res.status(400).json({ error: 'CSV must include a header row and at least one card row.' });
    }
    const headers = rows[0];
    const dataRows = rows.slice(1, MAX_CHECKLIST_ROWS + 1);

    const colNum = findColumn(headers, ['number', 'card number', 'card #', '#', 'no', 'card no', 'num']);
    const colPlayer = findColumn(headers, ['player', 'name', 'card name', 'player name', 'description', 'title', 'subject']);
    const colTeam = findColumn(headers, ['team', 'club', 'school']);
    const colParallel = findColumn(headers, ['parallel', 'variant', 'rarity', 'insert', 'subset']);
    const colRookie = findColumn(headers, ['rookie', 'rc', 'is rookie']);
    const colNotes = findColumn(headers, ['notes', 'note', 'attributes', 'flags']);
    const colOwned = findColumn(headers, ['owned', 'qty', 'quantity', 'have', 'count']);

    if (colPlayer === -1) {
      return res.status(400).json({
        error: 'CSV header must include a Player or Name column (e.g. "Number,Player,Team").',
      });
    }

    const setId = `sports-${slugify(setName)}`;
    const importOwned = body.import_owned !== false;

    const result = await db.withTransaction(async () => {
      let imported = 0;
      let ownedAdded = 0;

      for (let i = 0; i < dataRows.length; i += 1) {
        const r = dataRows[i];
        const player = cleanText(r[colPlayer], 120);
        if (!player) continue;
        const number = colNum !== -1 ? cleanText(r[colNum], 40).replace(/^#/, '') : String(i + 1);
        const team = colTeam !== -1 ? cleanText(r[colTeam], 80) : '';
        const parallel = (colParallel !== -1 && cleanText(r[colParallel], 80)) || 'Base';
        const rookieVal = colRookie !== -1 ? String(r[colRookie] || '').toLowerCase() : '';
        const notesVal = colNotes !== -1 ? cleanText(r[colNotes], 300) : '';
        const isRookie = /^(1|true|yes|y|rc)$/i.test(rookieVal) || /\brc\b/i.test(notesVal);

        const numSlug = slugify(number || `row-${i + 1}`);
        const parSlug = parallel.toLowerCase() !== 'base' ? `-${slugify(parallel).slice(0, 20)}` : '';
        const cardId = `${setId}-${numSlug}${parSlug}`;

        const tags = [];
        if (team) tags.push(team);
        if (parallel !== 'Base') tags.push(parallel);
        if (isRookie) tags.push('Rookie');

        const displayName = parallel !== 'Base' ? `${player} (${parallel})` : player;

        await db.run(
          `INSERT INTO card_cache (
             id, name, supertype, subtypes, types, rarity, set_id, set_name, number,
             image_url, price_trend, price_currency, game, language
           ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0, 'USD', 'sports', 'English')
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             supertype = excluded.supertype,
             subtypes = excluded.subtypes,
             types = excluded.types,
             rarity = excluded.rarity,
             set_name = excluded.set_name,
             number = excluded.number`,
          [
            cardId, displayName, sport, JSON.stringify(tags), JSON.stringify([sport]),
            parallel, setId, setName, number,
          ]
        );
        imported += 1;

        if (importOwned && colOwned !== -1) {
          const rawQty = parseInt(r[colOwned], 10);
          if (Number.isInteger(rawQty) && rawQty > 0) {
            const qty = Math.min(99, rawQty);
            const printing = parallel.toLowerCase() !== 'base' ? 'Holofoil' : 'Normal';
            for (let k = 0; k < qty; k += 1) {
              await db.run(
                `INSERT INTO collection (
                   card_id, user_id, quantity, condition, printing, language,
                   purchase_price, grader, notes, list_type, game
                 ) VALUES (?, ?, 1, 'Near Mint', ?, 'English', 0, 'Raw', ?, 'collection', 'sports')`,
                [cardId, req.user.id, printing, notesVal]
              );
              ownedAdded += 1;
            }
          }
        }
      }

      await upsertSportsSet({ setId, setName, sport, year });
      return { imported, ownedAdded };
    });

    res.status(201).json({
      set_id: setId,
      set_name: setName,
      imported: result.imported,
      owned_added: result.ownedAdded,
    });
  } catch (err) {
    console.error('Sports CSV checklist import failed:', err.message);
    res.status(500).json({ error: 'Failed to import sports checklist CSV.' });
  }
});

// Remove empty sports sets & stale set_listings after cards are pruned.
async function pruneEmptySportsSets() {
  const removed = await db.run(
    `DELETE FROM sets
      WHERE game = 'sports'
        AND NOT EXISTS (
          SELECT 1 FROM card_cache cc
           WHERE cc.game = 'sports' AND LOWER(cc.set_id) = LOWER(sets.id)
        )`
  );
  await db.run(
    `DELETE FROM set_listings
      WHERE game = 'sports'
        AND NOT EXISTS (
          SELECT 1 FROM card_cache cc
           WHERE cc.game = 'sports' AND LOWER(cc.set_id) = LOWER(set_listings.set_id)
        )`
  );
  await db.run(
    `UPDATE sets
        SET total = (SELECT COUNT(*) FROM card_cache cc WHERE cc.game = 'sports' AND LOWER(cc.set_id) = LOWER(sets.id)),
            printed_total = (SELECT COUNT(*) FROM card_cache cc WHERE cc.game = 'sports' AND LOWER(cc.set_id) = LOWER(sets.id))
      WHERE game = 'sports'`
  );
  return removed?.changes || 0;
}

// List all sports sets with owned vs missing card counts so the user can clean
// up stray auto-added sets or trim unwanted checklist rows.
router.get('/sets', async (req, res) => {
  try {
    await pruneEmptySportsSets();
    const rows = await db.all(
      `SELECT cc.set_id AS id,
              COALESCE(MAX(s.name), MAX(cc.set_name), cc.set_id) AS name,
              COALESCE(MAX(s.series), MAX(cc.supertype), 'Sports') AS series,
              COUNT(DISTINCT cc.id) AS total,
              COUNT(DISTINCT CASE WHEN c.id IS NOT NULL THEN cc.id END) AS owned
         FROM card_cache cc
         LEFT JOIN sets s ON s.game = 'sports' AND LOWER(s.id) = LOWER(cc.set_id)
         LEFT JOIN collection c ON c.card_id = cc.id AND c.user_id = ? AND c.list_type = 'collection'
        WHERE cc.game = 'sports' AND COALESCE(cc.set_id, '') <> ''
        GROUP BY LOWER(cc.set_id)
        ORDER BY name ASC`,
      [req.user.id]
    );
    res.json(rows.map(r => ({
      id: r.id,
      name: r.name,
      series: r.series,
      total: Number(r.total) || 0,
      owned: Number(r.owned) || 0,
      unowned: Math.max(0, (Number(r.total) || 0) - (Number(r.owned) || 0)),
    })));
  } catch (err) {
    console.error('List sports sets failed:', err.message);
    res.status(500).json({ error: 'Failed to list sports sets.' });
  }
});

// List individual cards in one sports set with owned count for per-card cleanup.
router.get('/sets/:setId/cards', async (req, res) => {
  try {
    const setId = cleanText(req.params.setId, 80);
    const rows = await db.all(
      `SELECT cc.id, cc.name, cc.number, cc.rarity, cc.image_url,
              COUNT(c.id) AS owned
         FROM card_cache cc
         LEFT JOIN collection c ON c.card_id = cc.id AND c.user_id = ? AND c.list_type = 'collection'
        WHERE cc.game = 'sports' AND LOWER(cc.set_id) = LOWER(?)
        GROUP BY cc.id`,
      [req.user.id, setId]
    );
    rows.sort((a, b) => String(a.number || '').localeCompare(String(b.number || ''), undefined, { numeric: true, sensitivity: 'base' }));
    res.json(rows.map(r => ({ ...r, owned: Number(r.owned) || 0 })));
  } catch (err) {
    console.error('List sports set cards failed:', err.message);
    res.status(500).json({ error: 'Failed to list cards in set.' });
  }
});

// Delete orphaned/unowned sports cards across all sets.
// By default (`scans_only: true`) only deletes UUID-keyed scanned cards so
// imported CSV checklists stay intact; pass `scans_only: false` to purge ALL
// unowned sports cards across every set.
router.post('/sets/cleanup', async (req, res) => {
  try {
    const scansOnly = req.body?.scans_only !== false;
    const result = await db.withTransaction(async () => {
      const scanFilter = scansOnly
        ? `AND id GLOB 'sports-????????-????-????-????-????????????'`
        : '';
      const del = await db.run(
        `DELETE FROM card_cache
          WHERE game = 'sports'
            ${scanFilter}
            AND NOT EXISTS (SELECT 1 FROM collection c WHERE c.card_id = card_cache.id)
            AND NOT EXISTS (SELECT 1 FROM card_list_items li WHERE li.card_id = card_cache.id)`
      );
      const setsRemoved = await pruneEmptySportsSets();
      return { cards_removed: del?.changes || 0, sets_removed: setsRemoved };
    });
    res.json(result);
  } catch (err) {
    console.error('Sports sets cleanup failed:', err.message);
    res.status(500).json({ error: 'Failed to clean up sports sets.' });
  }
});

// Delete all unowned cards in a specific sports set (and prune the set if empty).
router.delete('/sets/:setId/unowned', async (req, res) => {
  try {
    const setId = cleanText(req.params.setId, 80);
    const result = await db.withTransaction(async () => {
      const del = await db.run(
        `DELETE FROM card_cache
          WHERE game = 'sports' AND LOWER(set_id) = LOWER(?)
            AND NOT EXISTS (SELECT 1 FROM collection c WHERE c.card_id = card_cache.id)
            AND NOT EXISTS (SELECT 1 FROM card_list_items li WHERE li.card_id = card_cache.id)`,
        [setId]
      );
      const setsRemoved = await pruneEmptySportsSets();
      return { cards_removed: del?.changes || 0, sets_removed: setsRemoved };
    });
    res.json(result);
  } catch (err) {
    console.error('Delete unowned sports set cards failed:', err.message);
    res.status(500).json({ error: 'Failed to remove missing cards from set.' });
  }
});

// Delete a sports set when no collection rows reference it.
router.delete('/sets/:setId', async (req, res) => {
  try {
    const setId = cleanText(req.params.setId, 80);
    const owned = await db.get(
      `SELECT COUNT(*) AS n
         FROM collection c JOIN card_cache cc ON cc.id = c.card_id
        WHERE cc.game = 'sports' AND LOWER(cc.set_id) = LOWER(?)`,
      [setId]
    );
    if (owned && owned.n > 0) {
      return res.status(409).json({
        error: `This set still has ${owned.n} owned card(s) in collection. Remove them first or use "Remove Missing" instead.`,
      });
    }
    const result = await db.withTransaction(async () => {
      const del = await db.run(
        `DELETE FROM card_cache WHERE game = 'sports' AND LOWER(set_id) = LOWER(?)`,
        [setId]
      );
      const setsRemoved = await pruneEmptySportsSets();
      return { cards_removed: del?.changes || 0, sets_removed: setsRemoved };
    });
    res.json(result);
  } catch (err) {
    console.error('Delete sports set failed:', err.message);
    res.status(500).json({ error: 'Failed to delete sports set.' });
  }
});

// Delete a single unowned sports card from card_cache (so it no longer shows as Missing in Browse).
router.delete('/cards/:cardId', async (req, res) => {
  try {
    const cardId = cleanText(req.params.cardId, 128);
    const card = await db.get(`SELECT id FROM card_cache WHERE id = ? AND game = 'sports'`, [cardId]);
    if (!card) return res.status(404).json({ error: 'Sports card not found.' });
    const owned = await db.get(`SELECT COUNT(*) AS n FROM collection WHERE card_id = ?`, [cardId]);
    if (owned && owned.n > 0) {
      return res.status(409).json({ error: 'Cannot remove a card that is still in a collection.' });
    }
    await db.withTransaction(async () => {
      await db.run(`DELETE FROM card_cache WHERE id = ? AND game = 'sports'`, [cardId]);
      await pruneEmptySportsSets();
    });
    res.json({ deleted: cardId });
  } catch (err) {
    console.error('Delete sports cache card failed:', err.message);
    res.status(500).json({ error: 'Failed to remove sports card.' });
  }
});

// Build a readable display set name from CardSight releaseName + setName + year.
function formatCardsightSetName({ year, releaseName, setName }) {
  const y = cleanText(year, 10).replace(/[^0-9-]/g, '');
  const rel = cleanText(releaseName, 120);
  const sub = cleanText(setName, 120);
  const parts = [];
  if (y && rel && !rel.includes(y)) parts.push(y);
  if (rel) parts.push(rel);
  if (sub && !/^base(\s+set)?$/i.test(sub) && !rel.toLowerCase().includes(sub.toLowerCase())) {
    parts.push(sub);
  }
  return parts.join(' ').slice(0, 140) || sub || rel || 'Sports Set';
}

// Route all CardSight API calls through the shared process-wide rate limiter
// (high priority, ahead of cardArt.js thumbnail proxies).
function cardsightFetch(url, options, { maxRetries = 4 } = {}) {
  return sharedCardsightFetch(url, options, { fetchFn: fetchImpl, priority: 'high', maxRetries });
}

// Extract CardSight UUID from `/api/card-art/cardsight/<uuid>.jpg?...`.
const CARDSIGHT_ART_UUID_RE = /\/api\/card-art\/cardsight\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jpg/i;
function extractCardsightIdFromImageUrl(imageUrl) {
  const m = CARDSIGHT_ART_UUID_RE.exec(String(imageUrl || ''));
  return m ? m[1] : '';
}

// Bulk-fetch raw base market prices via POST /v1/pricing/ (up to 100 UUIDs per request).
// Best-effort: returns Map<csCardId, price> for every card with a positive price.
async function bulkPriceCardsightIds(csIds, { baseUrl, apiKey }) {
  const priceByCsId = new Map();
  const uniqueIds = [...new Set((csIds || []).filter(Boolean))];
  const PRICE_BATCH = 100;
  for (let offset = 0; offset < uniqueIds.length; offset += PRICE_BATCH) {
    const batchIds = uniqueIds.slice(offset, offset + PRICE_BATCH);
    try {
      const pResp = await cardsightFetch(`${baseUrl}/v1/pricing/`, {
        method: 'POST',
        headers: {
          'X-API-Key': apiKey,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({
          card_ids: batchIds,
          parallel_id: null,
          grade_id: null,
          limit: 10,
        }),
        signal: AbortSignal.timeout(20000),
      });
      if (!pResp.ok) {
        if (pResp.status === 429) break;
        continue;
      }
      const pData = await pResp.json();
      for (const item of (pData?.results || [])) {
        if (!item?.success || !item?.card_id) continue;
        const rawRecords = Array.isArray(item.data?.raw?.records) ? item.data.raw.records : [];
        const summary = summarizePricingRecords(rawRecords);
        if (summary.price != null && summary.price > 0) {
          priceByCsId.set(item.card_id, {
            price: summary.price,
            suspect: !!summary.suspect,
            suspectReason: summary.suspectReason || '',
          });
        }
      }
    } catch {
      // Ignore transient pricing failures so the caller still gets partial results.
    }
  }
  return priceByCsId;
}

// Search CardSight's catalog for sets (and releases -> sets) to import as Browse checklists.
router.get('/cardsight/sets', async (req, res) => {
  const apiKey = cleanText(process.env.CARDSIGHT_API_KEY, 200);
  if (!apiKey) {
    return res.status(503).json({ error: 'CARDSIGHT_API_KEY is not configured on the server.' });
  }
  const q = cleanText(req.query.q, 160);
  if (q.length < 2) {
    return res.status(400).json({ error: 'Enter at least 2 characters to search CardSight sets.' });
  }
  const sport = cleanText(req.query.sport, 40);
  const year = cleanText(req.query.year, 10).replace(/[^0-9-]/g, '');
  const baseUrl = (cleanText(process.env.CARDSIGHT_BASE_URL, 200) || CARDSIGHT_DEFAULT_BASE).replace(/\/+$/, '');
  const seg = CARDSIGHT_SEGMENTS[sport.toLowerCase()] || '';

  try {
    const out = [];
    const seen = new Set();
    const pushSet = (s) => {
      const id = cleanText(s?.id, 80);
      if (!id || seen.has(id)) return;
      seen.add(id);
      const releaseName = cleanText(s.releaseName || s.release_name || '', 120);
      const setName = cleanText(s.name || s.setName || '', 120);
      const relYear = cleanText(s.releaseYear || s.year || year, 10);
      out.push({
        id,
        name: setName,
        release_name: releaseName,
        year: relYear,
        card_count: Number(s.cardCount ?? s.card_count ?? 0) || 0,
        display_name: formatCardsightSetName({ year: relYear, releaseName, setName }),
      });
    };

    // 1. Search releases matching q and pull their sets (most users type a
    // release name like "2024 Topps Series 1" or "2019 Topps").
    const relQs = new URLSearchParams({ q, type: 'release', take: '6' });
    if (seg) relQs.set('segment', seg);
    if (year && /^\d{4}$/.test(year)) relQs.set('year', year);
    const relResp = await cardsightFetch(`${baseUrl}/v1/catalog/search?${relQs.toString()}`, {
      headers: { 'X-API-Key': apiKey },
      signal: AbortSignal.timeout(15000),
    });
    if (relResp.ok) {
      const relData = await relResp.json();
      const relResults = Array.isArray(relData?.results) ? relData.results : [];
      for (const rel of relResults.slice(0, 3)) {
        const relId = cleanText(rel?.id, 80);
        if (!relId) continue;
        const setsResp = await cardsightFetch(`${baseUrl}/v1/catalog/sets?releaseId=${encodeURIComponent(relId)}&take=30`, {
          headers: { 'X-API-Key': apiKey },
          signal: AbortSignal.timeout(15000),
        });
        if (setsResp.ok) {
          const setsData = await setsResp.json();
          for (const s of (setsData?.sets || [])) pushSet(s);
        }
      }
    }

    // 2. Also search sets directly (for insert/subset names like "Topps Chrome Refractor").
    const setQs = new URLSearchParams({ q, type: 'set', take: '20' });
    if (seg) setQs.set('segment', seg);
    if (year && /^\d{4}$/.test(year)) setQs.set('year', year);
    const setResp = await cardsightFetch(`${baseUrl}/v1/catalog/search?${setQs.toString()}`, {
      headers: { 'X-API-Key': apiKey },
      signal: AbortSignal.timeout(15000),
    });
    if (setResp.ok) {
      const setData = await setResp.json();
      for (const s of (setData?.results || [])) pushSet(s);
    }

    // Put Base Set / larger sets near the top for convenience.
    out.sort((a, b) => (b.card_count || 0) - (a.card_count || 0) || a.display_name.localeCompare(b.display_name));
    res.json({ sets: out.slice(0, 40) });
  } catch (err) {
    console.error('CardSight set search failed:', err.message);
    res.status(502).json({ error: 'Could not search CardSight sets right now.' });
  }
});

// Import an entire set checklist directly from CardSight into card_cache + sets
// so it appears immediately in Browse (Set Completion) with owned/missing tracking.
router.post('/sets/import-cardsight', async (req, res) => {
  const apiKey = cleanText(process.env.CARDSIGHT_API_KEY, 200);
  if (!apiKey) {
    return res.status(503).json({ error: 'CARDSIGHT_API_KEY is not configured on the server.' });
  }
  const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
  const csSetId = cleanText(req.body?.cardsight_set_id, 80);
  if (!UUID_RE.test(csSetId)) {
    return res.status(400).json({ error: 'A valid CardSight set ID is required.' });
  }
  const sportRaw = cleanText(req.body?.sport, 40);
  const sport = VALID_SPORTS.find(s => s.toLowerCase() === sportRaw.toLowerCase()) || 'Baseball';
  const baseUrl = (cleanText(process.env.CARDSIGHT_BASE_URL, 200) || CARDSIGHT_DEFAULT_BASE).replace(/\/+$/, '');

  try {
    const cards = [];
    const PAGE = 100;
    const MAX_PAGES = 15; // up to 1,500 cards per set
    let skip = 0;
    let totalCount = null;

    for (let page = 0; page < MAX_PAGES; page += 1) {
      const resp = await cardsightFetch(
        `${baseUrl}/v1/catalog/sets/${encodeURIComponent(csSetId)}/cards?take=${PAGE}&skip=${skip}`,
        {
          headers: { 'X-API-Key': apiKey },
          signal: AbortSignal.timeout(20000),
        }
      );
      if (!resp.ok) {
        const detail = await resp.text().catch(() => `HTTP ${resp.status}`);
        return res.status(resp.status === 429 ? 429 : 502).json({
          error: `CardSight set fetch failed (${cleanText(detail, 140)})`,
        });
      }
      const data = await resp.json();
      const batch = Array.isArray(data?.cards) ? data.cards : [];
      if (totalCount == null && Number.isFinite(Number(data?.total_count))) {
        totalCount = Number(data.total_count);
      }
      cards.push(...batch);
      if (batch.length < PAGE || (totalCount != null && cards.length >= totalCount)) break;
      skip += PAGE;
    }

    if (!cards.length) {
      return res.status(404).json({ error: 'CardSight returned no cards for this set.' });
    }

    const first = cards[0];
    const year = cleanText(req.body?.year || first.releaseYear || '', 10).replace(/[^0-9-]/g, '');
    const setName = cleanText(req.body?.set_name, 140)
      || formatCardsightSetName({ year, releaseName: first.releaseName, setName: first.setName });
    const setId = `sports-${slugify(setName)}`;

    const csIds = cards
      .map(c => cleanText(c?.id, 80))
      .filter(id => UUID_RE.test(id));
    const priceByCsId = await bulkPriceCardsightIds(csIds, { baseUrl, apiKey });

    let pricedCount = 0;
    const imported = await db.withTransaction(async () => {
      let count = 0;
      for (let i = 0; i < cards.length; i += 1) {
        const c = cards[i];
        const player = cleanText(c.name, 120);
        if (!player) continue;
        const number = cleanText(c.number || '', 40).replace(/^#/, '');
        const numSlug = slugify(number || `row-${i + 1}`);
        const cardId = `${setId}-${numSlug}`;
        const attrs = Array.isArray(c.attributes) ? c.attributes.map(a => cleanText(a, 40)).filter(Boolean) : [];
        const parallels = Array.isArray(c.parallels)
          ? c.parallels
              .map(p => ({
                id: cleanText(p?.id, 80) || undefined,
                name: cleanText(p?.name, 60),
                numberedTo: Number(p?.numberedTo) > 0 ? Number(p.numberedTo) : undefined,
              }))
              .filter(p => p.name)
              .slice(0, 40)
          : [];
        const parallelsJson = parallels.length ? JSON.stringify(parallels) : '';
        const csCardId = UUID_RE.test(cleanText(c.id, 80)) ? cleanText(c.id, 80) : '';
        const imageUrl = csCardId ? `/api/card-art/cardsight/${encodeURIComponent(csCardId)}.jpg` : '';
        const priceEntry = csCardId && priceByCsId.has(csCardId) ? priceByCsId.get(csCardId) : null;
        const priceTrend = priceEntry ? priceEntry.price : 0;
        const priceSuspect = priceEntry?.suspect ? 1 : 0;
        const priceSuspectReason = priceEntry?.suspectReason || '';
        if (priceTrend > 0) pricedCount += 1;

        await db.run(
          `INSERT INTO card_cache (
             id, name, supertype, subtypes, types, rarity, set_id, set_name, number,
             image_url, price_trend, price_currency, price_suspect, price_suspect_reason, game, language, parallels_json
           ) VALUES (?, ?, ?, ?, ?, 'Base', ?, ?, ?, ?, ?, 'USD', ?, ?, 'sports', 'English', ?)
           ON CONFLICT(id) DO UPDATE SET
             name = excluded.name,
             supertype = excluded.supertype,
             subtypes = excluded.subtypes,
             types = excluded.types,
             set_name = excluded.set_name,
             number = excluded.number,
             image_url = COALESCE(NULLIF(card_cache.image_url, ''), excluded.image_url),
             price_trend = CASE WHEN excluded.price_trend > 0 THEN excluded.price_trend ELSE card_cache.price_trend END,
             price_suspect = CASE WHEN excluded.price_trend > 0 THEN excluded.price_suspect ELSE card_cache.price_suspect END,
             price_suspect_reason = CASE WHEN excluded.price_trend > 0 THEN excluded.price_suspect_reason ELSE card_cache.price_suspect_reason END,
             parallels_json = CASE WHEN excluded.parallels_json <> '' THEN excluded.parallels_json ELSE card_cache.parallels_json END`,
          [
            cardId, player, sport, JSON.stringify(attrs), JSON.stringify([sport]),
            setId, setName, number, imageUrl, priceTrend, priceSuspect, priceSuspectReason, parallelsJson,
          ]
        );
        count += 1;
      }
      await upsertSportsSet({ setId, setName, sport, year });
      return count;
    });

    res.status(201).json({
      set_id: setId,
      set_name: setName,
      imported,
      priced: pricedCount,
      total: totalCount ?? imported,
    });
  } catch (err) {
    console.error('CardSight set import failed:', err.message);
    res.status(502).json({ error: 'Failed to import set from CardSight.' });
  }
});

// Refresh CardSight market prices for every card in an imported Sports set.
router.post('/sets/:setId/refresh-prices', async (req, res) => {
  const apiKey = cleanText(process.env.CARDSIGHT_API_KEY, 200);
  if (!apiKey) {
    return res.status(503).json({ error: 'CARDSIGHT_API_KEY is not configured on the server.' });
  }
  const setId = cleanText(req.params.setId, 140);
  if (!setId) return res.status(400).json({ error: 'Invalid set id.' });
  const baseUrl = (cleanText(process.env.CARDSIGHT_BASE_URL, 200) || CARDSIGHT_DEFAULT_BASE).replace(/\/+$/, '');

  try {
    const rows = await db.all(
      `SELECT id, name, set_name, number, image_url, supertype
         FROM card_cache
        WHERE game = 'sports' AND LOWER(set_id) = LOWER(?)`,
      [setId]
    );
    if (!rows.length) {
      return res.status(404).json({ error: 'Sports set not found.' });
    }

    const csIdByCardId = new Map();
    for (const r of rows) {
      const csId = extractCardsightIdFromImageUrl(r.image_url);
      if (csId) csIdByCardId.set(r.id, csId);
    }

    const priceByCsId = await bulkPriceCardsightIds([...csIdByCardId.values()], { baseUrl, apiKey });
    let priced = 0;
    await db.withTransaction(async () => {
      for (const [cardId, csId] of csIdByCardId) {
        const entry = priceByCsId.get(csId);
        if (entry && entry.price > 0) {
          await db.run(
            `UPDATE card_cache SET price_trend = ?, price_currency = 'USD', price_suspect = ?, price_suspect_reason = ? WHERE id = ?`,
            [entry.price, entry.suspect ? 1 : 0, entry.suspectReason || '', cardId]
          );
          priced += 1;
        }
      }
    });

    res.json({ set_id: setId, total: rows.length, priced });
  } catch (err) {
    console.error('Sports set price refresh failed:', err.message);
    res.status(502).json({ error: 'Failed to refresh sports set prices.' });
  }
});

// Batch-refresh CardSight market prices for all sports cards owned by the current user.
router.post('/prices/refresh-owned', async (req, res) => {
  const apiKey = cleanText(process.env.CARDSIGHT_API_KEY, 200);
  if (!apiKey) {
    return res.status(503).json({ error: 'CARDSIGHT_API_KEY is not configured on the server.' });
  }
  const baseUrl = (cleanText(process.env.CARDSIGHT_BASE_URL, 200) || CARDSIGHT_DEFAULT_BASE).replace(/\/+$/, '');

  try {
    const rows = await db.all(
      `SELECT DISTINCT cc.id, cc.name, cc.set_name, cc.number, cc.image_url, cc.supertype, cc.rarity
         FROM collection c
         JOIN card_cache cc ON cc.id = c.card_id
        WHERE c.user_id = ? AND c.list_type = 'collection' AND cc.game = 'sports'`,
      [req.user.id]
    );
    if (!rows.length) {
      return res.json({ total: 0, priced: 0 });
    }

    const withCsId = [];
    const withoutCsId = [];
    for (const r of rows) {
      const csId = extractCardsightIdFromImageUrl(r.image_url);
      if (csId) withCsId.push({ row: r, csId });
      else withoutCsId.push(r);
    }

    const updates = new Map();
    if (withCsId.length) {
      const priceByCsId = await bulkPriceCardsightIds(withCsId.map(x => x.csId), { baseUrl, apiKey });
      for (const { row, csId } of withCsId) {
        const entry = priceByCsId.get(csId);
        if (entry && entry.price > 0) updates.set(row.id, entry);
      }
    }

    // For photo-scanned sports cards without a CardSight UUID in image_url,
    // look up up to 40 via CardSight catalog/pricing search (rate-limited).
    for (const row of withoutCsId.slice(0, 40)) {
      const result = await lookupCardSightPrice({
        player: row.name,
        setName: row.set_name,
        number: row.number,
        parallel: row.rarity && row.rarity !== 'Base' ? row.rarity : '',
        sport: row.supertype || '',
        apiKey,
      });
      if (result?.price != null && result.price > 0) {
        updates.set(row.id, {
          price: result.price,
          suspect: !!result.suspect,
          suspectReason: result.suspectReason || '',
        });
      }
    }

    await db.withTransaction(async () => {
      for (const [cardId, entry] of updates) {
        await db.run(
          `UPDATE card_cache SET price_trend = ?, price_currency = 'USD', price_suspect = ?, price_suspect_reason = ? WHERE id = ?`,
          [entry.price, entry.suspect ? 1 : 0, entry.suspectReason || '', cardId]
        );
      }
    });

    res.json({ total: rows.length, priced: updates.size });
  } catch (err) {
    console.error('Owned sports price refresh failed:', err.message);
    res.status(502).json({ error: 'Failed to refresh owned sports card prices.' });
  }
});

module.exports = router;
