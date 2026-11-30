const express = require('express');
const db = require('../db');
const languages = require('../utils/languages');
const router = express.Router();

// Display names for the provider the `sets` table follows, for the Browse view's
// "TCGplayer lists N sets that TCGdex hasn't published yet".
const PROVIDER_NAMES = { tcgdex: 'TCGdex', pokemontcg: 'pokemontcg.io', pokemontcgapi: 'pokemontcgapi.com' };

// GET /api/sets/tcgplayer-unpublished?game=pokemon — Pokémon sets TCGplayer
// already lists that the configured provider has not published yet
// (tcgplayerCatalog.unpublishedSets). Read from the local TCGCSV cache, so it
// costs no request. Other games: an empty list — their providers publish a
// set ahead of its release, and TCGCSV is synced for their sealed product only.
router.get('/tcgplayer-unpublished', async (req, res) => {
  try {
    const game = req.query.game || 'pokemon';
    if (game !== 'pokemon') return res.json({ game, provider: null, count: 0, groups: [] });
    const provider = await require('../utils/pokemonProvider').providerFor('en');
    const groups = await require('../tcgplayerCatalog').unpublishedSets();
    res.json({ game, provider: PROVIDER_NAMES[provider] || provider, count: groups.length, groups });
  } catch (error) {
    console.error('Error listing unpublished sets:', error.message);
    res.status(500).json({ error: 'Failed to list unpublished sets' });
  }
});

router.get('/', async (req, res) => {
  try {
    const { game, lang } = req.query;
    if (game === 'pokemon' && await require('../utils/pokemonProvider').providerFor(lang) === 'pokemontcgapi') {
      return res.json(await require('../pokemontcgapi').listSets(lang));
    }
    // Non-English Pokémon sets are a different list entirely — Japan gets sets the
    // West never sees — and they are not in the `sets` table, which is keyed by id
    // alone while the same id exists in several languages. Ask TCGdex instead.
    if (game === 'pokemon' && !languages.isEnglish(lang)) {
      try {
        // Plus the sets TCGdex does not serve in this language, from TCGplayer
        // (Japanese: most of them). English ones are in the `sets` table already.
        // Brought up to date in the background; this list is what is cached now.
        const fallback = require('../pokemonTcgplayer');
        fallback.ensure(lang).catch(() => {});
        return res.json([...await require('../tcgdexApi').listSets(lang), ...await fallback.fallbackSets(lang)]);
      } catch (err) {
        console.error(`Failed to fetch ${lang} Pokémon sets from TCGdex:`, err.message);
        return res.json([]); // set autocomplete is a convenience; searching still works
      }
    }
    // Riftbound's sets arrive with its catalogue, which is fetched on first use —
    // opening the Riftbound search is a first use. Unreachable is not an error
    // here: the list is a convenience and searching still says what is wrong.
    // Then the sets RiftCodex lacks, written from the TCGCSV cache
    // (riftboundTcgplayer.js); a sync that has to bring them is not waited for.
    if (game === 'riftbound') {
      await require('../riftcodexApi').ensureCatalogue().catch(() => {});
      await require('../riftboundTcgplayer').ensure().catch(() => {});
    }
    // English Pokémon sets TCGdex lacks (World Championship decks, Prize Pack...)
    // are written into `sets` from TCGplayer, in the background: this list is
    // what is cached now, and opening Add Cards never waits on a download.
    if (game === 'pokemon') require('../pokemonTcgplayer').ensure('English').catch(() => {});
    // The TCGplayer-catalogue games build their set list from TCGCSV on first use.
    // On a phone that runs in the background, and the list below is what is cached
    // meanwhile; X-Catalogue-Pending tells the app to ask again (CardSearch).
    if (require('../tcgcsvGameApi').isTcgcsvGame(game)) {
      const catalogue = await require('../tcgcsvGameApi').ensureCatalogue(game).catch(() => null);
      if (catalogue && catalogue.pending) {
        res.set('X-Catalogue-Pending', '1');
        res.set('Access-Control-Expose-Headers', 'X-Catalogue-Pending');
      }
    }
    // Sports sets are built locally from scanned cards and CSV checklists; sync
    // cached sports sets into `sets` and drop any empty sets whose cards were pruned.
    if (game === 'sports') {
      await db.run(
        `DELETE FROM sets
          WHERE game = 'sports'
            AND NOT EXISTS (
              SELECT 1 FROM card_cache cc
               WHERE cc.game = 'sports' AND LOWER(cc.set_id) = LOWER(sets.id)
            )`
      );
      await db.run(
        `INSERT INTO sets (id, name, series, printed_total, total, release_date, game)
         SELECT set_id, MAX(set_name), MAX(supertype), COUNT(*), COUNT(*), '', 'sports'
           FROM card_cache
          WHERE game = 'sports' AND COALESCE(set_id, '') <> ''
          GROUP BY set_id
         ON CONFLICT(id) DO UPDATE SET
           total = excluded.total,
           printed_total = excluded.printed_total`
      );
    }
    const where = game ? `WHERE game = ?` : '';
    const params = game ? [game] : [];
    const sets = await db.all(`
      SELECT id, name, series, printed_total, total, release_date, ptcgo_code, symbol_url, logo_url, game, default_finish
      FROM sets
      ${where}
      ORDER BY release_date ASC
    `, params);
    // ?tree=1: parents only, each carrying its subsets. A Scryfall release is one
    // parent expansion plus a handful of child sets (tokens, art series, promos,
    // Commander decks) that each have their OWN set code, so a scan scoped to
    // "fdn" silently excludes every token in the box. The scanner's set filter
    // needs the family to offer them, and needs them separable so a user who is
    // not feeding tokens in can drop them. Opt-in because every other caller
    // wants the flat list it has always had.
    if (req.query.tree === '1' && game === 'mtg') {
      const { getMtgChildSetMap } = require('../cardSets');
      const childMap = await getMtgChildSetMap();
      const childCodes = new Set([...childMap.values()].flatMap(cs => cs.map(c => c.code)));
      const code = (s) => s.ptcgo_code || String(s.id || '').replace(/^mtg-/, '');
      return res.json(
        sets
          .filter(s => !childCodes.has(code(s)))
          .map(s => ({ ...s, children: childMap.get(code(s).toLowerCase().replace(/[^a-z0-9]/g, '')) || [] }))
      );
    }
    res.json(sets);
  } catch (error) {
    console.error('Error fetching sets:', error);
    res.status(500).json({ error: 'Failed to retrieve sets' });
  }
});

// Set or clear a set's default base finish (e.g. 'Chrome' for Topps Chrome /
// Finest, 'Prizm' for Panini Prizm, 'Holofoil' for all-foil sets).
router.patch('/:id/default-finish', async (req, res) => {
  const id = String(req.params.id || '').trim();
  const finish = String(req.body?.default_finish ?? '').trim();
  if (!id) return res.status(400).json({ error: 'Set id is required.' });
  if (finish.length > 60) return res.status(400).json({ error: 'Finish name must be at most 60 characters.' });
  try {
    const result = await db.run(
      `UPDATE sets SET default_finish = ? WHERE LOWER(id) = LOWER(?) OR LOWER(id) = LOWER(?)`,
      [finish, id, `mtg-${id}`]
    );
    if (!result.changes) return res.status(404).json({ error: 'Set not found.' });
    res.json({ id, default_finish: finish });
  } catch (error) {
    console.error('Error updating set default finish:', error.message);
    res.status(500).json({ error: 'Failed to update set default finish' });
  }
});

module.exports = router;
