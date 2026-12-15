// Bench: app shell, top bar (a menu button and side menu on phones), routing and global shortcuts.

import { html, render, useCallback, useEffect, useRef, useState } from 'preact';
import { post, setUnauthorizedHandler } from './api.js';
import './errors.js';
import { edgeSwipeOn, goBack, listenEdgeSwipe, listenSwipeClose, once, trackDepth } from './gesture.js';
import { signedOutScreen, signedOutState } from './first-screen.js';
import { isApp, syncAppPush } from './native.js';
import {
  getState, go, loadSession, pollPulse, refreshLists, setState, switchWorkspace, ticketsUrl, useRoute, useStore,
} from './store.js';
import { ErrorNote, Icon, Loading, Modal, Toasts } from './ui.js';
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
import { TriagePage } from './views/triage.js';

function NavLink({ href, label, active, badge }) {
  return html`<a class=${'nav-item' + (active ? ' on' : '')} href=${href} aria-current=${active ? 'page' : undefined}>
    ${label}${badge ? html`<span class="badge" title="New since you last looked">${badge}</span>` : null}
  </a>`;
}

// Sections after the main three in the top bar on wide screens.
const MORE = [['specs', 'Specs'], ['demos', 'Demos'], ['screens', 'Screens'], ['milestones', 'Milestones'], ['activity', 'Activity'], ['settings', 'Settings']];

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
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  return html`<div class="ws-switch">
    <button class="brand" onClick=${() => setOpen(!open)} aria-expanded=${open} aria-haspopup="menu" title="Switch workspace">
      <span class="brand-text"><strong>Bench</strong><span dir="auto">${current?.name}</span></span>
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

// Phones: sections live in a side menu instead of a bottom bar (BEN-74).
const DRAWER = [
  ['foryou', 'For you', 'user'], ['tickets', 'Tickets', 'list-todo'], ['board', 'Board', 'kanban'], ['specs', 'Specs', 'file-text'],
  ['milestones', 'Milestones', 'flag'], ['demos', 'Demos', 'app-window'], ['screens', 'Screens', 'image'], ['activity', 'Activity', 'activity'],
];

function Drawer({ route, onClose }) {
  const st = useStore();
  const [wsOpen, setWsOpen] = useState(false);
  const back = useRef(null);
  useEffect(() => listenSwipeClose(back.current, onClose), [onClose]);
  const current = st.session.workspace;
  const list = st.session.workspaces || [];
  const unread = (id) => (st.pulse.workspaces || []).find((w) => w.id === id)?.unread || 0;
  const section = route.parts[0];
  const board = section === 'tickets' && route.query.get('mode') === 'board';
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', k);
    document.documentElement.classList.add('drawer-open');
    return () => { removeEventListener('keydown', k); document.documentElement.classList.remove('drawer-open'); };
  }, [onClose]);
  const href = (s) => s === 'foryou' ? (st.pulse.inbox ? '#/inbox' : '#/me') : s === 'tickets' ? '#' + ticketsUrl('status:open')
    : s === 'board' ? '#' + ticketsUrl('status:open', { mode: 'board' }) : '#/' + s;
  const on = (s) => s === 'foryou' ? section === 'me' || section === 'inbox' : s === 'tickets' ? (section === 'tickets' && !board) || section === 't' || section === 'new'
    : s === 'board' ? board : section === s;
  const badge = (s) => s === 'foryou' ? st.pulse.inbox : s === 'activity' ? st.pulse.unread : 0;
  const item = ([s, label, icon]) => html`<a key=${s} class=${'drawer-item' + (on(s) ? ' on' : '')} href=${href(s)} aria-current=${on(s) ? 'page' : undefined} onClick=${onClose}>
    <${Icon} name=${icon} size=${22} /><span class="nav-label">${label}</span>${badge(s) ? html`<span class="badge">${badge(s)}</span>` : null}</a>`;
  return html`<div class="drawer-back" ref=${back} onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <nav class="drawer" aria-label="Main">
      <button class="drawer-ws" aria-expanded=${wsOpen} onClick=${() => setWsOpen(!wsOpen)}>
        <span class="drawer-ws-mark" aria-hidden="true">${(current?.name || 'B').trim().charAt(0).toUpperCase()}</span>
        <span class="drawer-ws-text"><strong dir="auto">${current?.name}</strong><span>${list.length > 1 ? 'Switch workspace' : 'Workspace'}</span></span>
        <${Icon} name="chevron-down" size=${18} class="ws-chevron" />
      </button>
      ${wsOpen && html`<div class="drawer-wslist" role="menu">
        ${list.map((w) => html`<button role="menuitemradio" aria-checked=${w.id === current?.id} key=${w.id}
          onClick=${() => { onClose(); if (w.id !== current?.id) switchWorkspace(w.id); }}>
          <span class="ws-check">${w.id === current?.id ? html`<${Icon} name="check" size=${16} />` : null}</span>
          <span class="nav-label" dir="auto">${w.name}</span>
          ${unread(w.id) && w.id !== current?.id ? html`<span class="badge">${unread(w.id)}</span>` : null}
        </button>`)}
        <button role="menuitem" onClick=${() => { onClose(); setState({ newWorkspace: true }); }}><span class="ws-check"><${Icon} name="plus" size=${16} /></span>New workspace</button>
      </div>`}
      <div class="drawer-list">${DRAWER.map(item)}</div>
      <div class="drawer-foot">
        ${item(['settings', 'Settings', 'settings'])}
        ${st.session.feedback_enabled && html`<button class="drawer-item" onClick=${() => { onClose(); setState({ feedback: true }); }}><${Icon} name="circle-help" size=${22} /><span class="nav-label">Send feedback</span></button>`}
      </div>
    </nav>
  </div>`;
}

function Page({ route }) {
  const [a, b] = route.parts;
  switch (a) {
    case 'tickets': return html`<${TicketsPage} route=${route} />`;
    case 't': return html`<${TicketPage} key=${b} id=${Number(b)} />`;
    case 'new': return html`<${NewTicketPage} route=${route} />`;
    case 'triage': return html`<${TriagePage} />`;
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
  // iOS app: swipe in from the left edge goes back from a detail page, or opens the menu.
  const routeRef = useRef(route);
  routeRef.current = route;
  useEffect(() => {
    if (!edgeSwipeOn()) return undefined;
    const stop = trackDepth();
    // The iOS app (from the build after 1.0) catches the swipe natively and calls
    // window.benchEdgeSwipe; the touch listener covers older builds and home-screen web apps.
    const swipe = once(() => { if (!goBack(routeRef.current.parts)) setMenu(true); });
    window.benchEdgeSwipe = swipe;
    const off = listenEdgeSwipe(swipe);
    return () => { stop(); off(); delete window.benchEdgeSwipe; };
  }, []);
  // Links can name a workspace (…?ws=3): follow them there.
  const wantWs = Number(route.query.get('ws')) || null;
  const known = wantWs && (st.session.workspaces || []).some((w) => w.id === wantWs);
  const switching = known && wantWs !== st.session.workspace?.id;
  useEffect(() => { if (switching) switchWorkspace(wantWs, { stay: true }); }, [switching, wantWs]);
  // On phones the keyboard pushes fixed buttons (New ticket) up over what you are typing: hide them while a field has focus.
  useEffect(() => {
    const typing = (el) => el && el.matches && el.matches('input:not([type=checkbox]):not([type=radio]):not([type=range]):not([type=file]), textarea, select, [contenteditable]');
    const sync = () => document.documentElement.classList.toggle('typing', typing(document.activeElement));
    const later = () => setTimeout(sync, 0);
    addEventListener('focusin', sync);
    addEventListener('focusout', later);
    return () => { removeEventListener('focusin', sync); removeEventListener('focusout', later); };
  }, []);
  const wide = route.parts[0] === 'demos' && route.parts[1];
  const section = route.parts[0];
  const closeMenu = useCallback(() => setMenu(false), []);
  const fab = ['me', 'inbox', 'tickets', 'activity', 'milestones'].includes(section);
  const more = () => MORE.map(([s, label]) => html`<${NavLink} key=${s} href=${'#/' + s} label=${label} active=${section === s} badge=${s === 'activity' ? st.pulse.unread : 0} />`);
  const main = () => [
    html`<${NavLink} key="me" href="#/me" label="My work" active=${section === 'me'} />`,
    html`<${NavLink} key="inbox" href="#/inbox" label="Inbox" active=${section === 'inbox'} badge=${st.pulse.inbox} />`,
    html`<${NavLink} key="tickets" href=${'#' + ticketsUrl('status:open')} label="Tickets" active=${section === 'tickets' || section === 't' || section === 'new' || section === 'triage'} />`,
  ];
  const feedback = st.session.feedback_enabled && html`<button class="icon-btn topbar-feedback" title="Send feedback" aria-label="Send feedback" onClick=${() => setState({ feedback: true })}><${Icon} name="circle-help" size=${19} /></button>`;
  return html`<div class=${'app' + (wide ? ' wide' : '')}>
    <header class="topbar">
      <button class="icon-btn menu-btn" aria-label="Menu" aria-expanded=${menu} onClick=${() => setMenu(true)}><${Icon} name="menu" size=${22} /></button>
      <button class="phone-brand" onClick=${() => setMenu(true)}><span dir="auto">${st.session.workspace?.name}</span><${Icon} name="chevron-down" size=${16} class="ws-chevron" /></button>
      <${WorkspaceSwitcher} />
      <nav class="topnav" aria-label="Main">${main()}${more()}</nav>
      <button class="icon-btn" title="Command menu (Ctrl/⌘ K)" aria-label="Search and commands" onClick=${() => setState({ palette: true })}><${Icon} name="search" size=${19} /></button>
      ${feedback}
      <a class="btn primary new-btn" href="#/new" title="New ticket (C)" aria-label="New ticket"><${Icon} name="plus" /><span>New ticket</span></a>
    </header>
    <main class="main" id="main">${switching ? html`<div class="page"><${Loading} label="Switching workspace…" /></div>` : html`<${Boundary} key=${route.path} signedIn><${Page} route=${route} /><//>`}</main>
    ${fab && html`<a class="fab" href="#/new" aria-label="New ticket"><${Icon} name="plus" size=${22} /><span>New ticket</span></a>`}
    ${menu && html`<${Drawer} route=${route} onClose=${closeMenu} />`}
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
    setUnauthorizedHandler(() => setState(signedOutState));
    loadSession().then((sess) => { setBooted(true); pollPulse(); if (sess.user) syncAppPush(); }, (e) => { setBootError(e); setBooted(true); });
  }, []);

  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') pollPulse(); };
    const timer = setInterval(tick, 30000);
    addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); removeEventListener('focus', tick); document.removeEventListener('visibilitychange', tick); };
  }, []);

  // Phones keep Bench open in the background for hours (the iOS app especially), so a deploy
  // never reached them until a full restart. Coming back after a while, load the page afresh,
  // unless something is being typed or a dialog or the New ticket form is open.
  useEffect(() => {
    const AWAY = 10 * 60 * 1000;
    let hiddenAt = 0;
    const busy = () => {
      const el = document.activeElement;
      return (el && el.matches && el.matches('input, textarea, select, [contenteditable]'))
        || document.querySelector('.modal-back, .drawer-back') || location.hash.startsWith('#/new');
    };
    const onVis = () => {
      if (document.visibilityState === 'hidden') { hiddenAt = Date.now(); return; }
      if (hiddenAt && Date.now() - hiddenAt > AWAY && !busy()) location.reload();
      hiddenAt = 0;
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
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
      if (e.target.closest('input, textarea, select, [contenteditable], .markup, .modal, .modal-back, .triage')) return;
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
    // Signed-out visitors at the bare address get the landing page (sign-in inside the iOS app); deep links still go to sign-in.
    const screen = signedOutScreen({ isApp, needsSetup: st.needsSetup, hash: location.hash, first: route.parts[0] });
    if (screen === 'landing') return html`<${LandingPage} />`;
    if (screen === 'setup') return html`<${SetupPage} />`;
    return screen === 'signup' ? html`<${SignupPage} route=${route} />` : html`<${LoginPage} route=${route} />`;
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
