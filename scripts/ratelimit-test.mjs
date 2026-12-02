// Rate limits: sign-in codes, code guesses, uploads and app registration.
// Run on a FRESH local database, and last: the limits are per address and per user,
// and they persist for 10–60 minutes, so other tests will trip them afterwards.
//   npx wrangler pages dev --binding LOG_LOGIN_CODES=1, then `npm run test:ratelimit`.
const BASE = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };
let cookie = '';
const call = async (method, path, body, raw) => {
  const h = { 'x-bench': '1', ...(cookie ? { cookie } : {}) };
  let payload;
  if (body instanceof FormData) payload = body; else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch((raw ? BASE : BASE + '/api') + path, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const text = await res.text(); let data = {}; try { data = JSON.parse(text); } catch { /* */ }
  return { status: res.status, data, text, headers: res.headers };
};

// 1. Asking for sign-in codes: 10 per address, then 429 with a wait time.
const codes = [];
for (let i = 0; i < 12; i++) codes.push(await call('POST', '/signup/code', { email: `rl${i}@example.com` }));
ok(codes.slice(0, 10).every((r) => r.status === 200), 'first 10 code requests from one address go through');
ok(codes[10].status === 429 && /Too many/.test(codes[10].data.error), '11th code request is refused (429)');
ok(!!codes[10].headers.get('retry-after'), '…with a Retry-After header');

// 2. Signed-in uploads: 40 per 10 minutes per person.
// (Sign-in itself is rate limited, so use the first code we got.)
const su = await call('POST', '/signup', { name: 'RL', email: 'rl0@example.com', code: codes[0].data.dev_code, workspace_name: 'RL' });
ok(su.status === 200, 'signed up with an early code');
const ws = su.data.workspace.id;
const up = async () => {
  const fd = new FormData(); fd.set('file', new Blob(['x'], { type: 'text/plain' }), 'a.txt');
  const h = { 'x-bench': '1', cookie, 'x-bench-workspace': String(ws) };
  const r = await fetch(BASE + '/api/files', { method: 'POST', headers: h, body: fd });
  return r;
};
const results = [];
for (let i = 0; i < 42; i++) results.push((await up()).status);
ok(results.slice(0, 40).every((s) => s === 200), 'first 40 uploads go through');
ok(results[40] === 429 && results[41] === 429, 'uploads past 40 in ten minutes are refused (429)');

// 3. Guessing codes: 60 attempts per address across all codes.
let last;
for (let i = 0; i < 62; i++) last = await call('POST', '/login/verify', { email: `nobody${i}@example.com`, code: '000000' });
ok(last.status === 429, 'code guesses from one address stop after 60');

// 4. Registering apps for the Claude connector: 20 per hour per address.
const reg = [];
for (let i = 0; i < 22; i++) reg.push((await call('POST', '/oauth/register', { client_name: 'x', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'none' }, true)).status);
ok(reg.slice(0, 20).every((s) => s === 201 || s === 200), 'first 20 app registrations go through');
ok(reg[20] === 429, 'the 21st is refused (429)');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
