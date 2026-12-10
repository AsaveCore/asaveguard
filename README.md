# AsaveGuard (QA Tester)

Standalone personal web testing & QA automation. Enter any Target URL — localhost, LAN IP, staging, or live public HTTPS — and a headless Chromium crawls the app, clicks every menu/tab, stress-tests forms with hostile input, and reports every bug it finds with screenshots.

Built with **Node.js + Express + Playwright** on the backend and a **React + Tailwind CSS** single-page UI (Modern Charcoal theme, dark/light mode).

---

## Landing Page & Login

The app ships with a public marketing landing page, a bilingual UI (EN/ID), OAuth sign-in and a 3-run free trial:

| Route | Access | What it is |
| --- | --- | --- |
| `/` | Public | Landing page — hero with a live-dashboard mock, feature grid, "How it works" steps, free-trial band, CTA and footer. Follows the dark/light theme toggle. |
| `/login` | Public | Sign-in card (username + password) **plus "Continue with Google" / "Continue with GitHub"** and a "try it free" shortcut. |
| `/app` | Sign-in required | The QA Bot dashboard — the 6-run free trial is bound to the account, so visitors sign in first. |

**Language toggle (EN | ID)** — a violet pill button on the landing page navbar, the login page and the dashboard top bar. The whole UI (landing, login, dashboard, popovers, modals, toasts) is translated; the choice persists in `localStorage` and defaults to the browser language (`id` → Indonesian, otherwise English). The AI assistant chat and the AI summary keep their own per-content language buttons.

**Licensing (trial 6x → login → pay, VIP free forever)**

| Plan | Who | Runs |
| --- | --- | --- |
| `trial` | Signed-in accounts (OAuth or local) on their first runs | **6 free runs** (`TRIAL_RUNS` env), counted per account — sign-in required, enforced server-side on `POST /api/start` |
| `vip` | Emails in the VIP list — private, not listed here (table `public.vip_emails` ∪ `VIP_EMAILS` env / `server.js` defaults) | **Free forever, unlimited** — auto-promoted at OAuth login |
| `paid` | Accounts activated after payment (SQL: `update public.app_users set plan='paid' where email=…`) | Unlimited |

When the trial is exhausted, `POST /api/start` answers `402 TRIAL_EXHAUSTED` and the dashboard opens a **paywall modal** (sign in / upgrade). The **Upgrade modal** lists the perks and records the upgrade request in the `payments` table (`POST /api/billing/request`). `GET /api/trial` returns the current plan/counter for the UI badge (`Trial · 1/6`, `VIP`, `PRO`).

**Authentication** — two modes, same behavior from the UI's point of view:

- **Supabase / PostgreSQL (optional, multi-account)** — run `docs/supabase-schema.sql` in the Supabase SQL Editor, then set `DATABASE_URL` in `.env` and restart. Accounts live in `public.app_users` (bcrypt-verified **inside the database** via pgcrypto; OAuth accounts have a NULL password hash), sessions persist across restarts in `public.user_sessions` (only the SHA-256 of the token is stored), trial counters in `public.trial_usage`, and every finished test run is archived in `public.test_runs`. Seed account: **admin / asaveguard** (plan `vip`).
- **Fallback (zero config, single account)** — when `DATABASE_URL` is absent: credentials from `AUTH_USERNAME` / `AUTH_PASSWORD` (defaults: **admin / asaveguard** — plan `vip`) and in-memory stores for sessions, trial counters and OAuth accounts. Failed logins get a small constant delay to blunt brute-force guessing.

In both modes the session token is delivered as an **HttpOnly cookie** (so `EventSource`/SSE just works) *and* a JSON body token for `Authorization: Bearer` API clients. **There is no anonymous access at all, no exceptions:** every `/api/*` route — including the trial surface (`/api/state`, `/api/events`, `/api/start`, `/api/stop`, `/api/report.pdf`, `/api/assistant`) and the `/screenshots` bug evidence — answers **401** until you sign in, and the `/app` dashboard page itself redirects to `/login`. Only the sign-in surface is open to anonymous visitors (`/api/login`, `/api/auth/check`, `/api/auth/google|github`, `/api/trial`, plus the landing/login pages). The 6-run free trial is bound to the account, not to a device cookie, so it cannot be reset by clearing cookies; the guard **fails closed** if the auth database is unreachable. **Sign out** lives in the account menu (the round avatar button, top-right of the dashboard).

**Accounts live in Supabase** (table `public.app_users` — see `docs/supabase-schema.sql` + `docs/supabase-migration-v3-worker.sql`). The Node.js edition connects with `DATABASE_URL`; the Workers edition talks to the same database over HTTPS REST (`SUPABASE_URL` var + `SUPABASE_SERVICE_KEY` secret — the anon key is deliberately not enough, the schema revokes anon access to the login functions). Password verification (bcrypt) happens inside PostgreSQL; OAuth sign-ins are auto-registered and `vip_emails` rows are promoted to the `vip` plan. Sessions remain stateless HMAC cookies (7 days) — the database stores *who you are*, the cookie stores *that this browser is signed in*.

**OAuth (Google & GitHub)** — create OAuth clients and put the credentials in `.env`:

```bash
# Google: console.cloud.google.com → Credentials → OAuth client ID (Web app)
#   redirect URI:  http://localhost:3000/api/auth/google/callback
GOOGLE_CLIENT_ID=…apps.googleusercontent.com
GOOGLE_CLIENT_SECRET=…

# GitHub: Settings → Developer settings → OAuth Apps → New OAuth App
#   callback URL:  http://localhost:3000/api/auth/github/callback
GITHUB_CLIENT_ID=…
GITHUB_CLIENT_SECRET=…

# deployed on a public domain? also set:
PUBLIC_ORIGIN=https://app.yourdomain.com
```

The flow is a standard OAuth 2.0 authorization-code grant with a CSRF `state` cookie; on callback the account is upserted by email (username derived from the email, unique-ified), VIP emails are auto-promoted, and a session is issued exactly like a password login. Until the client IDs are configured, the login buttons show a setup hint instead of failing silently.

**Cloudflare Workers edition** — the same flow is built into `worker/index.js`: set the four client values as Wrangler secrets (`npx wrangler secret put GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET`), set `PUBLIC_ORIGIN` in `wrangler.toml` `[vars]` to the domain users actually visit (e.g. `https://asaveguard.pundify.tech` — **never localhost**), whitelist `<PUBLIC_ORIGIN>/api/auth/google|github/callback` in each provider console (must match `PUBLIC_ORIGIN` exactly), then deploy again — see `DEPLOY-CLOUDFLARE.md` §5.

### Supabase quick start

```bash
# 1. Supabase Dashboard → SQL Editor → paste docs/supabase-schema.sql → Run
#    (v2 schema: adds plan/runs_used to app_users, vip_emails, trial_usage,
#     payments — and migrates any v1 database automatically)
# 2. Project Settings → Database → Connection string → URI (Session/direct, port 5432)
# 3. .env:
#    DATABASE_URL=postgresql://postgres.<ref>:<password>@aws-0-<region>.pooler.supabase.com:5432/postgres
# 4. restart → the boot log now says "auth: Supabase/PostgreSQL accounts"
```

Add another account from the SQL Editor:

```sql
insert into public.app_users (username, password_hash, role, plan)
values ('qa2', crypt('PasswordKuat#2026', gen_salt('bf', 10)), 'tester', 'trial');

-- activate a paying customer:
-- update public.app_users set plan = 'paid' where email = 'orang@example.com';
```

---

## Setup

Requirements: Node.js 18+ (Node 20/22/24 recommended).

```bash
# 1. install dependencies
npm install

# 2. install the headless Chromium browser (one-time, ~170 MB)
npx playwright install chromium

# 3. build the React UI
npm run build

# 4. start the bot
npm start
```

Then open **http://localhost:3000** — the landing page. Click **Sign In** (default: `admin` / `asaveguard`) to reach the QA Bot dashboard, *not* your target app.

> If port 3000 is already used by your target app, run the bot on another port:
> `PORT=4000 npm start` — then open http://localhost:4000.

### Cloudflare Workers edition (UI + API)

The repo also ships a **Cloudflare Workers deployment** (`worker/index.js` + `wrangler.toml`):
the React UI and dashboard API (sign-in, trial, SSE, AI assistant) run on Cloudflare's
global network with a custom domain or workers.dev URL. The Playwright engine itself
cannot run serverless — **Start Test** is a Phase-1 placeholder there; run the Node.js
edition above for real test runs. Full guide: [DEPLOY-CLOUDFLARE.md](DEPLOY-CLOUDFLARE.md)
(`npm run build` → `npx wrangler login` → `npm run cf:deploy`).

---

## Using the Bot

| Control | What it does |
| --- | --- |
| **Target URL** | Any `localhost`, `192.168.x.x`, staging, or public `https://` URL. Starts **blank** with a placeholder (`https://your-app.com or localhost:3000`); the last entered URL **and** Auto-Login credentials are remembered in `localStorage`, and recently used URLs appear as history chips. Protocol is auto-prepended (`localhost:5000` → `http://localhost:5000`). |
| **Auto-Login (Optional)** | Collapsible. If filled, the bot finds the username/email + password inputs — if they are **not visible yet** (marketing landing pages like sentracore.pundify.tech), it first clicks the visible **"Sign In" / "Login" / "Masuk"** entry button/link, waits 1s for the form to render, then fills the credentials, submits, and waits for the navigation or SPA view swap. If the app then lands on a **Workspace / Company selection screen** (cards like "PT Maju Jaya — Active — [Select]"), it automatically picks the **first ACTIVE workspace card** and enters the main dashboard. |
| **Mode: Smoke Test** | Discovers and clicks all visible nav links, sidebar links, buttons, and inner tabs (`role="tab"`). Destructive buttons ("Delete", "Hapus", "Logout", "Reset", …) are **skipped**. Crawls breadth-first: buttons discovered on newly opened pages are clicked too. |
| **Mode: Chaos Stress Test** | Everything in Smoke, plus: destructive buttons ARE clicked, and every form found gets 4 edge cases — **empty submit**, **negative numbers (-999)**, **5000-character strings**, and **special symbols / XSS-ish payloads** (`<script>alert(1)</script>`, SQL fragments, unicode). It verifies the app either validates gracefully or survives without crashing. |
| **Test Viewport** | `Desktop + Mobile` (crawls at 1440px, then re-checks every visited page at 390px), `Desktop Only`, or `Mobile Only` (whole crawl at 390px). |
| **Start Test / Stop** | Start or abort a run. On small screens both buttons live in a sticky bottom bar. |
| **Theme** | Light mode by default (button top-right toggles dark/light; the choice is remembered). |

### What it detects

- **JS runtime crashes** (uncaught `pageerror`) → Critical Error
- **Browser tab crash** → Critical Error
- **Failed network requests** — HTTP ≥ 400: 5xx = Critical, 4xx = Warning
- **Slow responses** ( > 3 seconds ) → Warning
- **Console errors** → Warning
- **Horizontal layout overflow** at mobile 390px and desktop 1440px (with offending elements listed) → Warning
- **Forms that accept empty submits without any validation** → Warning

Every issue is captured with a **PNG screenshot** (saved in `screenshots/`), shown as a thumbnail in the Bug Inspector, and openable in a lightbox.

### Smart filters — built-in false-positive suppression

The engine ignores noise that modern SaaS/ERP apps produce but that is **not a real bug** (each ignore is logged transparently in the terminal with `↷`):

- **Guest session probes** — HTTP 401 on `/api/session`, `/api/auth/me`, `/api/user`, `/api/profile` while nobody is logged in yet is just the SPA asking "am I signed in?". After a successful auto-login, a 401 on those endpoints becomes a real finding again.
- **Vite dev-server HMR chatter** — console errors containing "[vite] failed to connect to websocket", `wss://localhost`, or `ERR_SSL_PROTOCOL_ERROR` (plus failed local `ws://`/`wss://` websocket handshakes) are dev-server noise, not app bugs.
- **Marquee / ticker elements** — links or buttons inside CSS infinite animations (news tickers, running text) or continuously moving elements (JS/rAF tickers) are skipped, so the crawler never burns 6000ms timeouts chasing moving text.
- **Button-only forms** — in Chaos mode, forms without any text input (logout / toggle forms) are skipped instead of being flagged with a bogus "empty submit accepted" warning.

### Copy AI Fix Prompt

Every issue card has a **Copy AI Fix Prompt** button that formats the bug (severity, route, viewport, error message, console tail, screenshot path, context of which mode found it) into a ready-to-paste prompt for your coding assistant (Copilot / Claude / Cursor / etc.), including fix instructions.

### AI Summary — Plain Language

As soon as a run finishes, the **"AI Summary"** card above the Bug Inspector turns the technical report into plain, friendly English that non-technical users can act on — three sections: **Web Condition Conclusion** (Safe / Needs Fixes), **Top Issues Found** (impact in everyday terms), and **Practical Fix Suggestions**, plus a health badge (**Ready to Use ✓ / Minor Fixes Needed ⚠ / Critical Errors ✕**).

- **Regenerate** re-asks the AI to rewrite the summary on demand.
- **Indonesian button** translates the whole summary into casual Bahasa Indonesia on demand (the button flips to **English** to switch back). Section headings, the language chip and every sentence follow the selected language; the AI is explicitly instructed per language and any off-language AI output is discarded in favor of the matching rule-based summary, so the card never shows mixed languages.
- Backend: `POST /api/explain-report` (accepts `language: "en" | "id"`) — tries an OpenAI-compatible API (`OPENAI_API_KEY`), then `z-ai-web-dev-sdk`, then a built-in rule-based generator, so the card always has content. The PDF report stays in English.

### Download Test Results as PDF

Next to **Regenerate** there is a **Download PDF** button. One click exports the whole test result as a professional, print-ready A4 report:

- **Header** — AsaveGuard branding, generation timestamp, engine info.
- **Test configuration** — target URL, mode (Smoke/Chaos), viewport mode, start/finish time, duration.
- **Results overview** — Pages Checked, Interactions, Passed, Warnings, Critical Errors, the **QA Score %** and the health badge (Ready to Use / Minor Fixes Needed / Critical Errors).
- **AI Summary — Plain Language** — the same conclusion, top issues and fix suggestions shown in the app.
- **Findings & Quick Fixes** — every issue with severity chip, type, viewport, route URL, time and detail.
- **Screenshot Evidence** — the first 12 bug screenshots embedded directly in the PDF.
- **Detection scope footer** — what the engine checks, plus page numbers on every page.

The button is disabled while a test is running or when there are no results yet. It can also be downloaded directly via `GET /api/report.pdf` (e.g. `curl -OJ http://localhost:3000/api/report.pdf`). The report is generated with the bundled headless Chromium (no extra dependencies), and the file name encodes the target host and timestamp: `AsaveGuard-Report-<host>-<YYYYMMDD-HHMMSS>.pdf`.

### Extension Modules — Native App, Network Chaos, Canary & Dev Mode

AsaveGuard is also a full QA platform: test **native mobile apps** (.apk/.ipa via Appium 2 with
the device screen streamed into the Live Browser CCTV and logcat/syslog errors counted), inject
**backend faults** (503 / 504 / connection reset / stall / corrupt JSON at HTTP 200) during chaos
runs, run a **canary save-cycle** that catches Silent Data Loss (fill → save → hard reload /
kill & relaunch → read-back verification — with an optional "Verify data at URL" read-back
target, and write-only lead forms like Formspree/EmailJS or /contact endpoints verified by
HTTP 2xx + on-screen success confirmation instead, so they are never false-flagged), and
switch the AI Summary into **Dev Mode** for technical logs and repro steps. See
[docs/MODULES.md](docs/MODULES.md) for setup (Appium, Mockttp) and details.

### Live Visual Browser Monitor & Real-Time Data Inspector

Watch everything the bot sees, reads, and clicks **in real time** instead of waiting blindly for the final report:

- **Live Browser View** — while the test runs, the engine captures lightweight JPEG frames (~every 800 ms, plus an instant frame after every page load and every click) and streams them over SSE (`event: frame`) into the "Live Browser View" card. The clicked coordinates get a **visible red cursor ring** drawn straight into the frame, so you can follow exactly what the bot is clicking. A URL bar overlay, viewport chip (Desktop 1440px / Mobile 390px) and frame clock are rendered on top.
- **Show Real Browser (Headed Mode)** — toggle in the Auto-Login popover. When enabled, the next run launches a **real, visible Chromium window** on your local desktop (in addition to the live feed). On servers/sandboxes without a display it logs a transparent warning and falls back to headless automatically.
- **Live Data Feed** — structured **"What I Found"** events (`event: found`) stream in as the bot scans each page: menu links, buttons, form inputs, table rows read, and cumulative API responses received — rendered as colored metric chips per page.
- **"Scanning…" banner** — live animated banner with the current URL, the active step badge (e.g. `Clicking Tab: Reports`, `Mobile sweep: checking … (3/6)`), and an animated progress bar with percentage.
- **Responsive** — Live Browser View + Live Data Feed stack vertically on mobile (375px) and sit side-by-side on desktop (≥1024px).
- Reconnecting clients instantly replay the last frame, current step, and discovery feed (no blind waiting after a refresh).

### Security Scan — Database Security & Vulnerability Detection

The third mode, **Security**, turns AsaveGuard into a security auditor. It still crawls the app (menus, tabs, buttons) to discover pages, then runs a dedicated scanning phase (`lib/modules/security-scanner.js`) and reports every finding through the same Bug Inspector / AI Summary / PDF pipeline as the rest of the engine.

**What it detects:**

- **Database security** — raw database error messages leaked to the browser (MySQL/MariaDB, PostgreSQL, SQLite, MSSQL, Oracle, MongoDB, Sequelize/Prisma/Doctrine/PDO fingerprints), credentials inside connection strings (`mongodb://user:pass@…`), API keys/passwords in responses (AWS `AKIA…`, `sk_live_…`, `ghp_…`, private key blocks, `.env`-style secret assignments).
- **Exposed resources** (54-path catalogue, SPA-fallback aware so a soft-404 index.html is never a false alarm) — `.env*`, `.git/config|HEAD|logs`, DB dumps (`backup.sql`, `dump.sql`, `db.sqlite`…), admin panels (phpMyAdmin, Adminer, pgAdmin, mongo-express), phpinfo, Spring Boot `/actuator`, Go `/debug/vars` & pprof, Prometheus `/metrics`, Swagger/OpenAPI, `.DS_Store`, `wp-config` backups, WordPress admin, directory listings.
- **SQL Injection** — error-based probes: GET URL parameters (`?id=…` + quote payloads, fingerprint-only-when-probed comparison) and optional form submissions (`' OR '1'='1` with format-valid email variants). Active probes only use SELECT-ish tautologies — nothing destructive.
- **Reflected XSS** — submits `asvgprobe"><svg onload=alert(1)>` into forms and flags raw, unescaped reflection in the DOM.
- **Hardening** — missing security headers (CSP, X-Frame-Options, X-Content-Type-Options, HSTS, Referrer-Policy), `Server` version banner, session cookies without HttpOnly/Secure/SameSite, CORS misconfiguration (reflected + wildcard, with/without credentials — including common `/api/*` paths), GraphQL introspection enabled, app served over plain HTTP (localhost exempt).

**Options** (Security Scan popover, shown when the Security mode is active): Active probes (form SQLi/XSS submit) · URL parameter SQLi probes · Sensitive file & admin panel probe. Header/cookie/DB-leak checks always run.

| `securityScan` option | Default | Meaning |
| --- | --- | --- |
| `enabled` | `false` (`true` in Security mode) | Runs the security phase after the crawl |
| `activeProbes` | `true` | Submits SQLi/XSS probe payloads into visible forms (max 3) |
| `urlProbe` | `true` | Replays discovered URLs with quote payloads (max 8 param tests) |
| `fileProbe` | `true` | Probes the sensitive-path catalogue |

Example: `POST /api/start { "url": "http://localhost:8100", "mode": "security", "securityScan": { "enabled": true, "activeProbes": true } }`

---

## Configuration (env vars)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port for the QA Bot UI/API |
| `AUTH_USERNAME` | `admin` | Login username for the dashboard (fallback mode, see `.env`) |
| `AUTH_PASSWORD` | `asaveguard` | Login password for the dashboard (fallback mode, see `.env`) |
| `DATABASE_URL` | — | Supabase/PostgreSQL connection string → multi-account mode (`app_users`, persistent sessions, trial counters, payments) |
| `TRIAL_RUNS` | `6` | Free runs per trial device/account (VIP & paid = unlimited) |
| `VIP_EMAILS` | — | Extra VIP emails (comma-separated), union of the built-in defaults and the `vip_emails` table |
| `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET` | — | Google OAuth → "Continue with Google" (redirect `http://localhost:3000/api/auth/google/callback`) |
| `GITHUB_CLIENT_ID` / `GITHUB_CLIENT_SECRET` | — | GitHub OAuth → "Continue with GitHub" (callback `http://localhost:3000/api/auth/github/callback`) |
| `PUBLIC_ORIGIN` | — | Public origin for OAuth redirect URIs when behind a reverse proxy / custom domain |
| `MAX_ACTIONS` | `30` | Max clicks per run (BFS budget) |
| `RUN_TIMEOUT_MS` | `600000` | Hard abort after 10 minutes |
| `OPENAI_API_KEY` | — | Enables the OpenAI-compatible provider for the AI summary (`/api/explain-report`) |
| `OPENAI_BASE_URL` / `OPENAI_MODEL` | `https://api.openai.com/v1` / `gpt-4o-mini` | OpenAI-compatible endpoint/model override |

Without any API key the AI summary falls back to `z-ai-web-dev-sdk` (when installed) and then to a built-in rule-based generator — the card always renders something.

HTTPS certificate errors are ignored (`ignoreHTTPSErrors: true`), so staging servers with self-signed certs work out of the box.

---

## How it works

```
Browser (React SPA, :3000)
   │  POST /api/start {url, mode, viewportMode, credentials, headed}
   │  SSE   /api/events   ← live logs, stats, issues, frames, discovery, activity
   │  POST /api/explain-report {targetUrl, mode, counts, issues}  → English summary
   │  GET  /api/report.pdf  → full test report as PDF (config + KPIs + AI summary + findings + screenshots)
   ▼
server.js (Express) ── lib/runner.js (Playwright) ── lib/explainer.js (AI summary) ── lib/report.js (PDF)
   │  chromium.launch({ headless }) → login-entry click → auto-login → workspace picker → BFS crawl
   │  monitors: pageerror / console / response / requestfailed / crash
   │  false-positive filters: guest 401, Vite HMR, marquee/ticker, button-only forms
   │  overflow checks (1440px & 390px) + chaos form edge cases
   │  live monitor: JPEG frames ~800ms + red cursor ring on click + "What I Found" + step banner
   ▼
screenshots/*.png  +  issue list (severity, route, viewport, fix prompt)
          + "AI Summary" card (plain-language summary in English)
          + Live Browser View + Live Data Feed (real-time streaming)
          + Downloadable PDF report (GET /api/report.pdf)
```

- Real-time updates stream over **Server-Sent Events**; reconnecting clients replay the last 200 log lines.
- One run at a time (personal tool). `Stop` aborts the browser mid-run.
- The crawler stays on the target host (external links are skipped) and never clicks form submit buttons during Smoke crawl — form behavior is Chaos mode's job.

## Project structure

```
asaveguard/
├── server.js            Express app: API + SSE + PDF report endpoint + serves dist/ + /screenshots
├── lib/runner.js        Playwright engine: monitor, login, BFS crawler, chaos, overflow
├── lib/report.js        PDF report generator: HTML template → headless Chromium page.pdf()
├── lib/explainer.js     AI summary providers (OpenAI-compatible / z-ai sdk / rule-based)
├── lib/modules/         Plugin layer: mobile engine (Appium), network chaos (Mockttp), canary tracker, techlog
├── docs/MODULES.md      Architecture, setup & API of the extension modules
├── src/                 React UI (App, CommandBar, CctvCard, TerminalCard, DiscoveryFeed, KpiCards, AiSummaryCard, BugInspector, Lightbox)
├── scripts/             shot-ui.mjs — UI self-check (mobile/desktop screenshots, both themes)
├── screenshots/         Bug evidence PNGs (auto-created)
├── dist/                Built UI (npm run build)
└── tailwind.config.js   Charcoal palette + animations
```

## Language

All UI text, log messages, issue titles/details, and fix prompts are in **English**. The **AI Summary** card additionally supports on-demand **Bahasa Indonesia** via its Indonesian/English toggle button. (The bot's detection heuristics still recognize common Indonesian UI labels — e.g. destructive buttons like "Hapus/Keluar" or workspace pickers like "Pilih/Aktif" — so it can test Indonesian target apps too.)
