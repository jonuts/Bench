// Which screen a signed-out visitor gets. On the web the bare address shows the
// landing page; inside the iOS app it must be sign-in, never the marketing page.
// Runs in plain Node:
//   node scripts/first-screen-test.mjs

import { afterAppleRefusal, signedOutScreen } from '../public/js/first-screen.js';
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

finish();
