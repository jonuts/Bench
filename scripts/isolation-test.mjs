// Workspace isolation test: people must only ever see and change workspaces they belong to,
// through the web app's API and through the Claude connector (/mcp).
//   npx wrangler pages dev --binding LOG_LOGIN_CODES=1     (fresh local database)
//   npm run test:isolation
// Needs sign-in by emailed code (the default) and sign-ups open. Not safe to point at production:
// it creates real accounts and tickets.
const BASE = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };

// Secret strings that live only in workspace A. If one ever shows up in something B can see, that's a leak.
const SECRET = 'ZZSECRET-ALPHA';

function client(label) {
  let cookie = '';
  const call = async (method, path, body, { ws, qs, headers = {} } = {}) => {
    const h = { 'x-bench': '1', ...(cookie ? { cookie } : {}), ...(ws ? { 'x-bench-workspace': String(ws) } : {}), ...headers };
    let payload;
    if (body instanceof FormData) payload = body;
    else if (body !== undefined) { h['content-type'] = 'application/json'; payload = JSON.stringify(body); }
    const url = BASE + '/api' + path + (qs ? (path.includes('?') ? '&' : '?') + qs : '');
    const res = await fetch(url, { method, headers: h, body: payload });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const text = await res.text();
    let data = {};
    try { data = JSON.parse(text); } catch { /* not json */ }
    return { status: res.status, data, text };
  };
  return { label, call, get: (p, o) => call('GET', p, undefined, o), post: (p, b = {}, o) => call('POST', p, b, o), patch: (p, b = {}, o) => call('PATCH', p, b, o), del: (p, o) => call('DELETE', p, undefined, o) };
}

async function signIn(cl, kind, email, name, extra = {}) {
  const prefix = kind === 'setup' ? '/setup' : '/signup';
  const sent = await cl.post(prefix + '/code', { email });
  if (!sent.data.dev_code) throw new Error(`${kind} code not returned for ${email}: ${sent.status} ${sent.text} (run wrangler with --binding LOG_LOGIN_CODES=1 on a fresh database)`);
  const r = await cl.post(prefix, { name, email, code: sent.data.dev_code, ...extra });
  if (r.status !== 200) throw new Error(`${kind} failed for ${email}: ${r.status} ${r.text}`);
  return r.data;
}

const A = client('A');   // owner of workspace A
const C = client('C');   // invited into A (positive control: members of A can see it)
const B = client('B');   // a stranger with a workspace of their own
const D = client('D');   // a member of A who then gets removed

const sa = await signIn(A, 'setup', 'a@example.com', 'Alice', { workspace_name: 'Alpha Co' });
const wsA = sa.workspace.id;
const sb = await signIn(B, 'signup', 'b@example.com', 'Bob', { workspace_name: 'Beta Co' });
const wsB = sb.workspace.id;
ok(wsA !== wsB, `two separate workspaces (A=${wsA}, B=${wsB})`);

// ---- things that live in A ----
const tkA = (await A.post('/tickets', { title: `${SECRET} ticket`, body: `${SECRET} body` }, { ws: wsA })).data.ticket;
const tkA2 = (await A.post('/tickets', { title: `${SECRET} second` }, { ws: wsA })).data.ticket;
const specA = (await A.post('/specs', { title: `${SECRET} spec`, body: `${SECRET} spec body` }, { ws: wsA })).data.spec;
const msA = (await A.post('/milestones', { title: `${SECRET} milestone` }, { ws: wsA })).data.milestone;
const demoA = (await A.post('/demos', { title: `${SECRET} demo`, html: `<p>${SECRET}</p>` }, { ws: wsA })).data.demo;
const cmA = (await A.post('/comments', { parent_type: 'ticket', parent_id: tkA.id, body: `${SECRET} comment` }, { ws: wsA })).data.comment;
const viewA = (await A.post('/views', { name: `${SECRET} view`, query: 'status:open' }, { ws: wsA })).data.view;
const tplA = (await A.post('/templates', { name: `${SECRET} tpl`, kind: 'task', title: 'x', body: 'x' }, { ws: wsA })).data.template;
await A.post('/webhooks', { url: 'https://example.com/zzsecret-alpha' }, { ws: wsA });
const fd = new FormData();
fd.set('file', new Blob([`${SECRET} file`], { type: 'text/plain' }), 'secret.txt');
fd.set('parent_type', 'ticket'); fd.set('parent_id', String(tkA.id));
const fileA = (await A.post('/files', fd, { ws: wsA })).data.file;
await A.post(`/tickets/${tkA.number}/links`, { kind: 'relates', number: tkA2.number }, { ws: wsA });
const full = (await A.get(`/tickets/${tkA.number}`, { ws: wsA })).data;
const linkA = (full.links || [])[0];
ok(tkA && specA && msA && demoA && cmA && viewA && tplA && fileA && linkA, 'created a ticket, spec, milestone, demo, comment, view, template, file and link in A');

// B also has a ticket #1, so a ticket number alone must never reach A's ticket.
await B.post('/tickets', { title: 'Beta ticket one' }, { ws: wsB });

// Positive control: an invited member of A can see A (so "B sees nothing" isn't just a broken test).
const inv = (await A.post('/invites', {}, { ws: wsA })).data;
const token = inv.url.split('/invite/')[1];
const sent = await C.post(`/invite/${token}/code`, { email: 'c@example.com' });
const joined = await C.post(`/invite/${token}`, { name: 'Carol', email: 'c@example.com', code: sent.data.dev_code });
ok(joined.status === 200, 'invited member C joined A');
const cSees = await C.get('/tickets', { ws: wsA });
ok(cSees.status === 200 && cSees.text.includes(SECRET), 'member of A can see A’s tickets');

// ---- B's view of the world ----
const bSession = await B.get('/session', { ws: wsB });
ok(bSession.status === 200 && (bSession.data.workspaces || []).map((w) => w.id).join() === String(wsB), 'B’s session lists only B’s workspace');
ok(!bSession.text.includes('Alpha Co') && !bSession.text.includes('a@example.com'), 'B’s session mentions nothing about A or its people');

// Every endpoint B could ask about, asking for A's workspace three ways: header, ?ws=, and no hint at all.
const reads = ['/tickets', '/tickets?q=status:any', '/specs', '/milestones', '/demos', '/views', '/templates', '/files', '/activity', '/pulse',
  '/export', '/mywork', '/inbox', '/webhooks', '/integrations', '/invites', '/widget', '/notify', '/tokens', '/connections', '/session'];
const hints = [{ ws: wsA }, { qs: 'ws=' + wsA }, {}];
let leaked = [];
for (const p of reads) for (const hnt of hints) {
  const r = await B.get(p, hnt);
  if (r.text.includes(SECRET) || r.text.includes('zzsecret') || r.text.includes('a@example.com') || r.text.includes('c@example.com')) leaked.push(`GET ${p} ${JSON.stringify(hnt)} → ${r.status}`);
}
ok(!leaked.length, 'no read endpoint shows B anything from A' + (leaked.length ? ': ' + leaked.join('; ') : ''));

// Direct reads by number or id.
const direct = [
  [`/tickets/${tkA.number}`], [`/tickets/${tkA2.number}`], [`/specs/${specA.number}`], [`/specs/${specA.number}/versions/1`],
  [`/demos/${demoA.number}`], [`/demos/${demoA.number}/view`], [`/files/${fileA.number}`], [`/files/${fileA.number}/raw`], [`/files/${fileA.number}/thumb`], [`/files/${fileA.number}/img`], [`/files/${fileA.number}/download`],
];
leaked = [];
for (const [p] of direct) for (const hnt of hints) {
  const r = await B.get(p, hnt);
  if (r.text.includes(SECRET)) leaked.push(`GET ${p} ${JSON.stringify(hnt)} → ${r.status}`);
}
ok(!leaked.length, 'no read by id or number reaches A’s content' + (leaked.length ? ': ' + leaked.join('; ') : ''));
const t1 = await B.get('/tickets/1', { ws: wsA });
ok(t1.status === 200 && t1.data.ticket?.title === 'Beta ticket one', 'ticket #1 with A’s workspace named still returns B’s own #1, never A’s');
for (const [p] of [[`/specs/${specA.number}`], [`/demos/${demoA.number}`], [`/files/${fileA.number}`], [`/milestones/${msA.number}`]]) {
  const r = await B.get(p, { ws: wsB });
  ok(r.status === 404 || r.status === 403 || r.status === 405, `GET ${p} as B is refused (${r.status})`);
}

// ---- B tries to change or destroy A's things; then A checks nothing happened ----
const writes = [
  ['PATCH', `/tickets/${tkA.number}`, { title: 'HACKED' }],
  ['DELETE', `/tickets/${tkA.number}`],
  ['PATCH', `/specs/${specA.number}`, { title: 'HACKED', body: 'HACKED' }],
  ['POST', `/specs/${specA.number}/signoff`, {}],
  ['DELETE', `/specs/${specA.number}`],
  ['PATCH', `/milestones/${msA.number}`, { title: 'HACKED' }],
  ['DELETE', `/milestones/${msA.number}`],
  ['PATCH', `/demos/${demoA.number}`, { title: 'HACKED', html: 'HACKED' }],
  ['POST', `/demos/${demoA.number}/duplicate`, {}],
  ['DELETE', `/demos/${demoA.number}`],
  ['PATCH', `/comments/${cmA.id}`, { body: 'HACKED' }],
  ['DELETE', `/comments/${cmA.id}`],
  ['PATCH', `/views/${viewA.number}`, { name: 'HACKED' }],
  ['DELETE', `/views/${viewA.number}`],
  ['PATCH', `/templates/${tplA.number}`, { name: 'HACKED' }],
  ['DELETE', `/templates/${tplA.number}`],
  ['PATCH', `/files/${fileA.number}`, { name: 'HACKED' }],
  ['PUT', `/files/${fileA.number}/render`, {}],
  ['DELETE', `/files/${fileA.number}`],
  ['DELETE', `/links/${linkA?.id}`],
  ['POST', `/tickets/${tkA.number}/links`, { kind: 'relates', number: tkA2.number }],
  ['POST', `/tickets/${tkA.number}/move`, { workspace_id: wsB }],
  ['POST', '/comments', { parent_type: 'ticket', parent_id: tkA.id, body: 'HACKED comment' }],
  ['POST', '/comments', { parent_type: 'spec', parent_id: specA.id, body: 'HACKED comment' }],
  ['POST', '/comments', { parent_type: 'demo', parent_id: demoA.id, body: 'HACKED comment' }],
  ['POST', '/invites', {}],
  ['DELETE', '/members/1'],
  ['PATCH', '/settings', { workspace_name: 'HACKED' }],
  ['POST', '/tickets/bulk', { numbers: [tkA.number, tkA2.number], set: { status: 'wontdo' } }],
  ['POST', '/tickets/bulk', { numbers: [tkA.number, tkA2.number], delete: true }],
];
for (const [method, path, body] of writes) for (const hnt of hints) await B.call(method, path, body, hnt);
// …and with B's own workspace explicitly named, which is how the app would normally send it.
for (const [method, path, body] of writes) await B.call(method, path, body, { ws: wsB });
await B.patch('/settings', { workspace_name: 'Beta Co' }, { ws: wsB }); // B may rename its own workspace; put it back
const after = (await A.get(`/tickets/${tkA.number}`, { ws: wsA })).data;
ok(after.ticket?.title === `${SECRET} ticket` && !JSON.stringify(after).includes('HACKED'), 'A’s ticket is untouched (title, comments, files, links)');
ok((await A.get(`/tickets/${tkA2.number}`, { ws: wsA })).status === 200, 'A’s second ticket still exists after B’s delete and bulk attempts');
const specNow = (await A.get(`/specs/${specA.number}`, { ws: wsA })).data;
ok(!JSON.stringify(specNow).includes('HACKED') && specNow.spec?.status !== 'agreed', 'A’s spec is untouched and not signed off by B');
ok((await A.get(`/milestones`, { ws: wsA })).text.includes(`${SECRET} milestone`) && !(await A.get(`/milestones`, { ws: wsA })).text.includes('HACKED'), 'A’s milestone is untouched');
ok(!(await A.get(`/demos/${demoA.number}`, { ws: wsA })).text.includes('HACKED'), 'A’s demo is untouched');
ok((await A.get('/views', { ws: wsA })).text.includes(`${SECRET} view`), 'A’s saved view is untouched');
ok((await A.get('/templates', { ws: wsA })).text.includes(`${SECRET} tpl`), 'A’s template is untouched');
ok((await A.get(`/files/${fileA.number}/raw`, { ws: wsA })).text.includes(`${SECRET} file`), 'A’s file is untouched');
const settingsNow = (await A.get('/session', { ws: wsA })).data;
ok(settingsNow.workspace?.name === 'Alpha Co', 'A’s workspace name is untouched');
ok((await A.get('/session', { ws: wsA })).data.members?.length >= 3, 'A’s members are untouched (A, Claude, C)');
const moved = await B.get('/tickets', { ws: wsB });
ok(!moved.text.includes(SECRET), 'nothing was moved into B’s workspace');
ok(!(await B.get('/tickets?q=HACKED', { ws: wsB })).text.includes('HACKED comment'), 'B’s attempt to comment on A’s ticket didn’t land');

// ---- B plants A's ids inside B's own writes ----
const mk = async (body) => (await B.post('/tickets', { title: 'cross-ref', ...body }, { ws: wsB }));
ok((await mk({ milestone_id: msA.id })).status === 400, 'B can’t put a ticket in A’s milestone');
ok((await mk({ spec_id: specA.id })).status === 400, 'B can’t link a ticket to A’s spec');
const aliceId = sa.user.id;
ok((await mk({ assignee_id: aliceId })).status === 400, 'B can’t assign a ticket to A’s owner');
ok((await mk({ assignee_id: joined.data.user?.id })).status === 400, 'B can’t assign a ticket to A’s other member');
ok((await mk({ parent_number: tkA.number })).status === 200 ? !(await B.get('/tickets', { ws: wsB })).text.includes(SECRET) : true, 'parent_number only ever resolves inside B’s workspace');
ok((await B.post('/demos', { title: 'x', spec_id: specA.id }, { ws: wsB })).status >= 400, 'B can’t attach a demo to A’s spec');
// (The write loop above may have deleted B's own #1, since A's ticket is also #1 — that's B's own data, fine.)
const bt = (await B.post('/tickets', { title: 'Beta ticket after' }, { ws: wsB })).data.ticket;
ok((await B.patch(`/tickets/${bt.number}`, { milestone_id: msA.id }, { ws: wsB })).status === 400, 'B can’t move an existing ticket into A’s milestone');
ok((await B.post(`/tickets/${bt.number}/move`, { workspace_id: wsA }, { ws: wsB })).status === 403, 'B can’t move a ticket into A’s workspace');
ok((await B.post('/tickets/bulk', { numbers: [bt.number], move_to: wsA }, { ws: wsB })).status === 403, 'B can’t bulk-move tickets into A’s workspace');
ok((await B.post('/tickets', { title: 'with A file', file_ids: [fileA.id] }, { ws: wsB })).status === 200 && (await A.get(`/tickets/${tkA.number}`, { ws: wsA })).data.files?.some((f) => f.id === fileA.id), 'B naming A’s file id doesn’t steal it from A’s ticket');
const cm = await B.post('/comments', { parent_type: 'ticket', parent_id: bt.id, body: 'mine', file_ids: [fileA.id] }, { ws: wsB });
ok((await A.get(`/tickets/${tkA.number}`, { ws: wsA })).data.files?.some((f) => f.id === fileA.id), 'B naming A’s file id in a comment doesn’t re-parent it' + ` (${cm.status})`);
const fd2 = new FormData();
fd2.set('file', new Blob(['x'], { type: 'text/plain' }), 'x.txt');
fd2.set('parent_type', 'ticket'); fd2.set('parent_id', String(tkA.id));
const up = await B.post('/files', fd2, { ws: wsB });
ok(up.status === 404 || up.status === 403, `B can’t upload a file onto A’s ticket (${up.status})`);
await B.post(`/tickets/${bt.number}/links`, { kind: 'relates', number: tkA.number }, { ws: wsB });
ok(((await A.get(`/tickets/${tkA.number}`, { ws: wsA })).data.links || []).length === 1, 'B linking to “A’s ticket number” only ever resolves inside B; A’s ticket gains no links');
const bImport = await B.post('/import', { tickets: [{ title: 'import', milestone_id: msA.id, spec_id: specA.id }] }, { ws: wsB });
ok(!JSON.stringify((await A.get('/tickets', { ws: wsA })).data).includes('"import"'), `B’s import can’t write into A (${bImport.status})`);

// ---- a removed member loses access immediately ----
const invD = (await A.post('/invites', {}, { ws: wsA })).data;
const inviteTokD = invD.url.split('/invite/')[1];
const sentD = await D.post(`/invite/${inviteTokD}/code`, { email: 'd@example.com' });
const joinD = await D.post(`/invite/${inviteTokD}`, { name: 'Dan', email: 'd@example.com', code: sentD.data.dev_code });
ok(joinD.status === 200 && (await D.get('/tickets', { ws: wsA })).text.includes(SECRET), 'D joined A and can see it');
const removed = await A.del(`/members/${joinD.data.user.id}`, { ws: wsA });
ok(removed.status === 200, 'A removed D');
const dAfter = await D.get('/tickets', { ws: wsA });
const dTicket = await D.get(`/tickets/${tkA.number}`, { ws: wsA });
const dSpec = await D.get(`/specs/${specA.number}`);
ok(!dAfter.text.includes(SECRET) && !dTicket.text.includes(SECRET) && !dSpec.text.includes(SECRET), 'D can’t read A after being removed');

// ---- the Claude connector (/mcp), with each person's token ----
async function mcp(token, name, args = {}) {
  const res = await fetch(BASE + '/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${token}` },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }),
  });
  const text = await res.text();
  return { status: res.status, text };
}
const tokB = (await B.post('/tokens', { name: 'isolation' })).data.token;
const tokA = (await A.post('/tokens', { name: 'isolation' })).data.token;
const tokD = (await D.post('/tokens', { name: 'isolation' })).data?.token;
ok(!!tokA && !!tokB, 'made API tokens for A and B');
const aList = await mcp(tokA, 'list_workspaces');
ok(aList.text.includes('Alpha Co') && !aList.text.includes('Beta Co'), 'connector: A sees Alpha Co and not Beta Co');
const bList = await mcp(tokB, 'list_workspaces');
ok(bList.text.includes('Beta Co') && !bList.text.includes('Alpha Co') && !bList.text.includes('Alice') && !bList.text.includes('Carol'), 'connector: B sees only Beta Co and its people');
const mcpCalls = [
  ['search_tickets', {}], ['search_tickets', { query: 'status:any' }], ['search_tickets', { query: SECRET }],
  ['get_ticket', { number: tkA.number }], ['get_ticket', { number: tkA2.number }], ['my_work', {}], ['my_work', { for: 'claude' }], ['inbox', {}],
  ['list_specs', {}], ['get_spec', { spec: String(specA.number) }], ['get_spec', { spec: 'secret' }], ['list_milestones', {}], ['recent_activity', {}],
];
leaked = [];
for (const [name, args] of mcpCalls) {
  for (const workspace of [undefined, 'Alpha Co', String(wsA), 'alpha', 'Alpha']) {
    const r = await mcp(tokB, name, workspace === undefined ? args : { ...args, workspace });
    const seen = r.text.replace(/No workspace called [^.]*\./g, '').replace(/No tickets in [^“]*match “[^”]*”/g, '');
    if (seen.includes(SECRET) || seen.includes('Alpha Co') || seen.includes('Alice') || seen.includes('a@example.com')) leaked.push(`${name} ws=${workspace}`);
  }
}
ok(!leaked.length, 'connector: B can’t read anything from A by tool, number, id or workspace name' + (leaked.length ? ': ' + leaked.join('; ') : ''));
const bWrites = [
  ['update_ticket', { number: tkA.number, title: 'HACKED' }], ['add_comment', { number: tkA.number, text: 'HACKED' }],
  ['create_ticket', { title: 'HACKED', milestone: msA.title }], ['update_spec', { spec: String(specA.number), body: 'HACKED' }],
  ['update_milestone', { milestone: String(msA.number), title: 'HACKED' }], ['link_tickets', { number: tkA.number, kind: 'relates', other: tkA2.number }],
];
for (const [name, args] of bWrites) for (const workspace of [undefined, 'Alpha Co', String(wsA)]) await mcp(tokB, name, workspace === undefined ? args : { ...args, workspace });
const afterMcp = JSON.stringify((await A.get(`/tickets/${tkA.number}`, { ws: wsA })).data);
ok(!afterMcp.includes('HACKED') && afterMcp.includes(SECRET), 'connector: B’s write attempts didn’t touch A’s ticket');
ok(!((await A.get('/tickets?q=status:any', { ws: wsA })).data.tickets || []).some((t) => t.title === 'HACKED'), 'connector: B’s create_ticket didn’t land in A');
// A removed member's token stops working for A at once.
if (tokD) {
  const dMcp = await mcp(tokD, 'search_tickets', { workspace: 'Alpha Co', query: 'status:any' });
  ok(!dMcp.text.includes(SECRET), 'connector: removed member D can’t read A');
}
// No token, bad token.
ok((await mcp('bench_nope', 'list_workspaces')).status === 401, 'connector: unknown token is refused');
const noTok = await fetch(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }) });
ok(noTok.status === 401, 'connector: no token is refused');

// ---- signed-out ----
const anon = client('anon');
leaked = [];
for (const p of ['/tickets', '/specs', `/tickets/${tkA.number}`, `/files/${fileA.number}/raw`, '/export', '/mywork']) {
  const r = await anon.get(p, { ws: wsA });
  if (r.text.includes(SECRET) || r.status === 200) leaked.push(`${p} → ${r.status}`);
}
ok(!leaked.length, 'signed-out visitors get nothing' + (leaked.length ? ': ' + leaked.join('; ') : ''));

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
