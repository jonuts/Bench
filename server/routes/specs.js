// Specs (feature write-ups) and demos (HTML prototypes).
// Specs keep every saved version, and each partner can sign off on a version.
// When everyone has signed the current version the spec becomes "Agreed";
// editing it afterwards sends it back to "Review".

import { byNumber, getMembers, logActivity } from '../db.js';
import { HttpError, SPEC_STATUSES, all, bad, first, forbidden, has, id, json, notFound, now, oneOf, readJson, run, str } from '../util.js';
import { filesFor } from './files.js';

const getSpec = (c, number) => byNumber(c, 'specs', number, 'That spec');
const specById = (c, specId) => first(c.env.DB, `SELECT * FROM specs WHERE id = ?`, specId);

// A spec linked from a demo has to be in the same workspace.
async function specHere(c, specId) {
  const s = await first(c.env.DB, `SELECT id FROM specs WHERE id = ? AND workspace_id = ?`, specId, c.ws.id);
  if (!s) throw notFound('That spec isn’t in this workspace');
}

// Sign-off is a person's call. Work done through a connected app (Claude)
// can write and edit specs, but can't sign them off or mark them agreed.
function noAppSignoff(c) {
  if (c.via) throw forbidden(`Sign-off is for people: open the spec in Bench to sign it off (${c.via} can’t).`);
}

async function maybeAgree(c, spec) {
  const db = c.env.DB;
  const members = (await getMembers(db, c.ws.id)).filter((m) => !m.disabled && m.kind !== 'agent');
  const signed = await all(db, `SELECT user_id FROM signoffs WHERE spec_id = ? AND version = ?`, spec.id, spec.version);
  const ids = new Set(signed.map((s) => s.user_id));
  if (members.length && members.every((m) => ids.has(m.id)) && ['draft', 'review'].includes(spec.status)) {
    await run(db, `UPDATE specs SET status = 'agreed' WHERE id = ?`, spec.id);
    return true;
  }
  return false;
}

const getDemo = (c, number) => byNumber(c, 'demos', number, 'That demo');
const demoById = (c, demoId) => first(c.env.DB, `SELECT * FROM demos WHERE id = ?`, demoId);

export default function (route) {
  // ---------- Specs ----------
  route('GET', '/api/specs', async (c) => {
    const db = c.env.DB;
    const [specs, signoffs] = await Promise.all([
      all(db, `SELECT s.id, s.number, s.workspace_id, s.title, s.status, s.version, s.created_by, s.updated_by, s.created_at, s.updated_at, s.archived_at,
          (SELECT COUNT(*) FROM tickets t WHERE t.spec_id = s.id) AS ticket_total,
          (SELECT COUNT(*) FROM tickets t WHERE t.spec_id = s.id AND t.status IN ('done','wontdo')) AS ticket_closed,
          (SELECT COUNT(*) FROM demos d WHERE d.spec_id = s.id) AS demo_count,
          (SELECT COUNT(*) FROM comments c WHERE c.parent_type = 'spec' AND c.parent_id = s.id) AS comment_count
        FROM specs s WHERE s.workspace_id = ? ORDER BY CASE s.status WHEN 'shipped' THEN 1 ELSE 0 END, s.updated_at DESC`, c.ws.id),
      all(db, `SELECT g.spec_id, g.user_id, g.version FROM signoffs g JOIN specs s ON s.id = g.spec_id WHERE s.workspace_id = ?`, c.ws.id),
    ]);
    for (const s of specs) s.signoffs = signoffs.filter((x) => x.spec_id === s.id);
    return json({ specs });
  });

  route('POST', '/api/specs', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    const title = str(b.title, 200);
    if (!title) throw bad('A spec needs a title');
    const body = String(b.body ?? '').slice(0, 200000);
    const t = now();
    const row = await first(db,
      `INSERT INTO specs (workspace_id, title, body, status, version, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, 'draft', 1, ?, ?, ?, ?) RETURNING id`,
      c.ws.id, title, body, c.user.id, c.user.id, t, t);
    await run(db, `INSERT INTO spec_versions (spec_id, version, title, body, user_id, created_at) VALUES (?, 1, ?, ?, ?, ?)`,
      row.id, title, body, c.user.id, t);
    await logActivity(c, { verb: 'created', type: 'spec', targetId: row.id, title });
    return json({ spec: await specById(c, row.id) });
  });

  route('GET', '/api/specs/:id', async (c) => {
    const db = c.env.DB;
    const spec = await getSpec(c, id(c.params.id));
    const [signoffs, versions, tickets, demos, comments, files] = await Promise.all([
      all(db, `SELECT user_id, version, created_at FROM signoffs WHERE spec_id = ?`, spec.id),
      all(db, `SELECT id, version, title, user_id, created_at FROM spec_versions WHERE spec_id = ? ORDER BY version DESC`, spec.id),
      all(db, `SELECT id, number, title, status, kind, priority, assignee_id, spec_ref, updated_at FROM tickets WHERE spec_id = ?
               ORDER BY CASE WHEN status IN ('done','wontdo') THEN 1 ELSE 0 END, position`, spec.id),
      all(db, `SELECT id, number, title, device, updated_by, updated_at FROM demos WHERE spec_id = ? ORDER BY updated_at DESC`, spec.id),
      all(db, `SELECT * FROM comments WHERE parent_type = 'spec' AND parent_id = ? ORDER BY id`, spec.id),
      filesFor(db, 'spec', spec.id),
    ]);
    return json({ spec, signoffs, versions, tickets, demos, comments, files });
  });

  route('GET', '/api/specs/:id/versions/:version', async (c) => {
    const spec = await getSpec(c, id(c.params.id));
    const v = await first(c.env.DB, `SELECT * FROM spec_versions WHERE spec_id = ? AND version = ?`, spec.id, id(c.params.version));
    if (!v) throw notFound('Version not found');
    return json({ version: v });
  });

  route('PATCH', '/api/specs/:id', async (c) => {
    const db = c.env.DB;
    const spec = await getSpec(c, id(c.params.id));
    const b = await readJson(c);
    // Refuse before changing anything, so a refused request leaves no partial edit behind.
    const newStatus = has(b, 'status') ? oneOf(b.status, SPEC_STATUSES, 'status') : null;
    if (newStatus === 'agreed') noAppSignoff(c);
    const title = has(b, 'title') ? str(b.title, 200) : spec.title;
    const body = has(b, 'body') ? String(b.body ?? '').slice(0, 200000) : spec.body;
    if (!title) throw bad('A spec needs a title');
    const contentChanged = title !== spec.title || body !== spec.body;
    if (contentChanged) {
      if (Number(b.base_version) !== spec.version) {
        throw new HttpError(409, 'This spec was changed by someone else while you were editing.', { current: spec });
      }
      const t = now();
      const version = spec.version + 1;
      const status = spec.status === 'agreed' ? 'review' : spec.status;
      await db.batch([
        db.prepare(`UPDATE specs SET title = ?, body = ?, version = ?, status = ?, updated_by = ?, updated_at = ? WHERE id = ?`)
          .bind(title, body, version, status, c.user.id, t, spec.id),
        db.prepare(`INSERT INTO spec_versions (spec_id, version, title, body, user_id, created_at) VALUES (?, ?, ?, ?, ?, ?)`)
          .bind(spec.id, version, title, body, c.user.id, t),
      ]);
      await logActivity(c, { verb: 'edited', type: 'spec', targetId: spec.id, title, data: { version }, replaceWithinMin: 15 });
    }
    if (has(b, 'archived')) {
      const archived = b.archived ? spec.archived_at || now() : null;
      await run(db, `UPDATE specs SET archived_at = ? WHERE id = ?`, archived, spec.id);
      if (Boolean(archived) !== Boolean(spec.archived_at)) {
        await logActivity(c, { verb: archived ? 'archived' : 'unarchived', type: 'spec', targetId: spec.id, title });
      }
    }
    if (has(b, 'status')) {
      const status = newStatus;
      const current = (await specById(c, spec.id)).status;
      if (status !== current) {
        await run(db, `UPDATE specs SET status = ?, updated_at = ?, updated_by = ? WHERE id = ?`, status, now(), c.user.id, spec.id);
        await logActivity(c, { verb: 'status', type: 'spec', targetId: spec.id, title, data: { from: current, to: status } });
      }
    }
    return json({ spec: await specById(c, spec.id) });
  });

  route('POST', '/api/specs/:id/signoff', async (c) => {
    noAppSignoff(c);
    const db = c.env.DB;
    const spec = await getSpec(c, id(c.params.id));
    const b = await readJson(c);
    if (b.version !== undefined && Number(b.version) !== spec.version) {
      throw new HttpError(409, 'The spec changed since you opened it. Read the new version before signing off.', { current: spec });
    }
    await run(db, `INSERT OR REPLACE INTO signoffs (spec_id, user_id, version, created_at) VALUES (?, ?, ?, ?)`,
      spec.id, c.user.id, spec.version, now());
    const agreed = await maybeAgree(c, spec);
    await logActivity(c, { verb: 'signed', type: 'spec', targetId: spec.id, title: spec.title, data: { version: spec.version, agreed } });
    return json({ spec: await specById(c, spec.id) });
  });

  route('DELETE', '/api/specs/:id/signoff', async (c) => {
    noAppSignoff(c);
    const db = c.env.DB;
    const spec = await getSpec(c, id(c.params.id));
    await run(db, `DELETE FROM signoffs WHERE spec_id = ? AND user_id = ?`, spec.id, c.user.id);
    if (spec.status === 'agreed') await run(db, `UPDATE specs SET status = 'review' WHERE id = ?`, spec.id);
    await logActivity(c, { verb: 'unsigned', type: 'spec', targetId: spec.id, title: spec.title });
    return json({ spec: await specById(c, spec.id) });
  });

  route('DELETE', '/api/specs/:id', async (c) => {
    const db = c.env.DB;
    const spec = await getSpec(c, id(c.params.id));
    await db.batch([
      db.prepare(`UPDATE tickets SET spec_id = NULL WHERE spec_id = ?`).bind(spec.id),
      db.prepare(`UPDATE demos SET spec_id = NULL WHERE spec_id = ?`).bind(spec.id),
      db.prepare(`UPDATE files SET parent_type = NULL, parent_id = NULL, comment_id = NULL WHERE parent_type = 'spec' AND parent_id = ?`).bind(spec.id),
      db.prepare(`DELETE FROM comments WHERE parent_type = 'spec' AND parent_id = ?`).bind(spec.id),
      db.prepare(`DELETE FROM signoffs WHERE spec_id = ?`).bind(spec.id),
      db.prepare(`DELETE FROM spec_versions WHERE spec_id = ?`).bind(spec.id),
      db.prepare(`DELETE FROM specs WHERE id = ?`).bind(spec.id),
    ]);
    await logActivity(c, { verb: 'deleted', type: 'spec', targetId: spec.id, title: spec.title, data: { target_number: spec.number } });
    return json({ ok: true });
  });

  // ---------- Demos ----------
  route('GET', '/api/demos', async (c) => json({
    demos: await all(c.env.DB,
      `SELECT d.id, d.number, d.workspace_id, d.title, d.spec_id, d.device, d.version, d.created_by, d.updated_by, d.created_at, d.updated_at, d.archived_at,
              s.title AS spec_title, LENGTH(d.html) AS size,
              (SELECT COUNT(*) FROM comments c WHERE c.parent_type = 'demo' AND c.parent_id = d.id) AS comment_count
         FROM demos d LEFT JOIN specs s ON s.id = d.spec_id WHERE d.workspace_id = ? ORDER BY d.updated_at DESC`, c.ws.id),
  }));

  route('POST', '/api/demos', async (c) => {
    const db = c.env.DB;
    const b = await readJson(c);
    const title = str(b.title, 200) || 'Untitled demo';
    const html = String(b.html ?? '').slice(0, 1000000);
    const specId = id(b.spec_id);
    if (specId) await specHere(c, specId);
    const device = ['phone', 'tablet', 'desktop'].includes(b.device) ? b.device : 'desktop';
    const t = now();
    const row = await first(db,
      `INSERT INTO demos (workspace_id, title, html, spec_id, device, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      c.ws.id, title, html, specId, device, c.user.id, c.user.id, t, t);
    await logActivity(c, { verb: 'created', type: 'demo', targetId: row.id, title });
    return json({ demo: await demoById(c, row.id) });
  });

  route('GET', '/api/demos/:id', async (c) => {
    const db = c.env.DB;
    const demo = await getDemo(c, id(c.params.id));
    const comments = await all(db, `SELECT * FROM comments WHERE parent_type = 'demo' AND parent_id = ? ORDER BY id`, demo.id);
    const files = await filesFor(db, 'demo', demo.id);
    return json({ demo, comments, files });
  });

  route('PATCH', '/api/demos/:id', async (c) => {
    const db = c.env.DB;
    const demo = await getDemo(c, id(c.params.id));
    const b = await readJson(c);
    const sets = [];
    const vals = [];
    if (has(b, 'html') && b.html !== demo.html) {
      if (Number(b.base_version) !== demo.version) {
        throw new HttpError(409, 'This demo was changed by someone else while you were editing.', { current: demo });
      }
      sets.push('html = ?', 'version = version + 1');
      vals.push(String(b.html ?? '').slice(0, 1000000));
    }
    if (has(b, 'title')) { sets.push('title = ?'); vals.push(str(b.title, 200) || 'Untitled demo'); }
    if (has(b, 'archived')) { sets.push('archived_at = ?'); vals.push(b.archived ? demo.archived_at || now() : null); }
    if (has(b, 'device')) { sets.push('device = ?'); vals.push(oneOf(b.device, ['phone', 'tablet', 'desktop'], 'device')); }
    if (has(b, 'spec_id')) {
      const specId = id(b.spec_id);
      if (specId) await specHere(c, specId);
      sets.push('spec_id = ?');
      vals.push(specId);
    }
    if (sets.length) {
      sets.push('updated_at = ?', 'updated_by = ?');
      vals.push(now(), c.user.id);
      await run(db, `UPDATE demos SET ${sets.join(', ')} WHERE id = ?`, ...vals, demo.id);
      if (has(b, 'archived') && Boolean(b.archived) !== Boolean(demo.archived_at)) {
        await logActivity(c, { verb: b.archived ? 'archived' : 'unarchived', type: 'demo', targetId: demo.id, title: demo.title });
      }
      if (has(b, 'html') || has(b, 'title')) {
        await logActivity(c, { verb: 'edited', type: 'demo', targetId: demo.id, title: b.title || demo.title, replaceWithinMin: 30 });
      }
    }
    return json({ demo: await demoById(c, demo.id) });
  });

  route('POST', '/api/demos/:id/duplicate', async (c) => {
    const db = c.env.DB;
    const d = await getDemo(c, id(c.params.id));
    const t = now();
    const title = `${d.title.replace(/ \(copy( \d+)?\)$/, '')} (copy)`;
    const row = await first(db,
      `INSERT INTO demos (workspace_id, title, html, spec_id, device, created_by, updated_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      c.ws.id, title, d.html, d.spec_id, d.device, c.user.id, c.user.id, t, t);
    await logActivity(c, { verb: 'created', type: 'demo', targetId: row.id, title });
    return json({ demo: await demoById(c, row.id) });
  });

  // Full-screen view in its own tab. The sandbox header gives the page a
  // throwaway origin, so demo scripts can't touch Bench or your session.
  route('GET', '/api/demos/:id/view', async (c) => {
    const d = await getDemo(c, id(c.params.id));
    return new Response(d.html || '<!doctype html><p>Empty demo</p>', {
      headers: {
        'content-type': 'text/html; charset=utf-8',
        'content-security-policy': 'sandbox allow-scripts allow-forms allow-modals allow-popups',
        'cache-control': 'no-store',
        'x-content-type-options': 'nosniff',
      },
    });
  });

  route('DELETE', '/api/demos/:id', async (c) => {
    const db = c.env.DB;
    const d = await getDemo(c, id(c.params.id));
    await db.batch([
      db.prepare(`DELETE FROM comments WHERE parent_type = 'demo' AND parent_id = ?`).bind(d.id),
      db.prepare(`UPDATE files SET parent_type = NULL, parent_id = NULL, comment_id = NULL WHERE parent_type = 'demo' AND parent_id = ?`).bind(d.id),
      db.prepare(`DELETE FROM demos WHERE id = ?`).bind(d.id),
    ]);
    await logActivity(c, { verb: 'deleted', type: 'demo', targetId: d.id, title: d.title });
    return json({ ok: true });
  });
}
