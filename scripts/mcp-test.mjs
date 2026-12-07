// End-to-end test of the Claude connector: OAuth sign-in like Claude does it, then every tool through the official MCP client.
// Run after scripts/smoke-test.mjs against `wrangler pages dev` (needs: npm i -D @modelcontextprotocol/sdk).
import crypto from 'node:crypto';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';

const BASE = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { if (!c) fails++; console.log(c ? 'ok  ' : 'FAIL', m); };
const b64u = (b) => Buffer.from(b).toString('base64url');

// discovery
const prm = await (await fetch(BASE + '/.well-known/oauth-protected-resource/mcp')).json();
ok(prm.resource === BASE + '/mcp' && prm.authorization_servers[0] === BASE, 'protected resource metadata');
const asm = await (await fetch(BASE + '/.well-known/oauth-authorization-server')).json();
ok(asm.code_challenge_methods_supported.includes('S256') && asm.registration_endpoint, 'auth server metadata');

// dynamic registration
const reg = await (await fetch(asm.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ client_name: 'Claude', redirect_uris: ['https://claude.ai/api/mcp/auth_callback'], token_endpoint_auth_method: 'none' }) })).json();
ok(reg.client_id && !reg.client_secret, 'registered public client ' + reg.client_id);
const bad = await fetch(asm.registration_endpoint, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ redirect_uris: ['http://evil.com/cb'] }) });
ok(bad.status === 400, 'non-https redirect refused');

// authorize: not signed in → login form
const verifier = b64u(crypto.randomBytes(32));
const challenge = b64u(crypto.createHash('sha256').update(verifier).digest());
const params = { response_type: 'code', client_id: reg.client_id, redirect_uri: 'https://claude.ai/api/mcp/auth_callback', code_challenge: challenge, code_challenge_method: 'S256', state: 'xyz', scope: 'bench', resource: BASE + '/mcp' };
let res = await fetch(asm.authorization_endpoint + '?' + new URLSearchParams(params), { redirect: 'manual' });
let html = await res.text();
ok(res.status === 200 && html.includes('Sign in to connect Claude'), 'login page shown');
const usesCodes = html.includes('Email me a code');
ok(res.headers.get('x-frame-options') === 'DENY', 'not frameable');
let cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
const csrf = () => html.match(/name="csrf" value="([^"]+)"/)[1];
// wrong redirect is an error page, not a redirect
const evil = await fetch(asm.authorization_endpoint + '?' + new URLSearchParams({ ...params, redirect_uri: 'https://evil.example/cb' }), { redirect: 'manual' });
ok(evil.status === 200 && (await evil.text()).includes('return address'), 'unknown redirect_uri refused without redirecting');
// missing csrf
res = await fetch(asm.authorization_endpoint, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookies.join('; ') }, body: new URLSearchParams({ ...params, action: 'allow', csrf: 'nope' }) });
ok((await res.text()).includes('expired'), 'bad csrf refused');
const form = (extra) => fetch(asm.authorization_endpoint, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookies.join('; ') }, body: new URLSearchParams({ ...params, csrf: csrf(), ...extra }) });
if (usesCodes) {
  res = await form({ action: 'send_code', email: 'jonah@example.com' });
  html = await res.text();
  cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  const dev = html.match(/dev: (\d{6})/)?.[1];
  res = await form({ action: 'verify_code', email: 'jonah@example.com', code: '000000' });
  html = await res.text();
  ok(html.includes('isn’t right'), 'wrong code message');
  cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  res = await form({ action: 'verify_code', email: 'jonah@example.com', code: dev });
} else {
  res = await form({ action: 'login', email: 'jonah@example.com', password: 'wrong-pass' });
  html = await res.text();
  ok(html.includes('don’t match'), 'wrong password message');
  cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
  res = await form({ action: 'login', email: 'jonah@example.com', password: 'password123' });
}
html = await res.text();
ok(html.includes('Connect Claude to Bench?') && html.includes('Jonah Test'), 'consent page after login');
cookies = res.headers.getSetCookie().map((c) => c.split(';')[0]);
// allow
res = await fetch(asm.authorization_endpoint, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookies.join('; ') }, body: new URLSearchParams({ ...params, action: 'allow', csrf: csrf() }) });
const loc = new URL(res.headers.get('location'));
ok(res.status === 302 && loc.origin + loc.pathname === 'https://claude.ai/api/mcp/auth_callback' && loc.searchParams.get('state') === 'xyz', 'redirected back with code');
const code = loc.searchParams.get('code');
// token: wrong verifier
let tr = await fetch(asm.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code, client_id: reg.client_id, redirect_uri: params.redirect_uri, code_verifier: b64u(crypto.randomBytes(32)) }) });
ok(tr.status === 400, 'wrong PKCE verifier refused (and burns the code)');
// need a new code since that one was consumed
res = await fetch(asm.authorization_endpoint + '?' + new URLSearchParams(params), { redirect: 'manual', headers: { cookie: cookies.join('; ') } });
html = await res.text();
ok(html.includes('Connect Claude to Bench?'), 'already signed in → straight to consent');
cookies = [...cookies.filter((c) => !c.startsWith('bench_oauth=')), ...res.headers.getSetCookie().map((c) => c.split(';')[0])];
res = await fetch(asm.authorization_endpoint, { method: 'POST', redirect: 'manual', headers: { 'content-type': 'application/x-www-form-urlencoded', cookie: cookies.join('; ') }, body: new URLSearchParams({ ...params, action: 'allow', csrf: csrf() }) });
const code2 = new URL(res.headers.get('location')).searchParams.get('code');
tr = await fetch(asm.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: code2, client_id: reg.client_id, redirect_uri: params.redirect_uri, code_verifier: verifier }) });
const tokens = await tr.json();
ok(tr.status === 200 && tokens.access_token && tokens.refresh_token && tokens.expires_in > 0, 'tokens issued');
const reuse = await fetch(asm.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'authorization_code', code: code2, client_id: reg.client_id, code_verifier: verifier }) });
ok(reuse.status === 400, 'code can’t be reused');

// MCP via the official SDK
const client = new Client({ name: 'e2e', version: '1.0.0' });
const transport = new StreamableHTTPClientTransport(new URL(BASE + '/mcp'), { requestInit: { headers: { authorization: 'Bearer ' + tokens.access_token } } });
await client.connect(transport);
ok(client.getServerVersion()?.name === 'bench', 'MCP initialize');
ok(/Bench is a small project tracker/.test(client.getInstructions() || ''), 'server instructions');
const { tools } = await client.listTools();
ok(tools.length === 17, 'tools listed: ' + tools.map((t) => t.name).join(', '));
const call = async (name, args = {}) => {
  const r = await client.callTool({ name, arguments: args });
  return { text: r.content.map((c) => c.text).join('\n'), err: r.isError };
};
let r = await call('list_workspaces');
ok(/Lug to Lug \(id \d+, ticket key LTL\) \[default\]/.test(r.text), 'list_workspaces');
console.log(r.text.split('\n').slice(0, 4).join('\n'));
r = await call('search_tickets', { query: 'status:open', limit: 3 });
ok(/match “status:open”/.test(r.text) && !r.err, 'search_tickets');
console.log(r.text);
r = await call('create_ticket', { title: 'Made by Claude', description: 'Checking @dana', kind: 'bug', priority: 'high', assignee: 'me', tags: 'mcp test', parent: 1 });
ok(/^Created #\d+ \[new, bug, high\] Made by Claude · Jonah Test \(you\)/.test(r.text), 'create_ticket: ' + r.text.split('\n')[0]);
const n = Number(r.text.match(/#(\d+)/)[1]);
r = await call('update_ticket', { number: n, status: 'doing', add_tags: 'claude', remove_tags: 'test', due_date: '2026-12-20' });
ok(/\[doing, bug, high\]/.test(r.text) && /#mcp #claude/.test(r.text) && /due 2026-12-20/.test(r.text), 'update_ticket: ' + r.text);
r = await call('add_comment', { number: n, text: 'Fixed in abc123', status: 'review' });
ok(/Commented on #\d+ .* and set it to review/.test(r.text), 'add_comment');
r = await call('link_tickets', { number: n, kind: 'blocked_by', other: 4 });
ok(/blocked by #4/.test(r.text), 'link_tickets');
r = await call('get_ticket', { number: n });
ok(/# #\d+ Made by Claude/.test(r.text) && /Subtask of #1/.test(r.text) && /blocked by #4/.test(r.text) && /Fixed in abc123/.test(r.text), 'get_ticket full');
console.log(r.text);
r = await call('get_ticket', { number: 99999 });
ok(r.err && /doesn’t exist/.test(r.text), 'missing ticket is a tool error: ' + r.text);
r = await call('update_ticket', { number: n, assignee: 'zelda' });
ok(r.err && /No one called/.test(r.text), 'unknown assignee explained');
r = await call('search_tickets', { query: 'status:open', workspace: 'personal' });
ok(!r.err && /Personal projects/.test(r.text), 'workspace by partial name');
r = await call('search_tickets', { query: Array.from({ length: 150 }, (_, i) => 'word' + i).join(' ') });
ok(r.err && /too many words/.test(r.text), 'too-long search is a readable tool error: ' + r.text);
r = await call('search_tickets', { workspace: 'nope' });
ok(r.err && /No workspace/.test(r.text), 'unknown workspace explained');
r = await call('my_work');
ok(/assigned to Jonah Test/.test(r.text) && /## Personal projects/.test(r.text), 'my_work');
r = await call('inbox', { unread_only: false });
ok(!r.err, 'inbox: ' + r.text.split('\n')[0]);
r = await call('list_specs', { include_archived: true });
ok(/archived/.test(r.text), 'list_specs');
r = await call('get_spec', { spec: 'Spec' });
ok(/^# Spec/.test(r.text) && /Signed off/.test(r.text), 'get_spec by title');
r = await call('list_milestones');
ok(!r.err, 'list_milestones: ' + r.text.split('\n')[0]);
r = await call('recent_activity', { limit: 5 });
ok(/Jonah Test \(you\) via Claude commented on ticket #\d+ Made by Claude/.test(r.text), 'recent_activity shows the comment by the user, via Claude');
console.log(r.text);

// Claude as an assignee (#4): a member you hand tickets to, picked up through my_work.
r = await call('list_workspaces');
ok(/Claude \(agent/.test(r.text), 'Claude is listed as an agent member');
r = await call('create_ticket', { title: 'Handed to Claude', kind: 'task', assignee: 'Claude' });
const handed = Number(r.text.match(/#(\d+)/)[1]);
ok(!r.err && handed, 'ticket created and assigned to Claude: ' + r.text);
r = await call('my_work', { for: 'claude' });
ok(new RegExp(`assigned to Claude:[\\s\\S]*#${handed} `).test(r.text), 'my_work for claude lists it');
r = await call('my_work');
ok(!new RegExp(`#${handed} `).test(r.text), 'my_work for me does not');
r = await call('search_tickets', { query: 'assignee:claude status:open' });
ok(new RegExp(`#${handed} `).test(r.text), 'search assignee:claude finds it');
r = await call('add_comment', { number: handed, text: 'Done: see PR', status: 'review' });
r = await call('update_ticket', { number: handed, assignee: 'me' });
r = await call('get_ticket', { number: handed });
ok(/\*\*Jonah Test \(you\) via Claude\*\*/.test(r.text), 'discussion shows "via Claude": ' + (r.text.match(/\*\*Jonah[^*]*\*\*/) || [''])[0]);
ok(/Bench is a small project tracker[\s\S]*Never set "done" yourself on a Claude ticket/.test(client.getInstructions()), 'hand-back rule in instructions');

// Writing specs and milestones (#2).
r = await call('create_spec', { title: 'Checkout flow', body: '# Checkout\n\n- [ ] Pay with card\n- [ ] Pay with card\n- [ ] Email receipt\n' });
const specId = Number(r.text.match(/Created spec (\d+)/)?.[1]);
ok(!r.err && specId && /draft, revision 1/.test(r.text), 'create_spec: ' + r.text.split('\n')[0]);
r = await call('update_spec', { spec: 'Checkout flow', edits: [{ find: 'Pay with card', replace: 'Pay with Apple Pay' }] });
ok(r.err && /appears 2 times/.test(r.text), 'update_spec refuses an ambiguous find');
r = await call('update_spec', { spec: String(specId), edits: [{ find: 'Email receipt', replace: 'Email a receipt' }] });
ok(!r.err && /revision 2/.test(r.text), 'update_spec find/replace makes a new revision');
r = await call('get_spec', { spec: 'Checkout' });
ok(/Email a receipt/.test(r.text) && /Pay with card/.test(r.text), 'get_spec shows the edit');
r = await call('update_spec', { spec: 'Checkout', body: 'x', edits: [{ find: 'a', replace: 'b' }] });
ok(r.err, 'body and edits together refused');
const viaApi = (method, path, body) => fetch(BASE + '/api' + path, { method, headers: { authorization: 'Bearer ' + tokens.access_token, 'content-type': 'application/json' }, body: body ? JSON.stringify(body) : undefined });
let res2 = await viaApi('POST', `/specs/${specId}/signoff`, {});
ok(res2.status === 403, 'Claude can’t sign off a spec');
res2 = await viaApi('PATCH', `/specs/${specId}`, { status: 'agreed' });
ok(res2.status === 403, 'Claude can’t mark a spec agreed');
res2 = await viaApi('DELETE', `/specs/${specId}/signoff`);
ok(res2.status === 403, 'Claude can’t withdraw a sign-off either');
res2 = await viaApi('PATCH', `/specs/${specId}`, { body: 'changed + agreed', base_version: 2, status: 'agreed' });
ok(res2.status === 403, 'Claude can’t edit and mark agreed in one request');
res2 = await viaApi('POST', `/import`, { tickets: [{ title: 'x' }], specs: [{ title: 'Sneaky', body: 'x', status: 'agreed' }] });
ok(res2.status === 403, 'Claude can’t import a spec as agreed (session-only)');
const sgot = await (await viaApi('GET', `/specs/${specId}`)).json();
ok(sgot.spec.status !== 'agreed' && sgot.signoffs.length === 0, 'the spec is still unsigned and not agreed after every attempt');
let tl2 = await client.listTools();
ok(!tl2.tools.some((t) => /sign|agree/i.test(t.name)), 'no MCP tool is named for sign-off or agreeing');
const upd = tl2.tools.find((t) => t.name === 'update_spec');
ok(!upd.inputSchema.properties.status.enum.includes('agreed'), 'update_spec status enum has no "agreed"');
r = await client.callTool({ name: 'update_spec', arguments: { spec: String(specId), status: 'agreed' } }).then((x) => ({ err: x.isError, text: x.content[0].text }), (e) => ({ err: true, text: String(e.message) }));
ok(r.err, 'update_spec with status "agreed" is refused even if sent anyway: ' + r.text.slice(0, 80));
const sgot2 = await (await viaApi('GET', `/specs/${specId}`)).json();
ok(sgot2.spec.status !== 'agreed', 'still not agreed');
r = await call('update_spec', { spec: 'Checkout', status: 'review' });
ok(!r.err && /\[review\]/.test(r.text), 'update_spec status → review');
r = await call('create_ticket', { title: 'Apple Pay', spec: 'Checkout' });
const specTicket = Number(r.text.match(/#(\d+)/)[1]);
r = await call('get_spec', { spec: 'Checkout' });
ok(new RegExp(`#${specTicket} \\[new\\] Apple Pay`).test(r.text), 'create_ticket with spec links it');
// Tickets from spec lines (#1).
r = await call('create_ticket', { title: 'Receipts', spec: 'Checkout', spec_ref: '- [ ] Email a receipt' });
const lineTicket = Number(r.text.match(/#(\d+)/)?.[1]);
ok(!r.err && lineTicket, 'create_ticket with spec_ref: ' + r.text.split('\n')[0]);
r = await call('create_ticket', { title: 'Nope', spec: 'Checkout', spec_ref: 'Pay in gold bars' });
ok(r.err && /isn’t in the spec/.test(r.text), 'spec_ref must be a line of the spec');
r = await call('get_ticket', { number: lineTicket });
ok(/## From spec “Checkout flow”/.test(r.text) && /> - \[ \] Email a receipt/.test(r.text) && !/has since changed/.test(r.text), 'get_ticket shows the source line');
r = await call('get_spec', { spec: 'Checkout' });
ok(new RegExp(`#${lineTicket} \\[new\\] Receipts · from the line`).test(r.text), 'get_spec lists the ticket with its line');
await call('update_spec', { spec: 'Checkout', edits: [{ find: 'Email a receipt', replace: 'Text a receipt' }] });
r = await call('get_ticket', { number: lineTicket });
ok(/has since changed/.test(r.text), 'edited line is flagged on the ticket');
r = await call('update_ticket', { number: lineTicket, spec: 'Checkout' });
r = await call('get_ticket', { number: lineTicket });
ok(/## From spec/.test(r.text), 'same spec keeps the source line');
r = await call('update_ticket', { number: lineTicket, spec: 'none' });
r = await call('get_ticket', { number: lineTicket });
ok(!/## From spec/.test(r.text), 'unlinking the spec forgets the line');
r = await call('update_spec', { spec: 'Checkout', archived: true });
ok(/archived/.test(r.text), 'update_spec archives');
r = await call('create_milestone', { title: 'Launch', goals: 'Ship checkout', due_date: '2027-01-15' });
ok(!r.err && /target 2027-01-15/.test(r.text), 'create_milestone');
r = await call('update_milestone', { milestone: 'Launch', due_date: '2027-02-01', completed: true });
ok(!r.err && /target 2027-02-01/.test(r.text) && /completed/.test(r.text), 'update_milestone');
r = await call('recent_activity', { limit: 12 });
ok(/via Claude created the spec|via Claude created spec/i.test(r.text) || /via Claude .*Checkout flow/.test(r.text), 'spec writes show in activity via Claude');

// Audit: every write the connector makes is recorded "via Claude" (activity and ticket timeline).
const actRows = async () => (await (await viaApi('GET', '/activity')).json()).items;
const before = Math.max(0, ...(await actRows()).map((x) => x.id));
const A = await call('create_ticket', { title: 'Audit A', kind: 'task' });
const an = Number(A.text.match(/#(\d+)/)[1]);
const B = await call('create_ticket', { title: 'Audit B', kind: 'task', parent: an });
const bn = Number(B.text.match(/#(\d+)/)[1]);
await call('update_ticket', { number: an, status: 'doing' });
await call('update_ticket', { number: an, assignee: 'Claude' });
await call('update_ticket', { number: an, add_tags: 'audit', priority: 'high', due_date: '2027-03-01' });
await call('update_ticket', { number: an, description: 'new text' });
await call('update_ticket', { number: an, milestone: 'Launch' });
await call('add_comment', { number: an, text: 'audit comment' });
await call('add_comment', { number: an, text: 'closing', status: 'done' });
await call('link_tickets', { number: an, kind: 'relates', other: bn });
await call('link_tickets', { number: bn, kind: 'duplicates', other: an });
await call('create_spec', { title: 'Audit spec', body: '- one\n- two\n' });
await call('update_spec', { spec: 'Audit spec', body: '- one\n- two\n- three\n' });
await call('update_spec', { spec: 'Audit spec', status: 'review' });
await call('update_spec', { spec: 'Audit spec', archived: true });
await call('create_milestone', { title: 'Audit milestone' });
await call('update_milestone', { milestone: 'Audit milestone', completed: true });
await call('update_milestone', { milestone: 'Audit milestone', archived: true });
const fresh = (await actRows()).filter((x) => x.id > before);
ok(fresh.length >= 12, `audit produced ${fresh.length} activity rows`);
ok(fresh.every((x) => x.via === 'Claude'), 'every activity row from MCP writes says via Claude' + (fresh.some((x) => x.via !== 'Claude') ? ': ' + JSON.stringify(fresh.filter((x) => x.via !== 'Claude').map((x) => x.verb + ' ' + x.target_type)) : ''));
for (const [type, verb] of [['ticket', 'created'], ['ticket', 'updated'], ['ticket', 'commented'], ['spec', 'created'], ['spec', 'edited'], ['spec', 'status'], ['spec', 'archived'], ['milestone', 'created'], ['milestone', 'completed'], ['milestone', 'archived']]) {
  ok(fresh.some((x) => x.target_type === type && x.verb === verb && x.via === 'Claude'), `activity: ${verb} ${type} via Claude`);
}
const tick = (await (await viaApi('GET', `/tickets/${an}`)).json());
const rows = tick.timeline.filter((c) => c.user_id);
ok(rows.length >= 3 && rows.every((c) => c.via === 'Claude'), 'ticket timeline rows (changes, comments, links) all say via Claude: ' + rows.length);
const tickB = (await (await viaApi('GET', `/tickets/${bn}`)).json());
ok(tickB.timeline.filter((c) => c.user_id).every((c) => c.via === 'Claude'), 'linked ticket’s timeline rows say via Claude too');
await client.close();

// A personal API token used through /mcp is Claude too, so it's marked and can't sign off.
{
  const jp = (path, body) => fetch(BASE + '/api' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bench': '1' }, body: JSON.stringify(body) });
  let lg;
  if (usesCodes) { const { dev_code } = await (await jp('/login/code', { email: 'jonah@example.com' })).json(); lg = await jp('/login/verify', { email: 'jonah@example.com', code: dev_code }); }
  else lg = await jp('/login', { email: 'jonah@example.com', password: 'password123' });
  const ck = lg.headers.get('set-cookie').split(';')[0];
  const ptk = (await (await fetch(BASE + '/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bench': '1', cookie: ck }, body: JSON.stringify({ name: 'audit' }) })).json()).token;
  const rpc = async (name, args) => (await (await fetch(BASE + '/mcp', { method: 'POST', headers: { 'x-api-key': ptk, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } }) })).json()).result;
  await rpc('create_ticket', { title: 'Personal token audit' });
  const ac = (await (await fetch(BASE + '/api/activity', { headers: { cookie: ck } })).json()).items;
  ok(ac[0].verb === 'created' && ac[0].via === 'Claude', 'personal token through /mcp is marked via Claude');
}

// refresh + revoke
const rf = await fetch(asm.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: reg.client_id }) });
const t2 = await rf.json();
ok(rf.status === 200 && t2.access_token !== tokens.access_token && t2.refresh_token !== tokens.refresh_token, 'refresh rotates tokens');
const oldRefresh = await fetch(asm.token_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ grant_type: 'refresh_token', refresh_token: tokens.refresh_token, client_id: reg.client_id }) });
ok(oldRefresh.status === 400, 'old refresh token no longer works');
const ping = (tok) => fetch(BASE + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + tok, 'content-type': 'application/json', accept: 'application/json, text/event-stream' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }) });
ok((await ping(t2.access_token)).status === 200, 'new access token works');
await fetch(asm.revocation_endpoint, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams({ token: t2.refresh_token }) });
const after = await ping(t2.access_token);
ok(after.status === 401 && /resource_metadata/.test(after.headers.get('www-authenticate')), 'revoked → 401 with sign-in hint');
// personal API token via x-api-key header (Claude Code / header setup)
const jpost = (path, body) => fetch(BASE + '/api' + path, { method: 'POST', headers: { 'content-type': 'application/json', 'x-bench': '1' }, body: JSON.stringify(body) });
let login;
if (usesCodes) {
  const { dev_code } = await (await jpost('/login/code', { email: 'jonah@example.com' })).json();
  login = await jpost('/login/verify', { email: 'jonah@example.com', code: dev_code });
} else login = await jpost('/login', { email: 'jonah@example.com', password: 'password123' });
const sc = login.headers.get('set-cookie').split(';')[0];
const pt = await (await fetch(BASE + '/api/tokens', { method: 'POST', headers: { 'content-type': 'application/json', 'x-bench': '1', cookie: sc }, body: JSON.stringify({ name: 'Claude Code' }) })).json();
const viaKey = await fetch(BASE + '/mcp', { method: 'POST', headers: { 'x-api-key': pt.token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'my_work', arguments: {} } }) });
const vk = await viaKey.json();
ok(viaKey.status === 200 && /assigned to Jonah/.test(vk.result.content[0].text), 'personal token via x-api-key works');
const notif = await fetch(BASE + '/mcp', { method: 'POST', headers: { 'x-api-key': pt.token, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) });
ok(notif.status === 202, 'notification → 202');
const grants = await (await fetch(BASE + '/api/connections', { headers: { cookie: sc } })).json();
ok(Array.isArray(grants.connections), 'connections listed: ' + JSON.stringify(grants.connections?.map((g) => g.client_name)));
const tl = await (await fetch(BASE + '/api/tokens', { headers: { cookie: sc } })).json();
ok(tl.tokens.every((t) => t.name !== 'Claude' ), 'oauth tokens hidden from personal token list');
// Claude can't be signed in as.
const agentCode = await (await jpost('/login/code', { email: 'claude@agent.invalid' })).json();
ok(agentCode.sent && !agentCode.dev_code, 'no login code for the Claude user');
const sess = await (await fetch(BASE + '/api/session', { headers: { cookie: sc } })).json();
ok(sess.members.filter((m) => m.kind === 'agent').length === 1, 'session lists one agent member');
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
