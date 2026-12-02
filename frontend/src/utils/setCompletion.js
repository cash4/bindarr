// The client half of the set view: which tiles to show, and what is left to buy.
//
// The counting itself (owned, missing, percent, missing value per currency) is
// done once, on the server (backend/src/utils/setCompletion.js), for both the card
// view and the variant view. This only filters and groups that answer, so the two
// toggles can change the grid without another request.

// What a card contributes in the chosen view. With variants on, a Pokémon card
// with finish data is one entry per finish (Normal, Reverse Holofoil, ...); any
// other card is the card itself, owned if any copy is.
export function entriesOf(card, variants = false) {
  if (variants && Array.isArray(card.variants) && card.variants.length) {
    return card.variants.map(v => ({ printing: v.printing, owned: v.owned > 0, price: v.price }));
  }
  return [{ printing: null, owned: card.owned > 0, price: card.price }];
}

// Complete: nothing left to get for this card in this view.
export const isComplete = (card, variants = false) => entriesOf(card, variants).every(e => e.owned);

const ROOKIE_RE = /^(rc|rookie(\s+card)?)$/i;
export function cardAttributes(card) {
  return Array.isArray(card?.attributes) ? card.attributes.filter(Boolean) : [];
}
export function isRookieCard(card) {
  return cardAttributes(card).some(a => ROOKIE_RE.test(String(a).trim()));
}

// Compact display pill for a sports card attribute ('Rookie' -> 'RC', 'Autograph' -> 'AUTO', etc.).
export function shortAttributeLabel(attr) {
  const s = String(attr || '').trim();
  if (!s) return '';
  if (ROOKIE_RE.test(s)) return 'RC';
  if (/^auto(graph)?$/i.test(s)) return 'AUTO';
  if (/^(relic|memorabilia|mem|jersey|patch)$/i.test(s)) return 'MEM';
  return s.length > 8 ? s.slice(0, 8) : s.toUpperCase();
}

// show: 'all' | 'owned' | 'missing'. In the variant view a card with at least
// one owned finish shows under "owned" (with its finish badges showing which
// printings are owned vs missing), and still shows under "missing" until every
// finish is owned so nothing left to buy disappears.
// Optional in-set filters: `query` (matches name, printed_name, #number,
// rarity, type_line, attributes), `rarity` (exact match), `wishlistedOnly`,
// `rookiesOnly`, `sort` ('number' | 'price-desc' | 'price-asc' | 'name').
export function filterCards(
  cards,
  { show = 'all', variants = false, query = '', rarity = '', wishlistedOnly = false, rookiesOnly = false, suspectPriceOnly = false, sort = 'number' } = {},
) {
  let out = cards || [];
  if (show === 'owned') out = out.filter(c => entriesOf(c, variants).some(e => e.owned));
  else if (show === 'missing') out = out.filter(c => !isComplete(c, variants));

  if (rarity) {
    out = out.filter(c => (c.rarity || '') === rarity);
  }
  if (wishlistedOnly) {
    out = out.filter(c => !!c.wishlisted);
  }
  if (rookiesOnly) {
    out = out.filter(c => isRookieCard(c));
  }
  if (suspectPriceOnly) {
    out = out.filter(c => !!c.price_suspect);
  }
  const rawQ = String(query || '').trim().toLowerCase();
  if (rawQ) {
    const numQ = rawQ.startsWith('#') ? rawQ.slice(1) : rawQ;
    out = out.filter(c => {
      const name = String(c.name || '').toLowerCase();
      const printed = String(c.printed_name || '').toLowerCase();
      const num = String(c.number || '').toLowerCase();
      const rar = String(c.rarity || '').toLowerCase();
      const type = String(c.type_line || '').toLowerCase();
      const attrs = cardAttributes(c);
      const attrMatch = attrs.some(a => {
        const lower = String(a).toLowerCase();
        return lower.includes(rawQ) || shortAttributeLabel(a).toLowerCase() === rawQ;
      });
      return name.includes(rawQ)
        || printed.includes(rawQ)
        || (numQ && num.includes(numQ))
        || rar.includes(rawQ)
        || type.includes(rawQ)
        || attrMatch;
    });
  }

  if (sort === 'price-desc') {
    out = [...out].sort((a, b) => (Number(b.price) || -1) - (Number(a.price) || -1));
  } else if (sort === 'price-asc') {
    out = [...out].sort((a, b) => {
      const pa = Number(a.price) > 0 ? Number(a.price) : Infinity;
      const pb = Number(b.price) > 0 ? Number(b.price) : Infinity;
      return pa - pb;
    });
  } else if (sort === 'name') {
    out = [...out].sort((a, b) => String(a.name || '').localeCompare(String(b.name || '')));
  }

  return out;
}

// The missing entries as Mass Entry items: one per card, quantity = the finishes
// still to get. TCGplayer sells every finish of a card under one product (the
// finish is picked per listing, not per line), so two missing finishes are the
// same product bought twice. `setCode` is TCGplayer's code for the set, or null.
export function purchaseList(cards, { variants = false, setCode = null } = {}) {
  const out = [];
  for (const card of cards || []) {
    const missing = entriesOf(card, variants).filter(e => !e.owned).length;
    if (!missing) continue;
    out.push({
      quantity: missing,
      name: card.name,
      setCode,
      number: card.number,
      productId: card.tcgplayer_product_id || null,
    });
  }
  return out;
}

// Expand filtered cards into display items for Browse.
// When `splitByFinish` is off, each card is one display item.
// When `splitByFinish` is on, every card always shows its base entry (Normal,
// or `baseFinish` when the set's base cards are e.g. Chrome/Prizm/Holofoil),
// and any owned non-base finish gets its own separate tile/row right after it.
export function expandDisplayRows(cards, { splitByFinish = false, baseFinish = 'Normal' } = {}) {
  const setBaseKey = String(baseFinish || 'Normal').trim() || 'Normal';
  const out = [];
  for (const card of (cards || [])) {
    // For Holo-only cards (e.g. Pokémon EX / IR / SIR where `variants` has no
    // 'Normal' entry), use that card's sole/first finish as its base row so
    // owning it doesn't leave a phantom grayed-out Normal duplicate beside it.
    const cardVariants = Array.isArray(card.variants) ? card.variants : [];
    const hasNormalVariant = cardVariants.some(v => String(v?.printing || '').toLowerCase() === 'normal');
    const cardBaseKey = (setBaseKey === 'Normal' && cardVariants.length > 0 && !hasNormalVariant)
      ? cardVariants[0].printing
      : setBaseKey;
    const cardBaseLower = cardBaseKey.toLowerCase();

    if (!splitByFinish) {
      out.push({ key: card.id, card, finish: cardBaseKey !== 'Normal' ? cardBaseKey : null, owned: card.owned || 0, isBase: true });
      continue;
    }
    const ownedMap = card.owned_printings || {};
    const baseOwned = Number(ownedMap[cardBaseKey] || 0);
    // Base row is always shown.
    out.push({
      key: `${card.id}::${cardBaseKey}`,
      card,
      finish: cardBaseKey,
      owned: baseOwned,
      isBase: true,
    });
    // Every owned non-base finish gets its own tile/row.
    const extraFinishes = [];
    const seen = new Set([cardBaseLower]);
    for (const v of cardVariants) {
      const p = v?.printing;
      if (!p || seen.has(p.toLowerCase())) continue;
      if (Number(v.owned || ownedMap[p] || 0) > 0) {
        seen.add(p.toLowerCase());
        extraFinishes.push({ finish: p, owned: Number(v.owned || ownedMap[p] || 0), price: v.price ?? card.price });
      }
    }
    for (const [p, qty] of Object.entries(ownedMap)) {
      if (!p || seen.has(p.toLowerCase()) || Number(qty) <= 0) continue;
      seen.add(p.toLowerCase());
      extraFinishes.push({ finish: p, owned: Number(qty), price: card.price });
    }
    for (const ex of extraFinishes) {
      out.push({
        key: `${card.id}::${ex.finish}`,
        card,
        finish: ex.finish,
        owned: ex.owned,
        price: ex.price,
        isBase: false,
      });
    }
  }
  return out;
}

// [[currency, amount], ...] for the missing value, largest first, so the view can
// write "$12.30 + €4.10" without ever adding the two.
export function valueParts(missingValue) {
  return Object.entries(missingValue || {})
    .filter(([, v]) => Number(v) > 0)
    .sort((a, b) => b[1] - a[1]);
}
