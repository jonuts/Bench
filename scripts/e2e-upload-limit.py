# The UI refuses an oversized file before uploading it, with a plain message, and still uploads a normal one.
#   npx wrangler pages dev --port 8802 --binding LOG_LOGIN_CODES=1      (fresh local database)
#   BASE=http://localhost:8802 python3 scripts/e2e-upload-limit.py
from playwright.sync_api import sync_playwright
import os, json, time, sys, tempfile
BASE = os.environ.get('BASE', 'http://localhost:8788')
R = []
def ok(c, m): R.append(bool(c)); print('ok  ' if c else 'FAIL', m)
H = {'x-bench': '1', 'content-type': 'application/json'}
d = tempfile.mkdtemp()
big = os.path.join(d, 'huge-video.mov'); open(big, 'wb').write(b'\0' * (26 * 1024 * 1024))
small = os.path.join(d, 'notes.txt'); open(small, 'wb').write(b'hello')
with sync_playwright() as p:
    b = p.chromium.launch(executable_path=os.environ.get('CHROME') or None, args=['--no-sandbox'])
    ctx = b.new_context(viewport={'width': 1280, 'height': 900}); pg = ctx.new_page()
    post = lambda path, dd: ctx.request.post(BASE + '/api' + path, data=json.dumps(dd), headers=H).json()
    email = f'upl{int(time.time())}@example.com'
    code = post('/signup/code', {'email': email})['dev_code']
    post('/signup', {'name': 'Una Upload', 'email': email, 'code': code, 'workspace_name': 'Uploads'})
    n = post('/tickets', {'title': 'Has files'})['ticket']['number']
    posts = []
    pg.on('request', lambda r: posts.append(r.url) if r.method == 'POST' and r.url.endswith('/api/files') else None)
    pg.goto(BASE + f'/#/t/{n}'); pg.wait_for_selector('textarea.title-input'); pg.wait_for_timeout(500)
    # the comment composer's Attach input, and the ticket's own file picker
    inputs = pg.locator('input[type=file]')
    inputs.first.set_input_files(big)
    pg.wait_for_selector('.toast.error', timeout=5000)
    msg = pg.inner_text('.toast.error')
    ok('huge-video.mov' in msg and '26.0 MB' in msg and '25 MB limit' in msg, 'toast names the file, its size and the limit: ' + msg)
    ok(not posts, 'nothing was sent to the server for the oversized file')
    inputs.first.set_input_files(small); pg.wait_for_timeout(1500)
    ok(len(posts) == 1 and 'notes.txt' in pg.inner_text('body'), 'a normal file still uploads')
    # the same limit from the server, e.g. an API client or an old tab
    r = ctx.request.post(BASE + '/api/files', headers={'x-bench': '1'}, multipart={'file': {'name': 'x.bin', 'mimeType': 'application/octet-stream', 'buffer': b'\0' * (26 * 1024 * 1024)}})
    ok(r.status == 413 and '25 MB limit' in r.json().get('error', ''), f'server refuses it too ({r.status}): ' + r.json().get('error', ''))
    b.close()
print('all passed' if all(R) else f'{R.count(False)} FAILED'); sys.exit(0 if all(R) else 1)
