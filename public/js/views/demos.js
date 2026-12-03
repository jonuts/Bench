// Demos: small HTML prototypes of new features, previewed live at phone,
// tablet or desktop width. They run sandboxed, so scripts can't touch Bench.

import { html, useEffect, useRef, useState } from 'preact';
import { del, get, patch, post } from '../api.js';
import { plural } from '../format.js';
import { getState, go, refreshSpecs, settings, switchWorkspace, useStore, workspace } from '../store.js';
import {
  Composer, Empty, ErrorNote, Icon, Loading, Modal, SpecOptions, Thread, Time, nameOf, toast, useAsync, useMarkup,
} from '../ui.js';
import { NotFound } from './landing.js';

const DEVICES = [
  { id: 'phone', label: 'Phone', icon: 'smartphone', width: 390 },
  { id: 'tablet', label: 'Tablet', icon: 'tablet', width: 820 },
  { id: 'desktop', label: 'Desktop', icon: 'monitor', width: 1280 },
];

// The site templates only make sense when the workspace has a website.
function templates() {
  const name = settings().workspace_name || 'Site';
  const list = [];
  if (settings().site_url) {
    list.push({ id: 'page', label: `${name} page`, hint: 'The live site’s header, footer and stylesheet, ready for a new section.' });
    list.push({ id: 'component', label: `${name} component`, hint: 'Just the site’s styles, for mocking one piece in isolation.' });
  }
  list.push({ id: 'blank', label: 'Blank page', hint: 'An empty HTML page with nothing loaded.' });
  return list;
}

export function demoTemplate(kind) {
  const site = (settings().site_url || 'https://microbrands.store').replace(/\/+$/, '');
  const name = settings().workspace_name || 'Lug to Lug';
  const head = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<!-- Relative links resolve against the live site, so its CSS and images load. -->
<base href="${site}/">
<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Public+Sans:wght@400;500;600&family=Source+Serif+4:opsz,wght@8..60,400;8..60,600&display=swap">
<link rel="stylesheet" href="/static/style.css">
<style>
  /* Styles for the new feature go here. */

</style>
</head>`;
  if (kind === 'blank') {
    return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<style>
  body { font-family: system-ui, sans-serif; margin: 2rem; }
</style>
</head>
<body>
  <h1>Hello</h1>
</body>
</html>
`;
  }
  if (kind === 'component') {
    return `${head}
<body>
<main id="main">
  <!-- Mock one component here, e.g. a new filter or a result card. -->
  <section class="intro">
    <h2>Component name</h2>
    <p class="lede">What it does, in one line.</p>
  </section>
</main>
</body>
</html>
`;
  }
  return `${head}
<body>
<header class="masthead">
  <a class="wordmark" href="/" aria-label="${name} home">
    <svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 6.5V12l3.5 2"/><path d="M9.5 1.5h5M9.5 22.5h5"/></svg>
    ${name}
  </a>
  <nav aria-label="Main">
    <a href="/">Search</a>
    <a href="/brands/">Brands</a>
    <a href="/about/">About</a>
  </nav>
</header>
<main id="main">
  <section class="intro">
    <h1>New feature</h1>
    <p class="lede">Say what it is and why someone would use it.</p>
  </section>

  <!-- Build the mock below. -->

</main>
<footer class="foot">
  <p>Prototype. Prices and data here are made up.</p>
</footer>
</body>
</html>
`;
}

function NewDemo({ onClose, specId }) {
  const [title, setTitle] = useState('');
  const [tpl, setTpl] = useState(() => templates()[0].id);
  // The address names the spec by number; the form works with its id.
  const [spec, setSpec] = useState(() => String(getState().specs.find((s) => String(s.number) === String(specId))?.id || ''));
  const [busy, setBusy] = useState(false);
  const create = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const r = await post('/demos', { title: title.trim() || 'Untitled demo', html: demoTemplate(tpl), spec_id: spec ? Number(spec) : null });
      go(`/demos/${r.demo.number}`);
    } catch (err) { toast(err.message, 'error'); setBusy(false); }
  };
  return html`<${Modal} title="New demo" onClose=${onClose}>
    <form class="form" onSubmit=${create}>
      <label class="field"><span class="field-label">Name</span>
        <input dir="auto" value=${title} autoFocus placeholder="Brand page with lug-width chips" onInput=${(e) => setTitle(e.target.value)} /></label>
      <fieldset class="field choices"><legend class="field-label">Start from</legend>
        ${templates().map((t) => html`<label class=${'choice' + (tpl === t.id ? ' on' : '')} key=${t.id}>
          <input type="radio" name="tpl" value=${t.id} checked=${tpl === t.id} onChange=${() => setTpl(t.id)} />
          <span><strong>${t.label}</strong><span class="muted small">${t.hint}</span></span></label>`)}
      </fieldset>
      <label class="field"><span class="field-label">Spec</span>
        <select value=${spec} onChange=${(e) => setSpec(e.target.value)}><${SpecOptions} /></select></label>
      <div class="form-actions"><button class="btn primary" disabled=${busy}>Create demo</button>
        <button type="button" class="btn ghost" onClick=${onClose}>Cancel</button></div>
    </form>
  <//>`;
}

export function DemosPage({ route }) {
  const st = useStore();
  const { data, error, loading, reload } = useAsync(() => get('/demos').then((r) => r.demos), [st.tick]);
  const [creating, setCreating] = useState(route.query.get('new') === '1');
  const [showArchived, setShowArchived] = useState(false);
  const archivedCount = (data || []).filter((x) => x.archived_at).length;
  const shown = (data || []).filter((x) => (showArchived ? x.archived_at : !x.archived_at));
  useEffect(() => { document.title = 'Demos · Bench'; refreshSpecs().catch(() => {}); }, []);
  return html`<div class="page demos-page">
    <header class="page-head">
      <h1>Demos</h1>
      <span class="grow"></span>
      <button class="btn primary" onClick=${() => setCreating(true)}><${Icon} name="plus" /> New demo</button>
    </header>
    <p class="page-lead">Prototype a feature in HTML and look at it on a phone, tablet and desktop before anyone builds it.</p>
    <${ErrorNote} error=${error} retry=${reload} />
    ${loading && !data ? html`<${Loading} />` : !shown.length && !archivedCount ? html`
      <${Empty} title="No demos yet" icon="app-window"><p>${settings().site_url ? 'Start from the site template to get the real header, fonts and styles.' : 'Start from a blank page, or add a website in Settings to get site templates.'}</p><//>`
      : html`<div class="list">
          ${shown.map((d) => html`<a class="srow" href=${'#/demos/' + d.number} key=${d.id}>
            <span class="demo-device"><${Icon} name=${(DEVICES.find((x) => x.id === d.device) || DEVICES[2]).icon} size=${16} /></span>
            <span class="srow-title" dir="auto">${d.title}</span>
            <span class="srow-meta">
              ${d.spec_title && html`<span class="muted small"><${Icon} name="file-text" size=${12} /> ${d.spec_title}</span>`}
              ${d.comment_count ? html`<span class="meta-count"><${Icon} name="message-square" size=${13} />${d.comment_count}</span>` : null}
            </span>
            <span class="trow-time">${nameOf(d.updated_by)}, <${Time} iso=${d.updated_at} /></span>
          </a>`)}
        </div>`}
    ${archivedCount ? html`<p class="archived-toggle"><button class="link-btn small" onClick=${() => setShowArchived(!showArchived)}>
      <${Icon} name="archive" size=${13} /> ${showArchived ? 'Back to current demos' : `${archivedCount} archived`}</button></p>` : null}
    ${creating && html`<${NewDemo} specId=${route.query.get('spec')} onClose=${() => setCreating(false)} />`}
  </div>`;
}

function useSize(ref) {
  const [size, setSize] = useState({ w: 0, h: 0 });
  useEffect(() => {
    if (!ref.current) return undefined;
    const ro = new ResizeObserver(([e]) => setSize({ w: e.contentRect.width, h: e.contentRect.height }));
    ro.observe(ref.current);
    return () => ro.disconnect();
  }, []);
  return size;
}

function Preview({ code, device }) {
  const stage = useRef();
  const size = useSize(stage);
  const [doc, setDoc] = useState(code);
  useEffect(() => {
    const t = setTimeout(() => setDoc(code), 350);
    return () => clearTimeout(t);
  }, [code]);
  const dev = DEVICES.find((d) => d.id === device) || DEVICES[2];
  const avail = Math.max(200, size.w - 32);
  const scale = Math.min(1, avail / dev.width);
  const h = Math.max(300, size.h - 32);
  return html`<div class="preview-stage" ref=${stage}>
    <div class=${'device ' + dev.id} style=${{ width: dev.width * scale + 'px', height: h + 'px' }}>
      <iframe title="Demo preview" sandbox="allow-scripts allow-forms allow-modals allow-popups" srcdoc=${doc}
        style=${{ width: dev.width + 'px', height: h / scale + 'px', transform: `scale(${scale})` }}></iframe>
    </div>
    ${scale < 1 && html`<span class="scale-note">${Math.round(scale * 100)}%</span>`}
  </div>`;
}

export function DemoPage({ id }) {
  const st = useStore();
  const { data, error, loading, reload, setData } = useAsync(() => get(`/demos/${id}`), [id]);
  const [code, setCode] = useState(null);
  const [state, setStateMsg] = useState('saved'); // saved | dirty | saving | conflict | error
  const [conflict, setConflict] = useState(null);
  const [pane, setPane] = useState(matchMedia('(max-width: 900px)').matches ? 'preview' : 'both');
  const versionRef = useRef(null);
  const codeRef = useRef(null);
  codeRef.current = code;
  const [markupEl, openMarkup] = useMarkup({ onSaved: () => reload() });

  useEffect(() => {
    if (data && code === null) { setCode(data.demo.html); versionRef.current = data.demo.version; }
    if (data) document.title = `${data.demo.title} · Bench`;
    if (data && data.demo.workspace_id !== workspace()?.id) switchWorkspace(data.demo.workspace_id, { stay: true });
  }, [data]);

  const save = async (base) => {
    if (codeRef.current === null) return;
    setStateMsg('saving');
    try {
      const sent = codeRef.current;
      const r = await patch(`/demos/${id}`, { html: sent, base_version: base ?? versionRef.current });
      versionRef.current = r.demo.version;
      setData((d) => ({ ...d, demo: r.demo }));
      setConflict(null);
      setStateMsg(codeRef.current === sent ? 'saved' : 'dirty');
    } catch (e) {
      if (e.status === 409) { setConflict(e.data.current); setStateMsg('conflict'); }
      else { setStateMsg('error'); toast(e.message, 'error'); }
    }
  };

  useEffect(() => {
    if (state !== 'dirty') return undefined;
    const t = setTimeout(() => save(), 1200);
    return () => clearTimeout(t);
  }, [code, state]);

  // Leaving the page with unsaved typing: send it off anyway.
  const stateRef = useRef(state);
  stateRef.current = state;
  useEffect(() => () => {
    if (stateRef.current === 'dirty' && codeRef.current !== null) {
      patch(`/demos/${id}`, { html: codeRef.current, base_version: versionRef.current }).catch(() => toast('Your last demo edits weren’t saved', 'error'));
    }
  }, []);

  useEffect(() => {
    const warn = (e) => { if (state === 'dirty' || state === 'saving') { e.preventDefault(); e.returnValue = ''; } };
    addEventListener('beforeunload', warn);
    return () => removeEventListener('beforeunload', warn);
  }, [state]);

  if (error?.status === 404) return html`<div class="page"><${NotFound} signedIn what="demo" /></div>`;
  if (error) return html`<div class="page"><${ErrorNote} error=${error} retry=${reload} /><p><a href="#/demos">All demos</a></p></div>`;
  if (loading && !data) return html`<div class="page"><${Loading} /></div>`;
  const d = data.demo;

  const update = async (fields) => {
    try { const r = await patch(`/demos/${id}`, fields); setData((x) => ({ ...x, demo: { ...r.demo } })); } catch (e) { toast(e.message, 'error'); }
  };
  const duplicate = async () => {
    try { const r = await post(`/demos/${id}/duplicate`); go(`/demos/${r.demo.number}`); toast('Made a copy'); } catch (e) { toast(e.message, 'error'); }
  };
  const remove = async () => {
    const n = data.comments?.length || 0;
    if (!confirm(`Delete the demo “${d.title}”? This deletes its HTML${n ? ` and ${plural(n, 'comment')}` : ''}. This can’t be undone.`)) return;
    try { await del(`/demos/${id}`); go('/demos'); } catch (e) { toast(e.message, 'error'); }
  };
  const onKey = (e) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
    if (e.key === 'Tab' && !e.shiftKey) {
      e.preventDefault();
      const el = e.target;
      const s = el.selectionStart;
      const v = el.value;
      const next = v.slice(0, s) + '  ' + v.slice(el.selectionEnd);
      setCode(next);
      setStateMsg('dirty');
      requestAnimationFrame(() => { el.selectionStart = el.selectionEnd = s + 2; });
    }
  };
  const label = { saved: 'Saved', dirty: 'Unsaved changes', saving: 'Saving…', conflict: 'Not saved', error: 'Not saved' }[state];
  const spec = getState().specs.find((s) => s.id === d.spec_id);

  return html`<div class="page demo-page">
    <header class="demo-bar">
      <a class="back" href="#/demos"><${Icon} name="chevron-left" size=${15} /> Demos</a>
      <input class="demo-title" dir="auto" value=${d.title} aria-label="Demo name"
        onBlur=${(e) => { if (e.target.value.trim() && e.target.value !== d.title) update({ title: e.target.value }); }}
        onKeyDown=${(e) => { if (e.key === 'Enter') e.target.blur(); }} />
      <span class=${'save-state ' + state} aria-live="polite">${label}</span>
      <span class="grow"></span>
      <div class="seg" role="group" aria-label="Preview size">
        ${DEVICES.map((x) => html`<button class=${d.device === x.id ? 'on' : ''} aria-pressed=${d.device === x.id} title=${`${x.label}, ${x.width}px wide`}
          onClick=${() => update({ device: x.id })}><${Icon} name=${x.icon} size=${15} /><span class="hide-sm">${x.label}</span></button>`)}
      </div>
      <a class="btn ghost small" href=${`/api/demos/${id}/view?ws=${d.workspace_id}`} target="_blank" rel="noopener" title="Open full screen in a new tab"><${Icon} name="maximize-2" size=${14} /><span class="hide-sm">Full screen</span></a>
    </header>
    ${conflict && html`<div class="notice warn" role="alert">
      <span><strong>${nameOf(conflict.updated_by)} changed this demo</strong> while you were editing.</span>
      <button class="btn small" onClick=${() => save(conflict.version)}>Keep mine</button>
      <button class="btn ghost small" onClick=${() => { setCode(conflict.html); versionRef.current = conflict.version; setConflict(null); setStateMsg('saved'); }}>Load theirs</button>
    </div>`}
    <div class="pane-tabs seg">
      <button class=${pane === 'code' ? 'on' : ''} onClick=${() => setPane('code')}>Code</button>
      <button class=${pane === 'preview' ? 'on' : ''} onClick=${() => setPane('preview')}>Preview</button>
    </div>
    <div class=${'demo-split pane-' + pane}>
      <textarea class="code-input" spellcheck="false" autocapitalize="off" autocomplete="off" wrap="off" aria-label="HTML"
        value=${code ?? ''} onInput=${(e) => { setCode(e.target.value); setStateMsg('dirty'); }} onKeyDown=${onKey}></textarea>
      <${Preview} code=${code ?? ''} device=${d.device} />
    </div>
    <div class="demo-foot">
      <label class="inline-select"><${Icon} name="file-text" size=${14} /><span class="muted small">Spec</span>
        <select value=${d.spec_id || ''} onChange=${(e) => update({ spec_id: e.target.value ? Number(e.target.value) : null })}><${SpecOptions} current=${d.spec_id} /></select>
      </label>
      ${spec && html`<a class="link-btn small" href=${'#/specs/' + spec.number}>Open spec</a>`}
      <span class="grow"></span>
      <button class="btn ghost small" onClick=${duplicate}><${Icon} name="copy" size=${14} /> Duplicate</button>
      <button class="btn ghost small" onClick=${async () => {
        try { const r = await patch(`/demos/${id}`, { archived: !d.archived_at }); setData((x) => ({ ...x, demo: { ...x.demo, archived_at: r.demo.archived_at } })); toast(d.archived_at ? 'Restored' : 'Archived'); } catch (e) { toast(e.message, 'error'); }
      }}><${Icon} name=${d.archived_at ? 'archive-restore' : 'archive'} size=${14} /> ${d.archived_at ? 'Restore' : 'Archive'}</button>
      <button class="btn ghost danger small" onClick=${remove}><${Icon} name="trash-2" size=${14} /> Delete</button>
    </div>
    <section class="block demo-discussion">
      <header class="block-head"><h2>Discussion</h2><span class="muted small">Last edit by ${nameOf(d.updated_by)}, <${Time} iso=${d.updated_at} /></span></header>
      <${Thread} items=${data.comments} files=${data.files} onChanged=${reload} onOpenFile=${openMarkup}
        opener=${{ user_id: d.created_by, at: d.created_at, text: 'made this demo' }} />
      <${Composer} parentType="demo" parentId=${d.id} onPosted=${reload} placeholder="What works, what doesn’t? Paste screenshots to point at things." />
    </section>
    ${markupEl}
  </div>`;
}
