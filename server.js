import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { QARunner, normalizeUrl } from './lib/runner.js';
import { explainReport } from './lib/explainer.js';
import { generateReportPdf } from './lib/report.js';
import { MobileRunner, listDevices } from './lib/modules/mobile-engine.js';
import { NetworkChaos } from './lib/modules/network-chaos.js';
import { TechLog } from './lib/modules/techlog.js';
import { moduleStatuses } from './lib/modules/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(__dirname);
const SHOTS_DIR = path.join(ROOT, 'screenshots');
const DIST_DIR = path.join(ROOT, 'dist');
const UPLOAD_DIR = path.join(ROOT, 'uploads'); // native app binaries (.apk / .ipa)
const PORT = Number(process.env.PORT || 3000);

fs.mkdirSync(SHOTS_DIR, { recursive: true });
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const app = express();
app.use(express.json({ limit: '256kb' }));

/* ------------------------------------------------------------------ */
/*  Single-run state (personal tool: one test at a time)               */
/* ------------------------------------------------------------------ */

const state = {
  status: 'idle', // idle | running | stopping | done | error
  target: null,
  mode: null,
  viewportMode: null,
  targetType: 'web', // 'web' | 'native' (additive)
  startedAt: null,
  finishedAt: null,
  stats: { pages: 0, pass: 0, warn: 0, error: 0, clicks: 0 },
  issues: [],
  logs: [],
  /* live visual monitor & real-time data inspector */
  lastFrame: null, // { jpeg, url, viewport, ts } — latest live JPEG frame
  activity: null, // { step, label, url, progress, ts } — "Scanning…" banner state
  found: [], // newest-first "What I Found" discovery events
  lastExplanation: null, // { key: '<target>|<mode>', explanation } — AI summary cached for the PDF report
  /* ---- additive plugin state ---- */
  techLog: new TechLog(400) // structured technical events for Dev Mode
};

let runner = null; // QARunner (web) or MobileRunner (native) — one at a time
let netChaos = null; // NetworkChaos proxy instance while a chaos run is active
const sseClients = new Set();

function snapshot() {
  return {
    status: state.status,
    target: state.target,
    mode: state.mode,
    viewportMode: state.viewportMode,
    targetType: state.targetType,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    stats: state.stats,
    issues: state.issues,
    logCount: state.logs.length,
    lastFrame: state.lastFrame,
    activity: state.activity,
    found: state.found.slice(0, 30)
  };
}

function broadcast(event, data) {
  const payload = `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;
  for (const res of sseClients) {
    try {
      res.write(payload);
    } catch {
      sseClients.delete(res);
    }
  }
}

function pushLog(level, msg) {
  const entry = { id: crypto.randomUUID(), ts: Date.now(), level, msg };
  state.logs.push(entry);
  if (state.logs.length > 500) state.logs.splice(0, state.logs.length - 500);
  broadcast('log', entry);
}

function pushIssue(issue) {
  state.issues.unshift(issue);
  if (state.issues.length > 100) state.issues.length = 100;
  broadcast('issue', issue);
}

function pushStats(stats) {
  state.stats = stats;
  broadcast('stats', stats);
}

function pushFrame(frame) {
  state.lastFrame = frame;
  broadcast('frame', frame);
}

function pushFound(item) {
  state.found.unshift(item);
  if (state.found.length > 40) state.found.length = 40;
  broadcast('found', item);
}

function pushActivity(a) {
  state.activity = a;
  broadcast('activity', a);
}

/* ------------------------------------------------------------------ */
/*  SSE                                                                */
/* ------------------------------------------------------------------ */

app.get('/api/events', (req, res) => {
  res.set({
    'Content-Type': 'text/event-stream',
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'X-Accel-Buffering': 'no'
  });
  res.flushHeaders();

  res.write(`event: state\ndata: ${JSON.stringify(snapshot())}\n\n`);
  for (const l of state.logs.slice(-200)) {
    res.write(`event: log\ndata: ${JSON.stringify(l)}\n\n`);
  }
  // live monitor replay for reconnecting clients (chronological order)
  if (state.lastFrame) {
    res.write(`event: frame\ndata: ${JSON.stringify(state.lastFrame)}\n\n`);
  }
  if (state.activity) {
    res.write(`event: activity\ndata: ${JSON.stringify(state.activity)}\n\n`);
  }
  for (const f of [...state.found].reverse()) {
    res.write(`event: found\ndata: ${JSON.stringify(f)}\n\n`);
  }

  sseClients.add(res);
  const ping = setInterval(() => {
    try {
      res.write(': ping\n\n');
    } catch {
      /* noop */
    }
  }, 20000);

  req.on('close', () => {
    clearInterval(ping);
    sseClients.delete(res);
  });
});

/* ------------------------------------------------------------------ */
/*  API                                                                */
/* ------------------------------------------------------------------ */

app.get('/api/state', (req, res) => res.json(snapshot()));

app.post('/api/start', async (req, res) => {
  if (state.status === 'running' || state.status === 'stopping') {
    return res.status(409).json({ error: 'A test is already running. Press Stop first.' });
  }
  const {
    url,
    mode = 'smoke',
    viewportMode = 'both',
    credentials,
    headed = false,
    /* ---- additive options (absent = plain web test, legacy behavior) ---- */
    targetType = 'web', // 'web' | 'native'
    chaosExtras = null, // { canaryCycle: bool, faults: 'off'|'503'|'504'|'reset'|'stall'|'corrupt-json', verifyUrl: string, offline: bool }
    native = null, // { appPath?, appId?, platform?, deviceUdid? }
    browserProxy = null // optional global proxy for the test browser (http(s)://host:port or socks5://host:port)
  } = req.body || {};
  const isNative = targetType === 'native';

  /* target resolution — native apps identify by package/file, not URL */
  let target = null;
  if (isNative) {
    const n = native || {};
    if (!n.appPath && !n.appId) {
      return res
        .status(400)
        .json({ error: 'For a native app test, upload an .apk/.ipa file or enter the app package id (com.example.app) first.' });
    }
    if (n.appPath) {
      /* only files inside uploads/ may be used, and only valid app binaries */
      const resolved = path.resolve(UPLOAD_DIR, path.basename(String(n.appPath)));
      if (!resolved.startsWith(UPLOAD_DIR) || !fs.existsSync(resolved)) {
        return res.status(400).json({ error: 'The selected app file no longer exists — upload it again.' });
      }
      if (!/\.(apk|ipa)$/i.test(resolved)) {
        return res.status(400).json({ error: 'Only .apk (Android) and .ipa (iOS) app files are supported.' });
      }
      n.appPath = resolved;
    }
    if (n.appId && !/^[A-Za-z0-9._-]{2,120}$/.test(String(n.appId))) {
      return res.status(400).json({ error: 'App package id must look like com.example.app (letters, digits, dots, dashes).' });
    }
    if (!n.platform) n.platform = n.appPath && /\.ipa$/i.test(n.appPath) ? 'ios' : 'android';
    target = n.appId ? `app://${n.appId}` : `app://${path.basename(n.appPath)}`;
  } else {
    target = normalizeUrl(url);
    if (!target) {
      return res.status(400).json({ error: 'Invalid URL. Example: your-app.com or https://app.com' });
    }
  }
  if (mode !== 'smoke' && mode !== 'chaos') {
    return res.status(400).json({ error: 'Mode must be "smoke" or "chaos".' });
  }
  if (!isNative && !['both', 'desktop', 'mobile'].includes(viewportMode)) {
    return res.status(400).json({ error: 'viewportMode must be "both", "desktop", or "mobile".' });
  }

  /* optional global browser proxy — validated early so a typo fails loudly
     instead of silently running without the proxy */
  let browserProxyOpt = null;
  if (browserProxy !== null && browserProxy !== undefined && String(browserProxy).trim()) {
    try {
      const u = new URL(String(browserProxy).trim());
      if (!/^https?:$/.test(u.protocol) && u.protocol !== 'socks5:') throw new Error('bad protocol');
      if (!u.hostname) throw new Error('missing host');
      browserProxyOpt = u.toString().replace(/\/$/, '');
    } catch {
      return res
        .status(400)
        .json({ error: 'Invalid proxy URL. Example: http://127.0.0.1:8080 or socks5://127.0.0.1:1080' });
    }
  }

  /* chaos extras are additive: defaults keep the legacy chaos flow intact */
  const extras = {
    canaryCycle: Boolean(chaosExtras && chaosExtras.canaryCycle),
    faults:
      chaosExtras && ['503', '504', 'reset', 'stall', 'corrupt-json'].includes(chaosExtras.faults)
        ? chaosExtras.faults
        : 'off',
    /* optional read-back URL for the canary save-cycle: relative paths are
       resolved against the page URL inside the canary module */
    verifyUrl: String((chaosExtras && chaosExtras.verifyUrl) || '').trim().slice(0, 300),
    offline: Boolean(chaosExtras && chaosExtras.offline)
  };
  const wantsProxy = mode === 'chaos' && (extras.faults !== 'off' || isNative);

  // reset run state
  state.status = 'running';
  state.target = target;
  state.mode = mode;
  state.viewportMode = isNative ? 'native' : viewportMode;
  state.targetType = isNative ? 'native' : 'web';
  state.startedAt = Date.now();
  state.finishedAt = null;
  state.stats = { pages: 0, pass: 0, warn: 0, error: 0, clicks: 0 };
  state.issues = [];
  state.logs = [];
  state.lastFrame = null;
  state.activity = null;
  state.found = [];
  state.lastExplanation = null;
  state.techLog.clear();

  pushLog(
    'info',
    `═══ Test started: ${target} | mode ${mode} | ${isNative ? 'native app (' + ((native && native.platform) || 'android') + ')' : 'viewport ' + viewportMode}${headed && !isNative ? ' | headed' : ''} ═══`
  );
  state.techLog.info('scenario', `Run started: ${mode} / ${isNative ? 'native' : 'web'} / faults=${extras.faults} / canaryCycle=${extras.canaryCycle} / verify=${extras.verifyUrl || '-'} / offline=${extras.offline} / globalProxy=${browserProxyOpt || '-'}`);

  if (!isNative) {
    const sameOrigin =
      (() => {
        try {
          const t = new URL(target);
          const self = `http://localhost:${PORT}`;
          return t.host === `localhost:${PORT}` || t.host === `127.0.0.1:${PORT}`;
        } catch {
          return false;
        }
      })();
    if (sameOrigin) {
      pushLog('warn', 'The target URL points at AsaveGuard itself — you are probably on the wrong port. The app under test must not be the bot itself.');
    }
  }

  /* network-chaos proxy (Mockttp) — started only when fault injection is
     armed (web) or mobile capture is wanted; otherwise never launched */
  let proxyUrl = null;
  if (wantsProxy) {
    netChaos = new NetworkChaos(state.techLog, (m) => pushLog('info', m));
    try {
      proxyUrl = await netChaos.start();
    } catch (e) {
      pushLog('warn', `Network-chaos proxy unavailable (${e && e.message ? e.message : e}) — continuing without fault injection.`);
      netChaos = null;
      proxyUrl = null;
    }
  }

  const handlers = {
    onLog: pushLog,
    onIssue: pushIssue,
    onStats: pushStats,
    onDone,
    onFrame: pushFrame,
    onFound: pushFound,
    onActivity: pushActivity
  };
  const creds =
    credentials && credentials.username && credentials.password
      ? { username: String(credentials.username), password: String(credentials.password) }
      : null;

  if (isNative) {
    runner = new MobileRunner(handlers, SHOTS_DIR, state.techLog);
  } else {
    runner = new QARunner(handlers, SHOTS_DIR);
  }

  const runOpts = isNative
    ? {
        appPath: (native && native.appPath) || null,
        appId: (native && native.appId) || null,
        platform: (native && native.platform) || 'android',
        deviceUdid: (native && native.deviceUdid) || null,
        mode,
        credentials: creds,
        chaosExtras: { ...extras },
        netChaos
      }
    : {
        target,
        mode,
        viewportMode,
        credentials: creds,
        headed: Boolean(headed),
        proxyUrl,
        browserProxy: browserProxyOpt,
        saveCycle: {
          enabled: mode === 'chaos' && extras.canaryCycle,
          faults: extras.faults,
          verifyUrl: extras.verifyUrl || null,
          techLog: state.techLog,
          netChaos
        }
      };

  const runPromise = runner.run(runOpts);
  /* always tear the proxy down after the run (done / error / abort) */
  runPromise
    .catch((e) => {
      pushLog('error', `Unexpected runner error: ${e && e.message ? e.message : e}`);
      state.status = 'error';
      state.finishedAt = Date.now();
      broadcast('status', { status: state.status, finishedAt: state.finishedAt, summary: null });
    })
    .finally(() => {
      if (netChaos) {
        netChaos.stop().catch(() => {});
        netChaos = null;
      }
    });

  broadcast('status', { status: 'running', target, mode, viewportMode: state.viewportMode, startedAt: state.startedAt, targetType: state.targetType });
  res.json({ ok: true, target, targetType: state.targetType });
});

function onDone(summary) {
  state.finishedAt = Date.now();
  state.status = summary.aborted ? 'idle' : summary.error > 0 ? 'done' : 'done';
  broadcast('stats', state.stats);
  broadcast('status', { status: state.status, finishedAt: state.finishedAt, summary });
}

app.post('/api/stop', (req, res) => {
  if (state.status !== 'running') return res.status(409).json({ error: 'No test is running.' });
  state.status = 'stopping';
  broadcast('status', { status: 'stopping' });
  if (runner) runner.abort();
  res.json({ ok: true });
});

/* ------------------------------------------------------------------ */
/*  Module 1 API: Native mobile (.apk / .ipa) — upload & devices       */
/* ------------------------------------------------------------------ */

const appInfo = () => {
  try {
    const files = fs
      .readdirSync(UPLOAD_DIR)
      .filter((f) => /\.(apk|ipa)$/i.test(f))
      .map((f) => {
        const st = fs.statSync(path.join(UPLOAD_DIR, f));
        return { file: f, platform: /\.ipa$/i.test(f) ? 'ios' : 'android', sizeBytes: st.size, uploadedAt: st.mtimeMs };
      })
      .sort((a, b) => b.uploadedAt - a.uploadedAt);
    return files[0] || null;
  } catch {
    return null;
  }
};

app.get('/api/mobile/app', (req, res) => res.json({ app: appInfo() }));

app.post(
  '/api/mobile/app',
  express.raw({ type: () => true, limit: '800mb' }),
  (req, res) => {
    if (state.status === 'running' || state.status === 'stopping') {
      return res.status(409).json({ error: 'A test is running — stop it before uploading another app.' });
    }
    const name = String(req.query.filename || req.headers['x-filename'] || '').trim();
    if (!/\.(apk|ipa)$/i.test(name)) {
      return res.status(400).json({ error: 'Only .apk (Android) or .ipa (iOS) files are supported.' });
    }
    if (!req.body || !req.body.length) {
      return res.status(400).json({ error: 'Empty upload — select an app file first.' });
    }
    if (req.body.length > 700 * 1024 * 1024) {
      return res.status(413).json({ error: 'App file too large (limit 700 MB).' });
    }
    const safe = path.basename(name).replace(/[^\w.\-() ]+/g, '_');
    const dest = path.join(UPLOAD_DIR, safe);
    try {
      fs.writeFileSync(dest, req.body);
    } catch (e) {
      return res.status(500).json({ error: `Could not save the app file: ${e && e.message ? e.message : e}` });
    }
    pushLog('ok', `App binary uploaded: ${safe} (${(req.body.length / 1024 / 1024).toFixed(1)} MB)`);
    res.json({ ok: true, app: appInfo() });
  }
);

app.delete('/api/mobile/app', (req, res) => {
  const info = appInfo();
  if (!info) return res.status(404).json({ error: 'No app file uploaded.' });
  try {
    fs.unlinkSync(path.join(UPLOAD_DIR, info.file));
  } catch {}
  pushLog('info', `App binary removed: ${info.file}`);
  res.json({ ok: true });
});

app.get('/api/mobile/devices', async (req, res) => {
  try {
    res.json(await listDevices());
  } catch (e) {
    res.status(500).json({ error: e && e.message ? e.message : 'Device discovery failed' });
  }
});

/* ------------------------------------------------------------------ */
/*  Module 4 API: Dev Mode — technical report for developers           */
/* ------------------------------------------------------------------ */

app.get('/api/dev-report', (req, res) => {
  const issues = state.issues || [];
  const tl = state.techLog ? state.techLog.all() : [];

  /* failing / slow endpoints distilled from the issue list */
  const endpoints = [];
  for (const i of issues) {
    if (['network-5xx', 'network-4xx', 'network-fail', 'slow', 'save-failure'].includes(i.type)) {
      endpoints.push({
        severity: i.severity,
        type: i.type,
        title: i.title,
        url: i.url,
        detail: i.detail,
        ts: i.ts
      });
    }
  }

  /* console errors (web) with their last lines */
  const consoleLines = [];
  for (const i of issues) {
    if (i.type === 'console' || i.type === 'pageerror') {
      consoleLines.push({ severity: i.severity, title: i.title, tail: i.consoleTail || [], url: i.url });
    }
  }

  /* device logs captured by the mobile engine */
  const deviceLogs = tl.filter((e) => ['logcat', 'syslog', 'mobile'].includes(e.kind));

  /* canary + network-chaos trace */
  const canaryTrace = tl.filter((e) => e.kind === 'canary');
  const chaosTrace = tl.filter((e) => e.kind === 'network-chaos');

  /* concise repro steps per issue */
  const reproSteps = issues.slice(0, 10).map((i, idx) => {
    const isNative = state.targetType === 'native';
    const open = isNative ? `Open the app (${state.target})` : `Open ${i.url || state.target}`;
    const acts = {
      'pageerror': 'Reproduce the JS crash by interacting with the page elements around this route.',
      'console': 'Watch the browser console while repeating the same navigation/click sequence.',
      'network-5xx': 'Trigger the same request again (reload/submit) — the backend returns a server error.',
      'network-4xx': 'Repeat the request; the endpoint answers 4xx (missing/blocked resource).',
      'network-fail': 'Repeat the action — the request dies at network level (DNS/socket/TLS).',
      'slow': 'Repeat the action and time the response (>3s).',
      'overflow': 'Open the page at the reported viewport width and scroll horizontally.',
      'no-validation': 'Submit the form completely empty — it goes through without any message.',
      'silent-data-loss': 'Fill the form with new values → submit → fully reload/restart the app → open the list/history: the data is gone.',
      'save-failure': 'Trigger a save while the backend is failing (or offline) — no friendly error is shown.',
      'ui-hang': 'Press Save/Submit — the loading state stays for 10s+ with no result or error.',
      'app-crash': 'Reproduce the tap/flow from the log — the app process dies (see device log).',
      'app-hang': 'Trigger the same flow — the app freezes (ANR).',
      'device-log-error': 'Repeat the flow while watching logcat/syslog for the tagged error.',
      'environment': 'Fix the test environment first (Appium server / device / dependency) — not an app bug.',
      'unreachable': 'Make sure the target is reachable, then rerun the test.'
    };
    return { n: idx + 1, issue: i.title, severity: i.severity, steps: [open, acts[i.type] || 'Repeat the recorded interaction and observe the failure.'] };
  });

  res.json({
    target: state.target,
    mode: state.mode,
    targetType: state.targetType,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    stats: state.stats,
    counts: { issues: issues.length, endpoints: endpoints.length, console: consoleLines.length, deviceLogs: deviceLogs.length },
    endpoints,
    consoleLines,
    deviceLogs,
    canaryTrace,
    chaosTrace,
    reproSteps,
    generatedAt: Date.now()
  });
});

/* ------------------------------------------------------------------ */
/*  Plugin registry status                                             */
/* ------------------------------------------------------------------ */

app.get('/api/modules', (req, res) => res.json({ modules: moduleStatuses() }));

/* ------------------------------------------------------------------ */
/*  AI Human-Readable Summary ("AI Summary — Plain Language")          */
/* ------------------------------------------------------------------ */

app.post('/api/explain-report', async (req, res) => {
  const b = req.body || {};
  const language = b.language === 'id' ? 'id' : 'en'; // English (default) or Bahasa Indonesia
  /* optional per-request AI credentials (Settings popover) — additive: when
     absent the env-var behavior is byte-for-byte unchanged */
  const aiCfg = {
    apiKey: typeof b.apiKey === 'string' ? b.apiKey.trim().slice(0, 200) || null : null,
    baseUrl: typeof b.baseUrl === 'string' ? b.baseUrl.trim().slice(0, 200) || null : null
  };

  const num = (v) => (Number.isFinite(Number(v)) ? Math.max(0, Math.floor(Number(v))) : 0);
  const report = {
    targetUrl: String(b.targetUrl || state.target || '').slice(0, 300),
    mode: b.mode === 'chaos' ? 'chaos' : 'smoke',
    pagesChecked: num(b.pagesChecked),
    passedCount: num(b.passedCount),
    warningsCount: num(b.warningsCount),
    criticalCount: num(b.criticalCount),
    issues: Array.isArray(b.issues)
      ? b.issues.slice(0, 25).map((i) => ({
          type: String((i && i.type) || 'console').slice(0, 40),
          severity: i && i.severity === 'critical' ? 'critical' : 'warning',
          title: String((i && i.title) || '').slice(0, 140),
          url: String((i && i.url) || '').slice(0, 200),
          viewport: String((i && i.viewport) || '').slice(0, 40)
        }))
      : []
  };

  if (!report.targetUrl && report.pagesChecked === 0 && report.issues.length === 0) {
    return res.status(400).json({ error: 'The test report is empty — run a test first.' });
  }

  try {
    const explanation = await explainReport(report, language, aiCfg);
    state.lastExplanation = {
      key: `${report.targetUrl}|${report.mode}|${language}`,
      explanation
    }; // cached for re-fetches and the PDF report (matched to its run + language)
    res.json(explanation);
  } catch (e) {
    console.error('[explain] unexpected error:', e && e.message ? e.message : e);
    res.status(500).json({ error: 'Failed to generate the AI summary — try again.' });
  }
});

/* ------------------------------------------------------------------ */
/*  PDF Test Report download                                           */
/* ------------------------------------------------------------------ */

app.get('/api/report.pdf', async (req, res) => {
  if (state.status === 'running' || state.status === 'stopping') {
    return res
      .status(409)
      .json({ error: 'A test is still running — wait for it to finish before downloading the PDF report.' });
  }
  const hasResults = Boolean(state.target) && ((state.stats && state.stats.pages > 0) || state.issues.length > 0);
  if (!hasResults) {
    return res.status(409).json({ error: 'No test results to export yet — run a test first.' });
  }

  /* Freeze the run snapshot SYNCHRONOUSLY (before any await) so a test
     started by another client mid-generation can never tear the report. */
  const snap = {
    target: state.target,
    mode: state.mode,
    viewportMode: state.viewportMode,
    startedAt: state.startedAt,
    finishedAt: state.finishedAt,
    stats: { ...(state.stats || {}) },
    issues: state.issues.map((i) => ({ ...i }))
  };
  const runKey = `${snap.target}|${snap.mode}|en`; // the PDF report is always English

  try {
    /* reuse the cached AI summary when it belongs to this run; if the
       client never fetched it, build one now (rule-based fallback is
       instant) with a safety timeout */
    let explanation =
      state.lastExplanation && state.lastExplanation.key === runKey ? state.lastExplanation.explanation : null;
    if (!explanation) {
      const report = {
        targetUrl: snap.target || '',
        mode: snap.mode || 'smoke',
        pagesChecked: snap.stats.pages || 0,
        passedCount: snap.stats.pass || 0,
        warningsCount: snap.stats.warn || 0,
        criticalCount: snap.stats.error || 0,
        issues: snap.issues.slice(0, 25).map((i) => ({
          type: i.type,
          severity: i.severity,
          title: i.title,
          url: i.url,
          viewport: i.viewport
        }))
      };
      explanation = await Promise.race([
        explainReport(report, 'en').catch(() => null),
        new Promise((resolve) => setTimeout(() => resolve(null), 20000))
      ]);
      if (explanation) state.lastExplanation = { key: runKey, explanation };
    }

    const { filePath, fileName } = await generateReportPdf({
      target: snap.target,
      mode: snap.mode,
      viewportMode: snap.viewportMode,
      startedAt: snap.startedAt,
      finishedAt: snap.finishedAt,
      stats: snap.stats,
      issues: snap.issues,
      explanation,
      engine: 'Playwright (headless Chromium)',
      shotsDir: SHOTS_DIR
    });

    res.download(filePath, fileName, (err) => {
      try {
        fs.unlinkSync(filePath); // clean the temp PDF after delivery
      } catch {
        /* noop */
      }
      if (err && !res.headersSent) {
        console.error('[report.pdf] download error:', err.message);
      }
    });
  } catch (e) {
    console.error('[report.pdf] generation failed:', e && e.message ? e.message : e);
    if (!res.headersSent) {
      res.status(500).json({ error: 'PDF report generation failed — try again in a moment.' });
    }
  }
});

/* ------------------------------------------------------------------ */
/*  Static: screenshots + built SPA                                    */
/* ------------------------------------------------------------------ */

app.use('/screenshots', express.static(SHOTS_DIR, { maxAge: 0 }));

if (fs.existsSync(DIST_DIR)) {
  app.use(express.static(DIST_DIR));
}

app.use((req, res, next) => {
  if (req.method !== 'GET' || req.path.startsWith('/api') || req.path.startsWith('/screenshots')) return next();
  const indexFile = path.join(DIST_DIR, 'index.html');
  if (fs.existsSync(indexFile)) return res.sendFile(indexFile);
  res
    .status(503)
    .send('<h3>UI is not built yet.</h3><p>Run <code>npm run build</code> first, then restart the server.</p>');
});

app.listen(PORT, '0.0.0.0', () => {
  console.log(`[AsaveGuard] server running at http://localhost:${PORT}`);
  console.log(`[AsaveGuard] PDF report endpoint: GET /api/report.pdf`);
  console.log(`[AsaveGuard] screenshots saved to ${SHOTS_DIR}`);
});
