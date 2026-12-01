// First-run setup, sign in, and invite / password-reset links.

import { html, useEffect, useState } from 'preact';
import { get, post } from '../api.js';
import { go, setState } from '../store.js';
import { ErrorNote, Loading, Logo } from '../ui.js';

function AuthCard({ title, lead, children }) {
  return html`<div class="auth">
    <div class="auth-card">
      <div class="auth-brand"><${Logo} size=${34} /><strong>Bench</strong></div>
      <h1>${title}</h1>
      ${lead && html`<p class="lead">${lead}</p>`}
      ${children}
    </div>
  </div>`;
}

function useForm(initial) {
  const [v, setV] = useState(initial);
  const bind = (k) => ({ value: v[k], onInput: (e) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return [v, bind];
}

export function SetupPage() {
  const [v, bind] = useForm({ name: '', email: '', password: '', workspace_name: 'Lug to Lug', site_url: 'https://microbrands.store' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.title = 'Set up Bench'; }, []);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await post('/setup', v);
      setState({ session: s, needsSetup: false });
      go('/tickets?q=status%3Aopen', { replace: true });
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  return html`<${AuthCard} title="Set up Bench" lead="You’re the first one here, so this creates the owner account. Afterwards you can invite your partner from Settings.">
    <form class="form" onSubmit=${submit}>
      <label class="field"><span class="field-label">Your name</span><input autocomplete="name" required ...${bind('name')} /></label>
      <label class="field"><span class="field-label">Email</span><input type="email" autocomplete="email" required ...${bind('email')} /></label>
      <label class="field"><span class="field-label">Password</span><input type="password" autocomplete="new-password" minLength="8" required ...${bind('password')} />
        <span class="hint">At least 8 characters.</span></label>
      <div class="field-grid">
        <label class="field"><span class="field-label">Workspace name</span><input required ...${bind('workspace_name')} /></label>
        <label class="field"><span class="field-label">Your site</span><input type="url" ...${bind('site_url')} /></label>
      </div>
      <${ErrorNote} error=${error} />
      <button class="btn primary wide" disabled=${busy}>${busy ? 'Setting up…' : 'Create account'}</button>
    </form>
  <//>`;
}

export function LoginPage() {
  const [v, bind] = useForm({ email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.title = 'Sign in · Bench'; }, []);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await post('/login', v);
      setState({ session: s });
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  return html`<${AuthCard} title="Sign in">
    <form class="form" onSubmit=${submit}>
      <label class="field"><span class="field-label">Email</span><input type="email" autocomplete="username" required ...${bind('email')} /></label>
      <label class="field"><span class="field-label">Password</span><input type="password" autocomplete="current-password" required ...${bind('password')} /></label>
      <${ErrorNote} error=${error} />
      <button class="btn primary wide" disabled=${busy}>${busy ? 'Signing in…' : 'Sign in'}</button>
      <p class="hint">Forgot your password? Your partner can make you a reset link in Settings.</p>
    </form>
  <//>`;
}

export function InvitePage({ token }) {
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [v, bind] = useForm({ name: '', email: '', password: '' });
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    get(`/invite/${encodeURIComponent(token || '')}`).then(setInfo, setLoadError);
  }, [token]);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const s = await post(`/invite/${encodeURIComponent(token)}`, v);
      setState({ session: s, needsSetup: false });
      go('/tickets?q=status%3Aopen', { replace: true });
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  if (loadError) {
    return html`<${AuthCard} title="This link doesn’t work">
      <p>${loadError.message}</p><p><a class="btn" href="#/tickets">Go to sign in</a></p><//>`;
  }
  if (!info) return html`<div class="boot"><${Loading} /></div>`;
  if (info.kind === 'reset') {
    return html`<${AuthCard} title="Choose a new password" lead=${`For ${info.name} (${info.email}).`}>
      <form class="form" onSubmit=${submit}>
        <label class="field"><span class="field-label">New password</span>
          <input type="password" autocomplete="new-password" minLength="8" required ...${bind('password')} /></label>
        <${ErrorNote} error=${error} />
        <button class="btn primary wide" disabled=${busy}>Save password and sign in</button>
      </form><//>`;
  }
  return html`<${AuthCard} title=${`Join ${info.workspace_name} on Bench`} lead="Create your account to see the tickets, specs and demos. Already have a Bench account? Use its email and password and skip the name.">
    <form class="form" onSubmit=${submit}>
      <label class="field"><span class="field-label">Your name</span><input autocomplete="name" ...${bind('name')} /></label>
      <label class="field"><span class="field-label">Email</span><input type="email" autocomplete="email" required ...${bind('email')} /></label>
      <label class="field"><span class="field-label">Password</span><input type="password" autocomplete="new-password" minLength="8" required ...${bind('password')} />
        <span class="hint">At least 8 characters.</span></label>
      <${ErrorNote} error=${error} />
      <button class="btn primary wide" disabled=${busy}>${busy ? 'Creating…' : 'Create account'}</button>
    </form>
  <//>`;
}
