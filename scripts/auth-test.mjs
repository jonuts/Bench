// Tests passwordless sign-in (email codes). Run against a fresh local database:
//   npx wrangler pages dev --binding LOG_LOGIN_CODES=1
// then `npm run test:auth`. LOG_LOGIN_CODES only works on localhost: codes
// come back in the response instead of by email.
const BASE = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };

function client() {
  let cookie = '';
  const call = async (method, path, body) => {
    const res = await fetch(BASE + '/api' + path, {
      method, headers: { 'x-bench': '1', 'content-type': 'application/json', ...(cookie ? { cookie } : {}) },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    return { status: res.status, data: await res.json().catch(() => ({})) };
  };
  return { call, post: (p, b) => call('POST', p, b), get: (p) => call('GET', p), cookie: () => cookie };
}

const A = client();
let r = await A.get('/session');
ok(r.data.needs_setup && r.data.auth.email && !r.data.auth.password, 'fresh server: setup needed, codes on, passwords off');
ok((await A.post('/login', { email: 'x@y.z', password: 'whatever1' })).status === 400, 'password login refused');

// setup
r = await A.post('/setup/code', { email: 'Owner@Example.com' });
ok(r.data.sent && /^\d{6}$/.test(r.data.dev_code), 'setup code sent');
const wrong = await A.post('/setup', { name: 'Owner', email: 'owner@example.com', code: '000000' });
ok(wrong.status === 400 && /isn’t right/.test(wrong.data.error), 'wrong code refused');
r = await A.post('/setup', { name: 'Owner', email: 'owner@example.com', code: r.data.dev_code, workspace_name: 'Lug to Lug' });
ok(r.status === 200 && r.data.user.email === 'owner@example.com' && r.data.workspace.name === 'Lug to Lug', 'owner created with code');
ok((await A.post('/setup/code', { email: 'z@z.zz' })).status === 403, 'setup can’t run twice');

// login with code in a new browser
const B = client();
r = await B.post('/login/code', { email: 'owner@example.com' });
const code = r.data.dev_code;
ok(/^\d{6}$/.test(code), 'login code sent');
r = await B.post('/login/code', { email: 'nobody@example.com' });
ok(r.data.sent && !r.data.dev_code, 'unknown email: same answer, no code made');
for (let i = 0; i < 5; i++) await B.post('/login/verify', { email: 'owner@example.com', code: '111111' });
r = await B.post('/login/verify', { email: 'owner@example.com', code });
ok(r.status === 400 && /Too many/.test(r.data.error), 'locked after 5 wrong tries');
r = await B.post('/login/code', { email: 'owner@example.com' });
r = await B.post('/login/verify', { email: ' OWNER@example.com ', code: r.data.dev_code.slice(0, 3) + ' ' + r.data.dev_code.slice(3) });
ok(r.status === 200 && r.data.user.email === 'owner@example.com', 'login with code (spaces and case forgiven)');
const again = await client().post('/login/verify', { email: 'owner@example.com', code: '123456' });
ok(again.status === 400, 'used code can’t be reused');

// invite: new person
const inv = await A.post('/invites');
const token = inv.data.url.split('/invite/')[1];
const C = client();
r = await C.get('/invite/' + token);
ok(r.data.kind === 'invite' && r.data.auth.email, 'invite info');
r = await C.post(`/invite/${token}/code`, { email: 'dana@example.com' });
ok(r.data.dev_code && r.data.existing === false, 'invite code for a new person');
const noName = await C.post(`/invite/${token}`, { email: 'dana@example.com', code: r.data.dev_code });
ok(noName.status === 400 && /name/.test(noName.data.error), 'new person needs a name');
r = await C.post(`/invite/${token}/code`, { email: 'dana@example.com' });
r = await C.post(`/invite/${token}`, { email: 'dana@example.com', code: r.data.dev_code, name: 'Dana' });
ok(r.status === 200 && r.data.user.name === 'Dana' && r.data.workspace.name === 'Lug to Lug', 'joined with code');
ok((await C.get('/invite/' + token)).status === 404, 'invite used up');

// invite: existing person joins a second workspace without a name
const ws2 = await C.post('/workspaces', { name: 'Dana side project' });
const inv2 = await C.call('POST', `/invites?ws=${ws2.data.workspace.id}`, undefined);
const t2 = inv2.data.url.split('/invite/')[1];
const D = client();
r = await D.post(`/invite/${t2}/code`, { email: 'owner@example.com' });
ok(r.data.existing === true, 'existing account recognised');
r = await D.post(`/invite/${t2}`, { email: 'owner@example.com', code: r.data.dev_code });
ok(r.status === 200 && r.data.workspaces.length === 2, 'existing account joined second workspace: ' + JSON.stringify(r.data.workspaces?.map((w) => w.name)));

// passwords are off everywhere
ok((await A.call('PATCH', '/me', { current_password: 'x', new_password: 'password999' })).status === 400, 'password change refused');
const members = (await A.get('/session')).data.members;
const dana = members.find((m) => m.name === 'Dana');
ok((await A.post(`/members/${dana.id}/reset`)).status === 400, 'reset links refused');

// google: not configured locally
r = await fetch(BASE + '/api/auth/google?intent=login', { redirect: 'manual' });
ok(r.status === 400, 'google start refused when not configured');
r = await fetch(BASE + '/api/auth/google/callback?state=x&code=y', { redirect: 'manual' });
ok(r.status === 302 && /#\/login\?error=/.test(r.headers.get('location')), 'bad google callback → back to login with error');

// connector Allow page with a code
const reg = await (await fetch(BASE + '/oauth/register', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'] }) })).json();
const params = { response_type: 'code', client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: 'a'.repeat(43), code_challenge_method: 'S256', state: 's' };
let res = await fetch(BASE + '/oauth/authorize?' + new URLSearchParams(params));
let html = await res.text();
let cookies = res.headers.getSetCookie().map((x) => x.split(';')[0]);
ok(html.includes('Email me a code') && !html.includes('type="password"'), 'connector page offers a code, no password');
const csrf = () => html.match(/name="csrf" value="([^"]+)"/)[1];
res = await fetch(BASE + '/oauth/authorize', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookies.join('; ') }, body: new URLSearchParams({ ...params, csrf: csrf(), action: 'send_code', email: 'dana@example.com' }) });
html = await res.text();
cookies = res.headers.getSetCookie().map((x) => x.split(';')[0]);
const dev = html.match(/dev: (\d{6})/)?.[1];
ok(html.includes('We emailed a 6-digit code') && dev, 'connector page: code step');
res = await fetch(BASE + '/oauth/authorize', { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookies.join('; ') }, body: new URLSearchParams({ ...params, csrf: csrf(), action: 'verify_code', email: 'dana@example.com', code: dev }) });
html = await res.text();
ok(html.includes('Connect Claude to Bench?') && html.includes('Dana'), 'connector page: signed in by code → Allow screen');

// self-serve sign-up (no invite): a new person gets an account and a first workspace
const N = client();
r = await N.post('/signup/code', { email: 'New.Person@Example.com' });
const sdev = r.data.dev_code;
ok(r.data.sent && /^\d{6}$/.test(sdev), 'sign-up code sent');
r = await N.post('/signup', { name: 'New Person', email: 'new.person@example.com', code: '000000', workspace_name: 'Nope' });
ok(r.status === 400, 'sign-up with a wrong code refused');
r = await N.post('/signup', { name: 'New Person', email: 'new.person@example.com', code: sdev, workspace_name: '   ' });
ok(r.status === 400 && /workspace/i.test(r.data.error), 'sign-up needs a workspace name');
const sdev2 = sdev; // …and that mistake didn’t use the code up
// the same code, sent by six requests at once, may only work once
const tries = await Promise.all(Array.from({ length: 6 }, () => client().post('/signup', { name: 'New Person', email: 'new.person@example.com', code: sdev2, workspace_name: 'Mine' })));
ok(tries.filter((x) => x.status === 200).length === 1, `one code, six simultaneous uses: ${tries.filter((x) => x.status === 200).length} worked`);
const won = tries.find((x) => x.status === 200);
ok(won && won.data.user.email === 'new.person@example.com' && won.data.workspace.name === 'Mine' && won.data.workspaces.length === 1, 'sign-up made the account and its first workspace');
r = await client().post('/signup', { name: 'New Person', email: 'new.person@example.com', code: sdev2, workspace_name: 'Again' });
ok(r.status === 400, 'a used sign-up code can’t be used again');

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
