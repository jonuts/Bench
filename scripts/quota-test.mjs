// Per-workspace file storage cap. Run on a fresh DB with --binding LOG_LOGIN_CODES=1 --binding STORAGE_QUOTA_MB=1
const B = process.env.BASE || 'http://localhost:8788';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
const jar = {}, wsid = {};
async function api(who, method, path, body, form) {
  const h = { 'x-bench': '1', ...(jar[who] ? { cookie: jar[who] } : {}), ...(wsid[who] ? { 'x-bench-workspace': String(wsid[who]) } : {}) };
  if (body !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(B + '/api' + path, { method, headers: h, body: form || (body === undefined ? undefined : JSON.stringify(body)) });
  const sc = r.headers.get('set-cookie'); if (sc) jar[who] = sc.split(';')[0];
  const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
  return { s: r.status, j };
}
async function signup(who, email) {
  const c = await api(who, 'POST', '/signup/code', { email });
  const r = await api(who, 'POST', '/signup', { name: who, email, code: c.j.dev_code, workspace_name: who + ' ws' });
  wsid[who] = r.j.workspace.id;
}
const upload = (who, kb, name = 'f.bin') => {
  const fd = new FormData(); fd.set('file', new Blob([new Uint8Array(kb * 1024)], { type: 'application/octet-stream' }), name);
  return api(who, 'POST', '/files', undefined, fd);
};
await signup('a', 'a@example.com'); await signup('b', 'b@example.com');
const first = await upload('a', 600);
ok(first.s === 200, '600 KB fits in a 1 MB workspace');
const second = await upload('a', 600);
ok(second.s === 413, 'a second 600 KB is refused (413)');
ok(/used its 1 MB/.test(second.j?.error || second.j?.message || ''), 'message says storage is used up: ' + (second.j?.error || second.j?.message));
ok((await upload('a', 300)).s === 200, 'a smaller file that still fits goes through');
ok((await upload('b', 600)).s === 200, 'another workspace has its own allowance');
ok((await api('a', 'DELETE', '/files/' + first.j.file.number)).s < 300, 'delete a file');
ok((await upload('a', 600)).s === 200, 'space freed by deleting can be used again');
// Per-file limit: 25 MB, a clear 413 that names both sizes, whatever the quota.
const big = await upload('b', 26 * 1024, 'big.bin');
ok(big.s === 413, 'a 26 MB file is refused (413): ' + big.s);
ok(/26 MB.*25 MB limit for one file/.test(big.j?.error || ''), 'message gives its size and the limit: ' + big.j?.error);

console.log(fails ? fails + ' FAILED' : 'all passed'); process.exit(fails ? 1 : 0);
