// The triage dial's maths and wording. Nothing here touches the page, so
// `node scripts/triage-test.mjs` can check it without a browser.
//
// Triage goes through the New tickets one at a time. For each one the ring
// turns two things, its priority and where it goes, and nothing is saved
// until the yellow button is pressed.

import { priorityLabel, statusLabel } from './format.js';

export const LEVELS = ['low', 'normal', 'high', 'urgent']; // priority, least to most
export const STAGES = ['todo', 'doing', 'review', 'done']; // where a New ticket can go
const LAST = 3; // both lists have four stops

// ---------- turning ----------

export const DEG_PER_STEP = 15; // 24 steps a turn

/** Degrees clockwise from twelve o'clock of (x, y) around (cx, cy). */
export const angleAt = (cx, cy, x, y) => (Math.atan2(x - cx, cy - y) * 180) / Math.PI;

/** A finger moving round the ring. `carry` is the turn left over from the last
 *  move, so a slow turn still adds up. Crossing twelve is a small change. */
export function dragSteps(carry, from, to) {
  let d = to - from;
  if (d > 180) d -= 360;
  if (d < -180) d += 360;
  const total = carry + d;
  const steps = Math.trunc(total / DEG_PER_STEP);
  return { steps, carry: total - steps * DEG_PER_STEP };
}

/** Move a stop by whole steps and stay between the first and the last one.
 *  `moved` is how far it really went, so the knob stops where the value stops. */
export function bump(value, steps, min = 0, max = LAST) {
  const next = Math.min(max, Math.max(min, value + steps));
  return { value: next, moved: next - value };
}

/** Where the knob sits for a count of steps turned (degrees from twelve). */
export const knobAngle = (turned) => (((turned % 24) + 24) % 24) * DEG_PER_STEP;

/** The knob's centre in the 340-unit dial, on the tick ring. */
export function knobAt(turned) {
  const a = (knobAngle(turned) * Math.PI) / 180;
  return { x: 170 + 134 * Math.sin(a), y: 170 - 134 * Math.cos(a) };
}

/** Ring parts for SVG: one <circle> each with stroke-dasharray="len 2000"
 *  and transform="rotate(rotate cx cy)". */
export function ringParts(count, r, gap) {
  const n = Math.max(1, count);
  const C = 2 * Math.PI * r;
  const g = n === 1 ? 0 : gap;
  return Array.from({ length: n }, (_, k) => ({
    len: C / n - g,
    rotate: -90 + (k * 360) / n + ((g / C) * 360) / 2,
  }));
}

/** The middle of the dial holds the two small dials, so only a touch out by the
 *  rings starts a turn. `size` is the dial's width on screen. */
export const inTurnZone = (dx, dy, size) => Math.hypot(dx, dy) >= size * 0.3;

/** Arrow keys are one step, Page Up and Page Down four. */
export function keySteps(key) {
  if (key === 'ArrowUp' || key === 'ArrowRight') return 1;
  if (key === 'ArrowDown' || key === 'ArrowLeft') return -1;
  if (key === 'PageUp') return 4;
  if (key === 'PageDown') return -4;
  return 0;
}

// ---------- the queue ----------

/** What the dial shows when a ticket comes up: its own priority, and To do. */
export function openOn(ticket) {
  const p = LEVELS.indexOf(ticket?.priority);
  return { prio: p < 0 ? 1 : p, stage: 0 };
}

/** A ticket that was skipped is still New, so it does not count as triaged. */
export const handled = (r) => !!r && r.o !== 'skip';

/** One part of the outer ring per ticket: 'done', 'skipped', 'now' or 'rest'. */
export function partState(k, results) {
  if (k < results.length) return handled(results[k]) ? 'done' : 'skipped';
  return k === results.length ? 'now' : 'rest';
}

/** How to draw `n` tickets on a ring. Up to 40 each gets its own part. Past
 *  that the parts would be slivers, so the ring shows the share gone through.
 *  `final` is the ring on the last screen: triaged is yellow, skipped stays grey. */
export function queueRing(n, results, r, gap, final = false) {
  const state = (k) => (final ? (handled(results[k]) ? 'done' : 'now') : partState(k, results));
  if (n <= 40) {
    const g = n <= 24 ? gap : gap / 2;
    return { parts: ringParts(n, r, g).map((p, k) => ({ ...p, state: state(k) })) };
  }
  const C = 2 * Math.PI * r;
  if (final) return { share: { done: (C * results.filter(handled).length) / n, now: 0, nowRotate: -90 } };
  const one = Math.max(6, C / n);
  const done = Math.min(C - one, (C * results.length) / n);
  return { share: { done, now: results.length < n ? one : 0, nowRotate: -90 + (done / C) * 360 } };
}

/** The four parts of a small dial, filled up to its level. */
export const levelParts = (level) => ringParts(4, 38, 3).map((p, k) => ({ ...p, on: k <= level }));

// ---------- words ----------

export const levelLabel = (i) => priorityLabel(LEVELS[i]);
export const stageLabel = (i) => statusLabel(STAGES[i]);
export const commitLabel = (stage, prio) => `Move to ${stageLabel(stage)} · ${levelLabel(prio)}`;

/** What the fields to save are for a result. Won't do leaves the priority alone. */
export function fieldsFor(result) {
  if (result.o === 'wontdo') return { status: 'wontdo' };
  if (result.o === 'skip') return null;
  return { status: result.o, priority: LEVELS[result.prio] };
}

/** The line in the Undo pill: "#101 · To do, normal". */
export function outcomeLine(number, result) {
  const what = result.o === 'skip' ? 'skipped, still New'
    : result.o === 'wontdo' ? statusLabel('wontdo')
      : `${statusLabel(result.o)}, ${levelLabel(result.prio).toLowerCase()}`;
  return `#${number} · ${what}`;
}

/** The label under a ticket on the last screen. */
export const outcomeLabel = (result) => (!result || result.o === 'skip' ? 'Skipped, still New' : statusLabel(result.o));

export function tally(results) {
  const skipped = results.filter((r) => r.o === 'skip').length;
  const wont = results.filter((r) => r.o === 'wontdo').length;
  return { skipped, wont, moved: results.length - skipped - wont, triaged: results.length - skipped };
}

/** "3 moved on · 1 won't do · 1 skipped" */
export function summaryLine(results) {
  const t = tally(results);
  const bits = [];
  if (t.moved) bits.push(`${t.moved} moved on`);
  if (t.wont) bits.push(`${t.wont} won’t do`);
  if (t.skipped) bits.push(`${t.skipped} skipped`);
  return bits.join(' · ');
}

export function doneTitle(n, results) {
  const { triaged, skipped } = tally(results);
  if (!triaged) return 'Nothing triaged';
  return skipped ? `${triaged} of ${n} triaged` : n === 1 ? 'The one ticket is triaged' : `All ${n} triaged`;
}

/** A ticket's description as a couple of plain lines: no Markdown marks, no pictures. */
export function excerpt(body, max = 240) {
  const text = String(body || '')
    .replace(/```[\s\S]*?(```|$)/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, ' ')
    .replace(/^\s{0,3}(#{1,6}|>+)\s*/gm, '')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(\[[ xX]\]\s*)?/gm, '')
    .replace(/[*`~]+/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return cut.slice(0, Math.max(cut.lastIndexOf(' '), max - 30)).trimEnd() + '…';
}
