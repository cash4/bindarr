import test from 'node:test';
import assert from 'node:assert/strict';
import { printingForShortcutKey, nextGridIndex, shortcutHintsForGame } from './cardShortcuts.js';

test('pokemon shortcut keys map to expected finishes', () => {
  assert.equal(printingForShortcutKey(' ', 'pokemon'), 'Normal');
  assert.equal(printingForShortcutKey('r', 'pokemon'), 'Reverse Holofoil');
  assert.equal(printingForShortcutKey('R', 'pokemon'), 'Reverse Holofoil');
  assert.equal(printingForShortcutKey('h', 'pokemon'), 'Holofoil');
  assert.equal(printingForShortcutKey('f', 'pokemon'), 'Holofoil');
  assert.equal(printingForShortcutKey('1', 'pokemon'), '1st Edition');
  assert.equal(printingForShortcutKey('x', 'pokemon'), null);
});

test('other games follow the same shortcut scheme', () => {
  assert.equal(printingForShortcutKey(' ', 'mtg'), 'Normal');
  assert.equal(printingForShortcutKey('h', 'mtg'), 'Holofoil');
  assert.equal(printingForShortcutKey('r', 'mtg'), 'Etched Foil');
  assert.equal(printingForShortcutKey('r', 'lorcana'), 'Enchanted');
  assert.equal(printingForShortcutKey('r', 'sports'), 'Refractor');
  assert.equal(printingForShortcutKey('h', 'sports'), 'Chrome');
  assert.equal(printingForShortcutKey('i', 'sports'), 'Insert');
  assert.ok(shortcutHintsForGame('pokemon').length >= 3);
  assert.ok(shortcutHintsForGame('mtg').length >= 3);
});

test('nextGridIndex navigates rows and columns cleanly', () => {
  assert.equal(nextGridIndex(-1, 'ArrowRight', 10, 4), 0);
  assert.equal(nextGridIndex(0, 'ArrowRight', 10, 4), 1);
  assert.equal(nextGridIndex(1, 'ArrowDown', 10, 4), 5);
  assert.equal(nextGridIndex(5, 'ArrowUp', 10, 4), 1);
  assert.equal(nextGridIndex(9, 'ArrowRight', 10, 4), 9);
  assert.equal(nextGridIndex(0, 'ArrowLeft', 10, 4), 0);
});
