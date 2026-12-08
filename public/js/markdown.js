// Markdown → safe HTML. "#12" becomes a link to ticket 12, and every block
// gets dir="auto" so Hebrew paragraphs read right-to-left on their own.

import DOMPurify from 'dompurify';
import { marked } from 'marked';
import { startsRtl } from './format.js';
import { getState } from './store.js';

// "@dana" → highlighted if it names someone in this workspace.
function mentioned(word) {
  const w = word.toLowerCase();
  return (getState().session?.members || []).find((u) => {
    const name = u.name.toLowerCase();
    return w === name.split(/\s+/)[0] || w === name.replace(/\s+/g, '') || w === u.email.toLowerCase().split('@')[0];
  });
}

// Raw HTML isn't supported in tickets or comments: "List<String>" or "<b>" should
// read as typed, not be swallowed or turned into markup. (DOMPurify below stays as
// a second line of defence.) Backticks and code blocks already show tags literally.
const escapeHtml = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));

marked.use({
  gfm: true,
  breaks: true,
  renderer: {
    html(token) { return escapeHtml(typeof token === 'string' ? token : token.text); },
  },
  extensions: [
    {
      name: 'ticketRef',
      level: 'inline',
      start(src) {
        const m = src.match(/(^|[\s(])#\d/);
        if (!m) return undefined;
        return m.index + m[1].length;
      },
      tokenizer(src) {
        const m = /^#(\d{1,7})\b/.exec(src);
        if (m) return { type: 'ticketRef', raw: m[0], id: m[1] };
        return undefined;
      },
      renderer(t) {
        return `<a href="#/t/${t.id}" class="tref">#${t.id}</a>`;
      },
    },
    {
      name: 'mention',
      level: 'inline',
      start(src) {
        const m = src.match(/(^|[^\p{L}\p{N}_.@])@[\p{L}\p{N}]/u);
        if (!m) return undefined;
        return m.index + m[1].length;
      },
      tokenizer(src) {
        const m = /^@([\p{L}\p{N}_.-]{2,40})/u.exec(src);
        if (!m) return undefined;
        const word = m[1].replace(/[.-]+$/, '');
        const u = mentioned(word);
        if (!u) return undefined;
        return { type: 'mention', raw: '@' + word, name: u.name, mine: u.id === getState().session?.user?.id };
      },
      renderer(t) {
        const esc = (s) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
        return `<span class="mention${t.mine ? ' me' : ''}" title="${esc(t.name)}">${esc(t.raw)}</span>`;
      },
    },
  ],
});

const BLOCKS = new Set(['P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'TD', 'TH', 'DD', 'DT']);

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (BLOCKS.has(node.nodeName)) node.setAttribute('dir', 'auto');
  // dir="auto" on a list skips its items (they carry their own dir), so decide from the first letter:
  // a Hebrew or Arabic list gets its indent and bullets on the right.
  if ((node.nodeName === 'UL' || node.nodeName === 'OL') && startsRtl(node.textContent)) node.setAttribute('dir', 'rtl');
  if (node.nodeName === 'A') {
    const href = node.getAttribute('href') || '';
    if (/^https?:/i.test(href)) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  }
  if (node.nodeName === 'IMG') node.setAttribute('loading', 'lazy');
  // File and demo numbers belong to a workspace, so their addresses have to say which.
  const ws = getState().session?.workspace?.id;
  for (const attr of ['src', 'href']) {
    const v = node.getAttribute(attr) || '';
    if (ws && /^\/api\/(files|demos)\/\d+/.test(v) && !/[?&]ws=/.test(v)) node.setAttribute(attr, `${v}${v.includes('?') ? '&' : '?'}ws=${ws}`);
  }
});

export function renderMarkdown(src) {
  const html = marked.parse(String(src || ''));
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target'] });
}
