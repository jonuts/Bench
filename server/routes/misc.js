// Milestones, the activity feed, the unread "pulse", and the JSON backup.

import { logActivity } from '../db.js';
import { all, bad, dateOrNull, first, has, id, json, notFound, now, readJson, run, str } from '../util.js';

async function getMilestone(db, mid) {
  const m = await first(db, `SELECT * FROM milestones WHERE id = ?`, mid);
  if (!m) throw notFound('Milestone not found');
  return m;
}

export default function (route) {
  route('GET', '/api/milestones', async (c) => json({
    milestones: await all(c.env.DB,
      `SELECT m.*,
          (SELECT COUNT(*) FROM tickets t WHERE t.milestone_id = m.id) AS total,
          (SELECT COUNT(*) FROM tickets t WHERE t.milestone_id = m.id AND t.status IN ('done','wontdo')) AS closed
         FROM milestones m
        ORDER BY m.completed_at IS NOT NULL, m.due_date IS NULL, m.due_date, m.id`),
  }));

  route('POST', '/api/milestones', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    const title = str(b.title, 120);
    if (!title) throw bad('A milestone needs a name');
    const t = now();
    const row = await first(db,
      `INSERT INTO milestones (title, goals, due_date, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?) RETURNING id`,
      title, String(b.goals ?? '').slice(0, 20000), dateOrNull(b.due_date), c.user.id, t, t);
    await logActivity(c, { verb: 'created', type: 'milestone', targetId: row.id, title });
    return json({ milestone: await getMilestone(db, row.id) });
  });

  route('PATCH', '/api/milestones/:id', async (c) => {
    const db = c.env.DB;
    const m = await getMilestone(db, id(c.params.id));
    const b = await readJson(c);
    const title = has(b, 'title') ? str(b.title, 120) : m.title;
    if (!title) throw bad('A milestone needs a name');
    const goals = has(b, 'goals') ? String(b.goals ?? '').slice(0, 20000) : m.goals;
    const due = has(b, 'due_date') ? dateOrNull(b.due_date) : m.due_date;
    let completed = m.completed_at;
    if (has(b, 'completed')) completed = b.completed ? m.completed_at || now() : null;
    await run(db, `UPDATE milestones SET title = ?, goals = ?, due_date = ?, completed_at = ?, updated_at = ? WHERE id = ?`,
      title, goals, due, completed, now(), m.id);
    if (has(b, 'completed') && Boolean(completed) !== Boolean(m.completed_at)) {
      await logActivity(c, { verb: completed ? 'completed' : 'reopened', type: 'milestone', targetId: m.id, title });
    }
    return json({ milestone: await getMilestone(db, m.id) });
  });

  route('DELETE', '/api/milestones/:id', async (c) => {
    const db = c.env.DB;
    const m = await getMilestone(db, id(c.params.id));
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
      `SELECT * FROM activity ${before ? 'WHERE id < ?' : ''} ORDER BY id DESC LIMIT 60`, ...(before ? [before] : []));
    const me = await first(c.env.DB, `SELECT last_read_activity FROM users WHERE id = ?`, c.user.id);
    return json({ items, last_read: me.last_read_activity });
  });

  route('POST', '/api/activity/read', async (c) => {
    const b = await readJson(c);
    const upTo = id(b.up_to) || (await first(c.env.DB, `SELECT COALESCE(MAX(id), 0) AS m FROM activity`)).m;
    await run(c.env.DB, `UPDATE users SET last_read_activity = MAX(last_read_activity, ?) WHERE id = ?`, upTo, c.user.id);
    return json({ ok: true });
  });

  // Cheap poll the app makes every minute or so to light up the unread badge.
  route('GET', '/api/pulse', async (c) => {
    const r = await first(c.env.DB,
      `SELECT (SELECT COUNT(*) FROM activity a WHERE a.id > u.last_read_activity AND a.user_id IS NOT u.id) AS unread,
              (SELECT COALESCE(MAX(id), 0) FROM activity) AS latest
         FROM users u WHERE u.id = ?`, c.user.id);
    return json(r);
  });

  route('GET', '/api/export', async (c) => {
    const db = c.env.DB;
    const tables = ['settings', 'milestones', 'specs', 'spec_versions', 'signoffs', 'tickets', 'comments', 'files', 'demos', 'views', 'activity'];
    const out = { exported_at: now(), note: 'File contents live in R2 and are not included; file rows list their ids.' };
    out.users = await all(db, `SELECT id, name, email, role, created_at FROM users`);
    for (const t of tables) out[t] = await all(db, `SELECT * FROM ${t}`);
    return new Response(JSON.stringify(out, null, 2), {
      headers: {
        'content-type': 'application/json',
        'content-disposition': `attachment; filename="bench-backup-${now().slice(0, 10)}.json"`,
        'cache-control': 'no-store',
      },
    });
  });
}
