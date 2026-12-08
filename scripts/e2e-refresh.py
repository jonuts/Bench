# Open pages pick up changes made elsewhere (here: Claude through the MCP endpoint, and a comment edit)
# without a manual refresh: open ticket (status + comments), list, board and activity.
#   npx wrangler pages dev --port 8802 --binding LOG_LOGIN_CODES=1      (fresh local database)
#   BASE=http://localhost:8802 python3 scripts/e2e-refresh.py
from playwright.sync_api import sync_playwright
import os, json, time, urllib.request, sys
BASE = os.environ.get('BASE', 'http://localhost:8788')
R = []
def ok(c, m): R.append(bool(c)); print('ok  ' if c else 'FAIL', m)
H = {'x-bench': '1', 'content-type': 'application/json'}
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}); pg = ctx.new_page()
    post = lambda path, d: ctx.request.post(BASE + '/api' + path, data=json.dumps(d), headers=H).json()
    email = f'refresh{int(time.time())}@example.com'
    code = post('/signup/code', {'email': email})['dev_code']
    post('/signup', {'name': 'Rae Refresh', 'email': email, 'code': code, 'workspace_name': 'Refresh'})
    token = post('/tokens', {'name': 'e2e'})['token']
    rid = [0]
    def mcp(name, args):
        rid[0] += 1
        req = urllib.request.Request(BASE + '/mcp', data=json.dumps({'jsonrpc': '2.0', 'id': rid[0], 'method': 'tools/call', 'params': {'name': name, 'arguments': args}}).encode(),
                                     headers={'authorization': 'Bearer ' + token, 'content-type': 'application/json'})
        r = json.load(urllib.request.urlopen(req)); assert not r['result'].get('isError'), r; return r
    t1 = post('/tickets', {'title': 'Alpha ticket'})['ticket']['number']
    cm = post('/comments', {'parent_type': 'ticket', 'parent_id': t1, 'body': 'my first words'})['comment']['id']
    poll = lambda: pg.evaluate("() => dispatchEvent(new Event('focus'))")   # same thing the 30 s timer does
    def wait(js, what, arg=None):
        try: pg.wait_for_function(js, arg=arg, timeout=8000); ok(True, what)
        except Exception: ok(False, what)

    # open ticket: status and a new comment from Claude, then an edited comment
    pg.goto(BASE + f'/#/t/{t1}'); pg.wait_for_selector('text=my first words'); pg.wait_for_timeout(600)
    mcp('update_ticket', {'number': t1, 'status': 'doing'})
    mcp('add_comment', {'number': t1, 'text': 'Claude says hi'})
    poll()
    wait("() => document.body.innerText.includes('Claude says hi')", 'ticket page: new comment from Claude appears')
    wait("() => document.querySelector('[aria-label=Status] [aria-current=step]')?.innerText.trim() === 'Doing'", 'ticket page: status change from Claude appears')
    ctx.request.patch(BASE + f'/api/comments/{cm}', data=json.dumps({'body': 'my words, edited elsewhere'}), headers=H)
    poll()
    wait("() => document.body.innerText.includes('edited elsewhere')", 'ticket page: an edited comment appears')
    ctx.request.delete(BASE + f'/api/comments/{cm}', headers=H)
    poll()
    wait("() => !document.body.innerText.includes('edited elsewhere')", 'ticket page: a deleted comment disappears')

    # list
    pg.goto(BASE + '/#/tickets?q=status:open'); pg.wait_for_selector('text=Alpha ticket'); pg.wait_for_timeout(600)
    mcp('create_ticket', {'title': 'Made by Claude for the list'})
    poll(); wait("() => document.body.innerText.includes('Made by Claude for the list')", 'list: a ticket created via MCP appears')
    mcp('update_ticket', {'number': t1, 'title': 'Alpha renamed by Claude'})
    poll(); wait("() => document.body.innerText.includes('Alpha renamed by Claude')", 'list: a rename via MCP appears')

    # board
    pg.goto(BASE + '/#/tickets?q=status:open&mode=board'); pg.wait_for_selector('.card'); pg.wait_for_timeout(600)
    mcp('create_ticket', {'title': 'Made by Claude for the board', 'status': 'review'})
    poll(); wait("() => document.body.innerText.includes('Made by Claude for the board')", 'board: a ticket created via MCP appears')

    # activity
    pg.goto(BASE + '/#/activity'); pg.wait_for_selector('.feed'); pg.wait_for_timeout(600)
    mcp('create_ticket', {'title': 'Made by Claude for the feed'})
    poll(); wait("() => document.body.innerText.includes('Made by Claude for the feed')", 'activity: new entry appears')

    # a change in the first seconds after load is not swallowed by the first poll
    pg.goto(BASE + '/#/tickets?q=status:open'); pg.reload(); pg.wait_for_selector('text=Alpha renamed'); pg.wait_for_timeout(800)
    mcp('create_ticket', {'title': 'Right after load'})
    poll(); wait("() => document.body.innerText.includes('Right after load')", 'first change after page load shows up')
    b.close()
print('all passed' if all(R) else f'{R.count(False)} FAILED'); sys.exit(0 if all(R) else 1)
