// Sign-in, first-run setup, workspaces, invites, members.
// People belong to workspaces. An invite link adds someone to one workspace
// only, so a partner invited to Lug to Lug never sees your personal ones.

import {
  bumpThrottle, checkPassword, checkThrottle, clearThrottle, createSession, destroySession, hashPassword, verifyPassword,
} from '../auth.js';
import { createWorkspace, getMembers, logActivity, useMemberships, wsKey } from '../db.js';
import {
  HttpError, all, bad, first, forbidden, id, json, notFound, now, randomToken, readJson, run, sha256hex, str,
} from '../util.js';

const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const USER_COLS = 'id, name, email, color, last_read_activity';

function cleanSite(v) {
  const s = str(v, 200).replace(/\/+$/, '');
  if (s && !/^https?:\/\//.test(s)) throw bad('The site URL should start with https://');
  return s;
}

export async function sessionPayload(c) {
  const ws = c.ws;
  return {
    user: { ...c.user, role: ws?.role || 'member' },
    workspace: ws ? { id: ws.id, name: ws.name, site_url: ws.site_url, role: ws.role, key: wsKey(ws) } : null,
    workspaces: c.memberships.map((w) => ({ id: w.id, name: w.name, role: w.role })),
    members: ws ? await getMembers(c.env.DB, ws.id) : [],
    // Kept for older parts of the front end.
    settings: { workspace_name: ws?.name || '', site_url: ws?.site_url || '' },
    capture_enabled: Boolean(c.env.CF_ACCOUNT_ID && c.env.CF_API_TOKEN),
    via_token: Boolean(c.viaToken),
    files_enabled: Boolean(c.env.FILES),
  };
}

async function signedIn(c, userId, preferWs) {
  c.user = await first(c.env.DB, `SELECT ${USER_COLS} FROM users WHERE id = ?`, userId);
  await useMemberships(c, preferWs);
  const cookie = await createSession(c, userId);
  return json(await sessionPayload(c), 200, { 'set-cookie': cookie });
}

export default function (route) {
  route('GET', '/api/session', async (c) => {
    if (!c.user) {
      const n = await first(c.env.DB, `SELECT COUNT(*) AS n FROM users`);
      return json({ user: null, needs_setup: n.n === 0 });
    }
    return json(await sessionPayload(c));
  }, { public: true });

  // First run: the very first person to open the app creates the owner account.
  route('POST', '/api/setup', async (c) => {
    const db = c.env.DB;
    const n = await first(db, `SELECT COUNT(*) AS n FROM users`);
    if (n.n > 0) throw forbidden('This workspace is already set up. Sign in instead.');
    const b = await readJson(c);
    const name = str(b.name, 80);
    const email = str(b.email, 200).toLowerCase();
    if (!name) throw bad('Enter your name');
    if (!emailOk(email)) throw bad('Enter a valid email');
    checkPassword(b.password);
    const row = await first(db,
      `INSERT INTO users (name, email, pass_hash, role, color, created_at) VALUES (?, ?, ?, 'owner', 0, ?) RETURNING id`,
      name, email, await hashPassword(b.password), now());
    const wsId = await createWorkspace(db, row.id, str(b.workspace_name, 80) || 'Lug to Lug',
      cleanSite(b.site_url ?? 'https://microbrands.store'));
    const res = await signedIn(c, row.id, wsId);
    await logActivity(c, { verb: 'joined', type: 'member', targetId: row.id, title: name });
    return res;
  }, { public: true });

  route('POST', '/api/login', async (c) => {
    const db = c.env.DB;
    const key = 'login:' + (c.request.headers.get('cf-connecting-ip') || 'local');
    await checkThrottle(db, key);
    const b = await readJson(c);
    const email = str(b.email, 200).toLowerCase();
    const u = await first(db, `SELECT * FROM users WHERE email = ? AND disabled = 0`, email);
    const ok = u && (await verifyPassword(String(b.password ?? ''), u.pass_hash));
    if (!ok) {
      await bumpThrottle(db, key);
      throw new HttpError(401, 'That email and password don’t match.');
    }
    await clearThrottle(db, key);
    return signedIn(c, u.id, c.request.headers.get('x-bench-workspace'));
  }, { public: true });

  route('POST', '/api/logout', async (c) => {
    const cookie = await destroySession(c);
    return json({ ok: true }, 200, { 'set-cookie': cookie });
  }, { public: true });

  route('PATCH', '/api/me', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    const u = await first(db, `SELECT * FROM users WHERE id = ?`, c.user.id);
    if (b.name !== undefined) {
      const name = str(b.name, 80);
      if (!name) throw bad('Name can’t be empty');
      await run(db, `UPDATE users SET name = ? WHERE id = ?`, name, u.id);
    }
    if (b.email !== undefined) {
      const email = str(b.email, 200).toLowerCase();
      if (!emailOk(email)) throw bad('Enter a valid email');
      const taken = await first(db, `SELECT id FROM users WHERE email = ? AND id != ?`, email, u.id);
      if (taken) throw bad('Someone else uses that email');
      await run(db, `UPDATE users SET email = ? WHERE id = ?`, email, u.id);
    }
    if (b.new_password !== undefined) {
      if (!(await verifyPassword(String(b.current_password ?? ''), u.pass_hash))) throw bad('Your current password is wrong');
      checkPassword(b.new_password);
      await run(db, `UPDATE users SET pass_hash = ? WHERE id = ?`, await hashPassword(b.new_password), u.id);
      await run(db, `DELETE FROM sessions WHERE user_id = ? AND token_hash != ?`, u.id, c.sessionHash);
    }
    c.user = await first(db, `SELECT ${USER_COLS} FROM users WHERE id = ?`, u.id);
    return json(await sessionPayload(c));
  }, { anyWs: true });

  // ---- Workspaces ----

  route('POST', '/api/workspaces', async (c) => {
    const b = await readJson(c);
    const name = str(b.name, 80);
    if (!name) throw bad('Give the workspace a name');
    const wsId = await createWorkspace(c.env.DB, c.user.id, name, cleanSite(b.site_url));
    await useMemberships(c, wsId);
    return json(await sessionPayload(c));
  }, { anyWs: true });

  route('PATCH', '/api/settings', async (c) => {
    const b = await readJson(c);
    const name = b.workspace_name !== undefined ? str(b.workspace_name, 80) : c.ws.name;
    if (!name) throw bad('Name can’t be empty');
    const site = b.site_url !== undefined ? cleanSite(b.site_url) : c.ws.site_url;
    await run(c.env.DB, `UPDATE workspaces SET name = ?, site_url = ? WHERE id = ?`, name, site, c.ws.id);
    await useMemberships(c, c.ws.id);
    return json(await sessionPayload(c));
  });

  // ---- Invites & password resets (one-time links) ----

  async function makeLink(c, kind, userId, days) {
    const token = randomToken(24);
    const expires = new Date(Date.now() + days * 864e5).toISOString();
    await run(c.env.DB,
      `INSERT INTO invites (workspace_id, token_hash, kind, user_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
      c.ws.id, await sha256hex(token), kind, userId, c.user.id, now(), expires);
    return { url: `${c.url.origin}/#/invite/${token}`, expires_at: expires };
  }

  route('POST', '/api/invites', async (c) => json(await makeLink(c, 'invite', null, 7)));

  route('GET', '/api/invites', async (c) => json({
    invites: await all(c.env.DB,
      `SELECT id, kind, user_id, created_by, created_at, expires_at FROM invites
        WHERE workspace_id = ? AND used_at IS NULL AND expires_at > ? ORDER BY id DESC`, c.ws.id, now()),
  }));

  route('DELETE', '/api/invites/:id', async (c) => {
    await run(c.env.DB, `DELETE FROM invites WHERE id = ? AND workspace_id = ?`, id(c.params.id), c.ws.id);
    return json({ ok: true });
  });

  async function memberOfWs(c, userId) {
    const m = await first(c.env.DB,
      `SELECT u.id FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ? AND u.disabled = 0`,
      c.ws.id, userId);
    if (!m) throw notFound('No such member in this workspace');
    return m;
  }

  // A password opens every workspace the account is in, so you may only make
  // a reset link for someone whose workspaces are all ones you're in too.
  // Otherwise resetting their password would let you into their other spaces.
  route('POST', '/api/members/:id/reset', async (c) => {
    const m = await memberOfWs(c, id(c.params.id));
    const outside = await first(c.env.DB,
      `SELECT COUNT(*) AS n FROM workspace_members WHERE user_id = ?
         AND workspace_id NOT IN (SELECT workspace_id FROM workspace_members WHERE user_id = ?)`, m.id, c.user.id);
    if (outside.n) {
      throw forbidden('They’re also in workspaces you’re not in, so you can’t reset their password. They can use “npm run reset-link” (see README).');
    }
    return json(await makeLink(c, 'reset', m.id, 2));
  });

  // Removes someone from this workspace only. If it was their last one,
  // their account is switched off too.
  route('DELETE', '/api/members/:id', async (c) => {
    const db = c.env.DB;
    if (c.ws.role !== 'owner') throw forbidden('Only the workspace owner can remove people');
    const target = id(c.params.id);
    if (target === c.user.id) throw bad('You can’t remove yourself');
    await memberOfWs(c, target);
    await run(db, `DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, c.ws.id, target);
    const left = await first(db, `SELECT COUNT(*) AS n FROM workspace_members WHERE user_id = ?`, target);
    if (!left.n) {
      await db.batch([
        db.prepare(`UPDATE users SET disabled = 1 WHERE id = ?`).bind(target),
        db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(target),
      ]);
    }
    return json(await sessionPayload(c));
  });

  async function findInvite(c) {
    const inv = await first(c.env.DB, `SELECT * FROM invites WHERE token_hash = ?`, await sha256hex(c.params.token));
    if (!inv || inv.used_at || inv.expires_at < now()) throw notFound('This link has expired or was already used. Ask for a new one.');
    return inv;
  }

  route('GET', '/api/invite/:token', async (c) => {
    const inv = await findInvite(c);
    const ws = await first(c.env.DB, `SELECT name FROM workspaces WHERE id = ?`, inv.workspace_id);
    const u = inv.user_id ? await first(c.env.DB, `SELECT name, email FROM users WHERE id = ?`, inv.user_id) : null;
    return json({ kind: inv.kind, workspace_name: ws?.name || 'Bench', name: u?.name, email: u?.email });
  }, { public: true });

  route('POST', '/api/invite/:token', async (c) => {
    const db = c.env.DB;
    const inv = await findInvite(c);
    const b = await readJson(c);
    let userId = inv.user_id;
    if (inv.kind === 'invite') {
      const email = str(b.email, 200).toLowerCase();
      if (!emailOk(email)) throw bad('Enter a valid email');
      const existing = await first(db, `SELECT * FROM users WHERE email = ?`, email);
      if (existing) {
        // Already has an account (in another workspace): their password joins them up.
        if (!(await verifyPassword(String(b.password ?? ''), existing.pass_hash))) {
          throw bad('You already have an account with that email. Use your existing password to join.');
        }
        userId = existing.id;
        await run(db, `UPDATE users SET disabled = 0 WHERE id = ?`, userId);
      } else {
        const name = str(b.name, 80);
        if (!name) throw bad('Enter your name');
        checkPassword(b.password);
        const count = await first(db, `SELECT COUNT(*) AS n FROM users`);
        const row = await first(db,
          `INSERT INTO users (name, email, pass_hash, role, color, created_at) VALUES (?, ?, ?, 'member', ?, ?) RETURNING id`,
          name, email, await hashPassword(b.password), count.n % 6, now());
        userId = row.id;
      }
      const last = await first(db, `SELECT COALESCE(MAX(id), 0) AS m FROM activity WHERE workspace_id = ?`, inv.workspace_id);
      await run(db,
        `INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, last_read_activity, created_at) VALUES (?, ?, 'member', ?, ?)`,
        inv.workspace_id, userId, last.m, now());
      // Start with a clean slate: nothing old shows as unread.
      await run(db, `INSERT OR IGNORE INTO ticket_reads (user_id, ticket_id, read_at) SELECT ?, id, ? FROM tickets WHERE workspace_id = ?`,
        userId, now(), inv.workspace_id);
    } else {
      checkPassword(b.password);
      await run(db, `UPDATE users SET pass_hash = ? WHERE id = ?`, await hashPassword(b.password), userId);
      await run(db, `DELETE FROM sessions WHERE user_id = ?`, userId);
    }
    await run(db, `UPDATE invites SET used_at = ? WHERE id = ?`, now(), inv.id);
    const res = await signedIn(c, userId, inv.workspace_id);
    if (inv.kind === 'invite') await logActivity(c, { verb: 'joined', type: 'member', targetId: userId, title: c.user.name });
    return res;
  }, { public: true });
}
