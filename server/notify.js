// Inbox notifications (mentions, assignments, replies), plus optional
// delivery by web push (no setup needed) and email (needs a Resend key).
//
// Web push is sent without a payload, so nothing has to be encrypted: the
// service worker wakes up, asks /api/inbox what's new and shows it.

import { reportError } from './errors.js';
import { all, b64url, first, now, run } from './util.js';
import { targetUrl } from './hooks.js';

export const NOTIFY_DEFAULTS = { push: 'mentions', email: 'off' };
// "mentions" covers being @mentioned, assigned, or new feedback from your site.
const IMPORTANT = new Set(['mention', 'assigned', 'feedback']);

export function notifyPrefs(raw) {
  try { return { ...NOTIFY_DEFAULTS, ...JSON.parse(raw || '{}') }; } catch { return { ...NOTIFY_DEFAULTS }; }
}

// Find @mentions of workspace members in some text. "@dana", "@Dana" and
// "@DanaLevi" (full name without spaces) all work, Hebrew names too.
export function findMentions(text, members) {
  const ids = new Set();
  const re = /(^|[^\p{L}\p{N}_.@])@([\p{L}\p{N}_.-]{2,40})/gu;
  let m;
  while ((m = re.exec(String(text || '')))) {
    const w = m[2].toLowerCase().replace(/[.-]+$/, '');
    for (const u of members) {
      const name = u.name.toLowerCase();
      const firstWord = name.split(/\s+/)[0];
      if (w === firstWord || w === name.replace(/\s+/g, '') || w === u.email.toLowerCase().split('@')[0]) ids.add(u.id);
    }
  }
  return [...ids];
}

export async function wsMembers(db, wsId) {
  return all(db, `SELECT u.id, u.name, u.email, u.notify FROM workspace_members m JOIN users u ON u.id = m.user_id
    WHERE m.workspace_id = ? AND u.disabled = 0 AND u.kind = 'person'`, wsId);
}

// Create inbox items. `items` is a list of { userId, kind }; one per person
// (the most important kind wins). Never notifies the person acting.
export async function notify(c, items, { targetType, targetId, commentId = null, title = '', excerpt = '', number = null }) {
  const db = c.env.DB;
  const actorId = c.user?.id ?? null;
  const order = ['mention', 'assigned', 'feedback', 'comment', 'status'];
  const best = new Map();
  for (const it of items) {
    if (!it.userId || it.userId === actorId) continue;
    const cur = best.get(it.userId);
    if (!cur || order.indexOf(it.kind) < order.indexOf(cur)) best.set(it.userId, it.kind);
  }
  if (!best.size) return;
  const members = await wsMembers(db, c.ws.id);
  const t = now();
  const sent = [];
  for (const [userId, kind] of best) {
    const u = members.find((m) => m.id === userId);
    if (!u) continue;
    const row = await first(db,
      `INSERT INTO notifications (user_id, workspace_id, kind, actor_id, target_type, target_id, comment_id, title, excerpt, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      userId, c.ws.id, kind, actorId, targetType, targetId, commentId, String(title).slice(0, 200), String(excerpt).slice(0, 280), t);
    sent.push({ id: row.id, user: u, kind });
  }
  const table = { spec: 'specs', demo: 'demos' }[targetType];
  const linkNumber = table ? (await first(db, `SELECT number FROM ${table} WHERE id = ?`, targetId))?.number : number;
  const url = targetUrl(c.url.origin, c.ws.id, targetType, targetId, linkNumber);
  const job = Promise.all(sent.map((s) => deliver(c, s, { title, excerpt, url, number }))).catch((e) => console.error('notify', e));
  if (c.ctx?.waitUntil) c.ctx.waitUntil(job);
  else await job;
}

export function describe(kind, actor, ref) {
  switch (kind) {
    case 'mention': return `${actor} mentioned you on ${ref}`;
    case 'assigned': return `${actor} assigned ${ref} to you`;
    case 'comment': return `${actor} commented on ${ref}`;
    case 'status': return `${actor} closed ${ref}`;
    case 'feedback': return `New feedback from ${actor}: ${ref}`;
    default: return `${actor} updated ${ref}`;
  }
}

async function deliver(c, { user, kind }, { title, excerpt, url, number }) {
  const prefs = notifyPrefs(user.notify);
  const wants = (level) => level === 'all' || (level === 'mentions' && IMPORTANT.has(kind));
  const actor = c.user?.name?.split(/\s+/)[0] || c.actorName || 'GitHub';
  const ref = number ? `#${number} ${title}` : `“${title}”`;
  const subject = describe(kind, actor, ref);
  const tasks = [];
  if (wants(prefs.push)) tasks.push(sendPushTo(c, user.id, { title: subject, body: excerpt, url }));
  if (wants(prefs.email) && c.env.RESEND_API_KEY && c.env.EMAIL_FROM) {
    tasks.push(sendEmail(c, user.email, `[${c.ws.name}] ${subject}`, subject, excerpt, url));
  }
  await Promise.all(tasks);
}

// ---------- email (Resend) ----------

const esc = (s) => String(s ?? '').replace(/[&<>"]/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[ch]));

export async function sendEmail(c, to, subject, line, excerpt, url) {
  const html = `<div style="font:15px/1.5 -apple-system,Segoe UI,Arial,sans-serif;color:#22262b;max-width:560px">
    <p style="margin:0 0 12px">${esc(line)}</p>
    ${excerpt ? `<blockquote dir="auto" style="margin:0 0 16px;padding:8px 12px;border-left:3px solid #c2410c;background:#f6f6f5">${esc(excerpt)}</blockquote>` : ''}
    <p><a href="${esc(url)}" style="display:inline-block;background:#c2410c;color:#fff;padding:8px 14px;border-radius:4px;text-decoration:none">Open in Bench</a></p>
    <p style="color:#737980;font-size:12px">You can change these emails in Bench → Settings → Notifications.</p></div>`;
  try {
    const res = await fetch('https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${c.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({ from: c.env.EMAIL_FROM, to: [to], subject, html, text: `${line}\n\n${excerpt ? excerpt + '\n\n' : ''}${url}` }),
    });
    if (!res.ok) { const why = await res.text(); console.error('email failed', res.status, why); reportError(c.env, c.ctx, { source: 'server', message: `Notification email failed (${res.status})`, where: 'email' }); }
  } catch (e) { console.error('email failed', e); reportError(c.env, c.ctx, { source: 'server', message: 'Notification email failed: ' + (e?.message || e), where: 'email' }); }
}

// Invite link by email. Returns true when Resend accepted it, false when email
// isn't set up or the send failed (the caller then shows the link instead).
// RESEND_URL only exists so tests can point this at a stub.
export const emailConfigured = (env) => Boolean(env.RESEND_API_KEY && env.EMAIL_FROM);

export async function sendInviteEmail(c, to, { inviter, workspace, url, days }) {
  if (!emailConfigured(c.env)) return false;
  const line = `${inviter} invited you to ${workspace} on Bench.`;
  const html = `<div style="font:15px/1.5 -apple-system,Segoe UI,Arial,sans-serif;color:#22262b;max-width:560px">
    <p style="margin:0 0 12px">${esc(line)}</p>
    <p><a href="${esc(url)}" style="display:inline-block;background:#c2410c;color:#fff;padding:8px 14px;border-radius:4px;text-decoration:none">Join ${esc(workspace)}</a></p>
    <p style="color:#737980;font-size:12px">The link works once and expires in ${days} days. If you weren’t expecting this, ignore this email.</p></div>`;
  try {
    const res = await fetch(c.env.RESEND_URL || 'https://api.resend.com/emails', {
      method: 'POST',
      headers: { authorization: `Bearer ${c.env.RESEND_API_KEY}`, 'content-type': 'application/json' },
      body: JSON.stringify({
        from: c.env.EMAIL_FROM, to: [to], subject: `${inviter} invited you to ${workspace} on Bench`, html,
        text: `${line}\n\nJoin here: ${url}\n\nThe link works once and expires in ${days} days.`,
      }),
    });
    if (!res.ok) { console.error('invite email failed', res.status, await res.text()); return false; }
    return true;
  } catch (e) { console.error('invite email failed', e); return false; }
}

// ---------- web push (VAPID, empty payload) ----------

export async function vapidKeys(db) {
  const row = await first(db, `SELECT value FROM settings WHERE key = 'vapid'`);
  if (row) return JSON.parse(row.value);
  const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
  const priv = await crypto.subtle.exportKey('jwk', pair.privateKey);
  const pub = b64url(new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey)));
  const keys = { priv, pub };
  await run(db, `INSERT OR IGNORE INTO settings (key, value) VALUES ('vapid', ?)`, JSON.stringify(keys));
  // Another request may have won the race; use whatever got stored.
  return JSON.parse((await first(db, `SELECT value FROM settings WHERE key = 'vapid'`)).value);
}

async function vapidHeader(keys, endpoint, subject) {
  const aud = new URL(endpoint).origin;
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ typ: 'JWT', alg: 'ES256' })}.${enc({ aud, exp: Math.floor(Date.now() / 1000) + 12 * 3600, sub: subject })}`;
  const key = await crypto.subtle.importKey('jwk', keys.priv, { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned)));
  return `vapid t=${unsigned}.${b64url(sig)}, k=${keys.pub}`;
}

// `msg` ({ title, body, url }) is only used by the iOS app: web pushes stay
// empty and the service worker asks the inbox what to show.
export async function sendPushTo(c, userId, msg) {
  await Promise.all([sendWebPush(c, userId), sendApns(c, userId, msg)]);
}

async function sendWebPush(c, userId) {
  const db = c.env.DB;
  const subs = await all(db, `SELECT id, endpoint FROM push_subs WHERE user_id = ?`, userId);
  if (!subs.length) return;
  const keys = await vapidKeys(db);
  const subject = c.env.PUSH_CONTACT || (c.url.protocol === 'https:' ? c.url.origin : 'mailto:bench@example.com');
  await Promise.all(subs.map(async (s) => {
    try {
      const res = await fetch(s.endpoint, {
        method: 'POST',
        headers: { authorization: await vapidHeader(keys, s.endpoint, subject), ttl: '86400', urgency: 'normal', 'content-length': '0' },
      });
      if (res.status === 404 || res.status === 410) await run(db, `DELETE FROM push_subs WHERE id = ?`, s.id);
      else if (!res.ok) console.error('push failed', res.status, await res.text());
    } catch (e) { console.error('push failed', e); }
  }));
}


// ---------- iOS app push (APNs) ----------
// Needs four settings (secrets): APNS_KEY_ID and APNS_TEAM_ID from the Apple
// Developer account, APNS_PRIVATE_KEY (the .p8 file's text) and APNS_TOPIC (the
// app's bundle id). Without them, iOS devices are simply skipped.

export const apnsConfigured = (env) => Boolean(env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_PRIVATE_KEY && env.APNS_TOPIC);

export function pemToDer(pem) {
  const body = String(pem).replace(/-----[^-]+-----/g, '').replace(/\\n/g, '').replace(/\s+/g, '');
  const bin = atob(body);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

// Apple wants the provider token reused for 20 to 60 minutes (refreshing more
// often than every 20 is refused), so one is kept in settings and shared by
// every worker, and replaced after 40 minutes.
export async function apnsJwt(db, env, nowSec = Math.floor(Date.now() / 1000)) {
  const row = await first(db, `SELECT value FROM settings WHERE key = 'apns_jwt'`);
  if (row) {
    try {
      const saved = JSON.parse(row.value);
      if (saved.kid === env.APNS_KEY_ID && nowSec - saved.iat < 40 * 60) return saved.jwt;
    } catch { /* make a new one */ }
  }
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ alg: 'ES256', kid: env.APNS_KEY_ID })}.${enc({ iss: env.APNS_TEAM_ID, iat: nowSec })}`;
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(env.APNS_PRIVATE_KEY), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned)));
  const jwt = `${unsigned}.${b64url(sig)}`;
  await run(db, `INSERT OR REPLACE INTO settings (key, value) VALUES ('apns_jwt', ?)`, JSON.stringify({ jwt, iat: nowSec, kid: env.APNS_KEY_ID }));
  return jwt;
}

export function apnsPayload(msg, badge) {
  const title = String(msg?.title || 'Bench').slice(0, 180);
  const body = String(msg?.body || 'Something new in your inbox').slice(0, 400);
  // The app opens this path inside its web view.
  let path = '/#/inbox';
  try { if (msg?.url) { const u = new URL(msg.url); path = u.pathname + u.search + u.hash; } } catch { /* keep the inbox */ }
  return { aps: { alert: { title, body }, sound: 'default', badge, 'thread-id': 'bench' }, path };
}

async function sendApns(c, userId, msg) {
  const env = c.env;
  if (!apnsConfigured(env)) return;
  const db = env.DB;
  const devices = await all(db, `SELECT id, token, sandbox FROM apns_devices WHERE user_id = ?`, userId);
  if (!devices.length) return;
  let jwt;
  try { jwt = await apnsJwt(db, env); } catch (e) { console.error('apns key', e); reportError(env, c.ctx, { source: 'server', message: 'APNs key could not be used: ' + (e?.message || e), where: 'apns' }); return; }
  const unread = (await first(db, `SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL`, userId))?.n || 0;
  const body = JSON.stringify(apnsPayload(msg, unread));
  await Promise.all(devices.map(async (d) => {
    const host = d.sandbox ? 'https://api.sandbox.push.apple.com' : 'https://api.push.apple.com';
    try {
      const res = await fetch(`${host}/3/device/${d.token}`, {
        method: 'POST',
        headers: {
          authorization: `bearer ${jwt}`, 'apns-topic': env.APNS_TOPIC, 'apns-push-type': 'alert',
          'apns-priority': '10', 'apns-expiration': String(Math.floor(Date.now() / 1000) + 86400), 'content-type': 'application/json',
        },
        body,
      });
      if (res.ok) return;
      const text = await res.text();
      // The app was deleted, or the token belongs to the other environment.
      if (res.status === 410 || (res.status === 400 && /BadDeviceToken|DeviceTokenNotForTopic/.test(text))) {
        await run(db, `DELETE FROM apns_devices WHERE id = ?`, d.id);
      } else console.error('apns failed', res.status, text);
    } catch (e) { console.error('apns failed', e); }
  }));
}
