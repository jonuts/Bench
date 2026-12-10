// One ticket (detail page) and the full "New ticket" form.

import { html, useEffect, useRef, useState } from 'preact';
import { del, get, makeThumbFor, patch, post, filePath } from '../api.js';
import { BOARD_STATUSES, KINDS, PRIORITIES, STATUSES, dueInfo, isClosed, kindOf, plural, shortDate, statusLabel } from '../format.js';
import {
  getState, go, me, pref, refreshTemplates, refreshViews, setPref, setState, settings, switchWorkspace, ticketsUrl, useStore, workspace,
} from '../store.js';
import {
  Avatar, Composer, Dial, DropVeil, ErrorNote, FileThumb, Icon, Loading, Markdown, MemberOptions, MentionArea,
  MilestoneOptions, REPEATS, SpecOptions, Thread, Time, nameOf, repeatLabel, toast, toggleTask, uploadAll, useAsync, useDropFiles,
  Sheet, useMarkup, usePasteImages,
} from '../ui.js';
import { NotFound } from './landing.js';
import { groupLabel, quickFields } from './tickets.js';

function autosize(el) {
  if (!el) return;
  el.style.height = 'auto';
  el.style.height = el.scrollHeight + 'px';
}

export function CaptureButton({ url, onCaptured, label = 'Capture page' }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  if (!getState().session?.capture_enabled) return null;
  const capture = async (device) => {
    setOpen(false);
    if (!/^https?:\/\//.test(url || '')) { toast('Add the page URL first (starting with https://)', 'error'); return; }
    setBusy(true);
    try {
      const r = await post('/capture', { url, device });
      const file = await makeThumbFor(r.file);
      await onCaptured(file);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`<span class="menu-wrap">
    <button type="button" class="btn ghost small" disabled=${busy} onClick=${() => setOpen(!open)} aria-expanded=${open}>
      <${Icon} name="camera" size=${14} /> ${busy ? 'Capturing…' : label}</button>
    ${open && html`<div class="menu" role="menu">
      <button role="menuitem" onClick=${() => capture('desktop')}><${Icon} name="monitor" size=${15} /> Desktop, full page</button>
      <button role="menuitem" onClick=${() => capture('mobile')}><${Icon} name="smartphone" size=${15} /> Phone, full page</button>
    </div>`}
  </span>`;
}

function TitleField({ value, onSave }) {
  const [v, setV] = useState(value);
  const ref = useRef();
  useEffect(() => setV(value), [value]);
  useEffect(() => autosize(ref.current), [v]);
  const commit = () => {
    const t = v.trim();
    if (!t) { setV(value); return; }
    if (t !== value) onSave(t);
  };
  return html`<textarea ref=${ref} class="title-input" rows="1" dir="auto" value=${v} aria-label="Title"
    onInput=${(e) => setV(e.target.value)} onBlur=${commit}
    onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); e.target.blur(); } if (e.key === 'Escape') { setV(value); e.target.blur(); } }}></textarea>`;
}

function Description({ value, onSave }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState(value);
  useEffect(() => {
    const f = () => { setV(value); setEditing(true); };
    addEventListener('bench:edit-description', f);
    return () => removeEventListener('bench:edit-description', f);
  }, [value]);
  const save = async () => {
    // Stay open on a failed save, so what was typed isn't lost.
    if ((await onSave(v)) !== false) setEditing(false);
  };
  if (!editing) {
    return html`<section class="desc">
      <${Markdown} src=${value} onToggleTask=${(n) => onSave(toggleTask(value, n))} empty=${html`<button class="placeholder-btn" onClick=${() => { setV(''); setEditing(true); }}>
        Add a description: what happened, what you expected, steps to see it</button>`} />
      ${value && html`<button class="link-btn edit-desc" onClick=${() => { setV(value); setEditing(true); }}><${Icon} name="pencil" size=${13} /> Edit</button>`}
    </section>`;
  }
  return html`<section class="desc editing">
    <${MentionArea} rows="8" value=${v} autoFocus onValue=${setV}
      onKeyDown=${(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); if (e.key === 'Escape') setEditing(false); }} />
    <div class="row gap"><button class="btn primary small" onClick=${save}>Save description</button>
      <button class="btn ghost small" onClick=${() => setEditing(false)}>Cancel</button>
      <span class="muted small">Markdown works. “- [ ] step” makes a checklist; #12 links a ticket; @name mentions someone.</span></div>
  </section>`;
}

// Status as five steps: passed ones solid, the current one lume, later ones outlined.
// Won't do sits outside the steps (set from More); clicking any step reopens it.
const STATUS_HINT = { new: 'Not looked at yet', todo: 'Ready to pick up', doing: 'Someone’s on it', review: 'Waiting for a look', done: 'Finished' };

function StatusSteps({ status, onSet }) {
  const at = BOARD_STATUSES.indexOf(status);
  const [sheet, setSheet] = useState(false);
  const label = status === 'wontdo' ? statusLabel('wontdo') : groupLabel(status);
  return html`<div class="steps-row">
    <div class="steps" role="group" aria-label="Status">
      ${BOARD_STATUSES.map((s, i) => html`<button type="button" key=${s} class=${'step' + (i < at ? ' passed' : i === at ? ' now' : '')}
        aria-current=${i === at ? 'step' : undefined} onClick=${() => { if (s !== status) onSet(s); }}><${Dial} status=${s} /> ${groupLabel(s)}</button>`)}
    </div>
    ${status === 'wontdo' && html`<span class="tag">${statusLabel('wontdo')}</span>`}
    <button type="button" class="status-pill" aria-haspopup="dialog" onClick=${() => setSheet(true)}>
      <${Dial} status=${status} /><span>${label}</span><${Icon} name="chevron-down" size=${15} /></button>
    ${sheet && html`<${Sheet} title="Status" onClose=${() => setSheet(false)}>
      <div class="sheet-list" role="radiogroup" aria-label="Status">
        ${BOARD_STATUSES.map((s) => html`<button type="button" key=${s} role="radio" aria-checked=${s === status} class=${s === status ? 'on' : ''}
          onClick=${() => { setSheet(false); if (s !== status) onSet(s); }}>
          <${Dial} status=${s} /><span class="sheet-text"><span>${groupLabel(s)}</span><span class="muted small">${STATUS_HINT[s]}</span></span>
          ${s === status ? html`<${Icon} name="check" size=${18} />` : null}</button>`)}
      </div><//>`}
  </div>`;
}

function Prop({ label, children }) {
  return html`<div class="prop"><span class="prop-label">${label}</span><div class="prop-value">${children}</div></div>`;
}

function TagsField({ value, onSave }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const commit = () => { if (v.trim().toLowerCase() !== value) onSave(v); };
  return html`<input class="prop-input" dir="auto" value=${v} placeholder="Add tags" onInput=${(e) => setV(e.target.value)}
    onBlur=${commit} onKeyDown=${(e) => { if (e.key === 'Enter') e.target.blur(); }} />`;
}

function UrlField({ value, onSave }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  return html`<div class="url-field">
    <input class="prop-input" type="url" value=${v} placeholder=${settings().site_url + '/…'} onInput=${(e) => setV(e.target.value)}
      onBlur=${() => { if (v.trim() !== value) onSave(v.trim()); }} onKeyDown=${(e) => { if (e.key === 'Enter') e.target.blur(); }} />
    ${value && /^https?:/.test(value) && html`<a class="icon-btn" href=${value} target="_blank" rel="noopener" title="Open page"><${Icon} name="external-link" size=${14} /></a>`}
  </div>`;
}

function Subtasks({ t, subtasks, onChanged }) {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const add = async () => {
    const body = quickFields(text.trim(), { status: 'todo', kind: 'task', parent_number: t.number });
    if (!body.title) return;
    setBusy(true);
    try {
      await post('/tickets', body);
      setText('');
      onChanged();
      refreshViews();
    } catch (e) { toast(e.message, 'error'); } finally { setBusy(false); }
  };
  const toggle = async (s) => {
    try {
      const r = await patch(`/tickets/${s.number}`, { status: isClosed(s.status) ? 'todo' : 'done' });
      if (r.next) toast(`Repeats: the next one is #${r.next.number}`);
      onChanged();
      refreshViews();
    } catch (e) { toast(e.message, 'error'); }
  };
  const done = subtasks.filter((x) => isClosed(x.status)).length;
  return html`<section class="block">
    <header class="block-head"><h2>Subtasks</h2>
      ${subtasks.length ? html`<span class="progress"><span class="bar"><span style=${{ width: Math.round((done / subtasks.length) * 100) + '%' }}></span></span>
        <span class="small">${done}/${subtasks.length}</span></span>` : null}</header>
    <div class="subtasks">
      ${subtasks.map((x) => html`<div class=${'subtask' + (isClosed(x.status) ? ' closed' : '')} key=${x.number}>
        <button class="subtask-check" onClick=${() => toggle(x)} title=${isClosed(x.status) ? 'Reopen' : 'Mark done'}
          aria-label=${`${isClosed(x.status) ? 'Reopen' : 'Mark done'} #${x.number}`}><${Dial} status=${x.status} /></button>
        <a href=${'#/t/' + x.number}><span class="trow-num">${x.number}</span> <span dir="auto">${x.title}</span></a>
        <span class="grow"></span>
        ${x.due_date && html`<span class="due">${shortDate(x.due_date)}</span>`}
        <${Avatar} id=${x.assignee_id} size=${20} showEmpty=${false} />
      </div>`)}
      <div class="quick-add compact-line">
        <${Icon} name="plus" size=${15} />
        <input dir="auto" placeholder="Add a subtask and press Enter" value=${text} disabled=${busy}
          onInput=${(e) => setText(e.target.value)} onKeyDown=${(e) => { if (e.key === 'Enter') add(); }} />
      </div>
    </div>
  </section>`;
}

const LINK_CHOICES = [
  ['blocked_by', 'Blocked by'],
  ['blocks', 'Blocks'],
  ['relates', 'Related to'],
  ['duplicates', 'Duplicate of'],
];

function linkLabel(l) {
  if (l.kind === 'blocks') return l.dir === 'out' ? 'Blocks' : 'Blocked by';
  if (l.kind === 'duplicates') return l.dir === 'out' ? 'Duplicate of' : 'Duplicated by';
  return 'Related to';
}

function Links({ t, links, onChanged }) {
  const [adding, setAdding] = useState(false);
  const [kind, setKind] = useState('blocked_by');
  const [num, setNum] = useState('');
  const [matches, setMatches] = useState([]);
  useEffect(() => {
    const q = num.trim().replace(/^#/, '');
    if (!q || /^\d+$/.test(q)) { setMatches([]); return undefined; }
    const timer = setTimeout(() => get('/tickets?q=' + encodeURIComponent(q)).then((r) => setMatches(r.tickets.filter((x) => x.number !== t.number).slice(0, 6)), () => {}), 200);
    return () => clearTimeout(timer);
  }, [num]);
  const add = async (n) => {
    const number = Number(String(n).replace('#', ''));
    if (!number) { toast('Type a ticket number, like 12', 'error'); return; }
    if (kind === 'duplicates' && !confirm(`Mark #${t.number} as a duplicate of #${number}? This closes #${t.number} as “Won’t do”.`)) return;
    try {
      await post(`/tickets/${t.number}/links`, { kind, number });
      setNum('');
      setMatches([]);
      setAdding(false);
      onChanged();
      refreshViews();
    } catch (e) { toast(e.message, 'error'); }
  };
  const remove = async (l) => {
    try { await del(`/links/${l.id}`); onChanged(); refreshViews(); } catch (e) { toast(e.message, 'error'); }
  };
  const groups = {};
  for (const l of links) (groups[linkLabel(l)] ||= []).push(l);
  if (!links.length && !adding) {
    return html`<p class="links-empty"><button class="link-btn small" onClick=${() => setAdding(true)}><${Icon} name="link-2" size=${13} /> Link another ticket (blocks, blocked by, related, duplicate)</button></p>`;
  }
  return html`<section class="block">
    <header class="block-head"><h2>Links</h2><span class="grow"></span>
      ${!adding && html`<button class="btn ghost small" onClick=${() => setAdding(true)}><${Icon} name="plus" size=${14} /> Link</button>`}</header>
    ${links.length ? html`<div class="link-groups">${Object.entries(groups).map(([label, items]) => html`<div class="link-group" key=${label}>
      <span class="link-kind">${label}</span>
      <ul>${items.map((l) => html`<li key=${l.id} class=${isClosed(l.status) ? 'closed' : ''}>
        <${Dial} status=${l.status} size=${14} /><a href=${'#/t/' + l.number}><span class="trow-num">${l.number}</span> <span dir="auto">${l.title}</span></a>
        ${label === 'Blocked by' && !isClosed(l.status) ? html`<span class="chip blocked">open</span>` : null}
        <button class="icon-btn" title="Remove link" onClick=${() => remove(l)}><${Icon} name="unlink" size=${14} /></button></li>`)}</ul>
    </div>`)}</div>` : null}
    ${adding && html`<form class="link-form" onSubmit=${(e) => { e.preventDefault(); add(num); }}>
      <select value=${kind} onChange=${(e) => setKind(e.target.value)} aria-label="Link type">
        ${LINK_CHOICES.map(([id, label]) => html`<option value=${id}>${label}</option>`)}</select>
      <span class="link-search">
        <input dir="auto" autoFocus placeholder="#12 or search titles" value=${num} onInput=${(e) => setNum(e.target.value)}
          onKeyDown=${(e) => { if (e.key === 'Escape') setAdding(false); }} />
        ${matches.length ? html`<ul class="mention-menu">${matches.map((m) => html`<li key=${m.number} onMouseDown=${(e) => { e.preventDefault(); add(m.number); }}>
          <${Dial} status=${m.status} size=${13} /><span class="trow-num">${m.number}</span><span dir="auto">${m.title}</span></li>`)}</ul>` : null}
      </span>
      <button class="btn small primary">Link</button>
      <button type="button" class="btn small ghost" onClick=${() => setAdding(false)}>Cancel</button>
    </form>`}
  </section>`;
}

function Development({ refs }) {
  if (!refs.length) return null;
  return html`<section class="block">
    <header class="block-head"><h2>GitHub</h2></header>
    <ul class="dev-list">
      ${refs.map((r) => html`<li key=${r.id}>
        <${Icon} name=${r.kind === 'commit' ? 'git-commit-horizontal' : r.state === 'merged' ? 'git-merge' : 'git-pull-request'} size=${15} />
        <a href=${r.url} target="_blank" rel="noopener">${r.kind === 'commit' ? html`<code>${r.ref}</code>` : `#${r.ref}`}</a>
        <span class="dev-title" dir="auto">${r.title}</span>
        ${r.kind === 'pr' ? html`<span class=${'pr-state ' + r.state}>${r.state}</span>` : r.state ? html`<span class="muted small">${r.state}</span>` : null}
        ${r.author && html`<span class="muted small">${r.author}</span>`}
      </li>`)}
    </ul>
  </section>`;
}

function ParentField({ t, parent, onSave }) {
  const [editing, setEditing] = useState(false);
  const [v, setV] = useState('');
  if (!editing) {
    return html`<div class="parent-field">
      ${parent ? html`<a href=${'#/t/' + parent.number} title=${parent.title}>#${parent.number} <span dir="auto">${parent.title}</span></a>` : html`<span class="muted">None</span>`}
      <button class="link-btn small" onClick=${() => { setV(parent ? String(parent.number) : ''); setEditing(true); }}>${parent ? 'Change' : 'Set'}</button>
    </div>`;
  }
  const commit = () => { setEditing(false); const n = v.replace('#', '').trim(); if (String(parent?.number || '') !== n) onSave(n ? Number(n) : null); };
  return html`<input class="prop-input" autoFocus inputmode="numeric" placeholder="#12, empty for none" value=${v}
    onInput=${(e) => setV(e.target.value)} onBlur=${commit}
    onKeyDown=${(e) => { if (e.key === 'Enter') e.target.blur(); if (e.key === 'Escape') { setEditing(false); } }} />`;
}

function MoreMenu({ t, onRemove, onWontDo }) {
  const st = useStore();
  const [open, setOpen] = useState(false);
  const others = (st.session.workspaces || []).filter((w) => w.id !== workspace()?.id);
  useEffect(() => {
    if (!open) return undefined;
    const close = (e) => { if (!e.target.closest('.more-menu')) setOpen(false); };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, [open]);
  const move = async (w) => {
    setOpen(false);
    if (!confirm(`Move #${t.number} to ${w.name}? It gets a new number there. Milestone, spec, subtasks and links are dropped; comments and files go with it.`)) return;
    try {
      const r = await post(`/tickets/${t.number}/move`, { workspace_id: w.id });
      refreshViews();
      toast(`Moved to ${w.name} as #${r.number}`);
      await switchWorkspace(w.id, { stay: true });
      go(`/t/${r.number}`);
    } catch (e) { toast(e.message, 'error'); }
  };
  const saveTemplate = async () => {
    setOpen(false);
    const name = prompt('Template name', t.title.slice(0, 60));
    if (!name || !name.trim()) return;
    try {
      await post('/templates', { name: name.trim(), kind: t.kind, title: '', body: t.body, tags: t.tags, priority: t.priority });
      refreshTemplates();
      toast(`Saved “${name.trim()}”. It’s on the New ticket form.`);
    } catch (e) { toast(e.message, 'error'); }
  };
  const copyLink = () => {
    setOpen(false);
    const url = `${location.origin}/#/t/${t.number}?ws=${workspace()?.id}`;
    navigator.clipboard?.writeText(url).then(() => toast('Link copied'), () => prompt('Copy this link', url));
  };
  return html`<span class="menu-wrap more-menu">
    <button class="btn ghost small" onClick=${() => setOpen(!open)} aria-expanded=${open}><${Icon} name="ellipsis" size=${15} /> More</button>
    ${open && html`<div class="menu up" role="menu">
      <button role="menuitem" onClick=${copyLink}><${Icon} name="link" size=${15} /> Copy link</button>
      <button role="menuitem" onClick=${() => { setOpen(false); go(`/new?parent=${t.number}`); }}><${Icon} name="corner-down-right" size=${15} /> New subtask (full form)</button>
      <button role="menuitem" onClick=${saveTemplate}><${Icon} name="layout-template" size=${15} /> Save as template</button>
      ${t.status !== 'wontdo' && html`<button role="menuitem" onClick=${() => { setOpen(false); onWontDo(); }}><${Icon} name="ban" size=${15} /> Mark as won’t do</button>`}
      ${others.map((w) => html`<button role="menuitem" key=${w.id} onClick=${() => move(w)}><${Icon} name="arrow-right-left" size=${15} /> Move to <span dir="auto">${w.name}</span></button>`)}
      <div class="menu-sep"></div>
      <button role="menuitem" class="danger" onClick=${() => { setOpen(false); onRemove(); }}><${Icon} name="trash-2" size=${15} /> Delete ticket</button>
    </div>`}
  </span>`;
}

// Addresses name specs and milestones by number; form fields hold their ids.
const idFor = (list, number) => String(list.find((x) => String(x.number) === String(number))?.id || '');

// The spec line a ticket was made from. On a new ticket it warns gently when
// the spec isn't signed off yet; on a ticket it says if the line has changed.
function SpecSource({ spec, text, changed, fresh }) {
  const title = spec?.title || 'the spec';
  return html`<aside class="spec-source">
    <p class="small"><${Icon} name="file-text" size=${13} /> From ${spec ? html`<a href=${'#/specs/' + spec.number} dir="auto">${title}</a>` : title}
      ${changed ? html` <span class="chip small" title="The spec has been edited since this ticket was made">spec text changed</span>` : null}</p>
    <blockquote dir="auto">${text}</blockquote>
    ${fresh && spec && spec.status !== 'agreed' && spec.status !== 'shipped'
      ? html`<p class="small muted">This spec isn’t signed off yet, so this line may still change.</p>` : null}
  </aside>`;
}

export function TicketPage({ id }) {
  const st = useStore();
  const { data, error, loading, reload, setData } = useAsync(() => get(`/tickets/${id}`), [id, st.tick]);
  const [uploading, setUploading] = useState(0);

  const removeFile = async (f, close) => {
    if (!confirm('Delete this screen? Its markup goes with it, and it disappears from this ticket. This can’t be undone.')) return;
    await del(filePath(f));
    close();
    reload();
  };
  const [markupEl, openMarkup, markupOpen] = useMarkup({ onSaved: () => reload(), onDelete: removeFile });

  const addScreens = async (files) => {
    setUploading(files.length);
    await uploadAll(files, { parent_type: 'ticket', parent_id: data.ticket.id }, () => setUploading((n) => n - 1));
    setUploading(0);
    reload();
  };
  usePasteImages(addScreens, !markupOpen && !!data);
  const dropping = useDropFiles(addScreens, !markupOpen && !!data);
  const pickRef = useRef();

  useEffect(() => {
    if (!data) return;
    document.title = `#${data.ticket.number} ${data.ticket.title} · Bench`;
  }, [data]);
  // Opening a ticket clears its inbox items.
  useEffect(() => {
    if (!data || !getState().pulse.inbox) return;
    post('/inbox/read', { target_type: 'ticket', target_id: data.ticket.id })
      .then(() => setState((s) => ({ pulse: { ...s.pulse, inbox: Math.max(0, s.pulse.inbox - 1) } })), () => {});
  }, [data?.ticket.id]);
  const keysRef = useRef({});
  useEffect(() => {
    const onKey = (e) => {
      if (e.metaKey || e.ctrlKey || e.altKey || markupOpen) return;
      if (e.target.closest('input, textarea, select, [contenteditable], .modal, .markup')) return;
      const k = keysRef.current;
      if (!k.ticket) return;
      if (e.key === 'a') { e.preventDefault(); k.update({ assignee_id: me().id }); toast('Assigned to you'); }
      else if (e.key === 'd') { e.preventDefault(); k.update({ status: 'done' }); }
      else if (e.key === 'r') { e.preventDefault(); document.getElementById('composer-ticket')?.focus(); }
      else if (e.key === 'e') { e.preventDefault(); dispatchEvent(new Event('bench:edit-description')); }
      else if (e.key === 'u') { e.preventDefault(); go(sessionStorage.getItem('bench:lastList') || ticketsUrl('status:open')); }
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  }, [markupOpen]);

  if (error?.status === 404) return html`<div class="page"><${NotFound} signedIn what="ticket" /></div>`;
  if (error) return html`<div class="page"><${ErrorNote} error=${error} retry=${reload} /><p><a href="#/tickets">Back to tickets</a></p></div>`;
  if (loading && !data) return html`<div class="page"><${Loading} /></div>`;
  const { ticket: t, timeline, files, subtasks = [], links = [], refs = [], parent } = data;

  const update = async (fields) => {
    try {
      const r = await patch(`/tickets/${t.number}`, fields);
      setData((d) => ({ ...d, ticket: r.ticket }));
      if (r.next) toast(`Repeats: the next one is #${r.next.number}${fields.status ? '' : ''}`);
      reload();
      refreshViews();
      return true;
    } catch (e) {
      toast(e.message, 'error');
      return false;
    }
  };
  keysRef.current = { ticket: t, update };
  const remove = async () => {
    const nComments = timeline.filter((x) => x.body).length;
    const lost = [nComments && plural(nComments, 'comment'), files.length && plural(files.length, 'screen or file'), links.length && plural(links.length, 'link')].filter(Boolean);
    const kept = subtasks.length ? ` Its ${plural(subtasks.length, 'subtask')} stay${subtasks.length === 1 ? 's' : ''}, as ${subtasks.length === 1 ? 'a top-level ticket' : 'top-level tickets'}.` : '';
    if (!confirm(`Delete #${t.number} “${t.title}”? ${lost.length ? `Its ${lost.join(', ')} are deleted with it.` : 'It has no comments or files.'}${kept} This can’t be undone.`)) return;
    try {
      await del(`/tickets/${t.number}`);
      toast(`Deleted #${t.number}`);
      refreshViews();
      go(sessionStorage.getItem('bench:lastList') || ticketsUrl('status:open'));
    } catch (e) { toast(e.message, 'error'); }
  };

  const topFiles = files.filter((f) => !f.comment_id);
  const blockers = links.filter((l) => l.kind === 'blocks' && l.dir === 'in' && !isClosed(l.status));
  const due = dueInfo(t.due_date, t.status);
  const spec = st.specs.find((s) => s.id === t.spec_id);
  const back = sessionStorage.getItem('bench:lastList') || ticketsUrl('status:open');

  return html`<div class="page ticket-page">
    <${DropVeil} show=${dropping} label=${`Drop to add screens to #${t.number}`} />
    <a class="back" href=${'#' + back}><${Icon} name="chevron-left" size=${15} /> Tickets</a>
    <header class="ticket-head">
      <div class="ticket-kicker">
        <span class="ticket-num">#${t.number}</span>
        <span class="kind-label"><${Icon} name=${kindOf(t.kind).icon} size=${14} /> ${kindOf(t.kind).label}</span>
        ${due && html`<span class=${'due' + (due.overdue ? ' overdue' : '')}>${due.overdue ? 'Overdue, ' + due.label.toLowerCase() : due.label}</span>`}
        ${t.repeat && html`<span class="chip" title="Closing it makes the next one"><${Icon} name="repeat" size=${12} /> ${repeatLabel(t.repeat)}</span>`}
        ${blockers.length ? html`<span class="chip blocked"><${Icon} name="ban" size=${12} /> Blocked by ${blockers.map((b) => '#' + b.number).join(', ')}</span>` : null}
      </div>
      ${parent && html`<a class="parent-link" href=${'#/t/' + parent.number}><${Icon} name="corner-down-right" size=${13} /> Subtask of #${parent.number} <span dir="auto">${parent.title}</span></a>`}
      <${TitleField} value=${t.title} onSave=${(title) => update({ title })} />
      <${StatusSteps} status=${t.status} onSet=${(status) => update({ status })} />
    </header>
    <div class="ticket-grid">
      <div class="ticket-main">
        ${data.spec_source && html`<${SpecSource} spec=${data.spec_source} text=${data.spec_source.ref} changed=${data.spec_source.changed} />`}
        <${Description} value=${t.body} onSave=${(body) => update({ body })} />

        <${Subtasks} t=${t} subtasks=${subtasks} onChanged=${reload} />
        <${Links} t=${t} links=${links} onChanged=${reload} />
        <${Development} refs=${refs} />

        <section class="block">
          <header class="block-head">
            <h2>Screens & files</h2>
            <span class="grow"></span>
            <${CaptureButton} url=${t.page_url} onCaptured=${async (f) => { await patch(filePath(f), { parent_type: 'ticket', parent_id: t.id }); reload(); }} />
            <button class="btn ghost small" onClick=${() => pickRef.current.click()}><${Icon} name="upload" size=${14} /> Add</button>
            <input ref=${pickRef} type="file" multiple hidden onChange=${(e) => { addScreens([...e.target.files]); e.target.value = ''; }} />
          </header>
          ${topFiles.length || uploading ? html`<div class="thumbs">
              ${topFiles.map((f) => html`<${FileThumb} key=${f.id} file=${f} notes onOpen=${openMarkup} />`)}
              ${uploading > 0 && html`<div class="thumb uploading"><span>Uploading ${uploading}…</span></div>`}
            </div>`
            : html`<button class="dropzone" onClick=${() => pickRef.current.click()}>
                <${Icon} name="image" size=${20} />
                <span>Paste a screenshot (Ctrl/⌘ V), drop images or any file here, or choose files</span>
              </button>`}
        </section>

        <section class="block">
          <header class="block-head"><h2>Discussion</h2></header>
          <${Thread} items=${timeline} files=${files} onChanged=${reload} onOpenFile=${openMarkup}
            opener=${t.source === 'widget'
              ? { name: t.reporter || 'A visitor', at: t.created_at, text: 'sent this with the feedback button' }
              : { user_id: t.created_by, at: t.created_at, text: 'opened this ticket' }} />
          <${Composer} parentType="ticket" parentId=${t.id} status=${t.status} onPosted=${() => { reload(); refreshViews(); }} />
          <p class="muted small key-hint hide-sm">Keys: <kbd>R</kbd> reply · <kbd>E</kbd> edit description · <kbd>A</kbd> assign to me · <kbd>D</kbd> done · <kbd>U</kbd> back · <kbd>?</kbd> all shortcuts</p>
        </section>
      </div>

      <aside class="props" aria-label="Ticket details">
        <${Prop} label="Kind">
          <select class="prop-select" value=${t.kind} onChange=${(e) => update({ kind: e.target.value })}>
            ${KINDS.map((k) => html`<option value=${k.id}>${k.label}</option>`)}
          </select>
        <//>
        <${Prop} label="Priority">
          <select class=${'prop-select prio-' + t.priority} value=${t.priority} onChange=${(e) => update({ priority: e.target.value })}>
            ${PRIORITIES.map((p) => html`<option value=${p.id}>${p.label}</option>`)}
          </select>
        <//>
        <${Prop} label="Assignee">
          <select class="prop-select" value=${t.assignee_id || ''} onChange=${(e) => update({ assignee_id: e.target.value ? Number(e.target.value) : null })}>
            <${MemberOptions} />
          </select>
          ${me() && t.assignee_id !== me().id && html`<button class="link-btn small" onClick=${() => update({ assignee_id: me().id })}>Take it</button>`}
        <//>
        <${Prop} label="Milestone">
          <select class="prop-select" value=${t.milestone_id || ''} onChange=${(e) => update({ milestone_id: e.target.value ? Number(e.target.value) : null })}>
            <${MilestoneOptions} current=${t.milestone_id} />
          </select>
        <//>
        <${Prop} label="Spec">
          <select class="prop-select" value=${t.spec_id || ''} onChange=${(e) => update({ spec_id: e.target.value ? Number(e.target.value) : null })}>
            <${SpecOptions} current=${t.spec_id} />
          </select>
          ${spec && html`<a class="link-btn small" href=${'#/specs/' + spec.number}>Open spec</a>`}
        <//>
        <${Prop} label="Due">
          <input class="prop-input" type="date" value=${t.due_date || ''} onChange=${(e) => update({ due_date: e.target.value || null })} />
        <//>
        <${Prop} label="Repeat">
          <select class="prop-select" value=${t.repeat || ''} onChange=${(e) => update({ repeat: e.target.value })}>
            ${REPEATS.map((r) => html`<option value=${r.id}>${r.label}</option>`)}
          </select>
        <//>
        <${Prop} label="Parent"><${ParentField} t=${t} parent=${parent} onSave=${(n) => update({ parent_number: n })} /><//>
        <${Prop} label="Tags"><${TagsField} value=${t.tags} onSave=${(tags) => update({ tags })} /><//>
        <${Prop} label="Page"><${UrlField} value=${t.page_url} onSave=${(page_url) => update({ page_url })} /><//>
        <div class="props-foot">
          <p class="muted small">${t.source === 'widget' ? html`Sent by ${t.reporter || 'a visitor'} with the feedback button` : html`Opened by ${nameOf(t.created_by)}`} <${Time} iso=${t.created_at} /></p>
          ${t.updated_by && t.updated_at !== t.created_at && html`<p class="muted small">Last change by ${nameOf(t.updated_by)} <${Time} iso=${t.updated_at} /></p>`}
          <${MoreMenu} t=${t} onRemove=${remove} onWontDo=${() => update({ status: 'wontdo' })} />
        </div>
      </aside>
    </div>
    ${markupEl}
  </div>`;
}

// ---------------------------------------------------------------- new ticket

export function NewTicketPage({ route }) {
  const q = route.query;
  const st = useStore();
  useEffect(() => { if (!st.templates) refreshTemplates().catch(() => {}); }, [st.templates, st.session.workspace?.id]);
  const [tpl, setTpl] = useState(null);
  // Made from a line of a spec: the line becomes the title and the description.
  const ref = (q.get('ref') || '').trim();
  const refTitle = (t) => {
    const one = t.replace(/\s+/g, ' ').replace(/[.:;,]+$/, '');
    if (one.length <= 90) return one;
    const cut = one.slice(0, 90);
    return cut.slice(0, cut.lastIndexOf(' ') > 50 ? cut.lastIndexOf(' ') : 90) + '…';
  };
  const blank = () => ({
    kind: q.get('kind') || pref('lastKind', 'feedback'),
    title: q.get('title') || (ref ? refTitle(ref) : ''),
    // The quote above the form shows the line; the description only needs it when the title had to be cut short.
    body: ref && refTitle(ref).endsWith('…') ? `> ${ref}\n` : '',
    spec_ref: ref,
    page_url: q.get('url') || '',
    status: q.get('status') || 'new',
    priority: 'normal',
    assignee_id: '',
    milestone_id: idFor(st.milestones, q.get('milestone')),
    spec_id: idFor(st.specs, q.get('spec')),
    tags: q.get('tags') || '',
    due_date: q.get('due') || '',
    repeat: '',
    parent_number: q.get('parent') || '',
  });
  const [f, setF] = useState(blank);
  // Opened straight from a link, the lists may arrive after the form does.
  useEffect(() => {
    setF((x) => ({ ...x, milestone_id: x.milestone_id || idFor(st.milestones, q.get('milestone')), spec_id: x.spec_id || idFor(st.specs, q.get('spec')) }));
  }, [st.milestones, st.specs]);
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(0);
  const [busy, setBusy] = useState(false);
  const pickRef = useRef();
  const titleRef = useRef();
  const set = (k) => (e) => setF((x) => ({ ...x, [k]: e.target.value }));

  useEffect(() => {
    document.title = 'New ticket · Bench';
    titleRef.current?.focus();
    const ws = Number(q.get('ws'));
    if (ws && ws !== workspace()?.id) switchWorkspace(ws, { stay: true });
  }, []);
  useEffect(() => {
    const fid = q.get('file');
    if (fid) get(`/files/${fid}`).then((r) => setFiles([r.file]), () => {});
  }, []);

  const replaceFile = (nf) => setFiles((fs) => fs.map((x) => (x.id === nf.id ? nf : x)));
  const [markupEl, openMarkup, markupOpen] = useMarkup({ onSaved: replaceFile });

  const add = async (list) => {
    setUploading(list.length);
    await uploadAll(list, { silent: true }, (up) => { setFiles((fs) => [...fs, up]); setUploading((n) => n - 1); });
    setUploading(0);
  };
  usePasteImages(add, !markupOpen);
  const dropping = useDropFiles(add, !markupOpen);

  const submit = async (another) => {
    if (!f.title.trim()) { toast('Give the ticket a title', 'error'); titleRef.current?.focus(); return; }
    setBusy(true);
    try {
      const body = {
        ...f,
        assignee_id: f.assignee_id ? Number(f.assignee_id) : null,
        milestone_id: f.milestone_id ? Number(f.milestone_id) : null,
        spec_id: f.spec_id ? Number(f.spec_id) : null,
        spec_ref: f.spec_id && String(f.spec_id) === idFor(st.specs, q.get('spec')) ? f.spec_ref : '',
        due_date: f.due_date || null,
        parent_number: f.parent_number ? Number(String(f.parent_number).replace('#', '')) : null,
        file_ids: files.map((x) => x.id),
      };
      const r = await post('/tickets', body);
      setPref('lastKind', f.kind);
      refreshViews();
      if (another) {
        toast(`Created #${r.ticket.number}. Ready for the next one.`);
        setF((x) => ({ ...x, title: '', body: tpl ? tpl.body : '', tags: x.tags, due_date: '', spec_ref: '' }));
        setFiles([]);
        titleRef.current?.focus();
      } else {
        go(`/t/${r.ticket.number}`);
      }
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };

  return html`<div class="page new-page">
    <${DropVeil} show=${dropping} />
    <a class="back" href=${'#' + (sessionStorage.getItem('bench:lastList') || ticketsUrl('status:open'))}><${Icon} name="chevron-left" size=${15} /> Tickets</a>
    <h1>${f.parent_number ? `New subtask of #${String(f.parent_number).replace('#', '')}` : 'New ticket'}</h1>
    ${f.spec_ref && html`<${SpecSource} spec=${st.specs.find((x) => String(x.id) === String(f.spec_id))} text=${f.spec_ref} fresh />`}
    <form class="form" onSubmit=${(e) => { e.preventDefault(); submit(false); }}>
      ${st.templates?.length ? html`<div class="templates-row" role="group" aria-label="Templates">
        <span class="field-label">Start from</span>
        ${st.templates.map((x) => html`<button type="button" key=${x.id} class=${'chip-btn' + (tpl?.id === x.id ? ' on' : '')} onClick=${() => {
          if (tpl?.id === x.id) { setTpl(null); return; }
          if (f.body.trim() && f.body !== tpl?.body && !confirm('Replace the description with this template?')) return;
          setTpl(x);
          setF((cur) => ({ ...cur, kind: x.kind, priority: x.priority, body: x.body,
            tags: [cur.tags, x.tags].filter(Boolean).join(' '), title: cur.title || x.title }));
        }}><${Icon} name="layout-template" size=${13} /> ${x.name}</button>`)}
        <a class="link-btn small" href="#/settings?s=templates">Edit templates</a>
      </div>` : null}
      <div class="seg kind-seg" role="radiogroup" aria-label="Kind">
        ${KINDS.map((k) => html`<button type="button" role="radio" aria-checked=${f.kind === k.id} class=${f.kind === k.id ? 'on' : ''}
          onClick=${() => setF((x) => ({ ...x, kind: k.id }))}><${Icon} name=${k.icon} size=${15} /> ${k.label}</button>`)}
      </div>
      <label class="field">
        <span class="field-label">Title</span>
        <input ref=${titleRef} dir="auto" class="big" value=${f.title} onInput=${set('title')} maxLength="200"
          placeholder=${f.kind === 'feedback' ? 'What did you notice?' : f.kind === 'bug' ? 'What’s broken?' : f.kind === 'feature' ? 'What should it do?' : 'What needs doing?'} />
      </label>
      <label class="field">
        <span class="field-label">Page</span>
        <span class="url-row">
          <input type="url" value=${f.page_url} onInput=${set('page_url')} placeholder=${settings().site_url + '/brands/…'} />
          <${CaptureButton} url=${f.page_url} onCaptured=${async (file) => setFiles((fs) => [...fs, file])} />
        </span>
      </label>
      <div class="field">
        <span class="field-label">Screens & files</span>
        ${files.length || uploading ? html`<div class="thumbs">
            ${files.map((x) => html`<${FileThumb} key=${x.id} file=${x} notes onOpen=${openMarkup}
              onRemove=${(rm) => { setFiles((fs) => fs.filter((y) => y.id !== rm.id)); del(filePath(rm)).catch(() => {}); }} />`)}
            ${uploading > 0 && html`<div class="thumb uploading"><span>Uploading ${uploading}…</span></div>`}
            <button type="button" class="thumb add-more" onClick=${() => pickRef.current.click()}><${Icon} name="plus" size=${18} /><span>Add more</span></button>
          </div>
          <p class="hint">Click a screen to pin notes, draw arrows and highlight.</p>`
          : html`<button type="button" class="dropzone" onClick=${() => pickRef.current.click()}>
              <${Icon} name="image" size=${20} />
              <span>Paste a screenshot (Ctrl/⌘ V), drop images, or choose files</span>
            </button>`}
        <input ref=${pickRef} type="file" multiple hidden onChange=${(e) => { add([...e.target.files]); e.target.value = ''; }} />
      </div>
      <label class="field">
        <span class="field-label">Description</span>
        <${MentionArea} rows="6" value=${f.body} onValue=${(v) => setF((x) => ({ ...x, body: v }))}
          placeholder="Details, steps to see it, what you expected. Markdown works; @name mentions someone." />
      </label>
      <div class="field-grid">
        <label class="field"><span class="field-label">Assignee</span>
          <select value=${f.assignee_id} onChange=${set('assignee_id')}><${MemberOptions} /></select></label>
        <label class="field"><span class="field-label">Priority</span>
          <select value=${f.priority} onChange=${set('priority')}>${PRIORITIES.map((p) => html`<option value=${p.id}>${p.label}</option>`)}</select></label>
        <label class="field"><span class="field-label">Status</span>
          <select value=${f.status} onChange=${set('status')}>${STATUSES.map((s) => html`<option value=${s.id}>${s.label}</option>`)}</select></label>
        <label class="field"><span class="field-label">Milestone</span>
          <select value=${f.milestone_id} onChange=${set('milestone_id')}><${MilestoneOptions} /></select></label>
        <label class="field"><span class="field-label">Spec</span>
          <select value=${f.spec_id} onChange=${set('spec_id')}><${SpecOptions} current=${Number(f.spec_id) || null} /></select></label>
        <label class="field"><span class="field-label">Due</span>
          <input type="date" value=${f.due_date} onInput=${set('due_date')} /></label>
        <label class="field"><span class="field-label">Repeat</span>
          <select value=${f.repeat} onChange=${set('repeat')}>${REPEATS.map((r) => html`<option value=${r.id}>${r.label}</option>`)}</select></label>
        <label class="field"><span class="field-label">Subtask of</span>
          <input inputmode="numeric" value=${f.parent_number} onInput=${set('parent_number')} placeholder="#12 (optional)" /></label>
        <label class="field span-2"><span class="field-label">Tags</span>
          <input dir="auto" value=${f.tags} onInput=${set('tags')} placeholder="search brands mobile" /></label>
      </div>
      <div class="form-actions">
        <button class="btn primary" type="submit" disabled=${busy || uploading > 0}>Create ticket</button>
        <button class="btn" type="button" disabled=${busy || uploading > 0} onClick=${() => submit(true)} title="Keeps kind, page, assignee and the rest">Create and start another</button>
      </div>
    </form>
    ${markupEl}
  </div>`;
}
