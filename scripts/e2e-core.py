# Browser test of the core ticket flows: create, edit, assign, comment and close, plus what happens to
# typed text when the network or server fails. Needs: pip install playwright, and Chrome.
#   npx wrangler pages dev --binding LOG_LOGIN_CODES=1      (a fresh local database with one account already set up)
#   CHROME=/usr/bin/google-chrome python3 scripts/e2e-core.py
from playwright.sync_api import sync_playwright
import os, re, sys, json, time
R = []
def ok(c, m): R.append(bool(c)); print('ok  ' if c else 'FAIL', m)
BASE=os.environ.get('BASE','http://localhost:8788')
EMAIL=f'core{int(time.time())}@example.com'
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width':1280,'height':900}); pg = ctx.new_page()
    errs=[]; pg.on('pageerror', lambda e: errs.append('pageerror: '+str(e))); pg.on('console', lambda m: errs.append('console: '+m.text) if m.type=='error' else None)
    # sign up
    pg.goto(BASE+'/#/signup'); pg.wait_for_timeout(1200)
    pg.fill('input[placeholder="Your project or company"]', 'Core Flows'); pg.fill('input[autocomplete="name"]', 'Casey Tester'); pg.fill('input[type=email]', EMAIL)
    pg.click('text=Email me a code'); pg.wait_for_timeout(1200)
    pg.fill('input[inputmode="numeric"]', re.search(r'dev: (\d{6})', pg.inner_text('body')).group(1)); pg.keyboard.press('Enter'); pg.wait_for_timeout(2000)

    # 1. create (text with markdown, <>, Hebrew, emoji, quotes)
    TITLE = 'Fix "header" wrap on <phones> — שלום 🙂'
    BODY = 'Line one\n\n- [ ] step a\n- [ ] step b\n\nמה שלומך? `code <x>` & more'
    pg.goto(BASE+'/#/new'); pg.wait_for_timeout(800)
    pg.fill('input[placeholder^="What"]', TITLE); pg.fill('textarea', BODY)
    pg.click('text=Create ticket'); pg.wait_for_timeout(1500)
    ok(re.search(r'#/t/1$', pg.url), 'create: lands on the new ticket ' + pg.url)
    t = pg.evaluate("async () => (await (await fetch('/api/tickets/1',{headers:{'x-bench':'1'}})).json()).ticket")
    ok(t['title']==TITLE, 'create: title saved exactly (quotes, <>, Hebrew, emoji)')
    ok(t['body']==BODY, 'create: details saved exactly (markdown, Hebrew, backticks)')
    ok('step a' in pg.inner_text('body') and pg.input_value('textarea.title-input')==TITLE, 'create: page shows the title and details as typed')

    # 2. edit description: save, then cancel
    pg.click('button:text-is("Edit")'); pg.wait_for_timeout(300)
    pg.fill('section.desc textarea', 'Edited details — עריכה\n\nsecond para'); pg.click('text=Save description'); pg.wait_for_timeout(900)
    pg.reload(); pg.wait_for_timeout(1200)
    ok('Edited details' in pg.inner_text('body') and 'second para' in pg.inner_text('body'), 'edit: description change survives a reload')
    pg.click('button:text-is("Edit")'); pg.wait_for_timeout(300); pg.fill('section.desc textarea', 'SHOULD NOT SAVE'); pg.click('button:text-is("Cancel")'); pg.wait_for_timeout(300)
    ok('SHOULD NOT SAVE' not in pg.inner_text('body') and 'Edited details' in pg.inner_text('body'), 'edit: cancel leaves the description alone')

    # 3. properties + assign
    pg.select_option('select:has(option:text-is("Doing"))', label='Doing'); pg.wait_for_timeout(600)
    pg.select_option('select:has(option:text-is("Urgent"))', label='Urgent'); pg.wait_for_timeout(600)
    pg.click('button:text-is("Take it")'); pg.wait_for_timeout(800)
    t = pg.evaluate("async () => (await (await fetch('/api/tickets/1',{headers:{'x-bench':'1'}})).json()).ticket")
    me = pg.evaluate("async () => (await (await fetch('/api/session',{headers:{'x-bench':'1'}})).json()).user.id")
    ok(t['status']=='doing' and t['priority']=='urgent' and t['assignee_id']==me, 'properties: status, priority and "Take it" all saved')
    pg.select_option('select:has(option:text-is("Claude"))', label='Claude'); pg.wait_for_timeout(600)
    t = pg.evaluate("async () => (await (await fetch('/api/tickets/1',{headers:{'x-bench':'1'}})).json()).ticket")
    ok(t['assignee_id']!=me, 'assign: can hand it to Claude')

    # 4. comment
    C1 = 'First comment — שלום, with a < b > c and a "quote"\nand a second line'
    pg.fill('#composer-ticket', C1); pg.click('button:text-is("Comment")'); pg.wait_for_timeout(1000)
    ok(pg.input_value('#composer-ticket')=='', 'comment: box clears after posting')
    pg.reload(); pg.wait_for_timeout(1200)
    body = pg.inner_text('body')
    ok('First comment' in body and 'a < b > c' in body and 'second line' in body, 'comment: shown after reload exactly as typed')
    d = pg.evaluate("async () => (await (await fetch('/api/tickets/1',{headers:{'x-bench':'1'}})).json())")
    texts = [c.get('body') for c in d.get('timeline', d.get('comments', [])) if c.get('body')]
    ok(C1 in texts, 'comment: stored text identical to what was typed')

    # 5. comment + status change in one go, then close
    pg.fill('#composer-ticket', 'Moving to review'); pg.select_option('select:has(option:text-is("Set to Review"))', label='Set to Review'); pg.click('button:text-is("Comment")'); pg.wait_for_timeout(1000)
    t = pg.evaluate("async () => (await (await fetch('/api/tickets/1',{headers:{'x-bench':'1'}})).json()).ticket")
    ok(t['status']=='review', 'comment + status: status changed with the comment')
    pg.keyboard.press('Escape'); pg.click('body', position={'x':5,'y':5}); 
    pg.select_option('select:has(option:text-is("Done"))', label='Done'); pg.wait_for_timeout(800)
    t = pg.evaluate("async () => (await (await fetch('/api/tickets/1',{headers:{'x-bench':'1'}})).json()).ticket")
    ok(t['status']=='done' and t['closed_at'], 'close: ticket closed (done, closed_at set)')
    pg.goto(BASE+'/#/tickets'); pg.wait_for_timeout(1200)
    ok('Fix "header"' not in pg.inner_text('body'), 'close: closed ticket leaves the Open list')

    # 6. no lost text when something goes wrong
    pg.goto(BASE+'/#/t/1'); pg.wait_for_timeout(1000)
    pg.route('**/api/comments', lambda r: r.abort())
    LOST = 'Do not lose me — אל תאבד'
    pg.fill('#composer-ticket', LOST); pg.click('button:text-is("Comment")'); pg.wait_for_timeout(1200)
    ok(pg.input_value('#composer-ticket')==LOST, 'failed comment (network down): text is still in the box')
    ok(re.search(r'(couldn.t|failed|error|try again|offline|network)', pg.inner_text('body'), re.I) is not None, 'failed comment: person is told it didn’t go')
    pg.unroute('**/api/comments'); pg.click('button:text-is("Comment")'); pg.wait_for_timeout(1000)
    ok(LOST in pg.inner_text('body') and pg.input_value('#composer-ticket')=='', 'failed comment: retry posts it')

    pg.route('**/api/comments', lambda r: r.fulfill(status=500, content_type='application/json', body='{"error":"Something went wrong on the server"}'))
    pg.fill('#composer-ticket', 'server error text'); pg.click('button:text-is("Comment")'); pg.wait_for_timeout(1000)
    ok(pg.input_value('#composer-ticket')=='server error text', 'comment with server 500: text kept')
    pg.unroute('**/api/comments'); pg.fill('#composer-ticket', '')

    # double click posts once
    pg.fill('#composer-ticket', 'double click me'); pg.dblclick('button:text-is("Comment")'); pg.wait_for_timeout(1500)
    n = pg.inner_text('body').count('double click me')
    ok(n==1, f'double-click on Comment posts once (saw {n})')

    # edit description failing
    pg.route('**/api/tickets/1', lambda r: r.abort() if r.request.method=='PATCH' else r.continue_())
    pg.click('button:text-is("Edit")'); pg.wait_for_timeout(300); pg.fill('section.desc textarea', 'unsaved edit — לא נשמר'); pg.click('text=Save description'); pg.wait_for_timeout(1200)
    still = pg.query_selector('section.desc textarea')
    ok(still is not None and still.input_value()=='unsaved edit — לא נשמר', 'failed description save: editor stays open with the text')
    pg.unroute('**/api/tickets/1'); pg.click('text=Save description'); pg.wait_for_timeout(1000)
    pg.reload(); pg.wait_for_timeout(1000)
    ok('unsaved edit' in pg.inner_text('body'), 'failed description save: retry saves it')

    # new ticket form failing
    pg.goto(BASE+'/#/new'); pg.wait_for_timeout(800)
    pg.route('**/api/tickets', lambda r: r.abort() if r.request.method=='POST' else r.continue_())
    pg.fill('input[placeholder^="What"]', 'Keep my title'); pg.fill('textarea', 'Keep my details — פרטים')
    pg.click('text=Create ticket'); pg.wait_for_timeout(1200)
    ok(pg.input_value('input[placeholder^="What"]')=='Keep my title' and pg.input_value('textarea')=='Keep my details — פרטים', 'failed ticket create: form keeps title and details')
    pg.unroute('**/api/tickets'); pg.click('text=Create ticket'); pg.wait_for_timeout(1500)
    ok(re.search(r'#/t/2$', pg.url) is not None, 'failed ticket create: retry creates it (#2)')

    # draft survives navigating away and back?
    pg.fill('#composer-ticket', 'draft in progress'); pg.goto(BASE+'/#/tickets'); pg.wait_for_timeout(600); pg.goto(BASE+'/#/t/2'); pg.wait_for_timeout(900)
    ok(pg.input_value('#composer-ticket')=='draft in progress', 'draft comment kept after navigating away and back')
    pg.goto(BASE+'/#/t/1'); pg.wait_for_timeout(900)
    ok(pg.input_value('#composer-ticket')=='', 'a draft on one ticket doesn’t show up on another')
    pg.goto(BASE+'/#/t/2'); pg.wait_for_timeout(600); pg.fill('#composer-ticket', 'draft before reload'); pg.wait_for_timeout(200); pg.reload(); pg.wait_for_timeout(1200)
    ok(pg.input_value('#composer-ticket')=='draft before reload', 'draft comment kept after a reload')
    pg.click('button:text-is("Comment")'); pg.wait_for_timeout(900); pg.reload(); pg.wait_for_timeout(1000)
    ok(pg.input_value('#composer-ticket')=='', 'posting a draft clears it')

    real = [e for e in errs if 'Failed to load resource' not in e and 'net::ERR' not in e and 'Can’t reach' not in e]
    ok(not real, 'no unexpected console errors' + (': ' + str(real) if real else ''))
    b.close()
print(f'\n{R.count(False)} FAILED' if False in R else '\nall passed')
sys.exit(1 if False in R else 0)
