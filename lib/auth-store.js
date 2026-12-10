/* Auth store — persistent accounts & sessions in Supabase (PostgreSQL).
   Activated by setting DATABASE_URL (Supabase → Project Settings → Database →
   Connection string) after running supabase-schema.sql. When it is absent the
   server falls back to the single .env account + in-memory sessions, so the
   app keeps working with zero configuration.

   Password verification happens INSIDE the database (bcrypt via pgcrypto) and
   only the SHA-256 of session tokens is ever stored, never the raw token. */
import crypto from 'node:crypto';

let poolPromise = null;

export function dbEnabled() {
  return Boolean(process.env.DATABASE_URL);
}

async function getPool() {
  if (!dbEnabled()) return null;
  if (!poolPromise) {
    poolPromise = (async () => {
      const pg = (await import('pg')).default;
      const pool = new pg.Pool({
        connectionString: process.env.DATABASE_URL,
        max: 5,
        idleTimeoutMillis: 30000,
        connectionTimeoutMillis: 8000
      });
      pool.on('error', () => {}); /* never crash the server on idle client errors */
      return pool;
    })();
  }
  return poolPromise;
}

/* verify credentials → { id, username, role, plan, runs_used } | null
   (the DB does the bcrypt check) */
export async function verifyLoginDb(username, password) {
  const pool = await getPool();
  const { rows } = await pool.query('select id, username, role, plan, runs_used from public.verify_user_login($1, $2)', [
    String(username || ''),
    String(password || '')
  ]);
  return rows[0] || null;
}

/* persist a session (stores SHA-256 of the token); returns expires_at */
export async function createSessionDb(token, userId, { userAgent = null, ip = null, ttlSec = 604800 } = {}) {
  const pool = await getPool();
  await pool.query('select public.create_user_session($1, $2, $3, $4, $5::interval)', [
    userId,
    token,
    userAgent,
    ip,
    `${Math.floor(ttlSec)} seconds`
  ]);
}

/* token → { user_id, username, plan, runs_used } | null (touches last_seen_at) */
export async function getSessionDb(token) {
  const pool = await getPool();
  const { rows } = await pool.query('select user_id, username, plan, runs_used from public.get_valid_session($1)', [token]);
  return rows[0] || null;
}

export async function destroySessionDb(token) {
  const pool = await getPool();
  await pool.query('select public.destroy_user_session($1)', [token]);
}

/* e-mail of an account by id — used by the protected-target (dev bypass) guard */
export async function userEmailByIdDb(userId) {
  const pool = await getPool();
  const { rows } = await pool.query('select email from public.app_users where id = $1', [userId]);
  return rows[0] ? rows[0].email : null;
}

/* delete expired sessions; returns the number of rows removed */
export async function purgeExpiredSessionsDb() {
  const pool = await getPool();
  const { rows } = await pool.query('select public.purge_expired_sessions() as purged');
  return Number(rows[0]?.purged || 0);
}

/* save a finished run into public.test_runs (best-effort, never throws) */
export async function recordTestRunDb({ userId = null, targetUrl, mode, status, stats, issues }) {
  const pool = await getPool();
  await pool.query(
    `insert into public.test_runs (user_id, target_url, mode, status, stats, issues, started_at, finished_at)
     values ($1, $2, $3, $4, $5::jsonb, $6::jsonb, $7, $8)`,
    [
      userId,
      String(targetUrl || ''),
      String(mode || ''),
      String(status || 'done'),
      JSON.stringify(stats || {}),
      JSON.stringify(issues || []),
      new Date(stats?.startedAt || Date.now()),
      new Date(stats?.finishedAt || Date.now())
    ]
  );
}

/* log a run into test_runs without ever breaking the scan pipeline */
export async function recordTestRunSafe(payload) {
  try {
    await recordTestRunDb(payload);
    return true;
  } catch (e) {
    console.warn('[auth] test_runs insert skipped:', e.message);
    return false;
  }
}

export function sha256(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

/* ------------------------------------------------------------------ */
/*  Trial / VIP / payments / OAuth (DB mode)                           */
/* ------------------------------------------------------------------ */

/* VIP emails from the vip_emails table (union'd with the env list in server.js) */
export async function vipEmailsDb() {
  const pool = await getPool();
  const { rows } = await pool.query('select email from public.vip_emails');
  return rows.map((r) => String(r.email).toLowerCase());
}

/* anonymous trial counter per device cookie → runs_used */
export async function incrTrialDeviceDb(deviceId, ip, userAgent) {
  const pool = await getPool();
  const { rows } = await pool.query('select public.incr_trial_device($1, $2, $3) as runs', [
    String(deviceId),
    ip,
    userAgent
  ]);
  return Number(rows[0]?.runs || 0);
}

/* per-account run counter (plan 'trial') → runs_used */
export async function incrUserRunsDb(userId) {
  const pool = await getPool();
  const { rows } = await pool.query('select public.incr_user_runs($1) as runs', [userId]);
  return Number(rows[0]?.runs || 0);
}

/* current runs_used for an account without incrementing */
export async function getUserRunsDb(userId) {
  const pool = await getPool();
  const { rows } = await pool.query('select runs_used, plan from public.app_users where id = $1', [userId]);
  return rows[0] || null;
}

/* create-or-update an OAuth (Google/GitHub) account by email; auto-promotes
   VIP emails to the 'vip' plan. → { id, username, email, plan } */
export async function upsertOauthUserDb({ email, name }) {
  const pool = await getPool();
  const mail = String(email || '').toLowerCase();
  const base = (mail.split('@')[0] || 'user').replace(/[^A-Za-z0-9._-]/g, '').slice(0, 24) || 'user';
  const client = await pool.connect();
  try {
    await client.query('begin');
    let user = null;
    const existing = await client.query('select id, username, email, plan from public.app_users where lower(email) = $1 limit 1', [mail]);
    if (existing.rows.length) {
      user = existing.rows[0];
      await client.query('update public.app_users set display_name = coalesce($2, display_name), last_login_at = now() where id = $1', [user.id, name || null]);
    } else {
      /* unique username: base, base-2, base-3 … */
      let username = base;
      for (let i = 2; ; i++) {
        const clash = await client.query('select 1 from public.app_users where username = $1 limit 1', [username]);
        if (!clash.rows.length) break;
        username = `${base}-${i}`.slice(0, 32);
      }
      const ins = await client.query(
        `insert into public.app_users (username, email, display_name, plan)
         values ($1, $2, $3, 'trial') returning id, username, email, plan`,
        [username, mail, name || null]
      );
      user = ins.rows[0];
    }
    await client.query('select public.apply_vip_by_email($1, $2)', [user.id, mail]);
    const after = await client.query('select id, username, email, plan, runs_used from public.app_users where id = $1', [user.id]);
    await client.query('commit');
    return after.rows[0];
  } catch (e) {
    await client.query('rollback').catch(() => {});
    throw e;
  } finally {
    client.release();
  }
}

/* record an upgrade request (paywall) → pending payments row */
export async function createPaymentDb(userId, email, note) {
  const pool = await getPool();
  const { rows } = await pool.query(
    `insert into public.payments (user_id, email, note) values ($1, $2, $3)
     returning id, email, status, created_at`,
    [userId, String(email).toLowerCase(), note || null]
  );
  return rows[0];
}
