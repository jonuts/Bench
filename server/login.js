// Signing in without passwords: a 6-digit code by email, or Google.
//
// Email codes need RESEND_API_KEY and EMAIL_FROM. Google needs
// GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET. Until at least one of them is
// set up, password sign-in keeps working so nobody gets locked out.

import { checkThrottle, bumpThrottle, clearThrottle, clientIp, hit, rateLimit } from './auth.js';
import { isAdmin } from './errors.js';
import { HttpError, b64url, bad, first, now, randomToken, run, sha256hex } from './util.js';

const CODE_MINUTES = 10;
const MAX_TRIES = 5;
const DAY = 24 * 60 * 60;

export const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export function authMethods(env, url) {
  const email = Boolean(env.RESEND_API_KEY && env.EMAIL_FROM) || devCodes(env, url);
  const google = Boolean(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
  // Apple is offered inside the iOS app only, beside the others, so it doesn't count toward dropping passwords.
  return { email, google, apple: Boolean(env.APPLE_APP_ID), password: !email && !google, signup: (email || google) && env.SIGNUPS !== 'off' };
}

// Local testing only: codes are returned in the response instead of emailed.
const devCodes = (env, url) => env.LOG_LOGIN_CODES === '1' && ['localhost', '127.0.0.1'].includes(url.hostname);

// ---------- App Review login ----------
// Apple's reviewer can't read our email, so one demo account can sign in with a
// fixed code instead of an emailed one: secrets REVIEW_EMAIL and REVIEW_CODE
// (exactly six digits). Off unless both are set. It only signs in to an account
// that already exists, and wrong tries are limited like any other code. It never
// applies to an administrator's address: a fixed code must not guard one.
function reviewCode(env, email, purpose) {
  const code = String(env.REVIEW_CODE || '');
  const demo = String(env.REVIEW_EMAIL || '').trim().toLowerCase();
  if (purpose !== 'login' || !demo || email !== demo || !/^\d{6}$/.test(code) || isAdmin(env, { email })) return null;
  return code;
}

// ---------- email codes ----------

// purpose: 'login' (an existing account), 'setup' (first account), 'invite:<id>'
export async function sendCode(c, email, purpose) {
  const db = c.env.DB;
  email = String(email || '').trim().toLowerCase();
  if (!emailOk(email)) throw bad('Enter a valid email');
  // The demo account's code is fixed, so there is nothing to send (or to give away).
  if (reviewCode(c.env, email, purpose)) return { sent: true };
  const ip = c.request.headers.get('cf-connecting-ip') || 'local';
  await checkThrottle(db, 'code-ip:' + ip);
  await checkThrottle(db, 'code-mail:' + email);
  await bumpThrottle(db, 'code-ip:' + ip);
  await bumpThrottle(db, 'code-mail:' + email);
  // One cap for everyone keeps bots from using up the email quota (Resend free: ~100 a day).
  // Counted before the account check so the reply never shows which emails have accounts.
  const all = await hit(db, 'code-all', 80, DAY);
  if (all.over) {
    throw new HttpError(429, authMethods(c.env, c.url).google
      ? 'Bench has sent all the sign-in emails it can today. Sign in with Google, or try again tomorrow.'
      : 'Bench has sent all the sign-in emails it can today. Try again tomorrow.', {}, { 'retry-after': String(all.retryAfter) });
  }
  // Only accounts that exist get a login code, but we don't say which do.
  if (purpose === 'login') {
    const u = await first(db, `SELECT id FROM users WHERE email = ? AND disabled = 0 AND kind = 'person'`, email);
    if (!u) return { sent: true };
  }
  const code = String(crypto.getRandomValues(new Uint32Array(1))[0] % 1000000).padStart(6, '0');
  await run(db, `DELETE FROM login_codes WHERE email = ? OR expires_at < ?`, email, now());
  await run(db, `INSERT INTO login_codes (email, code_hash, purpose, attempts, expires_at, created_at) VALUES (?, ?, ?, 0, ?, ?)`,
    email, await sha256hex(email + ':' + code), purpose, new Date(Date.now() + CODE_MINUTES * 60000).toISOString(), now());
  if (devCodes(c.env, c.url)) return { sent: true, dev_code: code };
  await emailCode(c, email, code);
  return { sent: true };
}

export async function checkCode(c, email, code, purpose) {
  const db = c.env.DB;
  email = String(email || '').trim().toLowerCase();
  code = String(code || '').replace(/\D/g, '');
  // Per-code tries are capped below; this caps one address across every code and email.
  await rateLimit(db, 'verify-ip:' + clientIp(c), 60, 15 * 60, 'code attempts');
  const fixed = reviewCode(c.env, email, purpose);
  if (fixed) {
    const tries = await hit(db, 'verify-mail:' + email, 20, DAY);
    if (tries.over) throw new HttpError(429, 'Too many wrong codes for this email today. Try again tomorrow.', {}, { 'retry-after': String(tries.retryAfter) });
    if ((await sha256hex(email + ':' + code)) !== (await sha256hex(email + ':' + fixed))) throw bad('That code isn’t right. Check the latest email.');
    await run(db, `UPDATE throttle SET count = count - 1 WHERE key = ?`, 'verify-mail:' + email);
    return email;
  }
  const row = await first(db, `SELECT * FROM login_codes WHERE email = ? AND purpose = ?`, email, purpose);
  if (!row || row.expires_at < now()) throw bad('That code has expired. Ask for a new one.');
  if (row.attempts >= MAX_TRIES) throw bad('Too many wrong tries. Ask for a new code.');
  // Wrong codes per email a day, across every code. Counted before the compare so parallel
  // guesses can't slip past; a right code gives its count back below.
  const tries = await hit(db, 'verify-mail:' + email, 20, DAY);
  if (tries.over) {
    throw new HttpError(429, authMethods(c.env, c.url).google
      ? 'Too many wrong codes for this email today. Sign in with Google, or try again tomorrow.'
      : 'Too many wrong codes for this email today. Try again tomorrow.', {}, { 'retry-after': String(tries.retryAfter) });
  }
  if ((await sha256hex(email + ':' + code)) !== row.code_hash) {
    await run(db, `UPDATE login_codes SET attempts = attempts + 1 WHERE email = ? AND purpose = ?`, email, purpose);
    throw bad('That code isn’t right. Check the latest email.');
  }
  await run(db, `UPDATE throttle SET count = count - 1 WHERE key = ?`, 'verify-mail:' + email);
  // Claim the code in one statement: if two requests arrive together with the
  // right code, only one of them gets the row back and the other is refused.
  const claimed = await first(db, `DELETE FROM login_codes WHERE email = ? AND purpose = ? AND code_hash = ? RETURNING email`,
    email, purpose, row.code_hash);
  if (!claimed) throw bad('That code has expired. Ask for a new one.');
  await run(db, `DELETE FROM login_codes WHERE email = ?`, email);
  await clearThrottle(db, 'code-mail:' + email);
  return email;
}

async function emailCode(c, email, code) {
  const html = `<div style="font:15px/1.5 -apple-system,Segoe UI,Arial,sans-serif;color:#22262b;max-width:480px">
    <p style="margin:0 0 12px">Your Bench sign-in code:</p>
    <p style="font:700 32px/1 ui-monospace,Menlo,monospace;letter-spacing:6px;margin:0 0 16px;padding:14px 18px;background:#f6f6f5;border:1px solid #d5d5d2;border-radius:6px;display:inline-block">${code}</p>
    <p style="color:#5b6168;font-size:13px">It works for ${CODE_MINUTES} minutes. If you didn’t ask for it, ignore this email.</p></div>`;
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${c.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: c.env.EMAIL_FROM, to: [email], subject: `${code} is your Bench sign-in code`, html,
      text: `Your Bench sign-in code: ${code}\n\nIt works for ${CODE_MINUTES} minutes. If you didn’t ask for it, ignore this email.`,
    }),
  });
  if (!res.ok) {
    console.error('code email failed', res.status, await res.text());
    throw new HttpError(502, 'Couldn’t send the email just now. Try again in a minute.');
  }
}

// ---------- Google ----------

const GOOGLE_AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const GOOGLE_TOKEN = 'https://oauth2.googleapis.com/token';
const GOOGLE_USER = 'https://openidconnect.googleapis.com/v1/userinfo';

// Where to send people afterwards: a page in the app, or the connector's Allow page.
export function safeNext(next) {
  const n = String(next || '');
  if (n.startsWith('/#/') || n.startsWith('/oauth/authorize?')) return n;
  return '/#/me';
}

function cookie(c, name, value, maxAge) {
  const secure = c.url.protocol === 'https:' ? '; Secure' : '';
  return `${name}=${value}; Path=/api/auth; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure}`;
}
function readCookie(c, name) {
  const m = (c.request.headers.get('cookie') || '').match(new RegExp(`(?:^|;\\s*)${name}=([^;]+)`));
  return m ? decodeURIComponent(m[1]) : null;
}

// Step 1: off to Google. `intent` rides along in a cookie: what to do once
// we know who it is (sign in, finish an invite, set up the first account).
export async function googleStart(c, intent) {
  if (!authMethods(c.env, c.url).google) throw bad('Google sign-in isn’t set up on this server');
  const state = randomToken(18);
  const verifier = randomToken(40);
  const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
  const u = new URL(GOOGLE_AUTH);
  u.search = new URLSearchParams({
    client_id: c.env.GOOGLE_CLIENT_ID,
    redirect_uri: `${c.url.origin}/api/auth/google/callback`,
    response_type: 'code',
    scope: 'openid email profile',
    state,
    code_challenge: challenge,
    code_challenge_method: 'S256',
    prompt: 'select_account',
    ...(intent.login_hint ? { login_hint: intent.login_hint } : {}),
  }).toString();
  const payload = encodeURIComponent(JSON.stringify({ state, verifier, intent }));
  return new Response(null, { status: 302, headers: { location: u.toString(), 'set-cookie': cookie(c, 'bench_google', payload, 600), 'cache-control': 'no-store' } });
}

// Step 2: back from Google. Returns { email, name, intent } or throws.
export async function googleFinish(c) {
  const raw = readCookie(c, 'bench_google');
  let saved;
  try { saved = JSON.parse(raw); } catch { saved = null; }
  const p = c.url.searchParams;
  if (p.get('error')) throw bad(p.get('error') === 'access_denied' ? 'Google sign-in was cancelled.' : 'Google said: ' + p.get('error'));
  if (!saved || !p.get('state') || saved.state !== p.get('state')) throw bad('That Google sign-in expired. Try again.');
  const res = await fetch(GOOGLE_TOKEN, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      code: p.get('code') || '', client_id: c.env.GOOGLE_CLIENT_ID, client_secret: c.env.GOOGLE_CLIENT_SECRET,
      redirect_uri: `${c.url.origin}/api/auth/google/callback`, grant_type: 'authorization_code', code_verifier: saved.verifier,
    }),
  });
  const tok = await res.json().catch(() => ({}));
  if (!res.ok || !tok.access_token) throw bad('Google didn’t confirm the sign-in. Try again.');
  const info = await (await fetch(GOOGLE_USER, { headers: { authorization: `Bearer ${tok.access_token}` } })).json();
  if (!info.email || info.email_verified === false) throw bad('That Google account has no verified email.');
  return { email: String(info.email).toLowerCase(), name: String(info.name || info.given_name || '').slice(0, 80), intent: saved.intent || {} };
}

// What the person was doing when they left for Google (empty if the cookie is gone).
export function googleIntent(c) {
  try { return JSON.parse(readCookie(c, 'bench_google'))?.intent || {}; } catch { return {}; }
}

export const clearGoogleCookie = (c) => cookie(c, 'bench_google', '', 0);
