import express from 'express';
import path from 'node:path';
import fs from 'node:fs';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { QARunner, normalizeUrl } from './lib/runner.js';
import { explainReport } from './lib/explainer.js';
import { assistantReply } from './lib/assistant.js';
import { generateReportPdf } from './lib/report.js';
import { MobileRunner, listDevices } from './lib/modules/mobile-engine.js';
import { NetworkChaos } from './lib/modules/network-chaos.js';
import { TechLog } from './lib/modules/techlog.js';
import { moduleStatuses } from './lib/modules/index.js';
import { dbEnabled, verifyLoginDb, createSessionDb, getSessionDb, destroySessionDb, purgeExpiredSessionsDb, recordTestRunSafe, vipEmailsDb, incrTrialDeviceDb, incrUserRunsDb, upsertOauthUserDb, createPaymentDb, userEmailByIdDb } from './lib/auth-store.js';

/* ---- .env loader (no dependency): KEY=VALUE lines, existing env wins ---- */
try {
  const envPath = path.join(path.dirname(fileURLToPath(import.meta.url)), '.env');
  if (fs.existsSync(envPath)) {
    for (const line of fs.readFileSync(envPath, 'utf8').split(/\r?\n/)) {
      const m = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*)\s*$/);
      if (!m || line.trim().startsWith('#')) continue;
      const val = m[2].trim().replace(/^["']|["']$/g, '');
      if (!(m[1] in process.env)) process.env[m[1]] = val;
    }
  }
} catch {
  /* .env missing/unreadable → env vars stay as-is */
}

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
/*  Authentication & licensing — two storage modes                     */
/*   · Supabase/PostgreSQL (DATABASE_URL set): accounts in app_users,  */
/*     sessions in user_sessions (only the SHA-256 of the token),      */
/*     trial counters in trial_usage, VIP list in vip_emails,          */
/*     upgrade requests in payments.                                   */
/*   · Fallback (zero config): single env account + in-memory stores   */
/*     for sessions, trial counters and OAuth accounts.                */
/*  Plans: trial (6 free runs per device/account) · vip (email         */
/*  whitelist — free forever) · paid (activated after payment).        */
/*  OAuth: sign-in with Google and GitHub (client IDs from .env).      */
/* ------------------------------------------------------------------ */

const AUTH_USERNAME = process.env.AUTH_USERNAME || 'admin';
const AUTH_PASSWORD = process.env.AUTH_PASSWORD || 'asaveguard';
const SESSION_COOKIE = 'asvg_session';
const DEVICE_COOKIE = 'asvg_device';
const OAUTH_STATE_COOKIE = 'asvg_oauth';
const SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000; // 7 days
const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;
/* how many free runs a trial (anonymous device or trial account) gets */
const TRIAL_LIMIT = Math.max(0, parseInt(process.env.TRIAL_RUNS || '6', 10) || 6);

/* VIP emails = built-in defaults ∪ VIP_EMAILS env ∪ vip_emails table (DB) */
const VIP_EMAILS_DEFAULT = [
  'payshermann12@gmail.com',
  'payshermann26@gmail.com',
  'pay.shermann.ps@gmail.com',
  'orcap180@gmail.com'
];
const vipEnv = new Set(
  String(process.env.VIP_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
);
let vipDbCache = null;
let vipDbCacheAt = 0;
async function vipEmailSet() {
  if (dbEnabled() && Date.now() - vipDbCacheAt > 60000) {
    try {
      vipDbCache = new Set(await vipEmailsDb());
      vipDbCacheAt = Date.now();
    } catch {
      /* keep the previous cache on DB hiccups */
    }
  }
  const set = new Set(vipEnv);
  VIP_EMAILS_DEFAULT.forEach((e) => set.add(e));
  if (vipDbCache) vipDbCache.forEach((e) => set.add(String(e).toLowerCase()));
  return set;
}
const isVipEmail = async (email) => (email ? (await vipEmailSet()).has(String(email).toLowerCase()) : false);

/* Dev accounts (owner/team) — the only accounts allowed to point a test at
   the AsaveGuard app itself. Everyone else gets a hard block + warning. */
const devAccountSet = new Set([
  ...VIP_EMAILS_DEFAULT,
  'admin', // primary admin account (DB and/or env)
  String(process.env.AUTH_USERNAME || 'admin').trim().toLowerCase(),
  ...String(process.env.DEV_EMAILS || '')
    .split(',')
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
]);

function isProtectedTargetServer(raw) {
  const t = String(raw || '').trim().toLowerCase();
  if (!t) return false;
  let host = '';
  try {
    host = new URL(/^https?:\/\//.test(t) ? t : `http://${t}`).hostname;
  } catch {
    return false;
  }
  if (!host) return false;
  /* exact full-hostname match only — AsaveGuard's own hosts. Every other
     *.workers.dev / *.pages.dev / *.vercel.app / *.netlify.app and the rest
     of pundify.tech (root + sibling subdomains) stays scannable. */
  const hosts = new Set([
    'asaveguard.pundify.tech',
    'asaveguard.orcap180.workers.dev' // the app's own Workers deployment
  ]);
  if (process.env.PUBLIC_ORIGIN) {
    try { hosts.add(new URL(String(process.env.PUBLIC_ORIGIN)).hostname); } catch { /* ignore */ }
  }
  return hosts.has(host);
}

async function isDevAccount(sess) {
  if (!sess) return false;
  const names = [sess.username, sess.email].filter(Boolean).map((s) => String(s).toLowerCase());
  if (names.some((n) => devAccountSet.has(n))) return true;
  if (dbEnabled() && sess.userId && !sess.email) {
    try {
      const email = await userEmailByIdDb(sess.userId);
      return Boolean(email && devAccountSet.has(String(email).toLowerCase()));
    } catch {
      return false;
    }
  }
  return false;
}

/* OAuth 2.0 providers — endpoints are env-overridable so the flow can be
   exercised against a local mock IdP in tests */
const oauthCfg = {
  google: {
    id: process.env.GOOGLE_CLIENT_ID || '',
    secret: process.env.GOOGLE_CLIENT_SECRET || '',
    authUrl: process.env.GOOGLE_AUTH_URL || 'https://accounts.google.com/o/oauth2/v2/auth',
    tokenUrl: process.env.GOOGLE_TOKEN_URL || 'https://oauth2.googleapis.com/token',
    userUrl: process.env.GOOGLE_USERINFO_URL || 'https://openidconnect.googleapis.com/v1/userinfo',
    scope: process.env.GOOGLE_SCOPE || 'openid email profile'
  },
  github: {
    id: process.env.GITHUB_CLIENT_ID || '',
    secret: process.env.GITHUB_CLIENT_SECRET || '',
    authUrl: process.env.GITHUB_AUTH_URL || 'https://github.com/login/oauth/authorize',
    tokenUrl: process.env.GITHUB_TOKEN_URL || 'https://github.com/login/oauth/access_token',
    userUrl: process.env.GITHUB_USER_URL || 'https://api.github.com/user',
    emailsUrl: process.env.GITHUB_EMAILS_URL || 'https://api.github.com/user/emails',
    scope: process.env.GITHUB_SCOPE || 'read:user user:email'
  }
};
const oauthEnabled = (k) => Boolean(oauthCfg[k].id && oauthCfg[k].secret);

/* public origin for OAuth redirect URIs (reverse-proxy aware) */
function publicOrigin(req) {
  if (process.env.PUBLIC_ORIGIN) return String(process.env.PUBLIC_ORIGIN).replace(/\/+$/, '');
  const proto = String(req.headers['x-forwarded-proto'] || req.protocol || 'http').split(',')[0].trim();
  const host = req.headers['x-forwarded-host'] || req.headers.host || `localhost:${PORT}`;
  return `${proto}://${host}`;
}

const sessions = new Map(); // token → { exp, userId, username, email, plan } — fallback mode only
const trialDevices = new Map(); // deviceId → { runs } — anonymous trial (fallback mode)
const oauthMemUsers = new Map(); // email → { id, username, email, plan, runs } — OAuth (fallback mode)
const paymentsMem = []; // upgrade requests (fallback mode)

function parseCookies(header) {
  const out = {};
  if (!header) return out;
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i === -1) continue;
    try {
      out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
    } catch {
      /* malformed cookie value — ignore it */
    }
  }
  return out;
}

function validSessionMem(token) {
  if (!token) return null;
  const s = sessions.get(token);
  if (!s) return null;
  if (Date.now() > s.exp) {
    sessions.delete(token);
    return null;
  }
  return { userId: s.userId || null, username: s.username, email: s.email || null, plan: s.plan || 'trial', runsUsed: s.runsUsed || 0 };
}

/* pure extraction — no validity check (in order): HttpOnly cookie ·
   Authorization Bearer · ?token= */
function extractToken(req) {
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[SESSION_COOKIE]) return cookies[SESSION_COOKIE];
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  const q = req.query && typeof req.query.token === 'string' ? req.query.token : null;
  return q || null;
}

/* token → { userId, username, email, plan, runsUsed } | null. DB mode when
   configured, in-memory otherwise; fails CLOSED if the DB is unreachable. */
async function isValidSession(token) {
  if (!token) return null;
  if (dbEnabled()) {
    try {
      const r = await getSessionDb(token); // { user_id, username, plan, runs_used } | null
      if (!r) return null;
      return { userId: r.user_id, username: r.username, email: null, plan: r.plan || 'trial', runsUsed: Number(r.runs_used || 0) };
    } catch (e) {
      console.warn('[auth] session check failed (DB unreachable):', e.message);
      return null;
    }
  }
  return validSessionMem(token);
}

function setSessionCookie(res, token, maxAgeSec) {
  res.cookie(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: Math.max(0, maxAgeSec) * 1000
  });
}

/* anonymous device identity — 1-year cookie so the 3-run free trial is
   per device even before the visitor creates an account */
app.use((req, res, next) => {
  const c = parseCookies(req.headers.cookie || '')[DEVICE_COOKIE];
  if (c && /^[0-9a-f-]{36}$/i.test(c)) {
    req.deviceId = c;
    return next();
  }
  req.deviceId = crypto.randomUUID();
  res.cookie(DEVICE_COOKIE, req.deviceId, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 365 * 24 * 3600 * 1000
  });
  next();
});

/* resolve the license for a run request: VIP/paid → unlimited, trial →
   6 runs (per account when signed in, per device cookie when anonymous).
   Counters are incremented BEFORE the run starts. */
async function resolveLicense(req) {
  const sess = req.authUser || (await isValidSession(extractToken(req)));
  if (sess) {
    req.authUser = sess;
    const plan = sess.plan || 'trial';
    if (plan === 'vip' || plan === 'paid') return { allowed: true, plan, unlimited: true, limit: TRIAL_LIMIT };
    if (dbEnabled() && sess.userId) {
      try {
        const n = await incrUserRunsDb(sess.userId);
        return { allowed: n <= TRIAL_LIMIT, plan, runsUsed: n, limit: TRIAL_LIMIT, remaining: Math.max(0, TRIAL_LIMIT - n) };
      } catch (e) {
        console.warn('[license] counter failed:', e.message);
        return { allowed: false, plan, limit: TRIAL_LIMIT, runsUsed: sess.runsUsed || TRIAL_LIMIT };
      }
    }
    if (sess.email && oauthMemUsers.has(sess.email)) {
      const rec = oauthMemUsers.get(sess.email);
      rec.runs = (rec.runs || 0) + 1;
      return { allowed: rec.runs <= TRIAL_LIMIT, plan, runsUsed: rec.runs, limit: TRIAL_LIMIT, remaining: Math.max(0, TRIAL_LIMIT - rec.runs) };
    }
    return { allowed: true, plan, unlimited: true, limit: TRIAL_LIMIT }; // env owner account
  }
  /* anonymous — the free trial is account-bound now: refuse (nothing is
     burned) so quota can never be reset by clearing the device cookie */
  return {
    allowed: false,
    signinRequired: true,
    plan: 'trial',
    runsUsed: 0,
    limit: TRIAL_LIMIT,
    remaining: TRIAL_LIMIT
  };
}

/* OAuth account upsert (DB via SQL helper, memory otherwise) + VIP promotion */
async function upsertOauthUser({ email, name }) {
  if (dbEnabled()) return upsertOauthUserDb({ email, name });
  const mail = String(email).toLowerCase();
  let u = oauthMemUsers.get(mail);
  if (!u) {
    const base = (mail.split('@')[0] || 'user').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 24) || 'user';
    const taken = new Set([AUTH_USERNAME.toLowerCase()]);
    for (const x of oauthMemUsers.values()) taken.add(x.username.toLowerCase());
    let username = base;
    for (let i = 2; taken.has(username); i++) username = `${base}-${i}`.slice(0, 32);
    u = { id: crypto.randomUUID(), username, email: mail, plan: 'trial', runs: 0 };
    oauthMemUsers.set(mail, u);
  }
  if (await isVipEmail(mail)) u.plan = 'vip';
  return { id: u.id, username: u.username, email: u.email, plan: u.plan };
}

/* guard — LOGIN GATE: the app has no anonymous access, no exceptions.
   Only the sign-in surface itself stays open (provider status for the login
   page, session probe, password login, logout, OAuth round-trips). The trial
   is account-bound, so every other endpoint — including state/events/report
   and the /screenshots bug evidence — answers 401 until signed in. The /app
   dashboard page itself is also off-limits without a session. */
const PUBLIC_API = new Set([
  '/api/login',
  '/api/logout',
  '/api/auth/check',
  '/api/auth/google',
  '/api/auth/google/callback',
  '/api/auth/github',
  '/api/auth/github/callback',
  '/api/trial'
]);
const deny = (res, p) => (p.startsWith('/api/') ? res.status(401).json({ error: 'Not signed in.' }) : res.status(401).send('Not signed in.'));
app.use((req, res, next) => {
  const p = req.path || req.url.split('?')[0];
  /* the dashboard page itself — bounce anonymous visitors to /login */
  if (p === '/app' || p.startsWith('/app/')) {
    return isValidSession(extractToken(req))
      .then((sess) => (sess ? next() : res.redirect('/login')))
      .catch(() => res.redirect('/login')); // fail closed
  }
  /* /api/* and /screenshots (bug evidence) both need a session */
  if (!p.startsWith('/api/') && !p.startsWith('/screenshots')) return next();
  if (PUBLIC_API.has(p)) return next();
  isValidSession(extractToken(req))
    .then((sess) => {
      if (!sess) return deny(res, p);
      req.authUser = sess; // available to downstream routes
      next();
    })
    .catch(() => deny(res, p));
});

app.post('/api/login', async (req, res) => {
  const b = req.body || {};
  const username = String(b.username || '').trim();
  const password = String(b.password || '');
  if (!username || !password) {
    return res.status(400).json({ error: 'Username and password are required.' });
  }
  const ttlSec = Math.floor(SESSION_TTL_MS / 1000);

  /* database mode — Supabase verifies the bcrypt password inside PostgreSQL */
  if (dbEnabled()) {
    let user = null;
    try {
      user = await verifyLoginDb(username, password);
    } catch (e) {
      console.error('[auth] login query failed:', e.message);
      return res.status(503).json({ error: 'Auth database unreachable — try again shortly.' });
    }
    if (!user) return res.status(401).json({ error: 'Incorrect username or password.' });
    const token = crypto.randomBytes(32).toString('hex');
    try {
      await createSessionDb(token, user.id, {
        userAgent: req.headers['user-agent'] || null,
        ip: req.ip || null,
        ttlSec
      });
    } catch (e) {
      console.error('[auth] session write failed:', e.message);
      return res.status(503).json({ error: 'Auth database unreachable — try again shortly.' });
    }
    setSessionCookie(res, token, ttlSec);
    return res.json({ ok: true, token, username: user.username, plan: user.plan || 'trial' });
  }

  /* fallback mode — single account from env + in-memory session.
     The local owner account is effectively the admin → plan 'vip'. */
  const ok = username === AUTH_USERNAME && password === AUTH_PASSWORD;
  /* constant-ish small delay on failure to blunt brute-force guessing */
  const respond = () => {
    if (!ok) return res.status(401).json({ error: 'Incorrect username or password.' });
    const token = crypto.randomBytes(32).toString('hex');
    sessions.set(token, { exp: Date.now() + SESSION_TTL_MS, userId: null, username, email: null, plan: 'vip' });
    setSessionCookie(res, token, ttlSec);
    res.json({ ok: true, token, username, plan: 'vip' });
  };
  if (ok) return respond();
  setTimeout(respond, 300);
});

app.post('/api/logout', async (req, res) => {
  const t = extractToken(req);
  if (t) {
    if (dbEnabled()) {
      try {
        await destroySessionDb(t);
      } catch {
        /* cookie is cleared below regardless */
      }
    } else {
      sessions.delete(t);
    }
  }
  setSessionCookie(res, '', 0);
  res.json({ ok: true });
});

app.get('/api/auth/check', async (req, res) => {
  const sess = await isValidSession(extractToken(req));
  /* 200 even when anonymous — avoids the browser console 401 noise */
  if (!sess) return res.json({ authenticated: false });
  res.json({ authenticated: true, username: sess.username, plan: sess.plan || 'trial' });
});

/* ---------- licensing status for the UI (public) ---------- */
app.get('/api/trial', async (req, res) => {
  const sess = await isValidSession(extractToken(req));
  let plan = 'trial';
  let username = null;
  let runsUsed = 0;
  if (sess) {
    plan = sess.plan || 'trial';
    username = sess.username;
    runsUsed = sess.runsUsed || 0;
    if (sess.email && oauthMemUsers.has(sess.email)) runsUsed = oauthMemUsers.get(sess.email).runs || 0;
  } else {
    const t = trialDevices.get(req.deviceId);
    runsUsed = t ? t.runs : 0;
  }
  const unlimited = plan === 'vip' || plan === 'paid';
  res.json({
    authenticated: Boolean(sess),
    anonymous: !sess,
    username,
    plan,
    unlimited,
    runsUsed,
    trialLimit: TRIAL_LIMIT,
    remaining: unlimited ? null : Math.max(0, TRIAL_LIMIT - runsUsed),
    providers: { google: oauthEnabled('google'), github: oauthEnabled('github') }
  });
});

/* ---------- OAuth 2.0 — Google & GitHub ---------- */
app.get('/api/auth/:provider', (req, res) => {
  const k = req.params.provider;
  if ((k !== 'google' && k !== 'github') || !oauthEnabled(k)) {
    return res.status(501).json({ error: `${k} OAuth is not configured — set ${k.toUpperCase()}_CLIENT_ID and ${k.toUpperCase()}_CLIENT_SECRET in .env.` });
  }
  const c = oauthCfg[k];
  const state = crypto.randomBytes(16).toString('hex');
  res.cookie(OAUTH_STATE_COOKIE, `${k}.${state}`, { httpOnly: true, sameSite: 'lax', path: '/', maxAge: OAUTH_STATE_TTL_MS });
  const url = new URL(c.authUrl);
  url.searchParams.set('client_id', c.id);
  url.searchParams.set('redirect_uri', `${publicOrigin(req)}/api/auth/${k}/callback`);
  url.searchParams.set('scope', c.scope);
  url.searchParams.set('state', state);
  url.searchParams.set('response_type', 'code');
  if (k === 'google') url.searchParams.set('prompt', 'select_account');
  res.redirect(url.toString());
});

app.get('/api/auth/:provider/callback', async (req, res) => {
  const k = req.params.provider;
  if ((k !== 'google' && k !== 'github') || !oauthEnabled(k)) return res.status(400).send('OAuth not configured.');
  const cookieState = parseCookies(req.headers.cookie || '')[OAUTH_STATE_COOKIE] || '';
  res.cookie(OAUTH_STATE_COOKIE, '', { httpOnly: true, sameSite: 'lax', path: '/', maxAge: 0 });
  if (!req.query.code || cookieState !== `${k}.${req.query.state || ''}`) {
    return res.status(400).send('Invalid OAuth state — CSRF check failed. Start again from the login page.');
  }
  const c = oauthCfg[k];
  try {
    const tokenRes = await fetch(c.tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded', Accept: 'application/json' },
      body: new URLSearchParams({
        client_id: c.id,
        client_secret: c.secret,
        code: String(req.query.code),
        grant_type: 'authorization_code',
        redirect_uri: `${publicOrigin(req)}/api/auth/${k}/callback`
      })
    });
    const tok = await tokenRes.json();
    if (!tok.access_token) throw new Error(tok.error_description || tok.error || 'no access_token from provider');
    const headers = { Authorization: `Bearer ${tok.access_token}`, Accept: 'application/json', 'User-Agent': 'AsaveGuard-QA-Tester' };
    let email = null;
    let name = null;
    if (k === 'google') {
      const ui = await (await fetch(c.userUrl, { headers })).json();
      if (!ui.email) throw new Error('Google account has no email');
      email = ui.email;
      name = ui.name || null;
    } else {
      const ui = await (await fetch(c.userUrl, { headers })).json();
      name = ui.name || ui.login || null;
      if (ui.email) {
        email = ui.email;
      } else {
        const em = await (await fetch(c.emailsUrl, { headers })).json();
        const primary = Array.isArray(em) && (em.find((x) => x.primary && x.verified) || em[0]);
        if (!primary || !primary.email) throw new Error('GitHub account has no verified email');
        email = primary.email;
      }
    }
    const user = await upsertOauthUser({ email, name });
    const token = crypto.randomBytes(32).toString('hex');
    const ttlSec = Math.floor(SESSION_TTL_MS / 1000);
    if (dbEnabled()) {
      await createSessionDb(token, user.id, { userAgent: req.headers['user-agent'] || null, ip: req.ip || null, ttlSec });
    } else {
      sessions.set(token, { exp: Date.now() + SESSION_TTL_MS, userId: user.id, username: user.username, email: user.email, plan: user.plan });
    }
    setSessionCookie(res, token, ttlSec);
    res.redirect('/app');
  } catch (e) {
    console.error(`[auth] ${k} oauth failed:`, e.message);
    res.redirect('/login?oauth_error=1');
  }
});

/* ---------- billing — paywall upgrade request (login required) ---------- */
app.post('/api/billing/request', async (req, res) => {
  const sess = await isValidSession(extractToken(req));
  if (!sess) return res.status(401).json({ error: 'Sign in first, then request the upgrade.' });
  let rec = null;
  if (dbEnabled() && sess.userId) {
    try {
      rec = await createPaymentDb(sess.userId, sess.email || `${sess.username}@local`);
    } catch (e) {
      console.warn('[billing] payment row failed:', e.message);
    }
  }
  if (!rec) {
    rec = { id: crypto.randomUUID(), email: sess.email || `${sess.username}@local`, status: 'pending', created_at: new Date().toISOString() };
    paymentsMem.push(rec);
  }
  res.json({ ok: true, payment: rec });
});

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
  runUserId: null, // app_users.id of the signed-in user who started the current run (DB mode)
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
    browserProxy = null, // optional global proxy for the test browser (http(s)://host:port or socks5://host:port)
    securityScan = null // { enabled: bool, activeProbes: bool, fileProbe: bool, urlProbe: bool } — Security Scanner options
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
  if (mode !== 'smoke' && mode !== 'chaos' && mode !== 'security') {
    return res.status(400).json({ error: 'Mode must be "smoke", "chaos", or "security".' });
  }
  if (!isNative && !['both', 'desktop', 'mobile'].includes(viewportMode)) {
    return res.status(400).json({ error: 'viewportMode must be "both", "desktop", or "mobile".' });
  }

  /* protected-target guard — the AsaveGuard app itself is off-limits unless
     the signed-in account is a dev account (owner/team) */
  if (!isNative && target && !(await isDevAccount(req.authUser || null)) && isProtectedTargetServer(target)) {
    return res.status(403).json({
      error:
        'Target terlarang: asaveguard.pundify.tech / aplikasi ini tidak boleh dijadikan target test. (Protected target — this app cannot be scanned.)',
      warning: 'PROTECTED_TARGET'
    });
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

  /* ---- trial / plan license gate (AFTER validation so a bad request never
         burns a free run): trial = 6 runs, vip/paid = unlimited ---- */
  const lic = await resolveLicense(req);
  state.runUserId = req.authUser?.userId || null; // for test_runs history (DB mode)
  if (!lic.allowed) {
    if (lic.signinRequired) {
      /* anonymous caller — the trial is account-bound, so sign in first */
      return res.status(401).json({
        error: 'Sign in to start your free trial — 6 free runs per account.',
        code: 'SIGNIN_REQUIRED'
      });
    }
    return res.status(402).json({
      error: `Free trial used up (${lic.runsUsed}/${lic.limit} runs). Sign in and upgrade to keep testing.`,
      code: 'TRIAL_EXHAUSTED',
      used: lic.runsUsed,
      limit: lic.limit,
      plan: lic.plan
    });
  }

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
        securityScan:
          mode === 'security'
            ? {
                enabled: true, // the Security mode always scans
                activeProbes: !(securityScan && securityScan.activeProbes === false),
                fileProbe: !(securityScan && securityScan.fileProbe === false),
                urlProbe: !(securityScan && securityScan.urlProbe === false)
              }
            : securityScan && securityScan.enabled
            ? {
                enabled: true,
                activeProbes: !(securityScan.activeProbes === false),
                fileProbe: !(securityScan.fileProbe === false),
                urlProbe: !(securityScan.urlProbe === false)
              }
            : null,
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
  /* persist run history when the Supabase/Postgres auth store is enabled
     (best-effort — never breaks the scan pipeline) */
  if (dbEnabled() && state.target) {
    recordTestRunSafe({
      userId: state.runUserId || null,
      targetUrl: state.target,
      mode: state.mode,
      status: summary.aborted ? 'aborted' : 'done',
      stats: { ...state.stats, startedAt: state.startedAt, finishedAt: state.finishedAt },
      issues: state.issues
    });
  }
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
    baseUrl: typeof b.baseUrl === 'string' ? b.baseUrl.trim().slice(0, 200) || null : null,
    /* AI provider selection (Settings popover): 'gemini' | 'openai' | 'auto'.
       'auto' prefers Gemini 2.5 when a key is available, then falls back. */
    provider:
      b.provider === 'gemini' || b.provider === 'openai' || b.provider === 'auto' ? b.provider : 'auto',
    model: typeof b.model === 'string' ? b.model.trim().slice(0, 60) || null : null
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
/*  AI Assistant — in-app help & usage guide                           */
/*  Answers questions about AsaveGuard itself from a built-in          */
/*  knowledge base (AI chain first, local fallback always works).      */
/* ------------------------------------------------------------------ */

app.post('/api/assistant', async (req, res) => {
  const b = req.body || {};
  const question = String(b.question || '').trim().slice(0, 600);
  if (!question) {
    return res.status(400).json({ error: 'Please type a question first.' });
  }
  const aiCfg = {
    apiKey: typeof b.apiKey === 'string' ? b.apiKey.trim().slice(0, 200) || null : null,
    baseUrl: typeof b.baseUrl === 'string' ? b.baseUrl.trim().slice(0, 200) || null : null,
    provider:
      b.provider === 'gemini' || b.provider === 'openai' || b.provider === 'auto' ? b.provider : 'auto',
    model: typeof b.model === 'string' ? b.model.trim().slice(0, 60) || null : null
  };
  const appState = state.status
    ? `status=${state.status}, target=${state.target || 'none'}, mode=${state.mode || 'none'}, issues=${(state.issues || []).length}`
    : '';
  try {
    const reply = await assistantReply({
      question,
      history: Array.isArray(b.history) ? b.history : [],
      language: b.language === 'en' ? 'en' : 'id',
      aiCfg,
      appState
    });
    res.json(reply);
  } catch (e) {
    console.error('[assistant] unexpected error:', e && e.message ? e.message : e);
    res.status(500).json({ error: 'The assistant could not answer right now — try again.' });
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

/* express.static is safe even when DIST_DIR does not exist yet (it just
   calls next()); registering it unconditionally means a rebuild after
   startup is picked up without restarting the server. */
app.use(express.static(DIST_DIR));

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
  /* auth mode summary + periodic purge of expired DB sessions */
  if (dbEnabled()) {
    console.log('[AsaveGuard] auth: Supabase/PostgreSQL accounts (DATABASE_URL set)');
    purgeExpiredSessionsDb()
      .then((n) => console.log(`[AsaveGuard] auth: purged ${n} expired session(s)`))
      .catch((e) => console.warn('[AsaveGuard] auth: initial purge failed:', e.message));
    setInterval(() => purgeExpiredSessionsDb().catch(() => {}), 6 * 60 * 60 * 1000).unref();
  } else {
    console.log(`[AsaveGuard] auth: single env account ("${AUTH_USERNAME}") + in-memory sessions — set DATABASE_URL for Supabase accounts`);
  }
  console.log(`[AsaveGuard] licensing: free trial = ${TRIAL_LIMIT} run(s), VIP emails = ${VIP_EMAILS_DEFAULT.length + vipEnv.size}, OAuth google:${oauthEnabled('google') ? 'on' : 'off'} github:${oauthEnabled('github') ? 'on' : 'off'}`);
  /* AI provider boot summary (keys masked) — the chain is
     Gemini → OpenAI-compatible (e.g. Groq) → built-in z-ai → rule-based */
  const mask = (k) => (k ? `${k.slice(0, 5)}…${k.slice(-4)}` : 'not set');
  console.log(`[AsaveGuard] AI: Gemini key ${mask(process.env.GEMINI_API_KEY || process.env.GOOGLE_API_KEY)} (model ${process.env.GEMINI_MODEL || 'gemini-3.5-flash'}), OpenAI-compatible key ${mask(process.env.OPENAI_API_KEY)}${process.env.OPENAI_BASE_URL ? ` @ ${process.env.OPENAI_BASE_URL}` : ''}, built-in z-ai fallback always available`);
});
