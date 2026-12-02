// Stacked tiles: several collection rows (one per physical copy) drawn as one
// card with one number on it. Each tile carries `member_ids`, the entry ids of
// every row it stands for, because the card popup edits that number: it sends
// the ids along with the new quantity, and the server adds or removes copies
// among exactly those rows. Without them the server could only guess at the
// tile, and guessed a different group — a x5 tile of 3 Near Mint + 2 Lightly
// Played set to 4 came out at six.
//
// The first row of a group is the one the tile shows (and the popup edits);
// the rest only add to its quantity.

// The collection view: by card, optionally split by condition and/or printing.
function collectionStackKey(item, { byCondition = false, byPrinting = false } = {}) {
  let key = item.card_id;
  if (byCondition) key += `-${item.condition}`;
  if (byPrinting) key += `-${item.printing}`;
  return key;
}

// "Duplicates only" (#164): a predicate for rows of a card owned more than once,
// counted across all of `rows` (pass the whole collection, not a filtered view,
// so a second copy elsewhere still counts) and grouped like the stacked tiles,
// so splitting by condition or printing narrows what counts as the same card.
export function duplicateRowFilter(rows, options = {}) {
  const copies = new Map();
  for (const item of rows) {
    const key = collectionStackKey(item, options);
    copies.set(key, (copies.get(key) || 0) + (Number(item.quantity) || 1));
  }
  return (item) => (copies.get(collectionStackKey(item, options)) || 0) > 1;
}

export function stackCollectionRows(rows, { byCondition = false, byPrinting = false } = {}) {
  const tiles = new Map();
  for (const item of rows) {
    const key = collectionStackKey(item, { byCondition, byPrinting });
    const tile = tiles.get(key);
    if (!tile) {
      tiles.set(key, { ...item, member_ids: [item.entry_id] });
    } else {
      tile.quantity += item.quantity;
      tile.member_ids.push(item.entry_id);
    }
  }
  return Array.from(tiles.values());
}

const FINISH_PRIORITY = {
  normal: 0, base: 0, unlimited: 0, nonfoil: 0,
  insert: 10, promo: 12, 'reverse holofoil': 20,
  holofoil: 30, foil: 30, chrome: 32, prizm: 34,
  refractor: 38, 'etched foil': 40, 'borderless foil': 42,
  '1st edition': 44, numbered: 46, enchanted: 48, 'starlight / qcr': 48,
  relic: 50, auto: 55,
};

function finishRank(printing) {
  const key = String(printing || 'Normal').trim().toLowerCase();
  if (Object.prototype.hasOwnProperty.call(FINISH_PRIORITY, key)) return FINISH_PRIORITY[key];
  if (/\bauto\b|autograph/i.test(key)) return 55;
  if (/relic|patch|mem/i.test(key)) return 50;
  if (/\/\d+|numbered|gold|black|1\/1/i.test(key)) return 46;
  if (/refractor|prizm|chrome|foil|holo/i.test(key)) return 35;
  return 25;
}

// A binder page on a stacking container: copies of the same card share a
// pocket, keyed the way the server counts occupancy there (card, printing and
// language; or card and language when `mixFinishes` is on). With mixed finishes,
// the highest-ranked finish is displayed on top of the pocket.
export function stackPocketCards(cards, { mixFinishes = false } = {}) {
  const stacks = new Map();
  for (const card of cards) {
    const key = mixFinishes
      ? `${card.card_id}|${card.language || 'English'}`
      : `${card.card_id}|${card.printing || 'Normal'}|${card.language || 'English'}`;
    const held = stacks.get(key);
    if (!held) {
      stacks.set(key, { ...card, quantity: card.quantity || 1, member_ids: [card.entry_id], members: [card] });
      continue;
    }
    const nextQty = held.quantity + (card.quantity || 1);
    const nextMembers = [...held.member_ids, card.entry_id];
    const nextMemberRows = [...held.members, card].sort((a, b) => finishRank(b.printing) - finishRank(a.printing));
    const bestPos = held.position > 0 ? held.position : (card.position > 0 ? card.position : 0);
    if (mixFinishes && finishRank(card.printing) > finishRank(held.printing)) {
      stacks.set(key, { ...card, quantity: nextQty, member_ids: nextMembers, members: nextMemberRows, position: bestPos });
    } else {
      held.quantity = nextQty;
      held.member_ids = nextMembers;
      held.members = nextMemberRows;
      if (!(held.position > 0) && card.position > 0) held.position = card.position;
    }
  }
  return Array.from(stacks.values());
}
