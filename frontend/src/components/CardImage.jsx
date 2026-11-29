import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { cardBackFor } from '../utils/cardBack';
import { artUrl, useCardArtIndex } from '../utils/cardArt';
import { fallbackImageUrls, highResImageUrl } from '../utils/cardImageFallback';
import { subscribeCardZoom, getCardZoomHighResSnapshot } from '../utils/cardZoom';
import { isNative, isDeviceMode } from '../apiBase';

// Every card image in the app. A drop-in for the plain <img src={card.image_url}>
// this replaced: className, style, loading, draggable and the rest pass straight
// through, so each call site keeps the sizing it already had.
//
// It exists because a missing image_url used to render as the browser's broken
// image icon — a torn page in the middle of an otherwise finished collection
// grid. Now there is always something card-shaped in the slot.
//
// Sources are tried in order, each one falling to the next when it errors:
//
//   1. contributed art  — somebody supplied art for this card, either on this
//                         instance or upstream in the repo. First because it is a
//                         deliberate act: if it exists, it is what was wanted,
//                         including as an override for provider art judged wrong.
//   2. provider art     — Scryfall / pokemontcg.io / TCGdex, the normal case.
//   3. the card back    — drawn locally, so this step cannot itself fail.
//
// Step 3 is why onError chaining is used rather than a plain src: a URL that 404s
// or a CDN that is unreachable has to degrade the same way an absent one does.

// In the app pointed at a server, an <img src="/api/card-art/..."> resolves
// against the app's own origin, not the server's: only fetch() is sent to the
// server (apiBase.js). So there the art is fetched and shown as a blob URL, as
// useBinderArt.js does for binder artwork (MOB-03). One fetch per card per art
// index: a grid scrolling back over a card reuses it, and an upload or removal
// (which replaces the index) fetches afresh. Device mode has no contributed art.
// Scryfall serves MTG Battles, Rooms, and Planechase Planes as portrait images
// printed 90° counterclockwise; rotating them 90° clockwise shows them upright.
function isRotatedLandscapeMtg(card) {
  if (!card || card.game !== 'mtg') return false;
  const front = String(card.type_line || '').split('//')[0];
  return /\b(Battle|Room)\b/i.test(front) || /^Plane\s*[—-]/i.test(front);
}

const blobArt = new WeakMap();   // art index Set -> Map(cardId -> Promise<string|null>)
// Remember which image URLs loaded wider than tall (SWU Leaders/Bases, MTG
// Battles, etc.) so VirtualGrid remounts render landscape on the first frame.
const landscapeUrls = new Set();

function fetchArtBlob(index, cardId) {
  let byCard = blobArt.get(index);
  if (!byCard) blobArt.set(index, (byCard = new Map()));
  if (!byCard.has(cardId)) {
    byCard.set(cardId, fetch(artUrl(cardId))
      .then(res => (res.ok ? res.blob() : null))
      .then(blob => (blob && blob.size ? URL.createObjectURL(blob) : null))
      .catch(() => null));
  }
  return byCard.get(cardId);
}

export default function CardImage({ card, src, alt, game, highRes = false, ...imgProps }) {
  const index = useCardArtIndex();
  const zoomHighRes = useSyncExternalStore(subscribeCardZoom, getCardZoomHighResSnapshot, () => false);
  const wantHighRes = highRes || zoomHighRes;

  // Collection rows carry the card's own id in card_id (id is the row's), while
  // search results and scan candidates are the card itself.
  const cardId = card?.card_id || card?.id || null;
  // `src` overrides rather than defaults, so passing src={null} explicitly still
  // means "no provider art" instead of falling through to card.image_url.
  const provider = src !== undefined ? src : card?.image_url;
  const back = cardBackFor(game ?? card?.game);

  const hasArt = !!cardId && index.has(cardId);
  const viaBlob = hasArt && isNative && !isDeviceMode();
  // The blob URL for this card, once fetched; the chain starts at provider art
  // until then (and stays there if the fetch fails).
  const [fetched, setFetched] = useState({ cardId: null, url: null });
  useEffect(() => {
    if (!viaBlob) return undefined;
    let live = true;
    fetchArtBlob(index, cardId).then((url) => { if (live) setFetched({ cardId, url }); });
    return () => { live = false; };
  }, [viaBlob, index, cardId]);
  let contributed = null;
  if (hasArt) contributed = viaBlob ? (fetched.cardId === cardId ? fetched.url : null) : artUrl(cardId);

  const hiRes = wantHighRes ? highResImageUrl(provider) : null;
  // A CardSight live-proxy URL already falls back server-side to the saved photo,
  // so try it before any previously saved local card-art override.
  const isCardsightProxy = typeof provider === 'string' && provider.startsWith('/api/card-art/cardsight/');
  const chain = [
    isCardsightProxy ? provider : contributed,
    isCardsightProxy ? contributed : null,
    hiRes,
    isCardsightProxy ? null : (provider || null),
    ...fallbackImageUrls(provider, card, { highRes: wantHighRes }),
    back,
  ].filter(Boolean);

  const [step, setStep] = useState(0);

  // Reset during render (not in an effect) when the component is handed a
  // different card. Long grids reuse these components as they scroll, and an
  // effect would leave the previous card's failure state applied for a frame —
  // briefly showing a card back over art that loads perfectly well.
  const key = chain.join('|');
  const lastKey = useRef(key);
  if (lastKey.current !== key) {
    lastKey.current = key;
    if (step !== 0) setStep(0);
  }

  const current = chain[Math.min(step, chain.length - 1)];
  const isBack = current === back;
  const [loadedLandscapeUrl, setLoadedLandscapeUrl] = useState(null);
  const isNativeLandscape = !isBack && (
    card?.orientation === 'landscape'
    || landscapeUrls.has(current)
    || loadedLandscapeUrl === current
  );
  const orientation = isNativeLandscape
    ? 'landscape'
    : (!isBack && isRotatedLandscapeMtg(card) ? 'landscape-rotated' : undefined);

  return (
    <img
      {...imgProps}
      src={current}
      alt={alt ?? card?.name ?? ''}
      // Lets callers style or test the placeholder state without re-deriving it.
      data-card-back={isBack ? 'true' : undefined}
      // Horizontal cards (SWU Leaders/Bases, Riftbound Battlefields, MTG Battles):
      // shown right-side-up in grids; native landscape cards rotate 90° in binders.
      data-orientation={orientation}
      onLoad={(e) => {
        const { naturalWidth, naturalHeight } = e.currentTarget;
        if (!isBack && naturalWidth > naturalHeight * 1.1 && !landscapeUrls.has(current)) {
          landscapeUrls.add(current);
          setLoadedLandscapeUrl(current);
        }
        imgProps.onLoad?.(e);
      }}
      onError={(e) => {
        if (step < chain.length - 1) setStep(step + 1);
        imgProps.onError?.(e);
      }}
    />
  );
}
