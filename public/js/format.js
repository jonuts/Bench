// Labels and formatting shared across the app.

export const STATUSES = [
  { id: 'new', label: 'New', hint: 'Not triaged yet' },
  { id: 'todo', label: 'To do', hint: 'Agreed, not started' },
  { id: 'doing', label: 'Doing', hint: 'Someone is on it' },
  { id: 'review', label: 'Review', hint: 'Ready to check' },
  { id: 'done', label: 'Done', hint: 'Finished' },
  { id: 'wontdo', label: 'Won’t do', hint: 'Closed without doing it' },
];
export const BOARD_STATUSES = ['new', 'todo', 'doing', 'review', 'done'];
export const OPEN = ['new', 'todo', 'doing', 'review'];
export const isClosed = (s) => s === 'done' || s === 'wontdo';

export const KINDS = [
  { id: 'feedback', label: 'Feedback', icon: 'megaphone' },
  { id: 'bug', label: 'Bug', icon: 'bug' },
  { id: 'feature', label: 'Feature', icon: 'sparkles' },
  { id: 'task', label: 'Task', icon: 'square-check' },
];
export const PRIORITIES = [
  { id: 'urgent', label: 'Urgent' },
  { id: 'high', label: 'High' },
  { id: 'normal', label: 'Normal' },
  { id: 'low', label: 'Low' },
];
export const SPEC_STATUSES = [
  { id: 'draft', label: 'Draft' },
  { id: 'review', label: 'In review' },
  { id: 'agreed', label: 'Agreed' },
  { id: 'shipped', label: 'Shipped' },
];

const find = (list, id) => list.find((x) => x.id === id);
export const statusLabel = (id) => find(STATUSES, id)?.label || id;
export const kindOf = (id) => find(KINDS, id) || KINDS[3];
export const priorityLabel = (id) => find(PRIORITIES, id)?.label || id;
export const specStatusLabel = (id) => find(SPEC_STATUSES, id)?.label || id;

export function ago(iso) {
  if (!iso) return '';
  const t = Date.parse(iso);
  const s = Math.round((Date.now() - t) / 1000);
  if (s < 45) return 'just now';
  if (s < 3600) return `${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  if (s < 86400 * 2) return 'yesterday';
  if (s < 86400 * 7) return `${Math.floor(s / 86400)} days ago`;
  return shortDate(iso);
}

export function shortDate(iso) {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? iso + 'T12:00:00' : iso);
  const sameYear = d.getFullYear() === new Date().getFullYear();
  return d.toLocaleDateString(undefined, { day: 'numeric', month: 'short', ...(sameYear ? {} : { year: 'numeric' }) });
}

export function fullDate(iso) {
  if (!iso) return '';
  return new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
}

export function dayLabel(iso) {
  const d = new Date(iso);
  const today = new Date();
  const y = new Date(Date.now() - 864e5);
  if (d.toDateString() === today.toDateString()) return 'Today';
  if (d.toDateString() === y.toDateString()) return 'Yesterday';
  return d.toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long' });
}

// Today in the person's own time zone, YYYY-MM-DD. The server gets it too (api.js).
export const localToday = (d = new Date()) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;

export function dueInfo(due, status) {
  if (!due) return null;
  const today = localToday();
  const overdue = due < today && !isClosed(status);
  return { label: due === today ? 'Due today' : `Due ${shortDate(due)}`, overdue, today: due === today };
}

const THINGS = ['Nothing', 'One thing', 'Two things', 'Three things', 'Four things', 'Five things', 'Six things',
  'Seven things', 'Eight things', 'Nine things', 'Ten things', 'Eleven things', 'Twelve things'];

// The inbox headline: "Three things for you", "All caught up" at zero.
export const forYou = (n) => (n ? `${THINGS[n] || n + ' things'} for you` : 'All caught up');

// The tickets page headline: how many are in Doing, then open, due this week and overdue
// (zero parts left out). The week ends on Saturday, as in the calendar.
export function benchHeadline(tickets, now = new Date()) {
  const today = localToday(now);
  const end = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 6 - now.getDay());
  const weekEnd = localToday(end);
  const open = tickets.filter((t) => OPEN.includes(t.status));
  const doing = open.filter((t) => t.status === 'doing').length;
  const week = open.filter((t) => t.due_date && t.due_date >= today && t.due_date <= weekEnd).length;
  const overdue = open.filter((t) => t.due_date && t.due_date < today).length;
  const sub = [`${open.length} open`, week && `${week} due this week`, overdue && `${overdue} overdue`].filter(Boolean).join(', ');
  return { title: `${THINGS[doing] || doing + ' things'} on the bench`, sub };
}

// True when the first letter is Hebrew or Arabic (digits, bullets and spaces before it don't count).
export const startsRtl = (text) => /^[^A-Za-z\u0590-\u08FF]*[\u0590-\u08FF]/.test(text);

export function bytes(n) {
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${Math.round(n / 1024)} KB`;
  return `${(n / 1024 / 1024).toFixed(1)} MB`;
}

export function initials(name = '') {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (!parts.length) return '?';
  return (parts[0][0] + (parts.length > 1 ? parts[parts.length - 1][0] : '')).toUpperCase();
}

export const plural = (n, one, many = one + 's') => `${n} ${n === 1 ? one : many}`;

// Pull quick-add tokens out of a title: "Header wraps kind:bug tag:brands"
export function parseQuickAdd(text) {
  const out = { title: '' };
  const rest = [];
  for (const word of text.split(/\s+/)) {
    const m = word.match(/^(kind|type|tag|tags|priority|pri|status|assignee|due):(.+)$/i);
    if (!m) { rest.push(word); continue; }
    const key = m[1].toLowerCase();
    const val = m[2].toLowerCase();
    if ((key === 'kind' || key === 'type') && KINDS.some((k) => k.id === val)) out.kind = val;
    else if (key === 'tag' || key === 'tags') out.tags = [out.tags, val.replace(/,/g, ' ')].filter(Boolean).join(' ');
    else if ((key === 'priority' || key === 'pri') && PRIORITIES.some((p) => p.id === val)) out.priority = val;
    else if (key === 'status' && STATUSES.some((s) => s.id === val)) out.status = val;
    else if (key === 'assignee') out.assignee = val;
    else if (key === 'due' && /^\d{4}-\d{2}-\d{2}$/.test(val)) out.due_date = val;
    else rest.push(word);
  }
  out.title = rest.join(' ').trim();
  return out;
}

export function stripStatus(q) {
  return (q || '').replace(/(^|\s)-?(status|state|is):\S+/gi, ' ').replace(/\s+/g, ' ').trim();
}

// Loose form of a spec line for matching a ticket to the line it came from.
// Same as specKey/specHasLine in server/util.js; keep them in step.
export function specKey(s) {
  return String(s || '')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\]\([^)]*\)/g, ']')
    .replace(/^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s+)?/gm, '')
    .replace(/^\s*#{1,6}\s+/gm, '')
    .replace(/^\s*>\s?/gm, '')
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, ' ')
    .trim();
}
export function specHasLine(body, ref) {
  const k = specKey(ref);
  return !k || ` ${specKey(body)} `.includes(` ${k} `);
}
