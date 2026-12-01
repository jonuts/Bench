#!/usr/bin/env node
// Make a password-reset link for any account, straight in the database.
// For when you're locked out and nobody else can make one for you.
//
//   npx wrangler login
//   npm run reset-link -- you@example.com https://your-bench.pages.dev
//
// Add --local to use the local development database instead.

import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';

const args = process.argv.slice(2);
const local = args.includes('--local');
const [email, site] = args.filter((a) => !a.startsWith('--'));
if (!email || !site) {
  console.log('Usage: npm run reset-link -- you@example.com https://your-bench.pages.dev');
  process.exit(1);
}

const token = crypto.randomBytes(24).toString('base64url');
const hash = crypto.createHash('sha256').update(token).digest('hex');
const now = new Date().toISOString();
const expires = new Date(Date.now() + 2 * 864e5).toISOString();
const q = (s) => `'${String(s).replace(/'/g, "''")}'`;

const sql = `INSERT INTO invites (workspace_id, token_hash, kind, user_id, created_by, created_at, expires_at)
  SELECT COALESCE((SELECT MIN(workspace_id) FROM workspace_members WHERE user_id = users.id), 1),
         ${q(hash)}, 'reset', id, id, ${q(now)}, ${q(expires)}
    FROM users WHERE email = ${q(email.toLowerCase())};
  SELECT changes() AS made;`;

const r = spawnSync('npx', ['wrangler', 'd1', 'execute', 'bench-db', local ? '--local' : '--remote', '--json', '--command', sql], {
  encoding: 'utf8',
  shell: process.platform === 'win32',
});
const out = `${r.stdout || ''}${r.stderr || ''}`;
if (r.status !== 0) {
  console.error(out);
  console.error('\n✗ Could not reach the database. Are you logged in ("npx wrangler login")?');
  process.exit(1);
}
const made = /"made":\s*1/.test(out);
if (!made) {
  console.error(`✗ No account with the email ${email}.`);
  process.exit(1);
}
console.log(`\nOpen this link within 2 days to choose a new password:\n\n  ${site.replace(/\/+$/, '')}/#/invite/${token}\n`);
