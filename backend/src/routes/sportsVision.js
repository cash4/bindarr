// Sports card Vision-AI identification (Gemini) and custom card creation.
//
// POST /api/sports/identify — sends cropped front (and optional back) card
//   photos to Gemini Vision and returns structured sports-card metadata.
// POST /api/sports/cards    — saves a sports card into card_cache (with
//   captured front/back art in card-art/) and files the copy in collection.
// GET  /api/sports/status   — reports whether GEMINI_API_KEY is configured.
'use strict';

const crypto = require('crypto');
const express = require('express');
const db = require('../db');
const cardArt = require('../cardArt');
const { readQuantity } = require('../utils/requestBounds');
const { CONDITIONS, PRINTINGS, GRADERS } = require('./collection/shared');

const router = express.Router();

const DEFAULT_MODEL = 'gemini-3.8-flash';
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
  const parallel = cleanText(r.parallel, 80) || 'Base';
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
  '  "parallel": string ("Base" if standard, otherwise parallel/insert name),',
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

router.get('/status', (req, res) => {
  const model = cleanText(process.env.GEMINI_VISION_MODEL, 80) || DEFAULT_MODEL;
  res.json({ configured: !!cleanText(process.env.GEMINI_API_KEY, 200), model });
});

router.post('/identify', async (req, res) => {
  const apiKey = cleanText(process.env.GEMINI_API_KEY, 200);
  if (!apiKey) {
    return res.status(503).json({
      error: 'GEMINI_API_KEY is not configured on the server.',
      code: 'GEMINI_NOT_CONFIGURED',
    });
  }

  const front = parseDataUrl(req.body?.frontImage);
  if (!front) {
    return res.status(400).json({ error: 'A valid front card image (JPEG, PNG, or WebP) is required.' });
  }
  const back = req.body?.backImage ? parseDataUrl(req.body.backImage) : null;
  if (req.body?.backImage && !back) {
    return res.status(400).json({ error: 'Back card image must be a valid JPEG, PNG, or WebP.' });
  }

  const model = cleanText(process.env.GEMINI_VISION_MODEL, 80) || DEFAULT_MODEL;
  const parts = [
    { text: VISION_PROMPT },
    { inline_data: { mime_type: front.mimeType, data: front.base64 } },
  ];
  if (back) {
    parts.push({ inline_data: { mime_type: back.mimeType, data: back.base64 } });
  }

  try {
    const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
    const upstream = await fetchImpl(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        contents: [{ role: 'user', parts }],
        generationConfig: {
          temperature: 0.1,
          responseMimeType: 'application/json',
        },
      }),
      signal: AbortSignal.timeout(30000),
    });

    if (!upstream.ok) {
      const errBody = await upstream.json().catch(() => ({}));
      const detail = cleanText(errBody?.error?.message || `HTTP ${upstream.status}`, 200);
      const status = upstream.status === 429 ? 429 : 502;
      return res.status(status).json({ error: `Gemini Vision request failed: ${detail}` });
    }

    const payload = await upstream.json();
    const text = payload?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('') || '';
    const parsed = extractJsonObject(text);
    if (!parsed) {
      return res.status(502).json({ error: 'Gemini returned an unreadable response. Try a clearer photo.' });
    }

    res.json({ model, card: normalizeVisionCard(parsed, !!back) });
  } catch (err) {
    console.error('Sports Vision identify failed:', err.message);
    res.status(502).json({ error: 'Could not reach Gemini Vision API. Try again shortly.' });
  }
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
    const parallel = cleanText(body.parallel, 80) || 'Base';
    const serialNumber = cleanText(body.serial_number, 32);

    const parsedQty = readQuantity(body.quantity, { fallback: 1 });
    if (parsedQty.error) return res.status(400).json({ error: parsedQty.error });
    const qty = parsedQty.value;
    const condition = CONDITIONS.includes(body.condition) ? body.condition : 'Near Mint';
    const printing = PRINTINGS.includes(body.printing) ? body.printing : (parallel && parallel.toLowerCase() !== 'base' ? 'Holofoil' : 'Normal');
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

    const cardId = `sports-${crypto.randomUUID()}`;
    const setId = `sports-${slugify(setName)}`;

    let imageUrl = '';
    let imageUrlBack = null;
    if (body.frontImage) {
      const front = parseDataUrl(body.frontImage);
      if (!front) return res.status(400).json({ error: 'Invalid front image.' });
      await cardArt.save(cardId, front.buffer);
      imageUrl = `/api/card-art/${encodeURIComponent(cardId)}`;
    }
    if (body.backImage) {
      const back = parseDataUrl(body.backImage);
      if (!back) return res.status(400).json({ error: 'Invalid back image.' });
      const backId = `${cardId}_back`;
      await cardArt.save(backId, back.buffer);
      imageUrlBack = `/api/card-art/${encodeURIComponent(backId)}`;
    }

    const displayName = parallel && parallel !== 'Base' ? `${player} (${parallel})` : player;
    const ids = await db.withTransaction(async () => {
      await db.run(
        `INSERT INTO card_cache (
           id, name, supertype, subtypes, types, rarity, set_id, set_name, number,
           image_url, image_url_back, price_trend, price_currency, game, language
         ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'USD', 'sports', 'English')`,
        [
          cardId, displayName, sport, JSON.stringify(tags), JSON.stringify([sport]),
          parallel, setId, setName, number,
          imageUrl, imageUrlBack, marketValue || 0,
        ]
      );

      const inserted = [];
      for (let i = 0; i < qty; i += 1) {
        const r = await db.run(
          `INSERT INTO collection (
             card_id, user_id, quantity, condition, printing, language,
             purchase_price, market_value, grader, grade, cert_number, notes,
             list_type, game
           ) VALUES (?, ?, 1, ?, ?, 'English', ?, ?, ?, ?, ?, ?, 'collection', 'sports')`,
          [
            cardId, req.user.id, condition, printing,
            purchasePrice, marketValue, grader, grade, certNumber || null, notes,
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

module.exports = router;
