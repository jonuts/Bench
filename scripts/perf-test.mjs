// Search/filter latency on a big workspace. Run against a FRESH local database:
//   npx wrangler pages dev --port 8802 --binding LOG_LOGIN_CODES=1
//   BASE=http://localhost:8802 node scripts/perf-test.mjs [tickets=1000]
// Seeds N tickets (+ ~3 comments each, files on some, subtasks, links), then times the
// list/search/filter/board/view-count endpoints. Fails if any call is slower than BUDGET_MS.
const B = process.env.BASE || 'http://localhost:8788';
const N = Number(process.argv[2] || 1000);
const BUDGET_MS = Number(process.env.BUDGET_MS || 400);
let cookie = '', ws = null, fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };
async function api(method, path, body) {
  const h = { 'x-bench': '1', ...(cookie ? { cookie } : {}), ...(ws ? { 'x-bench-workspace': String(ws) } : {}) };
  if (body !== undefined) h['content-type'] = 'application/json';
  const r = await fetch(B + '/api' + path, { method, headers: h, body: body === undefined ? undefined : JSON.stringify(body) });
  const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
  const text = await r.text(); let j = null; try { j = JSON.parse(text); } catch {}
  if (!r.ok) throw new Error(`${method} ${path} ${r.status} ${text.slice(0, 200)}`);
  return { j, bytes: text.length };
}
const code = await api('POST', '/signup/code', { email: 'perf@example.com' });
const su = await api('POST', '/signup', { name: 'Perf', email: 'perf@example.com', code: code.j.dev_code, workspace_name: 'Perf ws' });
ws = su.j.workspace.id;

const words = ['header', 'footer', 'checkout', 'brand', 'watch', 'mobile', 'search', 'filter', 'image', 'price', 'login', 'cart', 'shipping', 'sizing', 'review', 'layout', 'font', 'colour', 'link', 'banner'];
const kinds = ['feedback', 'bug', 'feature', 'task'], prios = ['urgent', 'high', 'normal', 'low'];
const statuses = ['new', 'todo', 'doing', 'review', 'done', 'wontdo'];
const pick = (a, i) => a[i % a.length];
const t0 = Date.now();
const nums = [];
for (let i = 0; i < N; i += 20) {
  await Promise.all(Array.from({ length: Math.min(20, N - i) }, async (_, k) => {
    const n = i + k;
    const r = await api('POST', '/tickets', {
      title: `${pick(words, n)} ${pick(words, n * 7 + 3)} issue ${n}`, body: `Lorem ipsum ${pick(words, n * 3)} ${pick(words, n * 5)} details `.repeat(8),
      kind: pick(kinds, n), priority: pick(prios, n >> 2), status: pick(statuses, n % 11), tags: `${pick(words, n)} ${pick(words, n + 5)}`,
      page_url: `/page/${n % 40}`, due_date: n % 3 ? `2026-12-${String(1 + (n % 28)).padStart(2, '0')}` : null,
    });
    nums.push(r.j.ticket.number);
  }));
}
for (let i = 0; i < nums.length; i += 20) {
  await Promise.all(nums.slice(i, i + 20).flatMap((num, k) => [0, 1, 2].map((c) =>
    api('POST', '/comments', { parent_type: 'ticket', parent_id: num, body: `comment ${c} on ${num} ${pick(words, num + c)}` }).catch(() => null))));
}
console.log(`seeded ${nums.length} tickets in ${((Date.now() - t0) / 1000).toFixed(1)}s`);
// a few views so the sidebar counts have something to do
for (const q of ['status:open kind:bug', 'assignee:me status:open', 'tag:checkout']) await api('POST', '/views', { name: q, query: q });

async function time(label, path, reps = 5) {
  const ts = []; let bytes = 0, count = null;
  for (let i = 0; i < reps; i++) {
    const s = performance.now(); const r = await api('GET', path); ts.push(performance.now() - s);
    bytes = r.bytes; count = r.j.tickets ? r.j.tickets.length : r.j.views ? r.j.views.length : null;
  }
  ts.sort((a, b) => a - b);
  const med = ts[Math.floor(ts.length / 2)];
  console.log(`${label.padEnd(34)} median ${med.toFixed(0).padStart(5)} ms  max ${ts[ts.length - 1].toFixed(0).padStart(5)} ms  ${String(count).padStart(4)} rows  ${(bytes / 1024).toFixed(0)} KB`);
  ok(med < BUDGET_MS, `${label} under ${BUDGET_MS} ms`);
}
const e = encodeURIComponent;
await time('list: status:open', '/tickets?q=' + e('status:open'));
await time('list: all', '/tickets?q=' + e('status:all'));
await time('text search "checkout"', '/tickets?q=' + e('checkout'));
await time('text search 2 words', '/tickets?q=' + e('checkout header'));
await time('filters combined', '/tickets?q=' + e('status:open kind:bug priority:high,urgent tag:brand -tag:mobile sort:priority'));
await time('assignee:me sort:due', '/tickets?q=' + e('assignee:me status:open sort:due'));
await time('due:2026-12', '/tickets?q=' + e('due:2026-12'));
await time('unread:yes', '/tickets?q=' + e('unread:yes'));
await time('has:files', '/tickets?q=' + e('has:files'));
await time('is:blocked', '/tickets?q=' + e('is:blocked'));
await time('board (no status)', '/tickets?q=' + e(''));
await time('sidebar views + counts', '/views');
await time('pulse', '/pulse');
// The list is capped (500) but must say so, and "show all" must lift the cap.
const capped = (await api('GET', '/tickets?q=' + e('status:all'))).j;
ok(capped.tickets.length === Math.min(500, N) && capped.total === N, `capped list reports total (${capped.tickets.length} of ${capped.total})`);
const lifted = (await api('GET', '/tickets?q=' + e('status:all') + '&limit=3000')).j;
ok(lifted.tickets.length === N && lifted.total === N, `limit=3000 returns all ${lifted.tickets.length}`);
await time('list: all, limit=3000', '/tickets?q=' + e('status:all') + '&limit=3000');
console.log(fails ? fails + ' FAILED' : 'all passed'); process.exit(fails ? 1 : 0);
