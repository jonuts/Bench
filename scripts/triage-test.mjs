// The triage dial (#/triage): its turn maths and wording, the calls it makes
// to the server, and that it is wired into the app and drawn only from the
// theme's colours. Runs in plain Node (no wrangler, no browser):
//   node --no-warnings scripts/triage-test.mjs

import { readFileSync } from 'node:fs';
import {
  DEG_PER_STEP, LEVELS, STAGES, angleAt, bump, commitLabel, doneTitle, dragSteps, excerpt, fieldsFor, handled, inTurnZone,
  keySteps, knobAngle, knobAt, levelLabel, levelParts, openOn, outcomeLabel, outcomeLine, partState, queueRing, ringParts,
  stageLabel, summaryLine, tally,
} from '../public/js/triage-dial.js';
import { bench, finish, ok } from './lib/in-process.mjs';

const near = (a, b, by = 0.01) => Math.abs(a - b) <= by;
const read = (p) => readFileSync(new URL('../' + p, import.meta.url), 'utf8');

console.log('Turning the ring');
{
  ok(DEG_PER_STEP === 15, '15 degrees is one step, 24 steps a turn');
  ok(near(angleAt(100, 100, 100, 0), 0), 'twelve o’clock is 0 degrees');
  ok(near(angleAt(100, 100, 200, 100), 90), 'three o’clock is 90');
  ok(near(Math.abs(angleAt(100, 100, 100, 200)), 180), 'six o’clock is 180');
  ok(near(angleAt(100, 100, 0, 100), -90), 'nine o’clock is -90');

  let s = dragSteps(0, 0, 14);
  ok(s.steps === 0 && near(s.carry, 14), 'under 15 degrees is no step yet, and the turn is kept');
  s = dragSteps(s.carry, 14, 16);
  ok(s.steps === 1 && near(s.carry, 1), 'a slow turn still adds up to a step');
  s = dragSteps(0, 0, 46);
  ok(s.steps === 3 && near(s.carry, 1), '46 degrees clockwise is three steps more');
  s = dragSteps(0, 10, -35);
  ok(s.steps === -3 && near(s.carry, 0), '45 degrees the other way is three steps less');
  s = dragSteps(0, 170, -170);
  ok(s.steps === 1 && near(s.carry, 5), 'crossing six o’clock is a small move, not a full turn back');
  s = dragSteps(0, -170, 170);
  ok(s.steps === -1 && near(s.carry, -5), 'and the same going the other way');

  // Where the finger lands does not set the value: only how far it turns.
  let v = 1; let carry = 0; let last = 200;
  for (const a of [205, 212, 220, 231]) { const d = dragSteps(carry, last, a); carry = d.carry; last = a; v = bump(v, d.steps).value; }
  ok(v === 3, 'starting the drag at any angle moves by the turn alone (31 degrees is two steps)');

  ok(bump(1, 1).value === 2 && bump(1, 1).moved === 1, 'one step more');
  ok(bump(3, 1).value === 3 && bump(3, 1).moved === 0, 'it stops at the last stop');
  ok(bump(0, -1).value === 0 && bump(0, -1).moved === 0, 'and at the first');
  ok(bump(2, 4).value === 3 && bump(2, 4).moved === 1, 'a big turn stops at the end and says how far it really went');
  ok(bump(3, -1).value === 2 && bump(3, -1).moved === -1, 'turning back from the end moves at once');

  ok(knobAngle(0) === 0 && knobAngle(1) === 15 && knobAngle(24) === 0, 'the knob starts at twelve and moves one tick a step');
  ok(knobAngle(-1) === 345, 'a step back from twelve is the tick before it');
  ok(near(knobAt(0).x, 170) && near(knobAt(0).y, 36), 'the knob rides the tick ring (r 134), not the outer ring');
  ok(near(knobAt(6).x, 304) && near(knobAt(6).y, 170), 'six steps on it is at three o’clock');

  ok(inTurnZone(0, -150, 316) && inTurnZone(100, 0, 316), 'a touch out by the rings starts a turn');
  ok(!inTurnZone(0, 0, 316) && !inTurnZone(-40, 40, 316), 'a touch in the middle, by the small dials, does not');

  ok(keySteps('ArrowUp') === 1 && keySteps('ArrowRight') === 1, 'arrow up or right is one step more');
  ok(keySteps('ArrowDown') === -1 && keySteps('ArrowLeft') === -1, 'arrow down or left is one step less');
  ok(keySteps('PageUp') === 4 && keySteps('PageDown') === -4, 'Page Up and Page Down are four steps');
  ok(keySteps('a') === 0 && keySteps('Enter') === 0, 'other keys do nothing to the ring');
}

console.log('The rings');
{
  const C = 2 * Math.PI * 156;
  const five = ringParts(5, 156, 8);
  ok(five.length === 5 && near(five[0].len, C / 5 - 8), 'five tickets are five parts with a gap between');
  ok(near(five.reduce((n, p) => n + p.len + 8, 0), C), 'parts and gaps go once round');
  ok(five[0].rotate > -90 && five[0].rotate < -88, 'the first part starts just after twelve');
  ok(ringParts(1, 156, 8)[0].len === C && ringParts(1, 156, 8)[0].rotate === -90, 'one ticket is a whole ring with no gap');
  ok(ringParts(0, 156, 8).length === 1, 'and never no ring at all');

  const r = [{ o: 'todo', prio: 1 }, { o: 'skip', prio: 1 }];
  ok(partState(0, r) === 'done' && partState(1, r) === 'skipped' && partState(2, r) === 'now' && partState(3, r) === 'rest', 'a part is done, skipped, now or still to come');
  ok(queueRing(5, r, 156, 8).parts.map((p) => p.state).join() === 'done,skipped,now,rest,rest', 'the dial’s ring shows where you are in the queue');
  ok(queueRing(2, r, 74, 10, true).parts.map((p) => p.state).join() === 'done,now', 'on the last screen a skipped ticket stays grey');
  ok(queueRing(40, [], 156, 8).parts.length === 40 && queueRing(40, [], 156, 8).parts.every((p) => p.len > 10), 'up to 40 tickets each get a part you can see');
  const many = queueRing(200, Array(50).fill({ o: 'todo', prio: 1 }), 156, 8);
  ok(!many.parts && near(many.share.done, C / 4) && many.share.now >= 6, 'past 40 the ring shows the share gone through instead');
  ok(near(many.share.nowRotate, 0), 'with the current ticket marked where that share ends');
  const end = queueRing(200, Array(200).fill({ o: 'todo', prio: 1 }), 156, 8);
  ok(end.share.now === 0 && end.share.done < C, 'and nothing past the end');

  ok(levelParts(0).map((p) => p.on).join() === 'true,false,false,false', 'a small dial fills one part at its lowest stop');
  ok(levelParts(3).every((p) => p.on), 'and all four at its highest');
}

console.log('What it opens on and what it says');
{
  ok(LEVELS.join() === 'low,normal,high,urgent', 'priority runs low to urgent, so clockwise is more urgent');
  ok(STAGES.join() === 'todo,doing,review,done', 'a New ticket can go to To do, Doing, Review or Done');
  ok(openOn({ priority: 'high' }).prio === 2 && openOn({ priority: 'high' }).stage === 0, 'a ticket opens on its own priority and on To do');
  ok(openOn({}).prio === 1 && openOn(undefined).prio === 1, 'and on Normal if it has none');
  ok(levelLabel(3) === 'Urgent' && stageLabel(1) === 'Doing', 'the words are Bench’s own labels');
  ok(commitLabel(0, 1) === 'Move to To do · Normal', 'the yellow button names the act');
  ok(commitLabel(3, 3) === 'Move to Done · Urgent', 'for every pair');

  ok(JSON.stringify(fieldsFor({ o: 'todo', prio: 2 })) === '{"status":"todo","priority":"high"}', 'the button saves the status and the priority together');
  ok(JSON.stringify(fieldsFor({ o: 'wontdo', prio: 3 })) === '{"status":"wontdo"}', 'Won’t do leaves the priority as it was');
  ok(fieldsFor({ o: 'skip', prio: 3 }) === null, 'Skip saves nothing');
  ok(handled({ o: 'todo' }) && handled({ o: 'wontdo' }) && !handled({ o: 'skip' }) && !handled(undefined), 'a skipped ticket is not triaged');

  ok(outcomeLine(101, { o: 'todo', prio: 1 }) === '#101 · To do, normal', 'the Undo pill says what was saved');
  ok(outcomeLine(7, { o: 'wontdo', prio: 1 }) === '#7 · Won’t do', 'or that it was closed');
  ok(outcomeLine(7, { o: 'skip', prio: 1 }) === '#7 · skipped, still New', 'or that it is still New');
  ok(outcomeLabel({ o: 'review', prio: 1 }) === 'Review' && outcomeLabel({ o: 'skip' }) === 'Skipped, still New', 'the last screen labels each ticket');

  const five = [{ o: 'todo' }, { o: 'doing' }, { o: 'wontdo' }, { o: 'skip' }, { o: 'done' }];
  const t = tally(five);
  ok(t.moved === 3 && t.wont === 1 && t.skipped === 1 && t.triaged === 4, 'the tally counts moved on, won’t do and skipped');
  ok(summaryLine(five) === '3 moved on · 1 won’t do · 1 skipped', 'and says so in one line');
  ok(summaryLine([{ o: 'todo' }]) === '1 moved on', 'leaving out what did not happen');
  ok(doneTitle(5, five) === '4 of 5 triaged', 'the heading counts what was triaged');
  ok(doneTitle(2, [{ o: 'todo' }, { o: 'wontdo' }]) === 'All 2 triaged', 'or says all of them');
  ok(doneTitle(1, [{ o: 'todo' }]) === 'The one ticket is triaged', 'reads right for one ticket');
  ok(doneTitle(2, [{ o: 'skip' }, { o: 'skip' }]) === 'Nothing triaged', 'and for none');

  ok(excerpt('## Steps\n- [ ] open the **board**\n- tap `New`') === 'Steps open the board tap New', 'a description is shown as plain words');
  ok(excerpt('See [the spec](https://example.com/x) and ![shot](/f/1.png)') === 'See the spec and', 'links keep their words and pictures are left out');
  ok(excerpt('rename user_name to login_name') === 'rename user_name to login_name', 'underscores in names are kept');
  ok(excerpt('```js\nlet a = 1\n```\nAfter the code') === 'After the code', 'code blocks are left out');
  ok(excerpt('') === '' && excerpt(null) === '', 'no description is an empty line');
  const long = excerpt('word '.repeat(100));
  ok(long.length <= 241 && long.endsWith('…') && !long.includes('  '), 'a long one is cut at a word with …');
}

console.log('The calls triage makes, against the server');
{
  const sent = [];
  globalThis.fetch = async (url, init) => {
    if (String(url).startsWith('https://api.resend.com/')) { sent.push(JSON.parse(init.body)); return new Response('{}', { status: 200 }); }
    throw new Error('unexpected fetch to ' + url);
  };
  const b = bench({ RESEND_API_KEY: 'test', EMAIL_FROM: 'Bench <bench@example.com>' });
  await b.call('POST', '/api/setup/code', { email: 'owner@example.com' });
  let r = await b.call('POST', '/api/setup', { name: 'Owner', email: 'owner@example.com', code: sent.at(-1).subject.match(/\d{6}/)[0], workspace_name: 'Home' });
  if (r.status !== 200) throw new Error('setup failed: ' + JSON.stringify(r.body));
  const me = r.cookie;
  const make = async (fields) => (await b.call('POST', '/api/tickets', fields, me)).body.ticket;
  const a = await make({ title: 'Board jumps on reorder', kind: 'bug', priority: 'high', body: '## Seen\n- drag a card' });
  const c = await make({ title: 'Export to CSV', kind: 'feature' });
  const d = await make({ title: 'Weekly backup check', kind: 'task', repeat: 'weekly' });
  await make({ title: 'Already agreed', kind: 'task', status: 'todo' });
  ok(a?.status === 'new' && c?.priority === 'normal', 'a ticket made without a status is New, at normal priority');

  const list = async () => (await b.call('GET', '/api/tickets?q=' + encodeURIComponent('status:new'), null, me)).body;
  let q = await list();
  ok(q.tickets.length === 3 && q.total === 3 && q.tickets.every((t) => t.status === 'new'), 'the queue is the New tickets and nothing else');
  ok(q.tickets.every((t) => t.number && t.title && t.kind && t.priority && t.created_at), 'each row has what the ticket card shows');

  r = await b.call('GET', '/api/tickets/' + a.number, null, me);
  ok(excerpt(r.body.ticket.body) === 'Seen drag a card', 'the ticket on screen is fetched for its description');

  // The yellow button: one call with both fields.
  r = await b.call('PATCH', '/api/tickets/' + a.number, fieldsFor({ o: 'doing', prio: 3 }), me);
  ok(r.status === 200 && r.body.ticket.status === 'doing' && r.body.ticket.priority === 'urgent', 'the yellow button saves where it goes and its priority in one call');
  ok(!r.body.next, 'an ordinary ticket makes no next round');
  q = await list();
  ok(q.tickets.length === 2 && !q.tickets.some((t) => t.number === a.number), 'and the ticket leaves the New list');

  // Undo: back to New with the priority it came in with.
  r = await b.call('PATCH', '/api/tickets/' + a.number, { status: 'new', priority: 'high' }, me);
  ok(r.status === 200 && r.body.ticket.status === 'new' && r.body.ticket.priority === 'high', 'Undo puts it back as New with the priority it came in with');
  ok((await list()).tickets.length === 3, 'and it is in the New list again');

  // Won't do closes it and leaves the priority alone.
  r = await b.call('PATCH', '/api/tickets/' + c.number, fieldsFor({ o: 'wontdo', prio: 3 }), me);
  ok(r.status === 200 && r.body.ticket.status === 'wontdo' && r.body.ticket.priority === 'normal' && !!r.body.ticket.closed_at, 'Won’t do closes the ticket and leaves its priority');
  r = await b.call('PATCH', '/api/tickets/' + c.number, { status: 'new', priority: 'normal' }, me);
  ok(r.body.ticket.status === 'new' && !r.body.ticket.closed_at, 'Undo reopens it as New');

  // Done from triage closes it; a repeating ticket then makes its next round, which Undo cannot unmake.
  r = await b.call('PATCH', '/api/tickets/' + d.number, fieldsFor({ o: 'done', prio: 1 }), me);
  ok(r.body.ticket.status === 'done' && r.body.next?.number > d.number, 'closing a repeating ticket answers with its next round, so triage can say so on Undo');
  r = await b.call('PATCH', '/api/tickets/' + d.number, { status: 'new', priority: 'normal' }, me);
  const after = await b.call('GET', '/api/tickets?q=' + encodeURIComponent('status:open'), null, me);
  ok(r.body.ticket.status === 'new' && after.body.tickets.some((t) => t.title === d.title && t.number !== d.number), 'after Undo the next round is still there');

  r = await b.call('PATCH', '/api/tickets/' + a.number, { status: 'todo', priority: 'loud' }, me);
  ok(r.status === 400, 'a priority Bench does not have is refused');
  await b.settle();
}

console.log('Wired into the app');
{
  const main = read('public/js/main.js');
  ok(/case 'triage':\s*return html`<\$\{TriagePage\}/.test(main), '#/triage opens the triage screen');
  ok(/closest\([^)]*\.triage/.test(main), 'Bench’s one-key shortcuts stay off while triage is open');
  const tickets = read('public/js/views/tickets.js');
  ok(tickets.includes('<${TriageCard} count=${triageCount}'), 'the Tickets page shows the start card');
  ok(/\['status:open', 'status:new'\]\.includes\(q\.trim\(\)\)/.test(tickets), 'only on the open list and the untriaged list');
  const gesture = read('public/js/gesture.js');
  ok(gesture.includes(".closest?.('.tdial-wrap')"), 'the swipe-back gesture leaves a finger on the dial alone');
  const sw = read('public/sw.js');
  ok(sw.includes("'/js/triage-dial.js'") && sw.includes("'/js/views/triage.js'"), 'both new files are in the offline shell');
  const view = read('public/js/views/triage.js');
  ok(view.includes('role="slider"') && view.includes('aria-valuetext') && view.includes('tabindex="0"'), 'the dial is a slider that keys can reach');
  ok(view.includes('aria-label="Less"') && view.includes('aria-label="More"'), 'the − and + buttons are named Less and More');
  ok(view.includes('role="dialog"') && view.includes('aria-modal="true"'), 'the screen is a labelled dialog');
  ok((view.match(/aria-pressed/g) || []).length >= 1, 'the two small dials say which one is picked');
  ok(!/patch\(/.test(view.slice(view.indexOf('const turn'), view.indexOf('// Saves this ticket'))), 'turning the ring saves nothing');
}

console.log('Colours and motion');
{
  const css = read('public/app.css');
  const at = css.indexOf('/* ---------- triage dial ----------');
  ok(at > 0, 'the triage styles are one section of app.css');
  const mine = css.slice(at);
  const view = read('public/js/views/triage.js');
  const maths = read('public/js/triage-dial.js');
  const HEX = /#[0-9a-fA-F]{3,8}\b/;
  ok(!HEX.test(mine.replace(/\/\*[\s\S]*?\*\//g, '')), 'no colour is written into the triage styles');
  ok(!/(fill|stroke|color|background)\s*[:=]\s*["'`]?#[0-9a-fA-F]{3,8}/.test(view) && !/rgba?\(/.test(view + maths), 'or into its code');
  ok(!/green|#0f0|#00ff00/i.test(mine), 'there is no green');

  const block = (re) => (css.match(re) || [, ''])[1];
  const light = block(/:root\s*\{([\s\S]*?)\n\}/);
  const dark = block(/:root\[data-theme="dark"\]\s*\{([\s\S]*?)\n\}/);
  const tokens = (text) => Object.fromEntries([...text.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)].map((m) => [m[1], m[2].trim()]));
  const L = tokens(light);
  const D = { ...L, ...tokens(dark) }; // dark only overrides what changes
  const used = [...new Set([...mine.matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))];
  const local = [...mine.matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]);
  ok(used.length > 10 && used.every((v) => v in L), 'every colour and size it uses is one of the theme’s');
  for (const name of ['--ink-2', '--inset', '--pending', '--live', '--live-soft']) {
    ok(/^#[0-9a-f]{6}$/i.test(L[name] || '') && /^#[0-9a-f]{6}$/i.test(D[name] || ''), `${name} is set for light and for dark`);
  }
  ok(local.every((v) => v === '--doing-ring' || v === '--dial-check'), 'the only names it sets are the status glyph’s own two');

  const lum = (hex) => {
    const [r, g, b2] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r + 0.7152 * g + 0.0722 * b2;
  };
  const ratio = (x, y) => { const [hi, lo] = [lum(x), lum(y)].sort((m, n) => n - m); return (hi + 0.05) / (lo + 0.05); };
  for (const [mode, T] of [['light', L], ['dark', D]]) {
    const text = [['--ink', '--ground'], ['--ink', '--panel'], ['--ink', '--inset'], ['--ink-2', '--panel'], ['--ink-soft', '--panel'], ['--ink-soft', '--ground'],
      ['--live', '--live-soft'], ['--lume-ink', '--ground'], ['--lume-ink', '--panel'], ['--on-lume', '--lume'], ['--on-strong', '--strong']];
    const low = text.filter(([f, g]) => ratio(T[f], T[g]) < 4.5).map(([f, g]) => `${f} on ${g} ${ratio(T[f], T[g]).toFixed(2)}`);
    ok(low.length === 0, `${mode}: every text pair is at least 4.5 to 1${low.length ? ' (' + low.join(', ') + ')' : ''}`);
    // Rings are the Dial's own greys and yellow, which are lighter than 3 to 1 on a light page. So each
    // part's state is also said in words ("Ticket 3 of 5"), and what is checked here is that the states differ.
    ok(ratio(T['--live'], T['--ground']) >= 3, `${mode}: the focus outline is at least 3 to 1 on the page`);
    ok(ratio(T['--pending'], T['--line']) >= 1.5, `${mode}: the current part stands out from the parts still to come`);
    ok(ratio(T['--line-lit'], T['--pending']) >= 1.15, `${mode}: done and current differ in lightness, not only in hue`);
  }
  ok(/@media \(prefers-reduced-motion: reduce\)/.test(css), 'reduced motion still turns every transition off');
  ok(/\.tdial\s*\{[^}]*touch-action:\s*none/.test(mine), 'the page does not scroll while a finger is on the dial');
}

finish();
