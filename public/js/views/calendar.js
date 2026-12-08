// Calendar: tickets on their due dates, a month at a time. Drag a ticket to
// another day to reschedule it, or drag one in from "No due date".
// On phones it shows as an agenda list instead of a grid.

import { html, useEffect, useState } from 'preact';
import { get, patch } from '../api.js';
import { isClosed, plural, stripStatus } from '../format.js';
import { go, refreshViews, ticketsUrl, useStore } from '../store.js';
import { Avatar, Dial, ErrorNote, Icon, KindIcon, Loading, toast, useAsync } from '../ui.js';

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
const todayIso = () => iso(new Date());

// Israel's week starts on Sunday, and so does this calendar.
function gridDays(month) {
  const [y, m] = month.split('-').map(Number);
  const first = new Date(y, m - 1, 1);
  const start = new Date(first);
  start.setDate(1 - first.getDay());
  const last = new Date(y, m, 0);
  const end = new Date(last);
  end.setDate(last.getDate() + (6 - last.getDay()));
  const days = [];
  for (const d = new Date(start); d <= end; d.setDate(d.getDate() + 1)) days.push(iso(d));
  return days;
}

function shiftMonth(month, n) {
  const [y, m] = month.split('-').map(Number);
  const d = new Date(y, m - 1 + n, 1);
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
}

function Chip({ t, onDragStart }) {
  return html`<a class=${'cal-chip' + (isClosed(t.status) ? ' closed' : '') + (t.priority === 'urgent' || t.priority === 'high' ? ' hot' : '')}
    href=${'#/t/' + t.number} draggable="true" title=${`#${t.number} ${t.title}`}
    onDragStart=${(e) => { e.dataTransfer.setData('text/x-bench-ticket', String(t.number)); e.dataTransfer.effectAllowed = 'move'; onDragStart?.(t); }}>
    <${Dial} status=${t.status} size=${12} /><span class="cal-chip-title" dir="auto">${t.title}</span>
  </a>`;
}

export function CalendarView({ q, route }) {
  const st = useStore();
  const month = route.query.get('month') || todayIso().slice(0, 7);
  const days = gridDays(month);
  const range = `${days[0]}..${days[days.length - 1]}`;
  const base = q.trim();
  const { data, error, loading, reload, setData } = useAsync(async () => {
    const [dated, undated] = await Promise.all([
      get('/tickets?q=' + encodeURIComponent(`${base} due:${range} sort:due`)),
      get('/tickets?q=' + encodeURIComponent(`${stripStatus(base)} status:open due:none sort:priority`)),
    ]);
    return { dated: dated.tickets, undated: undated.tickets.slice(0, 60), undatedTotal: undated.tickets.length };
  }, [base, range, st.tick]);
  const [over, setOver] = useState(null);
  const [narrow, setNarrow] = useState(() => matchMedia('(max-width: 700px)').matches);
  useEffect(() => {
    const mq = matchMedia('(max-width: 700px)');
    const f = () => setNarrow(mq.matches);
    mq.addEventListener('change', f);
    return () => mq.removeEventListener('change', f);
  }, []);

  const nav = (m) => go(ticketsUrl(q, { mode: 'calendar', ...(m ? { month: m } : {}) }));
  const move = async (number, due) => {
    const all = [...data.dated, ...data.undated];
    const t = all.find((x) => x.number === number);
    if (!t || t.due_date === due) return;
    const before = data;
    const moved = { ...t, due_date: due };
    setData({
      ...data,
      dated: due ? [...data.dated.filter((x) => x.number !== number), moved] : data.dated.filter((x) => x.number !== number),
      undated: due ? data.undated.filter((x) => x.number !== number) : [moved, ...data.undated],
    });
    try {
      await patch(`/tickets/${number}`, { due_date: due });
      refreshViews();
    } catch (e) { toast(e.message, 'error'); setData(before); }
  };
  const dropProps = (due) => ({
    onDragOver: (e) => { if ([...e.dataTransfer.types].includes('text/x-bench-ticket')) { e.preventDefault(); setOver(due ?? 'none'); } },
    onDragLeave: (e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); },
    onDrop: (e) => { e.preventDefault(); setOver(null); move(Number(e.dataTransfer.getData('text/x-bench-ticket')), due); },
  });

  const label = new Date(month + '-15').toLocaleDateString(undefined, { month: 'long', year: 'numeric' });
  const byDay = {};
  for (const t of data?.dated || []) (byDay[t.due_date] ||= []).push(t);
  const milestones = st.milestones.filter((m) => m.due_date && !m.archived_at);
  const msByDay = {};
  for (const m of milestones) (msByDay[m.due_date] ||= []).push(m);
  const today = todayIso();

  const head = html`<div class="cal-head">
    <button class="icon-btn" onClick=${() => nav(shiftMonth(month, -1))} aria-label="Previous month"><${Icon} name="chevron-left" /></button>
    <h2>${label}</h2>
    <button class="icon-btn" onClick=${() => nav(shiftMonth(month, 1))} aria-label="Next month"><${Icon} name="chevron-right" /></button>
    ${month !== today.slice(0, 7) && html`<button class="btn small ghost" onClick=${() => nav(null)}>Today</button>`}
  </div>`;

  if (error) return html`${head}<${ErrorNote} error=${error} retry=${reload} />`;
  if (loading && !data) return html`${head}<${Loading} />`;

  if (narrow) {
    const inMonth = days.filter((d) => d.startsWith(month) && (byDay[d] || msByDay[d]));
    return html`${head}
      <div class="agenda">
        ${!inMonth.length && html`<p class="muted">Nothing due in ${label}.</p>`}
        ${inMonth.map((d) => html`<section key=${d} class=${'agenda-day' + (d === today ? ' today' : '') + (d < today ? ' past' : '')}>
          <h3>${new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short' })}</h3>
          ${(msByDay[d] || []).map((m) => html`<a class="cal-ms" dir="auto" href=${'#' + ticketsUrl(`milestone:${m.number}`)}><${Icon} name="flag" size=${12} /> ${m.title}</a>`)}
          ${(byDay[d] || []).map((t) => html`<a class="agenda-row" href=${'#/t/' + t.number} key=${t.number}>
            <${Dial} status=${t.status} /><span class="trow-num">${t.number}</span><${KindIcon} kind=${t.kind} />
            <span class="agenda-title" dir="auto">${t.title}</span><${Avatar} id=${t.assignee_id} size=${20} showEmpty=${false} /></a>`)}
        </section>`)}
      </div>`;
  }

  const weekdays = days.slice(0, 7).map((d) => new Date(d + 'T12:00').toLocaleDateString(undefined, { weekday: 'short' }));
  return html`<div class="cal-wrap">
    <div class="cal-main">
      ${head}
      <div class="cal-grid" role="grid" aria-label=${label}>
        ${weekdays.map((w) => html`<div class="cal-dow" role="columnheader">${w}</div>`)}
        ${days.map((d) => {
          const items = byDay[d] || [];
          const cls = 'cal-day' + (d.startsWith(month) ? '' : ' other') + (d === today ? ' today' : '') + (over === d ? ' over' : '')
            + (new Date(d + 'T12:00').getDay() === 6 ? ' sat' : '');
          return html`<div class=${cls} key=${d} role="gridcell" ...${dropProps(d)}>
            <span class="cal-date">${Number(d.slice(8))}</span>
            ${(msByDay[d] || []).map((m) => html`<a class="cal-ms" dir="auto" href=${'#' + ticketsUrl(`milestone:${m.number}`)} title="Milestone"><${Icon} name="flag" size=${11} /> ${m.title}</a>`)}
            ${items.slice(0, 4).map((t) => html`<${Chip} key=${t.number} t=${t} />`)}
            ${items.length > 4 && html`<a class="cal-more" href=${'#' + ticketsUrl(`${stripStatus(base)} due:${d}`)}>+${items.length - 4} more</a>`}
          </div>`;
        })}
      </div>
    </div>
    <aside class=${'cal-side' + (over === 'none' ? ' over' : '')} ...${dropProps(null)} aria-label="Open tickets without a due date">
      <h3>No due date <span class="count">${data.undatedTotal}</span></h3>
      <p class="muted small">Drag onto a day to schedule. Drop here to clear a date.</p>
      <div class="cal-side-list">
        ${data.undated.map((t) => html`<${Chip} key=${t.number} t=${t} />`)}
        ${data.undatedTotal > data.undated.length && html`<a class="cal-more" href=${'#' + ticketsUrl(`${stripStatus(base)} status:open due:none`)}>${plural(data.undatedTotal - data.undated.length, 'more')}</a>`}
      </div>
    </aside>
  </div>`;
}

