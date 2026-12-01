// Sign-in, first-run setup, invites, members, settings.

import {
  bumpThrottle, checkPassword, checkThrottle, clearThrottle, createSession, destroySession, hashPassword, verifyPassword,
} from '../auth.js';
import { getMembers, getSettings, logActivity, seedWorkspace } from '../db.js';
import {
  HttpError, all, bad, first, forbidden, id, json, notFound, now, randomToken, readJson, run, sha256hex, str,
} from '../util.js';

const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);

export async function sessionPayload(c, user = c.user) {
  const db = c.env.DB;
  const [members, settings] = await Promise.all([getMembers(db), getSettings(db)]);
  return {
    user,
    members,
    settings,
    capture_enabled: Boolean(c.env.CF_ACCOUNT_ID && c.env.CF_API_TOKEN),
    files_enabled: Boolean(c.env.FILES),
  };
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
    await seedWorkspace(db, row.id, {
      workspace_name: str(b.workspace_name, 80) || 'Lug to Lug',
      site_url: (str(b.site_url, 200) || 'https://microbrands.store').replace(/\/+$/, ''),
    });
    const user = await first(db, `SELECT id, name, email, role, color, last_read_activity FROM users WHERE id = ?`, row.id);
    c.user = user;
    await logActivity(c, { verb: 'joined', type: 'member', targetId: user.id, title: user.name });
    const cookie = await createSession(c, user.id);
    return json(await sessionPayload(c, user), 200, { 'set-cookie': cookie });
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
    const cookie = await createSession(c, u.id);
    const user = { id: u.id, name: u.name, email: u.email, role: u.role, color: u.color, last_read_activity: u.last_read_activity };
    return json(await sessionPayload(c, user), 200, { 'set-cookie': cookie });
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
    const user = await first(db, `SELECT id, name, email, role, color, last_read_activity FROM users WHERE id = ?`, u.id);
    return json(await sessionPayload(c, user));
  });

  route('PATCH', '/api/settings', async (c) => {
    const b = await readJson(c);
    const batch = [];
    if (b.workspace_name !== undefined) {
      const v = str(b.workspace_name, 80);
      if (!v) throw bad('Name can’t be empty');
      batch.push(c.env.DB.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('workspace_name', ?)`).bind(v));
    }
    if (b.site_url !== undefined) {
      const v = str(b.site_url, 200).replace(/\/+$/, '');
      if (v && !/^https?:\/\//.test(v)) throw bad('The site URL should start with https://');
      batch.push(c.env.DB.prepare(`INSERT OR REPLACE INTO settings (key, value) VALUES ('site_url', ?)`).bind(v));
    }
    if (batch.length) await c.env.DB.batch(batch);
    return json(await sessionPayload(c));
  });

  // ---- Invites & password resets (one-time links) ----

  async function makeLink(c, kind, userId, days) {
    const token = randomToken(24);
    const expires = new Date(Date.now() + days * 864e5).toISOString();
    await run(c.env.DB,
      `INSERT INTO invites (token_hash, kind, user_id, created_by, created_at, expires_at) VALUES (?, ?, ?, ?, ?, ?)`,
      await sha256hex(token), kind, userId, c.user.id, now(), expires);
    return { url: `${c.url.origin}/#/invite/${token}`, expires_at: expires };
  }

  route('POST', '/api/invites', async (c) => json(await makeLink(c, 'invite', null, 7)));

  route('GET', '/api/invites', async (c) => json({
    invites: await all(c.env.DB,
      `SELECT i.id, i.kind, i.user_id, i.created_by, i.created_at, i.expires_at FROM invites i
        WHERE i.used_at IS NULL AND i.expires_at > ? ORDER BY i.id DESC`, now()),
  }));

  route('DELETE', '/api/invites/:id', async (c) => {
    await run(c.env.DB, `DELETE FROM invites WHERE id = ?`, id(c.params.id));
    return json({ ok: true });
  });

  route('POST', '/api/members/:id/reset', async (c) => {
    const u = await first(c.env.DB, `SELECT id FROM users WHERE id = ? AND disabled = 0`, id(c.params.id));
    if (!u) throw notFound('No such member');
    return json(await makeLink(c, 'reset', u.id, 2));
  });

  route('DELETE', '/api/members/:id', async (c) => {
    if (c.user.role !== 'owner') throw forbidden('Only the owner can remove members');
    const target = id(c.params.id);
    if (target === c.user.id) throw bad('You can’t remove yourself');
    await c.env.DB.batch([
      c.env.DB.prepare(`UPDATE users SET disabled = 1 WHERE id = ?`).bind(target),
      c.env.DB.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(target),
    ]);
    return json(await sessionPayload(c));
  });

  async function findInvite(c) {
    const inv = await first(c.env.DB, `SELECT * FROM invites WHERE token_hash = ?`, await sha256hex(c.params.token));
    if (!inv || inv.used_at || inv.expires_at < now()) throw notFound('This link has expired or was already used. Ask for a new one.');
    return inv;
  }

  route('GET', '/api/invite/:token', async (c) => {
    const inv = await findInvite(c);
    const settings = await getSettings(c.env.DB);
    const u = inv.user_id ? await first(c.env.DB, `SELECT name, email FROM users WHERE id = ?`, inv.user_id) : null;
    return json({ kind: inv.kind, workspace_name: settings.workspace_name, name: u?.name, email: u?.email });
  }, { public: true });

  route('POST', '/api/invite/:token', async (c) => {
    const db = c.env.DB;
    const inv = await findInvite(c);
    const b = await readJson(c);
    checkPassword(b.password);
    let userId = inv.user_id;
    if (inv.kind === 'invite') {
      const name = str(b.name, 80);
      const email = str(b.email, 200).toLowerCase();
      if (!name) throw bad('Enter your name');
      if (!emailOk(email)) throw bad('Enter a valid email');
      if (await first(db, `SELECT id FROM users WHERE email = ?`, email)) throw bad('An account with that email already exists');
      const count = await first(db, `SELECT COUNT(*) AS n FROM users`);
      const last = await first(db, `SELECT COALESCE(MAX(id), 0) AS m FROM activity`);
      const row = await first(db,
        `INSERT INTO users (name, email, pass_hash, role, color, last_read_activity, created_at) VALUES (?, ?, ?, 'member', ?, ?, ?) RETURNING id`,
        name, email, await hashPassword(b.password), count.n % 6, last.m, now());
      userId = row.id;
      // Start the new member with a clean slate: nothing old shows as unread.
      await run(db, `INSERT OR IGNORE INTO ticket_reads (user_id, ticket_id, read_at) SELECT ?, id, ? FROM tickets`, userId, now());
    } else {
      await run(db, `UPDATE users SET pass_hash = ? WHERE id = ?`, await hashPassword(b.password), userId);
      await run(db, `DELETE FROM sessions WHERE user_id = ?`, userId);
    }
    await run(db, `UPDATE invites SET used_at = ? WHERE id = ?`, now(), inv.id);
    const user = await first(db, `SELECT id, name, email, role, color, last_read_activity FROM users WHERE id = ?`, userId);
    c.user = user;
    if (inv.kind === 'invite') await logActivity(c, { verb: 'joined', type: 'member', targetId: user.id, title: user.name });
    const cookie = await createSession(c, user.id);
    return json(await sessionPayload(c, user), 200, { 'set-cookie': cookie });
  }, { public: true });
}
