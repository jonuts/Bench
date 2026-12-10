// Inbox and notification settings, web push, API tokens, outgoing webhooks,
// the GitHub webhook, and importing tickets.

import { rateLimit } from '../auth.js';
import { byNumber, logActivity, wsKey } from '../db.js';
import { hmacHex, sameString } from '../hooks.js';
import { NOTIFY_DEFAULTS, apnsConfigured, notifyPrefs, sendPushTo, vapidKeys } from '../notify.js';
import {
  CLOSED, HttpError, KINDS, PRIORITIES, STATUSES, all, bad, dateOrNull, first, id, json, normalizeTags,
  notFound, now, randomToken, readJson, run, sha256hex, str,
} from '../util.js';
import { applyUpdate } from './tickets.js';

const LEVELS = ['off', 'mentions', 'all'];

export default function (route) {
  // ---------- inbox ----------
  route('GET', '/api/inbox', async (c) => {
    const db = c.env.DB;
    const before = id(c.url.searchParams.get('before'));
    const unreadOnly = c.url.searchParams.get('unread') === '1';
    const limit = Math.min(100, id(c.url.searchParams.get('limit')) || 50);
    const items = await all(db,
      `SELECT n.*, w.name AS workspace_name, u.name AS actor_name,
          CASE WHEN n.target_type = 'ticket' THEN (SELECT t.number FROM tickets t WHERE t.id = n.target_id) END AS number,
          CASE n.target_type WHEN 'spec' THEN (SELECT s.number FROM specs s WHERE s.id = n.target_id)
            WHEN 'demo' THEN (SELECT d.number FROM demos d WHERE d.id = n.target_id) END AS target_number
         FROM notifications n
         JOIN workspace_members m ON m.workspace_id = n.workspace_id AND m.user_id = n.user_id
         JOIN workspaces w ON w.id = n.workspace_id
         LEFT JOIN users u ON u.id = n.actor_id
        WHERE n.user_id = ? ${unreadOnly ? 'AND n.read_at IS NULL' : ''} ${before ? 'AND n.id < ?' : ''}
        ORDER BY n.id DESC LIMIT ?`, c.user.id, ...(before ? [before] : []), limit);
    const unread = await first(db, `SELECT COUNT(*) AS n FROM notifications WHERE user_id = ? AND read_at IS NULL`, c.user.id);
    return json({ items, unread: unread.n });
  }, { anyWs: true });

  route('POST', '/api/inbox/read', async (c) => {
    const b = await readJson(c);
    const db = c.env.DB;
    if (b.all) await run(db, `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL`, now(), c.user.id);
    else {
      const ids = (Array.isArray(b.ids) ? b.ids : []).map(id).filter(Boolean).slice(0, 200);
      if (ids.length) {
        await run(db, `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND id IN (SELECT value FROM json_each(?))`,
          now(), c.user.id, JSON.stringify(ids)); // one parameter: D1 takes at most 100
      }
      // Opening a ticket clears everything about it.
      if (b.target_type && id(b.target_id)) {
        await run(db, `UPDATE notifications SET read_at = ? WHERE user_id = ? AND read_at IS NULL AND target_type = ? AND target_id = ?`,
          now(), c.user.id, str(b.target_type, 20), id(b.target_id));
      }
    }
    return json({ ok: true });
  }, { anyWs: true });

  route('POST', '/api/inbox/unread', async (c) => {
    const b = await readJson(c);
    await run(c.env.DB, `UPDATE notifications SET read_at = NULL WHERE user_id = ? AND id = ?`, c.user.id, id(b.id));
    return json({ ok: true });
  }, { anyWs: true });

  // ---------- notification settings and web push ----------
  route('GET', '/api/notify', async (c) => {
    const u = await first(c.env.DB, `SELECT notify FROM users WHERE id = ?`, c.user.id);
    const subs = await first(c.env.DB, `SELECT (SELECT COUNT(*) FROM push_subs WHERE user_id = ?1) + (SELECT COUNT(*) FROM apns_devices WHERE user_id = ?1) AS n`, c.user.id);
    return json({
      prefs: notifyPrefs(u?.notify),
      email_available: Boolean(c.env.RESEND_API_KEY && c.env.EMAIL_FROM),
      push_devices: subs.n,
      vapid_key: (await vapidKeys(c.env.DB)).pub,
    });
  }, { anyWs: true });

  route('PATCH', '/api/notify', async (c) => {
    const b = await readJson(c);
    const u = await first(c.env.DB, `SELECT notify FROM users WHERE id = ?`, c.user.id);
    const prefs = notifyPrefs(u?.notify);
    for (const k of Object.keys(NOTIFY_DEFAULTS)) {
      if (b[k] !== undefined) prefs[k] = LEVELS.includes(b[k]) ? b[k] : prefs[k];
    }
    await run(c.env.DB, `UPDATE users SET notify = ? WHERE id = ?`, JSON.stringify(prefs), c.user.id);
    return json({ prefs });
  }, { anyWs: true, sessionOnly: true });

  route('POST', '/api/push/subscribe', async (c) => {
    const b = await readJson(c);
    const endpoint = str(b.endpoint, 1000);
    if (!/^https:\/\//.test(endpoint)) throw bad('That isn’t a push subscription');
    await run(c.env.DB, `INSERT INTO push_subs (user_id, endpoint, created_at) VALUES (?, ?, ?)
      ON CONFLICT(endpoint) DO UPDATE SET user_id = excluded.user_id`, c.user.id, endpoint, now());
    return json({ ok: true });
  }, { anyWs: true, sessionOnly: true });

  route('POST', '/api/push/unsubscribe', async (c) => {
    const b = await readJson(c);
    await run(c.env.DB, `DELETE FROM push_subs WHERE user_id = ? AND endpoint = ?`, c.user.id, str(b.endpoint, 1000));
    return json({ ok: true });
  }, { anyWs: true, sessionOnly: true });

  // The iOS app registers its APNs device token here (from inside its signed-in web view).
  route('POST', '/api/push/apns', async (c) => {
    const b = await readJson(c);
    const token = String(b.token || '').trim().toLowerCase();
    if (!/^[0-9a-f]{64,200}$/.test(token)) throw bad('That isn’t an APNs device token');
    await run(c.env.DB, `INSERT INTO apns_devices (user_id, token, sandbox, created_at) VALUES (?, ?, ?, ?)
      ON CONFLICT(token) DO UPDATE SET user_id = excluded.user_id, sandbox = excluded.sandbox`, c.user.id, token, b.sandbox ? 1 : 0, now());
    return json({ ok: true, delivering: apnsConfigured(c.env) });
  }, { anyWs: true, sessionOnly: true });

  route('DELETE', '/api/push/apns', async (c) => {
    const b = await readJson(c);
    await run(c.env.DB, `DELETE FROM apns_devices WHERE user_id = ? AND token = ?`, c.user.id, String(b.token || '').trim().toLowerCase());
    return json({ ok: true });
  }, { anyWs: true, sessionOnly: true });

  route('POST', '/api/push/test', async (c) => {
    // A real inbox item, so the phone has something to show.
    const ws = c.ws;
    await run(c.env.DB,
      `INSERT INTO notifications (user_id, workspace_id, kind, actor_id, target_type, target_id, title, excerpt, created_at)
       VALUES (?, ?, 'test', NULL, 'test', NULL, 'Test notification', 'Notifications are working on this device.', ?)`,
      c.user.id, ws.id, now());
    await sendPushTo(c, c.user.id, { title: 'Test notification', body: 'Notifications are working on this device.', url: `${c.url.origin}/#/inbox` });
    return json({ ok: true });
  }, { sessionOnly: true });

  // ---------- API tokens (session only: a token can't mint tokens) ----------
  route('GET', '/api/tokens', async (c) => json({
    tokens: await all(c.env.DB, `SELECT id, name, created_at, last_used_at FROM api_tokens WHERE user_id = ? AND kind = 'personal' ORDER BY id DESC`, c.user.id),
  }), { anyWs: true, sessionOnly: true });

  // Apps connected by "sign in to Bench" (Claude and other MCP clients).
  route('GET', '/api/connections', async (c) => json({
    connections: await all(c.env.DB,
      `SELECT g.id, g.client_name, g.created_at, g.last_used_at,
          (SELECT MAX(t.last_used_at) FROM api_tokens t WHERE t.grant_id = g.id) AS active_at
         FROM oauth_grants g WHERE g.user_id = ? ORDER BY g.id DESC`, c.user.id),
  }), { anyWs: true, sessionOnly: true });

  route('DELETE', '/api/connections/:id', async (c) => {
    const g = await first(c.env.DB, `SELECT id FROM oauth_grants WHERE id = ? AND user_id = ?`, id(c.params.id), c.user.id);
    if (g) {
      await run(c.env.DB, `DELETE FROM api_tokens WHERE grant_id = ?`, g.id);
      await run(c.env.DB, `DELETE FROM oauth_grants WHERE id = ?`, g.id);
    }
    return json({ ok: true });
  }, { anyWs: true, sessionOnly: true });

  route('POST', '/api/tokens', async (c) => {
    const b = await readJson(c);
    const name = str(b.name, 60) || 'API token';
    const token = 'bench_' + randomToken(24);
    await run(c.env.DB, `INSERT INTO api_tokens (user_id, name, token_hash, created_at) VALUES (?, ?, ?, ?)`,
      c.user.id, name, await sha256hex(token), now());
    return json({ token, name });
  }, { anyWs: true, sessionOnly: true });

  route('DELETE', '/api/tokens/:id', async (c) => {
    await run(c.env.DB, `DELETE FROM api_tokens WHERE id = ? AND user_id = ? AND kind = 'personal'`, id(c.params.id), c.user.id);
    return json({ ok: true });
  }, { anyWs: true, sessionOnly: true });

  // ---------- outgoing webhooks ----------
  route('GET', '/api/webhooks', async (c) => json({
    webhooks: await all(c.env.DB, `SELECT id, number, url, secret, created_at, last_status, last_at FROM webhooks WHERE workspace_id = ? ORDER BY id`, c.ws.id),
  }));

  route('POST', '/api/webhooks', async (c) => {
    const b = await readJson(c);
    const url = str(b.url, 1000);
    if (!/^https:\/\/[^\s]+$/.test(url)) throw bad('Webhook URLs must start with https://');
    const count = await first(c.env.DB, `SELECT COUNT(*) AS n FROM webhooks WHERE workspace_id = ?`, c.ws.id);
    if (count.n >= 10) throw bad('Up to 10 webhooks per workspace');
    await run(c.env.DB, `INSERT INTO webhooks (workspace_id, url, secret, created_by, created_at) VALUES (?, ?, ?, ?, ?)`,
      c.ws.id, url, randomToken(24), c.user.id, now());
    return json({ ok: true });
  }, { sessionOnly: true });

  route('DELETE', '/api/webhooks/:id', async (c) => {
    if (c.wrongWs) await byNumber(c, 'webhooks', id(c.params.id));
    await run(c.env.DB, `DELETE FROM webhooks WHERE number = ? AND workspace_id = ?`, id(c.params.id), c.ws.id);
    return json({ ok: true });
  }, { sessionOnly: true });

  route('POST', '/api/webhooks/test', async (c) => {
    await logActivity(c, { verb: 'tested', type: 'webhook', targetId: null, title: 'Webhook test from Bench' });
    return json({ ok: true });
  }, { sessionOnly: true });

  // ---------- workspace integration settings ----------
  route('GET', '/api/integrations', async (c) => {
    const ws = await first(c.env.DB, `SELECT * FROM workspaces WHERE id = ?`, c.ws.id);
    return json({
      key: wsKey(ws),
      github: ws.github_token ? { url: `${c.url.origin}/api/hooks/github/${ws.github_token}`, secret: ws.github_secret } : null,
    });
  });

  route('PATCH', '/api/integrations', async (c) => {
    const b = await readJson(c);
    const db = c.env.DB;
    if (b.key !== undefined) {
      const key = str(b.key, 8).toUpperCase();
      if (!/^[A-Z][A-Z0-9]{1,5}$/.test(key)) throw bad('A key is 2–6 letters or digits, starting with a letter (like LTL)');
      await run(db, `UPDATE workspaces SET key = ? WHERE id = ?`, key, c.ws.id);
    }
    if (b.github === 'connect') {
      await run(db, `UPDATE workspaces SET github_token = ?, github_secret = ? WHERE id = ?`, randomToken(18), randomToken(24), c.ws.id);
    } else if (b.github === 'disconnect') {
      await run(db, `UPDATE workspaces SET github_token = NULL, github_secret = NULL WHERE id = ?`, c.ws.id);
    }
    const ws = await first(db, `SELECT * FROM workspaces WHERE id = ?`, c.ws.id);
    return json({
      key: wsKey(ws),
      github: ws.github_token ? { url: `${c.url.origin}/api/hooks/github/${ws.github_token}`, secret: ws.github_secret } : null,
    });
  }, { sessionOnly: true });

  // ---------- GitHub webhook ----------
  route('POST', '/api/hooks/github/:token', async (c) => githubHook(c), { hook: true });

  // ---------- import ----------
  route('POST', '/api/import', async (c) => {
    await rateLimit(c.env.DB, 'import:' + c.user.id, 5, 60 * 60, 'imports');
    return json(await importData(c, await readJson(c)));
  }, { sessionOnly: true });
}

// ================================================================ GitHub

const CLOSERS = /\b(close[sd]?|fix(e[sd])?|resolve[sd]?)\b[:\s]*$/i;

// Finds "LTL-12" style references. A closing word right before a reference
// ("fixes LTL-12") marks it as closing, and so does a list straight after
// one ("closes LTL-3, LTL-4 and LTL-5").
export function findRefs(text, key) {
  const out = new Map();
  const s = String(text || '');
  const re = new RegExp(`(^|[^A-Za-z0-9])${key}-(\\d{1,7})\\b`, 'gi');
  let m;
  let prevEnd = 0;
  let prevClosed = false;
  while ((m = re.exec(s))) {
    const start = m.index + m[1].length;
    let closes = CLOSERS.test(s.slice(Math.max(prevEnd, start - 40), start));
    if (!closes && prevClosed && /^[\s,&]*(and\s*)?$/i.test(s.slice(prevEnd, start))) closes = true;
    const n = Number(m[2]);
    out.set(n, { number: n, closes: closes || out.get(n)?.closes || false });
    prevEnd = start + m[0].length - m[1].length;
    prevClosed = closes;
  }
  return [...out.values()];
}

async function githubHook(c) {
  const db = c.env.DB;
  const ws = await first(db, `SELECT * FROM workspaces WHERE github_token = ?`, c.params.token);
  if (!ws) throw notFound('Unknown hook');
  const raw = await c.request.text();
  const sig = c.request.headers.get('x-hub-signature-256') || '';
  if (!sameString(sig, 'sha256=' + (await hmacHex(ws.github_secret, raw)))) throw new HttpError(401, 'Bad signature');
  const event = c.request.headers.get('x-github-event');
  if (event === 'ping') return json({ ok: true, pong: true });
  let p;
  try { p = JSON.parse(raw); } catch { throw bad('Expected JSON'); }
  c.ws = { id: ws.id, name: ws.name, site_url: ws.site_url, key: ws.key };
  c.user = null;
  const key = wsKey(ws);
  const repo = p.repository?.full_name || '';
  const results = [];

  const ticketFor = (n) => first(db, `SELECT * FROM tickets WHERE workspace_id = ? AND number = ?`, ws.id, n);
  async function upsertRef(t, ref) {
    const existing = await first(db, `SELECT id, state FROM ticket_refs WHERE ticket_id = ? AND url = ?`, t.id, ref.url);
    const ts = now();
    if (existing) {
      await run(db, `UPDATE ticket_refs SET title = ?, state = ?, updated_at = ? WHERE id = ?`, ref.title, ref.state, ts, existing.id);
      return { isNew: false, prevState: existing.state };
    }
    await run(db, `INSERT INTO ticket_refs (workspace_id, ticket_id, kind, ref, url, title, state, author, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, ws.id, t.id, ref.kind, ref.ref, ref.url, ref.title, ref.state, ref.author, ts, ts);
    return { isNew: true };
  }
  async function note(t, change) {
    await run(db, `INSERT INTO comments (parent_type, parent_id, user_id, body, changes, created_at) VALUES ('ticket', ?, NULL, '', ?, ?)`,
      t.id, JSON.stringify([change]), now());
    await run(db, `UPDATE tickets SET updated_at = ?, updated_by = NULL WHERE id = ?`, now(), t.id);
  }
  async function setStatus(t, status) {
    const fresh = await ticketFor(t.number);
    if (fresh.status === status || CLOSED.includes(fresh.status)) return;
    await applyUpdate(c, fresh, { status });
  }

  if (event === 'push') {
    const branch = String(p.ref || '').replace('refs/heads/', '');
    const onDefault = branch && branch === p.repository?.default_branch;
    for (const cm of p.commits || []) {
      const msg = String(cm.message || '');
      for (const r of findRefs(msg, key)) {
        const t = await ticketFor(r.number);
        if (!t) continue;
        const title = msg.split('\n')[0].slice(0, 200);
        const { isNew } = await upsertRef(t, { kind: 'commit', ref: String(cm.id || '').slice(0, 7), url: cm.url, title, state: branch, author: cm.author?.username || cm.author?.name || '' });
        if (isNew) {
          await note(t, { field: 'github', to: 'commit', ref: String(cm.id || '').slice(0, 7), url: cm.url, title, repo, branch });
          await logActivity(c, { verb: 'linked', type: 'ticket', targetId: t.id, title: t.title, data: { number: t.number, commit: String(cm.id || '').slice(0, 7), repo } });
        }
        if (r.closes && onDefault) await setStatus(t, 'done');
        results.push(t.number);
      }
    }
  } else if (event === 'pull_request') {
    const pr = p.pull_request || {};
    const text = `${pr.title || ''}\n${pr.body || ''}`;
    const refs = findRefs(text, key);
    // A branch named "ltl-12-header-fix" links (and closes on merge) too.
    for (const r of findRefs(String(pr.head?.ref || '').replace(/[/_]/g, ' '), key)) {
      const prev = refs.find((x) => x.number === r.number);
      if (prev) prev.closes = true; else refs.push({ ...r, closes: true });
    }
    const state = pr.merged ? 'merged' : pr.state === 'closed' ? 'closed' : pr.draft ? 'draft' : 'open';
    for (const r of refs) {
      const t = await ticketFor(r.number);
      if (!t) continue;
      const { isNew, prevState } = await upsertRef(t, { kind: 'pr', ref: String(pr.number), url: pr.html_url, title: String(pr.title || '').slice(0, 200), state, author: pr.user?.login || '' });
      if (isNew || prevState !== state) {
        await note(t, { field: 'github', to: 'pr', state, ref: `#${pr.number}`, url: pr.html_url, title: pr.title, repo });
        await logActivity(c, { verb: 'linked', type: 'ticket', targetId: t.id, title: t.title, data: { number: t.number, pr: pr.number, state, repo } });
      }
      if (state === 'open' && ['new', 'todo', 'doing'].includes(t.status)) await setStatus(t, 'review');
      if (state === 'merged' && r.closes) await setStatus(t, 'done');
      results.push(t.number);
    }
  }
  return json({ ok: true, tickets: [...new Set(results)] });
}

// ================================================================ import
//
// Accepts a Bench backup (Settings → Download backup) or a plain list of
// tickets (what the CSV importer in Settings sends). Everything lands in the
// current workspace. People are matched by email; anyone unknown becomes
// "nobody". Images aren't in backups, so they aren't imported.

async function importData(c, data) {
  const db = c.env.DB;
  const ws = c.ws;
  const t0 = now();
  const members = await all(db, `SELECT u.id, u.email, u.name FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?`, ws.id);
  const byEmail = new Map(members.map((m) => [m.email.toLowerCase(), m.id]));
  const byName = new Map(members.map((m) => [m.name.toLowerCase(), m.id]));
  const srcPeople = new Map((data.members || []).map((m) => [m.id, String(m.email || '').toLowerCase()]));
  const person = (oldId, fallback = null) => {
    if (oldId === null || oldId === undefined || oldId === '') return fallback;
    if (typeof oldId === 'string' && !/^\d+$/.test(oldId)) {
      const k = oldId.trim().toLowerCase();
      return byEmail.get(k) ?? byName.get(k) ?? members.find((m) => m.name.toLowerCase().startsWith(k))?.id ?? fallback;
    }
    return byEmail.get(srcPeople.get(Number(oldId))) ?? fallback;
  };
  const counts = { milestones: 0, specs: 0, demos: 0, tickets: 0, comments: 0, views: 0, templates: 0, links: 0 };
  const list = (k) => (Array.isArray(data[k]) ? data[k] : []);
  if (!list('tickets').length && !list('specs').length && !list('milestones').length) {
    throw bad('Nothing to import. Use a Bench backup file, or a CSV with a “title” column.');
  }
  if (list('tickets').length > 5000) throw bad('That’s more than 5,000 tickets; split the file first');

  const msMap = new Map();
  for (const m of list('milestones')) {
    const row = await first(db,
      `INSERT INTO milestones (workspace_id, title, goals, due_date, completed_at, archived_at, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      ws.id, str(m.title, 120) || 'Milestone', String(m.goals || ''), safeDate(m.due_date), m.completed_at || null, m.archived_at || null,
      person(m.created_by, c.user.id), m.created_at || t0, m.updated_at || t0);
    msMap.set(m.id, row.id);
    counts.milestones++;
  }
  const specMap = new Map();
  for (const s of list('specs')) {
    const row = await first(db,
      `INSERT INTO specs (workspace_id, title, body, status, version, archived_at, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      ws.id, str(s.title, 200) || 'Spec', noEmbeds(s.body), ['draft', 'review', 'agreed', 'shipped'].includes(s.status) ? s.status : 'draft',
      Number(s.version) || 1, s.archived_at || null, person(s.created_by, c.user.id), person(s.updated_by, c.user.id), s.created_at || t0, s.updated_at || t0);
    specMap.set(s.id, row.id);
    counts.specs++;
  }
  const versions = list('spec_versions').filter((v) => specMap.has(v.spec_id));
  for (let i = 0; i < versions.length; i += 50) {
    await db.batch(versions.slice(i, i + 50).map((v) => db.prepare(
      `INSERT INTO spec_versions (spec_id, version, title, body, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
      .bind(specMap.get(v.spec_id), Number(v.version) || 1, String(v.title || ''), noEmbeds(v.body), person(v.user_id), v.created_at || t0)));
  }
  for (const s of list('specs')) {
    if (!versions.some((v) => v.spec_id === s.id)) {
      await run(db, `INSERT INTO spec_versions (spec_id, version, title, body, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        specMap.get(s.id), Number(s.version) || 1, str(s.title, 200) || 'Spec', noEmbeds(s.body), c.user.id, t0);
    }
  }
  const demoMap = new Map();
  for (const d of list('demos')) {
    const row = await first(db,
      `INSERT INTO demos (workspace_id, title, html, spec_id, device, archived_at, created_by, updated_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      ws.id, str(d.title, 200) || 'Demo', String(d.html || ''), specMap.get(d.spec_id) ?? null,
      ['phone', 'tablet', 'desktop'].includes(d.device) ? d.device : 'desktop', d.archived_at || null,
      person(d.created_by, c.user.id), person(d.updated_by, c.user.id), d.created_at || t0, d.updated_at || t0);
    demoMap.set(d.id, row.id);
    counts.demos++;
  }

  // Keep the original numbers when the workspace has never had a ticket (no counter yet, so
  // none can be reused; the tickets_number_kept trigger moves the counter up to them).
  // Otherwise number 0 lets the tickets_number_new trigger number them.
  const empty = !(await first(db, `SELECT last FROM counters WHERE workspace_id = ? AND kind = 'tickets'`, ws.id));
  const tickets = [...list('tickets')].sort((a, b) => (Number(a.number) || 0) - (Number(b.number) || 0));
  const usedNumbers = new Set();
  let nextNum = 1;
  const tMap = new Map();
  const parents = [];
  let pos = 0;
  for (const t of tickets) {
    let number = empty && id(t.number) && !usedNumbers.has(id(t.number)) ? id(t.number) : 0;
    if (empty && !number) { while (usedNumbers.has(nextNum)) nextNum++; number = nextNum++; }
    usedNumbers.add(number);
    if (number >= nextNum) nextNum = number + 1;
    const status = STATUSES.includes(t.status) ? t.status : 'new';
    const assignee = t.assignee !== undefined ? person(String(t.assignee)) : person(t.assignee_id);
    const row = await first(db,
      `INSERT INTO tickets (workspace_id, number, title, body, kind, status, priority, assignee_id, milestone_id, spec_id, tags, due_date, page_url,
         position, repeat, created_by, updated_by, created_at, updated_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      ws.id, number, str(t.title, 200) || 'Untitled', noEmbeds(t.body ?? t.description).slice(0, 50000),
      KINDS.includes(t.kind) ? t.kind : 'task', status, PRIORITIES.includes(t.priority) ? t.priority : 'normal',
      assignee, msMap.get(t.milestone_id) ?? null, specMap.get(t.spec_id) ?? null, normalizeTags(t.tags), safeDate(t.due_date),
      str(t.page_url, 1000), Number.isFinite(Number(t.position)) ? Number(t.position) : pos++, '',
      person(t.created_by, c.user.id), person(t.updated_by, c.user.id), t.created_at || t0, t.updated_at || t0,
      CLOSED.includes(status) ? t.closed_at || t.updated_at || t0 : null);
    tMap.set(t.id ?? `n${t.number}`, row.id);
    if (t.parent_id) parents.push([row.id, t.parent_id]);
    counts.tickets++;
  }
  for (const [newId, oldParent] of parents) {
    if (tMap.has(oldParent)) await run(db, `UPDATE tickets SET parent_id = ? WHERE id = ?`, tMap.get(oldParent), newId);
  }
  const parentMap = { ticket: tMap, spec: specMap, demo: demoMap };
  const comments = list('comments').filter((cm) => parentMap[cm.parent_type]?.has(cm.parent_id));
  for (let i = 0; i < comments.length; i += 50) {
    await db.batch(comments.slice(i, i + 50).map((cm) => db.prepare(
      `INSERT INTO comments (parent_type, parent_id, user_id, body, changes, created_at, edited_at) VALUES (?, ?, ?, ?, ?, ?, ?)`)
      .bind(cm.parent_type, parentMap[cm.parent_type].get(cm.parent_id), person(cm.user_id), noEmbeds(cm.body),
        cm.changes || null, cm.created_at || t0, cm.edited_at || null)));
    counts.comments += Math.min(50, comments.length - i);
  }
  for (const l of list('links')) {
    if (tMap.has(l.from_id) && tMap.has(l.to_id) && ['blocks', 'relates', 'duplicates'].includes(l.kind)) {
      await run(db, `INSERT OR IGNORE INTO ticket_links (workspace_id, from_id, to_id, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
        ws.id, tMap.get(l.from_id), tMap.get(l.to_id), l.kind, c.user.id, l.created_at || t0);
      counts.links++;
    }
  }
  const haveViews = new Set((await all(db, `SELECT query FROM views WHERE workspace_id = ?`, ws.id)).map((v) => v.query));
  const renumber = async (query, key, table, items, map) => {
    let out = query;
    for (const m of [...query.matchAll(new RegExp(`((?:^|\\s)-?(?:${key}):"?)(\\d+)`, 'gi'))]) {
      const src = items.find((x) => Number(x.number ?? x.id) === Number(m[2]));
      const hit = src && map.has(src.id) && await first(db, `SELECT number FROM ${table} WHERE id = ?`, map.get(src.id));
      if (hit) out = out.replace(m[0], () => m[1] + hit.number);
    }
    return out;
  };
  for (const v of list('views')) {
    if (!v.query) continue;
    v.query = await renumber(String(v.query), 'spec', 'specs', list('specs'), specMap);
    v.query = await renumber(v.query, 'milestone|ms', 'milestones', list('milestones'), msMap);
    if (haveViews.has(v.query)) continue;
    await run(db, `INSERT INTO views (workspace_id, name, query, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      ws.id, str(v.name, 60) || 'View', str(v.query, 500), Number(v.position) || 99, c.user.id, t0);
    counts.views++;
  }
  const haveTemplates = new Set((await all(db, `SELECT name FROM templates WHERE workspace_id = ?`, ws.id)).map((v) => v.name));
  for (const tp of list('templates')) {
    if (!tp.name || haveTemplates.has(tp.name)) continue;
    await run(db, `INSERT INTO templates (workspace_id, name, kind, title, body, tags, priority, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      ws.id, str(tp.name, 60), KINDS.includes(tp.kind) ? tp.kind : 'task', str(tp.title, 200), String(tp.body || ''),
      normalizeTags(tp.tags), PRIORITIES.includes(tp.priority) ? tp.priority : 'normal', Number(tp.position) || 99, c.user.id, t0);
    counts.templates++;
  }
  // Nothing imported should show as unread for the importer.
  await run(db, `INSERT OR REPLACE INTO ticket_reads (user_id, ticket_id, read_at) SELECT ?, id, ? FROM tickets WHERE workspace_id = ?`, c.user.id, now(), ws.id);
  await logActivity(c, { verb: 'imported', type: 'workspace', targetId: ws.id, title: ws.name, data: counts });
  return { ok: true, counts };
}

function noEmbeds(v) {
  return String(v ?? '').replace(/(\/api\/files\/)\d+/g, '$10');
}

function safeDate(v) {
  try { return dateOrNull(v); } catch { return null; }
}

