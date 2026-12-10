/* ------------------------------------------------------------------ */
/*  Security Scanner — database security & vulnerability detection      */
/*                                                                     */
/*  A passive-first scanning phase that runs inside the QA run and      */
/*  reports findings through the same addIssue() pipeline as the rest   */
/*  of the engine, so every security hole shows up in the Bug           */
/*  Inspector, the AI Summary and the PDF report automatically.         */
/*                                                                     */
/*  Checks:                                                             */
/*   A. HTTP response scan   — database error messages leaked to the    */
/*                              browser (MySQL/PostgreSQL/SQLite/       */
/*                              MSSQL/Oracle/MongoDB/ORM fingerprints), */
/*                              hard-coded secrets & credentials,       */
/*                              directory listings                      */
/*   B. Security headers     — CSP, X-Frame-Options, XCTO, HSTS,        */
/*                              Referrer-Policy, Server version banner  */
/*   C. Cookie flags         — HttpOnly / Secure / SameSite             */
/*   D. Transport            — credentials over plain HTTP              */
/*   E. Sensitive paths      — .env, .git, DB backups, phpMyAdmin/      */
/*                              Adminer/pgAdmin/mongo-express panels,   */
/*                              phpinfo, actuator, /debug/vars,         */
/*                              swagger, metrics, .DS_Store …           */
/*                              (SPA-fallback aware: every probe is     */
/*                              compared against a random-404 baseline) */
/*   F. CORS                 — wildcard/reflective ACAO + credentials   */
/*   G. GraphQL              — introspection enabled                    */
/*   H. Active probes (opt)  — error-based SQLi via URL params (GET)    */
/*                              and forms (submit), reflected XSS       */
/*                                                                     */
/*  Every probe is abort-aware, time-boxed and rate-limited. Findings   */
/*  use the `sec-*` issue types.                                        */
/* ------------------------------------------------------------------ */

import crypto from 'node:crypto';

/* ------------------------------------------------------------------ */
/*  Fingerprints                                                       */
/* ------------------------------------------------------------------ */

/* Database engine error fingerprints — a match means the backend told
   the browser about its database (information disclosure, and the exact
   fingerprint attackers need for SQLi). */
const DB_ERRORS = [
  {
    engine: 'MySQL / MariaDB',
    re:
      /You have an error in your SQL syntax|mysqli?_[a-z_]+\(|MySQLSyntaxErrorException|MariaDB server version|Warning:\s*mysql_|Uncaught mysqli_sql_exception|SQLSTATE\[42000\]/i
  },
  {
    engine: 'PostgreSQL',
    re:
      /pg_query\(|pg_exec\(|PostgreSQL query failed|ERROR:\s+syntax error at or near|org\.postgresql\.util\.PSQLException|org\.postgresql\.jdbc/i
  },
  {
    engine: 'SQLite',
    re:
      /SQLiteException|SQLITE_ERROR|sqlite3\.OperationalError|sqlite3\.IntegrityError|SQLite3::query|unrecognized token:|no such table:|no such column:/i
  },
  {
    engine: 'Microsoft SQL Server',
    re:
      /Microsoft OLE DB Provider for SQL Server|ODBC SQL Server Driver|SQLServer JDBC Driver|Unclosed quotation mark after the character string|SqlException:/i
  },
  { engine: 'Oracle', re: /ORA-\d{5}:|OracleException|oci_execute\(/i },
  {
    engine: 'MongoDB',
    re:
      /MongoError|MongoServerSelectionError|MongoNetworkError|ECONNREFUSED 127\.0\.0\.1:27017|BSONTypeError| BSONError|requires authentication.*MongoDB/i
  },
  {
    engine: 'Database / ORM (generic)',
    re:
      /SequelizeDatabaseError|SequelizeConnectionError|SequelizeValidationError|PrismaClientKnownRequestError|PrismaClientValidationError|Doctrine\\DBAL\\Exception|HibernateException|PDOException|SQLSTATE\[|\[Knex|Ecto\.QueryError/i
  }
];

/* Connection string with embedded credentials: mongodb://user:pass@… */
const CRED_URL_RE =
  /\b(mongodb(?:\+srv)?|mysql|postgres(?:ql)?|redis|rediss|amqps?|mssql|jdbc:[a-z0-9]+):\/\/[^\s"'<>@]{1,120}@/i;

/* .env style database credential assignment (used for .env signatures) */
const ENV_DB_RE = /^\s*(?:[A-Z0-9_]*(?:DB|DATABASE|MYSQL|MARIADB|POSTGRES|PG|MONGO|REDIS|SQL)[A-Z0-9_]*|DB_[A-Z0-9_]+)\s*=\s*\S+/m;

/* High-confidence secret patterns — never scanned on arbitrary HTML. */
const SECRET_RES = [
  { name: 'AWS Access Key ID', re: /AKIA[0-9A-Z]{16}/ },
  { name: 'Stripe live secret key', re: /sk_live_[0-9a-zA-Z]{16,}/ },
  { name: 'GitHub personal token', re: /ghp_[0-9A-Za-z]{36}/ },
  { name: 'Slack token', re: /xox[bp]-[0-9A-Za-z-]{10,}/ },
  { name: 'Google API key', re: /AIza[0-9A-Za-z_-]{35}/ },
  { name: 'Private key block', re: /-----BEGIN (?:RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  {
    name: 'Credentials in a database connection string',
    re: CRED_URL_RE
  }
];

/* Broad secret assignments — only checked in machine responses (.env
   content, JSON bodies), never on regular HTML pages, to keep the
   false-positive rate low. */
const SECRET_ASSIGN_RE =
  /^\s*(?:[A-Z0-9_]*(?:SECRET|API_?KEY|TOKEN|PASSWORD|PASSWD|PRIVATE_KEY|ACCESS_KEY)[A-Z0-9_]*)\s*[=:]\s*['"]?[^\s'"]{6,}/im;

/* Directory-listing markers */
const LISTING_RE = /<title>\s*Index of\s*\/|Directory listing for\s*\/|<h1>Index of\s*\//i;

const SERVER_VERSION_RE =
  /\b(?:apache|nginx|express|iis|tomcat|jetty|litespeed|nodejs?|php\/?[\d.]+)\/[\d.]+[^,\s]*(?:\s*\([^)]*\))?/i;

/* SQLi probe payloads (error-based) — safe-by-design: only SELECT-ish
   tautologies and comment markers, no DROP/DELETE/UPDATE anywhere. */
const SQLI_URL_PAYLOADS = ["'", "' OR '1'='1", "1' ORDER BY 1-- "];
const SQLI_FORM_PAYLOAD = "' OR '1'='1";
/* email fields face native browser validation — keep the payload format-valid
   (no spaces, valid local@domain shape) while still carrying the quote */
const SQLI_FORM_PAYLOAD_EMAIL = "'OR'1'='1'@asvg.probe";
const XSS_FORM_PAYLOAD = 'asvgprobe"><svg onload=alert(1)>';

/* ------------------------------------------------------------------ */
/*  Sensitive path catalogue                                           */
/*  sig(body, headers) decides whether the response is really the      */
/*  sensitive resource (guards against SPA fallback pages).            */
/* ------------------------------------------------------------------ */

const envSig = (t) => /^[A-Za-z0-9_.]+\s*=\s*\S+/m.test(t) && (ENV_DB_RE.test(t) || SECRET_ASSIGN_RE.test(t));
const zipSig = (_t, h) => (h && h['content-type'] || '').includes('zip');

const SENSITIVE_PATHS = [
  { p: '/.env', name: '.env — environment file with secrets', sev: 'critical', sig: envSig },
  { p: '/.env.local', name: '.env.local — environment file with secrets', sev: 'critical', sig: envSig },
  { p: '/.env.production', name: '.env.production — environment file with secrets', sev: 'critical', sig: envSig },
  { p: '/.env.backup', name: '.env.backup — environment file with secrets', sev: 'critical', sig: envSig },
  { p: '/.env.old', name: '.env.old — environment file with secrets', sev: 'critical', sig: envSig },
  { p: '/.git/config', name: '.git/config — git repository exposed', sev: 'critical', sig: (t) => /\[(?:core|remote|branch)/i.test(t) },
  { p: '/.git/HEAD', name: '.git/HEAD — git repository exposed', sev: 'critical', sig: (t) => /ref:\s*refs\//i.test(t) },
  { p: '/.git/logs/HEAD', name: '.git/logs — git commit history exposed', sev: 'warning', sig: (t) => /\d+\s+[+-]\d{4}\t/ .test(t) },
  { p: '/web.config', name: 'web.config — IIS configuration exposed', sev: 'critical', sig: (t) => /<configuration/i.test(t) },
  { p: '/.htaccess', name: '.htaccess — server configuration exposed', sev: 'warning', sig: (t) => /RewriteRule|<Directory|Require|Deny|Allow/i.test(t) },
  { p: '/backup.sql', name: 'backup.sql — database dump exposed', sev: 'critical', sig: (t) => /CREATE TABLE|INSERT INTO|BEGIN TRANSACTION/i.test(t) },
  { p: '/db.sql', name: 'db.sql — database dump exposed', sev: 'critical', sig: (t) => /CREATE TABLE|INSERT INTO|BEGIN TRANSACTION/i.test(t) },
  { p: '/database.sql', name: 'database.sql — database dump exposed', sev: 'critical', sig: (t) => /CREATE TABLE|INSERT INTO|BEGIN TRANSACTION/i.test(t) },
  { p: '/dump.sql', name: 'dump.sql — database dump exposed', sev: 'critical', sig: (t) => /CREATE TABLE|INSERT INTO|BEGIN TRANSACTION/i.test(t) },
  { p: '/backup.zip', name: 'backup.zip — backup archive exposed', sev: 'critical', sig: zipSig },
  { p: '/backup.tar.gz', name: 'backup.tar.gz — backup archive exposed', sev: 'critical', sig: zipSig },
  { p: '/site.tar.gz', name: 'site.tar.gz — backup archive exposed', sev: 'critical', sig: zipSig },
  { p: '/db.sqlite', name: 'db.sqlite — SQLite database file exposed', sev: 'critical', sig: (t) => /^SQLite format 3/.test(t.slice(0, 15)) },
  { p: '/database.sqlite', name: 'database.sqlite — SQLite database file exposed', sev: 'critical', sig: (t) => /^SQLite format 3/.test(t.slice(0, 15)) },
  { p: '/db.sqlite3', name: 'db.sqlite3 — SQLite database file exposed', sev: 'critical', sig: (t) => /^SQLite format 3/.test(t.slice(0, 15)) },
  { p: '/composer.json', name: 'composer.json — backend dependency manifest exposed', sev: 'warning', sig: (t) => /"require"\s*:\s*\{/.test(t) },
  { p: '/package.json', name: 'package.json — dependency manifest exposed on the web root', sev: 'warning', sig: (t) => /"dependencies"\s*:|"devDependencies"\s*:/i.test(t) },
  { p: '/phpmyadmin/', name: 'phpMyAdmin — database admin panel exposed', sev: 'critical', sig: (t) => /phpmyadmin|pma_theme|pmadb|PMA_VERSION/i.test(t) },
  { p: '/phpmyadmin/index.php', name: 'phpMyAdmin — database admin panel exposed', sev: 'critical', sig: (t) => /phpmyadmin|pma_theme|pmadb|PMA_VERSION/i.test(t) },
  { p: '/pma/', name: 'phpMyAdmin (/pma/) — database admin panel exposed', sev: 'critical', sig: (t) => /phpmyadmin|PMA_VERSION/i.test(t) },
  { p: '/adminer.php', name: 'Adminer — database admin panel exposed', sev: 'critical', sig: (t) => /adminer/i.test(t) && /<(title|form|h1)/i.test(t) },
  { p: '/adminer/', name: 'Adminer — database admin panel exposed', sev: 'critical', sig: (t) => /adminer/i.test(t) && /<(title|form|h1)/i.test(t) },
  { p: '/pgadmin/', name: 'pgAdmin — PostgreSQL admin panel exposed', sev: 'critical', sig: (t) => /pgadmin/i.test(t) },
  { p: '/mongo-express/', name: 'mongo-express — MongoDB admin panel exposed', sev: 'critical', sig: (t) => /mongo-?express/i.test(t) },
  { p: '/cpanel', name: 'cPanel login exposed', sev: 'warning', sig: (t) => /cpanel|webmail/i.test(t) && /login|<form/i.test(t) },
  { p: '/phpinfo.php', name: 'phpinfo() page exposed — full server configuration visible', sev: 'critical', sig: (t) => /phpinfo\(\)|PHP Version \d/i.test(t) },
  { p: '/info.php', name: 'phpinfo() page exposed — full server configuration visible', sev: 'critical', sig: (t) => /phpinfo\(\)|PHP Version \d/i.test(t) },
  { p: '/test.php', name: 'phpinfo() test page exposed', sev: 'warning', sig: (t) => /phpinfo\(\)/i.test(t) },
  { p: '/server-status', name: '/server-status — Apache runtime status exposed', sev: 'warning', sig: (t) => /Apache Server Status|Server Version:|Server Uptime/i.test(t) },
  { p: '/server-info', name: '/server-info — Apache configuration info exposed', sev: 'warning', sig: (t) => /Apache Server Information/i.test(t) },
  { p: '/actuator/env', name: '/actuator/env — Spring Boot environment (secrets) exposed', sev: 'critical', sig: (t) => /propertySources|spring\.datasource|management\.endpoint/i.test(t) },
  { p: '/actuator', name: '/actuator — Spring Boot management endpoint exposed', sev: 'warning', sig: (t) => /"_links"/.test(t) },
  { p: '/debug/vars', name: '/debug/vars — Go expvar runtime data exposed', sev: 'warning', sig: (t) => /"cmdline"|"memstats"/.test(t) },
  { p: '/debug/pprof/', name: '/debug/pprof — Go profiler exposed', sev: 'warning', sig: (t) => /Types of profiles available:/i.test(t) },
  { p: '/metrics', name: '/metrics — Prometheus metrics exposed', sev: 'warning', sig: (t) => /# (HELP|TYPE) /.test(t) },
  { p: '/swagger.json', name: '/swagger.json — API documentation exposed', sev: 'warning', sig: (t) => /"openapi"|"swagger"/i.test(t) },
  { p: '/openapi.json', name: '/openapi.json — API documentation exposed', sev: 'warning', sig: (t) => /"openapi"/i.test(t) },
  { p: '/v2/api-docs', name: '/v2/api-docs — API documentation exposed', sev: 'warning', sig: (t) => /"swagger"|"paths"/i.test(t) },
  { p: '/api-docs', name: '/api-docs — API documentation exposed', sev: 'warning', sig: (t) => /"openapi"|"swagger"|<title>[^<]*(api|swagger|openapi)[^<]*<\/title>/i.test(t) },
  { p: '/swagger-ui/', name: '/swagger-ui — API documentation UI exposed', sev: 'warning', sig: (t) => /swagger-ui|swagger/i.test(t) && /<title|<body/i.test(t) },
  { p: '/.DS_Store', name: '.DS_Store — macOS directory metadata exposed', sev: 'warning', sig: (t) => /\x00Bud1|\x00\x01Bud1/.test(t.slice(0, 64)) },
  { p: '/wp-config.php.bak', name: 'wp-config.php.bak — WordPress DB credentials exposed', sev: 'critical', sig: (t) => /DB_NAME|DB_PASSWORD/i.test(t) },
  { p: '/wp-config.php~', name: 'wp-config.php~ — WordPress DB credentials exposed', sev: 'critical', sig: (t) => /DB_NAME|DB_PASSWORD/i.test(t) },
  { p: '/wp-admin/', name: '/wp-admin — WordPress admin exposed', sev: 'warning', sig: (t) => /wp-admin|wp-login|wordpress/i.test(t) },
  { p: '/wp-login.php', name: '/wp-login.php — WordPress login exposed', sev: 'warning', sig: (t) => /wp-login|wp-admin/i.test(t) },
  { p: '/backup/', name: '/backup/ — directory listing exposed', sev: 'critical', sig: (t) => LISTING_RE.test(t) },
  { p: '/uploads/', name: '/uploads/ — directory listing exposed', sev: 'warning', sig: (t) => LISTING_RE.test(t) },
  { p: '/files/', name: '/files/ — directory listing exposed', sev: 'warning', sig: (t) => LISTING_RE.test(t) },
  { p: '/dump/', name: '/dump/ — directory listing exposed', sev: 'critical', sig: (t) => LISTING_RE.test(t) }
];

/* GraphQL endpoints for the introspection probe */
const GRAPHQL_PATHS = ['/graphql', '/api/graphql', '/v1/graphql'];

/* ------------------------------------------------------------------ */
/*  Helpers                                                            */
/* ------------------------------------------------------------------ */

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/**
 * Bounded-concurrency map that keeps the input order of the results.
 * The scanner uses it to run its HTTP probes in parallel instead of
 * one-request-at-a-time: identical checks, identical coverage, same report
 * order (workers only fetch, the caller evaluates + reports in order).
 */
async function mapLimit(items, limit, worker) {
  const results = new Array(items.length);
  let next = 0;
  const lanes = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const i = next++;
      if (i >= items.length) return;
      results[i] = await worker(items[i], i);
    }
  });
  await Promise.all(lanes);
  return results;
}

function titleCaseHeader(h) {
  return h.replace(/-/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase());
}

function snippet(text, match, width = 120) {
  const i = text.indexOf(match);
  if (i < 0) return match.slice(0, width);
  const start = Math.max(0, i - 20);
  return text.slice(start, start + width).replace(/\s+/g, ' ').trim();
}

function firstDbFingerprint(text) {
  for (const f of DB_ERRORS) {
    const m = text.match(f.re);
    if (m) return { engine: f.engine, match: m[0].slice(0, 120) };
  }
  return null;
}

/* ------------------------------------------------------------------ */
/*  The scanner                                                        */
/* ------------------------------------------------------------------ */

export class SecurityScanner {
  constructor(runner) {
    this.r = runner;
    this.aborted = () => runner.aborted;
    this.findings = 0;
    this.checked = 0;
    this.viewport = 'Desktop 1440px';
    this._host = null;
  }

  log(level, msg) {
    this.r.log(level, msg);
  }

  prog(base, span, frac) {
    this.r.setProgress(base + span * Math.min(1, Math.max(0, frac)));
  }

  /** Report one security finding through the standard issue pipeline. */
  report({ sev, type, title, detail, url, dedupeExtra, page }) {
    this.findings += 1;
    this.r.addIssue(
      {
        severity: sev,
        type,
        title,
        detail,
        url: url || (page && page.url()) || '',
        viewport: this.viewport,
        dedupeExtra,
        monitor: null
      },
      page || this.r._livePage
    );
  }

  /* ---------------- response fetching ---------------- */

  /** GET via the session-aware APIRequestContext (cookies included, no page noise). */
  async get(url, extraHeaders) {
    try {
      const res = await this.r._ctx.request.get(url, {
        headers: extraHeaders || undefined,
        timeout: 8000,
        failOnStatusCode: false
      });
      let body = '';
      try {
        body = await res.text();
      } catch {
        body = '';
      }
      return { status: res.status(), headers: res.headers(), body };
    } catch {
      return null;
    }
  }

  /* ---------------- phase A: response scan ---------------- */

  /**
   * Fetch the pages discovered by the crawl and scan the raw HTML/JSON for
   * leaked database errors, credentials/secrets and directory listings.
   */
  async scanPageResponses(urls, page) {
    const targets = [...new Set(urls)].slice(0, 7);
    /* parallel fetch (bounded) — evaluation & reporting stay in original order */
    const fetched = await mapLimit(targets, 5, async (u) => {
      if (this.aborted()) return { u, res: null };
      const res = await this.get(u);
      this.checked += 1;
      return { u, res };
    });
    for (const { u, res } of fetched) {
      if (this.aborted()) return;
      if (!res || res.status >= 400) continue;
      const ct = res.headers['content-type'] || '';
      const isHtml = ct.includes('text/html');
      const isJson = ct.includes('json') || /^\s*[[{]/.test(res.body.slice(0, 2));

      /* --- database error leakage (any content type) --- */
      const fp = firstDbFingerprint(res.body);
      if (fp) {
        this.log('error', `SEC: database error message leaked at ${u} (${fp.engine})`);
        this.report({
          sev: 'critical',
          type: 'sec-db-error',
          title: `Database error message leaked to the browser (${fp.engine})`,
          detail:
            `The response of ${u} contains a raw ${fp.engine} error ("${fp.match.slice(0, 80)}"). ` +
            `Raw database errors tell an attacker the exact engine/version and often the SQL query itself — the first step of SQL injection. ` +
            `Catch database exceptions server-side and show a generic error page instead.`,
          url: u,
          dedupeExtra: fp.engine,
          page
        });
      }

      /* --- directory listing (HTML only) --- */
      if (isHtml && LISTING_RE.test(res.body)) {
        this.log('warn', `SEC: directory listing enabled at ${u}`);
        this.report({
          sev: 'warning',
          type: 'sec-listing',
          title: 'Directory listing is enabled',
          detail:
            `${u} renders an auto-generated file index ("Index of /"). Anyone can browse the folder contents and ` +
            `discover files that should stay private. Disable directory listing / indexes on the web server.`,
          url: u,
          dedupeExtra: u,
          page
        });
      }

      /* --- high-confidence secrets (any content type) --- */
      if (!isHtml || isJson) {
        this.scanSecrets(res.body, u, page, true);
      } else {
        this.scanSecrets(res.body, u, page, false);
      }
    }
  }

  scanSecrets(body, url, page, broad) {
    for (const s of SECRET_RES) {
      const m = body.match(s.re);
      if (!m) continue;
      /* connection-string credentials in a plain HTML page can legitimately
         appear inside documentation/text — require JSON/env context for the
         generic "credentials in URL" rule unless the value is long */
      if (!broad && s.name === 'Credentials in a database connection string') continue;
      const preview = m[0].length > 8 ? m[0].slice(0, 4) + '•••••••' + m[0].slice(-2) : '•••••••';
      this.log('error', `SEC: ${s.name} exposed at ${url}`);
      this.report({
        sev: 'critical',
        type: 'sec-secret',
        title: `${s.name} exposed in the page response`,
        detail:
          `The response of ${url} contains what looks like a ${s.name} ("${preview}"). ` +
          `Secrets shipped to the browser can be harvested by anyone who opens devtools or views the source. ` +
          `Move the secret to a server-side environment variable and rotate the exposed credential immediately.`,
        url,
        dedupeExtra: s.name,
        page
      });
      break; // one secrets finding per response is enough
    }
    if (broad && SECRET_ASSIGN_RE.test(body)) {
      const m = body.match(SECRET_ASSIGN_RE);
      const key = (m[0].split(/[=:]/)[0] || '').trim().slice(0, 40);
      this.log('error', `SEC: secret assignment "${key}" exposed at ${url}`);
      this.report({
        sev: 'critical',
        type: 'sec-secret',
        title: `Secret value exposed ("${key}")`,
        detail:
          `${url} returns a secret assignment ("${key} = •••••••"). Configuration secrets in a public response ` +
          `usually mean a .env/config file or a debug endpoint is reachable. Remove the file from the web root and rotate the value.`,
        url,
        dedupeExtra: key,
        page
      });
    }
  }

  /* ---------------- phase B/C/D: headers, cookies, transport ---------------- */

  /**
   * Check security headers & cookie flags on the discovered pages (max 6
   * fetches) and the TLS transport of the target itself.
   */
  async checkHeaders(urls, page) {
    const targets = [...new Set(urls)].slice(0, 6);
    const missing = {}; // header -> { pages: [] }
    const cookieProblems = {}; // kind -> { cookie, pages: [] }
    let serverBanner = null;
    let anyHttps = false;

    /* parallel fetch (bounded) — per-page evaluation stays in original order */
    const fetched = await mapLimit(targets, 5, async (u) => {
      if (this.aborted()) return { u, res: null };
      const res = await this.get(u);
      this.checked += 1;
      return { u, res };
    });
    for (const { u, res } of fetched) {
      if (this.aborted()) return;
      if (!res || res.status >= 400 || !(res.headers['content-type'] || '').includes('text/html')) continue;

      const h = res.headers;
      const lower = {};
      for (const k of Object.keys(h)) lower[k.toLowerCase()] = h[k];
      const isHttps = u.toLowerCase().startsWith('https://');
      if (isHttps) anyHttps = true;

      const noteMissing = (name) => {
        missing[name] = missing[name] || { pages: [] };
        if (missing[name].pages.length < 3) missing[name].pages.push(u);
      };

      if (!lower['content-security-policy']) noteMissing('Content-Security-Policy');
      if (!lower['x-content-type-options']) noteMissing('X-Content-Type-Options');
      const hasFrameGuard =
        lower['x-frame-options'] || (lower['content-security-policy'] || '').toLowerCase().includes('frame-ancestors');
      if (!hasFrameGuard) noteMissing('X-Frame-Options');
      if (isHttps && !lower['strict-transport-security']) noteMissing('Strict-Transport-Security');
      if (!lower['referrer-policy']) noteMissing('Referrer-Policy');

      if (!serverBanner && lower['server'] && SERVER_VERSION_RE.test(lower['server'])) {
        serverBanner = lower['server'].slice(0, 80);
      }

      /* cookie flags */
      const rawCookies = [];
      if (lower['set-cookie']) {
        /* fetch + node expose set-cookie differently: string or array */
        if (Array.isArray(h['set-cookie'])) rawCookies.push(...h['set-cookie']);
        else rawCookies.push(...String(h['set-cookie']).split(/,(?=[^;]+?=)/));
      }
      for (const c of rawCookies) {
        const name = (c.split('=')[0] || '').trim();
        const lc = c.toLowerCase();
        const isSessionish = /session|sid|auth|token|jwt|login|remember/i.test(name) || name === 'connect.sid';
        if (!isSessionish) continue;
        if (!lc.includes('httponly')) {
          cookieProblems['httponly'] = cookieProblems['httponly'] || { cookie: name, pages: [] };
          if (cookieProblems['httponly'].pages.length < 2) cookieProblems['httponly'].pages.push(u);
        }
        if (isHttps && !lc.includes('secure')) {
          cookieProblems['secure'] = cookieProblems['secure'] || { cookie: name, pages: [] };
          if (cookieProblems['secure'].pages.length < 2) cookieProblems['secure'].pages.push(u);
        }
        if (!lc.includes('samesite')) {
          cookieProblems['samesite'] = cookieProblems['samesite'] || { cookie: name, pages: [] };
          if (cookieProblems['samesite'].pages.length < 2) cookieProblems['samesite'].pages.push(u);
        }
      }
    }

    /* report missing headers (one issue per header, deduped across pages) */
    const HEADER_INFO = {
      'Content-Security-Policy':
        'A Content-Security-Policy header blocks injected/inline malicious scripts (XSS). Serve one, e.g. default-src \'self\'.',
      'X-Content-Type-Options':
        'X-Content-Type-Options: nosniff stops the browser from MIME-sniffing uploads into executable content.',
      'X-Frame-Options':
        'Without X-Frame-Options (or CSP frame-ancestors) the app can be framed by another site — clickjacking becomes possible.',
      'Strict-Transport-Security':
        'Strict-Transport-Security forces browsers to keep using HTTPS after the first visit (blocks downgrade/cookie theft).',
      'Referrer-Policy':
        'A Referrer-Policy header limits how much URL information (sometimes tokens) leaks to third-party sites.'
    };
    for (const [name, info] of Object.entries(missing)) {
      this.log('warn', `SEC: missing ${name} header (${info.pages.length} page(s) checked)`);
      this.report({
        sev: 'warning',
        type: 'sec-header',
        title: `Missing security header: ${name}`,
        detail: `${name} is not set on ${info.pages.join(', ')}. ${HEADER_INFO[name] || ''}`,
        url: info.pages[0],
        dedupeExtra: name,
        page
      });
    }

    if (serverBanner) {
      this.log('warn', `SEC: server version disclosed: ${serverBanner}`);
      this.report({
        sev: 'warning',
        type: 'sec-header',
        title: 'Server software version disclosed in the Server header',
        detail:
          `The Server header advertises "${serverBanner}". Version banners make it trivial to match known CVEs against your ` +
          `infrastructure. Suppress/rewrite the Server and X-Powered-By headers.`,
        url: targets[0],
        dedupeExtra: serverBanner,
        page
      });
    }

    /* cookie problems */
    const COOKIE_INFO = {
      httponly: 'without the HttpOnly flag — scripts in the page (including an injected one) can read and steal it',
      secure: 'without the Secure flag — it is also sent over plain HTTP, so it can be sniffed on public Wi-Fi',
      samesite:
        'without a SameSite attribute — modern browsers may still allow cross-site requests to carry it (CSRF risk)'
    };
    for (const [kind, v] of Object.entries(cookieProblems)) {
      this.log('warn', `SEC: session cookie "${v.cookie}" ${COOKIE_INFO[kind]}`);
      this.report({
        sev: 'warning',
        type: 'sec-cookie',
        title: `Session cookie "${v.cookie}" is set ${COOKIE_INFO[kind]}`,
        detail: `The cookie "${v.cookie}" seen at ${v.pages.join(', ')} is sent ${COOKIE_INFO[kind]}. ` +
          `Fix: set HttpOnly; Secure; SameSite=Lax on session cookies.`,
        url: v.pages[0],
        dedupeExtra: `${v.cookie}|${kind}`,
        page
      });
    }

    /* transport */
    const origin = (() => {
      try {
        return new URL(targets[0]).origin;
      } catch {
        return '';
      }
    })();
    if (origin.startsWith('http://') && !/\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin)) {
      this.log('warn', 'SEC: the app is served over plain HTTP (no TLS) — everything travels unencrypted');
      this.report({
        sev: 'warning',
        type: 'sec-transport',
        title: 'App served over plain HTTP (no TLS encryption)',
        detail:
          `${origin} uses plain HTTP. Logins, session cookies and every byte the user types travel unencrypted and can be ` +
          `read or modified on any network between the user and the server. Install a TLS certificate and redirect all ` +
          `traffic to https:// (localhost targets are exempt — that is normal for development).`,
        url: origin,
        dedupeExtra: 'http-transport',
        page
      });
    }
    void anyHttps;
  }

  /* ---------------- phase E: sensitive paths ---------------- */

  /**
   * Probe the sensitive-path catalogue. A random 404-ish URL is fetched first
   * to learn how the server answers unknown paths — single-page apps usually
   * return their index.html for ANY path, which would otherwise create a wall
   * of false positives. A probe only counts as exposed when its status < 300,
   * its body differs from the SPA fallback, AND the content signature matches.
   */
  async probeSensitivePaths(origin, page) {
    /* SPA / soft-404 baseline */
    const rnd = crypto.randomBytes(6).toString('hex');
    const base = await this.get(`${origin}/__asvg_${rnd}/probe`);
    const baseLen = base ? base.body.length : -1;
    const baseBody = base ? base.body.slice(0, 4000) : '';
    const isFallback = (res) =>
      !res || res.status >= 300 || (res.body.length === baseLen && res.body.slice(0, 4000) === baseBody);

    let hits = 0;
    /* parallel probe (bounded) — baseline is already known, evaluation stays in order */
    const probed = await mapLimit(SENSITIVE_PATHS, 5, async (entry) => {
      if (this.aborted()) return null;
      const res = await this.get(origin + entry.p);
      this.checked += 1;
      return res;
    });
    for (let i = 0; i < SENSITIVE_PATHS.length; i++) {
      if (this.aborted()) break;
      const entry = SENSITIVE_PATHS[i];
      if (i % 6 === 0) {
        this.prog(88, 6, i / SENSITIVE_PATHS.length);
        this.r.emitActivity(
          'security',
          `Security: probing sensitive paths (${i + 1}/${SENSITIVE_PATHS.length})…`,
          origin
        );
      }
      const res = probed[i];
      if (isFallback(res)) continue;
      if (entry.sig(res.body, res.headers)) {
        hits += 1;
        const preview = res.body.replace(/\s+/g, ' ').trim().slice(0, 90);
        this.log('error', `SEC: ${entry.name} is publicly reachable at ${entry.p}`);
        this.report({
          sev: entry.sev,
          type: /admin panel|phpinfo/.test(entry.name) ? 'sec-db-admin' : entry.name.includes('listing') ? 'sec-listing' : 'sec-file-exposed',
          title: `${entry.name} is publicly reachable`,
          detail:
            `GET ${origin}${entry.p} returned HTTP ${res.status} and the content matches "${entry.name}" (starts with: "${preview}"). ` +
            `Files like this must never be served: move them out of the web root, block them at the server (nginx/apache deny rules, ` +
            `or a cloud CDN firewall), and rotate any credential they contain.`,
          url: `${origin}${entry.p}`,
          dedupeExtra: entry.p,
          page
        });
        /* machine-readable exposure (env/JSON/text) — check the content itself
           for high-confidence secrets so one hit can surface both the file and
           the credential inside it */
        const ct = (res.headers['content-type'] || '').toLowerCase();
        if (!ct.includes('text/html')) this.scanSecrets(res.body, `${origin}${entry.p}`, page, true);
      }
    }
    this.log(hits ? 'warn' : 'ok', `SEC: sensitive-path probe finished — ${hits} exposed resource(s) found (${SENSITIVE_PATHS.length} paths tested).`);
  }

  /* ---------------- phase F: CORS ---------------- */

  async checkCors(origin, page) {
    const evilOrigin = 'https://asaveguard-attacker.example';
    const urls = [origin];
    for (const u of this.r.pagesSeen) {
      try {
        if (/\/api\//i.test(u) && new URL(u).host === new URL(origin).host) {
          urls.push(u.split('?')[0]);
          break;
        }
      } catch {}
    }
    /* parallel fetch of the discovered API url + origin (bounded) */
    const firstResults = await mapLimit(urls.slice(0, 2), 2, async (u) => {
      if (this.aborted()) return { u, res: null };
      const res = await this.get(u, { Origin: evilOrigin });
      this.checked += 1;
      return { u, res };
    });
    for (const { u, res } of firstResults) {
      if (this.aborted()) return;
      if (!res || res.status >= 400) continue;
      this._checkCorsResponse(res, u, page);
    }

    /* common API paths — endpoints not visited by the crawl would otherwise
       stay invisible to the CORS check; 404s are silently ignored.
       Fetched in parallel (bounded), evaluated in order — the old
       "one CORS finding is enough" break is preserved. */
    const API_CORS_PATHS = ['/api/data', '/api/user', '/api/profile', '/api/list', '/api/config', '/api/items', '/api/me'];
    const apiResults = await mapLimit(API_CORS_PATHS, 4, async (p) => {
      if (this.aborted()) return null;
      const res = await this.get(origin + p, { Origin: evilOrigin });
      this.checked += 1;
      return res;
    });
    for (let i = 0; i < API_CORS_PATHS.length; i++) {
      if (this.aborted()) return;
      const res = apiResults[i];
      if (!res || res.status >= 400) continue;
      if ((res.headers['content-type'] || '').includes('text/html')) continue; // SPA fallback
      if (this._checkCorsResponse(res, origin + API_CORS_PATHS[i], page)) break; // one CORS finding is enough
    }
  }

  /** Evaluate one response for CORS misconfiguration; returns true when reported. */
  _checkCorsResponse(res, u, page) {
    const acao = (res.headers['access-control-allow-origin'] || '').trim();
    const acac = (res.headers['access-control-allow-credentials'] || '').trim().toLowerCase();
    const evilOrigin = 'https://asaveguard-attacker.example';
    if (acao === evilOrigin && acac === 'true') {
      this.log('error', `SEC: CORS reflects any origin WITH credentials at ${u}`);
      this.report({
        sev: 'critical',
        type: 'sec-cors',
        title: 'CORS reflects any origin together with Allow-Credentials',
        detail:
          `${u} answered Origin: ${evilOrigin} with Access-Control-Allow-Origin: ${evilOrigin} AND ` +
          `Access-Control-Allow-Credentials: true. Any website on the internet can read this API with the user's cookies ` +
          `(authenticated cross-origin data theft). Allow-list a fixed set of trusted origins instead of reflecting the caller.`,
        url: u,
        dedupeExtra: 'cors-reflect-cred',
        page
      });
      return true;
    }
    if (acao === '*' && acac === 'true') {
      this.log('warn', `SEC: CORS wildcard + credentials at ${u}`);
      this.report({
        sev: 'warning',
        type: 'sec-cors',
        title: 'CORS wildcard (*) combined with Allow-Credentials',
        detail:
          `${u} sends Access-Control-Allow-Origin: * with Access-Control-Allow-Credentials: true. Browsers reject this combo, ` +
          `but it signals broken CORS configuration — tighten it to an explicit origin list.`,
        url: u,
        dedupeExtra: 'cors-wildcard-cred',
        page
      });
      return true;
    }
    if (acao === '*') {
      this.log('warn', `SEC: CORS wildcard (no credentials) at ${u} — acceptable for public data, risky for private data`);
      this.report({
        sev: 'warning',
        type: 'sec-cors',
        title: 'CORS allows any origin (*)',
        detail:
          `${u} sends Access-Control-Allow-Origin: * — every website can read this response from a visitor's browser. ` +
          `Fine for truly public data; if the endpoint returns anything private (user data, reports), restrict it to your own domains.`,
        url: u,
        dedupeExtra: 'cors-wildcard',
        page
      });
      return true;
    }
    return false;
  }

  /* ---------------- phase G: GraphQL introspection ---------------- */

  async checkGraphQL(origin, page) {
    const query = 'query AsvgIntrospection { __schema { queryType { name } } }';
    /* parallel POSTs (bounded) — evaluated in the original path order */
    const posts = await mapLimit(GRAPHQL_PATHS, 3, async (p) => {
      if (this.aborted()) return null;
      try {
        const r = await this.r._ctx.request.post(origin + p, {
          data: { query },
          headers: { 'Content-Type': 'application/json' },
          timeout: 8000,
          failOnStatusCode: false
        });
        let body = '';
        try {
          body = await r.text();
        } catch {}
        return { p, status: r.status(), body };
      } catch {
        return null;
      }
    });
    for (const res of posts) {
      if (this.aborted()) return;
      if (!res) continue;
      this.checked += 1;
      if (res.status >= 400) continue;
      if (/__schema|queryType/i.test(res.body)) {
        this.log('warn', `SEC: GraphQL introspection enabled at ${res.p}`);
        this.report({
          sev: 'warning',
          type: 'sec-graphql',
          title: `GraphQL introspection enabled (${res.p})`,
          detail:
            `${origin}${res.p} answers the introspection query, so anyone can download your complete API schema (types, fields, ` +
            `mutations) and craft targeted attacks. Disable introspection in production once your clients are stable.`,
          url: origin + res.p,
          dedupeExtra: res.p,
          page
        });
        return;
      }
    }
    this.log('info', 'SEC: no GraphQL endpoint with introspection found.');
  }

  /* ---------------- phase H: active probes (SQLi / XSS) ---------------- */

  /**
   * Error-based SQLi via GET query parameters. Baseline the clean URL, then
   * replay it with quote payloads; a database fingerprint appearing ONLY in
   * the payload response is an SQL injection (error-based).
   */
  async probeUrlSqlInjection(page) {
    const candidates = [];
    for (const u of this.r.pagesSeen) {
      try {
        const p = new URL(u);
        const params = [...p.searchParams.keys()];
        if (!params.length) continue;
        const score = params.some((k) => /^(id|user_id|product_id|cat|category|q|search|order|sort|item|ref|no|kode)$/i.test(k)) ? 2 : 1;
        candidates.push({ score, url: u, params });
      } catch {}
    }
    candidates.sort((a, b) => b.score - a.score);
    const targets = candidates.slice(0, 6);
    if (!targets.length) {
      this.log('info', 'SEC: no URLs with query parameters found — URL SQLi probe skipped.');
      return;
    }

    let tested = 0;
    for (const t of targets) {
      if (this.aborted() || tested >= 8) break;
      for (const key of t.params.slice(0, 2)) {
        if (this.aborted() || tested >= 8) break;
        const clean = new URL(t.url);
        const original = clean.searchParams.get(key) || '';
        const base = await this.get(t.url);
        if (!base || base.status >= 400) continue;
        const baseFp = firstDbFingerprint(base.body);
        if (baseFp) continue; // already leaking errors on the clean page — phase A reports it
        /* both quote payloads go out together (bounded concurrency) but are
           evaluated in the original payload order — the first fingerprint
           wins and the cap/abort semantics are unchanged */
        const payloads = SQLI_URL_PAYLOADS.slice(0, 2);
        const probeUrls = payloads.map((payload) => {
          const probe = new URL(t.url);
          probe.searchParams.set(key, original + payload);
          return { payload, href: probe.href };
        });
        const results = await mapLimit(probeUrls, 2, async (pu) => {
          const res = await this.get(pu.href);
          this.checked += 1;
          tested += 1;
          return res;
        });
        for (let pi = 0; pi < results.length; pi++) {
          if (this.aborted()) break;
          const res = results[pi];
          if (!res) continue;
          /* a database fingerprint that appears ONLY after the quote payload
             is error-based SQLi — even when the server answers HTTP 500 */
          const fp = firstDbFingerprint(res.body);
          if (fp) {
            this.log('error', `SEC: SQL injection (error-based) via parameter "${key}" at ${probeUrls[pi].href} (${fp.engine})`);
            this.report({
              sev: 'critical',
              type: 'sec-sqli',
              title: `SQL Injection (error-based) via the "${key}" parameter`,
              detail:
                `Sending ${key}=${JSON.stringify(original + payloads[pi].slice(0, 20))} made the server answer with a raw ` +
                `${fp.engine} error ("${fp.match.slice(0, 80)}") while the clean URL does not. The parameter value is being ` +
                `concatenated into a SQL query. Fix: use parameterized queries / prepared statements for every query that ` +
                `touches ${key}, and never echo raw driver errors.`,
              url: probeUrls[pi].href,
              dedupeExtra: `${key}|${payloads[pi]}`,
              page
            });
            break;
          }
        }
      }
    }
    this.log('info', `SEC: URL SQLi probe finished — ${tested} parameter test(s) executed.`);
  }

  /**
   * Submit SQLi + XSS probe payloads into visible forms (max 3 forms).
   * Only runs when the user enabled Active Probes.
   */
  async probeForms(page) {
    const pagesToTry = [this.r._targetUrl, ...[...this.r.pagesSeen]].filter(Boolean);
    const seen = new Set();
    /* form signature dedupe: the same search/login form often repeats on
       every page of a site — same action + method + fields means the same
       endpoint with the same inputs, so probing it again only burns time
       and wastes one of the 3 slots. Unique forms now get the slots. */
    const seenForms = new Set();
    let formsTested = 0;
    const viewport = this.viewport;

    for (const u of pagesToTry) {
      if (this.aborted() || formsTested >= 3) break;
      if (seen.has(u)) continue;
      seen.add(u);
      /* the crawl already rendered this page and counted zero visible forms —
         a browser visit would only repeat that answer. SPA-rendered forms are
         safe: the count comes from the live DOM, not the raw HTML. Unknown
         pages (never crawled) are still checked in the browser. */
      const knownSigs = this.r.formSigsFor(u);
      if (this.r.formCountFor(u) === 0) continue;
      /* every visible form on this page was already probed on an earlier
         page (same method|path|fields = same endpoint) — nothing new here */
      if (knownSigs && knownSigs.length && knownSigs.every((s0) => seenForms.has(s0))) continue;
      try {
        await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        await this.r.settle(page, 300);
        await this.r.captureFrame(page, true);
        const forms = page.locator('form:visible');
        /* up to 2 forms per page (overall cap of 3 stays) — login/search often
           sit side by side on the same page and only testing the first one
           would silently skip the auth form */
        const n = Math.min(await forms.count().catch(() => 0), 2);
        for (let fi = 0; fi < n; fi++) {
          if (this.aborted() || formsTested >= 3) break;
          const form = forms.nth(fi);
          const sig = await form
            .evaluate((f) => {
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
            .catch(() => null);
          if (sig && seenForms.has(sig)) continue;
          if (sig) seenForms.add(sig);
          const inputs = form.locator('input:visible, textarea:visible');
          const cnt = Math.min(await inputs.count().catch(() => 0), 8);
          if (!cnt) continue;

          /* fill every text-ish field with the SQLi payload */
          let filled = 0;
          for (let i = 0; i < cnt; i++) {
            const el = inputs.nth(i);
            const type = ((await el.getAttribute('type').catch(() => null)) || 'text').toLowerCase();
            if (['submit', 'button', 'checkbox', 'radio', 'file', 'hidden', 'image', 'reset'].includes(type)) continue;
            const val = type === 'email' ? SQLI_FORM_PAYLOAD_EMAIL : SQLI_FORM_PAYLOAD;
            try {
              await el.fill(val, { timeout: 2000 });
              filled++;
            } catch {}
          }
          if (!filled) continue;

          this.r.emitActivity('security', `Security: submitting SQL-injection probe into a form…`, page.url());
          const submitBtn = form
            .locator('button[type=submit], input[type=submit], button:not([type]):visible')
            .first();
          const beforeErrors = this.r.stats.error;
          if (await submitBtn.count().catch(() => 0)) await submitBtn.click({ timeout: 4000 }).catch(() => {});
          else await inputs.first().press('Enter', { timeout: 3000 }).catch(() => {});
          await this.r.settle(page, 450);
          formsTested += 1;
          this.checked += 1;

          const content = await page.content().catch(() => '');
          const fp = firstDbFingerprint(content);
          if (fp) {
            this.log('error', `SEC: form accepted SQL-injection payload — ${fp.engine} error surfaced at ${page.url()}`);
            this.report({
              sev: 'critical',
              type: 'sec-sqli',
              title: 'SQL Injection (error-based) through a form',
              detail:
                `The form at ${u} was submitted with "${SQLI_FORM_PAYLOAD}" and the server responded with a raw ` +
                `${fp.engine} error ("${fp.match.slice(0, 80)}"). Form input is being concatenated into SQL. Fix: parameterized ` +
                `queries / prepared statements + server-side validation + generic error messages.`,
              url: page.url(),
              viewport,
              dedupeExtra: 'form-sqli',
              page
            });
          } else if (this.r.stats.error === beforeErrors) {
            this.log('ok', `✓ SEC: form #${formsTested} survived the SQLi probe without leaking a database error.`);
          }

          /* reflected XSS probe on the same form — nth(fi) targets the same
             form the SQLi probe used (forms.first() could pick a different
             one, e.g. the search bar in the navbar, and re-probe it) */
          if (!this.aborted()) {
            await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
            await this.r.settle(page, 250);
            const f2 = page.locator('form:visible').nth(fi);
            if (await f2.count().catch(() => 0)) {
              const ins = f2.locator('input:visible, textarea:visible');
              const c2 = Math.min(await ins.count(), 8);
              let filledX = 0;
              for (let i = 0; i < c2; i++) {
                const type = ((await ins.nth(i).getAttribute('type').catch(() => null)) || 'text').toLowerCase();
                if (['submit', 'button', 'checkbox', 'radio', 'file', 'hidden', 'image', 'reset'].includes(type)) continue;
                try {
                  await ins.nth(i).fill(XSS_FORM_PAYLOAD, { timeout: 2000 });
                  filledX++;
                } catch {}
              }
              if (filledX) {
                const btn2 = f2.locator('button[type=submit], input[type=submit], button:not([type]):visible').first();
                if (await btn2.count().catch(() => 0)) await btn2.click({ timeout: 4000 }).catch(() => {});
                await this.r.settle(page, 450);
                this.checked += 1;
                const html = await page.content().catch(() => '');
                /* DOM serialization quotes attribute values (<svg onload="alert(1)">)
                   while raw injection may keep them unquoted — accept both */
                if (/<svg[^>]*onload\s*=\s*["']?alert\(1\)["']?[^>]*>/i.test(html)) {
                  this.log('error', `SEC: reflected XSS — the payload is rendered raw into the page at ${page.url()}`);
                  this.report({
                    sev: 'critical',
                    type: 'sec-xss',
                    title: 'Reflected Cross-Site Scripting (XSS) through a form',
                    detail:
                      `The value "${XSS_FORM_PAYLOAD}" submitted at ${u} is rendered back into the HTML unescaped ` +
                      `(<svg onload=…> appears raw in the DOM). An attacker can craft a link/script that runs in your users' ` +
                      `browsers. Fix: HTML-escape every reflected value on output and add a Content-Security-Policy.`,
                    url: page.url(),
                    viewport,
                    dedupeExtra: 'form-xss',
                    page
                  });
                } else {
                  this.log('ok', '✓ SEC: XSS probe payload was escaped or dropped — no raw reflection found.');
                }
              }
            }
          }
          /* reset the page only when another form on THIS page still needs a
             clean state — otherwise the next loop iteration navigates anyway,
             so this goto would be pure dead waiting */
          if (fi < n - 1) await page.goto(u, { waitUntil: 'domcontentloaded', timeout: 15000 }).catch(() => {});
        }
      } catch {
        /* page failed to open — next candidate */
      }
    }
    this.log('info', `SEC: form probe finished — ${formsTested} form(s) tested with SQLi/XSS payloads.`);
  }

  /* ---------------- main entry ---------------- */

  async run({ ctx, page, target, opts = {} }) {
    const active = opts.activeProbes !== false;
    const doFileProbe = opts.fileProbe !== false;
    const doUrlProbe = opts.urlProbe !== false;
    this.viewport = page && page.viewportSize() && page.viewportSize().width <= 500 ? 'Mobile 390px' : 'Desktop 1440px';
    let origin = '';
    try {
      origin = new URL(target).origin;
    } catch {
      return;
    }

    this.log('info', 'SECURITY SCAN: starting — database security, exposure & vulnerability checks…');
    this.r.emitActivity('security', 'Security scan: starting the checks…', target);

    const urls = [target, ...[...this.r.pagesSeen]];

    /* A. response scan (DB errors / secrets / listings) */
    if (!this.aborted()) {
      this.r.emitActivity('security', 'Security: scanning page responses for leaked database errors & secrets…', origin);
      await this.scanPageResponses(urls, page);
    }
    /* B/C/D. headers, cookies, transport */
    if (!this.aborted()) {
      this.r.emitActivity('security', 'Security: checking security headers, cookie flags & TLS…', origin);
      await this.checkHeaders(urls, page);
    }
    /* E. sensitive paths */
    if (!this.aborted() && doFileProbe) {
      await this.probeSensitivePaths(origin, page);
    }
    /* F. CORS */
    if (!this.aborted()) {
      this.r.emitActivity('security', 'Security: checking CORS configuration…', origin);
      await this.checkCors(origin, page);
    }
    /* G. GraphQL */
    if (!this.aborted()) await this.checkGraphQL(origin, page);
    /* H. active probes */
    if (!this.aborted() && doUrlProbe) {
      this.r.emitActivity('security', 'Security: probing URL parameters for SQL injection…', origin);
      await this.probeUrlSqlInjection(page);
    }
    if (!this.aborted() && active) {
      this.r.emitActivity('security', 'Security: submitting probe payloads into forms (SQLi / XSS)…', origin);
      await this.probeForms(page);
    }

    this.prog(97, 3, 1);
    this.log(
      this.findings ? 'warn' : 'ok',
      `■ Security scan finished — ${this.checked} probe/response check(s), ${this.findings} finding(s).`
    );
    void ctx;
  }
}
