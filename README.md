# AsaveGuard (QA Tester)

Standalone personal web testing & QA automation. Enter any Target URL — localhost, LAN IP, staging, or live public HTTPS — and a headless Chromium crawls the app, clicks every menu/tab, stress-tests forms with hostile input, and reports every bug it finds with screenshots.

Built with **Node.js + Express + Playwright** on the backend and a **React + Tailwind CSS** single-page UI (Modern Charcoal theme, dark/light mode).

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

Then open **http://localhost:3000** (the QA Bot UI, *not* your target app).

> If port 3000 is already used by your target app, run the bot on another port:
> `PORT=4000 npm start` — then open http://localhost:4000.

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

---

## Configuration (env vars)

| Variable | Default | Meaning |
| --- | --- | --- |
| `PORT` | `3000` | Port for the QA Bot UI/API |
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
