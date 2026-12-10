import { chromium } from 'playwright';
import crypto from 'node:crypto';
import path from 'node:path';
import { runWebSaveCycle } from './modules/canary-tracker.js';
import { SecurityScanner } from './modules/security-scanner.js';

/* ------------------------------------------------------------------ */
/*  Constants                                                          */
/* ------------------------------------------------------------------ */

const DESTRUCTIVE_RE =
  /\b(hapus|delete|del\b|remove|trash|logout|log\s?out|keluar|sign\s?out|reset|hancurk|matikan|shutdown|drop\b|padam|uninstall|bersihkan\s?semua|kosongkan|empty\s?cart)\b/i;
const BAD_HREF_RE = /^(javascript:|mailto:|tel:|data:|blob:)/i;
/* ------------------------------------------------------------------ */
/*  False-positive filters: modern SPA/SaaS noise that is NOT a bug    */
/* ------------------------------------------------------------------ */
// Guest session probes: SPAs call /api/session, /api/auth/me, /api/user,
// /api/profile on boot and get 401 while nobody is logged in — that is the
// app asking "am I signed in?", not a bug.
const GUEST_SESSION_RE = /\/(api\/)?(session|auth\/me|user|profile)/i;
// Vite dev-server HMR chatter: the bot runs the built app / blocks the ws
// upgrade, so these console errors are dev-server noise, not app bugs.
const VITE_HMR_NOISE_RE =
  /\[vite\]\s*failed to connect to websocket|wss:\/\/(localhost|127\.0\.0\.1)|ERR_SSL_PROTOCOL_ERROR/i;
// Chromium's own log line for a failed local websocket handshake (Vite HMR channel)
const LOCAL_WS_CONSOLE_RE = /^WebSocket connection to ['"]?wss?:\/\/(localhost|127\.0\.0\.1)/i;
const LOCAL_WS_RE = /^wss?:\/\/(localhost|127\.0\.0\.1)/i;
const MAX_ACTIONS = Number(process.env.MAX_ACTIONS || 30);
const MOBILE_SWEEP_MAX = 15;
const RUN_TIMEOUT_MS = Number(process.env.RUN_TIMEOUT_MS || 600000);
const CHAOS_SYMBOL_PAYLOAD =
  '!@#$%^&*()_+{}|:"<>?~`±§×÷你好 мир <script>alert(1)</script> \'"; DROP TABLE users;--';

const TYPE_LABEL = {
  unreachable: 'Target unreachable',
  pageerror: 'JavaScript runtime crash',
  crash: 'Browser tab/process crash',
  console: 'Console error',
  'network-5xx': 'Server error (HTTP 5xx)',
  'network-4xx': 'Request failed (HTTP 4xx)',
  'network-fail': 'Network request failed',
  slow: 'Slow response (>3s)',
  overflow: 'Horizontal overflow (broken layout)',
  'no-validation': 'Missing form validation',
  /* ---- security scan findings ---- */
  'sec-db-error': 'Database error leaked',
  'sec-sqli': 'SQL Injection',
  'sec-xss': 'Cross-site scripting (XSS)',
  'sec-file-exposed': 'Sensitive file exposed',
  'sec-db-admin': 'DB admin panel exposed',
  'sec-debug': 'Debug endpoint exposed',
  'sec-listing': 'Directory listing',
  'sec-cors': 'CORS misconfiguration',
  'sec-graphql': 'GraphQL introspection',
  'sec-header': 'Missing security header',
  'sec-cookie': 'Insecure cookie flags',
  'sec-secret': 'Secret/credential exposed',
  'sec-transport': 'No TLS (plain HTTP)',
  'sec-autocomplete': 'Password autocomplete',
  'sec-info': 'Security info'
};

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

function normalizeUrl(raw) {
  if (!raw || typeof raw !== 'string') return null;
  let u = raw.trim();
  if (!u) return null;
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
    return parsed.href.replace(/#.*$/, '');
  } catch {
    return null;
  }
}

function pageKey(url) {
  try {
    const u = new URL(url);
    return u.origin + u.pathname.replace(/\/$/, '') + u.search;
  } catch {
    return url;
  }
}

function cssAttrEscape(s) {
  return s.replace(/\\/g, '\\\\').replace(/"/g, '\\"');
}

function shortErr(e) {
  const m = String(e && e.message ? e.message : e).split('\n')[0];
  return m.length > 140 ? m.slice(0, 140) + '…' : m;
}

function shortUrl(u) {
  try {
    const p = new URL(u);
    return p.host + (p.pathname === '/' ? '' : p.pathname.slice(0, 40));
  } catch {
    return u.slice(0, 60);
  }
}

function buildFixPrompt(issue) {
  const sev = issue.severity === 'critical' ? 'CRITICAL' : 'WARNING';
  const lines = [
    'I found a bug in my web app during automated QA testing (AsaveGuard). Please fix it.',
    '',
    '## Bug Details',
    `- Severity: ${sev}`,
    `- Type: ${TYPE_LABEL[issue.type] || issue.type}`,
    `- Page / Route: ${issue.url}`,
    `- Viewport at the time: ${issue.viewport}`,
    `- Title: ${issue.title}`
  ];
  if (issue.detail) lines.push(`- Details: ${issue.detail}`);
  if (issue.consoleTail && issue.consoleTail.length) {
    lines.push('- Console error tail:');
    issue.consoleTail.forEach((l) => lines.push(`  - ${l}`));
  }
  if (issue.screenshot) {
    lines.push(
      `- Visual proof: screenshot saved at asaveguard/screenshots/${issue.screenshot} (this is the page state when the bug happened)`
    );
  }
  lines.push(
    '',
    '## Context',
    `The bug was detected automatically by AsaveGuard in ${
      issue.mode === 'chaos'
        ? 'Chaos Stress Test mode (submitting forms with edge-case input: empty, -999, 5000-character text, hostile symbols)'
        : issue.mode === 'security'
        ? 'Security Scan mode (database security, sensitive-file exposure, SQL injection & vulnerability probing)'
        : 'Smoke Test mode (clicking every menu, sidebar item, and tab)'
    }.`,
    '',
    '## Fix Instructions',
    '1. Locate and fix the root cause of the bug above.',
    '2. Add proper input validation / error handling so it cannot happen again.',
    '3. Briefly explain the cause, then verify the page works normally after the fix.',
    '4. Make sure there is no horizontal overflow at mobile 390px or desktop 1440px.'
  );
  return lines.join('\n');
}

/* ------------------------------------------------------------------ */
/*  Per-page monitor (console / network / crash capture)               */
/* ------------------------------------------------------------------ */

class PageMonitor {
  constructor(runner, page, viewportLabel) {
    this.runner = runner;
    this.page = page;
    this.viewportLabel = viewportLabel;
    this.consoleErrors = []; // recent console error texts
    this.requestStart = new Map();
    this.failedNavUrls = new Set();

    page.on('pageerror', (err) => {
      const msg = String(err && err.message ? err.message : err).split('\n')[0];
      runner.log('error', `✗ JS crash at ${pageKey(page.url())}: ${msg}`);
      runner.addIssue(
        {
          severity: 'critical',
          type: 'pageerror',
          title: `JS runtime error: ${msg.slice(0, 90)}`,
          detail: `Uncaught exception on page ${page.url()}. Stack: ${String(
            err && err.stack ? err.stack.split('\n').slice(0, 3).join(' | ') : '-'
          ).slice(0, 300)}`,
          url: page.url(),
          viewport: viewportLabel,
          monitor: this
        },
        page
      );
    });

    page.on('crash', () => {
      runner.log('error', '✗ Browser tab CRASHED (renderer process died)');
      runner.addIssue(
        {
          severity: 'critical',
          type: 'crash',
          title: 'Browser tab crashed while opening the page',
          detail: `The Chromium renderer process died while opening ${page.url()}. The app is probably consuming a lot of memory or triggering a Chromium bug.`,
          url: page.url(),
          viewport: viewportLabel,
          monitor: this
        },
        page
      );
    });

    page.on('console', (msg) => {
      if (msg.type() !== 'error') return;
      const text = msg.text().slice(0, 220);
      // skip "Failed to load resource" — HTTP >=400 responses are already captured
      // by the response listener as their own (cleaner) issue
      if (/^Failed to load resource/i.test(text)) return;
      // Vite dev-server HMR websocket noise — dev-only chatter, not an app bug
      if (VITE_HMR_NOISE_RE.test(text) || LOCAL_WS_CONSOLE_RE.test(text)) {
        runner.noteNoise(`hmr|${text.slice(0, 60)}`, `Dev/HMR noise ignored: ${text.slice(0, 100)}`);
        return;
      }
      this.consoleErrors.push(text);
      if (this.consoleErrors.length > 30) this.consoleErrors.shift();
      runner.log('warn', `console.error @ ${pageKey(page.url())}: ${text.slice(0, 120)}`);
      runner.addIssue(
        {
          severity: 'warning',
          type: 'console',
          title: `Console error: ${text.slice(0, 80)}`,
          detail: `The browser printed console.error at ${page.url()} — ${text}`,
          url: page.url(),
          viewport: viewportLabel,
          monitor: this
        },
        page
      );
    });

    page.on('request', (req) => {
      const url = req.url();
      if (url.startsWith('data:') || url.startsWith('blob:')) return;
      this.requestStart.set(url, Date.now());
    });

    page.on('response', (res) => {
      const url = res.url();
      const status = res.status();
      const start = this.requestStart.get(url);
      const dur = start ? Date.now() - start : null;
      this.requestStart.delete(url);
      // live discovery feed: count successful API/JSON responses the app receives
      if (status < 400 && status >= 200) {
        let ct = '';
        try {
          ct = res.headers()['content-type'] || '';
        } catch {}
        if (/\/api\/|application\/(json|[a-z.]+\+json)/i.test(`${url} ${ct}`)) this.runner.apiTotal += 1;
      }
      if (dur && dur > 3000 && status < 400) {
        runner.log('warn', `Slow response ${(dur / 1000).toFixed(1)}s: ${res.request().method()} ${url}`);
        runner.addIssue(
          {
            severity: 'warning',
            type: 'slow',
            title: `Slow response ${(dur / 1000).toFixed(1)}s: ${res.request().method()} ${shortUrl(url)}`,
            detail: `Endpoint ${url} took ${(dur / 1000).toFixed(2)} seconds to respond (>3s). This can make users wait a long time.`,
            url: page.url(),
            viewport: viewportLabel,
            monitor: this,
            dedupeExtra: url
          },
          page
        );
      }
      // Guest session probe: /api/session, /api/auth/me, /api/user, /api/profile
      // answering 401 while nobody is logged in yet is expected SPA boot behavior.
      if (status === 401 && GUEST_SESSION_RE.test(url) && !runner.isLoggedIn) {
        runner.noteNoise(
          `guest401|${pageKey(url)}`,
          `401 ignored (guest session check, not logged in yet): ${res.request().method()} ${shortUrl(url)}`
        );
        return;
      }
      if (status >= 400) {
        const critical = status >= 500;
        const label = `${res.request().method()} ${shortUrl(url)} → HTTP ${status}`;
        runner.log(critical ? 'error' : 'warn', `${critical ? '✗' : '⚠'} ${label}`);
        runner.addIssue(
          {
            severity: critical ? 'critical' : 'warning',
            type: critical ? 'network-5xx' : 'network-4xx',
            title: `HTTP ${status} on ${shortUrl(url)}`,
            detail: `${label} — loaded from page ${page.url()}.${
              critical
                ? ' A 5xx means there is an error in the backend.'
                : ' A 4xx means the endpoint/asset was not found or access was denied.'
            }`,
            url: page.url(),
            viewport: viewportLabel,
            monitor: this,
            dedupeExtra: `${status}|${url}`
          },
          page
        );
      }
    });

    page.on('requestfailed', (req) => {
      const url = req.url();
      if (this.failedNavUrls.has(pageKey(url))) return;
      const errText = req.failure() && req.failure().errorText ? req.failure().errorText : '';
      if (errText.includes('ERR_ABORTED')) return;
      // Local websocket (Vite HMR channel) failing to connect is dev-server noise
      if (LOCAL_WS_RE.test(url)) {
        runner.noteNoise(`ws|${pageKey(url)}`, `Dev/HMR websocket failure ignored: ${shortUrl(url)} (${errText})`);
        return;
      }
      runner.log('warn', `Request failed: ${req.method()} ${shortUrl(url)} (${errText})`);
      runner.addIssue(
        {
          severity: 'warning',
          type: 'network-fail',
          title: `Request failed: ${shortUrl(url)}`,
          detail: `${req.method()} ${url} failed outright (${errText}). The resource never received a response from the server.`,
          url: page.url(),
          viewport: viewportLabel,
          monitor: this,
          dedupeExtra: url
        },
        page
      );
    });
  }
}

/* ------------------------------------------------------------------ */
/*  Live page stats — structured "What I Found" discovery counters      */
/* ------------------------------------------------------------------ */

const PAGE_STATS_EVAL = () => {
  const vis = (el) => {
    const r = el.getBoundingClientRect();
    if (r.width < 2 || r.height < 2) return false;
    const st = getComputedStyle(el);
    return st.visibility !== 'hidden' && st.display !== 'none' && Number(st.opacity) !== 0;
  };
  const count = (sel) => {
    let n = 0;
    for (const el of document.querySelectorAll(sel)) if (vis(el)) n++;
    return n;
  };
  return {
    menuLinks: count(
      'nav a[href], aside a[href], header a[href], [class*="sidebar" i] a[href], [class*="menu" i] a[href]'
    ),
    links: count('a[href]'),
    buttons: count('button, [role="button"], [role="tab"]'),
    forms: count('form'),
    formInputs: count('input:not([type=hidden]), textarea, select'),
    tableRows: count('table tbody tr, table tr, [role="row"]'),
    /* signatures of the visible forms (method|path|fields) — lets the security
       scanner skip pages whose forms were all probed already, without a
       browser visit (same resolved path + fields = same endpoint) */
    formSigs: [...document.querySelectorAll('form')]
      .filter(vis)
      .slice(0, 6)
      .map((f) => {
        const action = f.getAttribute('action') || '';
        const method = (f.getAttribute('method') || 'get').toLowerCase();
        let path = action;
        try {
          path = new URL(action || location.pathname, location.href).pathname;
        } catch {}
        const fields = [...f.querySelectorAll('input,textarea,select')]
          .map((i) => (i.name || i.type || '').toLowerCase())
          .sort()
          .join(',');
        return `${method}|${path}|${fields}`;
      })
  };
};

/* ------------------------------------------------------------------ */
/*  Workspace / company picker detection (runs inside the page)        */
/* ------------------------------------------------------------------ */

/* Marks the first ACTIVE workspace/company card with data-qa-ws="1" so the
   Node side can click it. SaaS/ERP apps commonly show this screen right
   after login: cards like "PT Maju Jaya — Active — [Select]". */
const WORKSPACE_EVAL = () => {
  const HINT_RE =
    /\b(pilih|buka|aktif|gunakan|masuk\s?ke|pindah\s?ke|select|choose|open|launch|switch|enter)\b/i;
  const COMPANY_RE =
    /\b(pt|cv|ud)\.?\b|\b(ltd|llc|inc|corp|gmbh|bhd|plc)\b\.?|perusahaan|company|workspace|tenant|cabang|branch|outlet|unit\s?bisnis|bisnis\s?unit|organisasi|organization|gerai|store/i;
  const INACTIVE_RE =
    /non\s?akti[fk]|inactive|tidak\s?aktif|suspend|tutup|closed|mainten|arsip|archive|kadaluw?arsa|expired|kedaluw?arsa|draft|lapsed|mati/i;
  const DESTRUCTIVE_W = /\b(logout|log\s?out|keluar|sign\s?out|hapus|delete|reset)\b/i;

  const els = document.querySelectorAll(
    'a, button, [role="button"], [role="option"], [role="menuitem"], [role="row"], [role="card"], div[onclick], li[onclick], [class*="workspace" i], [class*="company" i], [class*="tenant" i], [data-testid*="workspace" i], [data-testid*="company" i]'
  );

  // classification context = the workspace card the element belongs to
  // (ancestors only, max 4 hops, so a "Select" button inherits its card text)
  const cardOf = (el) => {
    let n = el.parentElement;
    for (let hops = 0; n && n.nodeType === 1 && hops < 4; hops++, n = n.parentElement) {
      if (
        n.matches(
          '[class*="workspace" i], [class*="company" i], [class*="tenant" i], [data-testid*="workspace" i], [data-testid*="company" i], [role="row"], [role="card"], div[onclick], li[onclick]'
        )
      )
        return n;
    }
    return el;
  };

  const matches = [];
  for (const el of els) {
    const r = el.getBoundingClientRect();
    if (r.width < 40 || r.height < 24) continue;
    const st = getComputedStyle(el);
    if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
    if (el.closest('nav, header, footer')) continue;
    if (el.closest('[aria-hidden="true"]')) continue;
    const form = el.closest('form');
    if (form && form.querySelector('input[type=password]')) continue; // still on the login form
    if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
    const card = cardOf(el);
    const text = ((card && card.innerText) || el.innerText || '')
      .trim()
      .replace(/\s+/g, ' ')
      .slice(0, 160);
    if (!text) continue;
    if (DESTRUCTIVE_W.test(text)) continue;
    const hint = HINT_RE.test(text);
    const company = COMPANY_RE.test(text);
    if (!hint && !company) continue;
    matches.push({ el, text, hint, company, inactive: INACTIVE_RE.test(text) });
  }

  // a clickable "Select" button inside a workspace card beats the card shell — keep innermost
  const kept = matches.filter((m) => !matches.some((o) => o !== m && m.el.contains(o.el)));

  // guard against false positives on regular pages: a real picker has ≥2 cards,
  // or exactly 1 card that clearly reads like "PT X — Select"
  const strongSingle = kept.length === 1 && kept[0].hint && kept[0].company;
  if (kept.length < 2 && !strongSingle) return { picked: false, candidates: kept.length };

  const pick = kept.find((m) => !m.inactive);
  if (!pick) return { picked: false, candidates: kept.length, allInactive: true };

  pick.el.setAttribute('data-qa-ws', '1');
  return { picked: true, text: pick.text.slice(0, 80), candidates: kept.length };
};

/* ------------------------------------------------------------------ */
/*  The runner                                                         */
/* ------------------------------------------------------------------ */

export class QARunner {
  /**
   * @param {object} h handlers: { onLog, onIssue, onStats, onDone }
   * @param {string} shotsDir absolute path to screenshots folder
   */
  constructor(h, shotsDir) {
    this.h = h;
    this.shotsDir = shotsDir;
    this.aborted = false;
    this.browser = null;
    this.stats = { pages: 0, pass: 0, warn: 0, error: 0, clicks: 0 };
    this.pagesSeen = new Set();
    this.issuePages = new Set();
    this.issueKeys = new Set();
    this.issueSeq = 0;
    this.startedAt = 0;
    this.mode = 'smoke';
    this.viewportMode = 'both';
    this._externalSkipped = 0;
    this._monitors = new Map(); // page -> PageMonitor (avoid double-attaching listeners)
    this.loggedIn = false; // flips true after a successful auto-login → gates the 401 guest-probe filter
    this._noiseNoted = new Set(); // dedupe "ignored noise" info logs
    this._marqueeLogged = new Set(); // dedupe marquee-skip logs per page
    /* --- live visual monitor & real-time data inspector state --- */
    this.apiTotal = 0; // cumulative JSON/API responses received (discovery feed)
    this._foundSeq = 0;
    this._livePage = null; // page currently shown in the Live Browser View
    this._liveViewport = 'Desktop 1440px';
    this._frameTimer = null; // ~800ms live JPEG cadence
    this._ringTimer = null; // red cursor-ring cleanup
    this._lastFrameAt = 0;
    this._lastFrameHash = null;
    this._capturing = false;
    this._progress = 0; // 0..100 estimate for the "Scanning…" banner
    this.pageFormCounts = new Map(); // pageKey -> visible <form> count seen while crawling
    this.pageFormSigs = new Map(); // pageKey -> form signatures seen while crawling
  }

  /** Visible-form count recorded for a URL during the crawl (null = unknown). */
  formCountFor(url) {
    try {
      const c = this.pageFormCounts.get(pageKey(url));
      return typeof c === 'number' ? c : null;
    } catch {
      return null;
    }
  }

  /** Form signatures recorded for a URL during the crawl (null = unknown). */
  formSigsFor(url) {
    try {
      const s = this.pageFormSigs.get(pageKey(url));
      return Array.isArray(s) ? s : null;
    } catch {
      return null;
    }
  }

  /** Attach one monitor per page, no matter how many times we call it. */
  monitorPage(page, label) {
    if (this._monitors.has(page)) return this._monitors.get(page);
    const m = new PageMonitor(this, page, label);
    this._monitors.set(page, m);
    return m;
  }

  /* ---------------- plumbing ---------------- */

  log(level, msg) {
    this.h.onLog(level, msg);
  }

  /** Log an "ignored noise" info line once per unique key. */
  noteNoise(key, msg) {
    if (this._noiseNoted.has(key)) return;
    this._noiseNoted.add(key);
    this.log('info', `↷ ${msg}`);
  }

  /* ---------------- live monitor plumbing ---------------- */

  /** Emit a structured step for the "Scanning…" banner + progress bar. */
  emitActivity(step, label, url) {
    if (!this.h.onActivity) return;
    let liveUrl = url || '';
    if (!liveUrl && this._livePage && !this._livePage.isClosed()) {
      try {
        liveUrl = this._livePage.url();
      } catch {}
    }
    this.h.onActivity({ step, label, url: liveUrl, progress: Math.round(this._progress), ts: Date.now() });
  }

  setProgress(p) {
    this._progress = Math.min(100, Math.max(this._progress, p));
  }

  /**
   * Capture a lightweight live JPEG of what the bot sees right now and stream
   * it to the UI. Called by an ~800ms interval and forced after every click /
   * page load. Identical consecutive frames are skipped to save bandwidth.
   */
  async captureFrame(page, force = false) {
    const p = page || this._livePage;
    if (!p || this.aborted || p.isClosed()) return;
    const now = Date.now();
    if (!force && now - this._lastFrameAt < 780) return;
    if (this._capturing) return;
    this._capturing = true;
    try {
      const buf = await p.screenshot({
        type: 'jpeg',
        quality: 65,
        timeout: 5000,
        animations: 'disabled' // freeze marquee/ticker motion for a crisp still
      });
      this._lastFrameAt = Date.now();
      const hash = crypto.createHash('md5').update(buf).digest('hex');
      if (hash === this._lastFrameHash && !force) return;
      this._lastFrameHash = hash;
      if (this.h.onFrame) {
        this.h.onFrame({
          jpeg: buf.toString('base64'),
          url: p.url(),
          viewport: this._liveViewport,
          ts: this._lastFrameAt
        });
      }
    } catch {
      /* navigation races / closed tab — next tick retries */
    } finally {
      this._capturing = false;
    }
  }

  /** Draw a visible red cursor ring at (x, y) inside the target page. */
  async showCursorRing(page, x, y) {
    if (!page || page.isClosed()) return;
    const vp = page.viewportSize() || { width: 1440, height: 900 };
    const cx = Math.min(Math.max(Math.round(x), 16), vp.width - 16);
    const cy = Math.min(Math.max(Math.round(y), 16), vp.height - 16);
    await page
      .evaluate(({ x, y }) => {
        document.querySelectorAll('[data-qa-cursor]').forEach((n) => n.remove());
        const ring = document.createElement('div');
        ring.setAttribute('data-qa-cursor', '1');
        ring.style.cssText =
          `position:fixed;left:${x}px;top:${y}px;width:38px;height:38px;margin:-19px 0 0 -19px;` +
          'border-radius:9999px;border:3px solid rgba(239,68,68,.95);background:rgba(239,68,68,.14);' +
          'box-shadow:0 0 0 4px rgba(239,68,68,.22),0 0 18px rgba(239,68,68,.55);' +
          'z-index:2147483647;pointer-events:none;';
        document.documentElement.appendChild(ring);
      }, { x: cx, y: cy })
      .catch(() => {});
    clearTimeout(this._ringTimer);
    this._ringTimer = setTimeout(() => {
      page
        .evaluate(() => document.querySelectorAll('[data-qa-cursor]').forEach((n) => n.remove()))
        .catch(() => {});
    }, 1200);
  }

  /** Viewport-relative center point of a locator (for the cursor ring). */
  async clickPoint(loc) {
    try {
      const bb = await loc.boundingBox({ timeout: 1500 });
      if (!bb) return null;
      return { x: bb.x + bb.width / 2, y: bb.y + bb.height / 2 };
    } catch {
      return null;
    }
  }

  /** After any successful click: draw the ring where we clicked + push an instant frame. */
  async _afterClick(loc, pre) {
    const page = this._livePage;
    if (!page || page.isClosed()) return;
    let pt = null;
    try {
      pt = await this.clickPoint(loc); // post-click position (element already scrolled into view)
    } catch {}
    if (!pt) pt = pre;
    if (pt) await this.showCursorRing(page, pt.x, pt.y);
    await this.captureFrame(page, true);
  }

  /** Emit a structured "What I Found" discovery event for the Live Data Feed. */
  async emitFound(page, viewportLabel) {
    const p = page || this._livePage;
    if (!p || this.aborted || p.isClosed() || !this.h.onFound) return;
    const s = await p.evaluate(PAGE_STATS_EVAL).catch(() => null);
    if (!s) return;
    /* remember the rendered form count (desktop pages only — the security
       form probe later skips pages the crawl already confirmed form-less;
       SPA-rendered forms are safe because the count comes from the live DOM) */
    if (viewportLabel !== 'Mobile 390px' && typeof s.forms === 'number') {
      this.pageFormCounts.set(pageKey(p.url()), s.forms);
      if (Array.isArray(s.formSigs)) this.pageFormSigs.set(pageKey(p.url()), s.formSigs);
    }
    this._foundSeq += 1;
    this.h.onFound({
      id: this._foundSeq,
      ts: Date.now(),
      url: p.url(),
      viewport: viewportLabel || this._liveViewport,
      ...s,
      apiResponses: this.apiTotal
    });
  }

  abort() {
    if (this.aborted) return;
    this.aborted = true;
    this.log('warn', 'Stop requested — shutting down the browser…');
    if (this.browser) {
      this.browser.close().catch(() => {});
    }
  }

  async settle(page, ms = 400) {
    /* tuned wait budgets: 'load' rarely exceeds 5s, and networkidle that has
       not fired within 1.2s usually means a persistent connection (SPA poll,
       SSE) — waiting the full 3.5s only slowed every page visit down without
       adding any coverage */
    await page.waitForLoadState('load', { timeout: 5000 }).catch(() => {});
    await page.waitForLoadState('networkidle', { timeout: 1200 }).catch(() => {});
    await page.waitForTimeout(ms);
  }

  async snap(page, issueId) {
    try {
      if (!page || this.aborted || page.isClosed()) return null;
      const name = `issue-${String(issueId).padStart(3, '0')}-${Date.now()}.png`;
      await page.screenshot({ path: path.join(this.shotsDir, name), timeout: 6000 });
      return name;
    } catch {
      return null;
    }
  }

  trackPage(rawUrl) {
    const key = pageKey(rawUrl);
    if (!key || key === 'about:blank') return;
    if (this.pagesSeen.has(key)) return;
    this.pagesSeen.add(key);
    this.stats.pages = this.pagesSeen.size;
    this.recomputePass();
    this.log('ok', `✓ Page checked (#${this.stats.pages}): ${key}`);
    this.h.onStats({ ...this.stats });
  }

  recomputePass() {
    let pass = 0;
    for (const p of this.pagesSeen) if (!this.issuePages.has(p)) pass++;
    this.stats.pass = pass;
  }

  addIssue(seed, ctxPage) {
    const key = `${seed.type}|${pageKey(seed.url || '')}|${seed.dedupeExtra || ''}|${seed.title.slice(0, 70)}`;
    if (this.issueKeys.has(key)) return;
    this.issueKeys.add(key);

    this.issueSeq += 1;
    const id = this.issueSeq;

    const issue = {
      id,
      severity: seed.severity,
      type: seed.type,
      title: seed.title,
      detail: seed.detail || '',
      url: seed.url || '',
      viewport: seed.viewport || 'Desktop 1440px',
      mode: this.mode,
      ts: Date.now(),
      screenshot: null,
      consoleTail: seed.monitor ? seed.monitor.consoleErrors.slice(-4) : [],
      fixPrompt: ''
    };

    this.issuePages.add(pageKey(issue.url));
    if (seed.severity === 'critical') this.stats.error += 1;
    else this.stats.warn += 1;
    this.recomputePass();

    // attach screenshot asynchronously, then publish
    (async () => {
      issue.screenshot = await this.snap(ctxPage, id);
      issue.fixPrompt = buildFixPrompt(issue);
      this.h.onIssue(issue);
      this.log(
        seed.severity === 'critical' ? 'error' : 'warn',
        `${seed.severity === 'critical' ? '✗' : '⚠'} [${
          seed.severity === 'critical' ? 'CRITICAL' : 'WARNING'
        }] ${issue.title}${issue.screenshot ? ` — screenshot: ${issue.screenshot}` : ''}`
      );
      this.h.onStats({ ...this.stats });
    })();
  }

  /* ---------------- login ---------------- */

  // Locators for the username/email + password pair, freshly resolved on every
  // scan (the login form may appear only AFTER we click an entry button).
  async findLoginForm(page) {
    const userCandidates = [
      'input[type=email]:visible',
      'input[name*="user" i]:visible',
      'input[name*="email" i]:visible',
      'input[id*="user" i]:visible',
      'input[id*="email" i]:visible',
      'input[autocomplete*="username" i]:visible',
      'input[type=text]:visible'
    ];
    let userInput = null;
    for (const sel of userCandidates) {
      const loc = page.locator(sel).first();
      if (await loc.count().catch(() => 0)) {
        userInput = loc;
        break;
      }
    }
    if (!userInput) return null;
    const passInput = page.locator('input[type=password]:visible').first();
    const hasPass = (await passInput.count().catch(() => 0)) > 0;
    if (!hasPass) return null;
    return { userInput, passInput };
  }

  /**
   * Landing pages of modern SaaS apps (e.g. sentracore.pundify.tech) do not
   * show the login form right away — only a "Masuk | Login | Sign In" button
   * or link that opens it. Click that entry point first, then wait for the
   * login form to render (1s + up to 4s extra polling).
   */
  async openLoginEntry(page) {
    const found = await page
      .evaluate(() => {
        const ENTRY_RE = /\b(masuk|login|log\s?in|sign\s?in|signin|akun\s?saya)\b/i;
        const DESTRUCTIVE = /\b(log\s?out|logout|keluar|sign\s?out|daftar|registr|register)\b/i;
        const HREF_RE = /\/(login|masuk|signin|sign-in|log-in|auth)(\/|\?|#|$)/i;
        // ordered = every candidate that is actually visible & clickable, in DOM order
        const ordered = [];
        for (const el of document.querySelectorAll('a, button, [role="button"]')) {
          const r = el.getBoundingClientRect();
          if (r.width < 24 || r.height < 20) continue;
          const st = getComputedStyle(el);
          if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
          if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
          if (el.closest('[aria-hidden="true"]')) continue;
          ordered.push(el);
        }
        const scored = [];
        ordered.forEach((el, idx) => {
          const text = ((el.innerText || el.getAttribute('aria-label') || '') + ' ' + (el.value || ''))
            .trim()
            .replace(/\s+/g, ' ');
          const href = (el.getAttribute('href') || '').trim();
          if (DESTRUCTIVE.test(text)) return;
          // score: a login-labelled button > a link with an /login href > other text
          let score = 0;
          if (ENTRY_RE.test(text)) score += text.length <= 30 ? 4 : 2; // a plain "Sign In" gets higher priority
          if (HREF_RE.test(href)) score += 3;
          if (el.tagName === 'BUTTON' || el.getAttribute('role') === 'button') score += 1;
          if (score > 0) scored.push({ idx, score, text: (text || href).slice(0, 80) });
        });
        if (!scored.length) return { found: false };
        scored.sort((a, b) => b.score - a.score);
        const best = scored[0];
        const target = ordered[best.idx];
        if (!target) return { found: false };
        target.setAttribute('data-qa-login-entry', '1');
        return { found: true, text: best.text.slice(0, 40), score: best.score };
      })
      .catch(() => null);

    if (!found || !found.found) return false;
    this.log('info', `Auto-Login: login form not visible yet — clicking the sign-in button/link "${found.text}"…`);
    this.emitActivity('login', `Clicking the sign-in button "${found.text}"…`);
    const loc = page.locator('[data-qa-login-entry="1"]').first();
    let ok = await this.tryClick(loc, false);
    if (!ok) ok = await this.tryClick(loc, true);
    if (!ok) {
      this.log('warn', 'Auto-Login: failed to click the sign-in button — continuing without login.');
      return false;
    }
    return true;
  }

  async autoLogin(page, creds) {
    this.log('info', 'Auto-Login: looking for the email/username & password fields…');
    let form = await this.findLoginForm(page);

    // Phase 0: login form not on this page? Look for a visible "Masuk / Login /
    // Sign In" entry button or link, click it, wait 1s for the form to render.
    if (!form) {
      const opened = await this.openLoginEntry(page);
      if (opened) {
        await page.waitForTimeout(1000); // the SPA form chunk may need time to render
        form = await this.findLoginForm(page);
        // slow SPA route-load: poll a few more seconds before giving up
        const t0 = Date.now();
        while (!form && Date.now() - t0 < 4000 && !this.aborted) {
          await page.waitForTimeout(250);
          form = await this.findLoginForm(page);
        }
      }
    }

    if (!form) {
      this.log('warn', 'Auto-Login: no login form found on this page — skipped.');
      return false;
    }
    const { userInput, passInput } = form;
    this.emitActivity('login', 'Filling the email & password fields…');

    await userInput.fill(creds.username, { timeout: 4000 }).catch(() => {});
    await passInput.fill(creds.password, { timeout: 4000 }).catch(() => {});
    this.log('info', 'Auto-Login: credentials filled, pressing the submit button…');
    this.emitActivity('login', 'Credentials filled — pressing Sign In…');
    await this.captureFrame(page, true); // show the filled form in the live view

    // attach the navigation waiter BEFORE clicking so the submit navigation is never missed
    const navWait = page
      .waitForNavigation({ waitUntil: 'load', timeout: 12000 })
      .catch(() => {});
    const urlBeforeSubmit = page.url();

    const submitCandidates = [
      'form button[type=submit]:visible',
      'form input[type=submit]:visible',
      'button[type=submit]:visible',
      'form button:has-text("Masuk"):visible',
      'form button:has-text("Login"):visible',
      'form button:has-text("Sign in"):visible',
      'form [role="button"]:has-text("Masuk"):visible',
      'form [role="button"]:has-text("Login"):visible',
      'form button:visible'
    ];
    let clicked = false;
    for (const sel of submitCandidates) {
      const loc = page.locator(sel).first();
      if (await loc.count().catch(() => 0)) {
        await loc.click({ timeout: 4000 }).catch(() => {});
        clicked = true;
        break;
      }
    }
    if (!clicked) {
      await userInput.press('Enter', { timeout: 3000 }).catch(() => {});
    }

    // Wait for navigation OR DOM update (SPA logins swap the view without a
    // real navigation): URL changed, or the password field is gone.
    const t0 = Date.now();
    let reacted = false;
    while (Date.now() - t0 < 10000 && !this.aborted) {
      const pwVisible = await page.locator('input[type=password]:visible').count().catch(() => 1);
      if (pwVisible === 0 || page.url() !== urlBeforeSubmit) {
        reacted = true;
        break;
      }
      await page.waitForTimeout(250).catch(() => {});
    }
    if (!reacted) {
      this.log('warn', 'Auto-Login: no reaction after submit (10s timeout) — continuing without login.');
    }
    // give a pending navigation up to 1.5s more to land; don't block the full
    // nav timeout on pure view-swap logins or failed logins
    await Promise.race([
      navWait,
      new Promise((r) => setTimeout(r, reacted ? 1500 : 0))
    ]);
    await this.settle(page, 800);
    await this.captureFrame(page, true); // real frame right after login lands

    // SaaS/ERP multi-company flow: after submit the app may land on a
    // Workspace/Company selection screen — pick the first ACTIVE card.
    await this.handleWorkspaceSelection(page);

    const stillLoginForm = (await page.locator('input[type=password]:visible').count().catch(() => 0)) > 0;
    if (stillLoginForm) {
      this.log('warn', 'Auto-Login: the password field is still visible — login probably failed (continuing without login).');
    } else {
      this.loggedIn = true;
      this.log('ok', 'Auto-Login: success — session active, continuing the crawl as a logged-in user.');
    }
    return true;
  }

  /**
   * Workspace / Company selection screen (SaaS & ERP apps, right after login).
   * Detects cards like "PT Maju Jaya — Aktif — [Pilih]" and clicks the first
   * ACTIVE one so the bot enters the main dashboard instead of stalling on
   * the picker (or mis-clicking an inactive tenant).
   */
  async handleWorkspaceSelection(page) {
    for (let round = 1; round <= 2; round++) {
      if (this.aborted) return;
      const found = await page.evaluate(WORKSPACE_EVAL).catch(() => null);
      if (!found || !found.picked) {
        if (round === 1) {
          this.log(
            'info',
            found && found.allInactive
              ? 'Auto-Login: a workspace picker screen was found but every tenant is inactive — selecting nothing.'
              : 'Auto-Login: no company/workspace picker screen — going straight into the app.'
          );
        }
        return;
      }
      this.log(
        'info',
        `Auto-Login: Workspace/Company picker detected (${found.candidates} candidates) — picking "${found.text}"…`
      );
      this.emitActivity('workspace', `Picking workspace "${found.text}"…`);
      this.trackPage(page.url()); // the picker screen itself counts as a checked page
      const loc = page.locator('[data-qa-ws="1"]').first();
      let ok = await this.tryClick(loc, false);
      if (!ok) ok = await this.tryClick(loc, true);
      if (!ok) {
        this.log('warn', 'Auto-Login: failed to click a workspace card — continuing the crawl on this page.');
        return;
      }
      this.log('ok', `Auto-Login: workspace "${found.text}" picked → entering the main dashboard…`);
      await this.settle(page, 900);
      await this.captureFrame(page, true);
      this.trackPage(page.url());
      await this.emitFound(page);
    }
  }

  /* ---------------- discovery ---------------- */

  async collectTargets(page) {
    const raw = await page
      .evaluate(async () => {
        const out = [];
        const els = document.querySelectorAll(
          'a[href], button, [role="tab"], [role="menuitem"], [role="link"], summary'
        );
        const vis = [];
        for (const el of els) {
          const r = el.getBoundingClientRect();
          const st = getComputedStyle(el);
          if (r.width < 2 || r.height < 2) continue;
          if (st.visibility === 'hidden' || st.display === 'none' || Number(st.opacity) === 0) continue;
          if (el.disabled || el.getAttribute('aria-disabled') === 'true') continue;
          if (el.closest('[aria-hidden="true"]')) continue;
          vis.push(el);
        }

        /* ---- marquee / ticker detection: never chase moving text (6s click timeouts) ---- */
        const TICKER_CLASS_RE =
          /marquee|ticker|running[-_ ]?text|breaking[-_ ]?news|news[-_ ]?flash|text[-_ ]?slide|auto[-_ ]?scroll|scroll[-_ ]?track/i;
        const animInfo = (el) => {
          let finite = false;
          for (let n = el; n && n.nodeType === 1; n = n.parentElement) {
            const st = getComputedStyle(n);
            const names = String(st.animationName || 'none').split(',');
            const counts = String(st.animationIterationCount || '1').split(',');
            const durs = String(st.animationDuration || '0s').split(',');
            for (let i = 0; i < names.length; i++) {
              const nm = names[i].trim();
              if (!nm || nm === 'none') continue;
              const cnt = (counts[i] || counts[0] || '1').trim().toLowerCase();
              const dur = parseFloat(durs[i] || durs[0] || '0');
              if (cnt === 'infinite' && dur > 0 && !String(st.animationPlayState).includes('paused')) {
                return 'infinite';
              }
              finite = true;
            }
            const cls = `${typeof n.className === 'string' ? n.className : ''} ${n.id || ''}`;
            if (TICKER_CLASS_RE.test(cls)) return 'infinite';
          }
          return finite ? 'finite' : 'none';
        };

        // sample positions 3× to catch JS-driven movers (requestAnimationFrame tickers
        // have no CSS animation). Two consecutive moving intervals = continuously moving.
        const tagged = vis.map((el, i) => {
          el.setAttribute('data-qa-cand', String(i));
          return el;
        });
        const posOf = () => {
          const m = new Map();
          for (const el of tagged) {
            const r = el.getBoundingClientRect();
            m.set(el.getAttribute('data-qa-cand'), r.left + '|' + r.top);
          }
          return m;
        };
        const p1 = posOf();
        await new Promise((r) => setTimeout(r, 200));
        const p2 = posOf();
        await new Promise((r) => setTimeout(r, 200));
        const p3 = posOf();

        let movingSkipped = 0;
        for (const el of vis) {
          const idx = el.getAttribute('data-qa-cand');
          const info = animInfo(el);
          let moving = info === 'infinite';
          if (!moving && info === 'none') {
            const a = p1.get(idx);
            const b = p2.get(idx);
            const c = p3.get(idx);
            if (a && b && c) {
              const [ax, ay] = a.split('|').map(Number);
              const [bx, by] = b.split('|').map(Number);
              const [cx, cy] = c.split('|').map(Number);
              const d1 = Math.hypot(bx - ax, by - ay);
              const d2 = Math.hypot(cx - bx, cy - by);
              if (d1 > 3 && d2 > 3) moving = true; // still drifting → JS ticker
            }
          }
          if (moving) {
            movingSkipped++;
            continue;
          }
          const text = (el.innerText || el.getAttribute('aria-label') || el.value || el.textContent || '')
            .trim()
            .replace(/\s+/g, ' ')
            .slice(0, 60);
          const href = (el.getAttribute('href') || '').trim();
          if (!text && !href) continue;
          // never click form submit buttons during crawl — chaos mode tests forms properly
          if (
            (el.tagName === 'BUTTON' && el.type === 'submit' && el.closest('form')) ||
            (el.tagName === 'INPUT' && el.type === 'submit' && el.closest('form'))
          )
            continue;
          out.push({
            tag: el.tagName.toLowerCase(),
            text,
            href,
            role: el.getAttribute('role') || ''
          });
        }
        for (const el of tagged) el.removeAttribute('data-qa-cand');
        return { list: out, movingSkipped };
      })
      .catch(() => ({ list: [], movingSkipped: 0 }));

    const seen = new Set();
    const targets = [];
    for (const t of raw.list) {
      if (BAD_HREF_RE.test(t.href)) continue;
      let kind, navUrl;
      if (t.tag === 'a' && t.href) {
        kind = 'link';
        try {
          const abs = new URL(t.href, page.url());
          if (abs.protocol !== 'http:' && abs.protocol !== 'https:') continue;
          if (abs.host !== new URL(page.url()).host) {
            this._externalSkipped += 1;
            continue; // keep the test scoped to the target app
          }
          navUrl = abs.href;
        } catch {
          continue;
        }
      } else {
        kind = t.role === 'tab' ? 'tab' : 'button';
      }
      const destructive = DESTRUCTIVE_RE.test(t.text);
      if (destructive && this.mode !== 'chaos') continue;
      const key = `${kind}|${t.href || t.text.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      targets.push({ ...t, kind, destructive, navUrl: navUrl || null });
      if (targets.length >= MAX_ACTIONS) break;
    }
    if (raw.movingSkipped > 0) {
      const mk = `${pageKey(page.url())}|${raw.movingSkipped}`;
      if (!this._marqueeLogged.has(mk)) {
        this._marqueeLogged.add(mk);
        this.log(
          'info',
          `Crawler: ${raw.movingSkipped} continuously-moving marquee/ticker elements skipped (avoids 6000ms click timeouts).`
        );
      }
    }
    return targets;
  }

  locateTarget(page, t) {
    // for links, match the raw href attribute as it appears in the DOM
    // (attribute may be relative like "/produk" while our navUrl is absolute)
    if (t.kind === 'link' && t.href) {
      return page.locator(`a[href="${cssAttrEscape(t.href)}"]`).first();
    }
    const text = t.text.slice(0, 40);
    if (t.kind === 'tab' || t.role === 'tab') {
      return page.locator(`[role="tab"]:has-text("${cssAttrEscape(text)}")`).first();
    }
    return page
      .locator(`a, button, [role="tab"], [role="menuitem"]`, { hasText: text })
      .locator('visible=true')
      .first();
  }

  /**
   * Click with graceful degradation:
   *   normal (actionability-checked) → force (skip overlay/animation checks)
   *   → dispatchEvent('click') (last resort, fires the DOM event directly)
   * After a successful click a visible red cursor ring is drawn at the clicked
   * coordinates and an instant live frame is streamed to the UI.
   */
  async tryClick(loc, force) {
    const pre = await this.clickPoint(loc);
    try {
      await loc.click({ timeout: force ? 3000 : 6000, force });
      await this._afterClick(loc, pre);
      return true;
    } catch {
      if (!force) return false;
      try {
        await loc.dispatchEvent('click', { timeout: 2000 });
        await this._afterClick(loc, pre);
        return true;
      } catch {
        return false;
      }
    }
  }

  async clickAllTargets(page, base) {
    const root = page.url();
    const queue = [];
    const doneKeys = new Set();
    let failStreak = 0;
    let forceMode = false;

    const keyOf = (t) => `${t.kind}|${t.href || t.text.toLowerCase()}`;
    const enqueue = (list, srcUrl) => {
      for (const t of list) {
        if (doneKeys.has(keyOf(t))) continue;
        if (queue.length >= 80) return;
        queue.push({ ...t, srcUrl, srcKey: pageKey(srcUrl) });
      }
    };

    enqueue(await this.collectTargets(page), root);
    const destructiveCount = queue.filter((t) => t.destructive).length;
    this.log(
      'info',
      `Crawler: ${queue.length} targets detected (${destructiveCount} destructive buttons ${
        this.mode === 'chaos' ? 'also clicked (chaos)' : 'skipped'
      })${this._externalSkipped ? `, ${this._externalSkipped} external links skipped` : ''}.`
    );
    this.emitActivity('scanning', `Scanning ${shortUrl(root)} — ${queue.length} targets found`, root);
    await this.emitFound(page);

    while (queue.length && this.stats.clicks < MAX_ACTIONS && !this.aborted) {
      const t = queue.shift();
      const key = keyOf(t);
      if (doneKeys.has(key)) continue;
      doneKeys.add(key);

      if (t.destructive) {
        this.log('warn', `CHAOS: clicking destructive button "${t.text}" — part of the chaos test.`);
      }
      try {
        // navigate to the page where this target lives (BFS across pages)
        if (pageKey(page.url()) !== t.srcKey) {
          await page.goto(t.srcUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
          await this.settle(page, 250);
          await this.captureFrame(page, true); // real frame after every navigation
        }
        const loc = this.locateTarget(page, t);
        if (!(await loc.count().catch(() => 0))) {
          this.log('warn', `Target no longer in the DOM: "${t.text}" — skipped.`);
          continue;
        }
        this.log('info', `→ Click ${t.kind}: "${t.text || t.href}"`);
        const kindLabel = t.kind === 'tab' ? 'Tab' : t.kind === 'link' ? 'Menu' : 'Button';
        this.setProgress(22 + 55 * Math.min(1, this.stats.clicks / MAX_ACTIONS));
        this.emitActivity(
          'clicking',
          `Clicking ${kindLabel}: "${(t.text || t.href || '').slice(0, 44)}"`,
          page.url()
        );
        const before = page.url();
        let clicked = false;
        if (!forceMode) {
          clicked = await this.tryClick(loc, false);
          if (!clicked) {
            // actionability check failed (overlay / animation / constant re-render) — try force
            clicked = await this.tryClick(loc, true);
            if (clicked) {
              failStreak += 1;
              this.log('info', `Standard click timed out — succeeded via force click (element covered by an overlay or animating).`);
            }
          }
        } else {
          clicked = await this.tryClick(loc, true);
        }
        if (!clicked) {
          failStreak += 1;
          if (failStreak >= 3 && !forceMode) {
            forceMode = true;
            this.log('warn', `⚠ ${failStreak} clicks in a row timed out — switching to force click for the next buttons (an overlay/animation is probably blocking).`);
          }
          this.log('warn', `⚠ Click failed on "${t.text || t.href}" (every method). Moving to the next target.`);
          continue;
        }
        failStreak = 0;
        this.stats.clicks += 1;
        await this.settle(page);

        const after = page.url();
        if (pageKey(after) !== pageKey(before)) {
          this.trackPage(after);
          // discover targets on the newly opened page and continue crawling (BFS)
          enqueue(await this.collectTargets(page), after);
          await this.emitFound(page);
          await this.checkOverflow(page, this.viewportMode === 'mobile' ? 'Mobile 390px' : 'Desktop 1440px');
          await page
            .goBack({ timeout: 8000 })
            .catch(() => page.goto(before, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {}));
          await this.settle(page, 200);
          await this.captureFrame(page, true); // real frame after returning
        }
        this.h.onStats({ ...this.stats });
      } catch (e) {
        this.log('warn', `⚠ Click failed on "${t.text || t.href}": ${shortErr(e)}`);
      }
    }
    if (this.stats.clicks >= MAX_ACTIONS && queue.length) {
      this.log('info', `Click budget of ${MAX_ACTIONS} click actions reached — ${queue.length} remaining targets skipped (raise MAX_ACTIONS if needed).`);
    }
  }

  /* ---------------- overflow ---------------- */

  async checkOverflow(page, label) {
    try {
      const r = await page.evaluate(() => {
        const de = document.documentElement;
        const cw = de.clientWidth;
        const offenders = [];
        if (document.body) {
          for (const el of document.body.querySelectorAll('*')) {
            if (offenders.length >= 3) break;
            const rect = el.getBoundingClientRect();
            const st = getComputedStyle(el);
            if (st.position === 'fixed' || st.position === 'absolute') continue;
            if (st.overflowX === 'hidden' || st.overflowX === 'clip') continue;
            if (rect.right > cw + 2 && rect.width > 40) {
              const cls =
                typeof el.className === 'string' && el.className
                  ? '.' + el.className.trim().split(/\s+/).slice(0, 2).join('.')
                  : '';
              offenders.push(el.tagName.toLowerCase() + (el.id ? '#' + el.id : '') + cls);
            }
          }
        }
        return {
          scrollW: Math.max(de.scrollWidth, document.body ? document.body.scrollWidth : 0),
          clientW: cw,
          offenders
        };
      });
      if (r.scrollW > r.clientW + 2) {
        this.log(
          'warn',
          `⚠ Horizontal overflow [${label}]: content ${r.scrollW}px > viewport ${r.clientW}px${
            r.offenders.length ? ` (suspects: ${r.offenders.join(', ')})` : ''
          }`
        );
        this.addIssue(
          {
            severity: 'warning',
            type: 'overflow',
            title: `Horizontal overflow at ${label}`,
            detail: `The content stretches to ${r.scrollW}px while the viewport is only ${r.clientW}px, so a horizontal scrollbar appears / the layout gets cut off.${
              r.offenders.length ? ` Widest elements: ${r.offenders.join(', ')}.` : ''
            }`,
            url: page.url(),
            viewport: label,
            dedupeExtra: label,
            monitor: null
          },
          page
        );
        return true;
      }
      this.log('ok', `✓ Layout safe [${label}] (${r.clientW}px, no overflow)`);
      return false;
    } catch (e) {
      this.log('warn', `Overflow check failed: ${shortErr(e)}`);
      return false;
    }
  }

  /* ---------------- chaos forms ---------------- */

  async chaosForms(page, base) {
    this.log('info', 'CHAOS MODE: stress-testing forms with hostile input…');
    this.setProgress(90);
    this.emitActivity('chaos', 'CHAOS: stress-testing forms with edge-case input…');
    const pagesToTry = [base, ...[...this.pagesSeen].slice(0, 4)].slice(0, 5);
    let formsTested = 0;

    for (const u of pagesToTry) {
      if (this.aborted || formsTested >= 4) break;
      await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await this.settle(page, 300);
      await this.captureFrame(page, true); // real frame of the chaos target page
      const formLocs = page.locator('form:visible');
      const n = Math.min(await formLocs.count().catch(() => 0), 2);
      for (let fi = 0; fi < n; fi++) {
        if (this.aborted || formsTested >= 4) break;
        const form = formLocs.nth(fi);
        this.log('info', `CHAOS: testing form #${fi + 1} at ${pageKey(page.url())}`);
        await this.chaosOneForm(page, page, form, page.url());
        formsTested += 1;
      }
    }
  }

  async chaosOneForm(page, resetPage, form, pageUrl) {
    const cases = [
      { id: 'empty', label: 'empty submit' },
      { id: 'negative', label: 'negative number -999' },
      { id: 'long', label: '5000-character text' },
      { id: 'symbols', label: 'symbols & special characters' }
    ];
    for (const c of cases) {
      if (this.aborted) return;
      try {
        // reset app state before every case
        await page.goto(pageUrl, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        await this.settle(page, 250);
        await this.captureFrame(page, true);
        const f = page.locator('form:visible').first();
        if (!(await f.count().catch(() => 0))) return;

        const fields = f.locator('input:visible, textarea:visible');
        const cnt = Math.min(await fields.count(), 12);
        // a form without any text-ish input (logout / toggle / search-button forms) has
        // nothing to fuzz — flagging "empty submit" on it would be a false positive
        let fuzzable = 0;
        for (let i = 0; i < cnt; i++) {
          const type = ((await fields.nth(i).getAttribute('type').catch(() => null)) || 'text').toLowerCase();
          if (!['submit', 'button', 'checkbox', 'radio', 'file', 'hidden', 'image', 'reset'].includes(type)) {
            fuzzable++;
          }
        }
        if (!fuzzable) {
          this.log('info', 'CHAOS: form without any input fields (e.g. a logout/button-only form) — skipped, not a fuzz target.');
          return;
        }
        for (let i = 0; i < cnt; i++) {
          const el = fields.nth(i);
          const type = (await el.getAttribute('type').catch(() => null)) || 'text';
          if (['submit', 'button', 'checkbox', 'radio', 'file', 'hidden', 'image', 'reset'].includes(type)) continue;
          const attrs = ((await el.getAttribute('name').catch(() => '')) + ' ' + (await el.getAttribute('id').catch(() => ''))) || '';
          const isNumeric =
            type === 'number' || /usia|age|qty|quantity|jumlah|price|harga|nominal|total/i.test(attrs);
          // email inputs face native browser format validation: keep the payload
          // format-valid so it actually reaches the server
          const isEmail = type === 'email';
          const valFor = () => {
            if (c.id === 'empty') return '';
            if (isNumeric) return c.id === 'long' ? '-99999999999' : '-999';
            if (isEmail) {
              if (c.id === 'negative') return '-999@qa.bot';
              if (c.id === 'long') return 'x'.repeat(4900) + '@mail.com';
              return 'qa!#$%&*+chaos=@bot.id';
            }
            if (c.id === 'negative') return 'QA-BOT -999';
            if (c.id === 'long') return 'X'.repeat(5000);
            return CHAOS_SYMBOL_PAYLOAD;
          };
          try {
            await el.fill(valFor(), { timeout: 2500 });
          } catch {
            /* input refuses fill (maxlength etc.) — that itself is validation, fine */
          }
        }

        const before5xx = this.stats.error;
        const beforeWarn = this.stats.warn;
        this.log('info', `CHAOS: submitting the form with "${c.label}"…`);
        this.emitActivity('chaos', `CHAOS: submitting the form with "${c.label}"…`, pageUrl);

        const submitBtn = f.locator('button[type=submit], input[type=submit], button:not([type]):visible').first();
        if (await submitBtn.count().catch(() => 0)) {
          await submitBtn.click({ timeout: 4000 });
        } else {
          await f.locator('input, textarea').first().press('Enter', { timeout: 3000 }).catch(() => {});
        }
        await this.settle(page, 900);

        const crashed = this.stats.error > before5xx;
        const warned = this.stats.warn > beforeWarn;

        if (crashed) {
          this.log('error', `✗ CHAOS: the form CRASHED on case "${c.label}" (see the latest critical issue).`);
        } else if (c.id === 'empty') {
          const hasFeedback = await page
            .evaluate(() =>
              [
                '[role="alert"]',
                '.error',
                '.invalid',
                '.is-invalid',
                '[aria-invalid="true"]',
                '.alert',
                '[class*="error" i]',
                '[class*="invalid" i]',
                '[class*="warning" i]'
              ].some((s) => {
                try {
                  const el = document.querySelector(s);
                  return !!el && el.getBoundingClientRect().width > 0;
                } catch {
                  return false;
                }
              })
            )
            .catch(() => false);
          if (!hasFeedback) {
            this.log('warn', '⚠ CHAOS: the form accepted an EMPTY submit without any validation message.');
            this.addIssue(
              {
                severity: 'warning',
                type: 'no-validation',
                title: 'Form accepts an empty submit without validation',
                detail: `The form at ${pageUrl} can be submitted completely empty and no validation message is shown. Junk data could get into the system.`,
                url: pageUrl,
                viewport: page.viewportSize() ? `${page.viewportSize().width}px` : 'Desktop 1440px',
                monitor: null
              },
              page
            );
          } else {
            this.log('ok', '✓ CHAOS: the empty submit was rejected with a validation message. Nice!');
          }
        } else if (!warned) {
          this.log('ok', `✓ CHAOS: the form survived case "${c.label}" without crashing.`);
        }
      } catch (e) {
        this.log('warn', `CHAOS case "${c.label}" error: ${shortErr(e)}`);
      }
    }
  }

  /* ---------------- main entry ---------------- */

  async run(opts) {
    const {
      target,
      mode = 'smoke',
      viewportMode = 'both',
      credentials = null,
      headed = false,
      /* ---- additive plugin options (absent = legacy behavior, byte-for-byte) ---- */
      proxyUrl = null, // network-chaos MitM proxy (Mockttp) for fault injection
      saveCycle = null, // canary save-cycle config { enabled, faults, verifyUrl, techLog }
      browserProxy = null, // optional global proxy for the test browser (Settings popover)
      securityScan = null // security scanner config { enabled, activeProbes, fileProbe, urlProbe } (additive)
    } = opts;
    this.mode = mode;
    this.viewportMode = viewportMode;
    this.startedAt = Date.now();
    const timeout = setTimeout(() => {
      this.log('warn', 'Maximum test time reached — stopping automatically.');
      this.abort();
    }, RUN_TIMEOUT_MS);

    try {
      if (headed) {
        this.log('info', 'Launching a VISIBLE Chromium (headed mode) — a real browser window will appear…');
        this.emitActivity('launch', 'Preparing the real browser (headed mode)…', target);
      } else {
        this.log('info', `Launching headless Chromium (mode: ${mode}, viewport: ${viewportMode})…`);
        this.emitActivity('launch', 'Preparing the headless browser…', target);
      }
      try {
        this.browser = await chromium.launch({
          headless: !headed,
          /* global proxy from the Settings popover (additive): the chaos MitM
             proxy overrides it at the context level when both are active */
          proxy: browserProxy ? { server: browserProxy } : undefined,
          /* --ignore-certificate-errors is required only when the network-chaos
             MitM proxy is active (Mockttp re-signs TLS with its own CA) */
          args: proxyUrl
            ? ['--no-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors']
            : ['--no-sandbox', '--disable-dev-shm-usage']
        });
        if (headed) this.log('ok', 'A real Chromium window opened on the desktop — watch the test there.');
      } catch (e) {
        if (!headed) throw e;
        // sandbox/server without an X display: headed is impossible, fall back to headless so the test still runs
        this.log('warn', 'Headed mode is unavailable in this environment (no display) — falling back to headless.');
        this.browser = await chromium.launch({
          headless: true,
          proxy: browserProxy ? { server: browserProxy } : undefined,
          args: proxyUrl
            ? ['--no-sandbox', '--disable-dev-shm-usage', '--ignore-certificate-errors']
            : ['--no-sandbox', '--disable-dev-shm-usage']
        });
      }
      if (browserProxy) {
        this.log(
          'info',
          `Global browser proxy active: ${browserProxy}${proxyUrl ? ' (the chaos MitM proxy takes precedence at the context level)' : ''}`
        );
      }
      this.setProgress(4);
      this.log('ok', 'Chromium ready. Target: ' + target);

      const isMobileOnly = viewportMode === 'mobile';
      const ctx = await this.browser.newContext({
        viewport: isMobileOnly ? { width: 390, height: 844 } : { width: 1440, height: 900 },
        ignoreHTTPSErrors: true,
        isMobile: isMobileOnly,
        hasTouch: isMobileOnly,
        deviceScaleFactor: isMobileOnly ? 2 : 1,
        /* network-chaos: route all traffic through the Mockttp proxy (additive) */
        proxy: proxyUrl ? { server: proxyUrl } : undefined,
        userAgent: isMobileOnly
          ? 'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
          : undefined
      });
      ctx.on('page', (p) => {
        this.monitorPage(p, isMobileOnly ? 'Mobile 390px' : 'Desktop 1440px');
        if (pageKey(p.url()) !== 'about:blank') this.log('info', `New tab opened: ${p.url()}`);
      });

      const page = await ctx.newPage();
      const mainMonitor = this.monitorPage(page, isMobileOnly ? 'Mobile 390px' : 'Desktop 1440px');
      this._livePage = page;
      this._liveViewport = isMobileOnly ? 'Mobile 390px' : 'Desktop 1440px';
      this._ctx = ctx; // security scanner uses the session-aware APIRequestContext
      // Live Browser View: stream a lightweight JPEG ~every 800ms while running
      this._frameTimer = setInterval(() => {
        this.captureFrame(this._livePage).catch(() => {});
      }, 800);

      /* --- 1. open target --- */
      this.setProgress(6);
      this.emitActivity('opening', `Opening ${shortUrl(target)}…`, target);
      this.log('info', `→ Opening ${target} …`);
      try {
        const resp = await page.goto(target, { waitUntil: 'domcontentloaded', timeout: 30000 });
        if (resp && resp.status() >= 400) {
          this.log('error', `✗ The target page responded HTTP ${resp.status()}`);
        }
      } catch (e) {
        mainMonitor.failedNavUrls.add(pageKey(target));
        this.addIssue(
          {
            severity: 'critical',
            type: 'unreachable',
            title: `Target unreachable: ${shortErr(e)}`,
            detail: `Chromium failed to open ${target}. Message: ${shortErr(e)}. Make sure the target app is running and the URL is correct (also check http vs https).`,
            url: target,
            viewport: isMobileOnly ? 'Mobile 390px' : 'Desktop 1440px',
            monitor: null
          },
          page
        );
        return this.finish(timeout);
      }
      await this.settle(page);
      this.trackPage(page.url());
      await this.captureFrame(page, true);
      this.setProgress(12);
      this.emitActivity('scanning', `Scanning ${shortUrl(page.url())}…`, page.url());
      await this.emitFound(page);
      if (isMobileOnly) await this.checkOverflow(page, 'Mobile 390px');
      else await this.checkOverflow(page, 'Desktop 1440px');
      this.h.onStats({ ...this.stats });

      /* --- 2. login --- */
      if (credentials && credentials.username && credentials.password) {
        this.setProgress(16);
        this.emitActivity('login', 'Auto-Login: looking for the login form…', page.url());
        await this.autoLogin(page, credentials);
        this.trackPage(page.url());
        await this.emitFound(page);
        await this.captureFrame(page, true);
        this.setProgress(20);
      } else {
        this.log('info', 'Auto-Login skipped (no credentials filled).');
      }

      /* --- 3. crawl & click --- */
      await this.clickAllTargets(page, page.url());

      /* --- 4. mobile sweep (desktop+mobile mode) --- */
      if (viewportMode === 'both' && !this.aborted) {
        const urls = [...this.pagesSeen].slice(0, MOBILE_SWEEP_MAX);
        if (urls.length) {
          this.log('info', `Mobile sweep (390px): checking ${urls.length} pages for overflow…`);
          this.setProgress(78);
          this.emitActivity('sweep', `Mobile sweep 390px: ${urls.length} pages…`);
          const mctx = await this.browser.newContext({
            viewport: { width: 390, height: 844 },
            ignoreHTTPSErrors: true,
            isMobile: true,
            hasTouch: true,
            deviceScaleFactor: 2,
            proxy: proxyUrl ? { server: proxyUrl } : undefined,
            userAgent:
              'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Mobile/15E148 Safari/604.1'
          });
          /* sweep pages run in a small pool (2) — same pages, same checks,
             roughly half the wall-clock time; progress uses the done counter.
             Each worker registers itself as the live-view page. */
          let done = 0;
          let nextIdx = 0;
          const sweepOne = async () => {
            const mpage = await mctx.newPage();
            this.monitorPage(mpage, 'Mobile 390px');
            this._livePage = mpage;
            this._liveViewport = 'Mobile 390px';
            try {
              for (;;) {
                if (this.aborted) return;
                const i = nextIdx++;
                if (i >= urls.length) return;
                const u = urls[i];
                try {
                  this.setProgress(78 + 12 * (done / urls.length));
                  this.emitActivity('sweep', `Mobile sweep: checking ${shortUrl(u)} (${done + 1}/${urls.length})`, u);
                  await mpage.goto(u, { waitUntil: 'domcontentloaded', timeout: 20000 });
                  await this.settle(mpage, 250);
                  this.trackPage(u);
                  await this.captureFrame(mpage, true);
                  await this.emitFound(mpage, 'Mobile 390px');
                  await this.checkOverflow(mpage, 'Mobile 390px');
                } catch (e) {
                  this.log('warn', `Mobile sweep failed to open ${u}: ${shortErr(e)}`);
                } finally {
                  done += 1;
                }
              }
            } finally {
              await mpage.close().catch(() => {});
            }
          };
          await Promise.all(Array.from({ length: Math.min(2, urls.length) }, sweepOne));
          await mctx.close().catch(() => {});
        }
      }

      /* --- 5. chaos --- */
      if (mode === 'chaos' && !this.aborted) {
        await this.chaosForms(page, target);
      }

      /* --- 6. canary save-cycle (additive plugin scenario, chaos mode only) --- */
      if (mode === 'chaos' && saveCycle && saveCycle.enabled && !this.aborted) {
        await this.canaryCycle(page, target, saveCycle);
      }

      /* --- 7. security scan (additive): database security & vulnerabilities --- */
      const secCfg =
        securityScan ||
        (mode === 'security' ? { enabled: true, activeProbes: true, fileProbe: true, urlProbe: true } : null);
      if (secCfg && secCfg.enabled && !this.aborted) {
        try {
          const scanner = new SecurityScanner(this);
          await scanner.run({ ctx, page, target, opts: secCfg });
        } catch (e) {
          this.log('warn', `Security scan aborted with an error: ${shortErr(e)}`);
        }
      }

      return this.finish(timeout);
    } catch (e) {
      this.log('error', `✗ Runner stopped: ${shortErr(e)}`);
      return this.finish(timeout);
    }
  }

  /* ---------------- canary save-cycle (additive plugin hook) ---------------- */

  /**
   * Runs the canary data-flow scenario (modules/canary-tracker.js) over the
   * pages seen during the crawl — fill with canary tokens → submit → reload
   * → read-back verification. Configured via /api/start (chaosExtras).
   */
  async canaryCycle(page, target, cfg = {}) {
    const urls = [target, ...[...this.pagesSeen].slice(0, 3)].slice(0, 4);
    let tested = 0;
    for (const u of urls) {
      if (this.aborted || tested >= 3) break;
      await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
      await this.settle(page, 300);
      const hasForm = await page.locator('form:visible').count().catch(() => 0);
      if (!hasForm) continue;
      this.setProgress(96);
      this.emitActivity('canary', `Canary save-cycle: ${shortUrl(u)}`, u);
      try {
        await runWebSaveCycle({
          runner: this,
          page,
          pageUrl: u,
          opts: {
            techLog: cfg.techLog || null,
            netChaos: cfg.netChaos || null,
            faults: cfg.faults || null,
            verifyUrl: cfg.verifyUrl || null
          }
        });
        tested += 1;
      } catch (e) {
        this.log('warn', `Canary save-cycle error on ${shortUrl(u)}: ${shortErr(e)}`);
      }
    }
    if (!tested) this.log('info', 'CANARY: no form pages found for the save-cycle scenario.');
  }

  finish(timeout) {
    clearTimeout(timeout);
    clearInterval(this._frameTimer);
    clearTimeout(this._ringTimer);
    const duration = ((Date.now() - this.startedAt) / 1000).toFixed(1);
    if (this.browser) this.browser.close().catch(() => {});
    const summary = {
      ...this.stats,
      issues: this.stats.warn + this.stats.error,
      durationSec: Number(duration),
      aborted: this.aborted
    };
    if (this.aborted) {
      this.log('warn', `■ Test stopped by the user at ${duration}s.`);
    } else {
      this.log(
        'ok',
        `■ Test finished in ${duration}s — ${summary.pages} pages checked, ${summary.clicks} click actions, ${summary.warn} warnings, ${summary.error} critical errors.`
      );
    }
    this.setProgress(100);
    this.emitActivity(this.aborted ? 'stopped' : 'done', this.aborted ? 'Test stopped' : 'Test finished');
    this.h.onDone(summary);
    return summary;
  }
}

export { normalizeUrl };
