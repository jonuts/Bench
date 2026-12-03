// Milestones, the activity feed, the unread "pulse", and the JSON backup.

import { clientIp, hit } from '../auth.js';
import { byNumber, logActivity } from '../db.js';
import { isAdmin, recentErrors, reportError } from '../errors.js';
import { HttpError, all, bad, dateOrNull, first, has, id, json, notFound, now, readJson, run, str } from '../util.js';

const getMilestone = (c, number) => byNumber(c, 'milestones', number, 'That milestone');
const milestoneById = (c, mid) => first(c.env.DB, `SELECT * FROM milestones WHERE id = ?`, mid);

export default function (route) {
  // ---------- error tracking (see server/errors.js) ----------
  // The browser reports crashes here, even when signed out. Quietly capped so it can't be used to flood us.
  route('POST', '/api/errors', async (c) => {
    if ((await hit(c.env.DB, 'browser-error:' + clientIp(c), 20, 600)).over) return new Response(null, { status: 204 });
    const b = await readJson(c);
    if (!b || typeof b.message !== 'string' || !b.message) return new Response(null, { status: 204 });
    reportError(c.env, c.ctx, { source: 'browser', message: b.message, stack: typeof b.stack === 'string' ? b.stack : '', where: typeof b.route === 'string' ? b.route : '' });
    return new Response(null, { status: 204 });
  }, { public: true });

  route('GET', '/api/errors', async (c) => {
    if (!isAdmin(c.env, c.user)) throw new HttpError(403, 'Only the Bench administrator can see this');
    return json({ errors: await recentErrors(c.env.DB) });
  }, { anyWs: true, sessionOnly: true });

  route('DELETE', '/api/errors/:id', async (c) => {
    if (!isAdmin(c.env, c.user)) throw new HttpError(403, 'Only the Bench administrator can do that');
    await run(c.env.DB, `DELETE FROM error_log WHERE id = ?`, id(c.params.id));
    return json({ ok: true });
  }, { anyWs: true, sessionOnly: true });

  route('GET', '/api/milestones', async (c) => json({
    milestones: await all(c.env.DB,
      `SELECT m.*,
          (SELECT COUNT(*) FROM tickets t WHERE t.milestone_id = m.id) AS total,
          (SELECT COUNT(*) FROM tickets t WHERE t.milestone_id = m.id AND t.status IN ('done','wontdo')) AS closed
         FROM milestones m WHERE m.workspace_id = ?
        ORDER BY m.archived_at IS NOT NULL, m.completed_at IS NOT NULL, m.due_date IS NULL, m.due_date, m.id`, c.ws.id),
  }));

  route('POST', '/api/milestones', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    const title = str(b.title, 120);
    if (!title) throw bad('A milestone needs a name');
    const t = now();
    const row = await first(db,
      `INSERT INTO milestones (workspace_id, title, goals, due_date, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      c.ws.id, title, String(b.goals ?? '').slice(0, 20000), dateOrNull(b.due_date), c.user.id, t, t);
    await logActivity(c, { verb: 'created', type: 'milestone', targetId: row.id, title });
    return json({ milestone: await milestoneById(c, row.id) });
  });

  route('PATCH', '/api/milestones/:id', async (c) => {
    const db = c.env.DB;
    const m = await getMilestone(c, id(c.params.id));
    const b = await readJson(c);
    const title = has(b, 'title') ? str(b.title, 120) : m.title;
    if (!title) throw bad('A milestone needs a name');
    const goals = has(b, 'goals') ? String(b.goals ?? '').slice(0, 20000) : m.goals;
    const due = has(b, 'due_date') ? dateOrNull(b.due_date) : m.due_date;
    let completed = m.completed_at;
    if (has(b, 'completed')) completed = b.completed ? m.completed_at || now() : null;
    let archived = m.archived_at;
    if (has(b, 'archived')) archived = b.archived ? m.archived_at || now() : null;
    await run(db, `UPDATE milestones SET title = ?, goals = ?, due_date = ?, completed_at = ?, archived_at = ?, updated_at = ? WHERE id = ?`,
      title, goals, due, completed, archived, now(), m.id);
    if (has(b, 'archived') && Boolean(archived) !== Boolean(m.archived_at)) {
      await logActivity(c, { verb: archived ? 'archived' : 'unarchived', type: 'milestone', targetId: m.id, title });
    }
    if (has(b, 'completed') && Boolean(completed) !== Boolean(m.completed_at)) {
      await logActivity(c, { verb: completed ? 'completed' : 'reopened', type: 'milestone', targetId: m.id, title });
    }
    return json({ milestone: await milestoneById(c, m.id) });
  });

  route('DELETE', '/api/milestones/:id', async (c) => {
    const db = c.env.DB;
    const m = await getMilestone(c, id(c.params.id));
    await db.batch([
      db.prepare(`UPDATE tickets SET milestone_id = NULL WHERE milestone_id = ?`).bind(m.id),
      db.prepare(`DELETE FROM milestones WHERE id = ?`).bind(m.id),
    ]);
    await logActivity(c, { verb: 'deleted', type: 'milestone', targetId: m.id, title: m.title });
    return json({ ok: true });
  });

  route('GET', '/api/activity', async (c) => {
    const before = id(c.url.searchParams.get('before'));
    const items = await all(c.env.DB,
      `SELECT a.*, t.number AS ticket_number, COALESCE(s.number, d.number) AS target_number FROM activity a
         LEFT JOIN tickets t ON a.target_type = 'ticket' AND t.id = a.target_id
         LEFT JOIN specs s ON a.target_type = 'spec' AND s.id = a.target_id
         LEFT JOIN demos d ON a.target_type = 'demo' AND d.id = a.target_id
        WHERE a.workspace_id = ? ${before ? 'AND a.id < ?' : ''} ORDER BY a.id DESC LIMIT 60`, c.ws.id, ...(before ? [before] : []));
    return json({ items, last_read: c.ws.last_read_activity });
  });

  route('POST', '/api/activity/read', async (c) => {
    const b = await readJson(c);
    const upTo = id(b.up_to) || (await first(c.env.DB, `SELECT COALESCE(MAX(id), 0) AS m FROM activity WHERE workspace_id = ?`, c.ws.id)).m;
    await run(c.env.DB, `UPDATE workspace_members SET last_read_activity = MAX(last_read_activity, ?) WHERE workspace_id = ? AND user_id = ?`,
      upTo, c.ws.id, c.user.id);
    return json({ ok: true });
  });

  // Cheap poll the app makes every minute or so to light up the unread badge.
  route('GET', '/api/pulse', async (c) => {
    // Unread counts for every workspace you're in, so the switcher can show them.
    const rows = await all(c.env.DB,
      `SELECT m.workspace_id AS id,
              (SELECT COUNT(*) FROM activity a WHERE a.workspace_id = m.workspace_id AND a.id > m.last_read_activity AND a.user_id IS NOT m.user_id) AS unread,
              (SELECT COALESCE(MAX(a.id), 0) FROM activity a WHERE a.workspace_id = m.workspace_id) AS latest
         FROM workspace_members m WHERE m.user_id = ?`, c.user.id);
    const here = rows.find((r) => r.id === c.ws.id) || { unread: 0, latest: 0 };
    const inbox = await first(c.env.DB,
      `SELECT COUNT(*) AS n, COALESCE(MAX(n.id), 0) AS latest FROM notifications n
         JOIN workspace_members m ON m.workspace_id = n.workspace_id AND m.user_id = n.user_id
        WHERE n.user_id = ? AND n.read_at IS NULL`, c.user.id);
    const rev = await first(c.env.DB, `SELECT value FROM meta WHERE key = ?`, `rev:${c.ws.id}`);
    return json({ unread: here.unread, latest: here.latest, rev: rev ? rev.value : '', workspace_id: c.ws.id, workspaces: rows, inbox: inbox.n, inbox_latest: inbox.latest });
  });

  route('GET', '/api/export', async (c) => {
    const db = c.env.DB;
    const w = c.ws.id;
    const out = { exported_at: now(), workspace: { id: w, name: c.ws.name, site_url: c.ws.site_url },
      note: 'File contents live in R2 and are not included; file rows list their ids.' };
    out.members = await all(db, `SELECT u.id, u.name, u.email, m.role FROM workspace_members m JOIN users u ON u.id = m.user_id WHERE m.workspace_id = ?`, w);
    for (const t of ['milestones', 'specs', 'tickets', 'files', 'demos', 'views', 'activity', 'templates', 'ticket_links', 'ticket_refs']) {
      out[t] = await all(db, `SELECT * FROM ${t} WHERE workspace_id = ?`, w);
    }
    out.links = out.ticket_links;
    delete out.ticket_links;
    out.spec_versions = await all(db, `SELECT v.* FROM spec_versions v JOIN specs s ON s.id = v.spec_id WHERE s.workspace_id = ?`, w);
    out.signoffs = await all(db, `SELECT g.* FROM signoffs g JOIN specs s ON s.id = g.spec_id WHERE s.workspace_id = ?`, w);
    out.comments = await all(db,
      `SELECT c.* FROM comments c WHERE (c.parent_type = 'ticket' AND c.parent_id IN (SELECT id FROM tickets WHERE workspace_id = ?))
          OR (c.parent_type = 'spec' AND c.parent_id IN (SELECT id FROM specs WHERE workspace_id = ?))
          OR (c.parent_type = 'demo' AND c.parent_id IN (SELECT id FROM demos WHERE workspace_id = ?))`, w, w, w);
    return new Response(JSON.stringify(out, null, 2), {
      headers: {
        'content-type': 'application/json',
        'content-disposition': `attachment; filename="bench-${c.ws.name.replace(/[^\w-]+/g, '-').toLowerCase()}-${now().slice(0, 10)}.json"`,
        'cache-control': 'no-store',
      },
    });
  });
}
