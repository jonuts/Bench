# Bench

A small project tracker for the two people behind Lug to Lug (microbrands.store).
It borrows the parts of Asana and Lighthouse that matter for two people, and adds
screenshot markup and HTML demos. It runs on Cloudflare Pages with D1 (database)
and R2 (images), all on the free tier.

**What's in it**

- **Tickets** with numbers (#12), kinds (feedback, bug, feature, task), statuses
  (New → To do → Doing → Review → Done, or Won't do), priority, assignee, due date,
  tags, milestone, spec and the page URL on your site. List or board view, with
  drag and drop between columns.
- **Lighthouse-style search** that you can save as views:
  `status:open kind:bug tag:brands assignee:me -tag:mobile sort:priority`
  (click the ? next to the search box for the full list). A search takes up to 20
  words and filter values; longer ones are refused with a plain message.
- **Quick add**: type a title and press Enter. Filters work there too:
  `Header wraps on phones kind:bug tag:brands priority:high`.
- **Screens**: paste a screenshot (Ctrl/⌘ V) anywhere on a ticket, the new-ticket form,
  a comment, the Screens page or a spec. Drop files, or pick them.
- **Markup**: numbered pins with notes, arrows, boxes, highlighter, freehand and text,
  with undo. Colours are orange, blue, ink and white, so nothing depends on
  telling red from green. Markup stays editable; a flattened copy is used inside specs
  and for downloads.
- **Discussion** on every ticket, spec and demo. Status changes and edits show
  in the timeline Lighthouse-style, and you can change status while commenting.
- **Specs**: markdown documents with every revision kept. Each of you signs off
  on a revision. When you've both signed the latest one, the spec becomes
  **Agreed**. Editing it afterwards sends it back to review. If you both edit at once,
  Bench notices and lets you choose what to keep.
- **Demos**: write HTML and preview it at phone, tablet and desktop width.
  The "Lug to Lug page" template loads the live site's stylesheet, header and footer,
  so mockups look like the real thing. Demos run sandboxed and autosave.
- **Tickets from spec lines**: hover any line of a spec and click *+ ticket*; the ticket remembers
  the line, the spec shows `#N` beside it, and the ticket says so if the line is later edited.
- **Milestones** with progress bars.
- **Activity** feed with an unread badge, and unread dots on tickets your partner
  changed since you last opened them.
- **Subtasks**: break a ticket into smaller tickets, with a progress bar on the parent.
- **Links** between tickets: *blocks / blocked by*, *related to* and *duplicate of*.
  Blocked tickets are marked everywhere until the blocker closes; marking a duplicate closes it.
- **Recurring tickets**: daily, workdays (Sun–Thu or Mon–Fri), weekly, every 2 weeks,
  monthly, quarterly or yearly. Closing one creates the next, with its checklist unticked.
- **Templates** for the New ticket form (Bug report, Page feedback and Feature to start;
  edit them in Settings, or save any ticket as one).
- **Bulk edit**: select tickets (hover a row, or press X) and change status, assignee,
  priority, milestone or tags, move or delete them all at once.
- **Calendar**: tickets on their due dates by month; drag to reschedule, or drag in from
  “No due date”. Milestones show on their target dates. On phones it’s an agenda list.
- **My work**: every open ticket assigned to you, across all your workspaces, by due date.
- **Assign tickets to Claude**: a *Claude* member in every workspace; ask Claude to pick up
  its tickets through the connector, and its work shows as “Jonah (via Claude)”.
- **@mentions and Inbox**: `@dana` in a comment or description notifies her. The Inbox
  collects mentions, assignments, and comments on or closes of tickets you opened or own,
  from every workspace.
- **Push notifications** on phones and computers (no setup), and optional **email**.
- **Install as an app** on a phone or computer, with recent pages readable offline.
- **Command menu** (Ctrl/⌘ K) and **keyboard shortcuts** everywhere (press ? to see them).
- **Archive** old milestones, specs and demos to keep lists short.
- **Move tickets** to another workspace (with comments and files).
- **GitHub**: `LTL-12` in a commit, pull request or branch links it to ticket #12;
  `Fixes LTL-12` closes it on merge.
- **API tokens** and **webhooks** (Slack and Discord work out of the box).
- **Feedback button** for your website: visitors send a marked-up screenshot that becomes a ticket.
- **Sign-up**: anyone can create their own workspace; sign in with Google or an email code.
- **Import** a Bench backup or a CSV from a spreadsheet, Trello, Asana, Jira and so on.
- Files of any type on tickets and comments, not just images.
- **Checklists**: `- [ ] step` in a ticket description becomes a box you can tick.
- Hebrew works everywhere (text direction is detected per paragraph).
- **Send to Bench** bookmarklet (in Settings): one click on any page of your site
  opens a new feedback ticket with that page's URL filled in.
- **Workspaces** for separate projects (the Bench menu at the top left → New workspace). Each has its own
  tickets, specs, demos, screens, milestones, views and members. Invites add someone
  to one workspace only; type an email in Settings → People to send the link (needs the email setup below), or copy it. Someone who already has an account joins another workspace
  through an invite link, using their existing password.
- JSON backup per workspace from Settings.
- **Delete a workspace** (Settings, owner only): the dialog counts what will be lost and wants the name typed. Your last workspace can’t be deleted.
- **Delete your account** (Settings → Your account): workspaces where you’re the only person are deleted; in shared ones you leave (the earliest-joined member becomes owner if you owned it) and what you wrote stays, shown as “Someone”. The dialog lists each workspace and wants your email typed.

## Deploy (about 5 minutes)

You need Node 20 or newer and a Cloudflare account. R2 has to be switched on once
in the dashboard (R2 Object Storage → enable; the free tier is enough).

```sh
npm install
npx wrangler login
npm run setup
```

`npm run setup` creates the D1 database `bench-db`, the R2 bucket `bench-files`
and the Pages project `bench`, writes the database id into `wrangler.toml`,
and deploys. It prints your address, something like `https://bench-xxx.pages.dev`.

Then:

1. Open the address straight away. The first person to open it creates the owner account.
2. Go to **Settings → People → Make an invite link** and send it to your partner.
3. Optional: in the Cloudflare dashboard, give the project a domain like
   `bench.microbrands.store` (Workers & Pages → bench → Custom domains).

To deploy changes later: `npm run deploy`.

### If you'd rather do it by hand

```sh
npx wrangler d1 create bench-db            # copy the database_id into wrangler.toml
npx wrangler r2 bucket create bench-files
npx wrangler pages project create bench --production-branch main
npx wrangler pages deploy --branch main
```

### Deploying from GitHub (automatic deploys)

A Pages project is either git-connected or upload-only, and that can't be changed
later, so pick this route instead of `npm run setup` above.

1. Create the database and bucket, either with `npm run setup -- --git` (then commit
   and push `wrangler.toml`) or in the dashboard: Storage & Databases → D1 → Create
   `bench-db` (paste its id into `wrangler.toml`), and R2 → Create bucket `bench-files`.
2. Workers & Pages → Create → Pages → Connect to Git → pick the repo.
3. Production branch `main`, framework preset None, build command empty,
   build output directory `public`. Save and deploy.

Pages reads the D1 and R2 bindings from `wrangler.toml`. Every push to `main`
deploys; other branches get preview URLs.

### Check a deploy (production smoke test)

After a deploy, run the smoke test against the live address:

```sh
BASE=https://benchpm.win npm run smoke:prod
```

On its own it only reads: pages, every app file the service worker and front end load,
security headers, the 404 page, sign-in settings, and the connector's sign-in metadata.
Add an API token (Settings → API tokens) to also check the signed-in flow:

```sh
BASE=https://benchpm.win BENCH_TOKEN=bench_… npm run smoke:prod
```

That makes a scratch workspace named “Smoke test …”, creates a ticket, comments, searches,
uploads a file, saves a spec, asks the connector for the ticket, then deletes the workspace
(files included). Your other workspaces are only read. If a run stops halfway it names the
workspace to delete by hand, and the next run lists any left over. It exits non-zero on any failure.

## Tests without wrangler

`npm run test:apple-signin`, `test:google-signin`, `test:review-login` and `test:first-screen`
run the server inside Node against an in-memory database (`scripts/lib/in-process.mjs`), so
they need nothing installed beyond Node 22.13 or newer. The other `test:*` scripts talk to
`wrangler pages dev`.

## Local development

```sh
npx wrangler pages dev      # http://localhost:8788, with a local database and bucket
```

There's no build step. The front end is plain ES modules (Preact + htm, vendored
in `public/vendor`), so you can edit a file and reload.

## Optional: capture pages from Bench

With this on, tickets with a page URL get a **Capture page** button that takes a
full-page screenshot at desktop or phone width, using Cloudflare Browser Rendering.

1. Create an API token (My Profile → API Tokens → Create custom token) with the
   permission **Account → Browser Rendering → Edit**.
2. Add two secrets, then redeploy:

```sh
npx wrangler pages secret put CF_ACCOUNT_ID    # your account id (dashboard sidebar)
npx wrangler pages secret put CF_API_TOKEN
npm run deploy
```

The Workers Free plan includes 10 minutes of browser time a day (at most one capture every 10 seconds), which is plenty for occasional captures.

## Optional: push to the iOS app

The iOS app registers its device with Bench and gets notifications through Apple (APNs).
Web push keeps working for the installed web app. In the Apple Developer account, make a key
with **Apple Push Notifications service (APNs)** (Certificates, Identifiers & Profiles → Keys),
download the `.p8` file once, then:

```sh
npx wrangler pages secret put APNS_KEY_ID        # the key's 10-character id
npx wrangler pages secret put APNS_TEAM_ID       # your team id (Membership details)
npx wrangler pages secret put APNS_PRIVATE_KEY   # paste the whole .p8 file
npx wrangler pages secret put APNS_TOPIC         # the app's bundle id
npm run deploy
```

Without these, iOS devices are skipped and nothing else changes.

## Security notes

- Passwords are hashed with PBKDF2; sessions are random tokens in an HttpOnly cookie,
  stored hashed. Sign-in is rate-limited: sign-in codes per address and per email (10 per
  15 minutes each) and 80 code emails a day in all, so bots can't use up the email quota;
  code guesses 60 per 15 minutes per address and 20 wrong codes a day per email. Once a cap
  is reached, people sign in with Google or wait until tomorrow.
- Sign-up is open: once email codes or Google are set up, anyone can create an account
  with a workspace of their own (it sees nothing of yours). To close it, set
  `SIGNUPS = "off"` (see [Sign-up](#sign-up)). Invite links last 7 days, work once and
  add the person to one workspace only.
- Everything is checked against workspace membership on the server: lists, links to
  tickets, specs, demos, files and comments, and exports.
- Password resets only exist while password sign-in is on (before email codes or Google are
  set up). Then, in Settings you can make a reset link for someone only if every workspace
  they're in is one you're in too, because a password opens all of them.
- Locked out yourself? With email codes or Google, just sign in again. With passwords, from
  your computer: `npx wrangler login`, then
  `npm run reset-link -- you@example.com https://your-bench.pages.dev`.
- Uploaded files and demos are only served to signed-in users. Demos run in a sandbox,
  so their scripts can't reach Bench or your session.
- Anyone can download a backup of a workspace they’re in, and delete their own account (signed in to the app only; API tokens and
  connected apps can’t). That removes their sessions, tokens, app connections, push subscriptions, inbox and open invite links,
  and frees their email for a new sign-up. The only administrator (`ADMIN_EMAILS`) can’t delete their account.
- Want a second lock? Put the site behind Cloudflare Access (Zero Trust → Access →
  Applications), free for up to 50 people.

## Feedback button

Settings → **Feedback button** gives you one line to add to your website:

```html
<script src="https://benchpm.pages.dev/widget.js" data-bench="fb_…" async></script>
```

A small button appears in the corner. Clicking it takes a screenshot of what’s on screen; the
person marks it up (box or pen), writes a note and, optionally, their name and email. It arrives
as a **Feedback** ticket with the screenshot, the page address, the browser and window size,
and any JavaScript errors the page showed (put the script early in the page to catch more of
them). Everyone in the workspace gets it in their Inbox.

Only sites on the workspace’s allowed list can use it (your site is always on it; add staging
addresses in Settings), each visitor is rate-limited, and “New key” retires an old snippet.
**Try it** opens a test page so you can see it working before touching your site. The
screenshot library (modern-screenshot, MIT) only loads when someone clicks the button.

## Feedback about Bench itself

Set `FEEDBACK_WORKSPACE_ID` to the id of your own workspace under `[vars]` in
`wrangler.toml` (the id is the number in `?ws=` links), then deploy, and everyone signed in
gets a **Send feedback** button in the top bar (under More on phones). A short form (message, optional screenshot)
creates a Feedback ticket in that workspace, marked "From Jane <jane@x> via in-app feedback",
with the page they were on and their browser. Senders don't need to be members of that
workspace and don't become members. Each person can send 10 an hour. Set it to `""` and the
button is hidden. (Because `wrangler.toml` sets `pages_build_output_dir`, it manages the
project's plain variables; ones typed into the dashboard aren't used. Secrets still go in with
`wrangler pages secret put`.)

## Sign-up

Anyone can create their own workspace at **Create a workspace** on the sign-in screen
(with Google or an email code). New workspaces start with a short getting-started list.
To close sign-ups, add `SIGNUPS = "off"` under `[vars]` in `wrangler.toml` and deploy.

## Signing in

No passwords: people sign in with **Google** or a **6-digit code sent by email**. Accounts are
matched by email, so an existing account works with either. Until one of the two is set up,
password sign-in keeps working, so nobody gets locked out.

**Email codes** use [Resend](https://resend.com) (free for 3,000 emails a month), with a
domain verified there:

```sh
npx wrangler pages secret put RESEND_API_KEY
npx wrangler pages secret put EMAIL_FROM      # e.g. Bench <bench@toranify.com>
```

**Google**: in Google Cloud Console → APIs & Services → Credentials, create an *OAuth client ID*
(type *Web application*) with the redirect URI `https://benchpm.pages.dev/api/auth/google/callback`.
(The consent screen only needs the default `openid`, `email` and `profile` scopes.) Then:

```sh
npx wrangler pages secret put GOOGLE_CLIENT_ID
npx wrangler pages secret put GOOGLE_CLIENT_SECRET
```

(Or add the four as *Secrets* in the Cloudflare dashboard → Workers & Pages → benchpm → Settings →
Variables and Secrets, then redeploy.) The same email key also sends notification emails.

For local testing, `npx wrangler pages dev --binding LOG_LOGIN_CODES=1` shows codes on screen
instead of emailing them (this only works on localhost); `npm run test:auth` tests the flow.

**Sign in with Apple** is offered inside the iOS app only, beside Google (Apple's App Store
rules ask for it in an app that has Google sign-in). The app shows Apple's own sheet and posts
the identity token to `/api/auth/apple`, which checks it against Apple's public keys. It is on
when `APPLE_APP_ID` in `wrangler.toml` is the app's bundle id. An account is linked by Apple's
id for the person, so it keeps working if their Apple ID's email changes; someone who picks
*Hide My Email* gets an account under Apple's relay address. Three things to do at Apple
(developer.apple.com → Certificates, Identifiers & Profiles):

1. Identifiers → `com.honeytech.bench` → tick **Sign in with Apple**, then make a fresh App
   Store provisioning profile and upload it to Codemagic in place of the old one. The app now
   asks for this capability, so a TestFlight build signed with the old profile fails.
2. Keys: the key used for push (`APNS_*` below) can carry **Sign in with Apple** too; tick both
   when you create it. With that, Bench keeps a token for each Apple sign-in and revokes it
   when the account is deleted, as Apple asks. Without it, sign-in works and nothing is revoked.
3. Services → *Sign in with Apple for Email Communication*: register the domain and the
   address in `EMAIL_FROM`, or emails from Bench to Apple's relay addresses are dropped.

`npm run test:apple-signin` tests it (in plain Node, with Apple stubbed).

**A login for App Review.** Apple's reviewer can't read your email, so one demo account can
sign in with a fixed code and no email. Create the account the normal way (sign up with an
address you control, put some sample tickets in its workspace), then:

```sh
npx wrangler pages secret put REVIEW_EMAIL    # the demo account's email
npx wrangler pages secret put REVIEW_CODE     # exactly six digits
```

In App Store Connect → App Review Information, give that email as the user name and say in
the notes: tap *Email me a code*, then enter the six digits. It only signs in to that one
existing account, wrong tries are limited like any other code, and it is off unless both
secrets are set. It never works for an address listed in `ADMIN_EMAILS`. Pick an address
nobody could guess (20 wrong tries lock it for a day). Keep only sample data in that account, and delete the two secrets when you
no longer need them. `npm run test:review-login` tests it.

## Notifications

**Inbox** works on its own. **Push notifications** need no setup either: each person turns
them on in Settings → Notifications, once per device. On iPhone and iPad, first add Bench
to the home screen (Share → Add to Home Screen), open it from there, then turn them on.

**Email** (optional) goes through [Resend](https://resend.com) (free for 3,000 emails a
month). Verify your domain in Resend, make an API key, then:

```sh
npx wrangler pages secret put RESEND_API_KEY
npx wrangler pages secret put EMAIL_FROM       # e.g. Bench <bench@microbrands.store>
npm run deploy
```

Then each person picks what to get by email in Settings → Notifications.

## Claude

Bench is also a Claude connector, so you can ask Claude “what’s on my plate?”, have it
file tickets from a conversation, or let Claude Code pick up a ticket, work on it and
report back on it.

**In Claude** (web, desktop or phone): Settings → Connectors → *Add custom connector*,
name it Bench, URL `https://benchpm.pages.dev/mcp`. Click *Connect*, sign in to Bench and
choose *Allow*. Each person connects their own account.

**In Claude Code**: `claude mcp add --transport http bench https://benchpm.pages.dev/mcp`,
then `/mcp` to sign in. (Or skip signing in by sending an API token:
`--header "Authorization: Bearer bench_…"`.)

**Hand tickets to Claude**: every workspace has a *Claude* member (marked *Agent*). Assign
tickets to it, then tell Claude “pick up my Claude tickets”. It works them, comments with what
changed, sets them to *Review* and assigns them back to whoever opened them; a person closes
them. Claude never gets notifications or emails, can’t be @mentioned, can’t sign in, and
doesn’t count towards spec sign-offs. Owners can remove it in Settings → People (and add it back).

Claude acts as the person who connected it, through the same API as the app, so its work
shows under their name, marked “via Claude”, in the activity feed, and @mentions, assignments and webhooks
behave as usual. It can read and search tickets, specs, milestones, activity, your inbox and
My work; create, update, comment on and link tickets; write and edit specs (find/replace or
whole text, each edit a new revision) and milestones. Sign-off stays with people: Claude can’t
sign off a spec or mark it agreed, and editing an agreed spec sends it back to review. It can’t
change settings, passwords or members, or delete anything. Disconnect it in Settings → Claude and other apps.

It costs nothing to run: Bench never calls Claude; each person’s Claude plan covers their use.

How it works: `/mcp` is an MCP server (Streamable HTTP, stateless JSON). Sign-in is OAuth 2.1
with PKCE: discovery at `/.well-known/oauth-protected-resource` and
`/.well-known/oauth-authorization-server`, dynamic client registration and client ID
metadata documents, 24-hour access tokens and rotating refresh tokens. Code is in
`server/mcp.js` and `server/oauth.js`.

## GitHub

Settings → GitHub → **Connect GitHub** shows a webhook URL and secret. In each repository:
Settings → Webhooks → Add webhook, paste both, content type `application/json`, and pick the
*Pushes* and *Pull requests* events.

Each workspace has a short key (Lug to Lug is `LTL`; change it in Settings). Then:

- `LTL-12` anywhere in a commit message, pull request title or description links it to #12.
- An open pull request moves the ticket to **Review**.
- `Fixes LTL-12` (or closes / resolves) closes the ticket when the commit lands on the
  default branch or the pull request is merged. So does a branch named `ltl-12-…`.

## API

Make a token in Settings → API tokens and send it as `Authorization: Bearer <token>`.
A token acts as you, in every workspace you’re in; pick one with `?ws=<id>` (shown in
Settings). Tokens can’t make other tokens or change notification settings.

```sh
B=https://benchpm.pages.dev/api; T="Authorization: Bearer bench_…"
curl -H "$T" "$B/tickets?ws=1&q=status:open assignee:me"            # search, same syntax as the app
curl -H "$T" "$B/tickets/12?ws=1"                                    # one ticket, timeline, subtasks, links
curl -H "$T" -X POST "$B/tickets?ws=1" -H 'content-type: application/json' \
     -d '{"title":"From a script","kind":"task","tags":"ops","due_date":"2026-12-31"}'
curl -H "$T" -X PATCH "$B/tickets/12?ws=1" -H 'content-type: application/json' -d '{"status":"done"}'
curl -H "$T" -X POST "$B/comments?ws=1" -H 'content-type: application/json' \
     -d '{"parent_type":"ticket","parent_id":<ticket id from GET>,"body":"Deployed"}'
curl -H "$T" "$B/mywork"                                             # your open tickets, all workspaces
```

Useful endpoints: `GET/POST /tickets`, `GET/PATCH/DELETE /tickets/:number`,
`POST /tickets/:number/links`, `POST /tickets/:number/move`, `POST /tickets/bulk`,
`POST /comments`, `GET /milestones`, `GET /specs`, `GET /inbox`, `GET /export`, `POST /import`.

Everything that belongs to a workspace is numbered from 1 in that workspace: tickets, specs,
milestones, demos, files, saved views, templates and webhooks. Paths such as `/specs/:number`,
`/files/:number` and `/views/:number` take that number, so give `?ws=` (it wins over the
`x-bench-workspace` header). Responses also carry an internal `id`: use it where a body refers to
another object (`spec_id`, `milestone_id`, `file_ids`, a comment’s or upload’s `parent_id`).
Numbers of deleted tickets, specs, milestones and the like are not reused.
Ticket fields: `title, body, kind, status, priority, assignee_id, milestone_id, spec_id, tags,
due_date, page_url, repeat, parent_number`.

## Webhooks

Settings → Webhooks posts every change in a workspace to a URL. Slack incoming-webhook and
Discord webhook URLs get a readable message. Anything else gets JSON like

```json
{ "event": "ticket.commented", "workspace": { "id": 1, "name": "Lug to Lug" },
  "actor": { "id": 2, "name": "Dana" },
  "target": { "type": "ticket", "id": 40, "number": 12, "title": "Header wraps", "url": "https://…/#/t/12?ws=1" },
  "data": { "excerpt": "Fixed on staging" }, "created_at": "2026-12-02T08:00:00.000Z" }
```

with an `X-Bench-Signature: sha256=<hex>` header: the HMAC-SHA256 of the body using the
webhook’s secret (Copy secret in Settings).

## Import

Settings → Import adds to the current workspace (nothing is replaced):

- a **Bench backup** (`.json` from Download backup): tickets, comments, subtasks, links,
  milestones, specs with revisions, demos, views and templates. Ticket numbers are kept when
  the workspace has never had a ticket; other objects get new numbers. Images aren’t in backups.
- a **CSV** with a `title` column, plus any of `description`, `status`, `type`, `priority`,
  `assignee` (email or name), `tags`, `due`, `url`. Exports from Trello, Asana, Jira,
  Linear and spreadsheets mostly work as they are.

## Backups

**What's backed up**

- **The database** (tickets, comments, specs, people, settings: everything except file
  contents) is backed up automatically by Cloudflare. D1 *Time Travel* is always on and
  nothing needs setting up: you can put the database back to any minute of the last
  **7 days** (30 days on the Workers Paid plan).
- **Uploaded images and files** (R2 bucket `bench-files`) are **not** backed up. R2 keeps
  them safely but has no versions or undo: a deleted file is gone. To keep a copy, see
  "Copy the files" below.
- Time Travel lives in the same Cloudflare account. For problems found after 7 days, or a
  lost account, keep a manual copy now and then (once a month is plenty).

All commands below run from this folder after `npx wrangler login`.

**See the restore points**

```sh
npx wrangler d1 time-travel info bench-db                                  # now
npx wrangler d1 time-travel info bench-db --timestamp=2026-12-07T09:00:00Z # a past time (UTC)
```

Each prints a *bookmark*, a long id for the database at that moment.

**Put the database back to an earlier time**

A restore replaces the whole database: everything written after that time is lost (tickets,
comments, sign-ins). Files in R2 are not touched: a deleted ticket or workspace comes back
without its images (Bench deleted them from R2), and files uploaded since stay in the bucket
with nothing pointing to them.

1. Tell everyone to stop using Bench for a few minutes.
2. Take a copy first: `npx wrangler d1 export bench-db --remote --output before-restore.sql`.
3. Write down how things look now, for example the newest ticket number:
   `npx wrangler d1 execute bench-db --remote --command "SELECT MAX(number) FROM tickets"`.
4. Pick the time to go back to, in UTC (`date -u` shows the current UTC time).
5. `npx wrangler d1 time-travel restore bench-db --timestamp=2026-12-07T09:00:00Z`
   and answer yes. It prints a bookmark for the state just before the restore: **keep it**.
6. Check: run the query from step 3 again, and open Bench (you may have to sign in again).
7. Wrong time? Undo with `npx wrangler d1 time-travel restore bench-db --bookmark=<the bookmark from step 5>`.

**Take a full copy of the database**

```sh
npx wrangler d1 export bench-db --remote --output bench-2026-12-07.sql
```

It's a plain SQL file; keep it somewhere outside Cloudflare. The database answers nothing
else while the export runs (seconds, at Bench's size).

**Look inside a copy without touching the live database**

Load it into a throwaway local database and run Bench on it:

```sh
npx wrangler d1 execute bench-db --local --persist-to ./restore-check --file bench-2026-12-07.sql
npx wrangler d1 execute bench-db --local --persist-to ./restore-check --command "SELECT number, title FROM tickets ORDER BY number DESC LIMIT 5"
npx wrangler pages dev --persist-to ./restore-check --binding LOG_LOGIN_CODES=1
```

Open http://localhost:8788 and sign in with your email: the code shows on screen. Images
won't load (they're in R2). Delete `restore-check` when done. To put a copy back on the live
site, restore with Time Travel instead if you can; a `.sql` copy only loads into an empty
database (it creates every table).

**Copy the files**

There's no one-command export for R2. The cheapest way is [rclone](https://rclone.org):
make an R2 token (R2 → API Tokens → Manage, permission *Object Read only*, bucket
`bench-files`), set it up as in [Cloudflare's rclone guide](https://developers.cloudflare.com/r2/examples/rclone/),
then `rclone copy r2:bench-files ./bench-files-copy`.

**JSON backup of one workspace**

Settings → **Download backup** gives a JSON file of one workspace that you can bring back
with Settings → Import. It has no file contents (only their names), and no webhooks,
API tokens, GitHub or feedback-button settings or people's notification settings.

**Do this once: a real restore test** (with nobody else using Bench)

1. `npx wrangler d1 export bench-db --remote --output before-drill.sql`
2. Note the UTC time (`date -u +%FT%TZ`), wait a minute, then make a ticket called
   *Restore drill* in Bench.
3. `npx wrangler d1 time-travel restore bench-db --timestamp=<the time from step 2>`;
   keep the bookmark it prints.
4. Open Bench: *Restore drill* is gone and everything older is there.
5. Write the date of the test here: *not done yet*.

## How it's built

```
public/              static front end (served as is)
  index.html, app.css
  js/main.js         shell, top bar, routes
  js/views/*.js      one file per page
  js/markup.js       screenshot markup editor
  js/ui.js           shared components (incl. the @mention text box)
  sw.js              service worker: offline reading, install, push
  manifest.webmanifest, icons/
  vendor/            Preact + htm, marked, DOMPurify
functions/api/[[path]].js   sends every /api request to server/app.js
server/
  app.js             router, CSRF check, sign-in check
  db.js              schema (created automatically on first request)
  query.js           the search syntax
  routes/*.js        tickets, relations (links, bulk, move, templates, my work),
                     integrations (inbox, push, tokens, webhooks, GitHub, import),
                     files, specs and demos, account, misc
  mcp.js             the Claude connector (MCP server at /mcp)
  oauth.js           sign-in for connected apps (/oauth/*, /.well-known/*)
  notify.js          inbox items, web push, email
  hooks.js           outgoing webhooks
scripts/setup.mjs    the one-time Cloudflare setup
```

To change the database later, add a new entry to `MIGRATIONS` in `server/db.js`.
If you add a front-end file, add it to `SHELL` in `public/sw.js` (and bump `VERSION`)
so it’s available offline.

Icons are from Lucide (ISC licence). Fonts are Barlow Condensed (headings) and Barlow
(everything else), loaded from Google Fonts. The palette is graphite ink on cool grey
paper with a signal-orange accent, chosen to be distinct from Lug to Lug.
