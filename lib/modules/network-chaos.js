/* ------------------------------------------------------------------ */
/*  Module 2a: Network Chaos — MitM fault injection via Mockttp        */
/* ------------------------------------------------------------------ */
/*  Starts a local Mockttp proxy that the test browser (Playwright)    */
/*  or the test device/emulator (Appium) points at, and arms fault     */
/*  rules that fire exactly when the app SUBMITS data:                 */
/*                                                                     */
/*    fault: '503'   → HTTP 503 Service Unavailable                    */
/*    fault: '504'   → HTTP 504 Gateway Timeout                        */
/*    fault: 'reset' → raw TCP connection reset (socket cut)           */
/*    fault: 'stall' → server never answers (client hangs)             */
/*    fault: 'corrupt-json' → the real response is forwarded, but any  */
/*       2xx application/json body is replaced with                    */
/*       {"data":null,"corrupted":true} at HTTP 200 — does the          */
/*       frontend crash / white-screen on corrupt success JSON?        */
/*                                                                     */
/*  Scope: same-origin POST/PUT/PATCH (save/submit) requests by        */
/*  default, or an explicit list of URL patterns. `failCount` controls */
/*  how many matching requests get faulted before the rule goes quiet  */
/*  (Mockttp `.times(n)` completion checker).                          */
/*                                                                     */
/*  All traffic is recorded through `thenPassThrough({ beforeRequest })`*/
/*  — the official capture hook that receives the full request incl.   */
/*  body — so the canary tracker can correlate save payloads on mobile */
/*  where Playwright listeners are not available.                      */
/*                                                                     */
/*  HTTPS: Chromium is launched with --ignore-certificate-errors when  */
/*  the proxy is active; the Android device must trust Mockttp's user  */
/*  CA (Android < 7 apps default-trust it; document for newer apps).   */
/*                                                                     */
/*  This module is 100% additive: when not armed, no proxy is started  */
/*  and the existing runner behavior is byte-for-byte unchanged.       */
/* ------------------------------------------------------------------ */

import crypto from 'node:crypto';
import http from 'node:http';

/* lazy import keeps the app runnable even if mockttp is not installed */
async function loadMockttp() {
  try {
    return await import('mockttp');
  } catch {
    throw new Error(
      'The "mockttp" package is not installed. Run: npm install mockttp'
    );
  }
}

const DEFAULT_PORT_RANGE = { startPort: 47100, endPort: 47199 };

const escapeRegExp = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class NetworkChaos {
  constructor(techLog, log = () => {}) {
    this.techLog = techLog || null;
    this.log = log;
    this.server = null;
    this.port = null;
    this.armed = false;
    this.fault = null; // '503' | '504' | 'reset' | 'stall' | 'corrupt-json'
    this.failCount = 2;
    this.hits = []; // { ts, method, url, fault, status }
    this.captured = []; // every request seen while the proxy is up (canary correlation)
    this._id = crypto.randomUUID().slice(0, 8);
  }

  /* techLog must NEVER be able to break fault injection */
  _tlog(kind, severity, text, meta) {
    try {
      if (this.techLog && typeof this.techLog.add === 'function') this.techLog.add(kind, severity, text, meta);
    } catch {}
  }

  get running() {
    return Boolean(this.server && this.port);
  }

  get proxyUrl() {
    return this.running ? `http://127.0.0.1:${this.port}` : null;
  }

  async _record(req) {
    try {
      let bodyText = '';
      try {
        if (req && req.body) {
          /* Mockttp v3 body API is async (getText); older shapes kept for safety */
          if (typeof req.body.getText === 'function') bodyText = await req.body.getText();
          else if (req.body.text) bodyText = String(req.body.text);
          else if (req.body.buffer) bodyText = String(req.body.buffer);
        }
      } catch {}
      this.captured.push({
        ts: Date.now(),
        method: req.method,
        url: req.url,
        bodyText: String(bodyText).slice(0, 8000)
      });
      if (this.captured.length > 500) this.captured.shift();
    } catch {}
  }

  /**
   * Start the MitM proxy in capture/passthrough mode (no faults armed yet).
   */
  async start() {
    if (this.running) return this.proxyUrl;
    const { getLocal } = await loadMockttp();
    this.server = getLocal({ debug: false });
    await this.server.start(DEFAULT_PORT_RANGE);
    this.port = this.server.port;
    this.hits = [];
    this.captured = [];
    /* catch-all: forward everything untouched, recording each request.
       beforeRequest gets the CompletedRequest (with body) BEFORE forwarding. */
    await this.server.forAnyRequest().thenPassThrough({
      beforeRequest: (req) => this._record(req)
    });
    this.log(`Network-chaos proxy listening on 127.0.0.1:${this.port} (capture mode, no faults armed yet)`);
    return this.proxyUrl;
  }

  /**
   * Arm a fault rule. Called right before a submit is clicked so the
   * very next save/submit call(s) get the configured failure.
   * @param {{ fault:'503'|'504'|'reset'|'stall'|'corrupt-json', patterns?: string[], failCount?: number, origin?: string }} cfg
   */
  async arm(cfg = {}) {
    if (!this.running) await this.start();
    const fault = ['503', '504', 'reset', 'stall', 'corrupt-json'].includes(cfg.fault) ? cfg.fault : '503';
    this.fault = fault;
    this.failCount = Math.max(1, Number(cfg.failCount) || 2);
    this.hits = [];

    /* build the URL matcher: explicit patterns win, else same-origin scope */
    const extra = (cfg.patterns || []).filter(Boolean);
    let matcher;
    if (extra.length) {
      matcher = new RegExp(extra.map(escapeRegExp).join('|'), 'i');
    } else if (cfg.origin) {
      matcher = new RegExp('^' + escapeRegExp(cfg.origin), 'i');
    } else {
      matcher = undefined; // any save call (mobile: origin unknown in advance)
    }

    const ruleCb = async (req) => {
      const rec = {
        ts: Date.now(),
        method: req.method,
        url: req.url,
        fault,
        status: fault === 'reset' ? 'connection-reset' : fault === 'stall' ? 'timeout' : Number(fault)
      };
      this.hits.push(rec);
      await this._record(req);
      this._tlog('network-chaos', 'critical', `${fault} fault injected on ${req.method} ${req.url}`, rec);
      this.log(`CHAOS-NET: ${fault} fault injected into ${req.method} ${shortUrl(req.url)} (${this.hits.length}/${this.failCount})`);
      if (fault === 'reset') return 'reset'; // raw TCP RST — the socket is cut mid-flight
      if (fault === 'stall') {
        // never answer until long after any sane client timeout → the app hangs on the request
        await new Promise((r) => setTimeout(r, 45000)).catch(() => {});
        return 'close';
      }
      return {
        statusCode: Number(fault),
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          error: 'service_unavailable',
          message: 'AsaveGuard chaos simulation: backend unavailable',
          code: Number(fault)
        })
      };
    };

    /* rebuild a clean rule set: dispose any previous fault rules so re-arming
       with a different fault type (or a second save-cycle) can never leave
       stale rules active, then re-add capture + the new fault rules */
    this.server.reset();
    await this.server.forAnyRequest().thenPassThrough({
      beforeRequest: (req) => this._record(req)
    });
    /* `.times(failCount)` = fault exactly the first N matching save calls,
       then the rule goes quiet and the pass-through below takes over */
    if (fault === 'corrupt-json') {
      /* forward the request to the real backend, then rewrite the RESPONSE:
         2xx application/json bodies become {"data":null,"corrupted":true}
         at HTTP 200 — the client sees "success" with a broken payload. */
      for (const verb of ['forPost', 'forPut', 'forPatch']) {
        await this.server[verb](matcher).times(this.failCount).thenPassThrough({
          beforeRequest: (req) => this._record(req),
          beforeResponse: (res, req) => this._corruptJsonResponse(res, req)
        });
      }
    } else {
      for (const verb of ['forPost', 'forPut', 'forPatch']) {
        await this.server[verb](matcher).times(this.failCount).thenCallback(ruleCb);
      }
    }
    /* Mockttp activates freshly added rules lazily — the first request after
       arming can still hit the old rule set. Fire a harmless priming GET
       through the proxy (it never matches the save-verb rules, so the fault
       budget stays intact) to activate the new rules immediately. */
    await this._primeRules();
    this.armed = true;
    this._tlog('network-chaos', 'info', `Fault rule armed: ${fault} on next ${this.failCount} save/submit requests`, {
      fault,
      failCount: this.failCount,
      matcher: matcher ? String(matcher) : 'any save call'
    });
    return true;
  }

  /**
   * corrupt-json fault: replace the body of a successful JSON response with
   * {"data":null,"corrupted":true} at HTTP 200. Non-JSON responses and real
   * error statuses (4xx/5xx) pass through untouched — this fault must look
   * like "success with a broken payload", not like a broken backend.
   * Returns void (no override) when the response should stay as-is.
   */
  async _corruptJsonResponse(res, req) {
    try {
      const hdr = res.headers || {};
      const ctype = String(hdr['content-type'] || hdr['Content-Type'] || '');
      if (!/application\/json/i.test(ctype)) return; // leave HTML/text/streams alone
      if (!(res.statusCode >= 200 && res.statusCode < 300) || res.statusCode === 204) return;

      /* decode (gzip/br) only to LOG what was replaced — the returned body
         itself is sent uncompressed with content-encoding removed */
      let original = '';
      try {
        original = ((await res.body.getDecodedBuffer()) || Buffer.alloc(0)).toString('utf8').slice(0, 500);
      } catch {}

      const body = JSON.stringify({ data: null, corrupted: true });
      const headers = { ...hdr };
      delete headers['content-encoding']; // payload is now plain UTF-8
      delete headers['transfer-encoding']; // the rewritten body is framed by the content-length below
      delete headers['keep-alive'];
      headers['content-type'] = 'application/json; charset=utf-8';
      headers['content-length'] = String(Buffer.byteLength(body));

      const rec = { ts: Date.now(), method: req ? req.method : '?', url: req ? req.url : res.url, fault: 'corrupt-json', status: 200, original: original.slice(0, 200) };
      this.hits.push(rec);
      this._tlog('network-chaos', 'critical', `corrupt-json fault: HTTP ${res.statusCode} JSON body from ${req ? req.method : ''} ${req ? req.url : ''} replaced with {"data":null,"corrupted":true} at HTTP 200`, rec);
      this.log(`CHAOS-NET: corrupt-json injected into ${req ? `${req.method} ${shortUrl(req.url)}` : 'response'} — HTTP 200 + {"data":null,"corrupted":true} (${this.hits.length}/${this.failCount})`);
      return { statusCode: 200, headers, body };
    } catch {
      return; // never let the corruption hook break the passthrough
    }
  }

  /** Fire one harmless GET through the proxy so freshly armed rules activate. */
  async _primeRules() {
    await new Promise((resolve) => {
      try {
        const req = http.get(
          { host: '127.0.0.1', port: this.port, path: 'http://127.0.0.1:9/__asv_prime', headers: { host: '127.0.0.1' } },
          (res) => {
            res.resume();
            res.on('end', resolve);
            res.on('error', resolve);
          }
        );
        req.on('error', resolve);
        req.setTimeout(1500, () => {
          req.destroy();
          resolve();
        });
      } catch {
        resolve();
      }
    });
  }

  /** Latest intercepted request whose body contains one of the canary tokens. */
  findCanaryRequest(tokens) {
    for (let i = this.captured.length - 1; i >= 0; i--) {
      const r = this.captured[i];
      if (/^(POST|PUT|PATCH)$/i.test(r.method || '') && tokens.some((t) => r.bodyText && r.bodyText.includes(t))) return r;
    }
    return null;
  }

  async stop() {
    this.armed = false;
    if (this.server) {
      try {
        await this.server.stop();
      } catch {}
      this.server = null;
      this.port = null;
      this.log('Network-chaos proxy stopped.');
    }
  }
}

function shortUrl(u) {
  try {
    const p = new URL(u);
    return p.host + (p.pathname === '/' ? '' : p.pathname.slice(0, 40));
  } catch {
    return String(u).slice(0, 60);
  }
}

/* ---------------- adb / device proxy helpers (mobile side) ---------------- */

/**
 * Point an Android device/emulator at the proxy (global http_proxy setting)
 * and give back an undo function. hostForDevice defaults to 10.0.2.2 (the
 * host loopback from an Android emulator); override for real devices.
 */
export async function attachAndroidProxy(driver, proxyUrl, techLog, log = () => {}, hostForDevice) {
  const host = hostForDevice || process.env.DEVICE_PROXY_HOST || '10.0.2.2';
  const u = new URL(proxyUrl);
  const target = `${host}:${u.port}`;
  const setProxy = (value) =>
    driver.execute('mobile: shell', {
      command: 'settings',
      args: value ? ['put', 'global', 'http_proxy', value] : ['put', 'global', 'http_proxy', ':0']
    });
  await setProxy(target);
  if (techLog) techLog.info('mobile', `Device HTTP proxy set to ${target}`);
  log(`Device proxy → ${target}`);
  return async () => {
    try {
      await setProxy(null);
      if (techLog) techLog.info('mobile', 'Device HTTP proxy cleared');
      log('Device proxy cleared.');
    } catch {}
  };
}
