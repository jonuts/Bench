// Swipe in from the left edge, as in iOS apps: on a ticket, spec, demo or the
// new-ticket form it goes back; on a top-level screen it opens the side menu.
// Only in the iOS app and home-screen web apps. In Safari the browser already
// uses that swipe for its own back, so doing ours too would act twice.

import { isApp } from './native.js';
import { go, ticketsUrl } from './store.js';

const EDGE = 44; // px from the left edge where a swipe may start
const COMMIT = 50; // px across before it counts
const FLICK = 25; // or this far, quickly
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

// The native swipe and the touch listener can both see one swipe: act on it once.
export function once(fn, ms = 700) {
  let last = 0;
  return () => {
    const now = Date.now();
    if (now - last < ms) return;
    last = now;
    fn();
  };
}

// onSwipe(): called once per finished swipe from the edge.
// Real thumbs on iPhones first touch the glass some way in from the edge and
// drift up or down, so the start zone is generous, the direction is decided
// only after the finger has moved a little, and a quick flick counts too.
export function listenEdgeSwipe(onSwipe) {
  let start = null;
  let mine = false;
  let lastX = 0;
  const blocked = () => document.querySelector('.modal-back, .drawer-back');
  const reset = () => { start = null; mine = false; };
  const finish = () => {
    if (!start || !mine) { reset(); return; }
    const dx = lastX - start.x;
    const fast = dx >= FLICK && Date.now() - start.t < 300;
    reset();
    if (dx >= COMMIT || fast) onSwipe();
  };
  const down = (e) => {
    reset();
    if (e.touches.length !== 1 || blocked()) return;
    const t = e.touches[0];
    if (t.clientX > EDGE) return;
    start = { x: t.clientX, y: t.clientY, t: Date.now() };
    lastX = t.clientX;
  };
  const move = (e) => {
    if (!start) return;
    const t = e.touches[0];
    lastX = t.clientX;
    const dx = t.clientX - start.x;
    const dy = Math.abs(t.clientY - start.y);
    if (!mine) {
      if (Math.hypot(dx, dy) < 8) return; // not sure yet
      if (dx > 0 && dx >= dy * 0.7) mine = true;
      else { reset(); return; } // a scroll
    }
    if (e.cancelable) e.preventDefault(); // keep the page from scrolling under the swipe
  };
  // iOS may cancel the touch once the swipe is underway: count it if it got far enough.
  addEventListener('touchstart', down, { passive: true, capture: true });
  addEventListener('touchmove', move, { passive: false, capture: true });
  addEventListener('touchend', finish, { passive: true, capture: true });
  addEventListener('touchcancel', finish, { passive: true, capture: true });
  return () => {
    removeEventListener('touchstart', down, { capture: true });
    removeEventListener('touchmove', move, { capture: true });
    removeEventListener('touchend', finish, { capture: true });
    removeEventListener('touchcancel', finish, { capture: true });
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

// TEMPORARY (BEN-75): report each touch that starts near the left edge, whether or not the swipe code acts on it.
export function debugEdgeTouches(report) {
  let s = null;
  addEventListener('touchstart', (e) => {
    const t = e.touches[0];
    s = t && t.clientX <= 80 ? { x: t.clientX, y: t.clientY } : null;
  }, { passive: true, capture: true });
  const end = (e) => {
    if (!s) return;
    const t = e.changedTouches[0];
    report(`${e.type === 'touchcancel' ? 'cancelled' : 'touch'} from x ${Math.round(s.x)}, moved ${Math.round(t.clientX - s.x)} across, ${Math.round(t.clientY - s.y)} down`);
    s = null;
  };
  addEventListener('touchend', end, { passive: true, capture: true });
  addEventListener('touchcancel', end, { passive: true, capture: true });
}
