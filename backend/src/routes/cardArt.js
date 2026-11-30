const express = require('express');
const db = require('../db');
const cardArt = require('../cardArt');
const { cardsightFetch } = require('../utils/cardsightRateLimit');
const { authenticateToken, requireAdmin } = require('../middleware/auth');
const { sendFileAt } = require('../utils/sendFileAt');

const router = express.Router();

// Reads are unauthenticated on purpose. A shared collection (/api/shared/:token)
// is a public page that renders card images, so gating art behind a session would
// break exactly the view that has no session. Nothing here is user data: it is
// card art, keyed by a public card id.

// Which cards have art. Fetched once by the frontend so a grid of 500 cards does
// not fire 500 speculative image requests to find out.
router.get('/index', (req, res) => {
  try {
    res.set('Cache-Control', 'public, max-age=0, must-revalidate');
    res.json({ ids: cardArt.listIds() });
  } catch (error) {
    console.error('Failed to list card art:', error.message);
    res.json({ ids: [] }); // a broken index must not blank every card image
  }
});

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const CARDSIGHT_DEFAULT_BASE = 'https://api.cardsight.ai';

// Live proxy for CardSight AI card images (free on all tiers, never stored on
// disk per CardSight TOS Section 3(b)/(c)). If CARDSIGHT_API_KEY is unset or
// CardSight has no image for this card, seamlessly falls back to the user's own
// saved cropped photo (`?fallback=<cardArtId>`).
router.get('/cardsight/:csId.jpg', async (req, res) => {
  const csId = String(req.params.csId || '').trim();
  const fallbackId = String(req.query.fallback || '').trim();
  const serveFallback = () => {
    const file = fallbackId ? cardArt.resolve(fallbackId) : null;
    if (!file) return res.status(404).json({ error: 'No art for this card' });
    res.set('Cache-Control', 'public, max-age=0, must-revalidate');
    return sendFileAt(res, file);
  };

  if (!UUID_RE.test(csId)) return serveFallback();
  const apiKey = String(process.env.CARDSIGHT_API_KEY || '').trim();
  if (!apiKey) return serveFallback();

  const baseUrl = String(process.env.CARDSIGHT_BASE_URL || CARDSIGHT_DEFAULT_BASE).trim().replace(/\/+$/, '');
  try {
    const upstream = await cardsightFetch(
      `${baseUrl}/v1/images/cards/${encodeURIComponent(csId)}?format=raw`,
      {
        headers: { 'X-API-Key': apiKey },
        signal: AbortSignal.timeout(15000),
      },
      { priority: 'low', maxRetries: 1 }
    );
    if (!upstream.ok) {
      if (upstream.status !== 404) {
        console.warn(`CardSight image proxy HTTP ${upstream.status} for ${csId}; using fallback photo`);
      }
      return serveFallback();
    }
    const contentType = upstream.headers.get('content-type') || 'image/jpeg';
    if (!contentType.startsWith('image/')) return serveFallback();
    const buf = Buffer.from(await upstream.arrayBuffer());
    if (!buf.length) return serveFallback();
    res.set('Content-Type', contentType);
    res.set('Cache-Control', 'public, max-age=86400');
    return res.send(buf);
  } catch {
    return serveFallback();
  }
});

// The art itself. must-revalidate rather than a long max-age: replacing art is a
// normal thing to do here, and a stale year-long cache would hide the fix.
router.get('/:cardId.png', (req, res) => {
  const file = cardArt.resolve(req.params.cardId);
  if (!file) return res.status(404).json({ error: 'No art for this card' });
  res.set('Cache-Control', 'public, max-age=0, must-revalidate');
  sendFileAt(res, file);
});

// Everything below changes files on disk. Admin-only: the art is instance-wide
// and shown to every user (and on public share pages), so a member replacing it
// would be editing what everybody else sees.
router.use(authenticateToken, requireAdmin);

// The upload's own parser, here behind the admin gate rather than in server.js:
// this router sits above the /api gate, so a parser there would read anyone's
// body before they signed in. The image is up to cardArt.MAX_UPLOAD_BYTES, which
// base64 inflates by a third, and the global 1 MB limit used to refuse anything
// over about 786 KB of it.
const artJson = express.json({ limit: Math.ceil(cardArt.MAX_UPLOAD_BYTES * 4 / 3) + 64 * 1024 });
function parseArt(req, res, next) {
  artJson(req, res, (err) => {
    if (!err) return next();
    if (err.type === 'entity.too.large') {
      return res.status(413).json({ error: `That image is over ${Math.round(cardArt.MAX_UPLOAD_BYTES / (1024 * 1024))} MB.` });
    }
    return res.status(400).json({ error: 'Could not read that upload.' });
  });
}

// Upload art for a card. Body: { image: "data:image/png;base64,..." }.
router.post('/:cardId', parseArt, async (req, res) => {
  const { cardId } = req.params;
  if (!cardArt.isValidId(cardId)) {
    return res.status(400).json({ error: 'Invalid card id' });
  }
  try {
    // Only cards the instance actually knows about. Without this the endpoint is
    // an open write-anything-shaped-like-an-id bucket, and the art would never be
    // displayed anyway since nothing references that id.
    const known = await db.get(`SELECT id FROM card_cache WHERE id = ?`, [cardId]);
    if (!known) return res.status(404).json({ error: 'Unknown card' });

    const raw = String(req.body?.image || '');
    const b64 = raw.startsWith('data:') ? raw.slice(raw.indexOf(',') + 1) : raw;
    if (!b64) return res.status(400).json({ error: 'No image supplied' });

    const buffer = Buffer.from(b64, 'base64');
    const saved = await cardArt.save(cardId, buffer);
    res.json({ success: true, url: `/api/card-art/${cardId}.png`, ...saved });
  } catch (error) {
    console.error('Card art upload failed:', error.message);
    // The sharp/decoder detail stays in the log: it names internals, not anything
    // the uploader can act on.
    res.status(400).json({ error: 'Could not read that image' });
  }
});

// Drop this instance's copy, falling back to bundled art if the repo has some.
router.delete('/:cardId', (req, res) => {
  try {
    const removed = cardArt.remove(req.params.cardId);
    if (!removed) return res.status(404).json({ error: 'No uploaded art for this card' });
    res.json({ success: true, hasBundled: !!cardArt.resolve(req.params.cardId) });
  } catch (error) {
    console.error('Card art delete failed:', error.message);
    res.status(500).json({ error: 'Could not remove that art' });
  }
});

module.exports = router;
