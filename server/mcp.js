// Bench as an MCP server, so Claude can read and work on tickets.
//
// Streamable HTTP, stateless: every POST /mcp is one JSON-RPC message and
// gets one JSON reply. Each tool calls Bench's own /api with the caller's
// token, so permissions, the activity feed, notifications and webhooks all
// work exactly as when a person does the same thing in the app.

import { handle } from './app.js';
import { ensureSchema } from './db.js';
import { reportError } from './errors.js';
import { specHasLine } from './util.js';

const VERSIONS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];
const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, GET, OPTIONS',
  'access-control-allow-headers': 'authorization, content-type, mcp-protocol-version, mcp-session-id, x-api-key',
  'access-control-expose-headers': 'www-authenticate, mcp-session-id',
};

const INSTRUCTIONS = `Bench is a small project tracker. People work in workspaces; each workspace numbers its tickets #1, #2, …
- Tickets, specs and milestones are numbered from 1 inside each workspace, so a number only means something with its workspace.
- Ticket numbers only mean something inside a workspace. Tools take an optional "workspace" (name or id); without it they use the person's first workspace. Call list_workspaces when unsure.
- Statuses: new (untriaged), todo, doing, review, done, wontdo. Kinds: feedback, bug, feature, task. Priorities: urgent, high, normal, low.
- Starting work on a ticket: set status "doing" and assignee "me". Finishing: add_comment saying what changed (link commits or PRs), then set "review" or "done". In comments, call a pull request "PR 12" next to its link, never "#12": in Bench "#12" links to ticket 12.
- Descriptions are Markdown. "- [ ] step" is a checklist, "#12" links ticket 12, "@name" mentions and notifies someone.
- search_tickets uses Bench's search syntax, e.g. "status:open assignee:me", "kind:bug priority:high", "tag:checkout -status:done", "is:blocked", "parent:12", "due:2026-12", or plain words.
- Tickets can be assigned to "Claude", a workspace member that stands for you. When asked to pick up Claude's tickets, use my_work with for "claude" (or search "assignee:claude status:open").
- Working a ticket assigned to Claude: set status "doing" and leave the assignee as Claude. When finished, add_comment saying what changed (link commits or PRs), set status "review", and assign it back to the person who opened it. Never set "done" yourself on a Claude ticket; a person closes it after review.
- To make tickets from a spec, pass spec and spec_ref (the exact line, e.g. one acceptance criterion) to create_ticket: one ticket per line, and Bench shows it beside that line.
- You can write specs (create_spec, update_spec; prefer "edits" for small changes) and milestones, but sign-off is for people: you can't sign off a spec or mark it agreed. Editing an agreed spec sends it back to review.
- Everything you do shows in the activity feed under the person's name, marked "via Claude", so keep comments short and useful.`;

const ws = { type: 'string', description: 'Workspace name or id. Leave out for the default workspace.' };
const num = { type: 'integer', description: 'Ticket number, e.g. 12 for #12' };
const STATUS = { type: 'string', enum: ['new', 'todo', 'doing', 'review', 'done', 'wontdo'] };
const KIND = { type: 'string', enum: ['feedback', 'bug', 'feature', 'task'] };
const PRIO = { type: 'string', enum: ['urgent', 'high', 'normal', 'low'] };
const RO = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const RW = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const TOOLS = [
  {
    name: 'list_workspaces',
    title: 'List workspaces',
    description: 'The workspaces this person is in, with their members and which one is the default.',
    inputSchema: { type: 'object', properties: {} },
    annotations: RO,
  },
  {
    name: 'search_tickets',
    title: 'Search tickets',
    description: 'Find tickets with Bench search syntax (e.g. "status:open assignee:me", "kind:bug login", "is:blocked"). Returns one line per ticket.',
    inputSchema: {
      type: 'object',
      properties: { query: { type: 'string', description: 'Search, e.g. "status:open". Empty means open tickets.' }, limit: { type: 'integer', minimum: 1, maximum: 100, default: 30 }, workspace: ws },
    },
    annotations: RO,
  },
  {
    name: 'get_ticket',
    title: 'Get ticket',
    description: 'One ticket in full: fields, description, subtasks, links, GitHub activity, attachments and the discussion.',
    inputSchema: { type: 'object', properties: { number: num, comments: { type: 'integer', description: 'How many recent comments to include (default 15)', default: 15 }, workspace: ws }, required: ['number'] },
    annotations: RO,
  },
  {
    name: 'create_ticket',
    title: 'Create ticket',
    description: 'Create a ticket. Use parent to make it a subtask.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string' },
        description: { type: 'string', description: 'Markdown' },
        kind: KIND, priority: PRIO, status: STATUS,
        assignee: { type: 'string', description: '"me", a name, a first name or an email. Leave out for nobody.' },
        tags: { type: 'string', description: 'Space-separated tags' },
        due_date: { type: 'string', description: 'YYYY-MM-DD' },
        parent: { type: 'integer', description: 'Make it a subtask of this ticket number' },
        milestone: { type: 'string', description: 'Milestone title or number' },
        spec: { type: 'string', description: 'Spec this ticket implements (number or title)' },
        spec_ref: { type: 'string', description: 'The line or paragraph of the spec this ticket is for, copied from the spec (needs "spec"). Bench shows the ticket next to that line.' },
        page_url: { type: 'string', description: 'Page on the website this is about' },
        workspace: ws,
      },
      required: ['title'],
    },
    annotations: RW,
  },
  {
    name: 'update_ticket',
    title: 'Update ticket',
    description: 'Change a ticket. Only the fields you pass change. "description" replaces the whole description, so read the ticket first. Closing a recurring ticket creates its next round.',
    inputSchema: {
      type: 'object',
      properties: {
        number: num,
        title: { type: 'string' },
        description: { type: 'string', description: 'Replaces the whole description (Markdown)' },
        status: STATUS, kind: KIND, priority: PRIO,
        assignee: { type: 'string', description: '"me", a name, an email, or "none"' },
        add_tags: { type: 'string', description: 'Space-separated tags to add' },
        remove_tags: { type: 'string', description: 'Space-separated tags to remove' },
        due_date: { type: 'string', description: 'YYYY-MM-DD, or "none"' },
        parent: { type: 'integer', description: 'Parent ticket number; 0 to make it top-level' },
        milestone: { type: 'string', description: 'Milestone title or number, or "none"' },
        spec: { type: 'string', description: 'Spec number or title, or "none"' },
        repeat: { type: 'string', enum: ['', 'daily', 'weekdays', 'weekdays-mf', 'weekly', 'biweekly', 'monthly', 'quarterly', 'yearly'] },
        workspace: ws,
      },
      required: ['number'],
    },
    annotations: RW,
  },
  {
    name: 'add_comment',
    title: 'Comment on ticket',
    description: 'Post a comment on a ticket (Markdown; @name notifies someone). Can change the status in the same step.',
    inputSchema: { type: 'object', properties: { number: num, text: { type: 'string' }, status: STATUS, workspace: ws }, required: ['number', 'text'] },
    annotations: RW,
  },
  {
    name: 'link_tickets',
    title: 'Link tickets',
    description: 'Link two tickets. "blocked_by": number can’t start until other is done. "duplicates": number is a duplicate of other (this closes number).',
    inputSchema: {
      type: 'object',
      properties: { number: num, kind: { type: 'string', enum: ['blocks', 'blocked_by', 'relates', 'duplicates'] }, other: { type: 'integer', description: 'The other ticket number' }, workspace: ws },
      required: ['number', 'kind', 'other'],
    },
    annotations: RW,
  },
  {
    name: 'my_work',
    title: 'My work',
    description: 'Open tickets assigned to this person in every workspace, soonest due first. With for "claude": the tickets assigned to Claude instead, i.e. the work handed to you.',
    inputSchema: { type: 'object', properties: { for: { type: 'string', enum: ['me', 'claude'], default: 'me', description: '"me" for this person’s tickets, "claude" for tickets assigned to Claude' } } },
    annotations: RO,
  },
  {
    name: 'inbox',
    title: 'Inbox',
    description: 'This person’s Bench inbox: @mentions, assignments and replies, from every workspace.',
    inputSchema: { type: 'object', properties: { unread_only: { type: 'boolean', default: true }, mark_read: { type: 'boolean', description: 'Mark what’s shown as read', default: false } } },
    annotations: RW,
  },
  {
    name: 'list_specs',
    title: 'List specs',
    description: 'Specs (agreed descriptions of features or pages) in a workspace.',
    inputSchema: { type: 'object', properties: { workspace: ws, include_archived: { type: 'boolean', default: false } } },
    annotations: RO,
  },
  {
    name: 'get_spec',
    title: 'Get spec',
    description: 'One spec in full, with who signed it off and its tickets. Pass its number or part of the title.',
    inputSchema: { type: 'object', properties: { spec: { type: 'string', description: 'Spec number or title' }, workspace: ws }, required: ['spec'] },
    annotations: RO,
  },
  {
    name: 'create_spec',
    title: 'Create spec',
    description: 'Write a new spec (Markdown). It starts as a draft; people sign it off in Bench.',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, body: { type: 'string', description: 'The spec, in Markdown' }, workspace: ws }, required: ['title'] },
    annotations: RW,
  },
  {
    name: 'update_spec',
    title: 'Update spec',
    description: 'Edit a spec. Prefer "edits" (find/replace) for small changes; "body" replaces the whole text, so read the spec first. Every edit is a new revision; editing an agreed spec sends it back to review. Sign-off is left to people.',
    inputSchema: {
      type: 'object',
      properties: {
        spec: { type: 'string', description: 'Spec number or title' },
        title: { type: 'string' },
        body: { type: 'string', description: 'Replaces the whole spec (Markdown)' },
        edits: {
          type: 'array', description: 'Find/replace edits, applied in order. Each "find" must appear exactly once.',
          items: { type: 'object', properties: { find: { type: 'string' }, replace: { type: 'string' } }, required: ['find', 'replace'] },
        },
        status: { type: 'string', enum: ['draft', 'review', 'shipped'], description: '"agreed" only comes from people signing off' },
        archived: { type: 'boolean' },
        workspace: ws,
      },
      required: ['spec'],
    },
    annotations: RW,
  },
  {
    name: 'list_milestones',
    title: 'List milestones',
    description: 'Milestones with their goals, target dates and progress.',
    inputSchema: { type: 'object', properties: { workspace: ws } },
    annotations: RO,
  },
  {
    name: 'create_milestone',
    title: 'Create milestone',
    description: 'Add a milestone (a goal with a target date that tickets can belong to).',
    inputSchema: { type: 'object', properties: { title: { type: 'string' }, goals: { type: 'string', description: 'Markdown' }, due_date: { type: 'string', description: 'Target date, YYYY-MM-DD' }, workspace: ws }, required: ['title'] },
    annotations: RW,
  },
  {
    name: 'update_milestone',
    title: 'Update milestone',
    description: 'Change a milestone: rename it, edit its goals or target date, mark it complete, or archive it. Only the fields you pass change.',
    inputSchema: {
      type: 'object',
      properties: {
        milestone: { type: 'string', description: 'Milestone title or number' },
        title: { type: 'string' }, goals: { type: 'string', description: 'Replaces the goals (Markdown)' },
        due_date: { type: 'string', description: 'YYYY-MM-DD, or "none"' },
        completed: { type: 'boolean' }, archived: { type: 'boolean' },
        workspace: ws,
      },
      required: ['milestone'],
    },
    annotations: RW,
  },
  {
    name: 'recent_activity',
    title: 'Recent activity',
    description: 'What changed lately in a workspace, newest first.',
    inputSchema: { type: 'object', properties: { workspace: ws, limit: { type: 'integer', minimum: 1, maximum: 60, default: 25 } } },
    annotations: RO,
  },
];

// ---------- calling Bench's own API ----------

class ToolError extends Error {}

function makeApi(request, env, ctx, token) {
  const origin = new URL(request.url).origin;
  const sessions = new Map();
  const call = async (method, path, body, wsId) => {
    const u = new URL(origin + '/api' + path);
    if (wsId) u.searchParams.set('ws', String(wsId));
    const res = await handle(new Request(u, {
      method,
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json', 'user-agent': 'Bench-MCP' },
      body: body === undefined ? undefined : JSON.stringify(body),
    }), env, ctx, { via: 'Claude' });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new ToolError(data.error || `Bench said ${res.status}`);
    return data;
  };
  // Session for a workspace: who's in it, its key, the default.
  const session = async (wsId) => {
    const k = wsId || 0;
    if (!sessions.has(k)) sessions.set(k, call('GET', '/session', undefined, wsId));
    return sessions.get(k);
  };
  const resolveWs = async (name) => {
    const s = await session();
    if (name === undefined || name === null || name === '') return s.workspace?.id;
    const v = String(name).trim().toLowerCase();
    const hit = s.workspaces.find((w) => String(w.id) === v) || s.workspaces.find((w) => w.name.toLowerCase() === v)
      || s.workspaces.find((w) => w.name.toLowerCase().includes(v));
    if (!hit) throw new ToolError(`No workspace called “${name}”. Workspaces: ${s.workspaces.map((w) => w.name).join(', ')}`);
    return hit.id;
  };
  const report = (e, tool) => reportError(env, ctx, { source: 'mcp', message: e?.message || String(e), stack: e?.stack, where: 'mcp ' + tool });
  return { call, session, resolveWs, report };
}

const day = (iso) => (iso ? iso.slice(0, 10) : '');

function person(members, id, meId) {
  if (!id) return 'nobody';
  const m = members.find((x) => x.id === id);
  return m ? `${m.name}${id === meId ? ' (you)' : ''}` : 'someone';
}

function findPerson(members, meId, who) {
  const v = String(who || '').trim().toLowerCase();
  if (!v || v === 'none' || v === 'nobody') return null;
  if (v === 'me' || v === 'myself') return meId;
  const hit = members.find((m) => m.email.toLowerCase() === v) || members.find((m) => m.name.toLowerCase() === v)
    || members.find((m) => m.name.toLowerCase().split(/\s+/)[0] === v.replace(/^@/, '')) || members.find((m) => m.name.toLowerCase().includes(v));
  if (!hit) throw new ToolError(`No one called “${who}” in this workspace. People: ${members.map((m) => m.name).join(', ')}`);
  return hit.id;
}

async function findMilestone(api, wsId, v) {
  const s = String(v ?? '').trim();
  if (!s || s.toLowerCase() === 'none') return null;
  const { milestones } = await api.call('GET', '/milestones', undefined, wsId);
  const hit = milestones.find((m) => String(m.number) === s) || milestones.find((m) => m.title.toLowerCase() === s.toLowerCase())
    || milestones.find((m) => m.title.toLowerCase().includes(s.toLowerCase()));
  if (!hit) throw new ToolError(`No milestone “${v}”. Milestones: ${milestones.map((m) => m.title).join(', ') || 'none yet'}`);
  return hit;
}

async function findSpec(api, wsId, v) {
  const sv = String(v ?? '').trim();
  if (!sv || sv.toLowerCase() === 'none') return null;
  const { specs } = await api.call('GET', '/specs', undefined, wsId);
  const lv = sv.toLowerCase();
  const hit = specs.find((x) => String(x.number) === sv) || specs.find((x) => x.title.toLowerCase() === lv)
    || specs.find((x) => x.title.toLowerCase().includes(lv));
  if (!hit) throw new ToolError(`No spec matching “${v}”. Specs: ${specs.map((x) => x.title).join(', ') || 'none'}`);
  return hit;
}

function ticketLine(t, members, meId) {
  const bits = [t.status, t.kind];
  if (t.priority !== 'normal') bits.push(t.priority);
  const extra = [];
  if (t.assignee_id) extra.push(person(members, t.assignee_id, meId));
  if (t.due_date) extra.push(`due ${t.due_date}`);
  if (t.tags) extra.push(t.tags.split(' ').map((x) => '#' + x).join(' '));
  if (t.blocked_by_open) extra.push('BLOCKED');
  if (t.parent_number) extra.push(`subtask of #${t.parent_number}`);
  if (t.sub_total) extra.push(`${t.sub_done}/${t.sub_total} subtasks`);
  if (t.repeat) extra.push(`repeats ${t.repeat}`);
  return `#${t.number} [${bits.join(', ')}] ${t.title}${extra.length ? ' · ' + extra.join(' · ') : ''}`;
}

function describeChanges(changes, members) {
  return changes.map((ch) => {
    if (ch.field === 'assignee_id') return `assignee → ${person(members, ch.to)}`;
    if (ch.field === 'body') return 'edited the description';
    // These store internal ids, which mean nothing to a reader.
    if (ch.field === 'milestone_id' || ch.field === 'spec_id') return `${ch.field.replace('_id', '')} ${ch.to ? 'changed' : 'removed'}`;
    if (ch.field === 'github') return `${ch.to === 'commit' ? 'commit ' + ch.ref : 'PR ' + ch.ref + ' ' + ch.state}: ${ch.title} (${ch.url})`;
    if (ch.field === 'link' || ch.field === 'unlink') {
      const w = { blocks: 'blocks', blocked_by: 'blocked by', relates: 'related to', duplicates: 'duplicate of', duplicated_by: 'duplicated by' }[ch.from] || ch.from;
      return `${ch.field === 'unlink' ? 'removed link: ' : ''}${w} #${ch.to}`;
    }
    if (ch.field === 'moved') return `moved from ${ch.from} to ${ch.to}`;
    if (ch.field === 'repeat_next') return `next round is #${ch.to}`;
    if (ch.field === 'parent') return `parent: ${ch.from ? '#' + ch.from : 'none'} → ${ch.to ? '#' + ch.to : 'none'}`;
    if (ch.field === 'files') return `attached ${ch.to} file(s)`;
    return `${ch.field}: ${ch.from ?? '—'} → ${ch.to ?? '—'}`;
  }).join('; ');
}

// ---------- tools ----------

const handlers = {
  async list_workspaces(api) {
    const s = await api.session();
    const out = [];
    for (const w of s.workspaces) {
      const sw = await api.session(w.id);
      out.push(`- ${w.name} (id ${w.id}, ticket key ${sw.workspace.key})${w.id === s.workspace?.id ? ' [default]' : ''}: ${sw.members.filter((m) => !m.disabled).map((m) => m.name + (m.id === s.user.id ? ' (you)' : m.kind === 'agent' ? ' (agent: assign tickets here to hand them to Claude)' : '')).join(', ')}`);
    }
    return `You are signed in as ${s.user.name} (${s.user.email}).\n\n${out.join('\n')}`;
  },

  async search_tickets(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const s = await api.session(wsId);
    const q = (a.query ?? '').trim() || 'status:open';
    const { tickets } = await api.call('GET', '/tickets?q=' + encodeURIComponent(q), undefined, wsId);
    const limit = Math.min(100, a.limit || 30);
    if (!tickets.length) return `No tickets in ${s.workspace.name} match “${q}”.`;
    return `${tickets.length} ticket${tickets.length === 1 ? '' : 's'} in ${s.workspace.name} match “${q}”${tickets.length > limit ? ` (showing ${limit})` : ''}:\n`
      + tickets.slice(0, limit).map((t) => ticketLine(t, s.members, s.user.id)).join('\n');
  },

  async get_ticket(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const s = await api.session(wsId);
    const d = await api.call('GET', `/tickets/${Number(a.number)}`, undefined, wsId);
    const t = d.ticket;
    const m = s.members;
    const lines = [
      `# #${t.number} ${t.title}`,
      `Workspace: ${s.workspace.name} · Status: ${t.status} · Kind: ${t.kind} · Priority: ${t.priority}`,
      `Assignee: ${person(m, t.assignee_id, s.user.id)} · Opened by ${person(m, t.created_by, s.user.id)} on ${day(t.created_at)} · Updated ${day(t.updated_at)}`,
    ];
    const more = [];
    if (t.due_date) more.push(`Due ${t.due_date}`);
    if (t.repeat) more.push(`Repeats ${t.repeat}`);
    if (t.tags) more.push(`Tags: ${t.tags}`);
    if (t.milestone_id) {
      const { milestones } = await api.call('GET', '/milestones', undefined, wsId);
      const ms = milestones.find((x) => x.id === t.milestone_id);
      if (ms) more.push(`Milestone ${ms.number}: ${ms.title}`);
    }
    if (t.spec_id) {
      const { specs } = await api.call('GET', '/specs', undefined, wsId);
      const linked = specs.find((x) => x.id === t.spec_id);
      if (linked) more.push(`Spec ${linked.number}: ${linked.title}`);
    }
    if (t.page_url) more.push(`Page: ${t.page_url}`);
    if (d.parent) more.push(`Subtask of #${d.parent.number} ${d.parent.title} (${d.parent.status})`);
    if (more.length) lines.push(more.join(' · '));
    if (d.spec_source) {
      const src = d.spec_source;
      lines.push('', `## From spec “${src.title}” (spec ${src.number}, ${src.status})`, `> ${src.ref.replace(/\n/g, '\n> ')}`);
      if (src.changed) lines.push('Note: this line has since changed or been removed in the spec; check the spec before working from it.');
    }
    lines.push('', '## Description', t.body?.trim() || '(none)');
    if (d.subtasks?.length) lines.push('', '## Subtasks', ...d.subtasks.map((x) => `- #${x.number} [${x.status}] ${x.title}${x.assignee_id ? ' · ' + person(m, x.assignee_id, s.user.id) : ''}`));
    if (d.links?.length) {
      const label = (l) => (l.kind === 'blocks' ? (l.dir === 'out' ? 'blocks' : 'blocked by') : l.kind === 'duplicates' ? (l.dir === 'out' ? 'duplicate of' : 'duplicated by') : 'related to');
      lines.push('', '## Links', ...d.links.map((l) => `- ${label(l)} #${l.number} [${l.status}] ${l.title}`));
    }
    if (d.refs?.length) lines.push('', '## GitHub', ...d.refs.map((r) => `- ${r.kind === 'pr' ? `PR #${r.ref} (${r.state})` : `commit ${r.ref}`}: ${r.title} ${r.url}`));
    const files = (d.files || []);
    if (files.length) lines.push('', '## Attachments', ...files.map((f) => `- ${f.name} (${f.content_type}, ${Math.round(f.size / 1024)} KB)`));
    const keep = Math.max(0, a.comments ?? 15);
    const items = (d.timeline || []).filter((c) => c.body || c.changes);
    if (items.length && keep) {
      lines.push('', `## Discussion${items.length > keep ? ` (last ${keep} of ${items.length})` : ''}`);
      for (const c of items.slice(-keep)) {
        const who = (c.user_id ? person(m, c.user_id, s.user.id) : 'GitHub') + (c.via ? ` via ${c.via}` : '');
        let changes = [];
        try { changes = c.changes ? JSON.parse(c.changes) : []; } catch { /* ignore */ }
        if (c.body) lines.push(`**${who}**, ${day(c.created_at)}${changes.length ? ` (${describeChanges(changes, m)})` : ''}:`, c.body.trim(), '');
        else if (changes.length) lines.push(`- ${who}, ${day(c.created_at)}: ${describeChanges(changes, m)}`);
      }
    }
    lines.push('', `Link: ${new URL(api.origin).origin}/#/t/${t.number}?ws=${wsId}`);
    return lines.join('\n');
  },

  async create_ticket(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const s = await api.session(wsId);
    const body = {
      title: a.title, body: a.description || '', kind: a.kind, priority: a.priority, status: a.status, tags: a.tags || '',
      due_date: a.due_date || null, page_url: a.page_url || '',
    };
    if (a.assignee) body.assignee_id = findPerson(s.members, s.user.id, a.assignee);
    if (a.parent) body.parent_number = a.parent;
    if (a.milestone) body.milestone_id = (await findMilestone(api, wsId, a.milestone))?.id ?? null;
    let linked = null;
    if (a.spec) { linked = await findSpec(api, wsId, a.spec); body.spec_id = linked?.id ?? null; }
    if (a.spec_ref) {
      if (!body.spec_id) throw new ToolError('spec_ref needs "spec" too.');
      const { spec } = await api.call('GET', `/specs/${linked.number}`, undefined, wsId);
      if (!specHasLine(spec.body, a.spec_ref)) throw new ToolError(`That line isn’t in the spec “${spec.title}”. Copy it from get_spec.`);
      body.spec_ref = a.spec_ref;
    }
    for (const k of Object.keys(body)) if (body[k] === undefined) delete body[k];
    const { ticket } = await api.call('POST', '/tickets', body, wsId);
    return `Created ${ticketLine(ticket, s.members, s.user.id)}\nLink: ${api.origin}/#/t/${ticket.number}?ws=${wsId}`;
  },

  async update_ticket(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const s = await api.session(wsId);
    const f = {};
    for (const k of ['title', 'status', 'kind', 'priority', 'repeat']) if (a[k] !== undefined) f[k] = a[k];
    if (a.description !== undefined) f.body = a.description;
    if (a.assignee !== undefined) f.assignee_id = findPerson(s.members, s.user.id, a.assignee);
    if (a.due_date !== undefined) f.due_date = !a.due_date || a.due_date === 'none' ? null : a.due_date;
    if (a.parent !== undefined) f.parent_number = a.parent || null;
    if (a.milestone !== undefined) f.milestone_id = (await findMilestone(api, wsId, a.milestone))?.id ?? null;
    if (a.spec !== undefined) f.spec_id = (await findSpec(api, wsId, a.spec))?.id ?? null;
    let result;
    if (a.add_tags || a.remove_tags) {
      await api.call('POST', '/tickets/bulk', { numbers: [a.number], set: {}, add_tags: a.add_tags || '', remove_tags: a.remove_tags || '' }, wsId);
    }
    if (Object.keys(f).length) result = await api.call('PATCH', `/tickets/${Number(a.number)}`, f, wsId);
    else result = await api.call('GET', `/tickets/${Number(a.number)}`, undefined, wsId);
    const t = result.ticket;
    const listed = (await api.call('GET', '/tickets?q=' + encodeURIComponent('#' + t.number), undefined, wsId)).tickets[0] || t;
    return `Updated ${ticketLine(listed, s.members, s.user.id)}${result.next ? `\nIt repeats: the next round is #${result.next.number}.` : ''}`;
  },

  async add_comment(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const { ticket } = await api.call('GET', `/tickets/${Number(a.number)}`, undefined, wsId);
    const r = await api.call('POST', '/comments', { parent_type: 'ticket', parent_id: ticket.id, body: a.text, status: a.status }, wsId);
    return `Commented on #${ticket.number} ${ticket.title}${a.status && a.status !== ticket.status ? ` and set it to ${a.status}` : ''}.`
      + (r.next ? ` It repeats: the next round is #${r.next.number}.` : '');
  },

  async link_tickets(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    await api.call('POST', `/tickets/${Number(a.number)}/links`, { kind: a.kind, number: a.other }, wsId);
    const words = { blocks: 'now blocks', blocked_by: 'is now blocked by', relates: 'is now related to', duplicates: 'is marked as a duplicate of (and closed)' };
    return `#${a.number} ${words[a.kind]} #${a.other}.`;
  },

  async my_work(api, a = {}) {
    const s = await api.session();
    const claude = String(a.for || '').toLowerCase() === 'claude';
    const { tickets, workspaces } = await api.call('GET', claude ? '/mywork?for=claude' : '/mywork');
    if (!tickets.length) return claude ? 'Nothing open is assigned to Claude.' : 'Nothing open is assigned to you.';
    const names = new Map(workspaces.map((w) => [w.id, w.name]));
    const today = new Date().toISOString().slice(0, 10);
    const out = [`${tickets.length} open ticket${tickets.length === 1 ? '' : 's'} assigned to ${claude ? 'Claude' : s.user.name}:`];
    let ws = null;
    const sorted = [...tickets].sort((x, y) => x.workspace_id - y.workspace_id);
    for (const t of sorted) {
      if (t.workspace_id !== ws) { ws = t.workspace_id; out.push('', `## ${names.get(ws)} (workspace id ${ws})`); }
      out.push(`${ticketLine(t, [], s.user.id)}${t.due_date && t.due_date < today ? ' · OVERDUE' : ''}`);
    }
    return out.join('\n');
  },

  async inbox(api, a) {
    const unread = a.unread_only !== false;
    const { items, unread: count } = await api.call('GET', `/inbox?limit=30${unread ? '&unread=1' : ''}`);
    if (!items.length) return unread ? 'No unread items in the inbox.' : 'The inbox is empty.';
    const words = { mention: 'mentioned you on', assigned: 'assigned you', comment: 'commented on', status: 'closed', test: '' };
    const lines = items.map((n) => {
      const who = n.actor_name || (n.kind === 'test' ? 'Bench' : 'GitHub');
      const what = n.number ? `#${n.number} ${n.title}` : n.title;
      return `- ${day(n.created_at)} ${n.read_at ? '' : '[unread] '}${who} ${words[n.kind] ?? n.kind} ${what} (${n.workspace_name})${n.excerpt ? `\n  > ${n.excerpt.replace(/\n/g, ' ')}` : ''}`;
    });
    if (a.mark_read) await api.call('POST', '/inbox/read', { ids: items.map((n) => n.id) });
    return `${count} unread.\n${lines.join('\n')}${a.mark_read ? '\n\n(Marked these as read.)' : ''}`;
  },

  async list_specs(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const s = await api.session(wsId);
    const { specs } = await api.call('GET', '/specs', undefined, wsId);
    const list = specs.filter((x) => a.include_archived || !x.archived_at);
    if (!list.length) return `No specs in ${s.workspace.name}.`;
    return `Specs in ${s.workspace.name}:\n` + list.map((x) => `- spec ${x.number}: ${x.title} [${x.status}, revision ${x.version}]${x.archived_at ? ' (archived)' : ''} · updated ${day(x.updated_at)}`).join('\n');
  },

  async get_spec(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const s = await api.session(wsId);
    const found = await findSpec(api, wsId, a.spec);
    if (!found) throw new ToolError('Which spec? Pass its number or title.');
    const d = await api.call('GET', `/specs/${found.number}`, undefined, wsId);
    const sp = d.spec;
    const lines = [`# ${sp.title}`, `Status: ${sp.status} · Revision ${sp.version} · Updated ${day(sp.updated_at)}`];
    const signed = d.signoffs.filter((x) => x.version === sp.version).map((x) => person(s.members, x.user_id, s.user.id));
    lines.push(`Signed off on this revision by: ${signed.join(', ') || 'nobody yet'}`);
    lines.push('', sp.body?.trim() || '(empty)');
    if (d.tickets.length) {
      lines.push('', '## Tickets', ...d.tickets.map((t) => `- #${t.number} [${t.status}] ${t.title}${t.spec_ref
        ? ` · from the line “${t.spec_ref.replace(/\s+/g, ' ').slice(0, 120)}”${specHasLine(sp.body, t.spec_ref) ? '' : ' (that line has since changed)'}` : ''}`));
    }
    if (d.demos.length) lines.push('', '## Demos', ...d.demos.map((x) => `- ${x.title} (${x.device})`));
    return lines.join('\n');
  },

  async create_spec(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const { spec } = await api.call('POST', '/specs', { title: a.title, body: a.body || '' }, wsId);
    return `Created spec ${spec.number}: ${spec.title} [draft, revision 1]. People sign it off in Bench.\nLink: ${api.origin}/#/specs/${spec.number}?ws=${wsId}`;
  },

  async update_spec(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const found = await findSpec(api, wsId, a.spec);
    if (!found) throw new ToolError('Which spec? Pass its number or title.');
    const { spec } = await api.call('GET', `/specs/${found.number}`, undefined, wsId);
    if (a.body !== undefined && a.edits?.length) throw new ToolError('Pass either "body" or "edits", not both.');
    const f = {};
    if (a.title !== undefined) f.title = a.title;
    if (a.body !== undefined) f.body = a.body;
    if (a.edits?.length) {
      let body = spec.body || '';
      for (const [i, e] of a.edits.entries()) {
        const find = String(e.find ?? '');
        if (!find) throw new ToolError(`Edit ${i + 1}: "find" is empty.`);
        const n = body.split(find).length - 1;
        if (n !== 1) throw new ToolError(`Edit ${i + 1}: "${find.slice(0, 60)}" appears ${n} times; it must appear exactly once. Include more surrounding text. Nothing was changed.`);
        body = body.replace(find, () => String(e.replace ?? ''));
      }
      f.body = body;
    }
    if (f.title !== undefined || f.body !== undefined) f.base_version = spec.version;
    if (a.status !== undefined) f.status = a.status;
    if (a.archived !== undefined) f.archived = a.archived;
    if (!Object.keys(f).length) throw new ToolError('Nothing to change: pass title, body, edits, status or archived.');
    const r = await api.call('PATCH', `/specs/${found.number}`, f, wsId);
    const sp = r.spec;
    const notes = [];
    if (sp.version !== spec.version) notes.push(`now revision ${sp.version}`);
    if (spec.status === 'agreed' && sp.status === 'review') notes.push('it was agreed, so it’s back in review for sign-off');
    if (a.archived !== undefined) notes.push(a.archived ? 'archived' : 'unarchived');
    return `Updated spec ${sp.number}: ${sp.title} [${sp.status}]${notes.length ? ` (${notes.join('; ')})` : ''}.\nLink: ${api.origin}/#/specs/${sp.number}?ws=${wsId}`;
  },

  async create_milestone(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const { milestone: m } = await api.call('POST', '/milestones', { title: a.title, goals: a.goals || '', due_date: a.due_date || null }, wsId);
    return `Created milestone ${m.number}: ${m.title}${m.due_date ? ` · target ${m.due_date}` : ''}.`;
  },

  async update_milestone(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const found = await findMilestone(api, wsId, a.milestone);
    if (!found) throw new ToolError('Which milestone? Pass its title or number.');
    const f = {};
    for (const k of ['title', 'goals', 'completed', 'archived']) if (a[k] !== undefined) f[k] = a[k];
    if (a.due_date !== undefined) f.due_date = !a.due_date || a.due_date === 'none' ? null : a.due_date;
    if (!Object.keys(f).length) throw new ToolError('Nothing to change.');
    const { milestone: m } = await api.call('PATCH', `/milestones/${found.number}`, f, wsId);
    const st = [m.completed_at && 'completed', m.archived_at && 'archived'].filter(Boolean);
    return `Updated milestone ${m.number}: ${m.title}${m.due_date ? ` · target ${m.due_date}` : ''}${st.length ? ` · ${st.join(', ')}` : ''}.`;
  },

  async list_milestones(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const s = await api.session(wsId);
    const { milestones } = await api.call('GET', '/milestones', undefined, wsId);
    const list = milestones.filter((x) => !x.archived_at);
    if (!list.length) return `No milestones in ${s.workspace.name}.`;
    return `Milestones in ${s.workspace.name}:\n` + list.map((x) => {
      const prog = x.total ? `${x.closed}/${x.total} tickets closed` : 'no tickets';
      return `- milestone ${x.number}: ${x.title}${x.due_date ? ` · target ${x.due_date}` : ''} · ${prog}${x.completed_at ? ' · completed' : ''}${x.goals ? `\n  Goals: ${x.goals.replace(/\n+/g, ' ').slice(0, 300)}` : ''}`;
    }).join('\n');
  },

  async recent_activity(api, a) {
    const wsId = await api.resolveWs(a.workspace);
    const s = await api.session(wsId);
    const { items } = await api.call('GET', '/activity', undefined, wsId);
    const limit = Math.min(60, a.limit || 25);
    if (!items.length) return `Nothing has happened in ${s.workspace.name} yet.`;
    return `Recent activity in ${s.workspace.name}:\n` + items.slice(0, limit).map((x) => {
      let data = {};
      try { data = x.data ? JSON.parse(x.data) : {}; } catch { /* ignore */ }
      const who = (x.user_id ? person(s.members, x.user_id, s.user.id) : 'GitHub') + (x.via ? ` via ${x.via}` : '');
      const what = x.target_type === 'ticket' && (x.ticket_number || data.number) ? `ticket #${x.ticket_number || data.number} ${x.title || ''}` : `${x.target_type} “${x.title || ''}”`;
      const detail = data.changes?.length ? ` (${describeChanges(data.changes, s.members)})` : data.excerpt ? `: “${data.excerpt.replace(/\n/g, ' ').slice(0, 120)}”` : '';
      const verbs = { commented: 'commented on', signed: 'signed off', unsigned: 'withdrew sign-off on', status: 'changed the status of', linked: 'linked GitHub to' };
      return `- ${x.created_at.slice(0, 16).replace('T', ' ')} ${who} ${verbs[x.verb] || x.verb} ${what}${detail}`;
    }).join('\n');
  },
};

// ---------- JSON-RPC over HTTP ----------

const rpcResult = (id, result) => ({ jsonrpc: '2.0', id, result });
const rpcError = (id, code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });

function unauthorized(origin, message = 'Sign in to Bench to use this connector') {
  return new Response(JSON.stringify(rpcError(null, -32001, message)), {
    status: 401,
    headers: {
      'content-type': 'application/json', ...CORS,
      'www-authenticate': `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource", scope="bench"`,
    },
  });
}

async function dispatch(msg, api) {
  const { id, method, params = {} } = msg;
  switch (method) {
    case 'initialize': {
      const asked = params.protocolVersion;
      return rpcResult(id, {
        protocolVersion: VERSIONS.includes(asked) ? asked : VERSIONS[0],
        capabilities: { tools: { listChanged: false } },
        serverInfo: { name: 'bench', title: 'Bench', version: '1.0.0' },
        instructions: INSTRUCTIONS,
      });
    }
    case 'ping': return rpcResult(id, {});
    case 'tools/list': return rpcResult(id, { tools: TOOLS });
    case 'tools/call': {
      const fn = handlers[params.name];
      if (!fn) return rpcError(id, -32602, `Unknown tool: ${params.name}`);
      try {
        const text = await fn(api, params.arguments || {});
        return rpcResult(id, { content: [{ type: 'text', text }] });
      } catch (e) {
        if (e instanceof ToolError) return rpcResult(id, { content: [{ type: 'text', text: e.message }], isError: true });
        console.error('mcp tool', params.name, e);
        api.report?.(e, params.name);
        return rpcResult(id, { content: [{ type: 'text', text: 'Bench hit an error: ' + (e?.message || e) }], isError: true });
      }
    }
    case 'resources/list': return rpcResult(id, { resources: [] });
    case 'prompts/list': return rpcResult(id, { prompts: [] });
    default:
      return rpcError(id, -32601, `Method not found: ${method}`);
  }
}

export async function handleMcp(request, env, ctx) {
  const url = new URL(request.url);
  if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: CORS });
  if (request.method !== 'POST') {
    return new Response(JSON.stringify(rpcError(null, -32000, 'Use POST')), { status: 405, headers: { 'content-type': 'application/json', allow: 'POST', ...CORS } });
  }
  await ensureSchema(env.DB);
  const key = request.headers.get('x-api-key');
  const bearer = (request.headers.get('authorization') || '').match(/^Bearer\s+(\S+)$/i);
  const token = key?.trim() || bearer?.[1];
  if (!token) return unauthorized(url.origin);

  let body;
  try { body = await request.json(); } catch {
    return new Response(JSON.stringify(rpcError(null, -32700, 'Parse error')), { status: 400, headers: { 'content-type': 'application/json', ...CORS } });
  }
  const api = makeApi(request, env, ctx, token);
  api.origin = url.origin;
  // Check the token once, up front, so a bad one gets a proper 401.
  try { await api.session(); } catch (e) { return unauthorized(url.origin, e.message); }

  const messages = Array.isArray(body) ? body : [body];
  const replies = [];
  for (const m of messages) {
    if (!m || m.jsonrpc !== '2.0' || typeof m.method !== 'string') { replies.push(rpcError(m?.id, -32600, 'Invalid request')); continue; }
    if (m.id === undefined || m.id === null) continue; // a notification: nothing to say back
    replies.push(await dispatch(m, api));
  }
  if (!replies.length) return new Response(null, { status: 202, headers: CORS });
  return new Response(JSON.stringify(Array.isArray(body) ? replies : replies[0]), {
    status: 200, headers: { 'content-type': 'application/json', 'cache-control': 'no-store', ...CORS },
  });
}
