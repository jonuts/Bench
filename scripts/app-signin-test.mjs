// iOS app Google sign-in hand-off: /api/auth/app trades a one-time code plus its PKCE verifier
// for a session, once. Seeds the code straight into the local database, so run it against
// `wrangler pages dev` started in this folder (same .wrangler/state):
//   npx wrangler pages dev --port 8807 --binding LOG_LOGIN_CODES=1 ; BASE=http://localhost:8807 node scripts/app-signin-test.mjs
import { execFileSync } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
const B = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const sql = (q) => execFileSync('npx', ['wrangler', 'd1', 'execute', 'bench-db', '--local', '--json', '--command', q], { encoding: 'utf8' });
const sha = (s) => createHash('sha256').update(s).digest('hex');
const b64u = (buf) => buf.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

async function call(method, path, body, cookie = '') {
  const r = await fetch(B + '/api' + path, { method, redirect: 'manual', headers: { 'x-bench': '1', cookie, ...(body ? { 'content-type': 'application/json' } : {}) }, body: body ? JSON.stringify(body) : undefined });
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { status: r.status, j, cookie: (r.headers.get('set-cookie') || '').split(';')[0], location: r.headers.get('location') };
}

const email = `app${Date.now()}@example.com`;
const code0 = (await call('POST', '/signup/code', { email })).j;
const su = await call('POST', '/signup', { name: 'App', email, code: code0.dev_code, workspace_name: 'App ws' });
const userId = su.j.user.id;

const seed = (verifier, { ttl = 120 } = {}) => {
  const code = randomBytes(24).toString('hex');
  const challenge = b64u(createHash('sha256').update(verifier).digest());
  sql(`INSERT INTO app_logins (code_hash, user_id, challenge, next, expires_at) VALUES ('${sha(code)}', ${userId}, '${challenge}', '/#/t/1?ws=1', '${new Date(Date.now() + ttl * 1000).toISOString()}')`);
  return code;
};
const verifier = 'v'.repeat(20) + randomBytes(20).toString('hex');

let code = seed(verifier);
let r = await call('POST', '/auth/app', { code, verifier: verifier + 'x' });
ok(r.status === 400, 'a wrong verifier is refused');
r = await call('POST', '/auth/app', { code, verifier });
ok(r.status === 400, 'and the code is spent by that one try');

code = seed(verifier);
r = await call('POST', '/auth/app', { code, verifier });
ok(r.status === 200 && r.j.user?.email === email && r.j.next === '/#/t/1?ws=1', 'right code and verifier sign in and return where to go');
ok(/^bench_sid=/.test(r.cookie), 'and set a session cookie');
ok((await call('GET', '/session', null, r.cookie)).j.user?.id === userId, 'the cookie is a working session');
ok((await call('POST', '/auth/app', { code, verifier })).status === 400, 'a used code can’t be used again');

code = seed(verifier, { ttl: -5 });
ok((await call('POST', '/auth/app', { code, verifier })).status === 400, 'an expired code is refused');

ok((await call('GET', '/auth/google?intent=login&app=short')).status >= 400, 'a malformed app challenge is refused before Google');

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
