// Tickets, their timeline (comments + field changes, Lighthouse style), and saved views.

import { logActivity, own } from '../db.js';
import { DEFAULT_ORDER, parseQuery } from '../query.js';
import {
  CLOSED, KINDS, OPEN, PRIORITIES, STATUSES, all, bad, dateOrNull, first, forbidden, has, id, json, normalizeTags,
  notFound, now, oneOf, readJson, run, str,
} from '../util.js';

const LIST_COLUMNS = `t.id, t.number, t.title, t.kind, t.status, t.priority, t.assignee_id, t.milestone_id, t.spec_id, t.tags,
  t.due_date, t.page_url, t.position, t.created_by, t.updated_by, t.created_at, t.updated_at, t.closed_at,
  (SELECT COUNT(*) FROM comments c WHERE c.parent_type = 'ticket' AND c.parent_id = t.id AND c.body != '') AS comment_count,
  (SELECT COUNT(*) FROM files f WHERE f.parent_type = 'ticket' AND f.parent_id = t.id) AS file_count,
  (SELECT f.id FROM files f WHERE f.parent_type = 'ticket' AND f.parent_id = t.id AND f.content_type LIKE 'image/%' ORDER BY f.id LIMIT 1) AS cover_id,
  CASE WHEN t.updated_by IS NOT ? AND (r.read_at IS NULL OR r.read_at < t.updated_at) THEN 1 ELSE 0 END AS unread`;

// People in the current workspace (for assignee:name searches).
async function users(c) {
  return all(c.env.DB, `SELECT u.id, u.name, u.email FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?`, c.ws.id);
}

export async function searchTickets(c, q, limit = 500) {
  const db = c.env.DB;
  const me = c.user.id;
  const { where, params, order } = parseQuery(q, { me, users: await users(c) });
  const sql = `SELECT ${LIST_COLUMNS} FROM tickets t
    LEFT JOIN ticket_reads r ON r.ticket_id = t.id AND r.user_id = ?
    WHERE t.workspace_id = ? ${where.length ? 'AND ' + where.join(' AND ') : ''}
    ORDER BY ${order || DEFAULT_ORDER} LIMIT ?`;
  return all(db, sql, me, me, c.ws.id, ...params, limit);
}

export async function countTickets(c, q, userList) {
  const me = c.user.id;
  const { where, params } = parseQuery(q, { me, users: userList });
  const sql = `SELECT COUNT(*) AS n FROM tickets t LEFT JOIN ticket_reads r ON r.ticket_id = t.id AND r.user_id = ?
    WHERE t.workspace_id = ? ${where.length ? 'AND ' + where.join(' AND ') : ''}`;
  return (await first(c.env.DB, sql, me, c.ws.id, ...params)).n;
}

// Validate an incoming ticket patch. Returns only the fields that were sent.
async function cleanFields(c, b) {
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
  return f;
}

async function topPosition(c, status) {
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
    `SELECT id, user_id, body, changes, created_at FROM comments WHERE parent_type = 'ticket' AND parent_id = ? ORDER BY id DESC LIMIT 1`,
    ticket.id);
  let merged = changes;
  if (last && last.user_id === c.user.id && !last.body && last.changes && Date.now() - Date.parse(last.created_at) < 5 * 60000) {
    merged = mergeChanges(JSON.parse(last.changes), changes);
    if (merged.length) await run(db, `UPDATE comments SET changes = ?, created_at = ? WHERE id = ?`, JSON.stringify(merged), t, last.id);
    else await run(db, `DELETE FROM comments WHERE id = ?`, last.id);
  } else {
    await run(db, `INSERT INTO comments (parent_type, parent_id, user_id, body, changes, created_at) VALUES ('ticket', ?, ?, '', ?, ?)`,
      ticket.id, c.user.id, JSON.stringify(changes), t);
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

// URLs and #refs use the ticket's number within the current workspace.
async function getTicket(c, number) {
  const t = await first(c.env.DB, `SELECT * FROM tickets WHERE workspace_id = ? AND number = ?`, c.ws.id, number);
  if (!t) throw notFound(`Ticket #${number} doesn’t exist in this workspace (it may have been deleted)`);
  return t;
}

async function nextNumber(c) {
  return (await first(c.env.DB, `SELECT COALESCE(MAX(number), 0) + 1 AS n FROM tickets WHERE workspace_id = ?`, c.ws.id)).n;
}

export default function (route) {
  route('GET', '/api/tickets', async (c) => {
    const q = c.url.searchParams.get('q') || '';
    const tickets = await searchTickets(c, q);
    return json({ tickets, q });
  });

  route('POST', '/api/tickets', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    if (!has(b, 'title')) throw bad('A ticket needs a title');
    const f = await cleanFields(c, b);
    const status = f.status || 'new';
    const t = now();
    const row = await first(db,
      `INSERT INTO tickets (workspace_id, number, title, body, kind, status, priority, assignee_id, milestone_id, spec_id, tags, due_date, page_url,
         position, created_by, updated_by, created_at, updated_at, closed_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id, number`,
      c.ws.id, await nextNumber(c), f.title, f.body || '', f.kind || 'task', status, f.priority || 'normal', f.assignee_id ?? null, f.milestone_id ?? null,
      f.spec_id ?? null, f.tags || '', f.due_date ?? null, f.page_url || '', await topPosition(c, status),
      c.user.id, c.user.id, t, t, CLOSED.includes(status) ? t : null);
    const fileIds = (Array.isArray(b.file_ids) ? b.file_ids : []).map(id).filter(Boolean).slice(0, 50);
    if (fileIds.length) {
      await run(db,
        `UPDATE files SET parent_type = 'ticket', parent_id = ?, comment_id = NULL WHERE workspace_id = ? AND id IN (${fileIds.map(() => '?').join(',')})`,
        row.id, c.ws.id, ...fileIds);
    }
    await run(db, `INSERT OR REPLACE INTO ticket_reads (user_id, ticket_id, read_at) VALUES (?, ?, ?)`, c.user.id, row.id, t);
    await logActivity(c, { verb: 'created', type: 'ticket', targetId: row.id, title: f.title, data: { kind: f.kind || 'task', number: row.number } });
    return json({ ticket: await getTicket(c, row.number) });
  });

  route('GET', '/api/tickets/:id', async (c) => {
    const db = c.env.DB;
    const ticket = await getTicket(c, id(c.params.id));
    const [timeline, files] = await Promise.all([
      all(db, `SELECT * FROM comments WHERE parent_type = 'ticket' AND parent_id = ? ORDER BY id`, ticket.id),
      all(db, `SELECT * FROM files WHERE parent_type = 'ticket' AND parent_id = ? ORDER BY id`, ticket.id),
    ]);
    await run(db, `INSERT OR REPLACE INTO ticket_reads (user_id, ticket_id, read_at) VALUES (?, ?, ?)`, c.user.id, ticket.id, now());
    return json({ ticket, timeline, files });
  });

  route('PATCH', '/api/tickets/:id', async (c) => {
    const db = c.env.DB;
    const ticket = await getTicket(c, id(c.params.id));
    const f = await cleanFields(c, await readJson(c));
    if (f.status && f.status !== ticket.status && !has(f, 'position')) f.position = await topPosition(c, f.status);
    if (f.status && f.status !== ticket.status) {
      const wasClosed = CLOSED.includes(ticket.status);
      const isClosed = CLOSED.includes(f.status);
      if (isClosed && !wasClosed) f.closed_at = now();
      if (!isClosed && wasClosed) f.closed_at = null;
    }
    const changes = [];
    for (const [k, v] of Object.entries(f)) {
      if (k === 'position' || k === 'closed_at') continue;
      if ((ticket[k] ?? null) === (v ?? null)) continue;
      changes.push(k === 'body' ? { field: 'body' } : { field: k, from: ticket[k] ?? null, to: v ?? null });
    }
    const keys = Object.keys(f);
    if (keys.length) {
      const touch = changes.length > 0;
      const sets = keys.map((k) => `${k} = ?`);
      if (touch) sets.push('updated_at = ?', 'updated_by = ?');
      await run(db, `UPDATE tickets SET ${sets.join(', ')} WHERE id = ?`,
        ...keys.map((k) => f[k]), ...(touch ? [now(), c.user.id] : []), ticket.id);
    }
    await recordChanges(c, { id: ticket.id, number: ticket.number, title: f.title || ticket.title }, changes);
    if (changes.length) {
      await run(db, `INSERT OR REPLACE INTO ticket_reads (user_id, ticket_id, read_at) VALUES (?, ?, ?)`, c.user.id, ticket.id, now());
    }
    return json({ ticket: await getTicket(c, ticket.number) });
  });

  route('DELETE', '/api/tickets/:id', async (c) => {
    const db = c.env.DB;
    const ticket = await getTicket(c, id(c.params.id));
    const files = await all(db, `SELECT id FROM files WHERE parent_type = 'ticket' AND parent_id = ?`, ticket.id);
    if (files.length && c.env.FILES) {
      await c.env.FILES.delete(files.flatMap((f) => [`f/${f.id}/orig`, `f/${f.id}/thumb`, `f/${f.id}/render`]));
    }
    await db.batch([
      db.prepare(`DELETE FROM files WHERE parent_type = 'ticket' AND parent_id = ?`).bind(ticket.id),
      db.prepare(`DELETE FROM comments WHERE parent_type = 'ticket' AND parent_id = ?`).bind(ticket.id),
      db.prepare(`DELETE FROM ticket_reads WHERE ticket_id = ?`).bind(ticket.id),
      db.prepare(`DELETE FROM tickets WHERE id = ?`).bind(ticket.id),
    ]);
    await logActivity(c, { verb: 'deleted', type: 'ticket', targetId: ticket.id, title: ticket.title, data: { number: ticket.number } });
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
    if (type === 'ticket' && b.status && b.status !== parent.status) {
      const status = oneOf(b.status, STATUSES, 'status');
      changes = [{ field: 'status', from: parent.status, to: status }];
      const closedAt = CLOSED.includes(status) ? (CLOSED.includes(parent.status) ? parent.closed_at : now()) : null;
      await run(db, `UPDATE tickets SET status = ?, closed_at = ?, position = ? WHERE id = ?`,
        status, closedAt, await topPosition(c, status), parent.id);
    }
    if (!body && !fileIds.length && !changes.length) throw bad('Write something first');
    if (fileIds.length) changes.push({ field: 'files', to: fileIds.length });
    const t = now();
    const row = await first(db,
      `INSERT INTO comments (parent_type, parent_id, user_id, body, changes, created_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
      type, parent.id, c.user.id, body, changes.length ? JSON.stringify(changes) : null, t);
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
      data: { excerpt: body.slice(0, 160), changes: changes.filter((ch) => ch.field === 'status'), files: fileIds.length },
    });
    return json({ comment: await first(db, `SELECT * FROM comments WHERE id = ?`, row.id) });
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
    for (const v of views) v.count = await countTickets(c, v.query, userList);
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
    const v = await first(db, `SELECT * FROM views WHERE id = ? AND workspace_id = ?`, id(c.params.id), c.ws.id);
    if (!v) throw notFound();
    const name = b.name !== undefined ? str(b.name, 60) : v.name;
    const query = b.query !== undefined ? str(b.query, 500) : v.query;
    const position = b.position !== undefined ? Number(b.position) || 0 : v.position;
    if (!name || !query) throw bad('A view needs a name and a search');
    await run(db, `UPDATE views SET name = ?, query = ?, position = ? WHERE id = ?`, name, query, position, v.id);
    return json({ ok: true });
  });

  route('DELETE', '/api/views/:id', async (c) => {
    await run(c.env.DB, `DELETE FROM views WHERE id = ? AND workspace_id = ?`, id(c.params.id), c.ws.id);
    return json({ ok: true });
  });
}

export { OPEN };
