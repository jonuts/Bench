// Appearance: Auto, Light or Dark (Settings > Appearance, saved on this device as bench:theme).
// A plain script, loaded in <head> ahead of the stylesheet so the first paint is already in the
// right mode. It sets data-theme on <html>, which app.css reads, and paints the browser's bar the
// page colour. Auto follows the device, and keeps following it while the page is open.
// Inside the iOS app the shell is dark, so a saved choice is ignored there and the page follows the shell.
(function () {
  var PAGE = { light: '#eef1f6', dark: '#0a0d13' }; // --ground in app.css
  var root = document.documentElement;
  var device = window.matchMedia ? window.matchMedia('(prefers-color-scheme: dark)') : null;
  var inApp = false;
  try { inApp = !!(window.Capacitor && window.Capacitor.isNativePlatform && window.Capacitor.isNativePlatform()); } catch (e) { /* a browser */ }

  function saved() {
    try {
      var t = JSON.parse(localStorage.getItem('bench:theme'));
      return t === 'light' || t === 'dark' ? t : '';
    } catch (e) { return ''; }
  }

  // '' is Auto. Returns the mode it painted.
  function apply(choice) {
    if (inApp || (choice !== 'light' && choice !== 'dark')) choice = '';
    var mode = choice || (device && device.matches ? 'dark' : 'light');
    root.setAttribute('data-theme', mode);
    var bar = document.querySelector('meta[name="theme-color"]');
    if (bar) bar.setAttribute('content', PAGE[mode]);
    return mode;
  }

  var choice = saved();
  apply(choice);

  // Settings calls this when the choice changes.
  window.applyTheme = function (next) { choice = next; return apply(next); };

  if (device) {
    var follow = function () { apply(choice); };
    if (device.addEventListener) device.addEventListener('change', follow);
    else if (device.addListener) device.addListener(follow);
  }
  // Changed in another tab.
  window.addEventListener('storage', function (e) {
    if (e.key === 'bench:theme' || e.key === null) { choice = saved(); apply(choice); }
  });
})();
