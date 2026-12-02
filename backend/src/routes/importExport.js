const express = require('express');
const router = express.Router();
const db = require('../db');
const { parseThirdPartyCSV, parseManaboxText, isWishlistRow } = require('../utils/csvMappers');
const { wantCards } = require('../utils/defaultWishlist');
const scryfallApi = require('../scryfallApi');
const { generateExportCSV } = require('../utils/csvExporters');
const { resolveCardPrice } = require('../utils/priceHelpers');
const { isBinderType, rebalanceCompartments, applyEvictionAndTask } = require('../utils/compartmentSort');
const { defaultCompartmentPlan, placeCopies } = require('../utils/collectionHelpers');
const cardApi = require('../utils/cardApi');
const games = require('../utils/games');
const pokemonProvider = require('../utils/pokemonProvider');
const languages = require('../utils/languages');
const { matcher, normName } = require('../utils/setCatalogueMatch');
const { importLimiter } = require('../middleware/auth');
const { MAX_QUANTITY, clampImportQuantity } = require('../utils/requestBounds');
const { readAddedAt } = require('./collection/shared');

// Every row can cost a provider lookup and the whole file is written in one
// transaction, so a file has to be bounded. Bigger collections import in parts.
const MAX_IMPORT_ROWS = 5000;
const tooManyRows = (res, count) => res.status(413).json({
  error: `Too many rows (${count}). Import at most ${MAX_IMPORT_ROWS} at a time.`,
  code: 'import_too_many_rows',
  params: { count, max: MAX_IMPORT_ROWS },
});
// And so do the copies: a copy is a row (#64), so five thousand rows of 9,999
// is fifty million INSERTs, all made while the import's transaction holds the
// database. This many takes a few seconds.
const MAX_IMPORT_COPIES = 50000;

// Turn an imported row into a card that is really in card_cache, or null.
//
// This used to mint an id from the row itself — `<set>-<number>`, or the name as
// a slug when no set/number columns were found — and insert a placeholder
// card_cache row with no image and the file's price. No provider ever saw it, so
// the card showed blank art and $0.00 forever, and the TCGCSV sweep, which prices
// by set and number, skipped it (#75). A row is now imported only when the
// provider that minted its id, or the configured Pokémon provider by set and
// number, actually has the card. A name alone is never enough: it names every
// printing of the card.
async function resolveImportedCard(item, user, setsFor) {
  const id = item.card_id || item.id;
  // The id says which game a row is before the file's Game column does: Bindarr's
  // own CSV export carried no Game column at all until the registry change, so
  // every Magic and Lorcana row in an older backup reads as Pokémon.
  const game = cardApi.gameOf(id, item.game) || games.parseGame(item.game);
  if (!game) return null;
  if (id) {
    if (await db.get(`SELECT id FROM card_cache WHERE id = ?`, [id])) return id;
    const card = await cardApi.getCardById(id, { game, tcgApiKey: user.tcg_api_key }).catch(() => null);
    if (card) return card.id;
  }

  const number = String(item.collector_number || item.number || '').split('/')[0].trim();
  const set = item.set_code || item.set_id || item.set_name;
  // MTG set+number rows were already asked of Scryfall in one batch (see the
  // route); one that reaches here is a printing Scryfall does not have.
  if (game === 'mtg' || !number || !set) return null;

  // Every game but Pokémon has one provider, and it searches by set + number.
  if (game !== 'pokemon') {
    const api = await cardApi.apiForGame(game);
    if (!api) return null;
    const { cards } = await api.searchCards({ set, number, limit: 250 });
    return pick(cards, item.name);
  }

  const lang = languages.toCode(item.language || 'English');
  const api = await pokemonProvider.apiFor(lang);
  // The file's set column, as the provider that will be asked numbers it: a
  // pokemontcg.io export says sv1 where TCGdex says sv01, and many apps write the
  // set NAME there instead of any code.
  const setRow = (await setsFor(api, lang))(set, item.set_name || set);
  if (!setRow) return null;
  const { cards } = await api.searchCards({ set: setRow.id, number, lang, apiKey: user.tcg_api_key, limit: 250 });
  return pick(cards, item.name);
}

// The one card a set+number search means: the only result, or the only one with
// the row's name. Anything else is ambiguous and is not guessed at.
function pick(cards = [], name) {
  const named = cards.filter(c => normName(c.name) === normName(name));
  const card = named.length === 1 ? named[0] : (cards.length === 1 ? cards[0] : null);
  return card ? card.id : null;
}

// Rows that name the same printing are resolved once.
const importKey = (item) => JSON.stringify([item.card_id || item.id, item.game, item.set_code || item.set_id,
  item.set_name, item.collector_number || item.number, item.language, item.name]);

// Export endpoint. `entryIds`, when given, narrows it to those collection rows
// in that order (POST /export below); the columns are the same either way.
async function sendExport(req, res, entryIds = null) {
  const { format = 'csv', ecosystem = 'internal' } = req.query;
  const targetFormat = (ecosystem || format || 'internal').toLowerCase();

  try {
    const query = `
      SELECT 
        c.quantity,
        c.condition,
        c.printing,
        c.language,
        c.purchase_price,
        c.added_at,
        cc.id as card_id,
        cc.game,
        cc.name as name,
        cc.supertype,
        cc.types,
        cc.rarity,
        cc.set_id as set_code,
        cc.set_name,
        cc.number as collector_number,
        cc.image_url,
        c.grader,
        c.grade,
        c.market_value,
        cc.price_trend,
        cc.price_normal,
        cc.price_holofoil,
        cc.price_reverse_holofoil,
        cc.price_1st_edition,
        l.name as location_name,
        l.type as location_type,
        l.game as location_game,
        l.sort_order as location_sort_order,
        l.foil_sorting as location_foil_sorting,
        l.rule_type as location_rule_type,
        l.rule_config as location_rule_config,
        l.allow_stacking as location_allow_stacking,
        l.stack_mix_finishes as location_stack_mix_finishes,
        l.stack_limit as location_stack_limit,
        l.fixed_slots as location_fixed_slots,
        l.overflow_target as location_overflow_target,
        l.page_columns as location_page_columns,
        c.location_id as _location_id,
        cp.idx as compartment_idx,
        cp.label as compartment_label,
        cp.capacity as compartment_capacity,
        c.position
      FROM collection c
      ${entryIds ? 'JOIN json_each(?) sel ON sel.value = c.id' : ''}
      JOIN card_cache cc ON c.card_id = cc.id
      LEFT JOIN locations l ON c.location_id = l.id
      LEFT JOIN compartments cp ON c.compartment_id = cp.id
      WHERE c.user_id = ? AND c.list_type = 'collection'
      ${entryIds ? 'ORDER BY sel.key' : ''}
    `;
    const raw = await db.all(query, entryIds ? [JSON.stringify(entryIds), req.user.id] : [req.user.id]);
    const isJson = format.toLowerCase() === 'json';
    const compStatsByLoc = new Map();
    if (isJson) {
      const stats = await db.all(
        `SELECT cp.location_id, COUNT(*) as cnt, MAX(cp.capacity) as cap
         FROM compartments cp
         JOIN locations l ON l.id = cp.location_id
         WHERE l.user_id = ?
         GROUP BY cp.location_id`,
        [req.user.id]
      );
      for (const s of stats) compStatsByLoc.set(s.location_id, { count: s.cnt, capacity: s.cap });
    }
    // market_price used to be cc.price_trend flat, which exported the wrong number
    // for every foil, every 1st Edition and every slab — the same three cases
    // resolveCardPrice exists to get right. An export that disagrees with the
    // dashboard is worse than no export: it is a spreadsheet someone will trust.
    // price_trend is destructured OUT along with the per-printing columns: the CSV
    // strategies read `item.price_trend || item.market_price`, so leaving it in
    // would win over the resolved number and export the raw price anyway.
    const rows = raw.map(({
      price_trend, price_normal, price_holofoil, price_reverse_holofoil, price_1st_edition,
      location_game, location_sort_order, location_foil_sorting, location_rule_type, location_rule_config,
      location_allow_stacking, location_stack_mix_finishes, location_stack_limit, location_fixed_slots,
      location_overflow_target, location_page_columns, _location_id, compartment_capacity,
      ...keep
    }) => {
      const compStats = _location_id ? compStatsByLoc.get(_location_id) : null;
      return {
        ...keep,
        market_price: resolveCardPrice({ price_trend, price_normal, price_holofoil, price_reverse_holofoil, price_1st_edition, ...keep }),
        // The two sub-location columns the exporters read. They used to be selected
        // straight off the collection table as sub_location_1/2 — columns db.js has
        // DROPPED the table to remove, so every export answered
        // "no such column: c.sub_location_1" and 500'd. Rebuilt from the compartment
        // the card actually lives in, the same way the collection view labels it.
        sub_location_1: keep.compartment_idx == null
          ? ''
          : (keep.compartment_label || `${isBinderType(keep.location_type) ? 'Page' : 'Row'} ${keep.compartment_idx}`),
        sub_location_2: keep.position >= 1000 ? String(Math.floor(keep.position / 1000)) : '',
        ...(isJson && keep.location_name ? {
          location_config: {
            type: keep.location_type || 'Binder',
            game: location_game || 'all',
            sort_order: location_sort_order || 'custom',
            foil_sorting: location_foil_sorting || 'together',
            rule_type: location_rule_type || 'none',
            rule_config: location_rule_config || null,
            allow_stacking: location_allow_stacking ? 1 : 0,
            stack_mix_finishes: location_stack_mix_finishes ? 1 : 0,
            stack_limit: location_stack_limit || null,
            fixed_slots: location_fixed_slots || null,
            overflow_target: location_overflow_target || 'unsorted',
            page_columns: location_page_columns || null,
            compartment_count: compStats?.count || null,
            compartment_capacity: compStats?.capacity || compartment_capacity || null,
          }
        } : {}),
      };
    });

    if (isJson) {
      res.setHeader('Content-Type', 'application/json');
      res.setHeader('Content-Disposition', `attachment; filename=pokedexrr_collection_${targetFormat}.json`);
      return res.json(rows);
    }

    const csvContent = generateExportCSV(rows, targetFormat);

    res.setHeader('Content-Type', 'text/csv');
    res.setHeader('Content-Disposition', `attachment; filename=pokedexrr_collection_${targetFormat}.csv`);
    res.send(csvContent);
  } catch (error) {
    // The detail is SQLite's, and stays in the log.
    console.error('Export failed:', error);
    res.status(500).json({ error: 'Export failed' });
  }
}
router.get('/export', (req, res) => sendExport(req, res));

// Export exactly the rows a filtered collection view is showing: the client
// sends their entry ids (too many for a query string). Rows that are not the
// caller's are dropped by the user_id predicate like any other.
const EXPORT_SELECTION_MAX = 50000;
router.post('/export', (req, res) => {
  const raw = req.body && req.body.entry_ids;
  if (!Array.isArray(raw) || raw.length === 0) return res.status(400).json({ error: 'entry_ids is required' });
  if (raw.length > EXPORT_SELECTION_MAX) return res.status(400).json({ error: `Cannot export more than ${EXPORT_SELECTION_MAX} rows at once.` });
  const ids = [...new Set(raw.map(n => Number(n)).filter(n => Number.isInteger(n) && n > 0))];
  if (ids.length === 0) return res.status(400).json({ error: 'No valid entry_ids' });
  return sendExport(req, res, ids);
});

function cleanLocationName(raw) {
  if (raw == null) return null;
  const s = String(raw).trim();
  if (!s || /^(unassigned|unsorted|none)$/i.test(s)) return null;
  return s;
}

function parseCsvRowsToItems(data, format) {
  let lines = [];
  if (typeof data === 'string') {
    lines = data.replace(/^\uFEFF/, '').split('\n').map(l => l.trim()).filter(Boolean);
  }
  // Excel's delimiter hint ("sep=,"), which Dragon Shield writes above its
  // header row. Read as the header, it left every column unnamed.
  const sep = (lines[0] || '').match(/^"?sep=(.)"?$/i);
  if (sep) lines.shift();
  const delimiter = sep ? sep[1] : ',';
  if (lines.length <= 1) {
    return { error: 'CSV file is empty or missing headers', code: 'csv_no_headers' };
  }

  const parseCSVLine = (line) => {
    const result = [];
    let current = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const char = line[i];
      if (char === '"') {
        inQuotes = !inQuotes;
      } else if (char === delimiter && !inQuotes) {
        result.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
    result.push(current.trim());
    return result;
  };

  const headers = parseCSVLine(lines[0]).map(h => h.replace(/^"|"$/g, ''));
  const parsedRows = [];
  for (let i = 1; i < lines.length; i++) {
    const values = parseCSVLine(lines[i]).map(v => v.replace(/^"|"$/g, ''));
    if (values.length < headers.length) continue;
    const rowObj = {};
    headers.forEach((h, idx) => { rowObj[h] = values[idx]; });
    parsedRows.push(rowObj);
  }
  return { items: parseThirdPartyCSV(parsedRows, format) };
}

// Pre-scan a Bindarr CSV or JSON export for container names before importing, so
// the UI can ask whether to match existing containers, create missing ones, or
// send everything to Unsorted. Never hits external card providers.
router.post('/import/preview-containers', importLimiter, async (req, res) => {
  const { format = 'internal', data } = req.body || {};
  if (!data || typeof format !== 'string') {
    return res.json({ containers: [], unsorted_copies: 0, locations: [] });
  }
  const formatKey = format.toLowerCase();
  if (formatKey === 'manabox') {
    return res.json({ containers: [], unsorted_copies: 0, locations: [] });
  }

  try {
    let rawItems = [];
    if (formatKey === 'json') {
      try {
        rawItems = typeof data === 'string' ? JSON.parse(data) : data;
      } catch {
        return res.json({ containers: [], unsorted_copies: 0, locations: [] });
      }
    } else {
      const parsed = parseCsvRowsToItems(data, format);
      if (parsed.error) return res.json({ containers: [], unsorted_copies: 0, locations: [] });
      rawItems = parsed.items;
    }

    if (!Array.isArray(rawItems)) {
      return res.json({ containers: [], unsorted_copies: 0, locations: [] });
    }

    const userLocations = await db.all(
      `SELECT id, name, type, game, sort_order, rule_type, rule_config, allow_stacking, stack_mix_finishes, stack_limit, fixed_slots, overflow_target
       FROM locations WHERE user_id = ? ORDER BY name ASC`,
      [req.user.id]
    );
    const byNameLower = new Map(userLocations.map(l => [String(l.name || '').trim().toLowerCase(), l]));

    const grouped = new Map();
    let unsortedCopies = 0;
    for (const item of rawItems) {
      if (!item || typeof item !== 'object' || isWishlistRow(item)) continue;
      const copies = clampImportQuantity(item.quantity).copies;
      if (!(copies >= 1)) continue;
      const locName = cleanLocationName(item.location_name);
      if (!locName) {
        unsortedCopies += copies;
        continue;
      }
      const key = locName.toLowerCase();
      const itemGame = cardApi.gameOf(item.card_id || item.id, item.game);
      let entry = grouped.get(key);
      if (!entry) {
        entry = {
          name: locName,
          copies: 0,
          games: new Set(),
          location_type: item.location_type || (item.location_config && item.location_config.type) || null,
          has_config: !!(item.location_config && typeof item.location_config === 'object'),
          config: item.location_config && typeof item.location_config === 'object' ? item.location_config : null,
        };
        grouped.set(key, entry);
      }
      entry.copies += copies;
      if (itemGame) entry.games.add(itemGame);
      if (!entry.has_config && item.location_config && typeof item.location_config === 'object') {
        entry.has_config = true;
        entry.config = item.location_config;
      }
    }

    const containers = Array.from(grouped.values()).map(entry => {
      const existing = byNameLower.get(entry.name.toLowerCase()) || null;
      const inferredGame = entry.config?.game
        || (entry.games.size === 1 ? [...entry.games][0] : 'all');
      const existingHasRules = !!(existing && (
        (existing.rule_type && existing.rule_type !== 'none')
        || (existing.rule_config && existing.rule_config !== '[]' && existing.rule_config !== '{}')
        || existing.fixed_slots
        || existing.allow_stacking
      ));
      return {
        name: entry.name,
        copies: entry.copies,
        inferred_game: inferredGame,
        location_type: entry.location_type || 'Binder',
        has_config: entry.has_config,
        existing: existing ? {
          id: existing.id,
          name: existing.name,
          type: existing.type,
          game: existing.game || 'all',
          has_rules: existingHasRules,
        } : null,
      };
    });

    return res.json({
      containers,
      unsorted_copies: unsortedCopies,
      locations: userLocations.map(l => ({ id: l.id, name: l.name, type: l.type, game: l.game || 'all' })),
    });
  } catch (error) {
    console.error('Import container preview failed:', error);
    return res.json({ containers: [], unsorted_copies: 0, locations: [] });
  }
});

// Import endpoint
router.post('/import', importLimiter, async (req, res) => {
  const { format = 'internal', data, location_plan: locationPlan = null } = req.body;
  if (!data) {
    return res.status(400).json({ error: 'No data provided', code: 'import_empty' });
  }

  if (typeof format !== 'string') {
    return res.status(400).json({ error: 'format must be text' });
  }

  try {
    let rawItems = [];
    let unmatchedCount = 0;
    const formatKey = format.toLowerCase();
    if (formatKey === 'json') {
      try {
        rawItems = typeof data === 'string' ? JSON.parse(data) : data;
      } catch {
        return res.status(400).json({ error: 'data is not valid JSON' });
      }
    } else if (formatKey === 'manabox') {
      rawItems = parseManaboxText(data);
      if (rawItems.length === 0) {
        return res.status(400).json({ error: 'No ManaBox cards found', code: 'manabox_empty' });
      }
      if (rawItems.length > MAX_IMPORT_ROWS) return tooManyRows(res, rawItems.length);

      const { cards, pairs } = await scryfallApi.bulkFetchByIdentifier(rawItems.map(item => ({
        ...item,
        set_id: item.set_code,
        number: item.collector_number
      })));
      await scryfallApi.cacheCards(cards);

      unmatchedCount = rawItems.length - pairs.length;
      rawItems = pairs.map(({ row, card }) => ({ ...row, card_id: card.id }));
      if (rawItems.length === 0) {
        return res.status(400).json({ error: 'No ManaBox cards matched Scryfall', code: 'manabox_no_match' });
      }
    } else {
      const parsed = parseCsvRowsToItems(data, format);
      if (parsed.error) {
        return res.status(400).json({ error: parsed.error, code: parsed.code });
      }
      rawItems = parsed.items;
    }

    if (!Array.isArray(rawItems) || !rawItems.every(item => item && typeof item === 'object' && !Array.isArray(item))) {
      return res.status(400).json({ error: 'Invalid data payload', code: 'import_invalid' });
    }
    if (rawItems.length > MAX_IMPORT_ROWS) return tooManyRows(res, rawItems.length);

    // Bindarr's JSON backup carries no game, but its card ids do: without this an
    // MTG or Lorcana backup was restored with every copy filed as Pokémon.
    rawItems = rawItems.map(item => (item && typeof item === 'object'
      ? { ...item, game: cardApi.gameOf(item.card_id || item.id, item.game) }
      : item));

    // A row stating zero copies (or a quantity nobody can read) names a card the
    // file's owner does not have. `|| 1` below used to import one copy of it.
    const stated = (item) => (item.quantity == null || item.quantity === '' ? 1 : parseInt(item.quantity, 10));
    const noCopies = rawItems.filter(item => !(stated(item) >= 1)).length;
    rawItems = rawItems.filter(item => stated(item) >= 1);
    if (rawItems.length === 0 && noCopies) {
      return res.status(400).json({ error: 'No rows to import: no row has a quantity of 1 or more.' });
    }

    // Before any row is looked up, so a file that asks for too many copies costs
    // no provider requests either.
    const totalCopies = rawItems.reduce((n, item) => n + clampImportQuantity(item && item.quantity).copies, 0);
    if (totalCopies > MAX_IMPORT_COPIES) {
      return res.status(413).json({ error: `Too many copies (${totalCopies}). Import at most ${MAX_IMPORT_COPIES} at a time.` });
    }

    // Resolved before the transaction, not inside it: resolving can mean a
    // provider request per row, and a write transaction must not wait on the
    // network. Identical rows are asked about once.
    // ponytail: sequential, one lookup per distinct printing; bounded concurrency
    // if large imports prove too slow.
    const setMatchers = new Map();
    const setsFor = async (api, lang) => {
      if (!setMatchers.has(lang)) {
        // The provider's own set list, so the id handed back is one its search
        // understands. pokemontcg.io has no listing; it fills `sets` instead.
        const sets = await api.listSets(lang)
          .catch(() => db.all(`SELECT id, name FROM sets WHERE game = 'pokemon'`));
        setMatchers.set(lang, matcher(sets));
      }
      return setMatchers.get(lang);
    };
    const resolved = new Map();

    // MTG set+number rows (Moxfield, Deckbox, Archidekt exports) go to Scryfall's
    // collection endpoint 75 at a time, so a large file costs a few requests
    // rather than one per row. Rows already cached (a ManaBox import, a backup)
    // are skipped; a failure leaves the rows to be reported as unresolved.
    const mtgRows = [];
    for (const item of rawItems) {
      const id = item.card_id || item.id;
      const set = item.set_code || item.set_id;
      const number = String(item.collector_number || item.number || '').trim().replace(/^0+(?=\d)/, '');
      // A Scryfall id (ManaBox, Archidekt) names the printing outright, so that
      // row is asked for by id in the same batch, set and number or not.
      const scryfallId = /^mtg-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id || '');
      if (item.game !== 'mtg' || (!scryfallId && (!set || !number))) continue;
      if (id && await db.get(`SELECT id FROM card_cache WHERE id = ?`, [id])) continue;
      mtgRows.push({ ...item, set_id: set, number, key: importKey(item) });
    }
    if (mtgRows.length) {
      try {
        const { cards, pairs } = await scryfallApi.bulkFetchByIdentifier(mtgRows);
        await scryfallApi.cacheCards(cards);
        for (const { row, card } of pairs) resolved.set(row.key, card.id);
      } catch (e) {
        console.warn(`Import: Scryfall lookup failed: ${e.message}`);
      }
    }

    const toImport = [];
    const unresolved = [];
    for (const item of rawItems) {
      const key = importKey(item);
      if (!resolved.has(key)) {
        resolved.set(key, await resolveImportedCard(item, req.user, setsFor).catch((e) => {
          console.warn(`Import: could not resolve ${item.name || item.card_id}: ${e.message}`);
          return null;
        }));
      }
      const cardId = resolved.get(key);
      if (cardId) toImport.push({ item, cardId });
      else unresolved.push({
        name: item.name || '',
        set: item.set_code || item.set_id || item.set_name || '',
        number: item.collector_number || item.number || '',
        quantity: clampImportQuantity(item.quantity).copies,
      });
    }

    if (toImport.length === 0) {
      return res.status(400).json({
        error: 'None of the rows could be matched to a card. Each row needs a set and a card number (or a Bindarr card ID).',
        code: 'import_no_match',
        unresolved,
      });
    }

    // Each copy is filed under the game of the card it resolved to, not the
    // file's Game column — which older exports did not have, so it defaulted
    // every Magic and Lorcana row to Pokémon.
    const gameOfCard = new Map();
    for (const { cardId } of toImport) {
      if (gameOfCard.has(cardId)) continue;
      const row = await db.get(`SELECT game FROM card_cache WHERE id = ?`, [cardId]);
      gameOfCard.set(cardId, (row && games.isGame(row.game) && row.game) || cardApi.gameOf(cardId) || games.LEGACY_GAME);
    }

    let importedCount = 0;
    let clampedRows = 0;
    let undatedRows = 0;
    let wishlisted = 0;
    let filedCount = 0;
    let unplacedCount = 0;
    let ruleRejectedCount = 0;
    let createdContainers = 0;
    // A wishlist row (an older Bindarr file's wanted card) goes on the default
    // Wishlist, its quantity the copies wanted, rather than becoming copies.
    const wanted = toImport.filter(({ item }) => isWishlistRow(item));
    const owned = toImport.filter(({ item }) => !isWishlistRow(item));

    const useLocationPlan = locationPlan && locationPlan.mode === 'map' && locationPlan.mapping && typeof locationPlan.mapping === 'object';
    const planMapping = new Map();
    if (useLocationPlan) {
      for (const [key, val] of Object.entries(locationPlan.mapping)) {
        if (val && typeof val === 'object') planMapping.set(String(key).trim().toLowerCase(), val);
      }
    }

    await db.withTransaction(async () => {
      if (wanted.length) {
        const result = await wantCards(req.user.id, wanted.map(({ item, cardId }) => ({
          card_id: cardId,
          quantity: clampImportQuantity(item.quantity).copies,
          notes: typeof item.notes === 'string' ? item.notes : '',
        })));
        wishlisted = result.added + result.merged;
      }

      // Resolve or create target containers up front when location_plan is active.
      const resolvedTargets = new Map(); // lowerSourceName -> locationId
      if (useLocationPlan && planMapping.size > 0) {
        const existingLocs = await db.all(`SELECT id, name FROM locations WHERE user_id = ?`, [req.user.id]);
        const existingById = new Map(existingLocs.map(l => [Number(l.id), l]));
        const existingByLower = new Map(existingLocs.map(l => [String(l.name || '').trim().toLowerCase(), l]));

        // Gather metadata from owned rows for any container that may be created.
        const sourceMeta = new Map();
        for (const { item, cardId } of owned) {
          const locName = cleanLocationName(item.location_name);
          if (!locName) continue;
          const key = locName.toLowerCase();
          if (!sourceMeta.has(key)) {
            sourceMeta.set(key, {
              name: locName,
              type: item.location_type || (item.location_config && item.location_config.type) || 'Binder',
              config: item.location_config && typeof item.location_config === 'object' ? item.location_config : null,
              games: new Set(),
            });
          }
          const g = gameOfCard.get(cardId);
          if (g) sourceMeta.get(key).games.add(g);
        }

        for (const [lowerKey, directive] of planMapping.entries()) {
          if (directive.action === 'existing') {
            const targetId = Number(directive.location_id);
            if (existingById.has(targetId)) {
              resolvedTargets.set(lowerKey, targetId);
            }
          } else if (directive.action === 'create') {
            const existing = existingByLower.get(lowerKey);
            if (existing) {
              resolvedTargets.set(lowerKey, existing.id);
              continue;
            }
            const meta = sourceMeta.get(lowerKey);
            if (!meta) continue;
            const cfg = directive.copy_rules !== false && meta.config ? meta.config : null;
            const locType = (cfg && cfg.type) || meta.type || 'Binder';
            const locGame = (cfg && cfg.game) || (meta.games.size === 1 ? [...meta.games][0] : 'all');
            const created = await db.run(
              `INSERT INTO locations (
                 name, type, game, sort_order, foil_sorting, rule_type, rule_config,
                 allow_stacking, stack_mix_finishes, stack_limit, fixed_slots, overflow_target, page_columns, user_id
               ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
              [
                meta.name,
                locType,
                locGame,
                (cfg && cfg.sort_order) || 'custom',
                (cfg && cfg.foil_sorting) || 'together',
                (cfg && cfg.rule_type) || 'none',
                (cfg && cfg.rule_config) || null,
                cfg && cfg.allow_stacking ? 1 : 0,
                cfg && cfg.stack_mix_finishes ? 1 : 0,
                (cfg && cfg.stack_limit) || null,
                (cfg && cfg.fixed_slots) || null,
                (cfg && cfg.overflow_target) || 'unsorted',
                (cfg && Number(cfg.page_columns) > 0) ? Number(cfg.page_columns) : null,
                req.user.id,
              ]
            );
            const newLocId = created.lastID;
            const plan = defaultCompartmentPlan(locType);
            const cap = (cfg && Number(cfg.compartment_capacity) > 0) ? Number(cfg.compartment_capacity) : plan.capacity;
            const compCount = (cfg && Number(cfg.compartment_count) > 0)
              ? Math.min(200, Math.floor(Number(cfg.compartment_count)))
              : plan.count;
            for (let idx = 1; idx <= compCount; idx++) {
              await db.run(
                `INSERT INTO compartments (location_id, idx, capacity) VALUES (?, ?, ?)`,
                [newLocId, idx, cap]
              );
            }
            existingById.set(newLocId, { id: newLocId, name: meta.name });
            existingByLower.set(lowerKey, { id: newLocId, name: meta.name });
            resolvedTargets.set(lowerKey, newLocId);
            createdContainers++;
          }
        }
      }

      const copiesByTarget = new Map(); // locationId -> [{ entry_id, card_id, printing, language, added_at }]

      for (const { item, cardId } of owned) {
        // A copy is a row, never a quantity on one row: a stacked row cannot be
        // filed into separate slots or lent to a deck one copy at a time (#64).
        // Backups and third-party CSVs still carry a quantity column, so expand
        // it here, the same way POST /collection does — clamped into range
        // rather than refused, so one odd cell does not sink the file.
        const { copies, clamped } = clampImportQuantity(item.quantity);
        if (clamped) clampedRows++;
        // The date the file says the copy was added (a Bindarr export, CSV or JSON,
        // carries it), read the way an edit reads one; without a usable one, now.
        // A bad cell does not sink the file, as with quantities.
        const added = item.added_at == null || item.added_at === '' ? null : readAddedAt(String(item.added_at));
        if (added && added.error) undatedRows++;
        const addedAt = added && !added.error ? added.value : null;
        const locName = cleanLocationName(item.location_name);
        const targetLocationId = locName ? resolvedTargets.get(locName.toLowerCase()) || null : null;

        for (let i = 0; i < copies; i++) {
          const inserted = await db.run(
            `INSERT INTO collection
             (card_id, user_id, quantity, condition, printing, language, purchase_price, game, added_at)
             VALUES (?, ?, 1, ?, ?, ?, ?, ?, COALESCE(?, CURRENT_TIMESTAMP))`,
            [
              cardId,
              req.user.id,
              item.condition || 'Near Mint',
              item.printing || 'Normal',
              item.language || 'English',
              item.purchase_price || 0,
              gameOfCard.get(cardId),
              addedAt
            ]
          );
          importedCount++;
          if (targetLocationId) {
            if (!copiesByTarget.has(targetLocationId)) copiesByTarget.set(targetLocationId, []);
            copiesByTarget.get(targetLocationId).push({
              entry_id: inserted.lastID,
              card_id: cardId,
              printing: item.printing || 'Normal',
              language: item.language || 'English',
              added_at: addedAt || undefined,
            });
          }
        }
      }

      // File imported copies into their resolved containers using full container rules.
      for (const [targetLocationId, copyList] of copiesByTarget.entries()) {
        const { placements, plan } = await placeCopies({
          locationId: targetLocationId,
          userId: req.user.id,
          copies: copyList,
        });
        for (let i = 0; i < copyList.length; i++) {
          const p = placements[i];
          if (p && p.compartment_id != null) {
            await db.run(
              `UPDATE collection SET location_id = ?, compartment_id = ?, position = ? WHERE id = ? AND user_id = ?`,
              [p.location_id ?? targetLocationId, p.compartment_id, p.position, copyList[i].entry_id, req.user.id]
            );
            if (p.evictedPlacement) {
              await applyEvictionAndTask(db, req.user.id, p.evictedPlacement);
            }
            filedCount++;
          } else if (p && p.rejected) {
            ruleRejectedCount++;
          } else {
            unplacedCount++;
          }
        }
        if (plan) {
          await rebalanceCompartments(db, plan.touched());
        }
      }
    });

    const unmatched = unmatchedCount ? ` ${unmatchedCount} unmatched ManaBox printings were skipped.` : '';
    const empty = noCopies
      ? ` ${noCopies} row${noCopies === 1 ? '' : 's'} with a quantity of 0 (or none readable) ${noCopies === 1 ? 'was' : 'were'} skipped.`
      : '';
    const adjusted = clampedRows
      ? ` ${clampedRows} row${clampedRows === 1 ? '' : 's'} had a quantity outside 1–${MAX_QUANTITY} and ${clampedRows === 1 ? 'was' : 'were'} imported with the nearest number in range.`
      : '';
    const undated = undatedRows
      ? ` ${undatedRows} row${undatedRows === 1 ? '' : 's'} had a date added that is not a date (or is in the future) and ${undatedRows === 1 ? 'was' : 'were'} dated today.`
      : '';
    // Named, not just counted: the list is what lets the user fix the file.
    const examples = unresolved.slice(0, 5).map(r => [r.name, r.set, r.number && `#${r.number}`].filter(Boolean).join(' ')).join(', ');
    const skipped = unresolved.length
      ? ` ${unresolved.length} row${unresolved.length === 1 ? '' : 's'} could not be matched to a card and ${unresolved.length === 1 ? 'was' : 'were'} skipped (${examples}${unresolved.length > 5 ? ', …' : ''}). Check their set and card number, then import them again.`
      : '';
    const onWishlist = wishlisted
      ? ` ${wishlisted} wishlist card${wishlisted === 1 ? '' : 's'} went on your Wishlist.`
      : '';
    const containerParts = [];
    if (createdContainers) containerParts.push(`created ${createdContainers} container${createdContainers === 1 ? '' : 's'}`);
    if (filedCount) containerParts.push(`filed ${filedCount} into containers`);
    if (ruleRejectedCount) containerParts.push(`${ruleRejectedCount} stayed in Unsorted (did not match container rules)`);
    if (unplacedCount) containerParts.push(`${unplacedCount} stayed in Unsorted (container/pocket full)`);
    const containerNote = containerParts.length ? ` (${containerParts.join('; ')}).` : '';
    return res.json({
      success: true,
      count: importedCount,
      filed: filedCount,
      unplaced: unplacedCount,
      rule_rejected: ruleRejectedCount,
      created_containers: createdContainers,
      wishlisted,
      clamped: clampedRows,
      undated: undatedRows,
      unresolved,
      message: `Successfully imported ${importedCount} items.${containerNote}${onWishlist}${unmatched}${empty}${adjusted}${undated}${skipped}`,
    });
  } catch (error) {
    console.error('Import failed:', error);
    return res.status(500).json({ error: 'Import failed', code: 'import_failed' });
  }
});

// Build a physical box from matching, unfiled cards the user already owns.
router.post('/import-container', importLimiter, async (req, res) => {
  const { data, name } = req.body;
  const containerName = String(name || '').trim();
  if (!data || !containerName) {
    return res.status(400).json({ error: 'Container name and ManaBox data are required' });
  }

  try {
    const items = parseManaboxText(data);
    if (items.length === 0) return res.status(400).json({ error: 'No ManaBox cards found', code: 'manabox_empty' });
    if (items.length > MAX_IMPORT_ROWS) return tooManyRows(res, items.length);
    const duplicate = await db.get(`SELECT id FROM locations WHERE name = ? AND user_id = ?`, [containerName, req.user.id]);
    if (duplicate) return res.status(400).json({ error: 'A location with this name already exists', code: 'location_name_taken' });

    const { pairs } = await scryfallApi.bulkFetchByIdentifier(items.map(item => ({
      ...item,
      set_id: item.set_code,
      number: item.collector_number
    })));
    if (pairs.length === 0) return res.status(400).json({ error: 'No ManaBox cards matched Scryfall', code: 'manabox_no_match' });

    const requested = pairs.reduce((total, { row }) => total + row.quantity, 0);
    let locationId;
    let count = 0;
    await db.withTransaction(async () => {
      const entries = [];
      for (const { row, card } of pairs) {
        let remaining = row.quantity;
        const owned = await db.all(`
          SELECT id FROM collection
          WHERE user_id = ? AND card_id = ? AND printing = ? AND list_type = 'collection'
            AND location_id IS NULL AND quantity = 1
          ORDER BY id
          LIMIT ?
        `, [req.user.id, card.id, row.printing || 'Normal', remaining]);
        for (const entry of owned) {
          entries.push(entry.id);
          remaining--;
        }
      }

      count = entries.length;
      const location = await db.run(`
        INSERT INTO locations (name, type, sort_order, foil_sorting, rule_type, game, user_id)
        VALUES (?, 'Box', 'custom', 'normals_first', 'any', 'mtg', ?)
      `, [containerName, req.user.id]);
      locationId = location.lastID;
      const compartment = await db.run(
        `INSERT INTO compartments (location_id, idx, capacity) VALUES (?, 1, ?)`,
        [locationId, Math.max(1, count)]
      );

      for (let index = 0; index < entries.length; index++) {
        await db.run(
          `UPDATE collection SET location_id = ?, compartment_id = ?, position = ? WHERE id = ? AND user_id = ?`,
          [locationId, compartment.lastID, (index + 1) * 1000, entries[index], req.user.id]
        );
      }
    });

    const missing = requested - count;
    const skipped = missing ? ` ${missing} card${missing === 1 ? '' : 's'} not found in Unsorted.` : '';
    res.status(201).json({ id: locationId, count, missing, message: `Created ${containerName} with ${count} cards.${skipped}` });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to import container', code: 'import_failed' });
  }
});

module.exports = router;
