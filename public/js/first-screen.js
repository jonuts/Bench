// Which screen a signed-out visitor gets: 'landing', 'setup', 'signup' or 'login'.
// `hash` is location.hash and `first` the first part of the route.
// On the web the bare address shows the landing page. The iOS app is for people
// who already use Bench, so it opens on sign-in and never shows the marketing page.

export function signedOutScreen({ isApp, needsSetup, hash, first }) {
  if (needsSetup) return 'setup';
  const bare = !hash || hash === '#' || hash === '#/' || first === 'welcome';
  if (bare && !isApp) return 'landing';
  return first === 'signup' ? 'signup' : 'login';
}

// Someone with no Bench account tapped Sign in with Apple on the sign-in page.
// Where to send them: sign-up when it is open (returns '/signup'), else nowhere
// (null) and the server's message stands. `code` is the error's code.
export function afterAppleRefusal({ code, intent, signup }) {
  return code === 'no_account' && intent === 'login' && signup ? '/signup' : null;
}

// What the store becomes when someone signs out, deletes their account or is
// signed out by the server, without the page reloading. The server's list of
// sign-in methods came with the session, and the sign-in page needs it: without
// it the page falls back to the old email and password form.
export function signedOutState(state) {
  return { session: null, auth: state.session?.auth || state.auth };
}
