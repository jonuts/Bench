// Which screen a signed-out visitor gets. On the web the bare address shows the
// landing page; inside the iOS app it must be sign-in, never the marketing page.
// Runs in plain Node:
//   node scripts/first-screen-test.mjs

import { readFileSync, readdirSync } from 'node:fs';
import { afterAppleRefusal, signedOutScreen, signedOutState } from '../public/js/first-screen.js';
import { finish, ok } from './lib/in-process.mjs';

const at = (hash, first, more = {}) => signedOutScreen({ isApp: false, needsSetup: false, hash, first, ...more });

console.log('On the web');
// With no hash the router's default route is the ticket list, so `first` is 'tickets' there.
for (const hash of ['', '#', '#/']) ok(at(hash, 'tickets') === 'landing', `the bare address (${JSON.stringify(hash)}) shows the landing page`);
ok(at('#/welcome', 'welcome') === 'landing', '#/welcome shows the landing page');
ok(at('#/login', 'login') === 'login', '#/login shows sign-in');
ok(at('#/signup', 'signup') === 'signup', '#/signup shows sign-up');
ok(at('#/t/12', 't') === 'login', 'a deep link shows sign-in');
ok(at('', 'tickets', { needsSetup: true }) === 'setup', 'a brand-new Bench shows setup');

console.log('In the iOS app');
const app = (hash, first, more = {}) => at(hash, first, { isApp: true, ...more });
for (const hash of ['', '#', '#/']) ok(app(hash, 'tickets') === 'login', `the bare address (${JSON.stringify(hash)}) opens on sign-in`);
ok(app('#/welcome', 'welcome') === 'login', '#/welcome shows sign-in too: the app never shows the marketing page');
ok(app('#/signup', 'signup') === 'signup', '#/signup still shows sign-up');
ok(app('#/t/12', 't') === 'login', 'a deep link shows sign-in');
ok(app('', 'tickets', { needsSetup: true }) === 'setup', 'a brand-new Bench shows setup');

console.log('Sign in with Apple by someone with no Bench account yet');
ok(afterAppleRefusal({ code: 'no_account', intent: 'login', signup: true }) === '/signup', 'they are taken to sign-up, not left at an error');
ok(afterAppleRefusal({ code: 'no_account', intent: 'login', signup: false }) === null, 'unless sign-ups are closed (then the message stands)');
ok(afterAppleRefusal({ code: undefined, intent: 'login', signup: true }) === null, 'any other refusal stays on the page');
ok(afterAppleRefusal({ code: 'no_account', intent: 'invite', signup: true }) === null, 'and only from the sign-in page');

console.log('Signing out without reloading the page');
// The server sends its sign-in methods with the session. The sign-in page reads them
// from the store's `auth`, and shows the old email and password form when it finds none.
const codes = { email: true, google: true, apple: true, password: false, signup: true };
const out = signedOutState({ session: { user: { id: 1 }, auth: codes }, views: [] });
ok(out.session === null, 'the session is cleared');
ok(out.auth === codes, 'the sign-in methods the server sent with the session are kept');
ok(signedOutState({ session: null, auth: codes }).auth === codes, 'someone already signed out keeps the methods they had');
const newer = { ...codes, google: false };
ok(signedOutState({ session: { auth: newer }, auth: codes }).auth === newer, 'the session’s methods win over ones from an earlier sign-out');
ok(signedOutState({ session: null }).auth === undefined, 'nothing is made up when the server never sent any');
// Every place the front end signs someone out has to go through it.
const dir = new URL('../public/js/', import.meta.url);
const files = [...readdirSync(dir), ...readdirSync(new URL('views/', dir)).map((f) => 'views/' + f)].filter((f) => f.endsWith('.js'));
const bare = files.filter((f) => /setState\(\{\s*session:\s*null\s*\}\)/.test(readFileSync(new URL(f, dir), 'utf8')));
ok(bare.length === 0, 'no page clears the session on its own and drops the sign-in methods' + (bare.length ? ': ' + bare.join(', ') : ''));

finish();
