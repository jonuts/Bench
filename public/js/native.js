// Bench inside the iOS app: a Capacitor shell that loads this same site.
// In a browser `isApp` is false and nothing here runs. The shell injects
// window.Capacitor; we talk to its plugins directly (no @capacitor/core).
//   PushNotifications: the official plugin (APNs device token, taps).
//   BenchApp: our own small plugin in ios-app (system sign-in sheet, Sign in with Apple, build info).

import { api, post } from './api.js';

const cap = window.Capacitor;
export const isApp = Boolean(cap?.isNativePlatform?.() && cap.getPlatform?.() === 'ios');

const call = (plugin, method, options = {}) => cap.nativePromise(plugin, method, options);
const TOKEN_KEY = 'bench:apns';
let listening = false;

function listen() {
  if (listening) return;
  listening = true;
  cap.addListener('PushNotifications', 'registration', async (t) => {
    const token = t?.value;
    if (!token) return;
    try {
      const { sandbox } = await call('BenchApp', 'info').catch(() => ({ sandbox: false }));
      await post('/push/apns', { token, sandbox });
      localStorage.setItem(TOKEN_KEY, token);
    } catch { /* signed out or offline: tried again next launch */ }
  });
  cap.addListener('PushNotifications', 'registrationError', (e) => console.warn('push registration failed', e?.error));
  // Tapping a notification opens the ticket it is about.
  cap.addListener('PushNotifications', 'pushNotificationActionPerformed', (a) => {
    const path = a?.notification?.data?.path;
    if (typeof path === 'string' && path.startsWith('/#/')) location.hash = path.slice(2);
  });
}

// 'on', 'off' (not asked yet, or turned off here) or 'denied' (blocked in iOS Settings).
export async function appPushState() {
  const { receive } = await call('PushNotifications', 'checkPermissions');
  if (receive === 'denied') return 'denied';
  return receive === 'granted' && localStorage.getItem(TOKEN_KEY) ? 'on' : 'off';
}

export async function enableAppPush() {
  listen();
  const { receive } = await call('PushNotifications', 'requestPermissions');
  if (receive !== 'granted') throw new Error('Notifications are off for Bench. Turn them on in iOS Settings → Notifications → Bench.');
  await call('PushNotifications', 'register');
}

// Stop pushes to this phone (also done on sign-out, so the next person doesn't get yours).
export async function disableAppPush() {
  const token = localStorage.getItem(TOKEN_KEY);
  localStorage.removeItem(TOKEN_KEY);
  if (token) await api('/push/apns', { method: 'DELETE', body: { token } }).catch(() => {});
  await call('PushNotifications', 'unregister').catch(() => {});
}

// On each launch once signed in: device tokens can change, so register again
// if notifications were turned on here before. Never asks for permission.
export async function syncAppPush() {
  if (!isApp) return;
  listen();
  try {
    const { receive } = await call('PushNotifications', 'checkPermissions');
    if (receive === 'granted' && localStorage.getItem(TOKEN_KEY)) await call('PushNotifications', 'register');
  } catch { /* plugin missing in an old build */ }
}

// Google refuses sign-in inside app web views, so the app opens it in the
// system sign-in sheet. The server hands back a one-time code on a
// benchpm:// link, which only counts together with the secret made here.
export async function appGoogleSignIn(params) {
  const verifier = randomString(48);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier)));
  const challenge = btoa(String.fromCharCode(...digest)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
  const q = new URLSearchParams({ ...params, app: challenge });
  let result;
  try {
    result = await call('BenchApp', 'signIn', { url: `${location.origin}/api/auth/google?${q}`, callbackScheme: 'benchpm' });
  } catch (e) {
    if (/cancel/i.test(e?.message || '')) return null;
    throw e;
  }
  const back = new URL(result.url);
  const error = back.searchParams.get('error');
  if (error) throw new Error(error);
  const r = await post('/auth/app', { code: back.searchParams.get('code'), verifier });
  return r.next || '/#/me';
}

// Sign in with Apple: the app shows Apple's own sheet and hands back the identity
// token, which Bench's server checks. Apple gets the hash of a nonce made here and
// the server gets the nonce itself, so a token can't be reused for another attempt.
// Returns where to go next, or null if the sheet was closed.
export async function appAppleSignIn(params) {
  const nonce = randomString(32);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(nonce)));
  const hashed = Array.from(digest, (b) => b.toString(16).padStart(2, '0')).join('');
  let got;
  try {
    got = await call('BenchApp', 'appleSignIn', { nonce: hashed });
  } catch (e) {
    if (/cancel/i.test(e?.message || '')) return null;
    throw e;
  }
  // Apple gives the name only the first time an Apple ID is used with Bench. Keep it
  // until an account exists, in case that first try was "Sign in" and sign-up follows.
  if (got.name) stash.set(got.name);
  const r = await post('/auth/apple', { ...params, identity_token: got.identityToken, code: got.code, name: got.name || stash.get(), nonce });
  stash.clear();
  return r.next || '/#/me';
}
const NAME_KEY = 'bench:apple-name';
const stash = {
  get() { try { return sessionStorage.getItem(NAME_KEY) || ''; } catch { return ''; } },
  set(v) { try { sessionStorage.setItem(NAME_KEY, v); } catch { /* storage off */ } },
  clear() { try { sessionStorage.removeItem(NAME_KEY); } catch { /* storage off */ } },
};

// Builds of the app from before Sign in with Apple have no sheet to show.
export const appHasApple = async () => Boolean((await call('BenchApp', 'info').catch(() => ({}))).apple);

function randomString(n) {
  const a = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(a, (b) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[b % 62]).join('');
}

if (isApp) document.documentElement.classList.add('in-app');
