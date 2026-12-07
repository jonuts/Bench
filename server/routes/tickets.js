// Tickets, their timeline (comments + field changes, Lighthouse style), and saved views.

import { byNumber, logActivity, own } from '../db.js';
import { findMentions, notify, wsMembers } from '../notify.js';
import { DEFAULT_ORDER, parseQuery } from '../query.js';
import {
  CLOSED, HttpError, KINDS, OPEN, PRIORITIES, REPEATS, STATUSES, all, bad, dateOrNull, first, forbidden, has, id, json, normalizeTags,
  notFound, now, oneOf, readJson, run, specHasLine, str, today,
} from '../util.js';

const LIST_COLUMNS = `t.id, t.number, t.title, t.kind, t.status, t.priority, t.assignee_id, t.milestone_id, t.spec_id, t.tags,
  t.due_date, t.page_url, t.position, t.created_by, t.updated_by, t.created_at, t.updated_at, t.closed_at,
  (SELECT COUNT(*) FROM comments c WHERE c.parent_type = 'ticket' AND c.parent_id = t.id AND c.body != '') AS comment_count,
  (SELECT COUNT(*) FROM files f WHERE f.parent_type = 'ticket' AND f.parent_id = t.id) AS file_count,
  (SELECT f.id FROM files f WHERE f.parent_type = 'ticket' AND f.parent_id = t.id AND f.content_type LIKE 'image/%' ORDER BY f.id LIMIT 1) AS cover_id,
  (SELECT f.number FROM files f WHERE f.parent_type = 'ticket' AND f.parent_id = t.id AND f.content_type LIKE 'image/%' ORDER BY f.id LIMIT 1) AS cover_number,
  CASE WHEN t.updated_by IS NOT ? AND (r.read_at IS NULL OR r.read_at < t.updated_at) THEN 1 ELSE 0 END AS unread,
  t.parent_id, t.repeat, (SELECT p.number FROM tickets p WHERE p.id = t.parent_id) AS parent_number,
  (SELECT COUNT(*) FROM tickets s WHERE s.parent_id = t.id) AS sub_total,
  (SELECT COUNT(*) FROM tickets s WHERE s.parent_id = t.id AND s.status IN ('done','wontdo')) AS sub_done,
  (SELECT COUNT(*) FROM ticket_links l JOIN tickets b ON b.id = l.from_id
     WHERE l.to_id = t.id AND l.kind = 'blocks' AND b.status NOT IN ('done','wontdo')) AS blocked_by_open`;

// People in the current workspace (for assignee:name searches).
async function users(c) {
  return all(c.env.DB, `SELECT u.id, u.name, u.email FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?`, c.ws.id);
}

export async function searchTickets(c, q, limit = 500) {
  const db = c.env.DB;
  const me = c.user.id;
  const { where, params, order } = parseQuery(q, { me, users: await users(c), today: today(c) });
  const sql = `SELECT ${LIST_COLUMNS} FROM tickets t
    LEFT JOIN ticket_reads r ON r.ticket_id = t.id AND r.user_id = ?
    WHERE t.workspace_id = ? ${where.length ? 'AND ' + where.join(' AND ') : ''}
    ORDER BY ${order || DEFAULT_ORDER} LIMIT ?`;
  return all(db, sql, me, me, c.ws.id, ...params, limit);
}

export async function countTickets(c, q, userList) {
  const me = c.user.id;
  const { where, params } = parseQuery(q, { me, users: userList, today: today(c) });
  const sql = `SELECT COUNT(*) AS n FROM tickets t LEFT JOIN ticket_reads r ON r.ticket_id = t.id AND r.user_id = ?
    WHERE t.workspace_id = ? ${where.length ? 'AND ' + where.join(' AND ') : ''}`;
  return (await first(c.env.DB, sql, me, c.ws.id, ...params)).n;
}

// Validate an incoming ticket patch. Returns only the fields that were sent.
export async function cleanFields(c, b) {
  const db = c.env.DB;
  const f = {};
  if (has(b, 'title')) {
    f.title = str(b.title, 200);
    if (!f.title) throw bad('A ticket needs a title');
  }
  if (has(b, 'body')) f.body = String(b.body ?? '').slice(0, 50000);
  if (has(b, 'kind')) f.kind = oneOf(b.kind, KINDS, 'kind');
  if (has(b, 'status')) f.status = oneOf(b.status, STATUSES, 'status');
  if (has(b, 'priority')) f.priority = oneOf(b.priority, PRIORITIES, 'priority');
  if (has(b, 'tags')) f.tags = normalizeTags(b.tags);
  if (has(b, 'due_date')) f.due_date = dateOrNull(b.due_date);
  if (has(b, 'page_url')) f.page_url = str(b.page_url, 1000);
  if (has(b, 'spec_ref')) f.spec_ref = String(b.spec_ref ?? '').trim().slice(0, 2000);
  if (has(b, 'repeat')) f.repeat = b.repeat ? oneOf(b.repeat, REPEATS, 'repeat') : '';
  if (has(b, 'position')) {
    const p = Number(b.position);
    if (!Number.isFinite(p)) throw bad('Bad position');
    f.position = p;
  }
  const refs = {
    assignee_id: `SELECT u.id FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE u.id = ? AND m.workspace_id = ? AND u.disabled = 0`,
    milestone_id: `SELECT id FROM milestones WHERE id = ? AND workspace_id = ?`,
    spec_id: `SELECT id FROM specs WHERE id = ? AND workspace_id = ?`,
  };
  for (const [key, sql] of Object.entries(refs)) {
    if (!has(b, key)) continue;
    if (b[key] === null || b[key] === '' || b[key] === undefined) { f[key] = null; continue; }
    const ref = id(b[key]);
    if (!ref || !(await first(db, sql, ref, c.ws.id))) throw bad(`Unknown ${key.replace('_id', '')}`);
    f[key] = ref;
  }
  // A new or removed spec link forgets the old source line, unless one is given.
  if (has(b, 'spec_id') && !has(b, 'spec_ref')) f.clearRef = true;
  if (f.spec_ref && has(b, 'spec_id') && !f.spec_id) throw bad('A spec line needs a spec');
  if (has(b, 'parent_number')) {
    if (!b.parent_number) f.parent_id = null;
    else {
      const p = await first(db, `SELECT id FROM tickets WHERE workspace_id = ? AND number = ?`, c.ws.id, id(b.parent_number));
      if (!p) throw bad(`There’s no ticket #${b.parent_number} in this workspace`);
      f.parent_id = p.id;
    }
  }
  return f;
}

// A ticket can't end up inside itself.
async function checkParent(db, ticketId, parentId) {
  let cur = parentId;
  for (let i = 0; cur && i < 30; i++) {
    if (cur === ticketId) throw bad('A ticket can’t be a subtask of itself or of its own subtasks');
    cur = (await first(db, `SELECT parent_id FROM tickets WHERE id = ?`, cur))?.parent_id;
  }
}

// ---------- recurring tickets ----------

function addDays(d, n) {
  const x = new Date(d + 'T12:00:00Z');
  x.setUTCDate(x.getUTCDate() + n);
  return x.toISOString().slice(0, 10);
}
function addMonths(d, n) {
  const [y, m, day] = d.split('-').map(Number);
  const target = new Date(Date.UTC(y, m - 1 + n, 1, 12));
  const last = new Date(Date.UTC(target.getUTCFullYear(), target.getUTCMonth() + 1, 0, 12)).getUTCDate();
  target.setUTCDate(Math.min(day, last));
  return target.toISOString().slice(0, 10);
}
const dow = (d) => new Date(d + 'T12:00:00Z').getUTCDay();
function step(d, rule) {
  switch (rule) {
    case 'daily': return addDays(d, 1);
    case 'weekdays': { let x = addDays(d, 1); while (dow(x) === 5 || dow(x) === 6) x = addDays(x, 1); return x; }
    case 'weekdays-mf': { let x = addDays(d, 1); while (dow(x) === 0 || dow(x) === 6) x = addDays(x, 1); return x; }
    case 'weekly': return addDays(d, 7);
    case 'biweekly': return addDays(d, 14);
    case 'monthly': return addMonths(d, 1);
    case 'quarterly': return addMonths(d, 3);
    case 'yearly': return addMonths(d, 12);
    default: return null;
  }
}
// Next due date after `due` (or today), never in the past.
export function nextDue(rule, due, day = now().slice(0, 10)) {
  let d = step(due || day, rule);
  for (let i = 0; d && d < day && i < 1000; i++) d = step(d, rule);
  return d;
}
// Fresh checklist for the next round.
const untick = (body) => String(body || '').replace(/^(\s*(?:[-*+]|\d+[.)])\s+\[)[xX](\])/gm, '$1 $2');

async function spawnNext(c, t) {
  const db = c.env.DB;
  const due = nextDue(t.repeat, t.due_date, today(c));
  const ts = now();
  let milestone = t.milestone_id;
  if (milestone) {
    const m = await first(db, `SELECT completed_at, archived_at FROM milestones WHERE id = ?`, milestone);
    if (!m || m.completed_at || m.archived_at) milestone = null;
  }
  const status = 'todo';
  const row = await first(db,
    `INSERT INTO tickets (workspace_id, number, title, body, kind, status, priority, assignee_id, milestone_id, spec_id, tags, due_date, page_url,
       position, parent_id, repeat, created_by, updated_by, created_at, updated_at)
     VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    c.ws.id, t.title, untick(t.body), t.kind, status, t.priority, t.assignee_id, milestone, t.spec_id,
    t.tags, due, t.page_url, await topPosition(c, status), t.parent_id, t.repeat, c.user?.id ?? null, c.user?.id ?? null, ts, ts);
  row.number = (await first(db, `SELECT number FROM tickets WHERE id = ?`, row.id)).number; // set by the tickets_number_new trigger
  await run(db, `UPDATE tickets SET repeat = '' WHERE id = ?`, t.id);
  await run(db, `INSERT INTO comments (parent_type, parent_id, user_id, body, changes, created_at, via) VALUES ('ticket', ?, ?, '', ?, ?, ?)`,
    t.id, c.user?.id ?? null, JSON.stringify([{ field: 'repeat_next', to: row.number }]), ts, c.via || null);
  await run(db, `INSERT INTO comments (parent_type, parent_id, user_id, body, changes, created_at, via) VALUES ('ticket', ?, ?, '', ?, ?, ?)`,
    row.id, c.user?.id ?? null, JSON.stringify([{ field: 'repeat_prev', to: t.number }]), ts, c.via || null);
  await logActivity(c, { verb: 'created', type: 'ticket', targetId: row.id, title: t.title, data: { kind: t.kind, number: row.number, repeat: t.repeat } });
  return row;
}

export async function topPosition(c, status) {
  const r = await first(c.env.DB, `SELECT MIN(position) AS p FROM tickets WHERE workspace_id = ? AND status = ?`, c.ws.id, status);
  return (r?.p ?? 0) - 1;
}

function mergeChanges(prev, next) {
  const map = new Map(prev.map((ch) => [ch.field, { ...ch }]));
  for (const ch of next) {
    const p = map.get(ch.field);
    if (!p) map.set(ch.field, { ...ch });
    else if (ch.field === 'files') p.to = (p.to || 0) + (ch.to || 0);
    else if (ch.field !== 'body') p.to = ch.to;
  }
  return [...map.values()].filter((ch) => ['files', 'body'].includes(ch.field) || String(ch.from ?? '') !== String(ch.to ?? ''));
}

// Records field changes in the ticket's timeline. Quick successive edits by the
// same person are folded into one entry.
export async function recordChanges(c, ticket, changes) {
  if (!changes.length) return;
  const db = c.env.DB;
  const t = now();
  const last = await first(db,
    `SELECT id, user_id, via, body, changes, created_at FROM comments WHERE parent_type = 'ticket' AND parent_id = ? ORDER BY id DESC LIMIT 1`,
    ticket.id);
  let merged = changes;
  // Links, moves and the like each get their own line; field edits fold together.
  const own = (list) => list.some((ch) => ['link', 'unlink', 'moved', 'repeat_next', 'repeat_prev', 'github'].includes(ch.field));
  if (last && last.user_id === c.user.id && (last.via || null) === (c.via || null) && !last.body && last.changes && !own(changes) && !own(JSON.parse(last.changes))
      && Date.now() - Date.parse(last.created_at) < 5 * 60000) {
    merged = mergeChanges(JSON.parse(last.changes), changes);
    if (merged.length) await run(db, `UPDATE comments SET changes = ?, created_at = ? WHERE id = ?`, JSON.stringify(merged), t, last.id);
    else await run(db, `DELETE FROM comments WHERE id = ?`, last.id);
  } else {
    await run(db, `INSERT INTO comments (parent_type, parent_id, user_id, body, changes, created_at, via) VALUES ('ticket', ?, ?, '', ?, ?, ?)`,
      ticket.id, c.user.id, JSON.stringify(changes), t, c.via || null);
  }
  if (merged.length) {
    await logActivity(c, { verb: 'updated', type: 'ticket', targetId: ticket.id, title: ticket.title, data: { changes: merged }, replaceWithinMin: 5 });
  }
}

// The ticket/spec/demo a comment sits on; 404 unless you're in its workspace.
async function commentParent(c, cm) {
  const table = { ticket: 'tickets', spec: 'specs', demo: 'demos' }[cm.parent_type];
  return own(c, await first(c.env.DB, `SELECT id, workspace_id FROM ${table} WHERE id = ?`, cm.parent_id), 'That comment');
}

export async function touchTicket(db, ticketId, userId) {
  await run(db, `UPDATE tickets SET updated_at = ?, updated_by = ? WHERE id = ?`, now(), userId, ticketId);
}

// Deletes a ticket with its files (rows and R2 objects), comments, reads, links, refs and
// notifications; its subtasks stay, without a parent. Single and bulk delete both use it.
export async function deleteTicket(c, t) {
  const db = c.env.DB;
  const files = await all(db, `SELECT id FROM files WHERE parent_type = 'ticket' AND parent_id = ?`, t.id);
  await db.batch([
    db.prepare(`DELETE FROM files WHERE parent_type = 'ticket' AND parent_id = ?`).bind(t.id),
    db.prepare(`DELETE FROM comments WHERE parent_type = 'ticket' AND parent_id = ?`).bind(t.id),
    db.prepare(`DELETE FROM ticket_reads WHERE ticket_id = ?`).bind(t.id),
    db.prepare(`DELETE FROM ticket_links WHERE from_id = ? OR to_id = ?`).bind(t.id, t.id),
    db.prepare(`DELETE FROM ticket_refs WHERE ticket_id = ?`).bind(t.id),
    db.prepare(`DELETE FROM notifications WHERE target_type = 'ticket' AND target_id = ?`).bind(t.id),
    db.prepare(`UPDATE tickets SET parent_id = NULL WHERE parent_id = ?`).bind(t.id),
    db.prepare(`DELETE FROM tickets WHERE id = ?`).bind(t.id),
  ]);
  // Bytes after rows: a leftover object is harmless, a row pointing at a missing one isn't.
  if (files.length && c.env.FILES) {
    await c.env.FILES.delete(files.flatMap((f) => [`f/${f.id}/orig`, `f/${f.id}/thumb`, `f/${f.id}/render`])).catch((e) => console.error('r2 delete', e));
  }
  await logActivity(c, { verb: 'deleted', type: 'ticket', targetId: t.id, title: t.title, data: { number: t.number } });
}

// URLs and #refs use the ticket's number within the current workspace.
export async function getTicket(c, number) {
  const t = await first(c.env.DB, `SELECT * FROM tickets WHERE workspace_id = ? AND number = ?`, c.ws.id, number);
  if (!t) throw notFound(`Ticket #${number} doesn’t exist in this workspace (it may have been deleted)`);
  return t;
}

// Shared by single edits, bulk edits and GitHub: writes the fields, records
// the change in the timeline, notifies people and rolls recurring tickets.
export async function applyUpdate(c, ticket, f, { quiet = false } = {}) {
  const db = c.env.DB;
  if (f.clearRef) {
    delete f.clearRef;
    if ((f.spec_id ?? null) !== (ticket.spec_id ?? null)) f.spec_ref = '';
  }
  if (has(f, 'parent_id') && f.parent_id) await checkParent(db, ticket.id, f.parent_id);
  if (f.status && f.status !== ticket.status && !has(f, 'position')) f.position = await topPosition(c, f.status);
  let justClosed = false;
  if (f.status && f.status !== ticket.status) {
    const wasClosed = CLOSED.includes(ticket.status);
    const isClosed = CLOSED.includes(f.status);
    if (isClosed && !wasClosed) { f.closed_at = now(); justClosed = true; }
    if (!isClosed && wasClosed) f.closed_at = null;
  }
  const changes = [];
  for (const [k, v] of Object.entries(f)) {
    if (k === 'position' || k === 'closed_at' || k === 'spec_ref') continue;
    if ((ticket[k] ?? null) === (v ?? null)) continue;
    if (k === 'body') changes.push({ field: 'body' });
    else if (k === 'parent_id') {
      const num = async (pid) => (pid ? (await first(db, `SELECT number FROM tickets WHERE id = ?`, pid))?.number ?? null : null);
      changes.push({ field: 'parent', from: await num(ticket.parent_id), to: await num(v) });
    } else changes.push({ field: k, from: ticket[k] ?? null, to: v ?? null });
  }
  const keys = Object.keys(f);
  const uid = c.user?.id ?? null;
  if (keys.length) {
    const touch = changes.length > 0;
    const sets = keys.map((k) => `${k} = ?`);
    if (touch) sets.push('updated_at = ?', 'updated_by = ?');
    await run(db, `UPDATE tickets SET ${sets.join(', ')} WHERE id = ?`,
      ...keys.map((k) => f[k]), ...(touch ? [now(), uid] : []), ticket.id);
  }
  const title = f.title || ticket.title;
  if (c.user) await recordChanges(c, { id: ticket.id, number: ticket.number, title }, changes);
  else if (changes.length) {
    await run(db, `INSERT INTO comments (parent_type, parent_id, user_id, body, changes, created_at) VALUES ('ticket', ?, NULL, '', ?, ?)`,
      ticket.id, JSON.stringify(changes), now());
    await logActivity(c, { verb: 'updated', type: 'ticket', targetId: ticket.id, title, data: { changes, number: ticket.number } });
  }
  if (changes.length && uid) {
    await run(db, `INSERT OR REPLACE INTO ticket_reads (user_id, ticket_id, read_at) VALUES (?, ?, ?)`, uid, ticket.id, now());
  }
  if (!quiet && changes.length) {
    const items = [];
    if (has(f, 'assignee_id') && f.assignee_id && f.assignee_id !== ticket.assignee_id) items.push({ userId: f.assignee_id, kind: 'assigned' });
    if (has(f, 'body') && f.body !== ticket.body) {
      const members = await wsMembers(db, c.ws.id);
      const before = new Set(findMentions(ticket.body, members));
      for (const u of findMentions(f.body, members)) if (!before.has(u)) items.push({ userId: u, kind: 'mention' });
    }
    if (justClosed) items.push({ userId: ticket.created_by, kind: 'status' });
    if (items.length) {
      await notify(c, items, { targetType: 'ticket', targetId: ticket.id, title, number: ticket.number,
        excerpt: justClosed ? `Closed as ${f.status === 'done' ? 'done' : 'won’t do'}` : '' });
    }
  }
  let next = null;
  const repeat = has(f, 'repeat') ? f.repeat : ticket.repeat;
  if (justClosed && repeat) {
    next = await spawnNext(c, { ...ticket, ...f, repeat });
  }
  return { changes, next };
}

export default function (route) {
  route('GET', '/api/tickets', async (c) => {
    const q = c.url.searchParams.get('q') || '';
    // 500 is plenty for a screen; `total` lets the app say when the list was cut short.
    const limit = Math.min(Math.max(Number(c.url.searchParams.get('limit')) || 500, 1), 3000);
    const tickets = await searchTickets(c, q, limit);
    const total = tickets.length < limit ? tickets.length : await countTickets(c, q, await users(c));
    return json({ tickets, q, total });
  });

  route('POST', '/api/tickets', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    if (!has(b, 'title')) throw bad('A ticket needs a title');
    const f = await cleanFields(c, b);
    const status = f.status || 'new';
    const t = now();
    const row = await first(db,
      `INSERT INTO tickets (workspace_id, number, title, body, kind, status, priority, assignee_id, milestone_id, spec_id, spec_ref, tags, due_date, page_url,
         position, parent_id, repeat, created_by, updated_by, created_at, updated_at, closed_at)
       VALUES (?, 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      c.ws.id, f.title, f.body || '', f.kind || 'task', status, f.priority || 'normal', f.assignee_id ?? null, f.milestone_id ?? null,
      f.spec_id ?? null, f.spec_id ? f.spec_ref || '' : '', f.tags || '', f.due_date ?? null, f.page_url || '', await topPosition(c, status), f.parent_id ?? null, f.repeat || '',
      c.user.id, c.user.id, t, t, CLOSED.includes(status) ? t : null);
    row.number = (await first(db, `SELECT number FROM tickets WHERE id = ?`, row.id)).number; // set by the tickets_number_new trigger
    const fileIds = (Array.isArray(b.file_ids) ? b.file_ids : []).map(id).filter(Boolean).slice(0, 50);
    if (fileIds.length) {
      await run(db,
        `UPDATE files SET parent_type = 'ticket', parent_id = ?, comment_id = NULL WHERE workspace_id = ? AND id IN (${fileIds.map(() => '?').join(',')})`,
        row.id, c.ws.id, ...fileIds);
    }
    await run(db, `INSERT OR REPLACE INTO ticket_reads (user_id, ticket_id, read_at) VALUES (?, ?, ?)`, c.user.id, row.id, t);
    await logActivity(c, { verb: 'created', type: 'ticket', targetId: row.id, title: f.title, data: { kind: f.kind || 'task', number: row.number } });
    const items = f.assignee_id ? [{ userId: f.assignee_id, kind: 'assigned' }] : [];
    if (f.body) for (const u of findMentions(f.body, await wsMembers(db, c.ws.id))) items.push({ userId: u, kind: 'mention' });
    if (items.length) await notify(c, items, { targetType: 'ticket', targetId: row.id, title: f.title, number: row.number, excerpt: (f.body || '').slice(0, 200) });
    return json({ ticket: await getTicket(c, row.number) });
  });

  route('GET', '/api/tickets/:id', async (c) => {
    const db = c.env.DB;
    const ticket = await getTicket(c, id(c.params.id));
    const [timeline, files, subtasks, links, refs, parent, spec] = await Promise.all([
      all(db, `SELECT * FROM comments WHERE parent_type = 'ticket' AND parent_id = ? ORDER BY id`, ticket.id),
      all(db, `SELECT * FROM files WHERE parent_type = 'ticket' AND parent_id = ? ORDER BY id`, ticket.id),
      all(db, `SELECT id, number, title, status, kind, priority, assignee_id, due_date FROM tickets WHERE parent_id = ?
               ORDER BY CASE WHEN status IN ('done','wontdo') THEN 1 ELSE 0 END, number`, ticket.id),
      all(db, `SELECT l.id, l.kind, 'out' AS dir, t.number, t.title, t.status FROM ticket_links l JOIN tickets t ON t.id = l.to_id WHERE l.from_id = ?
               UNION ALL
               SELECT l.id, l.kind, 'in' AS dir, t.number, t.title, t.status FROM ticket_links l JOIN tickets t ON t.id = l.from_id WHERE l.to_id = ?
               ORDER BY 1`, ticket.id, ticket.id),
      all(db, `SELECT * FROM ticket_refs WHERE ticket_id = ? ORDER BY id`, ticket.id),
      ticket.parent_id ? first(db, `SELECT number, title, status FROM tickets WHERE id = ?`, ticket.parent_id) : null,
      ticket.spec_id ? first(db, `SELECT id, number, title, status, body FROM specs WHERE id = ?`, ticket.spec_id) : null,
    ]);
    // The spec line this ticket was made from, and whether it has since changed.
    const spec_source = spec && ticket.spec_ref
      ? { id: spec.id, number: spec.number, title: spec.title, status: spec.status, ref: ticket.spec_ref, changed: !specHasLine(spec.body, ticket.spec_ref) }
      : null;
    await run(db, `INSERT OR REPLACE INTO ticket_reads (user_id, ticket_id, read_at) VALUES (?, ?, ?)`, c.user.id, ticket.id, now());
    return json({ ticket, timeline, files, subtasks, links, refs, parent, spec_source });
  });

  route('PATCH', '/api/tickets/:id', async (c) => {
    const ticket = await getTicket(c, id(c.params.id));
    const f = await cleanFields(c, await readJson(c));
    const res = await applyUpdate(c, ticket, f);
    return json({ ticket: await getTicket(c, ticket.number), next: res.next || null });
  });

  route('DELETE', '/api/tickets/:id', async (c) => {
    await deleteTicket(c, await getTicket(c, id(c.params.id)));
    return json({ ok: true });
  });

  // ---- Comments (tickets, specs and demos all use these) ----

  route('POST', '/api/comments', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    const type = oneOf(b.parent_type, ['ticket', 'spec', 'demo'], 'parent_type');
    const parentId = id(b.parent_id);
    const table = { ticket: 'tickets', spec: 'specs', demo: 'demos' }[type];
    const parent = own(c, await first(db, `SELECT * FROM ${table} WHERE id = ?`, parentId));
    const body = String(b.body ?? '').trim().slice(0, 50000);
    const fileIds = (Array.isArray(b.file_ids) ? b.file_ids : []).map(id).filter(Boolean).slice(0, 50);
    let changes = [];
    let justClosed = false;
    if (type === 'ticket' && b.status && b.status !== parent.status) {
      const status = oneOf(b.status, STATUSES, 'status');
      changes = [{ field: 'status', from: parent.status, to: status }];
      justClosed = CLOSED.includes(status) && !CLOSED.includes(parent.status);
      const closedAt = CLOSED.includes(status) ? (CLOSED.includes(parent.status) ? parent.closed_at : now()) : null;
      await run(db, `UPDATE tickets SET status = ?, closed_at = ?, position = ? WHERE id = ?`,
        status, closedAt, await topPosition(c, status), parent.id);
    }
    if (!body && !fileIds.length && !changes.length) throw bad('Write something first');
    if (fileIds.length) changes.push({ field: 'files', to: fileIds.length });
    const t = now();
    const row = await first(db,
      `INSERT INTO comments (parent_type, parent_id, user_id, body, changes, created_at, via) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      type, parent.id, c.user.id, body, changes.length ? JSON.stringify(changes) : null, t, c.via || null);
    if (fileIds.length) {
      await run(db,
        `UPDATE files SET parent_type = ?, parent_id = ?, comment_id = ? WHERE workspace_id = ? AND id IN (${fileIds.map(() => '?').join(',')})`,
        type, parent.id, row.id, c.ws.id, ...fileIds);
    }
    if (type === 'ticket') {
      await touchTicket(db, parent.id, c.user.id);
      await run(db, `INSERT OR REPLACE INTO ticket_reads (user_id, ticket_id, read_at) VALUES (?, ?, ?)`, c.user.id, parent.id, now());
    }
    await logActivity(c, {
      verb: 'commented', type, targetId: parent.id, title: parent.title,
      data: { excerpt: body.slice(0, 160), changes: changes.filter((ch) => ch.field === 'status'), files: fileIds.length,
        ...(type === 'ticket' ? { number: parent.number } : {}) },
    });
    // Inbox: @mentions, plus whoever opened or owns the ticket.
    const items = findMentions(body, await wsMembers(db, c.ws.id)).map((u) => ({ userId: u, kind: 'mention' }));
    if (type === 'ticket') {
      items.push({ userId: parent.assignee_id, kind: justClosed ? 'status' : 'comment' });
      items.push({ userId: parent.created_by, kind: justClosed ? 'status' : 'comment' });
    } else {
      items.push({ userId: parent.created_by, kind: 'comment' });
    }
    await notify(c, items, { targetType: type, targetId: parent.id, commentId: row.id, title: parent.title,
      number: type === 'ticket' ? parent.number : null, excerpt: body.slice(0, 200) });
    let next = null;
    if (justClosed && parent.repeat) next = await spawnNext(c, { ...parent, status: b.status });
    return json({ comment: await first(db, `SELECT * FROM comments WHERE id = ?`, row.id), next });
  });

  route('PATCH', '/api/comments/:id', async (c) => {
    const db = c.env.DB;
    const cm = await first(db, `SELECT * FROM comments WHERE id = ?`, id(c.params.id));
    if (!cm) throw notFound();
    if (cm.user_id !== c.user.id) throw forbidden('You can only edit your own comments');
    await commentParent(c, cm);
    const b = await readJson(c);
    const body = String(b.body ?? '').trim().slice(0, 50000);
    if (!body && !cm.changes) throw bad('Comment can’t be empty');
    await run(db, `UPDATE comments SET body = ?, edited_at = ? WHERE id = ?`, body, now(), cm.id);
    return json({ comment: await first(db, `SELECT * FROM comments WHERE id = ?`, cm.id) });
  });

  route('DELETE', '/api/comments/:id', async (c) => {
    const db = c.env.DB;
    const cm = await first(db, `SELECT * FROM comments WHERE id = ?`, id(c.params.id));
    if (!cm) throw notFound();
    if (cm.user_id !== c.user.id) throw forbidden('You can only delete your own comments');
    await commentParent(c, cm);
    // Keep the attached screens on the ticket; just detach them from the comment.
    await db.batch([
      db.prepare(`UPDATE files SET comment_id = NULL WHERE comment_id = ?`).bind(cm.id),
      db.prepare(`DELETE FROM comments WHERE id = ?`).bind(cm.id),
    ]);
    return json({ ok: true });
  });

  // ---- Saved views ("bins") ----

  route('GET', '/api/views', async (c) => {
    const db = c.env.DB;
    const views = await all(db, `SELECT * FROM views WHERE workspace_id = ? ORDER BY position, id`, c.ws.id);
    const userList = await users(c);
    // A view whose search can't run (e.g. too many words) just shows no count.
    for (const v of views) v.count = await countTickets(c, v.query, userList).catch((e) => { if (!(e instanceof HttpError)) throw e; });
    return json({ views });
  });

  route('POST', '/api/views', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    const name = str(b.name, 60);
    const query = str(b.query, 500);
    if (!name || !query) throw bad('A view needs a name and a search');
    const pos = await first(db, `SELECT COALESCE(MAX(position), 0) + 1 AS p FROM views WHERE workspace_id = ?`, c.ws.id);
    const row = await first(db, `INSERT INTO views (workspace_id, name, query, position, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
      c.ws.id, name, query, pos.p, c.user.id, now());
    return json({ view: await first(db, `SELECT * FROM views WHERE id = ?`, row.id) });
  });

  route('PATCH', '/api/views/:id', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    if (c.wrongWs) await byNumber(c, 'views', id(c.params.id));
    const v = await first(db, `SELECT * FROM views WHERE number = ? AND workspace_id = ?`, id(c.params.id), c.ws.id);
    if (!v) throw notFound();
    const name = b.name !== undefined ? str(b.name, 60) : v.name;
    const query = b.query !== undefined ? str(b.query, 500) : v.query;
    const position = b.position !== undefined ? Number(b.position) || 0 : v.position;
    if (!name || !query) throw bad('A view needs a name and a search');
    await run(db, `UPDATE views SET name = ?, query = ?, position = ? WHERE id = ?`, name, query, position, v.id);
    return json({ ok: true });
  });

  route('DELETE', '/api/views/:id', async (c) => {
    if (c.wrongWs) await byNumber(c, 'views', id(c.params.id));
    await run(c.env.DB, `DELETE FROM views WHERE number = ? AND workspace_id = ?`, id(c.params.id), c.ws.id);
    return json({ ok: true });
  });
}

export { OPEN };
