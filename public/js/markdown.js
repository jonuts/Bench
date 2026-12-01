// Markdown → safe HTML. "#12" becomes a link to ticket 12, and every block
// gets dir="auto" so Hebrew paragraphs read right-to-left on their own.

import DOMPurify from 'dompurify';
import { marked } from 'marked';

marked.use({
  gfm: true,
  breaks: true,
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
  ],
});

const BLOCKS = new Set(['P', 'LI', 'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'BLOCKQUOTE', 'TD', 'TH', 'DD', 'DT']);

DOMPurify.addHook('afterSanitizeAttributes', (node) => {
  if (BLOCKS.has(node.nodeName)) node.setAttribute('dir', 'auto');
  if (node.nodeName === 'A') {
    const href = node.getAttribute('href') || '';
    if (/^https?:/i.test(href)) {
      node.setAttribute('target', '_blank');
      node.setAttribute('rel', 'noopener noreferrer');
    }
  }
  if (node.nodeName === 'IMG') node.setAttribute('loading', 'lazy');
});

export function renderMarkdown(src) {
  const html = marked.parse(String(src || ''));
  return DOMPurify.sanitize(html, { ADD_ATTR: ['target'] });
}
