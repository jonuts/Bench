// Tests the feedback button endpoints and self-serve sign-up. Run against a
// fresh local database started with:  npx wrangler pages dev --binding LOG_LOGIN_CODES=1
const BASE = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };

function client() {
  let cookie = '';
  let ws = null;
  const call = async (method, path, body) => {
    const res = await fetch(BASE + '/api' + path, {
      method, headers: { 'x-bench': '1', 'content-type': 'application/json', ...(cookie ? { cookie } : {}), ...(ws ? { 'x-bench-workspace': String(ws) } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  return { call, post: (p, b) => call('POST', p, b), get: (p) => call('GET', p), patch: (p, b) => call('PATCH', p, b), setWs: (x) => { ws = x; } };
}

// owner via setup (or sign in if the database already has people)
const A = client();
let s = await A.get('/session');
if (s.data.needs_setup) {
  const c = await A.post('/setup/code', { email: 'owner@example.com' });
  s = await A.post('/setup', { name: 'Owner', email: 'owner@example.com', code: c.data.dev_code, workspace_name: 'Lug to Lug', site_url: 'https://microbrands.store' });
} else {
  const c = await A.post('/login/code', { email: 'owner@example.com' });
  s = await A.post('/login/verify', { email: 'owner@example.com', code: c.data.dev_code });
}
const wsId = s.data.workspace.id;
A.setWs(wsId);

// widget settings
let w = await A.get('/widget');
ok(w.data.settings.enabled === false && w.data.settings.origins.includes('https://microbrands.store'), 'off by default; own site allowed');
w = await A.patch('/widget', { enabled: true, origins: ['staging.microbrands.store', 'http://localhost:9000'], label: 'Feedback' });
ok(w.data.key?.startsWith('fb_') && w.data.settings.enabled, 'turned on, key made');
ok(w.data.settings.origins.includes('https://staging.microbrands.store') && w.data.settings.origins.includes('http://localhost:9000'), 'origins normalised');
const bad = await A.patch('/widget', { origins: ['not a site!!'] });
ok(bad.status === 400, 'bad origin refused');
const key = w.data.key;

const cfg = (origin) => fetch(`${BASE}/api/widget/${key}/config`, { headers: origin ? { origin } : {} }).then(async (r) => ({ r, d: await r.json() }));
let r = await cfg('https://microbrands.store');
ok(r.d.ok && r.d.label === 'Feedback' && r.r.headers.get('access-control-allow-origin') === 'https://microbrands.store', 'config for allowed site, CORS echoes origin');
r = await cfg('https://evil.example');
ok(!r.d.ok && /allowed list/.test(r.d.reason), 'other sites refused');
r = await fetch(`${BASE}/api/widget/fb_nope/config`, { headers: { origin: 'https://microbrands.store' } }).then((x) => x.json());
ok(!r.ok, 'unknown key');
const pre = await fetch(`${BASE}/api/widget/${key}/feedback`, { method: 'OPTIONS', headers: { origin: 'https://microbrands.store', 'access-control-request-method': 'POST' } });
ok(pre.status === 204 && pre.headers.get('access-control-allow-origin') === 'https://microbrands.store', 'preflight');

// send feedback
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const send = (origin, fields, withShot = true) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (withShot) { fd.append('screenshot', new Blob([png], { type: 'image/png' }), 'shot.png'); fd.append('width', '1'); fd.append('height', '1'); }
  return fetch(`${BASE}/api/widget/${key}/feedback`, { method: 'POST', body: fd, headers: { origin, 'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1' } })
    .then(async (x) => ({ status: x.status, d: await x.json(), cors: x.headers.get('access-control-allow-origin') }));
};
let f = await send('https://evil.example', { message: 'hi' });
ok(f.status === 403, 'post from other site refused');
f = await send('https://microbrands.store', { message: '' });
ok(f.status === 400, 'empty message refused');
f = await send('https://microbrands.store', { message: 'hi', website: 'spam.com' });
ok(f.status === 200 && !f.d.number, 'honeypot silently dropped');
f = await send('https://microbrands.store', {
  message: 'The price wraps on my phone\nSecond line of detail', name: 'Avi Visitor', email: 'avi@example.com',
  page_url: 'https://microbrands.store/brands/lorier', page_title: 'Lorier · microbrands', meta: JSON.stringify({ viewport: '390×844', dpr: 3, lang: 'he-IL', errors: ['TypeError: x is undefined'] }),
});
ok(f.status === 200 && f.d.number > 0 && f.cors === 'https://microbrands.store', 'feedback accepted as #' + f.d.number);
const t = await A.get('/tickets/' + f.d.number);
const tk = t.data.ticket;
ok(tk.kind === 'feedback' && tk.status === 'new' && tk.source === 'widget' && tk.reporter === 'Avi Visitor <avi@example.com>', 'ticket fields');
ok(tk.title === 'The price wraps on my phone' && tk.page_url === 'https://microbrands.store/brands/lorier', 'title from first line; page url');
ok(/Safari 18 on iPhone · window 390×844 @3x · he-IL/.test(tk.body) && /TypeError: x is undefined/.test(tk.body), 'body has browser and errors');
ok(t.data.files.length === 1 && t.data.files[0].content_type === 'image/png', 'screenshot attached');
const raw = await A.call('GET', `/files/${t.data.files[0].number}/raw`);
ok(raw.status === 200 || raw.status === 0, 'screenshot readable by member');
const inbox = await A.get('/inbox');
ok(inbox.data.items.some((n) => n.kind === 'feedback' && n.number === f.d.number), 'owner notified in inbox');
const act = await A.get('/activity');
ok(act.data.items.some((a) => a.user_id === null && JSON.parse(a.data).via === 'feedback'), 'activity entry from visitor');
f = await send('https://microbrands.store', { message: 'No screenshot this time', meta: 'null' }, false);
ok(f.status === 200, 'feedback without screenshot (and meta=null)');
// meta that isn't an object counts as none (these two use the last of the 10 sends per IP)
for (const meta of ['5', '[]']) {
  f = await send('https://microbrands.store', { message: 'meta ' + meta, meta }, false);
  ok(f.status === 200 && f.d.number > 0, `meta=${meta} accepted`);
}
// thumbs: only a small PNG/JPEG/WebP is kept; anything else just means "no thumb"
for (const [label, blob, want] of [
  ['good thumb', new Blob([png], { type: 'image/jpeg' }), 1],
  ['thumb over 1 MB', new Blob([new Uint8Array(1024 * 1024 + 1)], { type: 'image/jpeg' }), 0],
  ['svg thumb', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], { type: 'image/svg+xml' }), 0],
  ['html thumb', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 0],
]) {
  f = await send('https://microbrands.store', { message: label, thumb: blob });
  const tf = f.status === 200 && (await A.get('/tickets/' + f.d.number)).data.files[0];
  ok(tf && tf.has_thumb === want, `${label}: accepted, has_thumb ${want}`);
  const th = tf && await A.call('GET', `/files/${tf.number}/thumb`);
  ok(th?.status === 200, `${label}: thumb URL serves an image, not "File data missing"`);
}
await A.patch('/widget', { enabled: false });
f = await send('https://microbrands.store', { message: 'off now' });
ok(f.status === 403, 'switched off → refused');
await A.patch('/widget', { enabled: true });
const old = key;
const rot = await A.patch('/widget', { rotate: true });
ok(rot.data.key !== old, 'new key');
r = await fetch(`${BASE}/api/widget/${old}/config`, { headers: { origin: 'https://microbrands.store' } }).then((x) => x.json());
ok(!r.ok, 'old key stops working');

// sign-up
const N = client();
let ss = await N.get('/session');
ok(ss.data.auth.signup === true, 'sign-up open');
let code = await N.post('/signup/code', { email: 'newteam@example.com' });
ok(/^\d{6}$/.test(code.data.dev_code), 'sign-up code sent');
let su = await N.post('/signup', { email: 'newteam@example.com', code: code.data.dev_code, name: 'New Person', workspace_name: '' });
ok(su.status === 400, 'needs a workspace name');
code = await N.post('/signup/code', { email: 'newteam@example.com' });
su = await N.post('/signup', { email: 'newteam@example.com', code: code.data.dev_code, name: 'New Person', workspace_name: 'Acme', site_url: 'https://acme.example' });
ok(su.status === 200 && su.data.workspace.name === 'Acme' && su.data.workspace.role === 'owner' && su.data.workspaces.length === 1, 'signed up: new account owns Acme only');
const tpl = await N.get('/templates');
ok(tpl.data.templates.length === 3, 'new workspace has templates');
// existing person signs up again → gets another workspace
code = await N.post('/signup/code', { email: 'owner@example.com' });
su = await N.post('/signup', { email: 'owner@example.com', code: code.data.dev_code, workspace_name: 'Owner side project' });
ok(su.status === 200 && su.data.workspaces.length >= 2 && su.data.user.name === 'Owner', 'existing account gets a second workspace');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
