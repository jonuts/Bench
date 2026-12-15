# Bench for iOS

A [Capacitor](https://capacitorjs.com) shell around the Bench web app. The app loads
https://benchpm.win, so web deploys reach the app straight away; only native changes
(this folder) need a new App Store build.

What the shell adds to the web app:

- **Push notifications** through Apple (APNs). Turn them on in Settings → Notifications
  inside the app. The server side needs the four `APNS_*` secrets (see the main README).
  Tapping a notification opens the ticket.
- **Google sign-in in the system sheet** (`ASWebAuthenticationSession`), because Google
  blocks sign-in inside app web views. The server hands the sign-in back on a `benchpm://`
  link with a one-time code that only works with a secret the web view made (PKCE).
- **Sign in with Apple** in Apple's own sheet, beside Google. The web page makes a nonce,
  the app passes its hash to Apple and hands the identity token back, and the server checks
  it (see "Signing in" in the main README). The Apple button only shows in builds that have it.
- Camera, photo library and file pickers for attachments.

The app opens on sign-in, never on the marketing page, and is iPhone only.

The web side of this lives in `public/js/native.js`; in a browser it does nothing.

## Build

Needs a Mac with Xcode 26 or newer and Node 24 (the Capacitor 9 CLI requires it).

```sh
cd ios-app
npm install
npx cap sync ios       # copies capacitor.config.json and plugins into ios/
npx cap open ios       # opens Xcode
```

In Xcode, pick your team under Signing & Capabilities (the bundle id is
`com.honeytech.bench`), check that **Push Notifications** and **Sign in with Apple** are listed there, then run on a
phone. Debug builds register their device token as a sandbox one; TestFlight and App
Store builds use production.

To try a local server instead of benchpm.win, change `server.url` in
`capacitor.config.json` (and add `"cleartext": true` for http), then `npx cap sync ios`.

## Files

- `capacitor.config.json`: app id, name, and the address the app loads.
- `ios/App/App/CapacitorView.swift`: the `BenchApp` plugin (sign-in sheet, Sign in with Apple, build info).
- `ios/App/App/AppDelegate.swift`: hands APNs tokens to the push plugin.
- `ios/App/App/App.entitlements`: push (`aps-environment`) and Sign in with Apple.
- `www/`: only the "Can't reach Bench" page shown when the phone is offline.

## CI (Codemagic)

`codemagic.yaml` at the repo root has two workflows:

- **ios-check** compiles for the simulator without signing when a change to `ios-app/`
  lands on `main` (not on pull requests). It needs no Apple setup.
- **ios-testflight** runs on tags like `ios-v1.0.0`. It signs with a Codemagic-managed
  distribution certificate and uploads to TestFlight. The setup steps are at the top of the file.
