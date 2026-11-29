// Parser for Rapid Add card-number input: accepts a single collector number
// ("25", "TG01", "SM-P"), a comma-separated list ("1, 5, 12"), inclusive ranges
// ("1-22", "001-005", "TG01-TG05"), or any mix of them ("1-3, 10, 15-17").
//
// Pure and dependency-free so it can be tested directly in node:test.
export const MAX_RAPID_BATCH = 200;

const NUM_RANGE_RE = /^(\d+)\s*-\s*(\d+)$/;
const PREFIXED_RANGE_RE = /^([A-Za-z]+)(\d+)\s*-\s*([A-Za-z]+)(\d+)$/;

function expandRange(prefix, startStr, endStr, out, max) {
  const start = parseInt(startStr, 10);
  const end = parseInt(endStr, 10);
  if (end < start) {
    return { code: 'reversedRange', range: `${prefix}${startStr}-${prefix}${endStr}` };
  }
  const count = end - start + 1;
  if (out.length + count > max) {
    return { code: 'tooMany', max };
  }
  const pad = startStr.length > 1 && startStr.startsWith('0') ? startStr.length : 0;
  for (let n = start; n <= end; n += 1) {
    const num = pad ? String(n).padStart(pad, '0') : String(n);
    out.push(`${prefix}${num}`);
  }
  return null;
}

export function parseRapidNumbers(input, { max = MAX_RAPID_BATCH } = {}) {
  const raw = String(input ?? '').trim();
  if (!raw) return { numbers: [], error: null };

  const parts = raw.split(',').map(p => p.trim().replace(/^#/, '')).filter(Boolean);
  const numbers = [];

  for (const part of parts) {
    const numRange = NUM_RANGE_RE.exec(part);
    if (numRange) {
      const err = expandRange('', numRange[1], numRange[2], numbers, max);
      if (err) return { numbers: [], error: err };
      continue;
    }

    const prefRange = PREFIXED_RANGE_RE.exec(part);
    if (prefRange && prefRange[1].toLowerCase() === prefRange[3].toLowerCase()) {
      const err = expandRange(prefRange[1], prefRange[2], prefRange[4], numbers, max);
      if (err) return { numbers: [], error: err };
      continue;
    }

    if (numbers.length + 1 > max) {
      return { numbers: [], error: { code: 'tooMany', max } };
    }
    numbers.push(part);
  }

  return { numbers, error: null };
}

// Match a collector number exactly, treating bare numeric strings with/without
// leading zeros ("4" and "004") as the same number while keeping suffixed
// numbers ("12a") distinct from bare ones ("12").
export function isExactCollectorNumber(cardNumber, queryNumber) {
  const a = String(cardNumber ?? '').trim().toLowerCase();
  const b = String(queryNumber ?? '').trim().toLowerCase();
  if (!a || !b) return false;
  if (a === b) return true;
  if (/^\d+$/.test(a) && /^\d+$/.test(b)) return parseInt(a, 10) === parseInt(b, 10);
  return false;
}
