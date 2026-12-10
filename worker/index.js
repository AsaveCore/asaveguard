/* ==================================================================== */
/*  AsaveGuard — Cloudflare Workers Edition (Phase 2: live engine)      */
/*                                                                      */
/*  Serves the built React UI (dist/) as static assets and implements   */
/*  the dashboard API surface the SPA expects:                          */
/*                                                                      */
/*    GET  /api/trial            licensing + plan badge (anon or user)  */
/*    GET  /api/auth/check       session check (always 200)             */
/*    POST /api/login            password sign-in (env credentials)     */
/*    POST /api/logout           clears the session cookie              */
/*    GET  /api/events           SSE live feed (scan DO: frames/logs)   */
/*    POST /api/start            shield + audit + quota → real scan     */
/*                               (Browser Rendering Durable Object)     */
/*    POST /api/stop             aborts the running scan                */
/*    POST /api/explain-report   rule-based plain-language summary      */
/*    GET  /api/dev-report       Dev Mode technical report (scan DO)    */
/*    GET  /api/report.pdf       PDF report of the last run (worker/pdf.js) */
/*    POST /api/billing/request  upgrade request → payments table        */
/*    GET  /api/billing/request   pending upgrade request (modal reopen) */
/*    POST /api/assistant        local knowledge-base assistant EN/ID   */
/*    GET  /api/mobile/devices   Appium probe (not available here)      */
/*    POST /api/mobile/app       native module placeholder              */
/*    GET  /api/dev/overview     Dev Console metric cards (ADMIN ONLY)  */
/*    GET  /api/dev/payments     Dev Console: upgrade requests (ADMIN)  */
/*    POST /api/dev/approve-payment  activate Pro for a ref code (ADMIN)*/
/*    GET  /api/dev/users        Dev Console: Free vs Pro list (ADMIN)  */
/*    GET  /api/dev/audit-logs   Dev Console: 50 latest scans (ADMIN)   */
/*    GET  /api/auth/google|github     → OAuth sign-in                   */
/*        (direct: wrangler secrets · or via the Supabase OAuth bridge)  */
/*                                                                      */
/*  Sessions are stateless HMAC tokens (no KV required); trial counters */
/*  use Workers KV when the optional KV binding is configured, and fall */
/*  back to per-isolate memory otherwise.                               */
/*                                                                      */
/*  LOGIN GATE: everything except the sign-in surface (/api/trial,      */
/*  /api/auth/*, /api/login, /api/logout) and the landing/login pages   */
/*  requires a valid session — /app and all other endpoints answer 401  */
/*  or redirect to /login for anonymous visitors. No anonymous access.  */
/*                                                                      */
/*  The scan engine runs inside the ScanCoordinator Durable Object      */
/*  (worker/scan-do.js): Cloudflare Browser Rendering headless Chromium */
/*  + live SSE fan-out — see wrangler.toml [browser] + [durable_objects].*/
/* ==================================================================== */

/* Security Compliance Shield — shared forbidden-target list (the same
   module the dashboard pre-check uses, so frontend & backend never drift). */
import { findForbiddenTarget } from '../src/lib/blocked-targets.js';

/* PDF report builder for GET /api/report.pdf — pure JS, base-14 fonts. */
import { buildPdfReport, pdfFilename } from './pdf.js';

/* Real-AI provider chain for /api/explain-report & /api/assistant
   (Gemini → OpenAI-compatible, wrangler secrets and/or the AI Settings
   the user saves in the UI — with a graceful rule-based fallback). */
import { aiChat, extractJson } from './ai.js';

/* Scan engine + SSE coordinator — the class MUST be exported from this
   entry module for wrangler to register the Durable Object binding. */
export { ScanCoordinator } from './scan-do.js';

const SESSION_COOKIE = 'asvg_session';
const DEVICE_COOKIE = 'asvg_dev';
const SESSION_TTL = 7 * 24 * 3600; // seconds
const OAUTH_STATE_COOKIE = 'asvg_oauth';
const OAUTH_STATE_TTL_S = 600; // CSRF state cookie — 10 minutes

const VIP_EMAILS_DEFAULT = [
  'payshermann12@gmail.com',
  'payshermann26@gmail.com',
  'pay.shermann.ps@gmail.com',
  'orcap180@gmail.com'
];

/* Dev accounts (owner/team) — bypass the "don't scan this app" guard and
   implicitly VIP. Extend via the DEV_EMAILS env var (comma-separated). */
const DEV_EMAILS_DEFAULT = VIP_EMAILS_DEFAULT;

/* Avatars are small base64 data URLs only — anything else is rejected. */
const AVATAR_RE = /^data:image\/(?:png|jpe?g|webp|gif);base64,[A-Za-z0-9+\/=]+$/;
const AVATAR_MAX_LEN = 200_000;

/* Free-run quota granted ONCE per physical device (FingerprintJS device_id):
   switching accounts on the same device can never mint a new free quota. */
const DEVICE_ID_RE = /^[!-~]{8,200}$/; // printable ASCII, 8–200 chars

/* ---- billing (upgrade) plans — Workers edition pricing ----------------
   monthly : Rp 100.000 → 100 AI test runs / month (Rp 1.000 / run)
   yearly  : Rp 900.000 → 100 AI test runs / month (total 1.200 / year) */
const PLAN_AMOUNTS = { monthly: 100000, yearly: 900000 };

/* 8-character payment reference code — unambiguous alphabet (no 0/O, 1/I)
   so the admin can read it out loud over WhatsApp without confusion. */
const REF_ALPHABET = 'ABCDEFGHJKMNPQRSTUVWXYZ23456789';
function makeReferenceCode() {
  const bytes = new Uint8Array(8);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => REF_ALPHABET[b % REF_ALPHABET.length]).join('');
}

/* Origins allowed to call the device-quota endpoint cross-origin (CORS).
   Same-origin SPA requests never need it, but Android WebView builds and
   local dev servers do — anything outside this list is refused. */
const CORS_EXTRA_ORIGINS = new Set([
  'http://localhost:5173',
  'http://127.0.0.1:5173',
  'http://localhost:4173',
  'http://127.0.0.1:4173',
  'http://localhost:3000'
]);

function corsOrigin(request, cfg) {
  const origin = String(request.headers.get('Origin') || '').replace(/\/+$/, '');
  if (!origin) return null; // same-origin / curl — no CORS headers needed
  if (cfg.PUBLIC_ORIGIN && origin === String(cfg.PUBLIC_ORIGIN).replace(/\/+$/, '')) return origin;
  try { if (origin === new URL(request.url).origin) return origin; } catch { /* ignore */ }
  if (CORS_EXTRA_ORIGINS.has(origin)) return origin;
  return null; // unknown origin → no CORS headers (browser will block)
}

const corsHeaders = (origin) => ({
  'Access-Control-Allow-Origin': origin,
  'Access-Control-Allow-Credentials': 'true',
  'Access-Control-Allow-Methods': 'POST, OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization',
  'Access-Control-Max-Age': '600',
  Vary: 'Origin'
});

/* device type from the raw User-Agent — binary per spec, the full UA is
   stored server-side in registered_devices.user_agent for diagnostics */
const deviceTypeFromUA = (ua) => (/android/i.test(String(ua || '')) ? 'android' : 'computer');

/* -------------------------------------------------------------------- */
/*  Small helpers                                                        */
/* -------------------------------------------------------------------- */

const enc = new TextEncoder();

const json = (data, status = 200, headers = {}) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { 'Content-Type': 'application/json; charset=utf-8', ...headers }
  });

const errResp = (message, status = 500, headers = {}) => json({ error: message }, status, headers);

function parseCookies(request) {
  const out = {};
  const raw = request.headers.get('Cookie') || '';
  for (const part of raw.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

const cookieHeader = (name, value, maxAge, httpOnly = true) =>
  `${name}=${encodeURIComponent(value)}; Path=/; Max-Age=${maxAge}; SameSite=Lax; Secure${httpOnly ? '; HttpOnly' : ''}`;

function randomHex(nBytes) {
  const b = new Uint8Array(nBytes);
  crypto.getRandomValues(b);
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}

/* ---- base64url (RFC 4648 §5) for the stateless session token ---- */
const b64url = (buf) =>
  btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');

const b64urlJson = (obj) => b64url(enc.encode(JSON.stringify(obj)));

function b64urlDecodeJson(str) {
  const pad = str.length % 4 ? '='.repeat(4 - (str.length % 4)) : '';
  const b64 = str.replace(/-/g, '+').replace(/_/g, '/') + pad;
  const bin = atob(b64);
  return JSON.parse(new TextDecoder().decode(Uint8Array.from(bin, (c) => c.charCodeAt(0))));
}

async function hmacKey(secret) {
  return crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign', 'verify']);
}

async function hmacSign(key, data) {
  return b64url(await crypto.subtle.sign('HMAC', key, enc.encode(data)));
}

const sigToBytes = (s) => {
  const pad = s.length % 4 ? '='.repeat(4 - (s.length % 4)) : '';
  const bin = atob(s.replace(/-/g, '+').replace(/_/g, '/') + pad);
  return Uint8Array.from(bin, (c) => c.charCodeAt(0));
};

/* -------------------------------------------------------------------- */
/*  Config from env (with fallback-mode parity to the Express server)    */
/* -------------------------------------------------------------------- */

function config(env) {
  return {
    AUTH_USERNAME: env.AUTH_USERNAME || 'admin',
    AUTH_PASSWORD: env.AUTH_PASSWORD || 'asaveguard',
    /* Without an explicit SESSION_SECRET the token key is derived from the
       admin password — fine for evaluation, but set the secret in prod. */
    SESSION_SECRET: env.SESSION_SECRET || `asvg-${env.AUTH_PASSWORD || 'asaveguard'}-hmac`,
    /* Public origin (e.g. https://asaveguard.pundify.tech) for OAuth redirect
       URIs and post-login redirects. Required when the Worker is reached via
       a custom domain / fronting proxy that rewrites the URL to the
       workers.dev hostname — without it the OAuth flow points at the wrong
       host. Set it as a var in wrangler.toml ([vars]). */
    PUBLIC_ORIGIN: env.PUBLIC_ORIGIN || '',
    /* Supabase account store (REST/PostgREST) — accounts live in the same
       app_users table as the Node.js edition. URL is a var; the key is a
       secret (service_role). Absent → the worker keeps its local fallback. */
    SUPABASE: supabaseCfg(env),
    TRIAL_RUNS: Math.max(0, parseInt(env.TRIAL_RUNS || '10', 10) || 10),
    /* free runs granted once per physical device (see user_quotas) */
    FREE_DEVICE_QUOTA: Math.max(0, parseInt(env.DEVICE_FREE_QUOTA || '10', 10) || 10),
    /* Security Compliance Shield (anti-SSRF): localhost / private-IP
       targets stay blocked in production. Set ALLOW_LOCAL_TARGETS="true"
       ONLY in wrangler dev / local testing — never in prod. */
    ALLOW_LOCAL_TARGETS: env.ALLOW_LOCAL_TARGETS === 'true',
    /* Dev accounts: DEV_EMAILS var ∪ default owner list ∪ the primary
       "admin" account (DB or env) — only they may point a test at this
       app itself (hard block for all other accounts, with a warning). */
    DEV: new Set([
      ...DEV_EMAILS_DEFAULT,
      'admin', // primary admin account exists in the DB and/or as the env account
      ...String(env.DEV_EMAILS || '').split(',').map((s) => s.trim().toLowerCase()).filter(Boolean),
      String(env.AUTH_USERNAME || 'admin').trim().toLowerCase()
    ]),
    /* Dev & Admin Console (/dev + /api/dev/*): ONLY the primary admin
       e-mail(s) listed in the ADMIN_EMAIL var/secret may open it — everyone
       else is redirected back to the main page. Comma-separated for teams.
       Set once:  npx wrangler secret put ADMIN_EMAIL   (or [vars] in
       wrangler.toml). Default: the Cloudflare account owner e-mail. */
    ADMIN: new Set(
      String(env.ADMIN_EMAIL || 'orcap180@gmail.com')
        .split(',')
        .map((s) => s.trim().toLowerCase())
        .filter(Boolean)
    ),
    VIP: new Set([...VIP_EMAILS_DEFAULT, ...String(env.VIP_EMAILS || '').split(',').map((s) => s.trim()).filter(Boolean)]),
    /* OAuth 2.0 (Google & GitHub) — enable by setting these as Wrangler
       secrets (npx wrangler secret put GOOGLE_CLIENT_ID …, see
       DEPLOY-CLOUDFLARE.md §5). Redirect URIs to whitelist per provider:
       https://<your-worker-domain>/api/auth/google|github/callback */
    OAUTH: {
      google: {
        id: env.GOOGLE_CLIENT_ID || '',
        secret: env.GOOGLE_CLIENT_SECRET || '',
        authUrl: 'https://accounts.google.com/o/oauth2/v2/auth',
        tokenUrl: 'https://oauth2.googleapis.com/token',
        userUrl: 'https://openidconnect.googleapis.com/v1/userinfo',
        scope: 'openid email profile'
      },
      github: {
        id: env.GITHUB_CLIENT_ID || '',
        secret: env.GITHUB_CLIENT_SECRET || '',
        authUrl: 'https://github.com/login/oauth/authorize',
        tokenUrl: 'https://github.com/login/oauth/access_token',
        userUrl: 'https://api.github.com/user',
        emailsUrl: 'https://api.github.com/user/emails',
        scope: 'read:user user:email'
      }
    }
  };
}

/* -------------------------------------------------------------------- */
/*  Supabase account store (REST/PostgREST over HTTPS — no DB driver)   */
/* -------------------------------------------------------------------- */
/*  Login accounts live in the same public.app_users table the Node.js
    edition uses (docs/supabase-schema.sql + docs/supabase-migration-v3).
    The worker calls database functions (RPC) over HTTPS:
      verify_user_login(p_username, p_password) — bcrypt checked IN the DB
      upsert_oauth_user(p_email, p_name)        — create/update + VIP promo
    Credentials:
      SUPABASE_URL          project URL — [vars] in wrangler.toml (public)
      SUPABASE_SERVICE_KEY  service_role secret — npx wrangler secret put …
    The ANON key is deliberately NOT enough: supabase-schema.sql §12
    revokes anon access to the login functions/tables (anti brute-force),
    so the server-side key must be the service_role key. */
function supabaseCfg(env) {
  const url = String(env.SUPABASE_URL || '').replace(/\/+$/, '');
  const key = String(env.SUPABASE_SERVICE_KEY || env.SUPABASE_ANON_KEY || '').trim();
  if (!url || !key || !/^https?:\/\//.test(url)) return null;
  return { url, key, viaService: Boolean(env.SUPABASE_SERVICE_KEY) };
}

async function sbRpc(sb, fn, args) {
  const res = await fetch(`${sb.url}/rest/v1/rpc/${fn}`, {
    method: 'POST',
    headers: {
      apikey: sb.key,
      Authorization: `Bearer ${sb.key}`,
      'Content-Type': 'application/json',
      Accept: 'application/json'
    },
    body: JSON.stringify(args || {})
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 160);
    const hint =
      !sb.viaService && (res.status === 401 || res.status === 403)
        ? ' — anon key rejected by the DB grants; use SUPABASE_SERVICE_KEY (service_role)'
        : '';
    throw new Error(`Supabase ${fn} → HTTP ${res.status} ${detail}${hint}`);
  }
  return res.json();
}

/* password login — verification happens inside PostgreSQL (bcrypt) → row | null */
async function verifyLoginSb(sb, username, password) {
  const rows = await sbRpc(sb, 'verify_user_login', { p_username: username, p_password: password });
  return Array.isArray(rows) && rows.length ? rows[0] : null;
}

/* PostgREST table helper — for operations that do not fit a stored RPC.
   `prefer` overrides the default Prefer header (e.g. 'resolution=merge-duplicates'
   for upsert-by-PK inserts used by the Dev Console REST fallback). */
async function sbRest(sb, path, { method = 'GET', body = null, prefer = null } = {}) {
  const res = await fetch(`${sb.url}/rest/v1/${path}`, {
    method,
    headers: {
      apikey: sb.key,
      Authorization: `Bearer ${sb.key}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
      Prefer: prefer || 'return=representation'
    },
    body: body === null ? undefined : JSON.stringify(body)
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 160);
    throw new Error(`Supabase REST ${method} /${path.split('?')[0]} → HTTP ${res.status} ${detail}`);
  }
  const text = (await res.text().catch(() => '')).trim();
  return text ? JSON.parse(text) : [];
}

/* Exact row count via PostgREST `Prefer: count=exact` (Content-Range header)
   — used by the Dev Console overview cards without fetching every row. */
async function sbCount(sb, path) {
  const res = await fetch(`${sb.url}/rest/v1/${path}`, {
    headers: {
      apikey: sb.key,
      Authorization: `Bearer ${sb.key}`,
      Accept: 'application/json',
      Prefer: 'count=exact',
      Range: '0-0'
    }
  });
  if (!res.ok) {
    const detail = (await res.text().catch(() => '')).slice(0, 160);
    throw new Error(`Supabase COUNT /${path.split('?')[0]} → HTTP ${res.status} ${detail}`);
  }
  const range = res.headers.get('content-range') || '';
  const m = range.match(/\/(\d+)\s*$/);
  return m ? parseInt(m[1], 10) : 0;
}

/* ---- Security Audit Log: append-only compliance trail (migration v6) ----
   Every /api/start call writes one row BEFORE the scan pipeline runs:
   who (user/e-mail/device), from where (IP/UA), what (target/mode) and
   whether active probes + ownership consent were involved. Best-effort:
   a missing/unreachable table only warns (fail-open for passive scans) —
   the 403 rules (blacklist, consent) still run first, independent of DB. */
async function insertScanAudit(sb, rec) {
  if (!sb) return false;
  try {
    await sbRest(sb, 'scan_audit_logs', { method: 'POST', body: rec });
    return true;
  } catch (e) {
    const msg = String(e && e.message ? e.message : e);
    if (msg.includes('42P01')) {
      log('warn', 'audit: scan_audit_logs missing — run docs/supabase-migration-v6-scan-audit-logs.sql');
    } else {
      log('warn', `audit: insert failed: ${msg.slice(0, 120)}`);
    }
    return false;
  }
}

/* -------------------------------------------------------------------- */
/*  Device-quota KV fallback — used while migration v4 is not applied    */
/*  (claim_device_quota RPC missing OR service_role privileges missing). */
/*  Same semantics as the RPC, stored in the KV namespace:               */
/*    devq:dev:<device_id>  → device record (first account wins)         */
/*    devq:user:<username>  → { quota, device_id, status }               */
/*  KV is eventually consistent (≤60s across isolates) — acceptable for  */
/*  a per-device anti-abuse grant; the DB path above stays authoritative */
/*  the moment the migration is applied.                                 */
/* -------------------------------------------------------------------- */

const DEVQ_DEV_KEY = (id) => `devq:dev:${id}`;
const DEVQ_USER_KEY = (u) => `devq:user:${u}`;

async function kvClaimDeviceQuota(st, { username, userId, email, deviceId, deviceType, ip, ua, freeQuota, isVip }) {
  const nowMs = Date.now();
  const mail = String(email || '').toLowerCase();
  const devKey = DEVQ_DEV_KEY(deviceId);
  let dev = null;
  try {
    dev = JSON.parse((await st.get(devKey)) || 'null');
  } catch {
    dev = null;
  }
  let newDevice = false;
  if (!dev || typeof dev !== 'object') {
    newDevice = true;
    dev = { first_user_id: userId, first_email: mail, first_seen: nowMs, claims: 0 };
  }
  dev.claims = (dev.claims || 0) + 1;
  dev.last_seen = nowMs;
  dev.last_user_id = userId;
  dev.last_email = mail;
  dev.device_type = deviceType || 'computer';
  if (ip) dev.ip = String(ip).slice(0, 60);
  if (ua) dev.ua = String(ua).slice(0, 300);
  await st.put(devKey, JSON.stringify(dev));

  const userKey = DEVQ_USER_KEY(username);
  let q = null;
  try {
    q = JSON.parse((await st.get(userKey)) || 'null');
  } catch {
    q = null;
  }

  /* VIP/dev: record the device for statistics, never touch the quota */
  if (isVip) {
    return {
      status: 'ok',
      quota: q && Number.isFinite(q.quota) ? q.quota : 0,
      device_bound: false,
      unlimited: true,
      new_device: newDevice,
      message: 'Akun VIP/dev — unlimited, bebas perangkat'
    };
  }

  /* device is new OR belongs to this account → grant/keep the free quota */
  const owned = !dev.first_user_id || dev.first_user_id === userId;
  if (owned) {
    const quota = Math.max(q && Number.isFinite(q.quota) ? q.quota : 0, freeQuota);
    await st.put(userKey, JSON.stringify({ quota, device_id: deviceId, status: 'active', granted_at: (q && q.granted_at) || nowMs, updated_at: nowMs }));
    return {
      status: 'ok',
      quota,
      device_bound: false,
      unlimited: false,
      new_device: newDevice,
      message: newDevice ? 'Perangkat baru didaftarkan — kuota gratis diberikan' : 'Perangkat milik akun ini — kuota tetap'
    };
  }

  /* device already used by ANOTHER account → zero + deny (anti-abuse) */
  await st.put(userKey, JSON.stringify({ quota: 0, device_id: deviceId, status: 'denied', granted_at: null, updated_at: nowMs }));
  return {
    status: 'denied',
    quota: 0,
    device_bound: true,
    unlimited: false,
    new_device: newDevice,
    message: 'Perangkat ini sudah pernah dipakai akun lain — kuota gratis dinonaktifkan untuk akun ini di perangkat ini.'
  };
}

/* read path (trialInfo): mirror of the get_device_quota RPC on KV */
async function kvDeviceQuotaRead(st, username) {
  try {
    const q = JSON.parse((await st.get(DEVQ_USER_KEY(username))) || 'null');
    if (q && Number.isFinite(q.quota)) return { quota: q.quota, denied: String(q.status) === 'denied' };
  } catch {
    /* ignore — fall back to the plain trial counter */
  }
  return null;
}

/* debit path (/api/start): mirror of the consume_device_run RPC on KV */
async function kvDebitDeviceRun(st, username) {
  try {
    const userKey = DEVQ_USER_KEY(username);
    const q = JSON.parse((await st.get(userKey)) || 'null');
    if (q && Number.isFinite(q.quota)) {
      q.quota = Math.max(0, q.quota - 1);
      q.updated_at = Date.now();
      await st.put(userKey, JSON.stringify(q));
      return true;
    }
  } catch {
    /* ignore */
  }
  return false;
}

/* create-or-update an OAuth account by email (VIP promo included) → row.
   Implemented over PostgREST instead of the upsert_oauth_user() RPC — the
   migration-v3 function declares `returns table (email text, …)` whose
   out-parameters collide with the app_users columns (SQLSTATE 42702,
   ambiguous reference). The REST path below does the same job: lookup by
   e-mail, unique username on first sight (base, base-2, base-3 …) and VIP
   promotion when the address is listed in public.vip_emails. */
async function upsertOauthUserSb(sb, email, name) {
  const mail = String(email || '').toLowerCase().trim();
  if (!mail || !mail.includes('@')) throw new Error('invalid email');
  const existing = await sbRest(sb, `app_users?select=id,username,email,plan,runs_used&email=eq.${encodeURIComponent(mail)}`);
  let user = Array.isArray(existing) && existing.length ? existing[0] : null;
  if (user) {
    const patch = { last_login_at: new Date().toISOString() };
    if (name) patch.display_name = name;
    const updated = await sbRest(sb, `app_users?id=eq.${user.id}`, { method: 'PATCH', body: patch });
    if (Array.isArray(updated) && updated[0]) user = updated[0];
  } else {
    const base = (mail.split('@')[0] || 'user').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 24) || 'user';
    let username = base;
    for (let n = 2; n <= 200; n++) {
      const clash = await sbRest(sb, `app_users?select=username&username=eq.${encodeURIComponent(username)}`);
      if (!Array.isArray(clash) || !clash.length) break;
      username = `${base}-${n}`.slice(0, 32);
    }
    const ins = await sbRest(sb, 'app_users', {
      method: 'POST',
      body: { username, email: mail, display_name: name || null, plan: 'trial' }
    });
    user = Array.isArray(ins) ? ins[0] : ins;
    if (!user || !user.id) throw new Error('insert app_users returned no row');
  }
  if (user.plan !== 'vip') {
    const vip = await sbRest(sb, `vip_emails?select=email&email=eq.${encodeURIComponent(mail)}`);
    if (Array.isArray(vip) && vip.length) {
      const upd = await sbRest(sb, `app_users?id=eq.${user.id}`, { method: 'PATCH', body: { plan: 'vip' } });
      if (Array.isArray(upd) && upd[0]) user = upd[0];
      else user.plan = 'vip';
    }
  }
  return user;
}

/* -------------------------------------------------------------------- */
/*  Key-value store: Workers KV when bound, else in-memory (per isolate) */
/* -------------------------------------------------------------------- */

/* -------------------------------------------------------------------- */
/*  Per-account activity history (KV) — private to the signed-in user,   */
/*  rolling 30-day retention: old entries pruned on every write and the  */
/*  key itself expires 30 days after the last write. No public endpoint, */
/*  no cross-user reads — the log can never leak to another account.     */
/* -------------------------------------------------------------------- */

const ACT_RETENTION_DAYS = 30;
const ACT_MAX_ENTRIES = 200;
const actKey = (u) => `activity:${String(u || '').toLowerCase()}`;

async function readActLog(st, username) {
  let arr = [];
  try {
    const raw = st ? await st.get(actKey(username)) : null;
    arr = raw ? JSON.parse(raw) : [];
  } catch {
    arr = [];
  }
  if (!Array.isArray(arr)) arr = [];
  const cutoff = Date.now() - ACT_RETENTION_DAYS * 24 * 3600 * 1000;
  return arr.filter((e) => e && Number.isFinite(e.t) && e.t >= cutoff);
}

async function appendActLog(st, username, action, detail = null) {
  try {
    if (!st || !st.persistent || !username) return; // memory fallback — history off
    const entries = await readActLog(st, username);
    entries.push({
      t: Date.now(),
      a: String(action || 'activity'),
      d: detail == null || detail === '' ? null : String(detail).slice(0, 200)
    });
    while (entries.length > ACT_MAX_ENTRIES) entries.shift();
    await st.put(actKey(username), JSON.stringify(entries), ACT_RETENTION_DAYS * 24 * 3600);
  } catch (e) {
    log('warn', `activity log write failed: ${e && e.message ? e.message : e}`);
  }
}

/* Protected targets — AsaveGuard itself ONLY, by exact full hostname:
   the production host, the app's own workers.dev deployment host, the
   host serving this request and PUBLIC_ORIGIN. Every other *.workers.dev
   (including the user's other projects), *.pages.dev, *.vercel.app and
   *.netlify.app is whitelisted by the shield and fully scannable.
   Regular accounts get a hard block + warning; DEV accounts bypass. */
const PROTECTED_HOSTS = new Set([
  'asaveguard.pundify.tech',
  'asaveguard.orcap180.workers.dev' // the app's own Workers deployment
]);
function isProtectedTarget(cfg, request, raw) {
  const t = String(raw || '').trim().toLowerCase();
  if (!t) return false;
  let host = '';
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(t) ? t : `http://${t}`).hostname;
  } catch {
    return false;
  }
  if (!host) return false;
  const hosts = new Set(PROTECTED_HOSTS);
  try { hosts.add(new URL(request.url).hostname); } catch { /* ignore */ }
  if (cfg.PUBLIC_ORIGIN) {
    try { hosts.add(new URL(cfg.PUBLIC_ORIGIN).hostname); } catch { /* ignore */ }
  }
  return hosts.has(host);
}

/* Dev check for a session — the d flag is minted into the token at login
   time; the username fallback covers sessions issued before the flag. */
const isDevSession = (cfg, session) =>
  Boolean(session && (session.d === 1 || cfg.DEV.has(String(session.u || '').toLowerCase())));

function store(env) {
  if (env.KV && typeof env.KV.get === 'function') {
    return {
      persistent: true,
      get: async (k) => env.KV.get(k),
      /* ttlSeconds falsy → key never expires (avatars); numeric → TTL */
      put: async (k, v, ttlSeconds = 90 * 24 * 3600) =>
        env.KV.put(k, String(v), ttlSeconds ? { expirationTtl: Math.max(60, ttlSeconds) } : {}),
      del: async (k) => env.KV.delete(k)
    };
  }
  const mem = (globalThis.__ASVG_KV__ ||= new Map());
  return {
    persistent: false,
    get: async (k) => mem.get(k) ?? null,
    put: async (k, v) => void mem.set(k, String(v)),
    del: async (k) => void mem.delete(k)
  };
}

/* -------------------------------------------------------------------- */
/*  OAuth 2.0 accounts (Google & GitHub)                                 */
/* -------------------------------------------------------------------- */

const oauthEnabled = (cfg, k) => Boolean(cfg.OAUTH[k].id && cfg.OAUTH[k].secret);

/* OAuth via the Supabase bridge — borrows the provider clients registered in
   the Supabase Auth dashboard (Auth → Providers), available whenever the
   Supabase account store is configured, so the buttons work even without
   the direct *_CLIENT_ID / *_CLIENT_SECRET secrets. */
const oauthBridgeReady = (cfg) => Boolean(cfg.SUPABASE);

/* Public origin for OAuth redirect URIs — reverse-proxy aware.
   Priority: PUBLIC_ORIGIN var → x-forwarded-host/proto headers (set by the
   fronting proxy) → the actual request URL. Never falls back to localhost. */
function publicOrigin(request, url, cfg) {
  if (cfg.PUBLIC_ORIGIN) return String(cfg.PUBLIC_ORIGIN).replace(/\/+$/, '');
  const xfHost = String(request.headers.get('x-forwarded-host') || '').split(',')[0].trim();
  if (xfHost) {
    const xfProto = String(request.headers.get('x-forwarded-proto') || 'https').split(',')[0].trim();
    return `${xfProto}://${xfHost}`;
  }
  return url.origin;
}

/* Registry in KV (persistent) or isolate memory: one stable username per
   email, VIP emails auto-promoted — parity with the Node.js edition. */
async function upsertOauthUser(st, cfg, { email, name }) {
  const mail = String(email || '').toLowerCase();
  const mapKey = `oauth:user:${mail}`;
  let username = await st.get(mapKey);
  if (!username) {
    const base =
      String(name || mail.split('@')[0])
        .toLowerCase()
        .replace(/[^a-z0-9._-]+/g, '-')
        .replace(/^-+|-+$/g, '')
        .slice(0, 24) || 'user';
    username = base;
    for (let n = 2; n <= 51; n++) {
      const owner = await st.get(`oauth:username:${username}`);
      if (!owner || owner === mail) break;
      username = `${base}-${n}`;
    }
    await st.put(`oauth:username:${username}`, mail);
    await st.put(mapKey, username);
  }
  const plan = cfg.VIP.has(mail) ? 'vip' : 'trial';
  return { username, email: mail, plan };
}

/* -------------------------------------------------------------------- */
/*  Stateless session tokens: v1.<payload>.<hmac>                        */
/* -------------------------------------------------------------------- */

async function createSessionToken(cfg, username, plan, dev = false, admin = false) {
  const key = await hmacKey(cfg.SESSION_SECRET);
  const payload = {
    u: username,
    p: plan,
    d: dev ? 1 : 0,
    a: admin ? 1 : 0, // Dev & Admin Console flag (ADMIN_EMAIL match)
    iat: Date.now(),
    exp: Date.now() + SESSION_TTL * 1000
  };
  const body = b64urlJson(payload);
  const sig = await hmacSign(key, body);
  return `v1.${body}.${sig}`;
}

/* ---- Strict Admin Guard (Dev & Admin Console) ------------------------
   /dev and every /api/dev/* endpoint answer ONLY to the primary admin
   e-mail (ADMIN_EMAIL var/secret). The flag is minted into the session
   token at login time (a=1); sessions issued before the flag existed get
   a one-time DB lookup (username → app_users.email) cached for an hour
   in KV. DB failure fails CLOSED (admin temporarily locked out). */
async function isAdminSession(cfg, st, session) {
  if (!session) return false;
  if (session.a === 1) return true;
  const u = String(session.u || '').toLowerCase();
  if (!u || !cfg.SUPABASE) return false;
  try {
    const cached = await st.get(`adminflag:${u}`);
    if (cached === '1') return true;
    if (cached === '0') return false;
  } catch {
    /* cache unavailable → straight to the DB check */
  }
  let admin = false;
  try {
    const rows = await sbRest(cfg.SUPABASE, `app_users?select=email&username=eq.${encodeURIComponent(session.u)}`);
    const email = Array.isArray(rows) && rows[0] ? String(rows[0].email || '').toLowerCase() : '';
    admin = Boolean(email && cfg.ADMIN.has(email));
  } catch (e) {
    log('warn', `admin guard: lookup failed: ${e && e.message ? e.message : e}`);
    admin = false; // fail closed
  }
  try {
    await st.put(`adminflag:${u}`, admin ? '1' : '0', 3600); // 1-hour cache
  } catch {
    /* non-fatal */
  }
  return admin;
}

/* small helper for the admin email → flag minted at login */
const isAdminEmail = (cfg, email, username) =>
  cfg.ADMIN.has(String(email || '').toLowerCase()) || cfg.ADMIN.has(String(username || '').toLowerCase());

async function readSessionToken(cfg, token) {
  if (!token || !token.startsWith('v1.')) return null;
  const [, body, sig] = token.split('.');
  if (!body || !sig) return null;
  const key = await hmacKey(cfg.SESSION_SECRET);
  const expect = await hmacSign(key, body);
  if (expect.length !== sig.length) return null; // cheap length check before verify
  const ok = await crypto.subtle.verify('HMAC', key, sigToBytes(sig), enc.encode(body));
  if (!ok) return null;
  try {
    const payload = b64urlDecodeJson(body);
    return payload.exp > Date.now() ? payload : null;
  } catch {
    return null;
  }
}

function getSession(request, cfg) {
  const cookies = parseCookies(request);
  let token = cookies[SESSION_COOKIE];
  if (!token) {
    const auth = request.headers.get('Authorization') || '';
    if (auth.startsWith('Bearer ')) token = auth.slice(7).trim();
  }
  return token ? readSessionToken(cfg, token) : Promise.resolve(null);
}

/* -------------------------------------------------------------------- */
/*  Licensing / trial counters                                           */
/* -------------------------------------------------------------------- */

async function trialInfo(request, env, cfg, st) {
  const session = await getSession(request, cfg);
  const cookies = parseCookies(request);
  const devId = cookies[DEVICE_COOKIE] || null;
  const headers = [];

  let finalDevId = devId;
  if (!finalDevId) {
    finalDevId = crypto.randomUUID();
    headers.push(cookieHeader(DEVICE_COOKIE, finalDevId, 365 * 24 * 3600));
  }

  const counterKey = session ? `trial:user:${session.u}` : `trial:dev:${finalDevId}`;
  let used = parseInt((await st.get(counterKey)) || '0', 10) || 0;

  const authenticated = Boolean(session);
  /* Plan refresh: read the CURRENT plan from the DB instead of the stale
     snapshot minted into the session token — an admin approval in the Dev
     Console (approve-payment) activates PRO instantly, no re-login needed.
     Falls back to the token plan when Supabase is off or unreachable. */
  let plan = session ? session.p : 'trial';
  let dbUserId = null;
  if (authenticated && cfg.SUPABASE) {
    try {
      const rows = await sbRest(
        cfg.SUPABASE,
        `app_users?select=id,plan&username=eq.${encodeURIComponent(session.u)}`
      );
      const dbUser = Array.isArray(rows) && rows[0] ? rows[0] : null;
      if (dbUser) {
        dbUserId = dbUser.id || null;
        const dbPlan = String(dbUser.plan || '').toLowerCase();
        if (dbPlan) plan = dbPlan;
      }
    } catch {
      /* DB hiccup → keep the token plan */
    }
  }

  /* Lazy Pro expiry (migration v7): a pro_monthly/pro_yearly subscription
     whose expires_at has passed is downgraded back to the free trial the
     next time this account loads its licensing info. */
  if (authenticated && plan === 'paid' && cfg.SUPABASE) {
    try {
      const rows = await sbRpc(cfg.SUPABASE, 'get_device_quota', { p_username: session.u });
      const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
      const pt = row && row.plan_type ? String(row.plan_type) : '';
      const exp = row && row.expires_at ? Date.parse(row.expires_at) : NaN;
      if (pt.startsWith('pro') && Number.isFinite(exp) && exp < Date.now()) {
        await sbRest(cfg.SUPABASE, `app_users?username=eq.${encodeURIComponent(session.u)}`, {
          method: 'PATCH',
          body: { plan: 'trial' }
        });
        if (dbUserId) {
          await sbRest(cfg.SUPABASE, `user_quotas?user_id=eq.${encodeURIComponent(dbUserId)}`, {
            method: 'PATCH',
            body: { plan_type: 'free' }
          }).catch(() => {});
        }
        plan = 'trial';
        log('ok', `Pro subscription expired → downgraded to trial: ${session.u}`);
      }
    } catch {
      /* migration v7 not applied yet → skip the lazy expiry */
    }
  }

  const unlimited = authenticated && (plan === 'vip' || plan === 'paid');

  /* Device-quota mode (Supabase + migration v4): the signed-in account's
     remaining free runs come from user_quotas — granted once per physical
     device, zeroed when the device was already used by another account.
     Falls back to the KV counter while the migration is not applied yet
     or the database is unreachable (fail-open to the old behaviour). */
  let deviceQuota = null;
  if (authenticated && !unlimited && cfg.SUPABASE) {
    try {
      const rows = await sbRpc(cfg.SUPABASE, 'get_device_quota', { p_username: session.u });
      const row = Array.isArray(rows) && rows[0] ? rows[0] : null;
      if (row && Number.isFinite(parseInt(row.quota, 10))) {
        deviceQuota = { quota: parseInt(row.quota, 10), denied: String(row.status) === 'denied' };
      }
    } catch {
      /* migration v4 not applied yet → read the KV fallback quota written
         by /api/claim-free-quota (same semantics, KV storage) */
      deviceQuota = await kvDeviceQuotaRead(st, session.u);
    }
  }
  let trialLimit = cfg.TRIAL_RUNS;
  if (deviceQuota) {
    trialLimit = cfg.FREE_DEVICE_QUOTA;
    used = Math.max(0, trialLimit - (deviceQuota.denied ? 0 : deviceQuota.quota));
  }
  const remaining = unlimited ? null : Math.max(0, trialLimit - used);

  return {
    info: {
      authenticated,
      anonymous: !authenticated,
      username: session ? session.u : null,
      plan,
      dev: authenticated ? isDevSession(cfg, session) : false,
      admin: authenticated ? await isAdminSession(cfg, st, session) : false,
      unlimited,
      runsUsed: used,
      trialLimit,
      remaining,
      deviceQuota: deviceQuota ? { active: true, denied: deviceQuota.denied } : null,
      providers: {
        google: oauthEnabled(cfg, 'google') || oauthBridgeReady(cfg),
        github: oauthEnabled(cfg, 'github') || oauthBridgeReady(cfg)
      },
      engine: 'workers-phase1'
    },
    headers,
    counterKey
  };
}

/* -------------------------------------------------------------------- */
/*  Live state + SSE — the live feed lives in the ScanCoordinator        */
/*  Durable Object (worker/scan-do.js) so every /api/events client sees  */
/*  the same run regardless of which isolate serves the request.         */
/* -------------------------------------------------------------------- */

const state = (globalThis.__ASVG_STATE__ ||= {
  status: 'idle',
  startedAt: null,
  finishedAt: null,
  target: '',
  stats: { pages: 0, pass: 0, warn: 0, error: 0, clicks: 0 },
  issues: [],
  logs: [] // { ts, level, msg }
});

function log(level, msg) {
  const entry = { ts: Date.now(), level, msg };
  state.logs.push(entry);
  if (state.logs.length > 200) state.logs.splice(0, state.logs.length - 200);
  return entry;
}

/* Singleton scan coordinator stub — one DO instance owns the run state. */
const scanStub = (env) => {
  if (!env.SCAN_COORD || typeof env.SCAN_COORD.idFromName !== 'function') {
    throw new Error('SCAN_COORD binding missing — redeploy with the durable_objects config.');
  }
  return env.SCAN_COORD.get(env.SCAN_COORD.idFromName('scan'));
};

/* -------------------------------------------------------------------- */
/*  Rule-based plain-language summary (EN / ID)                          */
/* -------------------------------------------------------------------- */

function ruleSummary(report, language) {
  const id = language === 'id';
  const warn = report.warningsCount || 0;
  const crit = report.criticalCount || 0;
  const issues = Array.isArray(report.issues) ? report.issues : [];

  const conclusion = id
    ? crit > 0
      ? `Situs Anda masih memiliki ${crit} kesalahan kritis yang perlu segera diperbaiki sebelum dipakai pengunjung.`
      : warn > 0
        ? `Situs Anda berfungsi dengan baik, namun ada ${warn} hal kecil yang sebaiknya dirapikan.`
        : `Kabar baik! Situs Anda dalam kondisi aman dan siap digunakan.`
    : crit > 0
      ? `Your site still has ${crit} critical error(s) that should be fixed before visitors rely on it.`
      : warn > 0
        ? `Your site works well overall, with ${warn} minor issue(s) worth tidying up.`
        : `Good news! Your site looks healthy and ready to use.`;

  const problems = issues
    .slice(0, 5)
    .map((i) => `${i.title || i.type} — ${i.url || ''}`.trim());

  const suggestions = id
    ? [
        'Perbaiki item bertanda ERROR pada Bug Inspector terlebih dahulu.',
        'Uji ulang setelah perbaikan untuk memastikan tidak ada regresi.',
        'Aktifkan HTTPS dan security header standar bila belum ada.',
        'Jalankan Smoke Test rutin setiap kali rilis fitur baru.'
      ]
    : [
        'Fix the ERROR-flagged items in the Bug Inspector first.',
        'Re-run the test after fixing to confirm nothing regressed.',
        'Enable HTTPS and standard security headers if missing.',
        'Run a Smoke Test routinely after each new release.'
      ];

  return {
    conclusion,
    problems,
    suggestions,
    source: 'local',
    language: id ? 'id' : 'en',
    generatedAt: Date.now()
  };
}

/* -------------------------------------------------------------------- */
/*  AI message builders — the Workers-edition port of lib/explainer.js   */
/* -------------------------------------------------------------------- */

function explainSystemPrompt(lang) {
  if (lang === 'id') {
    return (
      'Jelaskan hasil QA test website ini dalam Bahasa Indonesia sehari-hari yang santai dan mudah dipahami orang awam. ' +
      'Bagi menjadi 3 bagian pendek: (1) Kesimpulan Kondisi Web (Aman / Perlu Perbaikan), ' +
      '(2) Masalah Utama yang Ditemukan (jelaskan dampaknya bagi pengguna tanpa jargon teknis berat), ' +
      '(3) Saran Perbaikan Praktis.' +
      '\n\nBalas HANYA dengan JSON valid tanpa teks lain di luar JSON (tanpa markdown fence), persis dengan bentuk ini:' +
      '\n{"conclusion": "kesimpulan 1-2 kalimat tentang kondisi web", "problems": ["maksimal 5 poin"], "suggestions": ["maksimal 5 poin"]}' +
      '\nAturan:' +
      '\n- conclusion: 1-2 kalimat santai, sebutkan apakah web aman dipakai atau perlu perbaikan.' +
      '\n- problems: satu kalimat per poin, sebutkan masalahnya DAN dampak langsungnya bagi pengguna (analogi sehari-hari boleh).' +
      '\n- suggestions: satu kalimat per poin, langkah praktis yang bisa langsung dieksekusi developer, urut dari yang paling penting.' +
      '\n- Hindari jargon teknis berat: katakan "halaman tiba-tiba berhenti", bukan "uncaught exception"; katakan "data gagal dimuat", bukan "HTTP 500".' +
      '\n- Jangan mengarang masalah yang tidak ada di datanya. Kalau semuanya sehat, katakan dengan senang hati.' +
      '\nKEWAJIBAN BAHASA (PRIORITAS TERTINGGI): Tulis SELURUH nilai JSON dalam Bahasa Indonesia yang santai dan benar. ' +
      'Jangan gunakan bahasa Inggris atau bahasa lain. ' +
      'Istilah teknis umum seperti "form", "server", "login", "scroll" boleh dipakai apa adanya.'
    );
  }
  return (
    'Explain this website QA test result in casual, plain everyday English that a non-technical person can easily understand. ' +
    'Split it into 3 short sections: (1) Web Condition Conclusion (Safe / Needs Fixes), ' +
    '(2) Top Issues Found (explain the impact on users without heavy technical jargon), ' +
    '(3) Practical Fix Suggestions.' +
    '\n\nReply ONLY with valid JSON and no other text outside the JSON (no markdown fence), exactly in this shape:' +
    '\n{"conclusion": "1-2 sentence conclusion about the web condition", "problems": ["max 5 points"], "suggestions": ["max 5 points"]}' +
    '\nRules:' +
    '\n- conclusion: 1-2 casual sentences, state whether the web is safe to use or needs fixes.' +
    '\n- problems: one sentence per point, mention the issue AND its direct impact on users (everyday analogies help).' +
    '\n- suggestions: one sentence per point, practical steps a developer can act on right away, ordered from the most important.' +
    '\n- Avoid heavy technical jargon: say "the page suddenly stops", not "uncaught exception"; say "the data failed to load", not "HTTP 500".' +
    '\n- Do not invent problems that are not in the data. If everything is healthy, happily say so.' +
    '\nLANGUAGE REQUIREMENT (HIGHEST PRIORITY): Write the ENTIRE JSON value in casual, plain ENGLISH only. ' +
    'Never use Indonesian (Bahasa Indonesia) or any other language. ' +
    'Every word of "conclusion", "problems" and "suggestions" must be English — keeping common tech words like "form" or "server" is fine.'
  );
}

function explainMessages(report, lang) {
  const issues = Array.isArray(report.issues)
    ? report.issues.slice(0, 12).map((i) => ({
        type: i.type,
        severity: i.severity,
        title: i.title,
        url: i.url
      }))
    : [];
  const payload = {
    targetUrl: report.targetUrl || '',
    mode: report.mode === 'chaos' ? 'Chaos Stress Test' : report.mode === 'security' ? 'Security Scan' : 'Smoke Test',
    pagesChecked: report.pagesChecked || 0,
    passedCount: report.passedCount || 0,
    warningsCount: report.warningsCount || 0,
    criticalCount: report.criticalCount || 0,
    issues
  };
  return [
    { role: 'system', content: explainSystemPrompt(lang) },
    { role: 'user', content: JSON.stringify(payload, null, 1) }
  ];
}

/** AI Settings sent per-request by the UI ({ provider, model, apiKey, baseUrl }). */
function aiCfgFromBody(body) {
  const b = body || {};
  return {
    provider: b.provider,
    model: b.model,
    apiKey: typeof b.apiKey === 'string' ? b.apiKey : undefined,
    baseUrl: typeof b.baseUrl === 'string' ? b.baseUrl : undefined
  };
}

function assistantSystemPrompt(lang) {
  const T = KB[lang === 'id' ? 'id' : 'en'];
  const kb = [
    `APP: ${T.app}`,
    `USAGE GUIDE:\n${T.guide.map((s, i) => `${i + 1}. ${s}`).join('\n')}`,
    `FAQ:\n${T.faq.map((f) => `- ${f.a}`).join('\n')}`
  ].join('\n\n');
  return (lang === 'id'
    ? 'Anda adalah asisten AI resmi di dalam aplikasi AsaveGuard — aplikasi QA Tester website (Smoke/Chaos/Security scan + laporan PDF). Jawab pertanyaan pengguna dengan santai, ramah, dan singkat (kira-kira maksimal 120 kata, kecuali diminta panduan lengkap). Gunakan fakta dari basis pengetahuan di bawah; kalau jawabannya tidak ada di sana, arahkan ke topik yang paling dekat. Balas SELURUHNYA dalam Bahasa Indonesia sehari-hari.'
    : 'You are the official in-app AI assistant of AsaveGuard — a website QA tester app (Smoke/Chaos/Security scans + PDF reports). Answer casually, friendly and concise (roughly max 120 words unless the user asks for the full guide). Stick to the facts in the knowledge base below; when the answer is not there, point to the closest available topic. Reply ENTIRELY in plain English.'
  ) + `\n\nKNOWLEDGE BASE:\n${kb}`;
}

function assistantMessages(body, lang) {
  const history = Array.isArray(body.history)
    ? body.history
        .filter((m) => m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string')
        .slice(-6)
        .map((m) => ({ role: m.role, content: m.content.trim().slice(0, 1500) }))
        .filter((m) => m.content)
    : [];
  const q = String(body.question || '').trim().slice(0, 2000);
  return [
    { role: 'system', content: assistantSystemPrompt(lang) },
    ...history,
    { role: 'user', content: q || (lang === 'id' ? 'Halo!' : 'Hello!') }
  ];
}

/* -------------------------------------------------------------------- */
/*  Assistant — compact local knowledge base (EN / ID)                   */
/* -------------------------------------------------------------------- */

const KB = {
  id: {
    app: 'AsaveGuard adalah aplikasi QA Tester mandiri (React + API). Edisi Cloudflare Workers kini menjalankan engine pengujian sungguhan: headless Chromium via Cloudflare Browser Rendering (@cloudflare/playwright) — element discovery, chaos click, audit keamanan, dan Live CCTV screenshot langsung dari edge.',
    guide: [
      'Isi kolom URL dengan alamat target lengkap (http:// atau https://).',
      'Pilih mode: Smoke Test, Security Scan, atau Chaos Stress.',
      'Opsional: isi Auto-Login agar tester bisa masuk ke halaman berproteksi.',
      'Tekan Start Test dan pantau Terminal serta KPI secara realtime.',
      'Setelah selesai: lihat AI Summary, Bug Inspector, dan unduh PDF.',
      'Tekan Start Test — scan berjalan nyata di Cloudflare Browser Rendering dan hasilnya live di CCTV, Terminal, Discovery & AI Summary.'
    ],
    faq: [
      { keys: ['unreachable', 'timeout', 'tidak bisa dibuka'], a: 'Target unreachable berarti URL target tidak bisa dibuka dalam batas waktu. Pastikan URL lengkap dengan http:// atau https:// lalu coba lagi.' },
      { keys: ['pdf', 'laporan', 'report', 'unduh', 'download'], a: 'Selesaikan satu tes, lalu klik "Download PDF" di kartu AI Summary. PDF memuat skor QA, statistik, temuan + screenshot, dan saran perbaikan.' },
      { keys: ['aman', 'produksi', 'merusak', 'bahaya'], a: 'Probe didesain aman: SQLi hanya tautologi SELECT tanpa DROP/DELETE, payload XSS tidak destruktif. Gunakan akun tes dan uji di staging bila memungkinkan.' },
      { keys: ['trial', 'gratis', 'kuota', 'limit', 'bayar', 'harga'], a: 'Plan trial memberi 10 run gratis per akun setelah login. Email VIP terdaftar gratis selamanya. Akun admin bawaan berplan VIP.' },
      { keys: ['worker', 'cloudflare', 'engine', 'playwright'], a: 'Edisi Workers menjalankan engine sungguhan lewat Cloudflare Browser Rendering (Durable Object + @cloudflare/playwright). Aplikasi staging (*.workers.dev, *.pages.dev, *.vercel.app, *.netlify.app) sepenuhnya diizinkan untuk dipindai.' },
      { keys: ['auto-login', 'login', 'kredensial'], a: 'Auto-Login mengisi form login target otomatis sebelum crawl. Isi username + password di popover Auto-Login pada bar konfigurasi.' },
      { keys: ['security', 'keamanan', 'sqli', 'xss'], a: 'Security Scan memeriksa header keamanan, cookie, CORS, file sensitif (.env/.git), SQL injection, XSS reflektif, hingga panel admin yang terekspos.' },
      { keys: ['bahasa', 'language', 'indonesia', 'english'], a: 'Tombol EN|ID ada di navbar, halaman login, dan header asisten. Bahasa AI Summary otomatis mengikuti pilihan di header — ringkasan langsung diterjemahkan ulang begitu tombolnya diganti.' }
    ],
    fallback: 'Saya belum punya jawaban pasti di basis pengetahuan lokal. Coba tanya tentang: cara pakai, mode tes, Auto-Login, PDF, trial/VIP, atau edisi Cloudflare Workers.'
  },
  en: {
    app: 'AsaveGuard is a standalone QA Tester (React + API). The Cloudflare Workers edition now runs the REAL engine: headless Chromium via Cloudflare Browser Rendering (@cloudflare/playwright) — element discovery, chaos clicks, security audit and Live CCTV screenshots straight from the edge.',
    guide: [
      'Enter a full target URL (http:// or https://).',
      'Pick a mode: Smoke Test, Security Scan, or Chaos Stress.',
      'Optional: fill Auto-Login so the tester can enter protected pages.',
      'Press Start Test and watch the Terminal and KPIs in real time.',
      'When finished: check the AI Summary, Bug Inspector, and download the PDF.',
      'Press Start Test — a real scan runs on Cloudflare Browser Rendering and streams into the CCTV, Terminal, Discovery & AI Summary panels.'
    ],
    faq: [
      { keys: ['unreachable', 'timeout'], a: 'Target unreachable means the URL did not respond in time. Make sure the URL includes http:// or https:// and try again.' },
      { keys: ['pdf', 'report', 'download'], a: 'Finish a run first, then click "Download PDF" on the AI Summary card. The PDF contains the QA score, stats, findings + screenshots, and fixes.' },
      { keys: ['safe', 'production', 'dangerous'], a: 'Probes are designed to be safe: SQLi uses SELECT-only tautologies (no DROP/DELETE) and XSS payloads are non-destructive. Still, use a test account and prefer staging.' },
      { keys: ['trial', 'free', 'quota', 'limit', 'price'], a: 'The trial plan grants 10 free runs per account after sign-in. Listed VIP emails are free forever. The default admin account has the VIP plan.' },
      { keys: ['worker', 'cloudflare', 'engine', 'playwright'], a: 'The Workers edition runs the real engine through Cloudflare Browser Rendering (Durable Object + @cloudflare/playwright). Staging apps (*.workers.dev, *.pages.dev, *.vercel.app, *.netlify.app) are fully whitelisted for scanning.' },
      { keys: ['auto-login', 'login', 'credential'], a: 'Auto-Login fills the target app\u2019s login form before crawling. Set the username + password in the Auto-Login popover on the command bar.' },
      { keys: ['security', 'sqli', 'xss'], a: 'Security Scan checks security headers, cookies, CORS, sensitive files (.env/.git), SQL injection, reflected XSS, and exposed admin panels.' },
      { keys: ['language', 'indonesian', 'english'], a: 'The EN|ID toggle lives on the navbar, login page, and assistant header. The AI Summary language always follows the header toggle — flipping it re-translates the summary instantly.' }
    ],
    fallback: 'I don\u2019t have a confident local answer for that. Try asking about: usage, test modes, Auto-Login, PDF reports, trial/VIP, or the Cloudflare Workers edition.'
  }
};

function assistantReply(question, language) {
  const T = KB[language === 'id' ? 'id' : 'en'];
  const q = String(question || '').toLowerCase();
  if (!q.trim()) return { answer: language === 'id' ? 'Silakan tulis pertanyaan Anda.' : 'Please type your question.', source: 'local' };
  if (/^(panduan|guide|help|bantuan)$/.test(q)) {
    return { answer: `${T.app}\n\n${T.guide.map((s, i) => `${i + 1}. ${s}`).join('\n')}`, source: 'local' };
  }
  let best = null;
  let bestScore = 0;
  for (const item of T.faq) {
    const score = item.keys.reduce((n, k) => n + (q.includes(k) ? (k.length >= 6 ? 2 : 1) : 0), 0);
    if (score > bestScore) {
      bestScore = score;
      best = item;
    }
  }
  if (best && bestScore >= 2) return { answer: best.a, source: 'local' };
  if (bestScore >= 1 && best) return { answer: `${T.app} ${best.a}`, source: 'local' };
  return { answer: T.fallback, source: 'local' };
}

/* -------------------------------------------------------------------- */
/*  Router                                                               */
/* -------------------------------------------------------------------- */

async function handleApi(request, env, cfg, st, path, ctx) {
  const method = request.method.toUpperCase();
  const url = new URL(request.url);

  /* ---- LOGIN GATE — the app has no anonymous access, no exceptions ---- */
  /* Only the sign-in surface itself stays open: provider status for the
     login page (/api/trial), session probe (/api/auth/check), password
     login (/api/login), logout and the OAuth round-trips. Everything else
     answers 401 until a valid session cookie is presented. */
  const PUBLIC_API = new Set(['/api/trial', '/api/auth/check', '/api/login', '/api/logout']);
  const isOAuthRoundTrip = path.startsWith('/api/auth/');
  if (!PUBLIC_API.has(path) && !isOAuthRoundTrip) {
    const gateSession = await getSession(request, cfg);
    if (!gateSession) return errResp('Sign in required — the app has no anonymous access.', 401);
  }

  /* ---- public licensing surface (anonymous + signed-in) ---- */
  if (path === '/api/trial' && method === 'GET') {
    const t = await trialInfo(request, env, cfg, st);
    return json(t.info, 200, { 'Set-Cookie': t.headers.join(', ') });
  }

  if (path === '/api/auth/check' && method === 'GET') {
    /* 200 even when anonymous — avoids the browser console 401 noise */
    const session = await getSession(request, cfg);
    if (!session) return json({ authenticated: false });
    return json({
      authenticated: true,
      username: session.u,
      plan: session.p,
      dev: isDevSession(cfg, session),
      admin: await isAdminSession(cfg, st, session)
    });
  }

  if (path === '/api/login' && method === 'POST') {
    let body = {};
    try {
      body = await request.json();
    } catch {
      /* invalid JSON */
    }
    const username = String(body.username || '').trim();
    const password = String(body.password || '');

    /* accounts live in Supabase when configured — the password is verified
       inside the database (bcrypt). A DB miss falls through to the env
       account below; a DB failure fails CLOSED (no silent downgrade). */
    if (cfg.SUPABASE) {
      try {
        const dbUser = await verifyLoginSb(cfg.SUPABASE, username, password);
        if (dbUser && dbUser.username) {
          const plan = dbUser.plan || 'trial';
          /* dev status comes from the account e-mail (DEV list) */
          let email = null;
          try {
            const rows = await sbRest(cfg.SUPABASE, `app_users?select=email&username=eq.${encodeURIComponent(dbUser.username)}`);
            email = Array.isArray(rows) && rows[0] ? rows[0].email : null;
          } catch {
            /* non-fatal */
          }
          const dev = Boolean(
            (email && cfg.DEV.has(String(email).toLowerCase())) ||
            cfg.DEV.has(String(dbUser.username || '').toLowerCase())
          );
          const admin = isAdminEmail(cfg, email, dbUser.username);
          await appendActLog(st, dbUser.username, 'login.password', email || dbUser.username);
          const token = await createSessionToken(cfg, dbUser.username, plan, dev, admin);
          log('ok', `Signed in (db): ${dbUser.username} (${plan})`);
          return json(
            { ok: true, token, username: dbUser.username, plan },
            200,
            { 'Set-Cookie': cookieHeader(SESSION_COOKIE, token, SESSION_TTL) }
          );
        }
      } catch (e) {
        log('warn', `login db error: ${e && e.message ? e.message : e}`);
        return errResp('Account database unreachable — try again shortly.', 503);
      }
    }

    const okUser = username === cfg.AUTH_USERNAME;
    const okPass = password === cfg.AUTH_PASSWORD;
    if (!okUser || !okPass) {
      await new Promise((r) => setTimeout(r, 300)); // blunt brute-force guessing
      return errResp('Invalid username or password.', 401);
    }
    const plan = 'vip'; // env account — VIP parity with the Node.js fallback mode
    await appendActLog(st, username, 'login.password', `${username} (env)`);
    // env account = dev AND admin (the owner credentials)
    const token = await createSessionToken(cfg, username, plan, true, true);
    log('ok', `Signed in: ${username} (vip)`);
    return json(
      { ok: true, token, username, plan },
      200,
      { 'Set-Cookie': cookieHeader(SESSION_COOKIE, token, SESSION_TTL) }
    );
  }

  if (path === '/api/logout' && method === 'POST') {
    const outSession = await getSession(request, cfg);
    if (outSession) await appendActLog(st, outSession.u, 'logout', null);
    return json({ ok: true }, 200, {
      'Set-Cookie': `${SESSION_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly`
    });
  }

  if (path === '/api/events' && method === 'GET') {
    /* the live feed is owned by the scan Durable Object — one stream per
       dashboard client, fanned out from the same instance that runs the
       scan (see worker/scan-do.js) */
    return scanStub(env).fetch(new URL(request.url).toString(), request);
  }

  if (path === '/api/start' && method === 'POST') {
    /* the free trial is bound to an account — anonymous calls must sign in */
    const startSession = await getSession(request, cfg);
    if (!startSession) {
      return errResp('Sign in to start your free trial — 10 free runs per account.', 401);
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      /* invalid JSON */
    }
    const guardUrl = String(body.url || '').trim();
    const scanMode = String(body.mode || 'smoke').toLowerCase();
    const probesOn = body.active_probes_enabled === true;
    const consentOn = body.ownership_consent_accepted === true;

    /* resolve the account once — the audit trail needs the real identity
       (never trust a client-supplied e-mail). Best effort: a DB hiccup
       only nulls the identity fields, it does not block passive scans. */
    let auditUser = null;
    if (cfg.SUPABASE) {
      try {
        const rows = await sbRest(
          cfg.SUPABASE,
          `app_users?select=id,username,email&username=eq.${encodeURIComponent(startSession.u)}`
        );
        auditUser = Array.isArray(rows) && rows[0] ? rows[0] : null;
      } catch (e) {
        log('warn', `audit: account lookup failed: ${e && e.message ? e.message : e}`);
      }
    }

    /* ---- Security Compliance Shield: forbidden-target blacklist ----
       Runs BEFORE any scan pipeline and BEFORE any quota is consumed.
       Localhost/private IPs stay blocked in prod (anti-SSRF). */
    const banned = findForbiddenTarget(guardUrl, { allowLocal: cfg.ALLOW_LOCAL_TARGETS });
    let blockReason = null;
    if (banned) blockReason = `blacklist:${banned.type}:${banned.match}`;
    else if (probesOn && !consentOn) blockReason = 'consent_missing';

    /* ---- audit record — written before the scan runs (migration v6) ---- */
    await insertScanAudit(cfg.SUPABASE, {
      user_id: auditUser ? auditUser.id : null,
      user_email: auditUser ? auditUser.email || null : null,
      device_id: parseCookies(request)[DEVICE_COOKIE] || null,
      ip_address:
        request.headers.get('CF-Connecting-IP') ||
        String(request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
        null,
      target_url: guardUrl || (body.targetType === 'native' ? 'app://native-target' : null),
      scan_mode: scanMode,
      active_probes_enabled: probesOn,
      ownership_consent_accepted: consentOn,
      user_agent: String(request.headers.get('User-Agent') || '').slice(0, 300),
      block_reason: blockReason
    });

    /* ---- shield enforcement (403 — quota is never consumed here) ---- */
    if (banned) {
      await appendActLog(st, startSession.u, 'scan.blocked', `${guardUrl} (${banned.type}: ${banned.match})`);
      log('warn', `SHIELD: forbidden target by ${startSession.u} → ${guardUrl} (${banned.match})`);
      return json(
        {
          error:
            'SECURITY & COMPLIANCE SHIELD: scanning banking, financial, government, education or major public domains is prohibited without written authorization (UU ITE). Your request metadata has been logged for compliance.',
          code: 'FORBIDDEN_TARGET',
          reason: banned.type,
          match: banned.match
        },
        403
      );
    }

    /* ---- active probes require explicit ownership consent ---- */
    if (probesOn && !consentOn) {
      await appendActLog(st, startSession.u, 'scan.blocked', `${guardUrl} (active probes without consent)`);
      log('warn', `Active probes without ownership consent by ${startSession.u}`);
      return json(
        {
          error: 'Active probes require the ownership consent checkbox to be accepted.',
          code: 'OWNERSHIP_CONSENT_REQUIRED'
        },
        403
      );
    }

    /* ---- protected-target guard: this app itself is off-limits (non-dev) ---- */
    if (guardUrl && !isDevSession(cfg, startSession) && isProtectedTarget(cfg, request, guardUrl)) {
      await appendActLog(st, startSession.u, 'scan.blocked', guardUrl);
      log('warn', `Blocked scan of protected target by ${startSession.u}`);
      return json(
        {
          error:
            'Target terlarang: asaveguard.pundify.tech / aplikasi ini tidak boleh dijadikan target test. (Protected target — this app cannot be scanned.)',
          warning: 'PROTECTED_TARGET'
        },
        403
      );
    }

    await appendActLog(st, startSession.u, 'scan.start', `${guardUrl || 'native target'} (${body.mode || 'smoke'})`);

    /* ---- quota: one credit per started run (403 paths above never consume).
       Unlimited (VIP/paid/dev) accounts skip both the check and the debit. */
    const ti = await trialInfo(request, env, cfg, st);
    const unlimitedRun = ti.info.unlimited || isDevSession(cfg, startSession);
    if (!unlimitedRun && ti.info.remaining === 0) {
      await appendActLog(st, startSession.u, 'scan.quota_exhausted', String(ti.info.runsUsed));
      return json({ error: 'Free runs exhausted — upgrade to Pro to keep testing.', used: ti.info.runsUsed, remaining: 0 }, 402);
    }

    /* ---- engine handoff: the scan runs inside the ScanCoordinator Durable
       Object (Browser Rendering + SSE fan-out). This request stays open for
       the duration of the run; ctx.waitUntil keeps it alive even if the
       dashboard tab disconnects mid-scan. */
    const origin = url.origin;
    const startPromise = scanStub(env).fetch(
      `${origin}/api/start`,
      new Request(`${origin}/api/start`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          url: guardUrl,
          mode: scanMode,
          viewportMode: String(body.viewportMode || 'desktop'),
          credentials: body.credentials || null,
          active_probes_enabled: probesOn,
          ownership_consent_accepted: consentOn
        })
      })
    );
    if (ctx && typeof ctx.waitUntil === 'function') {
      ctx.waitUntil(startPromise.then(() => {}).catch(() => {}));
    }
    let doRes;
    try {
      doRes = await startPromise;
    } catch (e) {
      return errResp(`Scan engine unavailable: ${e && e.message ? e.message : e}`, 500);
    }
    if (doRes.status === 409) {
      const d = await doRes.json().catch(() => ({}));
      return json({ error: d.error || 'A test is already running.', code: 'SCAN_IN_PROGRESS' }, 409);
    }
    if (!doRes.ok) {
      const d = await doRes.json().catch(() => ({}));
      return errResp(d.error || 'Scan engine failed.', doRes.status);
    }

    /* the run consumed one trial credit — debit user_quotas via RPC (v6)
       with the KV counter as fallback while the migration is not applied */
    if (!unlimitedRun) {
      let debited = false;
      if (cfg.SUPABASE) {
        try {
          await sbRpc(cfg.SUPABASE, 'consume_device_run', {
            p_username: startSession.u,
            p_device_id: parseCookies(request)[DEVICE_COOKIE] || null
          });
          debited = true;
        } catch {
          /* v6 migration not applied yet → KV counter fallback below */
        }
      }
      if (!debited) {
        /* debit the KV device-quota grant first (claim KV fallback), then
           fall back to the plain per-user trial counter */
        const kvDebited = await kvDebitDeviceRun(st, startSession.u).catch(() => false);
        if (!kvDebited) await st.put(ti.counterKey, String(ti.info.runsUsed + 1));
      }
    }

    log('ok', `Scan started for ${guardUrl} (${scanMode}) — engine: Browser Rendering.`);
    return doRes; // { ok: true, target, mode, report }
  }

  if (path === '/api/stop' && method === 'POST') {
    return scanStub(env).fetch(new URL(request.url).origin + '/api/stop', {
      method: 'POST'
    });
  }

  if (path === '/api/explain-report' && method === 'POST') {
    let body = {};
    try {
      body = await request.json();
    } catch {
      /* invalid JSON */
    }
    const language = body.language === 'id' ? 'id' : 'en';
    /* real AI first (wrangler secret and/or the AI Settings the user saved
       in the UI) — the rule-based summary stays as the universal fallback */
    try {
      const out = await aiChat(env, aiCfgFromBody(body), explainMessages(body, language));
      if (out && out.text) {
        const parsed = extractJson(out.text);
        if (parsed && (parsed.conclusion || parsed.problems || parsed.suggestions)) {
          return json({
            conclusion: String(parsed.conclusion || ''),
            problems: Array.isArray(parsed.problems) ? parsed.problems.slice(0, 6).map((p) => String(p)) : [],
            suggestions: Array.isArray(parsed.suggestions) ? parsed.suggestions.slice(0, 6).map((p) => String(p)) : [],
            source: 'ai',
            model: out.model,
            language,
            generatedAt: Date.now()
          });
        }
      }
    } catch (e) {
      log('warn', `explain-report: AI unavailable → rule-based fallback (${e && e.message ? e.message : e})`);
    }
    return json(ruleSummary(body, language));
  }

  if (path === '/api/dev-report' && method === 'GET') {
    return scanStub(env).fetch(new URL(request.url).origin + '/api/dev-report');
  }

  if (path === '/api/report.pdf' && method === 'GET') {
    /* the live report JSON lives in the ScanCoordinator DO (st.lastReport);
       it is rendered server-side into a real PDF (worker/pdf.js). */
    try {
      const doRes = await scanStub(env).fetch(new URL(request.url).origin + '/api/report');
      if (!doRes.ok) {
        return errResp('No test results yet — run a test first, then export the PDF report.', 404);
      }
      const report = await doRes.json();
      const bytes = buildPdfReport(report);
      const fname = pdfFilename(report);
      return new Response(bytes, {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `attachment; filename="${fname}"; filename*=UTF-8''${encodeURIComponent(fname)}`,
          'Cache-Control': 'no-store'
        }
      });
    } catch (e) {
      return errResp(`PDF export failed: ${String(e && e.message ? e.message : e).slice(0, 140)}`, 500);
    }
  }

  /* ---- billing: upgrade request (Pro Bulanan / Pro Tahunan) ----
     POST /api/billing/request { plan_type: 'monthly' | 'yearly' }
       → saves user_id, plan_type, amount, a unique 8-char reference_code
         and status 'pending' into public.payments (migration v5).
         Idempotent: an existing pending request is returned as-is so the
         modal never offers a second "send" while one is awaiting check.
     GET  /api/billing/request → the pending payment (or null) so the modal
       can show the previous reference code again after a reopen. */
  if (path === '/api/billing/request' && (method === 'POST' || method === 'GET')) {
    const session = await getSession(request, cfg);
    if (!session) return errResp('Sign in first to request an upgrade.', 401);

    /* resolve the real account from the session — never trust the client */
    let user = null;
    if (cfg.SUPABASE) {
      try {
        const rows = await sbRest(
          cfg.SUPABASE,
          `app_users?select=id,username,email&username=eq.${encodeURIComponent(session.u)}`
        );
        user = Array.isArray(rows) && rows[0] ? rows[0] : null;
      } catch (e) {
        log('warn', `billing: account lookup failed: ${e && e.message ? e.message : e}`);
        return errResp('Account database unreachable — try again shortly.', 503);
      }
      if (!user || !user.id) return errResp('Account not found in the database.', 404);
    }

    /* latest pending payment for this account (null when none / table missing) */
    const loadPending = async () => {
      try {
        const rows = await sbRest(
          cfg.SUPABASE,
          `payments?select=reference_code,plan_type,amount,status,email,created_at&user_id=eq.${user.id}&status=eq.pending&order=created_at.desc&limit=1`
        );
        return Array.isArray(rows) && rows[0] ? rows[0] : null;
      } catch {
        return null; /* migration v5 not applied yet → treat as none */
      }
    };

    if (method === 'GET') {
      const pending = cfg.SUPABASE && user ? await loadPending() : null;
      return json({ ok: true, payment: pending });
    }

    /* ---- POST ---- */
    let body = {};
    try {
      body = await request.json();
    } catch {
      /* invalid JSON */
    }
    const planType = String(body.plan_type || '').trim().toLowerCase();
    if (planType !== 'monthly' && planType !== 'yearly') {
      return errResp("plan_type must be 'monthly' or 'yearly'.", 400);
    }
    const amount = PLAN_AMOUNTS[planType];

    if (cfg.SUPABASE && user) {
      /* one pending request per account — never a second one */
      const existing = await loadPending();
      if (existing) return json({ ok: true, payment: existing, already_pending: true });

      /* insert with a unique 8-char reference (retry on the rare collision) */
      for (let attempt = 0; attempt < 5; attempt++) {
        const reference = makeReferenceCode();
        try {
          const ins = await sbRest(cfg.SUPABASE, 'payments', {
            method: 'POST',
            body: {
              user_id: user.id,
              email: user.email || null,
              plan_type: planType,
              amount,
              reference_code: reference,
              status: 'pending'
            }
          });
          const row = Array.isArray(ins) && ins[0] ? ins[0] : null;
          const finalRef = row && row.reference_code ? row.reference_code : reference;
          await appendActLog(st, session.u, 'billing.request', `${planType} Rp ${amount} — ref ${finalRef}`);
          log('ok', `Upgrade request saved: ${session.u} → ${planType} (Rp ${amount}, ref ${finalRef})`);
          return json({
            ok: true,
            payment: {
              reference_code: finalRef,
              plan_type: planType,
              amount,
              status: 'pending',
              email: user.email || null
            }
          });
        } catch (e) {
          const msg = String(e && e.message ? e.message : e);
          if (msg.includes('23505')) continue; /* reference_code collision — regenerate */
          if (msg.includes('42P01')) {
            return errResp(
              'Payments table is missing — run docs/supabase-migration-v5-payments.sql in the Supabase SQL editor, then try again.',
              503
            );
          }
          log('warn', `billing: insert failed: ${msg}`);
          return errResp('Could not save the payment request — try again shortly.', 503);
        }
      }
      return errResp('Could not allocate a unique reference code — try again.', 503);
    }

    /* KV fallback (no Supabase configured) — keeps the button working */
    const id = crypto.randomUUID();
    await st.put(
      `payment:${id}`,
      JSON.stringify({ id, user: session.u, plan_type: planType, amount, at: Date.now(), status: 'pending' })
    );
    await appendActLog(st, session.u, 'billing.request', `${planType} Rp ${amount}`);
    return json({
      ok: true,
      payment: { reference_code: id.slice(0, 8).toUpperCase(), plan_type: planType, amount, status: 'pending' }
    });
  }

  if (path === '/api/assistant' && method === 'POST') {
    let body = {};
    try {
      body = await request.json();
    } catch {
      /* invalid JSON */
    }
    const language = body.language === 'id' ? 'id' : 'en';
    /* real AI first (KB injected as the system prompt, conversation
       history included) — the local knowledge base stays as fallback */
    try {
      const out = await aiChat(env, aiCfgFromBody(body), assistantMessages(body, language));
      if (out && out.text && String(out.text).trim()) {
        return json({
          answer: String(out.text).trim(),
          source: 'ai',
          model: out.model,
          language
        });
      }
    } catch (e) {
      log('warn', `assistant: AI unavailable → local KB fallback (${e && e.message ? e.message : e})`);
    }
    const { answer, source } = assistantReply(body.question, language);
    return json({ answer, source, language });
  }

  /* ---- native/mobile module: Appium lives on the Node.js edition ---- */
  if (path === '/api/mobile/devices' && method === 'GET') {
    return json({ appium: { reachable: false, reason: 'Node.js edition required' }, devices: [] });
  }
  if (path === '/api/mobile/app' && method === 'POST') {
    return errResp('Native app testing (.apk/.ipa) is not available in the Workers edition.', 503);
  }
  if (path === '/api/mobile/app' && method === 'DELETE') {
    return json({ ok: true });
  }

  /* ---- per-account avatar (private, KV-backed; owner-session only) ---- */
  if (path === '/api/account/avatar' && method === 'GET') {
    const session = await getSession(request, cfg);
    if (!session) return errResp('Sign in required.', 401);
    let avatar = null;
    try {
      const raw = await st.get(`avatar:${String(session.u).toLowerCase()}`);
      avatar = raw && raw.length <= AVATAR_MAX_LEN && AVATAR_RE.test(raw) ? raw : null;
    } catch {
      avatar = null;
    }
    return json({ avatar, dev: isDevSession(cfg, session) });
  }
  if (path === '/api/account/avatar' && method === 'POST') {
    const session = await getSession(request, cfg);
    if (!session) return errResp('Sign in required.', 401);
    if (!st.persistent) return errResp('Persistent storage unavailable — avatar cannot be saved right now.', 503);
    let body = {};
    try {
      body = await request.json();
    } catch {
      /* invalid JSON */
    }
    const dataUrl = String(body.avatar || '').trim();
    if (!AVATAR_RE.test(dataUrl) || dataUrl.length > AVATAR_MAX_LEN) {
      return errResp('Avatar must be a small base64 image (data:image/png|jpeg|webp, max ~150 KB).', 400);
    }
    await st.put(`avatar:${String(session.u).toLowerCase()}`, dataUrl, 0); // no TTL
    await appendActLog(st, session.u, 'avatar.update', null);
    return json({ ok: true, avatar: dataUrl });
  }
  if (path === '/api/account/avatar' && method === 'DELETE') {
    const session = await getSession(request, cfg);
    if (!session) return errResp('Sign in required.', 401);
    try {
      await st.del(`avatar:${String(session.u).toLowerCase()}`);
    } catch {
      /* best effort */
    }
    await appendActLog(st, session.u, 'avatar.update', null);
    return json({ ok: true, avatar: null });
  }

  /* ---- per-account activity history — private, 30-day rolling window ---- */
  if (path === '/api/account/logs' && method === 'GET') {
    const session = await getSession(request, cfg);
    if (!session) return errResp('Sign in required.', 401);
    const entries = await readActLog(st, session.u);
    entries.sort((a, b) => b.t - a.t);
    return json({ logs: entries, retentionDays: ACT_RETENTION_DAYS, persistent: Boolean(st.persistent) });
  }

  /* ==================================================================== */
  /*  DEV & ADMIN CONSOLE — /api/dev/*  (Strict Admin Guard)               */
  /*                                                                        */
  /*  Every endpoint below answers ONLY to the primary admin e-mail         */
  /*  (ADMIN_EMAIL var/secret — see config().ADMIN). Everyone else gets     */
  /*  403; anonymous gets 401. All data flows through the service_role      */
  /*  Supabase key (server-side only — the browser never sees the key).     */
  /*                                                                        */
  /*    GET  /api/dev/overview       4 metric cards (users/pro/pending/scans)*/
  /*    GET  /api/dev/payments       upgrade requests (payments table)       */
  /*    POST /api/dev/approve-payment {reference_code} → activate Pro        */
  /*    GET  /api/dev/users          all accounts Free vs Pro                */
  /*    GET  /api/dev/audit-logs     50 latest scan_audit_logs rows          */
  /* ==================================================================== */
  if (path === '/api/dev' || path.startsWith('/api/dev/')) {
    const session = await getSession(request, cfg);
    if (!session) return errResp('Sign in required.', 401);
    if (!(await isAdminSession(cfg, st, session))) {
      log('warn', `DEV CONSOLE: admin guard refused ${session.u} → ${path}`);
      return errResp(
        'Admin access required — the Dev Console is restricted to the primary admin e-mail.',
        403
      );
    }
    if (!cfg.SUPABASE) {
      return errResp('Account database is not configured — Dev Console unavailable.', 503);
    }

    /* a user is "Pro" when their plan badge is paid/VIP or their
       user_quotas subscription (migration v7) is pro_* and not expired */
    const isProUser = (u) => {
      const plan = String(u.plan || '').toLowerCase();
      if (plan === 'vip' || plan === 'paid') return true;
      const q = Array.isArray(u.user_quotas) ? u.user_quotas[0] : u.user_quotas;
      const pt = q && q.plan_type ? String(q.plan_type) : '';
      if (!pt.startsWith('pro')) return false;
      const exp = q.expires_at ? Date.parse(q.expires_at) : NaN;
      return !Number.isFinite(exp) || exp > Date.now();
    };

    if (path === '/api/dev/overview' && method === 'GET') {
      /* 4 metric cards — each metric survives a missing table (null) */
      const [totalUsers, pendingPayments, totalScans, userRows] = await Promise.all([
        sbCount(cfg.SUPABASE, 'app_users?select=id').catch(() => null),
        sbCount(cfg.SUPABASE, 'payments?select=id&status=eq.pending').catch(() => null),
        sbCount(cfg.SUPABASE, 'scan_audit_logs?select=id').catch(() => null),
        sbRest(
          cfg.SUPABASE,
          'app_users?select=id,plan,user_quotas(plan_type,quota_remaining,quota,expires_at,status)&limit=2000'
        ).catch(() => [])
      ]);
      const proUsers = Array.isArray(userRows) ? userRows.filter(isProUser).length : 0;
      return json({
        ok: true,
        total_users: totalUsers,
        pro_users: proUsers,
        pending_payments: pendingPayments,
        total_scans: totalScans,
        server_time: new Date().toISOString()
      });
    }

    if (path === '/api/dev/payments' && method === 'GET') {
      try {
        const rows = await sbRest(
          cfg.SUPABASE,
          'payments?select=id,user_id,email,plan_type,amount,reference_code,status,created_at,verified_at&order=created_at.desc&limit=200'
        );
        return json({ ok: true, payments: Array.isArray(rows) ? rows : [] });
      } catch (e) {
        const msg = String(e && e.message ? e.message : e);
        if (msg.includes('42P01')) {
          return errResp('Payments table missing — run docs/supabase-migration-v5-payments.sql first.', 503);
        }
        return errResp(`Could not load payments: ${msg.slice(0, 140)}`, 503);
      }
    }

    if (path === '/api/dev/approve-payment' && method === 'POST') {
      let body = {};
      try {
        body = await request.json();
      } catch {
        /* invalid JSON */
      }
      const ref = String(body.reference_code || body.ref || '').trim().toUpperCase();
      if (!ref) return errResp('reference_code is required.', 400);

      /* primary path: the atomic RPC (migration v7) — payments → approved,
         user_quotas → pro_monthly/pro_yearly + quota 100 + expiry,
         app_users.plan → 'paid' */
      try {
        const res = await sbRpc(cfg.SUPABASE, 'approve_payment', { p_reference_code: ref });
        const row = Array.isArray(res) && res[0] ? res[0] : null;
        if (!row) throw new Error('approve_payment returned no row');
        if (!row.ok) return errResp(String(row.message || 'Approve failed.'), 404);
        await appendActLog(st, session.u, 'dev.approve_payment', `${ref} → ${row.plan_type || 'pro'}`);
        log('ok', `DEV CONSOLE: ${session.u} approved payment ${ref} (${row.plan_type})`);
        return json({
          ok: true,
          reference_code: ref,
          email: row.email || null,
          plan_type: row.plan_type || null,
          expires_at: row.expires_at || null,
          message: String(row.message || 'approved')
        });
      } catch (e) {
        const msg = String(e && e.message ? e.message : e);
        if (!/42P01|42883|PGRST202|not found/i.test(msg)) {
          return errResp(`Approve failed: ${msg.slice(0, 160)}`, 503);
        }
        /* RPC missing → migration v7 not applied → REST fallback below */
      }

      /* fallback: same result via PostgREST (non-atomic but correct) */
      try {
        const rows = await sbRest(
          cfg.SUPABASE,
          `payments?select=id,user_id,email,plan_type,amount,status&reference_code=eq.${encodeURIComponent(ref)}`
        );
        const pay = Array.isArray(rows) && rows[0] ? rows[0] : null;
        if (!pay) return errResp('Payment reference not found.', 404);
        if (pay.status === 'pending') {
          await sbRest(cfg.SUPABASE, `payments?id=eq.${pay.id}`, {
            method: 'PATCH',
            body: { status: 'approved', verified_at: new Date().toISOString() }
          });
        }
        const planType = pay.plan_type === 'yearly' ? 'pro_yearly' : 'pro_monthly';
        const days = pay.plan_type === 'yearly' ? 365 : 30;
        const expiresAt = new Date(Date.now() + days * 24 * 3600 * 1000).toISOString();
        await sbRest(cfg.SUPABASE, 'user_quotas', {
          method: 'POST',
          prefer: 'resolution=merge-duplicates',
          body: {
            user_id: pay.user_id,
            quota: 100,
            quota_remaining: 100,
            plan_type: planType,
            expires_at: expiresAt,
            status: 'active',
            granted_at: new Date().toISOString(),
            updated_at: new Date().toISOString()
          }
        });
        await sbRest(cfg.SUPABASE, `app_users?id=eq.${pay.user_id}`, {
          method: 'PATCH',
          body: { plan: 'paid' }
        });
        await appendActLog(st, session.u, 'dev.approve_payment', `${ref} → ${planType} (REST fallback)`);
        log('ok', `DEV CONSOLE: ${session.u} approved payment ${ref} (${planType}, REST fallback)`);
        return json({
          ok: true,
          reference_code: ref,
          email: pay.email || null,
          plan_type: planType,
          expires_at: expiresAt,
          message: 'approved'
        });
      } catch (e) {
        const msg = String(e && e.message ? e.message : e);
        if (msg.includes('42P01')) {
          return errResp(
            'Dev Console tables missing — run docs/supabase-migration-v7-dev-console.sql in Supabase first.',
            503
          );
        }
        return errResp(`Approve failed: ${msg.slice(0, 160)}`, 503);
      }
    }

    if (path === '/api/dev/users' && method === 'GET') {
      try {
        const rows = await sbRest(
          cfg.SUPABASE,
          'app_users?select=id,username,email,plan,runs_used,created_at,last_login_at,user_quotas(plan_type,quota_remaining,quota,expires_at,status)&order=created_at.desc&limit=2000'
        );
        const users = (Array.isArray(rows) ? rows : []).map((u) => {
          const q = Array.isArray(u.user_quotas) ? u.user_quotas[0] : u.user_quotas || null;
          return {
            id: u.id,
            username: u.username,
            email: u.email,
            plan: u.plan,
            runs_used: u.runs_used,
            created_at: u.created_at,
            last_login_at: u.last_login_at,
            quota: q ? q.quota : null,
            quota_remaining: q && q.quota_remaining != null ? q.quota_remaining : q ? q.quota : null,
            plan_type: q ? q.plan_type || 'free' : 'free',
            quota_status: q ? q.status : null,
            expires_at: q ? q.expires_at : null,
            pro: isProUser(u)
          };
        });
        return json({ ok: true, users });
      } catch (e) {
        return errResp(`Could not load users: ${String(e && e.message ? e.message : e).slice(0, 140)}`, 503);
      }
    }

    if (path === '/api/dev/audit-logs' && method === 'GET') {
      try {
        const rows = await sbRest(
          cfg.SUPABASE,
          'scan_audit_logs?select=id,user_email,target_url,scan_mode,active_probes_enabled,ownership_consent_accepted,ip_address,block_reason,created_at&order=created_at.desc&limit=50'
        );
        return json({ ok: true, logs: Array.isArray(rows) ? rows : [] });
      } catch (e) {
        const msg = String(e && e.message ? e.message : e);
        if (msg.includes('42P01')) {
          return errResp(
            'scan_audit_logs missing — run docs/supabase-migration-v6-scan-audit-logs.sql first.',
            503
          );
        }
        return errResp(`Could not load audit logs: ${msg.slice(0, 140)}`, 503);
      }
    }

    return errResp('Not found.', 404);
  }

  /* ---- device fingerprinting: claim the free quota ONCE per device ----
     POST /api/claim-free-quota { user_id?, email?, device_id }
     • device_id comes from FingerprintJS (frontend, localStorage backup)
     • identity is resolved SERVER-SIDE from the session (username →
       app_users) — client-supplied user_id/email are only cross-checked
     • IP from CF-Connecting-IP, device type from the User-Agent
     • Supabase RPC claim_device_quota enforces: one free quota per device;
       device already used by another account → quota 0 + status 'denied'
     • DEV/VIP accounts (vip_emails) are exempt — always ok/unlimited
     • CORS enabled for known origins (site itself, WebView, dev servers) */
  if (path === '/api/claim-free-quota' && method === 'POST') {
    const cors = corsHeaders(corsOrigin(request, cfg));
    const allow = Object.keys(cors).length ? cors : {};
    const session = await getSession(request, cfg);
    if (!session) {
      return json({ error: 'Sign in required.', status: 'unauthorized' }, 401, allow);
    }
    if (!cfg.SUPABASE) {
      return errResp('Account database is not configured — device quota unavailable.', 503, allow);
    }
    let body = {};
    try {
      body = await request.json();
    } catch {
      /* invalid JSON */
    }
    const deviceId = String(body.device_id || '').trim();
    if (!DEVICE_ID_RE.test(deviceId)) {
      return errResp('device_id is required (8–200 printable ASCII characters).', 400, allow);
    }

    /* resolve the real account from the session — never trust the client */
    let user = null;
    try {
      const rows = await sbRest(cfg.SUPABASE, `app_users?select=id,username,email,plan&username=eq.${encodeURIComponent(session.u)}`);
      user = Array.isArray(rows) && rows[0] ? rows[0] : null;
    } catch (e) {
      log('warn', `claim-quota: account lookup failed: ${e && e.message ? e.message : e}`);
      return errResp(`Account database unreachable — try again shortly. (${String(e && e.message ? e.message : e).slice(0, 140)})`, 503, allow);
    }
    if (!user || !user.id) return errResp('Account not found in the database.', 404, allow);

    /* cross-check the client-supplied identity (diagnostics only) */
    const clientEmail = String(body.email || '').trim().toLowerCase();
    const clientUid = String(body.user_id || '').trim();
    if (clientEmail && user.email && clientEmail !== String(user.email).toLowerCase()) {
      log('warn', `claim-quota: email mismatch for ${session.u} (client: ${clientEmail})`);
    }
    if (clientUid && clientUid !== user.id) {
      log('warn', `claim-quota: user_id mismatch for ${session.u}`);
    }

    const ip =
      request.headers.get('CF-Connecting-IP') ||
      String(request.headers.get('X-Forwarded-For') || '').split(',')[0].trim() ||
      null;
    const ua = String(request.headers.get('User-Agent') || '').slice(0, 300);
    const devType = deviceTypeFromUA(ua);
    const isVipOrDev =
      user.plan === 'vip' ||
      user.plan === 'paid' ||
      isDevSession(cfg, session) ||
      cfg.DEV.has(String(user.email || '').toLowerCase()) ||
      cfg.DEV.has(String(session.u || '').toLowerCase());

    try {
      const res = await sbRpc(cfg.SUPABASE, 'claim_device_quota', {
        p_user_id: user.id,
        p_email: user.email || clientEmail,
        p_device_id: deviceId,
        p_device_type: devType,
        p_ip_address: ip,
        p_user_agent: ua,
        p_free_quota: cfg.FREE_DEVICE_QUOTA
      });
      const row = Array.isArray(res) && res[0] ? res[0] : null;
      if (!row) throw new Error('claim_device_quota returned no row');

      const denied = String(row.status) === 'denied';
      /* Riwayat: only memorable events — first registration of the device
         and every denial (the full device_id is never written to the log). */
      if (row.new_device || denied) {
        await appendActLog(
          st,
          session.u,
          denied ? 'device.denied' : 'device.claim',
          `${devType === 'android' ? 'Android' : 'Komputer'} · fp:${deviceId.slice(0, 8)}`
        );
      }
      log(denied ? 'warn' : 'ok', `Device quota ${row.status} for ${session.u} (${devType})`);
      return json(
        {
          ok: !denied,
          status: row.status,
          quota: Number.isFinite(parseInt(row.quota, 10)) ? parseInt(row.quota, 10) : null,
          device_bound: Boolean(row.device_bound),
          unlimited: Boolean(row.unlimited),
          new_device: Boolean(row.new_device),
          message: row.message || null,
          dev: isVipOrDev
        },
        200,
        allow
      );
    } catch (e) {
      /* RPC missing (PGRST202 — migration v4 not applied) or service_role
         privileges missing (42501) → KV fallback with the SAME semantics:
         the device binds to the first account that claims it, accounts on
         a device owned by someone else get denied, VIP/dev are exempt.
         The DB path above stays authoritative once the migration lands. */
      const msg = e && e.message ? e.message : String(e);
      log('warn', `claim-quota RPC failed → KV fallback: ${msg}`);
      try {
        const row = await kvClaimDeviceQuota(st, {
          username: session.u,
          userId: user.id,
          email: String(user.email || clientEmail || '').toLowerCase(),
          deviceId,
          deviceType: devType,
          ip,
          ua,
          freeQuota: cfg.FREE_DEVICE_QUOTA,
          isVip: isVipOrDev
        });
        const denied = String(row.status) === 'denied';
        if (row.new_device || denied) {
          await appendActLog(
            st,
            session.u,
            denied ? 'device.denied' : 'device.claim',
            `${devType === 'android' ? 'Android' : 'Komputer'} · fp:${deviceId.slice(0, 8)}`
          );
        }
        log(denied ? 'warn' : 'ok', `Device quota (KV fallback) ${row.status} for ${session.u} (${devType})`);
        return json(
          {
            ok: !denied,
            status: row.status,
            quota: Number.isFinite(parseInt(row.quota, 10)) ? parseInt(row.quota, 10) : null,
            device_bound: Boolean(row.device_bound),
            unlimited: Boolean(row.unlimited),
            new_device: Boolean(row.new_device),
            message: row.message || null,
            dev: isVipOrDev,
            fallback: 'kv'
          },
          200,
          allow
        );
      } catch (e2) {
        log('warn', `claim-quota KV fallback failed: ${e2 && e2.message ? e2.message : e2}`);
        if (isVipOrDev) {
          return json(
            { ok: true, status: 'ok', unlimited: true, dev: true, message: 'VIP/dev account — device quota bypassed.' },
            200,
            allow
          );
        }
        return json(
          {
            error: 'Device quota service unavailable — run docs/supabase-migration-v4-device-quota.sql in Supabase.',
            detail: String(e2 && e2.message ? e2.message : e2).slice(0, 200),
            status: 'unavailable'
          },
          503,
          allow
        );
      }
    }
  }

  /* ---- OAuth 2.0 — Google & GitHub, dua jalur otomatis ----
     • direct — Worker berkomunikasi langsung dengan provider (butuh 4
       secrets wrangler: GOOGLE/GITHUB_CLIENT_ID + *_CLIENT_SECRET).
     • bridge — bila kredensial direct belum di-set tetapi Supabase
       terkonfigurasi, Worker meminjam OAuth client yang sudah terdaftar di
       Supabase Auth (dashboard → Authentication → Providers) lewat PKCE:
         1. GET /api/auth/<k>          → 302 ke Supabase /auth/v1/authorize
            (code_challenge + redirect_to = <pub>/api/auth/callback/<k>)
         2. Supabase menjalankan putaran provider, lalu 302 ?code=… balik
            ke /api/auth/callback/<k>
         3. Worker menukar code+verifier ke /auth/v1/token
            (grant_type=pkce), membaca /auth/v1/user, lalu menerbitkan
            session cookie miliknya seperti biasa.                            */
  const oauthMatch = method === 'GET' && path.match(/^\/api\/auth\/(?:callback\/)?(google|github)(\/callback)?$/);
  if (oauthMatch) {
    const k = oauthMatch[1];
    const prov = cfg.OAUTH[k];
    const pub = publicOrigin(request, url, cfg);
    const isDirectCallback = oauthMatch[2] === '/callback';
    const isCallback = Boolean(oauthMatch[2]) || path.includes('/api/auth/callback/');
    const redirect = (dest, cookies) =>
      new Response(null, {
        status: 302,
        headers: [['Location', dest], ...cookies.map((c) => ['Set-Cookie', c])]
      });
    const clearState = `${OAUTH_STATE_COOKIE}=; Path=/; Max-Age=0; SameSite=Lax; Secure; HttpOnly`;
    const oauthFail = (why) => {
      log('warn', `${k} oauth failed: ${why}`);
      return redirect(`${pub}/login?oauth_error=1`, [clearState]);
    };

    if (!isCallback) {
      /* ---- step 1 — start: direct authorize, or the Supabase bridge ---- */
      if (oauthEnabled(cfg, k)) {
        const state = randomHex(16);
        const q = new URLSearchParams({
          client_id: prov.id,
          redirect_uri: `${pub}/api/auth/${k}/callback`,
          scope: prov.scope,
          state,
          response_type: 'code'
        });
        if (k === 'google') q.set('prompt', 'select_account');
        return redirect(prov.authUrl + '?' + q.toString(), [
          `${OAUTH_STATE_COOKIE}=${k}.${state}; Path=/; Max-Age=${OAUTH_STATE_TTL_S}; SameSite=Lax; Secure; HttpOnly`
        ]);
      }
      if (oauthBridgeReady(cfg)) {
        /* Supabase bridge — PKCE: verifier stays in the state cookie. The
           GoTrue `state` echoed back at the callback is captured from the
           authorize redirect so the CSRF binding is end-to-end. */
        const verifier = randomHex(32);
        const challenge = b64url(await crypto.subtle.digest('SHA-256', enc.encode(verifier)));
        let csrf = randomHex(16);
        const authorize =
          `${cfg.SUPABASE.url}/auth/v1/authorize?provider=${k}` +
          `&redirect_to=${encodeURIComponent(`${pub}/api/auth/callback/${k}`)}` +
          `&code_challenge=${challenge}&code_challenge_method=S256`;
        let target = authorize;
        try {
          const probe = await fetch(authorize, { redirect: 'manual' });
          const loc = probe.headers.get('Location');
          if (probe.status >= 300 && probe.status < 400 && loc) {
            target = loc;
            const gt = new URL(loc).searchParams.get('state');
            if (gt) csrf = gt;
          }
        } catch {
          /* probe gagal — pakai URL authorize apa adanya (tetap aman via PKCE) */
        }
        return redirect(target, [
          `${OAUTH_STATE_COOKIE}=${k}.${csrf}.${verifier}; Path=/; Max-Age=${OAUTH_STATE_TTL_S}; SameSite=Lax; Secure; HttpOnly`
        ]);
      }
      /* client belum dikonfigurasi dan bridge tidak tersedia → hint login */
      return redirect(`${pub}/login?oauth_error=1`, []);
    }

    /* ---- step 2 — callback: CSRF check, token exchange, user info, session ---- */
    if (isDirectCallback && !oauthEnabled(cfg, k)) return oauthFail('provider client not configured');
    if (!isDirectCallback && !oauthBridgeReady(cfg)) return oauthFail('Supabase bridge not configured');

    const cookies = parseCookies(request);
    const code = url.searchParams.get('code') || '';
    const stateQ = url.searchParams.get('state') || '';
    const providerErr = url.searchParams.get('error_description') || url.searchParams.get('error') || '';
    if (providerErr) return oauthFail(providerErr.slice(0, 200));
    if (!code) return oauthFail('no authorization code');

    let email = null;
    let name = null;
    try {
      if (isDirectCallback) {
        const raw = cookies[OAUTH_STATE_COOKIE] || '';
        if (raw !== `${k}.${stateQ}`) return oauthFail('invalid state — CSRF check failed');
        const tokRes = await fetch(prov.tokenUrl, {
          method: 'POST',
          headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
          body: new URLSearchParams({
            client_id: prov.id,
            client_secret: prov.secret,
            code,
            grant_type: 'authorization_code',
            redirect_uri: `${pub}/api/auth/${k}/callback`
          })
        });
        const tok = await tokRes.json();
        if (!tok.access_token) throw new Error(tok.error_description || tok.error || 'no access_token from provider');
        const apiHeaders = { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/json', 'User-Agent': 'AsaveGuard-QA-Tester' };
        if (k === 'google') {
          const ui = await (await fetch(prov.userUrl, { headers: apiHeaders })).json();
          if (!ui.email) throw new Error('Google account has no email');
          email = ui.email;
          name = ui.name || null;
        } else {
          const ui = await (await fetch(prov.userUrl, { headers: apiHeaders })).json();
          name = ui.name || ui.login || null;
          if (ui.email) {
            email = ui.email;
          } else {
            const em = await (await fetch(prov.emailsUrl, { headers: apiHeaders })).json();
            const primary = Array.isArray(em) && (em.find((x) => x.primary && x.verified) || em[0]);
            if (!primary || !primary.email) throw new Error('GitHub account has no verified email');
            email = primary.email;
          }
        }
      } else {
        /* bridge callback — PKCE exchange against Supabase, then /auth/v1/user */
        const raw = cookies[OAUTH_STATE_COOKIE] || '';
        const parts = raw.split('.');
        if (parts.length !== 3 || parts[0] !== k || !parts[2]) {
          return oauthFail('invalid state cookie — start again from the login page');
        }
        if (stateQ && parts[1] && stateQ !== parts[1]) {
          return oauthFail('state mismatch — CSRF check failed');
        }
        const tokRes = await fetch(`${cfg.SUPABASE.url}/auth/v1/token?grant_type=pkce`, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            apikey: cfg.SUPABASE.key
          },
          body: JSON.stringify({ auth_code: code, code_verifier: parts[2] })
        });
        const tok = await tokRes.json().catch(() => ({}));
        if (!tokRes.ok || !tok.access_token) {
          throw new Error(tok.error_description || tok.error || `token exchange HTTP ${tokRes.status}`);
        }
        const uiRes = await fetch(`${cfg.SUPABASE.url}/auth/v1/user`, {
          headers: { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/json', apikey: cfg.SUPABASE.key }
        });
        const ui = await uiRes.json().catch(() => ({}));
        if (!uiRes.ok || !ui.email) throw new Error(ui.msg || ui.error_description || 'Supabase user has no email');
        const meta = ui.user_metadata || {};
        email = ui.email;
        name = meta.name || meta.full_name || meta.user_name || meta.preferred_username || null;
      }

      /* account registry: Supabase app_users when configured (persistent,
         VIP promo), else the KV/memory fallback below */
      let user = null;
      if (cfg.SUPABASE) {
        user = await upsertOauthUserSb(cfg.SUPABASE, email, name);
      } else {
        user = await upsertOauthUser(st, cfg, { email, name });
      }
      if (!user || !user.username) throw new Error('account store returned no user');
      await appendActLog(st, user.username, `login.${k}`, email);
      const token = await createSessionToken(
        cfg,
        user.username,
        user.plan,
        cfg.DEV.has(String(email).toLowerCase()) || cfg.DEV.has(String(user.username || '').toLowerCase()),
        isAdminEmail(cfg, email, user.username)
      );
      log('ok', `Signed in via ${k}: ${email} (${user.plan})`);
      return redirect(`${pub}/app`, [cookieHeader(SESSION_COOKIE, token, SESSION_TTL), clearState]);
    } catch (e) {
      return oauthFail(e && e.message ? e.message : e);
    }
  }

  return errResp('Not found.', 404);
}

/* -------------------------------------------------------------------- */
/*  Entry point                                                          */
/* -------------------------------------------------------------------- */

export default {
  async fetch(request, env, ctx) {
    const cfg = config(env);
    const st = store(env);
    const u = new URL(request.url);
    const { pathname } = u;

    if (request.method === 'OPTIONS') {
      /* CORS preflight for the device-quota endpoint (WebView / dev origins) */
      if (pathname === '/api/claim-free-quota') {
        const origin = corsOrigin(request, cfg);
        return new Response(null, {
          status: 204,
          headers: { Allow: 'POST, OPTIONS', ...(origin ? corsHeaders(origin) : {}) }
        });
      }
      return new Response(null, { status: 204, headers: { Allow: 'GET, POST, DELETE, OPTIONS' } });
    }

    if (pathname.startsWith('/api/') || pathname === '/api') {
      try {
        return await handleApi(request, env, cfg, st, pathname, ctx);
      } catch (e) {
        return errResp(`API error: ${e && e.message ? e.message : 'unknown'}`, 500);
      }
    }

    /* /app is the dashboard itself — off-limits without a session. The SPA
       has its own auth gate, but the HTML must not even be served to
       anonymous visitors ("no exceptions"): bounce them to /login on the
       PUBLIC_ORIGIN domain (asaveguard.pundify.tech), never the request
       host, so a workers.dev visitor lands on the custom domain too. */
    if (pathname === '/app' || pathname.startsWith('/app/')) {
      const session = await getSession(request, cfg);
      if (!session) {
        return Response.redirect(publicOrigin(request, u, cfg) + '/login', 302);
      }
    }

    /* /dev — Dev & Admin Console page (Strict Admin Guard). Anonymous
       visitors go to /login; signed-in NON-admin users are redirected
       straight back to the main page (/). Only the ADMIN_EMAIL match
       gets the console HTML at all. */
    if (pathname === '/dev' || pathname.startsWith('/dev/')) {
      const session = await getSession(request, cfg);
      if (!session) {
        return Response.redirect(publicOrigin(request, u, cfg) + '/login', 302);
      }
      if (!(await isAdminSession(cfg, st, session))) {
        return Response.redirect(publicOrigin(request, u, cfg) + '/', 302);
      }
    }

    /* everything else: static assets from dist/ (SPA fallback for /login, /app) */
    return env.ASSETS.fetch(request);
  }
};
