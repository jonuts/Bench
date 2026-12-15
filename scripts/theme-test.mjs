// Light and dark mode: the colours in public/app.css and the script that picks the mode.
// Checks that every colour the stylesheet uses is defined in both modes, that text and
// controls keep enough contrast in each, and that public/js/theme.js paints Auto, Light
// and Dark the way Settings > Appearance says. Runs in plain Node:
//   node --no-warnings scripts/theme-test.mjs

import { readFileSync } from 'node:fs';
import vm from 'node:vm';
import { finish, ok } from './lib/in-process.mjs';

const read = (p) => readFileSync(new URL('../public/' + p, import.meta.url), 'utf8');
const css = read('app.css');

// ---------- the two palettes ----------

function block(selector) {
  const at = css.indexOf(selector + ' {');
  if (at < 0) return null;
  const body = css.slice(css.indexOf('{', at) + 1, css.indexOf('\n}', at));
  const out = {};
  for (const m of body.matchAll(/(--[\w-]+)\s*:\s*([^;]+);/g)) out[m[1]] = m[2].trim();
  return out;
}
const light = block(':root');
const darkOnly = block(':root[data-theme="dark"]');
ok(light && darkOnly, 'app.css has a light block (:root) and a dark block (:root[data-theme="dark"])');
const MODES = { light, dark: { ...light, ...darkOnly } };

console.log('Every colour is defined');
const COLOURS = ['--ground', '--panel', '--panel-lit', '--line', '--edge', '--line-lit', '--ink', '--ink-soft', '--lume', '--on-lume', '--lume-ink',
  '--strong', '--on-strong', '--primary', '--on-primary', '--link-hover', '--focus', '--doing-ring'];
for (const [mode, t] of Object.entries(MODES)) {
  const bad = COLOURS.filter((k) => !/^#[0-9a-f]{6}$/i.test(t[k] || ''));
  ok(bad.length === 0, `${mode}: each colour is a plain hex value${bad.length ? ' (not: ' + bad.join(', ') + ')' : ''}`);
}
// Sizes and one-off names are set beside the rule that uses them (in app.css, or as a style from ui.js
// and markup.js), not in the palettes. A name that is used but never set anywhere is a typo.
const scripts = read('js/ui.js') + read('js/markup.js');
const used = new Set([...(css + read('js/ui.js')).matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]));
const setSomewhere = (k) => new RegExp(`(^|[\\s;{])${k}\\s*:`, 'm').test(css) || scripts.includes(`'${k}':`);
const missing = [...used].filter((k) => !(k in light) && !setSomewhere(k));
ok(missing.length === 0, `every var(--name) in app.css and ui.js is defined${missing.length ? ' (missing: ' + missing.join(', ') + ')' : ''}`);
const modeOnly = Object.keys(darkOnly).filter((k) => !(k in light));
ok(modeOnly.length === 0, 'the dark block only overrides names the light block defines');
ok(!/#101C36|#18284D|#F3E38B/i.test(css), 'none of the old navy theme\'s colours are left in app.css');

// ---------- contrast ----------

const lin = (c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const lum = (hex) => {
  const n = parseInt(hex.slice(1), 16);
  return 0.2126 * lin(((n >> 16) & 255) / 255) + 0.7152 * lin(((n >> 8) & 255) / 255) + 0.0722 * lin((n & 255) / 255);
};
const ratio = (a, b) => {
  const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};

// Text: WCAG AA, 4.5 to 1.
const TEXT = [
  ['--ink', '--ground'], ['--ink', '--panel'], ['--ink', '--panel-lit'], ['--ink', '--line'],
  ['--ink-soft', '--ground'], ['--ink-soft', '--panel'], ['--ink-soft', '--panel-lit'],
  ['--on-lume', '--lume'], ['--on-primary', '--primary'], ['--on-strong', '--strong'],
  ['--lume-ink', '--ground'], ['--lume-ink', '--panel'],
  ['--link-hover', '--ground'], ['--link-hover', '--panel'],
  ['--ground', '--ink-soft'],
];
// Things that must be seen but are not read: control borders, focus rings, the status glyph. 3 to 1.
const SHAPES = [
  ['--edge', '--panel'], ['--edge', '--ground'],
  ['--focus', '--ground'], ['--focus', '--panel'], ['--focus', '--panel-lit'],
  ['--doing-ring', '--panel'], ['--doing-ring', '--ground'], ['--doing-ring', '--panel-lit'],
  ['--strong', '--panel'], ['--strong', '--ground'],
];
for (const [mode, t] of Object.entries(MODES)) {
  console.log(`Contrast, ${mode}`);
  for (const [fg, bg] of TEXT) {
    const r = ratio(t[fg], t[bg]);
    ok(r >= 4.5, `${fg} on ${bg} reads as text (${r.toFixed(1)} to 1)`);
  }
  for (const [fg, bg] of SHAPES) {
    const r = ratio(t[fg], t[bg]);
    ok(r >= 3, `${fg} shows against ${bg} (${r.toFixed(1)} to 1)`);
  }
  // Yellow and blue are the only two hues, and they must not be told apart by hue alone:
  // they differ in lightness too, so they stay apart in greyscale.
  const apart = ratio(t['--lume'], t['--focus']);
  ok(apart >= 1.6, `the yellow fill and the focus blue differ in lightness (${apart.toFixed(1)} to 1)`);
}
// The yellow fill is close to white, so on a light card it always carries a darker yellow edge.
ok(ratio(MODES.light['--line-lit'], MODES.light['--lume']) > 1.3, 'light: the yellow stroke is darker than the yellow fill, so a fill keeps its edge on white');
for (const rule of ['.btn.primary {', '.prio.urgent {', '.due.overdue {', '.step.now {', '.late {']) {
  const at = css.indexOf(rule);
  const body = at < 0 ? '' : css.slice(at, css.indexOf('}', at));
  ok(body.includes('var(--line-lit)'), `${rule.slice(0, -2)} has the yellow edge`);
}

// ---------- theme.js ----------

console.log('Picking the mode');
const themeJs = read('js/theme.js');
function page({ saved, deviceDark = false, inApp = false } = {}) {
  const attrs = {};
  const meta = { content: '#eef1f6', setAttribute(k, v) { this[k] = v; } };
  const listeners = [];
  const device = { matches: deviceDark, addEventListener: (_, f) => listeners.push(f) };
  const store = new Map(saved === undefined ? [] : [['bench:theme', saved]]);
  const window = {
    matchMedia: () => device,
    addEventListener() {},
    Capacitor: inApp ? { isNativePlatform: () => true } : undefined,
  };
  const ctx = {
    window,
    document: { documentElement: { setAttribute: (k, v) => { attrs[k] = v; } }, querySelector: (q) => (q.includes('theme-color') ? meta : null) },
    localStorage: { getItem: (k) => (store.has(k) ? store.get(k) : null) },
    JSON,
  };
  vm.runInNewContext(themeJs, ctx);
  return {
    mode: () => attrs['data-theme'],
    bar: () => meta.content,
    pick: (t) => window.applyTheme(t),
    deviceTurns: (darkNow) => { device.matches = darkNow; listeners.forEach((f) => f()); },
  };
}
ok(page().mode() === 'light', 'Auto on a light device is light');
ok(page({ deviceDark: true }).mode() === 'dark', 'Auto on a dark device is dark');
ok(page({ saved: '"light"', deviceDark: true }).mode() === 'light', 'Light wins over a dark device');
ok(page({ saved: '"dark"' }).mode() === 'dark', 'Dark wins over a light device');
ok(page({ saved: '"sepia"', deviceDark: true }).mode() === 'dark', 'a saved value it does not know is treated as Auto');
ok(page({ saved: '{broken', deviceDark: false }).mode() === 'light', 'so is one it cannot read');
{
  const p = page({ deviceDark: false });
  p.deviceTurns(true);
  ok(p.mode() === 'dark', 'Auto follows the device when it changes while the page is open');
  ok(p.pick('light') === 'light' && p.mode() === 'light', 'choosing Light in Settings repaints at once');
  p.deviceTurns(false); p.deviceTurns(true);
  ok(p.mode() === 'light', 'and then the device changing no longer matters');
  ok(p.pick('') === 'dark' && p.mode() === 'dark', 'choosing Auto goes back to following the device');
}
ok(page({ saved: '"light"', deviceDark: true, inApp: true }).mode() === 'dark', 'in the iOS app a saved choice is ignored: the page follows the shell');
for (const mode of ['light', 'dark']) {
  const p = page({ saved: JSON.stringify(mode) });
  ok(p.bar().toLowerCase() === MODES[mode]['--ground'].toLowerCase(), `${mode}: the browser bar is painted the page colour (${p.bar()})`);
}

console.log('Pages');
for (const f of ['index.html', '404.html', 'policy.html', 'tos.html']) {
  const h = read(f);
  const script = h.indexOf('<script src="/js/theme.js"></script>');
  ok(script > 0 && script < h.indexOf('href="/app.css"') && h.indexOf('name="theme-color"') < script, `${f} runs theme.js after its theme-color tag and before the stylesheet`);
  ok(/<meta name="color-scheme" content="light dark">/.test(h), `${f} tells the browser it has both modes`);
}
ok(read('sw.js').includes("'/js/theme.js'"), 'the service worker keeps theme.js for offline');
const manifest = JSON.parse(read('manifest.webmanifest'));
ok(manifest.background_color.toLowerCase() === MODES.dark['--ground'].toLowerCase(), 'the installed app\'s splash colour is the dark page colour');

finish();
