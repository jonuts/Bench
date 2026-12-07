// Rate limits: sign-in codes (per address and 80 a day in all), code guesses (per address and
// 20 wrong a day per email), uploads and app registration.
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

// 5 and 6 come from other addresses (local wrangler takes cf-connecting-ip from the request;
// Cloudflare sets it in production), as a bot net would: 'local' is used up by 1 and 3.
const from = async (ip, path, body) => {
  const res = await fetch(BASE + '/api' + path, { method: 'POST', headers: { 'x-bench': '1', 'content-type': 'application/json', 'cf-connecting-ip': ip }, body: JSON.stringify(body) });
  return { status: res.status, data: await res.json().catch(() => ({})), headers: res.headers };
};
let sent = codes.filter((r) => r.status === 200).length;
const codeFor = async (path, email) => { const r = await from('10.5.0.1', path, { email }); if (r.status === 200) sent++; return r.data.dev_code; };

// 5. Wrong codes: 20 a day per email, across codes and addresses; right codes don't count.
const V = 'victim@example.com';
let wrong = [];
for (let k = 0; k < 4; k++) {
  await codeFor('/signup/code', V);
  for (let i = 0; i < (k < 3 ? 5 : 4); i++) wrong.push((await from(`10.6.0.${k}`, '/signup', { email: V, code: '000000', workspace_name: 'V' })).status);
}
ok(wrong.length === 19 && wrong.every((s) => s === 400), '19 wrong codes for one email get "not right" (400)');
const right = await from('10.6.1.1', '/signup', { name: 'V', email: V, code: await codeFor('/signup/code', V), workspace_name: 'V' });
ok(right.status === 200, 'the right code still works after 19 wrong ones');
await codeFor('/login/code', V);
ok((await from('10.6.1.2', '/login/verify', { email: V, code: '000000' })).status === 400, 'the right code didn’t count: wrong code 20 is still "not right"');
const over = await from('10.6.1.3', '/login/verify', { email: V, code: '000000' });
ok(over.status === 429 && /tomorrow/.test(over.data.error), 'wrong code 21 is refused (429) and says to try tomorrow');
ok((await from('10.6.1.4', '/login/verify', { email: V, code: '111111' })).status === 429, 'after that the email is locked out of codes for the day');

// 6. Code emails: 80 a day for everyone, even from many addresses at once.
const burst = await Promise.all(Array.from({ length: 90 - sent }, (_, i) => from(`10.7.${i >> 8}.${i & 255}`, '/signup/code', { email: `all${i}@example.com` })));
const okCount = burst.filter((r) => r.status === 200).length;
ok(sent + okCount === 80, `exactly 80 code emails a day in all, even in parallel (got ${sent + okCount})`);
const shut = burst.find((r) => r.status === 429);
ok(shut && /all the sign-in emails/.test(shut.data.error) && /tomorrow/.test(shut.data.error) && shut.headers.get('retry-after'), 'then 429 says try tomorrow, with Retry-After');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
