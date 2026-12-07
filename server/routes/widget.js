// The feedback button: a script a workspace puts on its website. Visitors
// (or you, or a client) click it, mark up a screenshot of the page and send
// it; it arrives as a feedback ticket with the screenshot, the page address,
// the browser and any errors the page showed.
//
// Public endpoints, so: the site must be on the workspace's allowed list,
// each IP is rate-limited, and nothing here can read workspace data.

import { bumpThrottle, checkThrottle, rateLimit } from '../auth.js';
import { logActivity } from '../db.js';
import { notify } from '../notify.js';
import { HttpError, all, bad, first, json, notFound, now, feedbackWorkspaceId, randomToken, readJson, run, str } from '../util.js';
import { topPosition } from './tickets.js';

const MAX_SHOT = 8 * 1024 * 1024;
export const WIDGET_DEFAULTS = { enabled: false, origins: [], label: 'Feedback', position: 'right', color: '#c2410c' };

export function widgetSettings(ws) {
  let w = {};
  try { w = JSON.parse(ws.widget || '{}'); } catch { /* keep defaults */ }
  const out = { ...WIDGET_DEFAULTS, ...w };
  // The workspace's own site is always allowed.
  const site = originOf(ws.site_url);
  if (site && !out.origins.includes(site)) out.origins = [site, ...out.origins];
  return out;
}

function originOf(u) {
  try { const x = new URL(u); return /^https?:$/.test(x.protocol) ? x.origin : null; } catch { return null; }
}

function cors(origin) {
  return {
    'access-control-allow-origin': origin || '*',
    'access-control-allow-methods': 'GET, POST, OPTIONS',
    'access-control-allow-headers': 'content-type',
    'access-control-max-age': '86400',
    vary: 'Origin',
  };
}

// Which site is asking. Browsers send Origin on cross-site requests, but not
// on same-site GETs (Bench's own test page), so fall back to Fetch Metadata.
function requestOrigin(c) {
  const o = c.request.headers.get('origin');
  if (o && o !== 'null') return o;
  if (c.request.headers.get('sec-fetch-site') === 'same-origin') return c.url.origin;
  return null;
}

async function widgetWorkspace(c) {
  const ws = await first(c.env.DB, `SELECT * FROM workspaces WHERE widget_key = ?`, String(c.params.key || ''));
  if (!ws) throw notFound('Unknown feedback button');
  const settings = widgetSettings(ws);
  const origin = requestOrigin(c);
  // Bench's own test page may always use it.
  const allowed = origin && (origin === c.url.origin || settings.origins.includes(origin));
  return { ws, settings, origin, allowed };
}

// A readable "Safari 18 on iPhone" from a user agent.
function browserOf(ua = '') {
  const os = /iPhone/.test(ua) ? 'iPhone' : /iPad/.test(ua) ? 'iPad' : /Android/.test(ua) ? 'Android'
    : /Mac OS X/.test(ua) ? 'Mac' : /Windows/.test(ua) ? 'Windows' : /Linux/.test(ua) ? 'Linux' : '';
  const m = ua.match(/(Edg|OPR|SamsungBrowser|Firefox|FxiOS|CriOS|Chrome|Version)\/(\d+)/);
  const names = { Edg: 'Edge', OPR: 'Opera', SamsungBrowser: 'Samsung Internet', Firefox: 'Firefox', FxiOS: 'Firefox', CriOS: 'Chrome', Chrome: 'Chrome', Version: 'Safari' };
  const b = m ? `${names[m[1]]} ${m[2]}` : 'Unknown browser';
  return os ? `${b} on ${os}` : b;
}

const mdEscape = (s) => String(s ?? '').replace(/([\\`*_[\]<>])/g, '\\$1');

// Makes the feedback ticket in workspace `ws` and tells its members. Shared by
// the website button and the in-app "Send feedback" (server/routes/feedback.js).
// The sender is never a member: the ticket has no creator, just a reporter line.
export async function createFeedbackTicket(c, ws, f) {
  const db = c.env.DB;
  const { message, name, email, pageUrl, pageTitle, shot, thumb, meta = {} } = f;
  const reporter = [name, email && `<${email}>`].filter(Boolean).join(' ');
  const lines = [message, '', '---'];
  if (pageUrl) lines.push(`**Page:** [${mdEscape(pageTitle || pageUrl)}](${pageUrl.replace(/\)/g, '%29')})`);
  lines.push(`**From:** ${reporter ? mdEscape(reporter) : 'someone who didn’t leave a name'} (via ${f.via})`);
  const screen = meta.viewport ? `${meta.viewport}${meta.dpr && meta.dpr !== 1 ? ` @${meta.dpr}x` : ''}` : '';
  lines.push(`**Browser:** ${browserOf(f.ua)}${screen ? ` · window ${screen}` : ''}${meta.lang ? ` · ${mdEscape(meta.lang)}` : ''}`);
  const errors = Array.isArray(meta.errors) ? meta.errors.slice(-10).map((x) => String(x).slice(0, 400)) : [];
  if (errors.length) lines.push('', '**Errors on the page:**', '```', ...errors, '```');
  const body = lines.join('\n');
  const firstLine = message.split('\n')[0];
  const title = (firstLine.length > 90 ? firstLine.slice(0, 87).trimEnd() + '…' : firstLine) || 'Feedback';

  const saved = { ws: c.ws, user: c.user, actorName: c.actorName };
  c.ws = { id: ws.id, name: ws.name, site_url: ws.site_url };
  c.user = null;
  c.actorName = name || 'a visitor';
  try {
    const t = now();
    const row = await first(db,
      `INSERT INTO tickets (workspace_id, number, title, body, kind, status, priority, tags, page_url, position, source, reporter,
         created_by, updated_by, created_at, updated_at)
       VALUES (?, (SELECT COALESCE(MAX(number), 0) + 1 FROM tickets WHERE workspace_id = ?), ?, ?, 'feedback', 'new', 'normal', '', ?, ?, ?, ?, NULL, NULL, ?, ?) RETURNING id, number`,
      ws.id, ws.id, title, body, pageUrl, await topPosition(c, 'new'), f.source, reporter, t, t);

    if (shot && c.env.FILES) {
      const file = await first(db,
        `INSERT INTO files (workspace_id, name, content_type, size, width, height, has_thumb, parent_type, parent_id, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, 'ticket', ?, NULL, ?, ?) RETURNING id`,
        ws.id, 'screenshot.' + (shot.type === 'image/png' ? 'png' : 'jpg'), shot.type, shot.size,
        Number(f.width) || null, Number(f.height) || null, thumb && thumb.size ? 1 : 0, row.id, t, t);
      await c.env.FILES.put(`f/${file.id}/orig`, shot, { httpMetadata: { contentType: shot.type } });
      if (thumb && thumb.size && thumb.size < 1024 * 1024) await c.env.FILES.put(`f/${file.id}/thumb`, thumb, { httpMetadata: { contentType: thumb.type || 'image/jpeg' } });
    }
    await logActivity(c, { verb: 'created', type: 'ticket', targetId: row.id, title,
      data: { kind: 'feedback', number: row.number, via: 'feedback', reporter: name || email || 'A visitor', excerpt: message.slice(0, 160) } });
    const members = await all(db, `SELECT m.user_id FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND u.kind = 'person'`, ws.id);
    await notify(c, members.map((m) => ({ userId: m.user_id, kind: 'feedback' })),
      { targetType: 'ticket', targetId: row.id, title, number: row.number, excerpt: message.slice(0, 200) });
    return { id: row.id, number: row.number };
  } finally {
    Object.assign(c, saved);
  }
}

export default function (route) {
  // ---------- settings (signed-in) ----------
  route('GET', '/api/widget', async (c) => {
    const ws = await first(c.env.DB, `SELECT * FROM workspaces WHERE id = ?`, c.ws.id);
    return json({ key: ws.widget_key, settings: widgetSettings(ws), site_url: ws.site_url });
  });

  route('PATCH', '/api/widget', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    const ws = await first(db, `SELECT * FROM workspaces WHERE id = ?`, c.ws.id);
    const cur = { ...WIDGET_DEFAULTS, ...JSON.parse(ws.widget || '{}') };
    if (b.enabled !== undefined) cur.enabled = Boolean(b.enabled);
    if (b.label !== undefined) cur.label = str(b.label, 30) || 'Feedback';
    if (b.position !== undefined) cur.position = b.position === 'left' ? 'left' : 'right';
    if (b.color !== undefined) cur.color = /^#[0-9a-f]{6}$/i.test(b.color) ? b.color : WIDGET_DEFAULTS.color;
    if (b.origins !== undefined) {
      const list = (Array.isArray(b.origins) ? b.origins : String(b.origins).split(/[\s,]+/)).map((x) => String(x).trim()).filter(Boolean);
      const origins = [];
      for (const x of list.slice(0, 20)) {
        const o = originOf(/^https?:\/\//.test(x) ? x : 'https://' + x);
        if (!o) throw bad(`“${x}” isn’t a website address`);
        if (!origins.includes(o)) origins.push(o);
      }
      cur.origins = origins;
    }
    let key = ws.widget_key;
    if (!key || b.rotate) key = 'fb_' + randomToken(12);
    await run(db, `UPDATE workspaces SET widget = ?, widget_key = ? WHERE id = ?`, JSON.stringify(cur), key, ws.id);
    const fresh = await first(db, `SELECT * FROM workspaces WHERE id = ?`, ws.id);
    return json({ key: fresh.widget_key, settings: widgetSettings(fresh), site_url: fresh.site_url });
  }, { sessionOnly: true });

  // ---------- in-app "Send feedback" (signed-in, any workspace) ----------
  // Goes to the operator's own workspace (env FEEDBACK_WORKSPACE_ID), even for
  // people who aren't in it. They don't become members and can't read anything.
  route('POST', '/api/feedback', async (c) => {
    const id = feedbackWorkspaceId(c.env);
    if (!id) throw notFound('Feedback isn’t switched on for this Bench');
    const ws = await first(c.env.DB, `SELECT * FROM workspaces WHERE id = ?`, id);
    if (!ws) throw notFound('Feedback isn’t switched on for this Bench');
    await rateLimit(c.env.DB, 'feedback:' + c.user.id, 10, 60 * 60, 'feedback messages');
    let form;
    try { form = await c.request.formData(); } catch { throw bad('Expected a form'); }
    const message = String(form.get('message') || '').replace(/\r\n?/g, '\n').trim().slice(0, 5000);
    if (!message) throw bad('Write a few words first.');
    let meta = {};
    try { meta = JSON.parse(String(form.get('meta') || '{}')); } catch { /* ignore */ }
    const shot = form.get('screenshot');
    const hasShot = shot && typeof shot.arrayBuffer === 'function' && shot.size > 0 && /^image\/(png|jpeg|webp)$/.test(shot.type) && shot.size <= MAX_SHOT;
    // Name and email come from the account, never from the form.
    const u = c.user;
    const from = c.ws ? ` (workspace “${c.ws.name}”)` : '';
    const { number } = await createFeedbackTicket(c, ws, {
      message, name: u.name, email: u.email, pageUrl: str(form.get('page_url'), 1000), pageTitle: '',
      shot: hasShot ? shot : null, width: form.get('width'), height: form.get('height'),
      via: 'in-app feedback' + from, source: 'widget', meta: { viewport: meta.viewport, dpr: meta.dpr, lang: meta.lang },
      ua: c.request.headers.get('user-agent') || '',
    });
    return json({ ok: true });
  }, { anyWs: true });

  // ---------- public, used by widget.js on the website ----------
  route('OPTIONS', '/api/widget/:key/:what', async (c) => {
    const origin = c.request.headers.get('origin');
    return new Response(null, { status: 204, headers: cors(origin) });
  }, { hook: true });

  route('GET', '/api/widget/:key/config', async (c) => {
    try {
      const { settings, origin, allowed } = await widgetWorkspace(c);
      if (!settings.enabled) return json({ ok: false, reason: 'The feedback button is switched off in Bench.' }, 200, cors(origin));
      if (!allowed) return json({ ok: false, reason: `This site (${origin || 'unknown'}) isn’t on the feedback button’s allowed list in Bench.` }, 200, cors(origin));
      return json({ ok: true, label: settings.label, position: settings.position, color: settings.color }, 200, cors(origin));
    } catch (e) {
      if (e instanceof HttpError) return json({ ok: false, reason: e.message }, 200, cors(requestOrigin(c)));
      throw e;
    }
  }, { hook: true });

  route('POST', '/api/widget/:key/feedback', async (c) => {
    const db = c.env.DB;
    const origin = requestOrigin(c);
    const fail = (status, error) => json({ error }, status, cors(origin));
    let ctx;
    try { ctx = await widgetWorkspace(c); } catch (e) { if (!(e instanceof HttpError)) throw e; return fail(404, e.message); }
    const { ws, settings, allowed } = ctx;
    if (!settings.enabled) return fail(403, 'The feedback button is switched off.');
    if (!allowed) return fail(403, 'This site isn’t allowed to send feedback here.');
    const ip = c.request.headers.get('cf-connecting-ip') || 'local';
    try { await checkThrottle(db, 'widget:' + ip); } catch (e) { if (!(e instanceof HttpError)) throw e; return fail(429, e.message); }
    await bumpThrottle(db, 'widget:' + ip);

    let form;
    try { form = await c.request.formData(); } catch { return fail(400, 'Expected a form'); }
    if (form.get('website')) return json({ ok: true }, 200, cors(origin)); // honeypot: bots fill every field
    const message = String(form.get('message') || '').replace(/\r\n?/g, '\n').trim().slice(0, 5000);
    if (!message) return fail(400, 'Write a few words about what you noticed.');
    const name = str(form.get('name'), 80);
    const email = str(form.get('email'), 200);
    const pageUrl = str(form.get('page_url'), 1000);
    const pageTitle = str(form.get('page_title'), 200);
    let meta = {};
    try { meta = JSON.parse(String(form.get('meta') || '{}')); } catch { /* ignore */ }
    const shot = form.get('screenshot');
    const thumb = form.get('thumb');
    const hasShot = shot && typeof shot.arrayBuffer === 'function' && shot.size > 0 && /^image\/(png|jpeg|webp)$/.test(shot.type) && shot.size <= MAX_SHOT;

    const reporter = [name, email && `<${email}>`].filter(Boolean).join(' ');
    const lines = [message, '', '---'];
    if (pageUrl) lines.push(`**Page:** [${mdEscape(pageTitle || pageUrl)}](${pageUrl.replace(/\)/g, '%29')})`);
    lines.push(`**From:** ${reporter ? mdEscape(reporter) : 'someone who didn’t leave a name'} (via the feedback button)`);
    const ua = c.request.headers.get('user-agent') || '';
    const screen = meta.viewport ? `${meta.viewport}${meta.dpr && meta.dpr !== 1 ? ` @${meta.dpr}x` : ''}` : '';
    lines.push(`**Browser:** ${browserOf(ua)}${screen ? ` · window ${screen}` : ''}${meta.lang ? ` · ${mdEscape(meta.lang)}` : ''}`);
    const errors = Array.isArray(meta.errors) ? meta.errors.slice(-10).map((x) => String(x).slice(0, 400)) : [];
    if (errors.length) lines.push('', '**Errors on the page:**', '```', ...errors, '```');
    const body = lines.join('\n');
    const firstLine = message.split('\n')[0];
    const title = (firstLine.length > 90 ? firstLine.slice(0, 87).trimEnd() + '…' : firstLine) || 'Feedback';

    const { number } = await createFeedbackTicket(c, ws, {
      message, name, email, pageUrl, pageTitle, shot: hasShot ? shot : null, thumb, width: form.get('width'), height: form.get('height'),
      via: 'the feedback button', source: 'widget', meta, ua: c.request.headers.get('user-agent') || '',
    });
    return json({ ok: true, number }, 200, cors(origin));
  }, { hook: true });
}

