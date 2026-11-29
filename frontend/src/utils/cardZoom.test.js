import { test } from 'node:test';
import assert from 'node:assert/strict';
import { clampCardZoom, isHighResZoom, CARD_ZOOM_MIN, CARD_ZOOM_MAX, CARD_ZOOM_DEFAULT, CARD_ZOOM_HIRES_THRESHOLD } from './cardZoom.js';

test('clampCardZoom bounds values and falls back to default on invalid input', () => {
  assert.equal(clampCardZoom(null), CARD_ZOOM_DEFAULT);
  assert.equal(clampCardZoom(''), CARD_ZOOM_DEFAULT);
  assert.equal(clampCardZoom('abc'), CARD_ZOOM_DEFAULT);
  assert.equal(clampCardZoom(0.1), CARD_ZOOM_MIN);
  assert.equal(clampCardZoom(5), CARD_ZOOM_MAX);
  assert.equal(clampCardZoom('1.25'), 1.25);
  assert.equal(clampCardZoom(1.33333), 1.33);
});

test('isHighResZoom turns on above the threshold', () => {
  assert.equal(isHighResZoom(1.0), false);
  assert.equal(isHighResZoom(CARD_ZOOM_HIRES_THRESHOLD), false);
  assert.equal(isHighResZoom(1.2), true);
  assert.equal(isHighResZoom(2.0), true);
});
