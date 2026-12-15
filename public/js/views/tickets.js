// Ticket list and board, with Lighthouse-style search and saved views.

import { html, useEffect, useRef, useState } from 'preact';
import { del, get, patch, post } from '../api.js';
import {
  BOARD_STATUSES, PRIORITIES, STATUSES, benchHeadline, dueInfo, isClosed, parseQuickAdd, plural, statusLabel, stripStatus,
} from '../format.js';
import {
  activeMembers, go, me, pref, refreshMilestones, refreshViews, setPref, ticketsUrl, useStore, workspace,
} from '../store.js';
import {
  Avatar, Dial, Empty, ErrorNote, Icon, KindIcon, Loading, MemberOptions, MilestoneOptions, Priority, Time, repeatLabel, toast, useAsync,
} from '../ui.js';
import { CalendarView } from './calendar.js';
import { TriageCard } from './triage.js';
import { suggest, apply as applySuggestion } from '../suggest.js';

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
  ['is:blocked', 'Waiting on another open ticket'],
  ['parent:12', 'Subtasks of #12 (parent:none for top level)'],
  ['repeat:yes', 'Recurring tickets'],
  ['has:github', 'Also: subtasks, files, links'],
  ['due:2026-12', 'Due in a month, or a range 2026-12-01..2026-12-31'],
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

function Chips({ t }) {
  return html`
    ${t.blocked_by_open ? html`<span class="chip blocked" title="Waiting on another open ticket"><${Icon} name="ban" size=${12} />Blocked</span>` : null}
    ${t.parent_number ? html`<span class="chip sub" title=${`Subtask of #${t.parent_number}`}><${Icon} name="corner-down-right" size=${12} />#${t.parent_number}</span>` : null}
    ${t.sub_total ? html`<span class="chip" title=${`${t.sub_done} of ${t.sub_total} subtasks closed`}><${Icon} name="list-checks" size=${12} />${t.sub_done}/${t.sub_total}</span>` : null}
    ${t.repeat ? html`<span class="chip" title=${repeatLabel(t.repeat)}><${Icon} name="repeat" size=${12} /></span>` : null}`;
}

function TicketRow({ t, selected, onSelect, cursor, selecting }) {
  const due = dueInfo(t.due_date, t.status);
  const tags = t.tags ? t.tags.split(' ') : [];
  return html`<a class=${'trow' + (t.unread ? ' unread' : '') + (isClosed(t.status) ? ' closed' : '') + (selected ? ' selected' : '') + (cursor ? ' cursor' : '') + (selecting ? ' selecting' : '')}
    href=${'#/t/' + t.number} data-number=${t.number}>
    <span class="trow-status">
      <span class="trow-check" role="checkbox" aria-checked=${selected} aria-label=${`Select #${t.number}`} tabindex="-1"
        onClick=${(e) => { e.preventDefault(); e.stopPropagation(); onSelect(t.number, e.shiftKey); }}>
        ${selected ? html`<${Icon} name="check" size=${12} />` : null}</span>
      <${Dial} status=${t.status} /></span>
    <span class="trow-num">${t.number}</span>
    <span class="trow-title">${t.unread ? html`<span class="unread-dot" title="Changed since you last looked"></span>` : null}<${KindIcon} kind=${t.kind} /><span dir="auto">${t.title}</span></span>
    <span class="trow-meta">
      <${Chips} t=${t} />
      <${Priority} priority=${t.priority} />
      ${tags.slice(0, 3).map((tag) => html`<span class="tag" key=${tag} dir="auto">${tag}</span>`)}
      ${due && html`<span class=${'due' + (due.overdue ? ' overdue' : '') + (due.today ? ' today' : '')}>${due.overdue ? 'Overdue, ' + due.label.toLowerCase() : due.label}</span>`}
      ${t.file_count ? html`<span class="meta-count" title=${plural(t.file_count, 'file')}><${Icon} name="paperclip" size=${13} />${t.file_count}</span>` : null}
      ${t.comment_count ? html`<span class="meta-count" title=${plural(t.comment_count, 'comment')}><${Icon} name="message-square" size=${13} />${t.comment_count}</span>` : null}
    </span>
    <span class="trow-who"><${Avatar} id=${t.assignee_id} size=${22} showEmpty=${false} /></span>
    <span class="trow-time"><${Time} iso=${t.updated_at} /></span>
  </a>`;
}

// The bar that appears when tickets are selected.
function BulkBar({ numbers, tickets = [], onDone, onClear }) {
  const st = useStore();
  const [busy, setBusy] = useState(false);
  const others = (st.session.workspaces || []).filter((w) => w.id !== workspace()?.id);
  const apply = async (body, msg) => {
    setBusy(true);
    try {
      const r = await post('/tickets/bulk', { numbers, ...body });
      toast(msg(r.count) + (r.next ? `. ${plural(r.next, 'repeating ticket')} rolled over.` : ''));
      refreshViews();
      onDone();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const set = (field, label) => (e) => {
    const v = e.target.value;
    e.target.value = '__';
    if (v === '__') return;
    const value = ['assignee_id', 'milestone_id'].includes(field) ? (v ? Number(v) : null) : v;
    apply({ set: { [field]: value } }, (n) => `${label} changed on ${plural(n, 'ticket')}`);
  };
  const tags = (mode) => {
    const v = prompt(mode === 'add' ? 'Add tags (space separated)' : 'Remove tags (space separated)', '');
    if (!v || !v.trim()) return;
    apply({ [mode === 'add' ? 'add_tags' : 'remove_tags']: v }, (n) => `Tags updated on ${plural(n, 'ticket')}`);
  };
  return html`<div class="bulk-bar" role="toolbar" aria-label="Edit selected tickets">
    <strong>${plural(numbers.length, 'ticket')}</strong>
    <select disabled=${busy} onChange=${set('status', 'Status')} aria-label="Set status"><option value="__">Status…</option>
      ${STATUSES.map((x) => html`<option value=${x.id}>${x.label}</option>`)}</select>
    <select disabled=${busy} onChange=${set('assignee_id', 'Assignee')} aria-label="Set assignee"><option value="__">Assignee…</option><${MemberOptions} /></select>
    <select disabled=${busy} onChange=${set('priority', 'Priority')} aria-label="Set priority"><option value="__">Priority…</option>
      ${PRIORITIES.map((x) => html`<option value=${x.id}>${x.label}</option>`)}</select>
    <select disabled=${busy} onChange=${set('milestone_id', 'Milestone')} aria-label="Set milestone"><option value="__">Milestone…</option><${MilestoneOptions} /></select>
    <span class="menu-wrap"><button class="btn small" disabled=${busy} onClick=${() => tags('add')}><${Icon} name="tag" size=${14} /> Tag</button></span>
    <button class="btn small ghost" disabled=${busy} onClick=${() => tags('remove')}>Untag</button>
    ${others.length ? html`<select disabled=${busy} aria-label="Move to workspace" onChange=${(e) => {
      const v = Number(e.target.value);
      e.target.value = '';
      if (!v) return;
      const name = others.find((w) => w.id === v)?.name;
      if (confirm(`Move ${plural(numbers.length, 'ticket')} to ${name}? They get new numbers there; milestone, spec and links are dropped.`)) {
        apply({ move_to: v }, (n) => `Moved ${plural(n, 'ticket')} to ${name}`);
      }
    }}><option value="">Move to…</option>${others.map((w) => html`<option value=${w.id}>${w.name}</option>`)}</select>` : null}
    <button class="btn small ghost danger" disabled=${busy} onClick=${() => {
      const picked = tickets.filter((t) => numbers.includes(t.number));
      const sum = (k) => picked.reduce((n, t) => n + (t[k] || 0), 0);
      const lost = [sum('comment_count') && plural(sum('comment_count'), 'comment'), sum('file_count') && plural(sum('file_count'), 'screen or file')].filter(Boolean);
      const subs = sum('sub_total');
      if (confirm(`Delete ${plural(numbers.length, 'ticket')}${numbers.length === 1 ? ` (#${numbers[0]})` : ` (${numbers.slice(0, 8).map((n) => '#' + n).join(', ')}${numbers.length > 8 ? ', …' : ''})`}? ${lost.length ? `Their ${lost.join(' and ')} are deleted with them.` : 'They have no comments or files.'}${subs ? ' Subtasks that aren’t selected stay, as top-level tickets.' : ''} This can’t be undone.`)) apply({ delete: true }, (n) => `Deleted ${plural(n, 'ticket')}`);
    }}><${Icon} name="trash-2" size=${14} /> Delete</button>
    <span class="grow"></span>
    <button class="btn small ghost" onClick=${onClear}>Clear <kbd>Esc</kbd></button>
  </div>`;
}

function Card({ t, onDragStart, onDragEnd, dragging }) {
  const due = dueInfo(t.due_date, t.status);
  return html`<a class=${'card' + (dragging ? ' dragging' : '') + (t.unread ? ' unread' : '')} href=${'#/t/' + t.number}
    draggable="true" data-id=${t.number}
    onDragStart=${(e) => { e.dataTransfer.setData('text/x-bench-ticket', String(t.number)); e.dataTransfer.effectAllowed = 'move'; onDragStart(t.number); }}
    onDragEnd=${onDragEnd}>
    ${t.cover_id ? html`<span class="card-cover"><img src=${`/api/files/${t.cover_number}/thumb?ws=${workspace()?.id}`} alt="" loading="lazy" draggable="false" /></span>` : null}
    <span class="card-title" dir="auto">${t.title}</span>
    <span class="card-meta">
      <span class="card-num">${t.unread ? html`<span class="unread-dot" title="Changed since you last looked"></span>` : null}<${KindIcon} kind=${t.kind} size=${13} />#${t.number}</span>
      <${Priority} priority=${t.priority} />
      ${due && html`<span class=${'due' + (due.overdue ? ' overdue' : '') + (due.today ? ' today' : '')}>${due.today ? 'Today' : due.label.replace('Due ', '')}</span>`}
      <${Chips} t=${t} />
      ${t.comment_count ? html`<span class="meta-count"><${Icon} name="message-square" size=${12} />${t.comment_count}</span>` : null}
      <span class="grow"></span>
      <${Avatar} id=${t.assignee_id} size=${20} showEmpty=${false} />
    </span>
  </a>`;
}

const DONE_LIMIT = 15;
// The list's groups, in order: what's moving first, closed last.
const GROUPS = ['doing', 'review', 'todo', 'new', 'done', 'wontdo'];
export const groupLabel = (s) => (s === 'review' ? 'In review' : statusLabel(s));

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
      <section class=${'col' + (s === 'doing' ? ' lit' : '') + (over && over.s === s ? ' over' : '')} key=${s} aria-label=${groupLabel(s)}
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
          <${Dial} status=${s} /><span class="col-name">${groupLabel(s)}</span><span class="count">${items.length}</span>
          <span class="grow"></span>
          <button class="icon-btn" title=${`Add to ${groupLabel(s)}`} onClick=${() => setAdding(s)}><${Icon} name="plus" size=${15} /></button>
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
          ${hidden ? html`<a class="col-more" href=${'#' + ticketsUrl(`${stripStatus(q)} status:done`.trim(), { mode: 'list' })}>${hidden} more in the list</a>` : null}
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
  const [sg, setSg] = useState(null); // { start, end, options }
  const [sel, setSel] = useState(0);
  const [navigated, setNavigated] = useState(false);
  useEffect(() => setDraft(q), [q]);
  useEffect(() => { sessionStorage.setItem('bench:lastList', location.hash.slice(1)); });

  const fetchQ = mode === 'board' ? stripStatus(q) : q;
  const [showAll, setShowAll] = useState(false); // lift the 500-ticket cap for this search
  useEffect(() => setShowAll(false), [fetchQ]);
  const { data, error, loading, reload, setData } = useAsync(
    () => (mode === 'calendar' ? Promise.resolve([]) : get('/tickets?q=' + encodeURIComponent(fetchQ) + (showAll ? '&limit=3000' : '')).then((r) => Object.assign(r.tickets, { total: r.total }))),
    [fetchQ, st.tick, mode, showAll]);
  const suggestCtx = () => ({ members: activeMembers().map((m) => m.name), milestones: (st.milestones || []).map((m) => m.title) });
  const refreshSuggest = (text, caret) => {
    const r = suggest(text, caret, suggestCtx());
    setSg(r); setSel(0); setNavigated(false);
  };
  const accept = (option) => {
    const el = searchRef.current;
    if (!sg || !el) return;
    const r = applySuggestion(draft, sg, option);
    setDraft(r.text);
    requestAnimationFrame(() => {
      el.focus(); el.setSelectionRange(r.caret, r.caret);
      refreshSuggest(r.text, r.caret); // after "priority:" go straight on to its values
    });
  };
  const onSearchKey = (e) => {
    if (sg) {
      const n = sg.options.length;
      if (e.key === 'ArrowDown') { e.preventDefault(); setSel((sel + 1) % n); setNavigated(true); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setSel((sel - 1 + n) % n); setNavigated(true); return; }
      if (e.key === 'Tab' && !e.shiftKey) { e.preventDefault(); accept(sg.options[sel]); return; }
      if (e.key === 'Enter' && navigated) { e.preventDefault(); accept(sg.options[sel]); return; }
      if (e.key === 'Escape') { e.preventDefault(); setSg(null); return; }
    }
    if (e.key === 'Escape') { setDraft(q); e.target.blur(); }
  };
  const [selected, setSelected] = useState([]);
  const [selectMode, setSelectMode] = useState(false);
  const [cursor, setCursor] = useState(-1);
  const lastPick = useRef(null);
  useEffect(() => { setSelected([]); setSelectMode(false); setCursor(-1); }, [q, mode, st.session.workspace?.id]);
  // Grouped by status unless the search sorts explicitly. Rows are put in display order
  // here, so the keyboard cursor and shift-select index exactly what is shown.
  const grouped = !/(^|\s)sort:/i.test(q);
  const rows = grouped ? GROUPS.flatMap((s) => (data || []).filter((t) => t.status === s)) : data || [];
  const visible = mode === 'list' ? rows : [];
  const toggle = (num, range) => {
    setSelected((sel) => {
      if (range && lastPick.current !== null) {
        const nums = visible.map((t) => t.number);
        const [a, b] = [nums.indexOf(lastPick.current), nums.indexOf(num)].sort((x, y) => x - y);
        if (a >= 0 && b >= 0) return [...new Set([...sel, ...nums.slice(a, b + 1)])];
      }
      return sel.includes(num) ? sel.filter((n) => n !== num) : [...sel, num];
    });
    lastPick.current = num;
  };

  // j/k to move, x to select, Enter/o to open, Esc to clear. The handler reads
  // the latest state from a ref, so fast typing never acts on a stale list.
  const live = useRef({});
  live.current = { visible, cursor, selected, selectMode, mode };
  useEffect(() => {
    const onKey = (e) => {
      const { visible: list, cursor: cur, selected: sel, selectMode: sm, mode: m } = live.current;
      if (m !== 'list') return;
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target.closest('input, textarea, select, [contenteditable], .modal, .modal-back')) return;
      const n = list.length;
      if (!n && e.key !== 'Escape') return;
      const move = (d) => { const next = Math.max(0, Math.min(n - 1, cur + d)); live.current.cursor = next; setCursor(next); };
      if (e.key === 'j' || (e.key === 'ArrowDown' && cur >= 0)) { e.preventDefault(); move(cur < 0 ? 1 : 1); }
      else if (e.key === 'k' || (e.key === 'ArrowUp' && cur >= 0)) { e.preventDefault(); move(-1); }
      else if ((e.key === 'Enter' || e.key === 'o') && cur >= 0 && list[cur]) { e.preventDefault(); go('/t/' + list[cur].number); }
      else if ((e.key === 'x' || e.key === 'X') && cur >= 0 && list[cur]) {
        e.preventDefault();
        const num = list[cur].number;
        live.current.selected = sel.includes(num) && !e.shiftKey ? sel.filter((x) => x !== num) : [...sel, num];
        toggle(num, e.shiftKey);
      }
      else if (e.key === 'Escape' && (sel.length || cur >= 0 || sm)) { setSelected([]); setSelectMode(false); setCursor(-1); }
      else if (e.key === 'A' && e.shiftKey) { e.preventDefault(); setSelected(list.map((t) => t.number)); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);
  useEffect(() => {
    if (cursor < 0) return;
    document.querySelector('.trow.cursor')?.scrollIntoView({ block: 'nearest' });
  }, [cursor]);

  const view = st.views.find((v) => v.query.trim() === q.trim());
  const title = view ? view.name : q.trim() ? 'Search' : 'All tickets';
  useEffect(() => { document.title = `${title} · Bench`; }, [title]);

  // The mode always goes in the URL. Leaving "list" out made the page fall back to the
  // saved mode, so List did nothing when the URL had no mode already (BEN-44).
  const search = (value) => go(ticketsUrl(value.trim(), { mode }));
  const setMode = (m) => {
    setPref('mode', m);
    go(ticketsUrl(q, { mode: m }));
  };
  const saveView = async () => {
    const name = prompt('Name this view', '');
    if (!name || !name.trim()) return;
    try {
      await post('/views', { name: name.trim(), query: q });
      await refreshViews();
      toast(`Saved “${name.trim()}” as a view`);
    } catch (e) { toast(e.message, 'error'); }
  };
  const removeView = async () => {
    if (!confirm(`Remove the view “${view.name}”? Tickets aren’t affected.`)) return;
    await del(`/views/${view.number}`);
    await refreshViews();
    go(ticketsUrl('status:open'));
  };
  const renameView = async () => {
    const name = prompt('Rename view', view.name);
    if (!name || !name.trim()) return;
    await patch(`/views/${view.number}`, { name: name.trim() });
    refreshViews();
  };

  const tickets = data || [];
  // Counts only on the default search: under any other filter they would describe the results,
  // not the workspace. None in calendar mode either: it loads its own tickets, by month.
  const head = mode !== 'calendar' && data && q.trim() === 'status:open' ? benchHeadline(tickets) : { title: 'Tickets' };
  // Phones get a card that starts triage, on the two lists that show the New tickets.
  const triageCount = mode === 'list' && ['status:open', 'status:new'].includes(q.trim()) ? tickets.filter((t) => t.status === 'new').length : 0;
  const row = (t) => html`<${TicketRow} key=${t.id} t=${t} selected=${selected.includes(t.number)}
    selecting=${selectMode || selected.length > 0} cursor=${rows[cursor] === t} onSelect=${toggle} />`;
  return html`<div class=${'page tickets-page mode-' + mode}>
    <header class="page-head tickets-head">
      <div class="lede">
        <h1>${head.title}</h1>
        ${head.sub && html`<p class="lede-sub">${head.sub}</p>`}
      </div>
      <div class="head-tools">
        <form class="searchbar" role="search" onSubmit=${(e) => { e.preventDefault(); search(draft); }}>
          <label class="find-label" for="search">Find</label>
          <input id="search" ref=${searchRef} dir="auto" value=${draft} placeholder="Search, or filter like status:open tag:brands"
            aria-label="Find tickets" autocomplete="off" spellcheck="false" role="combobox" aria-expanded=${!!sg} aria-controls="search-suggest" aria-autocomplete="list"
            onInput=${(e) => { setDraft(e.target.value); refreshSuggest(e.target.value, e.target.selectionStart); }}
            onClick=${(e) => refreshSuggest(e.target.value, e.target.selectionStart)}
            onBlur=${() => setTimeout(() => setSg(null), 120)}
            onKeyDown=${onSearchKey} />
          ${sg && html`<ul class="suggest" id="search-suggest" role="listbox">
            ${sg.options.map((o, i) => html`<li role="option" aria-selected=${i === sel} class=${i === sel ? 'on' : ''}
              onMouseDown=${(e) => { e.preventDefault(); accept(o); }}>${o}</li>`)}
            <li class="suggest-hint" aria-hidden="true">Tab to complete · ↑↓ to choose</li>
          </ul>`}
          ${draft !== q && html`<button class="btn small" type="submit">Search</button>`}
          <button type="button" class=${'icon-btn' + (help ? ' on' : '')} title="Search filters" aria-expanded=${help} onClick=${() => setHelp(!help)}><${Icon} name="circle-help" size=${17} /></button>
          ${help && html`<${SearchHelp} onClose=${() => setHelp(false)} onPick=${(ex) => {
            const next = ex.startsWith('sort:') || ex.startsWith('#') ? ex : `${draft.trim()} ${ex}`.trim();
            setDraft(next);
            setHelp(false);
            search(next);
          }} />`}
        </form>
        <div class="seg" role="group" aria-label="Layout">
          <button class=${mode === 'list' ? 'on' : ''} aria-pressed=${mode === 'list'} onClick=${() => setMode('list')}><${Icon} name="list-todo" size=${15} /><span class="seg-label"> List</span></button>
          <button class=${mode === 'board' ? 'on' : ''} aria-pressed=${mode === 'board'} onClick=${() => setMode('board')}><${Icon} name="kanban" size=${15} /><span class="seg-label"> Board</span></button>
          <button class=${mode === 'calendar' ? 'on' : ''} aria-pressed=${mode === 'calendar'} onClick=${() => setMode('calendar')}><${Icon} name="calendar-days" size=${15} /><span class="seg-label"> Calendar</span></button>
        </div>
      </div>
    </header>
    ${st.views.length ? html`<nav class="view-chips" aria-label="Saved views">
      ${st.views.map((v) => html`<a key=${v.id} class=${'chip-btn' + (v === view ? ' on' : '')} href=${'#' + ticketsUrl(v.query)} aria-current=${v === view ? 'page' : undefined}>
        <span dir="auto">${v.name}</span>${v.count !== undefined && html`<span class="count">${v.count}</span>`}</a>`)}
      ${view && html`<span class="view-tools">
        <button class="link-btn" onClick=${renameView}>Rename</button>
        <button class="link-btn" onClick=${removeView}>Remove</button></span>`}
    </nav>` : null}
    ${triageCount ? html`<${TriageCard} count=${triageCount} />` : null}
    <div class="result-line">
      ${!loading && mode !== 'calendar' && html`<span class="muted small">${mode === 'board' ? plural(tickets.length, 'ticket') + ' on the board' : plural(tickets.length, 'ticket')}
        ${mode === 'board' && fetchQ !== q ? ' (the board shows every status)' : ''}
        ${mode === 'list' && tickets.length ? html` · <button class="link-btn" onClick=${() => { setSelectMode(!selectMode && !selected.length); setSelected([]); }}>${selectMode || selected.length ? 'Done selecting' : 'Select'}</button>
          ${selectMode || selected.length ? html` · <button class="link-btn" onClick=${() => setSelected(tickets.map((t) => t.number))}>All</button>` : null}` : null}</span>`}
      ${!loading && mode !== 'calendar' && tickets.total > tickets.length ? html`<span class="small cap-note" role="status">Showing the first ${tickets.length} of ${tickets.total}.${' '}
        <button class="link-btn" onClick=${() => setShowAll(true)}>Show all ${tickets.total}</button>, or narrow the search.</span>` : null}
      ${mode === 'calendar' && html`<span class="muted small">Tickets with due dates. Drag to reschedule.</span>`}
      ${!view && q.trim() && html`<button class="link-btn small" onClick=${saveView}><${Icon} name="bookmark" size=${13} /> Save as a view</button>`}
    </div>
    <${ErrorNote} error=${error} retry=${reload} />
    ${mode === 'calendar' ? html`<${CalendarView} q=${q} route=${route} />` : loading && !data ? html`<${Loading} />` : mode === 'board'
      ? html`<${Board} tickets=${tickets} setTickets=${(t) => setData(Object.assign(t, { total: tickets.total }))} reload=${reload} q=${q} />`
      : html`<div class="list">
          <${QuickAdd} onAdded=${() => reload()} />
          ${!rows.length ? html`
            <${Empty} title=${q.trim() && q.trim() !== 'status:open' ? 'No tickets match' : q.trim() ? 'No open tickets' : 'No tickets yet'}>
              <p>${q.trim() && q.trim() !== 'status:open'
                ? html`Try fewer filters, or <a href=${'#' + ticketsUrl('')}>show every ticket</a>.`
                : html`Add one above, or press C anywhere to open the full form. Feedback from your website, and tickets Claude makes, show up here too.${q.trim() ? html` Finished tickets are under <a href=${'#' + ticketsUrl('')}>every ticket</a>.` : ''}`}</p>
            <//>` : !grouped ? rows.map(row) : GROUPS.map((g) => {
            const items = rows.filter((t) => t.status === g);
            return items.length ? html`<section key=${g} class=${'tgroup' + (g === 'doing' ? ' lit' : '')} aria-label=${groupLabel(g)}>
              <h2 class="tgroup-head"><${Dial} status=${g} />${groupLabel(g)}<span class="count">${items.length}</span></h2>
              ${items.map(row)}
            </section>` : null;
          })}
        </div>`}
    ${selected.length && mode === 'list' ? html`<${BulkBar} numbers=${selected} tickets=${tickets} onClear=${() => { setSelected([]); setSelectMode(false); }}
      onDone=${() => { setSelected([]); setSelectMode(false); reload(); refreshMilestones(); }} />` : null}
  </div>`;
}
