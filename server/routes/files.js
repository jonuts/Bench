// Screens and other files, stored in R2. Image markup (pins, arrows, boxes…)
// is kept as JSON on the file row so it stays editable; a flattened PNG
// ("render") is also stored so marked-up images look right inside specs.

import { rateLimit } from '../auth.js';
import { byNumber, logActivity, own } from '../db.js';
import { recordChanges, touchTicket } from './tickets.js';
import { HttpError, IMAGE_TYPE, all, bad, first, goodThumb, id, json, notFound, now, oneOf, readJson, run, str } from '../util.js';

const MAX_BYTES = 25 * 1024 * 1024;
const QUOTA_BYTES = 1024 * 1024 * 1024; // per workspace; STORAGE_QUOTA_MB overrides it

// Refuse a new file if it would take the workspace past its storage allowance.
async function checkQuota(c, extra) {
  const mb = Number(c.env.STORAGE_QUOTA_MB);
  const limit = mb > 0 ? mb * 1024 * 1024 : QUOTA_BYTES;
  const row = await first(c.env.DB, `SELECT COALESCE(SUM(size), 0) AS used FROM files WHERE workspace_id = ?`, c.ws.id);
  if (row.used + extra > limit) {
    const gb = limit >= 1024 * 1024 * 1024 ? `${+(limit / 1024 ** 3).toFixed(1)} GB` : `${+(limit / 1024 ** 2).toFixed(1)} MB`;
    throw new HttpError(413, `This workspace has used its ${gb} of file storage. Delete some files to make room.`);
  }
}
const fmtMb = (n) => `${+(n / 1024 ** 2).toFixed(1)} MB`;
const tooBig = (size) => new HttpError(413, `That file is ${fmtMb(size)}, over the ${fmtMb(MAX_BYTES)} limit for one file. Shrink it or split it up.`);
const PARENTS = { ticket: 'tickets', spec: 'specs', demo: 'demos' };
const RISKY = /^(text\/html|application\/xhtml|image\/svg|text\/xml|application\/xml|application\/javascript|text\/javascript)/i;

// Image markup comes from the browser and is drawn into other people's pages,
// so keep only the shape fields we know, with numbers as numbers and colours as hex.
const SHAPES = new Set(['pin', 'arrow', 'rect', 'hl', 'pen', 'text']);
const NUMS = ['x', 'y', 'x1', 'y1', 'x2', 'y2', 'w', 'h', 'r', 'n', 'sw', 'size', 'u', 'ox', 'oy'];
export function cleanAnnotations(list) {
  const out = [];
  for (const s of Array.isArray(list) ? list.slice(0, 500) : []) {
    if (!s || typeof s !== 'object' || !SHAPES.has(s.t)) continue;
    const o = { t: s.t };
    for (const k of NUMS) if (s[k] !== undefined && Number.isFinite(Number(s[k]))) o[k] = Number(s[k]);
    if (s.c !== undefined) o.c = /^#[0-9a-f]{3,8}$/i.test(String(s.c)) ? String(s.c) : '#e8590c';
    if (s.note !== undefined) o.note = String(s.note).slice(0, 5000);
    if (s.text !== undefined) o.text = String(s.text).slice(0, 2000);
    if (Array.isArray(s.pts)) o.pts = s.pts.slice(0, 5000).filter((p) => Array.isArray(p) && p.length >= 2).map((p) => [Number(p[0]) || 0, Number(p[1]) || 0]);
    out.push(o);
  }
  return out;
}

function needBucket(c) {
  if (!c.env.FILES) throw new HttpError(500, 'File storage isn’t connected. Add an R2 bucket binding called FILES (see README).');
  return c.env.FILES;
}

// The R2 key is the row's id, so the row goes in first. If the bytes then fail to
// arrive, remove the row (else it shows "File data missing" and counts toward the quota)
// and any half-written bytes, and tell the person to try again.
async function dropFile(c, fileId, err) {
  console.error('r2 put failed', err);
  await discardFile(c, fileId);
  throw new HttpError(502, 'The upload didn’t go through. Try again.');
}

// The row and any bytes of a file whose upload failed (feedback keeps its ticket and uses this alone).
export async function discardFile(c, fileId) {
  await run(c.env.DB, `DELETE FROM files WHERE id = ?`, fileId);
  await c.env.FILES.delete([`f/${fileId}/orig`, `f/${fileId}/thumb`]).catch(() => {});
}

const getFile = (c, number) => byNumber(c, 'files', number, 'That file');
const fileById = (c, fileId) => first(c.env.DB, `SELECT * FROM files WHERE id = ?`, fileId);

// The ticket/spec/demo a file is attached to; must be in the current workspace.
async function parentInfo(c, type, pid) {
  if (!type || !PARENTS[type]) return null;
  const row = await first(c.env.DB, `SELECT id, title, workspace_id FROM ${PARENTS[type]} WHERE id = ?`, pid);
  if (!row || row.workspace_id !== c.ws.id) throw bad(`That ${type} doesn’t exist in this workspace`);
  return row;
}

// Width/height straight from a PNG header (used for captured pages).
function pngSize(buf) {
  const b = new Uint8Array(buf);
  if (b.length < 24 || b[12] !== 0x49 || b[13] !== 0x48) return [null, null];
  const v = new DataView(buf);
  return [v.getUint32(16), v.getUint32(20)];
}

export default function (route) {
  route('POST', '/api/files', async (c) => {
    const bucket = needBucket(c);
    const db = c.env.DB;
    await rateLimit(db, 'upload:' + c.user.id, 40, 10 * 60, 'uploads');
    // Turn away an oversized upload from its header, before reading the body into memory.
    // (A thumbnail and the form fields ride along, so allow a little over the file limit.)
    const sent = Number(c.request.headers.get('content-length'));
    if (sent > MAX_BYTES + 2 * 1024 * 1024) throw tooBig(sent);
    const form = await c.request.formData();
    const file = form.get('file');
    if (!file || typeof file.arrayBuffer !== 'function') throw bad('No file was sent');
    if (file.size > MAX_BYTES) throw tooBig(file.size);
    await checkQuota(c, file.size);
    const type = form.get('parent_type') || null;
    const pid = id(form.get('parent_id'));
    if (type && PARENTS[type]) {
      // Attach in the parent's own workspace, whichever one the app is showing.
      const p = await first(db, `SELECT workspace_id FROM ${PARENTS[type]} WHERE id = ?`, pid);
      if (p) own(c, p);
    }
    const parent = type ? await parentInfo(c, type, pid) : null;
    const thumb = goodThumb(form.get('thumb')) ? form.get('thumb') : null;
    const t = now();
    const row = await first(db,
      `INSERT INTO files (workspace_id, name, content_type, size, width, height, has_thumb, parent_type, parent_id, created_by, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      c.ws.id, str(file.name || 'file', 200) || 'file', str(file.type || 'application/octet-stream', 120), file.size,
      id(form.get('width')), id(form.get('height')), thumb ? 1 : 0,
      parent ? type : null, parent ? parent.id : null, c.user.id, t, t);
    try {
      await bucket.put(`f/${row.id}/orig`, file, { httpMetadata: { contentType: file.type || 'application/octet-stream' } });
      if (thumb) await bucket.put(`f/${row.id}/thumb`, thumb, { httpMetadata: { contentType: thumb.type } });
    } catch (e) {
      await dropFile(c, row.id, e);
    }

    if (parent && type === 'ticket' && form.get('silent') !== '1') {
      await touchTicket(db, parent.id, c.user.id);
      await recordChanges(c, parent, [{ field: 'files', to: 1 }]);
    } else if (!parent && form.get('silent') !== '1') {
      await logActivity(c, { verb: 'uploaded', type: 'file', targetId: row.id, title: file.name, replaceWithinMin: 10 });
    }
    return json({ file: await fileById(c, row.id) });
  });

  route('GET', '/api/files', async (c) => {
    const db = c.env.DB;
    const scope = c.url.searchParams.get('scope') || 'all';
    const before = id(c.url.searchParams.get('before'));
    const where = [`f.workspace_id = ${Number(c.ws.id)}`, scope === 'documents' ? `f.content_type NOT LIKE 'image/%'` : `f.content_type LIKE 'image/%'`];
    if (scope === 'unfiled') where.push('f.parent_type IS NULL');
    if (scope === 'tickets') where.push(`f.parent_type = 'ticket'`);
    if (scope === 'specs') where.push(`f.parent_type IN ('spec', 'demo')`);
    if (before) where.push(`f.id < ${before}`);
    const files = await all(db,
      `SELECT f.*, COALESCE(t.title, s.title, d.title) AS parent_title, t.status AS parent_status, COALESCE(t.number, s.number, d.number) AS parent_number
         FROM files f
         LEFT JOIN tickets t ON f.parent_type = 'ticket' AND t.id = f.parent_id
         LEFT JOIN specs s ON f.parent_type = 'spec' AND s.id = f.parent_id
         LEFT JOIN demos d ON f.parent_type = 'demo' AND d.id = f.parent_id
        WHERE ${where.join(' AND ')} ORDER BY f.id DESC LIMIT 60`);
    return json({ files });
  });

  route('GET', '/api/files/:id', async (c) => json({ file: await getFile(c, id(c.params.id)) }));

  route('PATCH', '/api/files/:id', async (c) => {
    const db = c.env.DB;
    const f = await getFile(c, id(c.params.id));
    const b = await readJson(c);
    const sets = [];
    const vals = [];
    if (b.annotations !== undefined) {
      const a = cleanAnnotations(b.annotations);
      const s = JSON.stringify(a);
      if (s.length > 500000) throw bad('Too much markup on one image');
      sets.push('annotations = ?');
      vals.push(a.length ? s : null);
    }
    if (b.name !== undefined) {
      sets.push('name = ?');
      vals.push(str(b.name, 200) || f.name);
    }
    if (!f.width && id(b.width) && id(b.height)) {
      sets.push('width = ?', 'height = ?');
      vals.push(id(b.width), id(b.height));
    }
    let attachedTo = null;
    if (b.parent_type !== undefined) {
      if (b.parent_type === null) {
        sets.push('parent_type = NULL', 'parent_id = NULL', 'comment_id = NULL');
      } else {
        const type = oneOf(b.parent_type, Object.keys(PARENTS), 'parent_type');
        let pid = id(b.parent_id);
        if (type === 'ticket' && b.parent_number !== undefined) {
          const t = await first(db, `SELECT id FROM tickets WHERE workspace_id = ? AND number = ?`, c.ws.id, id(b.parent_number));
          if (!t) throw bad(`There’s no ticket #${b.parent_number} in this workspace`);
          pid = t.id;
        }
        const parent = await parentInfo(c, type, pid);
        sets.push('parent_type = ?', 'parent_id = ?', 'comment_id = NULL');
        vals.push(type, parent.id);
        if (type === 'ticket' && !(f.parent_type === 'ticket' && f.parent_id === parent.id)) attachedTo = parent;
      }
    }
    if (sets.length) {
      sets.push('updated_at = ?');
      vals.push(now());
      await run(db, `UPDATE files SET ${sets.join(', ')} WHERE id = ?`, ...vals, f.id);
    }
    if (attachedTo) {
      await touchTicket(db, attachedTo.id, c.user.id);
      await recordChanges(c, attachedTo, [{ field: 'files', to: 1 }]);
    }
    if (b.annotations !== undefined && f.parent_type === 'ticket') await touchTicket(db, f.parent_id, c.user.id);
    return json({ file: await fileById(c, f.id) });
  });

  // Upload a thumbnail or a flattened render of the markup (raw image body).
  route('PUT', '/api/files/:id/:variant', async (c) => {
    const bucket = needBucket(c);
    const db = c.env.DB;
    const variant = oneOf(c.params.variant, ['thumb', 'render'], 'variant');
    await rateLimit(db, 'upload:' + c.user.id, 80, 10 * 60, 'uploads');
    const f = await getFile(c, id(c.params.id));
    const img = new Blob([await c.request.arrayBuffer()], { type: c.request.headers.get('content-type') || '' });
    if (!img.size) throw bad('Empty image');
    if (img.size > MAX_BYTES * 2) throw bad('Image too large');
    // Same rule as thumbs sent with an upload; a render is full size, so only its type is checked.
    if (variant === 'thumb' ? !goodThumb(img) : !IMAGE_TYPE.test(img.type)) throw bad('Send a PNG, JPEG or WebP image (a thumbnail under 1 MB)');
    await bucket.put(`f/${f.id}/${variant}`, img, { httpMetadata: { contentType: img.type } });
    await run(db, `UPDATE files SET has_${variant} = 1, updated_at = ? WHERE id = ?`, now(), f.id);
    return json({ file: await fileById(c, f.id) });
  });

  route('DELETE', '/api/files/:id/render', async (c) => {
    const db = c.env.DB;
    const f = await getFile(c, id(c.params.id));
    // Rows before bytes: a leftover object is harmless, a row pointing at a missing one isn't.
    await run(db, `UPDATE files SET has_render = 0, updated_at = ? WHERE id = ?`, now(), f.id);
    if (c.env.FILES) await c.env.FILES.delete(`f/${f.id}/render`).catch((e) => console.error('r2 delete', e));
    return json({ file: await fileById(c, f.id) });
  });

  // Serve file bytes. raw = original upload, thumb = small preview,
  // img = marked-up version if there is one (used inside specs).
  route('GET', '/api/files/:id/:variant', async (c) => {
    const bucket = needBucket(c);
    const variant = oneOf(c.params.variant, ['raw', 'thumb', 'img', 'download'], 'variant');
    const f = await getFile(c, id(c.params.id));
    let key = `f/${f.id}/orig`;
    if (variant === 'thumb' && f.has_thumb) key = `f/${f.id}/thumb`;
    if (variant === 'img' && f.has_render) key = `f/${f.id}/render`;
    const wantsRange = c.request.headers.has('range');
    const obj = await bucket.get(key, { onlyIf: c.request.headers, ...(wantsRange ? { range: c.request.headers } : {}) });
    if (obj === null) throw notFound('File data missing');
    const headers = new Headers();
    obj.writeHttpMetadata(headers);
    headers.set('etag', obj.httpEtag);
    headers.set('accept-ranges', 'bytes');
    let status = 200;
    // Byte ranges let Safari play attached screen recordings.
    if (wantsRange && obj.range && 'body' in obj) {
      const offset = obj.range.offset ?? (obj.size - obj.range.suffix);
      const length = obj.range.length ?? (obj.size - offset);
      headers.set('content-range', `bytes ${offset}-${offset + length - 1}/${obj.size}`);
      status = 206;
    }
    headers.set('x-content-type-options', 'nosniff');
    headers.set('cache-control', variant === 'raw' || variant === 'download' ? 'private, max-age=31536000, immutable' : 'private, no-cache');
    const ct = headers.get('content-type') || f.content_type;
    const attach = variant === 'download' || RISKY.test(ct) && !/^image\/svg/i.test(ct);
    headers.set('content-disposition', `${attach ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(f.name)}`);
    if (RISKY.test(ct)) headers.set('content-security-policy', "sandbox; default-src 'none'; img-src data:; style-src 'unsafe-inline'");
    if (!('body' in obj) || !obj.body) return new Response(null, { status: 304, headers });
    return new Response(obj.body, { status, headers });
  });

  route('DELETE', '/api/files/:id', async (c) => {
    const db = c.env.DB;
    const f = await getFile(c, id(c.params.id));
    await run(db, `DELETE FROM files WHERE id = ?`, f.id);
    if (c.env.FILES) await c.env.FILES.delete([`f/${f.id}/orig`, `f/${f.id}/thumb`, `f/${f.id}/render`]).catch((e) => console.error('r2 delete', e));
    return json({ ok: true });
  });

  // Optional: screenshot a live page with Cloudflare Browser Rendering.
  route('POST', '/api/capture', async (c) => {
    const bucket = needBucket(c);
    const { CF_ACCOUNT_ID, CF_API_TOKEN } = c.env;
    if (!CF_ACCOUNT_ID || !CF_API_TOKEN) throw bad('Page capture isn’t set up. See “Capture pages” in the README.');
    await rateLimit(c.env.DB, 'capture:' + c.user.id, 10, 10 * 60, 'page captures');
    const b = await readJson(c);
    const url = str(b.url, 1000);
    if (!/^https?:\/\/[^\s]+$/.test(url)) throw bad('Enter a full URL starting with https://');
    const mobile = b.device === 'mobile';
    const payload = {
      url,
      viewport: mobile ? { width: 390, height: 844, deviceScaleFactor: 2 } : { width: 1440, height: 900, deviceScaleFactor: 1 },
      screenshotOptions: { fullPage: b.full_page !== false },
      gotoOptions: { waitUntil: 'networkidle2', timeout: 30000 },
    };
    let res;
    for (const path of ['browser-rendering', 'browser-run']) {
      res = await fetch(`https://api.cloudflare.com/client/v4/accounts/${CF_ACCOUNT_ID}/${path}/screenshot`, {
        method: 'POST',
        headers: { authorization: `Bearer ${CF_API_TOKEN}`, 'content-type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (res.status !== 404) break;
    }
    const ct = res.headers.get('content-type') || '';
    if (!res.ok || !ct.startsWith('image/')) {
      let msg = await res.text();
      try { msg = JSON.parse(msg).errors?.[0]?.message || msg; } catch { /* keep text */ }
      throw new HttpError(502, `Capture failed (${res.status}): ${String(msg).slice(0, 200)}`);
    }
    const buf = await res.arrayBuffer();
    await checkQuota(c, buf.byteLength);
    const [w, h] = pngSize(buf);
    const u = new URL(url);
    const name = `${u.hostname}${u.pathname.replace(/\/$/, '').replace(/\//g, '-')}-${mobile ? 'phone' : 'desktop'}.png`;
    const t = now();
    const row = await first(c.env.DB,
      `INSERT INTO files (workspace_id, name, content_type, size, width, height, source_url, created_by, created_at, updated_at)
       VALUES (?, ?, 'image/png', ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
      c.ws.id, name, buf.byteLength, w, h, url, c.user.id, t, t);
    await bucket.put(`f/${row.id}/orig`, buf, { httpMetadata: { contentType: 'image/png' } }).catch((e) => dropFile(c, row.id, e));
    return json({ file: await fileById(c, row.id) });
  });
}

export async function filesFor(db, type, pid) {
  return all(db, `SELECT * FROM files WHERE parent_type = ? AND parent_id = ? ORDER BY id`, type, pid);
}
