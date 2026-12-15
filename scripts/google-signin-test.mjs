// What a Google sign-in does once Google has said who it is: sign in, sign up,
// set up the first account, or accept an invite. Google itself is stubbed.
// Runs in plain Node (no wrangler):
//   node scripts/google-signin-test.mjs

import { bench, finish, ok } from './lib/in-process.mjs';

const ENV = { GOOGLE_CLIENT_ID: 'id', GOOGLE_CLIENT_SECRET: 'secret' };
let google = { email: 'ana@example.com', email_verified: true, name: 'Ana Google' };
globalThis.fetch = async (url) => {
  url = String(url);
  if (url.startsWith('https://oauth2.googleapis.com/token')) return Response.json({ access_token: 'at' });
  if (url.startsWith('https://openidconnect.googleapis.com/')) return Response.json(google);
  throw new Error('unexpected fetch to ' + url);
};

// The round trip: off to Google with an intent, and back with its answer.
async function viaGoogle(b, query, who) {
  google = who;
  const start = await b.call('GET', '/api/auth/google?' + new URLSearchParams(query));
  if (start.status !== 302) return start;
  const state = new URL(start.headers.get('location')).searchParams.get('state');
  const raw = start.headers.getSetCookie()[0].split(';')[0];
  const back = await b.call('GET', `/api/auth/google/callback?state=${state}&code=c`, null, raw);
  return { ...back, location: back.headers.get('location') || '' };
}
const session = async (b, r) => (await b.call('GET', '/api/session', null, r.cookie)).body;

const b = bench(ENV);
console.log('Setting up the first account');
let r = await viaGoogle(b, { intent: 'setup', workspace_name: 'Home', site_url: '' }, { email: 'Owner@Example.com', email_verified: true, name: 'Olive Owner' });
ok(r.status === 302 && r.location === '/#/me', 'setup lands in the app');
let s = await session(b, r);
ok(s.user?.email === 'owner@example.com' && s.user?.name === 'Olive Owner' && s.workspace?.name === 'Home' && s.user?.role === 'owner', 'as the owner of the new workspace');
const owner = r.cookie;

console.log('Signing in');
r = await viaGoogle(b, { intent: 'login' }, { email: 'owner@example.com', email_verified: true, name: 'Someone Else' });
s = await session(b, r);
ok(r.location === '/#/me' && s.user?.name === 'Olive Owner', 'an existing account signs in and keeps its name');
r = await viaGoogle(b, { intent: 'login' }, { email: 'stranger@example.com', email_verified: true, name: 'S' });
ok(/^\/#\/login\?error=/.test(r.location) && /no Bench account/.test(decodeURIComponent(r.location)) && !/bench_sid/.test(r.cookie), 'an unknown email is sent back to sign in, with no session');
r = await viaGoogle(b, { intent: 'login' }, { email: 'owner@example.com', email_verified: false, name: 'O' });
ok(/error=/.test(r.location) && !/bench_sid/.test(r.cookie), 'an unverified Google email is refused');

console.log('Signing up');
r = await viaGoogle(b, { intent: 'signup', workspace_name: 'Studio', site_url: '' }, { email: 'ana@example.com', email_verified: true, name: '' });
s = await session(b, r);
ok(/^\/#\/me\?welcome=1&ws=\d+$/.test(r.location), 'sign-up lands on the welcome');
ok(s.user?.name === 'ana' && s.workspaces?.some((w) => w.name === 'Studio' && w.role === 'owner'), 'a nameless Google account is named after its email, and owns the new workspace');
r = await viaGoogle(b, { intent: 'signup', workspace_name: '', site_url: '' }, { email: 'bo@example.com', email_verified: true, name: 'Bo' });
ok(/^\/#\/signup\?error=/.test(r.location), 'sign-up without a workspace name goes back to the form');

console.log('Accepting an invite');
const inv = await b.call('POST', '/api/invites', {}, owner);
const token = (inv.body.url || inv.body.link || '').split('/').pop() || inv.body.token;
r = await viaGoogle(b, { intent: 'invite', token }, { email: 'cy@example.com', email_verified: true, name: 'Cy' });
s = await session(b, r);
ok(/^\/#\/me\?ws=\d+$/.test(r.location) && s.workspace?.name === 'Home' && s.user?.role === 'member', 'the invited person joins that workspace as a member');
r = await viaGoogle(b, { intent: 'invite', token }, { email: 'di@example.com', email_verified: true, name: 'Di' });
ok(new RegExp(`^/#/invite/${token}\\?error=`).test(r.location), 'a used invite goes back to the invite page with the reason');

console.log('From the iOS app');
const challenge = 'A'.repeat(43);
r = await viaGoogle(b, { intent: 'login', app: challenge }, { email: 'owner@example.com', email_verified: true, name: 'O' });
ok(/^benchpm:\/\/auth\?code=/.test(r.location) && !/bench_sid/.test(r.cookie), 'the app gets a one-time code, not a session in the browser sheet');
r = await viaGoogle(b, { intent: 'login', app: challenge }, { email: 'nobody@example.com', email_verified: true, name: 'N' });
ok(/^benchpm:\/\/auth\?error=/.test(r.location), 'and errors go back to the app too');

finish();
