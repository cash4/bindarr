import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fallbackImageUrls, highResImageUrl, pokemontcgSetCandidates } from './cardImageFallback.js';

test('maps TCGdex English set IDs to pokemontcg.io set codes', () => {
  assert.deepEqual(pokemontcgSetCandidates('base1'), ['base1']);
  assert.deepEqual(pokemontcgSetCandidates('sv01'), ['sv1']);
  assert.deepEqual(pokemontcgSetCandidates('sv03.5'), ['sv3pt5', 'sv35']);
  assert.deepEqual(pokemontcgSetCandidates('swsh10.5'), ['pgo', 'swsh10pt5', 'swsh105']);
  assert.deepEqual(pokemontcgSetCandidates('swsh4.5'), ['swsh45', 'swsh4pt5']);
  assert.deepEqual(pokemontcgSetCandidates('cel25cc'), ['cel25c', 'cel25cc']);
});

test('builds TCGplayer and pokemontcg.io fallbacks for English TCGdex URLs', () => {
  const urls = fallbackImageUrls(
    'https://assets.tcgdex.net/en/sv/sv03.5/004/low.webp',
    { tcgplayer_product_id: 516672 }
  );
  assert.deepEqual(urls, [
    'https://tcgplayer-cdn.tcgplayer.com/product/516672_in_400x400.jpg',
    'https://images.pokemontcg.io/sv3pt5/4.png',
    'https://images.pokemontcg.io/sv35/4.png',
  ]);

  const hiUrls = fallbackImageUrls(
    'https://assets.tcgdex.net/en/sv/sv03.5/004/low.webp',
    { tcgplayer_product_id: 516672 },
    { highRes: true }
  );
  assert.deepEqual(hiUrls, [
    'https://tcgplayer-cdn.tcgplayer.com/product/516672_in_1000x1000.jpg',
    'https://images.pokemontcg.io/sv3pt5/4_hires.png',
    'https://images.pokemontcg.io/sv3pt5/4.png',
    'https://images.pokemontcg.io/sv35/4_hires.png',
    'https://images.pokemontcg.io/sv35/4.png',
  ]);
});

test('highResImageUrl upgrades thumbnail URLs to high-resolution variants', () => {
  assert.equal(
    highResImageUrl('https://assets.tcgdex.net/en/sv/sv01/004/low.webp'),
    'https://assets.tcgdex.net/en/sv/sv01/004/high.webp'
  );
  assert.equal(
    highResImageUrl('https://images.pokemontcg.io/base1/4.png'),
    'https://images.pokemontcg.io/base1/4_hires.png'
  );
  assert.equal(highResImageUrl('https://images.pokemontcg.io/base1/4_hires.png'), null);
  assert.equal(
    highResImageUrl('https://tcgplayer-cdn.tcgplayer.com/product/516672_200w.jpg'),
    'https://tcgplayer-cdn.tcgplayer.com/product/516672_in_1000x1000.jpg'
  );
  assert.equal(highResImageUrl('https://cards.scryfall.io/normal/front/a/b/abc.jpg'), null);
});

test('skips pokemontcg.io for non-English TCGdex URLs and non-TCGdex providers', () => {
  assert.deepEqual(
    fallbackImageUrls('https://assets.tcgdex.net/ja/sv/sv2a/004/low.webp', {}),
    []
  );
  assert.deepEqual(
    fallbackImageUrls('https://cards.scryfall.io/normal/front/a/b/abc.jpg', {}),
    []
  );
  assert.deepEqual(
    fallbackImageUrls('https://images.pokemontcg.io/base1/4.png', { tcgplayer_product_id: 42382 }),
    ['https://tcgplayer-cdn.tcgplayer.com/product/42382_in_400x400.jpg']
  );
});
