// Invite by email, joining only the invited workspace, and Claude (the agent member) never counting as a person.
//   Without email set up:   npx wrangler pages dev --port 8801 --binding LOG_LOGIN_CODES=1
//                           BASE=http://localhost:8801 EXPECT_EMAIL=0 npm run test:members
//   With a stub for Resend: STUB_PORT=8891 npx wrangler pages dev --port 8801 --binding LOG_LOGIN_CODES=1 \
//                             --binding RESEND_API_KEY=test --binding "EMAIL_FROM=Bench <bench@toranify.com>" \
//                             --binding RESEND_URL=http://localhost:8891/emails
//                           BASE=http://localhost:8801 EXPECT_EMAIL=1 STUB_PORT=8891 npm run test:members
// Run on a fresh local database. Not safe to point at production: it creates real accounts.
import http from 'node:http';
const BASE = process.env.BASE || 'http://localhost:8788';
const EXPECT_EMAIL = process.env.EXPECT_EMAIL === '1';
const STUB_PORT = Number(process.env.STUB_PORT || 8891);
let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };

// A stand-in for Resend: remembers what it was asked to send.
const sent = [];
let stub = null;
if (EXPECT_EMAIL) {
  stub = http.createServer((req, res) => {
    let body = '';
    req.on('data', (d) => { body += d; });
    req.on('end', () => { sent.push({ auth: req.headers.authorization, ...JSON.parse(body || '{}') }); res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"id":"stub"}'); });
  });
  await new Promise((r) => stub.listen(STUB_PORT, r));
}

function client() {
  let cookie = '';
  const call = async (method, path, body, ws) => {
    const h = { 'x-bench': '1', ...(cookie ? { cookie } : {}), ...(ws ? { 'x-bench-workspace': String(ws) } : {}) };
    if (body !== undefined) h['content-type'] = 'application/json';
    const res = await fetch(BASE + '/api' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, data, text };
  };
  return { call, get: (p, ws) => call('GET', p, undefined, ws), post: (p, b = {}, ws) => call('POST', p, b, ws), del: (p, ws) => call('DELETE', p, undefined, ws) };
}
async function start(cl, kind, email, name, extra = {}) {
  const prefix = kind === 'setup' ? '/setup' : '/signup';
  const code = (await cl.post(prefix + '/code', { email })).data.dev_code;
  if (!code) throw new Error('no dev code: run wrangler with --binding LOG_LOGIN_CODES=1 on a fresh database');
  const r = await cl.post(prefix, { name, email, code, ...extra });
  if (r.status !== 200) throw new Error(`${kind} failed: ${r.status} ${r.text}`);
  return r.data;
}
async function join(cl, token, email, name) {
  const code = (await cl.post(`/invite/${token}/code`, { email })).data.dev_code;
  return cl.post(`/invite/${token}`, { email, name, code });
}

try {
  const A = client();
  const B = client();
  const sa = await start(A, 'setup', 'owner@example.com', 'Olive', { workspace_name: 'Alpha' });
  const wsA = sa.workspace.id;
  const wsB = (await A.post('/workspaces', { name: 'Beta' })).data.workspace.id;
  ok(wsA !== wsB, 'owner has two workspaces');

  // ---- #9: invite by email ----
  ok((await A.post('/invites', { email: 'not-an-email' }, wsA)).status === 400, 'bad email is refused');
  ok((await A.post('/invites', { email: 'owner@example.com' }, wsA)).status === 400, 'inviting someone already in the workspace is refused');
  ok((await A.post('/invites', { email: 'claude@agent.invalid' }, wsA)).status === 400, 'the agent address can’t be invited');

  const plain = await A.post('/invites', {}, wsA);
  ok(plain.status === 200 && /\/#\/invite\//.test(plain.data.url) && plain.data.emailed === undefined, 'no email: just a link, as before');
  ok(sent.length === 0, 'no email sent for a plain link');

  const inv = await A.post('/invites', { email: 'Dana@Example.com' }, wsA);
  ok(inv.status === 200 && /\/#\/invite\//.test(inv.data.url), 'invite by email still returns the link (copy-link stays)');
  ok(inv.data.email === 'dana@example.com', 'address is normalised');
  ok(inv.data.emailed === EXPECT_EMAIL && inv.data.email_configured === EXPECT_EMAIL,
    EXPECT_EMAIL ? 'emailed: true' : 'email not set up: emailed false, link shown instead');
  const token = inv.data.url.split('/invite/')[1];
  if (EXPECT_EMAIL) {
    const m = sent[0] || {};
    ok(sent.length === 1 && m.to?.[0] === 'dana@example.com', 'stub got one email to the invitee');
    ok(/toranify\.com/.test(m.from || ''), 'sent from the configured sender: ' + m.from);
    ok(m.auth === 'Bearer test', 'uses the Resend key');
    ok((m.html || '').includes(inv.data.url) && (m.text || '').includes(inv.data.url), 'email carries the invite link');
    ok(/Olive/.test(m.subject) && /Alpha/.test(m.subject), 'subject names the inviter and workspace: ' + m.subject);
  }

  // Joining adds them to that workspace only.
  await A.post('/tickets', { title: 'Only in Beta' }, wsB);
  const joined = await join(B, token, 'dana@example.com', 'Dana');
  ok(joined.status === 200, 'invitee joined with the emailed link');
  ok(JSON.stringify(joined.data.workspaces.map((w) => w.id)) === JSON.stringify([wsA]), 'invitee is in Alpha only');
  const peek = await B.get('/tickets?q=', wsB);
  const sess = await B.get('/session', wsB);
  ok(sess.data.workspace.id === wsA, 'asking for Beta falls back to Alpha');
  ok(!JSON.stringify(peek.data).includes('Only in Beta'), 'invitee can’t see Beta’s tickets');
  ok((await join(client(), token, 'eve@example.com', 'Eve')).status === 404, 'the link works once');

  // ---- #10: Claude is not a member or seat ----
  const members = (await A.get('/session', wsA)).data.members;
  const claude = members.find((m) => m.kind === 'agent');
  const people = members.filter((m) => m.kind !== 'agent');
  ok(Boolean(claude) && people.length === 2, `Claude is listed (assignable) but only 2 of ${members.length} members are people`);
  ok((await A.post('/invites', { email: 'dana@example.com' }, wsA)).status === 400, 'Dana now counts as already in');

  // A spec is agreed when every person has signed; Claude has no say.
  const spec = (await A.post('/specs', { title: 'Two people', body: 'x' }, wsA)).data.spec;
  const v = spec.version;
  await A.post(`/specs/${spec.number}/signoff`, { version: v }, wsA);
  ok((await A.get(`/specs/${spec.number}`, wsA)).data.spec.status !== 'agreed', 'one of two people signed: not agreed yet');
  await B.post(`/specs/${spec.number}/signoff`, { version: v }, wsA);
  ok((await A.get(`/specs/${spec.number}`, wsA)).data.spec.status === 'agreed', 'both people signed: agreed without waiting for Claude');

  // Removing the last person leaves no seat for Claude: a solo workspace is still one person.
  const solo = (await A.get('/session', wsB)).data.members;
  ok(solo.filter((m) => m.kind !== 'agent').length === 1 && solo.some((m) => m.kind === 'agent'), 'solo workspace: one person plus Claude');
  const solo1 = (await A.post('/specs', { title: 'Solo', body: 'y' }, wsB)).data.spec;
  await A.post(`/specs/${solo1.number}/signoff`, { version: solo1.version }, wsB);
  ok((await A.get(`/specs/${solo1.number}`, wsB)).data.spec.status === 'agreed', 'solo owner signing agrees the spec');

  // Removing Claude doesn't change person counts either.
  const rm = await A.del(`/members/${claude.id}`, wsA);
  ok(rm.status === 200 && rm.data.members.filter((m) => m.kind !== 'agent').length === 2, 'removing Claude leaves both people');
  const first = (await A.get('/session', wsA)).data;
  ok(first.user.id !== claude.id, 'Claude never becomes the signed-in user');
} catch (e) {
  fails++;
  console.log('FAIL', e.message);
} finally {
  stub?.close();
}
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
