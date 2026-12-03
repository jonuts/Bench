// A short, copy-and-paste page for adding Bench to Claude (#/connect-claude).

import { html, useEffect } from 'preact';
import { Icon, copyText } from '../ui.js';

export function ConnectClaudePage() {
  // Derived from where the app is served, so it follows the custom domain.
  const url = `${location.origin}/mcp`;
  useEffect(() => { document.title = 'Connect Claude · Bench'; }, []);
  return html`<div class="page connect-page">
    <header class="page-head"><h1>Connect Claude</h1></header>
    <p class="page-lead">Add Bench to Claude once, then ask it about your tickets, specs and milestones.</p>
    <div class="claude-url"><span class="field-label">Connector URL</span>
      <div class="link-box"><input readonly aria-label="Connector URL" value=${url} onFocus=${(e) => e.target.select()} />
        <button class="btn small" onClick=${() => copyText(url, 'URL copied')}><${Icon} name="copy" size=${14} /> Copy</button></div></div>
    <ol class="connect-steps">
      <li>In Claude on the web or desktop, open <strong>Settings → Connectors</strong>.</li>
      <li>Choose <strong>Add custom connector</strong>.</li>
      <li>Paste the URL above, name it <strong>Bench</strong>, and add it.</li>
      <li>Click <strong>Connect</strong>, sign in to Bench if asked, and choose <strong>Allow</strong>.</li>
    </ol>
    <h2 class="sub-h">What Claude can do</h2>
    <p>Claude can read and write tickets, comments, specs and milestones, as you. Everything it does shows “via Claude” in the activity feed. It can’t sign off a spec or mark it agreed; that stays with people. It can’t change your password, settings or members.</p>
    <h2 class="sub-h">Disconnect</h2>
    <p>Go to <a href="#/settings?s=claude">Settings → Claude</a> and choose <strong>Disconnect</strong>. Claude loses access straight away. You can also remove the connector in Claude’s own settings.</p>
  </div>`;
}
