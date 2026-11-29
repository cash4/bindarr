import { test } from 'node:test';
import assert from 'node:assert/strict';
import { parseRapidNumbers, isExactCollectorNumber } from './rapidNumbers.js';

test('single numbers and promo codes pass through unchanged', () => {
  assert.deepEqual(parseRapidNumbers('25'), { numbers: ['25'], error: null });
  assert.deepEqual(parseRapidNumbers('#004'), { numbers: ['004'], error: null });
  assert.deepEqual(parseRapidNumbers('TG12'), { numbers: ['TG12'], error: null });
  assert.deepEqual(parseRapidNumbers('SM-P'), { numbers: ['SM-P'], error: null });
  assert.deepEqual(parseRapidNumbers('SWSH-001'), { numbers: ['SWSH-001'], error: null });
  assert.deepEqual(parseRapidNumbers('   '), { numbers: [], error: null });
});

test('comma-separated lists and ranges expand in order', () => {
  assert.deepEqual(parseRapidNumbers('1, 5, 12'), { numbers: ['1', '5', '12'], error: null });
  assert.deepEqual(parseRapidNumbers('1-5'), { numbers: ['1', '2', '3', '4', '5'], error: null });
  assert.deepEqual(parseRapidNumbers('001 - 003'), { numbers: ['001', '002', '003'], error: null });
  assert.deepEqual(parseRapidNumbers('TG01-TG03'), { numbers: ['TG01', 'TG02', 'TG03'], error: null });
  assert.deepEqual(parseRapidNumbers('1-3, 10, 12-13, SM-P,'), {
    numbers: ['1', '2', '3', '10', '12', '13', 'SM-P'],
    error: null,
  });
});

test('reversed ranges and oversized batches return a clear error', () => {
  const rev = parseRapidNumbers('22-1');
  assert.deepEqual(rev.numbers, []);
  assert.equal(rev.error?.code, 'reversedRange');

  const big = parseRapidNumbers('1-250', { max: 200 });
  assert.deepEqual(big.numbers, []);
  assert.deepEqual(big.error, { code: 'tooMany', max: 200 });
});

test('isExactCollectorNumber handles leading zeros without conflating suffixes', () => {
  assert.equal(isExactCollectorNumber('004', '4'), true);
  assert.equal(isExactCollectorNumber('4', '004'), true);
  assert.equal(isExactCollectorNumber('TG01', 'tg01'), true);
  assert.equal(isExactCollectorNumber('12a', '12'), false);
  assert.equal(isExactCollectorNumber('12a', '12A'), true);
});
