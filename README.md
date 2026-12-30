# Altar Servers — Attendance Monitoring System

Attendance tracking and Mass-schedule rotation for the Acolytes Ministry (Knights of the Altar), with QR check-in.

Two parts, one server:

| | Who | Address | Sample account |
|---|---|---|---|
| **Admin website** | Admin / secretary | `http://localhost:3000` (or your Render link) | `altarservers` / `altarservers123` |
| **Mobile app** | Mass leader (user) | the same address + `/app` | `1stmass` / `1stmass123` (Agusan, First Mass) |

> **Change both sample passwords** after the first login (Settings → accounts).

## Start

Requires Node.js 18 or newer (20.12+ to read the `.env` file automatically).

```
npm install     (first time only)
npm start
```

The terminal prints the "same Wi-Fi" address for the leader app. If Windows asks whether to allow Node.js on the network, choose **Allow** (Private networks).

### Connect to Supabase (database)

1. In Supabase, open **SQL Editor**, paste `supabase/schema.sql` and run it once. It creates the `app_state` table with row-level security on and no public access.
2. Copy `.env.example` to `.env` and fill in `SUPABASE_SERVICE_ROLE_KEY` (Dashboard → Project Settings → API Keys → `service_role`).
3. Run `npm start`. The terminal shows `Supabase sync: https://…supabase.co`.

`.env` holds a secret key. It is listed in `.gitignore`: never commit it, never put it in `.env.example`, and never use it in the website's code. Without a `.env`, the app still works using only the local data file.

## Admin website

1. **Dashboard** — a Bible verse of the day (31 verses in turn, from the public-domain World English Bible, Catholic edition; edit the `VERSES` list in `public/app.js` to change them), active / inactive servers, Present / Absent / Excused for the month and for each of the last 6 months, a per-parish breakdown, to-dos (approvals waiting, parishes due for a reshuffle, Masses without a leader account) and notifications.
2. **Analytics** — line graphs of the attendance rate and of Present / Absent / Excused by week or month, and bars comparing parishes (or the Masses of one parish). Choose the period and parish at the top. Hover over, or tap, a graph to see its numbers. The Dashboard also has a line graph of the last 6 months.
3. **Roster** — **Add server**: complete name, parish/chapel (Agusan, Tablon, Puerto), role (Elders, Seniors, Juniors). Status is automatic:
   **Order of names:** servers are grouped by rank (Elders, Seniors, Juniors, then anyone without a role) and listed A to Z inside each rank, on every screen, print-out, download and shared schedule. The exceptions are lists that rank people by a number: "Most present first" in Monthly Reports and the yearly Meeting attendance table.
   **3 absences in a row → Inactive** (every **2 excuses count as 1 absence**, so e.g. Absent, Excused, Excused, Absent also → Inactive), **scanned present again → Active**. Every server has a personal **QR card** (the **QR** button for one card, **Print QR cards** for everyone in the current filter).
   **Import from CSV** adds many servers at once. Columns: `Name`, `Parish` (or `Chapel`), `Role`, and optional `Mass` and `Contact` (use **Template** for a sample).
   With a `Mass` column (e.g. `1st Mass`, `2`, `8:00 AM`, `Sunday 4:00 PM`), each server is also placed on that Mass's team in their chapel's schedule, starting today.
   Names already in the roster are matched instead of duplicated, and chapels or Masses that don't exist yet are created. Everything is saved to the database (Supabase) like any other change.
4. **Schedule** — each Mass has a team. **Shuffle** each parish separately after the 2nd meeting of the month. The shuffle spreads Elders, Seniors and Juniors evenly and moves people off their previous team.
   You can also move people between teams by hand. Share the schedule with **Save image for Messenger**, **Copy as text**, **Print**, or **Print team QR cards**.
5. **Attendance** — see and change any mark (P / A / E) per parish and date.
   **Archive / remove logs** opens a panel to clean up old logs (a log is one Mass on one date: its marks and the leader's report). Pick a parish (or all) and a date range, or press **This day**, then:
   **Archive** moves the logs out of Attendance, the Dashboard and Monthly Reports but keeps them, so they can be **downloaded as CSV** or **restored** later; **Delete permanently** erases them (asks twice).
   Archived logs are included in **Settings → Export backup**.
6. **General Meetings** — attendance for the ministry's general meetings (all parishes and chapels together). **New meeting** (date + title), then mark each server **P / A / E** (an excuse can have a reason), type or scan a server's **QR card code** to mark them Present, and **Mark the rest absent** when done. Filter by parish or search by name; **CSV** or **Print** one meeting.
   The **Meeting attendance** table totals each server's meetings for a year, with **Counted absences** (absences + 1 for every 2 excuses), most first. Meeting marks are kept apart from Mass attendance and don't change anyone's Active / Inactive status. Included in **Settings → Export backup**.
7. **Approvals** — servers who served at a Mass they're not assigned to, with the leader's reason. They count as Present only after approval.
8. **Monthly Reports** — per parish: active and inactive servers with name, parish/chapel, role, and totals of Present / Absent / Excuses, plus **Counted absences** (absences + 1 for every 2 excuses). Sort by "Most present" when choosing servers for big occasions. Print or CSV.
9. **Settings** — parishes and Mass times, leader accounts (one per Mass), rules (including **Excuses that count as 1 absence**: default 2, set 0 to turn it off), time zone, admin accounts, backup.

## Mobile app (Mass leader)

1. Log in (Altar Server logo screen). The app shows the leader's Mass and date.
2. **Scan QR card**: shows the server's name, parish and role, and marks them **Present**.
   - Not on this Mass's team → the leader must write a **reason**, and the record stays **pending** until an admin/secretary approves it.
3. **Excuse**: record excuses made *before the day* (pick a future date) or *on the day*.
4. **Submit report**: sends everything to the admin/secretary at once and notifies them. Team members who weren't scanned or excused are marked **Absent**. After that, only admins can change the report.
5. "Choose from list" (multiple choice) is **off** by default so servers must bring their QR card. It can be turned on in Settings → Rules.

**Camera note:** browsers only allow the in-app camera on `https://` or `localhost`. On plain church Wi-Fi (`http://192.168…`), the leader can instead scan the card with the phone's own **Camera app** and tap the link. It opens the leader app and records the server. A leader can also type the code printed under the QR.
Hosting the system on `https://` makes the in-app scanner work.

## Data

- **Supabase** is the main database. The whole ministry database is kept as one JSON row in the `app_state` table. At startup the server loads it from Supabase, and every change is saved back within a second. If Supabase can't be reached, the app keeps working and retries.
- **`data/db.json`** is a local copy, written instantly on every change. It is the only storage when Supabase isn't set up.
- Use **Settings → Export backup** regularly for an extra copy.
- Run **only one server at a time** against the same Supabase project (for example, your Render site *or* your computer, not both). Two servers overwrite each other's changes.

## Putting it online (Render)

The repository includes `render.yaml`, so Render fills in the settings for you:

1. At https://dashboard.render.com, sign in with GitHub and choose **New + → Blueprint**, then select this repository.
2. When asked, enter `SUPABASE_URL` and `SUPABASE_SERVICE_ROLE_KEY` (the same values as in `.env`). Click **Apply**.
3. When the service shows **Live**, open its link: admin website at the link, leader app at the link + `/app`. It works from anywhere, on Wi-Fi or mobile data, and the in-app camera scanner works because the link is `https://`.
4. In the admin website, set **Settings → Link used in QR codes** to the Render link, then re-print the QR cards.

Every push to the `main` branch redeploys automatically. The free plan sleeps after about 15 minutes without visitors, so the first visit afterwards takes 30–60 seconds; data is safe because it lives in Supabase.

To keep it awake, the workflow `.github/workflows/keep-awake.yml` visits the site every 10 minutes. Turn it on once: in GitHub go to **Settings → Secrets and variables → Actions → Variables → New repository variable**, name it `RENDER_URL`, and set it to your Render link (for example `https://your-site.onrender.com`). Check it under the **Actions** tab → **Keep Render awake** → **Run workflow**. One always-on service fits within Render's 750 free hours a month.

Other options: any Node.js host, or a parish computer with Cloudflare Tunnel (`cloudflared tunnel --url http://localhost:3000`). Without Supabase, the host needs a persistent disk; set `DATA_DIR` to it.

## Putting it online (Vercel)

Vercel uses `vercel.json` and `api/index.js`. There, every request loads the latest data from Supabase and saves before replying, so several copies can run safely. Supabase is required.

1. In the Vercel project, set the environment variables `SUPABASE_URL`, `SUPABASE_SERVICE_ROLE_KEY` and, for a trial, `SUPABASE_ROW_ID` = `vercel-test` (a separate, empty set of data).
2. Deploy with `npx vercel`.
3. A new set of data starts with the sample accounts, so change both passwords right away.

**Don't run Render and Vercel on the same `SUPABASE_ROW_ID`** (the default is `main`). Render keeps its own copy in memory and would overwrite what Vercel saved. To switch for good: stop the Render service first, then remove `SUPABASE_ROW_ID` from Vercel and redeploy.

Vercel limits each request to about 4.5 MB, and wrong-password limits are counted per running copy.

## Testing

```
npm test
```

Runs 106 tests with Node's built-in test runner (no extra packages):

- **Unit tests** (`test/unit.test.js`): the admin website's logic without a browser or server: CSV reading and writing, the Mass column, the CSV import with Mass teams, the team shuffle, monthly counts, the analytics numbers and graphs, and date/time helpers.
- **Smoke tests** (`test/smoke.test.js`): start a real copy of the server and go through the main flows over HTTP: pages and logo, admin and leader logins, saving servers and teams, QR scanning, excuses, submitting a report, approvals, the 3-absences rule, QR card links and logout.
- **Serverless tests** (`test/serverless.test.js`): run two copies in Vercel mode against a fake database and check that saving at the same time loses nothing.

The smoke tests run the server from a temporary folder with its own empty data file and Supabase sync **off**, so they never touch the real database.

## Logo and theming

- **Logo:** the Knights of the Altar crest. The source picture is `Logo/Logo.jpg`. The app uses `public/logo.png` (transparent background), `public/logo-icon.png` (home-screen icon) and `public/apple-touch-icon.png` (iPhone icon). To change the logo, replace those three files with square PNGs of the same names.
- **Colors:** taken from the crest: royal blue (menu, Mass panel, links, selected buttons), red (main buttons, badges) and gold (highlights on blue). The menu, gold and graph colors are at the top of, and under "Charts" in, `public/styles.css`; the schedule picture and ID cards set theirs in `public/app.js`.
- **Light / dark switch:** both apps have a sun-and-moon switch. Until someone uses it, the app follows the device; after that the choice is remembered on that device.
- **Theme (tweakcn):** the main look (page and button colors, font, corner radius, shadows, dark mode) comes from `public/theme.css`, which uses the same variables as shadcn/ui. To restyle the app, design a theme at https://tweakcn.com/editor/theme, click **Code**, copy the `:root { ... }` and `.dark { ... }` blocks into `public/theme.css`, and refresh the page. No restart is needed.

## Project files

| Path | What it is |
|---|---|
| `server.js` | The server: logins, API, attendance rules, QR codes, Supabase sync |
| `public/index.html`, `public/app.js`, `public/styles.css` | Admin website |
| `public/leader.html` | Mass leader mobile app |
| `public/theme.css` | Colors and fonts (tweakcn) |
| `supabase/schema.sql` | Creates the Supabase table |
| `.env.example` | Template for `.env` (the key stays blank here) |
| `render.yaml` | Render deployment settings |
| `vercel.json`, `.vercelignore`, `api/index.js` | Vercel deployment settings and entry point |
| `test/` | Unit and smoke tests |
| `Logo/Logo.jpg` | Original logo picture |
| `data/` | Local data file (not in git) |

