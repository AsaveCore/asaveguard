# AsaveGuard — Extension Modules (Web · API · Native Mobile)

AsaveGuard has been extended into a full QA automation platform with **4 plugin modules**.
They are **strictly additive**: every existing feature (web smoke/chaos engine, Live CCTV,
KPI cards, AI Summary, PDF report, Indonesian/English toggle) works exactly as before,
byte-for-byte, unless you explicitly opt in to the new scenarios.

---

## 1. Architecture — modular / plugin layer

```
asaveguard/
├── server.js                  # existing API + additive endpoints (see §6)
├── lib/
│   ├── runner.js              # existing web engine — 3 additive hooks only:
│   │                          #   • opts.proxyUrl   → contexts route through the MitM proxy
│   │                          #   • opts.saveCycle  → runs the canary save-cycle (chaos only)
│   │                          #   • QARunner.canaryCycle() → plugin entry point
│   ├── explainer.js           # untouched (plain-language AI summary)
│   ├── report.js              # untouched (PDF report)
│   └── modules/               # ★ NEW plugin layer
│       ├── index.js           # plugin registry → GET /api/modules
│       ├── techlog.js         # TechLog — structured technical event buffer (Dev Mode)
│       ├── network-chaos.js   # Module 2a — Mockttp MitM proxy (503/504/reset/stall/corrupt-json)
│       ├── canary-tracker.js  # Module 3  — canary data + save-cycle + read-back + hang detection
│       └── mobile-engine.js   # Module 1  — Appium 2 (WebdriverIO) runner for .apk/.ipa
│                              #   (mobile save-cycle / offline / hang scenarios included)
└── src/
    ├── App.jsx                # + nativeCfg / chaosExtras state (persisted in localStorage)
    └── components/
        ├── CommandBar.jsx     # + "Native App" target option, "App & Device" panel,
        │                      #   "Chaos Scenarios" panel (chaos mode only)
        ├── AiSummaryCard.jsx  # + "Dev Mode" toggle → technical logs panel
        ├── CctvCard.jsx       # + native device chip + PNG frame support
        └── icons.jsx          # + NativeAppIcon / UploadIcon / TerminalIcon / DeviceIcon / WifiIcon / FlaskIcon
```

**Design rules**

- One run at a time, same handler contract for both engines (`QARunner` / `MobileRunner`):
  `{ onLog, onIssue, onStats, onDone, onFrame, onFound, onActivity }` — server.js dispatches
  by `targetType` and the whole UI (SSE, CCTV, Bug Inspector, AI Summary, PDF) just works.
- No new hard runtime dependencies: `mockttp` and `webdriverio` are lazy-imported; the web
  app still runs even if they are missing (`GET /api/modules` reports what needs installing).

---

## 2. Module 1 — Native Mobile App (.apk / .ipa)

**Backend**: `lib/modules/mobile-engine.js` — `MobileRunner` (WebdriverIO → Appium 2).

- Android → **UiAutomator2** driver, iOS → **XCUITest** driver.
- Device screen streams into the existing **Live Browser CCTV** (`frame` SSE event, ~800 ms,
  PNG + `source: 'native'` — the CCTV card renders the device chip automatically).
- `logcat` (Android, via `mobile: shell logcat -d`) and `syslog` (iOS) are polled every 3 s:
  `FATAL EXCEPTION` / ANR / crash signatures → **Critical Error**; app-tagged `E/` lines → **Warning**.
- Smoke mode taps through visible buttons (destructive buttons skipped); chaos mode runs the
  save-cycle, offline kill-switch and hang-detection scenarios.
- Env: `APPIUM_URL` (default `http://127.0.0.1:4723`), `APPIUM_PATH` (`/`), `DEVICE_PROXY_HOST`
  (`10.0.2.2` for emulators; set your LAN IP for real devices).

**UI**: select **Native App** in the target segmented control → **App & Device** panel →
upload `.apk` / `.ipa` (stored in `uploads/`, max 700 MB) or enter an installed package id
(`com.example.app`), pick a device from `adb devices`, check the Appium server status.

**Setup on your test machine**

```bash
npm install                          # installs webdriverio (already in package.json)
npm i -g appium
appium driver install uiautomator2   # Android
appium driver install xcuitest       # iOS (macOS + Xcode)
appium                               # default port 4723
adb devices                          # verify the device/emulator is connected
```

Without Appium the run finishes gracefully with a clear *environment* issue — it never breaks the app.

**API**

| Endpoint | Meaning |
| --- | --- |
| `GET /api/mobile/app` | currently uploaded app binary |
| `POST /api/mobile/app?filename=x.apk` | raw binary upload (`.apk` / `.ipa` only) |
| `DELETE /api/mobile/app` | remove the uploaded binary |
| `GET /api/mobile/devices` | Appium status + `adb devices -l` parse |

---

## 3. Module 2 — Connection resilience & save-failure chaos

**Backend**: `lib/modules/network-chaos.js` (`NetworkChaos`, Mockttp) + scenarios in
`canary-tracker.js` (web) and `mobile-engine.js` (mobile).

Open **Chaos Scenarios** (visible when Mode = Chaos):

- **Canary save-cycle** (on by default) — see Module 3.
  - **Verify data at URL (optional)** — appears when the canary toggle is on. After
    save → reload, if no canary value is found on the form page, the bot opens this URL
    (relative paths are resolved against the current page) and scans it too before any
    Silent Data Loss verdict.
- **Backend fault injection** — arms a Mockttp MitM proxy: the next N save/submit calls get
  `503`, `504`, a raw `connection reset`, a `stall` (never answers), or **corrupt JSON**
  (`corrupt-json`: the real request is forwarded, but any 2xx `application/json` response
  body is replaced with `{"data":null,"corrupted":true}` at HTTP 200 — does the frontend
  crash / white-screen on a success-looking broken payload?). Real error responses and
  non-JSON responses pass through untouched. The browser routes
  through the proxy (`--ignore-certificate-errors` is added automatically); on Android the
  device-wide `http_proxy` is set via `settings put global http_proxy 10.0.2.2:<port>`
  (emulator) and cleared afterwards. HTTPS MITM needs the app to trust Mockttp's user CA
  (Android < 7 by default; newer apps need a `networkSecurityConfig` — documented caveat).
- **Offline kill-switch (Native App)** — cuts Wi-Fi + data via `toggleWiFi(false)` /
  `toggleData(false)` right at the save, verifies a friendly offline message (and that the
  app did not crash), then restores the network.

**Anti silent-failure scenario (built into the save-cycle)**

```
fill form → press Save → immediately:
  web:    hard page.reload()
  mobile: terminateApp() + activateApp()
→ reopen → verify the data is really on the history/list screen
```

**UI hang / infinite spinner detection** — after every submit the bot watches 10 s:
a loading indicator that never finishes (web: spinner/`aria-busy`/disabled-loading button,
mobile: stuck `ProgressBar` or frozen identical frames) with no result and no error →
**Critical Error: UI hangs after Save**.

**What it reports**

| Type | Severity | Meaning |
| --- | --- | --- |
| `save-failure` | Warning | save call failed (503/504/reset/offline) and the UI showed no friendly error |
| `ui-hang` | Critical | loading state stuck ≥ 10 s after submit with no result/error |
| `app-crash` / `app-hang` | Critical | mobile: app died (FATAL / crash signature) or ANR while offline/saving |
| `device-log-error` | Warning | app printed an error-level line to logcat/syslog |

---

## 4. Module 3 — End-to-end data-flow tracking (canary)

**Backend**: `lib/modules/canary-tracker.js`.

For every form (up to 3 form pages per run) the bot:

1. generates a **unique canary token per text/email field** (`ASV-CAN-XXXXXX-1`, …);
   numeric/date fields get valid numeric/date values (excluded from token verification);
2. correlates the outgoing request(s) whose **payload actually contains the tokens** and
   records the HTTP status (web: Playwright listeners; mobile: Mockttp capture);
3. **hard reload** (web) or **force-close + relaunch** (mobile);
4. **read-back verification** — do the canary values appear on the page/screen? If none do
   and the user filled **Verify data at URL (optional)**, that page is opened and scanned
   as well before any verdict;
5. verdicts:
   - `2xx` + canary gone → **Critical: Silent Data Loss** (data only lived in RAM/state);
   - `2xx` + partial → **Warning: partial data loss**;
   - `2xx` + all back → logged as verified ✓;
   - failed save + no friendly error → **Warning: save-failure**;
   - spinner stuck 10 s → **Critical: ui-hang**.

**Anti false-positive: write-only / external lead endpoints** — if the save call went to a
third-party lead/mail service (`formspree.io`, `web3forms.com`, `emailjs.com`, `getform.io`,
`formsubmit.co`, `formcarry.com`, `usebasin.com`/`basin.io`) or to a path containing
`/contact`, `/feedback`, `/subscribe` or `/newsletter`, read-back verification is skipped
entirely (those services never hand the data back). The verdict is instead: `HTTP 200/201`
**+ a visible success confirmation on screen → PASSED** (logged ✓). If no confirmation
element appears, it is logged as a **Warning** (`Lead form accepted but showed no success
confirmation`) — explicitly *not* a data-loss issue.

Verified end-to-end with a real browser: lossy app → Silent Data Loss ✓, solid app →
clean pass ✓, 503 fault → save-failure ✓. Logic unit-tested: 12/12 write-only endpoint
classifications ✓, corrupt-json rewrite (2xx JSON corrupted, 4xx/5xx + non-JSON
untouched) ✓, 503 regression ✓.

---

## 5. Module 4 — AI Summary Dual Mode (Dev Mode)

The **AI Summary — Plain Language** card is untouched. A **Dev Mode** button toggles a
technical panel fed by `GET /api/dev-report` (deterministic — no AI drift):

- **Failing / slow endpoints** — type, HTTP status, URL, detail;
- **Console errors** (web) with their tail lines;
- **Device logs** (logcat / syslog entries captured during native runs);
- **Canary & fault-injection trace** — every canary step and injected fault;
- **Bug reproduction steps** — per issue, a 2-step repro recipe.

---

## 6. New server endpoints (all additive)

| Endpoint | Meaning |
| --- | --- |
| `GET /api/modules` | plugin registry status (ready / needs-dependency) |
| `GET /api/dev-report` | Dev Mode technical report for the last run |
| `/api/mobile/app` (GET/POST/DELETE) | native app binary management |
| `GET /api/mobile/devices` | Appium reachability + adb device list |
| `POST /api/start` | now also accepts `targetType: 'native'`, `chaosExtras: { canaryCycle, faults: '503'\|'504'\|'reset'\|'stall'\|'corrupt-json', verifyUrl, offline }`, `native: { appPath, appId, platform, deviceUdid }` — omitting them keeps the legacy web behavior |

## 7. Environment variables

| Variable | Default | Meaning |
| --- | --- | --- |
| `APPIUM_URL` | `http://127.0.0.1:4723` | Appium 2 server endpoint |
| `APPIUM_PATH` | `/` | WebDriver base path (Appium 2 uses `/`) |
| `DEVICE_PROXY_HOST` | `10.0.2.2` | host IP as seen from the device (proxy + chaos) |
| `MOBILE_MAX_TAPS` | `15` | smoke-mode tap budget per run |
