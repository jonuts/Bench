// API smoke test for Bench. Start `npx wrangler pages dev` on a fresh local database, then run `npm run test:smoke`.
import crypto from 'node:crypto';

const BASE = process.env.BASE || 'http://localhost:8788';
let failures = 0;
const ok = (cond, msg) => { if (!cond) { failures++; console.log('FAIL', msg); } else console.log('ok  ', msg); };

function client() {
  let cookie = '';
  let ws = null;
  const call = async (method, path, body, extra = {}) => {
    const headers = { 'x-bench': '1', ...(cookie ? { cookie } : {}), ...(ws ? { 'x-bench-workspace': String(ws) } : {}), ...extra };
    const rawBody = body instanceof FormData || body instanceof Blob;
    if (body !== undefined && !rawBody) headers['content-type'] = 'application/json';
    const res = await fetch(BASE + '/api' + path, { method, headers, body: body === undefined ? undefined : rawBody ? body : JSON.stringify(body) });
    const sc = res.headers.get('set-cookie');
    if (sc) cookie = sc.split(';')[0];
    const data = (res.headers.get('content-type') || '').includes('json') ? await res.json() : await res.text();
    if (!res.ok && !extra.allowFail) throw new Error(`${method} ${path} ${res.status} ${JSON.stringify(data)}`);
    return data;
  };
  return { call, setWs: (id) => { ws = id; }, get: (p) => call('GET', p), post: (p, b = {}) => call('POST', p, b), patch: (p, b = {}) => call('PATCH', p, b), del: (p) => call('DELETE', p) };
}

const A = client();
const B = client();
// Sign in with email codes when the server has them (run wrangler with LOG_LOGIN_CODES=1), else passwords.
const auth = (await A.get('/session')).auth || { password: true };
let s;
if (auth.password) s = await A.post('/setup', { name: 'Jonah Test', email: 'jonah@example.com', password: 'password123', workspace_name: 'Lug to Lug' });
else {
  const { dev_code } = await A.post('/setup/code', { email: 'jonah@example.com' });
  s = await A.post('/setup', { name: 'Jonah Test', email: 'jonah@example.com', code: dev_code, workspace_name: 'Lug to Lug' });
}
const ws1 = s.workspace.id;
A.setWs(ws1);
ok(s.workspace.key === 'LTL', 'workspace key derived: ' + s.workspace.key);
const inv = await A.post('/invites');
const token = inv.url.split('/invite/')[1];
let sb;
if (auth.password) sb = await B.post('/invite/' + token, { name: 'Dana Partner', email: 'dana@example.com', password: 'password123' });
else {
  const { dev_code } = await B.post('/invite/' + token + '/code', { email: 'dana@example.com' });
  sb = await B.post('/invite/' + token, { name: 'Dana Partner', email: 'dana@example.com', code: dev_code });
}
B.setWs(sb.workspace.id);
const dana = sb.user.id;
const jonah = s.user.id;

// templates seeded
const tpl = await A.get('/templates');
ok(tpl.templates.length === 3, 'default templates seeded');

// tickets + subtasks
const t1 = (await A.post('/tickets', { title: 'Parent ticket', body: 'Hey @dana look' })).ticket;
const t2 = (await A.post('/tickets', { title: 'Child one', parent_number: t1.number })).ticket;
const t3 = (await A.post('/tickets', { title: 'Child two', parent_number: t1.number, status: 'done' })).ticket;
let d = await A.get('/tickets/' + t1.number);
ok(d.subtasks.length === 2, 'parent shows 2 subtasks');
let list = (await A.get('/tickets?q=' + encodeURIComponent('#' + t1.number))).tickets;
ok(list[0].sub_total === 2 && list[0].sub_done === 1, 'list counts subtasks');
ok((await A.get('/tickets?q=parent:' + t1.number)).tickets.length === 2, 'parent: filter');
let err = await A.call('PATCH', '/tickets/' + t1.number, { parent_number: t2.number }, { allowFail: true });
ok(err.error && /itself/.test(err.error), 'cycle refused');

// inbox for Dana: mention on create
let ib = await B.get('/inbox');
ok(ib.items.some((n) => n.kind === 'mention' && n.number === t1.number), 'Dana got a mention');

// links
const t4 = (await A.post('/tickets', { title: 'Blocker' })).ticket;
await A.post(`/tickets/${t1.number}/links`, { kind: 'blocked_by', number: t4.number });
list = (await A.get('/tickets?q=blocked:yes')).tickets;
ok(list.length === 1 && list[0].number === t1.number, 'blocked:yes finds parent');
ok((await A.get('/tickets?q=is:blocked')).tickets.length === 1, 'is:blocked works');
d = await A.get('/tickets/' + t1.number);
ok(d.links.length === 1 && d.links[0].dir === 'in' && d.links[0].kind === 'blocks', 'link reads as blocked-by');
await A.patch('/tickets/' + t4.number, { status: 'done' });
ok((await A.get('/tickets?q=blocked:yes')).tickets.length === 0, 'closing blocker unblocks');
const dup = (await A.post('/tickets', { title: 'Dup' })).ticket;
await A.post(`/tickets/${dup.number}/links`, { kind: 'duplicates', number: t1.number });
ok((await A.get('/tickets/' + dup.number)).ticket.status === 'wontdo', 'duplicate closes as won’t do');
await A.del('/links/' + d.links[0].id);
ok((await A.get('/tickets/' + t1.number)).links.length === 1, 'link removed (dup link remains)');

// assignment notification
await A.patch('/tickets/' + t2.number, { assignee_id: dana });
ib = await B.get('/inbox');
ok(ib.items.some((n) => n.kind === 'assigned' && n.number === t2.number), 'Dana notified of assignment');
// comment notifications: Dana comments on Jonah's ticket mentioning him
await B.post('/comments', { parent_type: 'ticket', parent_id: t1.id, body: 'Done @jonah' });
const ia = await A.get('/inbox');
ok(ia.items.some((n) => n.kind === 'mention' && n.actor_name === 'Dana Partner'), 'Jonah gets mention from comment');
const pulse = await A.get('/pulse');
ok(pulse.inbox >= 1, 'pulse has inbox count');
await A.post('/inbox/read', { all: true });
ok((await A.get('/pulse')).inbox === 0, 'mark all read');

// recurring
const r = (await A.post('/tickets', { title: 'Check affiliate links', repeat: 'monthly', due_date: '2026-01-15', body: '- [x] amazon\n- [ ] chrono24' })).ticket;
const closed = await A.patch('/tickets/' + r.number, { status: 'done' });
ok(closed.next && closed.next.number, 'closing recurring ticket made the next one');
const nxt = (await A.get('/tickets/' + closed.next.number)).ticket;
ok(nxt.repeat === 'monthly' && nxt.status === 'todo' && nxt.due_date >= new Date().toISOString().slice(0, 10) && nxt.due_date.endsWith('-15'), 'next due ' + nxt.due_date);
ok(nxt.body.includes('- [ ] amazon'), 'checklist reset');
ok((await A.get('/tickets/' + r.number)).ticket.repeat === '', 'old one stops repeating');
// close via comment
const c2 = await A.post('/comments', { parent_type: 'ticket', parent_id: nxt.id, body: '', status: 'done' });
ok(c2.next, 'closing by comment also repeats');

// bulk
const nums = [];
for (let i = 0; i < 3; i++) nums.push((await A.post('/tickets', { title: 'Bulk ' + i, tags: 'old' })).ticket.number);
const br = await A.post('/tickets/bulk', { numbers: nums, set: { priority: 'high', assignee_id: dana }, add_tags: 'brands', remove_tags: 'old' });
ok(br.count === 3, 'bulk count');
list = (await A.get('/tickets?q=' + encodeURIComponent('tag:brands priority:high'))).tickets;
ok(list.length === 3 && list.every((t) => t.tags === 'brands' && t.assignee_id === dana), 'bulk applied');
await A.post('/tickets/bulk', { numbers: [nums[2]], delete: true });
ok((await A.get('/tickets?q=tag:brands')).tickets.length === 2, 'bulk delete');
// numbers of deleted tickets are never given out again
const afterDel = (await A.post('/tickets', { title: 'After delete' })).ticket;
ok(afterDel.number === nums[2] + 1, `after deleting the newest (#${nums[2]}) the next ticket is #${afterDel.number}`);
const sub = (await A.post('/tickets', { title: 'Sub one', parent_number: afterDel.number })).ticket;
await A.del('/tickets/' + sub.number);
const sub2 = (await A.post('/tickets', { title: 'Sub two', parent_number: afterDel.number })).ticket;
ok(sub2.number === sub.number + 1 && sub2.parent_id === afterDel.id, 'subtask after a deleted subtask gets a new number');

// Thumbs sent with an upload: only a small PNG/JPEG/WebP is kept; anything else means "no thumb", and the upload still works.
const png = Uint8Array.from(atob('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='), (ch) => ch.charCodeAt(0));
for (const [label, thumb, want] of [
  ['good thumb', new Blob([png], { type: 'image/jpeg' }), 1],
  ['thumb over 1 MB', new Blob([new Uint8Array(1024 * 1024 + 1)], { type: 'image/jpeg' }), 0],
  ['svg thumb', new Blob(['<svg xmlns="http://www.w3.org/2000/svg"><script>alert(1)</script></svg>'], { type: 'image/svg+xml' }), 0],
  ['html thumb', new Blob(['<script>alert(1)</script>'], { type: 'text/html' }), 0],
]) {
  const fd = new FormData();
  fd.set('file', new Blob([png], { type: 'image/png' }), 'shot.png');
  fd.set('thumb', thumb, 'thumb.jpg');
  const up = await A.call('POST', '/files', fd, { allowFail: true });
  ok(up.file && up.file.has_thumb === want, `upload with ${label}: accepted, has_thumb ${want}`);
  const th = up.file && await A.call('GET', `/files/${up.file.number}/thumb`, undefined, { allowFail: true });
  ok(typeof th === 'string' && th.slice(0, 8).includes('PNG'), `upload with ${label}: thumb URL serves an image`);
  if (label === 'good thumb') continue;
  // A thumbnail sent later (PUT) follows the same rule.
  const put = await A.call('PUT', `/files/${up.file.number}/thumb`, thumb, { allowFail: true, 'content-type': thumb.type });
  ok(put.error && !(await A.get(`/files/${up.file.number}`)).file.has_thumb, `PUT ${label}: refused, has_thumb still 0`);
}
{
  const fd = new FormData();
  fd.set('file', new Blob([png], { type: 'image/png' }), 'later.png');
  const f0 = (await A.post('/files', fd)).file;
  const put = await A.call('PUT', `/files/${f0.number}/thumb`, new Blob([png], { type: 'image/png' }), { 'content-type': 'image/png' });
  ok(put.file.has_thumb === 1, 'PUT a good thumb: has_thumb 1');
  const r = await A.call('PUT', `/files/${f0.number}/render`, new Blob(['<svg/>'], { type: 'image/svg+xml' }), { allowFail: true, 'content-type': 'image/svg+xml' });
  ok(r.error && !(await A.get(`/files/${f0.number}`)).file.has_render, 'PUT an SVG render: refused');
  ok((await A.call('PUT', `/files/${f0.number}/render`, new Blob([png], { type: 'image/png' }), { 'content-type': 'image/png' })).file.has_render === 1, 'PUT a PNG render: has_render 1');
}

// Single and bulk delete take the ticket's comments, files, links and reads with it; subtasks stay, unparented.
// Set DB_FILE (the local D1 .sqlite under .wrangler/state/v3/d1/...) to also check the rows directly.
const keeper = (await A.post('/tickets', { title: 'Keeper' })).ticket;
for (const how of ['single', 'bulk']) {
  const doomed = (await A.post('/tickets', { title: 'Doomed ' + how })).ticket;
  const kid = (await A.post('/tickets', { title: 'Kid ' + how, parent_number: doomed.number })).ticket;
  await A.post('/comments', { parent_type: 'ticket', parent_id: doomed.id, body: 'DOOMED-COMMENT ' + how });
  const fd = new FormData();
  fd.set('file', new Blob(['doomed ' + how], { type: 'text/plain' }), 'doomed.txt');
  fd.set('parent_type', 'ticket'); fd.set('parent_id', String(doomed.id));
  const file = (await A.post('/files', fd)).file;
  await A.post(`/tickets/${doomed.number}/links`, { kind: 'relates', number: keeper.number });
  await A.get('/tickets/' + doomed.number); // leaves a read
  if (how === 'single') await A.del('/tickets/' + doomed.number);
  else await A.post('/tickets/bulk', { numbers: [doomed.number], delete: true });
  ok((await A.call('GET', '/tickets/' + doomed.number, undefined, { allowFail: true })).error, how + ' delete: ticket gone');
  ok((await A.call('GET', `/files/${file.number}/raw`, undefined, { allowFail: true })).error, how + ' delete: its file is gone');
  ok((await A.get('/tickets/' + keeper.number)).links.length === 0, how + ' delete: its links are gone');
  ok((await A.get('/tickets/' + kid.number)).ticket.parent_id === null, how + ' delete: subtask kept, without a parent');
  if (process.env.DB_FILE) {
    const { DatabaseSync } = await import('node:sqlite');
    const db = new DatabaseSync(process.env.DB_FILE, { readOnly: true });
    const n = (sql, ...a) => db.prepare(sql).get(...a).n;
    ok(n(`SELECT COUNT(*) AS n FROM comments WHERE parent_type = 'ticket' AND parent_id = ?`, doomed.id)
      + n(`SELECT COUNT(*) AS n FROM files WHERE id = ?`, file.id)
      + n(`SELECT COUNT(*) AS n FROM ticket_reads WHERE ticket_id = ?`, doomed.id)
      + n(`SELECT COUNT(*) AS n FROM ticket_links WHERE from_id = ?1 OR to_id = ?1`, doomed.id) === 0, how + ' delete: no comment, file, read or link rows left');
    db.close();
  }
}

// move between workspaces
const ws2 = (await A.post('/workspaces', { name: 'Personal projects' })).workspace.id;
const mv = await A.post(`/tickets/${nums[0]}/move`, { workspace_id: ws2 });
ok(mv.workspace_id === ws2 && mv.number === 1, 'moved to new ws as #1');
A.setWs(ws2);
const moved = await A.get('/tickets/1');
ok(moved.ticket.assignee_id === null && moved.timeline.some((c) => (c.changes || '').includes('moved')), 'moved ticket: assignee cleared (Dana not in ws2), note added');
await A.del('/tickets/1');
ok((await A.post('/tickets', { title: 'After the moved one' })).ticket.number === 2, 'deleting the moved #1 doesn’t free #1');
A.setWs(ws1);
const mv2 = await A.post(`/tickets/${afterDel.number}/move`, { workspace_id: ws2 });
A.setWs(ws2);
ok(mv2.number === 3 && (await A.get('/tickets/3')).timeline.some((c) => (c.changes || '').includes('Personal projects #3')), 'next ticket moved in is #3, note says so');
A.setWs(ws1);
err = await B.call('POST', `/tickets/${nums[1]}/move`, { workspace_id: ws2 }, { allowFail: true });
ok(err.error, 'Dana can’t move into a workspace she’s not in');

// my work across workspaces
A.setWs(ws2);
await A.post('/tickets', { title: 'Personal thing', assignee_id: jonah, due_date: '2026-12-10' });
A.setWs(ws1);
await A.post('/tickets', { title: 'LTL thing', assignee_id: jonah });
const mw = await A.get('/mywork');
ok(mw.tickets.length === 2 && new Set(mw.tickets.map((t) => t.workspace_id)).size === 2, 'my work spans workspaces');

// due filters
ok((await A.get('/tickets?q=due:2026-12')).tickets.every((t) => t.due_date.startsWith('2026-12')) && (await A.get('/tickets?q=due:2026-11')).tickets.length === 0, 'due month filter');

// "overdue" counts from the person's local date (x-bench-today), within a day of UTC's
{
  const day = (n) => new Date(Date.now() + n * 864e5).toISOString().slice(0, 10);
  const localdue = (await A.post('/tickets', { title: 'Localdue check', due_date: day(0) })).ticket;
  const view = (await A.post('/views', { name: 'Localdue overdue', query: 'Localdue due:overdue' })).view;
  const n = async (q, date) => (await A.call('GET', '/tickets?q=' + encodeURIComponent('Localdue ' + q), undefined, date === undefined ? {} : { 'x-bench-today': date })).tickets.length;
  const viewCount = async (date) => (await A.call('GET', '/views', undefined, { 'x-bench-today': date })).views.find((v) => v.id === view.id).count;
  // Run again if UTC midnight passes mid-check.
  for (let tries = 0; tries < 2; tries++) {
    const start = day(0);
    if (start !== localdue.due_date) await A.patch('/tickets/' + localdue.number, { due_date: start });
    const r = {
      tomorrow: await n('due:overdue', day(1)), today: await n('due:overdue', day(0)), none: await n('due:overdue'),
      garbage: await n('due:overdue', 'tomorrow'), far: await n('due:overdue', day(5)), loose: await n('due:overdue', day(1) + 'x'),
      dueToday: await n('due:today', day(1)), soon: await n('due:soon', day(-1)), view: await viewCount(day(1)),
    };
    if (day(0) !== start) continue;
    ok(r.tomorrow === 1 && r.view === 1, 'due:overdue with tomorrow as local date (search and saved view count)');
    ok(r.today === 0 && r.none === 0, 'due:overdue with today or no local date');
    ok(r.garbage === 0 && r.far === 0 && r.loose === 0, 'bad or far local date ignored, UTC used');
    ok(r.dueToday === 0 && r.soon === 1, 'due:today and due:soon follow the local date');
    break;
  }
  await A.del('/tickets/' + localdue.number);
  await A.del('/views/' + view.number);
}

// Too-long searches are a plain 400, not a server error (D1: 100 parameters, depth 100)
{
  const words = (n, f) => Array.from({ length: n }, (_, i) => f(i)).join(' ');
  const search = (q) => A.call('GET', '/tickets?q=' + encodeURIComponent(q), undefined, { allowFail: true });
  const tooMany = /too many words/;
  ok(tooMany.test((await search(words(150, (i) => 'word' + i))).error), '150-word search refused with a plain message');
  ok(tooMany.test((await search(words(150, (i) => 'tag:t' + i))).error), '150 tag: terms refused');
  ok(tooMany.test((await search('tag:' + words(21, (i) => 't' + i).replaceAll(' ', ','))).error), '21 comma tags refused');
  ok(Array.isArray((await search(words(20, (i) => 'word' + i))).tickets), '20 words still search');
  ok(Array.isArray((await search(words(20, (i) => 'tag:t' + i))).tickets), '20 tag: terms still search');
  ok(Array.isArray((await search(words(4, () => 'has:subtasks,files,links,github,due'))).tickets), '20 has: values still search');
  const long = (await A.post('/views', { name: 'Too long', query: words(150, (i) => 'w' + i) })).view;
  const ok1 = (await A.post('/views', { name: 'Fine', query: 'status:open' })).view;
  const vs = (await A.get('/views')).views;
  ok(vs.find((v) => v.id === long.id).count === undefined && typeof vs.find((v) => v.id === ok1.id).count === 'number', 'a view with too long a search loses only its own count');
  await A.del('/views/' + long.number);
  await A.del('/views/' + ok1.number);
  // Lists of ids go in as one JSON parameter, so more than 100 of them work.
  const bulk = await A.post('/tickets/bulk', { numbers: [nums[1], ...Array.from({ length: 150 }, (_, i) => 100000 + i)], set: { priority: 'high' } });
  ok(bulk.count === 1, 'bulk with 151 numbers');
  ok((await A.post('/inbox/read', { ids: Array.from({ length: 150 }, (_, i) => i + 1) })).ok === true, 'inbox read with 150 ids');
}

// templates CRUD
const nt = await A.post('/templates', { name: 'Weekly review', kind: 'task', body: '- [ ] inbox zero', tags: 'ops' });
await A.patch('/templates/' + nt.template.number, { name: 'Weekly review 2' });
ok((await A.get('/templates')).templates.some((x) => x.name === 'Weekly review 2'), 'template edit');
await A.del('/templates/' + nt.template.number);

// archive
const ms = await A.post('/milestones', { title: 'Old milestone' });
await A.patch('/milestones/' + ms.milestone.number, { archived: true });
ok((await A.get('/milestones')).milestones.find((m) => m.id === ms.milestone.id).archived_at, 'milestone archived');
const sp = await A.post('/specs', { title: 'Spec', body: 'x' });
await A.patch('/specs/' + sp.spec.number, { archived: true });
ok((await A.get('/specs')).specs[0].archived_at, 'spec archived');
const dm = await A.post('/demos', { title: 'Demo' });
await A.patch('/demos/' + dm.demo.number, { archived: true });
ok((await A.get('/demos')).demos[0].archived_at, 'demo archived');

// API tokens
const tk = await A.post('/tokens', { name: 'script' });
const tres = await fetch(BASE + '/api/tickets?ws=' + ws1 + '&q=status:open', { headers: { authorization: 'Bearer ' + tk.token } });
ok(tres.ok && (await tres.json()).tickets.length > 0, 'token GET works');
const tpost = await fetch(BASE + '/api/tickets?ws=' + ws1, { method: 'POST', headers: { authorization: 'Bearer ' + tk.token, 'content-type': 'application/json' }, body: JSON.stringify({ title: 'From API' }) });
ok(tpost.ok, 'token POST works without X-Bench');
const tmint = await fetch(BASE + '/api/tokens', { method: 'POST', headers: { authorization: 'Bearer ' + tk.token, 'content-type': 'application/json' }, body: '{}' });
ok(tmint.status === 403, 'token can’t mint tokens');
const bad = await fetch(BASE + '/api/tickets', { headers: { authorization: 'Bearer nope' } });
ok(bad.status === 401, 'bad token 401');
const noHeader = await fetch(BASE + '/api/tickets', { method: 'POST', headers: { cookie: 'x' }, body: '{}' });
ok(noHeader.status === 403, 'cookie writes still need X-Bench');

// webhooks CRUD
await A.post('/webhooks', { url: 'https://example.invalid/hook' });
ok((await A.get('/webhooks')).webhooks.length === 1, 'webhook added');
err = await A.call('POST', '/webhooks', { url: 'http://x' }, { allowFail: true });
ok(err.error, 'http webhook refused');

// GitHub
const integ = await A.patch('/integrations', { github: 'connect' });
ok(integ.github && integ.key === 'LTL', 'github connected');
const hookPath = new URL(integ.github.url).pathname;
const gh = async (event, payload, secret = integ.github.secret) => {
  const body = JSON.stringify(payload);
  const sig = 'sha256=' + crypto.createHmac('sha256', secret).update(body).digest('hex');
  return fetch(BASE + hookPath, { method: 'POST', headers: { 'x-github-event': event, 'x-hub-signature-256': sig, 'content-type': 'application/json' }, body });
};
ok((await gh('ping', { zen: 'hi' })).ok, 'github ping');
ok((await gh('ping', {}, 'wrong')).status === 401, 'bad signature refused');
const target = (await A.post('/tickets', { title: 'Header wraps', status: 'todo' })).ticket;
const repo = { full_name: 'jonuts/microbrands', default_branch: 'main' };
let res = await gh('pull_request', { action: 'opened', repository: repo, pull_request: { number: 5, title: `Header tweak LTL-${target.number}`, body: '', html_url: 'https://github.com/jonuts/microbrands/pull/5', state: 'open', merged: false, draft: false, head: { ref: 'header' }, user: { login: 'jonuts' } } });
ok(res.ok, 'pr opened hook ' + res.status);
d = await A.get('/tickets/' + target.number);
ok(d.ticket.status === 'review' && d.refs.length === 1 && d.refs[0].state === 'open', 'PR open → review, ref stored');
res = await gh('pull_request', { action: 'closed', repository: repo, pull_request: { number: 5, title: `Header tweak LTL-${target.number}`, body: '', html_url: 'https://github.com/jonuts/microbrands/pull/5', state: 'closed', merged: true, draft: false, head: { ref: 'header' }, user: { login: 'jonuts' } } });
d = await A.get('/tickets/' + target.number);
ok(d.ticket.status === 'review' && d.refs[0].state === 'merged', 'merge without closing word keeps status, updates ref');
res = await gh('push', { ref: 'refs/heads/main', repository: repo, commits: [{ id: 'abcdef1234567', message: `Fixes LTL-${target.number}\n\nmore`, url: 'https://github.com/jonuts/microbrands/commit/abcdef1', author: { username: 'jonuts' } }] });
d = await A.get('/tickets/' + target.number);
ok(d.ticket.status === 'done' && d.refs.length === 2, 'push "Fixes" on main closes ticket');
ok(d.timeline.some((c) => c.user_id === null && (c.changes || '').includes('github')), 'github note in timeline');
const t5 = (await A.post('/tickets', { title: 'branch closes', status: 'doing' })).ticket;
await gh('pull_request', { action: 'closed', repository: repo, pull_request: { number: 6, title: 'stuff', body: '', html_url: 'https://github.com/jonuts/microbrands/pull/6', state: 'closed', merged: true, draft: false, head: { ref: `ltl-${t5.number}-stuff` }, user: { login: 'jonuts' } } });
ok((await A.get('/tickets/' + t5.number)).ticket.status === 'done', 'branch name ref closes on merge');

// export + import round trip into a fresh workspace
const exp = await A.get('/export?ws=' + ws1);
ok(exp.workspace.id === ws1 && exp.templates.length >= 3 && Array.isArray(exp.links), 'export has templates & links');
const ws3 = (await A.post('/workspaces', { name: 'Import test' })).workspace.id;
A.setWs(ws3);
const imp = await A.post('/import', exp);
ok(imp.counts.tickets === exp.tickets.length && imp.counts.comments > 0, 'import counts ' + JSON.stringify(imp.counts));
const impParent = await A.get('/tickets/' + t1.number);
ok(impParent.ticket.title === 'Parent ticket' && impParent.subtasks.length === 2, 'import kept numbers and subtasks');
// CSV-style import
const csvImp = await A.post('/import', { tickets: [{ title: 'From CSV', status: 'todo', assignee: 'jonah@example.com', tags: 'a b', due_date: '2026-12-20' }] });
ok(csvImp.counts.tickets === 1, 'csv-style import');
const maxImported = Math.max(...exp.tickets.map((t) => t.number));
const csvT = (await A.get('/tickets?q=' + encodeURIComponent('"From CSV"'))).tickets[0];
ok(csvT?.number === maxImported + 1, `after an import keeping numbers up to #${maxImported}, the CSV ticket is #${csvT?.number}`);
ok((await A.post('/tickets', { title: 'After import' })).ticket.number === maxImported + 2, 'and the next new ticket follows it');
A.setWs(ws1);

// notify prefs + push key
const np = await A.get('/notify');
ok(np.vapid_key && np.vapid_key.length > 80 && np.prefs.push === 'mentions', 'vapid key + prefs');
await A.patch('/notify', { email: 'all', push: 'off' });
ok((await A.get('/notify')).prefs.email === 'all', 'prefs saved');

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
