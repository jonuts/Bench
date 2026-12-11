// Swipe in from the left edge, as in iOS apps: on a ticket, spec, demo or the
// new-ticket form it goes back; on a top-level screen it opens the side menu.
// Only in the iOS app and home-screen web apps. In Safari the browser already
// uses that swipe for its own back, so doing ours too would act twice.

import { isApp } from './native.js';
import { go, ticketsUrl } from './store.js';

const EDGE = 24; // px from the left edge where a swipe may start
const COMMIT = 60; // px across before it counts
const standalone = () => matchMedia('(display-mode: standalone)').matches || navigator.standalone === true;
export const edgeSwipeOn = () => isApp || standalone();

// How many in-app pages are behind this one, kept on each history entry, so a
// swipe only goes back when there is a Bench page to go back to.
let depth = 0;
function stamp() {
  const d = history.state?.benchDepth;
  if (typeof d === 'number') depth = d;
  else {
    depth += 1;
    history.replaceState({ ...(history.state || {}), benchDepth: depth }, '');
  }
}
export function trackDepth() {
  if (typeof history.state?.benchDepth !== 'number') history.replaceState({ ...(history.state || {}), benchDepth: 0 }, '');
  depth = history.state.benchDepth;
  addEventListener('hashchange', stamp);
  return () => removeEventListener('hashchange', stamp);
}

// The page a detail screen goes back to when it was opened directly (a link, a notification).
export function parentOf(parts) {
  const [a, b] = parts;
  if (a === 't' || a === 'new') return ticketsUrl('status:open');
  if ((a === 'specs' || a === 'demos') && b) return '/' + a;
  return null;
}

export function goBack(parts) {
  const parent = parentOf(parts);
  if (!parent) return false;
  if (depth > 0) history.back();
  else go(parent, { replace: true });
  return true;
}

// onSwipe(): called once per finished swipe from the edge.
export function listenEdgeSwipe(onSwipe) {
  let start = null;
  let mine = false;
  const blocked = () => document.querySelector('.modal-back, .drawer-back');
  const down = (e) => {
    start = null;
    mine = false;
    if (e.touches.length !== 1 || blocked()) return;
    const t = e.touches[0];
    if (t.clientX > EDGE) return;
    start = { x: t.clientX, y: t.clientY };
  };
  const move = (e) => {
    if (!start) return;
    const t = e.touches[0];
    const dx = t.clientX - start.x;
    const dy = Math.abs(t.clientY - start.y);
    if (!mine) {
      if (dy > 12 && dy > dx) { start = null; return; } // a scroll
      if (dx > 10) mine = true;
    }
    if (mine && e.cancelable) e.preventDefault(); // keep boards and tables from scrolling sideways
  };
  const up = (e) => {
    if (!start || !mine) { start = null; return; }
    const t = e.changedTouches[0];
    const dx = t.clientX - start.x;
    start = null;
    mine = false;
    if (dx >= COMMIT) onSwipe();
  };
  const cancel = () => { start = null; mine = false; };
  addEventListener('touchstart', down, { passive: true });
  addEventListener('touchmove', move, { passive: false });
  addEventListener('touchend', up, { passive: true });
  addEventListener('touchcancel', cancel, { passive: true });
  return () => {
    removeEventListener('touchstart', down);
    removeEventListener('touchmove', move);
    removeEventListener('touchend', up);
    removeEventListener('touchcancel', cancel);
  };
}

// The open side menu closes with a swipe back to the left.
export function listenSwipeClose(el, onClose) {
  let start = null;
  const down = (e) => { start = e.touches.length === 1 ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null; };
  const up = (e) => {
    if (!start) return;
    const t = e.changedTouches[0];
    const dx = start.x - t.clientX;
    const dy = Math.abs(t.clientY - start.y);
    start = null;
    if (dx >= COMMIT && dx > dy * 1.5) onClose();
  };
  el.addEventListener('touchstart', down, { passive: true });
  el.addEventListener('touchend', up, { passive: true });
  return () => { el.removeEventListener('touchstart', down); el.removeEventListener('touchend', up); };
}
