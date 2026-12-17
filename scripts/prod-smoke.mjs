// Production smoke test: checks a deployed Bench without touching anyone's data.
//
//   BASE=https://benchpm.win npm run smoke:prod                         # public checks only
//   BASE=https://benchpm.win BENCH_TOKEN=bench_… npm run smoke:prod     # plus a signed-in round trip
//
// Public checks change nothing. With BENCH_TOKEN (Settings → API tokens) the script makes a
// scratch workspace called "Smoke test …", exercises it, and deletes it again, files included.
// Your other workspaces are only read. If it stops halfway, it says which workspace to delete.
import crypto from 'node:crypto';

const BASE = (process.env.BASE || 'http://localhost:8788').replace(/\/+$/, '');
const TOKEN = process.env.BENCH_TOKEN || '';
const origin = new URL(BASE).origin;
const local = ['localhost', '127.0.0.1'].includes(new URL(BASE).hostname);

let failures = 0;
const ok = (cond, msg, detail) => {
  if (!cond) { failures++; console.log('FAIL', msg + (detail !== undefined ? ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})` : '')); }
  else console.log('ok  ', msg);
  return cond;
};
const section = (s) => console.log(`\n# ${s}`);

async function get(path, init = {}) {
  const res = await fetch(BASE + path, { redirect: 'manual', ...init });
  const type = res.headers.get('content-type') || '';
  const body = type.includes('json') ? await res.json().catch(() => null) : await res.text();
  return { res, status: res.status, type, body };
}

// ---------- Public: pages, assets, headers ----------
section(`Public checks on ${BASE}`);

const home = await get('/');
ok(home.status === 200 && home.type.includes('text/html'), 'home page loads', home.status);
ok(typeof home.body === 'string' && /<title>[^<]+<\/title>/.test(home.body), 'home page has a title');
ok(typeof home.body === 'string' && home.body.includes(`<meta property="og:url" content="${origin}/">`), 'social preview links point at this address');
ok(home.res.headers.get('x-content-type-options') === 'nosniff' && /sameorigin/i.test(home.res.headers.get('x-frame-options') || ''), 'security headers are set');

// Every file the service worker installs, and every module the app imports, must be there:
// one missing file breaks offline install or the whole app for everyone.
const sw = await get('/sw.js');
ok(sw.status === 200 && /no-cache/.test(sw.res.headers.get('cache-control') || ''), 'service worker served with no-cache');
const shell = typeof sw.body === 'string' ? [...(sw.body.match(/const SHELL = \[([\s\S]*?)\];/)?.[1] || '').matchAll(/'([^']+)'/g)].map((m) => m[1]) : [];
ok(shell.length > 10, `service worker lists ${shell.length} app files`);
const missing = [];
for (const p of shell) if ((await fetch(BASE + p, { method: 'HEAD' })).status !== 200) missing.push(p);
ok(!missing.length, 'every service worker file loads', missing.join(', '));

const seen = new Set();
const queue = ['/js/main.js'];
const broken = [];
while (queue.length) {
  const p = queue.shift();
  if (seen.has(p)) continue;
  seen.add(p);
  const r = await fetch(BASE + p);
  if (r.status !== 200) { broken.push(`${p} ${r.status}`); continue; }
  const src = await r.text();
  for (const m of src.matchAll(/(?:\bfrom\s*|\bimport\s*\(?\s*)['"](\.{1,2}\/[^'"]+|\/[^'"]+)['"]/g)) {
    queue.push(new URL(m[1], BASE + p).pathname);
  }
}
ok(!broken.length && seen.size > 5, `all ${seen.size} front-end modules load`, broken.join(', '));

for (const p of ['/app.css', '/manifest.webmanifest', '/favicon.svg', '/og-image.png', '/icons/apple-touch-icon.png', '/policy.html', '/tos.html', '/widget.js']) {
  const r = await fetch(BASE + p, { method: 'HEAD' });
  ok(r.status === 200, `${p} loads`, r.status);
}
const widget = await fetch(BASE + '/widget.js', { method: 'HEAD' });
ok(widget.headers.get('access-control-allow-origin') === '*', 'feedback widget can be loaded by other sites');

const lost = await get('/no-such-page-' + Date.now());
ok(lost.status === 404 && lost.type.includes('text/html') && /bench@toranify\.com/.test(String(lost.body)), 'unknown page: friendly 404 with the contact address', lost.status);

if (origin.startsWith('https:')) {
  const plain = await fetch(origin.replace(/^https:/, 'http:') + '/', { redirect: 'manual' }).catch(() => null);
  ok(plain && [301, 302, 307, 308].includes(plain.status) && (plain.headers.get('location') || '').startsWith('https:'), 'http:// redirects to https://', plain?.status);
}

// ---------- Public: API and connector ----------
section('API without signing in');

const session = await get('/api/session');
ok(session.status === 200 && session.body && session.body.user === null, 'session answers for a signed-out visitor', session.status);
const auth = session.body?.auth || {};
ok(session.body?.needs_setup === false, 'Bench is set up (no first-run screen)');
if (!local) {
  ok(auth.email && auth.google, 'sign-in by emailed code and Google are both on', auth);
  ok(!auth.password, 'no password sign-in');
  console.log(`info sign-up is ${auth.signup ? 'open' : 'closed'}`);
}

const anon = await get('/api/tickets');
ok(anon.status === 401 && anon.body?.error, 'API needs sign-in (401, not an error page)', anon.status);
const forged = await get('/api/tickets', { method: 'POST', headers: { cookie: 'x=1', 'content-type': 'application/json' }, body: '{}' });
ok(forged.status === 403, 'cookie writes without X-Bench are refused', forged.status);
const badToken = await get('/api/tickets', { headers: { authorization: 'Bearer bench_not_a_real_token' } });
ok(badToken.status === 401, 'a wrong API token gets 401', badToken.status);
const nothing = await get('/api/no-such-endpoint', { headers: { 'x-bench': '1' } });
ok(nothing.status === 404 || nothing.status === 401, 'unknown API path is not a server error', nothing.status);

const prm = await get('/.well-known/oauth-protected-resource');
ok(prm.status === 200 && prm.body?.resource, 'connector: protected resource metadata', prm.status);
const asm = await get('/.well-known/oauth-authorization-server');
ok(asm.status === 200 && asm.body?.authorization_endpoint && asm.body?.token_endpoint, 'connector: authorization server metadata', asm.status);
const mcpAnon = await fetch(BASE + '/mcp', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }) });
ok(mcpAnon.status === 401 && /resource_metadata=/.test(mcpAnon.headers.get('www-authenticate') || ''), 'connector without sign-in: 401 pointing at the sign-in metadata', mcpAnon.status);

// ---------- Signed in, in a scratch workspace ----------
if (!TOKEN) {
  console.log('\ninfo BENCH_TOKEN not set, so the signed-in checks were skipped.');
} else {
  section('Signed in with BENCH_TOKEN, in a scratch workspace');
  const H = { authorization: 'Bearer ' + TOKEN };
  let wsId = null;
  let wsName = '';
  const api = async (method, path, body, { allowFail = false, ws = wsId } = {}) => {
    const sep = path.includes('?') ? '&' : '?';
    const url = BASE + '/api' + path + (ws ? `${sep}ws=${ws}` : '');
    const raw = body instanceof FormData;
    const res = await fetch(url, { method, headers: { ...H, ...(body !== undefined && !raw ? { 'content-type': 'application/json' } : {}) }, body: body === undefined ? undefined : raw ? body : JSON.stringify(body) });
    const type = res.headers.get('content-type') || '';
    const data = type.includes('json') ? await res.json() : await res.text();
    if (!res.ok && !allowFail) throw new Error(`${method} ${path} → ${res.status} ${JSON.stringify(data).slice(0, 200)}`);
    return { status: res.status, data };
  };
  const mcp = async (method, params) => {
    const res = await fetch(BASE + '/mcp', { method: 'POST', headers: { ...H, 'content-type': 'application/json' }, body: JSON.stringify({ jsonrpc: '2.0', id: crypto.randomUUID(), method, params }) });
    return { status: res.status, data: await res.json().catch(() => null) };
  };

  try {
    const me = (await api('GET', '/session', undefined, { ws: null })).data;
    ok(me.user && me.via_token === true, `token signs in as ${me.user?.name}`);
    ok(me.files_enabled === true, 'file storage (R2) is connected');
    const before = me.workspaces.map((w) => w.id);
    // Leftovers from an earlier run that stopped halfway.
    const stale = me.workspaces.filter((w) => /^Smoke test \d{4}-/.test(w.name));
    if (stale.length) console.log(`info earlier scratch workspaces still exist: ${stale.map((w) => `"${w.name}"`).join(', ')}. Delete them in Settings.`);

    wsName = `Smoke test ${new Date().toISOString().slice(0, 16).replace('T', ' ')} ${crypto.randomBytes(2).toString('hex')}`;
    const made = (await api('POST', '/workspaces', { name: wsName }, { ws: null })).data;
    wsId = made.workspace?.id;
    ok(wsId && !before.includes(wsId) && made.workspace.name === wsName, `scratch workspace made: "${wsName}"`);

    const word = 'smoke' + crypto.randomBytes(4).toString('hex');
    const text = `Smoke test ticket ${word}\n\n- [ ] first step\n\nעברית works too`;
    const t = (await api('POST', '/tickets', { title: `Smoke ${word}`, body: text, kind: 'bug', priority: 'high', tags: 'smoke' })).data.ticket;
    ok(t?.number === 1, 'first ticket in a new workspace is #1', t?.number);
    let d = (await api('GET', `/tickets/${t.number}`)).data;
    ok(d.ticket.body === text, 'ticket text comes back exactly as written');
    await api('PATCH', `/tickets/${t.number}`, { status: 'doing', assignee_id: me.user.id });
    await api('POST', '/comments', { parent_type: 'ticket', parent_id: t.id, body: `Comment ${word}`, status: 'review' });
    d = (await api('GET', `/tickets/${t.number}`)).data;
    ok(d.ticket.status === 'review' && d.ticket.assignee_id === me.user.id, 'status and assignee changes stick');
    ok(d.timeline.some((c) => c.body === `Comment ${word}`), 'comment shows in the timeline');

    const found = (await api('GET', '/tickets?q=' + encodeURIComponent(`${word} tag:smoke status:open`))).data.tickets;
    ok(found.length === 1 && found[0].number === t.number, 'search finds it by word and filters');
    const mine = (await api('GET', '/mywork', undefined, { ws: null })).data.tickets;
    ok(mine.some((x) => x.workspace_id === wsId && x.number === t.number), 'it shows in My work');

    const bytes = `smoke file ${word}\n`;
    const fd = new FormData();
    fd.set('file', new Blob([bytes], { type: 'text/plain' }), 'smoke.txt');
    fd.set('parent_type', 'ticket');
    fd.set('parent_id', String(t.id));
    const up = (await api('POST', '/files', fd)).data.file;
    ok(up?.number, 'upload accepted');
    const back = await api('GET', `/files/${up.number}/raw`);
    ok(back.data === bytes, 'uploaded file reads back from storage');

    const sp = (await api('POST', '/specs', { title: `Spec ${word}`, body: `# Spec\n\n- [ ] line ${word}` })).data.spec;
    ok(sp?.number === 1 && (await api('GET', `/specs/${sp.number}`)).data.spec?.title === `Spec ${word}`, 'spec saves and reads back');

    const init = await mcp('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'bench-smoke', version: '1' } });
    ok(init.status === 200 && init.data?.result?.serverInfo?.name === 'bench', 'connector: initialize', init.status);
    const tools = await mcp('tools/list', {});
    ok((tools.data?.result?.tools || []).some((x) => x.name === 'search_tickets'), 'connector: tools listed');
    const viaMcp = await mcp('tools/call', { name: 'search_tickets', arguments: { query: word, workspace: String(wsId) } });
    ok(!viaMcp.data?.result?.isError && (viaMcp.data?.result?.content?.[0]?.text || '').includes(`#${t.number}`), 'connector: finds the ticket', viaMcp.data?.result?.content?.[0]?.text?.slice(0, 120));
  } catch (e) {
    ok(false, 'signed-in checks ran to the end', e.message);
  } finally {
    if (wsId) {
      section('Cleaning up');
      const del = await api('DELETE', `/workspaces/${wsId}`, { confirm_name: wsName }, { allowFail: true, ws: null });
      const gone = ok(del.status === 200 && del.data?.deleted_workspace_id === wsId, 'scratch workspace deleted', del.status);
      if (gone) {
        const after = (await api('GET', '/session', undefined, { ws: null })).data;
        ok(!after.workspaces.some((w) => w.id === wsId), 'it no longer shows in your workspaces');
      } else {
        console.log(`\nDelete the workspace "${wsName}" by hand: Settings → Delete workspace.`);
      }
    }
  }
}

console.log(failures ? `\n${failures} FAILED` : '\nall passed');
process.exit(failures ? 1 : 0);
