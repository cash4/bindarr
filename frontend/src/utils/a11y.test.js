import { test } from 'node:test';
import assert from 'node:assert/strict';
import { onActivateKey, shouldAcceptModalKey } from './a11y.js';

const keyEvent = (key, nested = false) => {
  const el = {};
  return { key, target: nested ? {} : el, currentTarget: el, prevented: false, preventDefault() { this.prevented = true; } };
};

test('Enter and Space activate, and Space does not scroll the page', () => {
  for (const key of ['Enter', ' ']) {
    let calls = 0;
    const e = keyEvent(key);
    onActivateKey(() => calls++)(e);
    assert.equal(calls, 1, key);
    assert.equal(e.prevented, true, key);
  }
});

test('other keys pass through', () => {
  let calls = 0;
  const e = keyEvent('a');
  onActivateKey(() => calls++)(e);
  assert.equal(calls, 0);
  assert.equal(e.prevented, false);
});

test('keys typed in a nested control are not hijacked', () => {
  let calls = 0;
  const e = keyEvent('Enter', true);
  onActivateKey(() => calls++)(e);
  assert.equal(calls, 0);
  assert.equal(e.prevented, false);
});

const modalKeyEvent = (key, overrides = {}) => ({
  key,
  defaultPrevented: false,
  repeat: false,
  ctrlKey: false,
  metaKey: false,
  altKey: false,
  shiftKey: false,
  ...overrides,
});

test('shouldAcceptModalKey accepts Enter and Space when focus is on dialog or body', () => {
  const nonInteractive = { closest: () => null };
  for (const key of ['Enter', ' ']) {
    assert.equal(shouldAcceptModalKey(modalKeyEvent(key), null), true, `${key} with null`);
    assert.equal(shouldAcceptModalKey(modalKeyEvent(key), nonInteractive), true, `${key} with dialog`);
  }
});

test('shouldAcceptModalKey leaves Enter and Space to focused interactive controls', () => {
  const interactive = { closest: () => ({}) };
  for (const key of ['Enter', ' ']) {
    assert.equal(shouldAcceptModalKey(modalKeyEvent(key), interactive), false, key);
  }
});

test('shouldAcceptModalKey ignores other keys, repeats, modifiers, and prevented events', () => {
  const nonInteractive = { closest: () => null };
  assert.equal(shouldAcceptModalKey(modalKeyEvent('Escape'), nonInteractive), false);
  assert.equal(shouldAcceptModalKey(modalKeyEvent('a'), nonInteractive), false);
  assert.equal(shouldAcceptModalKey(modalKeyEvent('Enter', { repeat: true }), nonInteractive), false);
  assert.equal(shouldAcceptModalKey(modalKeyEvent(' ', { defaultPrevented: true }), nonInteractive), false);
  assert.equal(shouldAcceptModalKey(modalKeyEvent('Enter', { ctrlKey: true }), nonInteractive), false);
  assert.equal(shouldAcceptModalKey(modalKeyEvent(' ', { shiftKey: true }), nonInteractive), false);
  assert.equal(shouldAcceptModalKey(modalKeyEvent('Enter', { metaKey: true }), nonInteractive), false);
  assert.equal(shouldAcceptModalKey(modalKeyEvent('Enter', { altKey: true }), nonInteractive), false);
});
