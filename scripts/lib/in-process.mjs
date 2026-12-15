// Runs the Bench server inside this Node process, with no wrangler and nothing
// to install: `handle()` from server/app.js against an in-memory SQLite that
// answers like D1 (Node 22.13+ has node:sqlite built in). Good for tests of
// sign-in and other pure server rules; anything that needs R2, the static
// files or a browser still wants `wrangler pages dev`.

import { DatabaseSync } from 'node:sqlite';
import { handle } from '../../server/app.js';

const param = (p) => (p === undefined ? null : typeof p === 'boolean' ? Number(p) : p);
const READS = /^\s*(select|with|pragma|explain)\b/i;

function d1(sqlite) {
  const bound = (sql, params = []) => {
    const rows = () => sqlite.prepare(sql).all(...params);
    const returnsRows = READS.test(sql) || /\breturning\b/i.test(sql);
    const exec = () => {
      if (returnsRows) return { success: true, results: rows(), meta: {} };
      const r = sqlite.prepare(sql).run(...params);
      return { success: true, results: [], meta: { changes: Number(r.changes), last_row_id: Number(r.lastInsertRowid) } };
    };
    return {
      bind: (...p) => bound(sql, p.map(param)),
      first: async (col) => { const row = rows()[0] ?? null; return row && col ? row[col] : row; },
      all: async () => exec(),
      run: async () => exec(),
      raw: async () => rows().map((r) => Object.values(r)),
      _exec: exec,
    };
  };
  return {
    prepare: (sql) => bound(sql),
    exec: async (sql) => { sqlite.exec(sql); return { count: 1 }; },
    // D1 runs a batch as one transaction: all of it or none of it.
    batch: async (statements) => {
      sqlite.exec('BEGIN');
      try {
        const out = statements.map((s) => s._exec());
        sqlite.exec('COMMIT');
        return out;
      } catch (e) {
        sqlite.exec('ROLLBACK');
        throw e;
      }
    },
  };
}

// The server remembers per process that the schema is in place, so every
// bench() shares one database and starts by emptying it.
const sqlite = new DatabaseSync(':memory:');
function empty() {
  const tables = sqlite.prepare(`SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name != 'meta' AND sql NOT LIKE 'CREATE VIRTUAL%'`).all();
  sqlite.exec('PRAGMA foreign_keys = OFF');
  for (const t of tables) { try { sqlite.exec(`DELETE FROM "${t.name}"`); } catch { /* a search index's own table */ } }
  try { sqlite.exec('DELETE FROM sqlite_sequence'); } catch { /* nothing numbered yet */ }
}

// A fresh Bench with an empty database. `env` adds settings and secrets.
// Returns call(method, path, body, cookie, headers) → { status, body, cookie, headers }.
export function bench(env = {}) {
  empty();
  const full = { DB: d1(sqlite), ...env };
  // Work the server leaves running after it has answered; settle() waits for it.
  const background = [];
  const ctx = { waitUntil: (p) => { background.push(Promise.resolve(p).catch(() => {})); }, passThroughOnException() {} };
  const settle = async () => { while (background.length) await background.pop(); };
  async function call(method, path, body, cookie, headers = {}) {
    const req = new Request('http://localhost:8788' + path, {
      method,
      headers: {
        'x-bench': '1', 'cf-connecting-ip': '10.0.0.1',
        ...(body ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...headers,
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const res = await handle(req, full, ctx);
    const text = await res.text();
    let data = text;
    try { data = JSON.parse(text); } catch { /* not JSON */ }
    const set = res.headers.getSetCookie?.() || [];
    return { status: res.status, body: data, cookie: set.map((s) => s.split(';')[0]).filter((s) => !s.endsWith('=')).join('; '), headers: res.headers };
  }
  return { call, settle, env: full, sqlite };
}

let failed = 0;
export function ok(cond, msg) {
  if (cond) console.log('  ok  ' + msg);
  else { failed++; console.log('  FAIL ' + msg); }
}
export function finish() {
  console.log(failed ? `\n${failed} failed` : '\nAll passed');
  process.exit(failed ? 1 : 0);
}
