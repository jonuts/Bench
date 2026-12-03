// Changes made elsewhere (another person, an API token, or Claude through the MCP endpoint) must move
// /api/pulse, which is what open pages poll to reload themselves. Run on a fresh local database:
//   npx wrangler pages dev --port 8802 --binding LOG_LOGIN_CODES=1 ; BASE=http://localhost:8802 node scripts/refresh-test.mjs
const B = process.env.BASE || 'http://localhost:8788';
let fails = 0, cookie = '', ws = null;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
async function api(method, path, body, token) {
  const h = { 'x-bench': '1', ...(token ? { authorization: 'Bearer ' + token } : { cookie }), ...(ws ? { 'x-bench-workspace': String(ws) } : {}) };
  if (body !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(B + '/api' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${t.slice(0, 200)}`);
  return j;
}
const code = await api('POST', '/signup/code', { email: 'refresh@example.com' });
const su = await api('POST', '/signup', { name: 'Refresh', email: 'refresh@example.com', code: code.dev_code, workspace_name: 'Refresh ws' });
ws = su.workspace.id;
const token = (await api('POST', '/tokens', { name: 'test' })).token;
let rpcId = 0;
const mcp = async (name, args) => {
  const r = await (await fetch(B + '/mcp', { method: 'POST', headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: ++rpcId, method: 'tools/call', params: { name, arguments: args } }) })).json();
  if (r.error || r.result?.isError) throw new Error(name + ': ' + JSON.stringify(r.error || r.result));
  return r.result;
};
const mark = async () => { const p = await api('GET', '/pulse'); return `${p.latest}:${p.rev}`; };
let m = await mark();
async function moves(label, fn) {
  await fn();
  const n = await mark();
  ok(n !== m, `pulse moves after: ${label}`);
  m = n;
}
ok((await mark()) === m, 'pulse is steady when nothing changed');
const t = (await api('POST', '/tickets', { title: 'First' })).ticket;
m = await mark();
await moves('MCP create_ticket', () => mcp('create_ticket', { title: 'From Claude' }));
await moves('MCP update_ticket (status)', () => mcp('update_ticket', { number: t.number, status: 'doing' }));
await moves('MCP update_ticket again within 5 min (activity entry replaced)', () => mcp('update_ticket', { number: t.number, status: 'review' }));
await moves('MCP add_comment', () => mcp('add_comment', { number: t.number, text: 'hello' }));
const c1 = (await api('POST', '/comments', { parent_type: 'ticket', parent_id: t.number, body: 'mine' })).comment;
m = await mark();
await moves('edit a comment', () => api('PATCH', '/comments/' + c1.id, { body: 'mine, edited' }));
await moves('delete a comment', () => api('DELETE', '/comments/' + c1.id));
await moves('API token PATCH ticket', () => api('PATCH', '/tickets/' + t.number, { priority: 'high' }, token));
await moves('delete ticket', () => api('DELETE', '/tickets/' + t.number));
console.log(fails ? fails + ' FAILED' : 'all passed'); process.exit(fails ? 1 : 0);
