// Talking to the /api endpoints, plus image uploads with client-made thumbnails.

import { bytes, localToday } from './format.js';

// Keep in step with MAX_BYTES in server/routes/files.js.
export const MAX_FILE_BYTES = 25 * 1024 * 1024;

let onUnauthorized = null;
export const setUnauthorizedHandler = (fn) => { onUnauthorized = fn; };

export class ApiError extends Error {
  constructor(status, data) {
    super((data && data.error) || `Request failed (${status})`);
    this.status = status;
    this.data = data;
  }
}

export async function api(path, { method = 'GET', body, headers = {}, raw = false } = {}) {
  const opts = { method, headers: { ...headers }, credentials: 'same-origin' };
  if (method !== 'GET') opts.headers['x-bench'] = '1';
  // Which workspace the app is showing; the server checks you belong to it.
  try {
    const ws = JSON.parse(localStorage.getItem('bench:ws') || 'null');
    if (ws) opts.headers['x-bench-workspace'] = String(ws);
  } catch { /* storage off */ }
  // Due-date searches count "overdue" and "today" from the person's own date, not UTC's.
  opts.headers['x-bench-today'] = localToday();
  if (body !== undefined) {
    if (raw || body instanceof FormData || body instanceof Blob) opts.body = body;
    else {
      opts.headers['content-type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
  }
  let res;
  try {
    res = await fetch('/api' + path, opts);
  } catch {
    throw new ApiError(0, { error: 'Can’t reach Bench. Check your connection and try again.' });
  }
  const isJson = (res.headers.get('content-type') || '').includes('json');
  const data = isJson ? await res.json().catch(() => null) : null;
  if (!res.ok) {
    // Cloudflare itself turns away a request that is far too big, with a page instead of our JSON.
    if (res.status === 413 && !data) throw new ApiError(413, { error: `That is too large to send. Files can be up to ${MAX_FILE_BYTES / 1024 / 1024} MB each.` });
    if (res.status === 401 && onUnauthorized && !/^\/(session|login|setup|invite)/.test(path)) onUnauthorized();
    throw new ApiError(res.status, data);
  }
  return data;
}

export const get = (p) => api(p);
export const post = (p, body = {}) => api(p, { method: 'POST', body });
export const patch = (p, body = {}) => api(p, { method: 'PATCH', body });
export const del = (p) => api(p, { method: 'DELETE' });

// ---------- uploads ----------

function stamp() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}.${p(d.getMinutes())}.${p(d.getSeconds())}`;
}

// Pasted screenshots arrive as "image.png"; give them a useful name.
export function nameFile(file) {
  if (file.name && !/^image\.(png|jpe?g|gif|webp)$/i.test(file.name)) return file;
  const ext = (file.type.split('/')[1] || 'png').replace('jpeg', 'jpg');
  return new File([file], `Screenshot ${stamp()}.${ext}`, { type: file.type });
}

export function canvasToBlob(canvas, type = 'image/png', quality) {
  return new Promise((resolve) => canvas.toBlob(resolve, type, quality));
}

// Reads an image's size and makes a small JPEG thumbnail for lists and boards.
async function imageInfo(file) {
  if (!/^image\/(png|jpe?g|gif|webp|bmp|avif)/i.test(file.type)) return null;
  try {
    const bmp = await createImageBitmap(file);
    const { width, height } = bmp;
    let thumb = null;
    const scale = Math.min(1, 640 / width, 2400 / height);
    if (scale < 1 || file.size > 400000) {
      const c = document.createElement('canvas');
      c.width = Math.max(1, Math.round(width * scale));
      c.height = Math.max(1, Math.round(height * scale));
      const ctx = c.getContext('2d');
      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(bmp, 0, 0, c.width, c.height);
      thumb = await canvasToBlob(c, 'image/jpeg', 0.82);
    }
    bmp.close?.();
    return { width, height, thumb };
  } catch {
    return null;
  }
}

export async function uploadFile(file, { parent_type, parent_id, silent } = {}) {
  // Say so before sending anything, rather than after a long upload fails.
  if (file.size > MAX_FILE_BYTES) throw new ApiError(413, { error: `That file is ${bytes(file.size)}, over the ${MAX_FILE_BYTES / 1024 / 1024} MB limit for one file. Shrink it or split it up.` });
  file = nameFile(file);
  const fd = new FormData();
  fd.append('file', file, file.name);
  const info = await imageInfo(file);
  if (info) {
    fd.append('width', String(info.width));
    fd.append('height', String(info.height));
    if (info.thumb) fd.append('thumb', info.thumb, 'thumb.jpg');
  }
  if (parent_type) {
    fd.append('parent_type', parent_type);
    fd.append('parent_id', String(parent_id));
  }
  if (silent) fd.append('silent', '1');
  return (await api('/files', { method: 'POST', body: fd })).file;
}

// A file's address: its number plus its workspace, so images load from any page.
export const fileUrl = (file, variant) => `/api/files/${file.number}/${variant}?ws=${file.workspace_id}`;
export const filePath = (file, rest = '') => `/files/${file.number}${rest}?ws=${file.workspace_id}`;

// After a server-side page capture, make the thumbnail here.
export async function makeThumbFor(file) {
  try {
    const blob = await (await fetch(fileUrl(file, 'raw'))).blob();
    const info = await imageInfo(new File([blob], file.name, { type: blob.type || 'image/png' }));
    if (info?.thumb) {
      return (await api(filePath(file, '/thumb'), { method: 'PUT', body: info.thumb, headers: { 'content-type': 'image/jpeg' } })).file;
    }
  } catch { /* thumbnails are optional */ }
  return file;
}

export function imageFilesFrom(dataTransfer) {
  if (!dataTransfer) return [];
  const files = [...(dataTransfer.files || [])];
  if (files.length) return files;
  return [...(dataTransfer.items || [])].filter((i) => i.kind === 'file').map((i) => i.getAsFile()).filter(Boolean);
}
