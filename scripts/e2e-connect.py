# Browser test: the Connect Claude page (#17) and tickets made from spec lines showing beside the line (#19).
#   npx wrangler pages dev --port 8804 --binding LOG_LOGIN_CODES=1     (fresh local database)
#   BASE=http://localhost:8804 CHROME=/usr/bin/google-chrome python3 scripts/e2e-connect.py
from playwright.sync_api import sync_playwright
import os, re, sys, time
R = []
def ok(c, m): R.append(bool(c)); print('ok  ' if c else 'FAIL', m)
BASE = os.environ.get('BASE', 'http://localhost:8788')
EMAIL = f'connect{int(time.time())}@example.com'
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}, permissions=['clipboard-read', 'clipboard-write'])
    pg = ctx.new_page()
    errs = []
    pg.on('pageerror', lambda e: errs.append(str(e)))
    pg.goto(BASE + '/#/signup'); pg.wait_for_timeout(1200)
    pg.fill('input[placeholder="Your project or company"]', 'Connect Test'); pg.fill('input[autocomplete="name"]', 'Casey Tester'); pg.fill('input[type=email]', EMAIL)
    pg.click('text=Email me a code'); pg.wait_for_timeout(1200)
    pg.fill('input[inputmode="numeric"]', re.search(r'dev: (\d{6})', pg.inner_text('body')).group(1)); pg.keyboard.press('Enter'); pg.wait_for_timeout(2000)

    # --- #17 the connect page
    pg.goto(BASE + '/#/connect-claude'); pg.wait_for_timeout(800)
    ok(pg.input_value('input[aria-label="Connector URL"]') == BASE + '/mcp', 'connect: URL is this origin + /mcp')
    txt = pg.inner_text('.connect-page')
    ok(pg.locator('.connect-steps li').count() == 4 and 'Add custom connector' in txt and 'Settings → Connectors' in txt, 'connect: four numbered steps')
    ok('sign off' in txt and 'Disconnect' in txt, 'connect: says what Claude can’t do, and how to disconnect')
    pg.click('.connect-page button:has-text("Copy")'); pg.wait_for_timeout(300)
    ok(pg.evaluate('navigator.clipboard.readText()') == BASE + '/mcp', 'connect: copy button copies the URL')
    pg.goto(BASE + '/#/settings?s=claude'); pg.wait_for_timeout(1000)
    ok(pg.locator('a[href="#/connect-claude"]').count() >= 1, 'settings: links to the connect page')
    pg.goto(BASE + '/#/me?welcome=1'); pg.wait_for_timeout(1000)
    ok(pg.locator('.getting-started a[href="#/connect-claude"]').count() == 1, 'my work: getting-started links to the connect page')

    # --- #19 tickets from spec lines show beside the line
    body = '# Checkout\n\n- Pay with card\n- Email a receipt\n- [ ] Refunds work\n\nA plain paragraph line.\n'
    api = lambda m, path, data=None: pg.evaluate("async ([m,p,d]) => (await fetch('/api'+p,{method:m,headers:{'x-bench':'1','content-type':'application/json'},body:d?JSON.stringify(d):undefined})).json()", [m, path, data])
    spec = api('POST', '/specs', {'title': 'Checkout flow', 'body': body})['spec']
    t1 = api('POST', '/tickets', {'title': 'Card payments', 'spec_id': spec['id'], 'spec_ref': 'Pay with card'})['ticket']
    t2 = api('POST', '/tickets', {'title': 'Receipts', 'spec_id': spec['id'], 'spec_ref': '- Email a receipt'})['ticket']
    t4 = api('POST', '/tickets', {'title': 'Refunds', 'spec_id': spec['id'], 'spec_ref': '- [ ] Refunds work'})['ticket']
    t3 = api('POST', '/tickets', {'title': 'Whole spec ticket', 'spec_id': spec['id']})['ticket']
    pg.goto(BASE + f'#/specs/{spec["id"]}'); pg.wait_for_timeout(1500)
    li = lambda text: pg.locator('li.spec-line', has_text=text).first
    ok(li('Pay with card').locator(f'.spec-badge:text-is("#{t1["number"]}")').count() == 1, 'spec: #%d sits beside the "Pay with card" line' % t1['number'])
    ok(li('Email a receipt').locator(f'.spec-badge:text-is("#{t2["number"]}")').count() == 1, 'spec: #%d sits beside the "Email a receipt" line (list marker in ref tolerated)' % t2['number'])
    ok(li('Refunds work').locator(f'.spec-badge:text-is("#{t4["number"]}")').count() == 1, 'spec: a checklist line (- [ ] …) shows its ticket too')
    ok(li('Pay with card').locator(f'.spec-badge:text-is("#{t2["number"]}")').count() == 0, 'spec: tickets are not shown on the wrong line')
    ok(pg.locator(f'.spec-line .spec-badge:text-is("#{t3["number"]}")').count() == 0, 'spec: a ticket with no line shows no badge')
    ok(li('Pay with card').locator('a.spec-badge').first.get_attribute('href') == f'#/t/{t1["number"]}', 'spec: the badge links to the ticket')
    ok(not errs, 'no page errors ' + '; '.join(errs))
    b.close()
sys.exit(0 if all(R) else 1)
