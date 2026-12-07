// Deleting your own account: workspaces where you're the only person go with everything in them; shared ones
// live on (ownership passes to the earliest-joined member) with what you wrote still readable; your session and
// API tokens stop working; the email can sign up again and sees none of the old data. Cookie sessions only.
//   npx wrangler pages dev --binding LOG_LOGIN_CODES=1 --binding ADMIN_EMAILS=admin-acct@example.com   (fresh local database)
//   npm run test:account-delete
// ADMIN_EMAIL (default admin-acct@example.com) must match ADMIN_EMAILS for the "only administrator" check; set it to
// "" to skip that check. Set DB_FILE to the local D1 sqlite file (.wrangler/state/v3/d1/miniflare-D1DatabaseObject/*.sqlite)
// to also check the rows. Not safe to point at production: it creates and deletes accounts.
const BASE = process.env.BASE || 'http://localhost:8788';
const ADMIN_EMAIL = process.env.ADMIN_EMAIL ?? 'admin-acct@example.com';
let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };
const stamp = Date.now();

function client() {
  let cookie = '';
  const call = async (method, path, body, { ws, token, noHeader } = {}) => {
    const h = { ...(noHeader ? {} : { 'x-bench': '1' }), ...(cookie && !token ? { cookie } : {}), ...(ws ? { 'x-bench-workspace': String(ws) } : {}),
      ...(token ? { authorization: `Bearer ${token}` } : {}) };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(BASE + '/api' + path, { method, headers: h, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, data, text, setCookie: sc };
  };
  return {
    get: (p, o) => call('GET', p, undefined, o), post: (p, b = {}, o) => call('POST', p, b, o), del: (p, b, o) => call('DELETE', p, b, o),
    get cookie() { return cookie; }, set cookie(v) { cookie = v; },
  };
}
async function signUp(cl, email, name, workspace_name) {
  const sent = await cl.post('/signup/code', { email });
  if (!sent.data.dev_code) throw new Error(`no dev code for ${email}: ${sent.status} ${sent.text} (run wrangler with --binding LOG_LOGIN_CODES=1)`);
  const r = await cl.post('/signup', { name, email, code: sent.data.dev_code, workspace_name });
  if (r.status !== 200) throw new Error(`signup failed for ${email}: ${r.status} ${r.text}`);
  return r.data;
}
async function joinVia(owner, ws, cl, email, name) {
  const inv = (await owner.post('/invites', {}, { ws })).data;
  const token = inv.url.split('/invite/')[1];
  const code = (await cl.post(`/invite/${token}/code`, { email })).data.dev_code;
  return cl.post(`/invite/${token}`, { email, name, code });
}

const ann = client();   // deletes her account
const ben = client();   // shares a workspace with her
const anon = client();
const annEmail = `ann${stamp}@example.com`;

const sa = await signUp(ann, annEmail, 'Ann Leaving', 'Ann Solo');
const solo = sa.workspace.id;
const shared = (await ann.post('/workspaces', { name: 'Shared Co' })).data.workspace.id;
const sb = await signUp(ben, `ben${stamp}@example.com`, 'Ben Staying', 'Ben own');
ok((await joinVia(ann, shared, ben, `ben${stamp}@example.com`, 'Ben Staying')).status === 200, 'Ben joined Ann’s shared workspace');
const benId = sb.user.id;
const annId = sa.user.id;

// Content in both.
const soloT = (await ann.post('/tickets', { title: 'SOLO secret ticket' }, { ws: solo })).data.ticket;
await ann.post('/comments', { parent_type: 'ticket', parent_id: soloT.id, body: 'SOLO comment' }, { ws: solo });
const fd = new FormData();
fd.set('file', new Blob(['solo file'], { type: 'text/plain' }), 'f.txt');
fd.set('parent_type', 'ticket'); fd.set('parent_id', String(soloT.id));
const soloFile = (await ann.post('/files', fd, { ws: solo })).data.file;
const sharedT = (await ann.post('/tickets', { title: 'SHARED ticket by Ann', assignee_id: benId }, { ws: shared })).data.ticket;
await ann.post('/comments', { parent_type: 'ticket', parent_id: sharedT.id, body: 'SHARED comment by Ann' }, { ws: shared });
ok(soloT && sharedT && soloFile, 'Ann made tickets, comments and a file');
const tok = (await ann.post('/tokens', { name: 'script' })).data.token;
ok((await ann.get('/tickets', { ws: shared, token: tok })).status === 200, 'her API token works before');

// ---- who may call it ----
ok((await anon.del('/account', { confirm_email: annEmail })).status === 401, 'not signed in: 401');
const byToken = await ann.del('/account', { confirm_email: annEmail }, { token: tok });
ok(byToken.status === 403, `an API token can’t delete the account (got ${byToken.status})`);
ok((await ann.get('/account/delete-info', { token: tok })).status === 403, 'an API token can’t read the delete plan either');
ok((await ann.del('/account', { confirm_email: annEmail }, { noHeader: true })).status === 403, 'cookie without the X-Bench header (CSRF) is refused');
ok((await ann.del('/account', {})).status === 400, 'no email typed: 400');
ok((await ann.del('/account', { confirm_email: 'someone@example.com' })).status === 400, 'wrong email: 400');
ok((await ann.get('/session')).data.user?.id === annId, 'still signed in after the refusals');

// ---- the plan ----
const plan = await ann.get('/account/delete-info');
const act = (id) => plan.data.workspaces?.find((w) => w.id === id);
ok(plan.status === 200 && act(solo)?.action === 'delete' && act(shared)?.action === 'handover' && act(shared)?.new_owner === 'Ben Staying',
  'delete-info: solo workspace deleted, shared one handed to Ben: ' + JSON.stringify(plan.data.workspaces));

// ---- the delete ----
const oldCookie = ann.cookie;
const gone = await ann.del('/account', { confirm_email: annEmail.toUpperCase() });
ok(gone.status === 200 && /bench_sid=;/.test(gone.setCookie || ''), 'deleted (email match ignores case), and the cookie is cleared');
ann.cookie = oldCookie;
const after = await ann.get('/session');
ok(after.status === 200 && after.data.user === null, 'the old session no longer signs in');
ok((await ann.get('/tickets', { ws: shared, token: tok })).status === 401, 'the old API token is refused (401)');

// Ben's view of the shared workspace.
const bs = await ben.get('/session', { ws: shared });
ok(bs.data.workspace?.id === shared && bs.data.workspace.role === 'owner', 'Ben is now owner of the shared workspace');
ok(!bs.data.members.some((m) => m.id === annId), 'Ann is no longer listed as a member');
const detail = await ben.get(`/tickets/${sharedT.number}`, { ws: shared });
ok(detail.status === 200 && detail.data.ticket.created_by === annId && detail.text.includes('SHARED comment by Ann'),
  'Ben still reads Ann’s ticket and comment');
ok(!detail.text.includes(annEmail) && !detail.text.includes('Ann Leaving'), 'and nothing there carries her name or email');
const inbox = await ben.get('/inbox', { ws: shared });
const fromAnn = (inbox.data.items || inbox.data.notifications || []).filter((n) => n.actor_id === annId);
ok(fromAnn.length > 0 && fromAnn.every((n) => n.actor_name === 'Deleted user'), 'Ben’s inbox items from Ann show “Deleted user”');
ok((await ben.get('/tickets?q=status:any', { ws: solo })).data.tickets?.every((t) => !/SOLO/.test(t.title)), 'Ben can’t see the solo workspace');

// ---- same email again ----
const again = client();
const sa2 = await signUp(again, annEmail, 'Ann Again', 'Fresh start');
ok(sa2.user.id !== annId && sa2.workspaces.length === 1 && sa2.workspaces[0].id !== solo && sa2.workspaces[0].id !== shared,
  'the same email signs up again as a new account with only its new workspace');
const peek = await again.get('/tickets?q=status:any', { ws: solo });
ok(peek.status === 200 && peek.data.tickets.every((t) => !/SOLO|SHARED/.test(t.title)), 'and sees none of the old tickets');
ok((await again.get(`/tickets/${sharedT.number}`, { ws: shared })).status !== 200, 'not even through the old workspace id');

// ---- the only administrator ----
if (ADMIN_EMAIL) {
  const adm = client();
  await signUp(adm, ADMIN_EMAIL, 'Ada Admin', 'Admin space');
  const r = await adm.del('/account', { confirm_email: ADMIN_EMAIL });
  ok(r.status === 400 && /administrator/.test(r.data.error || ''), 'the only administrator can’t delete their account: ' + r.data.error);
  ok((await adm.get('/session')).data.user?.email === ADMIN_EMAIL, 'and is still there');
} else console.log('skip  only-administrator check (ADMIN_EMAIL is empty)');

// ---- rows ----
if (process.env.DB_FILE) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(process.env.DB_FILE, { readOnly: true });
  const n = (sql) => db.prepare(sql).get().n;
  const u = db.prepare(`SELECT * FROM users WHERE id = ${annId}`).get();
  ok(u.name === 'Deleted user' && u.disabled === 1 && u.pass_hash === '' && u.email.endsWith('@deleted.invalid') && u.notify === '{}', 'users row scrubbed');
  for (const t of ['workspace_members', 'sessions', 'api_tokens', 'oauth_grants', 'oauth_codes', 'push_subs', 'notifications', 'ticket_reads']) {
    ok(n(`SELECT COUNT(*) AS n FROM ${t} WHERE user_id = ${annId}`) === 0, `no ${t} rows left for her`);
  }
  ok(n(`SELECT COUNT(*) AS n FROM invites WHERE used_at IS NULL AND created_by = ${annId}`) === 0, 'no open invites she made');
  ok(n(`SELECT COUNT(*) AS n FROM workspaces WHERE id = ${solo}`) === 0 && n(`SELECT COUNT(*) AS n FROM tickets WHERE workspace_id = ${solo}`) === 0
    && n(`SELECT COUNT(*) AS n FROM files WHERE workspace_id = ${solo}`) === 0, 'the solo workspace, its tickets and files are gone');
  ok(n(`SELECT COUNT(*) AS n FROM comments WHERE user_id = ${annId} AND body = 'SHARED comment by Ann'`) === 1, 'her comment in the shared workspace stays');
} else console.log('skip  row-by-row database check (set DB_FILE to enable)');

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
