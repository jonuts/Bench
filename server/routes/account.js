// Sign-in, first-run setup, workspaces, invites, members.
// People belong to workspaces. An invite link adds someone to one workspace
// only, so a partner invited to Lug to Lug never sees your personal ones.

import {
  bumpThrottle, clientIp, rateLimit, checkPassword, checkThrottle, clearThrottle, createSession, destroySession, hashPassword, verifyPassword,
} from '../auth.js';
import { isAdmin } from '../errors.js';
import { AGENT_EMAIL, addAgent, createWorkspace, getMembers, logActivity, useMemberships, wsKey } from '../db.js';
import { appleName, keepAppleToken, revokeAppleTokens, verifyApple } from '../apple.js';
import { emailConfigured, sendInviteEmail } from '../notify.js';
import { authMethods, checkCode, clearGoogleCookie, googleFinish, googleIntent, googleStart, safeNext, sendCode } from '../login.js';
import {
  HttpError, all, b64url, bad, feedbackWorkspaceId, first, forbidden, id, json, notFound, now, randomToken, readJson, run, sha256hex, stmt, str,
} from '../util.js';

const emailOk = (e) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(e);
const passwordsOn = (c) => authMethods(c.env, c.url).password;
function noPasswords(c) {
  if (!passwordsOn(c)) throw bad('Bench doesn’t use passwords any more. Sign in with an email code or Google.');
}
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
    auth: authMethods(c.env, c.url),
    via_token: Boolean(c.viaToken),
    files_enabled: Boolean(c.env.FILES),
    is_admin: isAdmin(c.env, c.user),
    feedback_enabled: feedbackWorkspaceId(c.env) > 0,
  };
}

// The first account: owner of a new workspace.
async function createOwner(c, { name, email, workspace_name, site_url }, passHash = '') {
  const db = c.env.DB;
  const n = await first(db, `SELECT COUNT(*) AS n FROM users WHERE kind = 'person'`);
  if (n.n > 0) throw forbidden('This Bench is already set up. Sign in instead.');
  if (!name) throw bad('Enter your name');
  const row = await first(db,
    `INSERT INTO users (name, email, pass_hash, role, color, created_at) VALUES (?, ?, ?, 'owner', 0, ?) RETURNING id`,
    name, email, passHash, now());
  const wsId = await createWorkspace(db, row.id, str(workspace_name, 80) || 'Lug to Lug', cleanSite(site_url ?? 'https://microbrands.store'));
  return { userId: row.id, wsId };
}

// Someone accepting an invite: an existing account joins, a new one is made.
async function acceptInvite(c, inv, { email, name }, passHash = '') {
  const db = c.env.DB;
  if (email === AGENT_EMAIL) throw bad('That email can’t be used');
  let user = await first(db, `SELECT * FROM users WHERE email = ?`, email);
  if (user) {
    await run(db, `UPDATE users SET disabled = 0 WHERE id = ?`, user.id);
  } else {
    if (!name) throw bad('Enter your name');
    const count = await first(db, `SELECT COUNT(*) AS n FROM users WHERE kind = 'person'`);
    user = await first(db,
      `INSERT INTO users (name, email, pass_hash, role, color, created_at) VALUES (?, ?, ?, 'member', ?, ?) RETURNING *`,
      name, email, passHash, count.n % 6, now());
  }
  const last = await first(db, `SELECT COALESCE(MAX(id), 0) AS m FROM activity WHERE workspace_id = ?`, inv.workspace_id);
  await run(db,
    `INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, last_read_activity, created_at) VALUES (?, ?, 'member', ?, ?)`,
    inv.workspace_id, user.id, last.m, now());
  // Start with a clean slate: nothing old shows as unread.
  await run(db, `INSERT OR IGNORE INTO ticket_reads (user_id, ticket_id, read_at) SELECT ?, id, ? FROM tickets WHERE workspace_id = ?`,
    user.id, now(), inv.workspace_id);
  await run(db, `UPDATE invites SET used_at = ? WHERE id = ?`, now(), inv.id);
  return user.id;
}

// Self-serve sign-up: a new workspace owned by this person. If the email
// already has an account, it just gets the new workspace.
async function signUp(c, { name, email, workspace_name, site_url }) {
  const db = c.env.DB;
  if (email === AGENT_EMAIL) throw bad('That email can’t be used');
  if (!authMethods(c.env, c.url).signup) throw forbidden('Sign-ups are closed. Ask someone for an invite link.');
  let user = await first(db, `SELECT * FROM users WHERE email = ?`, email);
  if (user && user.disabled) await run(db, `UPDATE users SET disabled = 0 WHERE id = ?`, user.id);
  if (!user) {
    if (!name) throw bad('Enter your name');
    const count = await first(db, `SELECT COUNT(*) AS n FROM users WHERE kind = 'person'`);
    user = await first(db,
      `INSERT INTO users (name, email, pass_hash, role, color, created_at) VALUES (?, ?, '', ?, ?, ?) RETURNING *`,
      name, email, count.n ? 'member' : 'owner', count.n % 6, now());
  }
  const wsName = str(workspace_name, 80);
  if (!wsName) throw bad('Name your workspace');
  const wsId = await createWorkspace(db, user.id, wsName, cleanSite(site_url || ''));
  return { userId: user.id, wsId };
}

// Everything a workspace has, as statements for one db.batch (used by workspace and account deletion).
// Run removeStoredFiles with fileIds after the batch.
async function workspaceDeletion(db, ws) {
  const fileIds = (await all(db, `SELECT id FROM files WHERE workspace_id = ?`, ws)).map((f) => f.id);
  const inWs = (table) => `(SELECT id FROM ${table} WHERE workspace_id = ${Number(ws)})`;
  const statements = [
    ...['ticket', 'spec', 'demo'].map((t) => stmt(db, `DELETE FROM comments WHERE parent_type = '${t}' AND parent_id IN ${inWs(t + 's')}`)),
    stmt(db, `DELETE FROM ticket_reads WHERE ticket_id IN ${inWs('tickets')}`),
    stmt(db, `DELETE FROM signoffs WHERE spec_id IN ${inWs('specs')}`),
    stmt(db, `DELETE FROM spec_versions WHERE spec_id IN ${inWs('specs')}`),
    ...['ticket_links', 'ticket_refs', 'notifications', 'files', 'tickets', 'specs', 'demos', 'milestones', 'views', 'templates',
      'webhooks', 'invites', 'activity', 'counters', 'workspace_members']
      .map((t) => stmt(db, `DELETE FROM ${t} WHERE workspace_id = ?`, ws)),
    stmt(db, `DELETE FROM meta WHERE key = ?`, `rev:${ws}`),
    stmt(db, `DELETE FROM workspaces WHERE id = ?`, ws),
  ];
  return { statements, fileIds };
}

// Objects in R2 go after the rows: a leftover object is harmless, a row pointing at a missing one isn't.
async function removeStoredFiles(c, fileIds) {
  if (!c.env.FILES) return;
  const keys = fileIds.flatMap((f) => [`f/${f}/orig`, `f/${f}/thumb`, `f/${f}/render`]);
  for (let i = 0; i < keys.length; i += 900) await c.env.FILES.delete(keys.slice(i, i + 900)).catch((e) => console.error('r2 delete', e));
}

async function liveInvite(db, token) {
  const inv = await first(db, `SELECT * FROM invites WHERE token_hash = ?`, await sha256hex(String(token || '')));
  if (!inv || inv.used_at || inv.expires_at < now()) throw notFound('This link has expired or was already used. Ask for a new one.');
  return inv;
}

// Back to the iOS app's sign-in sheet, which is waiting for a benchpm:// link.
function toApp(c, params) {
  const location = 'benchpm://auth?' + new URLSearchParams(params);
  return new Response(null, { status: 302, headers: { location, 'cache-control': 'no-store', 'set-cookie': clearGoogleCookie(c) } });
}

// Google or Apple has told us who this is: do what they came for (sign in, sign
// up, set up the first account, or accept an invite). Sets intent.next where the
// flow has its own landing page. `noAccount` is what to say when someone signs in
// who has no account (the error is marked no_account so the page can offer sign-up).
async function enter(c, intent, { email, name, noAccount }) {
  const db = c.env.DB;
  let userId;
  let wsId = null;
  if (intent.kind === 'signup') {
    ({ userId, wsId } = await signUp(c, { name, email, workspace_name: intent.workspace_name, site_url: intent.site_url }));
    intent.next = `/#/me?welcome=1&ws=${wsId}`;
  } else if (intent.kind === 'setup') {
    ({ userId, wsId } = await createOwner(c, { name, email, workspace_name: intent.workspace_name, site_url: intent.site_url }));
  } else if (intent.kind === 'invite') {
    const inv = await liveInvite(db, intent.token);
    userId = await acceptInvite(c, inv, { email, name });
    wsId = inv.workspace_id;
    intent.next = `/#/me?ws=${wsId}`;
  } else {
    const u = await first(db, `SELECT id FROM users WHERE email = ? AND disabled = 0 AND kind = 'person'`, email);
    if (!u) {
      throw new HttpError(400, noAccount || `There’s no Bench account for ${email}. Ask for an invite link, or sign in with the email you were invited with.`, { code: 'no_account' });
    }
    userId = u.id;
  }
  if (wsId) {
    c.user = await first(db, `SELECT ${USER_COLS} FROM users WHERE id = ?`, userId);
    await useMemberships(c, wsId);
    await logActivity(c, { verb: 'joined', type: 'member', targetId: userId, title: c.user.name });
  }
  return { userId, wsId };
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
      const n = await first(c.env.DB, `SELECT COUNT(*) AS n FROM users WHERE kind = 'person'`);
      return json({ user: null, needs_setup: n.n === 0, auth: authMethods(c.env, c.url) });
    }
    return json(await sessionPayload(c));
  }, { public: true });

  // First run: the very first person to open the app creates the owner account.
  route('POST', '/api/setup', async (c) => {
    const db = c.env.DB;
    const n = await first(db, `SELECT COUNT(*) AS n FROM users WHERE kind = 'person'`);
    if (n.n > 0) throw forbidden('This workspace is already set up. Sign in instead.');
    const b = await readJson(c);
    const name = str(b.name, 80);
    let email = str(b.email, 200).toLowerCase();
    if (!name) throw bad('Enter your name');
    if (!emailOk(email)) throw bad('Enter a valid email');
    let passHash = '';
    if (passwordsOn(c)) {
      checkPassword(b.password);
      passHash = await hashPassword(b.password);
    } else {
      email = await checkCode(c, email, b.code, 'setup');
    }
    const { userId, wsId } = await createOwner(c, { name, email, workspace_name: b.workspace_name, site_url: b.site_url }, passHash);
    const res = await signedIn(c, userId, wsId);
    await logActivity(c, { verb: 'joined', type: 'member', targetId: userId, title: name });
    return res;
  }, { public: true });

  route('POST', '/api/setup/code', async (c) => {
    const n = await first(c.env.DB, `SELECT COUNT(*) AS n FROM users WHERE kind = 'person'`);
    if (n.n > 0) throw forbidden('This Bench is already set up. Sign in instead.');
    return json(await sendCode(c, (await readJson(c)).email, 'setup'));
  }, { public: true });

  // ---- Sign up (anyone, when enabled) ----
  route('POST', '/api/signup/code', async (c) => {
    if (!authMethods(c.env, c.url).signup) throw forbidden('Sign-ups are closed. Ask someone for an invite link.');
    return json(await sendCode(c, (await readJson(c)).email, 'signup'));
  }, { public: true });

  route('POST', '/api/signup', async (c) => {
    const b = await readJson(c);
    // Check what we can before the code is used up, so a typo doesn't cost a fresh code.
    if (!str(b.workspace_name, 80)) throw bad('Name your workspace');
    const email = await checkCode(c, b.email, b.code, 'signup');
    const { userId, wsId } = await signUp(c, { name: str(b.name, 80), email, workspace_name: b.workspace_name, site_url: b.site_url });
    const res = await signedIn(c, userId, wsId);
    await logActivity(c, { verb: 'joined', type: 'member', targetId: userId, title: c.user.name });
    return res;
  }, { public: true });

  // ---- Email codes ----
  route('POST', '/api/login/code', async (c) => json(await sendCode(c, (await readJson(c)).email, 'login')), { public: true });

  route('POST', '/api/login/verify', async (c) => {
    const b = await readJson(c);
    const email = await checkCode(c, b.email, b.code, 'login');
    const u = await first(c.env.DB, `SELECT id FROM users WHERE email = ? AND disabled = 0 AND kind = 'person'`, email);
    if (!u) throw bad('There’s no Bench account for that email. Ask for an invite link.');
    return signedIn(c, u.id, c.request.headers.get('x-bench-workspace'));
  }, { public: true });

  // ---- Google ----
  // /api/auth/google?intent=login|setup|invite&token=…&next=…
  route('GET', '/api/auth/google', async (c) => {
    const q = c.url.searchParams;
    const intent = { kind: q.get('intent') || 'login', next: safeNext(q.get('next')) };
    if (intent.kind === 'invite') intent.token = q.get('token');
    if (intent.kind === 'setup' || intent.kind === 'signup') { intent.workspace_name = q.get('workspace_name'); intent.site_url = q.get('site_url'); }
    // From the iOS app: the PKCE challenge for handing the sign-in back to it.
    const app = q.get('app');
    if (app) {
      if (!/^[A-Za-z0-9_-]{43}$/.test(app)) throw bad('That app sign-in link is broken. Try again.');
      intent.app = app;
    }
    return googleStart(c, intent);
  }, { public: true });

  route('GET', '/api/auth/google/callback', async (c) => {
    const db = c.env.DB;
    // Known before Google's answer is checked, so a cancelled sign-in from the app still goes back to it.
    let intent = googleIntent(c);
    const back = (path, error) => {
      if (intent.app) return toApp(c, { error });
      // Errors on the connector's Allow page go back there; others to the app.
      const location = path.startsWith('/oauth/') ? path : `${path}?error=${encodeURIComponent(error)}`;
      const headers = new Headers({ location, 'cache-control': 'no-store' });
      headers.append('set-cookie', clearGoogleCookie(c));
      return new Response(null, { status: 302, headers });
    };
    try {
      const g = await googleFinish(c);
      intent = g.intent;
      const { userId } = await enter(c, intent, { email: g.email, name: g.name || g.email.split('@')[0] });
      if (intent.app) {
        // The session belongs in the app's web view, not in this browser sheet.
        const code = randomToken(32);
        await run(db, `DELETE FROM app_logins WHERE expires_at < ?`, now());
        await run(db, `INSERT INTO app_logins (code_hash, user_id, challenge, next, expires_at) VALUES (?, ?, ?, ?, ?)`,
          await sha256hex(code), userId, intent.app, safeNext(intent.next), new Date(Date.now() + 120e3).toISOString());
        return toApp(c, { code });
      }
      const headers = new Headers({ location: intent.next || '/#/me', 'cache-control': 'no-store' });
      headers.append('set-cookie', await createSession(c, userId));
      headers.append('set-cookie', clearGoogleCookie(c));
      return new Response(null, { status: 302, headers });
    } catch (e) {
      if (!(e instanceof HttpError)) console.error(e);
      const where = intent.kind === 'invite' ? `/#/invite/${intent.token}` : intent.kind === 'setup' ? '/#/setup'
        : intent.kind === 'signup' ? '/#/signup' : '/#/login';
      return back(where, e.message || 'Google sign-in failed');
    }
  }, { public: true });

  // The iOS app trades the one-time code from a Google sign-in for a session.
  route('POST', '/api/auth/app', async (c) => {
    const db = c.env.DB;
    await rateLimit(db, 'app-login:' + clientIp(c), 30, 15 * 60, 'sign-in attempts');
    const b = await readJson(c);
    const hash = await sha256hex(String(b.code || ''));
    // One try per code, right or wrong.
    const row = await first(db, `DELETE FROM app_logins WHERE code_hash = ? RETURNING user_id, challenge, next, expires_at`, hash);
    const verifier = String(b.verifier || '');
    const challenge = b64url(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));
    if (!row || row.expires_at < now() || verifier.length < 43 || challenge !== row.challenge) {
      throw new HttpError(400, 'That sign-in expired. Try again.');
    }
    c.user = await first(db, `SELECT ${USER_COLS} FROM users WHERE id = ? AND disabled = 0`, row.user_id);
    if (!c.user) throw new HttpError(400, 'That sign-in expired. Try again.');
    await useMemberships(c, null);
    return json({ ...(await sessionPayload(c)), next: row.next }, 200, { 'set-cookie': await createSession(c, row.user_id) });
  }, { public: true });

  // ---- Apple (iOS app) ----
  // The app shows Apple's sheet itself and posts what it got: the identity token,
  // the nonce it made for this attempt, Apple's one-time code, the name (first
  // time only) and what the person was doing (intent, as for Google).
  route('POST', '/api/auth/apple', async (c) => {
    const db = c.env.DB;
    await rateLimit(db, 'apple-login:' + clientIp(c), 30, 15 * 60, 'sign-in attempts');
    const b = await readJson(c);
    const who = await verifyApple(c, b.identity_token, b.nonce);
    // An Apple ID that has signed in before opens the same account, even if its email has changed since.
    const linked = await first(db,
      `SELECT u.id, u.email FROM apple_ids a JOIN users u ON u.id = a.user_id WHERE a.sub = ? AND u.disabled = 0 AND u.kind = 'person'`, who.sub);
    const email = linked?.email || who.email;
    if (!email) throw bad('Apple didn’t share an email for this Apple ID, so Bench can’t tell whose account this is.');
    const intent = { kind: ['signup', 'setup', 'invite'].includes(b.intent) ? b.intent : 'login', next: safeNext(b.next) };
    if (intent.kind === 'invite') intent.token = b.token;
    if (intent.kind === 'setup' || intent.kind === 'signup') { intent.workspace_name = b.workspace_name; intent.site_url = b.site_url; }
    // No email in the message: with "Hide My Email" it is an address they have never seen.
    const { userId, wsId } = await enter(c, intent, { email, name: appleName(b.name, email), noAccount: 'There’s no Bench account for this Apple ID yet.' });
    await run(db, `INSERT INTO apple_ids (sub, user_id, created_at) VALUES (?, ?, ?) ON CONFLICT(sub) DO UPDATE SET user_id = excluded.user_id`,
      who.sub, userId, now());
    const kept = keepAppleToken(c.env, who.sub, b.code);
    if (c.ctx?.waitUntil) c.ctx.waitUntil(kept); else await kept;
    c.user = await first(db, `SELECT ${USER_COLS} FROM users WHERE id = ?`, userId);
    await useMemberships(c, wsId);
    return json({ ...(await sessionPayload(c)), next: safeNext(intent.next) }, 200, { 'set-cookie': await createSession(c, userId) });
  }, { public: true });

  route('POST', '/api/login', async (c) => {
    noPasswords(c);
    const db = c.env.DB;
    const key = 'login:' + (c.request.headers.get('cf-connecting-ip') || 'local');
    await checkThrottle(db, key);
    const b = await readJson(c);
    const email = str(b.email, 200).toLowerCase();
    const u = await first(db, `SELECT * FROM users WHERE email = ? AND disabled = 0 AND kind = 'person'`, email);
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
      noPasswords(c);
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

  // Deleting a workspace: owner only ("owner" is the member role set when someone
  // creates a workspace; people who join by invite are plain members). You can't
  // delete your only workspace, or you'd be left with nowhere to sign in to.
  async function deletableWorkspace(c) {
    const w = c.memberships.find((m) => m.id === id(c.params.id));
    if (!w) throw notFound('That workspace doesn’t exist (it may have been deleted)');
    if (w.role !== 'owner') throw forbidden('Only the workspace owner can delete it');
    if (c.memberships.length < 2) throw bad('This is your only workspace, so it can’t be deleted. Make another workspace first, then delete this one.');
    return w;
  }

  // What deleting would lose, for the confirmation dialog (and for the delete itself).
  async function lossCounts(db, wsId, userId) {
    const n = async (sql) => (await first(db, sql, wsId)).n;
    const people = await all(db,
      `SELECT u.id, (SELECT COUNT(*) FROM workspace_members o WHERE o.user_id = u.id) AS spaces
         FROM workspace_members m JOIN users u ON u.id = m.user_id
        WHERE m.workspace_id = ? AND u.kind = 'person' AND u.disabled = 0 AND u.id != ?`, wsId, userId);
    return {
      tickets: await n(`SELECT COUNT(*) AS n FROM tickets WHERE workspace_id = ?`),
      comments: await n(`SELECT COUNT(*) AS n FROM comments WHERE
        (parent_type = 'ticket' AND parent_id IN (SELECT id FROM tickets WHERE workspace_id = ?1))
        OR (parent_type = 'spec' AND parent_id IN (SELECT id FROM specs WHERE workspace_id = ?1))
        OR (parent_type = 'demo' AND parent_id IN (SELECT id FROM demos WHERE workspace_id = ?1))`),
      specs: await n(`SELECT COUNT(*) AS n FROM specs WHERE workspace_id = ?`),
      revisions: await n(`SELECT COUNT(*) AS n FROM spec_versions WHERE spec_id IN (SELECT id FROM specs WHERE workspace_id = ?)`),
      demos: await n(`SELECT COUNT(*) AS n FROM demos WHERE workspace_id = ?`),
      files: await n(`SELECT COUNT(*) AS n FROM files WHERE workspace_id = ?`),
      milestones: await n(`SELECT COUNT(*) AS n FROM milestones WHERE workspace_id = ?`),
      views: await n(`SELECT COUNT(*) AS n FROM views WHERE workspace_id = ?`),
      templates: await n(`SELECT COUNT(*) AS n FROM templates WHERE workspace_id = ?`),
      webhooks: await n(`SELECT COUNT(*) AS n FROM webhooks WHERE workspace_id = ?`),
      invites: await n(`SELECT COUNT(*) AS n FROM invites WHERE workspace_id = ? AND used_at IS NULL`),
      members: people.length,
      stranded: people.filter((p) => p.spaces < 2).map((p) => p.id),
      github: Boolean((await first(db, `SELECT github_token FROM workspaces WHERE id = ?`, wsId)).github_token),
      feedback_button: Boolean((await first(db, `SELECT widget_key FROM workspaces WHERE id = ?`, wsId)).widget_key),
    };
  }

  route('GET', '/api/workspaces/:id/delete-info', async (c) => {
    const w = await deletableWorkspace(c);
    const { stranded, ...counts } = await lossCounts(c.env.DB, w.id, c.user.id);
    return json({ name: w.name, ...counts, stranded: stranded.length });
  }, { anyWs: true });

  route('DELETE', '/api/workspaces/:id', async (c) => {
    const db = c.env.DB;
    const w = await deletableWorkspace(c);
    const b = await readJson(c).catch(() => ({}));
    if (String(b.confirm_name ?? '').trim() !== w.name.trim()) throw bad('Type the workspace’s name exactly to delete it');
    const { stranded } = await lossCounts(db, w.id, c.user.id);
    const ws = w.id;
    const gone = await workspaceDeletion(db, ws);
    await db.batch(gone.statements);
    await removeStoredFiles(c, gone.fileIds);
    // Anyone whose only workspace this was gets an empty one, so they can still sign in and look around.
    for (const uid of stranded) {
      const u = await first(db, `SELECT name FROM users WHERE id = ?`, uid);
      await createWorkspace(db, uid, `${String(u?.name || 'My').split(/\s+/)[0]}’s workspace`.slice(0, 80), '');
    }
    // Hand the app its next workspace; nothing here may touch the deleted one's rev marker again.
    await useMemberships(c, c.ws && c.ws.id !== ws ? c.ws.id : null);
    return json({ ...(await sessionPayload(c)), deleted_workspace_id: ws });
  }, { anyWs: true });

  // ---- Delete your account ----
  // Workspaces where you're the only person go (as if deleted from Settings). In the
  // others you're removed; if you owned one, the person who joined it earliest becomes
  // owner (there's no way to hand ownership over by hand). The users row is scrubbed,
  // not deleted: tickets, comments, revisions, sign-offs and activity keep pointing at
  // its id, and other people's inbox items show it as "Deleted user".
  async function accountPlan(c) {
    const db = c.env.DB;
    const me = await first(db, `SELECT kind FROM users WHERE id = ?`, c.user.id);
    if (me?.kind !== 'person') throw forbidden('This account can’t be deleted');
    if (isAdmin(c.env, c.user)) {
      const others = await all(db, `SELECT email FROM users WHERE kind = 'person' AND disabled = 0 AND id != ?`, c.user.id);
      if (!others.some((u) => isAdmin(c.env, u))) {
        throw bad('You’re the only Bench administrator (ADMIN_EMAILS), so this account can’t be deleted. Add another administrator first.');
      }
    }
    const spaces = [];
    for (const w of c.memberships) {
      // An existing other owner is picked first, so ownership only moves when it has to.
      const heir = await first(db,
        `SELECT u.id, u.name, m.role FROM workspace_members m JOIN users u ON u.id = m.user_id
          WHERE m.workspace_id = ? AND u.kind = 'person' AND u.disabled = 0 AND u.id != ?
          ORDER BY m.role = 'owner' DESC, m.created_at, u.id LIMIT 1`, w.id, c.user.id);
      const action = !heir ? 'delete' : w.role === 'owner' && heir.role !== 'owner' ? 'handover' : 'leave';
      spaces.push({ id: w.id, name: w.name, action, new_owner: action === 'handover' ? heir.name : undefined, heir_id: heir?.id });
    }
    return spaces;
  }

  route('GET', '/api/account/delete-info', async (c) => {
    const spaces = await accountPlan(c);
    return json({ email: c.user.email, workspaces: spaces.map(({ heir_id, ...s }) => s) });
  }, { anyWs: true, sessionOnly: true });

  route('DELETE', '/api/account', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c).catch(() => ({}));
    if (String(b.confirm_email ?? '').trim().toLowerCase() !== String(c.user.email).toLowerCase()) throw bad('Type your email exactly to delete your account');
    const uid = c.user.id;
    const appleTokens = (await all(db, `SELECT refresh_token FROM apple_ids WHERE user_id = ? AND refresh_token != ''`, uid)).map((r) => r.refresh_token);
    const statements = [];
    const fileIds = [];
    for (const s of await accountPlan(c)) {
      if (s.action === 'delete') {
        const gone = await workspaceDeletion(db, s.id);
        statements.push(...gone.statements);
        fileIds.push(...gone.fileIds);
      } else if (s.action === 'handover') {
        statements.push(stmt(db, `UPDATE workspace_members SET role = 'owner' WHERE workspace_id = ? AND user_id = ?`, s.id, s.heir_id));
      }
    }
    statements.push(
      ...['workspace_members', 'sessions', 'api_tokens', 'oauth_grants', 'oauth_codes', 'push_subs', 'apns_devices', 'apple_ids', 'notifications', 'ticket_reads']
        .map((t) => stmt(db, `DELETE FROM ${t} WHERE user_id = ?`, uid)),
      stmt(db, `DELETE FROM invites WHERE used_at IS NULL AND (created_by = ? OR user_id = ?)`, uid, uid),
      stmt(db, `DELETE FROM login_codes WHERE email = ?`, c.user.email),
      stmt(db, `DELETE FROM throttle WHERE key IN (?, ?)`, 'code-mail:' + c.user.email, 'verify-mail:' + c.user.email),
      // Kept as a husk so old ids still resolve; the email is freed for a new sign-up and nothing can sign in to it.
      stmt(db, `UPDATE users SET name = 'Deleted user', email = ?, pass_hash = '', notify = '{}', role = 'member', disabled = 1 WHERE id = ?`,
        `deleted-${uid}@deleted.invalid`, uid),
    );
    await db.batch(statements);
    await removeStoredFiles(c, fileIds);
    // Apple asks that deleting an account also ends its Sign in with Apple link.
    const revoked = revokeAppleTokens(c.env, appleTokens);
    if (c.ctx?.waitUntil) c.ctx.waitUntil(revoked); else await revoked;
    c.ws = null; // nothing to mark as changed, and the old workspace may be gone
    return json({ ok: true }, 200, { 'set-cookie': await destroySession(c) });
  }, { anyWs: true, sessionOnly: true });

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

  // With an email, the link is sent to that address (when email is set up);
  // either way the link comes back so it can be copied.
  route('POST', '/api/invites', async (c) => {
    const b = await readJson(c).catch(() => ({}));
    const to = str(b.email, 200).toLowerCase();
    if (!to) return json(await makeLink(c, 'invite', null, 7));
    if (!emailOk(to)) throw bad('Enter a valid email');
    if (to === AGENT_EMAIL) throw bad('That email can’t be used');
    const there = await first(c.env.DB,
      `SELECT u.id FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND u.email = ? AND u.disabled = 0`, c.ws.id, to);
    if (there) throw bad('They’re already in this workspace');
    if (emailConfigured(c.env)) await rateLimit(c.env.DB, 'invite-mail:' + c.user.id, 20, 3600, 'invite emails');
    const link = await makeLink(c, 'invite', null, 7);
    const emailed = await sendInviteEmail(c, to, { inviter: c.user.name, workspace: c.ws.name, url: link.url, days: 7 });
    return json({ ...link, email: to, emailed, email_configured: emailConfigured(c.env) });
  });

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
      `SELECT u.id, u.kind FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ? AND m.user_id = ? AND u.disabled = 0`,
      c.ws.id, userId);
    if (!m) throw notFound('No such member in this workspace');
    return m;
  }

  // A password opens every workspace the account is in, so you may only make
  // a reset link for someone whose workspaces are all ones you're in too.
  // Otherwise resetting their password would let you into their other spaces.
  route('POST', '/api/members/:id/reset', async (c) => {
    noPasswords(c);
    const m = await memberOfWs(c, id(c.params.id));
    if (m.kind === 'agent') throw bad('Claude doesn’t sign in, so it has no password');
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
    const who = await memberOfWs(c, target);
    await run(db, `DELETE FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, c.ws.id, target);
    const left = await first(db, `SELECT COUNT(*) AS n FROM workspace_members WHERE user_id = ?`, target);
    if (!left.n && who.kind !== 'agent') {
      await db.batch([
        db.prepare(`UPDATE users SET disabled = 1 WHERE id = ?`).bind(target),
        db.prepare(`DELETE FROM sessions WHERE user_id = ?`).bind(target),
      ]);
    }
    return json(await sessionPayload(c));
  });

  // Put Claude (back) in this workspace, so tickets can be assigned to it.
  route('POST', '/api/members/claude', async (c) => {
    if (c.ws.role !== 'owner') throw forbidden('Only the workspace owner can add Claude');
    await addAgent(c.env.DB, c.ws.id);
    return json(await sessionPayload(c));
  });

  const findInvite = (c) => liveInvite(c.env.DB, c.params.token);

  route('GET', '/api/invite/:token', async (c) => {
    const inv = await findInvite(c);
    const ws = await first(c.env.DB, `SELECT name FROM workspaces WHERE id = ?`, inv.workspace_id);
    const u = inv.user_id ? await first(c.env.DB, `SELECT name, email FROM users WHERE id = ?`, inv.user_id) : null;
    return json({ kind: inv.kind, workspace_name: ws?.name || 'Bench', name: u?.name, email: u?.email, auth: authMethods(c.env, c.url) });
  }, { public: true });

  route('POST', '/api/invite/:token/code', async (c) => {
    const inv = await findInvite(c);
    if (inv.kind !== 'invite') throw bad('This link isn’t an invite');
    const b = await readJson(c);
    // Anyone holding the link may prove their email, so codes always go out here.
    const r = await sendCode(c, b.email, 'invite:' + inv.id);
    const exists = await first(c.env.DB, `SELECT id FROM users WHERE email = ?`, String(b.email || '').trim().toLowerCase());
    return json({ ...r, existing: Boolean(exists) });
  }, { public: true });

  route('POST', '/api/invite/:token', async (c) => {
    const db = c.env.DB;
    const inv = await findInvite(c);
    const b = await readJson(c);
    let userId = inv.user_id;
    if (inv.kind === 'invite') {
      let email = str(b.email, 200).toLowerCase();
      if (!emailOk(email)) throw bad('Enter a valid email');
      let passHash = '';
      if (passwordsOn(c)) {
        const existing = await first(db, `SELECT * FROM users WHERE email = ?`, email);
        if (existing) {
          // Already has an account (in another workspace): their password joins them up.
          if (!(await verifyPassword(String(b.password ?? ''), existing.pass_hash))) {
            throw bad('You already have an account with that email. Use your existing password to join.');
          }
        } else {
          checkPassword(b.password);
          passHash = await hashPassword(b.password);
        }
      } else {
        email = await checkCode(c, email, b.code, 'invite:' + inv.id);
      }
      userId = await acceptInvite(c, inv, { email, name: str(b.name, 80) }, passHash);
    } else {
      noPasswords(c);
      checkPassword(b.password);
      await run(db, `UPDATE users SET pass_hash = ? WHERE id = ?`, await hashPassword(b.password), userId);
      await run(db, `DELETE FROM sessions WHERE user_id = ?`, userId);
      await run(db, `UPDATE invites SET used_at = ? WHERE id = ?`, now(), inv.id);
    }
    const res = await signedIn(c, userId, inv.workspace_id);
    if (inv.kind === 'invite') await logActivity(c, { verb: 'joined', type: 'member', targetId: userId, title: c.user.name });
    return res;
  }, { public: true });
}
