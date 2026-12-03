// Database schema. Tables are created automatically on the first request,
// so there is no separate migration step. To change the schema later, add a
// new entry to MIGRATIONS (never edit an old one).

import { HttpError, all, first, now, run, stmt } from './util.js';
import { deliverWebhooks } from './hooks.js';

const V1 = [
  `CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT)`,
  `CREATE TABLE IF NOT EXISTS settings (key TEXT PRIMARY KEY, value TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS users (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    name TEXT NOT NULL,
    email TEXT NOT NULL UNIQUE COLLATE NOCASE,
    pass_hash TEXT NOT NULL,
    role TEXT NOT NULL DEFAULT 'member',
    color INTEGER NOT NULL DEFAULT 0,
    last_read_activity INTEGER NOT NULL DEFAULT 0,
    disabled INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS sessions (
    token_hash TEXT PRIMARY KEY, user_id INTEGER NOT NULL,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS invites (
    id INTEGER PRIMARY KEY AUTOINCREMENT, token_hash TEXT NOT NULL UNIQUE,
    kind TEXT NOT NULL, user_id INTEGER, created_by INTEGER,
    created_at TEXT NOT NULL, expires_at TEXT NOT NULL, used_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS throttle (key TEXT PRIMARY KEY, count INTEGER NOT NULL, window_start INTEGER NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS milestones (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, goals TEXT NOT NULL DEFAULT '',
    due_date TEXT, completed_at TEXT, created_by INTEGER,
    created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS specs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
    status TEXT NOT NULL DEFAULT 'draft', version INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER, updated_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS spec_versions (
    id INTEGER PRIMARY KEY AUTOINCREMENT, spec_id INTEGER NOT NULL, version INTEGER NOT NULL,
    title TEXT NOT NULL, body TEXT NOT NULL, user_id INTEGER, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS spec_versions_spec ON spec_versions(spec_id, version)`,
  `CREATE TABLE IF NOT EXISTS signoffs (
    spec_id INTEGER NOT NULL, user_id INTEGER NOT NULL, version INTEGER NOT NULL, created_at TEXT NOT NULL,
    PRIMARY KEY (spec_id, user_id))`,
  `CREATE TABLE IF NOT EXISTS tickets (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, body TEXT NOT NULL DEFAULT '',
    kind TEXT NOT NULL DEFAULT 'task', status TEXT NOT NULL DEFAULT 'new', priority TEXT NOT NULL DEFAULT 'normal',
    assignee_id INTEGER, milestone_id INTEGER, spec_id INTEGER,
    tags TEXT NOT NULL DEFAULT '', due_date TEXT, page_url TEXT NOT NULL DEFAULT '',
    position REAL NOT NULL DEFAULT 0,
    created_by INTEGER, updated_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL, closed_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS tickets_status ON tickets(status, position)`,
  `CREATE INDEX IF NOT EXISTS tickets_updated ON tickets(updated_at)`,
  `CREATE TABLE IF NOT EXISTS ticket_reads (
    user_id INTEGER NOT NULL, ticket_id INTEGER NOT NULL, read_at TEXT NOT NULL,
    PRIMARY KEY (user_id, ticket_id))`,
  `CREATE TABLE IF NOT EXISTS comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT, parent_type TEXT NOT NULL, parent_id INTEGER NOT NULL,
    user_id INTEGER, body TEXT NOT NULL DEFAULT '', changes TEXT,
    created_at TEXT NOT NULL, edited_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS comments_parent ON comments(parent_type, parent_id, id)`,
  `CREATE TABLE IF NOT EXISTS files (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, content_type TEXT NOT NULL,
    size INTEGER NOT NULL, width INTEGER, height INTEGER,
    has_thumb INTEGER NOT NULL DEFAULT 0, has_render INTEGER NOT NULL DEFAULT 0,
    annotations TEXT, parent_type TEXT, parent_id INTEGER, comment_id INTEGER, source_url TEXT,
    created_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS files_parent ON files(parent_type, parent_id)`,
  `CREATE TABLE IF NOT EXISTS demos (
    id INTEGER PRIMARY KEY AUTOINCREMENT, title TEXT NOT NULL, html TEXT NOT NULL DEFAULT '',
    spec_id INTEGER, device TEXT NOT NULL DEFAULT 'desktop', version INTEGER NOT NULL DEFAULT 1,
    created_by INTEGER, updated_by INTEGER, created_at TEXT NOT NULL, updated_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS views (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, query TEXT NOT NULL,
    position INTEGER NOT NULL DEFAULT 0, created_by INTEGER, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS activity (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER, verb TEXT NOT NULL,
    target_type TEXT NOT NULL, target_id INTEGER, title TEXT, data TEXT, created_at TEXT NOT NULL)`,
];

// V2: workspaces. Existing data moves into workspace 1; everyone who already
// had an account becomes a member of it.
const SCOPED = ['tickets', 'specs', 'demos', 'milestones', 'views', 'activity', 'files', 'invites'];
const V2 = [
  `CREATE TABLE IF NOT EXISTS workspaces (
    id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, site_url TEXT NOT NULL DEFAULT '',
    created_by INTEGER, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS workspace_members (
    workspace_id INTEGER NOT NULL, user_id INTEGER NOT NULL, role TEXT NOT NULL DEFAULT 'member',
    last_read_activity INTEGER NOT NULL DEFAULT 0, created_at TEXT NOT NULL,
    PRIMARY KEY (workspace_id, user_id))`,
  ...SCOPED.map((t) => `ALTER TABLE ${t} ADD COLUMN workspace_id INTEGER NOT NULL DEFAULT 1`),
  `CREATE INDEX IF NOT EXISTS tickets_ws ON tickets(workspace_id, status)`,
  `CREATE INDEX IF NOT EXISTS activity_ws ON activity(workspace_id, id)`,
  `CREATE INDEX IF NOT EXISTS files_ws ON files(workspace_id, id)`,
  `INSERT INTO workspaces (id, name, site_url, created_by, created_at)
     SELECT 1,
       COALESCE((SELECT value FROM settings WHERE key = 'workspace_name'), 'Lug to Lug'),
       COALESCE((SELECT value FROM settings WHERE key = 'site_url'), 'https://microbrands.store'),
       (SELECT MIN(id) FROM users), datetime('now')
     WHERE EXISTS (SELECT 1 FROM users)`,
  `INSERT INTO workspace_members (workspace_id, user_id, role, last_read_activity, created_at)
     SELECT 1, id, role, last_read_activity, created_at FROM users WHERE disabled = 0`,
];

// V3: ticket numbers count from 1 in each workspace. Workspace 1 keeps the
// numbers it already had; other workspaces are renumbered in order.
const V3 = [
  `ALTER TABLE tickets ADD COLUMN number INTEGER NOT NULL DEFAULT 0`,
  `UPDATE tickets SET number = CASE WHEN workspace_id = 1 THEN id
     ELSE (SELECT COUNT(*) FROM tickets t2 WHERE t2.workspace_id = tickets.workspace_id AND t2.id <= tickets.id) END`,
  `CREATE UNIQUE INDEX IF NOT EXISTS tickets_number ON tickets(workspace_id, number)`,
];

// Starting templates for the New ticket form (editable in Settings).
export const DEFAULT_TEMPLATES = [
  { name: 'Bug report', kind: 'bug', priority: 'normal', tags: '', title: '',
    body: '**Where:** \n\n**Steps to see it**\n1. \n\n**What happened**\n\n**What should happen**\n' },
  { name: 'Page feedback', kind: 'feedback', priority: 'normal', tags: '', title: '',
    body: '**What I noticed**\n\n**Why it matters**\n\n**Idea**\n' },
  { name: 'Feature', kind: 'feature', priority: 'normal', tags: '', title: '',
    body: '**Goal**\n\n**Done when**\n- [ ] \n- [ ] \n' },
];
const sq = (s) => `'${String(s).replace(/'/g, "''")}'`;

// V4: subtasks, ticket links, recurring tickets, archiving, notifications,
// templates, API tokens, webhooks, web push and GitHub links.
const V4 = [
  `ALTER TABLE tickets ADD COLUMN parent_id INTEGER`,
  `ALTER TABLE tickets ADD COLUMN repeat TEXT NOT NULL DEFAULT ''`,
  `CREATE INDEX IF NOT EXISTS tickets_parent ON tickets(parent_id)`,
  `CREATE INDEX IF NOT EXISTS tickets_assignee ON tickets(assignee_id, status)`,
  `ALTER TABLE milestones ADD COLUMN archived_at TEXT`,
  `ALTER TABLE specs ADD COLUMN archived_at TEXT`,
  `ALTER TABLE demos ADD COLUMN archived_at TEXT`,
  `ALTER TABLE workspaces ADD COLUMN key TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE workspaces ADD COLUMN github_token TEXT`,
  `ALTER TABLE workspaces ADD COLUMN github_secret TEXT`,
  `ALTER TABLE users ADD COLUMN notify TEXT NOT NULL DEFAULT '{}'`,
  `CREATE TABLE IF NOT EXISTS ticket_links (
    id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL,
    from_id INTEGER NOT NULL, to_id INTEGER NOT NULL, kind TEXT NOT NULL,
    created_by INTEGER, created_at TEXT NOT NULL, UNIQUE (from_id, to_id, kind))`,
  `CREATE INDEX IF NOT EXISTS ticket_links_to ON ticket_links(to_id)`,
  `CREATE TABLE IF NOT EXISTS ticket_refs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, ticket_id INTEGER NOT NULL,
    kind TEXT NOT NULL, ref TEXT NOT NULL DEFAULT '', url TEXT NOT NULL, title TEXT NOT NULL DEFAULT '',
    state TEXT NOT NULL DEFAULT '', author TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, updated_at TEXT NOT NULL,
    UNIQUE (ticket_id, url))`,
  `CREATE TABLE IF NOT EXISTS notifications (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, workspace_id INTEGER NOT NULL,
    kind TEXT NOT NULL, actor_id INTEGER, target_type TEXT NOT NULL, target_id INTEGER, comment_id INTEGER,
    title TEXT NOT NULL DEFAULT '', excerpt TEXT NOT NULL DEFAULT '', created_at TEXT NOT NULL, read_at TEXT)`,
  `CREATE INDEX IF NOT EXISTS notifications_user ON notifications(user_id, id)`,
  `CREATE TABLE IF NOT EXISTS templates (
    id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, name TEXT NOT NULL,
    kind TEXT NOT NULL DEFAULT 'task', title TEXT NOT NULL DEFAULT '', body TEXT NOT NULL DEFAULT '',
    tags TEXT NOT NULL DEFAULT '', priority TEXT NOT NULL DEFAULT 'normal', position INTEGER NOT NULL DEFAULT 0,
    created_by INTEGER, created_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS api_tokens (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, name TEXT NOT NULL,
    token_hash TEXT NOT NULL UNIQUE, created_at TEXT NOT NULL, last_used_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS webhooks (
    id INTEGER PRIMARY KEY AUTOINCREMENT, workspace_id INTEGER NOT NULL, url TEXT NOT NULL, secret TEXT NOT NULL,
    created_by INTEGER, created_at TEXT NOT NULL, last_status INTEGER, last_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS push_subs (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, endpoint TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL)`,
  ...DEFAULT_TEMPLATES.map((t, i) => `INSERT INTO templates (workspace_id, name, kind, title, body, tags, priority, position, created_at)
     SELECT id, ${sq(t.name)}, ${sq(t.kind)}, ${sq(t.title)}, ${sq(t.body)}, ${sq(t.tags)}, ${sq(t.priority)}, ${i}, datetime('now') FROM workspaces`),
];

// V5: OAuth, so Claude (and other MCP apps) can connect with "sign in to Bench".
const V5 = [
  `ALTER TABLE api_tokens ADD COLUMN kind TEXT NOT NULL DEFAULT 'personal'`,
  `ALTER TABLE api_tokens ADD COLUMN grant_id INTEGER`,
  `ALTER TABLE api_tokens ADD COLUMN expires_at TEXT`,
  `CREATE INDEX IF NOT EXISTS api_tokens_grant ON api_tokens(grant_id)`,
  `CREATE TABLE IF NOT EXISTS oauth_clients (
    id TEXT PRIMARY KEY, name TEXT NOT NULL DEFAULT '', redirect_uris TEXT NOT NULL DEFAULT '[]',
    secret_hash TEXT, created_at TEXT NOT NULL, fetched_at TEXT)`,
  `CREATE TABLE IF NOT EXISTS oauth_codes (
    code_hash TEXT PRIMARY KEY, client_id TEXT NOT NULL, user_id INTEGER NOT NULL, redirect_uri TEXT NOT NULL,
    challenge TEXT NOT NULL, scope TEXT NOT NULL DEFAULT '', resource TEXT NOT NULL DEFAULT '', expires_at TEXT NOT NULL)`,
  `CREATE TABLE IF NOT EXISTS oauth_grants (
    id INTEGER PRIMARY KEY AUTOINCREMENT, user_id INTEGER NOT NULL, client_id TEXT NOT NULL, client_name TEXT NOT NULL DEFAULT '',
    refresh_hash TEXT UNIQUE, created_at TEXT NOT NULL, last_used_at TEXT)`,
];

// V6: email sign-in codes (instead of passwords).
const V6 = [
  `CREATE TABLE IF NOT EXISTS login_codes (
    email TEXT NOT NULL, code_hash TEXT NOT NULL, purpose TEXT NOT NULL, attempts INTEGER NOT NULL DEFAULT 0,
    expires_at TEXT NOT NULL, created_at TEXT NOT NULL)`,
  `CREATE INDEX IF NOT EXISTS login_codes_email ON login_codes(email)`,
];

// V7: the feedback button for websites, and self-serve sign-up.
const V7 = [
  `ALTER TABLE tickets ADD COLUMN source TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE tickets ADD COLUMN reporter TEXT NOT NULL DEFAULT ''`,
  `ALTER TABLE workspaces ADD COLUMN widget_key TEXT`,
  `ALTER TABLE workspaces ADD COLUMN widget TEXT NOT NULL DEFAULT '{}'`,
  `CREATE UNIQUE INDEX IF NOT EXISTS workspaces_widget_key ON workspaces(widget_key)`,
];

// V8: Claude as a workspace member (an "agent" user that tickets can be
// assigned to), and "via" on activity and comments so work done through the
// Claude connector shows as "Jonah (via Claude)".
export const AGENT_EMAIL = 'claude@agent.invalid';
const V8 = [
  `ALTER TABLE users ADD COLUMN kind TEXT NOT NULL DEFAULT 'person'`,
  `ALTER TABLE activity ADD COLUMN via TEXT`,
  `ALTER TABLE comments ADD COLUMN via TEXT`,
  `INSERT INTO users (name, email, pass_hash, role, color, kind, created_at)
     SELECT 'Claude', '${AGENT_EMAIL}', '', 'member', 1, 'agent', datetime('now')
     WHERE EXISTS (SELECT 1 FROM users) AND NOT EXISTS (SELECT 1 FROM users WHERE email = '${AGENT_EMAIL}')`,
  `INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, last_read_activity, created_at)
     SELECT w.id, u.id, 'member', 0, datetime('now') FROM workspaces w JOIN users u ON u.email = '${AGENT_EMAIL}'`,
];

// V9: tickets made from a line of a spec remember that line's text.
const V9 = [
  `ALTER TABLE tickets ADD COLUMN spec_ref TEXT NOT NULL DEFAULT ''`,
];

// V10: error tracking (see server/errors.js).
const V10 = [
  `CREATE TABLE IF NOT EXISTS error_log (
    id INTEGER PRIMARY KEY AUTOINCREMENT, fingerprint TEXT NOT NULL UNIQUE, source TEXT NOT NULL,
    message TEXT NOT NULL, stack TEXT NOT NULL DEFAULT '', path TEXT NOT NULL DEFAULT '', release TEXT,
    count INTEGER NOT NULL DEFAULT 1, first_at TEXT NOT NULL, last_at TEXT NOT NULL, alerted_at TEXT)`,
];

const MIGRATIONS = [V1, V2, V3, V4, V5, V6, V7, V8, V9, V10];

let ready = false;

export async function ensureSchema(db) {
  if (ready) return;
  let version = 0;
  try {
    const row = await db.prepare(`SELECT value FROM meta WHERE key = 'schema_version'`).first();
    version = row ? Number(row.value) : 0;
  } catch {
    version = 0; // meta table doesn't exist yet
  }
  for (let v = version; v < MIGRATIONS.length; v++) {
    const statements = MIGRATIONS[v].map((sql) => db.prepare(sql));
    statements.push(
      db.prepare(`INSERT OR REPLACE INTO meta (key, value) VALUES ('schema_version', ?)`).bind(String(v + 1)),
    );
    await db.batch(statements);
  }
  ready = true;
}

export async function getMembers(db, wsId) {
  return all(db,
    `SELECT u.id, u.name, u.email, m.role, u.color, u.disabled, u.kind, u.created_at
       FROM workspace_members m JOIN users u ON u.id = m.user_id
      WHERE m.workspace_id = ? ORDER BY u.id`, wsId);
}

export async function getMemberships(db, userId) {
  return all(db,
    `SELECT w.id, w.name, w.site_url, w.key, m.role, m.last_read_activity
       FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id
      WHERE m.user_id = ? ORDER BY w.id`, userId);
}

// Load the signed-in person's workspaces and pick the current one.
export async function useMemberships(c, preferId) {
  c.memberships = c.user ? await getMemberships(c.env.DB, c.user.id) : [];
  c.ws = c.memberships.find((w) => w.id === Number(preferId)) || c.memberships[0] || null;
}

// Anything fetched by id may live in any workspace you belong to (links,
// images). Switch the request to that workspace, or 404 if it isn't yours.
export function own(c, row, what = 'That') {
  const ws = row && c.memberships.find((w) => w.id === row.workspace_id);
  if (!ws) throw new HttpError(404, `${what} doesn’t exist (it may have been deleted)`);
  c.ws = ws;
  return row;
}

export async function createWorkspace(db, userId, name, siteUrl) {
  const t = now();
  const row = await first(db, `INSERT INTO workspaces (name, site_url, created_by, created_at) VALUES (?, ?, ?, ?) RETURNING id`,
    name, siteUrl, userId, t);
  const last = await first(db, `SELECT COALESCE(MAX(id), 0) AS m FROM activity`);
  await run(db, `INSERT INTO workspace_members (workspace_id, user_id, role, last_read_activity, created_at) VALUES (?, ?, 'owner', ?, ?)`,
    row.id, userId, last.m, t);
  await addAgent(db, row.id);
  await seedViews(db, row.id, userId);
  await db.batch(DEFAULT_TEMPLATES.map((tp, i) =>
    stmt(db, `INSERT INTO templates (workspace_id, name, kind, title, body, tags, priority, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      row.id, tp.name, tp.kind, tp.title, tp.body, tp.tags, tp.priority, i, userId, t)));
  return row.id;
}

// The Claude user: one per Bench, a member of every workspace unless an owner
// removes it. It can't sign in (no password, an email that can't get mail).
export async function agentId(db) {
  const r = await first(db, `SELECT id FROM users WHERE email = ? AND kind = 'agent'`, AGENT_EMAIL);
  return r ? r.id : null;
}

export async function addAgent(db, wsId) {
  await run(db, `INSERT OR IGNORE INTO users (name, email, pass_hash, role, color, kind, created_at) VALUES ('Claude', ?, '', 'member', 1, 'agent', ?)`,
    AGENT_EMAIL, now());
  const id = await agentId(db);
  await run(db, `INSERT OR IGNORE INTO workspace_members (workspace_id, user_id, role, last_read_activity, created_at) VALUES (?, ?, 'member', 0, ?)`,
    wsId, id, now());
  return id;
}

// "Something in this workspace changed." Every successful write bumps a marker
// that /api/pulse reports, so open pages know to reload even when the change
// wrote no activity entry (editing or deleting a comment, attaching a file) or
// replaced a recent one. Called for every write, whoever made it (people, API
// tokens, the Claude connector).
export async function touchRev(c) {
  if (!c.ws) return;
  await run(c.env.DB, `INSERT OR REPLACE INTO meta (key, value) VALUES (?, ?)`, `rev:${c.ws.id}`, `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 6)}`);
}

// Short key used in GitHub commit messages ("LTL-12"). Derived from the name
// until someone sets one in Settings.
export function wsKey(ws) {
  if (ws.key) return ws.key;
  const words = String(ws.name || '').toUpperCase().match(/[A-Z0-9]+/g) || [];
  let k = words.length > 1 ? words.map((w) => w[0]).join('') : (words[0] || 'B').slice(0, 3);
  if (k.length < 2) k = (words[0] || 'BEN').slice(0, 3);
  return k.slice(0, 6);
}

// The default saved views ("bins" in Lighthouse terms), created at setup.
export const DEFAULT_VIEWS = [
  ['Open', 'status:open'],
  ['Assigned to me', 'assignee:me status:open'],
  ['Untriaged', 'status:new'],
  ['Feedback', 'kind:feedback status:open'],
  ['Bugs', 'kind:bug status:open'],
  ['Recently closed', 'status:closed sort:updated'],
];

export async function seedViews(db, wsId, userId) {
  const t = now();
  await db.batch(DEFAULT_VIEWS.map(([name, query], i) =>
    stmt(db, `INSERT INTO views (workspace_id, name, query, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      wsId, name, query, i, userId, t)));
}

// Activity feed. `replaceWithinMin` collapses rapid repeats (e.g. autosaves)
// into one entry so the feed stays readable.
export async function logActivity(c, { verb, type, targetId, title, data, replaceWithinMin }) {
  const db = c.env.DB;
  const uid = c.user ? c.user.id : null;
  const via = c.via || null;
  if (replaceWithinMin) {
    const last = await first(
      db,
      `SELECT id, created_at FROM activity WHERE workspace_id = ? AND user_id IS ? AND via IS ? AND verb = ? AND target_type = ? AND target_id IS ? ORDER BY id DESC LIMIT 1`,
      c.ws.id, uid, via, verb, type, targetId,
    );
    if (last && Date.now() - Date.parse(last.created_at) < replaceWithinMin * 60000) {
      await run(db, `DELETE FROM activity WHERE id = ?`, last.id);
    }
  }
  const at = now();
  await run(
    db,
    `INSERT INTO activity (workspace_id, user_id, verb, target_type, target_id, title, data, created_at, via) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    c.ws.id, uid, verb, type, targetId, title ?? null, data ? JSON.stringify(data) : null, at, via,
  );
  const job = deliverWebhooks(c, { verb, type, targetId, title, data, at }).catch((e) => console.error('webhook', e));
  if (c.ctx?.waitUntil) c.ctx.waitUntil(job);
  else await job;
}
