// App-wide state (who you are, members, saved views…) and the hash router.

import { useEffect, useReducer, useState } from 'preact';
import { get } from './api.js';

let state = {
  session: null, // { user, members, settings, capture_enabled }
  needsSetup: false,
  views: [],
  milestones: [],
  specs: [],
  pulse: { unread: 0, latest: 0, inbox: 0 },
  templates: null, // loaded when the New ticket form first needs them
  tick: 0, // bumps when someone else changed something; pages reload on it
};
const subs = new Set();

export const getState = () => state;
export function setState(patch) {
  state = { ...state, ...(typeof patch === 'function' ? patch(state) : patch) };
  subs.forEach((f) => f());
}
export function useStore() {
  const [, force] = useReducer((x) => x + 1, 0);
  useEffect(() => {
    subs.add(force);
    return () => subs.delete(force);
  }, []);
  return state;
}

export const me = () => state.session?.user;
export const members = () => state.session?.members || [];
export const activeMembers = () => members().filter((m) => !m.disabled);
// People only: leaves out Claude (an agent member you can assign tickets to,
// but who can't be @mentioned or sign off specs).
export const people = () => activeMembers().filter((m) => m.kind !== 'agent');
export const member = (id) => members().find((m) => m.id === id);
export const firstName = (id) => (member(id)?.name || 'Someone').split(/\s+/)[0];
export const settings = () => state.session?.settings || {};
export const workspace = () => state.session?.workspace;

export async function loadSession() {
  const s = await get('/session');
  if (s.user) {
    if (s.workspace) setPref('ws', s.workspace.id);
    setState({ session: s, needsSetup: false });
  } else setState({ session: null, needsSetup: !!s.needs_setup, auth: s.auth || { password: true } });
  return s;
}

// Move the whole app to another workspace. `stay` keeps the current page
// (used when you open a link to something that lives in another workspace).
export async function switchWorkspace(id, { stay = false } = {}) {
  if (workspace()?.id === id) return;
  setPref('ws', id);
  lastLatest = 0;
  setState({ views: [], milestones: [], specs: [], templates: null });
  await loadSession();
  await refreshLists().catch(() => {});
  setState((s) => ({ tick: s.tick + 1 }));
  pollPulse();
  if (!stay) go(ticketsUrl('status:open'));
}

// A workspace was deleted: forget everything that pointed at it and open the
// next one (`session` is what the server sent back, already for that workspace).
export async function afterWorkspaceDeleted(session, deletedId) {
  setPref('ws', session.workspace.id);
  setPref('welcomeHidden', (pref('welcomeHidden') || []).filter((w) => w !== deletedId));
  try {
    for (const k of Object.keys(localStorage)) if (k.startsWith(`bench:draft:${deletedId}:`)) localStorage.removeItem(k);
    sessionStorage.removeItem('bench:lastList');
  } catch { /* storage unavailable */ }
  // Cached copies of its pages (the service worker keys them by workspace) must not outlive it.
  try {
    for (const name of await caches.keys()) {
      const cache = await caches.open(name);
      for (const req of await cache.keys()) {
        const q = new URL(req.url).searchParams;
        if (q.get('__ws') === String(deletedId) || q.get('ws') === String(deletedId)) await cache.delete(req);
      }
    }
  } catch { /* no cache API */ }
  lastLatest = 0;
  setState({ session, needsSetup: false, views: [], milestones: [], specs: [], templates: null, pulse: { unread: 0, latest: 0, inbox: 0 } });
  await refreshLists().catch(() => {});
  setState((s) => ({ tick: s.tick + 1 }));
  pollPulse();
  go(ticketsUrl('status:open'));
}

export async function refreshLists() {
  const [v, m, s] = await Promise.all([get('/views'), get('/milestones'), get('/specs')]);
  setState({ views: v.views, milestones: m.milestones, specs: s.specs });
}

export const refreshViews = async () => setState({ views: (await get('/views')).views });
export const refreshMilestones = async () => setState({ milestones: (await get('/milestones')).milestones });
export const refreshSpecs = async () => setState({ specs: (await get('/specs')).specs });
export const refreshTemplates = async () => setState({ templates: (await get('/templates')).templates });

// Link to a ticket in any workspace you're in.
export const ticketHref = (number, wsId) => `#/t/${number}${wsId && wsId !== workspace()?.id ? `?ws=${wsId}` : ''}`;
export const workspaceName = (id) => (state.session?.workspaces || []).find((w) => w.id === id)?.name || '';

// Polls lightly so your partner's changes show up without reloading.
let lastLatest = 0; // marker from the last poll; 0 until the first one
export async function pollPulse() {
  if (!state.session) return;
  try {
    const p = await get('/pulse');
    try { navigator.setAppBadge?.(p.inbox || 0); } catch { /* not supported */ }
    // `latest` is the newest activity entry; `rev` also moves for changes that leave none (comment edits, files).
    const mark = `${p.latest}:${p.rev || ''}`;
    const changed = lastLatest && mark !== lastLatest && p.workspace_id === workspace()?.id;
    lastLatest = p.workspace_id === workspace()?.id ? mark : 0;
    setState({ pulse: p });
    if (changed) {
      loadSession().catch(() => {});
      refreshLists().catch(() => {});
      setState((s) => ({ tick: s.tick + 1 }));
    }
  } catch { /* offline: try again later */ }
}

// ---------- router ----------

function parse() {
  const h = location.hash.slice(1) || '/tickets';
  const i = h.indexOf('?');
  let path = i < 0 ? h : h.slice(0, i);
  try { path = decodeURIComponent(path); } catch { /* keep as is */ }
  return { path, parts: path.split('/').filter(Boolean), query: new URLSearchParams(i < 0 ? '' : h.slice(i + 1)) };
}

export function useRoute() {
  const [r, setR] = useState(parse);
  useEffect(() => {
    const f = () => setR(parse());
    addEventListener('hashchange', f);
    return () => removeEventListener('hashchange', f);
  }, []);
  return r;
}

export function go(path, { replace = false } = {}) {
  const url = '#' + path;
  if (replace) {
    history.replaceState(history.state, '', url);
    dispatchEvent(new HashChangeEvent('hashchange'));
  } else location.hash = path;
}

export function ticketsUrl(q, extra = {}) {
  const p = new URLSearchParams({ q, ...extra });
  return `/tickets?${p.toString()}`;
}

// ---------- local preferences ----------
export function pref(key, fallback) {
  try {
    const v = localStorage.getItem('bench:' + key);
    return v === null ? fallback : JSON.parse(v);
  } catch {
    return fallback;
  }
}
export function setPref(key, value) {
  try {
    if (value === undefined || value === null) localStorage.removeItem('bench:' + key);
    else localStorage.setItem('bench:' + key, JSON.stringify(value));
  } catch { /* private mode */ }
}
