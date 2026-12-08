// Screens: every image in one place. Dump a batch of screenshots here,
// mark them up, then turn them into tickets.

import { html, useEffect, useRef, useState } from 'preact';
import { del, filePath, get, patch } from '../api.js';
import { go, useStore } from '../store.js';
import {
  DropVeil, Empty, ErrorNote, FileThumb, Icon, Loading, Time, nameOf, toast, uploadAll, useDropFiles, useMarkup, usePasteImages,
} from '../ui.js';
import { CaptureButton } from './ticket.js';
import { settings } from '../store.js';

const SCOPES = [
  ['all', 'All'],
  ['unfiled', 'Not on a ticket'],
  ['tickets', 'On tickets'],
  ['specs', 'On specs and demos'],
];

function parentLink(f) {
  if (f.parent_type === 'ticket') return html`<a href=${'#/t/' + f.parent_number}>#${f.parent_number} <span dir="auto">${f.parent_title}</span></a>`;
  if (f.parent_type === 'spec') return html`<a href=${'#/specs/' + f.parent_number}>Spec: <span dir="auto">${f.parent_title}</span></a>`;
  if (f.parent_type === 'demo') return html`<a href=${'#/demos/' + f.parent_number}>Demo: <span dir="auto">${f.parent_title}</span></a>`;
  return html`<span class="muted">Not on a ticket yet</span>`;
}

export function ScreensPage({ route }) {
  const st = useStore();
  const scope = route.query.get('scope') || 'all';
  const [files, setFiles] = useState(null);
  const [error, setError] = useState(null);
  const [more, setMore] = useState(false);
  const [uploading, setUploading] = useState(0);
  const [captureUrl, setCaptureUrl] = useState(settings().site_url || '');
  const pickRef = useRef();

  const load = async (before) => {
    try {
      const r = await get(`/files?scope=${scope}${before ? '&before=' + before : ''}`);
      setFiles((fs) => (before ? [...(fs || []), ...r.files] : r.files));
      setMore(r.files.length === 60);
      setError(null);
    } catch (e) { setError(e); }
  };
  useEffect(() => { load(); }, [scope, st.tick]);
  useEffect(() => { document.title = 'Screens · Bench'; }, []);

  const replace = (nf) => setFiles((fs) => fs.map((x) => (x.id === nf.id ? { ...x, ...nf } : x)));
  const [markupEl, openMarkup, markupOpen] = useMarkup({
    onSaved: replace,
    onDelete: async (f, close) => {
      if (!confirm('Delete this screen? Its markup goes with it, and it disappears from the ticket or spec it’s on. This can’t be undone.')) return;
      await del(filePath(f));
      close();
      setFiles((fs) => fs.filter((x) => x.id !== f.id));
    },
    aside: (f, close) => html`<div class="side-actions">
      <p class="small">${parentLink(f)}</p>
      ${f.source_url && html`<p class="small muted">Captured from <a href=${f.source_url} target="_blank" rel="noopener">${f.source_url}</a></p>`}
      ${f.parent_type !== 'ticket' && html`
        <button class="btn small" onClick=${() => { close(); go(`/new?file=${f.number}&kind=feedback${f.source_url ? '&url=' + encodeURIComponent(f.source_url) : ''}`); }}>
          <${Icon} name="plus" size=${14} /> New ticket from this screen</button>
        <button class="btn ghost small" onClick=${async () => {
          const n = prompt('Attach to which ticket number?');
          const num = Number(String(n || '').replace('#', ''));
          if (!num) return;
          try {
            await patch(filePath(f), { parent_type: 'ticket', parent_number: num });
            toast(`Attached to #${num}`);
            close();
            load();
          } catch (e) { toast(e.message, 'error'); }
        }}>Attach to a ticket…</button>`}
    </div>`,
  });

  const add = async (list) => {
    setUploading(list.length);
    await uploadAll(list, {}, () => setUploading((n) => n - 1));
    setUploading(0);
    if (scope !== 'all' && scope !== 'unfiled') go('/screens?scope=unfiled');
    else load();
  };
  usePasteImages(add, !markupOpen);
  const dropping = useDropFiles(add, !markupOpen);

  return html`<div class="page screens-page">
    <${DropVeil} show=${dropping} />
    <header class="page-head">
      <h1>Screens</h1>
      <span class="grow"></span>
      <button class="btn" onClick=${() => pickRef.current.click()}><${Icon} name="upload" size=${15} /> Upload</button>
      <input ref=${pickRef} type="file" accept="image/*" multiple hidden onChange=${(e) => { add([...e.target.files]); e.target.value = ''; }} />
    </header>
    <p class="page-lead">Paste or drop screenshots anywhere on this page. Mark them up, then make tickets from them.</p>
    ${st.session.capture_enabled && html`<div class="capture-row">
      <input type="url" value=${captureUrl} onInput=${(e) => setCaptureUrl(e.target.value)} aria-label="Page to capture" />
      <${CaptureButton} url=${captureUrl} onCaptured=${() => { if (scope === 'all' || scope === 'unfiled') load(); else go('/screens?scope=unfiled'); }} />
    </div>`}
    <nav class="tabs" aria-label="Filter screens">
      ${SCOPES.map(([id, label]) => html`<a class=${scope === id ? 'on' : ''} href=${'#/screens' + (id === 'all' ? '' : '?scope=' + id)}>${label}</a>`)}
    </nav>
    <${ErrorNote} error=${error} retry=${() => load()} />
    ${!files ? html`<${Loading} />` : !files.length && !uploading ? html`
      <${Empty} title="No screens here yet" icon="image"><p>Paste a screenshot with Ctrl/⌘ V, or drop images onto this page.</p><//>`
      : html`<div class="gallery">
          ${uploading > 0 && html`<div class="thumb uploading"><span>Uploading ${uploading}…</span></div>`}
          ${files.map((f) => html`<div class="gallery-item" key=${f.id}>
            <${FileThumb} file=${f} onOpen=${openMarkup} />
            <p class="gallery-meta small">${parentLink(f)}<br /><span class="muted">${nameOf(f.created_by)}, <${Time} iso=${f.created_at} /></span></p>
          </div>`)}
        </div>
        ${more && html`<button class="btn ghost" onClick=${() => load(files[files.length - 1].id)}>Show older screens</button>`}`}
    ${markupEl}
  </div>`;
}
