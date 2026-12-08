// Milestones: group tickets toward a date, Lighthouse style, with a progress bar.

import { html, useEffect, useState } from 'preact';
import { del, patch, post } from '../api.js';
import { localToday, shortDate } from '../format.js';
import { refreshMilestones, ticketsUrl, useStore } from '../store.js';
import { Empty, Icon, Loading, Markdown, toast } from '../ui.js';

function MilestoneForm({ initial = {}, onDone, onCancel, submitLabel }) {
  const [title, setTitle] = useState(initial.title || '');
  const [due, setDue] = useState(initial.due_date || '');
  const [goals, setGoals] = useState(initial.goals || '');
  const [busy, setBusy] = useState(false);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    try {
      const body = { title, due_date: due || null, goals };
      if (initial.id) await patch(`/milestones/${initial.number}`, body);
      else await post('/milestones', body);
      await refreshMilestones();
      onDone();
    } catch (err) { toast(err.message, 'error'); } finally { setBusy(false); }
  };
  return html`<form class="form milestone-form" onSubmit=${submit}>
    <div class="field-grid">
      <label class="field"><span class="field-label">Name</span>
        <input dir="auto" required autoFocus value=${title} placeholder="Brand pages v2" onInput=${(e) => setTitle(e.target.value)} /></label>
      <label class="field"><span class="field-label">Target date</span>
        <input type="date" value=${due} onInput=${(e) => setDue(e.target.value)} /></label>
    </div>
    <label class="field"><span class="field-label">Goals</span>
      <textarea dir="auto" rows="3" value=${goals} placeholder="What has to be true when this is done?" onInput=${(e) => setGoals(e.target.value)}></textarea></label>
    <div class="form-actions"><button class="btn primary" disabled=${busy}>${submitLabel}</button>
      <button type="button" class="btn ghost" onClick=${onCancel}>Cancel</button></div>
  </form>`;
}

export function MilestonesPage() {
  const st = useStore();
  const [adding, setAdding] = useState(false);
  const [editing, setEditing] = useState(null);
  const [loading, setLoading] = useState(true);
  useEffect(() => { refreshMilestones().finally(() => setLoading(false)); }, [st.tick]);
  useEffect(() => { document.title = 'Milestones · Bench'; }, []);

  const toggle = async (m) => {
    try { await patch(`/milestones/${m.number}`, { completed: !m.completed_at }); refreshMilestones(); } catch (e) { toast(e.message, 'error'); }
  };
  const remove = async (m) => {
    if (!confirm(`Delete “${m.title}”? Its goals and due date are deleted; its tickets stay, without a milestone. This can’t be undone.`)) return;
    try { await del(`/milestones/${m.number}`); refreshMilestones(); } catch (e) { toast(e.message, 'error'); }
  };
  const archive = async (m) => {
    try { await patch(`/milestones/${m.number}`, { archived: !m.archived_at }); refreshMilestones(); toast(m.archived_at ? 'Restored' : 'Archived. Find it at the bottom of this page.'); } catch (e) { toast(e.message, 'error'); }
  };
  const today = localToday();
  const open = st.milestones.filter((m) => !m.completed_at && !m.archived_at);
  const done = st.milestones.filter((m) => m.completed_at && !m.archived_at);
  const archived = st.milestones.filter((m) => m.archived_at);

  const item = (m) => {
    if (editing === m.id) {
      return html`<li class="milestone" key=${m.id}><${MilestoneForm} initial=${m} submitLabel="Save milestone"
        onDone=${() => setEditing(null)} onCancel=${() => setEditing(null)} /></li>`;
    }
    const pct = m.total ? Math.round((m.closed / m.total) * 100) : 0;
    const late = m.due_date && m.due_date < today && !m.completed_at && m.closed < m.total;
    return html`<li class=${'milestone' + (m.completed_at ? ' complete' : '') + (m.archived_at ? ' archived' : '')} key=${m.id}>
      <div class="milestone-head">
        <h2><a href=${'#' + ticketsUrl(`milestone:${m.number}`)} dir="auto">${m.title}</a></h2>
        ${m.archived_at && html`<span class="tag">Archived</span>`}
        <span class=${'muted small' + (late ? ' late' : '')}>
          ${m.completed_at ? `Completed ${shortDate(m.completed_at)}` : m.due_date ? `${late ? 'Late, was due' : 'Target'} ${shortDate(m.due_date)}` : 'No target date'}</span>
      </div>
      <div class="milestone-progress">
        <span class="bar big"><span style=${{ width: pct + '%' }}></span></span>
        <span class="small"><strong>${m.closed}</strong> of ${m.total} closed</span>
        <a class="link-btn small" href=${'#' + ticketsUrl(`milestone:${m.number} status:open`)}>${m.total - m.closed} open</a>
      </div>
      <${Markdown} class="small" src=${m.goals} />
      <div class="row gap milestone-tools">
        <a class="btn ghost small" href=${'#' + ticketsUrl(`milestone:${m.number}`, { mode: 'board' })}><${Icon} name="kanban" size=${14} /> Board</a>
        <button class="btn ghost small" onClick=${() => setEditing(m.id)}><${Icon} name="pencil" size=${14} /> Edit</button>
        ${!m.archived_at && html`<button class="btn ghost small" onClick=${() => toggle(m)}><${Icon} name=${m.completed_at ? 'undo-2' : 'check'} size=${14} /> ${m.completed_at ? 'Reopen' : 'Mark complete'}</button>`}
        <button class="btn ghost small" onClick=${() => archive(m)}><${Icon} name=${m.archived_at ? 'archive-restore' : 'archive'} size=${14} /> ${m.archived_at ? 'Restore' : 'Archive'}</button>
        <button class="btn ghost danger small" onClick=${() => remove(m)}><${Icon} name="trash-2" size=${14} /> Delete</button>
      </div>
    </li>`;
  };

  return html`<div class="page milestones-page">
    <header class="page-head">
      <h1>Milestones</h1>
      <span class="grow"></span>
      ${!adding && html`<button class="btn primary" onClick=${() => setAdding(true)}><${Icon} name="plus" /> New milestone</button>`}
    </header>
    <p class="page-lead">Group tickets toward a release or a date. Set a ticket’s Milestone field to add it.</p>
    ${adding && html`<div class="panel"><${MilestoneForm} submitLabel="Create milestone" onDone=${() => setAdding(false)} onCancel=${() => setAdding(false)} /></div>`}
    ${loading && !st.milestones.length ? html`<${Loading} />` : !st.milestones.length && !adding ? html`
      <${Empty} title="No milestones yet" icon="flag"><p>Try one for your next release, like “Brand pages v2”.</p><//>`
      : html`<ul class="milestones">${open.map(item)}</ul>
        ${done.length ? html`<details class="done-milestones"><summary>${done.length} completed</summary><ul class="milestones">${done.map(item)}</ul></details>` : null}
        ${archived.length ? html`<details class="done-milestones"><summary>${archived.length} archived</summary><ul class="milestones">${archived.map(item)}</ul></details>` : null}`}
  </div>`;
}
