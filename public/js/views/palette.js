// Command menu (Ctrl/⌘ K): jump to any page, saved view, workspace or
// ticket by typing. Plus the keyboard shortcut sheet (?).

import { html, useEffect, useRef, useState } from 'preact';
import { get } from '../api.js';
import { getState, go, switchWorkspace, ticketsUrl } from '../store.js';
import { Dial, Icon, Modal } from '../ui.js';

function commands() {
  const st = getState();
  const ws = st.session?.workspace;
  const list = [
    { id: 'new', label: 'New ticket', icon: 'plus', keys: 'C', run: () => go('/new') },
    { id: 'mywork', label: 'My work', icon: 'briefcase', keys: 'G W', run: () => go('/me') },
    { id: 'inbox', label: 'Inbox', icon: 'inbox', keys: 'G I', run: () => go('/inbox') },
    { id: 'open', label: 'Open tickets', icon: 'list-todo', keys: 'G T', run: () => go(ticketsUrl('status:open')) },
    { id: 'board', label: 'Board', icon: 'kanban', keys: 'G B', run: () => go(ticketsUrl('status:open', { mode: 'board' })) },
    { id: 'calendar', label: 'Calendar', icon: 'calendar-days', keys: 'G C', run: () => go(ticketsUrl('status:open', { mode: 'calendar' })) },
    { id: 'specs', label: 'Specs', icon: 'file-text', keys: 'G S', run: () => go('/specs') },
    { id: 'demos', label: 'Demos', icon: 'app-window', keys: 'G D', run: () => go('/demos') },
    { id: 'screens', label: 'Screens', icon: 'image', run: () => go('/screens') },
    { id: 'milestones', label: 'Milestones', icon: 'flag', keys: 'G M', run: () => go('/milestones') },
    { id: 'activity', label: 'Activity', icon: 'activity', keys: 'G A', run: () => go('/activity') },
    { id: 'settings', label: 'Settings', icon: 'settings', run: () => go('/settings') },
    { id: 'templates', label: 'Edit ticket templates', icon: 'layout-template', run: () => go('/settings?s=templates') },
    { id: 'notifications', label: 'Notification settings', icon: 'bell', run: () => go('/settings?s=notifications') },
    { id: 'import', label: 'Import tickets', icon: 'folder-input', run: () => go('/settings?s=import') },
    { id: 'shortcuts', label: 'Keyboard shortcuts', icon: 'keyboard', keys: '?', run: () => dispatchEvent(new Event('bench:shortcuts')) },
  ];
  for (const v of st.views) list.push({ id: 'v' + v.id, label: v.name, hint: v.query, icon: 'bookmark', run: () => go(ticketsUrl(v.query)) });
  for (const m of st.milestones.filter((x) => !x.archived_at && !x.completed_at)) {
    list.push({ id: 'm' + m.id, label: m.title, hint: 'Milestone', icon: 'flag', run: () => go(ticketsUrl(`milestone:${m.number}`)) });
  }
  for (const s of st.specs.filter((x) => !x.archived_at)) list.push({ id: 's' + s.id, label: s.title, hint: 'Spec', icon: 'file-text', run: () => go(`/specs/${s.number}`) });
  for (const w of st.session?.workspaces || []) {
    if (w.id !== ws?.id) list.push({ id: 'w' + w.id, label: `Switch to ${w.name}`, icon: 'arrow-right-left', run: () => switchWorkspace(w.id) });
  }
  return list;
}

const score = (label, q) => {
  const l = label.toLowerCase();
  if (l.startsWith(q)) return 3;
  if (l.split(/\s+/).some((w) => w.startsWith(q))) return 2;
  return l.includes(q) ? 1 : 0;
};

export function CommandMenu({ onClose }) {
  const [q, setQ] = useState('');
  const [tickets, setTickets] = useState([]);
  const [index, setIndex] = useState(0);
  const listRef = useRef();
  const query = q.trim().toLowerCase();
  const cmds = commands()
    .map((c) => ({ ...c, s: query ? score(c.label, query) : 1 }))
    .filter((c) => c.s > 0)
    .sort((a, b) => b.s - a.s)
    .slice(0, query ? 8 : 16);
  useEffect(() => {
    if (!query) { setTickets([]); return undefined; }
    const timer = setTimeout(() => {
      const search = /^#?\d+$/.test(query) ? `#${query.replace('#', '')}` : q.trim();
      get('/tickets?q=' + encodeURIComponent(search)).then((r) => setTickets(r.tickets.slice(0, 8)), () => {});
    }, 140);
    return () => clearTimeout(timer);
  }, [query]);
  const items = [
    ...(/^#?\d+$/.test(query) ? [] : cmds),
    ...tickets.map((t) => ({ id: 't' + t.number, label: t.title, ticket: t, run: () => go('/t/' + t.number) })),
    ...(/^#?\d+$/.test(query) ? cmds : []),
  ];
  useEffect(() => setIndex(0), [q, tickets.length]);
  useEffect(() => { listRef.current?.querySelector('.on')?.scrollIntoView({ block: 'nearest' }); }, [index]);
  const run = (it) => { onClose(); it?.run(); };
  const keys = (e) => {
    if (e.key === 'ArrowDown') { e.preventDefault(); setIndex((i) => Math.min(items.length - 1, i + 1)); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setIndex((i) => Math.max(0, i - 1)); }
    else if (e.key === 'Enter') { e.preventDefault(); run(items[index]); }
  };
  return html`<div class="modal-back palette-back" onMouseDown=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="modal palette" role="dialog" aria-modal="true" aria-label="Command menu">
      <div class="palette-input"><${Icon} name="search" size=${17} />
        <input autoFocus placeholder="Type a command, a page, or search tickets…" value=${q} onInput=${(e) => setQ(e.target.value)}
          onKeyDown=${(e) => { if (e.key === 'Escape') onClose(); else keys(e); }} aria-label="Command" />
        <kbd>Esc</kbd></div>
      <ul class="palette-list" ref=${listRef} role="listbox">
        ${items.map((it, i) => html`<li key=${it.id} role="option" aria-selected=${i === index} class=${i === index ? 'on' : ''}
          onMouseMove=${() => setIndex(i)} onClick=${() => run(it)}>
          ${it.ticket ? html`<${Dial} status=${it.ticket.status} size=${15} /><span class="trow-num">${it.ticket.number}</span>` : html`<${Icon} name=${it.icon} size=${15} />`}
          <span class="palette-label" dir="auto">${it.label}</span>
          ${it.hint && html`<span class="muted small palette-hint">${it.hint}</span>`}
          ${it.keys && html`<span class="palette-keys">${it.keys.split(' ').map((k) => html`<kbd>${k}</kbd>`)}</span>`}
        </li>`)}
        ${!items.length && html`<li class="muted small empty-row">Nothing matches “${q}”.</li>`}
      </ul>
    </div>
  </div>`;
}

const SHEET = [
  ['Anywhere', [
    [['Ctrl/⌘', 'K'], 'Command menu: jump anywhere, find any ticket'],
    [['C'], 'New ticket'],
    [['/'], 'Search tickets'],
    [['?'], 'This list'],
    [['G', 'W'], 'My work'], [['G', 'I'], 'Inbox'], [['G', 'T'], 'Tickets'], [['G', 'B'], 'Board'], [['G', 'C'], 'Calendar'],
    [['G', 'S'], 'Specs'], [['G', 'D'], 'Demos'], [['G', 'M'], 'Milestones'], [['G', 'A'], 'Activity'],
  ]],
  ['Ticket list', [
    [['J'], 'Next ticket'], [['K'], 'Previous ticket'], [['Enter'], 'Open it'],
    [['X'], 'Select it (Shift+X or Shift+click for a range)'], [['Shift', 'A'], 'Select all'], [['Esc'], 'Clear selection'],
  ]],
  ['A ticket', [
    [['R'], 'Reply (comment box)'], [['E'], 'Edit the description'], [['A'], 'Assign to me'], [['D'], 'Mark done'], [['U'], 'Back to the list'],
    [['Ctrl/⌘', 'Enter'], 'Post a comment or save'], [['@'], 'Mention someone in a comment'],
  ]],
  ['Screens', [
    [['Ctrl/⌘', 'V'], 'Paste a screenshot onto a ticket, the new-ticket form, Screens or a spec'],
    [['P', 'A', 'B', 'H', 'D', 'T', 'V'], 'Markup tools: pin, arrow, box, highlight, draw, text, select'],
  ]],
];

export function ShortcutSheet({ onClose }) {
  return html`<${Modal} title="Keyboard shortcuts" onClose=${onClose} size="large">
    <div class="shortcut-sheet">
      ${SHEET.map(([title, rows]) => html`<section key=${title}><h3>${title}</h3>
        <dl class="keys">${rows.map(([keys, label]) => html`<div><dt>${keys.map((k, i) => html`${i ? ' ' : ''}<kbd>${k}</kbd>`)}</dt><dd>${label}</dd></div>`)}</dl>
      </section>`)}
    </div>
  <//>`;
}

export { SHEET };
