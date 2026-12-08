/* ------------------------------------------------------------------ */
/*  Module 1: Mobile Engine — native .apk / .ipa testing via Appium 2  */
/* ------------------------------------------------------------------ */
/*  A standalone mobile runner that mirrors the QARunner handler       */
/*  contract ({ onLog, onIssue, onStats, onDone, onFrame, onFound,     */
/*  onActivity }) so server.js can drive EITHER engine through the     */
/*  same plumbing — the web runner is untouched (plugin architecture). */
/*                                                                     */
/*  Engine: WebdriverIO client → Appium 2 server                       */
/*    Android → UiAutomator2 driver   (.apk)                           */
/*    iOS     → XCUITest driver       (.ipa)                           */
/*                                                                     */
/*  What it does (mirrors the web smoke/chaos flows):                  */
/*  • installs & launches the app, streams device screenshots into the */
/*    existing Live Browser CCTV (~800ms, same SSE `frame` event)      */
/*  • captures `logcat` / `syslog` — FATAL/ANR/crash → Critical,       */
/*    other app-level errors → Warnings                                */
/*  • smoke: taps through visible buttons/tabs (skips destructive)     */
/*  • chaos: canary save-cycle (fill → save → kill app → relaunch →    */
/*    verify), offline kill-switch (toggleWiFi/toggleData), hang       */
/*    detection (stuck ProgressBar / frozen frames ≥10s)               */
/*  • optional Mockttp proxy attachment for device-level fault         */
/*    injection (Android emulator: 10.0.2.2, override DEVICE_PROXY_HOST)*/
/*                                                                     */
/*  Environment prerequisites (documented in README):                  */
/*    npm i webdriverio && npm i -g appium &&                          */
/*    appium driver install uiautomator2   (android)                   */
/*    appium driver install xcuitest       (ios, macOS + Xcode)        */
/* ------------------------------------------------------------------ */

import crypto from 'node:crypto';
import path from 'node:path';
import fs from 'node:fs';

const APPIUM_URL = process.env.APPIUM_URL || 'http://127.0.0.1:4723';
const APPIUM_WD_PATH = process.env.APPIUM_PATH || '/'; // Appium 2 default base path
const MAX_TAPS = Number(process.env.MOBILE_MAX_TAPS || 15);
const RUN_TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS || 600000);
const DESTRUCTIVE_RE =
  /\b(hapus|delete|del\b|remove|trash|logout|log\s?out|keluar|sign\s?out|reset|hancurk|matikan|shutdown|drop\b|padam|uninstall|bersihkan\s?semua|kosongkan|batal|cancel)\b/i;
const SAVE_RE = /\b(simpan|save|submit|kirim|send|buat|create|tambah|add|ubah|update|ok|oke)\b/i;
const CRASH_RE = /FATAL EXCEPTION|AndroidRuntime|Force finishing activity|ANR in|Application Not Responding|has died|SIGSEGV|SIGABRT|EXC_BAD_ACCESS|crashed/i;
const FRIENDLY_ERR_RE =
  /(error|gagal|failed|offline|no connection|no internet|tidak ada koneksi|koneksi|jaringan|network|retry|coba lagi|terputus|unavailable|timeout)/i;

function shortErr(e) {
  const m = String((e && e.message) || e).split('\n')[0];
  return m.length > 160 ? m.slice(0, 160) + '…' : m;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function md5(buf) {
  return crypto.createHash('md5').update(buf).digest('hex');
}

function makeCanary() {
  return `ASV-CAN-${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
}

async function loadWebdriverIO() {
  try {
    return await import('webdriverio');
  } catch {
    throw new Error('The "webdriverio" package is not installed. Run: npm install webdriverio');
  }
}

/* probe the Appium server before wasting time on a session */
async function probeAppium() {
  try {
    const res = await fetch(`${APPIUM_URL}/status`, { signal: AbortSignal.timeout(4000) });
    if (!res.ok) return { ok: false, reason: `Appium /status answered HTTP ${res.status}` };
    const j = await res.json().catch(() => null);
    return { ok: true, version: j && j.value && j.value.build && j.value.build.version };
  } catch (e) {
    return { ok: false, reason: `no Appium server reachable at ${APPIUM_URL} (${shortErr(e)})` };
  }
}

export class MobileRunner {
  /**
   * Same handler contract as QARunner.
   * @param {object} h { onLog, onIssue, onStats, onDone, onFrame, onFound, onActivity }
   * @param {string} shotsDir absolute screenshots dir (shared with the web runner)
   */
  constructor(h, shotsDir, techLog = null) {
    this.h = h;
    this.shotsDir = shotsDir;
    this.techLog = techLog;
    this.aborted = false;
    this.driver = null;
    this.appId = null; // android package / ios bundle id of the app under test
    this.platform = 'android';
    this.mode = 'smoke';
    this.stats = { pages: 0, pass: 0, warn: 0, error: 0, clicks: 0 };
    this.screensSeen = new Set();
    this.issueKeys = new Set();
    this.issueSeq = 0;
    this.issuePages = new Set();
    this.startedAt = 0;
    this._frameTimer = null;
    this._logTimer = null;
    this._lastFrameHash = null;
    this._lastFrameAt = 0;
    this._capturing = false;
    this._progress = 0;
    this._clearDeviceProxy = null;
    this._logcatSeen = new Set();
    this._crashCount = 0;
  }

  /* ------------- plumbing (mirrors QARunner) ------------- */

  log(level, msg) {
    this.h.onLog(level, msg);
  }

  emitActivity(step, label, url) {
    if (!this.h.onActivity) return;
    this.h.onActivity({ step, label, url: url || '', progress: Math.round(this._progress), ts: Date.now() });
  }

  setProgress(p) {
    this._progress = Math.min(100, Math.max(this._progress, p));
  }

  async snapDevice() {
    try {
      const b64 = await this.driver.screenshot();
      const name = `issue-${String(this.issueSeq).padStart(3, '0')}-${Date.now()}.png`;
      fs.writeFileSync(path.join(this.shotsDir, name), Buffer.from(b64, 'base64'));
      return name;
    } catch {
      return null;
    }
  }

  addIssue(seed) {
    const key = `${seed.type}|${seed.url || ''}|${(seed.title || '').slice(0, 70)}`;
    if (this.issueKeys.has(key)) return;
    this.issueKeys.add(key);
    this.issueSeq += 1;
    const issue = {
      id: this.issueSeq,
      severity: seed.severity,
      type: seed.type,
      title: seed.title,
      detail: seed.detail || '',
      url: seed.url || `app://${this.appId || 'unknown'}`,
      viewport: seed.viewport || `${this.platform === 'ios' ? 'iOS' : 'Android'} · Native App`,
      mode: this.mode,
      ts: Date.now(),
      screenshot: null,
      consoleTail: seed.logs || [],
      fixPrompt: ''
    };
    this.issuePages.add(seed.url || 'app');
    if (seed.severity === 'critical') this.stats.error += 1;
    else this.stats.warn += 1;
    this._recomputePass();
    (async () => {
      issue.screenshot = await this.snapDevice();
      issue.fixPrompt = buildMobileFixPrompt(issue, this.platform);
      this.h.onIssue(issue);
      this.log(
        seed.severity === 'critical' ? 'error' : 'warn',
        `${seed.severity === 'critical' ? '✗' : '⚠'} [${seed.severity === 'critical' ? 'CRITICAL' : 'WARNING'}] ${issue.title}`
      );
      this.h.onStats({ ...this.stats });
    })();
  }

  _recomputePass() {
    let pass = 0;
    for (const s of this.screensSeen) if (!this.issuePages.has(s)) pass++;
    this.stats.pass = pass;
  }

  _trackScreen(name) {
    const key = String(name || '').slice(0, 120);
    if (!key || this.screensSeen.has(key)) return;
    this.screensSeen.add(key);
    this.stats.pages = this.screensSeen.size;
    this._recomputePass();
    this.log('ok', `✓ Screen checked (#${this.stats.pages}): ${key}`);
    this.h.onStats({ ...this.stats });
  }

  async pushFrame(labelOverride) {
    if (!this.driver || this.aborted || this._capturing) return;
    const now = Date.now();
    if (now - this._lastFrameAt < 780) return;
    this._capturing = true;
    try {
      const b64 = await this.driver.screenshot();
      this._lastFrameAt = Date.now();
      const hash = md5(b64);
      if (hash === this._lastFrameHash && !labelOverride) return;
      this._lastFrameHash = hash;
      let url = `app://${this.appId || 'native-app'}`;
      try {
        if (this.platform === 'android') {
          const act = await this.driver.getCurrentActivity();
          url += `/${act || 'main'}`;
        }
      } catch {}
      if (this.h.onFrame) {
        this.h.onFrame({
          jpeg: b64, // PNG bytes; CctvCard reads frame.format (default jpeg)
          format: 'png',
          url,
          viewport: `${this.platform === 'ios' ? 'iOS' : 'Android'} Device`,
          ts: this._lastFrameAt,
          source: 'native',
          device: this._deviceLabel || ''
        });
      }
    } catch {
      /* transient — next tick retries */
    } finally {
      this._capturing = false;
    }
  }

  abort() {
    if (this.aborted) return;
    this.aborted = true;
    this.log('warn', 'Stop requested — shutting down the mobile session…');
    if (this.driver) {
      this.driver.deleteSession().catch(() => {});
    }
  }

  /* ------------- logcat / syslog capture ------------- */

  async pollDeviceLogs() {
    if (!this.driver || this.aborted) return;
    /* WebdriverIO v9 has no getLogs() anymore → Android reads a bounded
       logcat dump through mobile: shell; iOS tries the legacy /log endpoint
       once and silently skips when the driver does not expose it. */
    if (this.platform === 'android') {
      let out = '';
      try {
        out = await this.driver.execute('mobile: shell', {
          command: 'logcat',
          args: ['-d', '-t', '400', '-v', 'brief']
        });
      } catch {
        return;
      }
      if (!out) return;
      const appToken = this.appId || '';
      const lines = String(out).split('\n');
      for (const raw of lines) {
        const msg = raw.slice(0, 300);
        if (!msg.trim()) continue;
        /* brief format: "I/Tag( pid): message" — level is the first char */
        const m = /^([VDIWEF])\/([^(]+)\(\s*(\d+)\):\s*(.*)$/.exec(msg);
        const level = m ? m[1] : 'I';
        const tag = m ? m[2].trim() : '';
        const body = m ? m[4] : msg;
        const pid = m ? m[3] : '';
        const isFatal = /FATAL EXCEPTION|ANR in|Application Not Responding|Force finishing activity|has died|beginning of crash/i.test(body) || level === 'F';
        if (isFatal) {
          const dkey = `fatal|${md5(msg).slice(0, 12)}`;
          if (this._logcatSeen.has(dkey)) continue;
          this._logcatSeen.add(dkey);
          this._crashCount += 1;
          if (this.techLog) this.techLog.crit('logcat', msg, { source: 'logcat' });
          this.log('error', `✗ LOGCAT crash: ${body.slice(0, 120)}`);
          this.addIssue({
            severity: 'critical',
            type: /ANR/i.test(body) ? 'app-hang' : 'app-crash',
            title: /ANR/i.test(body)
              ? 'App Not Responding (ANR) detected in device logs'
              : 'App crashed (FATAL exception in device logs)',
            detail: `logcat reported: ${msg}`,
            url: `app://${this.appId}`,
            logs: [msg]
          });
        } else if (level === 'E') {
          const dkey = `err|${md5(msg).slice(0, 12)}`;
          if (this._logcatSeen.has(dkey)) continue;
          /* only errors tagged with the app's own package (or a generic runtime tag) are ours */
          const appRelated = !appToken || tag.includes(appToken) || /AndroidRuntime|ApplicationError|Crash/i.test(tag);
          if (!appRelated) continue;
          this._logcatSeen.add(dkey);
          if (this.techLog) this.techLog.warn('logcat', msg, { source: 'logcat', tag });
          this.addIssue({
            severity: 'warning',
            type: 'device-log-error',
            title: `Device log error (${tag}): ${body.slice(0, 60)}`,
            detail: `The app printed an error-level logcat line: ${msg}`,
            url: `app://${this.appId}`,
            logs: [msg]
          });
        }
      }
      return;
    }
    /* iOS — legacy endpoint (works only when the driver still exposes it) */
    try {
      const lines = await this.driver.getLogs?.('syslog');
      if (!Array.isArray(lines) || !lines.length) return;
      for (const l of lines.slice(-80)) {
        const msg = String(l.message || '').slice(0, 300);
        if (!msg) continue;
        const isCrash = /SIGSEGV|SIGABRT|EXC_BAD_ACCESS|Terminated app|crashed|died/i.test(msg);
        if (!isCrash) continue;
        const dkey = `ios|${md5(msg).slice(0, 12)}`;
        if (this._logcatSeen.has(dkey)) continue;
        this._logcatSeen.add(dkey);
        this._crashCount += 1;
        if (this.techLog) this.techLog.crit('syslog', msg, { source: 'syslog' });
        this.log('error', `✗ SYSLOG crash: ${msg.slice(0, 120)}`);
        this.addIssue({
          severity: 'critical',
          type: 'app-crash',
          title: 'App crashed (crash signature in the iOS syslog)',
          detail: `syslog reported: ${msg}`,
          url: `app://${this.appId}`,
          logs: [msg]
        });
      }
    } catch {
      /* no syslog endpoint — capture skipped (documented limitation) */
    }
  }

  /* ------------- session helpers ------------- */

  async _appAlive() {
    try {
      if (this.platform === 'android') {
        const pkg = await this.driver.getCurrentPackage();
        return Boolean(pkg);
      }
      /* iOS: if the accessibility tree is still readable the app is alive */
      const src = await this.driver.getPageSource();
      return Boolean(src);
    } catch {
      return false;
    }
  }

  async _relaunch() {
    try {
      await this.driver.terminateApp(this.appId);
      await this.driver.activateApp(this.appId);
      await sleep(2000);
      return true;
    } catch (e) {
      this.log('warn', `Relaunch failed: ${shortErr(e)}`);
      return false;
    }
  }

  _saveButtons() {
    if (this.platform === 'android') {
      return this.driver.$$('//android.widget.Button');
    }
    return this.driver.$$('//XCUIElementTypeButton');
  }

  async _elementText(el) {
    try {
      const t =
        (await el.getAttribute('text')) ||
        (await el.getAttribute('label')) ||
        (await el.getAttribute('name')) ||
        (await el.getText().catch(() => ''));
      return String(t || '').trim();
    } catch {
      return '';
    }
  }

  async _fieldElements() {
    if (this.platform === 'android') {
      return this.driver.$$('//android.widget.EditText');
    }
    return this.driver.$$(
      '//XCUIElementTypeTextField | //XCUIElementTypeSecureTextField | //XCUIElementTypeTextView'
    );
  }

  /* ------------- main entry ------------- */

  async run(opts) {
    const {
      appPath = null, // absolute path to uploaded .apk/.ipa
      appId = null, // package/bundle id of an already-installed app
      platform = 'android',
      deviceUdid = null,
      mode = 'smoke',
      credentials = null,
      chaosExtras = null,
      netChaos = null
    } = opts;
    this.mode = mode;
    this.platform = platform === 'ios' ? 'ios' : 'android';
    this.appId = appId;
    this._deviceLabel = deviceUdid || (this.platform === 'ios' ? 'iOS device' : 'Android device');
    this.startedAt = Date.now();
    const timeout = setTimeout(() => {
      this.log('warn', 'Maximum test time reached — stopping automatically.');
      this.abort();
    }, RUN_TIMEOUT_MS);

    try {
      /* 0. environment gates */
      this.setProgress(2);
      this.emitActivity('launch', 'Checking the Appium server…');
      const probe = await probeAppium();
      if (!probe.ok) {
        this.addIssue({
          severity: 'critical',
          type: 'environment',
          title: 'Test environment: Appium server unreachable',
          detail: `${probe.reason}. Start Appium 2 first: "appium" (default port 4723), install the ${this.platform === 'ios' ? 'XCUITest' : 'UiAutomator2'} driver ("appium driver install ${this.platform === 'ios' ? 'xcuitest' : 'uiautomator2'}") and connect a device/emulator, then try again. This is a test-environment problem, not an app bug.`
        });
        return this.finish(timeout);
      }
      this.log('ok', `Appium server ready${probe.version ? ` (v${probe.version})` : ''} at ${APPIUM_URL}`);

      const wd = await loadWebdriverIO();
      this.setProgress(6);

      /* 1. capabilities */
      const caps = { platformName: this.platform === 'ios' ? 'iOS' : 'Android' };
      if (this.platform === 'android') {
        caps['appium:automationName'] = 'UiAutomator2';
        if (appPath && /\.apk$/i.test(appPath)) caps['appium:app'] = appPath;
        if (appId) caps['appium:appPackage'] = appId;
        caps['appium:appWaitForLaunch'] = true;
        caps['appium:autoGrantPermissions'] = true;
        caps['appium:appWaitDuration'] = 20000;
      } else {
        caps['appium:automationName'] = 'XCUITest';
        if (appPath) caps['appium:app'] = appPath;
        if (appId) caps['appium:bundleId'] = appId;
        caps['appium:autoAcceptAlerts'] = true;
      }
      if (deviceUdid) caps['appium:udid'] = deviceUdid;
      caps['appium:newCommandTimeout'] = 300;

      this.emitActivity('launch', 'Installing & launching the app on the device…');
      this.log('info', `→ Creating an Appium session (${this.platform === 'ios' ? 'XCUITest' : 'UiAutomator2'})…`);
      try {
        this.driver = await wd.remote(caps, {
          hostname: new URL(APPIUM_URL).hostname,
          port: Number(new URL(APPIUM_URL).port) || 4723,
          path: APPIUM_WD_PATH,
          connectionRetryTimeout: 120000,
          connectionRetryCount: 2,
          logLevel: 'error'
        });
      } catch (e) {
        this.addIssue({
          severity: 'critical',
          type: 'environment',
          title: `Could not start the mobile session: ${shortErr(e)}`,
          detail: `Appium refused or failed the session. Check that a device/emulator is connected (adb devices) and the capabilities are right. ${shortErr(e)}`
        });
        return this.finish(timeout);
      }
      if (this.aborted) return this.finish(timeout);

      /* derive appId when the driver installed the app itself */
      if (!this.appId) {
        try {
          this.appId = await this.driver.getCurrentPackage();
        } catch {}
        this.log('ok', `App under test identified as: ${this.appId || '(unknown)'}`);
      }
      this.log('ok', `Mobile session started on ${this._deviceLabel} — app: ${this.appId || 'unknown'}`);
      if (this.techLog) this.techLog.info('mobile', `Session started (${this.platform}, app ${this.appId})`, { caps });

      /* 2. live CCTV stream + log polling */
      this._frameTimer = setInterval(() => this.pushFrame().catch(() => {}), 800);
      this._logTimer = setInterval(() => this.pollDeviceLogs().catch(() => {}), 3000);
      await new Promise((r) => setTimeout(r, 2500)); // let the app settle
      await this.pushFrame(true);
      this._trackScreen(`launch:${this.appId}`);
      this.setProgress(14);

      /* 3. optional device proxy (fault injection / capture) */
      if (netChaos && netChaos.running) {
        if (this.platform === 'android') {
          try {
            const { attachAndroidProxy } = await import('./network-chaos.js');
            this._clearDeviceProxy = await attachAndroidProxy(
              this.driver,
              netChaos.proxyUrl,
              this.techLog,
              (m) => this.log('info', m)
            );
          } catch (e) {
            this.log('warn', `Could not attach the device proxy: ${shortErr(e)}`);
          }
        } else {
          this.log('warn', 'iOS device proxy is not automated — configure the Wi-Fi proxy manually to use network chaos on iOS.');
        }
      }

      /* 4. auto-login (best-effort, mirrors the web Auto-Login contract) */
      if (credentials && credentials.username && credentials.password) {
        this.setProgress(20);
        this.emitActivity('login', 'Auto-Login: filling the app login form…');
        await this._mobileLogin(credentials);
        await this.pushFrame(true);
      } else {
        this.log('info', 'Auto-Login skipped (no credentials filled).');
      }

      /* 5. crawl */
      if (mode === 'chaos') {
        await this._mobileChaos(chaosExtras || {}, netChaos);
      } else {
        await this._mobileCrawl();
      }

      return this.finish(timeout);
    } catch (e) {
      this.log('error', `✗ Mobile runner stopped: ${shortErr(e)}`);
      return this.finish(timeout);
    }
  }

  async _mobileLogin(creds) {
    try {
      const fields = await this._fieldElements();
      if (fields.length >= 2) {
        await fields[0].setValue(creds.username);
        await fields[1].setValue(creds.password);
        const btns = await this._saveButtons();
        for (const b of btns.slice(0, 6)) {
          const t = (await this._elementText(b)).toLowerCase();
          if (/login|log in|masuk|sign in|signin|submit/.test(t)) {
            await b.click();
            this.log('ok', `Auto-Login: tapped "${t}"`);
            break;
          }
        }
        await new Promise((r) => setTimeout(r, 2500));
        this._trackScreen('after-login');
      } else {
        this.log('warn', 'Auto-Login: could not find username+password fields on the current screen.');
      }
    } catch (e) {
      this.log('warn', `Auto-Login failed: ${shortErr(e)}`);
    }
  }

  /* smoke: tap through visible buttons, skip destructive, watch for crashes */
  async _mobileCrawl() {
    this.log('info', `MOBILE SMOKE: tapping through visible buttons (budget ${MAX_TAPS})…`);
    this.setProgress(30);
    let taps = 0;
    for (let round = 0; round < 3 && taps < MAX_TAPS && !this.aborted; round++) {
      let els = [];
      try {
        els = await this._saveButtons();
      } catch {
        break;
      }
      let tappedThisRound = 0;
      for (const el of els.slice(0, 20)) {
        if (taps >= MAX_TAPS || this.aborted) break;
        const text = await this._elementText(el);
        if (!text || DESTRUCTIVE_RE.test(text)) continue;
        if (!SAVE_RE.test(text) && round === 0) continue; // round 1: safe named actions only
        try {
          this.emitActivity('tap', `Tapping: ${text.slice(0, 40)}`, `app://${this.appId}`);
          this.log('info', `→ Tap: ${text.slice(0, 60)}`);
          await el.click();
          taps++;
          this.stats.clicks = taps;
          tappedThisRound++;
          await new Promise((r) => setTimeout(r, 1400));
          await this.pushFrame(true);
          this._trackScreen(`screen-after:${text.slice(0, 40)}`);
          if (!(await this._appAlive())) {
            this.addIssue({
              severity: 'critical',
              type: 'app-crash',
              title: `App closed/crashed after tapping "${text.slice(0, 50)}"`,
              detail: `After tapping "${text}" the app process disappeared (the driver could no longer see the package). Relaunching…`,
              url: `app://${this.appId}`
            });
            await this._relaunch();
          }
        } catch {
          /* element went stale — next */
        }
      }
      if (!tappedThisRound) break;
      this.setProgress(30 + 30 * ((round + 1) / 3));
    }
    this.setProgress(70);
  }

  /* chaos: canary save-cycle + offline kill-switch + hang detection */
  async _mobileChaos(chaosExtras, netChaos) {
    this.log('info', 'MOBILE CHAOS: save-cycle, offline and hang scenarios…');
    this.setProgress(40);

    /* ---- scenario A: canary save-cycle (fill → save → kill → relaunch → verify) ---- */
    if (chaosExtras.canaryCycle !== false && !this.aborted) {
      await this._mobileSaveCycle(netChaos, chaosExtras.faults || 'off');
    }

    /* ---- scenario B: offline kill-switch during save ---- */
    if (chaosExtras.offline && this.platform === 'android' && !this.aborted) {
      await this._mobileOfflineSave();
    } else if (chaosExtras.offline && this.platform === 'ios') {
      this.log('warn', 'Offline simulation on iOS is not automated (no toggleWiFi/toggleData equivalent) — skipped.');
    }

    this.setProgress(85);
  }

  async _mobileSaveCycle(netChaos, faults = 'off') {
    this.emitActivity('canary', 'MOBILE CHAOS: canary save-cycle (fill → save → kill → relaunch → verify)');
    this.log('info', 'CHAOS: canary save-cycle — filling the form with canary tokens…');
    let tokens = [];
    const saveTexts = [];
    try {
      const fields = await this._fieldElements();
      for (let i = 0; i < Math.min(fields.length, 8); i++) {
        const token = `${makeCanary()}-${i + 1}`;
        tokens.push(token);
        await fields[i].setValue(token).catch(() => {});
      }
      if (!tokens.length) {
        this.log('warn', 'CHAOS: no text fields found on the current screen — save-cycle skipped.');
        return;
      }
      if (this.techLog) this.techLog.info('canary', `Mobile canary tokens filled: ${tokens.join(', ')}`, { tokens });

      /* tap the save/submit button */
      const btns = await this._saveButtons();
      let saveBtn = null;
      for (const b of btns.slice(0, 12)) {
        const t = (await this._elementText(b)).toLowerCase();
        if (!t) continue;
        if (DESTRUCTIVE_RE.test(t)) continue;
        if (SAVE_RE.test(t)) {
          saveBtn = b;
          saveTexts.push(t);
          break;
        }
      }
      if (!saveBtn) {
        this.log('warn', 'CHAOS: no save/submit button found — save-cycle skipped.');
        return;
      }
      const saveName = saveTexts[0] || 'save';
      /* arm the MitM fault rule right before the save press (additive) */
      if (netChaos && faults && faults !== 'off') {
        try {
          await netChaos.arm({ fault: faults });
          this.log('info', `CHAOS-NET: ${faults} fault armed — the next save call will be sabotaged.`);
        } catch (e) {
          this.log('warn', `CHAOS-NET: could not arm the fault rule: ${shortErr(e)}`);
        }
      }
      this.log('info', `CHAOS: tapping "${saveName}" then killing the app immediately (anti silent-failure)…`);
      await saveBtn.click();
      this.stats.clicks += 1;

      /* hang detection: 10s watch — stuck progress bar or frozen frames */
      const hang = await this._detectMobileHang(10000);
      if (hang.hung) {
        this.addIssue({
          severity: 'critical',
          type: 'ui-hang',
          title: 'UI hangs after Save: spinner/progress stuck 10s+ with no result',
          detail: `After tapping "${saveName}" the app showed a loading state for over 10 seconds (${hang.detail}) without success or error feedback. The user is left on an infinite spinner.`,
          url: `app://${this.appId}`
        });
      }

      /* force-close & relaunch immediately after the save press */
      await sleep(1200);
      await this.driver.terminateApp(this.appId);
      this.log('info', 'CHAOS: app force-closed right after Save — relaunching to verify persistence…');
      await new Promise((r) => setTimeout(r, 1500));
      await this.driver.activateApp(this.appId);
      await new Promise((r) => setTimeout(r, 3000));
      await this.pushFrame(true);
      this._trackScreen('relaunch-after-save');

      /* read-back verification */
      const source = await this.driver.getPageSource();
      const found = tokens.filter((t) => source.includes(t));

      /* if the proxy captured the save call, use its status to grade severity */
      let captured = null;
      if (netChaos && netChaos.running) {
        captured = netChaos.findCanaryRequest(tokens);
        if (captured && this.techLog)
          this.techLog.info('canary', `Proxy captured save call: ${captured.method} ${captured.url}`, {
            url: captured.url
          });
      }

      if (found.length === 0) {
        const severity = captured ? 'critical' : 'warning';
        const capturedNote = captured
          ? ` The save call (${captured.method} ${captured.url}) was observed with the canary payload — the server accepted data that is not read back.`
          : ' No save request was captured (device proxy not attached) — either the app never sent the data or it was lost in local state.';
        this.addIssue({
          severity,
          type: 'silent-data-loss',
          title: `Silent Data Loss (mobile): data gone after force-close & relaunch`,
          detail: `The form was filled with canary tokens (${tokens.join(', ')}) and "${saveName}" was tapped, then the app was killed and reopened. NONE of the canary values appear on any screen after relaunch.${capturedNote} The data only lived in RAM/state or the save silently failed.`,
          url: `app://${this.appId}`,
          viewport: `${this.platform === 'ios' ? 'iOS' : 'Android'} · Native App`
        });
      } else if (found.length === tokens.length) {
        this.log('ok', `✓ CHAOS: full read-back verified — all ${tokens.length} canary values survived the force-close.`);
        if (this.techLog) this.techLog.info('canary', 'Mobile read-back OK after force-close/relaunch');
      } else {
        this.addIssue({
          severity: 'warning',
          type: 'silent-data-loss',
          title: `Partial data loss (mobile): ${found.length}/${tokens.length} fields survived`,
          detail: `After force-close & relaunch only ${found.join(', ')} are visible. Missing: ${tokens.filter((t) => !found.includes(t)).join(', ')}.`,
          url: `app://${this.appId}`
        });
      }
    } catch (e) {
      this.log('warn', `CHAOS save-cycle error: ${shortErr(e)}`);
      if (!(await this._appAlive().catch(() => false))) {
        this.addIssue({
          severity: 'critical',
          type: 'app-crash',
          title: 'App crashed during the save-cycle scenario',
          detail: `The app process died while testing the save flow: ${shortErr(e)}`
        });
        await this._relaunch();
      }
    }
  }

  async _mobileOfflineSave() {
    this.emitActivity('offline', 'MOBILE CHAOS: cutting the network during a save…');
    this.log('info', 'CHAOS: toggling Wi-Fi + mobile data OFF right before the save…');
    let savedStateOk = true;
    try {
      try {
        await this.driver.toggleWiFi(false);
      } catch {
        await this.driver.execute('mobile: shell', { command: 'svc', args: ['wifi', 'disable'] });
      }
      try {
        await this.driver.toggleData(false);
      } catch {
        await this.driver.execute('mobile: shell', { command: 'svc', args: ['data', 'disable'] });
      }
      if (this.techLog) this.techLog.info('mobile', 'Device network cut (Wi-Fi + data OFF)');
      await new Promise((r) => setTimeout(r, 1500));

      /* try to trigger a save while offline */
      const btns = await this._saveButtons();
      let saveBtn = null;
      for (const b of btns.slice(0, 12)) {
        const t = (await this._elementText(b)).toLowerCase();
        if (t && !DESTRUCTIVE_RE.test(t) && SAVE_RE.test(t)) {
          saveBtn = b;
          break;
        }
      }
      if (saveBtn) {
        await saveBtn.click();
        this.stats.clicks += 1;
        await new Promise((r) => setTimeout(r, 6000));

        /* friendly error expectation */
        const source = await this.driver.getPageSource().catch(() => '');
        const friendly = FRIENDLY_ERR_RE.test(source);
        if (!(await this._appAlive().catch(() => true))) {
          this.addIssue({
            severity: 'critical',
            type: 'app-crash',
            title: 'App CRASHED when the network was cut during a save',
            detail: 'The app process died while offline instead of showing a friendly "no connection" message. Users would lose their work with no warning.'
          });
          savedStateOk = false;
        } else if (!friendly) {
          this.addIssue({
            severity: 'warning',
            type: 'save-failure',
            title: 'Save while offline: no friendly connection error shown',
            detail: 'The app was taken offline and a save was triggered, but no visible "no connection / offline / retry" message appeared. The user gets no feedback that the save failed.'
          });
        } else {
          this.log('ok', '✓ CHAOS: the app showed a friendly offline error. Nice!');
        }
      } else {
        this.log('warn', 'CHAOS: no save button available to test the offline scenario.');
      }
    } catch (e) {
      this.log('warn', `Offline scenario error: ${shortErr(e)}`);
    } finally {
      /* restore the network */
      try {
        await this.driver.toggleWiFi(true);
        await this.driver.toggleData(true);
        if (this.techLog) this.techLog.info('mobile', 'Device network restored (Wi-Fi + data ON)');
        this.log('info', 'CHAOS: device network restored.');
        await new Promise((r) => setTimeout(r, 2500));
      } catch {
        savedStateOk = false;
      }
      if (!savedStateOk) this.log('warn', 'CHAOS: could not fully restore the device network — re-enable Wi-Fi/data manually if needed.');
    }
  }

  /* stuck progress bar OR frozen identical frames for `holdMs` */
  async _detectMobileHang(holdMs = 10000) {
    const started = Date.now();
    let busyFrames = 0;
    let checks = 0;
    let lastHash = this._lastFrameHash;
    while (Date.now() - started < holdMs && !this.aborted) {
      await new Promise((r) => setTimeout(r, 1000));
      checks++;
      try {
        const bars = await this.driver.$$('//android.widget.ProgressBar | //XCUIElementTypeProgressIndicator | //XCUIElementTypeActivityIndicator');
        let busy = false;
        for (const bar of bars.slice(0, 4)) {
          try {
            if (await bar.isDisplayed()) busy = true;
          } catch {}
        }
        if (!busy) {
          /* frozen-frame fallback: two identical screenshots in a row during a save */
          const b64 = await this.driver.screenshot().catch(() => null);
          if (b64) {
            const h = md5(b64);
            if (h === lastHash) busy = true;
            lastHash = h;
          }
        }
        if (busy) busyFrames++;
      } catch {}
    }
    return {
      hung: checks >= 3 && busyFrames >= Math.ceil(checks * 0.8),
      ms: Date.now() - started,
      detail: `loading state seen in ${busyFrames}/${checks} checks`
    };
  }

  finish(timeout) {
    clearTimeout(timeout);
    clearInterval(this._frameTimer);
    clearInterval(this._logTimer);
    const duration = ((Date.now() - this.startedAt) / 1000).toFixed(1);
    (async () => {
      if (this._clearDeviceProxy) await this._clearDeviceProxy().catch(() => {});
      if (this.driver) await this.driver.deleteSession().catch(() => {});
      this.driver = null;
      const summary = {
        ...this.stats,
        issues: this.stats.warn + this.stats.error,
        durationSec: Number(duration),
        aborted: this.aborted,
        targetType: 'native'
      };
      if (this.aborted) this.log('warn', `■ Mobile test stopped by the user at ${duration}s.`);
      else
        this.log(
          'ok',
          `■ Mobile test finished in ${duration}s — ${summary.pages} screens, ${summary.clicks} taps, ${summary.warn} warnings, ${summary.error} critical errors.`
        );
      this.setProgress(100);
      this.emitActivity(this.aborted ? 'stopped' : 'done', this.aborted ? 'Test stopped' : 'Test finished');
      this.h.onDone(summary);
    })();
    return { finished: true };
  }
}

/* developer-oriented fix prompt for mobile issues */
function buildMobileFixPrompt(issue, platform) {
  const sev = issue.severity === 'critical' ? 'CRITICAL' : 'WARNING';
  const lines = [
    'I found a bug in my native mobile app during automated QA testing (AsaveGuard + Appium). Please fix it.',
    '',
    '## Bug Details',
    `- Severity: ${sev}`,
    `- Platform: ${platform === 'ios' ? 'iOS (XCUITest)' : 'Android (UiAutomator2)'}`,
    `- App: ${issue.url}`,
    `- Title: ${issue.title}`,
    `- Details: ${issue.detail}`
  ];
  if (issue.consoleTail && issue.consoleTail.length) {
    lines.push(`- Device log tail (${platform === 'ios' ? 'syslog' : 'logcat'}):`);
    issue.consoleTail.forEach((l) => lines.push(`  - ${l}`));
  }
  if (issue.screenshot) {
    lines.push(`- Visual proof: screenshot saved at asaveguard/screenshots/${issue.screenshot}`);
  }
  lines.push(
    '',
    '## Fix Instructions',
    '1. Locate and fix the root cause (persist the data on the backend, handle offline state, remove the stuck loading state…).',
    '2. Make sure the app shows a friendly error when the network or backend fails.',
    '3. Verify the fix by repeating the same scenario manually.'
  );
  return lines.join('\n');
}

/* ---------------- device discovery helper (adb + appium) ---------------- */

export async function listDevices() {
  const { execFile } = await import('node:child_process');
  const run = (cmd, args) =>
    new Promise((resolve) => {
      execFile(cmd, args, { timeout: 6000 }, (err, stdout) => resolve({ err, stdout: String(stdout || '') }));
    });

  const out = { appium: { reachable: false, url: APPIUM_URL }, devices: [] };
  /* Appium reachability */
  try {
    const res = await fetch(`${APPIUM_URL}/status`, { signal: AbortSignal.timeout(3000) });
    const j = await res.json().catch(() => null);
    out.appium.reachable = res.ok;
    out.appium.version = j && j.value && j.value.build && j.value.build.version;
  } catch {}
  /* adb devices */
  const adb = await run('adb', ['devices', '-l']);
  if (!adb.err && adb.stdout) {
    for (const line of adb.stdout.split('\n').slice(1)) {
      const m = /^\s*(\S+)\s+device\s(.*)$/.exec(line);
      if (!m) continue;
      const props = {};
      for (const kv of m[2].match(/[\w:]+:\S+/g) || []) {
        const [k, v] = kv.split(':');
        props[k] = v;
      }
      out.devices.push({
        udid: m[1],
        platform: props.model && /ipad|iphone/i.test(props.model) ? 'ios' : 'android',
        model: props.model || props['device'] || m[1],
        apiLevel: props['sdk'] || null,
        raw: m[2].slice(0, 160)
      });
    }
  }
  return out;
}
