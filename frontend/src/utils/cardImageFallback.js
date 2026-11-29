// Fallback image URLs when a card's primary provider CDN fails (e.g.
// assets.tcgdex.net returning 503). Only tried by CardImage on <img> onError,
// so no extra requests fire while the primary CDN is healthy.

const TCGDEX_EN_RE = /^https:\/\/assets\.tcgdex\.net\/en\/[^/]+\/([^/]+)\/([^/]+)\//i;
const TCGDEX_LOW_RE = /^(https:\/\/assets\.tcgdex\.net\/.+)\/low\.(?:webp|png|jpg)$/i;
const PTCG_SMALL_RE = /^(https:\/\/images\.pokemontcg\.io\/[^/]+\/[^/]+?)(?<!_hires)\.png$/i;
const TCGP_SMALL_RE = /^(https:\/\/tcgplayer-cdn\.tcgplayer\.com\/product\/\d+)_(?:200w|in_400x400)\.jpg$/i;

// Higher-resolution variant of a provider URL for full-screen zoom and
// inspector views. Returns null when no separate high-res variant is known.
export function highResImageUrl(url) {
  if (typeof url !== 'string' || !url) return null;
  if (TCGDEX_LOW_RE.test(url)) return url.replace(TCGDEX_LOW_RE, '$1/high.webp');
  if (PTCG_SMALL_RE.test(url)) return url.replace(PTCG_SMALL_RE, '$1_hires.png');
  if (TCGP_SMALL_RE.test(url)) return url.replace(TCGP_SMALL_RE, '$1_in_1000x1000.jpg');
  return null;
}

// Known English TCGdex set IDs whose pokemontcg.io code does not follow the
// standard unpad / ".5 -> pt5" rule.
const TCGDEX_TO_PTCG_SET = {
  'swsh3.5': 'swsh35',
  'swsh4.5': 'swsh45',
  'swsh10.5': 'pgo',
  'sm3.5': 'sm35',
  'sm7.5': 'sm75',
  'sm11.5': 'sma',
  'cel25cc': 'cel25c',
  'fut2020': 'fut20',
};

export function pokemontcgSetCandidates(tcgdexSetId) {
  const raw = String(tcgdexSetId || '').trim().toLowerCase();
  if (!raw) return [];
  const out = [];
  const add = (s) => { if (s && !out.includes(s)) out.push(s); };

  if (TCGDEX_TO_PTCG_SET[raw]) add(TCGDEX_TO_PTCG_SET[raw]);

  // Drop leading zeros between a letter and a digit (sv01 -> sv1, swsh09 -> swsh9),
  // then map ".5" -> "pt5" (sv03.5 -> sv3pt5, swsh12.5 -> swsh12pt5).
  const unpadded = raw.replace(/([a-z])0+(\d)/g, '$1$2');
  add(unpadded.replace(/\.(\d+)/g, 'pt$1'));
  if (unpadded.includes('.')) add(unpadded.replace(/\.(\d+)/g, '$1'));
  return out;
}

export function fallbackImageUrls(providerUrl, card, { highRes = false } = {}) {
  const urls = [];
  const add = (u) => { if (u && u !== providerUrl && !urls.includes(u)) urls.push(u); };

  // 1. TCGplayer product image when we know the exact product id (works across
  //    English releases and newer sets that pokemontcg.io may not have yet).
  const pid = card?.tcgplayer_product_id;
  if (pid != null && /^\d+$/.test(String(pid)) && Number(pid) > 0) {
    add(`https://tcgplayer-cdn.tcgplayer.com/product/${pid}_${highRes ? 'in_1000x1000' : 'in_400x400'}.jpg`);
  }

  // 2. pokemontcg.io static CDN for English TCGdex cards. Non-English TCGdex
  //    URLs are skipped because images.pokemontcg.io only hosts English art.
  const match = typeof providerUrl === 'string' && TCGDEX_EN_RE.exec(providerUrl);
  if (match) {
    const [, setId, localId] = match;
    const num = decodeURIComponent(localId).replace(/^0+(?=\d)/, '');
    if (num) {
      for (const ptcgSet of pokemontcgSetCandidates(decodeURIComponent(setId))) {
        const base = `https://images.pokemontcg.io/${encodeURIComponent(ptcgSet)}/${encodeURIComponent(num)}`;
        if (highRes) add(`${base}_hires.png`);
        add(`${base}.png`);
      }
    }
  }

  return urls;
}
