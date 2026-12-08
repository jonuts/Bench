// What signed-out visitors see at /, plus the "not found" and "something broke" pages.

import { html, useEffect, useErrorBoundary } from 'preact';
import { reportError } from '../errors.js';
import { Dial, Icon } from '../ui.js';

export const CONTACT = 'bench@toranify.com';

export function SiteFooter({ class: cls = '' }) {
  return html`<footer class=${'site-foot ' + cls}>
    <a href="/policy">Privacy policy</a><a href="/tos">Terms of service</a>
    <a href=${'mailto:' + CONTACT}>${CONTACT}</a>
    <span>© 2026 HoneyTech Solutions, Israel</span>
  </footer>`;
}

const FEATURES = [
  ['list-todo', 'Tickets', 'Bugs, features and tasks with a status, an owner and a due date. Boards, lists and a calendar, and search that reads like a sentence.'],
  ['file-text', 'Specs', 'Write down what you are building, get a sign-off, then turn each line into a ticket that stays linked to it.'],
  ['image', 'Demos and screens', 'Paste a screenshot or share a small demo, draw on it, and keep the conversation next to the thing it is about.'],
  ['sparkles', 'A Claude connector', 'Connect Claude to your workspace. It can read specs, pick up tickets you assign to it and report back in comments.'],
];

// A picture of a board for the hero: illustration only, so hidden from screen readers and not clickable.
const SAMPLE = [
  ['todo', 'To do', ['Show lug-to-lug and case thickness', 'Write the About page']],
  ['doing', 'Doing', ['Import drops brands with no Instagram', 'Ask brands for press kits']],
  ['review', 'In review', ['Price shows two currencies']],
];

export function LandingPage() {
  useEffect(() => { document.title = 'Bench: a small, calm project tracker'; }, []);
  return html`<div class="landing">
    <header class="land-top">
      <a class="land-brand" href="/"><strong>Bench</strong></a>
      <nav><a class="btn ghost" href="#/login">Sign in</a><a class="btn primary" href="#/signup">Sign up</a></nav>
    </header>
    <main class="land-main" id="main">
      <section class="land-hero">
        <div class="land-copy">
          <h1>A small, calm project tracker for small teams.</h1>
          <p class="land-lead">Tickets, specs, demos and screens in one quiet place, so a handful of people can keep track of what they are making without a heavy tool in the way.</p>
          <p class="land-cta"><a class="btn primary big" href="#/signup">Sign up</a><a class="btn big" href="#/login">Sign in</a></p>
        </div>
        <div class="land-board" aria-hidden="true">
          ${SAMPLE.map(([s, name, cards]) => html`<div class=${s === 'doing' ? 'col lit' : 'col'} key=${s}>
            <div class="col-head"><${Dial} status=${s} /><span class="col-name">${name}</span><span class="count">${cards.length}</span></div>
            <div class="col-body">${cards.map((t) => html`<div class="card" key=${t}>${t}</div>`)}</div></div>`)}
        </div>
      </section>
      <section class="land-features" aria-label="What is in Bench">
        ${FEATURES.map(([icon, title, text]) => html`<div class="land-feature" key=${title}>
          <${Icon} name=${icon} size=${20} /><h2>${title}</h2><p>${text}</p></div>`)}
      </section>
    </main>
    <${SiteFooter} />
  </div>`;
}

const homeHref = (signedIn) => (signedIn ? '#/tickets' : '/');

export function NotFound({ signedIn = false, what = 'page' }) {
  useEffect(() => { document.title = 'Not found · Bench'; }, []);
  return html`<div class="notfound">
    <${Icon} name="search" size=${26} />
    <h1>We can’t find that ${what}</h1>
    <p>The link may be old or mistyped, or it may have been deleted. If you think it should be here, write to <a href=${'mailto:' + CONTACT}>${CONTACT}</a>.</p>
    <p><a class="btn primary" href=${homeHref(signedIn)}>${signedIn ? 'Back to your tickets' : 'Go to Bench'}</a></p>
  </div>`;
}

function Crashed({ signedIn, retry }) {
  return html`<div class="notfound">
    <${Icon} name="triangle-alert" size=${26} />
    <h1>Something went wrong</h1>
    <p>Bench hit a problem it didn’t expect. We’ve been told about it. Reloading usually helps; if it keeps happening, write to <a href=${'mailto:' + CONTACT}>${CONTACT}</a>.</p>
    <p class="notfound-actions"><button class="btn primary" onClick=${() => location.reload()}>Reload</button>
      <a class="btn" href=${homeHref(signedIn)} onClick=${retry}>${signedIn ? 'Back to your tickets' : 'Go to Bench'}</a></p>
  </div>`;
}

// Catches errors while drawing a page. Give it a key that changes with the route so
// moving elsewhere clears it. `full` is for the outermost one, which has no app around it.
export function Boundary({ signedIn, full, children }) {
  const [err, reset] = useErrorBoundary((e) => reportError(e && e.message, e && e.stack));
  if (!err) return children;
  const inner = html`<${Crashed} signedIn=${signedIn} retry=${reset} />`;
  return full ? html`<div class="auth"><div class="auth-card">${inner}</div><${SiteFooter} class="auth-legal" /></div>` : html`<div class="page">${inner}</div>`;
}
