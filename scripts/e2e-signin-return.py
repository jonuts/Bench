# Browser test: sign out works, a signed-out visitor sees sign-in, and signing in returns to the deep link
# they were headed for (ticket + ?ws=). Also the Settings → People invite-by-email form.
#   npx wrangler pages dev --port 8801 --binding LOG_LOGIN_CODES=1     (add the RESEND_* bindings to test a sent email)
#   BASE=http://localhost:8801 CHROME=/usr/bin/google-chrome python3 scripts/e2e-signin-return.py
from playwright.sync_api import sync_playwright
import os, re, sys, time
R = []
def ok(c, m): R.append(bool(c)); print('ok  ' if c else 'FAIL', m)
BASE = os.environ.get('BASE', 'http://localhost:8788')
EMAIL = f'ret{int(time.time())}@example.com'

def sign_in(pg, email):
    pg.fill('input[type=email]', email); pg.click('text=Email me a code'); pg.wait_for_timeout(1000)
    pg.fill('input[inputmode="numeric"]', re.search(r'dev: (\d{6})', pg.inner_text('body')).group(1)); pg.keyboard.press('Enter'); pg.wait_for_timeout(2000)

def open_title(pg):
    el = pg.query_selector('textarea.title-input')
    return el.input_value() if el else ''

with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}); pg = ctx.new_page()
    errs = []; pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(BASE + '/#/signup'); pg.wait_for_timeout(1200)
    pg.fill('input[placeholder="Your project or company"]', 'Return Trip'); pg.fill('input[autocomplete="name"]', 'Rae Tester'); pg.fill('input[type=email]', EMAIL)
    pg.click('text=Email me a code'); pg.wait_for_timeout(1200)
    pg.fill('input[inputmode="numeric"]', re.search(r'dev: (\d{6})', pg.inner_text('body')).group(1)); pg.keyboard.press('Enter'); pg.wait_for_timeout(2000)
    ws = pg.evaluate("async () => (await (await fetch('/api/session')).json()).workspace.id")
    t = pg.evaluate("async () => (await (await fetch('/api/tickets',{method:'POST',headers:{'x-bench':'1','content-type':'application/json'},body:JSON.stringify({title:'Deep link target'})})).json()).ticket")
    deep = f'/#/t/{t["number"]}?ws={ws}'

    # invite by email from Settings
    pg.goto(BASE + '/#/settings'); pg.wait_for_timeout(1200)
    ok(pg.is_visible('button:text-is("Make an invite link")'), 'settings: empty email keeps the plain "Make an invite link" button')
    pg.fill('input[placeholder="name@example.com"]', 'friend@example.com')
    ok(pg.is_visible('button:text-is("Send invite")'), 'settings: button becomes "Send invite" once an email is typed')
    pg.click('button:text-is("Send invite")'); pg.wait_for_timeout(1200)
    ok(pg.input_value('.link-box input').startswith(BASE + '/#/invite/'), 'settings: the link is still shown for copying')
    toast = pg.inner_text('body')
    ok('Invite sent to friend@example.com' in toast or 'Email isn’t set up' in toast or 'didn’t go out' in toast, 'settings: a message says what happened to the email')

    # sign out
    pg.click('button:has-text("Sign out")'); pg.wait_for_timeout(1500)
    ok(pg.inner_text('h1') == 'Sign in', 'sign out: lands on the sign-in page')
    ok(pg.evaluate("async () => (await (await fetch('/api/session')).json()).user") is None, 'sign out: the server no longer knows you')
    ok(pg.evaluate("async () => (await fetch('/api/tickets')).status") == 401, 'sign out: API calls are refused')

    # deep link while signed out -> sign in -> back at the deep link
    pg.goto(BASE + deep); pg.wait_for_timeout(1200)
    ok(pg.inner_text('h1') == 'Sign in', 'signed out: a deep link shows the sign-in page')
    sign_in(pg, EMAIL)
    ok(pg.url.endswith(deep), 'after sign-in: still at ' + deep + ' (got ' + pg.url + ')')
    pg.wait_for_timeout(1500); ok(open_title(pg) == 'Deep link target', 'after sign-in: the ticket is open')

    # an expired session behaves the same way
    ctx.clear_cookies(); pg.reload(); pg.wait_for_timeout(1200)
    ok(pg.inner_text('h1') == 'Sign in' and pg.url.endswith(deep), 'lost session on a deep link: sign-in, same address')
    sign_in(pg, EMAIL)
    pg.wait_for_timeout(1500); ok(open_title(pg) == 'Deep link target', 'and back to the ticket again')
    ok(not errs, 'no page errors ' + '; '.join(errs))
    b.close()
sys.exit(0 if all(R) else 1)
