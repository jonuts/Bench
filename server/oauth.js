// OAuth 2.1 for connecting apps such as Claude to Bench ("sign in to Bench").
//
//   /.well-known/oauth-protected-resource      which server signs people in for /mcp
//   /.well-known/oauth-authorization-server    where to register, authorize, get tokens
//   /oauth/register     dynamic client registration (RFC 7591)
//   /oauth/authorize    sign-in + "Allow" page; returns a one-time code
//   /oauth/token        code (with PKCE) → access token + refresh token
//   /oauth/revoke       forget a token
//
// Clients can also use a URL as their client_id (a "client ID metadata
// document"); we fetch it to learn their name and redirect URLs.
// Access tokens are ordinary Bench API tokens of kind 'oauth' that expire.

import { reportError } from './errors.js';
import { createSession, getSessionUser, verifyPassword, checkThrottle, bumpThrottle, clearThrottle, clientIp, hit } from './auth.js';
import { ensureSchema } from './db.js';
import { authMethods, checkCode, sendCode } from './login.js';
import { HttpError, SERVER_ERROR, all, first, json, now, randomToken, run, sha256hex } from './util.js';

const ACCESS_SECONDS = 24 * 3600;
const CODE_SECONDS = 600;
const SCOPE = 'bench';

const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version',
};

export function authMetadata(origin) {
  return {
    issuer: origin,
    authorization_endpoint: `${origin}/oauth/authorize`,
    token_endpoint: `${origin}/oauth/token`,
    registration_endpoint: `${origin}/oauth/register`,
    revocation_endpoint: `${origin}/oauth/revoke`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code', 'refresh_token'],
    code_challenge_methods_supported: ['S256'],
    token_endpoint_auth_methods_supported: ['none', 'client_secret_post', 'client_secret_basic'],
    scopes_supported: [SCOPE],
    client_id_metadata_document_supported: true,
    service_documentation: 'https://github.com/jonuts/bench#claude',
  };
}

export const resourceMetadata = (origin) => ({
  resource: `${origin}/mcp`,
  authorization_servers: [origin],
  scopes_supported: [SCOPE],
  bearer_methods_supported: ['header'],
  resource_name: 'Bench',
});

// ---------- clients ----------

const isLoopback = (u) => u.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(u.hostname);

// Web apps return to an https address; desktop and command-line apps to a
// local one (http://localhost:PORT/...).
function checkRedirect(uri) {
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (u.hash || u.username || u.password) return false;
  return u.protocol === 'https:' || isLoopback(u);
}

// Exact match, except loopback addresses may use any port (RFC 8252).
function redirectAllowed(client, uri) {
  if (client.redirect_uris.includes(uri)) return true;
  let u;
  try { u = new URL(uri); } catch { return false; }
  if (!isLoopback(u)) return false;
  return client.redirect_uris.some((r) => {
    try {
      const x = new URL(r);
      return isLoopback(x) && x.hostname === u.hostname && x.pathname === u.pathname;
    } catch { return false; }
  });
}

async function getClient(db, clientId) {
  if (!clientId) return null;
  if (/^https:\/\//.test(clientId)) return metadataClient(db, clientId);
  const row = await first(db, `SELECT * FROM oauth_clients WHERE id = ?`, clientId);
  return row ? { ...row, redirect_uris: JSON.parse(row.redirect_uris) } : null;
}

// Client ID metadata document: the client_id is a URL serving its details.
// Returns the client, or { error } saying why it couldn't be read.
async function metadataClient(db, url) {
  const row = await first(db, `SELECT * FROM oauth_clients WHERE id = ?`, url);
  const cached = row ? { ...row, redirect_uris: JSON.parse(row.redirect_uris) } : null;
  if (cached && cached.fetched_at && Date.now() - Date.parse(cached.fetched_at) < 864e5) return cached;
  let doc;
  try {
    const res = await fetch(url, {
      headers: { accept: 'application/json', 'user-agent': 'Bench-OAuth/1.0 (+https://github.com/jonuts/bench)' },
      redirect: 'follow',
      cf: { cacheTtl: 300 },
    });
    if (!res.ok) throw new Error(`the app’s details page answered ${res.status}`);
    if (new URL(res.url).origin !== new URL(url).origin) throw new Error('the app’s details page redirected to another site');
    const text = await res.text();
    if (text.length > 20000) throw new Error('the app’s details are too large');
    try { doc = JSON.parse(text); } catch { throw new Error(`the app’s details aren’t JSON (${text.slice(0, 60).replace(/\s+/g, ' ')}…)`); }
  } catch (e) {
    console.error('client metadata fetch failed', url, e?.message);
    return cached || { error: e?.message || 'the app’s details couldn’t be fetched' };
  }
  if (doc.client_id !== url) return { error: 'the app’s details name a different client_id' };
  if (!Array.isArray(doc.redirect_uris)) return { error: 'the app’s details list no redirect_uris' };
  const uris = doc.redirect_uris.filter((u) => typeof u === 'string' && checkRedirect(u)).slice(0, 10);
  const name = String(doc.client_name || new URL(url).hostname).slice(0, 80);
  await run(db, `INSERT INTO oauth_clients (id, name, redirect_uris, created_at, fetched_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET name = excluded.name, redirect_uris = excluded.redirect_uris, fetched_at = excluded.fetched_at`,
  url, name, JSON.stringify(uris), now(), now());
  return { id: url, name, redirect_uris: uris, secret_hash: null };
}

async function register(c) {
  // Anyone can register an app, so cap how many one address can make.
  const lim = await hit(c.env.DB, 'oauth-register:' + clientIp(c), 20, 60 * 60);
  if (lim.over) return json({ error: 'temporarily_unavailable', error_description: 'Too many registrations. Try again later.' }, 429, { ...CORS, 'retry-after': String(lim.retryAfter) });
  let b;
  try { b = await c.request.json(); } catch { return oauthError('invalid_client_metadata', 'Expected JSON'); }
  const uris = Array.isArray(b.redirect_uris) ? b.redirect_uris.filter((u) => typeof u === 'string') : [];
  if (!uris.length || uris.length > 10 || !uris.every(checkRedirect)) {
    return oauthError('invalid_redirect_uri', 'Give one to ten redirect_uris (https, or http on localhost)');
  }
  const method = b.token_endpoint_auth_method || 'none';
  if (!['none', 'client_secret_post', 'client_secret_basic'].includes(method)) {
    return oauthError('invalid_client_metadata', 'Unsupported token_endpoint_auth_method');
  }
  const id = 'bc_' + randomToken(18);
  const secret = method === 'none' ? null : randomToken(32);
  const name = String(b.client_name || 'An app').slice(0, 80);
  await run(c.env.DB, `INSERT INTO oauth_clients (id, name, redirect_uris, secret_hash, created_at) VALUES (?, ?, ?, ?, ?)`,
    id, name, JSON.stringify(uris), secret ? await sha256hex(secret) : null, now());
  return json({
    client_id: id,
    ...(secret ? { client_secret: secret, client_secret_expires_at: 0 } : {}),
    client_id_issued_at: Math.floor(Date.now() / 1000),
    client_name: name,
    redirect_uris: uris,
    grant_types: ['authorization_code', 'refresh_token'],
    response_types: ['code'],
    token_endpoint_auth_method: method,
  }, 201, CORS);
}

const oauthError = (error, description, status = 400) => json({ error, error_description: description }, status, CORS);

// ---------- the sign-in / allow page ----------

const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[ch]));

function page(title, body, headers = {}) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<title>${esc(title)} · Bench</title><link rel="icon" href="/favicon.svg">
<style>
:root{--ink:#22262b;--soft:#5b6168;--rule:#d5d5d2;--sheet:#f6f6f5;--accent:#c2410c}
*{box-sizing:border-box}body{margin:0;min-height:100vh;display:grid;place-items:center;background:#ebebea;color:var(--ink);font:15px/1.5 -apple-system,"Segoe UI",Roboto,Arial,sans-serif;padding:20px}
main{width:min(420px,100%);background:var(--sheet);border:1px solid var(--rule);border-radius:10px;padding:28px 26px;box-shadow:0 10px 30px rgba(0,0,0,.08)}
.brand{display:flex;align-items:center;gap:8px;font-weight:700;font-size:18px;margin-bottom:18px}
h1{font-size:21px;margin:0 0 8px;line-height:1.25}p{margin:0 0 14px;color:var(--soft)}
ul{margin:0 0 18px;padding-left:20px;color:var(--soft)}li{margin:3px 0}
label{display:block;font-size:13px;font-weight:600;margin:12px 0 4px}
input{width:100%;height:40px;padding:0 10px;border:1px solid var(--rule);border-radius:5px;font:inherit;background:#fff}
input:focus{outline:2px solid var(--ink);outline-offset:-1px}
.row{display:flex;gap:10px;margin-top:18px}button{flex:1;height:42px;border-radius:5px;border:1px solid var(--ink);font:600 15px inherit;font-family:inherit;cursor:pointer}
.primary{background:var(--accent);border-color:var(--accent);color:#fff}.secondary{background:#fff;color:var(--ink)}
.err{background:#fff1e8;border:1px solid #f3c4a6;color:#7c2d12;padding:8px 10px;border-radius:5px;font-size:14px}
.who{padding:10px 12px;background:#fff;border:1px solid var(--rule);border-radius:6px;margin-bottom:14px;font-size:14px}
.small{font-size:12.5px}code{font-size:12.5px}
.gbtn{display:flex;align-items:center;justify-content:center;gap:10px;height:42px;border:1px solid var(--rule);border-radius:5px;background:#fff;color:var(--ink);font-weight:600;text-decoration:none;margin-top:6px}
.gbtn:hover{border-color:var(--ink)}
.or{display:flex;align-items:center;gap:10px;color:var(--soft);font-size:13px;margin:16px 0 4px}.or::before,.or::after{content:"";flex:1;border-top:1px solid var(--rule)}
</style></head><body><main><div class="brand"><img src="/favicon.svg" width="24" height="24" alt="">Bench</div>${body}</main></body></html>`;
  return new Response(html, {
    status: 200,
    headers: {
      'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store',
      'x-frame-options': 'DENY', 'content-security-policy': "frame-ancestors 'none'; default-src 'self'; style-src 'unsafe-inline'; img-src 'self' data:; form-action 'self' https: http://localhost:* http://127.0.0.1:* ",
      'referrer-policy': 'no-referrer', ...headers,
    },
  });
}

const GOOGLE_G = '<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>';

const errorPage = (msg, detail = '') => page('Can’t connect', `<h1>Can’t connect</h1><p>${esc(msg)}</p>
  <p class="small">Go back to the app you came from and try adding Bench again.</p>${detail ? `<p class="small" style="word-break:break-all;margin-top:12px">${esc(detail)}</p>` : ''}`);

const AUTH_FIELDS = ['response_type', 'client_id', 'redirect_uri', 'code_challenge', 'code_challenge_method', 'state', 'scope', 'resource'];

async function readParams(c) {
  if (c.request.method === 'GET') return Object.fromEntries(c.url.searchParams);
  const form = await c.request.formData();
  return Object.fromEntries([...form.entries()].map(([k, v]) => [k, String(v)]));
}

function backTo(redirectUri, params) {
  const u = new URL(redirectUri);
  for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== null && v !== '') u.searchParams.set(k, v);
  return Response.redirect(u.toString(), 302);
}

function csrfCookie(c) {
  const m = (c.request.headers.get('cookie') || '').match(/(?:^|;\s*)bench_oauth=([^;]+)/);
  return m ? m[1] : null;
}

async function authorize(c) {
  const db = c.env.DB;
  const p = await readParams(c);
  const client = await getClient(db, p.client_id);
  if (!client || client.error) {
    return errorPage('Bench couldn’t identify the app that sent you here.',
      client?.error ? `App: ${p.client_id}. Reason: ${client.error}.` : `App id: ${String(p.client_id || 'none').slice(0, 120)}.`);
  }
  if (!p.redirect_uri || !redirectAllowed(client, p.redirect_uri)) return errorPage('This app gave a return address Bench doesn’t recognise.');
  // From here on, errors go back to the app.
  const fail = (error, description) => backTo(p.redirect_uri, { error, error_description: description, state: p.state, iss: c.url.origin });
  if (p.response_type !== 'code') return fail('unsupported_response_type', 'Only response_type=code');
  if (!p.code_challenge || p.code_challenge_method !== 'S256') return fail('invalid_request', 'PKCE with S256 is required');

  let user = await getSessionUser(c);
  let setCookie = null;
  let loginError = '';
  const hidden = AUTH_FIELDS.map((k) => (p[k] ? `<input type="hidden" name="${k}" value="${esc(p[k])}">` : '')).join('');

  if (c.request.method === 'POST') {
    const token = csrfCookie(c);
    if (!token || token !== p.csrf) return errorPage('This page expired. Start again from the app.');
    if (p.action === 'send_code' || p.action === 'verify_code') {
      try {
        if (p.action === 'send_code') {
          const r = await sendCode(c, p.email, 'login');
          p.code_sent = '1';
          if (r.dev_code) p.dev_code = r.dev_code;
        } else {
          const email = await checkCode(c, p.email, p.code, 'login');
          const u = await first(db, `SELECT id, name, email FROM users WHERE email = ? AND disabled = 0 AND kind = 'person'`, email);
          if (!u) throw new HttpError(400, 'There’s no Bench account for that email.');
          setCookie = await createSession(c, u.id);
          user = u;
        }
      } catch (e) {
        if (!(e instanceof HttpError)) throw e;
        loginError = e.message;
        if (p.action === 'verify_code') p.code_sent = '1';
      }
    } else if (p.action === 'login') {
      if (!authMethods(c.env, c.url).password) return errorPage('Bench doesn’t use passwords any more.');
      const key = 'login:' + (c.request.headers.get('cf-connecting-ip') || 'local');
      try {
        await checkThrottle(db, key);
        const u = await first(db, `SELECT * FROM users WHERE email = ? AND disabled = 0 AND kind = 'person'`, String(p.email || '').trim().toLowerCase());
        if (u && (await verifyPassword(String(p.password || ''), u.pass_hash))) {
          await clearThrottle(db, key);
          setCookie = await createSession(c, u.id);
          user = { id: u.id, name: u.name, email: u.email };
        } else {
          await bumpThrottle(db, key);
          loginError = 'That email and password don’t match.';
        }
      } catch (e) {
        if (e instanceof HttpError) loginError = e.message; else throw e;
      }
    } else if (p.action === 'deny') {
      return fail('access_denied', 'You chose not to connect Bench');
    } else if (p.action === 'allow' && user) {
      const code = randomToken(32);
      await run(db, `INSERT INTO oauth_codes (code_hash, client_id, user_id, redirect_uri, challenge, scope, resource, expires_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, await sha256hex(code), client.id, user.id, p.redirect_uri, p.code_challenge,
      SCOPE, p.resource || '', new Date(Date.now() + CODE_SECONDS * 1000).toISOString());
      return backTo(p.redirect_uri, { code, state: p.state, iss: c.url.origin });
    }
  }

  const csrf = randomToken(18);
  const secure = c.url.protocol === 'https:' ? '; Secure' : '';
  const headers = new Headers();
  headers.append('set-cookie', `bench_oauth=${csrf}; Path=/oauth; HttpOnly; SameSite=Strict; Max-Age=1800${secure}`);
  if (setCookie) headers.append('set-cookie', setCookie);
  const appHost = new URL(p.redirect_uri).host || p.redirect_uri;
  const appName = client.name || appHost;

  let body;
  const methods = authMethods(c.env, c.url);
  if (!user) {
    const here = '/oauth/authorize?' + new URLSearchParams(AUTH_FIELDS.filter((k) => p[k]).map((k) => [k, p[k]])).toString();
    const google = methods.google
      ? `<a class="gbtn" href="/api/auth/google?intent=login&next=${encodeURIComponent(here)}">${GOOGLE_G} Continue with Google</a>` : '';
    let form;
    if (methods.password) {
      form = `<form method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="action" value="login">
        <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="username" required autofocus value="${esc(p.email || '')}">
        <label for="password">Password</label><input id="password" name="password" type="password" autocomplete="current-password" required>
        <div class="row"><button class="primary">Sign in</button></div></form>`;
    } else if (methods.email && p.code_sent) {
      form = `<form method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="action" value="verify_code">
        <input type="hidden" name="email" value="${esc(p.email)}">
        <p>We emailed a 6-digit code to <strong>${esc(p.email)}</strong>${p.dev_code ? ` (dev: ${esc(p.dev_code)})` : ''}.</p>
        <label for="code">Code</label><input id="code" name="code" inputmode="numeric" autocomplete="one-time-code" pattern="[0-9 ]*" maxlength="7" required autofocus>
        <div class="row"><button class="primary">Sign in</button></div></form>`;
    } else if (methods.email) {
      form = `<form method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="csrf" value="${csrf}"><input type="hidden" name="action" value="send_code">
        <label for="email">Email</label><input id="email" name="email" type="email" autocomplete="email" required ${google ? '' : 'autofocus'} value="${esc(p.email || '')}">
        <div class="row"><button class="primary">Email me a code</button></div></form>`;
    }
    body = `<h1>Sign in to connect ${esc(appName)}</h1>
      <p>${esc(appName)} wants to use your Bench account.</p>
      ${loginError ? `<p class="err">${esc(loginError)}</p>` : ''}
      ${google}${google && form ? '<div class="or"><span>or</span></div>' : ''}${form || ''}`;
  } else {
    const ws = await all(db, `SELECT w.name FROM workspace_members m JOIN workspaces w ON w.id = m.workspace_id WHERE m.user_id = ? ORDER BY w.id`, user.id);
    body = `<h1>Connect ${esc(appName)} to Bench?</h1>
      <div class="who">Signed in as <strong>${esc(user.name)}</strong> (${esc(user.email)})</div>
      <p>${esc(appName)} will be able to act as you in ${ws.length === 1 ? `<strong>${esc(ws[0].name)}</strong>` : `your ${ws.length} workspaces (${ws.map((w) => esc(w.name)).join(', ')})`}:</p>
      <ul><li>read tickets, specs, milestones and activity</li><li>create and update tickets, and comment</li><li>see your inbox and assigned work</li></ul>
      <p class="small">It can’t change your password, settings or members. Disconnect any time in Bench → Settings → Claude and other apps.</p>
      <form method="post" action="/oauth/authorize">${hidden}<input type="hidden" name="csrf" value="${csrf}">
        <div class="row"><button class="secondary" name="action" value="deny">Cancel</button><button class="primary" name="action" value="allow">Allow</button></div></form>
      <p class="small" style="margin-top:14px">Returns to <code>${esc(appHost)}</code></p>`;
  }
  const res = page('Connect', body);
  for (const [k, v] of headers) res.headers.append(k, v);
  return res;
}

// ---------- tokens ----------

async function issueTokens(db, grant, userId) {
  const access = 'bench_' + randomToken(24);
  const refresh = 'benchr_' + randomToken(32);
  const t = now();
  await run(db, `INSERT INTO api_tokens (user_id, name, token_hash, created_at, kind, grant_id, expires_at) VALUES (?, ?, ?, ?, 'oauth', ?, ?)`,
    userId, grant.client_name || 'App', await sha256hex(access), t, grant.id, new Date(Date.now() + ACCESS_SECONDS * 1000).toISOString());
  await run(db, `UPDATE oauth_grants SET refresh_hash = ?, last_used_at = ? WHERE id = ?`, await sha256hex(refresh), t, grant.id);
  // Expired access tokens for this grant are no use to anyone.
  await run(db, `DELETE FROM api_tokens WHERE grant_id = ? AND expires_at < ?`, grant.id, t);
  return { access_token: access, token_type: 'Bearer', expires_in: ACCESS_SECONDS, refresh_token: refresh, scope: SCOPE };
}

async function clientAuth(c, p) {
  let id = p.client_id;
  let secret = p.client_secret;
  const basic = (c.request.headers.get('authorization') || '').match(/^Basic\s+(.+)$/i);
  if (basic) {
    const [u, s] = atob(basic[1]).split(':');
    id = decodeURIComponent(u);
    secret = decodeURIComponent(s || '');
  }
  const client = await getClient(c.env.DB, id);
  if (!client || client.error) return null;
  if (client.secret_hash && (!secret || (await sha256hex(secret)) !== client.secret_hash)) return null;
  return client;
}

async function pkceOk(verifier, challenge) {
  if (!verifier || verifier.length < 43 || verifier.length > 128) return false;
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  let s = '';
  for (const b of d) s += String.fromCharCode(b);
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '') === challenge;
}

async function token(c) {
  const db = c.env.DB;
  let p;
  const type = c.request.headers.get('content-type') || '';
  try {
    p = type.includes('json') ? await c.request.json() : Object.fromEntries(new URLSearchParams(await c.request.text()));
  } catch { return oauthError('invalid_request', 'Unreadable body'); }
  const client = await clientAuth(c, p);
  if (!client) return oauthError('invalid_client', 'Unknown client or wrong secret', 401);

  if (p.grant_type === 'authorization_code') {
    const hash = await sha256hex(String(p.code || ''));
    const code = await first(db, `SELECT * FROM oauth_codes WHERE code_hash = ?`, hash);
    await run(db, `DELETE FROM oauth_codes WHERE code_hash = ? OR expires_at < ?`, hash, now());
    if (!code || code.expires_at < now() || code.client_id !== client.id) return oauthError('invalid_grant', 'That code is invalid or expired');
    if (p.redirect_uri && p.redirect_uri !== code.redirect_uri) return oauthError('invalid_grant', 'redirect_uri doesn’t match');
    if (!(await pkceOk(p.code_verifier, code.challenge))) return oauthError('invalid_grant', 'PKCE check failed');
    const grant = await first(db, `INSERT INTO oauth_grants (user_id, client_id, client_name, created_at) VALUES (?, ?, ?, ?) RETURNING *`,
      code.user_id, client.id, client.name || 'App', now());
    return json(await issueTokens(db, grant, code.user_id), 200, CORS);
  }
  if (p.grant_type === 'refresh_token') {
    const grant = await first(db, `SELECT g.* FROM oauth_grants g JOIN users u ON u.id = g.user_id
      WHERE g.refresh_hash = ? AND u.disabled = 0`, await sha256hex(String(p.refresh_token || '')));
    if (!grant || grant.client_id !== client.id) return oauthError('invalid_grant', 'That refresh token is invalid or was revoked');
    return json(await issueTokens(db, grant, grant.user_id), 200, CORS);
  }
  return oauthError('unsupported_grant_type', 'Use authorization_code or refresh_token');
}

async function revoke(c) {
  const db = c.env.DB;
  const p = Object.fromEntries(new URLSearchParams(await c.request.text()));
  const hash = await sha256hex(String(p.token || ''));
  const grant = await first(db, `SELECT id FROM oauth_grants WHERE refresh_hash = ?`, hash)
    || await first(db, `SELECT grant_id AS id FROM api_tokens WHERE token_hash = ? AND kind = 'oauth'`, hash);
  if (grant?.id) {
    await run(db, `DELETE FROM api_tokens WHERE grant_id = ?`, grant.id);
    await run(db, `DELETE FROM oauth_grants WHERE id = ?`, grant.id);
  }
  return new Response(null, { status: 200, headers: CORS });
}

// ---------- entry ----------

export async function handleOAuth(request, env, ctx) {
  const url = new URL(request.url);
  const c = { request, env, ctx, url, params: {} };
  try {
    await ensureSchema(env.DB);
    const path = url.pathname.replace(/\/+$/, '');
    if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
    if (path.startsWith('/.well-known/oauth-protected-resource')) return json(resourceMetadata(url.origin), 200, CORS);
    if (path.startsWith('/.well-known/oauth-authorization-server') || path.startsWith('/.well-known/openid-configuration')) {
      return json(authMetadata(url.origin), 200, CORS);
    }
    if (path === '/oauth/register' && request.method === 'POST') return await register(c);
    if (path === '/oauth/authorize' && ['GET', 'POST'].includes(request.method)) return await authorize(c);
    if (path === '/oauth/token' && request.method === 'POST') return await token(c);
    if (path === '/oauth/revoke' && request.method === 'POST') return await revoke(c);
    return json({ error: 'not_found' }, 404, CORS);
  } catch (e) {
    console.error(e);
    reportError(env, ctx, { source: 'server', message: e?.message || String(e), stack: e?.stack, where: `${request.method} ${url.pathname}` });
    return json({ error: 'server_error', error_description: e instanceof HttpError ? e.message : SERVER_ERROR }, 500, CORS);
  }
}
