// Shared card-grid zoom level, persisted in localStorage and applied via the
// `--card-zoom` CSS custom property on :root so every `.card-grid` scales in
// lockstep (Collection, Search/Add, Set Completion, Shared Collection).
export const CARD_ZOOM_MIN = 0.6;
export const CARD_ZOOM_MAX = 2.0;
export const CARD_ZOOM_DEFAULT = 1.0;
export const CARD_ZOOM_STEP = 0.15;
export const CARD_ZOOM_HIRES_THRESHOLD = 1.15;
export const CARD_ZOOM_STORAGE_KEY = 'card_grid_zoom';
export const CARD_ZOOM_EVENT = 'bindarr:card-zoom';

export function clampCardZoom(value) {
  const n = typeof value === 'number' ? value : parseFloat(value);
  if (!Number.isFinite(n)) return CARD_ZOOM_DEFAULT;
  const clamped = Math.min(CARD_ZOOM_MAX, Math.max(CARD_ZOOM_MIN, n));
  return Math.round(clamped * 100) / 100;
}

export function readCardZoom() {
  if (typeof localStorage === 'undefined') return CARD_ZOOM_DEFAULT;
  try {
    return clampCardZoom(localStorage.getItem(CARD_ZOOM_STORAGE_KEY));
  } catch {
    return CARD_ZOOM_DEFAULT;
  }
}

export function applyCardZoom(value) {
  const zoom = clampCardZoom(value);
  if (typeof document !== 'undefined' && document.documentElement) {
    document.documentElement.style.setProperty('--card-zoom', String(zoom));
  }
  return zoom;
}

let currentZoom = readCardZoom();
const listeners = new Set();

export function isHighResZoom(value = currentZoom) {
  return clampCardZoom(value) > CARD_ZOOM_HIRES_THRESHOLD;
}

export function subscribeCardZoom(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function getCardZoomHighResSnapshot() {
  return isHighResZoom(currentZoom);
}

export function saveCardZoom(value) {
  const zoom = applyCardZoom(value);
  currentZoom = zoom;
  if (typeof localStorage !== 'undefined') {
    try { localStorage.setItem(CARD_ZOOM_STORAGE_KEY, String(zoom)); } catch { /* ignore */ }
  }
  if (typeof window !== 'undefined' && typeof CustomEvent !== 'undefined') {
    window.dispatchEvent(new CustomEvent(CARD_ZOOM_EVENT, { detail: zoom }));
  }
  for (const fn of listeners) fn();
  return zoom;
}
