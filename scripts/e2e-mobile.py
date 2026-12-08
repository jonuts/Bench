# Browser test of the phone flow at 375x812 and 390x844 (touch, 2x): sign in, read a ticket, comment, change status,
# then open the board, specs, activity and settings. Fails on horizontal overflow, inputs under 16px (iOS zoom),
# controls under 44px tall, a top bar that scrolls away, or a bottom bar that is missing or too small. Needs: pip install playwright, and Chrome.
#   npx wrangler pages dev --port 8803 --binding LOG_LOGIN_CODES=1      (a fresh local database)
#   BASE=http://localhost:8803 SHOTS=/tmp/mobile python3 scripts/e2e-mobile.py     (SHOTS is optional: saves screenshots)
from playwright.sync_api import sync_playwright
import os, re, sys, time
R = []
def ok(c, m): R.append(bool(c)); print('ok  ' if c else 'FAIL', m)
BASE = os.environ.get('BASE', 'http://localhost:8788')
SHOTS = os.environ.get('SHOTS')
if SHOTS: os.makedirs(SHOTS, exist_ok=True)
EMAIL = f'mobile{int(time.time())}@example.com'

CHECK = """() => {
  const W = document.documentElement.clientWidth, out = { sw: document.documentElement.scrollWidth, W, over: [], fs: [], small: [] };
  const vis = (e) => { const r = e.getBoundingClientRect(), s = getComputedStyle(e); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none'; };
  const label = (e) => (e.tagName + '.' + e.className + ' ' + (e.innerText || e.getAttribute('aria-label') || e.placeholder || '')).slice(0, 50).replace(/\\s+/g, ' ');
  // anything poking past the right edge, except things that scroll on purpose
  for (const e of document.querySelectorAll('body *')) {
    if (!vis(e) || e.closest('.board, .tabs, pre, .markup, .thumbs') || e.parentElement.closest('.md table')) continue;
    if (e.getBoundingClientRect().right > W + 1) out.over.push(label(e));
  }
  for (const e of document.querySelectorAll('input:not([type=checkbox]):not([type=radio]):not([type=file]), select, textarea')) {
    if (vis(e) && parseFloat(getComputedStyle(e).fontSize) < 16) out.fs.push(label(e));
  }
  // primary controls: top bar, buttons, selects and text inputs (small inline links are exempt)
  for (const e of document.querySelectorAll('.topbar a, .topbar button, .btn, select, input:not([type=checkbox]):not([type=radio]):not([type=file]), .seg, .chip-btn')) {
    if (vis(e) && e.getBoundingClientRect().height < 43.5) out.small.push(label(e) + ' ' + Math.round(e.getBoundingClientRect().height) + 'px');
  }
  out.over = out.over.slice(0, 6); return out;
}"""

def check(pg, name, tag):
    pg.wait_for_timeout(500)
    r = pg.evaluate(CHECK)
    ok(r['sw'] <= r['W'] and not r['over'], f'{tag} {name}: no horizontal overflow (scrollWidth {r["sw"]} / {r["W"]}) {r["over"]}')
    ok(not r['fs'], f'{tag} {name}: inputs are 16px or larger {sorted(set(r["fs"]))[:4]}')
    ok(not r['small'], f'{tag} {name}: buttons and fields are 44px tall or more {sorted(set(r["small"]))[:4]}')
    if SHOTS: pg.screenshot(path=f'{SHOTS}/{tag}-{name}.png')

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 375, 'height': 812}, device_scale_factor=2, is_mobile=True, has_touch=True); pg = ctx.new_page()
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    # sign in: sets up the owner on a fresh instance, otherwise signs up a new workspace
    pg.goto(BASE + '/#/signup'); pg.wait_for_timeout(1200)
    check(pg, 'signup', '375')
    if pg.locator('input[placeholder="Your project or company"]').count(): pg.fill('input[placeholder="Your project or company"]', 'Mobile Flows')
    pg.fill('input[autocomplete="name"]', 'Mo Bile'); pg.fill('input[type=email]', EMAIL)
    pg.tap('text=Email me a code'); pg.wait_for_timeout(1200)
    pg.fill('input[inputmode="numeric"]', re.search(r'dev: (\d{6})', pg.inner_text('body')).group(1)); pg.keyboard.press('Enter'); pg.wait_for_timeout(2000)
    ok(pg.locator('.topbar').count() == 1, 'signed in: the phone top bar is showing')
    pg.goto(BASE + '/#/new'); pg.wait_for_timeout(600)
    pg.fill('input[placeholder^="What"]', 'Header wraps on phones, and this title is long enough to wrap onto a second and third line')
    pg.fill('textarea', ('Long details. ' * 40) + '\n\n```\n' + 'very_long_code_line_' * 8 + '\n```\n\n| a | b | c |\n|--|--|--|\n| 1111111111111111 | 2222222222222222 | 3333333333333333 |')
    pg.tap('text=Create ticket'); pg.wait_for_timeout(1500)
    ok(re.search(r'#/t/\d+$', pg.url), 'created a ticket ' + pg.url)
    num = re.search(r'#/t/(\d+)$', pg.url).group(1)
    ctx.storage_state(path='/tmp/e2e-mobile-state.json'); ctx.close()

    for (w, h) in [(375, 812), (390, 844)]:
        tag = str(w)
        ctx = b.new_context(storage_state='/tmp/e2e-mobile-state.json', viewport={'width': w, 'height': h}, device_scale_factor=2, is_mobile=True, has_touch=True); pg = ctx.new_page()
        pg.on('pageerror', lambda e: errs.append(str(e)))
        pg.goto(BASE + '/#/tickets'); pg.wait_for_timeout(1200); check(pg, 'list', tag)
        pg.tap('.trow >> nth=0'); pg.wait_for_timeout(1000)
        ok(f'#/t/{num}' in pg.url, f'{tag}: tapping a row opens the ticket')
        check(pg, 'ticket', tag)
        ok('Long details.' in pg.inner_text('body'), f'{tag}: the description is readable')
        # comment and change status in one go
        pg.locator('#composer-ticket').scroll_into_view_if_needed()
        pg.fill('#composer-ticket', f'Looks right on {w}px'); pg.select_option('.composer select', label='Set to Doing')
        box = pg.locator('button:text-is("Comment")').bounding_box(); ok(box and box['height'] >= 43.5, f'{tag}: Comment button is {box and round(box["height"])}px tall')
        pg.tap('button:text-is("Comment")'); pg.wait_for_timeout(1200)
        ok(f'Looks right on {w}px' in pg.inner_text('body'), f'{tag}: the comment shows in the discussion')
        st = pg.evaluate("async n => (await (await fetch('/api/tickets/'+n,{headers:{'x-bench':'1'}})).json()).ticket.status", num)
        ok(st == 'doing', f'{tag}: status changed with the comment ({st})')
        check(pg, 'ticket-comment', tag)
        # status from the step row
        pg.tap('[aria-label="Status"] button:has-text("In review")'); pg.wait_for_timeout(700)
        st = pg.evaluate("async n => (await (await fetch('/api/tickets/'+n,{headers:{'x-bench':'1'}})).json()).ticket.status", num)
        ok(st == 'review', f'{tag}: status changed from the step row ({st})')
        # the top bar stays pinned while the page scrolls
        pg.evaluate('window.scrollTo(0, document.body.scrollHeight)'); pg.wait_for_timeout(300)
        top = pg.evaluate("document.querySelector('.topbar').getBoundingClientRect().top")
        ok(abs(top) < 1, f'{tag}: top bar stays pinned when scrolled (top {top})')
        pg.goto(BASE + '/#/tickets?mode=board'); pg.wait_for_timeout(1000); check(pg, 'board', tag)
        for name, route in [('specs', 'specs'), ('activity', 'activity'), ('settings', 'settings')]:
            pg.goto(BASE + '/#/' + route); pg.wait_for_timeout(600); check(pg, name, tag)
        # the bottom bar: My work, Inbox, Tickets, More; More opens a menu with the other sections
        pg.goto(BASE + '/#/tickets'); pg.wait_for_timeout(600)
        hs = pg.eval_on_selector_all('.bottombar > .nav-item, .bottombar-more > .nav-item', 'es => es.map(e => Math.round(e.getBoundingClientRect().height))')
        ok(len(hs) == 4 and min(hs) >= 44, f'{tag}: bottom bar has 4 items, each 44px or taller {hs}')
        bottom = pg.evaluate("innerHeight - document.querySelector('.bottombar').getBoundingClientRect().bottom")
        ok(abs(bottom) < 1, f'{tag}: bottom bar sits at the bottom of the screen ({bottom})')
        pg.tap('.bottombar-more > button'); pg.wait_for_timeout(400)
        ok(pg.locator('.bottombar .menu a:text-is("Settings")').is_visible(), f'{tag}: More opens a menu that lists Settings')
        ctx.close()
    ok(not errs, 'no page errors ' + str(errs[:2]))
    b.close()
print(f'{sum(R)}/{len(R)} passed'); sys.exit(0 if all(R) else 1)
