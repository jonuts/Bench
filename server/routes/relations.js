// Ticket links (blocks / relates / duplicates), bulk edits, moving tickets
// between workspaces, ticket templates and the cross-workspace "My work".

import { byNumber, agentId, getMemberships, logActivity } from '../db.js';
import {
  KINDS, LINK_KINDS, PRIORITIES, all, bad, first, forbidden, has, id, json, normalizeTags, notFound, now, oneOf, readJson, run, str,
} from '../util.js';
import { applyUpdate, cleanFields, getTicket, recordChanges, topPosition } from './tickets.js';

async function deleteTicket(c, t) {
  const db = c.env.DB;
  const files = await all(db, `SELECT id FROM files WHERE parent_type = 'ticket' AND parent_id = ?`, t.id);
  if (files.length && c.env.FILES) await c.env.FILES.delete(files.flatMap((f) => [`f/${f.id}/orig`, `f/${f.id}/thumb`, `f/${f.id}/render`]));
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
  await logActivity(c, { verb: 'deleted', type: 'ticket', targetId: t.id, title: t.title, data: { number: t.number } });
}

// Moves one ticket (with its comments and files) to another workspace you're in.
async function moveTicket(c, t, target) {
  const db = c.env.DB;
  const from = c.ws;
  const assignee = t.assignee_id
    ? await first(db, `SELECT user_id FROM workspace_members WHERE workspace_id = ? AND user_id = ?`, target.id, t.assignee_id)
    : null;
  const prevWs = c.ws;
  c.ws = target;
  const position = await topPosition(c, t.status);
  c.ws = prevWs;
  const ts = now();
  const files = await all(db, `SELECT id, number FROM files WHERE parent_type = 'ticket' AND parent_id = ?`, t.id);
  await db.batch([
    // number = 0: the tickets_number_moved trigger numbers it in the target workspace.
    db.prepare(`UPDATE tickets SET workspace_id = ?, number = 0, position = ?, assignee_id = ?, milestone_id = NULL, spec_id = NULL,
      parent_id = NULL, updated_at = ?, updated_by = ? WHERE id = ?`).bind(target.id, position, assignee ? t.assignee_id : null, ts, c.user.id, t.id),
    db.prepare(`UPDATE tickets SET parent_id = NULL WHERE parent_id = ?`).bind(t.id),
    db.prepare(`DELETE FROM ticket_links WHERE from_id = ? OR to_id = ?`).bind(t.id, t.id),
    db.prepare(`UPDATE files SET workspace_id = ?, number = 0 WHERE parent_type = 'ticket' AND parent_id = ?`).bind(target.id, t.id),
    db.prepare(`UPDATE ticket_refs SET workspace_id = ? WHERE ticket_id = ?`).bind(target.id, t.id),
    db.prepare(`DELETE FROM notifications WHERE target_type = 'ticket' AND target_id = ?`).bind(t.id),
  ]);
  const { number } = await first(db, `SELECT number FROM tickets WHERE id = ?`, t.id);
  await run(db, `INSERT INTO comments (parent_type, parent_id, user_id, body, changes, created_at, via) VALUES ('ticket', ?, ?, '', ?, ?, ?)`,
    t.id, c.user.id, JSON.stringify([{ field: 'moved', from: `${from.name} #${t.number}`, to: `${target.name} #${number}` }]), ts, c.via || null);
  await renumberEmbeds(db, t.id, files);
  await logActivity(c, { verb: 'moved', type: 'ticket', targetId: t.id, title: t.title, data: { number: t.number, to: target.name } });
  c.ws = target;
  await logActivity(c, { verb: 'created', type: 'ticket', targetId: t.id, title: t.title, data: { kind: t.kind, number, from: from.name } });
  c.ws = from;
  return number;
}

// Images shown inside the description and comments follow their new numbers.
async function renumberEmbeds(db, ticketId, before) {
  if (!before.length) return;
  const after = new Map((await all(db, `SELECT id, number FROM files WHERE parent_type = 'ticket' AND parent_id = ?`, ticketId)).map((f) => [f.id, f.number]));
  const map = new Map(before.map((f) => [f.number, after.get(f.id)]));
  const swap = (s) => String(s).replace(/(\/api\/files\/)(\d+)/g, (m, p, n) => (map.has(Number(n)) ? p + map.get(Number(n)) : m));
  const t = await first(db, `SELECT body FROM tickets WHERE id = ?`, ticketId);
  if (swap(t.body) !== t.body) await run(db, `UPDATE tickets SET body = ? WHERE id = ?`, swap(t.body), ticketId);
  for (const cm of await all(db, `SELECT id, body FROM comments WHERE parent_type = 'ticket' AND parent_id = ?`, ticketId)) {
    if (swap(cm.body) !== cm.body) await run(db, `UPDATE comments SET body = ? WHERE id = ?`, swap(cm.body), cm.id);
  }
}

function targetWorkspace(c, wsId) {
  const target = c.memberships.find((w) => w.id === id(wsId));
  if (!target) throw forbidden('You’re not in that workspace');
  if (target.id === c.ws.id) throw bad('The ticket is already in that workspace');
  return target;
}

export default function (route) {
  // ---------- links ----------
  route('POST', '/api/tickets/:id/links', async (c) => {
    const db = c.env.DB;
    const t = await getTicket(c, id(c.params.id));
    const b = await readJson(c);
    let kind = String(b.kind || '');
    const other = await getTicket(c, id(String(b.number ?? '').replace('#', '')));
    if (other.id === t.id) throw bad('A ticket can’t link to itself');
    let fromId = t.id;
    let toId = other.id;
    if (kind === 'blocked_by') { kind = 'blocks'; fromId = other.id; toId = t.id; }
    oneOf(kind, LINK_KINDS, 'kind');
    if (kind === 'relates' && toId < fromId) [fromId, toId] = [toId, fromId];
    if (kind === 'blocks') {
      const loop = await first(db, `SELECT id FROM ticket_links WHERE from_id = ? AND to_id = ? AND kind = 'blocks'`, toId, fromId);
      if (loop) throw bad('Those two already block each other the other way round');
    }
    await run(db, `INSERT OR IGNORE INTO ticket_links (workspace_id, from_id, to_id, kind, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?)`,
      c.ws.id, fromId, toId, kind, c.user.id, now());
    const label = b.kind === 'blocked_by' ? 'blocked_by' : kind;
    await recordChanges(c, t, [{ field: 'link', from: label, to: other.number }]);
    const mirror = { blocked_by: 'blocks', blocks: 'blocked_by', relates: 'relates', duplicates: 'duplicated_by' }[label];
    await recordChanges(c, other, [{ field: 'link', from: mirror, to: t.number }]);
    // Marking a duplicate closes it, the way most trackers do.
    if (kind === 'duplicates' && !['done', 'wontdo'].includes(t.status)) {
      await applyUpdate(c, t, { status: 'wontdo' }, { quiet: true });
    }
    return json({ ok: true });
  });

  route('DELETE', '/api/links/:id', async (c) => {
    const db = c.env.DB;
    const l = await first(db, `SELECT * FROM ticket_links WHERE id = ? AND workspace_id = ?`, id(c.params.id), c.ws.id);
    if (!l) throw notFound('That link is already gone');
    await run(db, `DELETE FROM ticket_links WHERE id = ?`, l.id);
    const a = await first(db, `SELECT id, number, title FROM tickets WHERE id = ?`, l.from_id);
    const b = await first(db, `SELECT id, number, title FROM tickets WHERE id = ?`, l.to_id);
    if (a && b) {
      await recordChanges(c, a, [{ field: 'unlink', from: l.kind, to: b.number }]);
      const back = l.kind === 'blocks' ? 'blocked_by' : l.kind === 'duplicates' ? 'duplicated_by' : l.kind;
      await recordChanges(c, b, [{ field: 'unlink', from: back, to: a.number }]);
    }
    return json({ ok: true });
  });

  // ---------- bulk edit ----------
  route('POST', '/api/tickets/bulk', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    const numbers = [...new Set((Array.isArray(b.numbers) ? b.numbers : []).map(id).filter(Boolean))].slice(0, 300);
    if (!numbers.length) throw bad('Pick some tickets first');
    const tickets = await all(db, `SELECT * FROM tickets WHERE workspace_id = ? AND number IN (${numbers.map(() => '?').join(',')})`, c.ws.id, ...numbers);
    if (b.delete) {
      for (const t of tickets) await deleteTicket(c, t);
      return json({ ok: true, count: tickets.length });
    }
    if (b.move_to) {
      const target = targetWorkspace(c, b.move_to);
      for (const t of tickets) await moveTicket(c, t, target);
      return json({ ok: true, count: tickets.length });
    }
    const set = b.set && typeof b.set === 'object' ? b.set : {};
    const allowed = ['status', 'priority', 'kind', 'assignee_id', 'milestone_id', 'spec_id', 'due_date', 'parent_number'];
    const picked = Object.fromEntries(Object.entries(set).filter(([k]) => allowed.includes(k)));
    const base = await cleanFields(c, picked);
    const addTags = normalizeTags(b.add_tags).split(' ').filter(Boolean);
    const removeTags = new Set(normalizeTags(b.remove_tags).split(' ').filter(Boolean));
    let next = 0;
    for (const t of tickets) {
      const f = { ...base };
      if (addTags.length || removeTags.size) {
        const tags = t.tags.split(' ').filter((x) => x && !removeTags.has(x));
        for (const x of addTags) if (!tags.includes(x)) tags.push(x);
        f.tags = normalizeTags(tags);
      }
      if (f.parent_id === t.id) delete f.parent_id;
      const r = await applyUpdate(c, t, f);
      if (r.next) next++;
    }
    return json({ ok: true, count: tickets.length, next });
  });

  // ---------- move to another workspace ----------
  route('POST', '/api/tickets/:id/move', async (c) => {
    const t = await getTicket(c, id(c.params.id));
    const b = await readJson(c);
    const target = targetWorkspace(c, b.workspace_id);
    const number = await moveTicket(c, t, target);
    return json({ workspace_id: target.id, number });
  });

  // ---------- my work, across every workspace ----------
  // ?for=claude: open tickets assigned to Claude, in the workspaces you're in.
  route('GET', '/api/mywork', async (c) => {
    const db = c.env.DB;
    const memberships = await getMemberships(db, c.user.id);
    const assignee = c.url.searchParams.get('for') === 'claude' ? await agentId(db) : c.user.id;
    if (!memberships.length || !assignee) return json({ tickets: [], workspaces: [] });
    const ids = memberships.map((w) => w.id);
    const tickets = await all(db,
      `SELECT t.id, t.number, t.title, t.kind, t.status, t.priority, t.due_date, t.tags, t.workspace_id, t.updated_at, t.repeat,
          t.assignee_id, t.parent_id, (SELECT p.number FROM tickets p WHERE p.id = t.parent_id) AS parent_number,
          (SELECT COUNT(*) FROM ticket_links l JOIN tickets b ON b.id = l.from_id
             WHERE l.to_id = t.id AND l.kind = 'blocks' AND b.status NOT IN ('done','wontdo')) AS blocked_by_open
         FROM tickets t
        WHERE t.workspace_id IN (${ids.map(() => '?').join(',')}) AND t.assignee_id = ?
          AND t.status IN ('new','todo','doing','review')
        ORDER BY t.due_date IS NULL, t.due_date,
          CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.updated_at DESC
        LIMIT 500`, ...ids, assignee);
    return json({ tickets, workspaces: memberships.map((w) => ({ id: w.id, name: w.name })) });
  }, { anyWs: true });

  // ---------- templates ----------
  route('GET', '/api/templates', async (c) => json({
    templates: await all(c.env.DB, `SELECT * FROM templates WHERE workspace_id = ? ORDER BY position, id`, c.ws.id),
  }));

  const cleanTemplate = (b, prev = {}) => {
    const t = {
      name: has(b, 'name') ? str(b.name, 60) : prev.name,
      kind: has(b, 'kind') ? oneOf(b.kind, KINDS, 'kind') : prev.kind || 'task',
      title: has(b, 'title') ? str(b.title, 200) : prev.title || '',
      body: has(b, 'body') ? String(b.body ?? '').slice(0, 20000) : prev.body || '',
      tags: has(b, 'tags') ? normalizeTags(b.tags) : prev.tags || '',
      priority: has(b, 'priority') ? oneOf(b.priority, PRIORITIES, 'priority') : prev.priority || 'normal',
    };
    if (!t.name) throw bad('Give the template a name');
    return t;
  };

  route('POST', '/api/templates', async (c) => {
    const db = c.env.DB;
    const t = cleanTemplate(await readJson(c));
    const pos = await first(db, `SELECT COALESCE(MAX(position), 0) + 1 AS p FROM templates WHERE workspace_id = ?`, c.ws.id);
    const row = await first(db,
      `INSERT INTO templates (workspace_id, name, kind, title, body, tags, priority, position, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      c.ws.id, t.name, t.kind, t.title, t.body, t.tags, t.priority, pos.p, c.user.id, now());
    return json({ template: await first(db, `SELECT * FROM templates WHERE id = ?`, row.id) });
  });

  route('PATCH', '/api/templates/:id', async (c) => {
    const db = c.env.DB;
    if (c.wrongWs) await byNumber(c, 'templates', id(c.params.id));
    const prev = await first(db, `SELECT * FROM templates WHERE number = ? AND workspace_id = ?`, id(c.params.id), c.ws.id);
    if (!prev) throw notFound('That template is gone');
    const t = cleanTemplate(await readJson(c), prev);
    await run(db, `UPDATE templates SET name = ?, kind = ?, title = ?, body = ?, tags = ?, priority = ? WHERE id = ?`,
      t.name, t.kind, t.title, t.body, t.tags, t.priority, prev.id);
    return json({ template: await first(db, `SELECT * FROM templates WHERE id = ?`, prev.id) });
  });

  route('DELETE', '/api/templates/:id', async (c) => {
    if (c.wrongWs) await byNumber(c, 'templates', id(c.params.id));
    await run(c.env.DB, `DELETE FROM templates WHERE number = ? AND workspace_id = ?`, id(c.params.id), c.ws.id);
    return json({ ok: true });
  });
}
