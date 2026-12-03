// Tiny router for the /api endpoints. Runs as a Cloudflare Pages Function.

import { getSessionUser } from './auth.js';
import { ensureSchema, touchRev, useMemberships } from './db.js';
import { reportError } from './errors.js';
import account from './routes/account.js';
import files from './routes/files.js';
import integrations from './routes/integrations.js';
import misc from './routes/misc.js';
import relations from './routes/relations.js';
import specs from './routes/specs.js';
import tickets from './routes/tickets.js';
import widget from './routes/widget.js';
import { HttpError, first, json, now, run, sha256hex } from './util.js';

const routes = [];

function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp(
    '^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$',
  );
  routes.push({ pattern, method, re, keys, handler, isPublic: !!opts.public, anyWs: !!opts.anyWs, hook: !!opts.hook, sessionOnly: !!opts.sessionOnly });
}

account(route);
relations(route);
tickets(route);
files(route);
specs(route);
misc(route);
integrations(route);
widget(route);

// Personal API tokens: "Authorization: Bearer bench_…".
async function tokenUser(c) {
  const key = c.request.headers.get('x-api-key');
  const m = key ? [null, key.trim()] : (c.request.headers.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
  if (!m) return undefined;
  const row = await first(c.env.DB,
    `SELECT t.id AS token_id, t.last_used_at, t.expires_at, t.kind, g.client_name, u.id, u.name, u.email, u.role, u.color, u.last_read_activity
       FROM api_tokens t JOIN users u ON u.id = t.user_id LEFT JOIN oauth_grants g ON g.id = t.grant_id
      WHERE t.token_hash = ? AND u.disabled = 0`, await sha256hex(m[1]));
  if (!row || (row.expires_at && row.expires_at < now())) {
    throw new HttpError(401, 'That API token isn’t valid (it may have expired or been revoked)', {}, {
      'www-authenticate': `Bearer resource_metadata="${c.url.origin}/.well-known/oauth-protected-resource"`,
    });
  }
  c.tokenKind = row.kind;
  // Work done through a connected app (Claude, via OAuth) is labelled with
  // the app's name: "Jonah (via Claude)". The name comes from the grant the
  // person approved, not from anything the request says about itself.
  if (row.kind === 'oauth') c.via = String(row.client_name || '').trim().slice(0, 40) || 'an app';
  delete row.expires_at;
  delete row.kind;
  delete row.client_name;
  if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 3600e3) {
    c.ctx?.waitUntil?.(run(c.env.DB, `UPDATE api_tokens SET last_used_at = ? WHERE id = ?`, now(), row.token_id));
  }
  delete row.token_id;
  delete row.last_used_at;
  return row;
}

// `opts.via` is only ever passed by our own code (the MCP server), never from
// a request, so everything done through the connector is labelled "via Claude"
// even when the caller used a personal API token instead of the OAuth sign-in.
export async function handle(request, env, ctx, opts = {}) {
  const url = new URL(request.url);
  const c = { request, env, ctx, url, params: {}, user: null };
  try {
    if (!env.DB) throw new HttpError(500, 'Database isn’t connected. Add a D1 binding called DB (see README).');
    await ensureSchema(env.DB);

    let found = null;
    let methodMismatch = false;
    for (const r of routes) {
      const m = url.pathname.match(r.re);
      if (!m) continue;
      if (r.method !== request.method && !(request.method === 'HEAD' && r.method === 'GET')) { methodMismatch = true; continue; }
      found = r;
      c.routePattern = r.pattern;
      r.keys.forEach((k, i) => { c.params[k] = decodeURIComponent(m[i + 1]); });
      break;
    }
    if (!found) throw new HttpError(methodMismatch ? 405 : 404, methodMismatch ? 'Method not allowed' : 'No such endpoint');

    // API tokens aren't cookies, so they can't be forged cross-site.
    const viaToken = await tokenUser(c);
    c.viaToken = !!viaToken;
    if (viaToken && opts.via && !c.via) c.via = opts.via;
    // Every cookie-authenticated write must carry this header. Browsers won't
    // let other sites add custom headers, so this blocks cross-site forgery.
    // Incoming webhooks check their own signature instead.
    if (!found.hook && !viaToken && !['GET', 'HEAD'].includes(request.method) && request.headers.get('x-bench') !== '1') {
      throw new HttpError(403, 'Missing X-Bench header');
    }
    if (found.hook) return await found.handler(c);
    if (viaToken && found.sessionOnly) throw new HttpError(403, 'Sign in to Bench to do that; API tokens can’t.');

    c.user = viaToken || (await getSessionUser(c));
    if (!found.isPublic && !c.user) throw new HttpError(401, 'Please sign in');
    // The app says which workspace it's looking at; we check you belong to it.
    // (?ws= works too, for plain links, images and API calls, and wins.)
    await useMemberships(c, url.searchParams.get('ws') || request.headers.get('x-bench-workspace'));
    if (c.user && !found.isPublic && !found.anyWs && !c.ws) throw new HttpError(403, 'You’re not in any workspace');

    const res = await found.handler(c);
    if (c.user && c.ws && res.status < 400 && !['GET', 'HEAD', 'OPTIONS'].includes(request.method)) await touchRev(c).catch(() => {});
    if (c.refreshCookie && !res.headers.has('set-cookie')) {
      const out = new Response(res.body, res);
      out.headers.append('set-cookie', c.refreshCookie);
      return out;
    }
    return res;
  } catch (e) {
    if (e instanceof HttpError) {
      if (e.status >= 500) reportError(env, ctx, { source: 'server', message: `${e.status} ${e.message}`, stack: e.stack, where: `${request.method} ${c.routePattern || url.pathname}` });
      return json({ error: e.message, ...(e.extra || {}) }, e.status, e.headers || {});
    }
    console.error(e);
    reportError(env, ctx, { source: 'server', message: e && e.message ? e.message : String(e), stack: e && e.stack, where: `${request.method} ${c.routePattern || url.pathname}` });
    return json({ error: 'Something went wrong on the server: ' + (e && e.message ? e.message : String(e)) }, 500);
  }
}
