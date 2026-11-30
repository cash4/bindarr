import test from 'node:test';
import assert from 'node:assert/strict';
import { entriesOf, isComplete, filterCards, purchaseList, valueParts, isRookieCard, shortAttributeLabel } from './setCompletion.js';

// Shaped like GET /api/set-completion cards.
const cards = [
  { id: 'a', name: 'Pineco', number: '001', owned: 2, price: 0.1, tcgplayer_product_id: 1,
    variants: [{ printing: 'Normal', owned: 1, price: 0.1 }, { printing: 'Reverse Holofoil', owned: 1, price: 0.3 }] },
  { id: 'b', name: 'Heracross', number: '002', owned: 1, price: 0.2, tcgplayer_product_id: 2,
    variants: [{ printing: 'Normal', owned: 1, price: 0.2 }, { printing: 'Reverse Holofoil', owned: 0, price: 0.5 }] },
  { id: 'c', name: 'Shroomish', number: '003', owned: 0, price: null, tcgplayer_product_id: null,
    variants: [{ printing: 'Normal', owned: 0, price: null }, { printing: 'Reverse Holofoil', owned: 0, price: null }] },
  { id: 'd', name: 'Youngster', number: '198', owned: 0, price: 0.4, tcgplayer_product_id: 4, variants: [] },
];

test('a card is one entry, or one per finish in the variant view', () => {
  assert.equal(entriesOf(cards[1]).length, 1);
  assert.equal(entriesOf(cards[1], true).length, 2);
  assert.equal(entriesOf(cards[3], true).length, 1, 'no finish data: the card itself');
  assert.equal(isComplete(cards[1]), true, 'one copy completes the card');
  assert.equal(isComplete(cards[1], true), false, 'but not its reverse holo');
});

test('owned and missing filters follow the view', () => {
  const ids = (list) => list.map(c => c.id);
  assert.deepEqual(ids(filterCards(cards, { show: 'all' })), ['a', 'b', 'c', 'd']);
  assert.deepEqual(ids(filterCards(cards, { show: 'owned' })), ['a', 'b']);
  assert.deepEqual(ids(filterCards(cards, { show: 'missing' })), ['c', 'd']);
  assert.deepEqual(ids(filterCards(cards, { show: 'owned', variants: true })), ['a', 'b']);
  assert.deepEqual(ids(filterCards(cards, { show: 'missing', variants: true })), ['b', 'c', 'd']);
  assert.deepEqual(filterCards(undefined), []);
});

test('the purchase list is one line per card, quantity = finishes still to get', () => {
  assert.deepEqual(purchaseList(cards, { setCode: 'SV01' }), [
    { quantity: 1, name: 'Shroomish', setCode: 'SV01', number: '003', productId: null },
    { quantity: 1, name: 'Youngster', setCode: 'SV01', number: '198', productId: 4 },
  ]);
  assert.deepEqual(purchaseList(cards, { variants: true }).map(i => [i.name, i.quantity]),
    [['Heracross', 1], ['Shroomish', 2], ['Youngster', 1]]);
});

test('missing value parts never add currencies together', () => {
  assert.deepEqual(valueParts({ EUR: 4.1, USD: 12.3, GBP: 0 }), [['USD', 12.3], ['EUR', 4.1]]);
  assert.deepEqual(valueParts(null), []);
});

test('in-set search, rarity, wishlist, and sort filters work together', () => {
  const rich = [
    { id: '1', name: 'Aaron Judge', number: '1', rarity: 'Base', price: 2.5, owned: 1, wishlisted: false, attributes: [], variants: [] },
    { id: '2', name: 'Shohei Ohtani', number: '140', rarity: 'Rare', price: 15.0, owned: 0, wishlisted: true, attributes: ['Rookie', 'Autograph'], variants: [] },
    { id: '3', name: 'Bobby Witt Jr.', number: '200', rarity: 'Rare', price: null, owned: 0, wishlisted: false, attributes: ['Relic'], variants: [] },
  ];
  const ids = (list) => list.map(c => c.id);
  assert.deepEqual(ids(filterCards(rich, { query: 'judge' })), ['1']);
  assert.deepEqual(ids(filterCards(rich, { query: '#140' })), ['2']);
  assert.deepEqual(ids(filterCards(rich, { query: 'rc' })), ['2']);
  assert.deepEqual(ids(filterCards(rich, { query: 'auto' })), ['2']);
  assert.deepEqual(ids(filterCards(rich, { rarity: 'Rare' })), ['2', '3']);
  assert.deepEqual(ids(filterCards(rich, { wishlistedOnly: true })), ['2']);
  assert.deepEqual(ids(filterCards(rich, { rookiesOnly: true })), ['2']);
  assert.deepEqual(ids(filterCards(rich, { sort: 'price-desc' })), ['2', '1', '3']);
  assert.deepEqual(ids(filterCards(rich, { sort: 'price-asc' })), ['1', '2', '3']);
  assert.deepEqual(ids(filterCards(rich, { sort: 'name' })), ['1', '3', '2']);
  assert.equal(isRookieCard(rich[1]), true);
  assert.equal(shortAttributeLabel('Rookie'), 'RC');
  assert.equal(shortAttributeLabel('Autograph'), 'AUTO');
  assert.equal(shortAttributeLabel('Relic'), 'MEM');
});
