// Passwords (PBKDF2-SHA256), sessions (random token in an HttpOnly cookie,
// stored hashed in D1) and a small login throttle.

import { HttpError, b64, first, fromB64, now, randomToken, run, sha256hex } from './util.js';

// Cloudflare's free plan allows ~10 ms of CPU per request, so the iteration
// count is kept modest. If you're on Workers Paid you can raise it (max 100000);
// existing hashes keep working because the count is stored with each hash.
const ITERATIONS = 20000;
const SESSION_DAYS = 60;
const COOKIE = 'bench_sid';

async function pbkdf2(password, salt, iterations) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(password), 'PBKDF2', false, ['deriveBits']);
  const bits = await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
  return new Uint8Array(bits);
}

export async function hashPassword(password) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  const hash = await pbkdf2(password, salt, ITERATIONS);
  return `pbkdf2$${ITERATIONS}$${b64(salt)}$${b64(hash)}`;
}

export async function verifyPassword(password, stored) {
  const [alg, iter, salt, hash] = String(stored).split('$');
  if (alg !== 'pbkdf2') return false;
  const test = await pbkdf2(password, fromB64(salt), Number(iter));
  const expected = fromB64(hash);
  if (test.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < test.length; i++) diff |= test[i] ^ expected[i];
  return diff === 0;
}

export function checkPassword(pw) {
  if (typeof pw !== 'string' || pw.length < 8) throw new HttpError(400, 'Use a password of at least 8 characters');
  if (pw.length > 200) throw new HttpError(400, 'That password is too long');
}

export async function createSession(c, userId) {
  const token = randomToken(32);
  const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
  await run(c.env.DB, `INSERT INTO sessions (token_hash, user_id, created_at, expires_at) VALUES (?, ?, ?, ?)`,
    await sha256hex(token), userId, now(), expires);
  return cookieHeader(c, token, SESSION_DAYS * 86400);
}

export function cookieHeader(c, token, maxAge) {
  const secure = c.url.protocol === 'https:' ? '; Secure' : '';
  return `${COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}

function readToken(request) {
  const m = (request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${COOKIE}=([^;]+)`));
  return m ? m[1] : null;
}

export async function getSessionUser(c) {
  const token = readToken(c.request);
  if (!token) return null;
  const th = await sha256hex(token);
  const row = await first(c.env.DB,
    `SELECT u.id, u.name, u.email, u.role, u.color, u.last_read_activity, s.expires_at
       FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND u.disabled = 0`, th);
  if (!row) return null;
  if (row.expires_at < now()) {
    await run(c.env.DB, `DELETE FROM sessions WHERE token_hash = ?`, th);
    return null;
  }
  // Sliding expiry: keep active people signed in.
  if (Date.parse(row.expires_at) - Date.now() < 30 * 864e5) {
    const expires = new Date(Date.now() + SESSION_DAYS * 864e5).toISOString();
    c.ctx?.waitUntil?.(run(c.env.DB, `UPDATE sessions SET expires_at = ? WHERE token_hash = ?`, expires, th));
    c.refreshCookie = cookieHeader(c, token, SESSION_DAYS * 86400);
  }
  c.sessionHash = th;
  delete row.expires_at;
  return row;
}

export async function destroySession(c) {
  if (c.sessionHash) await run(c.env.DB, `DELETE FROM sessions WHERE token_hash = ?`, c.sessionHash);
  return cookieHeader(c, '', 0);
}

const WINDOW = 15 * 60;
const LIMIT = 10;

export async function checkThrottle(db, key) {
  const r = await first(db, `SELECT count, window_start FROM throttle WHERE key = ?`, key);
  const t = Math.floor(Date.now() / 1000);
  if (r && t - r.window_start < WINDOW && r.count >= LIMIT) {
    throw new HttpError(429, 'Too many attempts. Wait 15 minutes and try again.', {}, { 'retry-after': String(Math.max(1, WINDOW - (t - r.window_start))) });
  }
}

export async function bumpThrottle(db, key) {
  const t = Math.floor(Date.now() / 1000);
  await run(db,
    `INSERT INTO throttle (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN ? - window_start > ? THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN ? - window_start > ? THEN ? ELSE window_start END`,
    key, t, t, WINDOW, t, WINDOW, t);
}

export const clearThrottle = (db, key) => run(db, `DELETE FROM throttle WHERE key = ?`, key);

// A simple fixed-window limiter for anything a person (or bot) could hammer:
// uploads, captures, sign-up codes. `hit` counts one use of `key` and says whether
// it is over `limit` for this window; the count is bumped in one statement, so
// parallel requests can't all slip under the line.
export async function hit(db, key, limit, windowSec) {
  const t = Math.floor(Date.now() / 1000);
  const r = await first(db,
    `INSERT INTO throttle (key, count, window_start) VALUES (?, 1, ?)
     ON CONFLICT(key) DO UPDATE SET
       count = CASE WHEN ? - window_start > ? THEN 1 ELSE count + 1 END,
       window_start = CASE WHEN ? - window_start > ? THEN ? ELSE window_start END
     RETURNING count, window_start`,
    key, t, t, windowSec, t, windowSec, t);
  return { over: r.count > limit, retryAfter: Math.max(1, r.window_start + windowSec - t) };
}

// Same, but throws a 429 with a Retry-After header.
export async function rateLimit(db, key, limit, windowSec, what = 'requests') {
  const { over, retryAfter } = await hit(db, key, limit, windowSec);
  if (over) {
    const mins = Math.ceil(retryAfter / 60);
    throw new HttpError(429, `Too many ${what}. Try again in ${mins <= 1 ? 'a minute' : mins + ' minutes'}.`, {}, { 'retry-after': String(retryAfter) });
  }
}

export const clientIp = (c) => c.request.headers.get('cf-connecting-ip') || 'local';
