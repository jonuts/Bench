// Inbox: things that need *you* (mentions, assignments, replies on your
// tickets) across every workspace. Activity stays the full feed.

import { html, useEffect, useState } from 'preact';
import { get, post } from '../api.js';
import { dayLabel, forYou } from '../format.js';
import { go, setState, switchWorkspace, useStore, workspace } from '../store.js';
import { Avatar, Empty, ErrorNote, ForYouSwitch, Icon, Loading, Time, toast } from '../ui.js';

const KIND = {
  mention: { icon: 'at-sign', text: 'mentioned you on' },
  assigned: { icon: 'user', text: 'assigned you' },
  comment: { icon: 'message-square', text: 'commented on' },
  status: { icon: 'check', text: 'closed' },
  test: { icon: 'bell', text: '' },
  feedback: { icon: 'message-square', text: 'sent feedback:' },
};

function hrefFor(n) {
  if (n.target_type === 'ticket') return n.number ? `/t/${n.number}` : null;
  if (n.target_type === 'spec') return n.target_number ? `/specs/${n.target_number}` : null;
  if (n.target_type === 'demo') return n.target_number ? `/demos/${n.target_number}` : null;
  return null;
}

export function InboxPage() {
  const st = useStore();
  const [items, setItems] = useState(null);
  const [error, setError] = useState(null);
  const [filter, setFilter] = useState('all');
  const [more, setMore] = useState(false);

  const load = async (before) => {
    try {
      const r = await get('/inbox?limit=50' + (filter === 'unread' ? '&unread=1' : '') + (before ? `&before=${before}` : ''));
      setItems((xs) => (before ? [...xs, ...r.items] : r.items));
      setMore(r.items.length === 50);
      setState((s) => ({ pulse: { ...s.pulse, inbox: r.unread } }));
    } catch (e) { setError(e); }
  };
  useEffect(() => { load(); }, [filter, st.pulse.inbox_latest]);
  useEffect(() => { document.title = 'Inbox · Bench'; }, []);

  const open = async (n) => {
    if (!n.read_at) {
      post('/inbox/read', { ids: [n.id] }).catch(() => {});
      setItems((xs) => xs.map((x) => (x.id === n.id ? { ...x, read_at: new Date().toISOString() } : x)));
      setState((s) => ({ pulse: { ...s.pulse, inbox: Math.max(0, s.pulse.inbox - 1) } }));
    }
    const path = hrefFor(n);
    if (!path) return;
    if (n.workspace_id !== workspace()?.id) await switchWorkspace(n.workspace_id, { stay: true });
    go(path);
  };
  const toggleRead = async (n, e) => {
    e.stopPropagation();
    try {
      if (n.read_at) await post('/inbox/unread', { id: n.id });
      else await post('/inbox/read', { ids: [n.id] });
      setItems((xs) => xs.map((x) => (x.id === n.id ? { ...x, read_at: n.read_at ? null : new Date().toISOString() } : x)));
      setState((s) => ({ pulse: { ...s.pulse, inbox: Math.max(0, s.pulse.inbox + (n.read_at ? 1 : -1)) } }));
    } catch (err) { toast(err.message, 'error'); }
  };
  const readAll = async () => {
    await post('/inbox/read', { all: true });
    setItems((xs) => xs.map((x) => ({ ...x, read_at: x.read_at || new Date().toISOString() })));
    setState((s) => ({ pulse: { ...s.pulse, inbox: 0 } }));
  };

  if (error) return html`<div class="page"><${ErrorNote} error=${error} retry=${() => load()} /></div>`;
  const many = (st.session.workspaces || []).length > 1;
  const groups = [];
  for (const n of items || []) {
    const label = dayLabel(n.created_at);
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(n);
  }

  return html`<div class="page inbox-page">
    <${ForYouSwitch} at="inbox" />
    <header class="page-head">
      <div class="lede">
        <h1>${forYou(st.pulse.inbox)}</h1>
        <p class="lede-sub">When someone @mentions you, assigns you something, or comments on or closes a ticket you opened or own. From every workspace. <a href="#/settings?s=notifications">Phone and email alerts</a></p>
      </div>
      <span class="grow"></span>
      <div class="seg" role="group" aria-label="Show">
        <button class=${filter === 'all' ? 'on' : ''} onClick=${() => setFilter('all')}>All</button>
        <button class=${filter === 'unread' ? 'on' : ''} onClick=${() => setFilter('unread')}>Unread ${st.pulse.inbox ? `(${st.pulse.inbox})` : ''}</button>
      </div>
      ${st.pulse.inbox ? html`<button class="btn small" onClick=${readAll}><${Icon} name="check-check" size=${14} /> Mark all read</button>` : null}
    </header>
    ${!items ? html`<${Loading} />` : !items.length ? html`<${Empty} title=${filter === 'unread' ? 'All caught up' : 'Nothing yet'} icon="inbox">
        <p>Mention someone with @name in a comment and it lands in their inbox.</p><//>` : null}
    ${groups.map((g) => html`<section key=${g.label}>
      <h2 class="day-label">${g.label}</h2>
      <ol class="feed inbox">
        ${g.items.map((n) => {
          const k = KIND[n.kind] || KIND.comment;
          const actor = n.actor_id ? (n.actor_name || 'Someone').split(/\s+/)[0] : n.kind === 'test' ? 'Bench' : n.kind === 'feedback' ? 'A visitor' : 'GitHub';
          return html`<li key=${n.id} class=${'feed-item inbox-item' + (n.read_at ? '' : ' unread')} onClick=${() => open(n)}>
            <span class="unread-dot" role=${n.read_at ? null : 'img'} aria-label=${n.read_at ? null : 'Unread'} aria-hidden=${n.read_at ? 'true' : null}></span>
            ${n.actor_id ? html`<${Avatar} id=${n.actor_id} size=${26} />` : html`<span class="avatar none" style=${{ '--s': '26px' }}></span>`}
            <div class="feed-body">
              <p><span class="inbox-kind"><${Icon} name=${k.icon} size=${13} /></span>
                <strong>${actor}</strong> ${k.text}
                ${n.target_type === 'ticket' ? html` <a href=${'#' + hrefFor(n)} onClick=${(e) => { e.preventDefault(); }}><span class="ref">#${n.number}</span> <span dir="auto">${n.title}</span></a>`
                  : n.target_type === 'test' ? html` <span>${n.title}</span>` : html` <a href=${'#' + hrefFor(n)} onClick=${(e) => e.preventDefault()} dir="auto">${n.title}</a>`}
                ${many ? html`<span class="ws-chip" dir="auto">${n.workspace_name}</span>` : null}</p>
              ${n.excerpt ? html`<p class="feed-detail"><span class="excerpt" dir="auto">${n.excerpt}</span></p>` : null}
            </div>
            <${Time} iso=${n.created_at} />
            <button class="icon-btn" title=${n.read_at ? 'Mark unread' : 'Mark read'} onClick=${(e) => toggleRead(n, e)}>
              <${Icon} name=${n.read_at ? 'circle-dot' : 'check'} size=${15} /></button>
          </li>`;
        })}
      </ol>
    </section>`)}
    ${more && html`<button class="btn ghost" onClick=${() => load(items[items.length - 1].id)}><${Icon} name="chevron-down" size=${14} /> Show older</button>`}
  </div>`;
}
