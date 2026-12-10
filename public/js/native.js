// Bench inside the iOS app: a Capacitor shell that loads this same site.
// In a browser `isApp` is false and nothing here runs. The shell injects
// window.Capacitor; we talk to its plugins directly (no @capacitor/core).
//   PushNotifications: the official plugin (APNs device token, taps).
//   BenchApp: our own small plugin in ios-app (system sign-in sheet, build info).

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

function randomString(n) {
  const a = crypto.getRandomValues(new Uint8Array(n));
  return Array.from(a, (b) => 'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'[b % 62]).join('');
}

if (isApp) document.documentElement.classList.add('in-app');
