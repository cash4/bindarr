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

const MIN_INTERVAL_MS = 340; // ~2.9 req/s — safely under CardSight's 4 req/s sliding window
const DEFAULT_429_BACKOFF_MS = 1500;

const highQueue = [];
const lowQueue = [];
let pumping = false;
let nextAllowedAt = 0;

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
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    const resp = isMock
      ? await fetchFn(url, options)
      : await enqueue(priority, () => fetchFn(url, options));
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

module.exports = { cardsightFetch };
