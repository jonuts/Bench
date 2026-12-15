// Sign in with Apple, for the iOS app. The app shows Apple's own sheet and hands
// us the identity token it got back; we check that token against Apple's public
// keys and take the Apple ID (`sub`) and email from it.
//
// On when APPLE_APP_ID (the app's bundle id, in wrangler.toml) is set. If the
// Apple developer key Bench already has for push (APNS_KEY_ID, APNS_TEAM_ID,
// APNS_PRIVATE_KEY) also has Sign in with Apple ticked, Bench keeps a token for
// each Apple sign-in and revokes it when that account is deleted, as Apple asks.
// Without the key, sign-in works the same and nothing is kept or revoked.

import { pemToDer } from './notify.js';
import { b64url, bad, first, fromB64, now, run, sha256hex } from './util.js';

const ISSUER = 'https://appleid.apple.com';
const FRESH = 10 * 60; // how old (seconds) a token may be when we see it

export const appleOn = (env) => Boolean(env.APPLE_APP_ID);
const keyOn = (env) => Boolean(env.APPLE_APP_ID && env.APNS_KEY_ID && env.APNS_TEAM_ID && env.APNS_PRIVATE_KEY);

// Apple's signing keys change rarely: keep them an hour, and look again early
// only when a token names a key we haven't seen (at most once a minute, so
// made-up key names can't make us ask Apple over and over).
let keys = { at: 0, list: [] };
async function appleKey(kid) {
  const find = () => keys.list.find((k) => k.kid === kid && k.kty === 'RSA');
  const age = Date.now() - keys.at;
  if (age > 3600e3 || (!find() && age > 60e3)) {
    const res = await fetch(`${ISSUER}/auth/keys`).catch(() => null);
    if (!res?.ok) throw bad('Couldn’t reach Apple to check the sign-in. Try again.');
    keys = { at: Date.now(), list: (await res.json()).keys || [] };
  }
  return find();
}

const part = (s) => JSON.parse(new TextDecoder().decode(fromB64(s)));

// Checks the identity token and the nonce it was made for. Returns { sub, email }
// (email may be Apple's private relay address) or throws a 400.
export async function verifyApple(c, identityToken, rawNonce) {
  const fail = () => bad('Apple didn’t confirm the sign-in. Try again.');
  if (!appleOn(c.env)) throw bad('Sign in with Apple isn’t set up on this server');
  const bits = String(identityToken || '').split('.');
  if (bits.length !== 3 || !rawNonce) throw fail();
  let head, claims, sig;
  try { head = part(bits[0]); claims = part(bits[1]); sig = fromB64(bits[2]); } catch { throw fail(); }
  const isObject = (x) => Boolean(x) && typeof x === 'object';
  if (!isObject(head) || !isObject(claims) || head.alg !== 'RS256' || !head.kid) throw fail();
  const jwk = await appleKey(String(head.kid));
  if (!jwk) throw fail();
  const key = await crypto.subtle.importKey('jwk', { kty: 'RSA', n: jwk.n, e: jwk.e, alg: 'RS256', ext: true }, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['verify']);
  const signed = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sig, new TextEncoder().encode(`${bits[0]}.${bits[1]}`));
  if (!signed) throw fail();

  const t = Math.floor(Date.now() / 1000);
  const forUs = Array.isArray(claims.aud) ? claims.aud.includes(c.env.APPLE_APP_ID) : claims.aud === c.env.APPLE_APP_ID;
  if (claims.iss !== ISSUER || !forUs || !claims.sub) throw fail();
  if (!(claims.exp > t) || !(claims.iat <= t + 60) || !(claims.iat > t - FRESH)) throw bad('That Apple sign-in expired. Try again.');
  // The app made the nonce for this one attempt and gave Apple its hash.
  if (claims.nonce !== (await sha256hex(String(rawNonce)))) throw fail();
  // One use per token: the nonce is remembered until the token is too old to pass anyway.
  const db = c.env.DB;
  await run(db, `DELETE FROM apple_nonces WHERE expires_at < ?`, now());
  const fresh = await first(db, `INSERT OR IGNORE INTO apple_nonces (nonce_hash, expires_at) VALUES (?, ?) RETURNING nonce_hash`,
    claims.nonce, new Date((claims.iat + FRESH + 60) * 1000).toISOString());
  if (!fresh) throw bad('That Apple sign-in was already used. Try again.');

  const email = String(claims.email || '').trim().toLowerCase();
  if (email && !(claims.email_verified === true || claims.email_verified === 'true')) throw bad('That Apple ID has no verified email.');
  return { sub: String(claims.sub), email };
}

// A name for a new account when Apple gave the app none (it only does the first time).
export const appleName = (name, email) => String(name || '').trim().slice(0, 80)
  || (/@privaterelay\.appleid\.com$/.test(email) ? 'Bench user' : email.split('@')[0]);

// ---- Telling Apple when an account is deleted ----

// The "client secret" Apple's token service wants: a short-lived note signed with the developer key.
async function clientSecret(env) {
  const t = Math.floor(Date.now() / 1000);
  const enc = (o) => b64url(new TextEncoder().encode(JSON.stringify(o)));
  const unsigned = `${enc({ alg: 'ES256', kid: env.APNS_KEY_ID })}.${enc({ iss: env.APNS_TEAM_ID, iat: t, exp: t + 300, aud: ISSUER, sub: env.APPLE_APP_ID })}`;
  const key = await crypto.subtle.importKey('pkcs8', pemToDer(env.APNS_PRIVATE_KEY), { name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign']);
  const sig = new Uint8Array(await crypto.subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, key, new TextEncoder().encode(unsigned)));
  return `${unsigned}.${b64url(sig)}`;
}

const form = (fields) => ({ method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(fields).toString() });

// After a sign-in: trade the one-time code from Apple's sheet for a refresh token
// and keep it with the Apple ID, so it can be revoked later. Never fails the sign-in.
export async function keepAppleToken(env, sub, code) {
  if (!keyOn(env) || !code) return;
  try {
    const res = await fetch(`${ISSUER}/auth/token`, form({
      client_id: env.APPLE_APP_ID, client_secret: await clientSecret(env), code: String(code), grant_type: 'authorization_code',
    }));
    const tok = await res.json().catch(() => ({}));
    if (!res.ok || !tok.refresh_token) { console.error('apple token exchange failed', res.status, tok.error || ''); return; }
    await run(env.DB, `UPDATE apple_ids SET refresh_token = ? WHERE sub = ?`, tok.refresh_token, sub);
  } catch (e) { console.error('apple token exchange failed', e); }
}

// When an account is deleted: revoke the tokens kept for it. Best effort.
export async function revokeAppleTokens(env, tokens) {
  if (!keyOn(env) || !tokens.length) return;
  try {
    const secret = await clientSecret(env);
    await Promise.all(tokens.map(async (token) => {
      const res = await fetch(`${ISSUER}/auth/revoke`, form({ client_id: env.APPLE_APP_ID, client_secret: secret, token, token_type_hint: 'refresh_token' }));
      if (!res.ok) console.error('apple revoke failed', res.status);
    }));
  } catch (e) { console.error('apple revoke failed', e); }
}
