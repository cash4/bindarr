// Shared store for user-defined custom finishes/parallels per game
// (GET /api/finishes, POST /api/finishes, DELETE /api/finishes/:id).
// Any screen that adds a finish (Browse, Collection, Card Inspector, Sports)
// immediately updates every other screen's finish pickers and filters.
import { useState, useEffect, useCallback, useMemo } from 'react';
import { getPrintings } from './cardOptions';

let cacheByGame = {};
let loaded = false;
let inflight = null;
const listeners = new Set();

function emit() {
  listeners.forEach(fn => fn());
}

async function ensureLoaded() {
  if (loaded) return;
  if (inflight) return inflight;
  inflight = fetch('/api/finishes')
    .then(r => (r.ok ? r.json() : null))
    .then(data => {
      if (data && data.by_game && typeof data.by_game === 'object') {
        cacheByGame = data.by_game;
      }
      loaded = true;
      emit();
    })
    .catch(() => {})
    .finally(() => { inflight = null; });
  return inflight;
}

export async function addCustomFinish(game, rawName) {
  const g = String(game || '').trim().toLowerCase();
  const name = String(rawName || '').trim();
  if (!g || !name) return null;
  const res = await fetch('/api/finishes', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ game: g, name }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || 'Could not save custom finish.');
  const list = Array.isArray(cacheByGame[g]) ? cacheByGame[g] : [];
  if (!list.some(item => item.name.toLowerCase() === body.name.toLowerCase())) {
    cacheByGame = {
      ...cacheByGame,
      [g]: [...list, { id: body.id, name: body.name }].sort((a, b) => a.name.localeCompare(b.name)),
    };
    emit();
  }
  return body;
}

export async function removeCustomFinish(game, id) {
  const g = String(game || '').trim().toLowerCase();
  const res = await fetch(`/api/finishes/${encodeURIComponent(id)}`, { method: 'DELETE' });
  if (!res.ok) return false;
  const list = Array.isArray(cacheByGame[g]) ? cacheByGame[g] : [];
  cacheByGame = { ...cacheByGame, [g]: list.filter(item => item.id !== id) };
  emit();
  return true;
}

/**
 * Returns built-in defaults + user's custom finishes for `game` (plus optional
 * extra per-card finishes such as CardSight parallels).
 */
export function useFinishes(game, extraNames = []) {
  const [, setTick] = useState(0);
  useEffect(() => {
    const onChange = () => setTick(n => n + 1);
    listeners.add(onChange);
    ensureLoaded();
    return () => { listeners.delete(onChange); };
  }, []);

  const g = String(game || '').trim().toLowerCase();
  const custom = useMemo(() => (g ? (cacheByGame[g] || []) : Object.values(cacheByGame).flat()), [g]);

  const finishes = useMemo(() => {
    const defaults = getPrintings(g || 'pokemon');
    const seen = new Set(defaults.map(d => d.value.toLowerCase()));
    const out = [...defaults];
    for (const c of custom) {
      if (!c?.name) continue;
      const key = c.name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ value: c.name, label: c.name, id: c.id, custom: true });
    }
    for (const raw of (extraNames || [])) {
      const name = String(raw || '').trim();
      if (!name) continue;
      const key = name.toLowerCase();
      if (seen.has(key)) continue;
      seen.add(key);
      out.push({ value: name, label: name });
    }
    return out;
  }, [g, custom, extraNames]);

  const add = useCallback((name) => addCustomFinish(g || 'pokemon', name), [g]);
  const remove = useCallback((id) => removeCustomFinish(g || 'pokemon', id), [g]);

  return { finishes, custom, addFinish: add, removeFinish: remove };
}
