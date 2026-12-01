// Ticket list and board, with Lighthouse-style search and saved views.

import { html, useEffect, useRef, useState } from 'preact';
import { del, get, patch, post } from '../api.js';
import {
  BOARD_STATUSES, dueInfo, isClosed, parseQuickAdd, plural, statusLabel, stripStatus,
} from '../format.js';
import {
  activeMembers, go, me, pref, refreshViews, setPref, ticketsUrl, useStore,
} from '../store.js';
import {
  Avatar, Dial, Empty, ErrorNote, Icon, KindIcon, Loading, Priority, Time, toast, useAsync,
} from '../ui.js';

const EXAMPLES = [
  ['status:open', 'Everything not done'],
  ['assignee:me', 'Assigned to you'],
  ['kind:feedback', 'Feedback, bug, feature or task'],
  ['tag:brands', 'Tagged “brands”'],
  ['-tag:mobile', 'A minus sign excludes'],
  ['milestone:"Launch"', 'In a milestone (quotes for spaces)'],
  ['spec:none', 'Not linked to a spec'],
  ['priority:high,urgent', 'Commas mean “either”'],
  ['due:overdue', 'Also: soon, today, none'],
  ['unread:yes', 'Changed since you last looked'],
  ['page:/brands', 'Page URL contains'],
  ['by:me', 'Opened by you'],
  ['sort:priority', 'Also: updated, created, oldest, due, title'],
  ['#12', 'Ticket number'],
];

function SearchHelp({ onPick, onClose }) {
  return html`<div class="popover search-help" role="dialog" aria-label="Search tips">
    <div class="popover-head"><strong>Search filters</strong>
      <button class="icon-btn" onClick=${onClose} aria-label="Close"><${Icon} name="x" size=${14} /></button></div>
    <p class="muted small">Combine filters with words from the title or description.</p>
    <dl class="examples">
      ${EXAMPLES.map(([ex, d]) => html`<div><dt><button class="link-btn code" onClick=${() => onPick(ex)}>${ex}</button></dt><dd>${d}</dd></div>`)}
    </dl>
  </div>`;
}

function resolveAssignee(word) {
  if (!word) return undefined;
  if (word === 'me') return me().id;
  const m = activeMembers().find((x) => x.name.toLowerCase().startsWith(word) || x.email.startsWith(word));
  return m ? m.id : undefined;
}

export function quickFields(text, defaults = {}) {
  const p = parseQuickAdd(text);
  const body = { ...defaults, title: p.title };
  for (const k of ['kind', 'tags', 'priority', 'status', 'due_date']) if (p[k]) body[k] = p[k];
  const a = resolveAssignee(p.assignee);
  if (a) body.assignee_id = a;
  return body;
}

function QuickAdd({ status, onAdded, autoFocus, onCancel, compact }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const submit = async () => {
    const body = quickFields(text.trim(), { status: status || 'new', kind: 'task' });
    if (!body.title) return;
    setBusy(true);
    try {
      const r = await post('/tickets', body);
      setText('');
      onAdded?.(r.ticket);
      refreshViews();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`<div class=${'quick-add' + (compact ? ' compact' : '')}>
    <${Icon} name="plus" size=${16} />
    <input dir="auto" placeholder=${compact ? 'Title, then Enter' : 'Add a ticket and press Enter'} value=${text} disabled=${busy}
      autoFocus=${autoFocus} title="Tip: kind:bug tag:brands priority:high assignee:me work here too"
      onInput=${(e) => setText(e.target.value)}
      onKeyDown=${(e) => { if (e.key === 'Enter') submit(); if (e.key === 'Escape') onCancel?.(); }}
      onBlur=${() => { if (!text.trim()) onCancel?.(); }} />
  </div>`;
}

function TicketRow({ t }) {
  const due = dueInfo(t.due_date, t.status);
  const tags = t.tags ? t.tags.split(' ') : [];
  return html`<a class=${'trow' + (t.unread ? ' unread' : '') + (isClosed(t.status) ? ' closed' : '')} href=${'#/t/' + t.number}>
    <span class="trow-status">${t.unread ? html`<span class="unread-dot" title="Changed since you last looked"></span>` : null}<${Dial} status=${t.status} /></span>
    <span class="trow-num">${t.number}</span>
    <span class="trow-title"><${KindIcon} kind=${t.kind} /><span dir="auto">${t.title}</span></span>
    <span class="trow-meta">
      <${Priority} priority=${t.priority} />
      ${tags.slice(0, 3).map((tag) => html`<span class="tag" key=${tag}>${tag}</span>`)}
      ${due && html`<span class=${'due' + (due.overdue ? ' overdue' : '')}>${due.overdue ? 'Overdue, ' + due.label.toLowerCase() : due.label}</span>`}
      ${t.file_count ? html`<span class="meta-count" title=${plural(t.file_count, 'screen')}><${Icon} name="image" size=${13} />${t.file_count}</span>` : null}
      ${t.comment_count ? html`<span class="meta-count" title=${plural(t.comment_count, 'comment')}><${Icon} name="message-square" size=${13} />${t.comment_count}</span>` : null}
    </span>
    <span class="trow-who"><${Avatar} id=${t.assignee_id} size=${22} showEmpty=${false} /></span>
    <span class="trow-time"><${Time} iso=${t.updated_at} /></span>
  </a>`;
}

function Card({ t, onDragStart, onDragEnd, dragging }) {
  const due = dueInfo(t.due_date, t.status);
  return html`<a class=${'card' + (dragging ? ' dragging' : '') + (t.unread ? ' unread' : '')} href=${'#/t/' + t.number}
    draggable="true" data-id=${t.number}
    onDragStart=${(e) => { e.dataTransfer.setData('text/x-bench-ticket', String(t.number)); e.dataTransfer.effectAllowed = 'move'; onDragStart(t.number); }}
    onDragEnd=${onDragEnd}>
    ${t.cover_id ? html`<span class="card-cover"><img src=${`/api/files/${t.cover_id}/thumb`} alt="" loading="lazy" draggable="false" /></span>` : null}
    <span class="card-title" dir="auto">${t.title}</span>
    <span class="card-meta">
      <span class="card-num">${t.unread ? html`<span class="unread-dot"></span>` : null}<${KindIcon} kind=${t.kind} size=${13} />${t.number}</span>
      <${Priority} priority=${t.priority} />
      ${due && html`<span class=${'due' + (due.overdue ? ' overdue' : '')}>${due.label.replace('Due ', '')}</span>`}
      ${t.comment_count ? html`<span class="meta-count"><${Icon} name="message-square" size=${12} />${t.comment_count}</span>` : null}
      <span class="grow"></span>
      <${Avatar} id=${t.assignee_id} size=${20} showEmpty=${false} />
    </span>
  </a>`;
}

const DONE_LIMIT = 15;

function Board({ tickets, setTickets, reload, q }) {
  const [dragId, setDragId] = useState(null);
  const [over, setOver] = useState(null);
  const [adding, setAdding] = useState(null);

  const cols = BOARD_STATUSES.map((s) => {
    let items = tickets.filter((t) => t.status === s);
    if (s === 'done') items = items.sort((a, b) => (b.closed_at || b.updated_at).localeCompare(a.closed_at || a.updated_at));
    else items = items.sort((a, b) => a.position - b.position || b.id - a.id);
    return { s, items, hidden: s === 'done' ? Math.max(0, items.length - DONE_LIMIT) : 0 };
  });

  const indexFor = (colEl, y) => {
    const cards = [...colEl.querySelectorAll('.card')].filter((c) => Number(c.dataset.id) !== dragId);
    let i = 0;
    for (const c of cards) {
      const r = c.getBoundingClientRect();
      if (y > r.top + r.height / 2) i++;
    }
    return i;
  };

  const move = async (id, status, index) => {
    const col = tickets.filter((t) => t.status === status && t.number !== id).sort((a, b) => a.position - b.position);
    let position = 0;
    if (col.length) {
      if (index <= 0) position = col[0].position - 1;
      else if (index >= col.length) position = col[col.length - 1].position + 1;
      else position = (col[index - 1].position + col[index].position) / 2;
    }
    const before = tickets;
    setTickets(tickets.map((t) => (t.number === id ? { ...t, status, position, updated_at: new Date().toISOString() } : t)));
    try {
      await patch(`/tickets/${id}`, { status, position });
      refreshViews();
    } catch (e) {
      toast(e.message, 'error');
      setTickets(before);
    }
  };

  return html`<div class="board" role="list">
    ${cols.map(({ s, items, hidden }) => html`
      <section class=${'col' + (over && over.s === s ? ' over' : '')} key=${s} aria-label=${statusLabel(s)}
        onDragOver=${(e) => {
          if (!dragId) return;
          e.preventDefault();
          e.dataTransfer.dropEffect = 'move';
          const index = indexFor(e.currentTarget, e.clientY);
          if (!over || over.s !== s || over.index !== index) setOver({ s, index });
        }}
        onDragLeave=${(e) => { if (!e.currentTarget.contains(e.relatedTarget)) setOver(null); }}
        onDrop=${(e) => {
          e.preventDefault();
          const id = Number(e.dataTransfer.getData('text/x-bench-ticket')) || dragId;
          if (id) move(id, s, indexFor(e.currentTarget, e.clientY));
          setOver(null);
          setDragId(null);
        }}>
        <header class="col-head">
          <${Dial} status=${s} /><span class="col-name">${statusLabel(s)}</span><span class="count">${items.length}</span>
          <span class="grow"></span>
          <button class="icon-btn" title=${`Add to ${statusLabel(s)}`} onClick=${() => setAdding(s)}><${Icon} name="plus" size=${15} /></button>
        </header>
        <div class="col-body">
          ${adding === s && html`<${QuickAdd} compact status=${s} autoFocus onCancel=${() => setAdding(null)}
            onAdded=${() => { reload(); }} />`}
          ${items.slice(0, s === 'done' ? DONE_LIMIT : undefined).map((t, i) => html`
            ${over && over.s === s && over.index === i ? html`<div class="drop-line"></div>` : null}
            <${Card} key=${t.id} t=${t} dragging=${dragId === t.number}
              onDragStart=${setDragId} onDragEnd=${() => { setDragId(null); setOver(null); }} />`)}
          ${over && over.s === s && over.index >= Math.min(items.length, s === 'done' ? DONE_LIMIT : Infinity) ? html`<div class="drop-line"></div>` : null}
          ${!items.length && !adding ? html`<p class="col-empty">Nothing here</p>` : null}
          ${hidden ? html`<a class="col-more" href=${'#' + ticketsUrl(`${stripStatus(q)} status:done`.trim())}>${hidden} more in the list</a>` : null}
        </div>
      </section>`)}
  </div>`;
}

export function TicketsPage({ route }) {
  const st = useStore();
  const q = route.query.get('q') ?? 'status:open';
  const mode = route.query.get('mode') || pref('mode', 'list');
  const [draft, setDraft] = useState(q);
  const [help, setHelp] = useState(false);
  const searchRef = useRef();
  useEffect(() => setDraft(q), [q]);
  useEffect(() => { sessionStorage.setItem('bench:lastList', location.hash.slice(1)); });

  const fetchQ = mode === 'board' ? stripStatus(q) : q;
  const { data, error, loading, reload, setData } = useAsync(
    () => get('/tickets?q=' + encodeURIComponent(fetchQ)).then((r) => r.tickets), [fetchQ, st.tick]);

  const view = st.views.find((v) => v.query.trim() === q.trim());
  const title = view ? view.name : q.trim() ? 'Search' : 'All tickets';
  useEffect(() => { document.title = `${title} · Bench`; }, [title]);

  const search = (value) => go(ticketsUrl(value.trim(), mode === 'board' ? { mode } : {}));
  const setMode = (m) => {
    setPref('mode', m);
    go(ticketsUrl(q, m === 'board' ? { mode: m } : {}));
  };
  const saveView = async () => {
    const name = prompt('Name this view', '');
    if (!name || !name.trim()) return;
    try {
      await post('/views', { name: name.trim(), query: q });
      await refreshViews();
      toast(`Saved “${name.trim()}” to the sidebar`);
    } catch (e) { toast(e.message, 'error'); }
  };
  const removeView = async () => {
    if (!confirm(`Remove the view “${view.name}” from the sidebar? Tickets aren’t affected.`)) return;
    await del(`/views/${view.id}`);
    await refreshViews();
    go(ticketsUrl('status:open'));
  };
  const renameView = async () => {
    const name = prompt('Rename view', view.name);
    if (!name || !name.trim()) return;
    await patch(`/views/${view.id}`, { name: name.trim() });
    refreshViews();
  };

  const tickets = data || [];
  return html`<div class=${'page tickets-page mode-' + mode}>
    <header class="page-head">
      <h1>${title}</h1>
      ${view && html`<span class="view-tools">
        <button class="link-btn" onClick=${renameView}>Rename</button>
        <button class="link-btn" onClick=${removeView}>Remove</button></span>`}
      <span class="grow"></span>
      <div class="seg" role="group" aria-label="Layout">
        <button class=${mode === 'list' ? 'on' : ''} aria-pressed=${mode === 'list'} onClick=${() => setMode('list')}><${Icon} name="list-todo" size=${15} /> List</button>
        <button class=${mode === 'board' ? 'on' : ''} aria-pressed=${mode === 'board'} onClick=${() => setMode('board')}><${Icon} name="kanban" size=${15} /> Board</button>
      </div>
    </header>
    <form class="searchbar" role="search" onSubmit=${(e) => { e.preventDefault(); search(draft); }}>
      <${Icon} name="search" size=${16} />
      <input id="search" ref=${searchRef} dir="auto" value=${draft} placeholder="Search, or filter like status:open tag:brands"
        aria-label="Search tickets" autocomplete="off" spellcheck="false"
        onInput=${(e) => setDraft(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Escape') { setDraft(q); e.target.blur(); } }} />
      ${draft !== q && html`<button class="btn small" type="submit">Search</button>`}
      <button type="button" class=${'icon-btn' + (help ? ' on' : '')} title="Search filters" aria-expanded=${help} onClick=${() => setHelp(!help)}><${Icon} name="circle-help" size=${17} /></button>
      ${help && html`<${SearchHelp} onClose=${() => setHelp(false)} onPick=${(ex) => {
        const next = ex.startsWith('sort:') || ex.startsWith('#') ? ex : `${draft.trim()} ${ex}`.trim();
        setDraft(next);
        setHelp(false);
        search(next);
      }} />`}
    </form>
    <div class="result-line">
      ${!loading && html`<span class="muted small">${mode === 'board' ? plural(tickets.length, 'ticket') + ' on the board' : plural(tickets.length, 'ticket')}
        ${mode === 'board' && fetchQ !== q ? ' (the board shows every status)' : ''}</span>`}
      ${!view && q.trim() && html`<button class="link-btn small" onClick=${saveView}><${Icon} name="bookmark" size=${13} /> Save as a view</button>`}
    </div>
    <${ErrorNote} error=${error} retry=${reload} />
    ${loading && !data ? html`<${Loading} />` : mode === 'board'
      ? html`<${Board} tickets=${tickets} setTickets=${(t) => setData(t)} reload=${reload} q=${q} />`
      : html`<div class="list">
          <${QuickAdd} onAdded=${() => reload()} />
          ${tickets.length ? tickets.map((t) => html`<${TicketRow} key=${t.id} t=${t} />`) : html`
            <${Empty} title=${q.trim() ? 'No tickets match' : 'No tickets yet'}>
              <p>${q.trim()
                ? html`Try fewer filters, or <a href=${'#' + ticketsUrl('')}>show every ticket</a>.`
                : 'Add one above, or press C anywhere to open the full form.'}</p>
            <//>`}
        </div>`}
  </div>`;
}
