// Shared keyboard navigation & rapid-add finish shortcuts for Browse
// (SetCompletion) and Search / Add (CardSearch).
//
// Follows a consistent scheme across games:
//   Space / N  -> Normal / Nonfoil / Base / Unlimited
//   H / F      -> Holofoil / Foil / Chrome / 1st Edition
//   R          -> Reverse Holofoil / Etched Foil / Enchanted / Refractor / Starlight
//   1          -> 1st Edition (where applicable)

const EDITION_GAMES = new Set(['yugioh']);
const POKEMON_GAMES = new Set(['', 'pokemon']);

function printingSchemeFor(game) {
  const g = String(game || 'pokemon').toLowerCase();
  if (POKEMON_GAMES.has(g)) return 'pokemon';
  if (g === 'sports' || g === 'mtg' || g === 'lorcana') return g;
  if (EDITION_GAMES.has(g)) return 'edition';
  return 'foil';
}

export function isEditableTarget(target) {
  if (!target || typeof target !== 'object') return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  if (typeof target.closest === 'function' && target.closest('[contenteditable="true"], [role="textbox"]')) return true;
  return false;
}

// Resolve a keyboard key to a printing/finish value for the active game, or null
// if the key is not an add-finish shortcut.
export function printingForShortcutKey(key, game) {
  const k = key === ' ' ? 'space' : String(key || '').toLowerCase();
  const g = String(game || 'pokemon').toLowerCase();

  if (k === 'space' || k === 'n') return 'Normal';

  if (g === 'sports') {
    if (k === 'i') return 'Insert';
    if (k === 'h' || k === 'f' || k === 'c') return 'Chrome';
    if (k === 'r') return 'Refractor';
    if (k === 'p') return 'Prizm';
    if (k === 'a') return 'Auto';
    return null;
  }

  if (g === 'mtg') {
    if (k === 'h' || k === 'f') return 'Holofoil';
    if (k === 'r' || k === 'e') return 'Etched Foil';
    if (k === 'b') return 'Borderless Foil';
    return null;
  }

  if (g === 'lorcana') {
    if (k === 'h' || k === 'f') return 'Holofoil';
    if (k === 'r' || k === 'e') return 'Enchanted';
    return null;
  }

  const scheme = printingSchemeFor(g);
  if (scheme === 'edition') {
    if (k === '1' || k === 'h' || k === 'f') return '1st Edition';
    if (k === 'r' || k === 's') return 'Starlight / QCR';
    return null;
  }

  if (scheme === 'foil') {
    if (k === 'h' || k === 'f') return 'Holofoil';
    return null;
  }

  // Pokémon & default
  if (k === 'r') return 'Reverse Holofoil';
  if (k === 'h' || k === 'f') return 'Holofoil';
  if (k === '1') return '1st Edition';
  if (k === 'p') return 'Promo';
  return null;
}

// Concise hint badges shown in the Browse / Search toolbar.
export function shortcutHintsForGame(game) {
  const g = String(game || 'pokemon').toLowerCase();
  if (g === 'sports') {
    return [
      { key: 'Space', label: 'Base' },
      { key: 'I', label: 'Insert' },
      { key: 'H', label: 'Chrome' },
      { key: 'R', label: 'Refractor' },
      { key: 'P', label: 'Prizm' },
    ];
  }
  if (g === 'mtg') {
    return [
      { key: 'Space', label: 'Nonfoil' },
      { key: 'H/F', label: 'Foil' },
      { key: 'R', label: 'Etched' },
    ];
  }
  if (g === 'lorcana') {
    return [
      { key: 'Space', label: 'Nonfoil' },
      { key: 'H/F', label: 'Foil' },
      { key: 'R', label: 'Enchanted' },
    ];
  }
  const scheme = printingSchemeFor(g);
  if (scheme === 'edition') {
    return [
      { key: 'Space', label: 'Unlimited' },
      { key: 'H/1', label: '1st Ed' },
      { key: 'R', label: 'Starlight' },
    ];
  }
  if (scheme === 'foil') {
    return [
      { key: 'Space', label: 'Nonfoil' },
      { key: 'H/F', label: 'Foil' },
    ];
  }
  return [
    { key: 'Space', label: 'Normal' },
    { key: 'R', label: 'Reverse' },
    { key: 'H', label: 'Holo' },
  ];
}

// Measure how many cards sit on the first row of a responsive CSS grid so
// ArrowUp / ArrowDown step by one real visual row regardless of zoom/width.
export function measureGridColumns(containerEl) {
  if (!containerEl || !containerEl.children || containerEl.children.length < 2) return 1;
  const firstTop = containerEl.children[0].getBoundingClientRect().top;
  let cols = 1;
  for (let i = 1; i < containerEl.children.length; i++) {
    const top = containerEl.children[i].getBoundingClientRect().top;
    if (Math.abs(top - firstTop) <= 8) cols++;
    else break;
  }
  return Math.max(1, cols);
}

// Compute the next focused index for an arrow key given current index, total
// item count, and visual column count.
export function nextGridIndex(current, key, total, cols = 1) {
  if (!(total > 0)) return -1;
  if (current < 0 || current >= total) {
    if (key === 'ArrowLeft' || key === 'ArrowUp') return total - 1;
    return 0;
  }
  if (key === 'ArrowRight') return Math.min(total - 1, current + 1);
  if (key === 'ArrowLeft') return Math.max(0, current - 1);
  if (key === 'ArrowDown') return Math.min(total - 1, current + cols);
  if (key === 'ArrowUp') return Math.max(0, current - cols);
  return current;
}
