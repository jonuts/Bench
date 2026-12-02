/*!
 * Bench feedback button.
 *   <script src="https://benchpm.pages.dev/widget.js" data-bench="fb_…" async></script>
 * Shows a button on your site. Clicking it takes a screenshot of the page,
 * lets the person mark it up and write a note, and sends it to Bench as a
 * feedback ticket with the page address, browser and any page errors.
 * Everything lives in a shadow root, so it doesn't touch the site's styles.
 */
(function () {
  'use strict';
  if (window.__benchFeedback) return;
  window.__benchFeedback = true;

  var script = document.currentScript || document.querySelector('script[data-bench]');
  if (!script) return;
  var KEY = script.getAttribute('data-bench');
  var BASE = new URL(script.src).origin;
  if (!KEY) { console.warn('[Bench] The feedback button needs data-bench="…" on its script tag.'); return; }

  // Collect page errors from now on, so a report can include them.
  var errors = [];
  // Browsers hide the details of errors from other sites' scripts ("Script error."), so skip those.
  function keep(msg) { msg = String(msg); if (/^Script error\.?$/.test(msg.trim())) return; errors.push(msg.slice(0, 400)); if (errors.length > 20) errors.shift(); }
  window.addEventListener('error', function (e) { if (!e.filename && /^Script error/.test(e.message || '')) return; keep((e.message || 'Error') + (e.filename ? ' (' + e.filename.split('/').pop() + ':' + e.lineno + ')' : '')); });
  window.addEventListener('unhandledrejection', function (e) { var r = e.reason; keep('Unhandled promise: ' + (r && r.message ? r.message : r)); });
  var origError = console.error;
  console.error = function () {
    try { keep(Array.prototype.map.call(arguments, function (a) { return a && a.message ? a.message : typeof a === 'object' ? JSON.stringify(a) : String(a); }).join(' ')); } catch (_) { /* ignore */ }
    return origError.apply(console, arguments);
  };

  var config = null;
  var host, root, ui = {};
  var store = { get: function (k) { try { return localStorage.getItem('bench-fb-' + k) || ''; } catch (_) { return ''; } },
    set: function (k, v) { try { localStorage.setItem('bench-fb-' + k, v); } catch (_) { /* ignore */ } } };

  fetch(BASE + '/api/widget/' + encodeURIComponent(KEY) + '/config', { mode: 'cors' })
    .then(function (r) { return r.json(); })
    .then(function (c) {
      if (!c.ok) { console.warn('[Bench] Feedback button is off: ' + c.reason); return; }
      config = c;
      if (document.body) mount(); else document.addEventListener('DOMContentLoaded', mount);
    })
    .catch(function () { console.warn('[Bench] Couldn’t reach Bench for the feedback button.'); });

  var CSS = '\
:host{all:initial}\
*{box-sizing:border-box;font-family:-apple-system,BlinkMacSystemFont,"Segoe UI",Roboto,Arial,sans-serif}\
.btn{position:fixed;bottom:18px;z-index:2147483646;display:flex;align-items:center;gap:7px;padding:10px 15px;border:0;border-radius:22px;color:#fff;font-size:14px;font-weight:600;cursor:pointer;box-shadow:0 4px 14px rgba(0,0,0,.25);line-height:1}\
.btn:hover{filter:brightness(1.08)}.btn:focus-visible{outline:3px solid #22262b;outline-offset:2px}\
.btn svg{width:16px;height:16px}\
.back{position:fixed;inset:0;z-index:2147483647;background:rgba(20,22,25,.72);display:flex;align-items:center;justify-content:center;padding:16px}\
.box{background:#f6f6f5;color:#22262b;border-radius:12px;width:min(1100px,100%);max-height:100%;display:grid;grid-template-columns:minmax(0,1fr) 320px;overflow:hidden;box-shadow:0 20px 60px rgba(0,0,0,.4)}\
.stage{position:relative;background:#2b2f34;display:flex;flex-direction:column;min-height:0}\
.tools{display:flex;gap:6px;padding:8px;background:#22262b;align-items:center;flex-wrap:wrap}\
.tool{background:#3a3f45;color:#f6f6f5;border:0;border-radius:6px;padding:7px 11px;font-size:13px;font-weight:600;cursor:pointer}\
.tool.on{background:#f6f6f5;color:#22262b}.tool:disabled{opacity:.4;cursor:default}\
.hint{color:#b9bdc2;font-size:12px;margin-left:auto}\
.canvas-wrap{flex:1;min-height:0;overflow:auto;display:flex;align-items:flex-start;justify-content:center;padding:10px}\
canvas{display:block;max-width:100%;height:auto;touch-action:none;cursor:crosshair;background:#fff;box-shadow:0 2px 10px rgba(0,0,0,.4)}\
.noshot{color:#d5d5d2;padding:40px 20px;text-align:center;font-size:14px}\
form{padding:18px;display:flex;flex-direction:column;gap:10px;overflow:auto}\
h2{margin:0;font-size:19px;font-weight:700}\
p{margin:0;font-size:13px;color:#5b6168;line-height:1.45}\
label{font-size:12.5px;font-weight:600;display:flex;flex-direction:column;gap:4px}\
textarea,input[type=text],input[type=email]{width:100%;border:1px solid #c9c9c5;border-radius:6px;padding:8px 10px;font-size:14px;background:#fff;color:#22262b}\
textarea{min-height:110px;resize:vertical}\
textarea:focus,input:focus{outline:2px solid #22262b;outline-offset:-1px}\
.row{display:grid;grid-template-columns:1fr 1fr;gap:8px}\
.check{flex-direction:row;align-items:center;gap:8px;font-weight:500}\
.actions{display:flex;gap:8px;margin-top:4px}\
.send{flex:1;border:0;border-radius:6px;padding:11px;color:#fff;font-size:15px;font-weight:600;cursor:pointer}\
.cancel{border:1px solid #c9c9c5;background:#fff;border-radius:6px;padding:11px 14px;font-size:15px;cursor:pointer;color:#22262b}\
.send:disabled{opacity:.6;cursor:default}\
.err{color:#9a2b0b;font-size:13px}\
.trap{position:absolute;left:-9999px;width:1px;height:1px;opacity:0}\
.done{padding:40px 26px;text-align:center;display:flex;flex-direction:column;gap:10px;align-items:center}\
.small{font-size:11.5px;color:#737980}.small a{color:inherit}\
.busy{position:fixed;inset:0;z-index:2147483647;display:flex;align-items:center;justify-content:center;background:rgba(20,22,25,.35);color:#fff;font-size:15px;font-weight:600}\
@media (max-width:760px){.back{padding:0;align-items:stretch}.box{grid-template-columns:1fr;grid-template-rows:minmax(0,46vh) auto;border-radius:0;height:100%}.hint{display:none}}';

  var ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z"/></svg>';
  var MARK = '#ff3b1a';

  function el(tag, attrs, html) {
    var e = document.createElement(tag);
    if (attrs) for (var k in attrs) { if (k === 'text') e.textContent = attrs[k]; else e.setAttribute(k, attrs[k]); }
    if (html) e.innerHTML = html;
    return e;
  }

  function mount() {
    host = el('div', { id: 'bench-feedback' });
    root = host.attachShadow ? host.attachShadow({ mode: 'open' }) : host;
    root.appendChild(el('style', null, CSS));
    var b = el('button', { class: 'btn', type: 'button', 'aria-label': config.label + ' (send feedback)' }, ICON + '<span></span>');
    b.querySelector('span').textContent = config.label;
    b.style.background = config.color;
    b.style[config.position === 'left' ? 'left' : 'right'] = '18px';
    b.addEventListener('click', open);
    root.appendChild(b);
    ui.button = b;
    document.body.appendChild(host);
  }

  // ---------- screenshot ----------

  function loadLib() {
    if (window.modernScreenshot) return Promise.resolve(window.modernScreenshot);
    return new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = BASE + '/vendor/modern-screenshot.js';
      s.async = true;
      s.onload = function () { window.modernScreenshot ? resolve(window.modernScreenshot) : reject(new Error('screenshot library missing')); };
      s.onerror = function () { reject(new Error('could not load the screenshot library')); };
      document.head.appendChild(s);
    });
  }

  // Captures what's on screen right now (not the whole page).
  function capture() {
    var w = window.innerWidth, h = window.innerHeight, sx = window.scrollX, sy = window.scrollY;
    var scale = Math.min(window.devicePixelRatio || 1, 2);
    return loadLib().then(function (lib) {
      return lib.domToCanvas(document.documentElement, {
        scale: scale,
        filter: function (node) { return node !== host; },
        backgroundColor: getComputedStyle(document.body).backgroundColor || '#fff',
        timeout: 8000,
      });
    }).then(function (full) {
      var c = document.createElement('canvas');
      c.width = Math.round(w * scale);
      c.height = Math.round(h * scale);
      var ctx = c.getContext('2d');
      ctx.fillStyle = '#fff';
      ctx.fillRect(0, 0, c.width, c.height);
      ctx.drawImage(full, sx * scale, sy * scale, c.width, c.height, 0, 0, c.width, c.height);
      return c;
    });
  }

  // ---------- the panel ----------

  var shot = null, shapes = [], tool = 'box', drawing = null;

  function open() {
    ui.button.style.display = 'none';
    var busy = el('div', { class: 'busy', text: 'Taking a screenshot…' });
    root.appendChild(busy);
    capture().then(function (c) { shot = c; }, function (e) { shot = null; console.warn('[Bench] Screenshot failed:', e && e.message); })
      .then(function () { busy.remove(); showPanel(); });
  }

  function close() {
    if (ui.back) ui.back.remove();
    ui.back = null;
    ui.button.style.display = '';
    shot = null;
    shapes = [];
    document.removeEventListener('keydown', onKey, true);
  }

  function onKey(e) { if (e.key === 'Escape') { e.stopPropagation(); close(); } }

  function showPanel() {
    shapes = [];
    var back = el('div', { class: 'back', role: 'dialog', 'aria-modal': 'true', 'aria-label': 'Send feedback' });
    var box = el('div', { class: 'box' });
    var stage = el('div', { class: 'stage' });
    if (shot) {
      var tools = el('div', { class: 'tools' });
      [['box', 'Box'], ['pen', 'Draw']].forEach(function (t) {
        var b = el('button', { type: 'button', class: 'tool' + (tool === t[0] ? ' on' : ''), text: t[1] });
        b.addEventListener('click', function () { tool = t[0]; tools.querySelectorAll('.tool').forEach(function (x) { x.classList.remove('on'); }); b.classList.add('on'); });
        tools.appendChild(b);
      });
      var undo = el('button', { type: 'button', class: 'tool', text: 'Undo' });
      undo.addEventListener('click', function () { shapes.pop(); paint(); });
      tools.appendChild(undo);
      tools.appendChild(el('span', { class: 'hint', text: 'Mark what you mean on the screenshot' }));
      stage.appendChild(tools);
      var wrap = el('div', { class: 'canvas-wrap' });
      var cv = el('canvas');
      cv.width = shot.width;
      cv.height = shot.height;
      wrap.appendChild(cv);
      stage.appendChild(wrap);
      ui.canvas = cv;
      bindDrawing(cv);
    } else {
      stage.appendChild(el('div', { class: 'noshot', text: 'We couldn’t take a screenshot of this page, but you can still send your note.' }));
    }
    var form = el('form', { novalidate: '' });
    form.innerHTML = '<h2>Send feedback</h2><p>Tell us what you noticed. The page address and your browser are sent along with it.</p>' +
      '<label>What’s up?<textarea name="message" required placeholder="The price wraps onto two lines on my phone…"></textarea></label>' +
      '<div class="row"><label>Name<input type="text" name="name" autocomplete="name" placeholder="Optional"></label>' +
      '<label>Email<input type="email" name="email" autocomplete="email" placeholder="Optional"></label></div>' +
      (shot ? '<label class="check"><input type="checkbox" name="include" checked> Include the screenshot</label>' : '') +
      '<input class="trap" type="text" name="website" tabindex="-1" autocomplete="off" aria-hidden="true">' +
      '<div class="err" role="alert"></div>' +
      '<div class="actions"><button type="button" class="cancel">Cancel</button><button type="submit" class="send">Send</button></div>' +
      '<div class="small">Sent to the site’s team in Bench. <a href="' + BASE + '/policy" target="_blank" rel="noopener">Privacy</a></div>';
    form.querySelector('.send').style.background = config.color;
    form.elements.name.value = store.get('name');
    form.elements.email.value = store.get('email');
    form.querySelector('.cancel').addEventListener('click', close);
    form.addEventListener('submit', function (e) { e.preventDefault(); send(form); });
    form.elements.message.addEventListener('keydown', function (e) { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) send(form); });
    box.appendChild(stage);
    box.appendChild(form);
    back.appendChild(box);
    back.addEventListener('mousedown', function (e) { if (e.target === back) close(); });
    root.appendChild(back);
    ui.back = back;
    ui.form = form;
    document.addEventListener('keydown', onKey, true);
    paint();
    setTimeout(function () { form.elements.message.focus(); }, 30);
  }

  // ---------- drawing ----------

  function point(cv, e) {
    var r = cv.getBoundingClientRect();
    return { x: (e.clientX - r.left) * (cv.width / r.width), y: (e.clientY - r.top) * (cv.height / r.height) };
  }

  function bindDrawing(cv) {
    cv.addEventListener('pointerdown', function (e) {
      cv.setPointerCapture(e.pointerId);
      var p = point(cv, e);
      drawing = tool === 'box' ? { t: 'box', x1: p.x, y1: p.y, x2: p.x, y2: p.y } : { t: 'pen', pts: [p] };
      shapes.push(drawing);
    });
    cv.addEventListener('pointermove', function (e) {
      if (!drawing) return;
      var p = point(cv, e);
      if (drawing.t === 'box') { drawing.x2 = p.x; drawing.y2 = p.y; } else drawing.pts.push(p);
      paint();
    });
    function end() {
      if (drawing && drawing.t === 'box' && Math.abs(drawing.x2 - drawing.x1) < 4 && Math.abs(drawing.y2 - drawing.y1) < 4) shapes.pop();
      drawing = null;
      paint();
    }
    cv.addEventListener('pointerup', end);
    cv.addEventListener('pointercancel', end);
  }

  function drawShapes(ctx, w) {
    var lw = Math.max(3, Math.round(w / 300));
    ctx.lineWidth = lw;
    ctx.strokeStyle = MARK;
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    shapes.forEach(function (s) {
      ctx.beginPath();
      if (s.t === 'box') {
        ctx.fillStyle = 'rgba(255,59,26,.10)';
        var x = Math.min(s.x1, s.x2), y = Math.min(s.y1, s.y2), bw = Math.abs(s.x2 - s.x1), bh = Math.abs(s.y2 - s.y1);
        ctx.fillRect(x, y, bw, bh);
        ctx.strokeRect(x, y, bw, bh);
      } else {
        s.pts.forEach(function (p, i) { if (i) ctx.lineTo(p.x, p.y); else ctx.moveTo(p.x, p.y); });
        ctx.stroke();
      }
    });
  }

  function paint() {
    if (!shot || !ui.canvas) return;
    var ctx = ui.canvas.getContext('2d');
    ctx.drawImage(shot, 0, 0);
    drawShapes(ctx, shot.width);
  }

  // ---------- sending ----------

  function toBlob(canvas, type, q) {
    return new Promise(function (resolve) { canvas.toBlob(resolve, type, q); });
  }

  function send(form) {
    var err = form.querySelector('.err');
    var btn = form.querySelector('.send');
    var message = form.elements.message.value.trim();
    err.textContent = '';
    if (!message) { err.textContent = 'Write a few words about what you noticed.'; form.elements.message.focus(); return; }
    btn.disabled = true;
    btn.textContent = 'Sending…';
    store.set('name', form.elements.name.value.trim());
    store.set('email', form.elements.email.value.trim());
    var fd = new FormData();
    fd.append('message', message);
    fd.append('name', form.elements.name.value.trim());
    fd.append('email', form.elements.email.value.trim());
    fd.append('website', form.elements.website.value);
    fd.append('page_url', location.href);
    fd.append('page_title', document.title);
    fd.append('meta', JSON.stringify({
      viewport: window.innerWidth + '×' + window.innerHeight, dpr: Math.round((window.devicePixelRatio || 1) * 100) / 100,
      lang: navigator.language, errors: errors, referrer: document.referrer || '',
    }));
    var include = shot && form.elements.include && form.elements.include.checked;
    var ready = Promise.resolve();
    if (include) {
      var out = document.createElement('canvas');
      out.width = shot.width;
      out.height = shot.height;
      var octx = out.getContext('2d');
      octx.drawImage(shot, 0, 0);
      drawShapes(octx, shot.width);
      var tw = Math.min(480, out.width);
      var th = Math.round(out.height * (tw / out.width));
      var t = document.createElement('canvas');
      t.width = tw;
      t.height = th;
      t.getContext('2d').drawImage(out, 0, 0, tw, th);
      ready = Promise.all([toBlob(out, 'image/jpeg', 0.86), toBlob(t, 'image/jpeg', 0.8)]).then(function (b) {
        if (b[0]) { fd.append('screenshot', b[0], 'screenshot.jpg'); fd.append('width', out.width); fd.append('height', out.height); }
        if (b[1]) fd.append('thumb', b[1], 'thumb.jpg');
      }).catch(function () { /* send without it */ });
    }
    ready.then(function () {
      return fetch(BASE + '/api/widget/' + encodeURIComponent(KEY) + '/feedback', { method: 'POST', body: fd, mode: 'cors' });
    }).then(function (r) {
      return r.json().catch(function () { return {}; }).then(function (d) { if (!r.ok) throw new Error(d.error || 'Something went wrong. Try again.'); return d; });
    }).then(function () {
      var box = ui.back.querySelector('.box');
      box.style.gridTemplateColumns = '1fr';
      box.style.gridTemplateRows = 'auto';
      box.style.width = 'min(420px, 100%)';
      box.style.height = 'auto';
      box.innerHTML = '<div class="done"><h2>Thanks!</h2><p>Your feedback was sent to the team.</p><button type="button" class="cancel">Close</button></div>';
      box.querySelector('.cancel').addEventListener('click', close);
      box.querySelector('.cancel').focus();
    }).catch(function (e) {
      err.textContent = e.message || 'Couldn’t send. Check your connection and try again.';
      btn.disabled = false;
      btn.textContent = 'Send';
    });
  }
})();
