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
- **Lighthouse-style search** that you can save as sidebar views:
  `status:open kind:bug tag:brands assignee:me -tag:mobile sort:priority`
  (click the ? next to the search box for the full list).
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
- **Milestones** with progress bars.
- **Activity** feed with an unread badge, and unread dots on tickets your partner
  changed since you last opened them. No email or push notifications.
- **Checklists**: `- [ ] step` in a ticket description becomes a box you can tick.
- Hebrew works everywhere (text direction is detected per paragraph).
- **Send to Bench** bookmarklet (in Settings): one click on any page of your site
  opens a new feedback ticket with that page's URL filled in.
- **Workspaces** for separate projects (sidebar menu → New workspace). Each has its own
  tickets, specs, demos, screens, milestones, views and members. Invites add someone
  to one workspace only. Someone who already has an account joins another workspace
  through an invite link, using their existing password.
- JSON backup per workspace from Settings.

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

## Security notes

- Passwords are hashed with PBKDF2; sessions are random tokens in an HttpOnly cookie,
  stored hashed. Sign-in is rate-limited.
- Sign-up only works through invite links (7 days, single use). Each invite adds the
  person to one workspace only.
- Everything is checked against workspace membership on the server: lists, links to
  tickets, specs, demos, files and comments, and exports.
- In Settings you can make a password-reset link for someone only if every workspace
  they're in is one you're in too, because a password opens all of them.
- Locked out yourself? From your computer: `npx wrangler login`, then
  `npm run reset-link -- you@example.com https://your-bench.pages.dev`.
- Uploaded files and demos are only served to signed-in users. Demos run in a sandbox,
  so their scripts can't reach Bench or your session.
- Want a second lock? Put the site behind Cloudflare Access (Zero Trust → Access →
  Applications), free for up to 50 people.

## Backups

Settings → **Download backup** gives a JSON file of everything except image bytes.
For a full database copy: `npx wrangler d1 export bench-db --remote --output bench.sql`.

## How it's built

```
public/              static front end (served as is)
  index.html, app.css
  js/main.js         shell, sidebar, routes
  js/views/*.js      one file per page
  js/markup.js       screenshot markup editor
  js/ui.js           shared components
  vendor/            Preact + htm, marked, DOMPurify
functions/api/[[path]].js   sends every /api request to server/app.js
server/
  app.js             router, CSRF check, sign-in check
  db.js              schema (created automatically on first request)
  query.js           the search syntax
  routes/*.js        tickets, files, specs and demos, account, misc
scripts/setup.mjs    the one-time Cloudflare setup
```

To change the database later, add a new entry to `MIGRATIONS` in `server/db.js`.

Icons are from Lucide (ISC licence). Fonts are Barlow Condensed (headings) and Barlow
(everything else), loaded from Google Fonts. The palette is graphite ink on cool grey
paper with a signal-orange accent, chosen to be distinct from Lug to Lug.
