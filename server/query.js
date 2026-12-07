// Lighthouse-style ticket search: free text plus key:value filters.
//
//   status:open  status:todo,doing  status:closed     (state: works too)
//   assignee:me  assignee:none  assignee:dana          (responsible: works too)
//   kind:feedback|bug|feature|task                     (type: works too)
//   tag:homepage  -tag:mobile                          (tagged: works too)
//   milestone:"Launch"  milestone:none   spec:4   spec:none
//   priority:high,urgent   by:me   due:overdue|soon|none   unread:yes
//   page:/brands   #12   sort:updated|created|oldest|priority|due|title
//   parent:12  parent:none  blocked:yes  repeat:yes  has:subtasks|files|links|github
//   due:2026-12  (a month)  due:2026-12-01..2026-12-31  (a range)
//
// A leading "-" negates a filter. Values with spaces go in quotes.

import { CLOSED, KINDS, OPEN, PRIORITIES, STATUSES, bad, likeEscape } from './util.js';

const STATUS_WORDS = {
  open: OPEN, closed: CLOSED, all: null,
  new: ['new'], untriaged: ['new'], triage: ['new'],
  todo: ['todo'], 'to-do': ['todo'],
  doing: ['doing'], progress: ['doing'], 'in-progress': ['doing'], wip: ['doing'],
  review: ['review'], done: ['done'], resolved: ['done'], fixed: ['done'],
  wontdo: ['wontdo'], wont: ['wontdo'], "won't": ['wontdo'], wontfix: ['wontdo'], invalid: ['wontdo'],
};

const KEY_ALIASES = {
  state: 'status', status: 'status', is: 'status',
  assignee: 'assignee', responsible: 'assignee', assigned: 'assignee', for: 'assignee',
  by: 'by', author: 'by', reporter: 'by', creator: 'by',
  kind: 'kind', type: 'kind',
  tag: 'tag', tagged: 'tag', tags: 'tag',
  milestone: 'milestone', ms: 'milestone',
  spec: 'spec', priority: 'priority', pri: 'priority',
  due: 'due', unread: 'unread', page: 'page', url: 'page', sort: 'sort', order: 'sort',
  parent: 'parent', sub: 'parent', blocked: 'blocked', repeat: 'repeat', recurring: 'repeat', has: 'has',
};

const BLOCKED = `EXISTS (SELECT 1 FROM ticket_links l JOIN tickets b ON b.id = l.from_id
  WHERE l.to_id = t.id AND l.kind = 'blocks' AND b.status NOT IN ('done','wontdo'))`;
const yes = (v) => !/^(no|false|0|none)$/i.test(v);

const SORTS = {
  updated: 't.updated_at DESC',
  created: 't.id DESC',
  newest: 't.id DESC',
  oldest: 't.id ASC',
  number: 't.number DESC',
  priority: `CASE t.priority WHEN 'urgent' THEN 0 WHEN 'high' THEN 1 WHEN 'normal' THEN 2 ELSE 3 END, t.updated_at DESC`,
  due: 't.due_date IS NULL, t.due_date ASC, t.id DESC',
  title: 't.title COLLATE NOCASE ASC',
};

export function tokenize(q) {
  const out = [];
  const re = /(-)?([a-z_]+):(?:"([^"]*)"|(\S+))|"([^"]*)"|(\S+)/gi;
  let m;
  while ((m = re.exec(q || ''))) {
    if (m[2]) out.push({ neg: !!m[1], key: m[2].toLowerCase(), value: m[3] ?? m[4] ?? '', raw: m[0] });
    else out.push({ text: m[5] ?? m[6] });
  }
  return out;
}

const list = (v) => String(v).toLowerCase().split(',').map((s) => s.trim()).filter(Boolean);

// D1 takes at most 100 bound parameters per query and an expression 100 levels deep.
// A plain word uses 4 parameters and the query around it up to 4, so 20 terms is
// 84 at most; each comma value of the filters below counts as a term of its own.
const MAX_TERMS = 20;
const MULTI = new Set(['tag', 'assignee', 'by', 'has']);
const TOO_LONG = 'That search has too many words. Try a shorter one.';

function matchUsers(users, me, value) {
  const ids = [];
  let none = false;
  for (const v of list(value)) {
    if (v === 'me') ids.push(me);
    else if (v === 'none' || v === 'nobody' || v === 'unassigned') none = true;
    else
      for (const u of users) {
        const name = u.name.toLowerCase();
        if (name.startsWith(v) || name.split(/\s+/).some((p) => p.startsWith(v)) || u.email.toLowerCase().startsWith(v)) ids.push(u.id);
      }
  }
  return { ids: [...new Set(ids)], none };
}

// Returns { where: string[], params: any[], order: string }
// `today` (YYYY-MM-DD, already checked) is the date the due: filters count from.
export function parseQuery(q, { me, users, today = new Date().toISOString().slice(0, 10) }) {
  const where = [];
  const params = [];
  let order = null;

  const add = (neg, clause, ...p) => {
    where.push(neg ? `NOT (${clause})` : `(${clause})`);
    params.push(...p);
  };
  const inList = (col, values) => `${col} IN (${values.map(() => '?').join(',')})`;

  const tokens = tokenize(q);
  let terms = 0;
  for (const tok of tokens) terms += MULTI.has(KEY_ALIASES[tok.key]) ? Math.max(1, list(tok.value).length) : 1;
  if (terms > MAX_TERMS) throw bad(TOO_LONG);

  for (const tok of tokens) {
    if (tok.text !== undefined) {
      const ids = tok.text.match(/^#(\d+)$/);
      if (ids) { add(false, 't.number = ?', Number(ids[1])); continue; }
      const like = `%${likeEscape(tok.text)}%`;
      add(false, `t.title LIKE ? ESCAPE '\\' OR t.body LIKE ? ESCAPE '\\' OR t.tags LIKE ? ESCAPE '\\' OR t.page_url LIKE ? ESCAPE '\\'`, like, like, like, like);
      continue;
    }
    const key = KEY_ALIASES[tok.key];
    const val = tok.value;
    if (!key) {
      // Unknown key: search for the whole thing as text (e.g. a pasted URL).
      const like = `%${likeEscape(tok.raw)}%`;
      add(false, `t.title LIKE ? ESCAPE '\\' OR t.body LIKE ? ESCAPE '\\' OR t.page_url LIKE ? ESCAPE '\\'`, like, like, like);
      continue;
    }
    switch (key) {
      case 'status': {
        // is:blocked / is:subtask / is:recurring read naturally, so allow them.
        const lv = val.toLowerCase();
        if (lv === 'blocked') { add(tok.neg, BLOCKED); break; }
        if (lv === 'subtask') { add(tok.neg, 't.parent_id IS NOT NULL'); break; }
        if (lv === 'recurring' || lv === 'repeating') { add(tok.neg, `t.repeat != ''`); break; }
        let values = [];
        let isAll = false;
        for (const v of list(val)) {
          if (STATUS_WORDS[v] === null) isAll = true;
          else if (STATUS_WORDS[v]) values.push(...STATUS_WORDS[v]);
        }
        if (isAll) break;
        values = [...new Set(values)].filter((s) => STATUSES.includes(s));
        if (values.length) add(tok.neg, inList('t.status', values), ...values);
        break;
      }
      case 'kind': {
        const values = list(val).map((v) => (v === 'features' ? 'feature' : v.replace(/s$/, ''))).filter((v) => KINDS.includes(v));
        if (values.length) add(tok.neg, inList('t.kind', values), ...values);
        break;
      }
      case 'priority': {
        const values = list(val).filter((v) => PRIORITIES.includes(v));
        if (values.length) add(tok.neg, inList('t.priority', values), ...values);
        break;
      }
      case 'assignee':
      case 'by': {
        const col = key === 'assignee' ? 't.assignee_id' : 't.created_by';
        const { ids, none } = matchUsers(users, me, val);
        const parts = [];
        if (ids.length) parts.push(inList(col, ids));
        if (none) parts.push(`${col} IS NULL`);
        if (!parts.length) parts.push('0'); // nobody matched
        add(tok.neg, parts.join(' OR '), ...ids);
        break;
      }
      case 'tag': {
        const tags = list(val).map((t) => t.replace(/^#/, ''));
        if (!tags.length) break;
        add(tok.neg, tags.map(() => `(' ' || t.tags || ' ') LIKE ? ESCAPE '\\'`).join(' OR '), ...tags.map((t) => `% ${likeEscape(t)} %`));
        break;
      }
      case 'milestone':
      case 'spec': {
        const col = key === 'milestone' ? 't.milestone_id' : 't.spec_id';
        const table = key === 'milestone' ? 'milestones' : 'specs';
        const v = val.trim();
        if (/^(none|no|null)$/i.test(v)) add(tok.neg, `${col} IS NULL`);
        else if (/^(any|yes)$/i.test(v)) add(tok.neg, `${col} IS NOT NULL`);
        else if (/^\d+$/.test(v)) add(tok.neg, `${col} IN (SELECT id FROM ${table} WHERE workspace_id = t.workspace_id AND number = ?)`, Number(v));
        else add(tok.neg, `${col} IN (SELECT id FROM ${table} WHERE workspace_id = t.workspace_id AND title LIKE ? ESCAPE '\\')`, `%${likeEscape(v)}%`);
        break;
      }
      case 'due': {
        const v = val.toLowerCase();
        const open = `t.status IN ('new','todo','doing','review')`;
        if (v === 'overdue') add(tok.neg, `t.due_date < ? AND ${open}`, today);
        else if (v === 'soon' || v === 'week') add(tok.neg, `t.due_date BETWEEN ? AND date(?, '+7 day')`, today, today);
        else if (v === 'today') add(tok.neg, `t.due_date = ?`, today);
        else if (v === 'none') add(tok.neg, `t.due_date IS NULL`);
        else if (v === 'any' || v === 'yes') add(tok.neg, `t.due_date IS NOT NULL`);
        else if (/^\d{4}-\d{2}$/.test(v)) add(tok.neg, `substr(t.due_date, 1, 7) = ?`, v);
        else if (/^\d{4}-\d{2}-\d{2}$/.test(v)) add(tok.neg, `t.due_date = ?`, v);
        else {
          const r = v.match(/^(\d{4}-\d{2}-\d{2})\.\.(\d{4}-\d{2}-\d{2})$/);
          if (r) add(tok.neg, `t.due_date BETWEEN ? AND ?`, r[1], r[2]);
        }
        break;
      }
      case 'parent': {
        const v = val.replace(/^#/, '').toLowerCase();
        if (/^(none|no|top)$/.test(v)) add(tok.neg, 't.parent_id IS NULL');
        else if (/^(any|yes)$/.test(v)) add(tok.neg, 't.parent_id IS NOT NULL');
        else if (/^\d+$/.test(v)) add(tok.neg, `t.parent_id IN (SELECT p.id FROM tickets p WHERE p.workspace_id = t.workspace_id AND p.number = ?)`, Number(v));
        break;
      }
      case 'blocked':
        add(tok.neg !== !yes(val), BLOCKED);
        break;
      case 'repeat':
        add(tok.neg !== !yes(val), `t.repeat != ''`);
        break;
      case 'has': {
        const map = {
          subtasks: 'EXISTS (SELECT 1 FROM tickets s WHERE s.parent_id = t.id)',
          files: `EXISTS (SELECT 1 FROM files f WHERE f.parent_type = 'ticket' AND f.parent_id = t.id)`,
          screens: `EXISTS (SELECT 1 FROM files f WHERE f.parent_type = 'ticket' AND f.parent_id = t.id)`,
          links: 'EXISTS (SELECT 1 FROM ticket_links l WHERE l.from_id = t.id OR l.to_id = t.id)',
          github: 'EXISTS (SELECT 1 FROM ticket_refs g WHERE g.ticket_id = t.id)',
          due: 't.due_date IS NOT NULL',
        };
        for (const v of list(val)) if (map[v]) add(tok.neg, map[v]);
        break;
      }
      case 'unread': {
        const clause = `t.updated_by IS NOT ? AND (r.read_at IS NULL OR r.read_at < t.updated_at)`;
        add(/^(no|false|0)$/i.test(val) !== tok.neg, clause, me);
        break;
      }
      case 'page':
        add(tok.neg, `t.page_url LIKE ? ESCAPE '\\'`, `%${likeEscape(val)}%`);
        break;
      case 'sort': {
        const v = val.toLowerCase().replace(/^-/, '');
        if (SORTS[v]) order = SORTS[v];
        break;
      }
    }
  }
  if (params.length > 90) throw bad(TOO_LONG); // assignee:a can match many people
  return { where, params, order };
}

export function sortKey(q) {
  for (const tok of tokenize(q)) if (tok.key && KEY_ALIASES[tok.key] === 'sort') return tok.value.toLowerCase();
  return null;
}

export const DEFAULT_ORDER = SORTS.updated;
