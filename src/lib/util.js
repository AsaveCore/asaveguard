export const TYPE_LABEL = {
  unreachable: 'Target unreachable',
  pageerror: 'JS crash',
  crash: 'Browser crash',
  console: 'Console error',
  'network-5xx': 'Server 5xx',
  'network-4xx': 'HTTP 4xx',
  'network-fail': 'Network fail',
  slow: 'Slow response',
  overflow: 'Layout overflow',
  'no-validation': 'No validation',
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

export function fmtClock(ts) {
  if (!ts) return '--:--:--';
  const d = new Date(ts);
  return [d.getHours(), d.getMinutes(), d.getSeconds()]
    .map((n) => String(n).padStart(2, '0'))
    .join(':');
}

export function fmtElapsed(ms) {
  if (!ms || ms < 0) ms = 0;
  const s = Math.floor(ms / 1000);
  const m = Math.floor(s / 60);
  return `${m}:${String(s % 60).padStart(2, '0')}`;
}

export function normalizeUrlInput(raw) {
  if (!raw || typeof raw !== 'string') return '';
  let u = raw.trim();
  if (!u) return '';
  if (!/^https?:\/\//i.test(u)) u = 'http://' + u;
  try {
    const parsed = new URL(u);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    return parsed.href.replace(/#.*$/, '');
  } catch {
    return '';
  }
}

/* Protected targets — AsaveGuard itself ONLY, by exact full hostname:
   the app's production host, the app's own workers.dev deployment host,
   and the host actually serving the page (window.location.hostname).
   Everything else on managed hosting platforms (*.workers.dev of other
   projects, *.pages.dev, *.vercel.app, *.netlify.app) and the pundify.tech
   root/sibling subdomains stays fully scannable — the blacklist whitelist
   (blocked-targets.js) guarantees the platforms are never forbidden.
   Client-side pre-check so regular users get an instant warning; the
   Worker /api/start enforces it server-side (DEV accounts bypass there). */
const PROTECTED_HOSTS = new Set([
  'asaveguard.pundify.tech',
  'asaveguard.orcap180.workers.dev' // the app's own Workers deployment
]);

export function isProtectedTarget(raw) {
  const t = String(raw || '').trim().toLowerCase();
  if (!t) return false;
  let host = '';
  try {
    host = new URL(/^https?:\/\//.test(t) ? t : `http://${t}`).hostname;
  } catch {
    return false;
  }
  if (!host) return false;
  if (PROTECTED_HOSTS.has(host)) return true;
  /* this app itself, wherever it is served from — exact hostname only.
     In local dev the app runs on localhost and localhost targets stay
     scannable, so loopback self-hosts are exempt here. */
  const selfHost =
    typeof window !== 'undefined' && window.location ? String(window.location.hostname || '') : '';
  if (selfHost && selfHost !== 'localhost' && selfHost !== '127.0.0.1' && host === selfHost) {
    return true;
  }
  return false;
}

export const LOG_STYLES = {
  info: { text: 'text-sky-300', badge: 'bg-sky-500/15 text-sky-300', label: 'INFO' },
  ok: { text: 'text-emerald-400', badge: 'bg-emerald-500/15 text-emerald-400', label: 'PASS' },
  warn: { text: 'text-amber-400', badge: 'bg-amber-500/15 text-amber-400', label: 'WARN' },
  error: { text: 'text-red-400', badge: 'bg-red-500/15 text-red-400', label: 'ERROR' }
};

export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
  } catch {
    // fallback for non-secure contexts
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    document.execCommand('copy');
    document.body.removeChild(ta);
  }
}

/* Safe localStorage JSON read (shared helper — returns `fallback` on any error). */
export function loadLS(key, fallback) {
  try {
    const v = JSON.parse(localStorage.getItem(key));
    return v === null || v === undefined ? fallback : v;
  } catch {
    return fallback;
  }
}
