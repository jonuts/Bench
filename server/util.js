// Small helpers shared by every route.

export const now = () => new Date().toISOString();

// "Today" for due dates: the app sends the person's local date (x-bench-today). Every
// real time zone is within a day of UTC, so anything else is ignored and UTC used.
export function today(c) {
  const v = c.request?.headers.get('x-bench-today');
  const near = [-864e5, 0, 864e5].map((d) => new Date(Date.now() + d).toISOString().slice(0, 10));
  return near.includes(v) ? v : near[1];
}

export class HttpError extends Error {
  constructor(status, message, extra, headers) {
    super(message);
    this.status = status;
    this.extra = extra;
    this.headers = headers;
  }
}
// What people see for an unexpected error; the details go to reportError.
export const SERVER_ERROR = 'Something went wrong on our side. Try again.';
export const bad = (msg) => new HttpError(400, msg);
export const notFound = (msg = 'Not found') => new HttpError(404, msg);
export const forbidden = (msg = 'Not allowed') => new HttpError(403, msg);

export function json(data, status = 200, headers = {}) {
  return new Response(JSON.stringify(data), {
    status,
    headers: { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store', ...headers },
  });
}

// D1 refuses `undefined`, so turn it into NULL.
const clean = (params) => params.map((p) => (p === undefined ? null : p));
export const all = async (db, sql, ...p) => (await db.prepare(sql).bind(...clean(p)).all()).results;
export const first = (db, sql, ...p) => db.prepare(sql).bind(...clean(p)).first();
export const run = (db, sql, ...p) => db.prepare(sql).bind(...clean(p)).run();
export const stmt = (db, sql, ...p) => db.prepare(sql).bind(...clean(p));

export async function readJson(c) {
  try {
    const b = await c.request.json();
    return b && typeof b === 'object' ? b : {};
  } catch {
    throw bad('Expected a JSON body');
  }
}

export const str = (v, max = 500) => String(v ?? '').trim().slice(0, max);

// The workspace that receives in-app feedback (env FEEDBACK_WORKSPACE_ID), or 0 when off.
// Tolerates what people type into a dashboard: spaces, quotes, "4" or "#4".
export function feedbackWorkspaceId(env) {
  const n = parseInt(String(env?.FEEDBACK_WORKSPACE_ID ?? '').replace(/[\s"'#]/g, ''), 10);
  return Number.isSafeInteger(n) && n > 0 ? n : 0;
}
export const IMAGE_TYPE = /^image\/(png|jpeg|webp)$/; // declared type of screenshots and thumbs
// A thumbnail we store and mark as saved (has_thumb serves it instead of the file): one rule for uploads and feedback.
export const goodThumb = (t) => Boolean(t && typeof t.arrayBuffer === 'function' && t.size > 0 && t.size < 1024 * 1024 && IMAGE_TYPE.test(t.type));

export const has = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

export function id(v) {
  const n = Number(v);
  return Number.isInteger(n) && n > 0 ? n : null;
}

export function dateOrNull(v) {
  if (v === null || v === undefined || v === '') return null;
  const s = String(v).slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw bad('Dates look like 2026-12-31');
  return s;
}

export function oneOf(v, list, field) {
  if (!list.includes(v)) throw bad(`${field} must be one of: ${list.join(', ')}`);
  return v;
}

export function likeEscape(s) {
  return String(s).replace(/[\\%_]/g, (m) => '\\' + m);
}

// Tags are lowercase words separated by spaces ("homepage mobile filters").
export function normalizeTags(v) {
  const list = (Array.isArray(v) ? v.join(' ') : String(v ?? ''))
    .toLowerCase()
    .split(/[\s,]+/)
    .map((t) => t.replace(/^#/, '').slice(0, 40))
    .filter(Boolean);
  return [...new Set(list)].slice(0, 15).join(' ');
}

export function b64url(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}
export function b64(bytes) {
  let s = '';
  for (const b of bytes) s += String.fromCharCode(b);
  return btoa(s);
}
export function fromB64(str) {
  const bin = atob(str.replace(/-/g, '+').replace(/_/g, '/'));
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}
export const randomToken = (n = 32) => b64url(crypto.getRandomValues(new Uint8Array(n)));

export async function sha256hex(text) {
  const d = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(d)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

export const STATUSES = ['new', 'todo', 'doing', 'review', 'done', 'wontdo'];
export const OPEN = ['new', 'todo', 'doing', 'review'];
export const CLOSED = ['done', 'wontdo'];
export const KINDS = ['feedback', 'bug', 'feature', 'task'];
export const PRIORITIES = ['urgent', 'high', 'normal', 'low'];
export const SPEC_STATUSES = ['draft', 'review', 'agreed', 'shipped'];
export const REPEATS = ['daily', 'weekdays', 'weekdays-mf', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'];
export const LINK_KINDS = ['blocks', 'relates', 'duplicates'];

// Loose form of a spec line for matching a ticket to the line it came from:
// ignores Markdown markers, punctuation, case and spacing. The same function
// lives in public/js/format.js; keep them in step.
export function specKey(s) {
  return String(s || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, '')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}

// Is this line still in the spec (anywhere, as a run of whole words)?
export function specHasLine(body, ref) {
  const k = specKey(ref);
  return !k || ` ${specKey(body)} `.includes(` ${k} `);
}
