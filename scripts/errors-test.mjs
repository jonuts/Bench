// Error tracking: browser reports are stored, grouped and visible only to the admin.
// Run on a fresh DB with: --binding LOG_LOGIN_CODES=1 --binding ADMIN_EMAILS=owner@example.com
import { createHmac } from 'node:crypto';
const B = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const jar = {};
async function call(who, method, path, body) {
  const r = await fetch(B + '/api' + path, { method, headers: { 'x-bench': '1', 'content-type': 'application/json', ...(jar[who] ? { cookie: jar[who] } : {}) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.get('set-cookie'); if (sc) jar[who] = sc.split(';')[0];
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { s: r.status, j };
}
const { j: c1 } = await call('a', 'POST', '/setup/code', { email: 'owner@example.com' });
await call('a', 'POST', '/setup', { name: 'Owner', email: 'owner@example.com', code: c1.dev_code, workspace_name: 'W' });
const { j: c2 } = await call('b', 'POST', '/signup/code', { email: 'other@example.com' });
await call('b', 'POST', '/signup', { name: 'Other', email: 'other@example.com', code: c2.dev_code, workspace_name: 'Other' });

const sa = (await call('a', 'GET', '/session')).j, sb = (await call('b', 'GET', '/session')).j;
ok(sa.is_admin === true, 'owner is admin');
ok(!sb.is_admin, 'other user is not admin');

const rep = { source: 'browser', message: 'TypeError: x is undefined', stack: 'at foo (app.js:1:1)', path: '/t/42' };
ok((await call('x', 'POST', '/errors', rep)).s === 204, 'signed-out report accepted (204)');
await call('x', 'POST', '/errors', rep); await call('x', 'POST', '/errors', rep);
await call('x', 'POST', '/errors', { source: 'browser', message: 'Another failure' });
ok((await call('x', 'POST', '/errors', 'junk')).s === 204, 'junk body still 204');

const list = await call('a', 'GET', '/errors');
const rows = list.j?.errors || list.j || [];
ok(list.s === 200 && Array.isArray(rows), 'admin can list');
const g = rows.find((r) => r.message.includes('x is undefined'));
ok(g && g.count === 3, 'duplicates grouped with count 3 (got ' + (g && g.count) + ')');
ok(rows.length === 2, 'two distinct groups');
ok((await call('b', 'GET', '/errors')).s === 403, 'non-admin gets 403');
{ const s = (await call('x', 'GET', '/errors')).s; ok(s === 401 || s === 403, 'signed-out list refused (' + s + ')'); }
ok((await call('b', 'DELETE', '/errors/' + g.id)).s === 403, 'non-admin cannot delete');
ok((await call('a', 'DELETE', '/errors/' + g.id)).s < 300, 'admin can delete');

// An unexpected server error shows people a fixed message, no internals, and is still
// recorded. The trigger is a real one: a correctly signed GitHub webhook whose body is the
// JSON `null` (the hook reads p.repository). If that gets fixed one day, swap in another
// request that fails the same way.
const integ = (await call('a', 'PATCH', '/integrations', { github: 'connect' })).j;
const hookBody = 'null';
const boomRes = await fetch(B + new URL(integ.github.url).pathname, { method: 'POST', headers: {
  'x-github-event': 'push', 'content-type': 'application/json',
  'x-hub-signature-256': 'sha256=' + createHmac('sha256', integ.github.secret).update(hookBody).digest('hex') }, body: hookBody });
const boom = { s: boomRes.status, j: await boomRes.json().catch(() => null) };
ok(boom.s === 500, 'unexpected error is a 500 (got ' + boom.s + ')');
ok(boom.j?.error === 'Something went wrong on our side. Try again.', 'fixed message (got ' + JSON.stringify(boom.j) + ')');
ok(!/null|repository|TypeError/i.test(JSON.stringify(boom.j)), 'no internals in the reply');
const srv = ((await call('a', 'GET', '/errors')).j?.errors || []).find((r) => r.source === 'server' && /repository/.test(r.message));
ok(srv && /hooks\/github/.test(srv.path), 'details still recorded for the admin (' + (srv && srv.message) + ')');
{ const r = await call('a', 'GET', '/tickets/999999'); ok(r.s === 404 && /doesn’t exist/.test(r.j?.error), 'expected errors keep their own message'); }
console.log(fails ? fails + ' FAILED' : 'all passed'); process.exit(fails ? 1 : 0);
