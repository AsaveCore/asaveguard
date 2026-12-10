/* ================================================================
   Security Compliance Shield — shared forbidden-target list.
   Used by BOTH the Worker (authoritative 403 on /api/start) and the
   dashboard (instant pre-check → shield modal, request never sent).
   Pure ESM, zero dependencies — safe for wrangler/esbuild + vite.

   Matching rules:
   • hosting whitelist → managed staging/deployment platforms
                     (*.workers.dev, *.pages.dev, *.vercel.app,
                     *.netlify.app) are ALWAYS allowed — never blocked
                     by the blacklist. Protecting AsaveGuard itself is
                     a separate exact-hostname rule (isProtectedTarget).
   • suffix list   → hostname === suffix (without dot) or endsWith(suffix)
   • domain list   → hostname === domain or endsWith('.' + domain)
                     (so subdomains like mail.google.com are covered)
   • IPs (anti-SSRF) → exact loopback/link-local + private ranges
                     10.0.0.0/8, 192.168.0.0/16, 172.16.0.0/12 (spec:
                     172.16.* — the /12 also covers 172.17–31.x.x)
   • localhost / ::1 → blocked unless the caller runs in local dev mode
   ================================================================ */

/* Pemerintah, Militer & Pendidikan */
export const FORBIDDEN_SUFFIXES = [
  '.go.id',
  '.mil.id',
  '.polri.go.id',
  '.gov',
  '.mil',
  '.ac.id',
  '.edu'
];

/* Perbankan & Fintech Indonesia + Platform Global & E-Commerce Besar */
export const FORBIDDEN_DOMAINS = [
  /* perbankan & fintech Indonesia */
  'bca.co.id',
  'klikbca.com',
  'bri.co.id',
  'bankmandiri.co.id',
  'bni.co.id',
  'cimbniaga.co.id',
  'danamon.co.id',
  'permata.co.id',
  'bsi.co.id',
  'jenius.com',
  'jago.com',
  'seabank.co.id',
  'ovo.id',
  'gopay.co.id',
  'dana.id',
  'linkaja.id',
  'midtrans.com',
  'xendit.co',
  'flip.id',
  'bibit.id',
  'ajaib.co.id',
  /* platform global & e-commerce besar */
  'google.com',
  'facebook.com',
  'instagram.com',
  'whatsapp.com',
  'tiktok.com',
  'youtube.com',
  'tokopedia.com',
  'shopee.co.id',
  'lazada.co.id',
  'blibli.com',
  'bukalapak.com',
  'traveloka.com',
  'tiket.com',
  'gojek.com',
  'grab.com'
];

/* Anti-SSRF: cloud metadata / link-local diblokir SELALU (dev maupun prod) */
const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/* Managed hosting / deployment platforms — staging apps live here, so the
   blacklist must never fire on them (full-scan whitelist, any subdomain).
   AsaveGuard's own exact hostname is still blocked separately by
   isProtectedTarget (frontend util.js + Worker + Node server). */
export const ALLOWED_HOST_SUFFIXES = [
  '.workers.dev', // Cloudflare Workers (incl. *.workers.dev of other projects)
  '.pages.dev', // Cloudflare Pages previews & productions
  '.vercel.app', // Vercel deployments
  '.netlify.app' // Netlify deployments
];

/* parse any user input into a hostname — works with or without a scheme,
   with or without a port, and for bare IPs / localhost input */
function hostnameOf(raw) {
  const input = String(raw || '').trim().toLowerCase();
  if (!input) return '';
  try {
    const u = new URL(/^[a-z][a-z0-9+.-]*:\/\//.test(input) ? input : `https://${input}`);
    return u.hostname.replace(/\.$/, '');
  } catch {
    /* extremely odd input — strip path/port manually */
    return input.split('/')[0].split(':')[0].replace(/\.$/, '');
  }
}

/* Returns null when the target is allowed, or { type, match } when it is
   forbidden. allowLocal: true → loopback (127.x, 0.x, localhost) and the
   private LAN ranges are permitted (local dev / Node.js edition); the
   cloud-metadata range 169.254.0.0/16 stays blocked in every mode. */
export function findForbiddenTarget(rawInput, { allowLocal = false } = {}) {
  const host = hostnameOf(rawInput);
  if (!host) return null;

  /* localhost / loopback names (allowed only in local dev mode) */
  if (host === 'localhost' || host.endsWith('.localhost') || host === '::1') {
    return allowLocal ? null : { type: 'local', match: host };
  }

  /* IPv4 targets */
  if (IPV4_RE.test(host)) {
    const [a, b] = host.split('.').map(Number);
    /* cloud metadata / link-local — ALWAYS blocked (anti-SSRF) */
    if (a === 169 && b === 254) return { type: 'ip', match: host };
    /* loopback & private ranges — blocked in prod, allowed in local dev */
    if (
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168)
    ) {
      return allowLocal ? null : { type: 'ip', match: host };
    }
    return null;
  }

  /* hosting platforms (staging/deployment) — ALWAYS allowed, before the
     blacklist so *.workers.dev / *.pages.dev / *.vercel.app /
     *.netlify.app can be scanned without hindrance */
  for (const s of ALLOWED_HOST_SUFFIXES) {
    if (host === s.slice(1) || host.endsWith(s)) return null;
  }

  /* banned domain list — subdomains included */
  for (const d of FORBIDDEN_DOMAINS) {
    if (host === d || host.endsWith(`.${d}`)) return { type: 'domain', match: d };
  }

  /* banned TLD / suffix list (.go.id, .gov, .ac.id, …) */
  for (const s of FORBIDDEN_SUFFIXES) {
    if (host === s.slice(1) || host.endsWith(s)) return { type: 'suffix', match: s };
  }

  return null;
}
