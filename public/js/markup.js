// Screenshot markup: numbered pins with notes, arrows, boxes, highlighter,
// freehand pen and text. Shapes are stored in image pixels, so they line up
// at any size. Colours are chosen to stay distinct for colour-blind eyes.

import { html, useEffect, useRef, useState } from 'preact';
import { api, canvasToBlob, del, patch, filePath, fileUrl } from './api.js';
import { pref, setPref } from './store.js';
import { Icon, toast } from './ui.js';

export const MARK_COLORS = [
  { hex: '#e8590c', label: 'Orange' },
  { hex: '#1c62c9', label: 'Blue' },
  { hex: '#14213a', label: 'Ink' },
  { hex: '#ffffff', label: 'White' },
];
const HIGHLIGHT = '#ffd400';
const FONT = '"Rubik", "Noto Sans Hebrew", system-ui, sans-serif';

const TOOLS = [
  { id: 'select', label: 'Select and move', icon: 'mouse-pointer-2', key: 'v' },
  { id: 'pin', label: 'Pin a note', icon: 'map-pin', key: 'p' },
  { id: 'arrow', label: 'Arrow', icon: 'arrow-up-right', key: 'a' },
  { id: 'rect', label: 'Box', icon: 'square', key: 'b' },
  { id: 'hl', label: 'Highlighter', icon: 'highlighter', key: 'h' },
  { id: 'pen', label: 'Draw', icon: 'pen-line', key: 'd' },
  { id: 'text', label: 'Text', icon: 'type', key: 't' },
];

export function parseAnnotations(a) {
  if (!a) return [];
  if (Array.isArray(a)) return a;
  try {
    const v = JSON.parse(a);
    return Array.isArray(v) ? v : [];
  } catch {
    return [];
  }
}

export const pinsOf = (file) => parseAnnotations(file?.annotations).filter((s) => s.t === 'pin').sort((a, b) => a.n - b.n);

const esc = (s) => String(s).replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[ch]);
// Markup is saved by other people, so never paste a stored value into SVG as-is:
// colours must be hex, numbers must be numbers.
const HEX = /^#[0-9a-f]{3,8}$/i;
const safeShape = (s) => ({ ...s, c: HEX.test(String(s.c)) ? s.c : '#e8590c', n: Math.round(Number(s.n)) || 0, pts: Array.isArray(s.pts) ? s.pts.filter((p) => Array.isArray(p)) : [] });
const n1 = (v) => Math.round(v * 10) / 10;
const haloOf = (c) => (c.toLowerCase() === '#ffffff' ? '#14213a' : '#ffffff');

function arrowGeometry(s) {
  const ang = Math.atan2(s.y2 - s.y1, s.x2 - s.x1);
  const len = Math.hypot(s.x2 - s.x1, s.y2 - s.y1);
  const L = Math.min(s.w * 4.6, len * 0.6);
  const W = L * 0.85;
  const bx = s.x2 - L * Math.cos(ang);
  const by = s.y2 - L * Math.sin(ang);
  const px = (W / 2) * Math.sin(ang);
  const py = (W / 2) * Math.cos(ang);
  return { bx, by, left: [bx + px, by - py], right: [bx - px, by + py] };
}

// One shape → SVG markup (used for on-screen overlays).
export function shapeSvg(raw, i) {
  const s = safeShape(raw || {});
  const d = i === undefined ? '' : ` data-i="${i}"`;
  const halo = haloOf(s.c || '#e8590c');
  switch (s.t) {
    case 'pin': {
      const fg = s.c === '#ffffff' ? '#14213a' : '#ffffff';
      return `<g${d}><circle cx="${n1(s.x)}" cy="${n1(s.y)}" r="${n1(s.r)}" fill="${s.c}" stroke="${halo}" stroke-width="${n1(s.r * 0.18)}"/>`
        + `<text x="${n1(s.x)}" y="${n1(s.y)}" dy="0.36em" text-anchor="middle" font-family='${FONT}' font-weight="700" font-size="${n1(s.r * 1.05)}" fill="${fg}">${s.n}</text></g>`;
    }
    case 'arrow': {
      const g = arrowGeometry(s);
      const head = `${n1(s.x2)},${n1(s.y2)} ${n1(g.left[0])},${n1(g.left[1])} ${n1(g.right[0])},${n1(g.right[1])}`;
      const line = `x1="${n1(s.x1)}" y1="${n1(s.y1)}" x2="${n1(g.bx)}" y2="${n1(g.by)}"`;
      return `<g${d} stroke-linecap="round" stroke-linejoin="round">`
        + `<line ${line} stroke="${halo}" stroke-opacity=".85" stroke-width="${n1(s.w * 1.9)}"/>`
        + `<polygon points="${head}" fill="${halo}" stroke="${halo}" stroke-opacity=".85" stroke-width="${n1(s.w * 0.9)}"/>`
        + `<line ${line} stroke="${s.c}" stroke-width="${n1(s.w)}"/>`
        + `<polygon points="${head}" fill="${s.c}" stroke="${s.c}" stroke-width="${n1(s.w * 0.3)}"/>`
        + `<line x1="${n1(s.x1)}" y1="${n1(s.y1)}" x2="${n1(s.x2)}" y2="${n1(s.y2)}" stroke="transparent" stroke-width="${n1(s.w * 5)}"/></g>`;
    }
    case 'rect': {
      const box = `x="${n1(s.x)}" y="${n1(s.y)}" width="${n1(s.w)}" height="${n1(s.h)}" rx="${n1(s.sw * 1.2)}" fill="none"`;
      return `<g${d}><rect ${box} stroke="${halo}" stroke-opacity=".85" stroke-width="${n1(s.sw * 1.9)}"/>`
        + `<rect ${box} stroke="${s.c}" stroke-width="${n1(s.sw)}"/>`
        + `<rect ${box} stroke="transparent" stroke-width="${n1(s.sw * 5)}"/></g>`;
    }
    case 'hl':
      return `<rect${d} x="${n1(s.x)}" y="${n1(s.y)}" width="${n1(s.w)}" height="${n1(s.h)}" fill="${HIGHLIGHT}" fill-opacity=".42" style="mix-blend-mode:multiply"/>`;
    case 'pen': {
      const pts = s.pts.map((p) => `${n1(p[0])},${n1(p[1])}`).join(' ');
      return `<g${d} fill="none" stroke-linecap="round" stroke-linejoin="round">`
        + `<polyline points="${pts}" stroke="${halo}" stroke-opacity=".85" stroke-width="${n1(s.w * 1.9)}"/>`
        + `<polyline points="${pts}" stroke="${s.c}" stroke-width="${n1(s.w)}"/>`
        + `<polyline points="${pts}" stroke="transparent" stroke-width="${n1(s.w * 5)}"/></g>`;
    }
    case 'text':
      return `<text${d} x="${n1(s.x)}" y="${n1(s.y)}" dy="0.85em" font-family='${FONT}' font-weight="650" font-size="${n1(s.size)}" fill="${s.c}" stroke="${halo}" stroke-width="${n1(s.size * 0.22)}" stroke-linejoin="round" paint-order="stroke">${esc(s.text)}</text>`;
    default:
      return '';
  }
}

function bbox(s) {
  switch (s.t) {
    case 'pin': return { x: s.x - s.r, y: s.y - s.r, w: s.r * 2, h: s.r * 2 };
    case 'arrow': {
      const pad = s.w * 2;
      const x = Math.min(s.x1, s.x2) - pad;
      const y = Math.min(s.y1, s.y2) - pad;
      return { x, y, w: Math.abs(s.x2 - s.x1) + pad * 2, h: Math.abs(s.y2 - s.y1) + pad * 2 };
    }
    case 'rect':
    case 'hl': return { x: s.x, y: s.y, w: s.w, h: s.h };
    case 'pen': {
      const xs = s.pts.map((p) => p[0]);
      const ys = s.pts.map((p) => p[1]);
      const x = Math.min(...xs) - s.w;
      const y = Math.min(...ys) - s.w;
      return { x, y, w: Math.max(...xs) - x + s.w, h: Math.max(...ys) - y + s.w };
    }
    case 'text': return { x: s.x, y: s.y, w: Math.max(s.size, s.text.length * s.size * 0.56), h: s.size * 1.2 };
    default: return { x: 0, y: 0, w: 0, h: 0 };
  }
}

function translate(s, dx, dy) {
  switch (s.t) {
    case 'arrow': return { ...s, x1: s.x1 + dx, y1: s.y1 + dy, x2: s.x2 + dx, y2: s.y2 + dy };
    case 'pen': return { ...s, pts: s.pts.map((p) => [p[0] + dx, p[1] + dy]) };
    default: return { ...s, x: s.x + dx, y: s.y + dy };
  }
}

// Same drawing with the canvas API, for downloads and the flattened copy.
function drawShape(ctx, s) {
  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';
  const halo = haloOf(s.c || '#e8590c');
  const twice = (path, w) => {
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = halo;
    ctx.lineWidth = w * 1.9;
    path();
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = s.c;
    ctx.lineWidth = w;
    path();
    ctx.stroke();
  };
  if (s.t === 'pin') {
    ctx.beginPath();
    ctx.arc(s.x, s.y, s.r, 0, Math.PI * 2);
    ctx.fillStyle = s.c;
    ctx.fill();
    ctx.lineWidth = s.r * 0.18;
    ctx.strokeStyle = halo;
    ctx.stroke();
    ctx.fillStyle = s.c === '#ffffff' ? '#14213a' : '#ffffff';
    ctx.font = `700 ${s.r * 1.05}px ${FONT}`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(String(s.n), s.x, s.y + s.r * 0.04);
  } else if (s.t === 'arrow') {
    const g = arrowGeometry(s);
    const head = () => {
      ctx.beginPath();
      ctx.moveTo(s.x2, s.y2);
      ctx.lineTo(g.left[0], g.left[1]);
      ctx.lineTo(g.right[0], g.right[1]);
      ctx.closePath();
    };
    const line = () => { ctx.beginPath(); ctx.moveTo(s.x1, s.y1); ctx.lineTo(g.bx, g.by); };
    ctx.globalAlpha = 0.85;
    ctx.strokeStyle = halo;
    ctx.fillStyle = halo;
    ctx.lineWidth = s.w * 1.9;
    line(); ctx.stroke();
    ctx.lineWidth = s.w * 0.9;
    head(); ctx.fill(); ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.strokeStyle = s.c;
    ctx.fillStyle = s.c;
    ctx.lineWidth = s.w;
    line(); ctx.stroke();
    ctx.lineWidth = s.w * 0.3;
    head(); ctx.fill(); ctx.stroke();
  } else if (s.t === 'rect') {
    twice(() => { ctx.beginPath(); ctx.roundRect ? ctx.roundRect(s.x, s.y, s.w, s.h, s.sw * 1.2) : ctx.rect(s.x, s.y, s.w, s.h); }, s.sw);
  } else if (s.t === 'pen') {
    twice(() => {
      ctx.beginPath();
      s.pts.forEach((p, i) => (i ? ctx.lineTo(p[0], p[1]) : ctx.moveTo(p[0], p[1])));
    }, s.w);
  } else if (s.t === 'text') {
    ctx.font = `650 ${s.size}px ${FONT}`;
    ctx.textBaseline = 'top';
    ctx.lineWidth = s.size * 0.22;
    ctx.strokeStyle = halo;
    ctx.strokeText(s.text, s.x, s.y + s.size * 0.08);
    ctx.fillStyle = s.c;
    ctx.fillText(s.text, s.x, s.y + s.size * 0.08);
  }
  ctx.restore();
}

function loadImage(src) {
  return new Promise((resolve, reject) => {
    const img = new Image();
    img.onload = () => resolve(img);
    img.onerror = () => reject(new Error('Couldn’t load the image'));
    img.src = src;
  });
}

// Flatten image + markup into a PNG (capped so phones can handle huge captures).
export async function renderPng(file, shapes) {
  const img = await loadImage(fileUrl(file, 'raw'));
  const w = img.naturalWidth;
  const h = img.naturalHeight;
  const k = Math.min(1, Math.sqrt(16e6 / (w * h)));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(w * k);
  canvas.height = Math.round(h * k);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
  const sx = canvas.width / (file.width || w);
  ctx.save();
  ctx.scale(sx, sx);
  ctx.save();
  ctx.globalCompositeOperation = 'multiply';
  ctx.globalAlpha = 0.42;
  ctx.fillStyle = HIGHLIGHT;
  for (const s of shapes) if (s.t === 'hl') ctx.fillRect(s.x, s.y, s.w, s.h);
  ctx.restore();
  for (const s of shapes) if (s.t !== 'hl') drawShape(ctx, s);
  ctx.restore();
  return canvasToBlob(canvas, 'image/png');
}

export async function downloadMarked(file) {
  const shapes = parseAnnotations(file.annotations);
  const a = document.createElement('a');
  if (!shapes.length) {
    a.href = fileUrl(file, 'download');
  } else {
    const blob = await renderPng(file, shapes);
    a.href = URL.createObjectURL(blob);
    setTimeout(() => URL.revokeObjectURL(a.href), 60000);
  }
  a.download = file.name.replace(/\.(png|jpe?g|webp|gif)$/i, '') + (shapes.length ? ' (marked up).png' : '');
  document.body.append(a);
  a.click();
  a.remove();
}

// Read-only overlay for thumbnails and previews.
export function Overlay({ file }) {
  const shapes = parseAnnotations(file.annotations);
  if (!shapes.length || !file.width || !file.height) return null;
  return html`<svg class="overlay" viewBox="0 0 ${file.width} ${file.height}" preserveAspectRatio="none"
    dangerouslySetInnerHTML=${{ __html: shapes.map((s) => shapeSvg(s)).join('') }}></svg>`;
}

// ---------------------------------------------------------------- editor

export function MarkupEditor({ file: initial, onClose, onSaved, onDelete, aside }) {
  const [file, setFile] = useState(initial);
  const [shapes, setShapes] = useState(() => parseAnnotations(initial.annotations));
  const [past, setPast] = useState([]);
  const [future, setFuture] = useState([]);
  const [tool, setTool] = useState(() => (parseAnnotations(initial.annotations).length ? 'select' : 'pin'));
  const [color, setColor] = useState(() => pref('markColor', MARK_COLORS[0].hex));
  const [sel, setSel] = useState(null);
  const [draft, setDraft] = useState(null);
  const [textEdit, setTextEdit] = useState(null);
  const textRef = useRef(null);
  const setText = (v) => { textRef.current = v; setTextEdit(v); };
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [fit, setFit] = useState(true);
  const [dims, setDims] = useState(initial.width && initial.height ? { w: initial.width, h: initial.height } : null);
  const svgRef = useRef();
  const drag = useRef(null);
  const draftRef = useRef(null);
  draftRef.current = draft;
  const shapesRef = useRef(shapes);
  shapesRef.current = shapes;

  const commit = (next) => {
    setPast((p) => [...p.slice(-99), shapesRef.current]);
    setFuture([]);
    setShapes(next);
    setDirty(true);
  };
  const undo = () => {
    if (!past.length) return;
    setFuture((f) => [shapes, ...f]);
    setShapes(past[past.length - 1]);
    setPast((p) => p.slice(0, -1));
    setSel(null);
    setDirty(true);
  };
  const redo = () => {
    if (!future.length) return;
    setPast((p) => [...p, shapes]);
    setShapes(future[0]);
    setFuture((f) => f.slice(1));
    setDirty(true);
  };
  const removeSelected = () => {
    if (sel === null) return;
    commit(shapes.filter((_, i) => i !== sel));
    setSel(null);
  };

  const toImg = (e) => {
    const r = svgRef.current.getBoundingClientRect();
    return { x: ((e.clientX - r.left) * dims.w) / r.width, y: ((e.clientY - r.top) * dims.h) / r.height, u: dims.w / r.width };
  };

  const nextPin = () => shapes.filter((s) => s.t === 'pin').reduce((m, s) => Math.max(m, s.n), 0) + 1;

  function onPointerDown(e) {
    if (!dims || e.button > 0) return;
    const p = toImg(e);
    if (textRef.current) { commitText(); return; }
    if (tool === 'select') {
      const g = e.target.closest('[data-i]');
      if (!g) { setSel(null); return; }
      const i = Number(g.dataset.i);
      setSel(i);
      drag.current = { mode: 'move', i, start: p, orig: shapes[i], before: shapes, moved: false };
      svgRef.current.setPointerCapture(e.pointerId);
      return;
    }
    if (tool === 'pin' || tool === 'text') {
      // Placed on release, so a finger can still scroll the screenshot.
      drag.current = { mode: 'tap', start: p };
      return;
    }
    e.preventDefault();
    drag.current = { mode: 'draw', start: p };
    svgRef.current.setPointerCapture(e.pointerId);
    const w = 4 * p.u;
    if (tool === 'arrow') setDraft({ t: 'arrow', x1: p.x, y1: p.y, x2: p.x, y2: p.y, w, c: color });
    if (tool === 'rect') setDraft({ t: 'rect', x: p.x, y: p.y, w: 0, h: 0, sw: w, c: color, ox: p.x, oy: p.y });
    if (tool === 'hl') setDraft({ t: 'hl', x: p.x, y: p.y, w: 0, h: 0, ox: p.x, oy: p.y });
    if (tool === 'pen') setDraft({ t: 'pen', pts: [[p.x, p.y]], w: 3.5 * p.u, c: color, u: p.u });
  }

  function onPointerMove(e) {
    const d = drag.current;
    if (!d) return;
    const p = toImg(e);
    if (d.mode === 'move') {
      const dx = p.x - d.start.x;
      const dy = p.y - d.start.y;
      if (!d.moved && Math.hypot(dx, dy) < 2 * p.u) return;
      d.moved = true;
      setShapes((sh) => sh.map((s, i) => (i === d.i ? translate(d.orig, dx, dy) : s)));
      return;
    }
    const cur = draftRef.current;
    if (!cur) return;
    if (cur.t === 'arrow') setDraft({ ...cur, x2: p.x, y2: p.y });
    else if (cur.t === 'rect' || cur.t === 'hl') {
      setDraft({ ...cur, x: Math.min(cur.ox, p.x), y: Math.min(cur.oy, p.y), w: Math.abs(p.x - cur.ox), h: Math.abs(p.y - cur.oy) });
    } else if (cur.t === 'pen') {
      const last = cur.pts[cur.pts.length - 1];
      if (Math.hypot(p.x - last[0], p.y - last[1]) > 2 * cur.u) setDraft({ ...cur, pts: [...cur.pts, [p.x, p.y]] });
    }
  }

  function onPointerUp(e) {
    const d = drag.current;
    drag.current = null;
    if (!d) return;
    if (d.mode === 'tap') {
      const p = toImg(e);
      if (Math.hypot(p.x - d.start.x, p.y - d.start.y) > 8 * p.u) return;
      if (tool === 'pin') {
        const n = nextPin();
        commit([...shapes, { t: 'pin', x: p.x, y: p.y, r: 13 * p.u, n, note: '', c: color }]);
        setTimeout(() => document.querySelector(`[data-note="${n}"]`)?.focus(), 30);
      } else {
        setText({ x: p.x, y: p.y, value: '', size: 20 * p.u });
      }
      return;
    }
    if (d.mode === 'move') {
      if (d.moved) {
        setPast((p) => [...p.slice(-99), d.before]);
        setFuture([]);
        setDirty(true);
      }
      return;
    }
    const cur = draftRef.current;
    setDraft(null);
    if (!cur) return;
    const min = 6 * (dims.w / svgRef.current.getBoundingClientRect().width);
    let ok = false;
    if (cur.t === 'arrow') ok = Math.hypot(cur.x2 - cur.x1, cur.y2 - cur.y1) > min;
    if (cur.t === 'rect' || cur.t === 'hl') ok = cur.w > min && cur.h > min / 2;
    if (cur.t === 'pen') ok = cur.pts.length > 1;
    if (!ok) return;
    const { ox, oy, u, ...clean } = cur;
    commit([...shapesRef.current, clean]);
  }

  function onPointerCancel() {
    const d = drag.current;
    drag.current = null;
    setDraft(null);
    if (d && d.mode === 'move' && d.moved) setShapes(d.before);
  }

  function onDoubleClick(e) {
    const g = e.target.closest('[data-i]');
    if (!g) return;
    const i = Number(g.dataset.i);
    const s = shapes[i];
    if (s.t === 'text') setText({ x: s.x, y: s.y, value: s.text, size: s.size, index: i, c: s.c });
  }

  function commitText() {
    const t = textRef.current;
    setText(null);
    if (!t) return;
    const value = t.value.trim();
    if (t.index !== undefined) {
      if (!value) commit(shapes.filter((_, i) => i !== t.index));
      else if (value !== shapes[t.index].text) commit(shapes.map((s, i) => (i === t.index ? { ...s, text: value } : s)));
      return;
    }
    if (value) commit([...shapes, { t: 'text', x: t.x, y: t.y, text: value, size: t.size, c: color }]);
  }

  const setNote = (n, note) => {
    setShapes((sh) => sh.map((s) => (s.t === 'pin' && s.n === n ? { ...s, note } : s)));
    setDirty(true);
  };
  const removePin = (n) => commit(shapes.filter((s) => !(s.t === 'pin' && s.n === n)));

  const close = () => {
    if (dirty && !confirm('Discard your markup changes?')) return;
    onClose();
  };

  async function save() {
    if (saving) return;
    setSaving(true);
    try {
      const body = { annotations: shapes };
      if (!initial.width && dims) Object.assign(body, { width: dims.w, height: dims.h });
      let f = (await patch(filePath(file), body)).file;
      if (shapes.length) {
        const blob = await renderPng(f, shapes);
        if (blob) f = (await api(filePath(file, '/render'), { method: 'PUT', body: blob, headers: { 'content-type': 'image/png' } })).file;
      } else if (f.has_render) {
        f = (await del(filePath(file, '/render'))).file;
      }
      setFile(f);
      setDirty(false);
      onSaved?.(f);
      onClose();
    } catch (e) {
      toast(e.message, 'error');
    } finally {
      setSaving(false);
    }
  }

  async function download() {
    try {
      await downloadMarked({ ...file, annotations: shapes, width: dims?.w, height: dims?.h });
    } catch (e) {
      toast(e.message, 'error');
    }
  }

  useEffect(() => {
    const onKey = (e) => {
      const typing = /^(INPUT|TEXTAREA|SELECT)$/.test(e.target.tagName);
      if (e.key === 'Escape') {
        if (textRef.current) { setText(null); return; }
        if (!typing) close();
        return;
      }
      if (typing) return;
      const mod = e.metaKey || e.ctrlKey;
      if (mod && e.key.toLowerCase() === 'z') { e.preventDefault(); e.shiftKey ? redo() : undo(); return; }
      if (mod && e.key.toLowerCase() === 'y') { e.preventDefault(); redo(); return; }
      if (mod && e.key.toLowerCase() === 's') { e.preventDefault(); save(); return; }
      if ((e.key === 'Delete' || e.key === 'Backspace') && sel !== null) { e.preventDefault(); removeSelected(); return; }
      if (mod || e.altKey) return;
      const t = TOOLS.find((x) => x.key === e.key.toLowerCase());
      if (t) setTool(t.id);
    };
    addEventListener('keydown', onKey);
    return () => removeEventListener('keydown', onKey);
  });

  useEffect(() => {
    const prev = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => { document.body.style.overflow = prev; };
  }, []);

  const pins = shapes.filter((s) => s.t === 'pin').sort((a, b) => a.n - b.n);
  const selBox = sel !== null && shapes[sel] ? bbox(shapes[sel]) : null;
  const unitNow = svgRef.current && dims ? dims.w / svgRef.current.getBoundingClientRect().width : 1;

  return html`
    <div class="markup" role="dialog" aria-label=${'Mark up ' + file.name}>
      <header class="markup-bar">
        <button class="btn ghost" onClick=${close} title="Close (Esc)"><${Icon} name="x" /> Close</button>
        <div class="markup-tools" role="toolbar" aria-label="Markup tools">
          ${TOOLS.map((t) => html`
            <button class=${'tool' + (tool === t.id ? ' on' : '')} aria-pressed=${tool === t.id}
              title=${`${t.label} (${t.key.toUpperCase()})`} onClick=${() => { setTool(t.id); setText(null); }}>
              <${Icon} name=${t.icon} size=${18} />
            </button>`)}
          <span class="sep"></span>
          ${MARK_COLORS.map((c) => html`
            <button class=${'swatch' + (color === c.hex ? ' on' : '')} style=${{ '--sw': c.hex }} title=${c.label} aria-label=${c.label}
              aria-pressed=${color === c.hex}
              onClick=${() => {
                setColor(c.hex);
                setPref('markColor', c.hex);
                if (sel !== null && shapes[sel] && shapes[sel].t !== 'hl') commit(shapes.map((s, i) => (i === sel ? { ...s, c: c.hex } : s)));
              }}></button>`)}
          <span class="sep"></span>
          <button class="tool" title="Undo (Ctrl/⌘ Z)" disabled=${!past.length} onClick=${undo}><${Icon} name="undo-2" size=${18} /></button>
          <button class="tool" title="Redo" disabled=${!future.length} onClick=${redo}><${Icon} name="redo-2" size=${18} /></button>
          <button class="tool" title="Delete selected (Del)" disabled=${sel === null} onClick=${removeSelected}><${Icon} name="trash-2" size=${18} /></button>
          <span class="sep"></span>
          <button class="tool text" title="Zoom" onClick=${() => setFit(!fit)}>${fit ? 'Fit' : '100%'}</button>
        </div>
        <div class="markup-actions">
          <button class="btn ghost" onClick=${download} title="Download with markup"><${Icon} name="download" /><span class="hide-sm">Download</span></button>
          <button class="btn primary" onClick=${save} disabled=${saving}>${saving ? 'Saving…' : 'Save'}</button>
        </div>
      </header>
      <div class="markup-body">
        <div class=${'markup-stage' + (fit ? ' fit' : '')}>
          <div class=${`markup-canvas tool-${tool}`}>
            <img src=${fileUrl(file, 'raw')} alt=${file.name} draggable=${false}
              style=${!fit && dims ? { width: dims.w + 'px', maxWidth: 'none' } : null}
              onLoad=${(e) => { if (!dims) setDims({ w: e.target.naturalWidth, h: e.target.naturalHeight }); }} />
            ${dims && html`
              <svg ref=${svgRef} class="markup-svg" viewBox="0 0 ${dims.w} ${dims.h}" preserveAspectRatio="none"
                onPointerDown=${onPointerDown} onPointerMove=${onPointerMove} onPointerUp=${onPointerUp} onPointerCancel=${onPointerCancel}
                onDblClick=${onDoubleClick}>
                <g dangerouslySetInnerHTML=${{ __html: shapes.map((s, i) => shapeSvg(s, i)).join('') }}></g>
                ${draft && html`<g dangerouslySetInnerHTML=${{ __html: shapeSvg(draft) }}></g>`}
                ${selBox && html`<rect class="sel-box" x=${selBox.x - 4 * unitNow} y=${selBox.y - 4 * unitNow}
                  width=${selBox.w + 8 * unitNow} height=${selBox.h + 8 * unitNow} stroke-width=${1.5 * unitNow}
                  stroke-dasharray="${5 * unitNow} ${4 * unitNow}" />`}
              </svg>`}
            ${textEdit && dims && html`
              <input class="markup-text" dir="auto" value=${textEdit.value} placeholder="Type, then Enter"
                style=${{ left: (textEdit.x / dims.w) * 100 + '%', top: (textEdit.y / dims.h) * 100 + '%', color: textEdit.c || color, background: haloOf(textEdit.c || color) }}
                ref=${(el) => { if (el && document.activeElement !== el) setTimeout(() => el.focus(), 0); }}
                onInput=${(e) => setText({ ...textRef.current, value: e.target.value })}
                onKeyDown=${(e) => { if (e.key === 'Enter') { e.preventDefault(); commitText(); } }}
                onBlur=${commitText} />`}
          </div>
        </div>
        <aside class="markup-side">
          <h3>Notes</h3>
          ${pins.length ? html`
            <ol class="pin-notes">
              ${pins.map((p) => html`
                <li key=${p.n}>
                  <span class="pin-badge" style=${{ background: p.c, color: p.c === '#ffffff' ? '#14213a' : '#fff' }}>${p.n}</span>
                  <textarea data-note=${p.n} dir="auto" rows="2" placeholder="What should change here?"
                    value=${p.note} onInput=${(e) => setNote(p.n, e.target.value)}></textarea>
                  <button class="icon-btn" title="Remove pin" onClick=${() => removePin(p.n)}><${Icon} name="x" size=${14} /></button>
                </li>`)}
            </ol>` : html`<p class="muted small">Choose <strong>Pin</strong> and click the screenshot to drop a numbered note.</p>`}
          ${aside}
          ${onDelete && html`<button class="btn ghost danger small" onClick=${onDelete}><${Icon} name="trash-2" size=${14} /> Delete this screen</button>`}
        </aside>
      </div>
    </div>`;
}
