# Browser check of the search autocomplete. Needs a fresh DB with --binding LOG_LOGIN_CODES=1.
import json, os, sys, urllib.request
from playwright.sync_api import sync_playwright
B = os.environ.get('BASE', 'http://localhost:8788')
def post(path, body):
    r = urllib.request.Request(B + '/api' + path, json.dumps(body).encode(), {'content-type': 'application/json', 'x-bench': '1'})
    resp = urllib.request.urlopen(r); return json.loads(resp.read()), resp.headers.get('set-cookie')
code = post('/setup/code', {'email': 'a@example.com'})[0]['dev_code']
_, ck = post('/setup', {'name': 'Ann Admin', 'email': 'a@example.com', 'code': code, 'workspace_name': 'W'})
tok = ck.split(';')[0].split('=', 1)
fails = 0
def ok(c, m):
    global fails; print(('ok   ' if c else 'FAIL ') + m); fails += 0 if c else 1
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME', '/usr/bin/google-chrome'), args=['--no-sandbox'])
    ctx = b.new_context(); ctx.add_cookies([{'name': tok[0], 'value': tok[1], 'url': B}])
    pg = ctx.new_page(); pg.goto(B + '/#/tickets?q='); pg.wait_for_selector('#search')
    s = pg.locator('#search'); s.fill(''); s.type('pri')
    ok(pg.locator('.suggest li.on').inner_text() == 'priority:', 'typing "pri" suggests priority:')
    pg.keyboard.press('Tab')
    pg.wait_for_selector('.suggest li')
    ok(s.input_value() == 'priority:', 'Tab completes the key and keeps the colon')
    ok(pg.locator('.suggest li[role=option]').count() == 4, 'values are offered right after the colon')
    pg.keyboard.press('ArrowDown')
    ok(pg.locator('.suggest li.on').inner_text() == 'high', 'arrows move the choice')
    pg.keyboard.press('Tab')
    ok(s.input_value() == 'priority:high', 'Tab picks the chosen value')
    ok('priority%3Ahigh' not in pg.url and 'priority:high' not in pg.url, 'completing does not run the search yet')
    s.type(' sta'); pg.keyboard.press('Tab'); pg.keyboard.type('do'); pg.keyboard.press('Tab')
    ok(s.input_value() == 'priority:high status:doing', 'second filter completes (got %r)' % s.input_value())
    pg.keyboard.press('Escape')
    s.fill(''); s.type('hello')
    ok(pg.locator('.suggest').count() == 0, 'plain words show no suggestions')
    pg.keyboard.press('Enter'); pg.wait_for_timeout(300)
    ok('hello' in pg.url, 'Enter still searches when nothing is being chosen')
    b.close()
print('all passed' if not fails else '%d FAILED' % fails); sys.exit(1 if fails else 0)
