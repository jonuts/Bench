// Bench service worker: makes Bench installable, keeps the last-seen pages
// readable offline, and shows push notifications.
//
// Everything is network-first, so a deploy shows up on the next load; the
// cache is only used when the network isn't there. Bump VERSION when the list
// of app files below changes.

const VERSION = 'bench-v20';
const SHELL = [
  '/', '/index.html', '/app.css', '/favicon.svg', '/manifest.webmanifest',
  '/vendor/preact.js', '/vendor/marked.js', '/vendor/purify.js',
  '/js/theme.js', '/js/main.js', '/js/first-screen.js', '/js/errors.js', '/js/gesture.js', '/js/native.js', '/js/suggest.js', '/js/api.js', '/js/store.js', '/js/ui.js', '/js/format.js', '/js/icons.js', '/js/markdown.js', '/js/markup.js', '/js/triage-dial.js',
  '/js/views/activity.js', '/js/views/auth.js', '/js/views/calendar.js', '/js/views/connect.js', '/js/views/demos.js', '/js/views/feedback.js', '/js/views/inbox.js', '/js/views/landing.js',
  '/js/views/milestones.js', '/js/views/mywork.js', '/js/views/palette.js', '/js/views/screens.js', '/js/views/settings.js',
  '/js/views/specs.js', '/js/views/ticket.js', '/js/views/tickets.js', '/js/views/triage.js',
  '/icons/icon-192.png', '/icons/badge-96.png',
];

self.addEventListener('install', (e) => {
  e.waitUntil(caches.open(VERSION).then((c) => c.addAll(SHELL)).catch(() => {}).then(() => self.skipWaiting()));
});

self.addEventListener('activate', (e) => {
  e.waitUntil((async () => {
    for (const k of await caches.keys()) if (k !== VERSION) await caches.delete(k);
    await self.clients.claim();
  })());
});

// API answers depend on which workspace is open, so that's part of the key.
function cacheKey(req) {
  const url = new URL(req.url);
  const ws = req.headers.get('x-bench-workspace');
  if (ws) url.searchParams.set('__ws', ws);
  return url.toString();
}

const NEVER = /^\/api\/(files\/\d+\/(raw|download)|demos\/\d+\/view|export|session|pulse|inbox|hooks|widget\/)/;

self.addEventListener('fetch', (e) => {
  const req = e.request;
  if (req.method !== 'GET') return;
  const url = new URL(req.url);
  if (url.origin !== location.origin) return;
  if (NEVER.test(url.pathname)) {
    // Still answer the session check offline, so the app can open.
    if (url.pathname === '/api/session') e.respondWith(networkFirst(req, true));
    return;
  }
  e.respondWith(networkFirst(req, url.pathname.startsWith('/api/')));
});

async function networkFirst(req, isApi) {
  const key = isApi ? cacheKey(req) : req;
  const cache = await caches.open(VERSION);
  try {
    // App files: always ask the server (a 304 if unchanged), never a copy the browser kept.
    const res = await (isApi || req.mode === 'navigate' ? fetch(req) : fetch(req.url, { cache: 'no-cache', credentials: 'same-origin' }));
    if (res.ok && (res.type === 'basic' || res.type === 'default')) cache.put(key, res.clone()).catch(() => {});
    return res;
  } catch (err) {
    const hit = await cache.match(key, { ignoreSearch: !isApi && new URL(req.url).pathname === '/' });
    if (hit) return hit;
    if (isApi) {
      return new Response(JSON.stringify({ error: 'You’re offline, and this hasn’t been opened on this device before.' }),
        { status: 503, headers: { 'content-type': 'application/json' } });
    }
    if (req.mode === 'navigate') return (await cache.match('/index.html')) || Response.error();
    throw err;
  }
}

// ---------- push ----------
// Pushes arrive empty; ask the server what's new and show the latest item.

const WORDS = {
  mention: 'mentioned you on', assigned: 'assigned you', comment: 'commented on', status: 'closed', feedback: 'sent feedback:',
};

self.addEventListener('push', (e) => {
  e.waitUntil((async () => {
    let title = 'Bench';
    let body = 'Something new in your inbox';
    let url = '/#/inbox';
    let tag = 'bench';
    let count = 0;
    try {
      const res = await fetch('/api/inbox?unread=1&limit=1', { credentials: 'same-origin' });
      if (res.ok) {
        const data = await res.json();
        count = data.unread;
        const n = data.items[0];
        if (n) {
          const who = n.actor_name ? n.actor_name.split(/\s+/)[0] : n.kind === 'test' ? 'Bench' : n.kind === 'feedback' ? 'A visitor' : 'GitHub';
          const ref = n.number ? `#${n.number} ${n.title}` : n.title;
          title = n.kind === 'test' ? n.title : `${who} ${WORDS[n.kind] || 'updated'} ${ref}`;
          body = n.excerpt || (count > 1 ? `${count} unread in your inbox` : '');
          if (n.target_type === 'ticket' && n.number) url = `/#/t/${n.number}?ws=${n.workspace_id}`;
          else if (n.target_type === 'spec' && n.target_number) url = `/#/specs/${n.target_number}?ws=${n.workspace_id}`;
          else if (n.target_type === 'demo' && n.target_number) url = `/#/demos/${n.target_number}?ws=${n.workspace_id}`;
          tag = 'bench-' + (n.target_type || 'x') + '-' + (n.target_id || n.id);
        }
      }
    } catch { /* show the generic one */ }
    try { if (self.navigator.setAppBadge) await self.navigator.setAppBadge(count); } catch { /* not supported */ }
    await self.registration.showNotification(title, {
      body, tag, renotify: true, data: { url }, icon: '/icons/icon-192.png', badge: '/icons/badge-96.png',
    });
  })());
});

self.addEventListener('notificationclick', (e) => {
  e.notification.close();
  const url = e.notification.data?.url || '/#/inbox';
  e.waitUntil((async () => {
    const wins = await self.clients.matchAll({ type: 'window', includeUncontrolled: true });
    const win = wins.find((w) => new URL(w.url).origin === location.origin);
    if (win) {
      await win.focus();
      win.postMessage({ type: 'open', url });
      return;
    }
    await self.clients.openWindow(url);
  })());
});
