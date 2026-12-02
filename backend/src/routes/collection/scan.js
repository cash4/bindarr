// The camera scanner's two routes. Matching is cvScan's; naming the matches is
// scanCandidates'. This is the HTTP in between.
const crypto = require('crypto');
const cvScan = require('../../cvScan');
const tcgplayerCatalog = require('../../tcgplayerCatalog');
const languages = require('../../utils/languages');
const games = require('../../utils/games');
const { searchLimiter } = require('../../middleware/auth');
const { parseSetList } = require('../../utils/setQuery');
const { toEmbedding, resolveCandidates, isUnresolvedPublished, breakPrintingTies } = require('../../scanCandidates');
const scanSessionLog = require('../../utils/scanSessionLog');
const scanRemote = require('../../utils/scanRemote');
const tcgVisionFallback = require('../../utils/tcgVisionFallback');

// 1b. Identify a scanned card image by visual-feature match.
// Which sets the scanner can actually answer for, and how completely.
//
// Not admin-only: this is what the set filter needs to stop offering sets that
// match nothing. Read-only counts, no build controls.
async function scanSets(req, res) {
  const { game = 'pokemon', lang } = req.query;
  if (!games.hasFeature(game, 'scan')) return res.status(400).json({ error: 'Invalid game' });
  try {
    // `builtLangs` rides along because the scanner's language picker has no other
    // way to know: it offered all eleven languages, and for ten of them a Pokémon
    // scan is answered by the English catalog and filed as an English printing.
    // Offering a choice without its consequence is what made that a surprise.
    res.json({
      ...await require('../../catalog').setCounts(game, languages.toName(lang)),
      builtLangs: cvScan.builtLangs(game),
    });
  } catch (e) {
    console.error('scan-sets failed:', e.message);
    res.status(500).json({ error: 'Could not read catalog set counts' });
  }
}

async function scanMatch(req, res) {
  const startedAt = Date.now();
  try {
    const { game = 'pokemon', image, set = '', lang, cropped = false, embedding, thumb, detected, aiFallback = false, preferMainSet = true } = req.body || {};
    if (!games.hasFeature(game, 'scan')) return res.status(400).json({ error: 'Invalid game' });
    // A photo, or the embedding of one. The phone app in device mode has no server
    // to send pixels to, so it runs milo on its own crop and sends the 128 numbers;
    // the sweep and everything after it is the same scan.
    const scanEmbedding = toEmbedding(embedding);
    let buf = null;
    if (!scanEmbedding) {
      if (!image || typeof image !== 'string') return res.status(400).json({ error: 'Missing image' });
      const base64 = image.includes(',') ? image.slice(image.indexOf(',') + 1) : image;
      buf = Buffer.from(base64, 'base64');
      if (buf.length < 100) return res.status(400).json({ error: 'Invalid image data' });
    }

    const langName = languages.toName(lang);

    // Set scoping is a FILTER over the catalog, not a different pipeline. The ORB
    // path needed a per-set index built before it could scope a scan (that was the
    // client's "preparing set" wait); a cosine sweep just skips rows that do not
    // belong. A scoped scan is the same scan over fewer candidates — cheaper and
    // more accurate, with nothing to build.
    //
    // Language is not a gate either. A card's artwork is the same in every
    // language, so the English catalog answers "which card is this" for a Spanish
    // or Japanese photo; when a catalog exists in the scanned language cvScan uses
    // it instead. Measured 100% right-card on Spanish/Japanese/French/Italian MTG
    // off the English catalog.
    if (!cvScan.isBuilt(game, langName)) {
      // There is no second matcher to fall back to. Say what is missing and what
      // fixes it, rather than an empty candidate list that reads to the user as
      // "your card could not be identified".
      return res.status(503).json({
        game, lang: langName, candidates: [], verified: false, notBuilt: true,
        error: 'No scan catalog is built for this game and language yet. An admin can build one from Admin → Catalogs.',
      });
    }

    const requestedSets = parseSetList(set);
    const matchOpts = {
      sets: requestedSets, lang: langName, cropped: !!cropped,
      ...(scanEmbedding ? {
        embedding: scanEmbedding,
        thumb: typeof thumb === 'string' && thumb.startsWith('data:image/') ? thumb : null,
        detected: detected !== false,
      } : {}),
    };
    let result = await cvScan.match(buf, game, 8, matchOpts);

    // If a set filter missed (notInCatalog), retry the full local catalog first
    // (~50ms, free) before falling back to any external vision API.
    if (result.notInCatalog && requestedSets && requestedSets.length > 0) {
      const globalResult = await cvScan.match(buf, game, 8, { ...matchOpts, sets: null });
      if (!globalResult.notInCatalog) {
        result = { ...globalResult, fallbackFromSetFilter: true };
      }
    }

    result.candidates = await resolveCandidates(result.candidates, {
      game, langName, tcgApiKey: req.user.tcg_api_key,
    });

    // Reprints that share their art score within noise of each other: when the
    // card is clear and the printing is not, put the likeliest printing first and
    // say so (scanCandidates.breakPrintingTies). A match flagged as not in the
    // catalog has no card to be sure of, so it is left as ranked.
    const ties = result.notInCatalog ? { candidates: result.candidates, ambiguousPrinting: false }
      : await breakPrintingTies(result.candidates, {
        game, langName, userId: req.user.id, strongSim: cvScan.STRONG_SIM, strongMargin: cvScan.STRONG_MARGIN,
        preferMainSet: preferMainSet !== false,
      });
    result.candidates = ties.candidates;
    result.ambiguousPrinting = ties.ambiguousPrinting;
    if (ties.resolvedPromoTie && result.candidates.length > 1) {
      // Drop the stamped promo twin(s) from the top-2 margin check so the
      // regular printing can auto-add cleanly instead of tripping lowMargin.
      const winnerSet = String((result.candidates[0].card && result.candidates[0].card.set_id) || result.candidates[0].set || '').toLowerCase().replace(/^mtg-/, '');
      const promoCode = `p${winnerSet}`;
      result.candidates = result.candidates.filter((c, idx) => {
        if (idx === 0) return true;
        const sid = String((c.card && c.card.set_id) || c.set || '').toLowerCase().replace(/^mtg-/, '');
        return sid !== promoCode;
      });
      result.margin = result.candidates.length > 1
        ? result.candidates[0].score - result.candidates[1].score
        : result.candidates[0].score;
    }

    // Blank-frame guard before AI fallback: avoid spending Gemini calls on empty
    // white/dark scanning box frames or MTG "Blank Card" filler hits.
    let isBlankFrame = false;
    if (result.notInCatalog && aiFallback && buf) {
      const topName = String((result.candidates?.[0]?.card?.name) || result.candidates?.[0]?.name || '').trim();
      if (/^blank card$/i.test(topName)) {
        isBlankFrame = true;
      } else {
        try {
          const sharp = require('sharp');
          const stats = await sharp(buf).stats();
          const maxStd = Math.max(...(stats.channels || []).slice(0, 3).map(ch => ch.stdev || 0));
          if (maxStd < 14) isBlankFrame = true;
        } catch {
          // sharp unavailable in device mode or decode error; continue normally
        }
      }
      if (isBlankFrame) {
        result.blankFrame = true;
        console.log(`scan-match: skipped AI fallback for ${game} (blank frame)`);
      }
    }

    // Optional AI fallback when still notInCatalog: uses Gemini Vision and
    // resolves the identified card through Bindarr's native TCG provider so
    // pricing and metadata stay TCG-native.
    if (result.notInCatalog && aiFallback && !isBlankFrame && buf) {
      const fb = await tcgVisionFallback.identifyTcgCard({
        imageBuf: buf,
        game,
        lang: languages.toCode(langName),
        tcgApiKey: req.user.tcg_api_key,
      });
      if (fb?.ok && fb.candidates.length > 0) {
        result.candidates = fb.candidates;
        result.notInCatalog = false;
        result.aiFallback = true;
        result.aiProvider = fb.provider;
        result.aiIdentified = fb.identified;
        result.gap = null;
        result.margin = fb.candidates.length > 1
          ? fb.candidates[0].score - fb.candidates[1].score
          : fb.candidates[0].score;
        console.log(`scan-match: AI fallback (${fb.provider}) identified ${game} -> "${fb.identified.name}" #${fb.identified.number || '?'} (${fb.candidates.length} native match(es))`);
      } else if (fb?.errors?.length) {
        result.aiFallbackErrors = fb.errors;
        console.warn(`scan-match: AI fallback failed for ${game}: ${fb.errors.join(' | ')}`);
      }
    }

    // See isUnresolvedPublished: a ready-made Pokémon catalog hit that this
    // install has no way to name. An install-state problem, and it says so.
    if (isUnresolvedPublished(game, result.candidates)) {
      const map = await tcgplayerCatalog.summary();
      console.log('scan-match: ready-made Pokemon catalog hit but no product id could be named'
        + ` — product map holds ${map.rows} rows${map.progress ? ' (building)' : ''}`);
      return res.json({
        ...result,
        unresolvedPublished: true,
        productMapRows: map.rows,
        error: map.progress
          ? 'The TCGplayer product map is still building — the ready-made Pokémon catalog cannot name'
            + ' its matches until it finishes.'
          : 'The ready-made Pokémon catalog recognises cards by TCGplayer product id, and this install'
            + ' has no product map to look them up in. An admin can build it in Admin → Scan catalogs.',
      });
    }

    const scanLogId = crypto.randomBytes(6).toString('hex');
    result.scanLogId = scanLogId;
    scanSessionLog.append({
      type: 'scan',
      scanLogId,
      userId: req.user?.id ?? null,
      game,
      lang: langName,
      setFilter: set || null,
      scoped: result.scoped || null,
      scopedRows: result.scopedRows ?? null,
      catalogs: result.catalogs || null,
      cropped: !!cropped,
      detected: result.detected,
      sharpness: result.sharpness != null ? Number(result.sharpness.toFixed(4)) : null,
      margin: result.margin != null ? Number(result.margin.toFixed(4)) : null,
      gap: result.gap != null ? Number(result.gap.toFixed(4)) : null,
      notInCatalog: !!result.notInCatalog,
      ambiguousPrinting: !!result.ambiguousPrinting,
      fallbackFromSetFilter: !!result.fallbackFromSetFilter,
      aiFallback: !!result.aiFallback,
      aiProvider: result.aiProvider || null,
      blankFrame: !!result.blankFrame,
      elapsedMs: Date.now() - startedAt,
      candidates: (result.candidates || []).slice(0, 5).map((c, idx) => ({
        rank: idx + 1,
        id: (c.card && c.card.id) || c.cardId || (c.productId != null ? `prod:${c.productId}` : null),
        name: (c.card && c.card.name) || c.name || null,
        set: (c.card && c.card.set_id) || c.set || null,
        number: (c.card && c.card.number) || c.number || null,
        score: c.score != null ? Number(c.score.toFixed(4)) : null,
        catalogLang: c.catalogLang || null,
        resolved: !!c.card,
      })),
    });

    return res.json(result);
  } catch (error) {
    console.error('scan-match failed:', error.message);
    res.status(500).json({ error: 'Scan match failed' });
  }
}

function scanLog(req, res) {
  const b = req.body || {};
  if (!b.event || typeof b.event !== 'string') return res.status(400).json({ error: 'Missing event' });
  scanSessionLog.append({
    type: 'client',
    scanLogId: typeof b.scanLogId === 'string' ? b.scanLogId.slice(0, 32) : null,
    userId: req.user?.id ?? null,
    event: b.event.slice(0, 40),
    game: typeof b.game === 'string' ? b.game.slice(0, 24) : null,
    profile: typeof b.profile === 'string' ? b.profile.slice(0, 24) : null,
    autoAdd: typeof b.autoAdd === 'boolean' ? b.autoAdd : null,
    outcome: typeof b.outcome === 'string' ? b.outcome.slice(0, 24) : null,
    reason: typeof b.reason === 'string' ? b.reason.slice(0, 200) : null,
    pickedRank: Number.isInteger(b.pickedRank) ? b.pickedRank : null,
    cardId: typeof b.cardId === 'string' ? b.cardId.slice(0, 80) : null,
    cardName: typeof b.cardName === 'string' ? b.cardName.slice(0, 120) : null,
  });
  return res.json({ ok: true });
}

function scanRemoteEvents(req, res) {
  const role = req.query.role === 'camera' ? 'camera' : 'remote';
  scanRemote.subscribe(req.user.id, role, res);
}

function scanRemoteCommand(req, res) {
  const { type, payload } = req.body || {};
  if (!type || typeof type !== 'string') return res.status(400).json({ error: 'Missing command type' });
  const delivered = scanRemote.sendCommand(req.user.id, {
    type: type.slice(0, 40),
    payload: payload && typeof payload === 'object' ? payload : undefined,
    ts: Date.now(),
  });
  return res.json({ ok: true, delivered });
}

function scanRemoteState(req, res) {
  const state = req.body && typeof req.body === 'object' ? req.body : null;
  const remotes = scanRemote.publishState(req.user.id, state);
  return res.json({ ok: true, remotes });
}

function scanRemotePreview(req, res) {
  const image = req.body?.image;
  if (typeof image !== 'string' || !image.startsWith('data:image/jpeg;base64,') || image.length > 220000) {
    return res.status(400).json({ error: 'Invalid preview frame' });
  }
  const remotes = scanRemote.publishPreview(req.user.id, image);
  return res.json({ ok: true, remotes });
}

// Kick off an incremental background catalog build for a single unindexed set
// after the user confirms an AI-fallback card from that set. Non-blocking and
// admin-only; skips quietly if the set is already embedded or a build is busy.
async function scanIndexSet(req, res) {
  if (req.user?.role !== 'admin') return res.json({ status: 'not_admin' });
  const { game = 'pokemon', setId = '', setName = '', lang } = req.body || {};
  const rawSet = String(setId || '').trim();
  if (!games.hasFeature(game, 'scan') || !rawSet) {
    return res.status(400).json({ error: 'Invalid game or setId' });
  }
  try {
    const catalog = require('../../catalog');
    const langName = languages.toName(lang);
    const key = rawSet.toLowerCase();
    const bare = games.bareSetId(key);
    const counts = await catalog.setCounts(game, langName);
    const embedded = Math.max(
      counts?.sets?.[key]?.embedded || 0,
      counts?.sets?.[bare]?.embedded || 0,
    );
    if (embedded > 0) {
      return res.json({ status: 'already_indexed', embedded });
    }
    const st = catalog.state();
    if (st && st.running) {
      return res.json({ status: 'busy', current: { game: st.game, sets: st.sets } });
    }
    const targetSet = bare || key;
    catalog.start(game, langName, { sets: [targetSet] });
    console.log(`scan-index-set: started background indexing for ${game}/${langName} set "${targetSet}" (${setName || targetSet})`);
    return res.json({ status: 'started', game, setId: targetSet, setName: setName || targetSet, lang: langName });
  } catch (err) {
    console.warn('scan-index-set failed:', err.message);
    return res.json({ status: 'error', error: err.message });
  }
}

function scanIndexStatus(req, res) {
  try {
    const catalog = require('../../catalog');
    const st = catalog.state();
    if (!st || !st.running) return res.json({ running: false });
    return res.json({
      running: true,
      game: st.game,
      lang: st.lang,
      sets: st.sets || [],
      phase: st.phase,
      done: st.done || 0,
      total: st.total || 0,
    });
  } catch {
    return res.json({ running: false });
  }
}

function register(router) {
  router.get('/scan-sets', scanSets);
  router.post('/scan-match', searchLimiter, scanMatch);
  router.post('/scan-log', scanLog);
  router.post('/scan-index-set', scanIndexSet);
  router.get('/scan-index-status', scanIndexStatus);
  router.get('/scan-remote/events', scanRemoteEvents);
  router.post('/scan-remote/command', scanRemoteCommand);
  router.post('/scan-remote/state', scanRemoteState);
  router.post('/scan-remote/preview', scanRemotePreview);
}

module.exports = { register };
