const express = require('express');
const db = require('../db');
const cardApi = require('../utils/cardApi');
const games = require('../utils/games');
const { parseCardRow, recordPrice } = require('../utils/priceHelpers');
const { validateDeckAddition, loadRules } = require('../utils/deckRules');
const {
  DeckAllocationError, deckAvailability, locationsFor, checkoutDeck, returnDeck, deleteDeck, syncDeckAllocation,
} = require('../utils/deckAllocation');
const scryfallApi = require('../scryfallApi');
const setListing = require('../setListing');
const { numberKey } = require('../utils/setCompletion');
const { parseManaboxText, parseDecklistLine } = require('../utils/csvMappers');

const router = express.Router();

// A deck card's copy count, or null. Whole numbers only, from 1: parseInt turned
// 2.5 into 2 and let 0 through as a row nobody could see, and removing a card is
// DELETE /:id/cards/:card_id, which is what the deck builder sends for zero.
const MAX_DECK_QUANTITY = 999;
function deckQuantity(raw) {
  const n = typeof raw === 'string' && /^\s*\d+\s*$/.test(raw) ? Number(raw) : raw;
  return Number.isInteger(n) && n >= 1 && n <= MAX_DECK_QUANTITY ? n : null;
}

// A pasted decklist as [card_id, quantity] pairs, in line order, from cached cards
// only: the printing a line names (set code and collector number, English first)
// when it is cached, else the first cached card of that name. Lines that match
// nothing are dropped, as they always were.
//
// One query per kind of lookup for the whole list, not one per line: matching a
// lower-cased name cannot use an index, so every line was a scan of card_cache —
// 8 ms a line at 20,000 cached cards.
// PTCGL / Pokemon.com 3-letter set codes -> TCGdex & pokemontcg.io set_ids.
// TCGdex's /v2/en/sets brief leaves sets.ptcgo_code blank, so without this
// table a Pokemon.com decklist ("Mega Lucario ex MEG 77", "Surfer SSP 187")
// cannot map its set code to me01 / sv08.
const PTCGL_SET_ALIASES = {
  // Mega Evolution
  meg: ['me01', 'me1'], pfl: ['me02', 'me2'], asc: ['me02.5', 'me2pt5'], mep: ['mep'],
  // Scarlet & Violet
  svi: ['sv01', 'sv1'], pal: ['sv02', 'sv2'], obf: ['sv03', 'sv3'], mew: ['sv03.5', 'sv3pt5'],
  par: ['sv04', 'sv4'], paf: ['sv04.5', 'sv4pt5'], tef: ['sv05', 'sv5'], twm: ['sv06', 'sv6'],
  sfa: ['sv06.5', 'sv6pt5'], scr: ['sv07', 'sv7'], ssp: ['sv08', 'sv8'], pre: ['sv08.5', 'sv8pt5'],
  jtg: ['sv09', 'sv9'], dri: ['sv10'], blk: ['sv10.5b', 'sv10pt5b'], wht: ['sv10.5w', 'sv10pt5w'],
  svp: ['svp'], sve: ['sve'],
  // Sword & Shield
  ssh: ['swsh1'], rcl: ['swsh2'], daa: ['swsh3'], cpa: ['swsh3.5', 'swsh35'],
  viv: ['swsh4'], shf: ['swsh4.5', 'swsh45'], bst: ['swsh5'], cre: ['swsh6'],
  evs: ['swsh7'], cel: ['cel25'], fst: ['swsh8'], brs: ['swsh9'],
  asr: ['swsh10'], pgo: ['swsh10.5', 'pgo'], lor: ['swsh11'], sit: ['swsh12'],
  crz: ['swsh12.5', 'swsh12pt5'], 'pr-sw': ['swshp'],
};

async function resolveDecklistDetailed(text, game) {
  const lines = String(text || '').split('\n').map(parseDecklistLine).filter(p => p && p.quantity > 0);
  if (!lines.length) return [];
  const lower = (v) => String(v || '').replace(/[A-Z]/g, c => c.toLowerCase());
  const CHUNK = 300;

  // Map set codes & PTCGO/PTCGL codes to canonical set_ids present in `sets`.
  const setAlias = new Map();
  const knownSetIds = new Set();
  const gameSets = await db.all(`SELECT id, ptcgo_code FROM sets WHERE game = ?`, [game]);
  for (const s of gameSets) {
    const idLow = lower(s.id);
    knownSetIds.add(idLow);
    setAlias.set(idLow, idLow);
    const bare = idLow.replace(/^[a-z]+-/, '');
    if (bare && bare !== idLow && !setAlias.has(bare)) setAlias.set(bare, idLow);
    if (s.ptcgo_code) setAlias.set(lower(s.ptcgo_code), idLow);
  }
  if (game === 'pokemon') {
    for (const [code, candidates] of Object.entries(PTCGL_SET_ALIASES)) {
      if (setAlias.has(code)) continue;
      const present = candidates.find(c => knownSetIds.has(c));
      setAlias.set(code, present || candidates[0]);
    }
  }
  const canonicalSet = (code) => {
    const k = lower(code);
    return setAlias.get(k) || k;
  };
  const candidateSetsFor = (code) => {
    const k = lower(code);
    const out = [canonicalSet(k)];
    if (game === 'pokemon' && PTCGL_SET_ALIASES[k]) {
      for (const c of PTCGL_SET_ALIASES[k]) {
        if (!out.includes(c)) out.push(c);
      }
    }
    return out;
  };

  const byPrinting = new Map();
  const loadCachedSetRows = async (setIds) => {
    for (let i = 0; i < setIds.length; i += CHUNK) {
      const part = setIds.slice(i, i + CHUNK);
      const rows = await db.all(
        `SELECT id, name, set_id, set_name, number, image_url, LOWER(set_id) AS set_key
           FROM card_cache
          WHERE game = ? AND LOWER(set_id) IN (${part.map(() => '?').join(', ')})
          ORDER BY language = 'English' DESC, rowid`,
        [game, ...part]
      );
      for (const r of rows) {
        const nk = numberKey(r.number);
        const exactKey = JSON.stringify([r.set_key, String(r.number || '').toLowerCase()]);
        const normKey = JSON.stringify([r.set_key, nk]);
        if (!byPrinting.has(exactKey)) byPrinting.set(exactKey, r);
        if (nk && !byPrinting.has(normKey)) byPrinting.set(normKey, r);
      }
    }
  };

  const findPrinting = (setCode, num) => {
    if (!setCode || !num) return null;
    const numLow = String(num).toLowerCase();
    const numNorm = numberKey(num);
    for (const sk of candidateSetsFor(setCode)) {
      const hit = byPrinting.get(JSON.stringify([sk, numLow]))
        || (numNorm ? byPrinting.get(JSON.stringify([sk, numNorm])) : null);
      if (hit) return hit;
    }
    return null;
  };

  const requestedSets = [...new Set(
    lines.filter(p => p.set_code && p.collector_number).flatMap(p => candidateSetsFor(p.set_code))
  )];
  if (requestedSets.length) {
    await loadCachedSetRows(requestedSets);
    let missingLines = lines.filter(p => p.set_code && p.collector_number && !findPrinting(p.set_code, p.collector_number));
    if (missingLines.length) {
      if (game === 'mtg') {
        // Batch-fetch exact (set, collector_number) printings from Scryfall (75/req),
        // which handles Commander decks spanning 30+ sets cleanly without fetching every full set.
        const fetched = await scryfallApi.bulkFetchByIdentifier(missingLines.map(p => ({
          name: p.name,
          set_id: p.set_code,
          number: p.collector_number,
        }))).catch((err) => {
          console.warn('MTG bulkFetchByIdentifier failed during decklist resolve:', err.message);
          return null;
        });
        if (fetched && Array.isArray(fetched.cards) && fetched.cards.length) {
          await scryfallApi.cacheCards(fetched.cards).catch(() => null);
          const refreshedSets = [...new Set(missingLines.flatMap(p => candidateSetsFor(p.set_code)))];
          await loadCachedSetRows(refreshedSets);
        }
        // If anything is still missing (e.g. a batch timed out), fall back to set listings
        // for up to 6 missing sets so precon/Commander imports still get exact printings.
        missingLines = lines.filter(p => p.set_code && p.collector_number && !findPrinting(p.set_code, p.collector_number));
        if (missingLines.length && setListing.supports(game)) {
          const missingSets = [...new Set(missingLines.map(p => canonicalSet(p.set_code)))];
          for (const sid of missingSets.slice(0, 6)) {
            await setListing.getListing(game, sid, 'en').catch(() => null);
          }
          await loadCachedSetRows(missingSets);
        }
      } else if (setListing.supports(game)) {
        const missingSets = [...new Set(missingLines.map(p => canonicalSet(p.set_code)))];
        for (const sid of missingSets.slice(0, 12)) {
          await setListing.getListing(game, sid, 'en').catch(() => null);
        }
        await loadCachedSetRows(missingSets);
      }
    }
  }

  // Name fallback candidates: exact name, subtitle-stripped ("Boss's Orders (Ghetsis)" -> "Boss's Orders"),
  // and "Basic Fighting Energy" -> "Fighting Energy".
  const nameVariants = (raw) => {
    const base = lower(raw);
    const out = [base];
    const noSub = base.replace(/\s*\([^)]+\)\s*$/, '').trim();
    if (noSub && noSub !== base) out.push(noSub);
    const noBasic = base.replace(/^basic\s+/, '').trim();
    if (noBasic && noBasic !== base) out.push(noBasic);
    return out;
  };
  const byName = new Map();
  // Never let non-playable MTG Art Series / Token / Emblem cards hijack a decklist
  // name lookup (e.g. "Island" matching "Avatar: the Last Airbender Art Series #51"
  // or "Jubilation" matching "Lorwyn Eclipsed Art Series #48").
  const playableFilter = game === 'mtg'
    ? `AND COALESCE(set_name, '') NOT LIKE '%Art Series%'
       AND COALESCE(subtypes, '') NOT LIKE '%"Token"%'
       AND COALESCE(subtypes, '') NOT LIKE '%"Emblem"%'
       AND COALESCE(subtypes, '') NOT IN ('["Card"]', '["Card","Card"]')`
    : '';
  const loadCachedNames = async (nameList) => {
    for (let i = 0; i < nameList.length; i += CHUNK) {
      const part = nameList.slice(i, i + CHUNK);
      const rows = await db.all(
        `SELECT id, name, set_id, set_name, number, image_url, LOWER(name) AS name_key
           FROM card_cache
          WHERE game = ? AND LOWER(name) IN (${part.map(() => '?').join(', ')})
            ${playableFilter}
          ORDER BY rowid`,
        [game, ...part]
      );
      for (const r of rows) if (!byName.has(r.name_key)) byName.set(r.name_key, r);
    }
  };
  const names = [...new Set(lines.flatMap(p => nameVariants(p.name)).filter(Boolean))];
  await loadCachedNames(names);

  // For MTG, if any lines still didn't match by exact printing or cached name
  // (e.g. a set/collector-number mismatch or uncached name-only line), fetch by
  // exact name from Scryfall in one batch so basic lands and cards never drop.
  if (game === 'mtg') {
    const unresolvedByName = lines.filter(p => !findPrinting(p.set_code, p.collector_number)
      && !nameVariants(p.name).some(nv => byName.has(nv)));
    if (unresolvedByName.length) {
      const fetchedByName = await scryfallApi.bulkFetchByIdentifier(
        unresolvedByName.map(p => ({ name: p.name }))
      ).catch(() => null);
      if (fetchedByName && Array.isArray(fetchedByName.cards) && fetchedByName.cards.length) {
        await scryfallApi.cacheCards(fetchedByName.cards).catch(() => null);
        await loadCachedNames([...new Set(unresolvedByName.flatMap(p => nameVariants(p.name)).filter(Boolean))]);
      }
    }
  }

  return lines.map(p => {
    const printing = findPrinting(p.set_code, p.collector_number);
    let named = null;
    if (!printing) {
      for (const nv of nameVariants(p.name)) {
        if (byName.has(nv)) { named = byName.get(nv); break; }
      }
    }
    return {
      parsed: p,
      card: printing || named || null,
    };
  });
}

async function resolveDecklistLines(text, game) {
  const resolved = await resolveDecklistDetailed(text, game);
  return resolved.filter(r => r.card).map(r => [r.card.id, r.parsed.quantity]);
}

// An allocation refusal carries its own status (and, for a short checkout, the
// cards missing); anything else is a genuine 500.
function sendAllocationError(res, error, fallback) {
  if (error instanceof DeckAllocationError) {
    return res.status(error.status).json({ error: error.message, code: error.code, ...(error.details ? { details: error.details } : {}) });
  }
  console.error(error);
  return res.status(500).json({ error: fallback });
}

// Get User Decks
router.get('/', async (req, res) => {
  try {
    const query = `
      SELECT
        d.id,
        d.name,
        d.description,
        d.game,
        d.format,
        d.category,
        d.accent_color,
        d.target_size,
        d.any_printing,
        d.created_at,
        d.checked_out,
        d.checked_out_at,
        COUNT(dc.card_id) as total_card_types,
        COALESCE(SUM(dc.quantity), 0) as total_cards
      FROM decks d
      LEFT JOIN deck_cards dc ON d.id = dc.deck_id
      WHERE d.user_id = ?
      GROUP BY d.id
      ORDER BY d.created_at DESC
    `;
    const rows = await db.all(query, [req.user.id]);
    // A Magic list may keep its tokens and emblems handy; they are no part of the
    // deck, so the totals the deck list shows leave them out (#184), by the same
    // rule the editor and Deck Health use. The LIKE only narrows the rows read.
    const extras = await db.all(
      `SELECT dc.deck_id, dc.quantity, cc.name, cc.supertype, cc.subtypes, d.game
       FROM deck_cards dc
       JOIN decks d ON d.id = dc.deck_id
       JOIN card_cache cc ON cc.id = dc.card_id
       WHERE d.user_id = ? AND (cc.subtypes LIKE '%Token%' OR cc.subtypes LIKE '%Emblem%')`,
      [req.user.id]
    );
    if (extras.length) {
      const rules = await loadRules();
      const byDeck = new Map(rows.map(r => [r.id, r]));
      for (const e of extras) {
        const deck = byDeck.get(e.deck_id);
        if (!deck || !rules.isOutsideDeck(e, e.game)) continue;
        deck.total_cards -= e.quantity;
        deck.total_card_types -= 1;
      }
    }
    res.json(rows);
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to retrieve decks' });
  }
});

// Create Deck
router.post('/', async (req, res) => {
  const { 
    name, 
    description = '', 
    game = 'pokemon',
    format = 'Standard',
    category = 'Competitive',
    accent_color = '#eab308',
    target_size = 60,
    any_printing,
    decklist_text = '',
    decklist_format = 'plain'
  } = req.body;

  if (!name) {
    return res.status(400).json({ error: 'Deck name is required', code: 'deck_name_required' });
  }
  // A game the registry does not know is refused; it used to become a Pokémon deck.
  const deckGame = games.parseGame(game);
  if (!deckGame || !games.hasFeature(deckGame, 'decks')) {
    return res.status(400).json({ error: 'Invalid game' });
  }
  const targetSizeNum = parseInt(target_size, 10) || 60;

  try {
    // Unset means the game's default: on for Magic and Lorcana, never for Pokémon,
    // whose printings are not interchangeable.
    const rules = await loadRules();
    const anyPrinting = rules.supportsAnyPrinting(deckGame)
      && (any_printing === undefined ? rules.defaultAnyPrinting(deckGame) : !!any_printing);

    // Optional decklist import, resolved to [card_id, quantity] pairs BEFORE
    // anything is written: the deck used to be inserted first and the cards looked
    // up after, so a Scryfall failure left half a deck, and the retry made another.
    let deckCards = [];
    if (decklist_text && typeof decklist_text === 'string') {
      if (decklist_format === 'manabox' && deckGame === 'mtg') {
        // ManaBox identifies a printing by set and collector number, so resolve
        // those identifiers in batches instead of guessing from a card name shared
        // by many printings.
        const items = parseManaboxText(decklist_text);
        const { cards, pairs } = await scryfallApi.bulkFetchByIdentifier(items.map(item => ({
          ...item,
          set_id: item.set_code,
          number: item.collector_number
        })));
        await scryfallApi.cacheCards(cards);
        deckCards = pairs.map(({ row, card }) => [card.id, row.quantity]);
      } else {
        deckCards = await resolveDecklistLines(decklist_text, deckGame);
      }
    }

    // The deck and its cards together, or neither.
    const newDeckId = await db.withTransaction(async () => {
      const result = await db.run(
        `INSERT INTO decks (name, description, game, format, category, accent_color, target_size, any_printing, user_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [name, description, deckGame, format, category, accent_color, targetSizeNum, anyPrinting ? 1 : 0, req.user.id]
      );
      for (const [cardId, quantity] of deckCards) {
        await db.run(
          `INSERT INTO deck_cards (deck_id, card_id, quantity) VALUES (?, ?, ?)
           ON CONFLICT(deck_id, card_id) DO UPDATE SET quantity = quantity + EXCLUDED.quantity`,
          [result.lastID, cardId, quantity]
        );
      }
      return result.lastID;
    });

    res.status(201).json({ message: 'Deck created successfully', id: newDeckId });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to create deck' });
  }
});

// Get Deck Details (with Cards)
router.get('/:id', async (req, res) => {
  const { id } = req.params;
  try {
    const deck = await db.get(`SELECT * FROM decks WHERE id = ? AND user_id = ?`, [id, req.user.id]);
    if (!deck) {
      return res.status(404).json({ error: 'Deck not found' });
    }

    // The card text the deck rules read comes along (shared/deckRules.mjs runs in
    // the deck builder too); ownership comes from the allocation plan, one pass over
    // the collection for the whole deck.
    const cards = await db.all(`
      SELECT
        dc.quantity,
        dc.is_commander,
        cc.id,
        cc.name, cc.printed_name,
        cc.supertype,
        cc.subtypes,
        cc.types,
        cc.rarity,
        cc.set_id,
        cc.set_name,
        cc.number,
        cc.image_url,
        cc.price_trend,
        cc.cmc,
        cc.color_identity,
        cc.oracle_id,
        cc.oracle_text,
        cc.game,
        cc.orientation
      FROM deck_cards dc
      JOIN card_cache cc ON dc.card_id = cc.id
      WHERE dc.deck_id = ?
    `, [id]);
    const availability = await deckAvailability(deck, req.user.id);

    res.json({
      ...deck,
      cards: cards.map(row => {
        const p = availability.get(row.id);
        return {
          ...parseCardRow(row),
          // Copies of this card (any printing, when the deck accepts it) owned, and
          // how many of those other checked-out decks hold.
          owned_qty: p ? p.owned : 0,
          locked_qty: p ? p.locked : 0,
          locked_decks: p && p.lockedBy.size ? [...p.lockedBy].join(', ') : null,
          // How many copies the deck has to play with — what it holds when checked
          // out, what a checkout would take otherwise — and how many it lacks.
          allocated_qty: p ? row.quantity - p.need : 0,
          missing_qty: p ? p.need : row.quantity,
        };
      })
    });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to retrieve deck details' });
  }
});

// Get physical locations for cards in a deck
router.get('/:id/locations', async (req, res) => {
  const { id } = req.params;
  try {
    const deck = await db.get(`SELECT * FROM decks WHERE id = ? AND user_id = ?`, [id, req.user.id]);
    if (!deck) return res.status(404).json({ error: 'Deck not found' });

    // A checked-out deck's pull list is the copies it actually holds; any other
    // deck's is what checking it out would take. Copies another checked-out deck
    // holds are never offered — they are not in storage to be pulled.
    res.json(locationsFor(await deckAvailability(deck, req.user.id)));
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to retrieve card locations' });
  }
});

// Update Deck Metadata
router.put('/:id', async (req, res) => {
  const { id } = req.params;
  const { name, description = '', format, category, accent_color, target_size, any_printing } = req.body;

  if (!name || !String(name).trim()) {
    return res.status(400).json({ error: 'Deck name is required', code: 'deck_name_required' });
  }
  const targetSize = target_size === undefined ? null : parseInt(target_size, 10);
  if (target_size !== undefined && (!Number.isInteger(targetSize) || targetSize < 1 || targetSize > 300)) {
    return res.status(400).json({ error: 'target_size must be between 1 and 300' });
  }

  try {
    const deck = await db.get(`SELECT id, game, checked_out, any_printing FROM decks WHERE id = ? AND user_id = ?`, [id, req.user.id]);
    if (!deck) {
      return res.status(404).json({ error: 'Deck not found or unauthorized' });
    }
    const rules = await loadRules();
    const anyPrinting = any_printing === undefined
      ? null
      : (rules.supportsAnyPrinting(deck.game || 'pokemon') && !!any_printing ? 1 : 0);

    await db.run(
      `UPDATE decks
       SET name = ?, description = ?, format = COALESCE(?, format), category = COALESCE(?, category),
           accent_color = COALESCE(?, accent_color), target_size = COALESCE(?, target_size),
           any_printing = COALESCE(?, any_printing)
       WHERE id = ? AND user_id = ?`,
      [String(name).trim(), description, format, category, accent_color, targetSize, anyPrinting, id, req.user.id]
    );

    // Out on the table, a deck that stops accepting other printings gives those
    // copies back (and one that starts may pick some up).
    if (deck.checked_out && anyPrinting !== null && anyPrinting !== deck.any_printing) {
      await syncDeckAllocation(deck.id, req.user.id);
    }

    res.json({ message: 'Deck updated successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update deck' });
  }
});

// Delete Deck
router.delete('/:id', async (req, res) => {
  const { id } = req.params;
  try {
    // Ownership is checked inside, and the cascade (cards, held copies) is manual.
    await deleteDeck(id, req.user.id);
    res.json({ message: 'Deck deleted successfully' });
  } catch (error) {
    sendAllocationError(res, error, 'Failed to delete deck');
  }
});

// Add/Update Card in Deck
router.post('/:id/cards', async (req, res) => {
  const { id } = req.params;
  const { card_id } = req.body;
  const quantity = deckQuantity(req.body.quantity === undefined ? 1 : req.body.quantity);

  if (!card_id) {
    return res.status(400).json({ error: 'card_id is required' });
  }
  if (quantity === null) {
    return res.status(400).json({ error: `quantity must be a whole number from 1 to ${MAX_DECK_QUANTITY}` });
  }
  if (typeof card_id !== 'string') {
    return res.status(400).json({ error: 'card_id must be a string' });
  }

  try {
    // Verify deck ownership
    const deck = await db.get(`SELECT id, checked_out FROM decks WHERE id = ? AND user_id = ?`, [id, req.user.id]);
    if (!deck) {
      return res.status(404).json({ error: 'Deck not found or unauthorized' });
    }

    // Ensure card metadata exists in cache. Dispatch on the ID, because only the
    // provider that minted it can resolve it: this asked pokemontcg.io for every
    // uncached card, and tcgApi.getCardById short-circuits on 'mtg-' and
    // 'tcgdex-' ids to whatever is cached — so an uncached MTG or non-English
    // Pokémon card came back null and the deck refused it as "not found on the
    // Pokémon TCG API", for a card that exists on a provider it never asked.
    let card = await db.get(`SELECT id FROM card_cache WHERE id = ?`, [card_id]);
    if (!card) {
      console.log(`Card ${card_id} not in cache. Fetching...`);
      const apiCard = await cardApi.getCardById(card_id, { tcgApiKey: req.user.tcg_api_key });
      if (!apiCard) {
        return res.status(404).json({ error: `Card ${card_id} not found on any card provider.` });
      }
    }

    // Enforce deck rules (owned-copy cap + the format's copy limit per name).
    // quantity here is the absolute new count for this card, so validate it directly.
    const check = await validateDeckAddition({ deckId: id, userId: req.user.id, cardId: card_id, newQty: quantity });
    if (!check.ok) return res.status(400).json({ error: check.error });

    // Insert or update quantities
    await db.run(`
      INSERT INTO deck_cards (deck_id, card_id, quantity)
      VALUES (?, ?, ?)
      ON CONFLICT(deck_id, card_id) DO UPDATE SET quantity = ?
    `, [id, card_id, quantity, quantity]);
    if (deck.checked_out) await syncDeckAllocation(deck.id, req.user.id);

    // Record initial price history trend if card is added
    const cacheCard = await db.get(`SELECT price_trend FROM card_cache WHERE id = ?`, [card_id]);
    if (cacheCard) await recordPrice(card_id, cacheCard.price_trend);

    res.json({ message: 'Card added/updated in deck successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to add card to deck' });
  }
});

// Remove Card from Deck
router.delete('/:id/cards/:card_id', async (req, res) => {
  const { id, card_id } = req.params;
  try {
    // Verify deck ownership
    const deck = await db.get(`SELECT id, checked_out FROM decks WHERE id = ? AND user_id = ?`, [id, req.user.id]);
    if (!deck) {
      return res.status(404).json({ error: 'Deck not found or unauthorized' });
    }

    await db.run(`DELETE FROM deck_cards WHERE deck_id = ? AND card_id = ?`, [id, card_id]);
    if (deck.checked_out) await syncDeckAllocation(deck.id, req.user.id);
    res.json({ message: 'Card removed from deck successfully' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to remove card from deck' });
  }
});

// Mark a card as (one of) the deck's commander(s), or unmark it. Whether the
// command zone is legal — how many, which pairs, colour identity — is a warning in
// the deck builder, not a refusal here: a zone is built one card at a time.
router.put('/:id/cards/:card_id/commander', async (req, res) => {
  const { id, card_id } = req.params;
  try {
    const deck = await db.get(`SELECT id FROM decks WHERE id = ? AND user_id = ?`, [id, req.user.id]);
    if (!deck) {
      return res.status(404).json({ error: 'Deck not found or unauthorized' });
    }
    const result = await db.run(
      `UPDATE deck_cards SET is_commander = ? WHERE deck_id = ? AND card_id = ?`,
      [req.body && req.body.commander ? 1 : 0, id, card_id]
    );
    if (result.changes === 0) {
      return res.status(404).json({ error: 'Card is not in this deck' });
    }
    res.json({ message: 'Commander updated' });
  } catch (error) {
    console.error(error);
    res.status(500).json({ error: 'Failed to update commander' });
  }
});

// Checkout Deck (mark as in play). Claims the exact copies the deck takes, all or
// none: a shortfall is a 400 naming each missing card, and copies claimed by a
// concurrent checkout are a 409 — never two decks holding one card.
router.put('/:id/checkout', async (req, res) => {
  try {
    await checkoutDeck(req.params.id, req.user.id);
    res.json({ message: 'Deck checked out successfully' });
  } catch (error) {
    sendAllocationError(res, error, 'Failed to checkout deck');
  }
});

// Return Deck (mark as returned to storage), releasing the copies it held.
router.put('/:id/return', async (req, res) => {
  try {
    await returnDeck(req.params.id, req.user.id);
    res.json({ message: 'Deck returned to storage successfully' });
  } catch (error) {
    sendAllocationError(res, error, 'Failed to return deck');
  }
});

// Resolve a pasted decklist (set code + collector number + name fallback) against
// the deck's game and the user's collection so DeckImportDialog gets exact printings
// and accurate owned counts in one round-trip.
router.post('/:id/resolve-import', async (req, res) => {
  const { text = '' } = req.body || {};
  if (!String(text).trim()) return res.status(400).json({ error: 'Decklist text is required' });
  try {
    const deck = await db.get(
      `SELECT id, game, any_printing FROM decks WHERE id = ? AND user_id = ?`,
      [req.params.id, req.user.id]
    );
    if (!deck) return res.status(404).json({ error: 'Deck not found or unauthorized' });

    const resolved = await resolveDecklistDetailed(String(text), deck.game || 'pokemon');
    const deckCards = await db.all(`SELECT card_id, quantity FROM deck_cards WHERE deck_id = ?`, [deck.id]);
    const inDeckMap = new Map(deckCards.map(r => [r.card_id, r.quantity]));

    // Compute owned quantity per resolved card (exact card_id, or by name when any_printing is enabled).
    const cardIds = [...new Set(resolved.filter(r => r.card).map(r => r.card.id))];
    const ownedByCardId = new Map();
    const ownedByName = new Map();
    if (cardIds.length) {
      const exactRows = await db.all(
        `SELECT card_id, SUM(quantity) AS qty FROM collection
          WHERE user_id = ? AND list_type = 'collection' AND card_id IN (${cardIds.map(() => '?').join(', ')})
          GROUP BY card_id`,
        [req.user.id, ...cardIds]
      );
      for (const r of exactRows) ownedByCardId.set(r.card_id, Number(r.qty) || 0);

      if (deck.any_printing) {
        const names = [...new Set(resolved.filter(r => r.card).map(r => String(r.card.name || '').toLowerCase()))];
        const nameRows = await db.all(
          `SELECT LOWER(cc.name) AS name_key, SUM(c.quantity) AS qty
             FROM collection c JOIN card_cache cc ON cc.id = c.card_id
            WHERE c.user_id = ? AND c.list_type = 'collection' AND cc.game = ?
              AND LOWER(cc.name) IN (${names.map(() => '?').join(', ')})
            GROUP BY LOWER(cc.name)`,
          [req.user.id, deck.game || 'pokemon', ...names]
        );
        for (const r of nameRows) ownedByName.set(r.name_key, Number(r.qty) || 0);
      }
    }

    const items = resolved.map(({ parsed, card }) => {
      const ownedQty = card
        ? (deck.any_printing
          ? (ownedByName.get(String(card.name || '').toLowerCase()) || 0)
          : (ownedByCardId.get(card.id) || 0))
        : 0;
      const inDeckQty = card ? (inDeckMap.get(card.id) || 0) : 0;
      const requestedQty = parsed.quantity;
      return {
        rawName: parsed.name,
        setCode: parsed.set_code || null,
        collectorNumber: parsed.collector_number || null,
        requestedQty,
        ownedQty,
        inDeckQty,
        card,
        status: ownedQty >= requestedQty ? 'full' : ownedQty > 0 ? 'partial' : 'missing',
      };
    });

    res.json({ items });
  } catch (error) {
    console.error('Deck import resolve failed:', error);
    res.status(500).json({ error: 'Failed to resolve decklist' });
  }
});

// Bulk-import resolved cards into an existing deck in one transaction.
// When include_unowned is true (the default for decklist imports), cards not yet
// owned in the user's collection are still added so the user can build/plan a
// full decklist and see missing counts, while format copy limits and game checks
// are still enforced.
router.post('/:id/import', async (req, res) => {
  const { items, include_unowned = true } = req.body || {};
  if (!Array.isArray(items) || items.length === 0) {
    return res.status(400).json({ error: 'items array is required' });
  }
  try {
    const deck = await db.get(
      `SELECT id, game, format, checked_out FROM decks WHERE id = ? AND user_id = ?`,
      [req.params.id, req.user.id]
    );
    if (!deck) return res.status(404).json({ error: 'Deck not found or unauthorized' });

    const deckGame = deck.game || 'pokemon';
    const allowUnowned = Boolean(include_unowned);
    const aggregated = new Map();
    for (const raw of items) {
      const cardId = raw && typeof raw.card_id === 'string' ? raw.card_id.trim() : '';
      const qty = deckQuantity(raw ? raw.quantity : null);
      if (!cardId || qty === null) continue;
      aggregated.set(cardId, Math.min(MAX_DECK_QUANTITY, (aggregated.get(cardId) || 0) + qty));
    }
    if (aggregated.size === 0) {
      return res.status(400).json({ error: 'No valid items to import' });
    }

    let imported = 0;
    const skipped = [];
    await db.withTransaction(async () => {
      for (const [cardId, qty] of aggregated.entries()) {
        const card = await db.get(`SELECT id, name, game FROM card_cache WHERE id = ?`, [cardId]);
        if (!card) {
          skipped.push({ card_id: cardId, error: 'Card not found' });
          continue;
        }
        if ((card.game || 'pokemon') !== deckGame) {
          skipped.push({ card_id: cardId, name: card.name, error: 'Card belongs to another game' });
          continue;
        }
        const check = await validateDeckAddition({
          deckId: deck.id,
          userId: req.user.id,
          cardId,
          newQty: qty,
          allowUnowned,
        });
        if (!check.ok) {
          skipped.push({ card_id: cardId, name: card.name, error: check.error });
          continue;
        }
        await db.run(
          `INSERT INTO deck_cards (deck_id, card_id, quantity)
           VALUES (?, ?, ?)
           ON CONFLICT(deck_id, card_id) DO UPDATE SET quantity = ?`,
          [deck.id, cardId, qty, qty]
        );
        imported++;
      }
    });

    if (deck.checked_out && imported > 0) {
      await syncDeckAllocation(deck.id, req.user.id);
    }

    res.json({ imported, skipped });
  } catch (error) {
    console.error('Deck bulk import failed:', error);
    res.status(500).json({ error: 'Failed to import cards into deck' });
  }
});

module.exports = router;
