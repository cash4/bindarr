import { useEffect, useRef } from 'react';
import { openModals } from './modalBehavior.js';

// Keyboard parity for elements that can't be a real <button> (they hold other
// controls, or a button would break the layout). Pair with role="button" and
// tabIndex={0}: Enter and Space then activate it the way they would a button.
// Keys pressed inside a nested control (an input, a child button) are left to
// that control.
export const onActivateKey = (handler) => (e) => {
  if (e.target !== e.currentTarget) return;
  if (e.key === 'Enter' || e.key === ' ') {
    e.preventDefault();
    handler(e);
  }
};

// Esc closes a non-modal overlay (the quick-add drawers) while it is open --
// the keyboard twin of tapping its backdrop. A <Modal> stacked on top of it
// takes Esc first.
export function useEscape(active, onEscape) {
  const ref = useRef(onEscape);
  ref.current = onEscape;
  useEffect(() => {
    if (!active) return;
    const onKey = (e) => {
      if (e.key === 'Escape' && !e.defaultPrevented && openModals.length === 0) ref.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);
}

const INTERACTIVE_SELECTOR = 'button, a[href], input, select, textarea, [role="button"], [contenteditable="true"]';

// Enter or Space accepts a confirmation dialog when focus isn't already on an
// interactive control (a focused <button> handles Enter/Space natively, and
// inputs/selects/other buttons must keep their own key behavior).
export function shouldAcceptModalKey(e, activeElement) {
  if (e.defaultPrevented || e.repeat || e.ctrlKey || e.metaKey || e.altKey || e.shiftKey) return false;
  if (e.key !== 'Enter' && e.key !== ' ') return false;
  if (activeElement && typeof activeElement.closest === 'function' && activeElement.closest(INTERACTIVE_SELECTOR)) {
    return false;
  }
  return true;
}

// Window-level Enter/Space fallback for confirmation modals so pressing Space
// or Enter still accepts even if focus moved to the dialog surface or <body>.
export function useConfirmKey(active, onConfirm) {
  const ref = useRef(onConfirm);
  ref.current = onConfirm;
  useEffect(() => {
    if (!active) return;
    const onKey = (e) => {
      const activeEl = typeof document !== 'undefined' ? document.activeElement : null;
      if (!shouldAcceptModalKey(e, activeEl)) return;
      e.preventDefault();
      ref.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [active]);
}
