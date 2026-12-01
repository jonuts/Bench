// Tiny router for the /api endpoints. Runs as a Cloudflare Pages Function.

import { getSessionUser } from './auth.js';
import { ensureSchema, useMemberships } from './db.js';
import account from './routes/account.js';
import files from './routes/files.js';
import misc from './routes/misc.js';
import specs from './routes/specs.js';
import tickets from './routes/tickets.js';
import { HttpError, json } from './util.js';

const routes = [];

function route(method, pattern, handler, opts = {}) {
  const keys = [];
  const re = new RegExp(
    '^' + pattern.replace(/:(\w+)/g, (_, k) => { keys.push(k); return '([^/]+)'; }) + '/?$',
  );
  routes.push({ method, re, keys, handler, isPublic: !!opts.public, anyWs: !!opts.anyWs });
}

account(route);
tickets(route);
files(route);
specs(route);
misc(route);

export async function handle(request, env, ctx) {
  const url = new URL(request.url);
  const c = { request, env, ctx, url, params: {}, user: null };
  try {
    if (!env.DB) throw new HttpError(500, 'Database isn’t connected. Add a D1 binding called DB (see README).');
    await ensureSchema(env.DB);

    // Every write must carry this header. Browsers won't let other sites add
    // custom headers, so this blocks cross-site request forgery.
    if (!['GET', 'HEAD'].includes(request.method) && request.headers.get('x-bench') !== '1') {
      throw new HttpError(403, 'Missing X-Bench header');
    }

    let found = null;
    let methodMismatch = false;
    for (const r of routes) {
      const m = url.pathname.match(r.re);
      if (!m) continue;
      if (r.method !== request.method && !(request.method === 'HEAD' && r.method === 'GET')) { methodMismatch = true; continue; }
      found = r;
      r.keys.forEach((k, i) => { c.params[k] = decodeURIComponent(m[i + 1]); });
      break;
    }
    if (!found) throw new HttpError(methodMismatch ? 405 : 404, methodMismatch ? 'Method not allowed' : 'No such endpoint');

    c.user = await getSessionUser(c);
    if (!found.isPublic && !c.user) throw new HttpError(401, 'Please sign in');
    // The app says which workspace it's looking at; we check you belong to it.
    await useMemberships(c, request.headers.get('x-bench-workspace'));
    if (c.user && !found.isPublic && !found.anyWs && !c.ws) throw new HttpError(403, 'You’re not in any workspace');

    const res = await found.handler(c);
    if (c.refreshCookie && !res.headers.has('set-cookie')) {
      const out = new Response(res.body, res);
      out.headers.append('set-cookie', c.refreshCookie);
      return out;
    }
    return res;
  } catch (e) {
    if (e instanceof HttpError) return json({ error: e.message, ...(e.extra || {}) }, e.status);
    console.error(e);
    return json({ error: 'Something went wrong on the server: ' + (e && e.message ? e.message : String(e)) }, 500);
  }
}
