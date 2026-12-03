// Bench: app shell, sidebar, routing and global shortcuts.

import { html, render, useEffect, useState } from 'preact';
import { post, setUnauthorizedHandler } from './api.js';
import './errors.js';
import {
  getState, go, loadSession, pollPulse, refreshLists, setState, switchWorkspace, ticketsUrl, useRoute, useStore,
} from './store.js';
import { Avatar, ErrorNote, Icon, Loading, Logo, Modal, Toasts } from './ui.js';
import { ActivityPage } from './views/activity.js';
import { InvitePage, LoginPage, SetupPage, SignupPage } from './views/auth.js';
import { DemoPage, DemosPage } from './views/demos.js';
import { FeedbackModal } from './views/feedback.js';
import { InboxPage } from './views/inbox.js';
import { Boundary, CONTACT, LandingPage, NotFound, SiteFooter } from './views/landing.js';
import { MilestonesPage } from './views/milestones.js';
import { ConnectClaudePage } from './views/connect.js';
import { MyWorkPage } from './views/mywork.js';
import { CommandMenu, ShortcutSheet } from './views/palette.js';
import { ScreensPage } from './views/screens.js';
import { SettingsPage } from './views/settings.js';
import { SpecPage, SpecsPage } from './views/specs.js';
import { NewTicketPage, TicketPage } from './views/ticket.js';
import { TicketsPage } from './views/tickets.js';

function NavLink({ href, icon, label, active, count, badge }) {
  return html`<a class=${'nav-item' + (active ? ' on' : '')} href=${href} aria-current=${active ? 'page' : undefined}>
    ${icon && html`<${Icon} name=${icon} size=${16} />`}<span class="nav-label">${label}</span>
    ${badge ? html`<span class="badge" title="New since you last looked">${badge}</span>` : count !== undefined ? html`<span class="count">${count}</span>` : null}
  </a>`;
}

function NewWorkspace({ onClose }) {
  const [name, setName] = useState('');
  const [site, setSite] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const create = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const s = await post('/workspaces', { name, site_url: site });
      onClose();
      await switchWorkspace(s.workspace.id);
    } catch (err) { setError(err); setBusy(false); }
  };
  return html`<${Modal} title="New workspace" onClose=${onClose}>
    <form class="form" onSubmit=${create}>
      <p class="muted small">A separate set of tickets, specs, demos and screens. Only you are in it until you invite someone.</p>
      <label class="field"><span class="field-label">Name</span>
        <input dir="auto" required autoFocus value=${name} placeholder="Personal projects" onInput=${(e) => setName(e.target.value)} /></label>
      <label class="field"><span class="field-label">Website (optional)</span>
        <input type="url" value=${site} placeholder="https://…" onInput=${(e) => setSite(e.target.value)} />
        <span class="hint">If set, new demos can load that site’s stylesheet.</span></label>
      <${ErrorNote} error=${error} />
      <div class="form-actions"><button class="btn primary" disabled=${busy}>Create workspace</button>
        <button type="button" class="btn ghost" onClick=${onClose}>Cancel</button></div>
    </form>
  <//>`;
}

function WorkspaceSwitcher() {
  const st = useStore();
  const [open, setOpen] = useState(false);
  const current = st.session.workspace;
  const list = st.session.workspaces || [];
  const unread = (id) => (st.pulse.workspaces || []).find((w) => w.id === id)?.unread || 0;
  const elsewhere = list.filter((w) => w.id !== current?.id).reduce((n, w) => n + unread(w.id), 0);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!e.target.closest('.ws-switch')) setOpen(false); };
    document.addEventListener('click', close);
    return () => document.removeEventListener('click', close);
  }, [open]);
  return html`<div class="ws-switch">
    <button class="brand" onClick=${() => setOpen(!open)} aria-expanded=${open} aria-haspopup="menu" title="Switch workspace">
      <${Logo} />
      <span class="brand-text"><strong>Bench</strong><span>${current?.name}</span></span>
      ${elsewhere ? html`<span class="unread-dot" title="New activity in another workspace"></span>` : null}
      <${Icon} name="chevron-down" size=${15} class="ws-chevron" />
    </button>
    ${open && html`<div class="menu ws-menu" role="menu">
      ${list.map((w) => html`<button role="menuitemradio" aria-checked=${w.id === current?.id} key=${w.id}
        onClick=${() => { setOpen(false); switchWorkspace(w.id); }}>
        <span class="ws-check">${w.id === current?.id ? html`<${Icon} name="check" size=${14} />` : null}</span>
        <span class="nav-label" dir="auto">${w.name}</span>
        ${unread(w.id) && w.id !== current?.id ? html`<span class="badge">${unread(w.id)}</span>` : null}
      </button>`)}
      <div class="menu-sep"></div>
      <button role="menuitem" onClick=${() => { setOpen(false); setState({ newWorkspace: true }); }}><span class="ws-check"><${Icon} name="plus" size=${14} /></span>New workspace</button>
    </div>`}
  </div>`;
}

function Sidebar({ route, onNavigate }) {
  const st = useStore();
  const user = st.session.user;
  const q = route.path === '/tickets' ? route.query.get('q') ?? 'status:open' : null;
  const section = route.parts[0];
  return html`<aside class="side" onClick=${(e) => { if (e.target.closest('a, .ws-menu button')) onNavigate(); }}>
    <${WorkspaceSwitcher} />
    <div class="side-top-actions">
      <a class="btn primary new-btn" href="#/new" title="New ticket (C)"><${Icon} name="plus" /> New ticket</a>
      <button class="btn side-search" title="Command menu (Ctrl/⌘ K)" aria-label="Search and commands" onClick=${() => setState({ palette: true })}><${Icon} name="search" /></button>
    </div>
    <nav class="nav" aria-label="Main">
      <${NavLink} href="#/me" icon="briefcase" label="My work" active=${section === 'me'} />
      <${NavLink} href="#/inbox" icon="inbox" label="Inbox" active=${section === 'inbox'} badge=${st.pulse.inbox} />
      <div class="nav-group">
        <a class=${'nav-head' + (section === 'tickets' || section === 't' || section === 'new' ? ' on' : '')} href=${'#' + ticketsUrl('status:open')}>
          <${Icon} name="list-todo" size=${16} /> Tickets</a>
        ${st.views.map((v) => html`<${NavLink} key=${v.id} href=${'#' + ticketsUrl(v.query)} label=${v.name}
          count=${v.count} active=${q !== null && q.trim() === v.query.trim()} />`)}
      </div>
      <${NavLink} href="#/specs" icon="file-text" label="Specs" active=${section === 'specs'} />
      <${NavLink} href="#/demos" icon="app-window" label="Demos" active=${section === 'demos'} />
      <${NavLink} href="#/screens" icon="image" label="Screens" active=${section === 'screens'} />
      <${NavLink} href="#/milestones" icon="flag" label="Milestones" active=${section === 'milestones'} />
      <${NavLink} href="#/activity" icon="activity" label="Activity" active=${section === 'activity'} badge=${st.pulse.unread} />
    </nav>
    <div class="side-foot">
      ${st.session.feedback_enabled && html`<button class="nav-item" onClick=${() => setState({ feedback: true })}>
        <${Icon} name="circle-help" size=${16} /><span class="nav-label">Send feedback</span></button>`}
      <a class=${'nav-item' + (section === 'settings' ? ' on' : '')} href="#/settings">
        <${Avatar} id=${user.id} size=${22} /><span class="nav-label">${user.name}</span><${Icon} name="settings" size=${15} />
      </a>
    </div>
  </aside>`;
}

function Page({ route }) {
  const [a, b] = route.parts;
  switch (a) {
    case 'tickets': return html`<${TicketsPage} route=${route} />`;
    case 't': return html`<${TicketPage} key=${b} id=${Number(b)} />`;
    case 'new': return html`<${NewTicketPage} route=${route} />`;
    case 'specs': return b ? html`<${SpecPage} key=${b} id=${Number(b)} route=${route} />` : html`<${SpecsPage} />`;
    case 'demos': return b ? html`<${DemoPage} key=${b} id=${Number(b)} />` : html`<${DemosPage} route=${route} />`;
    case 'screens': return html`<${ScreensPage} route=${route} />`;
    case 'milestones': return html`<${MilestonesPage} />`;
    case 'activity': return html`<${ActivityPage} />`;
    case 'inbox': return html`<${InboxPage} />`;
    case 'me': return html`<${MyWorkPage} />`;
    case 'connect-claude': return html`<${ConnectClaudePage} />`;
    case 'settings': return html`<${SettingsPage} route=${route} />`;
    case undefined: case 'login': case 'signup': case 'welcome':
      go(ticketsUrl('status:open'), { replace: true });
      return null;
    default: return html`<${NotFound} signedIn />`;
  }
}

function Shell({ route }) {
  const [menu, setMenu] = useState(false);
  const st = useStore();
  useEffect(() => { refreshLists().catch(() => {}); pollPulse(); }, []);
  useEffect(() => { setMenu(false); }, [route.path, st.session.workspace?.id]);
  // Links can name a workspace (…?ws=3): follow them there.
  const wantWs = Number(route.query.get('ws')) || null;
  const known = wantWs && (st.session.workspaces || []).some((w) => w.id === wantWs);
  const switching = known && wantWs !== st.session.workspace?.id;
  useEffect(() => { if (switching) switchWorkspace(wantWs, { stay: true }); }, [switching, wantWs]);
  const wide = route.parts[0] === 'demos' && route.parts[1];
  return html`<div class=${'app' + (menu ? ' menu-open' : '') + (wide ? ' wide' : '')}>
    <header class="topbar">
      <button class="icon-btn" onClick=${() => setMenu(!menu)} aria-label="Menu" aria-expanded=${menu}><${Icon} name="menu" size=${20} /></button>
      <a class="brand small" href="#/tickets"><${Logo} size=${22} /><strong>Bench</strong><span class="topbar-ws" dir="auto">${st.session.workspace?.name}</span></a>
      <span class="grow"></span>
      <button class="icon-btn" onClick=${() => setState({ palette: true })} aria-label="Search"><${Icon} name="search" size=${19} /></button>
      <a class="badge-link" href="#/inbox" aria-label=${st.pulse.inbox ? `Inbox, ${st.pulse.inbox} unread` : 'Inbox'}><${Icon} name="inbox" size=${19} />${st.pulse.inbox ? html`<span class="badge">${st.pulse.inbox}</span>` : null}</a>
      <a class="icon-btn" href="#/new" aria-label="New ticket"><${Icon} name="plus" size=${20} /></a>
    </header>
    <${Sidebar} route=${route} onNavigate=${() => setMenu(false)} />
    <div class="scrim" onClick=${() => setMenu(false)}></div>
    <main class="main" id="main">${switching ? html`<div class="page"><${Loading} label="Switching workspace…" /></div>` : html`<${Boundary} key=${route.path} signedIn><${Page} route=${route} /><//>`}</main>
    ${st.newWorkspace && html`<${NewWorkspace} onClose=${() => setState({ newWorkspace: false })} />`}
    ${st.feedback && html`<${FeedbackModal} user=${st.session.user} onClose=${() => setState({ feedback: false })} />`}
    ${st.palette && html`<${CommandMenu} onClose=${() => setState({ palette: false })} />`}
    ${st.shortcuts && html`<${ShortcutSheet} onClose=${() => setState({ shortcuts: false })} />`}
  </div>`;
}

function App() {
  const st = useStore();
  const route = useRoute();
  const [booted, setBooted] = useState(false);
  const [bootError, setBootError] = useState(null);

  useEffect(() => {
    setUnauthorizedHandler(() => setState({ session: null }));
    loadSession().then(() => { setBooted(true); pollPulse(); }, (e) => { setBootError(e); setBooted(true); });
  }, []);

  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') pollPulse(); };
    const timer = setInterval(tick, 30000);
    addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); removeEventListener('focus', tick); document.removeEventListener('visibilitychange', tick); };
  }, []);

  useEffect(() => {
    let chord = 0;
    const GO = {
      w: '/me', i: '/inbox', t: ticketsUrl('status:open'), b: ticketsUrl('status:open', { mode: 'board' }),
      c: ticketsUrl('status:open', { mode: 'calendar' }), s: '/specs', d: '/demos', m: '/milestones', a: '/activity',
    };
    const onShortcuts = () => setState({ shortcuts: true, palette: false });
    const onKey = (e) => {
      if (!getState().session) return;
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 'k' && !e.target.closest('.markup')) {
        e.preventDefault();
        setState((s) => ({ palette: !s.palette }));
        return;
      }
      if (e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target.closest('input, textarea, select, [contenteditable], .markup, .modal, .modal-back')) return;
      if (chord && Date.now() - chord < 1200 && GO[e.key]) { e.preventDefault(); chord = 0; go(GO[e.key]); return; }
      chord = 0;
      if (e.key === 'g') { chord = Date.now(); return; }
      if (e.key === 'c') { e.preventDefault(); go('/new'); }
      if (e.key === '?') { e.preventDefault(); onShortcuts(); }
      if (e.key === '/') {
        e.preventDefault();
        const s = document.getElementById('search');
        if (s) s.focus();
        else go(ticketsUrl('status:open'));
      }
    };
    addEventListener('keydown', onKey);
    addEventListener('bench:shortcuts', onShortcuts);
    return () => { removeEventListener('keydown', onKey); removeEventListener('bench:shortcuts', onShortcuts); };
  }, []);

  if (!booted) return html`<div class="boot"><${Loading} /></div>`;
  if (bootError && !st.session) {
    return html`<div class="auth"><div class="auth-card"><h1>Bench can’t start</h1><p>${bootError.message}</p>
      <button class="btn primary" onClick=${() => location.reload()}>Reload</button>
      <p class="hint">Still stuck? <a href=${'mailto:' + CONTACT}>${CONTACT}</a></p></div></div>`;
  }
  if (route.parts[0] === 'invite') return html`<${InvitePage} token=${route.parts[1]} />`;
  if (!st.session) {
    // Signed-out visitors at the bare address get the landing page; deep links still go to sign-in.
    if (!st.needsSetup && (!location.hash || location.hash === '#' || location.hash === '#/' || route.parts[0] === 'welcome')) return html`<${LandingPage} />`;
    if (st.needsSetup) return html`<${SetupPage} />`;
    return route.parts[0] === 'signup' ? html`<${SignupPage} route=${route} />` : html`<${LoginPage} route=${route} />`;
  }
  return html`<${Shell} route=${route} />`;
}

render(html`<${Boundary} full><${App} /><//><${Toasts} />`, document.getElementById('root'));

// Installable app + offline reading + push notifications.
if ('serviceWorker' in navigator && location.protocol === 'https:' || location.hostname === 'localhost') {
  navigator.serviceWorker?.register('/sw.js').catch(() => {});
  // Tapping a notification while Bench is open: go to the ticket.
  navigator.serviceWorker?.addEventListener('message', (e) => {
    if (e.data?.type === 'open' && e.data.url) location.hash = e.data.url.split('#')[1] || '';
  });
}
