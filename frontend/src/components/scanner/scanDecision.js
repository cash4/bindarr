// What a scan's answer means for the scanner: file the top card, or ask.
//
// Pure, so the rules can be tested without a camera (utils/scanDecision.test.js).
// Moved out of CameraScanner unchanged.
import {
  SCAN_MATCH_MIN_SCORE, SCAN_MATCH_MIN_INLIERS, SCAN_MATCH_MIN_MARGIN,
  SCAN_INSTANT_MIN_INLIERS, SCAN_INSTANT_HIGH_SCORE, SCAN_INSTANT_HIGH_MARGIN,
  SCAN_INSTANT_CLEAR_SCORE, SCAN_INSTANT_CLEAR_MARGIN,
} from './scanConstants.js';

// Is this resolved card the printing ORB reported? Set + number is the
// identity; the name is not checked because the index and the provider can
// spell it differently, which is exactly the disagreement that used to make
// candidates vanish.
// Number compared with leading zeros stripped: TCGdex writes '013' where
// pokemontcg.io and the TCGplayer product map write '13', so a string compare
// threw away every correct TCGdex answer.
export const sameNumber = (a, b) => {
  const norm = (n) => String(n ?? '').trim().toLowerCase().replace(/^0+(?=\d)/, '');
  return !!norm(a) && norm(a) === norm(b);
};

export const sameCard = (card, cand) => !!card && !!cand
  && sameNumber(card.number, cand.number)
  && (String(card.set_id).toLowerCase() === String(cand.set).toLowerCase()
    || String(card.set_name || '').toLowerCase() === String(cand.set).toLowerCase());

const fmtScore = (v) => (Number.isFinite(v) ? v.toFixed(2) : '?');

// One /api/scan-match answer: { candidates, verified, notInCatalog, ambiguousPrinting?, gap?, aiFallback?, aiProvider? }.
export function scanDecision({ candidates, verified, notInCatalog, ambiguousPrinting: serverAmbiguous, gap, aiFallback, aiProvider }) {
  const top = (candidates && candidates[0]) || null;
  const second = (candidates && candidates[1]) || null;
  const topScore = top && top.score != null ? Number(top.score) : null;
  const margin = !verified && topScore != null && second && second.score != null
    ? topScore - Number(second.score)
    : null;
  if (aiFallback && top) {
    const label = aiProvider === 'cardsight' ? 'CardSight' : 'Gemini';
    const clear = candidates.length === 1 || top.exact === true || (topScore != null && topScore >= 0.80);
    return {
      top,
      confident: true,
      ambiguousPrinting: !clear,
      lowMargin: false,
      confidentPick: clear,
      instantAutoAdd: false,
      margin,
      outcome: clear ? 'confirm' : 'picker',
      reason: clear
        ? `Confirm: ${label} fallback (native TCG match)`
        : `Picker: ${label} fallback (${candidates.length} native matches)`,
    };
  }
  const confident = !!top && (verified ? top.inliers >= SCAN_MATCH_MIN_INLIERS : topScore >= SCAN_MATCH_MIN_SCORE);
  // Printing ambiguity: basic lands (and other low-art cards) share one
  // big symbol + frame, so ORB scores nearly tie across every printing
  // of the same card. A near-tied same-name runner-up means the image
  // can't tell the printings apart — so DON'T auto-add the top pick's
  // set; fall through to the picker and let the user choose the set.
  // The server can say so itself (PROV-10: reprints sharing one
  // illustration); without that flag, an older server, the local
  // near-tie check still decides.
  const ambiguousPrinting = serverAmbiguous === true || (!!top && !!second && top.name === second.name
    && (top.set !== second.set || top.number !== second.number)
    && (verified ? second.inliers >= top.inliers * 0.7 : second.score >= top.score - 0.02));
  // Embedding matches fail differently from ORB ones: a wrong answer
  // can carry a HIGH cosine (0.88 on the eval sample) while sitting a
  // hair above the runner-up, because the two cards genuinely look
  // alike. Absolute similarity cannot separate those; the margin can.
  // This is deliberately name-blind — the confident wrong answers were
  // different cards, which ambiguousPrinting above never catches.
  const lowMargin = !verified && margin !== null && margin < SCAN_MATCH_MIN_MARGIN;
  // The server says nothing in any catalog resembles this card, so the
  // candidates are the nearest strangers rather than a shortlist.
  // Auto-add is exactly wrong here — a card the catalog has never heard
  // of is the one case where a high cosine and a clean margin prove
  // nothing — but the list still goes on screen: it costs the user one
  // glance and beats claiming the card does not exist.
  const confidentPick = confident && !ambiguousPrinting && !lowMargin && !notInCatalog;
  // Whether a confidentPick is clear enough to auto-add immediately without
  // holding the Confirm Match modal open. Absolute cosine tracks lighting,
  // glare, and sleeves, so a card scoring 0.62-0.79 that stands >= 0.10 above
  // #2 is just as unmistakable as a >= 0.80 score with a clean >= 0.05 margin.
  const instantAutoAdd = confidentPick && (verified
    ? Number(top.inliers) >= SCAN_INSTANT_MIN_INLIERS
    : (topScore >= SCAN_INSTANT_HIGH_SCORE && (margin === null || margin >= SCAN_INSTANT_HIGH_MARGIN))
      || (margin !== null && topScore >= SCAN_INSTANT_CLEAR_SCORE && margin >= SCAN_INSTANT_CLEAR_MARGIN));

  const gapNote = Number.isFinite(gap) ? `, gap ${fmtScore(gap)}` : '';
  let outcome = 'picker';
  let reason = 'No candidates';
  if (!top) {
    outcome = 'picker';
    reason = 'Picker: no candidates';
  } else if (!confident) {
    outcome = 'picker';
    reason = verified
      ? `Picker: ${top.inliers ?? 0} inliers < ${SCAN_MATCH_MIN_INLIERS}`
      : `Picker: score ${fmtScore(topScore)} < ${SCAN_MATCH_MIN_SCORE.toFixed(2)}${gapNote}`;
  } else if (notInCatalog) {
    outcome = 'picker';
    reason = Number.isFinite(gap)
      ? `Picker: not in catalog (gap ${fmtScore(gap)} < 0.10)`
      : 'Picker: not in catalog';
  } else if (ambiguousPrinting) {
    outcome = 'picker';
    reason = margin !== null
      ? `Picker: ambiguous printing (score ${fmtScore(topScore)}, margin ${fmtScore(margin)})`
      : 'Picker: ambiguous printing';
  } else if (lowMargin) {
    outcome = 'picker';
    reason = `Picker: margin ${fmtScore(margin)} < ${SCAN_MATCH_MIN_MARGIN.toFixed(2)} (score ${fmtScore(topScore)})`;
  } else if (instantAutoAdd) {
    outcome = 'auto';
    if (verified) {
      reason = `Auto-add: ${top.inliers} inliers ≥ ${SCAN_INSTANT_MIN_INLIERS}`;
    } else if (topScore >= SCAN_INSTANT_HIGH_SCORE) {
      reason = margin !== null
        ? `Auto-add: score ${fmtScore(topScore)} ≥ ${SCAN_INSTANT_HIGH_SCORE.toFixed(2)}, margin ${fmtScore(margin)}${gapNote}`
        : `Auto-add: score ${fmtScore(topScore)} ≥ ${SCAN_INSTANT_HIGH_SCORE.toFixed(2)}${gapNote}`;
    } else {
      reason = `Auto-add: clear lead (score ${fmtScore(topScore)}, margin ${fmtScore(margin)} ≥ ${SCAN_INSTANT_CLEAR_MARGIN.toFixed(2)}${gapNote})`;
    }
  } else {
    outcome = 'confirm';
    if (verified) {
      reason = `Confirm: ${top.inliers} inliers < ${SCAN_INSTANT_MIN_INLIERS}`;
    } else if (margin === null) {
      reason = `Confirm: single candidate, score ${fmtScore(topScore)} < ${SCAN_INSTANT_HIGH_SCORE.toFixed(2)}`;
    } else if (topScore >= SCAN_INSTANT_HIGH_SCORE) {
      reason = `Confirm: close runner-up (margin ${fmtScore(margin)} < ${SCAN_INSTANT_HIGH_MARGIN.toFixed(2)}, score ${fmtScore(topScore)}${gapNote})`;
    } else if (topScore < SCAN_INSTANT_CLEAR_SCORE) {
      reason = `Confirm: score ${fmtScore(topScore)} < ${SCAN_INSTANT_CLEAR_SCORE.toFixed(2)} (margin ${fmtScore(margin)}${gapNote})`;
    } else {
      reason = `Confirm: margin ${fmtScore(margin)} < ${SCAN_INSTANT_CLEAR_MARGIN.toFixed(2)} (score ${fmtScore(topScore)} < ${SCAN_INSTANT_HIGH_SCORE.toFixed(2)}${gapNote})`;
    }
  }

  return { top, second, margin, confident, ambiguousPrinting, lowMargin, confidentPick, instantAutoAdd, outcome, reason };
}

// Search results, best visual match first; without scores (no photo was sent),
// cards with art ahead of cards without.
export function rankByScore(results) {
  return [...results].sort((a, b) => {
    const aScore = a.score !== undefined && a.score !== null ? a.score : -Infinity;
    const bScore = b.score !== undefined && b.score !== null ? b.score : -Infinity;
    if (aScore !== bScore) return bScore - aScore;
    return (b.image_url ? 1 : 0) - (a.image_url ? 1 : 0);
  });
}

// Keep a remembered scan finish only if it is valid for the active game;
// anything else falls back to '' (Auto — guess from card rarity).
export function sanitizeScanPrinting(value, printings = []) {
  if (!value) return '';
  return printings.some(p => p.value === value) ? value : '';
}

// Which printing/finish a scanned card is recorded with. A locked bulk-scan
// finish always wins; '' (Auto) keeps the existing rarity-based guess.
export function resolveScanPrinting(card, scanPrinting, { quickAdd = false } = {}) {
  if (scanPrinting) return scanPrinting;
  const rarity = (card?.rarity || '').toLowerCase();
  if (quickAdd) {
    return (rarity.includes('holo') || rarity.includes('secret') || rarity.includes('ultra') || rarity.includes('shining'))
      ? 'Holofoil'
      : 'Normal';
  }
  return rarity.includes('holo') ? 'Holofoil' : 'Normal';
}
