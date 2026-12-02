// Tell the server when the app breaks in someone's browser, so we hear about it
// before they have to write in. Sends only the message, the stack and the name of the
// page (no hash details, no text typed by the person). At most a few per page load.

let sent = 0;
const seen = new Set();
// Noise that isn't ours: browser quirks, extensions, being offline.
const IGNORE = /ResizeObserver loop|^Script error\.?$|Can.t reach Bench|Failed to fetch|NetworkError|Load failed|chrome-extension:|moz-extension:/i;

export function reportError(message, stack) {
  message = String(message || '').slice(0, 500);
  if (!message || IGNORE.test(message) || IGNORE.test(String(stack || '')) || seen.has(message) || sent >= 5) return;
  seen.add(message);
  sent++;
  try {
    fetch('/api/errors', {
      method: 'POST', keepalive: true,
      headers: { 'content-type': 'application/json', 'x-bench': '1' },
      body: JSON.stringify({ message, stack: String(stack || '').slice(0, 4000), route: location.hash.slice(1).split('?')[0] }),
    }).catch(() => {});
  } catch { /* nothing more we can do */ }
}

addEventListener('error', (e) => reportError(e.message, e.error && e.error.stack));
addEventListener('unhandledrejection', (e) => {
  const r = e.reason;
  if (r && r.status === 0) return; // ApiError for "can't reach Bench": offline, not a bug
  if (r && typeof r.status === 'number' && r.status < 500) return; // expected API answers (not signed in, not found…)
  reportError(r && r.message ? r.message : 'Unhandled rejection: ' + String(r), r && r.stack);
});
