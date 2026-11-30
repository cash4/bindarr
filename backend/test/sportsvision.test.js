// Offline tests for Sports card Gemini Vision identification and custom card
// creation (routes/sportsVision.js). No network calls leave the machine.
const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');

const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bindarr-sportsvision-'));
const tmpDb = path.join(tmpDir, 'bindarr.db');
process.env.DB_PATH = tmpDb;

const express = require('express');
const http = require('http');
const db = require('../src/db');
const sportsRouter = require('../src/routes/sportsVision');

// Valid 1x1 transparent PNG.
const TINY_PNG = 'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';

async function main() {
  await db.initDb();
  const userId = (await db.run(
    `INSERT INTO users (username, password_hash, role, share_token) VALUES ('tester', 'x', 'admin', 'tok-t')`
  )).lastID;

  const app = express();
  app.use(express.json({ limit: '15mb' }));
  app.use((req, res, next) => { req.user = { id: userId, role: 'admin' }; next(); });
  app.use('/api/sports', sportsRouter);

  const server = http.createServer(app);
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  const base = `http://127.0.0.1:${server.address().port}/api/sports`;

  try {
    // 1. Unconfigured status and 503 guard.
    delete process.env.GEMINI_API_KEY;
    let r = await fetch(`${base}/status`);
    assert.strictEqual(r.status, 200);
    assert.strictEqual((await r.json()).configured, false);

    r = await fetch(`${base}/identify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frontImage: TINY_PNG }),
    });
    assert.strictEqual(r.status, 503);

    // 2. Stubbed Gemini Vision response.
    process.env.GEMINI_API_KEY = 'test-key';
    let capturedBody = null;
    sportsRouter._setFetch(async (url, opts) => {
      assert.ok(url.includes('generativelanguage.googleapis.com'));
      capturedBody = JSON.parse(opts.body);
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  sport: 'Baseball',
                  player: 'Shohei Ohtani',
                  year: '2024',
                  brand: 'Topps Chrome',
                  set_name: '2024 Topps Chrome Baseball',
                  number: '#17',
                  team: 'Los Angeles Dodgers',
                  parallel: 'Refractor',
                  serial_number: '17/99',
                  is_rookie: false,
                  is_auto: true,
                  is_relic: false,
                  notes: 'On-card auto',
                  confidence: 'high',
                }),
              }],
            },
          }],
        }),
      };
    });

    r = await fetch(`${base}/identify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frontImage: TINY_PNG, backImage: TINY_PNG }),
    });
    assert.strictEqual(r.status, 200);
    const idJson = await r.json();
    assert.strictEqual(capturedBody.contents[0].parts.length, 3, 'prompt + front + back');
    assert.strictEqual(idJson.card.player, 'Shohei Ohtani');
    assert.strictEqual(idJson.card.number, '17', 'leading # stripped');
    assert.strictEqual(idJson.card.is_auto, true);
    assert.strictEqual(idJson.card.confidence, 'high');
    assert.strictEqual(idJson.card.front_back_match, true);

    // 2b. Front/back mismatch must downgrade confidence to low.
    sportsRouter._setFetch(async () => ({
      ok: true,
      status: 200,
      json: async () => ({
        candidates: [{
          content: {
            parts: [{
              text: JSON.stringify({
                sport: 'Baseball',
                player: 'Shohei Ohtani',
                confidence: 'high',
                front_back_match: false,
                mismatch_reason: 'Front is Ohtani, back is Aaron Judge',
              }),
            }],
          },
        }],
      }),
    }));
    r = await fetch(`${base}/identify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frontImage: TINY_PNG, backImage: TINY_PNG }),
    });
    assert.strictEqual(r.status, 200);
    const mismatchJson = await r.json();
    assert.strictEqual(mismatchJson.card.front_back_match, false);
    assert.strictEqual(mismatchJson.card.confidence, 'low');
    assert.ok(mismatchJson.card.mismatch_reason.includes('Judge'));

    // 3. Create graded slab with front + back art and collection copy.
    r = await fetch(`${base}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ...idJson.card,
        quantity: 1,
        condition: 'Near Mint',
        printing: 'Holofoil',
        purchase_price: 50,
        market_value: 250,
        grader: 'PSA',
        grade: 10,
        cert_number: '12345678',
        frontImage: TINY_PNG,
        backImage: TINY_PNG,
      }),
    });
    assert.strictEqual(r.status, 201);
    const created = await r.json();
    assert.strictEqual(created.ids.length, 1);
    assert.ok(created.card_id.startsWith('sports-'));

    const cached = await db.get(`SELECT * FROM card_cache WHERE id = ?`, [created.card_id]);
    assert.strictEqual(cached.game, 'sports');
    assert.strictEqual(cached.supertype, 'Baseball');
    assert.ok(cached.image_url.startsWith('/api/card-art/sports-') && cached.image_url.endsWith('.png'));
    assert.ok(cached.image_url_back.endsWith('_back.png'));

    const rows = await db.all(`SELECT * FROM collection WHERE card_id = ? AND user_id = ?`, [created.card_id, userId]);
    assert.strictEqual(rows.length, 1);
    assert.strictEqual(rows[0].grader, 'PSA');
    assert.strictEqual(rows[0].grade, 10);

    // 4. Create multi-copy raw sports card without photos.
    r = await fetch(`${base}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sport: 'Basketball',
        player: 'Victor Wembanyama',
        year: '2023',
        brand: 'Panini',
        set_name: '2023-24 Panini Prizm',
        number: '136',
        is_rookie: true,
        quantity: 2,
      }),
    });
    assert.strictEqual(r.status, 201);
    const multi = await r.json();
    assert.strictEqual(multi.ids.length, 2);
    assert.strictEqual(rows[0].market_value, 250);

    // 5. Import CSV checklist for Browse (Set Completion) and smart-link a scanned card.
    const csv = [
      'Number,Player,Team,Rookie,Owned',
      '1,Aaron Judge,New York Yankees,No,1',
      '10,Elly De La Cruz,Cincinnati Reds,RC,0',
      '2,Mookie Betts,Los Angeles Dodgers,,0',
    ].join('\n');
    r = await fetch(`${base}/sets/import-csv`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        set_name: '2024 Topps Series 1',
        sport: 'Baseball',
        year: '2024',
        csv,
      }),
    });
    assert.strictEqual(r.status, 201);
    const imp = await r.json();
    assert.strictEqual(imp.imported, 3);
    assert.strictEqual(imp.owned_added, 1);

    const setRow = await db.get(`SELECT * FROM sets WHERE id = ? AND game = 'sports'`, [imp.set_id]);
    assert.ok(setRow, 'set inserted into sets table');
    assert.strictEqual(setRow.total, 3);

    const setListing = require('../src/setListing');
    assert.strictEqual(setListing.supports('sports'), true);
    const listing = await setListing.getListing('sports', imp.set_id, 'en');
    assert.strictEqual(listing.ids.length, 3);
    assert.ok(listing.ids[0].endsWith('-1'), 'natural sort #1 first');
    assert.ok(listing.ids[1].endsWith('-2'), 'natural sort #2 before #10');
    assert.ok(listing.ids[2].endsWith('-10'), 'natural sort #10 last');

    // Scanning/adding card #10 links to the existing checklist card and attaches art.
    r = await fetch(`${base}/cards`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        sport: 'Baseball',
        player: 'Elly De La Cruz',
        year: '2024',
        set_name: '2024 Topps Series 1',
        number: '10',
        parallel: 'Base',
        frontImage: TINY_PNG,
      }),
    });
    assert.strictEqual(r.status, 201);
    const linked = await r.json();
    assert.strictEqual(linked.matched_checklist, true);
    assert.strictEqual(linked.card_id, listing.ids[2]);
    const updatedCard = await db.get(`SELECT image_url FROM card_cache WHERE id = ?`, [linked.card_id]);
    assert.ok(updatedCard.image_url.startsWith('/api/card-art/'));

    // 6. CardSight AI primary (high confidence + pricing + slab) — skips Gemini.
    process.env.CARDSIGHT_API_KEY = 'cs-test-key';
    let calls = [];
    sportsRouter._setFetch(async (url, opts) => {
      calls.push({ url, headers: opts.headers });
      if (url.includes('api.cardsight.ai')) {
        assert.strictEqual(opts.headers['X-API-Key'], 'cs-test-key');
        assert.strictEqual(opts.headers['Content-Type'], 'image/png');
        assert.ok(url.endsWith('/v1/identify/card'), 'uses auto-segment /v1/identify/card');
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            detections: [{
              confidence: 'High',
              zIndex: 0,
              card: {
                id: 'cs-card-99',
                name: 'Patrick Mahomes',
                number: '15',
                year: '2023',
                releaseName: 'Panini Prizm Football',
                setName: 'Base Set',
                manufacturer: 'Panini',
                parallelSuggestions: [{ id: 'p1', name: 'Silver Prizm', confidence: 'High' }],
                attributes: ['Autograph'],
              },
              grading: {
                confidence: 'High',
                company: { name: 'PSA' },
                grade: { value: '10', condition: 'Gem Mint' },
                certNumber: '88887777',
              },
            }],
          }),
        };
      }
      throw new Error(`Unexpected fallback call to ${url}`);
    });
    r = await fetch(`${base}/identify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frontImage: TINY_PNG, sport: 'Football' }),
    });
    assert.strictEqual(r.status, 200);
    const csRes = await r.json();
    assert.strictEqual(csRes.provider, 'cardsight');
    assert.strictEqual(csRes.fallback_used, false);
    assert.strictEqual(csRes.card.player, 'Patrick Mahomes');
    assert.strictEqual(csRes.card.set_name, '2023 Panini Prizm Football');
    assert.strictEqual(csRes.card.parallel, 'Silver Prizm');
    assert.strictEqual(csRes.card.is_auto, true);
    assert.strictEqual(csRes.card.grader, 'PSA');
    assert.strictEqual(csRes.card.grade, 10);
    assert.strictEqual(csRes.card.cert_number, '88887777');
    assert.strictEqual(calls.length, 1);

    // 7. CardSight low confidence -> automatically falls back to Gemini.
    calls = [];
    sportsRouter._setFetch(async (url) => {
      calls.push(url);
      if (url.includes('api.cardsight.ai')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            success: true,
            detections: [{ confidence: 'Low', card: { name: 'Unknown' } }],
          }),
        };
      }
      return {
        ok: true,
        status: 200,
        json: async () => ({
          candidates: [{
            content: {
              parts: [{
                text: JSON.stringify({
                  sport: 'Football',
                  player: 'Josh Allen',
                  year: '2018',
                  brand: 'Panini',
                  set_name: '2018 Panini Prizm Football',
                  number: '205',
                  is_rookie: true,
                  confidence: 'high',
                }),
              }],
            },
          }],
        }),
      };
    });
    r = await fetch(`${base}/identify`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ frontImage: TINY_PNG, backImage: TINY_PNG, sport: 'Football' }),
    });
    assert.strictEqual(r.status, 200);
    const fbRes = await r.json();
    assert.strictEqual(fbRes.provider, 'gemini');
    assert.strictEqual(fbRes.fallback_used, true);
    assert.strictEqual(fbRes.card.player, 'Josh Allen');
    assert.strictEqual(calls.length, 2, 'tried CardSight then fell back to Gemini');

    // 8. Chained CardSight pricing lookup (catalog/search -> pricing/{card_id}) for manual/Gemini cards.
    const csUuid = '11111111-2222-3333-4444-555555555555';
    sportsRouter._setFetch(async (url) => {
      if (url.includes('/v1/catalog/search')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            cards: [{ id: csUuid, name: 'Max Scherzer', number: '6' }],
          }),
        };
      }
      if (url.includes(`/v1/pricing/${csUuid}`)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            raw: {
              records: [
                { price: 2.5, listing_type: 'auction', source: 'ebay' },
                { price: 4.0, listing_type: 'auction', source: 'ebay' },
                { price: 3.0, listing_type: 'auction', source: 'ebay' },
                { price: 25.0, listing_type: 'fixed', source: 'ebay' },
              ],
            },
            graded: [],
          }),
        };
      }
      throw new Error(`Unexpected pricing URL: ${url}`);
    });
    r = await fetch(`${base}/price`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        player: 'Max Scherzer',
        year: '2019',
        brand: 'Topps',
        number: '6',
        sport: 'Baseball',
      }),
    });
    assert.strictEqual(r.status, 200);
    const priceRes = await r.json();
    assert.strictEqual(priceRes.market_value, 3, 'median of 3 sold auctions (2.5, 3.0, 4.0) ignores inflated fixed ask');
    assert.strictEqual(priceRes.cardsight_id, csUuid);
    assert.strictEqual(priceRes.basis, 'sold_auctions');

    // 9. Search and import a set checklist directly from CardSight.
    const csSetUuid = '22222222-3333-4444-5555-666666666666';
    const csRelUuid = '33333333-4444-5555-6666-777777777777';
    sportsRouter._setFetch(async (url) => {
      if (url.includes('/v1/catalog/search') && url.includes('type=release')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({ results: [{ id: csRelUuid, name: '2019 Topps' }] }),
        };
      }
      if (url.includes(`/v1/catalog/sets?releaseId=${csRelUuid}`)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            sets: [{ id: csSetUuid, name: 'Base Set', releaseName: '2019 Topps', releaseYear: '2019', cardCount: 2 }],
          }),
        };
      }
      if (url.includes('/v1/catalog/search') && url.includes('type=set')) {
        return { ok: true, status: 200, json: async () => ({ results: [] }) };
      }
      if (url.includes(`/v1/catalog/sets/${csSetUuid}/cards`)) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            total_count: 2,
            cards: [
              { id: csUuid, number: '6', name: 'Max Scherzer', setName: 'Base Set', releaseName: '2019 Topps', releaseYear: '2019', attributes: [] },
              { id: '44444444-5555-6666-7777-888888888888', number: '1', name: 'Ronald Acuna Jr.', setName: 'Base Set', releaseName: '2019 Topps', releaseYear: '2019', attributes: ['Rookie'] },
            ],
          }),
        };
      }
      if (url.endsWith('/v1/pricing/')) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            results: [
              {
                card_id: '44444444-5555-6666-7777-888888888888',
                success: true,
                data: {
                  raw: {
                    period_days: null,
                    count: 2,
                    records: [
                      { price: '12.50', listing_type: 'auction', is_sold: true },
                      { price: '14.50', listing_type: 'auction', is_sold: true },
                    ],
                  },
                  graded: [],
                },
              },
              { card_id: csUuid, success: true, data: { raw: { period_days: null, count: 0, records: [] }, graded: [] } },
            ],
          }),
        };
      }
      throw new Error(`Unexpected CardSight set URL: ${url}`);
    });
    r = await fetch(`${base}/cardsight/sets?q=2019+Topps&sport=Baseball`);
    assert.strictEqual(r.status, 200);
    const searchSets = await r.json();
    assert.strictEqual(searchSets.sets.length, 1);
    assert.strictEqual(searchSets.sets[0].display_name, '2019 Topps');

    r = await fetch(`${base}/sets/import-cardsight`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ cardsight_set_id: csSetUuid, set_name: '2019 Topps', sport: 'Baseball', year: '2019' }),
    });
    assert.strictEqual(r.status, 201);
    const csImp = await r.json();
    assert.strictEqual(csImp.imported, 2);
    assert.strictEqual(csImp.priced, 1);
    const csListing = await setListing.getListing('sports', csImp.set_id, 'en');
    assert.strictEqual(csListing.ids.length, 2);
    const acunaRow = await db.get(`SELECT price_trend FROM card_cache WHERE id = ?`, [`${csImp.set_id}-1`]);
    assert.strictEqual(acunaRow.price_trend, 13.5);

    // 10. Refresh prices for the imported sports set + owned sports cards.
    r = await fetch(`${base}/sets/${encodeURIComponent(csImp.set_id)}/refresh-prices`, { method: 'POST' });
    assert.strictEqual(r.status, 200);
    const refSet = await r.json();
    assert.strictEqual(refSet.total, 2);
    assert.strictEqual(refSet.priced, 1);

    // Mark Acuna owned and refresh owned sports prices.
    await db.run(
      `INSERT INTO collection (user_id, card_id, quantity, condition, printing, language, list_type, game)
       VALUES (1, ?, 1, 'Near Mint', 'Normal', 'English', 'collection', 'sports')`,
      [`${csImp.set_id}-1`]
    );
    r = await fetch(`${base}/prices/refresh-owned`, { method: 'POST' });
    assert.strictEqual(r.status, 200);
    const refOwned = await r.json();
    assert.ok(refOwned.total >= 1);
    assert.ok(refOwned.priced >= 1);

    console.log('sportsvision.test.js: all assertions passed');
  } finally {
    sportsRouter._setFetch(null);
    delete process.env.GEMINI_API_KEY;
    delete process.env.CARDSIGHT_API_KEY;
    await new Promise(resolve => server.close(resolve));
    await new Promise(resolve => { try { db.dbConnection.close(() => resolve()); } catch { resolve(); } });
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

main().catch(err => { console.error(err); process.exitCode = 1; });
