// Settings: workspace, people (invites), your account,
// the "Send to Bench" bookmarklet, and backups.

import { html, useEffect, useState } from 'preact';
import { api, del, get, patch, post } from '../api.js';
import { signedOutState } from '../first-screen.js';
import { KINDS, PRIORITIES, fullDate, plural } from '../format.js';
import { afterWorkspaceDeleted, members, pref, refreshLists, refreshTemplates, setPref, setState, settings, useStore, workspace } from '../store.js';
import { Avatar, ErrorNote, Icon, Modal, clearDrafts, copyText, toast } from '../ui.js';
import { appPushState, disableAppPush, enableAppPush, isApp } from '../native.js';

function Section({ id, title, lead, children }) {
  return html`<section class="settings-section" id=${'set-' + id}><h2>${title}</h2>${lead && html`<p class="muted small">${lead}</p>`}${children}</section>`;
}

// ---------- appearance ----------

// Saved on this device as bench:theme; theme.js (loaded in <head>) paints it. '' is Auto: follow the device.
const THEMES = [['', 'Auto'], ['light', 'Light'], ['dark', 'Dark']];
function Appearance() {
  const [theme, setTheme] = useState(pref('theme', '') || '');
  const pick = (t) => { setTheme(t); setPref('theme', t || null); window.applyTheme?.(t); };
  return html`<div class="seg" role="group" aria-label="Appearance">
    ${THEMES.map(([v, l]) => html`<button key=${v} type="button" class=${theme === v ? 'on' : ''} aria-pressed=${theme === v} onClick=${() => pick(v)}>${l}</button>`)}
  </div>`;
}

// ---------- notifications ----------

const urlB64 = (s) => {
  const b = atob((s + '='.repeat((4 - (s.length % 4)) % 4)).replace(/-/g, '+').replace(/_/g, '/'));
  return Uint8Array.from(b, (ch) => ch.charCodeAt(0));
};
const LEVEL_LABELS = [['off', 'Off'], ['mentions', 'Mentions and assignments'], ['all', 'Everything in my inbox']];

function Notifications() {
  const [info, setInfo] = useState(null);
  const [device, setDevice] = useState('checking');
  const supported = isApp || ('serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window);
  const standalone = matchMedia('(display-mode: standalone)').matches || navigator.standalone;
  const ios = /iPhone|iPad|iPod/.test(navigator.userAgent);
  const load = () => get('/notify').then(setInfo, () => {});
  useEffect(() => {
    load();
    if (!supported) { setDevice('unsupported'); return; }
    if (isApp) { appPushState().then((v) => setDevice(v === 'denied' ? 'off' : v), () => setDevice('off')); return; }
    navigator.serviceWorker.ready.then((reg) => reg.pushManager.getSubscription()).then((sub) => setDevice(sub ? 'on' : 'off'), () => setDevice('off'));
  }, []);
  const setPref = async (k, v) => {
    try { const r = await patch('/notify', { [k]: v }); setInfo({ ...info, prefs: r.prefs }); toast('Saved'); } catch (e) { toast(e.message, 'error'); }
  };
  const enable = async () => {
    try {
      if (isApp) {
        await enableAppPush();
        setDevice('on');
        if (info.prefs.push === 'off') await setPref('push', 'mentions');
        setTimeout(load, 1500);
        toast('Notifications are on for this phone');
        return;
      }
      const perm = await Notification.requestPermission();
      if (perm !== 'granted') throw new Error('Notifications are blocked for Bench. Allow them in your browser’s site settings, then try again.');
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: urlB64(info.vapid_key) });
      await post('/push/subscribe', { endpoint: sub.endpoint });
      setDevice('on');
      if (info.prefs.push === 'off') await setPref('push', 'mentions');
      load();
      toast('Notifications are on for this device');
    } catch (e) { toast(e.message, 'error'); }
  };
  const disable = async () => {
    if (isApp) { await disableAppPush(); setDevice('off'); load(); return; }
    const reg = await navigator.serviceWorker.ready;
    const sub = await reg.pushManager.getSubscription();
    if (sub) { await post('/push/unsubscribe', { endpoint: sub.endpoint }).catch(() => {}); await sub.unsubscribe(); }
    setDevice('off');
    load();
  };
  if (!info) return null;
  return html`<div class="form">
    <div class="notify-device">
      <${Icon} name=${device === 'on' ? 'bell' : 'bell-off'} size=${18} />
      <div class="grow">
        <strong>This device</strong>
        <p class="muted small">${device === 'on' ? 'Push notifications are on here.'
          : device === 'unsupported' ? (ios && !standalone
            ? 'On iPhone and iPad: tap Share → “Add to Home Screen”, open Bench from the home screen, then turn this on.'
            : 'This browser can’t receive push notifications.')
          : 'Get a notification on this phone or computer, even when Bench is closed.'}
          ${info.push_devices ? ` ${plural(info.push_devices, 'device')} signed up in total.` : ''}</p>
      </div>
      ${device === 'off' && html`<button class="btn primary small" onClick=${enable}>Turn on</button>`}
      ${device === 'on' && html`<span class="row gap"><button class="btn small" onClick=${() => post('/push/test').then(() => toast('Sent. It should arrive in a few seconds.'), (e) => toast(e.message, 'error'))}>Send a test</button>
        <button class="btn ghost small" onClick=${disable}>Turn off</button></span>`}
    </div>
    <div class="field-grid">
      <label class="field"><span class="field-label">Push notifications for</span>
        <select value=${info.prefs.push} onChange=${(e) => setPref('push', e.target.value)}>
          ${LEVEL_LABELS.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select></label>
      <label class="field"><span class="field-label">Email me for</span>
        <select value=${info.prefs.email} disabled=${!info.email_available} onChange=${(e) => setPref('email', e.target.value)}>
          ${LEVEL_LABELS.map(([v, l]) => html`<option value=${v}>${l}</option>`)}</select>
        ${!info.email_available && html`<span class="hint">Email needs a Resend key on the server (see “Email notifications” in the README).</span>`}</label>
    </div>
  </div>`;
}

// ---------- templates ----------

function TemplateEditor({ t, onDone }) {
  const [f, setF] = useState({ name: t.name || '', kind: t.kind || 'task', priority: t.priority || 'normal', tags: t.tags || '', title: t.title || '', body: t.body || '' });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = async (e) => {
    e.preventDefault();
    try {
      if (t.id) await patch(`/templates/${t.number}`, f);
      else await post('/templates', f);
      await refreshTemplates();
      onDone();
    } catch (err) { toast(err.message, 'error'); }
  };
  return html`<form class="form panel" onSubmit=${save}>
    <div class="field-grid">
      <label class="field"><span class="field-label">Name</span><input dir="auto" required autoFocus value=${f.name} onInput=${set('name')} /></label>
      <label class="field"><span class="field-label">Kind</span><select value=${f.kind} onChange=${set('kind')}>${KINDS.map((k) => html`<option value=${k.id}>${k.label}</option>`)}</select></label>
      <label class="field"><span class="field-label">Priority</span><select value=${f.priority} onChange=${set('priority')}>${PRIORITIES.map((k) => html`<option value=${k.id}>${k.label}</option>`)}</select></label>
      <label class="field"><span class="field-label">Tags</span><input dir="auto" value=${f.tags} onInput=${set('tags')} /></label>
    </div>
    <label class="field"><span class="field-label">Title (optional)</span><input dir="auto" value=${f.title} onInput=${set('title')} placeholder="Weekly review" /></label>
    <label class="field"><span class="field-label">Description</span><textarea dir="auto" rows="7" value=${f.body} onInput=${set('body')}
      placeholder="Headings and a checklist work well: - [ ] step"></textarea></label>
    <div class="form-actions"><button class="btn primary">Save template</button><button type="button" class="btn ghost" onClick=${onDone}>Cancel</button></div>
  </form>`;
}

function Templates() {
  const st = useStore();
  const [editing, setEditing] = useState(null);
  useEffect(() => { refreshTemplates().catch(() => {}); }, [st.session.workspace?.id]);
  const list = st.templates || [];
  return html`<div>
    <ul class="plain-list">
      ${list.map((t) => html`<li key=${t.id}>
        <${Icon} name="layout-template" size=${15} /><strong dir="auto">${t.name}</strong>
        <span class="muted small">${KINDS.find((k) => k.id === t.kind)?.label}${t.tags ? ', ' + t.tags : ''}</span>
        <span class="grow"></span>
        <button class="btn ghost small" onClick=${() => setEditing(t)}>Edit</button>
        <button class="btn ghost small danger" onClick=${async () => { if (confirm(`Delete the template “${t.name}”?`)) { await del(`/templates/${t.number}`); refreshTemplates(); } }}>Delete</button>
      </li>`)}
    </ul>
    ${editing ? html`<${TemplateEditor} key=${editing.id || 'new'} t=${editing} onDone=${() => setEditing(null)} />`
      : html`<p><button class="btn small" onClick=${() => setEditing({})}><${Icon} name="plus" size=${14} /> New template</button></p>`}
  </div>`;
}

// ---------- integrations ----------

function GitHub() {
  const [info, setInfo] = useState(null);
  const [key, setKey] = useState('');
  useEffect(() => { get('/integrations').then((r) => { setInfo(r); setKey(r.key); }, () => {}); }, []);
  if (!info) return null;
  const save = async (body, msg) => {
    try { const r = await patch('/integrations', body); setInfo(r); setKey(r.key); if (msg) toast(msg); } catch (e) { toast(e.message, 'error'); }
  };
  return html`<div class="form">
    <form class="row gap" onSubmit=${(e) => { e.preventDefault(); save({ key }, 'Key saved'); }}>
      <label class="field key-field"><span class="field-label">Ticket key</span>
        <input value=${key} maxLength="6" onInput=${(e) => setKey(e.target.value.toUpperCase())} /></label>
      ${key !== info.key && html`<button class="btn small">Save key</button>`}
    </form>
    <p class="small">Write <code>${info.key}-12</code> in a commit message, pull request or branch name and it shows up on ticket #12. <code>Fixes ${info.key}-12</code> closes it when the commit reaches your main branch or the pull request is merged. An open pull request moves the ticket to Review, and a branch named like <code>${info.key.toLowerCase()}-12-header-fix</code> closes #12 when it’s merged.</p>
    ${info.github ? html`<div class="panel">
        <p class="small"><strong>Connected.</strong> In GitHub, open the repository → Settings → Webhooks → Add webhook, and fill in:</p>
        <dl class="kv">
          <div><dt>Payload URL</dt><dd><code class="copyable">${info.github.url}</code> <button class="link-btn small" onClick=${() => copyText(info.github.url)}>Copy</button></dd></div>
          <div><dt>Content type</dt><dd><code>application/json</code></dd></div>
          <div><dt>Secret</dt><dd><code class="copyable">${info.github.secret}</code> <button class="link-btn small" onClick=${() => copyText(info.github.secret)}>Copy</button></dd></div>
          <div><dt>Events</dt><dd>“Let me select individual events” → <em>Pushes</em> and <em>Pull requests</em></dd></div>
        </dl>
        <p class="small muted">Add the same webhook to every repository that belongs to this workspace.</p>
        <button class="btn ghost small danger" onClick=${() => { if (confirm('Disconnect GitHub? Existing links on tickets stay.')) save({ github: 'disconnect' }, 'Disconnected'); }}>Disconnect</button>
      </div>`
      : html`<p><button class="btn" onClick=${() => save({ github: 'connect' })}><${Icon} name="git-pull-request" size=${15} /> Connect GitHub</button></p>`}
  </div>`;
}

function Webhooks() {
  const [list, setList] = useState(null);
  const [url, setUrl] = useState('');
  const load = () => get('/webhooks').then((r) => setList(r.webhooks), () => {});
  useEffect(() => { load(); }, []);
  const add = async (e) => {
    e.preventDefault();
    try { await post('/webhooks', { url }); setUrl(''); load(); toast('Webhook added'); } catch (err) { toast(err.message, 'error'); }
  };
  return html`<div class="form">
    ${list?.length ? html`<ul class="plain-list">${list.map((h) => html`<li key=${h.id}>
      <${Icon} name="webhook" size=${15} /><code class="url-cell" title=${h.url}>${h.url}</code>
      <span class=${'muted small' + (h.last_status && (h.last_status < 200 || h.last_status >= 300) ? ' late' : '')}>
        ${h.last_at ? `Last: ${h.last_status || 'failed'}` : 'Not used yet'}</span>
      <span class="grow"></span>
      ${!/slack\.com|discord/.test(h.url) && html`<button class="link-btn small" onClick=${() => copyText(h.secret, 'Signing secret copied')}>Copy secret</button>`}
      <button class="btn ghost small danger" onClick=${async () => { await del(`/webhooks/${h.number}`); load(); }}>Remove</button>
    </li>`)}</ul>` : null}
    <form class="row gap" onSubmit=${add}>
      <input class="grow" type="url" required placeholder="https://hooks.slack.com/services/…" value=${url} onInput=${(e) => setUrl(e.target.value)} />
      <button class="btn">Add webhook</button>
      ${list?.length ? html`<button type="button" class="btn ghost" onClick=${() => post('/webhooks/test').then(() => { toast('Sent a test event'); setTimeout(load, 1500); })}>Send test</button>` : null}
    </form>
  </div>`;
}

function Tokens() {
  const [list, setList] = useState(null);
  const [fresh, setFresh] = useState(null);
  const load = () => get('/tokens').then((r) => setList(r.tokens), () => {});
  useEffect(() => { load(); }, []);
  const make = async () => {
    const name = prompt('What’s this token for?', 'Script');
    if (name === null) return;
    try { const r = await post('/tokens', { name }); setFresh(r); load(); } catch (e) { toast(e.message, 'error'); }
  };
  const ws = workspace();
  return html`<div class="form">
    ${list?.length ? html`<ul class="plain-list">${list.map((t) => html`<li key=${t.id}>
      <${Icon} name="key-round" size=${15} /><strong dir="auto">${t.name}</strong>
      <span class="muted small">made ${fullDate(t.created_at)}${t.last_used_at ? `, last used ${fullDate(t.last_used_at)}` : ', never used'}</span>
      <span class="grow"></span>
      <button class="btn ghost small danger" onClick=${async () => { if (confirm(`Revoke “${t.name}”? Anything using it stops working.`)) { await del(`/tokens/${t.id}`); load(); } }}>Revoke</button>
    </li>`)}</ul>` : null}
    ${fresh && html`<div class="panel">
      <p class="small"><strong>Copy this token now.</strong> It won’t be shown again.</p>
      <div class="link-box"><input readonly value=${fresh.token} onFocus=${(e) => e.target.select()} />
        <button class="btn small" onClick=${() => copyText(fresh.token, 'Token copied')}><${Icon} name="copy" size=${14} /> Copy</button></div>
      <p class="small">Try it:</p>
      <pre class="snippet">curl -H "Authorization: Bearer ${fresh.token}" \
  "${location.origin}/api/tickets?ws=${ws?.id}&q=status:open"</pre>
    </div>`}
    <p><button class="btn" onClick=${make}><${Icon} name="plus" size=${15} /> Make a token</button>
      <span class="muted small"> Workspace id for <strong>${ws?.name}</strong>: <code>${ws?.id}</code>. See “API” in the README.</span></p>
  </div>`;
}

// ---------- feedback button ----------

function FeedbackButton() {
  const [w, setW] = useState(null);
  const [origins, setOrigins] = useState('');
  const load = (r) => { setW(r); setOrigins(r.settings.origins.join('\n')); };
  useEffect(() => { get('/widget').then(load, () => {}); }, [workspace()?.id]);
  if (!w) return null;
  const save = async (body, msg) => {
    try { load(await patch('/widget', body)); if (msg) toast(msg); } catch (e) { toast(e.message, 'error'); }
  };
  const on = w.settings.enabled && w.key;
  const snippet = w.key ? `<script src="${location.origin}/widget.js" data-bench="${w.key}" async></script>` : '';
  return html`<div class="form">
    <label class="check-row"><input type="checkbox" checked=${on} onChange=${(e) => save({ enabled: e.target.checked }, e.target.checked ? 'Feedback button is on' : 'Feedback button is off')} />
      <span><strong>Show a feedback button on your site</strong><br /><span class="muted small">Visitors (or you, your partner, a client) click it, mark up a screenshot and send a note. It arrives here as a Feedback ticket with the page, browser and any page errors.</span></span></label>
    ${on && html`
      <div class="claude-url"><span class="field-label">Add this to your site, just before <code>${'</body>'}</code></span>
        <div class="link-box"><input readonly value=${snippet} onFocus=${(e) => e.target.select()} />
          <button class="btn small" onClick=${() => copyText(snippet, 'Snippet copied')}><${Icon} name="copy" size=${14} /> Copy</button>
          <a class="btn small" href=${`/feedback-test.html?key=${w.key}`} target="_blank" rel="noopener"><${Icon} name="external-link" size=${14} /> Try it</a></div></div>
      <div class="field-grid">
        <label class="field"><span class="field-label">Button text</span>
          <input value=${w.settings.label} maxLength="30" onChange=${(e) => save({ label: e.target.value }, 'Saved')} /></label>
        <label class="field"><span class="field-label">Corner</span>
          <select value=${w.settings.position} onChange=${(e) => save({ position: e.target.value }, 'Saved')}>
            <option value="right">Bottom right</option><option value="left">Bottom left</option></select></label>
        <label class="field"><span class="field-label">Colour</span>
          <input type="color" value=${w.settings.color} onChange=${(e) => save({ color: e.target.value }, 'Saved')} /></label>
      </div>
      <label class="field"><span class="field-label">Sites allowed to use it</span>
        <textarea rows="3" value=${origins} onInput=${(e) => setOrigins(e.target.value)} placeholder="https://microbrands.store"></textarea>
        <span class="hint">One per line. Your site (${w.site_url || 'set it above'}) is always included; add staging or preview addresses here.</span></label>
      <div class="row gap">
        <button class="btn small" onClick=${() => save({ origins: origins.split('\n').filter((x) => x.trim() && x.trim() !== new URL(w.site_url || 'https://x.invalid').origin) }, 'Saved')}>Save sites</button>
        <button class="btn ghost small" onClick=${() => { if (confirm('Make a new key? The old snippet stops working until you update your site.')) save({ rotate: true }, 'New key made. Update the snippet on your site.'); }}>New key</button>
      </div>`}
  </div>`;
}

// ---------- Claude ----------

function Claude() {
  const [list, setList] = useState(null);
  const load = () => get('/connections').then((r) => setList(r.connections), () => {});
  useEffect(() => { load(); }, []);
  const url = `${location.origin}/mcp`;
  const disconnect = async (g) => {
    if (!confirm(`Disconnect ${g.client_name}? It loses access to Bench straight away.`)) return;
    await del(`/connections/${g.id}`);
    load();
    toast('Disconnected');
  };
  return html`<div class="form">
    <div class="claude-url"><span class="field-label">Connector URL</span>
      <div class="link-box"><input readonly value=${url} onFocus=${(e) => e.target.select()} />
        <button class="btn small" onClick=${() => copyText(url, 'URL copied')}><${Icon} name="copy" size=${14} /> Copy</button></div></div>
    <p class="small"><a href="#/connect-claude">Step-by-step setup page</a></p>
    <details class="howto" open=${list && !list.length}>
      <summary>Set it up in Claude</summary>
      <ol class="small">
        <li>In Claude (web or desktop), open <strong>Settings → Connectors</strong> and choose <strong>Add custom connector</strong>.</li>
        <li>Name it <strong>Bench</strong>, paste the URL above, and add it.</li>
        <li>Click <strong>Connect</strong>. Sign in to Bench if asked, and choose <strong>Allow</strong>.</li>
        <li>That’s it: it works in Claude on your phone and in Claude Code too. Try “What’s on my plate in Bench?”</li>
      </ol>
      <p class="small">Claude Code on its own: <code>claude mcp add --transport http bench ${url}</code>, then run <code>/mcp</code> in Claude Code to sign in.</p>
      <p class="small muted">Claude acts as you: tickets it creates or changes show as “you (via Claude)” in the activity feed. It can’t change your password, settings or members. To hand Claude a ticket, assign it to Claude and say “pick up my Claude tickets”.</p>
    </details>
    ${list?.length ? html`<h3 class="sub-h">Connected</h3><ul class="plain-list">${list.map((g) => html`<li key=${g.id}>
      <${Icon} name="plug" size=${15} /><strong dir="auto">${g.client_name}</strong>
      <span class="muted small">connected ${fullDate(g.created_at)}${g.active_at ? `, last used ${fullDate(g.active_at)}` : ''}</span>
      <span class="grow"></span>
      <button class="btn ghost small danger" onClick=${() => disconnect(g)}>Disconnect</button>
    </li>`)}</ul>` : null}
  </div>`;
}

// ---------- import ----------

// Small CSV reader: quoted fields, commas and newlines inside quotes.
export function parseCsv(text) {
  const rows = [];
  let row = [];
  let field = '';
  let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) {
      if (ch === '"' && text[i + 1] === '"') { field += '"'; i++; }
      else if (ch === '"') q = false;
      else field += ch;
    } else if (ch === '"') q = true;
    else if (ch === ',' || ch === ';' && !text.slice(0, 200).includes(',')) { row.push(field); field = ''; }
    else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field); field = '';
      if (row.some((x) => x !== '')) rows.push(row);
      row = [];
    } else field += ch;
  }
  row.push(field);
  if (row.some((x) => x !== '')) rows.push(row);
  return rows;
}

const STATUS_WORDS = {
  new: 'new', open: 'todo', todo: 'todo', 'to do': 'todo', backlog: 'new', 'not started': 'todo', doing: 'doing', 'in progress': 'doing',
  started: 'doing', review: 'review', 'in review': 'review', done: 'done', closed: 'done', complete: 'done', completed: 'done',
  resolved: 'done', "won't do": 'wontdo', wontdo: 'wontdo', cancelled: 'wontdo', canceled: 'wontdo',
};
const COLS = {
  title: ['title', 'name', 'summary', 'task', 'task name', 'subject'],
  body: ['description', 'body', 'notes', 'details'],
  status: ['status', 'state', 'section/column', 'list', 'column'],
  kind: ['kind', 'type', 'issue type'],
  priority: ['priority'],
  assignee: ['assignee', 'assigned to', 'owner', 'assignee email'],
  tags: ['tags', 'labels', 'label'],
  due_date: ['due', 'due date', 'due_date', 'deadline', 'due on'],
  page_url: ['url', 'page', 'link', 'page_url'],
};

export function csvToTickets(text) {
  const rows = parseCsv(text.replace(/^\ufeff/, ''));
  if (rows.length < 2) return [];
  const head = rows[0].map((h) => h.trim().toLowerCase());
  const col = Object.fromEntries(Object.entries(COLS).map(([k, names]) => [k, head.findIndex((h) => names.includes(h))]));
  if (col.title < 0) throw new Error('The CSV needs a “title” (or “name”) column');
  const val = (r, k) => (col[k] >= 0 ? String(r[col[k]] ?? '').trim() : '');
  return rows.slice(1).filter((r) => val(r, 'title')).map((r) => {
    const due = val(r, 'due_date');
    const d = due && !Number.isNaN(Date.parse(due)) ? new Date(Date.parse(due) + 12 * 3600e3).toISOString().slice(0, 10) : null;
    const kind = val(r, 'kind').toLowerCase();
    const pri = val(r, 'priority').toLowerCase();
    return {
      title: val(r, 'title'),
      body: val(r, 'body'),
      status: STATUS_WORDS[val(r, 'status').toLowerCase()] || 'new',
      kind: ['feedback', 'bug', 'feature', 'task'].includes(kind) ? kind : kind === 'story' || kind === 'enhancement' ? 'feature' : 'task',
      priority: ['urgent', 'high', 'normal', 'low'].includes(pri) ? pri : pri === 'highest' ? 'urgent' : pri === 'medium' ? 'normal' : pri === 'lowest' ? 'low' : 'normal',
      assignee: val(r, 'assignee') || undefined,
      tags: val(r, 'tags').replace(/[,;|]/g, ' '),
      due_date: d,
      page_url: val(r, 'page_url'),
    };
  });
}

function Import() {
  const [pending, setPending] = useState(null);
  const [busy, setBusy] = useState(false);
  const ws = workspace();
  const pick = async (e) => {
    const file = e.target.files[0];
    e.target.value = '';
    if (!file) return;
    try {
      const text = await file.text();
      if (/\.json$/i.test(file.name) || text.trim().startsWith('{')) {
        const data = JSON.parse(text);
        setPending({ name: file.name, data, summary: `${plural((data.tickets || []).length, 'ticket')}, ${plural((data.specs || []).length, 'spec')}, ${plural((data.milestones || []).length, 'milestone')}, ${plural((data.demos || []).length, 'demo')}` });
      } else {
        const tickets = csvToTickets(text);
        if (!tickets.length) throw new Error('No rows with a title found in that file');
        setPending({ name: file.name, data: { tickets }, summary: plural(tickets.length, 'ticket') });
      }
    } catch (err) { toast(err.message, 'error'); }
  };
  const go = async () => {
    setBusy(true);
    try {
      const r = await post('/import', pending.data);
      setPending(null);
      await refreshLists();
      setState((s) => ({ tick: s.tick + 1 }));
      const c = r.counts;
      toast(`Imported ${plural(c.tickets, 'ticket')}${c.specs ? `, ${plural(c.specs, 'spec')}` : ''}${c.comments ? `, ${plural(c.comments, 'comment')}` : ''}`);
    } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  };
  return html`<div class="form">
    <p class="small">Bring in a Bench backup (from any workspace), or a CSV from a spreadsheet, Trello, Asana, Jira and the like.
      A CSV needs a <code>title</code> column; <code>description</code>, <code>status</code>, <code>type</code>, <code>priority</code>,
      <code>assignee</code> (email or name), <code>tags</code>, <code>due</code> and <code>url</code> are used when present.</p>
    ${pending ? html`<div class="panel row gap">
        <span class="grow small"><strong>${pending.name}</strong>: ${pending.summary}, into <strong>${ws?.name}</strong>.</span>
        <button class="btn primary small" disabled=${busy} onClick=${go}>${busy ? 'Importing…' : 'Import'}</button>
        <button class="btn ghost small" onClick=${() => setPending(null)}>Cancel</button></div>`
      : html`<p><label class="btn"><${Icon} name="file-up" size=${15} /> Choose a file (.json or .csv)
          <input type="file" accept=".json,.csv,text/csv,application/json" hidden onChange=${pick} /></label></p>`}
  </div>`;
}

function LinkBox({ link, note }) {
  if (!link) return null;
  return html`<div class="link-box">
    <input readonly value=${link.url} onFocus=${(e) => e.target.select()} aria-label="Link" />
    <button class="btn small" onClick=${() => copyText(link.url, 'Link copied')}><${Icon} name="copy" size=${14} /> Copy</button>
    <p class="hint">${note} Expires ${fullDate(link.expires_at)}.</p>
  </div>`;
}

// For the person who runs this Bench (ADMIN_EMAILS): what has gone wrong lately, grouped.
function ErrorsSection() {
  const [rows, setRows] = useState(null);
  const [open, setOpen] = useState(null);
  const load = () => get('/errors').then((r) => setRows(r.errors), () => setRows([]));
  useEffect(() => { load(); }, []);
  const clear = async (id) => { await del('/errors/' + id).catch(() => {}); load(); };
  return html`<${Section} id="errors" title="Errors" lead="Unexpected failures from the server, the Claude connector and people’s browsers, grouped by what went wrong. Only you can see this.">
    ${rows === null ? html`<p class="muted small">Loading…</p>` : !rows.length ? html`<p class="muted small">Nothing has gone wrong lately.</p>` : html`<div class="list">
      ${rows.map((e) => html`<div class="trow" key=${e.id} style="flex-wrap:wrap;gap:6px 12px">
        <span class="muted small" style="min-width:3.5em">${e.count}×</span>
        <span class="grow" dir="auto" style="min-width:12em"><strong>${e.message}</strong><br /><span class="muted small">${e.source}${e.path ? ' · ' + e.path : ''}${e.release ? ' · ' + e.release : ''} · last ${fullDate(e.last_at)}</span></span>
        ${e.stack ? html`<button class="btn ghost small" onClick=${() => setOpen(open === e.id ? null : e.id)}>${open === e.id ? 'Hide' : 'Details'}</button>` : null}
        <button class="btn ghost small" onClick=${() => clear(e.id)} title="Remove it; it comes back if it happens again">Clear</button>
        ${open === e.id ? html`<pre style="flex-basis:100%;white-space:pre-wrap;font-size:12px;margin:0;overflow:auto">${e.stack}</pre>` : null}
      </div>`)}
    </div>`}
  <//>`;
}

// ---------- delete workspace ----------

// Owner only. Says exactly what goes, and the button stays off until the name is typed.
function DeleteWorkspace() {
  const st = useStore();
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const ws = workspace();
  const close = () => { setOpen(false); setInfo(null); setTyped(''); setError(null); };
  const start = async () => {
    setOpen(true);
    try { setInfo(await get(`/workspaces/${ws.id}/delete-info`)); } catch (e) { setError(e); }
  };
  const lost = info && [
    ['ticket', info.tickets], ['comment', info.comments], ['spec', info.specs], ['spec revision', info.revisions], ['demo', info.demos],
    ['screen or file', info.files], ['milestone', info.milestones], ['saved view', info.views], ['ticket template', info.templates],
    ['webhook', info.webhooks], ['unused invite link', info.invites],
  ].filter(([, n]) => n).map(([w, n]) => plural(n, w));
  const extras = info ? [info.github && 'its GitHub connection', info.feedback_button && 'its feedback button key'].filter(Boolean) : [];
  const remove = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const s = await api(`/workspaces/${ws.id}`, { method: 'DELETE', body: { confirm_name: typed } });
      close();
      toast(`Deleted ${ws.name}`);
      await afterWorkspaceDeleted(s, ws.id);
    } catch (err) { setError(err); setBusy(false); }
  };
  if ((st.session.workspaces || []).length < 2) {
    return html`<p class="small muted">This is your only workspace, so it can’t be deleted. Make another one first (the Bench menu at the top left → New workspace).</p>`;
  }
  return html`<div>
    <button class="btn danger" onClick=${start}><${Icon} name="trash-2" size=${15} /> Delete workspace…</button>
    ${open && html`<${Modal} title=${`Delete ${ws.name}?`} onClose=${close}>
      <form class="form" onSubmit=${remove}>
        ${!info && !error && html`<p class="muted small">Counting what’s in it…</p>`}
        ${info && html`<div>
          <p>This permanently deletes <strong dir="auto">${info.name}</strong> and everything in it: ${lost.length ? lost.join(', ') : 'nothing but the workspace itself'}${extras.length ? `, and ${extras.join(' and ')}` : ''}. Uploaded files and screens are removed from storage too.</p>
          <p>${info.members
            ? `${plural(info.members, 'other person', 'other people')} will lose access to it.${info.stranded ? ` ${plural(info.stranded, 'of them has', 'of them have')} no other workspace, so each gets a new empty one.` : ''}`
            : 'You’re the only person in it.'}
            Your API tokens and Claude connection aren’t affected. Download a backup from Backup below first if you might want any of it.</p>
          <p><strong>This can’t be undone.</strong></p>
          <label class="field"><span class="field-label">Type <strong dir="auto">${info.name}</strong> to confirm</span>
            <input dir="auto" autoFocus autocomplete="off" value=${typed} onInput=${(e) => setTyped(e.target.value)} /></label>
        </div>`}
        <${ErrorNote} error=${error} />
        <div class="form-actions">
          <button class="btn danger" disabled=${!info || busy || typed.trim() !== info.name.trim()}>Delete this workspace for good</button>
          <button type="button" class="btn ghost" onClick=${close}>Cancel</button>
        </div>
      </form>
    <//>`}
  </div>`;
}

// ---------- delete account ----------

// Lists what happens to each workspace; the button stays off until the email is typed.
function DeleteAccount() {
  const [open, setOpen] = useState(false);
  const [info, setInfo] = useState(null);
  const [typed, setTyped] = useState('');
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const close = () => { setOpen(false); setInfo(null); setTyped(''); setError(null); };
  const start = async () => {
    setOpen(true);
    try { setInfo(await get('/account/delete-info')); } catch (e) { setError(e); }
  };
  const remove = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      await api('/account', { method: 'DELETE', body: { confirm_email: typed } });
      clearDrafts();
      try { for (const k of await caches.keys()) await caches.delete(k); } catch { /* no cache API */ }
      setState(signedOutState);
      location.hash = '#/';
    } catch (err) { setError(err); setBusy(false); }
  };
  const group = (action) => (info?.workspaces || []).filter((w) => w.action === action);
  return html`<div>
    <button class="btn danger" onClick=${start}><${Icon} name="trash-2" size=${15} /> Delete account…</button>
    ${open && html`<${Modal} title="Delete your account?" onClose=${close}>
      <form class="form" onSubmit=${remove}>
        ${!info && !error && html`<p class="muted small">Checking your workspaces…</p>`}
        ${info && html`<div>
          ${group('delete').length ? html`<p>Deleted with everything in them, because you’re the only person there:
            <strong dir="auto">${group('delete').map((w) => w.name).join(', ')}</strong>.</p>` : null}
          ${group('handover').length ? html`<p>You leave, and the person who joined earliest becomes owner:
            ${group('handover').map((w, i) => html`${i ? ', ' : ''}<strong dir="auto">${w.name}</strong> (${w.new_owner})`)}.</p>` : null}
          ${group('leave').length ? html`<p>You leave: <strong dir="auto">${group('leave').map((w) => w.name).join(', ')}</strong>.</p>` : null}
          <p>What you wrote in workspaces that stay (tickets, comments, spec revisions, sign-offs) stays there, no longer under your name.
            Your sign-in, API tokens, Claude connection, notifications and unused invite links are removed. Download a backup of each workspace first if you might want it.</p>
          <p><strong>This can’t be undone.</strong></p>
          <label class="field"><span class="field-label">Type <strong>${info.email}</strong> to confirm</span>
            <input type="email" autoFocus autocomplete="off" value=${typed} onInput=${(e) => setTyped(e.target.value)} /></label>
        </div>`}
        <${ErrorNote} error=${error} />
        <div class="form-actions">
          <button class="btn danger" disabled=${!info || busy || typed.trim().toLowerCase() !== info.email.toLowerCase()}>Delete my account for good</button>
          <button type="button" class="btn ghost" onClick=${close}>Cancel</button>
        </div>
      </form>
    <//>`}
  </div>`;
}

export function SettingsPage({ route }) {
  const st = useStore();
  const section = route?.query.get('s');
  useEffect(() => {
    if (!section) return;
    setTimeout(() => document.getElementById('set-' + section)?.scrollIntoView({ block: 'start' }), 120);
  }, [section]);
  const user = st.session.user;
  const s = settings();
  const [ws, setWs] = useState({ workspace_name: s.workspace_name, site_url: s.site_url });
  const [acct, setAcct] = useState({ name: user.name, email: user.email });
  const [pw, setPw] = useState({ current_password: '', new_password: '' });
  const [invite, setInvite] = useState(null);
  const [inviteEmail, setInviteEmail] = useState('');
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
  const people = members().filter((m) => m.kind !== 'agent');
  const agents = members().filter((m) => m.kind === 'agent');
  const removeBtn = (m) => user.role === 'owner' && html`<button class="btn ghost danger small" onClick=${() => {
    if (confirm(`Remove ${m.name} from ${s.workspace_name}? Their tickets and comments stay.`)) run(() => del(`/members/${m.id}`), 'Removed');
  }}>Remove</button>`;
  // Same order and conditions as the sections below.
  const nav = [['workspace', 'Workspace'], ['people', 'People'], ['account', 'Your account'], !isApp && ['appearance', 'Appearance'],
    ['notifications', 'Notifications'], ['templates', 'Ticket templates'], ['feedback', 'Feedback button'], ['claude', 'Claude and other apps'],
    ['github', 'GitHub'], ['webhooks', 'Webhooks'], ['api', 'API tokens'], ['import', 'Import'], ['bookmarklet', 'Send pages to Bench'],
    ['keyboard', 'Keyboard'], ['backup', 'Backup'], user.role === 'owner' && ['delete', 'Delete workspace'], st.session.is_admin && ['errors', 'Errors']].filter(Boolean);
  const current = section || nav[0][0];

  return html`<div class="page settings-page">
    <header class="page-head"><h1>Settings</h1></header>
    <div class="settings-layout">
    <nav class="settings-nav" aria-label="Settings sections">
      ${nav.map(([id, label]) => html`<a key=${id} href=${'#/settings?s=' + id} aria-current=${id === current ? 'true' : undefined}
        onClick=${() => document.getElementById('set-' + id)?.scrollIntoView({ block: 'start' })}>${label}</a>`)}
    </nav>
    <div class="settings-main">

    <${Section} id="workspace" title=${`Workspace: ${s.workspace_name}`} lead="Switch or add workspaces from the Bench menu at the top left.">
      <form class="form" onSubmit=${(e) => { e.preventDefault(); run(() => patch('/settings', ws), 'Workspace saved'); }}>
        <div class="field-grid">
          <label class="field"><span class="field-label">Name</span>
            <input dir="auto" value=${ws.workspace_name} onInput=${(e) => setWs({ ...ws, workspace_name: e.target.value })} /></label>
          <label class="field"><span class="field-label">Your site</span>
            <input type="url" value=${ws.site_url} onInput=${(e) => setWs({ ...ws, site_url: e.target.value })} />
            <span class="hint">Optional. New demos can load this site’s stylesheet.</span></label>
        </div>
        <div class="form-actions"><button class="btn">Save workspace</button></div>
      </form>
    <//>

    <${Section} id="people" title="People" lead=${`Invites add someone to ${s.workspace_name} only, not your other workspaces. Links work once and expire after 7 days.`}>
      <h3 class="sub-h">Members</h3>
      <ul class="people">
        ${people.map((m) => html`<li key=${m.id} class=${m.disabled ? 'disabled' : ''}>
          <${Avatar} id=${m.id} size=${30} />
          <span class="person"><strong dir="auto">${m.name}${m.id === user.id ? ' (you)' : ''}</strong>
            <span class="muted small">${m.email}${m.role === 'owner' ? ', owner' : ''}</span></span>
          ${m.id !== user.id && !m.disabled && html`<span class="row gap">
            ${st.session.auth?.password && html`<button class="btn ghost small" onClick=${async () => { const r = await run(() => post(`/members/${m.id}/reset`)); if (r) setReset({ ...r, name: m.name }); }}>
              <${Icon} name="key-round" size=${14} /> Reset link</button>`}
            ${removeBtn(m)}
          </span>`}
        </li>`)}
      </ul>
      ${(agents.length || user.role === 'owner') && html`<h3 class="sub-h">Agents</h3>`}
      ${agents.length ? html`<ul class="people">
        ${agents.map((m) => html`<li key=${m.id} class=${m.disabled ? 'disabled' : ''}>
          <${Avatar} id=${m.id} size=${30} />
          <span class="person"><span class="row gap"><strong dir="auto">${m.name}</strong><span class="tag">Agent</span></span>
            <span class="muted small">Assign tickets to Claude, then ask Claude to pick them up through the connector.</span></span>
          ${!m.disabled && removeBtn(m)}
        </li>`)}
      </ul>` : user.role === 'owner' && html`<p class="small">
        <button class="link-btn" onClick=${() => run(() => post('/members/claude'), 'Claude added')}>Add Claude to this workspace</button>
        <span class="muted"> so tickets can be assigned to it.</span></p>`}
      ${reset && html`<div class="panel"><p class="small">Password reset link for <strong>${reset.name}</strong>:</p>
        <${LinkBox} link=${reset} note="Anyone with this link can set a new password for that account." /></div>`}
      <form class="form invite-form" onSubmit=${async (e) => {
        e.preventDefault();
        const to = inviteEmail.trim();
        const r = await run(() => post('/invites', to ? { email: to } : {}));
        if (!r) return;
        setInvite(r);
        loadInvites();
        if (!to) return;
        setInviteEmail('');
        toast(r.emailed ? `Invite sent to ${r.email}` : r.email_configured ? 'The email didn’t go out. Copy the link below and send it yourself.'
          : 'Email isn’t set up on this server. Copy the link below and send it yourself.', r.emailed ? undefined : 'error');
      }}>
        <label class="field"><span class="field-label">Invite by email</span>
          <input type="email" autocomplete="off" placeholder="name@example.com" value=${inviteEmail} onInput=${(e) => setInviteEmail(e.target.value)} /></label>
        <div class="form-actions">
          <button class="btn primary"><${Icon} name="mail" size=${15} /> ${inviteEmail.trim() ? 'Send invite' : 'Make an invite link'}</button>
          <span class="hint">Leave the email empty to just make a link you can copy.</span>
        </div>
      </form>
      <${LinkBox} link=${invite} note="Whoever opens this link can create an account." />
      ${pending.length ? html`<details class="pending-invites"><summary>${pending.length} unused link${pending.length === 1 ? '' : 's'}</summary>
        <ul>${pending.map((i) => html`<li key=${i.id}><span class="small">${i.kind === 'reset' ? 'Password reset' : 'Invite'}, expires ${fullDate(i.expires_at)}</span>
          <button class="link-btn small" onClick=${() => run(() => del(`/invites/${i.id}`), 'Link cancelled').then(loadInvites)}>Cancel it</button></li>`)}</ul>
      </details>` : null}
    <//>

    <${Section} id="account" title="Your account">
      <form class="form" onSubmit=${(e) => { e.preventDefault(); run(() => patch('/me', acct), 'Saved'); }}>
        <div class="field-grid">
          <label class="field"><span class="field-label">Name</span><input dir="auto" value=${acct.name} onInput=${(e) => setAcct({ ...acct, name: e.target.value })} /></label>
          <label class="field"><span class="field-label">Email</span><input type="email" value=${acct.email} onInput=${(e) => setAcct({ ...acct, email: e.target.value })} /></label>
        </div>
        <div class="form-actions"><button class="btn">Save</button></div>
      </form>
      ${st.session.auth?.password ? html`<form class="form" onSubmit=${async (e) => {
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
      </form>` : html`<p class="small muted">You sign in with Google or a code sent to this email. There’s no password to remember.</p>`}
      <${DeleteAccount} />
    <//>

    ${!isApp && html`<${Section} id="appearance" title="Appearance" lead="Auto follows this device’s light or dark setting. Saved on this device.">
      <${Appearance} />
    <//>`}

    <${Section} id="notifications" title="Notifications" lead="Your Inbox always collects mentions, assignments, and replies on tickets you opened or own. Choose what also reaches your phone or email.">
      <${Notifications} />
    <//>

    <${Section} id="templates" title="Ticket templates" lead=${`Starting points on the New ticket form in ${s.workspace_name}. A ticket’s “More” menu can save it as a template too.`}>
      <${Templates} />
    <//>

    <${Section} id="feedback" title="Feedback button" lead=${`Collect feedback straight from ${s.workspace_name}’s website.`}>
      <${FeedbackButton} />
    <//>

    <${Section} id="claude" title="Claude and other apps" lead="Connect Bench to Claude so you can ask about your tickets, and let Claude create, update and comment on them, including from Claude Code while it works on your code.">
      <${Claude} />
    <//>

    <${Section} id="github" title="GitHub" lead=${`Link commits and pull requests to tickets in ${s.workspace_name}.`}>
      <${GitHub} />
    <//>

    <${Section} id="webhooks" title="Webhooks" lead=${`Post every change in ${s.workspace_name} to another service. Slack and Discord webhook URLs get readable messages; anything else gets JSON signed with the hook’s secret (header X-Bench-Signature).`}>
      <${Webhooks} />
    <//>

    <${Section} id="api" title="API tokens" lead="For your own scripts. A token acts as you, in every workspace you’re in. Send it as “Authorization: Bearer …”.">
      <${Tokens} />
    <//>

    <${Section} id="import" title="Import" lead=${`Adds to ${s.workspace_name}; nothing is replaced.`}>
      <${Import} />
    <//>

    <${Section} id="bookmarklet" title="Send pages to Bench" lead=${`Drag this button to your bookmarks bar. On any web page, click it to start a feedback ticket in ${s.workspace_name} with that page filled in.`}>
      <p><a class="btn bookmarklet" href=${bookmarklet} onClick=${(e) => { e.preventDefault(); toast('Drag it to your bookmarks bar instead of clicking'); }}>
        <${Icon} name="bookmark" size=${15} /> Send to Bench</a></p>
      <p class="muted small">${st.session.capture_enabled
        ? 'Page capture is on: tickets with a page URL get a “Capture page” button.'
        : 'Page capture is off. To screenshot pages straight from Bench, follow “Capture pages” in the README.'}</p>
    <//>

    <${Section} id="keyboard" title="Keyboard">
      <p class="small">Press <kbd>?</kbd> anywhere for every shortcut, and <kbd>Ctrl</kbd>/<kbd>⌘</kbd> <kbd>K</kbd> to jump anywhere.</p>
      <p><button class="btn small" onClick=${() => setState({ shortcuts: true })}><${Icon} name="keyboard" size=${14} /> Show shortcuts</button></p>
    <//>

    <${Section} id="backup" title="Backup" lead=${`A JSON file with every ticket, comment, spec revision, sign-off, demo, milestone, link, saved view, template and activity entry in ${s.workspace_name}, plus the names and sizes of its files. The files themselves (screens, images, attachments) aren’t in it: download the ones you need from their tickets.`}>
      <p><a class="btn" href=${`/api/export?ws=${workspace()?.id}`} download><${Icon} name="download" size=${15} /> Download backup</a></p>
    <//>

    ${user.role === 'owner' && html`<${Section} id="delete" title="Delete workspace" lead=${`Deletes ${s.workspace_name} and everything in it for everyone. Only the owner sees this.`}>
      <${DeleteWorkspace} />
    <//>`}

    ${st.session.is_admin && html`<${ErrorsSection} />`}

    <p class="page-foot"><button class="btn ghost" onClick=${async () => {
      if (isApp) await disableAppPush();
      await post('/logout');
      clearDrafts();
      // Don't leave cached pages behind on a shared computer.
      try { for (const k of await caches.keys()) await caches.delete(k); } catch { /* no cache API */ }
      setState(signedOutState);
      location.hash = '#/tickets';
    }}>
      <${Icon} name="log-out" size=${15} /> Sign out</button></p>
    </div>
    </div>
  </div>`;
}
