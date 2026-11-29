// Local-only provider for user-entered / AI-scanned cards (such as Sports cards)
// that have no external checklist API. Cards live in card_cache and are searched
// directly from SQLite.
'use strict';

const db = require('./db');
const { parseCardRow } = require('./utils/priceHelpers');
const { parseSetList } = require('./utils/setQuery');
const cardSearchSql = require('./utils/cardSearchSql');

async function getCardById(id) {
  if (!id) return null;
  const row = await db.get(`SELECT * FROM card_cache WHERE id = ?`, [id]);
  return row ? parseCardRow(row) : null;
}

async function searchCards(game, { name = '', number = '', set = '', scope = 'local', userId = null, limit = 60, offset = 0 } = {}) {
  const setList = parseSetList(set);
  const query = scope === 'collection' && userId
    ? cardSearchSql.collectionQuery(game, { userId, name, number, setList, limit, offset })
    : cardSearchSql.localCacheQuery(game, { language: 'English', name, number, setList, limit, offset });
  const rows = await db.all(query.sql, query.params);
  return { cards: rows.map(parseCardRow), total: rows.length };
}

function forGame(game) {
  return {
    getCardById,
    searchCards: (opts) => searchCards(game, opts),
    fetchAndCacheSets: async () => [],
  };
}

module.exports = { getCardById, searchCards, forGame };
