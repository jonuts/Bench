// One ticket (detail page) and the full "New ticket" form.

import { html, useEffect, useRef, useState } from 'preact';
import { del, get, makeThumbFor, patch, post } from '../api.js';
import { KINDS, PRIORITIES, STATUSES, dueInfo, kindOf } from '../format.js';
import {
  getState, go, me, pref, refreshViews, setPref, settings, switchWorkspace, ticketsUrl, useStore, workspace,
} from '../store.js';
import {
  Composer, Dial, DropVeil, ErrorNote, FileThumb, Icon, Loading, Markdown, MemberOptions, MilestoneOptions,
  SpecOptions, Thread, Time, nameOf, toast, toggleTask, uploadAll, useAsync, useDropFiles, useMarkup, usePasteImages,
} from '../ui.js';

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
  const save = async () => {
    await onSave(v);
    setEditing(false);
  };
  if (!editing) {
    return html`<section class="desc">
      <${Markdown} src=${value} onToggleTask=${(n) => onSave(toggleTask(value, n))} empty=${html`<button class="placeholder-btn" onClick=${() => { setV(''); setEditing(true); }}>
        Add a description: what happened, what you expected, steps to see it</button>`} />
      ${value && html`<button class="link-btn edit-desc" onClick=${() => { setV(value); setEditing(true); }}><${Icon} name="pencil" size=${13} /> Edit</button>`}
    </section>`;
  }
  return html`<section class="desc editing">
    <textarea dir="auto" rows="8" value=${v} autoFocus onInput=${(e) => setV(e.target.value)}
      onKeyDown=${(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); if (e.key === 'Escape') setEditing(false); }}></textarea>
    <div class="row gap"><button class="btn primary small" onClick=${save}>Save description</button>
      <button class="btn ghost small" onClick=${() => setEditing(false)}>Cancel</button>
      <span class="muted small">Markdown works. “- [ ] step” makes a checklist; #12 links a ticket.</span></div>
  </section>`;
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

export function TicketPage({ id }) {
  const st = useStore();
  const { data, error, loading, reload, setData } = useAsync(() => get(`/tickets/${id}`), [id, st.tick]);
  const [uploading, setUploading] = useState(0);

  const removeFile = async (f, close) => {
    if (!confirm('Delete this screen? Its markup goes with it.')) return;
    await del(`/files/${f.id}`);
    close();
    reload();
  };
  const [markupEl, openMarkup, markupOpen] = useMarkup({ onSaved: () => reload(), onDelete: removeFile });

  const addScreens = async (files) => {
    setUploading(files.length);
    await uploadAll(files, { parent_type: 'ticket', parent_id: id }, () => setUploading((n) => n - 1));
    setUploading(0);
    reload();
  };
  usePasteImages(addScreens, !markupOpen && !!data);
  const dropping = useDropFiles(addScreens, !markupOpen && !!data);
  const pickRef = useRef();

  useEffect(() => {
    if (!data) return;
    document.title = `#${data.ticket.id} ${data.ticket.title} · Bench`;
    // Opened a link to a ticket in another workspace: follow it there.
    if (data.ticket.workspace_id !== workspace()?.id) switchWorkspace(data.ticket.workspace_id, { stay: true });
  }, [data]);

  if (error) return html`<div class="page"><${ErrorNote} error=${error} retry=${reload} /><p><a href="#/tickets">Back to tickets</a></p></div>`;
  if (loading && !data) return html`<div class="page"><${Loading} /></div>`;
  const { ticket: t, timeline, files } = data;

  const update = async (fields) => {
    try {
      const r = await patch(`/tickets/${t.id}`, fields);
      setData((d) => ({ ...d, ticket: r.ticket }));
      reload();
      refreshViews();
    } catch (e) {
      toast(e.message, 'error');
    }
  };
  const remove = async () => {
    if (!confirm(`Delete #${t.id}? Its comments and screens are deleted too. This can’t be undone.`)) return;
    try {
      await del(`/tickets/${t.id}`);
      toast(`Deleted #${t.id}`);
      refreshViews();
      go(sessionStorage.getItem('bench:lastList') || ticketsUrl('status:open'));
    } catch (e) { toast(e.message, 'error'); }
  };

  const topFiles = files.filter((f) => !f.comment_id);
  const due = dueInfo(t.due_date, t.status);
  const spec = st.specs.find((s) => s.id === t.spec_id);
  const back = sessionStorage.getItem('bench:lastList') || ticketsUrl('status:open');

  return html`<div class="page ticket-page">
    <${DropVeil} show=${dropping} label=${`Drop to add screens to #${t.id}`} />
    <a class="back" href=${'#' + back}><${Icon} name="chevron-left" size=${15} /> Tickets</a>
    <header class="ticket-head">
      <div class="ticket-kicker">
        <span class="ticket-num">#${t.id}</span>
        <span class="kind-label"><${Icon} name=${kindOf(t.kind).icon} size=${14} /> ${kindOf(t.kind).label}</span>
        ${due && html`<span class=${'due' + (due.overdue ? ' overdue' : '')}>${due.overdue ? 'Overdue, ' + due.label.toLowerCase() : due.label}</span>`}
      </div>
      <${TitleField} value=${t.title} onSave=${(title) => update({ title })} />
    </header>
    <div class="ticket-grid">
      <div class="ticket-main">
        <${Description} value=${t.body} onSave=${(body) => update({ body })} />

        <section class="block">
          <header class="block-head">
            <h2>Screens</h2>
            <span class="grow"></span>
            <${CaptureButton} url=${t.page_url} onCaptured=${async (f) => { await patch(`/files/${f.id}`, { parent_type: 'ticket', parent_id: t.id }); reload(); }} />
            <button class="btn ghost small" onClick=${() => pickRef.current.click()}><${Icon} name="upload" size=${14} /> Add</button>
            <input ref=${pickRef} type="file" accept="image/*,application/pdf,video/*" multiple hidden onChange=${(e) => { addScreens([...e.target.files]); e.target.value = ''; }} />
          </header>
          ${topFiles.length || uploading ? html`<div class="thumbs">
              ${topFiles.map((f) => html`<${FileThumb} key=${f.id} file=${f} notes onOpen=${openMarkup} />`)}
              ${uploading > 0 && html`<div class="thumb uploading"><span>Uploading ${uploading}…</span></div>`}
            </div>`
            : html`<button class="dropzone" onClick=${() => pickRef.current.click()}>
                <${Icon} name="image" size=${20} />
                <span>Paste a screenshot (Ctrl/⌘ V), drop images here, or choose files</span>
              </button>`}
        </section>

        <section class="block">
          <header class="block-head"><h2>Discussion</h2></header>
          <${Thread} items=${timeline} files=${files} onChanged=${reload} onOpenFile=${openMarkup}
            opener=${{ user_id: t.created_by, at: t.created_at, text: 'opened this ticket' }} />
          <${Composer} parentType="ticket" parentId=${t.id} status=${t.status} onPosted=${() => { reload(); refreshViews(); }} />
        </section>
      </div>

      <aside class="props" aria-label="Ticket details">
        <${Prop} label="Status">
          <span class="select-with-icon"><${Dial} status=${t.status} />
            <select class="prop-select" value=${t.status} onChange=${(e) => update({ status: e.target.value })}>
              ${STATUSES.map((s) => html`<option value=${s.id}>${s.label}</option>`)}
            </select></span>
        <//>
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
          ${spec && html`<a class="link-btn small" href=${'#/specs/' + spec.id}>Open spec</a>`}
        <//>
        <${Prop} label="Due">
          <input class="prop-input" type="date" value=${t.due_date || ''} onChange=${(e) => update({ due_date: e.target.value || null })} />
        <//>
        <${Prop} label="Tags"><${TagsField} value=${t.tags} onSave=${(tags) => update({ tags })} /><//>
        <${Prop} label="Page"><${UrlField} value=${t.page_url} onSave=${(page_url) => update({ page_url })} /><//>
        <div class="props-foot">
          <p class="muted small">Opened by ${nameOf(t.created_by)} <${Time} iso=${t.created_at} /></p>
          ${t.updated_by && t.updated_at !== t.created_at && html`<p class="muted small">Last change by ${nameOf(t.updated_by)} <${Time} iso=${t.updated_at} /></p>`}
          <button class="btn ghost danger small" onClick=${remove}><${Icon} name="trash-2" size=${14} /> Delete ticket</button>
        </div>
      </aside>
    </div>
    ${markupEl}
  </div>`;
}

// ---------------------------------------------------------------- new ticket

export function NewTicketPage({ route }) {
  const q = route.query;
  useStore();
  const blank = () => ({
    kind: q.get('kind') || pref('lastKind', 'feedback'),
    title: q.get('title') || '',
    body: '',
    page_url: q.get('url') || '',
    status: q.get('status') || 'new',
    priority: 'normal',
    assignee_id: '',
    milestone_id: q.get('milestone') || '',
    spec_id: q.get('spec') || '',
    tags: q.get('tags') || '',
    due_date: '',
  });
  const [f, setF] = useState(blank);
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
        due_date: f.due_date || null,
        file_ids: files.map((x) => x.id),
      };
      const r = await post('/tickets', body);
      setPref('lastKind', f.kind);
      refreshViews();
      if (another) {
        toast(`Created #${r.ticket.id}. Ready for the next one.`);
        setF((x) => ({ ...x, title: '', body: '', tags: x.tags, due_date: '' }));
        setFiles([]);
        titleRef.current?.focus();
      } else {
        go(`/t/${r.ticket.id}`);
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
    <h1>New ticket</h1>
    <form class="form" onSubmit=${(e) => { e.preventDefault(); submit(false); }}>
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
        <span class="field-label">Screens</span>
        ${files.length || uploading ? html`<div class="thumbs">
            ${files.map((x) => html`<${FileThumb} key=${x.id} file=${x} notes onOpen=${openMarkup}
              onRemove=${(rm) => { setFiles((fs) => fs.filter((y) => y.id !== rm.id)); del(`/files/${rm.id}`).catch(() => {}); }} />`)}
            ${uploading > 0 && html`<div class="thumb uploading"><span>Uploading ${uploading}…</span></div>`}
            <button type="button" class="thumb add-more" onClick=${() => pickRef.current.click()}><${Icon} name="plus" size=${18} /><span>Add more</span></button>
          </div>
          <p class="hint">Click a screen to pin notes, draw arrows and highlight.</p>`
          : html`<button type="button" class="dropzone" onClick=${() => pickRef.current.click()}>
              <${Icon} name="image" size=${20} />
              <span>Paste a screenshot (Ctrl/⌘ V), drop images, or choose files</span>
            </button>`}
        <input ref=${pickRef} type="file" accept="image/*,application/pdf,video/*" multiple hidden onChange=${(e) => { add([...e.target.files]); e.target.value = ''; }} />
      </div>
      <label class="field">
        <span class="field-label">Description</span>
        <textarea dir="auto" rows="6" value=${f.body} onInput=${set('body')}
          placeholder="Details, steps to see it, what you expected. Markdown works."></textarea>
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
          <select value=${f.spec_id} onChange=${set('spec_id')}><${SpecOptions} /></select></label>
        <label class="field"><span class="field-label">Due</span>
          <input type="date" value=${f.due_date} onInput=${set('due_date')} /></label>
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
