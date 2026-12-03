// Deleting a workspace: owner only, never your last one, everything of it gone (rows, counters, files) and
// nothing of anyone else's touched.
//   npx wrangler pages dev --binding LOG_LOGIN_CODES=1 --persist-to /tmp/bench-state     (fresh local database)
//   npm run test:workspace-delete
// Set DB_FILE to the local D1 sqlite file (under the --persist-to folder, .../v3/d1/miniflare-D1DatabaseObject/*.sqlite)
// to also check every table row by row. Not safe to point at production: it creates accounts and deletes a workspace.
const BASE = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };
const stamp = Date.now();

function client(label) {
  let cookie = '';
  const call = async (method, path, body, { ws } = {}) => {
    const h = { 'x-bench': '1', ...(cookie ? { cookie } : {}), ...(ws ? { 'x-bench-workspace': String(ws) } : {}) };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const res = await fetch(BASE + '/api' + path, { method, headers: h, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, data, text };
  };
  return { label, get: (p, o) => call('GET', p, undefined, o), post: (p, b = {}, o) => call('POST', p, b, o), del: (p, b, o) => call('DELETE', p, b, o) };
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

const owner = client('owner');
const member = client('member');   // invited into the doomed workspace, also has a workspace of their own
const lonely = client('lonely');   // invited into the doomed workspace, nowhere else to go
const bystander = client('bystander');

const so = await signUp(owner, `owner${stamp}@example.com`, 'Olive Owner', 'Doomed Co');
const doomed = so.workspace.id;
const keep = (await owner.post('/workspaces', { name: 'Keeper Co' })).data.workspace.id;
const sm = await signUp(member, `member${stamp}@example.com`, 'Mia Member', 'Mia’s own');
const miaOwn = sm.workspace.id;
const sb = await signUp(bystander, `by${stamp}@example.com`, 'Bo Bystander', 'Bystander Co');
const byWs = sb.workspace.id;
ok(new Set([doomed, keep, miaOwn, byWs]).size === 4, 'four separate workspaces');

// Fill a workspace with one of everything.
async function fill(cl, ws, tag) {
  const t = (await cl.post('/tickets', { title: tag + ' one', body: tag }, { ws })).data.ticket;
  const t2 = (await cl.post('/tickets', { title: tag + ' two' }, { ws })).data.ticket;
  await cl.post('/tickets', { title: tag + ' sub', parent_number: t.number }, { ws });
  await cl.post('/comments', { parent_type: 'ticket', parent_id: t.id, body: tag + ' comment' }, { ws });
  const spec = (await cl.post('/specs', { title: tag + ' spec', body: 'v1' }, { ws })).data.spec;
  await cl.post('/comments', { parent_type: 'spec', parent_id: spec.id, body: tag + ' spec comment' }, { ws });
  await cl.post('/milestones', { title: tag + ' milestone' }, { ws });
  const demo = (await cl.post('/demos', { title: tag + ' demo', html: '<p>x</p>' }, { ws })).data.demo;
  await cl.post('/comments', { parent_type: 'demo', parent_id: demo.id, body: tag + ' demo comment' }, { ws });
  await cl.post('/views', { name: tag + ' view', query: 'status:open' }, { ws });
  await cl.post('/templates', { name: tag + ' tpl', kind: 'task', title: 'x', body: 'x' }, { ws });
  await cl.post('/webhooks', { url: 'https://example.com/' + tag }, { ws });
  const fd = new FormData();
  fd.set('file', new Blob([tag + ' file'], { type: 'text/plain' }), 'f.txt');
  fd.set('parent_type', 'ticket'); fd.set('parent_id', String(t.id));
  const file = (await cl.post('/files', fd, { ws })).data.file;
  await cl.post(`/tickets/${t.number}/links`, { kind: 'relates', number: t2.number }, { ws });
  return { t, file };
}
const inDoomed = await fill(owner, doomed, 'DOOMED');
await fill(owner, keep, 'KEEPER');
await fill(bystander, byWs, 'BYSTANDER');
ok(inDoomed.file && inDoomed.file.id, 'filled the workspaces (including an uploaded file)');

ok((await joinVia(owner, doomed, member, `member${stamp}@example.com`, 'Mia Member')).status === 200, 'member joined the doomed workspace');
ok((await joinVia(owner, doomed, lonely, `lonely${stamp}@example.com`, 'Lou Lonely')).status === 200, 'a newcomer joined the doomed workspace (it is their only one)');

// Snapshots of what must survive.
const snap = async (cl, ws) => {
  const [tickets, specs, ms, demos, views, tpls, hooks] = await Promise.all(
    ['/tickets?q=status:any', '/specs', '/milestones', '/demos', '/views', '/templates', '/webhooks'].map((p) => cl.get(p, { ws })));
  return JSON.stringify([tickets.data.total, specs.data.specs?.length, ms.data.milestones?.length, demos.data.demos?.length,
    views.data.views?.length, tpls.data.templates?.length, hooks.data.webhooks?.length]);
};
const keepBefore = await snap(owner, keep);
const byBefore = await snap(bystander, byWs);
const miaBefore = await snap(member, miaOwn);

// ---- who may, and when ----
const info = await owner.get(`/workspaces/${doomed}/delete-info`);
ok(info.status === 200 && info.data.tickets === 3 && info.data.comments >= 3 && info.data.specs === 1 && info.data.demos === 1
  && info.data.files === 1 && info.data.milestones === 1 && info.data.members === 2 && info.data.stranded === 1 && info.data.webhooks === 1,
  'delete-info counts what would be lost: ' + JSON.stringify(info.data));
ok((await member.get(`/workspaces/${doomed}/delete-info`)).status === 403, 'a plain member can’t even read the delete counts (403)');
const nope = await member.del(`/workspaces/${doomed}`, { confirm_name: 'Doomed Co' });
ok(nope.status === 403, `non-owner gets 403 from the server (got ${nope.status})`);
ok((await lonely.del(`/workspaces/${doomed}`, { confirm_name: 'Doomed Co' })).status === 403, 'non-owner with no other workspace gets 403 too');
ok((await bystander.del(`/workspaces/${doomed}`, { confirm_name: 'Doomed Co' })).status === 404, 'someone outside the workspace gets 404');
ok((await owner.get('/tickets', { ws: doomed })).data.tickets?.length > 0, 'nothing was deleted by the refused attempts');
ok((await owner.del(`/workspaces/${doomed}`, {})).status === 400, 'owner without typing the name is refused (400)');
ok((await owner.del(`/workspaces/${doomed}`, { confirm_name: 'doomed' })).status === 400, 'a wrong name is refused (400)');
ok((await owner.get('/tickets', { ws: doomed })).data.tickets?.length > 0, 'still all there');

// Only workspace: bystander owns exactly one.
const only = await bystander.del(`/workspaces/${byWs}`, { confirm_name: 'Bystander Co' });
ok(only.status === 400 && /only workspace/.test(only.data.error || ''), 'deleting your only workspace is blocked with a clear message: ' + only.data.error);
ok((await bystander.get('/tickets', { ws: byWs })).status === 200, 'the only workspace is still there');

// ---- the delete ----
const fileKey = `/files/${inDoomed.file.number}/raw`;
ok((await owner.get(fileKey, { ws: doomed })).status === 200, 'the uploaded file is readable before deletion');
const gone = await owner.del(`/workspaces/${doomed}`, { confirm_name: 'Doomed Co' }, { ws: doomed });
ok(gone.status === 200 && gone.data.deleted_workspace_id === doomed, 'owner deletes it');
ok(gone.data.workspace && gone.data.workspace.id !== doomed && (gone.data.workspaces || []).every((w) => w.id !== doomed),
  'the answer is a session for another workspace, with no trace of the deleted one');
ok(gone.data.workspace.id === keep, 'owner lands on their remaining workspace');

// A stale client still holding the deleted id.
const stale = await owner.get('/session', { ws: doomed });
ok(stale.status === 200 && stale.data.workspace.id === keep && !stale.text.includes('Doomed Co'), 'a stale workspace id falls back to another workspace');
ok((await owner.get('/tickets', { ws: doomed })).data.tickets?.every((t) => !/DOOMED/.test(t.title)), 'its tickets are not readable any more');
ok((await owner.get(fileKey, { ws: doomed })).status !== 200, 'its file is gone from storage');
ok((await owner.get(`/workspaces/${doomed}/delete-info`)).status === 404, 'deleting it again says it doesn’t exist (404)');

// The members.
const ms = await member.get('/session', { ws: doomed });
ok(ms.status === 200 && ms.data.workspace.id === miaOwn && ms.data.workspaces.length === 1, 'a member with another workspace falls back to it on next load');
const ls = await lonely.get('/session', { ws: doomed });
ok(ls.status === 200 && ls.data.workspace && ls.data.workspace.id !== doomed, 'a member with no other workspace gets a fresh one and can still load');
ok((await lonely.get('/tickets', { ws: ls.data.workspace?.id })).status === 200, 'and can use it');
const pulse = await member.get('/pulse', { ws: doomed });
ok(pulse.status === 200 && pulse.data.workspace_id === miaOwn, 'pulse for a stale workspace id falls back too');

// ---- everything else untouched ----
ok(await snap(owner, keep) === keepBefore, 'the owner’s other workspace is untouched');
ok(await snap(bystander, byWs) === byBefore, 'the bystander’s workspace is untouched');
ok(await snap(member, miaOwn) === miaBefore, 'the member’s own workspace is untouched');
const pulseAfter = await owner.get('/pulse', { ws: keep });
ok(!(pulseAfter.data.workspaces || []).some((w) => w.id === doomed), 'it no longer appears in the unread counts');

// ---- row by row, when we can see the database ----
if (process.env.DB_FILE) {
  const { DatabaseSync } = await import('node:sqlite');
  const db = new DatabaseSync(process.env.DB_FILE, { readOnly: true });
  const n = (sql) => db.prepare(sql).get().n;
  const direct = ['tickets', 'specs', 'demos', 'milestones', 'views', 'activity', 'files', 'invites', 'ticket_links', 'ticket_refs', 'notifications',
    'templates', 'webhooks', 'counters', 'workspace_members'];
  const left = direct.map((t) => [t, n(`SELECT COUNT(*) AS n FROM ${t} WHERE workspace_id = ${doomed}`)]).filter(([, c]) => c);
  ok(!left.length, 'no row of any workspace table still has its id' + (left.length ? ': ' + JSON.stringify(left) : ''));
  ok(n(`SELECT COUNT(*) AS n FROM workspaces WHERE id = ${doomed}`) === 0, 'the workspace row is gone (with its GitHub and feedback keys)');
  ok(n(`SELECT COUNT(*) AS n FROM meta WHERE key = 'rev:${doomed}'`) === 0, 'its change marker is gone');
  ok(n(`SELECT COUNT(*) AS n FROM comments WHERE body LIKE 'DOOMED%'`) === 0, 'its comments (tickets, specs and demos) are gone');
  ok(n(`SELECT COUNT(*) AS n FROM spec_versions WHERE spec_id NOT IN (SELECT id FROM specs)`) === 0, 'no orphan spec revisions');
  ok(n(`SELECT COUNT(*) AS n FROM signoffs WHERE spec_id NOT IN (SELECT id FROM specs)`) === 0, 'no orphan sign-offs');
  ok(n(`SELECT COUNT(*) AS n FROM comments WHERE (parent_type = 'ticket' AND parent_id NOT IN (SELECT id FROM tickets))
      OR (parent_type = 'spec' AND parent_id NOT IN (SELECT id FROM specs)) OR (parent_type = 'demo' AND parent_id NOT IN (SELECT id FROM demos))`) === 0, 'no orphan comments');
  ok(n(`SELECT COUNT(*) AS n FROM counters WHERE workspace_id = ${keep}`) > 0 && n(`SELECT COUNT(*) AS n FROM tickets WHERE workspace_id = ${keep}`) === 3,
    'the other workspace keeps its counters and tickets');
} else console.log('skip  row-by-row database check (set DB_FILE to enable)');

console.log(fails ? `${fails} FAILED` : 'all passed');
process.exit(fails ? 1 : 0);
