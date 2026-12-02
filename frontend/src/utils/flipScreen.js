// In-app 180° screen flip for upside-down phone mounting (e.g. keeping the
// charging cable at the top of a vertical scanning stand when Android/iOS
// blocks native 180° portrait-secondary rotation).
const KEY = 'bindarr_flip_180';
const EVENT = 'bindarr:flip180';

export function isScreenFlipped() {
  try {
    return localStorage.getItem(KEY) === '1';
  } catch {
    return false;
  }
}

export function applyScreenFlip(flipped) {
  if (typeof document === 'undefined') return;
  document.documentElement.classList.toggle('bindarr-flip-180', !!flipped);
}

export function setScreenFlipped(flipped) {
  const next = !!flipped;
  try {
    localStorage.setItem(KEY, next ? '1' : '0');
  } catch {
    // ignore storage quota errors
  }
  applyScreenFlip(next);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(EVENT, { detail: next }));
  }
  return next;
}

export function toggleScreenFlip() {
  return setScreenFlipped(!isScreenFlipped());
}

export function initScreenFlip() {
  applyScreenFlip(isScreenFlipped());
}

export const SCREEN_FLIP_EVENT = EVENT;
