// Bench: app shell, sidebar, routing and global shortcuts.

import { html, render, useEffect, useState } from 'preact';
import { setUnauthorizedHandler } from './api.js';
import {
  getState, go, loadSession, pollPulse, refreshLists, setState, ticketsUrl, useRoute, useStore,
} from './store.js';
import { Avatar, Icon, Loading, Logo, Toasts } from './ui.js';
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

function Sidebar({ route, onNavigate }) {
  const st = useStore();
  const user = st.session.user;
  const q = route.path === '/tickets' ? route.query.get('q') ?? 'status:open' : null;
  const section = route.parts[0];
  return html`<aside class="side" onClick=${(e) => { if (e.target.closest('a')) onNavigate(); }}>
    <a class="brand" href="#/tickets">
      <${Logo} />
      <span class="brand-text"><strong>Bench</strong><span>${st.session.settings.workspace_name}</span></span>
    </a>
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
  useEffect(() => { setMenu(false); }, [route.path]);
  const wide = route.parts[0] === 'demos' && route.parts[1];
  return html`<div class=${'app' + (menu ? ' menu-open' : '') + (wide ? ' wide' : '')}>
    <header class="topbar">
      <button class="icon-btn" onClick=${() => setMenu(!menu)} aria-label="Menu" aria-expanded=${menu}><${Icon} name="menu" size=${20} /></button>
      <a class="brand small" href="#/tickets"><${Logo} size=${22} /><strong>Bench</strong></a>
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
