/* ==================================================================== */
/*  AsaveGuard — ScanCoordinator (Durable Object) + browser engine      */
/*                                                                      */
/*  Phase 2: the REAL test engine for the Workers edition. Cloudflare   */
/*  Browser Rendering (@cloudflare/playwright) drives a headless        */
/*  Chromium on the edge: element discovery, chaos clicks, security     */
/*  audit and live CCTV screenshots — streamed to every dashboard via   */
/*  SSE exactly like the Node.js edition.                               */
/*                                                                      */
/*  Why a Durable Object: module state in Workers is per-isolate and    */
/*  concurrent requests may land on different isolates. The singleton   */
/*  DO ("scan") is the single source of truth: it owns the live state,  */
/*  fans out SSE events to all connected /api/events clients and runs   */
/*  the scan to completion — so the Live CCTV never drops frames.       */
/*                                                                      */
/*  Events emitted (same contract as server.js):                        */
/*    log {ts,level,msg} · issue {…} · stats {pages,pass,warn,error,    */
/*    clicks} · frame {jpeg,url,viewport,ts,format,source} ·            */
/*    activity {step,label,url,progress,ts} · found {id,ts,url,…} ·     */
/*    status {status,startedAt,finishedAt,summary} · state (snapshot)   */
/* ==================================================================== */

import { launch } from '@cloudflare/playwright';

const SCAN_BUDGET_MS = 45000; // soft wall-clock budget (checked between steps)
const SCAN_HARD_MS = 60000; // hard cap — the whole scan is raced against this
const GOTO_TIMEOUT_MS = 25000; // user spec: domcontentloaded timeout
const RENDER_SETTLE_MS = 1500; // user spec: SPA render settle after DCL
const SETTLE_SHORT_MS = 900; // settle for subsequent pages / clicks
const FRAME_TIMEOUT_MS = 6000;
const PROBE_TIMEOUT_MS = 6000;
const MAX_CRAWL_PAGES = 3; // main page + up to 2 internal links (smoke)
const MAX_CHAOS_CLICKS = 6;
const MAX_PROBES = 3;
const MAX_ISSUES = 100;

const VIEWPORTS = {
  desktop: { width: 1440, height: 900, label: 'Desktop 1440px' },
  mobile: { width: 390, height: 844, label: 'Mobile 390px' }
};

/* Chaos safety: never click anything that smells destructive / financial */
const DEAD_CLICK_RE =
  /(logout|log\s?out|sign\s?out|keluar|hapus|delete|remove|reset|deactivate|nonaktif|uninstall|tutup\s?akun|cancel|unsubscribe|pay\b|bayar|checkout|transfer|withdraw|submit\s?payment|konfirmasi\s?pembayaran|hancur|destroy|drop|truncate|refund|void)/i;

/* Sensitive-text leak patterns (scanned in the rendered HTML incl. inline JS) */
const SECRET_PATTERNS = [
  { re: /BEGIN (?:RSA |EC |OPENSSH |PGP |DSA )?PRIVATE KEY/, severity: 'critical', type: 'sec-secret', title: 'Private key material exposed in page source', detail: 'A PEM private-key block was found in the rendered HTML/JS. Private keys must never ship to the browser — rotate the key immediately.' },
  { re: /AKIA[0-9A-Z]{16}/, severity: 'critical', type: 'sec-secret', title: 'AWS access key ID exposed in page source', detail: 'An AWS access key ID (AKIA…) is present in the page source. Move it server-side and rotate the credential.' },
  { re: /sk_live_[0-9a-zA-Z]{10,}/, severity: 'critical', type: 'sec-secret', title: 'Stripe live secret key exposed', detail: 'A Stripe live secret key (sk_live_…) appears in the page source. Rotate it now and keep it on the server only.' },
  { re: /ghp_[A-Za-z0-9]{25,}|github_pat_[A-Za-z0-9_]{20,}/, severity: 'critical', type: 'sec-secret', title: 'GitHub token exposed in page source', detail: 'A GitHub personal access token pattern was found in the page source. Revoke it and use a server-side proxy instead.' },
  { re: /AIza[0-9A-Za-z\-_]{30,}/, severity: 'warning', type: 'sec-secret', title: 'Google API key exposed in page source', detail: 'A Google API key (AIza…) is visible in the page source. Restrict it by referrer/usage or move it server-side.' },
  { re: /\b(?:api[_-]?key|apikey|secret|passwd|password|token)\b\s*[:=]\s*['"][^'"\s]{16,}['"]/, severity: 'warning', type: 'sec-secret', title: 'Hardcoded credential-like string in page source', detail: 'A long literal assigned to an API-key/password-like identifier was found in the HTML/JS. Verify whether it is a real secret and move it server-side.' }
];

/* SQL error fingerprints for the (consent-gated) SQLi probe */
const SQL_ERROR_RE =
  /(SQL syntax|SQLite[^.]{0,20}error|sqlite3?\.|PostgreSQL|psycopg|ORA-\d{5}|MySQL|MariaDB|pg_query|Microsoft OLE DB|ODBC Driver|unterminated quoted string|SQLSTATE\[\d\w{4}\])/i;

const XSS_PROBE_MARKER = 'asvg-xss-probe-7x9';
const XSS_PROBE = `<b id="${XSS_PROBE_MARKER}">${XSS_PROBE_MARKER}</b>`;
const SQLI_PROBE = "' OR '1'='1";

/* ------------------------------------------------------------------ */
/*  Small utilities                                                     */
/* ------------------------------------------------------------------ */

const enc = new TextEncoder();
const now = () => Date.now();

/* module-level helper — shared by the browser engine (runScan) and the
   Lite HTTP engine (runLiteScan) */
const moduleShortUrl = (u) => {
  try {
    const p = new URL(u);
    return p.host + (p.pathname === '/' ? '' : p.pathname);
  } catch {
    return (u || '').slice(0, 48);
  }
};

/* ------------------------------------------------------------------ */
/*  Safe response-headers reader — shared by BOTH engines               */
/*                                                                      */
/*  resp.headers is not always the same type:                           */
/*    • fetch() Response       → a Headers instance (forEach/entries)   */
/*    • Playwright/Puppeteer   → headers() METHOD returning a plain obj */
/*    • mocks / other runtimes → any object-ish shape                   */
/*                                                                      */
/*  NEVER call (resp.headers || []).entries() directly: a plain object  */
/*  has no .entries(), which crashed scans with                         */
/*  "Scan failed: … .entries is not a function or its return value is   */
/*   not iterable".                                                     */
/* ------------------------------------------------------------------ */

/* Normalize any headers shape into a plain lowercase-keyed object. */
function headersToObj(headers) {
  try {
    if (!headers) return {};
    /* Headers instance (fetch Response) — has forEach() per the WHATWG
       spec. Read via entries() when available, forEach() as fallback. */
    if (typeof headers.forEach === 'function') {
      try {
        return Object.fromEntries([...headers.entries()]);
      } catch {
        const obj = {};
        headers.forEach((v, k) => {
          const key = String(k).toLowerCase();
          obj[key] = obj[key] ? `${obj[key]}, ${v}` : String(v);
        });
        return obj;
      }
    }
    /* Iterable of [key, value] pairs without forEach() (rare). */
    if (typeof headers.entries === 'function') {
      return Object.fromEntries([...headers.entries()]);
    }
    /* Plain object (Playwright headers(), mocks) — lower-case the keys so
       security-header lookups always match regardless of source casing. */
    if (typeof headers === 'object') {
      const obj = {};
      for (const [k, v] of Object.entries(headers)) {
        if (v === null || v === undefined) continue;
        obj[String(k).toLowerCase()] = Array.isArray(v) ? v.join(', ') : String(v);
      }
      return obj;
    }
  } catch { /* header reading must never break a scan */ }
  return {};
}

/* resp.headers → plain object, whatever the engine returned. */
function respHeadersObj(resp) {
  if (!resp) return {};
  let h = resp.headers;
  /* Playwright/Puppeteer expose headers as a METHOD returning an object */
  if (typeof h === 'function') {
    try { h = h.call(resp); } catch { return {}; }
  }
  return headersToObj(h);
}

/* All Set-Cookie values of a response — safe across engines/runtimes. */
function respSetCookies(resp, headersObj) {
  const out = [];
  try {
    /* Real Headers instances (Workers/undici) expose getSetCookie() */
    if (resp && resp.headers && typeof resp.headers.getSetCookie === 'function') {
      out.push(...resp.headers.getSetCookie());
    }
  } catch { /* ignore */ }
  if (!out.length && headersObj && headersObj['set-cookie']) {
    out.push(...String(headersObj['set-cookie']).split(/,(?=[^;]+?=)/));
  }
  return out.filter(Boolean);
}

function toBase64(u8) {
  let s = '';
  const CH = 0x8000;
  for (let i = 0; i < u8.length; i += CH) {
    s += String.fromCharCode.apply(null, u8.subarray(i, i + CH));
  }
  return btoa(s);
}

function withTimeout(promise, ms, label) {
  let t;
  const killer = new Promise((_, rej) => {
    t = setTimeout(() => rej(new Error(`${label || 'step'} timed out after ${ms}ms`)), ms);
  });
  return Promise.race([promise, killer]).finally(() => clearTimeout(t));
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sseEvent = (event, data) => `event: ${event}\ndata: ${JSON.stringify(data)}\n\n`;

/* in-page audit: element counts + interactive-element candidates */
const PAGE_AUDIT_FN = () => {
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
  const els = [...document.querySelectorAll('a[href], button, [role="button"], [role="tab"]')]
    .filter(vis)
    .slice(0, 120)
    .map((el, i) => {
      /* tag the exact DOM node so the chaos clicker targets precisely the
         audited element (indexes over the unfiltered list would differ) */
      try {
        el.setAttribute('data-asvg-i', String(i));
      } catch { /* detached node */ }
      return {
        i,
        tag: el.tagName.toLowerCase(),
        text: (el.innerText || el.getAttribute('aria-label') || el.getAttribute('title') || '')
          .trim()
          .replace(/\s+/g, ' ')
          .slice(0, 60),
        href: el.tagName === 'A' ? el.href : null
      };
    });
  return {
    menuLinks: count(
      'nav a[href], aside a[href], header a[href], [class*="sidebar" i] a[href], [class*="menu" i] a[href]'
    ),
    links: count('a[href]'),
    buttons: count('button, [role="button"], [role="tab"]'),
    forms: count('form'),
    formInputs: count('input:not([type=hidden]), textarea, select'),
    tableRows: count('table tbody tr, table tr, [role="row"]'),
    elements: els
  };
};

/* ------------------------------------------------------------------ */
/*  The browser engine                                                  */
/* ------------------------------------------------------------------ */

/**
 * runScan — executes one full test run and reports through `h`:
 *   h.log(level, msg) · h.issue(obj) · h.stats(obj) · h.frame(obj)
 *   h.found(obj) · h.activity(obj) · h.status(obj) · h.shouldStop()
 * Returns a plain report object (no screenshots — small payload).
 */
export async function runScan(env, h, opts) {
  const { target, mode, viewportMode, credentials, probesOn, consentOn } = opts;
  const vp = VIEWPORTS[viewportMode === 'mobile' ? 'mobile' : 'desktop'];
  const startedAt = now();
  const deadline = startedAt + SCAN_BUDGET_MS;
  const outOfBudget = () => h.shouldStop() || now() > deadline;

  const stats = { pages: 0, pass: 0, warn: 0, error: 0, clicks: 0 };
  const issues = [];
  const consoleErrors = [];
  const apiCount = { n: 0 };
  const failedPages = new Set();
  let lastFrameData = null;
  let seq = 0;
  let browser = null;
  let context = null;
  let page = null;
  const mainAudit = { headers: null, status: 0, url: target };
  const internalLinks = [];

  const pushStats = () => {
    stats.pass = Math.max(0, stats.pages - failedPages.size);
    h.stats({ ...stats });
  };

  const pushIssue = (severity, type, title, detail, url, extra = {}) => {
    seq += 1;
    const issue = {
      id: seq,
      severity, // 'critical' | 'warning'
      type,
      title,
      detail: detail || '',
      url: url || page?.url?.() || target,
      viewport: vp.label,
      mode,
      ts: now(),
      screenshot: null, // Workers edition keeps no screenshot files
      screenshotData: lastFrameData || null, // inline evidence (data URL)
      consoleTail: consoleErrors.slice(-4).map((c) => c.text),
      fixPrompt: '',
      ...extra
    };
    issues.push(issue);
    if (issues.length > MAX_ISSUES) issues.shift();
    if (severity === 'critical') stats.error += 1;
    else stats.warn += 1;
    if (stats.error + stats.warn > 0) failedPages.add(mainAudit.url);
    h.issue(issue);
    pushStats();
    h.log(severity === 'critical' ? 'error' : 'warn', `${severity === 'critical' ? '✗ [CRITICAL]' : '⚠ [WARNING]'} ${title}`);
    return issue;
  };

  const pushFrame = async (force = true) => {
    if (!page || outOfBudget()) return;
    try {
      const buf = await withTimeout(
        page.screenshot({ type: 'jpeg', quality: 75, timeout: FRAME_TIMEOUT_MS, animations: 'disabled' }),
        FRAME_TIMEOUT_MS + 2000,
        'screenshot'
      );
      const jpeg = toBase64(buf);
      lastFrameData = `data:image/jpeg;base64,${jpeg}`;
      h.frame({
        jpeg,
        url: page.url(),
        viewport: vp.label,
        ts: now(),
        format: 'jpeg',
        source: 'web',
        device: null
      });
    } catch (e) {
      h.log('warn', `screenshot failed: ${e && e.message ? e.message : e}`);
    }
  };

  const pushActivity = (step, label, url) => {
    const elapsed = now() - startedAt;
    const progress = Math.min(96, Math.round((elapsed / SCAN_BUDGET_MS) * 100));
    h.activity({ step, label, url: url || page?.url?.() || target, progress, ts: now() });
  };

  const pushFound = (audit) => {
    seq += 1;
    h.found({
      id: seq,
      ts: now(),
      url: page?.url?.() || target,
      viewport: vp.label,
      menuLinks: audit.menuLinks,
      links: audit.links,
      buttons: audit.buttons,
      forms: audit.forms,
      formInputs: audit.formInputs,
      tableRows: audit.tableRows,
      apiResponses: apiCount.n
    });
  };

  const visitPage = async (url, label) => {
    pushActivity('scanning', label, url);
    let resp = null;
    try {
      /* user spec: domcontentloaded + 25s, then a 1.5s SPA render settle */
      resp = await withTimeout(
        page.goto(url, { waitUntil: 'domcontentloaded', timeout: GOTO_TIMEOUT_MS }),
        GOTO_TIMEOUT_MS + 3000,
        'goto'
      );
      await page.waitForTimeout(RENDER_SETTLE_MS);
    } catch (e) {
      const msg = e && e.message ? e.message : String(e);
      pushIssue('critical', 'unreachable', `Target unreachable — ${label} did not finish loading`, `${url}\n\n${msg}`, url);
      failedPages.add(url);
      pushStats();
      return null;
    }
    mainAudit.url = page.url();
    mainAudit.status = resp ? resp.status() : 0;
    /* Safe header read — resp.headers() is a METHOD on Playwright responses
       returning a plain object; the old (resp.headers() || []).entries()
       crashed every real scan. */
    mainAudit.headers = resp ? respHeadersObj(resp) : null;
    stats.pages += 1;

    /* console + page errors observed during this visit */
    const fresh = consoleErrors.splice(0, consoleErrors.length);
    for (const c of fresh.slice(0, 4)) {
      pushIssue(
        c.fatal ? 'critical' : 'warning',
        c.fatal ? 'pageerror' : 'console',
        c.fatal ? `JS crash on ${shortUrl(mainAudit.url)}` : `Console error on ${shortUrl(mainAudit.url)}`,
        c.text,
        mainAudit.url
      );
    }
    await pushFrame(true);
    const audit = await page.evaluate(PAGE_AUDIT_FN).catch(() => null);
    if (audit) {
      pushFound(audit);
      if (internalLinks.length < 12) {
        for (const el of audit.elements) {
          try {
            if (!el.href) continue;
            const u = new URL(el.href);
            if (u.origin !== new URL(target).origin) continue;
            if (u.pathname === new URL(target).pathname) continue;
            if (/^mailto:|^tel:|#/.test(el.href)) continue;
            internalLinks.push(u.href);
          } catch { /* ignore */ }
        }
      }
    }
    pushStats();
    return audit;
  };

  const securityAudit = async (isMain) => {
    pushActivity('security', 'Auditing security headers, cookies & page secrets…');
    const url = mainAudit.url;
    const hdr = mainAudit.headers || {};
    const https = url.startsWith('https:');

    if (!https) {
      pushIssue('critical', 'sec-transport', 'No TLS — page served over plain HTTP', `${url} is not encrypted; credentials and session cookies travel in cleartext.`, url);
    }
    const missing = (name) => !(name in hdr);
    if (https && missing('strict-transport-security')) {
      pushIssue('warning', 'sec-header', 'HSTS header not set', 'Strict-Transport-Security tells browsers to never talk to this host over HTTP. Add `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` at the edge.', url);
    }
    if (missing('content-security-policy')) {
      pushIssue('warning', 'sec-header', 'Content-Security-Policy (CSP) not set', 'Without CSP the browser will happily run any injected script. Add a policy, e.g. `Content-Security-Policy: default-src \'self\'; script-src \'self\'`.', url);
    }
    if (missing('x-frame-options') && !String(hdr['content-security-policy'] || '').toLowerCase().includes('frame-ancestors')) {
      pushIssue('warning', 'sec-header', 'Clickjacking protection not set (X-Frame-Options)', 'The page can be embedded in an attacker iframe. Add `X-Frame-Options: DENY` or `Content-Security-Policy: frame-ancestors \'self\'`.', url);
    }
    if (missing('x-content-type-options')) {
      pushIssue('warning', 'sec-header', 'X-Content-Type-Options not set', 'Without `nosniff` browsers may MIME-sniff responses into executable content. Add `X-Content-Type-Options: nosniff`.', url);
    }
    if (mainAudit.status >= 500) {
      pushIssue('critical', 'network-5xx', `Server error ${mainAudit.status} on main document`, `${url} answered HTTP ${mainAudit.status}.`, url);
    }

    /* cookie flags */
    try {
      const cookies = await context.cookies(url);
      let flagged = 0;
      for (const c of cookies) {
        if (flagged >= 4) break;
        if (!c.httpOnly) {
          pushIssue('warning', 'sec-cookie', `Cookie "${c.name}" is missing HttpOnly`, 'Client-side scripts can read this cookie — a single XSS becomes a session hijack. Set HttpOnly on session cookies.', url);
          flagged++;
        } else if (!c.secure && https) {
          pushIssue('warning', 'sec-cookie', `Cookie "${c.name}" is missing Secure`, 'Without the Secure flag the cookie is also sent over plain HTTP. Set Secure on all cookies.', url);
          flagged++;
        }
      }
    } catch { /* cookie API unavailable */ }

    /* sensitive-text leaks in the rendered HTML (incl. inline JS) */
    try {
      const html = await withTimeout(page.content(), 6000, 'page.content');
      let flagged = 0;
      for (const p of SECRET_PATTERNS) {
        if (flagged >= 3) break;
        if (p.re.test(html)) {
          pushIssue(p.severity, p.type, p.title, p.detail, url);
          flagged++;
        }
      }
    } catch { /* ignore */ }

    /* consent-gated ACTIVE probes (SQLi / XSS) */
    if (probesOn && consentOn && isMain) {
      await activeProbes(url);
    } else if (probesOn && !consentOn) {
      h.log('warn', 'Active probes requested without ownership consent — skipped.');
    }
  };

  /* GET-based, non-destructive probes — only reached with consentOn === true */
  const activeProbes = async (baseUrl) => {
    pushActivity('probes', 'Active probes (authorized): SQLi & XSS reflection checks…');
    h.log('info', 'Active probes running — ownership consent accepted.');
    const probeUrls = [];
    try {
      const base = new URL(baseUrl);
      /* 1) links on the page that already carry query params */
      for (const el of (await page.evaluate(PAGE_AUDIT_FN).catch(() => ({ elements: [] }))).elements) {
        if (!el.href) continue;
        try {
          const u = new URL(el.href);
          if (u.origin !== base.origin) continue;
          if (![...u.searchParams.keys()].length) continue;
          probeUrls.push(u);
          if (probeUrls.length >= MAX_PROBES - 1) break;
        } catch { /* ignore */ }
      }
      /* 2) the target itself with an injected dummy param */
      const u2 = new URL(baseUrl);
      u2.searchParams.set('asvg_probe', '1');
      probeUrls.push(u2);
    } catch { /* ignore */ }

    let n = 0;
    for (const u of probeUrls.slice(0, MAX_PROBES)) {
      if (outOfBudget()) break;
      /* ---- SQLi (SELECT tautology — read-only) ---- */
      try {
        const sqli = new URL(u.href);
        const key = [...sqli.searchParams.keys()][0] || 'asvg_probe';
        sqli.searchParams.set(key, SQLI_PROBE);
        const r = await fetchText(sqli.href);
        if (r && SQL_ERROR_RE.test(r.body)) {
          pushIssue('critical', 'sec-sqli', `SQL error leaked on parameter "${key}"`, `The server answered the tautology probe with a database error: ${firstMatch(SQL_ERROR_RE, r.body)}. Parameterized queries + error masking needed.`, sqli.href);
        } else {
          h.log('ok', `SQLi probe on ${shortUrl(sqli.href)} — no DB error leaked.`);
        }
        n++;
      } catch { /* ignore */ }
      /* ---- reflected XSS ---- */
      try {
        const xss = new URL(u.href);
        const key = [...xss.searchParams.keys()][0] || 'asvg_probe';
        xss.searchParams.set(key, XSS_PROBE);
        const r = await fetchText(xss.href);
        if (r && r.body.includes(XSS_PROBE)) {
          pushIssue('critical', 'sec-xss', `Reflected XSS on parameter "${key}"`, `The probe markup ${XSS_PROBE} was reflected UNESCAPED into the response HTML. Escape/encode reflected values and add a CSP.`, xss.href);
        } else {
          h.log('ok', `XSS probe on ${shortUrl(xss.href)} — reflection escaped or absent.`);
        }
        n++;
      } catch { /* ignore */ }
    }
    h.log('info', `Active probes finished (${n} request(s), read-only).`);
  };

  const fetchText = async (url) => {
    const ac = new AbortController();
    const t = setTimeout(() => ac.abort(), PROBE_TIMEOUT_MS);
    try {
      const r = await fetch(url, { signal: ac.signal, redirect: 'manual' });
      const body = (await r.text()).slice(0, 200000);
      return { status: r.status, body };
    } catch {
      return null;
    } finally {
      clearTimeout(t);
    }
  };

  const chaosClicks = async () => {
    const clicked = new Set();
    for (let i = 0; i < MAX_CHAOS_CLICKS; i++) {
      if (outOfBudget()) break;
      const audit = await page.evaluate(PAGE_AUDIT_FN).catch(() => null);
      if (!audit) break;
      const safe = audit.elements.filter((el) => {
        if (!el.text || DEAD_CLICK_RE.test(el.text)) return false;
        return !clicked.has(`${el.tag}|${el.text}`);
      });
      if (!safe.length) break;
      const pick = safe[Math.floor(Math.random() * safe.length)];
      clicked.add(`${pick.tag}|${pick.text}`);
      pushActivity('chaos', `CHAOS: clicking "${pick.text.slice(0, 40) || pick.tag}"…`);
      try {
        await page.evaluate((idx) => {
          const el = document.querySelector(`[data-asvg-i="${idx}"]`);
          if (el) el.click();
        }, pick.i);
        stats.clicks += 1;
        await page.waitForTimeout(SETTLE_SHORT_MS);
      } catch (e) {
        h.log('warn', `chaos click failed: ${e && e.message ? e.message : e}`);
        continue;
      }
      /* errors caused by the click */
      const fresh = consoleErrors.splice(0, consoleErrors.length);
      for (const c of fresh.slice(0, 2)) {
        pushIssue(
          c.fatal ? 'critical' : 'warning',
          c.fatal ? 'pageerror' : 'console',
          `CHAOS: clicking "${pick.text.slice(0, 40)}" caused ${c.fatal ? 'a JS crash' : 'a console error'}`,
          c.text,
          page.url()
        );
      }
      await pushFrame(true);
      pushStats();
    }
  };

  const shortUrl = (u) => moduleShortUrl(u);

  const firstMatch = (re, body) => {
    const m = re.exec(body);
    return m ? m[0] : 'database error pattern';
  };

  /* ---------------- main pipeline ---------------- */
  h.status({ status: 'running', startedAt, target, mode });
  h.log('info', `Launching ${vp.label} headless Chromium (Browser Rendering)…`);
  pushActivity('launch', 'Preparing the browser…');

  /* Browser Rendering requires the Workers Paid plan — on Free the binding
     exists but launch() fails at runtime. Instead of failing the run with
     SCAN_FAILED/500, degrade to the Lite HTTP engine so every Start Test
     still produces a real report. */
  try {
    browser = await withTimeout(launch(env.BROWSER), 15000, 'browser launch');
  } catch (e) {
    const why = e && e.message ? e.message : String(e);
    h.log('warn', `Browser Rendering launch failed (${why})`);
    h.log('warn', 'Switching to the Lite HTTP engine — scan continues without a real browser.');
    pushActivity('launch', 'Browser engine unavailable — Lite HTTP scan…');
    try {
      if (browser) await browser.close().catch(() => {});
    } catch { /* ignore */ }
    return await runLiteScan(env, h, opts, `Browser launch failed: ${why.slice(0, 200)}`);
  }
  context = await browser.newContext({
    viewport: { width: vp.width, height: vp.height },
    deviceScaleFactor: 1
  });
  page = await context.newPage();

  /* live instrumentation */
  page.on('console', (m) => {
    if (m.type() === 'error') consoleErrors.push({ text: String(m.text()).slice(0, 300), ts: now() });
  });
  page.on('pageerror', (e) => {
    consoleErrors.push({ text: String((e && e.message) || e).slice(0, 300), ts: now(), fatal: true });
  });
  page.on('response', (r) => {
    try {
      const rt = r.request() && r.request().resourceType();
      if (rt === 'xhr' || rt === 'fetch') apiCount.n += 1;
      if (r.status() >= 500) {
        pushIssue('critical', 'network-5xx', `HTTP ${r.status()} — ${shortUrl(r.url())}`, `${r.url()} answered HTTP ${r.status()}.`, r.url());
      }
    } catch { /* ignore */ }
  });

  /* 1. main page: user-specified goto + settle + frame + discovery */
  const audit = await visitPage(target, 'Opening the target & rendering the page');
  if (!page.isClosed() && mainAudit.status > 0) {
    /* 2. mode work */
    if (mode === 'security') {
      await securityAudit(true);
    } else if (mode === 'chaos') {
      await chaosClicks();
    }
    /* smoke (and every mode) crawls a couple of internal pages if budget allows */
    const crawl = mode === 'smoke' ? MAX_CRAWL_PAGES - 1 : 1;
    const seen = new Set([new URL(target).pathname]);
    let crawled = 0;
    for (const link of internalLinks) {
      if (crawled >= crawl || outOfBudget()) break;
      let path;
      try {
        path = new URL(link).pathname;
      } catch {
        continue;
      }
      if (seen.has(path)) continue;
      seen.add(path);
      await visitPage(link, `Crawling ${shortUrl(link)}`);
      crawled++;
    }
    if (mode === 'security') await securityAudit(false);
  }

  await pushFrame(true);
  pushActivity('done', 'Finishing up…');

  const durationSec = Math.max(1, Math.round((now() - startedAt) / 1000));
  const aborted = h.shouldStop();
  pushStats();

  try {
    if (browser) await browser.close().catch(() => {});
  } catch { /* ignore */ }
  browser = null;

  /* strip inline screenshot data from the returned report (payload size) */
  const report = {
    target,
    mode,
    viewport: vp.label,
    stats: { ...stats, pass: Math.max(0, stats.pages - failedPages.size) },
    issues: issues.map((i) => ({ ...i, screenshotData: null })),
    durationSec,
    aborted
  };
  return report;
}

/* ------------------------------------------------------------------ */
/*  Lite HTTP engine — graceful fallback without a real browser         */
/* ------------------------------------------------------------------ */

/*  Browser Rendering (@cloudflare/playwright) needs the Workers Paid plan.
    On the Free plan launch() always fails, so instead of failing every run
    with SCAN_FAILED (HTTP 500) the DO now degrades to this engine:

      • HTTP-level page checks: status, TLS, redirects, response time
      • Security headers: CSP · X-Frame-Options · HSTS · X-Content-Type-
        Options · Referrer-Policy + Set-Cookie flags (HttpOnly/Secure)
      • HTML checks: <title>, meta viewport, <html lang>, secret-leak scan
      • Sensitive-file probes (signature-matched, SPA-safe): .env, .git,
        phpinfo, server-status, .aws/credentials, backup.sql …
      • URL-parameter SQLi probes (only when active probes + consent)
      • Small same-origin crawl (GET) for multi-page status checks

    No screenshots / element discovery / chaos clicks — those need Chromium.
    The report keeps the same shape (engine: 'lite-http') so every panel
    keeps working and the AI summary still gets real findings.             */

const LITE_FILE_PROBES = [
  { path: '/.env', sev: 'critical', sig: (b) => /^[A-Za-z0-9_]+\s*=/m.test(b) && /KEY|SECRET|TOKEN|PASSWORD/i.test(b) },
  { path: '/.git/config', sev: 'critical', sig: (b) => /\[core\]|\[remote/i.test(b) },
  { path: '/.git/HEAD', sev: 'critical', sig: (b) => /ref:\s*refs\//.test(b) },
  { path: '/.DS_Store', sev: 'warning', sig: (b, ct) => /octet-stream/i.test(ct) || /Bud1/.test(b.slice(0, 32)) },
  { path: '/phpinfo.php', sev: 'critical', sig: (b) => /phpinfo\(\)|PHP Version \d/i.test(b) },
  { path: '/server-status', sev: 'warning', sig: (b) => /Apache Server Status|Server uptime/i.test(b) },
  { path: '/.aws/credentials', sev: 'critical', sig: (b) => /\[default\]|aws_access_key_id/i.test(b) },
  { path: '/backup.sql', sev: 'critical', sig: (b) => /INSERT INTO|CREATE TABLE/i.test(b) },
  { path: '/wp-config.php.bak', sev: 'critical', sig: (b) => /DB_NAME|DB_PASSWORD/i.test(b) },
  { path: '/composer.lock', sev: 'warning', sig: (b) => /"packages"\s*:/i.test(b) }
];

const LITE_SQL_SIGS =
  /(SQLSTATE\[|ORA-\d{5}|PG::|psql:|You have an error in your SQL syntax|Warning: mysql_|MySQLSyntaxErrorException|Unclosed quotation mark|quoted string not properly terminated|SQLite3::query)/i;

const LITE_SECRET_RE =
  /(sk-[A-Za-z0-9_-]{20,}|AIza[0-9A-Za-z_-]{30,}|AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{30,}|xox[baprs]-[A-Za-z0-9-]{10,}|-----BEGIN (?:RSA |EC )?PRIVATE KEY-----)/;

export async function runLiteScan(env, h, opts, reason) {
  const { target, mode, probesOn, consentOn } = opts;
  const startedAt = now();
  const deadline = startedAt + SCAN_BUDGET_MS;
  const outOfBudget = () => h.shouldStop() || now() > deadline;

  const stats = { pages: 0, pass: 0, warn: 0, error: 0, clicks: 0 };
  const issues = [];
  const failedPages = new Set();
  let seq = 0;

  const pushStats = () => {
    stats.pass = Math.max(0, stats.pages - failedPages.size);
    h.stats({ ...stats });
  };

  const pushIssue = (severity, type, title, detail, url) => {
    seq += 1;
    const issue = {
      id: seq,
      severity,
      type,
      title,
      detail: detail || '',
      url: url || target,
      viewport: 'Lite HTTP',
      mode,
      ts: now(),
      screenshot: null,
      screenshotData: null,
      consoleTail: [],
      fixPrompt: '',
      engine: 'lite-http'
    };
    issues.push(issue);
    if (severity === 'critical') stats.error += 1;
    else stats.warn += 1;
    failedPages.add(url || target);
    h.issue(issue);
    pushStats();
    h.log(severity === 'critical' ? 'error' : 'warn', `${severity === 'critical' ? '✗ [CRITICAL]' : '⚠ [WARNING]'} ${title}`);
    return issue;
  };

  const liteFetch = async (url, { timeoutMs = 10000, method = 'GET' } = {}) => {
    const ac = new AbortController();
    const timer = setTimeout(() => ac.abort(), timeoutMs);
    const t0 = now();
    try {
      const resp = await fetch(url, {
        method,
        redirect: 'follow',
        signal: ac.signal,
        headers: {
          'User-Agent': 'Mozilla/5.0 (compatible; AsaveGuard-QA-Tester/1.0; Lite engine)',
          Accept: 'text/html,application/xhtml+xml,application/json;q=0.9,*/*;q=0.8'
        },
        cf: { cacheTtl: 0 }
      });
      return { resp, elapsedMs: now() - t0 };
    } finally {
      clearTimeout(timer);
    }
  };

  h.status({ status: 'running', startedAt, target, mode });
  h.log('warn', `LITE ENGINE: ${reason}`);
  h.log(
    'info',
    'Lite HTTP scan runs without a real browser (Browser Rendering needs the Workers Paid plan): headers, TLS, sensitive files, leaks & SQLi URL probes still work; CCTV, element discovery & chaos clicks need the full engine.'
  );
  h.activity({ step: 'launch', label: 'Lite HTTP scan — fetching the target…', url: target, progress: 5, ts: now() });

  /* ---- 1. main document ---- */
  let resp, elapsedMs, body = '', ct = '';
  try {
    ({ resp, elapsedMs } = await liteFetch(target, { timeoutMs: 20000 }));
    ct = String(resp.headers.get('content-type') || '');
    if (/text|json|xml/i.test(ct)) body = (await resp.text().catch(() => '')).slice(0, 400_000);
    stats.pages += 1;
    pushStats();
  } catch (e) {
    stats.pages += 1;
    pushIssue(
      'critical',
      'unreachable',
      'Target unreachable — the main page did not answer',
      `${target}\n\n${e && e.message ? e.message : String(e)}`,
      target
    );
    pushStats();
    const durationSec = Math.max(1, Math.round((now() - startedAt) / 1000));
    h.activity({ step: 'done', label: 'Lite scan finished (target unreachable)', url: target, progress: 100, ts: now() });
    return {
      target,
      mode,
      viewport: 'Lite HTTP',
      stats: { ...stats, pass: 0 },
      issues,
      durationSec,
      aborted: h.shouldStop(),
      engine: 'lite-http',
      liteReason: reason
    };
  }

  const finalUrl = resp.url || target;
  const status = resp.status;
  /* Safe header read — works for a fetch Headers instance AND a plain
     object; never (resp.headers || []).entries() (crashes on plain obj). */
  const headersObj = respHeadersObj(resp);
  const hdrGet = (n) => headersObj[String(n).toLowerCase()] ?? null;
  const https = String(finalUrl).startsWith('https:');
  h.log('ok', `Main page: HTTP ${status} — ${Math.round(elapsedMs)} ms — ${(ct.split(';')[0] || 'unknown type')}`);
  h.activity({ step: 'scanning', label: 'Auditing response, headers & HTML…', url: finalUrl, progress: 30, ts: now() });

  if (status >= 500) {
    pushIssue('critical', 'network-5xx', `Server error ${status} on main document`, `${finalUrl} answered HTTP ${status}.`, finalUrl);
  } else if (status >= 400) {
    pushIssue('warning', 'network-4xx', `HTTP ${status} on main document`, `${finalUrl} answered HTTP ${status} — check routing/auth.`, finalUrl);
  }
  if (!https) {
    pushIssue('critical', 'sec-transport', 'No TLS — page served over plain HTTP', `${finalUrl} is not encrypted; credentials and session cookies travel in cleartext.`, finalUrl);
  }
  if (https && !hdrGet('strict-transport-security')) {
    pushIssue('warning', 'sec-header', 'HSTS header not set', 'Strict-Transport-Security tells browsers to never talk to this host over HTTP. Add `Strict-Transport-Security: max-age=63072000; includeSubDomains; preload` at the edge.', finalUrl);
  }
  if (!hdrGet('content-security-policy')) {
    pushIssue('warning', 'sec-header', 'Content-Security-Policy (CSP) not set', 'Without CSP the browser will happily run any injected script. Add a policy, e.g. `Content-Security-Policy: default-src \'self\'; script-src \'self\'`.', finalUrl);
  }
  if (!hdrGet('x-frame-options') && !String(hdrGet('content-security-policy') || '').toLowerCase().includes('frame-ancestors')) {
    pushIssue('warning', 'sec-header', 'Clickjacking protection not set (X-Frame-Options)', 'The page can be embedded in an attacker iframe. Add `X-Frame-Options: DENY` or `Content-Security-Policy: frame-ancestors \'self\'`.', finalUrl);
  }
  if (!hdrGet('x-content-type-options')) {
    pushIssue('warning', 'sec-header', 'X-Content-Type-Options not set', 'Without `nosniff` browsers may MIME-sniff responses into executable content. Add `X-Content-Type-Options: nosniff`.', finalUrl);
  }
  if (!hdrGet('referrer-policy')) {
    pushIssue('warning', 'sec-header', 'Referrer-Policy not set', 'Full referrer URLs can leak paths & query strings to third parties. Add `Referrer-Policy: strict-origin-when-cross-origin`.', finalUrl);
  }

  /* cookie flags (Set-Cookie at HTTP level — safe across engines) */
  const setCookies = respSetCookies(resp, headersObj);
  for (const sc of setCookies.slice(0, 6)) {
    const name = (sc.split('=')[0] || '').trim();
    if (!name) continue;
    if (!/secure/i.test(sc)) {
      pushIssue('critical', 'sec-cookie', `Cookie "${name}" lacks the Secure flag`, 'The cookie can travel over plain HTTP. Add `Secure` when setting it.', finalUrl);
    }
    if (!/httponly/i.test(sc)) {
      pushIssue('warning', 'sec-cookie', `Cookie "${name}" lacks HttpOnly`, 'Without HttpOnly the cookie is readable by injected JavaScript. Add `HttpOnly` when setting it.', finalUrl);
    }
  }

  /* HTML-level checks */
  if (body) {
    const titleMatch = /<title[^>]*>([^<]{0,300})<\/title>/i.exec(body);
    if (!titleMatch || !titleMatch[1].trim()) {
      pushIssue('warning', 'html-title', 'Page <title> is missing or empty', 'Every page should describe itself — needed for tabs, bookmarks, SEO and QA clarity.', finalUrl);
    } else {
      h.log('info', `Title: ${titleMatch[1].trim().slice(0, 80)}`);
    }
    if (!/<meta[^>]+name=["']viewport["']/i.test(body)) {
      pushIssue('warning', 'html-viewport', 'Meta viewport not set', 'Without `meta viewport` the page renders at desktop width on phones. Add `<meta name="viewport" content="width=device-width, initial-scale=1">`.', finalUrl);
    }
    if (!/<html[^>]*\slang\s*=/i.test(body)) {
      pushIssue('warning', 'html-lang', '<html> has no lang attribute', 'Screen readers and translation tools rely on `<html lang="…">`.', finalUrl);
    }
    const leak = LITE_SECRET_RE.exec(body);
    if (leak) {
      pushIssue('critical', 'leak', 'Possible secret leaked in the HTML source', `Found a credential-looking string (${String(leak[0]).slice(0, 12)}…) in the page source. Remove secrets from public HTML/bundles immediately.`, finalUrl);
    }
  }

  /* ---- 2. sensitive-file probes (signature-matched, SPA-safe) ---- */
  h.activity({ step: 'security', label: 'Probing sensitive files (.env, .git, …)…', url: finalUrl, progress: 55, ts: now() });
  const base = new URL(finalUrl);
  await Promise.all(
    LITE_FILE_PROBES.map(async (p) => {
      if (outOfBudget()) return;
      try {
        const url = base.origin + p.path;
        const { resp: r2 } = await liteFetch(url, { timeoutMs: 8000 });
        if (r2.status !== 200) return;
        const ct2 = String(r2.headers.get('content-type') || '');
        /* read a text preview regardless of content-type — binary signatures
           (.DS_Store magic, octet-stream) must be evaluable too */
        const b2 = (await r2.text().catch(() => '')).slice(0, 20_000);
        if (b2 && p.sig(b2, ct2)) {
          pushIssue(p.sev, 'exposed-file', `Sensitive file exposed: ${p.path}`, `${url} is publicly readable (${(ct2.split(';')[0] || 'file')}). Restrict access — it can leak credentials or source details.`, url);
        }
      } catch { /* unreachable probe — ignore */ }
    })
  );

  /* ---- 3. URL-parameter SQLi probes (active — consent only) ---- */
  if (probesOn && consentOn && body && !outOfBudget()) {
    h.activity({ step: 'probes', label: 'Active URL-parameter SQLi probes (consent given)…', url: finalUrl, progress: 70, ts: now() });
    const qUrls = [];
    try {
      const re = /(?:href|src)=["']([^"']*\?[^"']+)["']/gi;
      let m;
      while ((m = re.exec(body)) && qUrls.length < 3) {
        try {
          const u = new URL(m[1], base);
          if (u.origin !== base.origin) continue;
          if (!/^(https?:)/.test(u.protocol)) continue;
          qUrls.push(u.toString());
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    for (const u of qUrls) {
      if (outOfBudget()) break;
      try {
        const probe = new URL(u);
        const k = [...probe.searchParams.keys()][0];
        if (!k) continue;
        probe.searchParams.set(k, `${probe.searchParams.get(k)}'`);
        const { resp: r2 } = await liteFetch(probe.toString(), { timeoutMs: 8000 });
        const b2 = (await r2.text().catch(() => '')).slice(0, 100_000);
        const hit = LITE_SQL_SIGS.exec(b2);
        const baseHit = LITE_SQL_SIGS.exec(body);
        if (hit && !baseHit) {
          pushIssue('critical', 'sqli-url', `Possible SQL injection via "${k}" parameter`, `${probe.toString()} answered HTTP ${r2.status} with a database error fingerprint: ${firstSqlSig(hit)}. Keep parameterized queries and validate input.`, probe.toString());
        }
      } catch { /* ignore */ }
    }
  } else if (probesOn && !consentOn) {
    h.log('warn', 'Active probes requested but ownership consent is missing — probes skipped.');
  } else if (mode === 'chaos') {
    h.log('warn', 'Chaos clicks need the full browser engine (Workers Paid) — chaos coverage skipped in Lite mode.');
  }

  /* ---- 4. small same-origin crawl (GET) ---- */
  if (!outOfBudget() && body) {
    h.activity({ step: 'scanning', label: 'Crawling internal pages (GET)…', url: finalUrl, progress: 85, ts: now() });
    const seen = new Set([base.pathname]);
    const queue = [];
    try {
      const re = /href=["']([^"'#]+)["']/gi;
      let m;
      while ((m = re.exec(body)) && queue.length < 8) {
        try {
          const u = new URL(m[1], base);
          if (u.origin !== base.origin || seen.has(u.pathname)) continue;
          if (/^mailto:|^tel:/i.test(m[1])) continue;
          seen.add(u.pathname);
          queue.push(u.toString());
        } catch { /* ignore */ }
      }
    } catch { /* ignore */ }
    for (const u of queue.slice(0, 2)) {
      if (outOfBudget()) break;
      try {
        const { resp: r2 } = await liteFetch(u, { timeoutMs: 10000 });
        stats.pages += 1;
        pushStats();
        h.log('ok', `Crawl: ${moduleShortUrl(u)} → HTTP ${r2.status}`);
        if (r2.status >= 500) {
          pushIssue('critical', 'network-5xx', `HTTP ${r2.status} on ${moduleShortUrl(u)}`, `${u} answered HTTP ${r2.status}.`, u);
        }
      } catch (e) {
        stats.pages += 1;
        pushIssue('critical', 'unreachable', `Internal page unreachable — ${moduleShortUrl(u)}`, `${u}\n\n${e && e.message ? e.message : String(e)}`, u);
      }
    }
  }

  pushStats();
  h.activity({ step: 'done', label: 'Lite HTTP scan finished', url: finalUrl, progress: 100, ts: now() });
  const durationSec = Math.max(1, Math.round((now() - startedAt) / 1000));
  return {
    target,
    mode,
    viewport: 'Lite HTTP',
    stats: { ...stats, pass: Math.max(0, stats.pages - failedPages.size) },
    issues: issues.map((i) => ({ ...i, screenshotData: null })),
    durationSec,
    aborted: h.shouldStop(),
    engine: 'lite-http',
    liteReason: reason
  };
}

/* first SQL signature (mirrors the browser engine's firstMatch helper) */
function firstSqlSig(m) {
  return m ? m[0] : 'database error pattern';
}

/* ------------------------------------------------------------------ */
/*  ScanCoordinator — singleton Durable Object                          */
/* ------------------------------------------------------------------ */

export class ScanCoordinator {
  constructor(state, env) {
    this.env = env;
    this.clients = new Set();
    this.st = {
      status: 'idle',
      target: '',
      mode: null,
      viewportMode: null,
      targetType: 'web',
      startedAt: null,
      finishedAt: null,
      stats: { pages: 0, pass: 0, warn: 0, error: 0, clicks: 0 },
      issues: [],
      logs: [],
      lastFrame: null,
      activity: null,
      found: [],
      lastReport: null
    };
    this.stopRequested = false;
  }

  log(level, msg) {
    const entry = { id: crypto.randomUUID(), ts: now(), level, msg };
    this.st.logs.push(entry);
    if (this.st.logs.length > 300) this.st.logs.splice(0, this.st.logs.length - 300);
    this.broadcast('log', entry);
  }

  broadcast(event, data) {
    const payload = sseEvent(event, data);
    for (const push of this.clients) {
      try {
        push(payload);
      } catch {
        this.clients.delete(push);
      }
    }
  }

  snapshot() {
    return {
      status: this.st.status,
      target: this.st.target,
      mode: this.st.mode,
      viewportMode: this.st.viewportMode,
      targetType: this.st.targetType,
      startedAt: this.st.startedAt,
      finishedAt: this.st.finishedAt,
      stats: this.st.stats,
      issues: this.st.issues,
      logCount: this.st.logs.length,
      lastFrame: this.st.lastFrame,
      activity: this.st.activity,
      found: this.st.found.slice(0, 30)
    };
  }

  handlers() {
    return {
      log: (level, msg) => this.log(level, msg),
      issue: (issue) => {
        this.st.issues.unshift(issue);
        if (this.st.issues.length > MAX_ISSUES) this.st.issues.length = MAX_ISSUES;
        this.broadcast('issue', issue);
      },
      stats: (s) => {
        this.st.stats = s;
        this.broadcast('stats', s);
      },
      frame: (f) => {
        this.st.lastFrame = f;
        this.broadcast('frame', f);
      },
      found: (f) => {
        this.st.found.unshift(f);
        if (this.st.found.length > 40) this.st.found.length = 40;
        this.broadcast('found', f);
      },
      activity: (a) => {
        this.st.activity = a;
        this.broadcast('activity', a);
      },
      status: (s) => this.broadcast('status', s),
      shouldStop: () => this.stopRequested
    };
  }

  /* Dev-Mode technical report (parity with server.js /api/dev-report) */
  devReport() {
    const issues = this.st.issues || [];
    const endpoints = issues
      .filter((i) => ['network-5xx', 'network-4xx', 'network-fail', 'slow', 'unreachable'].includes(i.type))
      .map((i) => ({ severity: i.severity, type: i.type, title: i.title, url: i.url, detail: i.detail, ts: i.ts }));
    const consoleLines = issues
      .filter((i) => i.type === 'console' || i.type === 'pageerror')
      .map((i) => ({ severity: i.severity, title: i.title, tail: i.consoleTail || [], url: i.url }));
    const reproSteps = issues.slice(0, 10).map((i, idx) => ({
      n: idx + 1,
      title: i.title,
      steps: `1. Open ${i.url || this.st.target}\n2. Reproduce: ${i.detail || i.title}\n3. Expected: no error — actual: ${i.type}.`
    }));
    return {
      targetType: this.st.targetType,
      mode: this.st.mode,
      target: this.st.target,
      stats: this.st.stats,
      generatedAt: this.st.finishedAt || now(),
      endpoints,
      consoleLines,
      deviceLogs: [],
      canaryTrace: [],
      chaosTrace: [],
      reproSteps
    };
  }

  async fetch(request) {
    const u = new URL(request.url);
    const path = u.pathname.replace(/^.*\/api/, '/api'); // tolerate stub-prefixed URLs

    /* ---------- SSE: live feed ---------- */
    if (path === '/api/events') {
      const stream = new ReadableStream({
        start: (controller) => {
          const push = (s) => {
            try {
              controller.enqueue(enc.encode(s));
            } catch {
              /* client gone */
            }
          };
          push(sseEvent('state', this.snapshot()));
          for (const entry of this.st.logs.slice(-100)) push(sseEvent('log', entry));
          if (this.st.lastFrame) push(sseEvent('frame', this.st.lastFrame));
          if (this.st.activity) push(sseEvent('activity', this.st.activity));
          for (const f of [...this.st.found].reverse()) push(sseEvent('found', f));
          this.clients.add(push);
          push(sseEvent('status', { status: this.st.status, startedAt: this.st.startedAt, finishedAt: this.st.finishedAt, summary: null }));
          /* keepalive loop — runs while the client stays connected */
          (async () => {
            for (let i = 0; i < 240 && !request.signal?.aborted; i++) {
              await sleep(15000);
              push(': keepalive\n\n');
            }
            this.clients.delete(push);
            try {
              controller.close();
            } catch { /* already closed */ }
          })();
        }
      });
      return new Response(stream, {
        headers: {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-cache, no-transform',
          'X-Accel-Buffering': 'no'
        }
      });
    }

    /* ---------- start a run (guarded upstream) ---------- */
    if (path === '/api/start' && request.method === 'POST') {
      if (this.st.status === 'running') {
        return Response.json({ error: 'A test is already running — wait for it to finish or press Stop.', code: 'SCAN_IN_PROGRESS' }, { status: 409 });
      }
      let body = {};
      try {
        body = await request.json();
      } catch { /* ignore */ }
      const target = String(body.url || '').trim();
      const mode = ['smoke', 'chaos', 'security'].includes(String(body.mode || '').toLowerCase())
        ? String(body.mode).toLowerCase()
        : 'smoke';
      const viewportMode = String(body.viewportMode || 'desktop').toLowerCase();
      const probesOn = body.active_probes_enabled === true;
      const consentOn = body.ownership_consent_accepted === true;

      /* reset run state */
      this.stopRequested = false;
      this.st.status = 'running';
      this.st.target = target;
      this.st.mode = mode;
      this.st.viewportMode = viewportMode;
      this.st.targetType = 'web';
      this.st.startedAt = now();
      this.st.finishedAt = null;
      this.st.stats = { pages: 0, pass: 0, warn: 0, error: 0, clicks: 0 };
      this.st.issues = [];
      this.st.found = [];
      this.st.activity = null;
      /* keep lastFrame so reconnecting clients see the previous view until the new one loads */

      this.log('info', `Start requested: ${target} — mode ${mode}, viewport ${viewportMode}`);
      this.broadcast('status', { status: 'running', target, mode, viewportMode, startedAt: this.st.startedAt, targetType: 'web' });
      this.broadcast('stats', this.st.stats);

      if (!this.env.BROWSER) {
        /* No BROWSER binding (or local dev): skip straight to the Lite HTTP
           engine instead of failing the run — Browser Rendering requires the
           Workers Paid plan, the Lite engine keeps every Start Test working. */
        this.log(
          'warn',
          'Browser Rendering binding (BROWSER) is not available — running the Lite HTTP engine. Enable the Workers Paid plan for the full browser engine (CCTV, element discovery, chaos clicks).'
        );
      }

      const h = this.handlers();
      const scanOpts = { target, mode, viewportMode, credentials: body.credentials || null, probesOn, consentOn };
      let report;
      try {
        report = await withTimeout(
          this.env.BROWSER ? runScan(this.env, h, scanOpts) : runLiteScan(this.env, h, scanOpts, 'Browser Rendering binding (BROWSER) is not configured on this Worker.'),
          SCAN_HARD_MS,
          'scan'
        );
      } catch (e) {
        const msg = `Scan failed: ${e && e.message ? e.message : e}`;
        this.log('error', msg);
        this.st.status = 'error';
        this.st.finishedAt = now();
        this.broadcast('stats', this.st.stats);
        this.broadcast('status', { status: 'error', finishedAt: this.st.finishedAt, summary: null });
        return Response.json({ error: msg, code: 'SCAN_FAILED' }, { status: 500 });
      }

      this.st.finishedAt = now();
      this.st.status = report.aborted ? 'idle' : 'done';
      this.st.lastReport = { ...report, generatedAt: this.st.finishedAt };
      const summary = {
        ...report.stats,
        issues: (report.stats.warn || 0) + (report.stats.error || 0),
        durationSec: report.durationSec,
        aborted: report.aborted
      };
      this.broadcast('stats', this.st.stats);
      this.broadcast('status', { status: this.st.status, finishedAt: this.st.finishedAt, summary });
      this.log(
        report.aborted ? 'warn' : 'ok',
        report.aborted
          ? 'Run stopped by user.'
          : `Run finished in ${report.durationSec}s — engine: ${report.engine === 'lite-http' ? 'Lite HTTP (no browser)' : 'Browser Rendering'} — ${report.stats.pages} page(s), ${report.stats.error} critical, ${report.stats.warn} warning.`
      );
      return Response.json({ ok: true, target, mode, report });
    }

    /* ---------- stop ---------- */
    if (path === '/api/stop' && request.method === 'POST') {
      if (this.st.status === 'running') {
        this.stopRequested = true;
        this.log('warn', 'Stop requested — aborting the current scan…');
      }
      return Response.json({ ok: true, status: this.st.status });
    }

    /* ---------- dev-mode technical report ---------- */
    if (path === '/api/dev-report' && request.method === 'GET') {
      if (!this.st.lastReport) {
        return Response.json({ error: 'No test results yet — run a test first.' }, { status: 404 });
      }
      return Response.json(this.devReport());
    }

    /* ---------- last report (JSON) ---------- */
    if (path === '/api/report' && request.method === 'GET') {
      if (!this.st.lastReport) return Response.json({ error: 'No test results yet.' }, { status: 404 });
      return Response.json(this.st.lastReport);
    }

    return Response.json({ error: 'Not found.' }, { status: 404 });
  }
}
