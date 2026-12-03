// Outgoing webhooks: every activity entry is posted to the workspace's
// webhook URLs. Slack and Discord URLs get a ready-made message; anything
// else gets JSON signed with the webhook's secret (X-Bench-Signature).

import { all, run } from './util.js';

export async function hmacHex(secret, body) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(body));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

// Constant-time compare for signatures.
export function sameString(a, b) {
  a = String(a || '');
  b = String(b || '');
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

const VERBS = {
  created: 'created', updated: 'updated', commented: 'commented on', deleted: 'deleted', edited: 'edited',
  signed: 'signed off on', unsigned: 'withdrew sign-off on', status: 'changed the status of', completed: 'completed',
  reopened: 'reopened', joined: 'joined', uploaded: 'uploaded', moved: 'moved', archived: 'archived', linked: 'linked',
};

export function targetUrl(origin, wsId, type, targetId, number) {
  switch (type) {
    case 'ticket': return number ? `${origin}/#/t/${number}?ws=${wsId}` : `${origin}/#/tickets`;
    case 'spec': return number ? `${origin}/#/specs/${number}?ws=${wsId}` : `${origin}/#/specs?ws=${wsId}`;
    case 'demo': return number ? `${origin}/#/demos/${number}?ws=${wsId}` : `${origin}/#/demos?ws=${wsId}`;
    case 'milestone': return `${origin}/#/milestones?ws=${wsId}`;
    default: return `${origin}/#/activity?ws=${wsId}`;
  }
}

export async function deliverWebhooks(c, ev) {
  if (!c.ws) return;
  const hooks = await all(c.env.DB, `SELECT * FROM webhooks WHERE workspace_id = ?`, c.ws.id);
  if (!hooks.length) return;
  const db = c.env.DB;
  let number = ev.data?.number ?? ev.data?.target_number ?? null;
  const table = { ticket: 'tickets', spec: 'specs', demo: 'demos', milestone: 'milestones', file: 'files' }[ev.type];
  if (table && !number && ev.targetId) {
    const t = await db.prepare(`SELECT number FROM ${table} WHERE id = ?`).bind(ev.targetId).first();
    number = t?.number ?? null;
  }
  const actor = c.user ? { id: c.user.id, name: c.user.name, ...(c.via ? { via: c.via } : {}) } : { id: null, name: 'GitHub' };
  const url = targetUrl(c.url.origin, c.ws.id, ev.type, ev.targetId, number);
  const payload = {
    event: `${ev.type}.${ev.verb}`,
    workspace: { id: c.ws.id, name: c.ws.name },
    actor,
    target: { type: ev.type, id: ev.targetId, number, title: ev.title ?? null, url },
    data: ev.data || null,
    created_at: ev.at,
  };
  const label = ev.type === 'ticket' && number ? `#${number} ${ev.title || ''}` : `${ev.type} “${ev.title || ''}”`;
  const text = `${actor.name}${actor.via ? ` (via ${actor.via})` : ''} ${VERBS[ev.verb] || ev.verb} ${label}`.trim();
  await Promise.all(hooks.map(async (h) => {
    let body;
    const headers = { 'content-type': 'application/json', 'user-agent': 'Bench-Webhook' };
    if (/^https:\/\/hooks\.slack\.com\//.test(h.url)) {
      body = JSON.stringify({ text: `${text}\n<${url}|Open in Bench>${ev.data?.excerpt ? `\n> ${ev.data.excerpt}` : ''}` });
    } else if (/^https:\/\/(discord|discordapp)\.com\/api\/webhooks\//.test(h.url)) {
      body = JSON.stringify({ content: `${text}\n${url}${ev.data?.excerpt ? `\n> ${ev.data.excerpt}` : ''}`.slice(0, 1900) });
    } else {
      body = JSON.stringify(payload);
      headers['x-bench-event'] = payload.event;
      headers['x-bench-signature'] = 'sha256=' + (await hmacHex(h.secret, body));
    }
    let status = 0;
    try {
      const res = await fetch(h.url, { method: 'POST', headers, body });
      status = res.status;
    } catch {
      status = 0;
    }
    await run(db, `UPDATE webhooks SET last_status = ?, last_at = ? WHERE id = ?`, status, ev.at, h.id);
  }));
}
