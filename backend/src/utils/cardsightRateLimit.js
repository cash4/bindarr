'use strict';

// Process-wide rate-limit queue for all outgoing CardSight API calls.
// CardSight enforces a 4 requests/second limit per API key across ALL endpoints
// (identify, catalog, pricing, and image proxy). Without a shared queue,
// Browse rendering a grid of card thumbnails fires dozens of parallel image
// proxy calls that immediately exhaust the 4 req/s budget and cause 429s on
// set imports and scans.
//
// High-priority calls (identify, pricing, set search/import) jump ahead of
// low-priority calls (card art thumbnails) so interactive actions are never
// starved by thumbnail loading.

const fs = require('fs');
const path = require('path');

const MIN_INTERVAL_MS = 340; // ~2.9 req/s — safely under CardSight's 4 req/s sliding window
const DEFAULT_429_BACKOFF_MS = 1500;
const QUOTA_COOLDOWN_MS = 60 * 60 * 1000; // 1 hour fail-fast cooldown on monthly quota exhaustion
const QUOTA_ERROR_RE = /quota|monthly|credit|plan\s+limit|limit\s+exceeded|exceeded.*limit|billing|subscription/i;
const DEFAULT_MONTHLY_LIMIT = 750;

const highQueue = [];
const lowQueue = [];
let pumping = false;
let nextAllowedAt = 0;
let quotaExhaustedUntil = 0;

function currentMonthKey() {
  return new Date().toISOString().slice(0, 7); // YYYY-MM (UTC)
}

function usageFilePath() {
  const dbPath = process.env.DB_PATH || path.join(__dirname, '..', '..', 'database', 'bindarr.db');
  const dir = path.dirname(dbPath);
  if (dir.startsWith('/tmp') || dir.startsWith('/var/tmp')) return null;
  return path.join(dir, 'cardsight-usage.json');
}

let usageCache = null; // { month: 'YYYY-MM', count: number }

function loadUsage() {
  const month = currentMonthKey();
  if (usageCache && usageCache.month === month) return usageCache;
  let count = 0;
  try {
    const fp = usageFilePath();
    if (fp && fs.existsSync(fp)) {
      const raw = JSON.parse(fs.readFileSync(fp, 'utf8'));
      if (raw && typeof raw[month] === 'number' && Number.isFinite(raw[month])) {
        count = raw[month];
      }
    }
  } catch {
    // ignore read errors (e.g. device mode or first boot)
  }
  usageCache = { month, count };
  return usageCache;
}

function recordCardSightCall() {
  const u = loadUsage();
  u.count += 1;
  try {
    const fp = usageFilePath();
    if (!fp) return;
    let data = {};
    if (fs.existsSync(fp)) {
      try { data = JSON.parse(fs.readFileSync(fp, 'utf8')) || {}; } catch { data = {}; }
    }
    data[u.month] = u.count;
    fs.writeFileSync(fp, JSON.stringify(data, null, 2));
  } catch {
    // non-fatal
  }
}

function getMonthlyUsage() {
  const u = loadUsage();
  const limit = Number(process.env.CARDSIGHT_MONTHLY_LIMIT) || DEFAULT_MONTHLY_LIMIT;
  return {
    month: u.month,
    count: u.count,
    limit,
    quotaExhausted: isQuotaExhausted(),
  };
}

function isQuotaExhausted() {
  return Date.now() < quotaExhaustedUntil;
}

function resetQuotaCooldown() {
  quotaExhaustedUntil = 0;
}

function makeQuotaResponse() {
  return new Response(
    JSON.stringify({ error: 'CardSight monthly quota exhausted — falling back to Gemini' }),
    { status: 429, headers: { 'content-type': 'application/json', 'x-cardsight-quota-cooldown': '1' } }
  );
}

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function enqueue(priority, fn) {
  return new Promise((resolve, reject) => {
    const item = { fn, resolve, reject };
    if (priority === 'high') highQueue.push(item);
    else lowQueue.push(item);
    pump();
  });
}

async function pump() {
  if (pumping) return;
  pumping = true;
  try {
    while (highQueue.length > 0 || lowQueue.length > 0) {
      const item = highQueue.length > 0 ? highQueue.shift() : lowQueue.shift();
      const waitMs = nextAllowedAt - Date.now();
      if (waitMs > 0) await sleep(waitMs);
      nextAllowedAt = Date.now() + MIN_INTERVAL_MS;
      try {
        const result = await item.fn();
        item.resolve(result);
      } catch (err) {
        item.reject(err);
      }
    }
  } finally {
    pumping = false;
    if (highQueue.length > 0 || lowQueue.length > 0) pump();
  }
}

function pushBackoff(ms) {
  const target = Date.now() + ms;
  if (target > nextAllowedAt) nextAllowedAt = target;
}

/**
 * Execute a CardSight HTTP request through the shared rate-limited queue with
 * automatic HTTP 429 retry + backoff.
 *
 * @param {string} url
 * @param {RequestInit} options
 * @param {object} [opts]
 * @param {Function} [opts.fetchFn] - injectable fetch (for unit tests)
 * @param {'high'|'low'} [opts.priority='high']
 * @param {number} [opts.maxRetries=4]
 */
async function cardsightFetch(url, options, { fetchFn = globalThis.fetch, priority = 'high', maxRetries = 4 } = {}) {
  const isMock = fetchFn !== globalThis.fetch;
  if (!isMock && isQuotaExhausted()) {
    return makeQuotaResponse();
  }
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const resp = isMock
      ? await fetchFn(url, options)
      : await enqueue(priority, () => {
        recordCardSightCall();
        return fetchFn(url, options);
      });

    if (!isMock && (resp.status === 402 || resp.status === 429)) {
      const retryAfterSec = Number(resp.headers?.get?.('retry-after'));
      let quotaHit = resp.status === 402 || (Number.isFinite(retryAfterSec) && retryAfterSec > 30);
      if (!quotaHit && typeof resp.clone === 'function') {
        try {
          const bodyText = await resp.clone().text();
          if (QUOTA_ERROR_RE.test(bodyText)) quotaHit = true;
        } catch {
          // ignore clone/read failure
        }
      }
      if (quotaHit) {
        quotaExhaustedUntil = Date.now() + QUOTA_COOLDOWN_MS;
        console.warn('CardSight monthly quota exhausted (HTTP %d) — bypassing CardSight for 60 minutes and failing over immediately.', resp.status);
        return resp;
      }
    }

    if (resp.status !== 429 || attempt === maxRetries) return resp;

    const retryAfterSec = Number(resp.headers?.get?.('retry-after'));
    const backoffMs = isMock
      ? 5
      : (Number.isFinite(retryAfterSec) && retryAfterSec > 0
        ? retryAfterSec * 1000 + 250
        : DEFAULT_429_BACKOFF_MS * (attempt + 1));
    if (!isMock) pushBackoff(backoffMs);
    await sleep(backoffMs);
  }
  return fetchFn(url, options);
}

module.exports = { cardsightFetch, isQuotaExhausted, resetQuotaCooldown, getMonthlyUsage };
