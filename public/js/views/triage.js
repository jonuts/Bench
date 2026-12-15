// Triage: go through the New tickets one at a time on a dial (#/triage).
//
// The ring turns two things for the ticket on screen, its priority and where
// it goes; the two small dials pick which. Turning saves nothing. The yellow
// button saves that one ticket and brings up the next, and Undo puts the last
// one back as New. The maths and the wording are in ../triage-dial.js.

import { html, useEffect, useRef, useState } from 'preact';
import { get, patch } from '../api.js';
import { ago, kindOf, plural } from '../format.js';
import { go, refreshViews, ticketsUrl, useStore } from '../store.js';
import { Dial as StatusGlyph, ErrorNote, Icon, Loading, Priority, toast } from '../ui.js';
import {
  LEVELS, STAGES, angleAt, bump, commitLabel, doneTitle, dragSteps, excerpt, fieldsFor, handled, inTurnZone, keySteps, knobAt,
  levelLabel, levelParts, openOn, outcomeLabel, outcomeLine, queueRing, stageLabel, summaryLine, tally,
} from '../triage-dial.js';

const UNDO_MS = 8000;
const backToList = () => go(sessionStorage.getItem('bench:lastList') || ticketsUrl('status:open'));

// One part of a ring per ticket: yellow once it is triaged, grey for the one that is up.
// `final` is the last screen's ring, where what was skipped stays grey.
function QueueRing({ n, results, box, r, gap, final = false }) {
  const c = box / 2;
  const ring = queueRing(n, results, r, gap, final);
  const arc = (cls, len, rotate, cap) => html`<circle class=${cls} cx=${c} cy=${c} r=${r} fill="none" stroke-width="14"
    stroke-linecap=${cap} stroke-dasharray=${len.toFixed(2) + ' 2000'} transform=${`rotate(${rotate.toFixed(2)} ${c} ${c})`} />`;
  if (ring.parts) return ring.parts.map((p) => arc('td-part ' + p.state, p.len, p.rotate, 'butt'));
  return [
    html`<circle class="td-part rest" cx=${c} cy=${c} r=${r} fill="none" stroke-width="14" />`,
    ring.share.done > 0 && arc('td-part done', ring.share.done, -90, 'round'),
    ring.share.now > 0 && arc('td-part now', ring.share.now, ring.share.nowRotate, 'butt'),
  ];
}

// The card on the Tickets page that starts triage. Shown on phones while there are New tickets.
export function TriageCard({ count }) {
  if (!count) return null;
  return html`<section class="triage-card" aria-label="Triage">
    <div class="triage-hero">
      <svg viewBox="0 0 168 168" role="img" aria-label=${plural(count, 'new ticket') + ' to triage'}>
        <${QueueRing} n=${count} results=${[]} box=${168} r=${74} gap=${10} />
      </svg>
      <div class="triage-hero-num" aria-hidden="true"><b>${count}</b><span>to triage</span></div>
    </div>
    <p class="triage-card-line">New tickets, one at a time</p>
    <a class="btn primary triage-start" href="#/triage">Start triage</a>
  </section>`;
}

// Bench's status glyph beside its own word: the word is what is read out, so the glyph is not read a second time.
const Glyph = ({ status, size }) => html`<span class="td-glyph" aria-hidden="true"><${StatusGlyph} status=${status} size=${size} /></span>`;

const Minus = () => html`<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M4 10h12" /></svg>`;
const Plus = () => html`<svg width="20" height="20" viewBox="0 0 20 20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" aria-hidden="true"><path d="M10 4v12M4 10h12" /></svg>`;

function Head({ sub, onClose, children }) {
  return html`<header class="triage-head">
    <button class="td-round" aria-label="Close triage" onClick=${onClose}><${Icon} name="x" size=${20} /></button>
    <div class="triage-title" hidden=${!!children}>
      <h1>Triage</h1>
      <p dir="auto">${sub}</p>
    </div>
    <div class="td-pill-slot" role="status">${children}</div>
  </header>`;
}

export function TriagePage() {
  const st = useStore();
  const ws = st.session.workspace;
  const [queue, setQueue] = useState(null); // the New tickets, as they were when triage opened
  const [total, setTotal] = useState(0);
  const [error, setError] = useState(null);
  const [results, setResults] = useState([]); // one per ticket gone through: { o, prio, was, next }
  const [pick, setPick] = useState('priority'); // which of the two the ring moves
  const [val, setVal] = useState({ prio: 1, stage: 0, knob: 0 });
  const [busy, setBusy] = useState(false);
  const [pill, setPill] = useState(null);
  const [texts, setTexts] = useState({}); // ticket number → the start of its description
  const pillTimer = useRef(0);
  const drag = useRef(null);
  const root = useRef();
  const dial = useRef();
  const doneBtn = useRef();

  const showPill = (text) => {
    clearTimeout(pillTimer.current);
    setPill(text);
    if (text) pillTimer.current = setTimeout(() => setPill(null), UNDO_MS);
  };
  useEffect(() => () => clearTimeout(pillTimer.current), []);

  const load = () => {
    let alive = true;
    setQueue(null); setError(null); setResults([]); showPill(null);
    get('/tickets?q=' + encodeURIComponent('status:new')).then((r) => {
      if (!alive) return;
      setTotal(r.total || r.tickets.length);
      setVal({ ...openOn(r.tickets[0]), knob: 0 });
      setQueue(r.tickets);
    }, (e) => alive && setError(e));
    return () => { alive = false; };
  };
  useEffect(load, [ws?.id]);
  useEffect(() => { document.title = 'Triage · Bench'; }, []);

  const n = queue ? queue.length : 0;
  const idx = results.length;
  const cur = queue && queue[idx];
  const finished = !!queue && n > 0 && idx >= n;

  // The list has no descriptions, so the ticket on screen is fetched for its text.
  useEffect(() => {
    if (!cur || texts[cur.number] !== undefined) return undefined;
    let alive = true;
    const keep = (text) => alive && setTexts((t) => ({ ...t, [cur.number]: text }));
    get('/tickets/' + cur.number).then((r) => keep(excerpt(r.ticket?.body)), () => keep(''));
    return () => { alive = false; };
  }, [cur?.number]);

  // Keys go to the dial as soon as a ticket comes up, and to the way out when the last one is done.
  useEffect(() => {
    if (cur) dial.current?.focus({ preventScroll: true });
    else if (finished) doneBtn.current?.focus({ preventScroll: true });
  }, [cur?.number, finished]);

  // Escape leaves. Tab stays inside, since this covers the whole screen.
  useEffect(() => {
    const onKey = (e) => {
      if (document.querySelector('.modal-back, .sheet-back, .drawer-back')) return;
      if (e.key === 'Escape') { e.preventDefault(); backToList(); return; }
      if (e.key !== 'Tab' || !root.current) return;
      const stops = [...root.current.querySelectorAll('button:not([disabled]), a[href], [tabindex="0"]')].filter((el) => el.offsetParent !== null || el === document.activeElement);
      if (!stops.length) return;
      const first = stops[0];
      const last = stops[stops.length - 1];
      if (!root.current.contains(document.activeElement)) { e.preventDefault(); first.focus(); }
      else if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  const stageOn = pick === 'stage';
  const turn = (steps) => setVal((v) => {
    const k = stageOn ? 'stage' : 'prio';
    const b = bump(v[k], steps);
    return b.moved ? { ...v, [k]: b.value, knob: v.knob + b.moved } : v;
  });
  const choose = (id) => {
    if (id === pick) return;
    setPick(id);
    setVal((v) => ({ ...v, knob: 0 }));
  };

  // A finger on the rings turns them: 15 degrees a step, wherever it lands.
  const down = (e) => {
    if (busy) return;
    const r = e.currentTarget.getBoundingClientRect();
    const cx = r.left + r.width / 2;
    const cy = r.top + r.height / 2;
    if (!inTurnZone(e.clientX - cx, e.clientY - cy, r.width)) return;
    drag.current = { cx, cy, carry: 0, last: angleAt(cx, cy, e.clientX, e.clientY) };
    try { e.currentTarget.setPointerCapture(e.pointerId); } catch { /* an older browser: the drag still works inside the dial */ }
  };
  const move = (e) => {
    const d = drag.current;
    if (!d) return;
    const a = angleAt(d.cx, d.cy, e.clientX, e.clientY);
    const s = dragSteps(d.carry, d.last, a);
    d.last = a;
    d.carry = s.carry;
    if (s.steps) turn(s.steps);
  };
  const up = () => { drag.current = null; };
  const key = (e) => {
    const steps = keySteps(e.key);
    if (!steps || busy) return;
    e.preventDefault();
    turn(steps);
  };

  // Saves this ticket (a skip saves nothing) and brings up the next one.
  const finish = async (o) => {
    if (busy || !cur) return;
    const result = { o, prio: val.prio, was: cur.priority };
    const fields = fieldsFor(result);
    if (fields) {
      setBusy(true);
      try {
        const r = await patch('/tickets/' + cur.number, fields);
        if (r.next) result.next = r.next.number;
      } catch (e) {
        toast(e.message, 'error');
        setBusy(false);
        return;
      }
      setBusy(false);
      refreshViews().catch(() => {});
    }
    const all = [...results, result];
    const next = queue[all.length];
    setResults(all);
    if (next) setVal({ ...openOn(next), knob: 0 });
    showPill(next ? outcomeLine(cur.number, result) : null);
  };

  // Puts the last ticket back as New, with the priority it came in with, and shows it again.
  const undo = async () => {
    if (busy || !results.length) return;
    const last = results[results.length - 1];
    const t = queue[results.length - 1];
    if (handled(last)) {
      setBusy(true);
      try {
        await patch('/tickets/' + t.number, { status: 'new', priority: last.was });
      } catch (e) {
        toast(e.message, 'error');
        setBusy(false);
        return;
      }
      setBusy(false);
      refreshViews().catch(() => {});
      if (last.next) toast(`#${t.number} is New again. Its next round, #${last.next}, was already made and stays.`);
    }
    const stage = STAGES.indexOf(last.o);
    setResults(results.slice(0, -1));
    setVal({ prio: last.prio, stage: stage < 0 ? 0 : stage, knob: 0 });
    showPill(null);
  };

  const wsLine = ws?.name || 'Bench';
  const shell = (body) => html`<div class="triage" ref=${root} role="dialog" aria-modal="true" aria-label="Triage"><div class="triage-col">${body}</div></div>`;

  if (error) return shell(html`<${Head} sub=${wsLine} onClose=${backToList} /><div class="td-note"><${ErrorNote} error=${error} retry=${load} /></div>`);
  if (!queue) return shell(html`<${Head} sub=${wsLine} onClose=${backToList} /><div class="td-note"><${Loading} label="Finding the New tickets…" /></div>`);

  if (!n) {
    return shell(html`<${Head} sub=${wsLine} onClose=${backToList} />
      <section class="td-done-card">
        <div class="td-done-ring">
          <svg viewBox="0 0 168 168" role="img" aria-label="No new tickets to triage"><circle class="td-part rest" cx="84" cy="84" r="74" fill="none" stroke-width="14" /></svg>
          <div class="td-done-mid none" aria-hidden="true"><b>0</b><span>to triage</span></div>
        </div>
        <div class="td-done-text">
          <h2>Nothing to triage</h2>
          <p>There are no New tickets in this workspace right now.</p>
        </div>
      </section>
      <div class="td-spacer"></div>
      <button class="td-commit" ref=${doneBtn} onClick=${backToList}>Back to tickets</button>`);
  }

  if (finished) {
    const t = tally(results);
    return shell(html`<${Head} sub=${wsLine} onClose=${backToList} />
      <section class="td-done-card">
        <div class="td-done-ring">
          <svg viewBox="0 0 168 168" role="img" aria-label=${`${t.triaged} of ${plural(n, 'ticket')} triaged`}>
            <${QueueRing} n=${n} results=${results} box=${168} r=${74} gap=${10} final />
          </svg>
          <div class=${'td-done-mid' + (t.skipped ? ' some' : '')} aria-hidden="true">
            ${t.skipped ? html`<b>${t.triaged}</b><span>of ${n}</span>` : html`<${Icon} name="check" size=${44} />`}
          </div>
        </div>
        <div class="td-done-text">
          <h2>${doneTitle(n, results)}</h2>
          <p>${summaryLine(results)}</p>
        </div>
      </section>
      <ul class="td-done-list">
        ${queue.map((x, i) => {
          const r = results[i];
          const o = handled(r) ? r.o : 'new';
          return html`<li key=${x.id}>
            <${Glyph} status=${o} size=${18} />
            <span class="td-done-row">
              <span class=${'td-done-title' + (o === 'wontdo' ? ' wont' : '')} dir="auto">${x.title}</span>
              <span class="td-done-sub">#${x.number} · ${outcomeLabel(r)}</span>
            </span>
            ${handled(r) && o !== 'wontdo' ? html`<${Priority} priority=${LEVELS[r.prio]} />` : null}
          </li>`;
        })}
      </ul>
      <div class="td-spacer"></div>
      <button class="td-commit" ref=${doneBtn} onClick=${backToList}>Back to tickets</button>
      <button class="td-quiet solo" onClick=${undo} disabled=${busy}>Undo the last one</button>`);
  }

  const k = knobAt(val.knob);
  const word = stageOn ? stageLabel(val.stage) : levelLabel(val.prio);
  const small = (id, label, text, level) => html`<button class=${`td-small ${id}${pick === id ? ' on' : ''}`} aria-pressed=${pick === id}
    aria-label=${`${label}: ${text}${pick === id ? ', the ring moves this' : ', tap to move this with the ring'}`} onClick=${() => choose(id)}>
    <svg viewBox="0 0 88 88" aria-hidden="true">
      ${levelParts(level).map((p) => html`<circle class=${'td-lvl' + (p.on ? ' on' : '')} cx="44" cy="44" r="38" fill="none" stroke-width="5"
        stroke-dasharray=${p.len.toFixed(2) + ' 2000'} transform=${`rotate(${p.rotate.toFixed(2)} 44 44)`} />`)}
    </svg>
    <span class="td-small-text"><b>${text}</b><span>${label}</span></span>
  </button>`;
  const sub = total > n ? `${wsLine} · the first ${n} of ${total} New tickets` : `${wsLine} · opens on each ticket’s own priority`;
  const text = texts[cur.number];

  return shell(html`
    <${Head} sub=${sub} onClose=${backToList}>
      ${pill && html`<div class="td-pill"><span>${pill}</span><button onClick=${undo} disabled=${busy}>Undo</button></div>`}
    <//>
    <article class="td-ticket" aria-label=${`Ticket ${idx + 1} of ${n}`}>
      <div class="td-ticket-meta">
        <span class="td-new"><${Glyph} status="new" size=${14} />New</span>
        <span class="td-kind">${kindOf(cur.kind).label}</span>
        <span class="td-num">#${cur.number}</span>
        <span class="td-age">${ago(cur.created_at)}</span>
      </div>
      <h2 class="td-ticket-title" dir="auto">${cur.title}</h2>
      <p class=${'td-ticket-desc' + (text === '' ? ' none' : '')} dir="auto">${text === '' ? 'No description' : text}</p>
    </article>
    <div class="tdial-wrap">
      <div class="tdial" ref=${dial} role="slider" tabindex="0" aria-label=${stageOn ? 'Where the ticket goes' : 'Priority'}
        aria-valuemin="1" aria-valuemax="4" aria-valuenow=${(stageOn ? val.stage : val.prio) + 1}
        aria-valuetext=${stageOn ? stageLabel(val.stage) : levelLabel(val.prio) + ' priority'}
        onKeyDown=${key} onPointerDown=${down} onPointerMove=${move} onPointerUp=${up} onPointerCancel=${up}>
        <svg viewBox="0 0 340 340" aria-hidden="true">
          <${QueueRing} n=${n} results=${results} box=${340} r=${156} gap=${8} />
          <circle class="td-ticks" cx="170" cy="170" r="134" fill="none" stroke-width="8" stroke-dasharray="2 33.08" transform="rotate(-90.4 170 170)" />
          <circle class="td-knob" cx=${k.x.toFixed(1)} cy=${k.y.toFixed(1)} r="12" stroke-width="3" />
        </svg>
        <div class="td-main">
          <span class="td-main-label">${stageOn ? 'Goes to' : 'Priority'}</span>
          <span class=${'td-main-word' + (stageOn ? ' with-glyph' : '')}>${stageOn && html`<${Glyph} status=${STAGES[val.stage]} size=${30} />`}<span>${word}</span></span>
          <span class="td-bar"></span>
        </div>
        <div class="td-caption">Ticket ${idx + 1} of ${n}</div>
      </div>
      ${small('priority', 'Priority', levelLabel(val.prio), val.prio)}
      ${small('stage', 'Goes to', stageLabel(val.stage), val.stage)}
    </div>
    <div class="td-step">
      <button class="td-round big" aria-label="Less" onClick=${() => turn(-1)} disabled=${busy}><${Minus} /></button>
      <div class="td-step-text" aria-live="polite">
        <b>${stageOn ? 'One stage a step' : 'One level a step'}</b>
        <span>Drag round the ring to change it</span>
      </div>
      <button class="td-round big" aria-label="More" onClick=${() => turn(1)} disabled=${busy}><${Plus} /></button>
    </div>
    <button class="td-commit" onClick=${() => finish(STAGES[val.stage])} disabled=${busy}>${commitLabel(val.stage, val.prio)}</button>
    <div class="td-quiet-row">
      <button class="td-quiet" onClick=${() => finish('wontdo')} disabled=${busy}><${Glyph} status="wontdo" size=${16} />Won’t do</button>
      <button class="td-quiet" onClick=${() => finish('skip')} disabled=${busy}>Skip for now</button>
    </div>`);
}
