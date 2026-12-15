// First-run setup, sign in, and invite links. No passwords: a code by email,
// or Google, and inside the iOS app Sign in with Apple too. (Passwords only remain until email or Google is set up on the
// server, so nobody is locked out in between.)

import { html, useEffect, useRef, useState } from 'preact';
import { get, post } from '../api.js';
import { getState, go, setState, useRoute } from '../store.js';
import { ErrorNote, Loading, toast } from '../ui.js';
import { appAppleSignIn, appGoogleSignIn, appHasApple, isApp } from '../native.js';
import { afterAppleRefusal } from '../first-screen.js';
import { CONTACT } from './landing.js';

function AuthCard({ title, lead, children }) {
  return html`<div class="auth">
    <div class="auth-card">
      <div class="auth-brand"><strong>Bench</strong></div>
      <h1>${title}</h1>
      ${lead && html`<p class="lead">${lead}</p>`}
      ${children}
    </div>
    <p class="auth-legal"><a href="/policy">Privacy</a> · <a href="/tos">Terms</a> · <a href=${'mailto:' + CONTACT}>${CONTACT}</a></p>
  </div>`;
}

function useForm(initial) {
  const [v, setV] = useState(initial);
  const bind = (k) => ({ value: v[k], onInput: (e) => setV((x) => ({ ...x, [k]: e.target.value })) });
  return [v, bind, setV];
}

const GoogleG = () => html`<svg width="18" height="18" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

function GoogleButton({ intent, extra = {}, label = 'Continue with Google' }) {
  // Signing in from a deep link (a ticket, a spec…) goes back to it afterwards.
  const here = location.hash;
  const back = intent === 'login' && /^#\/(?!(login|signup|setup|invite)\b)/.test(here) ? '/' + here : '/#/me';
  const q = new URLSearchParams({ intent, next: back, ...extra });
  // In the iOS app, Google opens in the system sign-in sheet instead (Google blocks app web views).
  const inApp = async (e) => {
    if (!isApp) return;
    e.preventDefault();
    try {
      const next = await appGoogleSignIn(Object.fromEntries(q));
      if (next) { location.replace(next); location.reload(); }
    } catch (err) { toast(err.message, 'error'); }
  };
  return html`<a class="btn wide google-btn" href=${`/api/auth/google?${q}`} onClick=${inApp}><${GoogleG} /> ${label}</a>`;
}

// Sign in with Apple is offered inside the iOS app only: when the server has it
// switched on and this build of the app has Apple's sheet.
function useApple(auth) {
  const [on, setOn] = useState(false);
  useEffect(() => { if (isApp && auth?.apple) appHasApple().then(setOn, () => {}); }, [auth?.apple]);
  return on;
}

// U+F8FF is the Apple logo in Apple's system font; the button only ever shows on an iPhone.
const APPLE_LOGO = '\uF8FF';

// Apple's own wording only: "Sign in with Apple", "Sign up with Apple" or "Continue with Apple".
function AppleButton({ intent, extra = {}, label = 'Sign in with Apple' }) {
  const [busy, setBusy] = useState(false);
  const here = location.hash;
  const next = intent === 'login' && /^#\/(?!(login|signup|setup|invite)\b)/.test(here) ? '/' + here : '/#/me';
  const start = async () => {
    setBusy(true);
    try {
      const to = await appAppleSignIn({ intent, next, ...extra });
      if (to) { location.replace(to); location.reload(); return; }
    } catch (err) {
      // New here and tapped "Sign in": take them to sign-up instead of leaving them at an error.
      const to = afterAppleRefusal({ code: err.data?.code, intent, signup: Boolean(authOf().signup) });
      if (to) { toast('There’s no Bench account for this Apple ID yet. Name a workspace to start one.'); go(to); }
      else toast(err.message, 'error');
    }
    setBusy(false);
  };
  return html`<button type="button" class="btn wide apple-btn" disabled=${busy} onClick=${start}><span class="apple-logo" aria-hidden="true">${APPLE_LOGO}</span> ${label}</button>`;
}

const Or = () => html`<div class="auth-or"><span>or</span></div>`;

// Step 1 asks for the email, step 2 for the 6-digit code from it.
function CodeForm({ sendPath, verify, email: fixedEmail, before, buttonLabel = 'Email me a code', verifyLabel = 'Sign in', onSent }) {
  const [email, setEmail] = useState(fixedEmail || '');
  const [code, setCode] = useState('');
  const [sent, setSent] = useState(false);
  const [error, setError] = useState(null);
  const [busy, setBusy] = useState(false);
  const [dev, setDev] = useState('');
  const codeRef = useRef();
  const send = async (e) => {
    e?.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const r = await post(sendPath, { email });
      setSent(true);
      setDev(r.dev_code || '');
      onSent?.(r);
      setTimeout(() => codeRef.current?.focus(), 50);
    } catch (err) { setError(err); } finally { setBusy(false); }
  };
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try { await verify({ email, code }); } catch (err) { setError(err); setBusy(false); }
  };
  // Pasting or autofilling all six digits signs in straight away.
  useEffect(() => { if (sent && code.replace(/\D/g, '').length === 6 && !busy) submit({ preventDefault() {} }); }, [code]);
  if (!sent) {
    return html`<form class="form" onSubmit=${send}>
      ${before}
      <label class="field"><span class="field-label">Email</span>
        <input type="email" autocomplete="email" required value=${email} onInput=${(e) => setEmail(e.target.value)} /></label>
      <${ErrorNote} error=${error} />
      <button class="btn primary wide" disabled=${busy}>${busy ? 'Sending…' : buttonLabel}</button>
    </form>`;
  }
  return html`<form class="form" onSubmit=${submit}>
    <p class="small">We sent a 6-digit code to <strong>${email}</strong>. It works for 10 minutes.${dev ? html` <code>(dev: ${dev})</code>` : ''}</p>
    <label class="field"><span class="field-label">Code</span>
      <input ref=${codeRef} class="code-input" inputmode="numeric" autocomplete="one-time-code" maxlength="7" required
        value=${code} onInput=${(e) => setCode(e.target.value)} /></label>
    <${ErrorNote} error=${error} />
    <button class="btn primary wide" disabled=${busy}>${busy ? 'Checking…' : verifyLabel}</button>
    <p class="hint">Nothing arrived? Check spam, or <button type="button" class="link-btn" onClick=${() => { setCode(''); send(); }}>send a new code</button>
      · <button type="button" class="link-btn" onClick=${() => { setSent(false); setCode(''); setError(null); }}>use another email</button></p>
  </form>`;
}

const authOf = () => getState().auth || { password: true };
const routeError = (route) => (route?.query.get('error') ? { message: route.query.get('error') } : null);

export function SetupPage() {
  const route = useRoute();
  const auth = authOf();
  const apple = useApple(auth);
  const [v, bind] = useForm({ name: '', email: '', password: '', workspace_name: 'Lug to Lug', site_url: 'https://microbrands.store' });
  const [error, setError] = useState(routeError(route));
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.title = 'Set up Bench'; }, []);
  const done = (s) => { setState({ session: s, needsSetup: false }); go('/me', { replace: true }); };
  const wsFields = html`<div class="field-grid">
    <label class="field"><span class="field-label">Workspace name</span><input required dir="auto" ...${bind('workspace_name')} /></label>
    <label class="field"><span class="field-label">Your site</span><input type="url" ...${bind('site_url')} /></label>
  </div>`;
  if (auth.password) {
    const submit = async (e) => {
      e.preventDefault();
      setBusy(true);
      setError(null);
      try { done(await post('/setup', v)); } catch (err) { setError(err); } finally { setBusy(false); }
    };
    return html`<${AuthCard} title="Set up Bench" lead="You’re the first one here, so this creates the owner account. Afterwards you can invite your partner from Settings.">
      <form class="form" onSubmit=${submit}>
        <label class="field"><span class="field-label">Your name</span><input autocomplete="name" required dir="auto" ...${bind('name')} /></label>
        <label class="field"><span class="field-label">Email</span><input type="email" autocomplete="email" required ...${bind('email')} /></label>
        <label class="field"><span class="field-label">Password</span><input type="password" autocomplete="new-password" minLength="8" required ...${bind('password')} /></label>
        ${wsFields}
        <${ErrorNote} error=${error} />
        <button class="btn primary wide" disabled=${busy}>${busy ? 'Setting up…' : 'Create account'}</button>
      </form><//>`;
  }
  return html`<${AuthCard} title="Set up Bench" lead="You’re the first one here, so this creates the owner account. Afterwards you can invite your partner from Settings.">
    <div class="form">${wsFields}</div>
    <${ErrorNote} error=${error} />
    ${apple && html`<${AppleButton} intent="setup" extra=${{ workspace_name: v.workspace_name, site_url: v.site_url }} label="Continue with Apple" />`}
    ${auth.google && html`<${GoogleButton} intent="setup" extra=${{ workspace_name: v.workspace_name, site_url: v.site_url }} />`}
    ${(auth.google || apple) && auth.email && html`<${Or} />`}
    ${auth.email && html`<${CodeForm} sendPath="/setup/code"
      before=${html`<label class="field"><span class="field-label">Your name</span><input autocomplete="name" required dir="auto" ...${bind('name')} /></label>`}
      verify=${async ({ email, code }) => done(await post('/setup', { ...v, email, code }))} />`}
  <//>`;
}

export function SignupPage({ route }) {
  const auth = authOf();
  const apple = useApple(auth);
  const [v, bind] = useForm({ name: '', workspace_name: '', site_url: '' });
  const [error] = useState(routeError(route));
  useEffect(() => { document.title = 'Create a workspace · Bench'; }, []);
  if (!auth.signup) {
    return html`<${AuthCard} title="Sign-ups are closed" lead="Ask someone already on Bench to invite you.">
      <p><a class="btn" href="#/login">Go to sign in</a></p><//>`;
  }
  const done = (s) => { setState({ session: s, needsSetup: false }); go('/me?welcome=1', { replace: true }); };
  const ready = v.workspace_name.trim().length > 0;
  return html`<${AuthCard} title="Create a workspace" lead="Free while Bench is new. You’ll be able to invite your team straight after.">
    <div class="form">
      <label class="field"><span class="field-label">Workspace name</span>
        <input required placeholder="Your project or company" dir="auto" ...${bind('workspace_name')} /></label>
      <label class="field"><span class="field-label">Your website <span class="muted">(optional)</span></span>
        <input type="url" placeholder="https://…" ...${bind('site_url')} /></label>
    </div>
    <${ErrorNote} error=${error} />
    ${(auth.google || apple) && html`<div class=${ready ? '' : 'disabled-wrap'} title=${ready ? '' : 'Name your workspace first'}>
      ${apple && html`<${AppleButton} intent="signup" extra=${{ workspace_name: v.workspace_name, site_url: v.site_url }} label="Sign up with Apple" />`}
      ${auth.google && html`<${GoogleButton} intent="signup" extra=${{ workspace_name: v.workspace_name, site_url: v.site_url }} label="Sign up with Google" />`}</div>`}
    ${(auth.google || apple) && auth.email && html`<${Or} />`}
    ${auth.email && html`<${CodeForm} sendPath="/signup/code" verifyLabel="Create workspace"
      before=${html`<label class="field"><span class="field-label">Your name</span><input autocomplete="name" dir="auto" ...${bind('name')} /></label>`}
      verify=${async ({ email, code }) => {
        if (!v.workspace_name.trim()) throw new Error('Name your workspace first (above)');
        done(await post('/signup', { ...v, email, code }));
      }} />`}
    <p class="hint">By creating an account you agree to the <a href="/tos">Terms</a> and <a href="/policy">Privacy Policy</a>.</p>
    <p class="hint auth-switch">Already on Bench? <a href="#/login">Sign in</a></p>
  <//>`;
}

export function LoginPage({ route }) {
  const auth = authOf();
  const apple = useApple(auth);
  const [v, bind] = useForm({ email: '', password: '' });
  const [error, setError] = useState(routeError(route));
  const [busy, setBusy] = useState(false);
  useEffect(() => { document.title = 'Sign in · Bench'; }, []);
  // After signing in from /login, go somewhere useful.
  const finish = (s) => {
    setState({ session: s });
    if (route?.path === '/login') go('/me', { replace: true });
  };
  if (auth.password) {
    const submit = async (e) => {
      e.preventDefault();
      setBusy(true);
      setError(null);
      try { finish(await post('/login', v)); } catch (err) { setError(err); } finally { setBusy(false); }
    };
    return html`<${AuthCard} title="Sign in">
      <form class="form" onSubmit=${submit}>
        <label class="field"><span class="field-label">Email</span><input type="email" autocomplete="username" required ...${bind('email')} /></label>
        <label class="field"><span class="field-label">Password</span><input type="password" autocomplete="current-password" required ...${bind('password')} /></label>
        <${ErrorNote} error=${error} />
        <button class="btn primary wide" disabled=${busy}>${busy ? 'Signing in…' : 'Sign in'}</button>
        <p class="hint">Forgot your password? Your partner can make you a reset link in Settings.</p>
      </form><//>`;
  }
  return html`<${AuthCard} title="Sign in" lead=${apple ? 'No passwords: use Apple or Google, or get a one-time code by email.' : 'No passwords: use Google, or get a one-time code by email.'}>
    <${ErrorNote} error=${error} />
    ${apple && html`<${AppleButton} intent="login" />`}
    ${auth.google && html`<${GoogleButton} intent="login" />`}
    ${(auth.google || apple) && auth.email && html`<${Or} />`}
    ${auth.email && html`<${CodeForm} sendPath="/login/code" verify=${async ({ email, code }) => finish(await post('/login/verify', { email, code }))} />`}
    ${auth.signup && html`<p class="hint auth-switch">New to Bench? <a href="#/signup">Create a workspace</a></p>`}
  <//>`;
}

export function InvitePage({ token }) {
  const route = useRoute();
  const [info, setInfo] = useState(null);
  const [loadError, setLoadError] = useState(null);
  const [v, bind] = useForm({ name: '', email: '', password: '' });
  const [error, setError] = useState(routeError(route));
  const [busy, setBusy] = useState(false);
  const [existing, setExisting] = useState(false);
  const appleReady = useApple(info?.auth);
  useEffect(() => {
    get(`/invite/${encodeURIComponent(token || '')}`).then(setInfo, setLoadError);
  }, [token]);
  useEffect(() => { document.title = info ? `Join ${info.workspace_name || 'a workspace'} · Bench` : 'Join Bench'; }, [info]);
  const done = (s) => { setState({ session: s, needsSetup: false }); go('/me', { replace: true }); };
  if (loadError) {
    return html`<${AuthCard} title="This link doesn’t work">
      <p>${loadError.message}</p><p><a class="btn" href="#/login">Go to sign in</a></p><//>`;
  }
  if (!info) return html`<div class="boot"><${Loading} /></div>`;
  const auth = info.auth || { password: true };
  const apple = appleReady && auth.apple;
  if (info.kind === 'reset') {
    if (!auth.password) {
      return html`<${AuthCard} title="No password needed" lead="Bench doesn’t use passwords any more. Sign in with Google or a code sent to your email.">
        <p><a class="btn primary" href="#/login">Go to sign in</a></p><//>`;
    }
    const submit = async (e) => {
      e.preventDefault();
      setBusy(true);
      try { done(await post(`/invite/${encodeURIComponent(token)}`, v)); } catch (err) { setError(err); } finally { setBusy(false); }
    };
    return html`<${AuthCard} title="Choose a new password" lead=${`For ${info.name} (${info.email}).`}>
      <form class="form" onSubmit=${submit}>
        <label class="field"><span class="field-label">New password</span>
          <input type="password" autocomplete="new-password" minLength="8" required ...${bind('password')} /></label>
        <${ErrorNote} error=${error} />
        <button class="btn primary wide" disabled=${busy}>Save password and sign in</button>
      </form><//>`;
  }
  if (auth.password) {
    const submit = async (e) => {
      e.preventDefault();
      setBusy(true);
      try { done(await post(`/invite/${encodeURIComponent(token)}`, v)); } catch (err) { setError(err); } finally { setBusy(false); }
    };
    return html`<${AuthCard} title=${`Join ${info.workspace_name} on Bench`} lead="Create your account. Already have one? Use its email and password and skip the name.">
      <form class="form" onSubmit=${submit}>
        <label class="field"><span class="field-label">Your name</span><input autocomplete="name" dir="auto" ...${bind('name')} /></label>
        <label class="field"><span class="field-label">Email</span><input type="email" autocomplete="email" required ...${bind('email')} /></label>
        <label class="field"><span class="field-label">Password</span><input type="password" autocomplete="new-password" minLength="8" required ...${bind('password')} /></label>
        <${ErrorNote} error=${error} />
        <button class="btn primary wide" disabled=${busy}>${busy ? 'Creating…' : 'Create account'}</button>
      </form><//>`;
  }
  return html`<${AuthCard} title=${`Join ${info.workspace_name} on Bench`} lead="Use Google, or confirm your email with a code. If you already use Bench, use the same email and you’ll simply be added.">
    <${ErrorNote} error=${error} />
    ${apple && html`<${AppleButton} intent="invite" extra=${{ token }} label="Continue with Apple" />`}
    ${auth.google && html`<${GoogleButton} intent="invite" extra=${{ token }} label="Join with Google" />`}
    ${(auth.google || apple) && auth.email && html`<${Or} />`}
    ${auth.email && html`<${CodeForm} sendPath=${`/invite/${encodeURIComponent(token)}/code`} buttonLabel="Email me a code"
      onSent=${(r) => setExisting(!!r.existing)}
      before=${html`<label class="field"><span class="field-label">Your name</span><input autocomplete="name" dir="auto" ...${bind('name')} />
        <span class="hint">Not needed if you already have a Bench account.</span></label>`}
      verify=${async ({ email, code }) => {
        if (!existing && !v.name.trim()) throw new Error('Enter your name (above) first');
        done(await post(`/invite/${encodeURIComponent(token)}`, { email, code, name: v.name }));
      }} />`}
  <//>`;
}
