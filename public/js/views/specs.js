// Specs: what you're building, written down and signed off by both partners.
// Each save is a revision; signing off applies to one revision.

import { html, render, useCallback, useEffect, useRef, useState } from 'preact';
import { api, del, get, patch, post } from '../api.js';
import { SPEC_STATUSES, ago, isClosed, plural, specHasLine, specKey, specStatusLabel, statusLabel } from '../format.js';
import {
  people, go, me, pref, refreshSpecs, setPref, settings, switchWorkspace, useStore, workspace,
} from '../store.js';
import {
  Avatar, Composer, Dial, Empty, ErrorNote, Icon, KindIcon, Loading, Markdown, Modal, Thread, Time, nameOf, toast,
  uploadAll, useAsync, useMarkup,
} from '../ui.js';
import { NotFound } from './landing.js';

export const SPEC_TEMPLATE = `## Problem
What's missing or wrong today, and who notices it?

## Proposal
What we'll build, in a few sentences.

## Details
-

## Out of scope
-

## Open questions
- [ ] `;

function Progress({ done, total }) {
  if (!total) return html`<span class="muted small">No tickets</span>`;
  const pct = Math.round((done / total) * 100);
  return html`<span class="progress" title=${`${done} of ${total} tickets closed`}>
    <span class="bar"><span style=${{ width: pct + '%' }}></span></span>
    <span class="small">${done}/${total}</span></span>`;
}

// A member's avatar: with a check when they signed the latest revision, dashed when they signed an older one, faded when not at all.
function SigDot({ m, s, version, size }) {
  const cur = s && s.version === version;
  return html`<span class=${'sig-dot' + (cur ? ' ok' : s ? ' stale' : '')}
    title=${`${m.name}: ${cur ? 'signed off' : s ? `signed revision ${s.version}, not the latest` : 'not signed off'}`}>
    <${Avatar} id=${m.id} size=${size} />${cur && html`<span class="sig-check"><${Icon} name="check" size=${10} /></span>`}</span>`;
}

function SignoffDots({ spec }) {
  return html`<span class="sig-dots">
    ${people().map((m) => html`<${SigDot} key=${m.id} m=${m} s=${spec.signoffs.find((x) => x.user_id === m.id)} version=${spec.version} size=${20} />`)}
  </span>`;
}

export function SpecsPage() {
  const st = useStore();
  const [filter, setFilter] = useState('');
  const [loading, setLoading] = useState(true);
  useEffect(() => { refreshSpecs().finally(() => setLoading(false)); }, [st.tick]);
  useEffect(() => { document.title = 'Specs · Bench'; }, []);

  const create = async () => {
    try {
      const r = await post('/specs', { title: 'Untitled spec', body: SPEC_TEMPLATE });
      await refreshSpecs();
      go(`/specs/${r.spec.number}?edit=1`);
    } catch (e) { toast(e.message, 'error'); }
  };
  const [showArchived, setShowArchived] = useState(false);
  const archivedCount = st.specs.filter((s) => s.archived_at).length;
  const list = st.specs.filter((s) => (showArchived ? s.archived_at : !s.archived_at) && (!filter || s.title.toLowerCase().includes(filter.toLowerCase())));

  return html`<div class="page specs-page">
    <header class="page-head">
      <h1>Specs</h1>
      <span class="grow"></span>
      <button class="btn primary" onClick=${create}><${Icon} name="plus" /> New spec</button>
    </header>
    <p class="page-lead">Write down what you’re building. When you both sign off on the same revision, the spec is agreed.</p>
    ${st.specs.length > 6 && html`<div class="searchbar slim"><${Icon} name="filter" size=${15} />
      <input dir="auto" placeholder="Filter specs" value=${filter} onInput=${(e) => setFilter(e.target.value)} /></div>`}
    ${loading && !st.specs.length ? html`<${Loading} />` : !list.length ? html`
      <${Empty} title=${filter ? 'No specs match' : 'No specs yet'} icon="file-text">
        <p>${filter ? 'Try another word.' : 'Start one for the next feature you’re planning.'}</p><//>`
      : html`<div class="list">
          ${list.map((s) => html`<a class=${'srow' + (s.status === 'shipped' ? ' closed' : '')} href=${'#/specs/' + s.number} key=${s.id}>
            <span class=${'spec-status ' + s.status}>${specStatusLabel(s.status)}</span>
            <span class="srow-title" dir="auto">${s.title}</span>
            <span class="srow-meta">
              <${SignoffDots} spec=${s} />
              <${Progress} done=${s.ticket_closed} total=${s.ticket_total} />
              ${s.demo_count ? html`<span class="meta-count" title=${plural(s.demo_count, 'demo')}><${Icon} name="app-window" size=${13} />${s.demo_count}</span>` : null}
              ${s.comment_count ? html`<span class="meta-count" title=${plural(s.comment_count, 'comment')}><${Icon} name="message-square" size=${13} />${s.comment_count}</span>` : null}
            </span>
            <span class="trow-time">rev ${s.version}, <${Time} iso=${s.updated_at} /></span>
          </a>`)}
        </div>`}
    ${archivedCount ? html`<p class="archived-toggle"><button class="link-btn small" onClick=${() => setShowArchived(!showArchived)}>
      <${Icon} name="archive" size=${13} /> ${showArchived ? 'Back to current specs' : `${archivedCount} archived`}</button></p>` : null}
  </div>`;
}

function SignOff({ spec, signoffs, onChange }) {
  const mine = signoffs.find((s) => s.user_id === me().id);
  const mineCurrent = mine && mine.version === spec.version;
  const act = async (fn) => {
    try { await fn(); onChange(); } catch (e) { toast(e.message, 'error'); onChange(); }
  };
  return html`<section class="side-box" aria-label="Sign-off">
    <h2>Sign-off</h2>
    <ul class="sigs">
      ${people().map((m) => {
        const s = signoffs.find((x) => x.user_id === m.id);
        const cur = s && s.version === spec.version;
        return html`<li class=${'sig' + (cur ? ' ok' : s ? ' stale' : '')} key=${m.id}>
          <${SigDot} m=${m} s=${s} version=${spec.version} size=${24} />
          <span class="grow" dir="auto">${m.id === me().id ? 'You' : m.name}</span>
          <span class="sig-state">${cur ? `Signed rev ${spec.version}` : s ? `Signed rev ${s.version} (older)` : 'Not signed yet'}</span>
        </li>`;
      })}
    </ul>
    <p class="muted small">The spec is agreed when everyone has signed the same revision.</p>
    ${mineCurrent
      ? html`<button class="btn wide" onClick=${() => act(() => del(`/specs/${spec.number}/signoff`))}>Withdraw my sign-off</button>`
      : html`<button class="btn wide sign-btn" onClick=${() => act(() => post(`/specs/${spec.number}/signoff`, { version: spec.version }))}>
          <${Icon} name="signature" size=${14} /> Sign off on rev ${spec.version}</button>`}
  </section>`;
}

function SpecEditor({ spec, onDone, onCancel }) {
  const key = `specDraft:${spec.id}`;
  const [title, setTitle] = useState(spec.title);
  const [body, setBody] = useState(spec.body);
  const [restore, setRestore] = useState(() => {
    const d = pref(key, null);
    return d && (d.title !== spec.title || d.body !== spec.body) ? d : null;
  });
  const [tab, setTab] = useState('write');
  const [conflict, setConflict] = useState(null);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState(0);
  const ta = useRef();
  const pickRef = useRef();

  useEffect(() => {
    if (title === spec.title && body === spec.body) return undefined;
    const t = setTimeout(() => setPref(key, { title, body, base: spec.version, at: Date.now() }), 500);
    return () => clearTimeout(t);
  }, [title, body]);

  const insert = (text) => {
    const el = ta.current;
    const start = el ? el.selectionStart : body.length;
    const end = el ? el.selectionEnd : body.length;
    const next = body.slice(0, start) + text + body.slice(end);
    setBody(next);
    requestAnimationFrame(() => { if (el) { el.focus(); el.selectionStart = el.selectionEnd = start + text.length; } });
  };
  const addImages = async (files) => {
    setUploading(files.length);
    const ups = await uploadAll(files, { parent_type: 'spec', parent_id: spec.id, silent: true }, () => setUploading((n) => n - 1));
    setUploading(0);
    if (ups.length) insert(ups.map((f) => `\n![${f.name.replace(/[[\]]/g, '')}](/api/files/${f.number}/img)\n`).join(''));
  };

  const save = async (base = spec.version) => {
    setBusy(true);
    try {
      const r = await patch(`/specs/${spec.number}`, { title, body, base_version: base });
      setPref(key, null);
      onDone(r.spec);
    } catch (e) {
      if (e.status === 409) setConflict(e.data.current);
      else toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  const cancel = () => {
    if ((title !== spec.title || body !== spec.body) && !confirm('Throw away your changes?')) return;
    setPref(key, null);
    onCancel();
  };

  return html`<div class="spec-editor">
    ${restore && html`<div class="notice">
      <span>You have unsaved changes from ${ago(new Date(restore.at).toISOString())}${restore.base !== spec.version ? ', written against an older revision' : ''}.</span>
      <button class="btn small" onClick=${() => { setTitle(restore.title); setBody(restore.body); setRestore(null); }}>Restore them</button>
      <button class="btn ghost small" onClick=${() => { setPref(key, null); setRestore(null); }}>Discard</button>
    </div>`}
    ${conflict && html`<div class="notice warn" role="alert">
      <span><strong>${nameOf(conflict.updated_by)} saved revision ${conflict.version}</strong> while you were editing. Your text is still here.</span>
      <button class="btn small" onClick=${() => save(conflict.version)}>Save mine over theirs</button>
      <button class="btn ghost small" onClick=${() => { navigator.clipboard?.writeText(body); toast('Your version is on the clipboard'); setTitle(conflict.title); setBody(conflict.body); setConflict(null); onCancel(true); }}>
        Copy mine, load theirs</button>
    </div>`}
    <input class="title-input spec-title-input" dir="auto" value=${title} onInput=${(e) => setTitle(e.target.value)} aria-label="Spec title" />
    <div class="editor-tabs seg">
      <button class=${tab === 'write' ? 'on' : ''} onClick=${() => setTab('write')}>Write</button>
      <button class=${tab === 'preview' ? 'on' : ''} onClick=${() => setTab('preview')}>Preview</button>
    </div>
    <div class=${'split tab-' + tab}>
      <textarea ref=${ta} class="doc-input" dir="auto" value=${body} spellcheck="true"
        onInput=${(e) => setBody(e.target.value)}
        onPaste=${(e) => {
          const files = [...(e.clipboardData?.files || [])].filter((f) => f.type.startsWith('image/'));
          if (files.length) { e.preventDefault(); e.stopPropagation(); addImages(files); }
        }}
        onDrop=${(e) => {
          const files = [...(e.dataTransfer?.files || [])].filter((f) => f.type.startsWith('image/'));
          if (files.length) { e.preventDefault(); e.stopPropagation(); addImages(files); }
        }}
        onKeyDown=${(e) => { if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); } }}></textarea>
      <div class="doc-preview"><${Markdown} class="doc" src=${body} empty=${html`<p class="muted">Nothing to preview yet.</p>`} /></div>
    </div>
    <div class="form-actions sticky">
      <button class="btn primary" onClick=${() => save()} disabled=${busy || uploading > 0}>${busy ? 'Saving…' : `Save as revision ${spec.version + 1}`}</button>
      <button class="btn ghost" onClick=${cancel}>Cancel</button>
      <span class="grow"></span>
      <button class="btn ghost small" onClick=${() => pickRef.current.click()}><${Icon} name="image" size=${14} /> ${uploading ? 'Uploading…' : 'Add image'}</button>
      <input ref=${pickRef} type="file" accept="image/*" multiple hidden onChange=${(e) => { addImages([...e.target.files]); e.target.value = ''; }} />
      <span class="muted small hide-sm">Markdown. Paste screenshots straight in. Ctrl/⌘ S saves.</span>
    </div>
  </div>`;
}

function History({ spec, versions, onRestored }) {
  const [view, setView] = useState(null);
  const open = async (v) => {
    try { setView((await get(`/specs/${spec.number}/versions/${v.version}`)).version); } catch (e) { toast(e.message, 'error'); }
  };
  const restore = async () => {
    if (!confirm(`Restore revision ${view.version}? It becomes revision ${spec.version + 1}; nothing is lost.`)) return;
    try {
      await patch(`/specs/${spec.number}`, { title: view.title, body: view.body, base_version: spec.version });
      setView(null);
      onRestored();
    } catch (e) { toast(e.message, 'error'); }
  };
  return html`<details class="history">
    <summary><${Icon} name="history" size=${15} /> ${plural(versions.length, 'revision')}</summary>
    <ol class="versions">
      ${versions.map((v) => html`<li key=${v.id}>
        <button class="link-btn" onClick=${() => open(v)}>Revision ${v.version}</button>
        <span class="muted small">${nameOf(v.user_id)}, <${Time} iso=${v.created_at} /></span>
        ${v.version === spec.version && html`<span class="count-chip">current</span>`}
      </li>`)}
    </ol>
    ${view && html`<${Modal} title=${`Revision ${view.version}: ${view.title}`} onClose=${() => setView(null)} size="large">
      <${Markdown} class="doc" src=${view.body} />
      ${view.version !== spec.version && html`<div class="form-actions"><button class="btn primary" onClick=${restore}>Restore this revision</button></div>`}
    <//>`}
  </details>`;
}

// Lines of a spec that can turn into tickets: paragraphs, list items, headings.
const LINE_SEL = 'p, li, h2, h3, h4, h5, h6';
const ownText = (el) => {
  const copy = el.cloneNode(true);
  copy.querySelectorAll('ul, ol, .spec-line-tools').forEach((n) => n.remove());
  return copy.textContent.replace(/\s+/g, ' ').trim();
};

// Adds a "Make a ticket" link to each line, and at its end the dial, #N and status of tickets made from it.
function useSpecLines(spec, tickets) {
  return useCallback((root) => {
    if (!spec || !tickets) return;
    root.querySelectorAll('.spec-line-tools').forEach((n) => n.remove());
    const byKey = new Map();
    for (const t of tickets) {
      if (!t.spec_ref) continue;
      const k = specKey(t.spec_ref);
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(t);
    }
    root.querySelectorAll(LINE_SEL).forEach((el) => {
      if (el.tagName === 'P' && el.closest('li')) return; // the list item handles it
      const text = ownText(el);
      const key = specKey(text);
      if (!key) return;
      el.classList.add('spec-line');
      const tools = document.createElement('span');
      tools.className = 'spec-line-tools';
      tools.contentEditable = 'false';
      for (const t of byKey.get(key) || []) {
        const tk = document.createElement('span');
        tk.className = 'spec-tk';
        render(html`<${Dial} status=${t.status} size=${14} /><a class=${'spec-badge' + (isClosed(t.status) ? ' closed' : '')} href=${'#/t/' + t.number}
          title=${t.title}>${'#' + t.number}</a><span>${statusLabel(t.status)}</span>`, tk);
        tools.append(tk);
      }
      const add = document.createElement('a');
      add.className = 'spec-line-add';
      add.href = `#/new?spec=${spec.number}&kind=task&ref=${encodeURIComponent(text)}`;
      add.title = 'Make a ticket from this line';
      add.setAttribute('aria-label', 'Make a ticket from this line');
      add.textContent = 'Make a ticket';
      tools.append(add);
      const nested = [...el.children].find((n) => n.tagName === 'UL' || n.tagName === 'OL');
      if (nested) el.insertBefore(tools, nested); else el.append(tools);
    });
  }, [spec?.id, spec?.body, tickets]);
}

export function SpecPage({ id, route }) {
  const st = useStore();
  const [editing, setEditing] = useState(route.query.get('edit') === '1');
  const { data, error, loading, reload } = useAsync(() => get(`/specs/${id}`), [id, editing ? 0 : st.tick]);
  const [markupEl, openMarkup] = useMarkup({ onSaved: () => reload() });

  useEffect(() => {
    if (!data) return;
    document.title = `${data.spec.title} · Bench`;
    if (data.spec.workspace_id !== workspace()?.id) switchWorkspace(data.spec.workspace_id, { stay: true });
  }, [data]);
  useEffect(() => { if (route.query.get('edit') === '1') go(`/specs/${id}`, { replace: true }); }, []);
  const decorate = useSpecLines(data?.spec, data?.tickets);

  if (error?.status === 404) return html`<div class="page"><${NotFound} signedIn what="spec" /></div>`;
  if (error) return html`<div class="page"><${ErrorNote} error=${error} retry=${reload} /><p><a href="#/specs">All specs</a></p></div>`;
  if (loading && !data) return html`<div class="page"><${Loading} /></div>`;
  const { spec, signoffs, versions, tickets, demos, comments, files } = data;
  const closed = tickets.filter((t) => isClosed(t.status)).length;
  const doing = tickets.filter((t) => t.status === 'doing').length;
  const share = (n) => (n / tickets.length) * 100 + '%';
  const at = SPEC_STATUSES.findIndex((s) => s.id === spec.status);
  const setStatus = async (status) => {
    try { await patch(`/specs/${spec.number}`, { status }); } catch (e) { toast(e.message, 'error'); }
    reload(); refreshSpecs();
  };

  const openImage = async (fileId) => {
    const f = files.find((x) => x.number === fileId) || (await get(`/files/${fileId}`).then((r) => r.file, () => null));
    if (f) openMarkup(f);
  };
  const remove = async () => {
    const lost = [`all ${plural(versions.length, 'revision')}`, comments.length && plural(comments.length, 'comment'), signoffs.length && plural(signoffs.length, 'sign-off')].filter(Boolean);
    const kept = [tickets.length && plural(tickets.length, 'linked ticket'), demos.length && plural(demos.length, 'demo'), files.length && plural(files.length, 'screen')].filter(Boolean);
    if (!confirm(`Delete the spec “${spec.title}”? This deletes its text${lost.length > 1 ? ', ' + lost.slice(0, -1).join(', ') + ' and ' + lost[lost.length - 1] : ' and ' + lost[0]}. ${kept.length ? `Its ${kept.join(', ')} stay, just unlinked. ` : ''}This can’t be undone.`)) return;
    try { await del(`/specs/${spec.number}`); await refreshSpecs(); go('/specs'); } catch (e) { toast(e.message, 'error'); }
  };
  const newDemo = async () => {
    try {
      const { demoTemplate } = await import('./demos.js');
      const r = await post('/demos', { title: `${spec.title} demo`, spec_id: spec.id, html: demoTemplate(settings().site_url ? 'page' : 'blank') });
      go(`/demos/${r.demo.number}`);
    } catch (e) { toast(e.message, 'error'); }
  };

  return html`<div class="page spec-page">
    <a class="back" href="#/specs"><${Icon} name="chevron-left" size=${15} /> Specs</a>
    ${editing
      ? html`<${SpecEditor} spec=${spec} onCancel=${(reloadAfter) => { setEditing(false); if (reloadAfter) reload(); }}
          onDone=${() => { setEditing(false); reload(); refreshSpecs(); toast('Saved'); }} />`
      : html`
        <header class="spec-head">
          <div class="grow">
            <h1 dir="auto">${spec.title}</h1>
            <p class="lede-sub">S-${spec.number}, revision ${spec.version} by ${nameOf(spec.updated_by)}, ${ago(spec.updated_at)}</p>
          </div>
          <button class="btn" onClick=${() => setEditing(true)}><${Icon} name="pencil" size=${14} /> Edit</button>
        </header>
        <div class="steps-row">
          <div class="steps" role="group" aria-label="Status">
            ${SPEC_STATUSES.map((s, i) => html`<button type="button" key=${s.id} class=${'step' + (i < at ? ' passed' : i === at ? ' now' : '')}
              aria-current=${i === at ? 'step' : undefined} onClick=${() => { if (s.id !== spec.status) setStatus(s.id); }}>${s.label}</button>`)}
          </div>
        </div>`}

    <div class="spec-grid">
    <div class="spec-main">
    ${!editing && html`
        <article class="doc-wrap">
          <${Markdown} class="doc spec-doc" src=${spec.body} onImage=${openImage} decorate=${decorate}
            empty=${html`<button class="placeholder-btn" onClick=${() => setEditing(true)}>This spec is empty. Write it.</button>`} />
        </article>
        <${History} spec=${spec} versions=${versions} onRestored=${() => { reload(); refreshSpecs(); }} />`}

    <section class="block">
      <header class="block-head">
        <h2>Tickets</h2>
        <span class="grow"></span>
        <a class="btn ghost small" href=${`#/new?spec=${spec.number}&kind=task`}><${Icon} name="plus" size=${14} /> New ticket</a>
      </header>
      ${tickets.length ? html`<div class="list compact">
        ${tickets.map((t) => html`<a class=${'trow' + (isClosed(t.status) ? ' closed' : '')} href=${'#/t/' + t.number} key=${t.id}>
          <span class="trow-status"><${Dial} status=${t.status} /></span>
          <span class="trow-num">${t.number}</span>
          <span class="trow-title"><${KindIcon} kind=${t.kind} /><span dir="auto">${t.title}</span>
            ${t.spec_ref && !specHasLine(spec.body, t.spec_ref) ? html`<span class="chip small" title=${`From: “${t.spec_ref}”`}>spec line changed</span>` : null}</span>
          <span class="trow-who"><${Avatar} id=${t.assignee_id} size=${20} showEmpty=${false} /></span>
        </a>`)}
      </div>` : html`<p class="muted small">Link tickets to this spec from the ticket’s Spec field, or add one here.</p>`}
    </section>

    <section class="block">
      <header class="block-head">
        <h2>Demos</h2>
        <span class="grow"></span>
        <button class="btn ghost small" onClick=${newDemo}><${Icon} name="plus" size=${14} /> New demo</button>
      </header>
      ${demos.length ? html`<ul class="link-list">
        ${demos.map((d) => html`<li key=${d.id}><a href=${'#/demos/' + d.number}><${Icon} name="app-window" size=${15} /> <span dir="auto">${d.title}</span></a>
          <span class="muted small">${nameOf(d.updated_by)}, <${Time} iso=${d.updated_at} /></span></li>`)}
      </ul>` : html`<p class="muted small">Prototype how this could look before anyone builds it.</p>`}
    </section>

    <section class="block">
      <header class="block-head"><h2>Discussion</h2></header>
      <${Thread} items=${comments} files=${files} onChanged=${reload} onOpenFile=${openMarkup}
        opener=${{ user_id: spec.created_by, at: spec.created_at, text: 'started this spec' }} />
      <${Composer} parentType="spec" parentId=${spec.id} onPosted=${reload} />
    </section>
    </div>
    <aside class="spec-side" aria-label="Sign-off and progress">
      <${SignOff} spec=${spec} signoffs=${signoffs} onChange=${() => { reload(); refreshSpecs(); }} />
      <section class="side-box" aria-label="Tickets">
        <h2>Tickets</h2>
        ${tickets.length ? html`<span class="bar big" aria-hidden="true"><span style=${{ width: share(closed) }}></span><span class="doing" style=${{ width: share(doing) }}></span></span>
          <p class="muted small">${closed} of ${tickets.length} closed${doing ? `, ${doing} in progress` : ''}</p>` : html`<p class="muted small">No tickets yet.</p>`}
      </section>
    </aside>
    </div>
    <p class="page-foot row gap">
      <button class="btn ghost small" onClick=${async () => {
        try { await patch(`/specs/${spec.number}`, { archived: !spec.archived_at }); await refreshSpecs(); reload(); toast(spec.archived_at ? 'Restored' : 'Archived. It’s hidden from the Specs list and pickers.'); } catch (e) { toast(e.message, 'error'); }
      }}><${Icon} name=${spec.archived_at ? 'archive-restore' : 'archive'} size=${14} /> ${spec.archived_at ? 'Restore from archive' : 'Archive spec'}</button>
      <button class="btn ghost danger small" onClick=${remove}><${Icon} name="trash-2" size=${14} /> Delete spec</button></p>
    ${markupEl}
  </div>`;
}
