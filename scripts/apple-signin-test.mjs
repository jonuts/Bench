// Sign in with Apple from the iOS app: the app hands Bench the identity token
// Apple gave it, Bench checks it against Apple's public keys and signs the
// person in. Apple is stubbed with a key pair made here.
// Runs in plain Node (no wrangler):
//   node scripts/apple-signin-test.mjs

import { createHash, createPublicKey, createSign, createVerify, generateKeyPairSync, randomBytes } from 'node:crypto';
import { bench, finish, ok } from './lib/in-process.mjs';

const APP = 'com.honeytech.bench';
// Email codes are set up too, as on the live site (sign-ups need email or Google to be on).
const ENV = { APPLE_APP_ID: APP, RESEND_API_KEY: 'test', EMAIL_FROM: 'Bench <bench@example.com>' };
const b64u = (v) => Buffer.from(v).toString('base64url');
const sha = (s) => createHash('sha256').update(s).digest('hex');

// "Apple": the key its identity tokens are signed with, and one that isn't Apple's.
const apple = generateKeyPairSync('rsa', { modulusLength: 2048 });
const forger = generateKeyPairSync('rsa', { modulusLength: 2048 });
const jwks = { keys: [{ ...apple.publicKey.export({ format: 'jwk' }), kid: 'K1', use: 'sig', alg: 'RS256' }] };
// The developer key (.p8) Bench signs its own requests to Apple with.
const dev = generateKeyPairSync('ec', { namedCurve: 'P-256' });
const KEY = { APNS_KEY_ID: 'KEYID12345', APNS_TEAM_ID: 'TEAMID1234', APNS_PRIVATE_KEY: dev.privateKey.export({ type: 'pkcs8', format: 'pem' }) };

const seen = { keys: 0, token: [], revoke: [] };
let tokenAnswer = () => Response.json({ access_token: 'a', refresh_token: 'refresh-1', id_token: 'x' });
globalThis.fetch = async (url, init) => {
  url = String(url);
  if (url === 'https://appleid.apple.com/auth/keys') { seen.keys++; return Response.json(jwks); }
  if (url === 'https://appleid.apple.com/auth/token') { seen.token.push(new URLSearchParams(init.body)); return tokenAnswer(); }
  if (url === 'https://appleid.apple.com/auth/revoke') { seen.revoke.push(new URLSearchParams(init.body)); return new Response('', { status: 200 }); }
  throw new Error('unexpected fetch to ' + url);
};

// What the app sends: Apple's token for this person, and the nonce it was made for.
function fromApple(who = {}, { key = apple.privateKey, header = {}, nonce = randomBytes(16).toString('hex'), claims = {} } = {}) {
  const t = Math.floor(Date.now() / 1000);
  const head = { alg: 'RS256', kid: 'K1', ...header };
  const body = {
    iss: 'https://appleid.apple.com', aud: APP, iat: t, exp: t + 86400, sub: who.sub || '001.aaa',
    email: who.email || 'ana@example.com', email_verified: 'true', nonce: sha(nonce), nonce_supported: true, ...claims,
  };
  const unsigned = `${b64u(JSON.stringify(head))}.${b64u(JSON.stringify(body))}`;
  const sig = head.alg === 'none' ? '' : createSign('RSA-SHA256').update(unsigned).sign(key).toString('base64url');
  return { identity_token: `${unsigned}.${sig}`, nonce };
}
const apple_ = (b, body) => b.call('POST', '/api/auth/apple', body);
const session = async (b, r) => (await b.call('GET', '/api/session', null, r.cookie)).body;

console.log('Switched off until the app id is set');
{
  const b = bench({});
  ok((await b.call('GET', '/api/session')).body.auth.apple === false, 'the sign-in page is told Apple is off');
  const r = await apple_(b, { intent: 'setup', workspace_name: 'Home', name: 'Olive', ...fromApple() });
  ok(r.status === 400 && !r.cookie, 'and a token is refused');
}

const b = bench(ENV);
ok((await b.call('GET', '/api/session')).body.auth.apple === true, 'with APPLE_APP_ID set, the sign-in page is told Apple is on');

console.log('Setting up, signing in');
let r = await apple_(b, { intent: 'setup', workspace_name: 'Home', site_url: '', name: 'Olive Owner', ...fromApple({ sub: '001.owner', email: 'Owner@Example.com' }) });
let s = await session(b, r);
ok(r.status === 200 && s.user?.email === 'owner@example.com' && s.user?.name === 'Olive Owner' && s.user?.role === 'owner', 'the first person sets Bench up with the name Apple gave the app');
ok(r.body.next === '/#/me' && r.body.user?.email === 'owner@example.com', 'the reply is the session and where to go');
const owner = r.cookie;

r = await apple_(b, { intent: 'login', ...fromApple({ sub: '001.owner', email: 'owner@example.com' }) });
ok(r.status === 200 && (await session(b, r)).user?.name === 'Olive Owner', 'the same person signs in again later (Apple sends no name then)');
r = await apple_(b, { intent: 'login', ...fromApple({ sub: '001.stranger', email: 'stranger@example.com' }) });
ok(r.status === 400 && /no Bench account/.test(r.body.error) && !r.cookie, 'an Apple ID with no Bench account is told so, with no session');
ok(r.body.code === 'no_account' && !/stranger@/.test(r.body.error), 'in words about the Apple ID (not an email they may never have seen), marked so the page can offer sign-up');
r = await apple_(b, { intent: 'login', next: 'https://evil.example/', ...fromApple({ sub: '001.owner', email: 'owner@example.com' }) });
ok(r.body.next === '/#/me', 'only pages inside Bench are accepted as where to go next');

console.log('Tokens that must be refused');
const refused = async (what, made) => {
  const res = await apple_(b, { intent: 'login', ...made });
  ok(res.status === 400 && !res.cookie, what);
};
const ownerIs = { sub: '001.owner', email: 'owner@example.com' };
await refused('signed by someone other than Apple', fromApple(ownerIs, { key: forger.privateKey }));
await refused('unsigned (alg none)', fromApple(ownerIs, { header: { alg: 'none' } }));
await refused('made for another app', fromApple(ownerIs, { claims: { aud: 'com.someone.else' } }));
await refused('not issued by Apple', fromApple(ownerIs, { claims: { iss: 'https://example.com' } }));
await refused('expired', fromApple(ownerIs, { claims: { exp: Math.floor(Date.now() / 1000) - 60 } }));
await refused('issued long ago', fromApple(ownerIs, { claims: { iat: Math.floor(Date.now() / 1000) - 3600 } }));
await refused('with an unverified email', fromApple(ownerIs, { claims: { email_verified: 'false' } }));
{
  const made = fromApple(ownerIs);
  await refused('made for a different sign-in attempt (nonce)', { ...made, nonce: 'something-else' });
  await refused('with the payload edited after signing', { ...made, identity_token: made.identity_token.replace(/\.[^.]+\./, '.' + b64u(JSON.stringify({ iss: 'https://appleid.apple.com', aud: APP, sub: 'x', email: 'owner@example.com', email_verified: 'true', nonce: sha(made.nonce), iat: Math.floor(Date.now() / 1000), exp: Math.floor(Date.now() / 1000) + 600 })) + '.') });
  await refused('garbage', { identity_token: 'not.a.token', nonce: 'n' });
  await refused('with parts that are JSON but not objects', { identity_token: 'bnVsbA.bnVsbA.AAAA', nonce: 'n' });
  const once = fromApple(ownerIs);
  r = await apple_(b, { intent: 'login', ...once });
  const again = await apple_(b, { intent: 'login', ...once });
  ok(r.status === 200 && again.status === 400 && !again.cookie, 'a token works once; replaying it is refused');
}

console.log('Signing up and joining');
r = await apple_(b, { intent: 'signup', workspace_name: 'Studio', name: 'Ana Apple', ...fromApple({ sub: '001.ana', email: 'ana@example.com' }) });
s = await session(b, r);
ok(r.status === 200 && /^\/#\/me\?welcome=1&ws=\d+$/.test(r.body.next) && s.user?.name === 'Ana Apple' && s.workspaces?.some((w) => w.name === 'Studio' && w.role === 'owner'), 'sign-up makes the account and its workspace');
r = await apple_(b, { intent: 'signup', workspace_name: 'Hidden', ...fromApple({ sub: '001.hid', email: 'x7k2p@privaterelay.appleid.com' }) });
s = await session(b, r);
ok(r.status === 200 && s.user?.name === 'Bench user', 'someone hiding their email, with no name from Apple, still gets in (as "Bench user")');
r = await apple_(b, { intent: 'signup', workspace_name: 'Plain', ...fromApple({ sub: '001.bo', email: 'bo@example.com' }) });
ok((await session(b, r)).user?.name === 'bo', 'a plain address with no name is named after the email');
const inv = await b.call('POST', '/api/invites', {}, owner);
const token = inv.body.url.split('/').pop();
r = await apple_(b, { intent: 'invite', token, name: 'Cy', ...fromApple({ sub: '001.cy', email: 'cy@example.com' }) });
s = await session(b, r);
ok(r.status === 200 && /^\/#\/me\?ws=\d+$/.test(r.body.next) && s.workspace?.name === 'Home' && s.user?.role === 'member', 'an invite link joins that workspace');
r = await apple_(b, { intent: 'invite', token, name: 'Di', ...fromApple({ sub: '001.di', email: 'di@example.com' }) });
ok(r.status === 404 && !r.cookie, 'a used invite is refused');

console.log('The Apple ID, not the email, is what stays the same');
r = await apple_(b, { intent: 'login', ...fromApple({ sub: '001.ana', email: 'ana-new@example.com' }) });
ok(r.status === 200 && (await session(b, r)).user?.email === 'ana@example.com', 'after an Apple ID changes its email, it still opens the same Bench account');
const ana = r.cookie;

console.log('Deleting the account');
r = await b.call('DELETE', '/api/account', { confirm_email: 'ana@example.com' }, ana);
ok(r.status === 200, 'account deleted');
r = await apple_(b, { intent: 'login', ...fromApple({ sub: '001.ana', email: 'ana@example.com' }) });
ok(r.status === 400 && /no Bench account/.test(r.body.error) && !r.cookie, 'the Apple ID no longer opens anything');
r = await apple_(b, { intent: 'signup', workspace_name: 'Again', name: 'Ana', ...fromApple({ sub: '001.ana', email: 'ana@example.com' }) });
s = await session(b, r);
ok(r.status === 200 && s.user?.name === 'Ana' && s.workspaces?.length === 1, 'and signing up again starts a fresh, empty account');
ok(seen.token.length === 0 && seen.revoke.length === 0, 'without a developer key, Bench never calls Apple’s token service');
ok(seen.keys === 1, 'Apple’s public keys were fetched once and remembered');
r = await apple_(b, { intent: 'login', ...fromApple({ sub: '001.owner', email: 'owner@example.com' }, { header: { kid: 'NOT-A-KEY' } }) });
r = await apple_(b, { intent: 'login', ...fromApple({ sub: '001.owner', email: 'owner@example.com' }, { header: { kid: 'NOR-THIS' } }) });
ok(r.status === 400 && seen.keys === 1, 'tokens naming keys Apple doesn’t have are refused without asking Apple again each time');

console.log('When Apple can’t be reached');
{
  // A second copy of the module, so it has no remembered keys and must ask Apple.
  const cold = await import('../server/apple.js?cold');
  const outside = globalThis.fetch;
  globalThis.fetch = async () => { throw new TypeError('network down'); };
  const made = fromApple(ownerIs);
  const e = await cold.verifyApple({ env: ENV }, made.identity_token, made.nonce).then(() => null, (x) => x);
  globalThis.fetch = outside;
  ok(e?.status === 400 && /reach Apple/.test(e.message), 'the person is asked to try again (not shown a server error)');
}

console.log('With the developer key set: Apple is told when an account is deleted');
{
  const k = bench({ ...ENV, ...KEY });
  r = await apple_(k, { intent: 'setup', workspace_name: 'Home', name: 'Olive', code: 'auth-code-1', ...fromApple({ sub: '001.owner', email: 'owner@example.com' }) });
  await k.settle();
  ok(r.status === 200 && seen.token.length === 1, 'signing in trades Apple’s one-time code for a token to keep');
  const sent = seen.token[0];
  ok(sent.get('code') === 'auth-code-1' && sent.get('grant_type') === 'authorization_code' && sent.get('client_id') === APP, 'with the code and the app id');
  const [h, p, sig] = sent.get('client_secret').split('.');
  const head = JSON.parse(Buffer.from(h, 'base64url')); const claims = JSON.parse(Buffer.from(p, 'base64url'));
  ok(head.alg === 'ES256' && head.kid === 'KEYID12345' && claims.iss === 'TEAMID1234' && claims.sub === APP && claims.aud === 'https://appleid.apple.com' && claims.exp > claims.iat,
    'and a client secret naming the key, the team and the app');
  ok(createVerify('SHA256').update(`${h}.${p}`).verify({ key: createPublicKey(dev.privateKey), dsaEncoding: 'ieee-p1363' }, Buffer.from(sig, 'base64url')), 'signed with the developer key');

  tokenAnswer = () => new Response('{"error":"invalid_grant"}', { status: 400 });
  const logged = [];
  const realError = console.error;
  console.error = (...a) => logged.push(a.join(' '));
  r = await apple_(k, { intent: 'signup', workspace_name: 'Two', name: 'Bo', code: 'bad-code', ...fromApple({ sub: '001.bo', email: 'bo@example.com' }) });
  await k.settle();
  console.error = realError;
  ok(r.status === 200, 'if Apple refuses the code, the sign-in still works');
  ok(logged.length === 1 && /token exchange failed/.test(logged[0]), 'and the refusal is logged for whoever runs the server');
  const bo = r.cookie;

  r = await apple_(k, { intent: 'login', ...fromApple({ sub: '001.owner', email: 'owner@example.com' }) });
  const cookie = r.cookie;
  r = await k.call('DELETE', '/api/account', { confirm_email: 'owner@example.com' }, cookie);
  await k.settle();
  ok(r.status === 200 && seen.revoke.length === 1, 'deleting the account revokes its Sign in with Apple');
  ok(seen.revoke[0]?.get('token') === 'refresh-1' && seen.revoke[0]?.get('token_type_hint') === 'refresh_token' && seen.revoke[0]?.get('client_id') === APP, 'with the token kept from sign-in');
  r = await k.call('DELETE', '/api/account', { confirm_email: 'bo@example.com' }, bo);
  await k.settle();
  ok(r.status === 200 && seen.revoke.length === 1, 'an account with no kept token deletes without calling Apple');
}

console.log('The app’s side: from Apple’s sheet to a session');
{
  const k = bench(ENV);
  // A stand-in for the native app: it plays Apple's sheet, signing a token for the
  // nonce it is handed, exactly as the Swift plugin passes Apple's answer back.
  let sheet = { who: { sub: '001.owner', email: 'owner@example.com' }, name: 'Olive Owner', cancel: false, apple: true };
  const asked = [];
  const t = () => Math.floor(Date.now() / 1000);
  globalThis.window = {
    Capacitor: {
      isNativePlatform: () => true, getPlatform: () => 'ios', addListener() {},
      nativePromise: async (plugin, method, options) => {
        asked.push({ plugin, method, options });
        if (plugin === 'BenchApp' && method === 'info') return { sandbox: false, version: '1.0', ...(sheet.apple ? { apple: true } : {}) };
        if (plugin === 'BenchApp' && method === 'appleSignIn') {
          if (sheet.cancel) throw new Error('cancelled');
          const body = { iss: 'https://appleid.apple.com', aud: APP, iat: t(), exp: t() + 600, sub: sheet.who.sub, email: sheet.who.email, email_verified: 'true', nonce: options.nonce };
          const unsigned = `${b64u(JSON.stringify({ alg: 'RS256', kid: 'K1' }))}.${b64u(JSON.stringify(body))}`;
          return { identityToken: `${unsigned}.${createSign('RSA-SHA256').update(unsigned).sign(apple.privateKey).toString('base64url')}`, code: 'one-time', name: sheet.name };
        }
        throw new Error(`no such native call: ${plugin}.${method}`);
      },
    },
  };
  globalThis.localStorage = { getItem: () => null, setItem() {}, removeItem() {} };
  const kept = new Map();
  globalThis.sessionStorage = { getItem: (k) => (kept.has(k) ? kept.get(k) : null), setItem: (k, v) => kept.set(k, String(v)), removeItem: (k) => kept.delete(k) };
  globalThis.location = { origin: 'http://localhost:8788', hash: '' };
  globalThis.document = { documentElement: { classList: { add() {} } } };
  // The web view's requests go to this Bench; its cookie jar is one variable.
  let jar = '';
  const outside = globalThis.fetch;
  globalThis.fetch = async (url, init = {}) => {
    if (!String(url).startsWith('/api/')) return outside(url, init);
    const res = await k.call(init.method || 'GET', String(url), init.body ? JSON.parse(init.body) : undefined, jar, { 'x-bench': init.headers?.['x-bench'] || '' });
    if (res.cookie) jar = res.cookie;
    return new Response(JSON.stringify(res.body), { status: res.status, headers: { 'content-type': 'application/json' } });
  };
  const { appAppleSignIn, appHasApple, isApp } = await import('../public/js/native.js');
  ok(isApp === true, 'the page knows it is inside the app');
  ok((await appHasApple()) === true, 'a build with Apple’s sheet says so');
  sheet.apple = false;
  ok((await appHasApple()) === false, 'an older build (no sheet) says so, and gets no Apple button');
  sheet.apple = true;

  let next = await appAppleSignIn({ intent: 'setup', workspace_name: 'Home', site_url: '' });
  const call = asked.findLast((a) => a.method === 'appleSignIn');
  ok(/^[0-9a-f]{64}$/.test(call.options.nonce), 'the app gives Apple the hash of a nonce, not the nonce itself');
  s = (await k.call('GET', '/api/session', null, jar)).body;
  ok(next === '/#/me' && s.user?.email === 'owner@example.com' && s.user?.name === 'Olive Owner', 'setting up through the sheet leaves the web view signed in, with the name from Apple');

  jar = '';
  sheet = { ...sheet, name: '' };
  next = await appAppleSignIn({ intent: 'login' });
  s = (await k.call('GET', '/api/session', null, jar)).body;
  ok(next === '/#/me' && s.user?.name === 'Olive Owner', 'signing in again through the sheet works');

  jar = '';
  sheet = { ...sheet, cancel: true };
  next = await appAppleSignIn({ intent: 'login' });
  ok(next === null && jar === '', 'closing the sheet is not an error and signs nobody in');

  sheet = { who: { sub: '001.nobody', email: 'nobody@example.com' }, name: 'N', cancel: false, apple: true };
  let message = '';
  try { await appAppleSignIn({ intent: 'login' }); } catch (e) { message = e.message; }
  ok(/no Bench account/.test(message) && jar === '', 'Bench’s own refusal reaches the page as a message');

  // Apple hands over the name only the first time an Apple ID is used with Bench.
  // If that first try was "Sign in" (no account yet), the name must still be there
  // for the sign-up that follows.
  sheet = { who: { sub: '001.nia', email: 'k3j9@privaterelay.appleid.com' }, name: 'Nia New', cancel: false, apple: true };
  let refusal = null;
  try { await appAppleSignIn({ intent: 'login' }); } catch (e) { refusal = e; }
  ok(refusal?.data?.code === 'no_account', 'a new person who taps Sign in with Apple gets the no-account answer');
  sheet = { ...sheet, name: '' };
  next = await appAppleSignIn({ intent: 'signup', workspace_name: 'Nia’s' });
  s = (await k.call('GET', '/api/session', null, jar)).body;
  ok(/welcome=1/.test(next) && s.user?.name === 'Nia New', 'and when they then sign up, the name from that first try is used');
  ok(kept.size === 0, 'the name is not kept once the account exists');
}

finish();
