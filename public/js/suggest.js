// Autocomplete for the ticket search box: "pri" → "priority:", then values after the colon.
// Pure functions so they can be tested without a browser.

const KEYS = ['status', 'assignee', 'kind', 'priority', 'tag', 'milestone', 'spec', 'due', 'by', 'is', 'has', 'unread', 'parent', 'repeat', 'page', 'sort'];
const FIXED = {
  status: ['open', 'closed', 'new', 'todo', 'doing', 'review', 'done', 'wontdo'],
  kind: ['feedback', 'bug', 'feature', 'task'],
  priority: ['urgent', 'high', 'normal', 'low'],
  due: ['overdue', 'soon', 'today', 'none'],
  has: ['github', 'subtasks', 'files', 'links', 'due'],
  is: ['blocked', 'open', 'closed'],
  unread: ['yes', 'no'],
  repeat: ['yes', 'no'],
  spec: ['none'],
  parent: ['none'],
  sort: ['priority', 'updated', 'created', 'oldest', 'due', 'title'],
};
const ALIAS = { state: 'status', pri: 'priority', type: 'kind', ms: 'milestone', tags: 'tag', author: 'by', for: 'assignee', assigned: 'assignee' };

const quote = (v) => (/\s/.test(v) ? `"${v}"` : v);

// ctx: { members: [names], milestones: [titles], tags: [names] }
function valuesFor(key, ctx) {
  if (key === 'assignee' || key === 'by') {
    const names = (ctx.members || []).map((n) => n.split(/\s+/)[0].toLowerCase());
    return ['me', ...(key === 'assignee' ? ['none'] : []), ...names];
  }
  if (key === 'milestone') return [...(ctx.milestones || []).map(quote), 'none'];
  if (key === 'tag') return ctx.tags || [];
  return FIXED[key] || [];
}

// What can be completed at the caret? Returns { start, end, options } or null.
// `start..end` is the part of the text that an option replaces.
export function suggest(text, caret, ctx = {}) {
  const before = text.slice(0, caret);
  const tokStart = before.search(/\S*$/);
  const tok = before.slice(tokStart);
  if (!tok || /^["#]/.test(tok.replace(/^-/, '')) && !tok.includes(':')) return null;
  if (((tok.match(/"/g) || []).length) % 2) return null; // inside a quoted value
  const neg = tok.startsWith('-') ? 1 : 0;
  const colon = tok.indexOf(':');
  if (colon < 0) {
    const word = tok.slice(neg).toLowerCase();
    if (!word) return null;
    const options = KEYS.filter((k) => k.startsWith(word) && k !== word).map((k) => k + ':');
    for (const [a, k] of Object.entries(ALIAS)) if (a.startsWith(word) && !k.startsWith(word) && !options.includes(k + ':')) options.push(k + ':');
    return options.length ? { start: tokStart + neg, end: caret, options } : null;
  }
  const rawKey = tok.slice(neg, colon).toLowerCase();
  const key = ALIAS[rawKey] || rawKey;
  const valStart = tokStart + colon + 1;
  const afterColon = tok.slice(colon + 1);
  const lastComma = afterColon.lastIndexOf(',');
  const partStart = valStart + lastComma + 1;
  const part = afterColon.slice(lastComma + 1);
  const used = afterColon.slice(0, lastComma + 1).split(',').filter(Boolean).map((v) => v.toLowerCase());
  const options = valuesFor(key, ctx).filter((v) => {
    const lv = v.replace(/^"/, '').toLowerCase();
    return lv.startsWith(part.replace(/^"/, '').toLowerCase()) && lv !== part.toLowerCase() && !used.includes(lv);
  });
  return options.length ? { start: partStart, end: caret, options } : null;
}

// Apply an option. Completing a key ("priority:") leaves the caret right after the colon so values
// follow; completing a value adds a space unless the caller is picking several values with commas.
export function apply(text, s, option) {
  const insert = option;
  const next = text.slice(0, s.start) + insert + text.slice(s.end);
  return { text: next, caret: s.start + insert.length };
}
