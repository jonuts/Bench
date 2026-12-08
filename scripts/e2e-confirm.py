# Every delete asks first and says what will be lost: ticket, bulk delete, spec, demo, comment, screen, milestone,
# and a whole workspace (a dialog with counts that needs the workspace's name typed before the button works).
#   npx wrangler pages dev --port 8802 --binding LOG_LOGIN_CODES=1      (fresh local database)
#   BASE=http://localhost:8802 python3 scripts/e2e-confirm.py
from playwright.sync_api import sync_playwright
import os, json, time, sys
BASE = os.environ.get('BASE', 'http://localhost:8788')
R = []
def ok(c, m): R.append(bool(c)); print('ok  ' if c else 'FAIL', m)
H = {'x-bench': '1', 'content-type': 'application/json'}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}); pg = ctx.new_page()
    post = lambda path, d: ctx.request.post(BASE + '/api' + path, data=json.dumps(d), headers=H).json()
    email = f'cf{int(time.time())}@example.com'
    code = post('/signup/code', {'email': email})['dev_code']
    post('/signup', {'name': 'Cory Confirm', 'email': email, 'code': code, 'workspace_name': 'Confirms'})
    msgs = []
    def on_dialog(d): msgs.append(d.message); d.dismiss()      # say no, so nothing is deleted
    pg.on('dialog', on_dialog)
    def last_after(action):
        n = len(msgs); action(); pg.wait_for_timeout(500)
        return msgs[-1] if len(msgs) > n else None

    # ticket with 2 comments and a subtask
    t1row = post('/tickets', {'title': 'Parent ticket'})['ticket']; t1 = t1row['number']
    post('/tickets', {'title': 'Child', 'parent_number': t1})
    post('/comments', {'parent_type': 'ticket', 'parent_id': t1row['id'], 'body': 'one'}); post('/comments', {'parent_type': 'ticket', 'parent_id': t1row['id'], 'body': 'two'})
    pg.goto(BASE + f'/#/t/{t1}'); pg.wait_for_selector('textarea.title-input'); pg.wait_for_timeout(500)
    # open the ticket's "more" menu and click Delete ticket
    menu = pg.locator('.more-menu button:has-text("More")')
    m = last_after(lambda: (menu.click(), pg.click('text=Delete ticket')))
    ok(m and '2 comments' in m and '1 subtask' in m and 'can’t be undone' in m and 'Parent ticket' in m, 'ticket: ' + str(m))

    # bulk delete
    pg.goto(BASE + '/#/tickets?q=status:open'); pg.wait_for_selector('text=Parent ticket'); pg.wait_for_timeout(500)
    pg.click('button:text-is("Select")'); pg.click('button:text-is("All")'); pg.wait_for_timeout(300)
    m = last_after(lambda: pg.click('.bulk-bar button.danger'))
    ok(m and '2 tickets' in m and '2 comments' in m and 'can’t be undone' in m, 'bulk: ' + str(m))

    # spec with a revision history, comment
    s = post('/specs', {'title': 'Checkout spec', 'body': 'v1'})['spec']
    ctx.request.patch(BASE + f'/api/specs/{s["number"]}', data=json.dumps({'body': 'v2', 'version': s['version']}), headers=H)
    post('/comments', {'parent_type': 'spec', 'parent_id': s['id'], 'body': 'a spec comment'})
    pg.goto(BASE + f'/#/specs/{s["number"]}'); pg.wait_for_selector('text=Delete spec'); pg.wait_for_timeout(500)
    m = last_after(lambda: pg.click('text=Delete spec'))
    ok(m and 'Checkout spec' in m and 'revision' in m and '1 comment' in m and 'can’t be undone' in m, 'spec: ' + str(m))

    # demo
    d = post('/demos', {'title': 'Header demo'})['demo']
    pg.goto(BASE + f'/#/demos/{d["number"]}'); pg.wait_for_selector('button.danger:has-text("Delete")'); pg.wait_for_timeout(500)
    m = last_after(lambda: pg.click('button.danger:has-text("Delete")'))
    ok(m and 'Header demo' in m and 'HTML' in m and 'can’t be undone' in m, 'demo: ' + str(m))

    # milestone
    post('/milestones', {'title': 'Launch'})
    pg.goto(BASE + '/#/milestones'); pg.wait_for_selector('text=Launch'); pg.wait_for_timeout(500)
    n = len(msgs)
    pg.locator('button:has-text("Delete"), a:has-text("Delete")').first.click(); pg.wait_for_timeout(500)
    m = msgs[-1] if len(msgs) > n else None
    ok(m and 'goals' in m and 'tickets stay' in m, 'milestone: ' + str(m))

    # nothing was actually deleted
    left = ctx.request.get(BASE + '/api/tickets?q=status:all').json()['total']
    ok(left == 2, f'saying no deleted nothing ({left} tickets left)')

    # workspace: your only one can't be deleted; with a second one, the dialog counts what is lost and wants the name typed
    pg.goto(BASE + '/#/settings?s=delete'); pg.wait_for_selector('#set-delete'); pg.wait_for_timeout(500)
    ok(pg.locator('#set-delete >> text=only workspace').count() == 1 and pg.locator('#set-delete button.danger').count() == 0, 'workspace: only workspace has no delete button')
    ws1 = ctx.request.get(BASE + '/api/session').json()['workspace']['id']
    ws2 = post('/workspaces', {'name': 'Scratch space'})['workspace']['id']
    h2 = dict(H, **{'x-bench-workspace': str(ws2)})
    for i in range(3): ctx.request.post(BASE + '/api/tickets', data=json.dumps({'title': f'Scratch {i}'}), headers=h2)
    pg.evaluate(f"() => localStorage.setItem('bench:ws', '{ws2}')")
    pg.goto(BASE + '/#/settings?s=delete'); pg.reload(); pg.wait_for_selector('#set-delete button.danger'); pg.wait_for_timeout(500)
    pg.click('#set-delete button.danger')
    pg.wait_for_selector('.modal input'); pg.wait_for_timeout(500)
    dlg = pg.locator('.modal').inner_text()
    btn = pg.locator('.modal button.danger')
    ok('3 tickets' in dlg and 'Scratch space' in dlg and 'can’t be undone' in dlg, 'workspace dialog says what is lost: ' + dlg.replace('\n', ' ')[:200])
    ok(btn.is_disabled(), 'workspace: delete button is off until the name is typed')
    pg.fill('.modal input', 'scratch'); ok(btn.is_disabled(), 'workspace: a wrong name keeps it off')
    pg.fill('.modal input', 'Scratch space'); ok(btn.is_enabled(), 'workspace: the right name turns it on')
    pg.keyboard.press('Escape'); pg.wait_for_timeout(300)
    ok(ctx.request.get(BASE + '/api/session').json()['workspaces'].__len__() == 2, 'workspace: cancelling deleted nothing')
    pg.click('#set-delete button.danger'); pg.wait_for_selector('.modal input'); pg.fill('.modal input', 'Scratch space'); pg.wait_for_timeout(200)
    pg.click('.modal button.danger'); pg.wait_for_timeout(1500)
    ok(pg.evaluate("() => localStorage.getItem('bench:ws')") == str(ws1), 'workspace: the app moved to the other workspace and forgot the deleted one')
    ok(pg.locator('.brand-text').inner_text().find('Confirms') >= 0, 'workspace: the top bar shows the remaining workspace')
    ok(len(ctx.request.get(BASE + '/api/session').json()['workspaces']) == 1, 'workspace: it is really gone')
    b.close()
print('all passed' if all(R) else f'{R.count(False)} FAILED'); sys.exit(0 if all(R) else 1)
