// Activity: everything that happened, newest first. Things your partner did
// since you last looked are marked.

import { html, useEffect, useState } from 'preact';
import { get, post } from '../api.js';
import { dayLabel, kindOf, plural, specStatusLabel } from '../format.js';
import { me, setState, useStore } from '../store.js';
import { Avatar, Changes, Empty, ErrorNote, Icon, Loading, Time, nameOf } from '../ui.js';

function target(a) {
  const t = a.title || 'something';
  const num = a.ticket_number || (a.data ? JSON.parse(a.data).number : null);
  if (a.verb === 'deleted' || (a.target_type === 'ticket' && !a.ticket_number) || (['spec', 'demo'].includes(a.target_type) && !a.target_number)) {
    return html`<span class="gone" dir="auto">${a.target_type === 'ticket' && num ? `#${num} ` : ''}${t}</span>`;
  }
  switch (a.target_type) {
    case 'ticket': return html`<a href=${'#/t/' + num}><span class="ref">#${num}</span> <span dir="auto">${t}</span></a>`;
    case 'spec': return html`<a href=${'#/specs/' + a.target_number} dir="auto">${t}</a>`;
    case 'demo': return html`<a href=${'#/demos/' + a.target_number} dir="auto">${t}</a>`;
    case 'milestone': return html`<a href="#/milestones" dir="auto">${t}</a>`;
    default: return html`<span dir="auto">${t}</span>`;
  }
}

// Who did it: a person, a website visitor (feedback button), or GitHub.
function actorOf(a) {
  if (a.user_id) return a.via ? `${nameOf(a.user_id)} (via ${a.via})` : nameOf(a.user_id);
  try { const d = a.data ? JSON.parse(a.data) : {}; if (d.via === 'feedback') return d.reporter || 'A visitor'; } catch { /* ignore */ }
  return nameOf(null);
}

function sentence(a) {
  const d = a.data ? JSON.parse(a.data) : {};
  const T = target(a);
  const type = { ticket: '', spec: 'the spec ', demo: 'the demo ', milestone: 'the milestone ' }[a.target_type] || '';
  switch (`${a.target_type}:${a.verb}`) {
    case 'ticket:created': return d.via === 'feedback'
      ? [html`sent feedback with the feedback button: ${T}`, d.excerpt ? html`<span class="excerpt" dir="auto">${d.excerpt}</span>` : null]
      : [html`opened a ${kindOf(d.kind).label.toLowerCase()} ${T}`];
    case 'ticket:updated': return [html`updated ${T}`, html`<${Changes} changes=${d.changes} />`];
    case 'ticket:commented': return [html`commented on ${T}`, d.excerpt ? html`<span class="excerpt" dir="auto">${d.excerpt}</span>` : d.files ? `Attached ${plural(d.files, 'screen')}` : null, d.changes?.length ? html`<${Changes} changes=${d.changes} />` : null];
    case 'spec:created': return [html`started ${type}${T}`];
    case 'spec:edited': return [html`revised ${type}${T}`, d.version ? `Now revision ${d.version}` : null];
    case 'spec:signed': return [html`signed off on ${type}${T}`, d.agreed ? html`<strong>Agreed by everyone at revision ${d.version}</strong>` : `Revision ${d.version}`];
    case 'spec:unsigned': return [html`withdrew their sign-off on ${type}${T}`];
    case 'spec:status': return [html`moved ${type}${T} to ${specStatusLabel(d.to)}`];
    case 'spec:commented':
    case 'demo:commented': return [html`commented on ${type}${T}`, d.excerpt ? html`<span class="excerpt" dir="auto">${d.excerpt}</span>` : null];
    case 'demo:created': return [html`made ${type}${T}`];
    case 'demo:edited': return [html`edited ${type}${T}`];
    case 'milestone:created': return [html`created ${type}${T}`];
    case 'milestone:completed': return [html`completed ${type}${T}`];
    case 'milestone:reopened': return [html`reopened ${type}${T}`];
    case 'file:uploaded': return [html`added screens to <a href="#/screens?scope=unfiled">Screens</a>`];
    case 'member:joined': return ['joined Bench'];
    default: return [html`${a.verb} ${type}${T}`];
  }
}

export function ActivityPage() {
  const st = useStore();
  const [items, setItems] = useState(null);
  const [lastRead, setLastRead] = useState(0);
  const [more, setMore] = useState(false);
  const [error, setError] = useState(null);

  const load = async (before) => {
    try {
      const r = await get('/activity' + (before ? `?before=${before}` : ''));
      setItems((xs) => (before ? [...xs, ...r.items] : r.items));
      setMore(r.items.length === 60);
      if (!before) {
        setLastRead(r.last_read);
        if (r.items.length && r.items[0].id > r.last_read) {
          post('/activity/read', { up_to: r.items[0].id }).then(() => setState((s) => ({ pulse: { ...s.pulse, unread: 0 } })));
        }
      }
    } catch (e) { setError(e); }
  };
  useEffect(() => { load(); }, [st.tick]);
  useEffect(() => { document.title = 'Activity · Bench'; }, []);

  if (error) return html`<div class="page"><${ErrorNote} error=${error} retry=${() => load()} /></div>`;
  if (!items) return html`<div class="page"><${Loading} /></div>`;

  const groups = [];
  for (const a of items) {
    const label = dayLabel(a.created_at);
    if (!groups.length || groups[groups.length - 1].label !== label) groups.push({ label, items: [] });
    groups[groups.length - 1].items.push(a);
  }
  const myId = me().id;

  return html`<div class="page activity-page">
    <header class="page-head"><h1>Activity</h1></header>
    ${!items.length ? html`<${Empty} title="Nothing has happened yet" icon="activity"><p>Changes to tickets, specs and demos show up here.</p><//>` : null}
    ${groups.map((g) => html`<section class="day" key=${g.label}>
      <h2 class="day-label">${g.label}</h2>
      <ol class="feed">
        ${g.items.map((a) => {
          const [line, ...details] = sentence(a);
          const fresh = a.id > lastRead && a.user_id !== myId;
          return html`<li class=${'feed-item' + (fresh ? ' unread' : '')} key=${a.id}>
            <span class="unread-dot" role=${fresh ? 'img' : null} aria-label=${fresh ? 'New' : null} aria-hidden=${fresh ? null : 'true'}></span>
            <${Avatar} id=${a.user_id} size=${26} />
            <div class="feed-body">
              <p><strong>${actorOf(a)}</strong> ${line}</p>
              ${details.filter(Boolean).map((x) => html`<p class="feed-detail">${x}</p>`)}
            </div>
            <${Time} iso=${a.created_at} />
          </li>`;
        })}
      </ol>
    </section>`)}
    ${more && html`<button class="btn ghost" onClick=${() => load(items[items.length - 1].id)}><${Icon} name="chevron-down" size=${14} /> Show older</button>`}
  </div>`;
}
