// Error tracking without another service: unexpected errors (server and browser) are
// recorded in D1, grouped by what went wrong, and the first sighting of a new one is
// emailed. Set ERROR_ALERT_EMAIL (comma-separated) to get the emails, and ADMIN_EMAILS
// (defaults to the same list) to say who can see the list in Settings.
//
// Never stored: request bodies, query strings, hash routes (they can hold invite links),
// or anything about who was signed in.

import { hit } from './auth.js';
import { all, first, now, run, sha256hex } from './util.js';

const KEEP_DAYS = 30;
const MAX_GROUPS = 500;       // distinct errors kept: a flood of different ones can't fill the database
const ALERT_EVERY_HOURS = 6;  // the same error is re-announced at most this often
const ALERTS_PER_HOUR = 10;   // and never more than this many emails in total

const list = (s) => String(s || '').split(',').map((x) => x.trim().toLowerCase()).filter(Boolean);
export const isAdmin = (env, user) => {
  const admins = list(env.ADMIN_EMAILS || env.ERROR_ALERT_EMAIL);
  return Boolean(user && user.email && admins.includes(String(user.email).toLowerCase()));
};

// Same error, different ids/numbers/times → same group.
const normalise = (s) => String(s || '').replace(/0x[0-9a-f]+|[0-9a-f]{8,}|\d+/gi, '#').slice(0, 300);
const firstFrame = (stack) => (String(stack || '').split('\n').find((l) => /\bat\b|@/.test(l)) || '').replace(/:\d+:\d+/g, '').trim().slice(0, 200);

// Where it happened, without anything private: no query string, no #hash, ids and tokens in paths blurred.
export function cleanPath(p) {
  let s = String(p || '');
  try { s = new URL(s, 'https://x.invalid').pathname; } catch { s = s.split(/[?#]/)[0]; }
  return s.replace(/\/[A-Za-z0-9_-]{20,}/g, '/:token').replace(/\/\d+/g, '/:id').slice(0, 200);
}

// info: { source: 'server' | 'browser' | 'mcp', message, stack?, where? (route or page), release? }
// Safe to call anywhere: it never throws, and it never makes the person wait.
export function reportError(env, ctx, info) {
  const job = record(env, info).catch((e) => console.error('error tracking failed', e?.message));
  ctx?.waitUntil ? ctx.waitUntil(job) : job.catch(() => {});
}

async function record(env, info) {
  const db = env.DB;
  const source = ['server', 'browser', 'mcp'].includes(info.source) ? info.source : 'server';
  const message = String(info.message ?? 'Unknown error').slice(0, 500);
  const stack = String(info.stack || '').slice(0, 4000);
  const where = cleanPath(info.where || '');
  const release = String(info.release || env.CF_PAGES_COMMIT_SHA || '').slice(0, 12);
  const fingerprint = await sha256hex([source, normalise(message), firstFrame(stack), where].join('|'));
  const t = now();

  const seen = await first(db, `SELECT id, count, alerted_at FROM error_log WHERE fingerprint = ?`, fingerprint);
  if (!seen) {
    const n = await first(db, `SELECT COUNT(*) AS n FROM error_log`);
    if (n.n >= MAX_GROUPS) return;
    await run(db, `INSERT OR IGNORE INTO error_log (fingerprint, source, message, stack, path, release, count, first_at, last_at) VALUES (?, ?, ?, ?, ?, ?, 1, ?, ?)`,
      fingerprint, source, message, stack, where, release, t, t);
    if (Math.random() < 0.05) await run(db, `DELETE FROM error_log WHERE last_at < ?`, new Date(Date.now() - KEEP_DAYS * 864e5).toISOString());
  } else {
    await run(db, `UPDATE error_log SET count = count + 1, last_at = ?, release = ? WHERE id = ?`, t, release || null, seen.id);
  }

  const due = !seen || !seen.alerted_at || Date.parse(seen.alerted_at) < Date.now() - ALERT_EVERY_HOURS * 3600e3;
  if (!due || !list(env.ERROR_ALERT_EMAIL).length) return;
  if ((await hit(db, 'error-alerts', ALERTS_PER_HOUR, 3600)).over) return;
  await run(db, `UPDATE error_log SET alerted_at = ? WHERE fingerprint = ?`, t, fingerprint);
  await alert(env, { source, message, stack, where, release, count: (seen?.count || 0) + 1, isNew: !seen });
}

async function alert(env, e) {
  const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));
  const subject = `[Bench ${e.isNew ? 'new error' : 'still failing'}] ${e.message}`.slice(0, 150);
  const lines = [`${e.isNew ? 'New error' : 'Still happening'} (${e.source}${e.where ? ' · ' + e.where : ''}${e.release ? ' · ' + e.release : ''}), seen ${e.count} time${e.count === 1 ? '' : 's'}.`, '', e.message, '', e.stack];
  if (!env.RESEND_API_KEY || !env.EMAIL_FROM) { console.error('ERROR ALERT (email not set up):', subject); return; }
  const res = await fetch('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${env.RESEND_API_KEY}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      from: env.EMAIL_FROM, to: list(env.ERROR_ALERT_EMAIL), subject,
      text: lines.join('\n'),
      html: `<div style="font:14px/1.5 -apple-system,Segoe UI,Arial,sans-serif;color:#22262b"><p>${esc(lines[0])}</p><p><strong>${esc(e.message)}</strong></p><pre style="white-space:pre-wrap;font-size:12px;background:#f6f6f5;padding:10px;border-radius:4px">${esc(e.stack)}</pre></div>`,
    }),
  });
  if (!res.ok) console.error('error alert email failed', res.status);
}

export async function recentErrors(db, limit = 100) {
  return all(db, `SELECT id, source, message, stack, path, release, count, first_at, last_at FROM error_log ORDER BY last_at DESC LIMIT ?`, limit);
}
