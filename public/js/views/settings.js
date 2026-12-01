// Settings: workspace, people (invites and reset links), your account,
// the "Send to Bench" bookmarklet, and backups.

import { html, useEffect, useState } from 'preact';
import { del, get, patch, post } from '../api.js';
import { fullDate } from '../format.js';
import { me, members, setState, settings, useStore, workspace } from '../store.js';
import { Avatar, Icon, copyText, toast } from '../ui.js';

function Section({ title, lead, children }) {
  return html`<section class="settings-section"><h2>${title}</h2>${lead && html`<p class="muted small">${lead}</p>`}${children}</section>`;
}

function LinkBox({ link, note }) {
  if (!link) return null;
  return html`<div class="link-box">
    <input readonly value=${link.url} onFocus=${(e) => e.target.select()} aria-label="Link" />
    <button class="btn small" onClick=${() => copyText(link.url, 'Link copied')}><${Icon} name="copy" size=${14} /> Copy</button>
    <p class="hint">${note} Expires ${fullDate(link.expires_at)}.</p>
  </div>`;
}

export function SettingsPage() {
  const st = useStore();
  const user = st.session.user;
  const s = settings();
  const [ws, setWs] = useState({ workspace_name: s.workspace_name, site_url: s.site_url });
  const [acct, setAcct] = useState({ name: user.name, email: user.email });
  const [pw, setPw] = useState({ current_password: '', new_password: '' });
  const [invite, setInvite] = useState(null);
  const [reset, setReset] = useState(null);
  const [pending, setPending] = useState([]);

  const loadInvites = () => get('/invites').then((r) => setPending(r.invites), () => {});
  useEffect(() => { loadInvites(); document.title = 'Settings · Bench'; }, []);

  const run = async (fn, msg) => {
    try {
      const r = await fn();
      if (r && r.user) setState({ session: r });
      if (msg) toast(msg);
      return r;
    } catch (e) { toast(e.message, 'error'); return null; }
  };

  const origin = location.origin;
  const bookmarklet = `javascript:(()=>{window.open('${origin}/#/new?ws=${workspace()?.id}&kind=feedback&url='+encodeURIComponent(location.href),'_blank')})()`;

  return html`<div class="page settings-page">
    <header class="page-head"><h1>Settings</h1></header>

    <${Section} title=${`Workspace: ${s.workspace_name}`} lead="Switch or add workspaces from the menu at the top of the sidebar.">
      <form class="form" onSubmit=${(e) => { e.preventDefault(); run(() => patch('/settings', ws), 'Workspace saved'); }}>
        <div class="field-grid">
          <label class="field"><span class="field-label">Name</span>
            <input value=${ws.workspace_name} onInput=${(e) => setWs({ ...ws, workspace_name: e.target.value })} /></label>
          <label class="field"><span class="field-label">Your site</span>
            <input type="url" value=${ws.site_url} onInput=${(e) => setWs({ ...ws, site_url: e.target.value })} />
            <span class="hint">Optional. New demos can load this site’s stylesheet.</span></label>
        </div>
        <div class="form-actions"><button class="btn">Save workspace</button></div>
      </form>
    <//>

    <${Section} title="People" lead=${`Invites add someone to ${s.workspace_name} only, not your other workspaces. Links work once and expire after 7 days.`}>
      <ul class="people">
        ${members().map((m) => html`<li key=${m.id} class=${m.disabled ? 'disabled' : ''}>
          <${Avatar} id=${m.id} size=${30} />
          <span class="person"><strong>${m.name}${m.id === user.id ? ' (you)' : ''}</strong>
            <span class="muted small">${m.email}${m.role === 'owner' ? ', owner' : ''}</span></span>
          ${m.id !== user.id && !m.disabled && html`<span class="row gap">
            <button class="btn ghost small" onClick=${async () => { const r = await run(() => post(`/members/${m.id}/reset`)); if (r) setReset({ ...r, name: m.name }); }}>
              <${Icon} name="key-round" size=${14} /> Reset link</button>
            ${user.role === 'owner' && html`<button class="btn ghost danger small" onClick=${() => {
              if (confirm(`Remove ${m.name} from ${s.workspace_name}? Their tickets and comments stay.`)) run(() => del(`/members/${m.id}`), 'Removed');
            }}>Remove</button>`}
          </span>`}
        </li>`)}
      </ul>
      ${reset && html`<div class="panel"><p class="small">Password reset link for <strong>${reset.name}</strong>:</p>
        <${LinkBox} link=${reset} note="Anyone with this link can set a new password for that account." /></div>`}
      <div class="form-actions">
        <button class="btn primary" onClick=${async () => { const r = await run(() => post('/invites')); if (r) { setInvite(r); loadInvites(); } }}>
          <${Icon} name="mail" size=${15} /> Make an invite link</button>
      </div>
      <${LinkBox} link=${invite} note="Whoever opens this link can create an account." />
      ${pending.length ? html`<details class="pending-invites"><summary>${pending.length} unused link${pending.length === 1 ? '' : 's'}</summary>
        <ul>${pending.map((i) => html`<li key=${i.id}><span class="small">${i.kind === 'reset' ? 'Password reset' : 'Invite'}, expires ${fullDate(i.expires_at)}</span>
          <button class="link-btn small" onClick=${() => run(() => del(`/invites/${i.id}`), 'Link cancelled').then(loadInvites)}>Cancel it</button></li>`)}</ul>
      </details>` : null}
    <//>

    <${Section} title="Your account">
      <form class="form" onSubmit=${(e) => { e.preventDefault(); run(() => patch('/me', acct), 'Saved'); }}>
        <div class="field-grid">
          <label class="field"><span class="field-label">Name</span><input value=${acct.name} onInput=${(e) => setAcct({ ...acct, name: e.target.value })} /></label>
          <label class="field"><span class="field-label">Email</span><input type="email" value=${acct.email} onInput=${(e) => setAcct({ ...acct, email: e.target.value })} /></label>
        </div>
        <div class="form-actions"><button class="btn">Save</button></div>
      </form>
      <form class="form" onSubmit=${async (e) => {
        e.preventDefault();
        const r = await run(() => patch('/me', pw), 'Password changed. Other devices are signed out.');
        if (r) setPw({ current_password: '', new_password: '' });
      }}>
        <div class="field-grid">
          <label class="field"><span class="field-label">Current password</span>
            <input type="password" autocomplete="current-password" value=${pw.current_password} onInput=${(e) => setPw({ ...pw, current_password: e.target.value })} /></label>
          <label class="field"><span class="field-label">New password</span>
            <input type="password" autocomplete="new-password" minLength="8" value=${pw.new_password} onInput=${(e) => setPw({ ...pw, new_password: e.target.value })} /></label>
        </div>
        <div class="form-actions"><button class="btn" disabled=${!pw.current_password || pw.new_password.length < 8}>Change password</button></div>
      </form>
    <//>

    <${Section} title="Send pages to Bench" lead=${`Drag this button to your bookmarks bar. On any web page, click it to start a feedback ticket in ${s.workspace_name} with that page filled in.`}>
      <p><a class="btn bookmarklet" href=${bookmarklet} onClick=${(e) => { e.preventDefault(); toast('Drag it to your bookmarks bar instead of clicking'); }}>
        <${Icon} name="bookmark" size=${15} /> Send to Bench</a></p>
      <p class="muted small">${st.session.capture_enabled
        ? 'Page capture is on: tickets with a page URL get a “Capture page” button.'
        : 'Page capture is off. To screenshot pages straight from Bench, follow “Capture pages” in the README.'}</p>
    <//>

    <${Section} title="Keyboard">
      <dl class="keys">
        <div><dt><kbd>C</kbd></dt><dd>New ticket</dd></div>
        <div><dt><kbd>/</kbd></dt><dd>Search tickets</dd></div>
        <div><dt><kbd>Ctrl</kbd>/<kbd>⌘</kbd> <kbd>V</kbd></dt><dd>Paste a screenshot onto a ticket, the new-ticket form, Screens or a spec</dd></div>
        <div><dt><kbd>Ctrl</kbd>/<kbd>⌘</kbd> <kbd>Enter</kbd></dt><dd>Post a comment</dd></div>
        <div><dt><kbd>P</kbd> <kbd>A</kbd> <kbd>B</kbd> <kbd>H</kbd> <kbd>D</kbd> <kbd>T</kbd> <kbd>V</kbd></dt><dd>Markup tools: pin, arrow, box, highlight, draw, text, select</dd></div>
      </dl>
    <//>

    <${Section} title="Backup" lead=${`A JSON file with every ticket, comment, spec revision, demo and milestone in ${s.workspace_name}. Images stay in R2.`}>
      <p><a class="btn" href="/api/export" download><${Icon} name="download" size=${15} /> Download backup</a></p>
    <//>

    <p class="page-foot"><button class="btn ghost" onClick=${async () => { await post('/logout'); setState({ session: null }); location.hash = '#/tickets'; }}>
      <${Icon} name="log-out" size=${15} /> Sign out</button></p>
  </div>`;
}
