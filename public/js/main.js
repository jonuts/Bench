// Bench: app shell, sidebar, routing and global shortcuts.

import { html, render, useEffect, useState } from 'preact';
import { post, setUnauthorizedHandler } from './api.js';
import {
  getState, go, loadSession, pollPulse, refreshLists, setPref, setState, switchWorkspace, ticketsUrl, useRoute, useStore,
} from './store.js';
import { Avatar, ErrorNote, Icon, Loading, Logo, Modal, Toasts } from './ui.js';
import { ActivityPage } from './views/activity.js';
import { InvitePage, LoginPage, SetupPage } from './views/auth.js';
import { DemoPage, DemosPage } from './views/demos.js';
import { MilestonesPage } from './views/milestones.js';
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
  const [creating, setCreating] = useState(false);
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
      <button role="menuitem" onClick=${() => { setOpen(false); setCreating(true); }}><span class="ws-check"><${Icon} name="plus" size=${14} /></span>New workspace</button>
    </div>`}
    ${creating && html`<${NewWorkspace} onClose=${() => setCreating(false)} />`}
  </div>`;
}

function Sidebar({ route, onNavigate }) {
  const st = useStore();
  const user = st.session.user;
  const q = route.path === '/tickets' ? route.query.get('q') ?? 'status:open' : null;
  const section = route.parts[0];
  return html`<aside class="side" onClick=${(e) => { if (e.target.closest('a, .ws-menu button')) onNavigate(); }}>
    <${WorkspaceSwitcher} />
    <a class="btn primary new-btn" href="#/new" title="New ticket (C)"><${Icon} name="plus" /> New ticket</a>
    <nav class="nav" aria-label="Main">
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
    case 'settings': return html`<${SettingsPage} />`;
    default:
      go(ticketsUrl('status:open'), { replace: true });
      return null;
  }
}

function Shell({ route }) {
  const [menu, setMenu] = useState(false);
  const st = useStore();
  useEffect(() => { refreshLists().catch(() => {}); pollPulse(); }, []);
  useEffect(() => { setMenu(false); }, [route.path, st.session.workspace?.id]);
  const wide = route.parts[0] === 'demos' && route.parts[1];
  return html`<div class=${'app' + (menu ? ' menu-open' : '') + (wide ? ' wide' : '')}>
    <header class="topbar">
      <button class="icon-btn" onClick=${() => setMenu(!menu)} aria-label="Menu" aria-expanded=${menu}><${Icon} name="menu" size=${20} /></button>
      <a class="brand small" href="#/tickets"><${Logo} size=${22} /><strong>Bench</strong><span class="topbar-ws" dir="auto">${st.session.workspace?.name}</span></a>
      <span class="grow"></span>
      ${st.pulse.unread ? html`<a class="badge-link" href="#/activity" aria-label="Activity"><${Icon} name="activity" size=${18} /><span class="badge">${st.pulse.unread}</span></a>` : null}
      <a class="icon-btn" href="#/new" aria-label="New ticket"><${Icon} name="plus" size=${20} /></a>
    </header>
    <${Sidebar} route=${route} onNavigate=${() => setMenu(false)} />
    <div class="scrim" onClick=${() => setMenu(false)}></div>
    <main class="main" id="main"><${Page} route=${route} /></main>
  </div>`;
}

function App() {
  const st = useStore();
  const route = useRoute();
  const [booted, setBooted] = useState(false);
  const [bootError, setBootError] = useState(null);

  useEffect(() => {
    setUnauthorizedHandler(() => setState({ session: null }));
    loadSession().then(() => setBooted(true), (e) => { setBootError(e); setBooted(true); });
  }, []);

  useEffect(() => {
    const tick = () => { if (document.visibilityState === 'visible') pollPulse(); };
    const timer = setInterval(tick, 45000);
    addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => { clearInterval(timer); removeEventListener('focus', tick); document.removeEventListener('visibilitychange', tick); };
  }, []);

  useEffect(() => {
    const onKey = (e) => {
      if (!getState().session || e.metaKey || e.ctrlKey || e.altKey) return;
      if (e.target.closest('input, textarea, select, [contenteditable], .markup, .modal')) return;
      if (e.key === 'c') { e.preventDefault(); go('/new'); }
      if (e.key === '/') {
        e.preventDefault();
        const s = document.getElementById('search');
        if (s) s.focus();
        else go(ticketsUrl('status:open'));
      }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, []);

  if (!booted) return html`<div class="boot"><${Loading} /></div>`;
  if (bootError && !st.session) {
    return html`<div class="auth"><div class="auth-card"><h1>Bench can’t start</h1><p>${bootError.message}</p>
      <button class="btn primary" onClick=${() => location.reload()}>Reload</button></div></div>`;
  }
  if (route.parts[0] === 'invite') return html`<${InvitePage} token=${route.parts[1]} />`;
  if (!st.session) return st.needsSetup ? html`<${SetupPage} />` : html`<${LoginPage} />`;
  return html`<${Shell} route=${route} />`;
}

render(html`<${App} /><${Toasts} />`, document.getElementById('root'));
