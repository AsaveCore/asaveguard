/* ------------------------------------------------------------------ */
/*  Module 3: Canary Tracker — End-to-End Data-Flow Verification       */
/* ------------------------------------------------------------------ */
/*  Answers the classic "the data doesn't know where it went" bug:     */
/*                                                                     */
/*    Input UI → Network request payload (200/201) → Read-back check   */
/*                                                                     */
/*  The bot fills every form field with a UNIQUE canary token,         */
/*  submits, correlates the outgoing HTTP request(s) that actually     */
/*  carry the tokens, then hard-reloads the app and verifies the       */
/*  data survived. Reports:                                            */
/*                                                                     */
/*  • save-failure      — submit request failed (4xx/5xx/faulted) and  */
/*                        the UI showed no friendly error              */
/*  • silent-data-loss  — the save call returned 2xx but the canary    */
/*                        is GONE after reload  → CRITICAL             */
/*  • ui-hang           — submit spinner/loading for ≥10s with no      */
/*                        result and no error → CRITICAL               */
/*  • canary-ok         — full happy path verified (logged, no issue)  */
/*                                                                     */
/*  ANTI FALSE-POSITIVE (write-only endpoints): submissions handed to  */
/*  external lead/message services (Formspree, Web3Forms, EmailJS,     */
/*  Getform, …) or /contact /feedback /subscribe /newsletter paths     */
/*  are NEVER read back by the app — a missing canary after reload     */
/*  there is expected, not a bug. For those endpoints the read-back    */
/*  verification is skipped and the verdict is instead: HTTP 2xx + a   */
/*  visible success confirmation on screen → PASSED (no issue).        */
/*                                                                     */
/*  OPTIONAL VERIFICATION URL: the user may point the read-back at a   */
/*  different page (e.g. /dashboard/orders). If the canary is not on   */
/*  the form page after the reload, that URL is opened and scanned     */
/*  before any silent-data-loss verdict is made.                       */
/*                                                                     */
/*  ADDITIVE: this module is only invoked when explicitly enabled      */
/*  (chaos mode canary-cycle option, or after fault injection). The    */
/*  legacy chaos form fuzzer keeps working exactly as before.          */
/* ------------------------------------------------------------------ */

const CANARY_PREFIX = 'ASV-CAN';
const SPINNER_SEL = [
  '[aria-busy="true"]',
  '.spinner',
  '.loading',
  '.loader',
  '[class*="spinner" i]',
  '[class*="loading" i]',
  '[class*="loader" i]',
  '.animate-spin'
].join(', ');
const ERROR_FEEDBACK_SEL = [
  '[role="alert"]',
  '.error',
  '.alert',
  '.toast',
  '.notification',
  '[class*="error" i]',
  '[class*="invalid" i]',
  '[class*="warning" i]',
  '[class*="toast" i]',
  '[class*="notif" i]'
].join(', ');

/* ---------------- write-only / external lead-form endpoints ---------------- */
/*  Services that accept a submission and NEVER expose the stored data       */
/*  back to the app (lead capture, contact/mailers). A missing canary        */
/*  after reload is EXPECTED there — reporting it as Silent Data Loss is     */
/*  a false positive. The verdict for these is HTTP 2xx + on-screen          */
/*  success confirmation instead.                                            */

const WRITE_ONLY_HOSTS = [
  'formspree.io',
  'web3forms.com',
  'emailjs.com',
  'getform.io',
  'formsubmit.co',
  'formcarry.com',
  'usebasin.com',
  'basin.io'
];
const WRITE_ONLY_PATH_RE = /\/(contact|feedback|subscribe|newsletter)(\/|$|\?|#)/i;

/** True when the save endpoint is a write-only / external lead service. */
export function isWriteOnlyEndpoint(url) {
  try {
    const u = new URL(url);
    const host = (u.hostname || '').toLowerCase();
    const writeHost = WRITE_ONLY_HOSTS.some((h) => host === h || host.endsWith('.' + h));
    const writePath = WRITE_ONLY_PATH_RE.test(u.pathname || '/') || WRITE_ONLY_PATH_RE.test(u.search || '');
    return writeHost || writePath;
  } catch {
    return false;
  }
}

/**
 * Look for a visible success confirmation on screen (toast, thank-you
 * message, status element, …). Used for write-only endpoints where the
 * server response is the only durable proof of the save.
 * Returns { selHit, textHit, any } — never throws.
 */
async function screenHasSuccessConfirmation(page) {
  return page
    .evaluate(() => {
      const vis = (el) => {
        if (!el) return false;
        const r = el.getBoundingClientRect();
        if (r.width < 2 || r.height < 2) return false;
        const s = getComputedStyle(el);
        return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0;
      };
      const selHit = Array.from(
        document.querySelectorAll(
          '[role="status"], .success, [class*="success" i], [class*="thank" i], [class*="toast" i], [class*="notif" i]'
        )
      ).some(vis);
      const re =
        /(thank you|thanks for|terima kasih|successfully|success|message sent|email sent|form sent|berhasil|terkirim|terima email|we'?ll (be in touch|get back)|we will (be in touch|get back)|has been (sent|received)|was (sent|received)|subscribed|subscription confirmed|submission confirmed|confirmation)/i;
      const textHit = Array.from(document.querySelectorAll('p, h1, h2, h3, h4, h5, span, div, li')).some((el) => {
        if (!vis(el)) return false;
        const t = (el.textContent || '').trim();
        return t.length > 0 && t.length <= 160 && re.test(t);
      });
      return { selHit, textHit, any: selHit || textHit };
    })
    .catch(() => ({ selHit: false, textHit: false, any: false }));
}

/** Resolve the user's optional verification URL (relative → absolute). */
function resolveVerifyUrl(v, base) {
  const s = String(v || '').trim();
  if (!s) return null;
  try {
    return new URL(s, base).toString();
  } catch {
    return null;
  }
}
function makeCanary() {
  return `${CANARY_PREFIX}-${Math.random().toString(36).slice(2, 8)}`.toUpperCase();
}

function shortUrl(u) {
  try {
    const p = new URL(u);
    return p.host + (p.pathname === '/' ? '' : p.pathname.slice(0, 48));
  } catch {
    return String(u).slice(0, 60);
  }
}

const NOT_FUZZABLE = ['submit', 'button', 'checkbox', 'radio', 'file', 'hidden', 'image', 'reset'];

/* ---------------- submit UI-hang detector (web) ---------------- */

/**
 * Watch the page for `holdMs` after a submit: if a visible spinner/loading
 * element stays on screen the whole time (or appears within it and never
 * clears) without navigation or any error/feedback element, report a hang.
 * Returns { hung, spinnerSeen, ms, detail }.
 */
export async function detectSubmitHang(page, { holdMs = 10000, pollMs = 1000 } = {}) {
  const started = Date.now();
  const startUrl = page.url();
  let spinnerFrames = 0;
  let checks = 0;
  let navigated = false;

  while (Date.now() - started < holdMs) {
    await page.waitForTimeout(pollMs).catch(() => {});
    try {
      navigated = navigated || page.url() !== startUrl;
    } catch {}
    const st = await page
      .evaluate(
        ({ SPINNER_SEL, ERROR_FEEDBACK_SEL }) => {
          const vis = (el) => {
            if (!el) return false;
            const r = el.getBoundingClientRect();
            if (r.width < 2 || r.height < 2) return false;
            const s = getComputedStyle(el);
            return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) !== 0;
          };
          const anySpinner = Array.from(document.querySelectorAll(SPINNER_SEL)).some(vis);
          const anyError = Array.from(document.querySelectorAll(ERROR_FEEDBACK_SEL)).some(vis);
          /* a button stuck in disabled+loading state also counts as a busy signal */
          const busyBtn = Array.from(document.querySelectorAll('button')).some(
            (b) => b.disabled && /\b(loading|saving|busy)\b/i.test(`${b.className} ${b.getAttribute('aria-busy') || ''}`)
          );
          return { anySpinner: anySpinner || busyBtn, anyError };
        },
        { SPINNER_SEL, ERROR_FEEDBACK_SEL }
      )
      .catch(() => null);
    if (!st) break; // page navigated/closed mid-watch
    checks++;
    if (st.anySpinner && !st.anyError) spinnerFrames++;
  }

  const hung = checks >= 3 && spinnerFrames >= Math.floor(checks * 0.8) && !navigated;
  return {
    hung,
    spinnerSeen: spinnerFrames > 0,
    ms: Date.now() - started,
    detail: spinnerFrames
      ? `loading indicator visible during ${spinnerFrames}/${checks} checks over ${(holdMs / 1000).toFixed(0)}s`
      : `no loading indicator, no navigation for ${(holdMs / 1000).toFixed(0)}s`
  };
}

/* ---------------- canary save-cycle (web) ---------------- */

/**
 * Fill one visible form with canary tokens, submit it, correlate the
 * network request that carried the tokens, reload, and verify read-back.
 *
 * @param {object} p
 * @param {import('./runner.js').QARunner} p.runner  live QARunner (log/addIssue/handlers)
 * @param {import('playwright').Page} p.page
 * @param {string} p.pageUrl
 * @param {{ techLog?: any, netChaos?: any, faults?: string|null, verifyUrl?: string|null }} p.opts
 */
export async function runWebSaveCycle({ runner, page, pageUrl, opts = {} }) {
  const tech = opts.techLog || null;
  const netChaos = opts.netChaos || null;
  const viewport = page.viewportSize() ? `${page.viewportSize().width}px` : 'Desktop 1440px';

  runner.emitActivity('canary', 'Canary: data-flow save-cycle test…', pageUrl);
  runner.log('info', `CANARY: save-cycle test on ${shortUrl(pageUrl)} — fill → submit → reload → verify`);

  /* 1. find a fuzzable form */
  const formLoc = page.locator('form:visible').first();
  if (!(await formLoc.count().catch(() => 0))) {
    runner.log('info', 'CANARY: no visible form on this page — save-cycle skipped.');
    return null;
  }
  const fieldLocs = formLoc.locator('input:visible, textarea:visible');
  const n = Math.min(await fieldLocs.count().catch(() => 0), 12);
  const fields = [];
  for (let i = 0; i < n; i++) {
    const el = fieldLocs.nth(i);
    const type = ((await el.getAttribute('type').catch(() => null)) || 'text').toLowerCase();
    if (!NOT_FUZZABLE.includes(type)) fields.push({ el, type, idx: fields.length });
  }
  if (!fields.length) {
    runner.log('info', 'CANARY: form has no text inputs (button-only form) — save-cycle skipped.');
    return null;
  }

  /* 2. unique canary per field. Numeric/date fields get a numeric/date value
        instead of a token (a token is not valid input there), so read-back
        verification only asserts the token-backed fields. */
  const canaries = fields.map((f) => ({ ...f, token: `${makeCanary()}-${f.idx + 1}` }));
  const valFor = (c) => {
    if (c.type === 'email') return `${c.token.toLowerCase()}@canary.test`;
    if (c.type === 'number') return String(1000 + c.idx);
    if (/date/i.test(c.type)) return '2026-01-01';
    return c.token;
  };
  const tokens = canaries.filter((c) => valFor(c) === c.token).map((c) => c.token);
  if (!tokens.length) {
    runner.log('info', 'CANARY: form only has numeric/date fields — no token-backed canary to verify, save-cycle skipped.');
    return null;
  }
  if (tech) tech.info('canary', `Canary tokens generated for ${tokens.length} fields @ ${shortUrl(pageUrl)}`, { tokens });

  /* 3. correlate outgoing requests carrying the canary */
  const saveCalls = []; // { url, method, status, ok, faulted }
  let sawFault = null;
  const onResponse = async (res) => {
    try {
      const req = res.request();
      if (!/^(POST|PUT|PATCH)$/i.test(req.method())) return;
      let body = '';
      try {
        body = req.postData() || '';
      } catch {}
      if (!tokens.some((t) => body.includes(t))) return;
      const status = res.status();
      const rec = { url: res.url(), method: req.method(), status, ok: status >= 200 && status < 300 };
      saveCalls.push(rec);
      if (tech)
        tech.add(
          'canary',
          rec.ok ? 'info' : 'critical',
          `Save call ${rec.method} ${shortUrl(rec.url)} → HTTP ${status} (canary in payload)`,
          rec
        );
      runner.log(rec.ok ? 'ok' : 'error', `${rec.ok ? '✓' : '✗'} CANARY: save request ${rec.method} ${shortUrl(rec.url)} → HTTP ${status}`);
    } catch {}
  };
  const onRequestFailed = (req) => {
    try {
      if (!/^(POST|PUT|PATCH)$/i.test(req.method())) return;
      const body = req.postData() || '';
      if (!tokens.some((t) => body.includes(t))) return;
      const err = (req.failure() && req.failure().errorText) || 'connection failed';
      saveCalls.push({ url: req.url(), method: req.method(), status: 0, ok: false, faulted: err });
      sawFault = err;
      if (tech)
        tech.crit('canary', `Save call ${req.method()} ${shortUrl(req.url())} FAILED at network level (${err})`, {
          url: req.url()
        });
      runner.log('error', `✗ CANARY: save request ${req.method()} ${shortUrl(req.url())} failed outright (${err})`);
    } catch {}
  };
  page.on('response', onResponse);
  page.on('requestfailed', onRequestFailed);

  try {
    /* 4. arm network fault if configured (fires on the NEXT save call) */
    if (netChaos && opts.faults && opts.faults !== 'off') {
      await netChaos.arm({ fault: opts.faults, origin: (() => { try { return new URL(pageUrl).origin; } catch { return null; } })() });
    }

    /* 5. fill canary values */
    for (const c of canaries) {
      try {
        await c.el.fill(valFor(c), { timeout: 2500 });
      } catch {}
    }
    const submitBtn = formLoc.locator('button[type=submit], input[type=submit], button:not([type]):visible').first();
    runner.log('info', `CANARY: submitting with ${tokens.length} canary tokens…`);
    if (await submitBtn.count().catch(() => 0)) await submitBtn.click({ timeout: 4000 }).catch(() => {});
    else await formLoc.locator('input, textarea').first().press('Enter', { timeout: 3000 }).catch(() => {});

    /* 6. give the app time to react, then check for a stuck UI */
    await page.waitForTimeout(2500);
    const hang = await detectSubmitHang(page, { holdMs: 10000 });
    if (hang.hung) {
      runner.addIssue(
        {
          severity: 'critical',
          type: 'ui-hang',
          title: 'UI hangs after Save: loading indicator never finishes (10s+)',
          detail: `After submitting the form at ${pageUrl} the loading state stayed on screen for over 10 seconds with no success feedback and no error message (${hang.detail}). The user is left staring at an infinite spinner.`,
          url: pageUrl,
          viewport,
          monitor: null,
          dedupeExtra: 'canary-hang'
        },
        page
      );
    }

    /* 7. friendly-error check when the save call failed (incl. injected faults) */
    const failedCall = saveCalls.find((c) => !c.ok);
    if (failedCall || sawFault) {
      const friendly = await page
        .evaluate((SEL) => Array.from(document.querySelectorAll(SEL)).some((el) => {
          const r = el.getBoundingClientRect();
          return r.width > 0 && r.height > 0;
        }), ERROR_FEEDBACK_SEL)
        .catch(() => false);
      if (!friendly) {
        runner.addIssue(
          {
            severity: 'warning',
            type: 'save-failure',
            title: `Save failed (${failedCall ? `HTTP ${failedCall.status}` : sawFault}) with no friendly error shown`,
            detail: `The submit call ${failedCall ? `${failedCall.method} ${shortUrl(failedCall.url)} → HTTP ${failedCall.status}` : `died at the network level (${sawFault})`} but the UI gave the user no visible error, toast or alert. Silent failure — users will think their data was saved.`,
            url: pageUrl,
            viewport,
            monitor: null,
            dedupeExtra: `save-fail|${failedCall ? failedCall.status : sawFault}`
          },
          page
        );
      } else {
        runner.log('ok', '✓ CANARY: the app showed a friendly error after the failed save. Nice!');
      }
    }

    /* 7b. ANTI FALSE-POSITIVE — write-only / external lead endpoints.
       These services accept the submission but never hand the data back to
       the app, so a missing canary after reload is expected, NOT a bug.
       Verdict here: HTTP 2xx + visible success confirmation → PASSED. */
    const okCall = saveCalls.find((c) => c.ok);
    const writeOnly = Boolean(okCall && isWriteOnlyEndpoint(okCall.url));
    if (okCall && writeOnly) {
      runner.log(
        'info',
        `CANARY: ${shortUrl(okCall.url)} is a write-only / external lead endpoint (${okCall.method} → HTTP ${okCall.status}) — read-back verification is not applicable. Checking the on-screen success confirmation instead.`
      );
      runner.emitActivity('canary', 'Canary: write-only endpoint — checking success confirmation…', pageUrl);
      await page.waitForTimeout(1500); // let any success toast / thank-you UI animate in
      const conf = await screenHasSuccessConfirmation(page);
      if (conf.any) {
        runner.log(
          'ok',
          `✓ CANARY PASSED (write-only): HTTP ${okCall.status} → ${okCall.method} ${shortUrl(okCall.url)}, success confirmation visible on screen. No read-back needed — this is not silent data loss.`
        );
        if (tech)
          tech.info(
            'canary',
            `Write-only endpoint verified: HTTP ${okCall.status} + visible success confirmation (read-back skipped)`,
            { url: okCall.url, selHit: conf.selHit, textHit: conf.textHit }
          );
      } else {
        runner.log(
          'warn',
          `CANARY (write-only): HTTP ${okCall.status} accepted by ${shortUrl(okCall.url)} but no visible success confirmation appeared. Logged as a UX warning — NOT silent data loss (the data was handed to an external service).`
        );
        runner.addIssue(
          {
            severity: 'warning',
            type: 'save-failure',
            title: `Lead form accepted (HTTP ${okCall.status}) but showed no success confirmation`,
            detail: `The form at ${pageUrl} was delivered to the external write-only service ${shortUrl(okCall.url)} and the server answered HTTP ${okCall.status}. But the screen showed no success toast, thank-you message or status element, so users cannot tell whether the submission worked. (Read-back verification is not applicable for write-only endpoints, so this is not a data-loss issue.)`,
            url: pageUrl,
            viewport,
            monitor: null,
            dedupeExtra: 'writeonly-no-confirm'
          },
          page
        );
        if (tech)
          tech.add(
            'canary',
            'warn',
            `Write-only endpoint: HTTP ${okCall.status} but no visible success confirmation`,
            { url: okCall.url }
          );
      }
      return { tokens, saveCalls, domHasCanary: [], writeOnly: true, verdict: conf.any ? 'passed' : 'no-confirmation' };
    }

    /* 8. HARD RELOAD → read-back verification */
    runner.log('info', 'CANARY: hard-reloading the page to verify the data really persisted…');
    runner.emitActivity('canary', 'Canary: reloading to verify saved data…', pageUrl);
    await page.reload({ waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
    await runner.settle(page, 600);
    await runner.captureFrame(page, true);

    const scanForCanaries = (pg, toks) =>
      pg.evaluate((toks2) => {
        const hay = `${document.body ? document.body.innerText : ''}\n${Array.from(
          document.querySelectorAll('input, textarea')
        )
          .map((i) => `${i.value || ''}`)
          .join('\n')}`;
        return toks2.filter((t) => hay.includes(t));
      }, toks);

    let domHasCanary = await scanForCanaries(page, tokens).catch(() => []);

    /* 8b. OPTIONAL VERIFICATION URL — if the user pointed the read-back at a
       different page (e.g. /dashboard/orders) and the canary is not on the
       form page, open that URL and scan it before any loss verdict. */
    let verifyChecked = null;
    const verifyDest = resolveVerifyUrl(opts.verifyUrl, pageUrl);
    if (domHasCanary.length === 0 && verifyDest) {
      runner.log('info', `CANARY: no canary on the form page — checking the verification URL ${shortUrl(verifyDest)}…`);
      runner.emitActivity('canary', `Canary: verifying saved data at ${shortUrl(verifyDest)}…`, verifyDest);
      await page.goto(verifyDest, { waitUntil: 'domcontentloaded', timeout: 20000 }).catch(() => {});
      await runner.settle(page, 600);
      await runner.captureFrame(page, true);
      const foundThere = await scanForCanaries(page, tokens).catch(() => []);
      verifyChecked = { url: verifyDest, found: foundThere.length };
      if (foundThere.length) domHasCanary.push(...foundThere);
      runner.log(
        foundThere.length ? 'ok' : 'warn',
        foundThere.length
          ? `✓ CANARY: ${foundThere.length}/${tokens.length} canary values found on the verification URL ${shortUrl(verifyDest)}.`
          : `CANARY: none of the canary values appear on the verification URL ${shortUrl(verifyDest)} either.`
      );
    } else if (opts.verifyUrl && !verifyDest) {
      runner.log('warn', `CANARY: could not parse the verification URL "${opts.verifyUrl}" — read-back stays on the same page.`);
    }

    if (okCall && domHasCanary.length === 0) {
      runner.addIssue(
        {
          severity: 'critical',
          type: 'silent-data-loss',
          title: `Silent Data Loss: HTTP ${okCall.status} save, but the data is gone after reload`,
          detail: `The form at ${pageUrl} sent the canary payload to ${okCall.method} ${shortUrl(okCall.url)} and the server answered HTTP ${okCall.status} (success). But after a hard reload NONE of the ${tokens.length} canary values appear anywhere on the page${verifyChecked ? `, and the verification URL ${shortUrl(verifyChecked.url)} does not contain them either` : ''}. The data only lived in RAM/state — it was never truly persisted (or is never read back). Canary tokens: ${tokens.join(', ')}.`,
          url: pageUrl,
          viewport,
          monitor: null,
          dedupeExtra: 'silent-loss'
        },
        page
      );
    } else if (okCall && domHasCanary.length === tokens.length) {
      runner.log(
        'ok',
        `✓ CANARY: full data-flow verified — Input UI → HTTP ${okCall.status} (${shortUrl(okCall.url)}) → read-back OK${verifyChecked ? ` via verification URL ${shortUrl(verifyChecked.url)}` : ''}.`
      );
      if (tech)
        tech.info('canary', 'Full data-flow verified: UI → request(2xx) → read-back OK', {
          tokens: tokens.length,
          viaVerifyUrl: verifyChecked ? verifyChecked.url : null
        });
    } else if (okCall && domHasCanary.length > 0) {
      runner.log(
        'warn',
        `CANARY: partial read-back — ${domHasCanary.length}/${tokens.length} canary values survived the reload${verifyChecked ? ' (incl. verification URL)' : ''}.`
      );
      runner.addIssue(
        {
          severity: 'warning',
          type: 'silent-data-loss',
          title: `Partial data loss: only ${domHasCanary.length}/${tokens.length} fields survived the reload`,
          detail: `After the reload only some canary values (${domHasCanary.join(', ')}) are visible${verifyChecked ? ` (checked on the form page and the verification URL ${shortUrl(verifyChecked.url)})` : ` on ${pageUrl}`}. Missing: ${tokens.filter((t) => !domHasCanary.includes(t)).join(', ')}. Some fields of the saved record are dropped or not read back.`,
          url: pageUrl,
          viewport,
          monitor: null,
          dedupeExtra: 'partial-loss'
        },
        page
      );
    } else if (!saveCalls.length) {
      runner.log(
        'warn',
        'CANARY: no outgoing save request carrying the canary was observed — the form probably does not submit anywhere (or validation blocked it).'
      );
    }

    return { tokens, saveCalls, domHasCanary, verifyChecked: verifyChecked ? verifyChecked.url : null };
  } finally {
    page.off('response', onResponse);
    page.off('requestfailed', onRequestFailed);
  }
}
