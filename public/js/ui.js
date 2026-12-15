// Shared UI pieces: icons, avatars, status dials, markdown, modals, toasts,
// comment threads, file thumbnails, paste/drop handling.

import { html, useCallback, useEffect, useMemo, useRef, useState } from 'preact';
import { del, imageFilesFrom, patch, post, uploadFile, filePath, fileUrl } from './api.js';
import {
  STATUSES, ago, bytes, fullDate, initials, kindOf, plural, priorityLabel, shortDate, statusLabel,
} from './format.js';
import { ICONS } from './icons.js';
import { renderMarkdown } from './markdown.js';
import { MarkupEditor, Overlay, pinsOf } from './markup.js';
import { firstName, getState, me, member, people, useStore } from './store.js';

export function Icon({ name, size = 16, class: cls = '', title }) {
  return html`<svg class=${'icon ' + cls} width=${size} height=${size} viewBox="0 0 24 24" fill="none"
    stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"
    aria-hidden=${title ? undefined : 'true'} role=${title ? 'img' : undefined}
    dangerouslySetInnerHTML=${{ __html: (title ? `<title>${title}</title>` : '') + (ICONS[name] || '') }}></svg>`;
}

export function Avatar({ id, size = 22, showEmpty = true }) {
  const m = member(id);
  if (!m) {
    return showEmpty ? html`<span class="avatar none" style=${{ '--s': size + 'px' }} title="Nobody"></span>` : null;
  }
  if (m.kind === 'agent') {
    return html`<span class="avatar agent" style=${{ '--s': size + 'px' }} title=${m.name}><${Icon} name="sparkles" size=${Math.round(size * 0.6)} /></span>`;
  }
  return html`<span class=${'avatar c' + (m.color % 6)} style=${{ '--s': size + 'px' }} title=${m.name}>${initials(m.name)}</span>`;
}

// Entries with no person behind them come from the GitHub integration.
export const nameOf = (id) => (id === null || id === undefined ? 'GitHub' : me() && id === me().id ? 'You' : firstName(id));
// "You (via Claude)" for work done through a connected app (timeline lines; comments show a tag instead).
export const byline = (id, via) => (via ? `${nameOf(id)} (via ${via})` : nameOf(id));

// Status glyph: a little dial that fills as work moves along.
export function Dial({ status, size = 16 }) {
  const ring = html`<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5" />`;
  let body;
  switch (status) {
    case 'new':
      body = html`<circle cx="8" cy="8" r="6.25" fill="none" stroke="currentColor" stroke-width="1.5" stroke-dasharray="2.4 2.1" />`;
      break;
    case 'doing':
      // Yellow half in both modes. The ring is yellow on dark and ink on light, so it still shows on white.
      body = html`<circle cx="8" cy="8" r="6.25" fill="none" stroke="var(--doing-ring)" stroke-width="1.5" /><path d="M8 8V3.4A4.6 4.6 0 0 1 8 12.6Z" fill="var(--lume)" stroke="var(--doing-ring)" stroke-width=".8" />`;
      break;
    case 'review':
      body = html`${ring}<path d="M8 8V3.4A4.6 4.6 0 1 1 3.4 8Z" fill="currentColor" stroke="currentColor" stroke-width=".8" />`;
      break;
    case 'done':
      body = html`<circle cx="8" cy="8" r="7" fill="currentColor" /><path d="M4.9 8.3l2.1 2.1 4.2-4.5" fill="none" stroke="var(--dial-check, var(--panel))" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" />`;
      break;
    case 'wontdo':
      body = html`${ring}<path d="M3.9 12.1 12.1 3.9" stroke="currentColor" stroke-width="1.5" />`;
      break;
    default:
      body = ring;
  }
  return html`<svg class="dial" width=${size} height=${size} viewBox="0 0 16 16" role="img" aria-label=${statusLabel(status)}>
    <title>${statusLabel(status)}</title>${body}</svg>`;
}

export function KindIcon({ kind, size = 14 }) {
  const k = kindOf(kind);
  return html`<span class="kind" title=${k.label}><${Icon} name=${k.icon} size=${size} /></span>`;
}

export function Priority({ priority }) {
  if (!priority || priority === 'normal') return null;
  return html`<span class=${'prio ' + priority}>${priorityLabel(priority)}</span>`;
}

export function Time({ iso, prefix = '' }) {
  if (!iso) return null;
  return html`<time datetime=${iso} title=${fullDate(iso)}>${prefix}${ago(iso)}</time>`;
}

// Flip the nth "- [ ]" checklist item in a markdown source.
export function toggleTask(src, n) {
  let i = -1;
  return src.replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[)([ xX])(\])/gm, (m, a, mark, b) => {
    i += 1;
    return i === n ? a + (mark === ' ' ? 'x' : ' ') + b : m;
  });
}

export function Markdown({ src, class: cls = '', onImage, onToggleTask, empty, decorate }) {
  const ref = useRef();
  const out = useMemo(() => renderMarkdown(src), [src]);
  useEffect(() => {
    if (!ref.current) return;
    if (onImage) {
      ref.current.querySelectorAll('img[src^="/api/files/"]').forEach((img) => {
        img.classList.add('clickable');
        img.title = 'Open and mark up';
        img.onclick = () => onImage(Number(img.getAttribute('src').split(/[/?]/)[3]));
      });
    }
    if (onToggleTask) {
      ref.current.querySelectorAll('input[type="checkbox"]').forEach((cb, i) => {
        cb.disabled = false;
        cb.onchange = () => onToggleTask(i);
      });
    }
    if (decorate) decorate(ref.current);
  }, [out, onImage, onToggleTask, decorate]);
  if (!String(src || '').trim()) return empty || null;
  return html`<div ref=${ref} class=${'md ' + cls} dangerouslySetInnerHTML=${{ __html: out }}></div>`;
}

// ---------- feedback ----------

let toastList = [];
let toastSet = null;
export function toast(msg, kind = 'info') {
  const id = Math.random().toString(36).slice(2);
  toastList = [...toastList, { id, msg, kind }];
  toastSet?.(toastList);
  setTimeout(() => {
    toastList = toastList.filter((t) => t.id !== id);
    toastSet?.(toastList);
  }, kind === 'error' ? 6500 : 3200);
}
export function Toasts() {
  const [list, setList] = useState(toastList);
  useEffect(() => { toastSet = setList; return () => { toastSet = null; }; }, []);
  return html`<div class="toasts" role="status" aria-live="polite">
    ${list.map((t) => html`<div key=${t.id} class=${'toast ' + t.kind}>${t.msg}</div>`)}
  </div>`;
}

export function Loading({ label = 'Loading…' }) {
  return html`<div class="loading" aria-busy="true"><span class="tick"></span>${label}</div>`;
}

export function ErrorNote({ error, retry }) {
  if (!error) return null;
  return html`<div class="error-note" role="alert">
    <${Icon} name="triangle-alert" /><span>${error.message || String(error)}</span>
    ${retry && html`<button class="btn small" onClick=${retry}>Try again</button>`}
  </div>`;
}

export function Empty({ title, children, icon = 'inbox' }) {
  return html`<div class="empty"><${Icon} name=${icon} size=${22} /><p class="empty-title">${title}</p>${children}</div>`;
}

export function Modal({ title, onClose, children, size = '' }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [onClose]);
  return html`<div class="modal-back" onMouseDown=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class=${'modal ' + size} role="dialog" aria-modal="true" aria-label=${title}>
      <header class="modal-head"><h2 dir="auto">${title}</h2>
        <button class="icon-btn" onClick=${onClose} aria-label="Close"><${Icon} name="x" /></button></header>
      <div class="modal-body">${children}</div>
    </div>
  </div>`;
}

// Phones: My work and Inbox are one place, "For you", with a switch between them.
export function ForYouSwitch({ at }) {
  const st = useStore();
  return html`<nav class="foryou-switch" aria-label="For you">
    <a class=${at === 'inbox' ? 'on' : ''} href="#/inbox" aria-current=${at === 'inbox' ? 'page' : undefined}>Needs you${st.pulse.inbox ? html` <span class="badge">${st.pulse.inbox}</span>` : null}</a>
    <a class=${at === 'me' ? 'on' : ''} href="#/me" aria-current=${at === 'me' ? 'page' : undefined}>My tickets</a>
  </nav>`;
}

// Phones: a panel that slides up from the bottom, for picking one thing (status, and so on).
export function Sheet({ title, onClose, children }) {
  useEffect(() => {
    const k = (e) => { if (e.key === 'Escape') onClose(); };
    addEventListener('keydown', k);
    return () => removeEventListener('keydown', k);
  }, [onClose]);
  return html`<div class="sheet-back" onClick=${(e) => { if (e.target === e.currentTarget) onClose(); }}>
    <div class="sheet" role="dialog" aria-modal="true" aria-label=${title}>
      <header class="sheet-head"><h2>${title}</h2><button class="btn ghost" onClick=${onClose}>Done</button></header>
      ${children}
    </div>
  </div>`;
}

// ---------- data hooks ----------

export function useAsync(fn, deps) {
  const [st, setSt] = useState({ data: null, error: null, loading: true });
  const seq = useRef(0);
  const run = useCallback(async (quiet) => {
    const n = ++seq.current;
    if (!quiet) setSt((s) => ({ ...s, loading: true, error: null }));
    try {
      const data = await fn();
      if (n === seq.current) setSt({ data, error: null, loading: false });
    } catch (error) {
      if (n === seq.current) setSt((s) => ({ ...s, error, loading: false }));
    }
  }, deps);
  useEffect(() => { run(); }, [run]);
  const setData = useCallback((d) => setSt((s) => ({ ...s, data: typeof d === 'function' ? d(s.data) : d })), []);
  return { ...st, reload: () => run(true), setData };
}

// Paste images anywhere on the page (except into fields that handle it themselves).
export function usePasteImages(handler, active = true) {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!active) return undefined;
    const f = (e) => {
      if (e.defaultPrevented) return;
      const files = imageFilesFrom(e.clipboardData).filter((x) => x.type.startsWith('image/'));
      if (!files.length) return;
      e.preventDefault();
      ref.current(files);
    };
    document.addEventListener('paste', f);
    return () => document.removeEventListener('paste', f);
  }, [active]);
}

// Drop files anywhere on the page. Returns true while files are dragged over.
export function useDropFiles(handler, active = true) {
  const ref = useRef(handler);
  ref.current = handler;
  const [over, setOver] = useState(false);
  useEffect(() => {
    if (!active) return undefined;
    let depth = 0;
    const isFiles = (e) => [...(e.dataTransfer?.types || [])].includes('Files');
    const enter = (e) => { if (!isFiles(e)) return; depth++; setOver(true); };
    const leave = (e) => { if (!isFiles(e)) return; depth = Math.max(0, depth - 1); if (!depth) setOver(false); };
    const overFn = (e) => { if (isFiles(e)) e.preventDefault(); };
    const drop = (e) => {
      if (!isFiles(e)) return;
      e.preventDefault();
      depth = 0;
      setOver(false);
      const files = imageFilesFrom(e.dataTransfer);
      if (files.length) ref.current(files);
    };
    document.addEventListener('dragenter', enter);
    document.addEventListener('dragleave', leave);
    document.addEventListener('dragover', overFn);
    document.addEventListener('drop', drop);
    return () => {
      document.removeEventListener('dragenter', enter);
      document.removeEventListener('dragleave', leave);
      document.removeEventListener('dragover', overFn);
      document.removeEventListener('drop', drop);
    };
  }, [active]);
  return over;
}

export function DropVeil({ show, label = 'Drop to add screens' }) {
  if (!show) return null;
  return html`<div class="drop-veil"><div><${Icon} name="upload" size=${28} /><p>${label}</p></div></div>`;
}

// Uploads several files, reporting progress via setBusy(count).
export async function uploadAll(files, opts, onEach) {
  const out = [];
  for (const f of files) {
    try {
      const up = await uploadFile(f, opts);
      out.push(up);
      onEach?.(up);
    } catch (e) {
      toast(`${f.name || 'File'}: ${e.message}`, 'error');
    }
  }
  return out;
}

export function useMarkup({ onSaved, onDelete, aside } = {}) {
  const [file, setFile] = useState(null);
  const el = file && html`<${MarkupEditor} key=${file.id} file=${file} onClose=${() => setFile(null)}
    onSaved=${onSaved} aside=${aside ? aside(file, () => setFile(null)) : null}
    onDelete=${onDelete ? () => onDelete(file, () => setFile(null)) : null} />`;
  return [el, setFile, !!file];
}

// ---------- files ----------

export function FileThumb({ file, onOpen, notes = false, onRemove }) {
  const isImg = String(file.content_type).startsWith('image/');
  const pins = isImg ? pinsOf(file) : [];
  if (String(file.content_type).startsWith('video/')) {
    return html`<figure class="thumb video">
      <video src=${fileUrl(file, 'raw')} controls preload="metadata" playsinline></video>
      ${onRemove && html`<button type="button" class="thumb-x icon-btn" title="Remove" onClick=${() => onRemove(file)}><${Icon} name="x" size=${14} /></button>`}
      <figcaption><span class="file-name" dir="auto" title=${file.name}>${file.name}</span></figcaption>
    </figure>`;
  }
  if (!isImg) {
    return html`<span class="thumb file"><a class="file-chip" href=${fileUrl(file, 'raw')} target="_blank" rel="noopener">
      <${Icon} name=${/pdf/.test(file.content_type) ? 'file-text' : 'paperclip'} size=${14} /><span class="file-name" dir="auto">${file.name}</span><span class="muted">${bytes(file.size)}</span></a>
      <a class="icon-btn" href=${fileUrl(file, 'download')} title="Download" download><${Icon} name="download" size=${14} /></a>
      ${onRemove && html`<button type="button" class="icon-btn" title="Remove" onClick=${() => onRemove(file)}><${Icon} name="x" size=${14} /></button>`}</span>`;
  }
  return html`<figure class="thumb">
    <button type="button" class="thumb-frame" onClick=${() => onOpen?.(file)} title="Open and mark up">
      <span class="thumb-clip"><span class="thumb-img">
        <img src=${`${fileUrl(file, 'thumb')}&t=${file.has_thumb}`} alt=${file.name} loading="lazy" />
        <${Overlay} file=${file} />
      </span></span>
    </button>
    ${onRemove && html`<button type="button" class="thumb-x icon-btn" title="Remove" onClick=${() => onRemove(file)}><${Icon} name="x" size=${14} /></button>`}
    <figcaption>
      <span class="file-name" dir="auto" title=${file.name}>${file.name}</span>
      ${pins.length ? html`<span class="count-chip" title="Pinned notes">${plural(pins.length, 'note')}</span>` : null}
    </figcaption>
    ${notes && pins.length ? html`<ol class="pin-list">
      ${pins.map((p) => html`<li key=${p.n}><span class="pin-badge sm" style=${{ background: p.c, color: p.c === '#ffffff' ? '#14213a' : '#fff' }}>${p.n}</span><span dir="auto">${p.note || html`<span class="muted">No note</span>`}</span></li>`)}
    </ol>` : null}
  </figure>`;
}

// ---------- change descriptions (timeline + activity) ----------

function refTitle(list, idv) {
  if (!idv) return 'none';
  const x = list.find((i) => i.id === idv);
  return x ? x.title : `#${idv} (deleted)`;
}

export function describeChange(ch) {
  const st = getState();
  switch (ch.field) {
    case 'status': return ['Status', statusLabel(ch.from), statusLabel(ch.to)];
    case 'kind': return ['Kind', kindOf(ch.from).label, kindOf(ch.to).label];
    case 'priority': return ['Priority', priorityLabel(ch.from), priorityLabel(ch.to)];
    case 'assignee_id': return ['Assignee', ch.from ? firstName(ch.from) : 'nobody', ch.to ? firstName(ch.to) : 'nobody'];
    case 'milestone_id': return ['Milestone', refTitle(st.milestones, ch.from), refTitle(st.milestones, ch.to)];
    case 'spec_id': return ['Spec', refTitle(st.specs, ch.from), refTitle(st.specs, ch.to)];
    case 'due_date': return ['Due', ch.from ? shortDate(ch.from) : 'none', ch.to ? shortDate(ch.to) : 'none'];
    case 'tags': return ['Tags', ch.from || 'none', ch.to || 'none'];
    case 'title': return ['Title', ch.from, ch.to];
    case 'page_url': return ['Page', ch.from || 'none', ch.to || 'none'];
    case 'body': return ['edited the description'];
    case 'files': return [`added ${plural(ch.to || 1, 'file')}`];
    case 'repeat': return ['Repeats', repeatLabel(ch.from), repeatLabel(ch.to)];
    case 'parent': return ['Parent', ch.from ? `#${ch.from}` : 'none', ch.to ? `#${ch.to}` : 'none'];
    case 'link': return [html`marked this as ${LINK_WORDS[ch.from] || ch.from} <a href=${'#/t/' + ch.to}>#${ch.to}</a>`];
    case 'unlink': return [html`removed the “${LINK_WORDS[ch.from] || ch.from}” link to <a href=${'#/t/' + ch.to}>#${ch.to}</a>`];
    case 'repeat_next': return [html`closed this round; the next one is <a href=${'#/t/' + ch.to}>#${ch.to}</a>`];
    case 'repeat_prev': return [html`repeats <a href=${'#/t/' + ch.to}>#${ch.to}</a>`];
    case 'moved': return [html`moved this from ${ch.from} to ${ch.to}`];
    case 'github': return [githubLine(ch)];
    default: return [ch.field];
  }
}

export const LINK_WORDS = { blocks: 'blocking', blocked_by: 'blocked by', relates: 'related to', duplicates: 'a duplicate of', duplicated_by: 'duplicated by' };

export const REPEATS = [
  { id: '', label: 'Doesn’t repeat' },
  { id: 'daily', label: 'Every day' },
  { id: 'weekdays', label: 'Every workday (Sun–Thu)' },
  { id: 'weekdays-mf', label: 'Every weekday (Mon–Fri)' },
  { id: 'weekly', label: 'Every week' },
  { id: 'biweekly', label: 'Every 2 weeks' },
  { id: 'monthly', label: 'Every month' },
  { id: 'quarterly', label: 'Every 3 months' },
  { id: 'yearly', label: 'Every year' },
];
export const repeatLabel = (id) => REPEATS.find((r) => r.id === (id || ''))?.label || id;

function githubLine(ch) {
  const link = html`<a href=${ch.url} target="_blank" rel="noopener">${ch.to === 'commit' ? html`<code>${ch.ref}</code>` : `PR ${ch.ref}`}</a>`;
  const where = ch.repo ? html` in ${ch.repo}` : '';
  if (ch.to === 'commit') return html`mentioned this in commit ${link}${where}: <span dir="auto">${ch.title}</span>`;
  const verb = { open: 'opened', draft: 'opened a draft', merged: 'merged', closed: 'closed' }[ch.state] || ch.state;
  return html`${verb} ${link}${where}: <span dir="auto">${ch.title}</span>`;
}

export function Changes({ changes }) {
  if (!changes || !changes.length) return null;
  return html`<span class="changes">
    ${changes.map((ch, i) => {
      const [label, from, to] = describeChange(ch);
      return html`<span class="chg" key=${i}>${from === undefined
        ? label
        : html`<span class="chg-label">${label}</span> <span class="chg-from" dir="auto">${from}</span><span class="chg-arrow" aria-label="changed to"> → </span><span class="chg-to" dir="auto">${to}</span>`}</span>`;
    })}
  </span>`;
}

export const parseChanges = (c) => {
  if (!c) return [];
  try { return JSON.parse(c); } catch { return []; }
};

// ---------- comment thread ----------

function CommentItem({ c, files, onChanged, onOpenFile }) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState(c.body);
  const mine = me() && c.user_id === me().id;
  const changes = parseChanges(c.changes);
  const save = async () => {
    try {
      await patch(`/comments/${c.id}`, { body: text });
      setEditing(false);
      onChanged?.();
    } catch (e) { toast(e.message, 'error'); }
  };
  const remove = async () => {
    if (!confirm('Delete this comment? Screens attached to it stay. This can’t be undone.')) return;
    try { await del(`/comments/${c.id}`); onChanged?.(); } catch (e) { toast(e.message, 'error'); }
  };
  return html`<article class="comment" id=${'c' + c.id}>
    <${Avatar} id=${c.user_id} size=${28} />
    <div class="comment-main">
      <header class="comment-head">
        <strong>${nameOf(c.user_id)}</strong>
        ${c.via && html`<span class="tag">via ${c.via}</span>`}
        <${Time} iso=${c.created_at} />
        ${c.edited_at && html`<span class="muted small" title=${fullDate(c.edited_at)}>edited</span>`}
        ${mine && !editing && html`<span class="comment-tools">
          <button class="link-btn" onClick=${() => { setText(c.body); setEditing(true); }}>Edit</button>
          <button class="link-btn" onClick=${remove}>Delete</button></span>`}
      </header>
      ${editing
        ? html`<div class="comment-edit">
            <${MentionArea} rows="4" value=${text} onValue=${setText}
              onKeyDown=${(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) save(); }} />
            <div class="row gap"><button class="btn primary small" onClick=${save}>Save</button>
              <button class="btn ghost small" onClick=${() => setEditing(false)}>Cancel</button></div></div>`
        : html`<${Markdown} src=${c.body} />`}
      ${files.length ? html`<div class="thumbs small">${files.map((f) => html`<${FileThumb} key=${f.id} file=${f} onOpen=${onOpenFile} />`)}</div>` : null}
      ${changes.filter((ch) => ch.field !== 'files').length ? html`<p class="comment-changes"><${Changes} changes=${changes.filter((ch) => ch.field !== 'files')} /></p>` : null}
    </div>
  </article>`;
}

function eventIcon(changes) {
  const f = changes[0]?.field;
  if (f === 'github') return changes[0].to === 'commit' ? 'git-commit-horizontal' : changes[0].state === 'merged' ? 'git-merge' : 'git-pull-request';
  if (f === 'link' || f === 'unlink') return 'link-2';
  if (f === 'repeat_next' || f === 'repeat_prev' || f === 'repeat') return 'repeat';
  if (f === 'moved') return 'arrow-right-left';
  return 'pencil';
}

export function Thread({ items, files = [], onChanged, onOpenFile, opener }) {
  const byComment = {};
  for (const f of files) if (f.comment_id) (byComment[f.comment_id] ||= []).push(f);
  return html`<div class="thread">
    ${opener && html`<div class="event">
      <span class="event-dot"><${Icon} name="plus" size=${12} /></span>
      <span><strong>${opener.name || nameOf(opener.user_id)}</strong> ${opener.text} <${Time} iso=${opener.at} /></span>
    </div>`}
    ${items.map((c) => (c.body || (byComment[c.id] || []).length
      ? html`<${CommentItem} key=${c.id} c=${c} files=${byComment[c.id] || []} onChanged=${onChanged} onOpenFile=${onOpenFile} />`
      : html`<div class="event" key=${c.id} id=${'c' + c.id}>
          <span class="event-dot"><${Icon} name=${eventIcon(parseChanges(c.changes))} size=${11} /></span>
          <span><strong>${byline(c.user_id, c.via)}</strong> <${Changes} changes=${parseChanges(c.changes)} /> <${Time} iso=${c.created_at} /></span>
        </div>`))}
  </div>`;
}

// Half-written comments are kept in this browser, per ticket/spec/demo, so a stray click, a reload or a
// dropped connection doesn't cost what you typed. They're dropped once posted, and on sign-out.
const DRAFT = 'bench:draft:';
const draftKey = (type, id) => `${DRAFT}${getState().session?.workspace?.id ?? 0}:${type}:${id}`;
export function clearDrafts() {
  try { for (const k of Object.keys(localStorage)) if (k.startsWith(DRAFT)) localStorage.removeItem(k); } catch { /* storage unavailable */ }
}

// Keyed by what it's attached to, so moving between tickets never carries one draft into another.
export function Composer(props) {
  return html`<${ComposerBox} key=${props.parentType + ':' + props.parentId} ...${props} />`;
}

function ComposerBox({ parentType, parentId, status, onPosted, placeholder = 'Write a comment. @name to mention, paste or drop files to attach them.' }) {
  const key = useRef(draftKey(parentType, parentId)).current;
  const [body, setBodyState] = useState(() => { try { return localStorage.getItem(key) || ''; } catch { return ''; } });
  // Saved as you type (not in an effect, which can lose the race with leaving the page).
  const setBody = (v) => {
    setBodyState(v);
    try { if (v) localStorage.setItem(key, v); else localStorage.removeItem(key); } catch { /* storage unavailable */ }
  };
  const [files, setFiles] = useState([]);
  const [uploading, setUploading] = useState(0);
  const [newStatus, setNewStatus] = useState('');
  const [busy, setBusy] = useState(false);
  const pickRef = useRef();

  const add = async (list) => {
    setUploading((n) => n + list.length);
    await uploadAll(list, { silent: true }, (f) => { setFiles((fs) => [...fs, f]); setUploading((n) => n - 1); });
    setUploading(0);
  };
  const removeFile = async (f) => {
    setFiles((fs) => fs.filter((x) => x.id !== f.id));
    del(filePath(f)).catch(() => {});
  };
  const submit = async () => {
    if (busy || uploading) return;
    if (!body.trim() && !files.length && !newStatus) return;
    setBusy(true);
    try {
      const r = await post('/comments', { parent_type: parentType, parent_id: parentId, body, file_ids: files.map((f) => f.id), status: newStatus || undefined });
      setBody('');
      setFiles([]);
      setNewStatus('');
      if (r.next) toast(`Repeats: the next one is #${r.next.number}`);
      onPosted?.(r);
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setBusy(false);
    }
  };
  return html`<div class="composer"
    onDragOver=${(e) => { if ([...e.dataTransfer.types].includes('Files')) e.preventDefault(); }}
    onDrop=${(e) => { const fl = imageFilesFrom(e.dataTransfer); if (fl.length) { e.preventDefault(); e.stopPropagation(); add(fl); } }}>
    <${MentionArea} rows="3" placeholder=${placeholder} value=${body} onValue=${setBody} id=${'composer-' + parentType}
      onPaste=${(e) => { const fl = imageFilesFrom(e.clipboardData).filter((x) => x.type.startsWith('image/')); if (fl.length) { e.preventDefault(); e.stopPropagation(); add(fl); } }}
      onKeyDown=${(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }} />
    ${files.length || uploading ? html`<div class="thumbs small pending">
      ${files.map((f) => html`<${FileThumb} key=${f.id} file=${f} onRemove=${removeFile} />`)}
      ${uploading > 0 && html`<div class="thumb uploading"><span>Uploading…</span></div>`}
    </div>` : null}
    <div class="composer-bar">
      <button type="button" class="btn ghost small" onClick=${() => pickRef.current.click()} title="Attach files">
        <${Icon} name="paperclip" size=${14} /> Attach</button>
      <input ref=${pickRef} type="file" multiple hidden onChange=${(e) => { add([...e.target.files]); e.target.value = ''; }} />
      <span class="grow"></span>
      ${status && html`<label class="inline-select"><span class="muted small">Status</span>
        <select value=${newStatus} onChange=${(e) => setNewStatus(e.target.value)}>
          <option value="">Keep as ${statusLabel(status)}</option>
          ${STATUSES.filter((s) => s.id !== status).map((s) => html`<option value=${s.id}>Set to ${s.label}</option>`)}
        </select></label>`}
      <button class="btn primary small" onClick=${submit} disabled=${busy || uploading > 0} title="Ctrl/⌘ + Enter">
        ${busy ? 'Posting…' : newStatus && !body.trim() && !files.length ? 'Update status' : 'Comment'}</button>
    </div>
  </div>`;
}

// ---------- @mention-aware textarea ----------

// What to type to mention someone: their first name, unless two people share it.
export function mentionHandle(u) {
  const first = u.name.split(/\s+/)[0];
  const clash = people().some((o) => o.id !== u.id && o.name.split(/\s+/)[0].toLowerCase() === first.toLowerCase());
  return clash ? u.name.replace(/\s+/g, '') : first;
}

export function MentionArea({ value, onValue, onKeyDown, class: cls = '', inputRef, ...rest }) {
  const own = useRef();
  const ref = inputRef || own;
  const [sug, setSug] = useState(null);
  const check = (el) => {
    const pos = el.selectionStart;
    const m = el.value.slice(0, pos).match(/(^|[^\p{L}\p{N}_.@])@([\p{L}\p{N}_.-]{0,30})$/u);
    if (!m) { setSug(null); return; }
    const q = m[2].toLowerCase();
    const items = people().filter((u) => u.id !== me()?.id
      && (u.name.toLowerCase().split(/\s+/).some((p) => p.startsWith(q)) || u.email.toLowerCase().startsWith(q))).slice(0, 6);
    setSug(items.length ? { start: pos - m[2].length - 1, end: pos, items, index: 0 } : null);
  };
  const pick = (u) => {
    const el = ref.current;
    const text = '@' + mentionHandle(u) + ' ';
    const v = value.slice(0, sug.start) + text + value.slice(sug.end);
    onValue(v);
    setSug(null);
    const caret = sug.start + text.length;
    requestAnimationFrame(() => { el.focus(); el.setSelectionRange(caret, caret); });
  };
  const keys = (e) => {
    if (sug) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        const n = sug.items.length;
        setSug({ ...sug, index: (sug.index + (e.key === 'ArrowDown' ? 1 : n - 1)) % n });
        return;
      }
      if ((e.key === 'Enter' && !e.metaKey && !e.ctrlKey) || e.key === 'Tab') { e.preventDefault(); pick(sug.items[sug.index]); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); setSug(null); return; }
    }
    onKeyDown?.(e);
  };
  return html`<div class=${'mention-wrap ' + cls}>
    <textarea ref=${ref} dir="auto" value=${value} ...${rest}
      onInput=${(e) => { onValue(e.target.value); check(e.target); }}
      onKeyDown=${keys} onClick=${(e) => check(e.target)} onBlur=${() => setTimeout(() => setSug(null), 150)}></textarea>
    ${sug && html`<ul class="mention-menu" role="listbox">
      ${sug.items.map((u, i) => html`<li key=${u.id} role="option" aria-selected=${i === sug.index}
        class=${i === sug.index ? 'on' : ''} onMouseDown=${(e) => { e.preventDefault(); pick(u); }}>
        <${Avatar} id=${u.id} size=${20} /><span dir="auto">${u.name}</span><span class="muted small">@${mentionHandle(u)}</span></li>`)}
    </ul>`}
  </div>`;
}

// ---------- selects ----------

export function MemberOptions({ none = 'Nobody' }) {
  const list = (getState().session?.members || []).filter((m) => !m.disabled);
  return html`<option value="">${none}</option>${list.map((m) => html`<option value=${m.id}>${m.id === me()?.id ? `${m.name} (you)` : m.name}</option>`)}`;
}
export function MilestoneOptions({ none = 'No milestone', current }) {
  const list = getState().milestones.filter((m) => (!m.completed_at && !m.archived_at) || m.id === current);
  return html`<option value="">${none}</option>${list.map((m) => html`<option value=${m.id}>${m.title}</option>`)}`;
}
export function SpecOptions({ none = 'No spec', current }) {
  const list = getState().specs.filter((s) => (s.status !== 'shipped' && !s.archived_at) || s.id === current);
  return html`<option value="">${none}</option>${list.map((s) => html`<option value=${s.id}>${s.title}</option>`)}`;
}

export function copyText(text, msg = 'Copied') {
  navigator.clipboard?.writeText(text).then(() => toast(msg), () => prompt('Copy this:', text));
}
