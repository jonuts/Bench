// Database schema. Tables are created automatically on the first request,
// so there is no separate migration step. To change the schema later, add a
// new entry to MIGRATIONS (never edit an old one).

import { all, first, now, run, stmt } from './util.js';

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

const MIGRATIONS = [V1];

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

export async function getSettings(db) {
  const rows = await all(db, `SELECT key, value FROM settings`);
  const s = { workspace_name: 'Lug to Lug', site_url: 'https://microbrands.store' };
  for (const r of rows) s[r.key] = r.value;
  return s;
}

export async function getMembers(db) {
  return all(db, `SELECT id, name, email, role, color, disabled, created_at FROM users ORDER BY id`);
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

export async function seedWorkspace(db, userId, settings) {
  const t = now();
  const batch = DEFAULT_VIEWS.map(([name, query], i) =>
    stmt(db, `INSERT INTO views (name, query, position, created_by, created_at) VALUES (?, ?, ?, ?, ?)`, name, query, i, userId, t),
  );
  for (const [k, v] of Object.entries(settings)) {
    batch.push(stmt(db, `INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)`, k, v));
  }
  await db.batch(batch);
}

// Activity feed. `replaceWithinMin` collapses rapid repeats (e.g. autosaves)
// into one entry so the feed stays readable.
export async function logActivity(c, { verb, type, targetId, title, data, replaceWithinMin }) {
  const db = c.env.DB;
  const uid = c.user ? c.user.id : null;
  if (replaceWithinMin) {
    const last = await first(
      db,
      `SELECT id, created_at FROM activity WHERE user_id IS ? AND verb = ? AND target_type = ? AND target_id IS ? ORDER BY id DESC LIMIT 1`,
      uid, verb, type, targetId,
    );
    if (last && Date.now() - Date.parse(last.created_at) < replaceWithinMin * 60000) {
      await run(db, `DELETE FROM activity WHERE id = ?`, last.id);
    }
  }
  await run(
    db,
    `INSERT INTO activity (user_id, verb, target_type, target_id, title, data, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)`,
    uid, verb, type, targetId, title ?? null, data ? JSON.stringify(data) : null, now(),
  );
}
