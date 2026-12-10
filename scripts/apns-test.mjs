// iOS app push: the APNs provider token is a valid ES256 JWT made from a .p8-style key,
// it is reused rather than remade, the payload carries the in-app path, and the app can
// register and remove a device token. Unit checks run with no server; the API checks need one:
//   npx wrangler pages dev --port 8804 --binding LOG_LOGIN_CODES=1 ; BASE=http://localhost:8804 node scripts/apns-test.mjs
import { apnsJwt, apnsPayload, apnsConfigured } from '../server/notify.js';
let fails = 0;
const ok = (c, m) => { console.log((c ? 'ok   ' : 'FAIL ') + m); if (!c) fails++; };

// A fake D1 that only knows the settings table.
const settings = new Map();
const db = {
  prepare: (sql) => ({
    bind: (...a) => ({
      first: async () => (/SELECT value FROM settings/.test(sql) && settings.has('apns_jwt') ? { value: settings.get('apns_jwt') } : null),
      run: async () => { if (/INSERT OR REPLACE INTO settings/.test(sql)) settings.set('apns_jwt', a[0]); return {}; },
      all: async () => ({ results: [] }),
    }),
  }),
};

const pair = await crypto.subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify']);
const der = new Uint8Array(await crypto.subtle.exportKey('pkcs8', pair.privateKey));
const pem = `-----BEGIN PRIVATE KEY-----\n${btoa(String.fromCharCode(...der)).match(/.{1,64}/g).join('\n')}\n-----END PRIVATE KEY-----`;
const env = { APNS_KEY_ID: 'ABC123DEFG', APNS_TEAM_ID: 'TEAM123456', APNS_PRIVATE_KEY: pem, APNS_TOPIC: 'com.honeytech.bench' };
ok(apnsConfigured(env) && !apnsConfigured({ ...env, APNS_TOPIC: '' }), 'APNs counts as set up only with all four settings');

const t0 = 1_800_000_000;
const jwt = await apnsJwt(db, env, t0);
const [h, p, s] = jwt.split('.');
const dec = (x) => JSON.parse(Buffer.from(x, 'base64url').toString());
ok(dec(h).alg === 'ES256' && dec(h).kid === 'ABC123DEFG', 'header names ES256 and the key id');
ok(dec(p).iss === 'TEAM123456' && dec(p).iat === t0, 'claims name the team and issue time');
const valid = await crypto.subtle.verify({ name: 'ECDSA', hash: 'SHA-256' }, pair.publicKey, Buffer.from(s, 'base64url'), new TextEncoder().encode(`${h}.${p}`));
ok(valid, 'signature verifies with the public key');
ok((await apnsJwt(db, env, t0 + 25 * 60)) === jwt, 'token is reused within 40 minutes');
ok((await apnsJwt(db, env, t0 + 41 * 60)) !== jwt, 'token is replaced after 40 minutes');
const oneLine = await apnsJwt(new Map() && { prepare: () => ({ bind: () => ({ first: async () => null, run: async () => ({}) }) }) },
  { ...env, APNS_PRIVATE_KEY: pem.replace(/\n/g, '\\n') }, t0);
ok(oneLine.split('.').length === 3, 'a key pasted with literal \\n still works');

const pl = apnsPayload({ title: 'Dana mentioned you on #12 Header', body: 'Can you look?', url: 'https://benchpm.win/#/t/12?ws=4' }, 3);
ok(pl.path === '/#/t/12?ws=4' && pl.aps.badge === 3 && pl.aps.alert.title.startsWith('Dana'), 'payload carries title, badge and the in-app path');
ok(apnsPayload({}, 0).path === '/#/inbox', 'payload falls back to the inbox');

const B = process.env.BASE;
if (B) {
  let cookie = '', ws = null;
  async function api(method, path, body) {
    const hd = { 'x-bench': '1', cookie, ...(ws ? { 'x-bench-workspace': String(ws) } : {}) };
    if (body !== undefined) hd['content-type'] = 'application/json';
    const r = await fetch(B + '/api' + path, { method, headers: hd, body: body === undefined ? undefined : JSON.stringify(body) });
    const sc = r.headers.get('set-cookie'); if (sc) cookie = sc.split(';')[0];
    const t = await r.text(); let j = null; try { j = JSON.parse(t); } catch {}
    return { status: r.status, j };
  }
  const email = `apns${Date.now()}@example.com`;
  const code = (await api('POST', '/signup/code', { email })).j;
  ws = (await api('POST', '/signup', { name: 'Apns', email, code: code.dev_code, workspace_name: 'Apns ws' })).j.workspace.id;
  const tok = 'ab'.repeat(32);
  ok((await api('POST', '/push/apns', { token: 'nope' })).status === 400, 'a malformed device token is refused');
  const reg = await api('POST', '/push/apns', { token: tok.toUpperCase(), sandbox: true });
  ok(reg.status === 200 && reg.j.delivering === false, 'device token registers (delivery off without APNs settings)');
  ok((await api('GET', '/notify')).j.push_devices === 1, 'the device counts in notification settings');
  ok((await api('POST', '/push/test')).status === 200, 'a test push with an iOS device and no APNs settings is fine');
  await api('DELETE', '/push/apns', { token: tok });
  ok((await api('GET', '/notify')).j.push_devices === 0, 'device token can be removed');
} else console.log('(set BASE to also run the API checks)');

console.log(fails ? `${fails} failed` : 'all passed');
process.exit(fails ? 1 : 0);
