// Single source of truth for how a card's printing/finish is displayed across
// every view (Collection gallery/list, Storage visualizers, inspectors, Browse).
//
// Previously each view invented its own badge text ("HOLO" vs "Holo"), colors
// (amber/blue vs amber/gray), and foil overlay treatment, so the same card
// looked different depending on where you saw it. Everything now routes here.

// Short uppercase badge label shown on card thumbnails (HOLO, REV, 1ST, PRM,
// CHROME, REFRACTOR, PRIZM, ...), translated through printing.badge.* for
// built-in finishes; custom finishes display their own uppercase label.
// Empty for Normal/Base, which gets no badge.
const BADGE_KEYS = {
  'Holofoil': 'holofoil',
  'Reverse Holofoil': 'reverseHolofoil',
  '1st Edition': 'firstEdition',
  'Promo': 'promo',
};

const CHROME_FINISH_RE = /chrome|refractor|prizm|silver|sapphire|mosaic|optic|xfractor|wave|shimmer|atomic|cracked\s*ice/i;
const HOLO_FINISH_RE = /foil|holo|enchanted|starlight|qcr|gold|rainbow|etched|textured|master\s*ball|poke\s*ball/i;

export function getPrintingBadgeLabel(printing, t, game) {
  if (!printing || printing === 'Normal' || /^base$/i.test(printing)) return '';
  const g = String(game || '').toLowerCase();
  // Topps / baseball foil is Chrome, never "HOLO".
  if (g === 'sports' && printing === 'Holofoil') return 'CHROME';
  const key = BADGE_KEYS[printing];
  if (key && t) return t(`printing.badge.${key}`);
  const clean = String(printing).trim().toUpperCase();
  return clean.length > 12 ? `${clean.slice(0, 11)}…` : clean;
}

// Badge background/text colors. Holo, Reverse Holo, Chrome, Refractor, and
// custom finishes each get distinct legible styling.
export function getPrintingBadgeStyle(printing, game) {
  const g = String(game || '').toLowerCase();
  const p = g === 'sports' && printing === 'Holofoil' ? 'Chrome' : String(printing || '');
  switch (p) {
    case 'Holofoil':
      return { background: 'linear-gradient(135deg, #fbbf24, #f59e0b)', color: '#1a1206' };
    case 'Reverse Holofoil':
      return { background: 'linear-gradient(135deg, #67e8f9, #22d3ee)', color: '#05262b' };
    case '1st Edition':
      return { background: 'linear-gradient(135deg, #c4b5fd, #8b5cf6)', color: '#160a2e' };
    case 'Promo':
      return { background: 'linear-gradient(135deg, #fca5a5, #ef4444)', color: '#2a0606' };
    case 'Chrome':
      return { background: 'linear-gradient(135deg, #f1f5f9, #94a3b8, #e2e8f0)', color: '#0f172a' };
    case 'Refractor':
    case 'Prizm':
      return { background: 'linear-gradient(135deg, #c084fc, #38bdf8, #34d399)', color: '#090d16' };
    case 'Auto':
      return { background: 'linear-gradient(135deg, #34d399, #10b981)', color: '#042f2e' };
    case 'Relic':
      return { background: 'linear-gradient(135deg, #fdba74, #ea580c)', color: '#271104' };
    case 'Numbered':
      return { background: 'linear-gradient(135deg, #fde047, #eab308)', color: '#1f1603' };
    default:
      if (/chrome/i.test(p)) return { background: 'linear-gradient(135deg, #f1f5f9, #94a3b8, #e2e8f0)', color: '#0f172a' };
      if (/refractor|prizm|prism|sapphire/i.test(p)) return { background: 'linear-gradient(135deg, #c084fc, #38bdf8)', color: '#090d16' };
      if (/gold|etched|enchanted/i.test(p)) return { background: 'linear-gradient(135deg, #fde047, #f59e0b)', color: '#1a1206' };
      return { background: 'linear-gradient(135deg, #cbd5e1, #94a3b8)', color: '#0a0f1d' };
  }
}

// Returns the CSS class for the animated foil overlay, or null for finishes
// that get no shine.
export function getFoilOverlayClass(printing, game) {
  if (!printing || printing === 'Normal' || /^base$/i.test(printing)) return null;
  const g = String(game || '').toLowerCase();
  if (printing === 'Reverse Holofoil') return 'reverse-holo-shine-overlay';
  if (g === 'sports' && printing === 'Holofoil') return 'chrome-shine-overlay';
  if (CHROME_FINISH_RE.test(printing)) return 'chrome-shine-overlay';
  if (printing === 'Holofoil' || printing === 'Promo' || HOLO_FINISH_RE.test(printing)) return 'holo-shine-overlay';
  return null;
}
