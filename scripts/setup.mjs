#!/usr/bin/env node
// One-time Cloudflare setup for Bench. Creates the D1 database, the R2 bucket
// and the Pages project, writes the database id into wrangler.toml, then
// deploys. Safe to run again: anything that already exists is reused.
//
//   npx wrangler login
//   npm run setup            (creates a Pages project and deploys from this computer)
//   npm run setup -- --git   (only the database and bucket; deploys come from GitHub)

import { spawnSync } from 'node:child_process';
import fs from 'node:fs';

const DB = 'bench-db';
const BUCKET = 'bench-files';
const tomlUrl = new URL('../wrangler.toml', import.meta.url);
let toml = fs.readFileSync(tomlUrl, 'utf8');
const project = (toml.match(/^name\s*=\s*"([^"]+)"/m) || [])[1] || 'bench';

function wrangler(args, { allowFail = false, inherit = false } = {}) {
  const r = spawnSync('npx', ['wrangler', ...args], {
    encoding: 'utf8',
    stdio: inherit ? 'inherit' : 'pipe',
    shell: process.platform === 'win32',
  });
  const out = `${r.stdout || ''}${r.stderr || ''}`;
  if (r.status !== 0 && !allowFail) {
    console.error(out);
    console.error(`\n✗ "wrangler ${args.join(' ')}" failed. Fix the error above, then run "npm run setup" again.`);
    process.exit(1);
  }
  return { ok: r.status === 0, out, stdout: r.stdout || '' };
}

// Pull the JSON array out of wrangler's output, skipping lines like "▲ [WARNING] …".
function jsonFrom(text) {
  const starts = [...text.matchAll(/^\s*\[/gm)].map((m) => text.indexOf('[', m.index));
  for (const start of starts) {
    for (let end = text.lastIndexOf(']'); end > start; end = text.lastIndexOf(']', end - 1)) {
      try {
        const v = JSON.parse(text.slice(start, end + 1));
        if (Array.isArray(v)) return v;
      } catch { /* try a shorter slice */ }
    }
  }
  return [];
}

const step = (msg) => console.log(`\n→ ${msg}`);

step('Checking you are logged in to Cloudflare');
const who = wrangler(['whoami'], { allowFail: true });
if (!who.ok || /not authenticated|You are not logged in/i.test(who.out)) {
  console.log('  You are not logged in. Run "npx wrangler login" first, then "npm run setup" again.');
  process.exit(1);
}

step(`Database (D1) "${DB}"`);
let db = jsonFrom(wrangler(['d1', 'list', '--json']).stdout).find((d) => d.name === DB);
if (!db) {
  wrangler(['d1', 'create', DB]);
  db = jsonFrom(wrangler(['d1', 'list', '--json']).stdout).find((d) => d.name === DB);
}
const dbId = db && (db.uuid || db.database_id || db.id);
if (!dbId) {
  console.error('  Could not find the database id. Run "npx wrangler d1 list" and paste the id into wrangler.toml by hand.');
  process.exit(1);
}
toml = toml.replace(/database_id\s*=\s*"[^"]*"/, `database_id = "${dbId}"`);
fs.writeFileSync(tomlUrl, toml);
console.log(`  Using ${dbId} (saved to wrangler.toml)`);

step(`File storage (R2) "${BUCKET}"`);
const buckets = wrangler(['r2', 'bucket', 'list'], { allowFail: true });
if (!new RegExp(`\\b${BUCKET}\\b`).test(buckets.out)) {
  const made = wrangler(['r2', 'bucket', 'create', BUCKET], { allowFail: true });
  if (!made.ok && !/already exists/i.test(made.out)) {
    console.error(made.out);
    console.error('\n  R2 needs switching on once: Cloudflare dashboard → R2 Object Storage → enable it (the free tier is enough).');
    console.error('  Then run "npm run setup" again.');
    process.exit(1);
  }
}
console.log('  Ready');

if (process.argv.includes('--git')) {
  console.log(`
✓ Database and bucket are ready, and wrangler.toml has the database id.
  Commit and push wrangler.toml, then connect the repo in the Cloudflare dashboard
  (see "Deploying from GitHub" in the README).
`);
  process.exit(0);
}

step(`Pages project "${project}"`);
const projects = wrangler(['pages', 'project', 'list'], { allowFail: true });
if (!new RegExp(`(^|[\\s│|])${project}([\\s│|]|$)`, 'm').test(projects.out)) {
  wrangler(['pages', 'project', 'create', project, '--production-branch', 'main']);
}
console.log('  Ready');

step('Deploying');
wrangler(['pages', 'deploy', '--branch', 'main', '--commit-dirty=true'], { inherit: true });

console.log(`
✓ Done. Open the pages.dev address printed above.
  The first person to open it creates the owner account.
  Then go to Settings → People → "Make an invite link" for your partner.

  Next time you change something, deploy with:  npm run deploy
`);
