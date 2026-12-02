'use strict';

// Fallback visual identification for TCG cards not present in the local cvScan
// catalog. Tries CardSight first (for games CardSight supports: Pokémon, MTG,
// One Piece), then falls back to Gemini Vision (for all other TCGs like SWU /
// Lorcana, or whenever CardSight misses). Finally resolves the identified
// { name, set, number } through Bindarr's native TCG provider (Scryfall,
// TCGdex/Pokémon API, SWUDB, Lorcast, etc.) so returned candidates carry real
// TCG metadata and native TCG pricing.

const cardApi = require('./cardApi');
const { cardsightFetch } = require('./cardsightRateLimit');
const { sameNumber } = require('./setCatalogueMatch');

const CARDSIGHT_DEFAULT_BASE = 'https://api.cardsight.ai';
const CARDSIGHT_TCG_GAMES = new Set(['pokemon', 'mtg', 'onepiece']);
const DEFAULT_GEMINI_MODEL = 'gemini-2.5-flash';

const GAME_LABELS = {
  pokemon: 'Pokémon TCG',
  mtg: 'Magic: The Gathering',
  swu: 'Star Wars: Unlimited',
  lorcana: 'Disney Lorcana',
  onepiece: 'One Piece Card Game',
  yugioh: 'Yu-Gi-Oh!',
  riftbound: 'Riftbound',
};

const cleanText = (v, max = 160) => String(v == null ? '' : v).trim().slice(0, max);

function cleanCollectorNumber(raw) {
  const s = cleanText(raw, 40).replace(/^#/, '');
  if (!s) return '';
  // Strip "/198" denominator (e.g. "042/198" -> "042" or "42")
  const slash = s.indexOf('/');
  return (slash > 0 ? s.slice(0, slash) : s).trim();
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
      try {
        return JSON.parse(candidate.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}

async function identifyWithCardSight({ imageBuf, apiKey }) {
  const baseUrl = (cleanText(process.env.CARDSIGHT_BASE_URL, 200) || CARDSIGHT_DEFAULT_BASE).replace(/\/+$/, '');
  const form = new FormData();
  const blob = new Blob([imageBuf], { type: 'image/jpeg' });
  form.append('image', blob, 'card.jpg');

  const resp = await cardsightFetch(`${baseUrl}/v1/identify/card`, {
    method: 'POST',
    headers: { 'X-API-Key': apiKey },
    body: form,
    signal: AbortSignal.timeout(20000),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => `HTTP ${resp.status}`);
    return { ok: false, reason: `CardSight HTTP ${resp.status}: ${cleanText(errText, 100)}` };
  }
  const data = await resp.json().catch(() => null);
  const detections = Array.isArray(data?.detections) ? data.detections : [];
  const top = detections.find(d => d?.card && cleanText(d.card.name, 120)) || null;
  if (!top) {
    return { ok: false, reason: 'CardSight returned no card match' };
  }
  const c = top.card;
  return {
    ok: true,
    provider: 'cardsight',
    identified: {
      name: cleanText(c.name, 140),
      set_code: cleanText(c.setCode || c.set_code || '', 24),
      set_name: cleanText(c.setName || c.set_name || c.releaseName || '', 120),
      number: cleanCollectorNumber(c.number),
      confidence: cleanText(top.confidence, 16).toLowerCase() || 'medium',
    },
  };
}

async function identifyWithGemini({ imageBuf, game, apiKey }) {
  const model = cleanText(process.env.GEMINI_VISION_MODEL, 80) || DEFAULT_GEMINI_MODEL;
  const gameLabel = GAME_LABELS[game] || game || 'Trading Card Game';
  const prompt = [
    `You are identifying a physical ${gameLabel} card from a photo.`,
    'Return ONLY a JSON object with these exact keys:',
    '{"name":"exact printed card name","set_code":"short set code printed on the card if visible (e.g. FDN, SV01, SOR, TFC) else empty string","set_name":"set name if visible/known else empty string","number":"collector number without denominator (e.g. 142 from 142/198) else empty string","confidence":"high|medium|low"}',
    'Rules: Do not guess if unreadable; leave unknown fields as empty string. Return raw JSON only.',
  ].join('\n');

  const isThinkingModel = /^gemini-(2\.5|3)/i.test(model);
  const body = {
    contents: [{
      role: 'user',
      parts: [
        { text: prompt },
        { inlineData: { mimeType: 'image/jpeg', data: imageBuf.toString('base64') } },
      ],
    }],
    generationConfig: {
      temperature: 0.1,
      responseMimeType: 'application/json',
      ...(isThinkingModel ? { thinkingConfig: { thinkingBudget: 0 } } : {}),
    },
  };

  const url = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent?key=${encodeURIComponent(apiKey)}`;
  const resp = await fetch(url, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  if (!resp.ok) {
    const errText = await resp.text().catch(() => `HTTP ${resp.status}`);
    return { ok: false, reason: `Gemini HTTP ${resp.status}: ${cleanText(errText, 100)}` };
  }
  const data = await resp.json().catch(() => null);
  const text = data?.candidates?.[0]?.content?.parts?.map(p => p.text || '').join('\n') || '';
  const parsed = extractJsonObject(text);
  const name = cleanText(parsed?.name, 140);
  if (!name) {
    return { ok: false, reason: 'Gemini returned no card name' };
  }
  return {
    ok: true,
    provider: 'gemini',
    identified: {
      name,
      set_code: cleanText(parsed?.set_code, 24),
      set_name: cleanText(parsed?.set_name, 120),
      number: cleanCollectorNumber(parsed?.number),
      confidence: ['high', 'medium', 'low'].includes(String(parsed?.confidence || '').toLowerCase())
        ? String(parsed.confidence).toLowerCase()
        : 'medium',
    },
  };
}

function normStr(s) {
  return String(s || '').toLowerCase().replace(/[^a-z0-9]/g, '');
}

function rankNativeCards(cards, ident) {
  const wantName = normStr(ident.name);
  const wantSetCode = normStr(ident.set_code);
  const wantSetName = normStr(ident.set_name);
  const wantNum = ident.number;

  const scored = cards.map(card => {
    let pts = 0;
    const cName = normStr(card.name);
    const cSetId = normStr(String(card.set_id || '').replace(/^(mtg|lorcana|swu|onepiece|yugioh|riftbound)-/i, ''));
    const cSetName = normStr(card.set_name);
    const numMatch = !!wantNum && sameNumber(card.number, wantNum);
    const setMatch = (!!wantSetCode && (cSetId === wantSetCode || cSetName.includes(wantSetCode)))
      || (!!wantSetName && (cSetName.includes(wantSetName) || wantSetName.includes(cSetName)));

    if (wantName && cName === wantName) pts += 40;
    else if (wantName && (cName.includes(wantName) || wantName.includes(cName))) pts += 20;
    if (numMatch) pts += 35;
    if (setMatch) pts += 25;

    return { card, pts, exact: numMatch && (setMatch || !wantSetCode) };
  });

  scored.sort((a, b) => b.pts - a.pts);
  return scored;
}

async function resolveToNativeTcgCards({ ident, game, lang, tcgApiKey }) {
  const api = await cardApi.apiForGame(game, lang);
  if (!api || typeof api.searchCards !== 'function') return [];

  const attempts = [];
  if (ident.name && ident.number && ident.set_code) {
    attempts.push({ name: ident.name, number: ident.number, set: ident.set_code });
  }
  if (ident.name && ident.number && ident.set_name && ident.set_name !== ident.set_code) {
    attempts.push({ name: ident.name, number: ident.number, set: ident.set_name });
  }
  if (ident.name && ident.number) {
    attempts.push({ name: ident.name, number: ident.number });
  }
  if (ident.name && ident.set_code) {
    attempts.push({ name: ident.name, set: ident.set_code });
  }
  if (ident.name) {
    attempts.push({ name: ident.name, allPrints: true });
  }

  let found = [];
  for (const params of attempts) {
    try {
      const res = await api.searchCards({
        ...params,
        lang,
        apiKey: tcgApiKey || '',
        page: 1,
        limit: 8,
      });
      const list = Array.isArray(res?.cards) ? res.cards : [];
      if (list.length > 0) {
        found = list;
        break;
      }
    } catch {
      // Try next broader query
    }
  }

  if (!found.length) return [];
  const ranked = rankNativeCards(found, ident).slice(0, 8);
  return ranked.map((entry, idx) => ({
    card: entry.card,
    cardId: entry.card.id,
    name: entry.card.name,
    set: entry.card.set_id || '',
    number: entry.card.number || '',
    score: idx === 0
      ? (entry.exact ? 0.85 : 0.72)
      : Math.max(0.55, 0.68 - idx * 0.03),
    exact: entry.exact,
  }));
}

async function identifyTcgCard({ imageBuf, game, lang = 'en', tcgApiKey = '' }) {
  if (!imageBuf || !imageBuf.length) return null;
  const geminiKey = cleanText(process.env.GEMINI_API_KEY, 200);

  // Reserve CardSight's 750/month free-tier quota exclusively for Sports cards
  // and pricing; use Gemini Vision directly for TCG notInCatalog fallbacks.
  let identResult = null;
  const errors = [];

  if (geminiKey) {
    try {
      const gem = await identifyWithGemini({ imageBuf, game, apiKey: geminiKey });
      if (gem.ok) identResult = gem;
      else errors.push(gem.reason);
    } catch (err) {
      errors.push(`Gemini error: ${err.message}`);
    }
  } else {
    errors.push('GEMINI_API_KEY not configured');
  }

  if (!identResult) {
    return { ok: false, candidates: [], errors };
  }

  const candidates = await resolveToNativeTcgCards({
    ident: identResult.identified,
    game,
    lang,
    tcgApiKey,
  });

  return {
    ok: candidates.length > 0,
    provider: identResult.provider,
    identified: identResult.identified,
    candidates,
    errors,
  };
}

module.exports = { identifyTcgCard, CARDSIGHT_TCG_GAMES };
