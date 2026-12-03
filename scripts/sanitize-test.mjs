// Image markup is saved by one person and drawn in another's browser, so the server must clean it.
//   npx wrangler pages dev --binding LOG_LOGIN_CODES=1, then `npm run test:sanitize` (works on any local database).
const BASE = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };
let cookie = '';
const call = async (method, path, body, ws) => {
  const h = { 'x-bench': '1', ...(cookie ? { cookie } : {}), ...(ws ? { 'x-bench-workspace': String(ws) } : {}) };
  let payload;
  if (body instanceof FormData) payload = body; else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
  const res = await fetch(BASE + '/api' + path, { method, headers: h, body: payload });
  const sc = res.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const text = await res.text(); let data = {}; try { data = JSON.parse(text); } catch { /* */ }
  return { status: res.status, data, text };
};
const email = `san${Date.now()}@example.com`;
const { data: sent } = await call('POST', '/signup/code', { email });
const su = await call('POST', '/signup', { name: 'San', email, code: sent.dev_code, workspace_name: 'Sanitize' });
const ws = su.data.workspace.id;
const fd = new FormData();
fd.set('file', new Blob(['x'], { type: 'image/png' }), 'a.png'); fd.set('width', '100'); fd.set('height', '100');
const file = (await call('POST', '/files', fd, ws)).data.file;
const evil = [
  { t: 'pin', x: 10, y: 10, r: 13, n: '1</text><img src=x onerror=alert(1)>', note: 'hi', c: '#fff" onload="alert(1)' },
  { t: 'arrow', x1: 0, y1: 0, x2: 50, y2: 50, w: 4, c: 'red"/><script>alert(1)</script>' },
  { t: 'text', x: 5, y: 5, size: 20, text: '<img src=x onerror=alert(1)>', c: '#1c62c9' },
  { t: 'pen', pts: [[1, 2], ['<b>', 4], 'junk'], w: 3, c: '#14213a' },
  { t: 'script', x: 1 },
  { t: 'rect', x: 'NaN-not', y: 1, w: 5, h: 5, sw: 2, c: '#ffffff', evil: '<svg onload=alert(1)>' },
];
await call('PATCH', `/files/${file.number}`, { annotations: evil }, ws);
const back = (await call('GET', `/files/${file.number}`, undefined, ws)).data.file;
const saved = JSON.parse(back.annotations);
const raw = back.annotations;
ok(!/onerror|onload|<script|<svg|<img/i.test(raw.replace(/"text":"[^"]*"/, '').replace(/"note":"[^"]*"/, '')), 'no markup in anything but text and note fields');
ok(saved.every((s) => ['pin', 'arrow', 'rect', 'hl', 'pen', 'text'].includes(s.t)), 'unknown shape types are dropped');
ok(saved.every((s) => s.c === undefined || /^#[0-9a-f]{3,8}$/i.test(s.c)), 'every colour is hex');
const pinN = saved.find((s) => s.t === 'pin').n;
ok(pinN === undefined || typeof pinN === 'number', 'pin number is a number (or dropped)');
ok(!('evil' in saved.find((s) => s.t === 'rect')) && !('x' in saved.find((s) => s.t === 'rect')), 'unknown fields and non-numbers are dropped');
ok(saved.find((s) => s.t === 'pen').pts.every((p) => p.length === 2 && p.every(Number.isFinite)), 'pen points are number pairs');
const good = [{ t: 'pin', x: 10.5, y: 20, r: 13, n: 1, note: 'Fix <this>', c: '#e8590c' }];
await call('PATCH', `/files/${file.number}`, { annotations: good }, ws);
const again = JSON.parse((await call('GET', `/files/${file.number}`, undefined, ws)).data.file.annotations);
const sorted = (o) => JSON.stringify(Object.fromEntries(Object.entries(o).sort()));
ok(again.length === 1 && sorted(again[0]) === sorted(good[0]), 'normal markup is saved unchanged');
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
