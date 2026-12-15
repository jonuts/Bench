// My work: every open ticket assigned to you, in every workspace, by when
// it's due. The one list to start the day with.

import { html, useEffect } from 'preact';
import { get } from '../api.js';
import { dueInfo, plural, shortDate } from '../format.js';
import { pref, setPref, ticketHref, useRoute, useStore, workspace } from '../store.js';
import { Dial, Empty, ErrorNote, ForYouSwitch, Icon, KindIcon, Loading, Priority, repeatLabel, useAsync } from '../ui.js';

const pad = (n) => String(n).padStart(2, '0');
const iso = (d) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;

function bucket(due) {
  if (!due) return 'later-undated';
  const today = iso(new Date());
  const week = new Date();
  week.setDate(week.getDate() + 7);
  if (due < today) return 'overdue';
  if (due === today) return 'today';
  if (due <= iso(week)) return 'week';
  return 'later';
}
const BUCKETS = [
  ['overdue', 'Overdue'],
  ['today', 'Today'],
  ['week', 'Next 7 days'],
  ['later', 'Later'],
  ['later-undated', 'No due date'],
];

// Shown to new workspaces until dismissed.
function GettingStarted({ onClose }) {
  const ws = workspace();
  const steps = [
    ['#/new', 'plus', 'Create your first ticket', 'or press C anywhere'],
    ['#/settings', 'user', 'Invite your team', 'Settings → People'],
    ['#/settings?s=feedback', 'message-square', 'Put the feedback button on your site', 'feedback lands here as tickets'],
    ['#/connect-claude', 'plug', 'Connect Claude', 'ask Claude about your tickets'],
  ];
  return html`<section class="getting-started">
    <div class="row"><h2>Welcome to ${ws?.name || 'Bench'}</h2><span class="grow"></span>
      <button class="icon-btn" aria-label="Hide" onClick=${onClose}><${Icon} name="x" size=${16} /></button></div>
    <p class="muted small">A few things worth doing first:</p>
    <ol>${steps.map(([href, icon, label, hint]) => html`<li key=${href}><a href=${href}><${Icon} name=${icon} size=${16} /><strong>${label}</strong><span class="muted small">${hint}</span></a></li>`)}</ol>
  </section>`;
}

export function MyWorkPage() {
  const st = useStore();
  const route = useRoute();
  const wsId = st.session.workspace?.id;
  const hidden = (pref('welcomeHidden') || []).includes(wsId);
  const showWelcome = !hidden && (route.query.get('welcome') === '1');
  const { data, error, loading, reload } = useAsync(() => get('/mywork'), [st.tick]);
  useEffect(() => { document.title = 'My work · Bench'; }, []);
  if (error) return html`<div class="page"><${ErrorNote} error=${error} retry=${reload} /></div>`;
  if (loading && !data) return html`<div class="page"><${Loading} /></div>`;
  const names = new Map(data.workspaces.map((w) => [w.id, w.name]));
  const many = data.workspaces.length > 1;
  const groups = BUCKETS.map(([id, label]) => ({ id, label, items: data.tickets.filter((t) => bucket(t.due_date) === id) })).filter((g) => g.items.length);
  return html`<div class="page mywork-page">
    <${ForYouSwitch} at="me" />
    <header class="page-head"><div class="lede"><h1>My work</h1>
      <p class="lede-sub">${plural(data.tickets.length, 'open ticket')} assigned to you${many ? `, in ${plural(new Set(data.tickets.map((t) => t.workspace_id)).size, 'workspace')}` : ''}</p></div></header>
    ${showWelcome && html`<${GettingStarted} onClose=${() => { setPref('welcomeHidden', [...(pref('welcomeHidden') || []), wsId]); history.replaceState(history.state, '', '#/me'); dispatchEvent(new HashChangeEvent('hashchange')); }} />`}
    <p class="page-lead">Everything assigned to you that isn’t done, from every workspace, soonest first.</p>
    ${!data.tickets.length && !showWelcome && html`<${Empty} title="Nothing assigned to you" icon="briefcase"><p>Take a ticket with “Take it” or press <kbd>A</kbd> on a ticket.</p><//>`}
    ${groups.map((g) => html`<section key=${g.id} class=${'mywork-group ' + g.id}>
      <h2 class="day-label">${g.id === 'overdue' && html`<span class="unread-dot" aria-hidden="true"></span>`}${g.label} <span class="count">${g.items.length}</span></h2>
      <div class="list feed">
        ${g.items.map((t) => {
          const due = dueInfo(t.due_date, t.status);
          return html`<a class="trow" key=${t.id} href=${ticketHref(t.number, t.workspace_id)}>
            <span class="trow-status"><${Dial} status=${t.status} /></span>
            <span class="trow-num">${t.number}</span>
            <span class="trow-title"><${KindIcon} kind=${t.kind} /><span dir="auto">${t.title}</span></span>
            <span class="trow-meta">
              ${t.blocked_by_open ? html`<span class="chip blocked"><${Icon} name="ban" size=${12} />Blocked</span>` : null}
              ${t.repeat ? html`<span class="chip" title=${repeatLabel(t.repeat)}><${Icon} name="repeat" size=${12} /></span>` : null}
              <${Priority} priority=${t.priority} />
              ${due && html`<span class=${'due' + (due.overdue ? ' overdue' : '')}>${due.today ? 'Today' : shortDate(t.due_date)}</span>`}
              ${many ? html`<span class=${'ws-chip' + (t.workspace_id === workspace()?.id ? ' here' : '')} dir="auto">${names.get(t.workspace_id)}</span>` : null}
            </span>
          </a>`;
        })}
      </div>
    </section>`)}
  </div>`;
}
