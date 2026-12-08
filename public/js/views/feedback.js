// "Send feedback" in the top bar (under More on phones): a short form that sends a note to the
// operator of this Bench (env FEEDBACK_WORKSPACE_ID on the server).

import { html, useState } from 'preact';
import { api } from '../api.js';
import { ErrorNote, Modal, toast } from '../ui.js';

export function FeedbackModal({ onClose, user }) {
  const [message, setMessage] = useState('');
  const [shot, setShot] = useState(null);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const send = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const fd = new FormData();
      fd.append('message', message);
      fd.append('page_url', location.href);
      fd.append('meta', JSON.stringify({ viewport: `${innerWidth}×${innerHeight}`, dpr: devicePixelRatio, lang: navigator.language }));
      if (shot) fd.append('screenshot', shot, shot.name || 'screenshot.png');
      await api('/feedback', { method: 'POST', body: fd });
      onClose();
      toast('Thanks! Your feedback was sent.');
    } catch (err) { setError(err); setBusy(false); }
  };
  return html`<${Modal} title="Send feedback" onClose=${onClose}>
    <form class="form" onSubmit=${send}>
      <p class="muted small">Tell us what’s confusing, broken or missing. The page you’re on, your browser and your name and email (${user.name}, ${user.email}) are sent along.</p>
      <label class="field"><span class="field-label">Message</span>
        <textarea dir="auto" required autoFocus rows="5" maxlength="5000" value=${message} onInput=${(e) => setMessage(e.target.value)}></textarea></label>
      <label class="field"><span class="field-label">Screenshot (optional)</span>
        <input type="file" accept="image/png,image/jpeg,image/webp" onChange=${(e) => setShot(e.target.files[0] || null)} /></label>
      <${ErrorNote} error=${error} />
      <div class="form-actions"><button class="btn primary" disabled=${busy || !message.trim()}>Send</button>
        <button type="button" class="btn ghost" onClick=${onClose}>Cancel</button></div>
    </form>
  <//>`;
}
