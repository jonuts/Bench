// Tests the in-app "Send feedback" (POST /api/feedback). Run against a fresh local database:
//   npx wrangler pages dev --port 8806 --binding LOG_LOGIN_CODES=1 --binding FEEDBACK_WORKSPACE_ID=1
//   BASE=http://localhost:8806 node scripts/feedback-test.mjs
const BASE = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };

function client() {
  let cookie = '';
  let ws = null;
  const call = async (method, path, body) => {
    const res = await fetch(BASE + '/api' + path, {
      method, headers: { 'x-bench': '1', ...(body && !(body instanceof FormData) ? { 'content-type': 'application/json' } : {}), ...(cookie ? { cookie } : {}), ...(ws ? { 'x-bench-workspace': String(ws) } : {}) },
      body: body === undefined ? undefined : body instanceof FormData ? body : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  return { call, post: (p, b) => call('POST', p, b), get: (p) => call('GET', p), setWs: (x) => { ws = x; } };
}

const A = client();
let s = await A.get('/session');
if (s.data.needs_setup) {
  const c = await A.post('/setup/code', { email: 'owner@example.com' });
  s = await A.post('/setup', { name: 'Owner', email: 'owner@example.com', code: c.data.dev_code, workspace_name: 'Ours', site_url: 'https://example.com' });
} else {
  const c = await A.post('/login/code', { email: 'owner@example.com' });
  s = await A.post('/login/verify', { email: 'owner@example.com', code: c.data.dev_code });
}
A.setWs(s.data.workspace.id);
ok(s.data.feedback_enabled === true, 'session says feedback is on (set FEEDBACK_WORKSPACE_ID to the owner workspace id)');

// an outsider with a workspace of their own
const J = client();
let code = await J.post('/signup/code', { email: 'jane@x.example' });
const su = await J.post('/signup', { email: 'jane@x.example', code: code.data.dev_code, name: 'Jane', workspace_name: 'Janes' });
ok(su.status === 200 && su.data.workspace.name === 'Janes', 'outsider signed up');
J.setWs(su.data.workspace.id);

const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (c) => c.charCodeAt(0));
const form = (fields, shot) => {
  const fd = new FormData();
  for (const [k, v] of Object.entries(fields)) fd.append(k, v);
  if (shot) fd.append('screenshot', new Blob([png], { type: 'image/png' }), 'shot.png');
  return fd;
};

const anon = await client().post('/feedback', form({ message: 'hi' }));
ok(anon.status === 401, 'signed-out refused');
let r = await J.post('/feedback', form({ message: '  ' }));
ok(r.status === 400, 'empty message refused');
r = await J.post('/feedback', form({ message: 'The board is confusing\nmore detail', page_url: 'https://bench.example/#/tickets?q=x', name: 'Mallory', email: 'mallory@evil.example' }, true));
ok(r.status === 200 && r.data.ok, 'feedback sent by a non-member');

const list = await A.get('/tickets?q=' + encodeURIComponent('kind:feedback'));
const tk = (list.data.tickets || list.data.items || []).find((t) => t.title === 'The board is confusing');
ok(!!tk, 'ticket appears in the operator workspace');
if (tk) {
  const t = (await A.get('/tickets/' + tk.number)).data;
  ok(t.ticket.kind === 'feedback' && t.ticket.status === 'new' && t.ticket.reporter === 'Jane <jane@x.example>', 'reporter comes from the account, not the form');
  ok(/in-app feedback/.test(t.ticket.body) && /Janes/.test(t.ticket.body) && !/mallory/i.test(t.ticket.body), 'attributed in the body');
  ok(t.ticket.page_url === 'https://bench.example/#/tickets?q=x' && t.ticket.created_by === null, 'page url kept; no creator');
  ok(t.files.length === 1, 'screenshot attached');
}
const inbox = await A.get('/inbox');
ok(inbox.data.items.some((n) => n.kind === 'feedback'), 'operator notified');
// meta that isn't an object counts as none (sent by the operator, so Jane's rate limit is untouched)
for (const meta of ['null', '5', '[]']) {
  r = await A.post('/feedback', form({ message: 'meta ' + meta, meta }));
  ok(r.status === 200 && r.data.ok, `meta=${meta} accepted`);
}

// not a member
J.setWs(s.data.workspace.id);
const peek = await J.get('/tickets');
const janeTickets = (peek.data.tickets || peek.data.items || []);
ok(!janeTickets.some((t) => t.title === 'The board is confusing'), 'sender cannot read the operator workspace');
const sess = await J.get('/session');
ok(sess.data.workspaces.length === 1, 'sender is not a member of it');

// rate limit: 10 an hour (one used above)
J.setWs(su.data.workspace.id);
let last;
for (let i = 0; i < 10; i++) last = await J.post('/feedback', form({ message: 'spam ' + i }));
ok(last.status === 429, 'rate limited');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
