/* ------------------------------------------------------------------ */
/*  AI Human-Readable Summary & Explanation ("AI Summary")             */
/*                                                                     */
/*  Turns a finished QA report into plain, friendly language for       */
/*  non-technical users. Providers, in order:                          */
/*    1. Google Gemini 2.5      (GEMINI_API_KEY — Flash & Pro)         */
/*    2. OpenAI-compatible API  (OPENAI_API_KEY [+ OPENAI_BASE_URL])   */
/*    3. z-ai-web-dev-sdk       (if the package is installed)          */
/*    4. Smart rule-based fallback (always works, no key needed)       */
/*                                                                     */
/*  The provider can be chosen per request from the UI Settings:       */
/*  { provider: 'gemini' | 'openai' | 'auto', model, apiKey, baseUrl } */
/*                                                                     */
/*  Languages: English (default) and Bahasa Indonesia (on demand —     */
/*  the "Indonesian" button in the AI Summary card).                   */
/* ------------------------------------------------------------------ */

const LLM_TIMEOUT_MS = 35000;
const MAX_ISSUES_SENT = 12;

/* Plain-language meaning / impact / fix per issue type. */
const PLAIN = {
  meaning: {
    unreachable: 'the website cannot be opened at all',
    pageerror: 'a page suddenly stops working midway',
    crash: 'a page dies completely when opened',
    console: 'there are hidden error messages inside the app',
    'network-5xx': 'the server is having trouble at some points (failing to respond)',
    'network-4xx': 'some data/images/pages fail to load',
    'network-fail': 'a data request never reaches the server',
    slow: 'some parts respond slowly (over 3 seconds)',
    overflow: 'the layout spills sideways and gets cut off — a horizontal scrollbar appears',
    'no-validation': 'forms can be submitted completely empty without any warning',
    'sec-db-error': 'the database shows its raw error messages to visitors — the app reveals which database engine it uses and often the SQL query itself',
    'sec-sqli': 'SQL injection — form fields or URL parameters reach the database query as-is, so a crafted input can read or change the database',
    'sec-xss': 'cross-site scripting — user input is echoed back into the page without escaping, so a crafted link can run scripts in visitors’ browsers',
    'sec-file-exposed': 'sensitive files (.env, .git, database backups) are downloadable from the web server by anyone',
    'sec-db-admin': 'a database admin panel (phpMyAdmin/Adminer/pgAdmin/mongo-express) is reachable by anyone on the internet',
    'sec-debug': 'a debug/monitoring endpoint (phpinfo, actuator, /debug/vars, swagger) is publicly reachable and leaks internals',
    'sec-listing': 'a folder shows an automatic “Index of /” file list instead of a 403/404',
    'sec-cors': 'the CORS policy lets any website read this app’s responses from a visitor’s browser',
    'sec-graphql': 'GraphQL introspection is on — anyone can download the whole API schema',
    'sec-header': 'standard security headers are missing, leaving well-known attack classes open',
    'sec-cookie': 'session cookies lack HttpOnly / Secure / SameSite flags and can be stolen or abused',
    'sec-secret': 'an API key, password or database credential is visible in a page/response',
    'sec-transport': 'the app runs on plain HTTP — logins, cookies and data travel unencrypted'
  },
  impact: {
    unreachable: 'users cannot even get into the app',
    pageerror: 'users can suddenly get stuck and unsaved data may be lost',
    crash: 'users lose everything they were working on on that page',
    console: 'this is often an early sign of damage that will later appear in front of users',
    'network-5xx': 'users cannot finish what they are doing (saving data, loading lists) and may think their data is gone',
    'network-4xx': 'users see a broken page or missing images and think the app itself is broken',
    'network-fail': 'the feature that needs that data fails silently with no clear message',
    slow: 'users wait a long time, think the app is frozen, then close it',
    overflow: 'mobile users struggle to scroll around and the layout looks messy',
    'no-validation': 'junk or incomplete data can get into the system and corrupt reports',
    'sec-db-error': 'attackers get a precise map of the database (engine, version, queries) to prepare an attack',
    'sec-sqli': 'an attacker can dump, alter or delete database contents — accounts, orders, personal data',
    'sec-xss': 'an attacker can act as your users: steal sessions, inject fake content, redirect payments',
    'sec-file-exposed': 'credentials in those files give attackers direct access — many breaches start exactly here',
    'sec-db-admin': 'attackers get a login window straight to the database — only one weak password away from everything',
    'sec-debug': 'the leaked internals make it much easier to find and exploit a real hole',
    'sec-listing': 'visitors can browse and download files that were never meant to be public',
    'sec-cors': 'a malicious site can silently read the user’s data while the user is logged in',
    'sec-graphql': 'the full API map makes targeted attacks on your backend far easier',
    'sec-header': 'XSS, clickjacking and MIME attacks stay open that headers would have blocked',
    'sec-cookie': 'stolen cookies let an attacker impersonate the user without knowing the password',
    'sec-secret': 'whoever reads the secret can use it immediately — keys leak through browser history, screenshots, and scrapers',
    'sec-transport': 'anyone on the same network can read logins, session cookies and every byte typed'
  },
  fix: {
    unreachable: 'Make sure the target app is actually running and the URL is correct (check http vs https)',
    pageerror: 'Open the browser console on that page, fix the JavaScript error, then run the flow again',
    crash: 'Check memory usage or endless loops on that page, and update any suspicious dependencies',
    console: 'Clear the error messages in the devtools console one by one, starting with the most frequent one',
    'network-5xx': 'Check the server logs on the failing endpoint, fix the root cause, then tidy up the error handling',
    'network-4xx': 'Fix the wrong or missing URL/endpoint, and make sure the files/assets really exist',
    'network-fail': 'Make sure the endpoint is alive and the URL/CORS is correct, then add friendly error messages for users',
    slow: 'Find the cause of the slowness (heavy queries, third-party APIs), then add caching or reduce the data sent',
    overflow: 'Tidy up the CSS on small screens: make sure containers have overflow-x hidden and elements are not forced to fixed widths',
    'no-validation': 'Add form validation (required fields, correct format) and show clear error messages',
    'sec-db-error': 'Catch database exceptions server-side and show a generic error page; never echo driver/ORM errors to the client',
    'sec-sqli': 'Use parameterized queries / prepared statements everywhere; validate & cast input; rotate exposed credentials as a precaution',
    'sec-xss': 'HTML-escape every reflected value on output (framework auto-escaping), sanitize rich input, and add a Content-Security-Policy',
    'sec-file-exposed': 'Move .env/.git/backups out of the web root, block them at nginx/apache/CDN, and rotate every credential they contain',
    'sec-db-admin': 'Put admin panels behind a VPN/allow-list or at least strong auth + a non-guessable path; never expose them publicly',
    'sec-debug': 'Disable debug/monitoring endpoints in production or protect them with authentication',
    'sec-listing': 'Disable directory listing (autoindex) on the server; return 403 for folders without an index file',
    'sec-cors': 'Replace wildcard/reflected Access-Control-Allow-Origin with an explicit allow-list of your own domains; never combine * with credentials',
    'sec-graphql': 'Disable introspection in production (Apollo: introspection: false) once your clients are stable',
    'sec-header': 'Serve CSP, X-Content-Type-Options: nosniff, X-Frame-Options: DENY (or frame-ancestors), HSTS on HTTPS and a Referrer-Policy',
    'sec-cookie': 'Set session cookies with HttpOnly; Secure; SameSite=Lax',
    'sec-secret': 'Remove the secret from the shipped code/response, move it to server-side env vars, and rotate the exposed value immediately',
    'sec-transport': 'Install a TLS certificate (Let’s Encrypt), redirect all HTTP to HTTPS, and set HSTS'
  },
  okConclusion: (n) =>
    `Good news! All ${n} pages checked are healthy — no errors, no broken layout, every button works normally. This web app is ready to use.`,
  minorConclusion: (w, n) =>
    `Your web app basically runs fine, but there are ${w} things to tidy up from the ${n} pages checked. Nothing urgent, but don't leave them unattended for too long.`,
  critConclusion: (c, n) =>
    `Uh-oh, there are ${c} serious issues that must be fixed quickly before this web app is used for real. Out of ${n} pages checked, some parts fail to work as they should.`,
  emptyConclusion: 'The test did not get to check any pages — the target was probably unreachable or the test was stopped early. Try running it again with the correct URL.',
  problemsTitle: 'Top Issues Found',
  suggestionsTitle: 'Practical Fix Suggestions',
  recheck: 'Once fixed, run the test again in AsaveGuard to make sure everything is resolved.',
  cleanTips: [
    'Turn on the Chaos Stress Test once in a while so forms and the server get used to weird input.',
    'Run the Smoke Test routinely every time before releasing a new feature.',
    'Also check the app on mobile (390px viewport) since many users open it from phones.'
  ],
  multiHit: (n) => `${n} spot${n > 1 ? 's' : ''}`,
  bullet: (count, meaning, impact, urls) =>
    `${count > 1 ? `${count} spots: ` : ''}${meaning}${urls ? ` (e.g. at ${urls})` : ''} — the impact: ${impact}.`
};

/* Bahasa Indonesia variant of every string above (casual, everyday). */
const PLAIN_ID = {
  meaning: {
    unreachable: 'situs web sama sekali tidak bisa dibuka',
    pageerror: 'ada halaman yang tiba-tiba berhenti bekerja di tengah jalan',
    crash: 'ada halaman yang mati total saat dibuka',
    console: 'ada pesan error tersembunyi di dalam aplikasi',
    'network-5xx': 'server sedang bermasalah di beberapa titik (gagal merespons)',
    'network-4xx': 'beberapa data/gambar/halaman gagal dimuat',
    'network-fail': 'ada permintaan data yang tidak pernah sampai ke server',
    slow: 'beberapa bagian merespons lambat (lebih dari 3 detik)',
    overflow: 'tampilan meluber ke samping dan terpotong — muncul scrollbar horizontal',
    'no-validation': 'form bisa dikirim kosong tanpa peringatan apa pun',
    'sec-db-error': 'database menampilkan pesan error mentahnya ke pengunjung — aplikasi membocorkan jenis database dan sering kali query SQL-nya',
    'sec-sqli': 'SQL injection — kolom form atau parameter URL masuk langsung ke query database, input khusus bisa membaca atau mengubah isi database',
    'sec-xss': 'cross-site scripting — input pengguna dikembalikan ke halaman tanpa escaping, link khusus bisa menjalankan skrip di browser pengunjung',
    'sec-file-exposed': 'file sensitif (.env, .git, backup database) bisa diunduh siapa saja dari web server',
    'sec-db-admin': 'panel admin database (phpMyAdmin/Adminer/pgAdmin/mongo-express) bisa diakses siapa saja dari internet',
    'sec-debug': 'endpoint debug/monitoring (phpinfo, actuator, /debug/vars, swagger) terbuka untuk publik dan membocorkan detail internal',
    'sec-listing': 'folder menampilkan daftar file otomatis “Index of /” alih-alih 403/404',
    'sec-cors': 'kebijakan CORS mengizinkan situs mana pun membaca respons aplikasi ini dari browser pengunjung',
    'sec-graphql': 'introspeksi GraphQL aktif — siapa pun bisa mengunduh seluruh skema API',
    'sec-header': 'header keamanan standar tidak ada, menyisakan celah serangan yang seharusnya bisa diblokir',
    'sec-cookie': 'cookie sesi tidak punya flag HttpOnly / Secure / SameSite sehingga bisa dicuri atau disalahgunakan',
    'sec-secret': 'API key, password, atau kredensial database terlihat di halaman/respons',
    'sec-transport': 'aplikasi berjalan di HTTP biasa — login, cookie, dan data berpindah tanpa enkripsi'
  },
  impact: {
    unreachable: 'pengguna bahkan tidak bisa masuk ke aplikasi',
    pageerror: 'pengguna bisa tiba-tiba terhenti dan data yang belum disimpan bisa hilang',
    crash: 'pengguna kehilangan semua pekerjaannya di halaman itu',
    console: 'ini sering jadi tanda awal kerusakan yang nanti muncul di depan pengguna',
    'network-5xx': 'pengguna tidak bisa menyelesaikan pekerjaannya (menyimpan data, memuat daftar) dan bisa mengira datanya hilang',
    'network-4xx': 'pengguna melihat halaman rusak atau gambar hilang dan mengira aplikasinya yang rusak',
    'network-fail': 'fitur yang butuh data itu gagal diam-diam tanpa pesan yang jelas',
    slow: 'pengguna menunggu lama, mengira aplikasi macet, lalu menutupnya',
    overflow: 'pengguna mobile kesulitan scroll dan tampilannya terlihat berantakan',
    'no-validation': 'data sampah atau tidak lengkap bisa masuk ke sistem dan merusak laporan',
    'sec-db-error': 'penyerang mendapat peta akurat database (jenis, versi, query) untuk menyiapkan serangan',
    'sec-sqli': 'penyerang bisa mengunduh, mengubah, atau menghapus isi database — akun, transaksi, data pribadi',
    'sec-xss': 'penyerang bisa berpura-pura menjadi pengguna Anda: mencuri sesi, menyuntik konten palsu, mengalihkan pembayaran',
    'sec-file-exposed': 'kredensial di file itu memberi akses langsung — banyak kebocoran data dimulai persis dari sini',
    'sec-db-admin': 'penyerang tinggal satu password lemah dari seluruh isi database',
    'sec-debug': 'detail internal yang bocor memudahkan menemukan dan mengeksploitasi celah nyata',
    'sec-listing': 'pengunjung bisa melihat dan mengunduh file yang seharusnya tidak publik',
    'sec-cors': 'situs jahat bisa membaca data pengguna secara diam-diam saat pengguna sedang login',
    'sec-graphql': 'peta API lengkap membuat serangan terarah ke backend jauh lebih mudah',
    'sec-header': 'celah XSS, clickjacking, dan serangan MIME tetap terbuka padahal bisa diblokir header',
    'sec-cookie': 'cookie yang dicuri membuat penyerang menyamar sebagai pengguna tanpa password',
    'sec-secret': 'siapa pun yang membaca secret itu bisa langsung memakainya — key bocor lewat riwayat browser, screenshot, dan scraper',
    'sec-transport': 'siapa pun di jaringan yang sama bisa membaca login, cookie sesi, dan semua data yang diketik'
  },
  fix: {
    unreachable: 'Pastikan aplikasi target benar-benar berjalan dan URL-nya benar (cek http vs https)',
    pageerror: 'Buka console browser di halaman itu, perbaiki error JavaScript-nya, lalu jalankan alurnya lagi',
    crash: 'Cek penggunaan memori atau loop tanpa akhir di halaman itu, dan perbarui dependensi yang mencurigakan',
    console: 'Bersihkan pesan error di console devtools satu per satu, mulai dari yang paling sering muncul',
    'network-5xx': 'Cek log server di endpoint yang gagal, perbaiki akar masalahnya, lalu rapikan error handling-nya',
    'network-4xx': 'Perbaiki URL/endpoint yang salah atau belum ada, dan pastikan file/asset-nya benar-benar ada',
    'network-fail': 'Pastikan endpoint hidup dan URL/CORS-nya benar, lalu tambahkan pesan error yang ramah untuk pengguna',
    slow: 'Cari penyebab kelambatannya (query berat, API pihak ketiga), lalu tambahkan caching atau kurangi data yang dikirim',
    overflow: 'Rapikan CSS di layar kecil: pastikan container punya overflow-x hidden dan elemen tidak dipaksa pakai lebar tetap',
    'no-validation': 'Tambahkan validasi form (field wajib, format benar) dan tampilkan pesan error yang jelas',
    'sec-db-error': 'Tangkap exception database di server dan tampilkan halaman error generik; jangan pernah meneruskan error driver/ORM ke client',
    'sec-sqli': 'Gunakan parameterized query / prepared statement di semua query; validasi & cast input; rotasi kredensial yang mungkin terbocor',
    'sec-xss': 'Escape HTML semua nilai yang dipantulkan ke output (auto-escaping framework), sanitasi input kaya, dan tambahkan Content-Security-Policy',
    'sec-file-exposed': 'Pindahkan .env/.git/backup keluar dari web root, blokir di nginx/apache/CDN, dan rotasi semua kredensial di dalamnya',
    'sec-db-admin': 'Lindungi panel admin dengan VPN/allow-list atau minimal auth kuat + path sulit ditebak; jangan pernah expose ke publik',
    'sec-debug': 'Matikan endpoint debug/monitoring di produksi atau lindungi dengan autentikasi',
    'sec-listing': 'Matikan directory listing (autoindex) di server; folder tanpa index file harus 403',
    'sec-cors': 'Ganti wildcard/reflected Access-Control-Allow-Origin dengan allow-list domain Anda sendiri; jangan gabungkan * dengan credentials',
    'sec-graphql': 'Matikan introspection di produksi (Apollo: introspection: false) setelah client stabil',
    'sec-header': 'Kirim CSP, X-Content-Type-Options: nosniff, X-Frame-Options: DENY (atau frame-ancestors), HSTS di HTTPS, dan Referrer-Policy',
    'sec-cookie': 'Set cookie sesi dengan HttpOnly; Secure; SameSite=Lax',
    'sec-secret': 'Keluarkan secret dari kode/respons yang dikirim ke browser, pindahkan ke env var server, dan segera rotasi nilainya',
    'sec-transport': 'Pasang sertifikat TLS (Let’s Encrypt), redirect semua HTTP ke HTTPS, dan aktifkan HSTS'
  },
  okConclusion: (n) =>
    `Kabar baik! Semua ${n} halaman yang diperiksa sehat — tidak ada error, tidak ada tampilan rusak, semua tombol berfungsi normal. Aplikasi web ini siap dipakai.`,
  minorConclusion: (w, n) =>
    `Aplikasi web kamu sebenarnya berjalan lancar, tapi ada ${w} hal yang perlu dirapikan dari ${n} halaman yang diperiksa. Tidak ada yang mendesak, tapi jangan dibiarkan terlalu lama.`,
  critConclusion: (c, n) =>
    `Waduh, ada ${c} masalah serius yang harus segera diperbaiki sebelum aplikasi web ini benar-benar dipakai. Dari ${n} halaman yang diperiksa, ada bagian yang tidak berfungsi seperti seharusnya.`,
  emptyConclusion: 'Tesnya belum sempat memeriksa halaman apa pun — target kemungkinan tidak bisa dijangkau atau tes berhenti terlalu cepat. Coba jalankan lagi dengan URL yang benar.',
  problemsTitle: 'Masalah Utama yang Ditemukan',
  suggestionsTitle: 'Saran Perbaikan Praktis',
  recheck: 'Setelah diperbaiki, jalankan tesnya lagi di AsaveGuard untuk memastikan semuanya sudah beres.',
  cleanTips: [
    'Sesekali nyalakan Chaos Stress Test supaya form dan server terbiasa dengan input yang aneh.',
    'Jalankan Smoke Test secara rutin setiap kali sebelum merilis fitur baru.',
    'Cek juga aplikasinya di mobile (viewport 390px) karena banyak pengguna membukanya dari HP.'
  ],
  multiHit: (n) => `${n} titik`,
  bullet: (count, meaning, impact, urls) =>
    `${count > 1 ? `${count} titik: ` : ''}${meaning}${urls ? ` (misalnya di ${urls})` : ''} — dampaknya: ${impact}.`
};

const LANG_PLAIN = { en: PLAIN, id: PLAIN_ID };

const BADGE = {
  ok: 'Ready to Use ✓',
  minor: 'Minor Fixes Needed ⚠',
  critical: 'Critical Errors ✕'
};

/* ------------------------------------------------------------------ */
/*  Language-drift guards                                              */
/*  Chat models occasionally ignore the language instruction. For an   */
/*  English request we discard Indonesian-looking output; for an       */
/*  Indonesian request we discard English-looking output — then fall   */
/*  back to the matching rule-based summary, so the card can never     */
/*  display mixed languages.                                           */
/* ------------------------------------------------------------------ */

const ID_STRONG_RE =
  /\b(yang|adalah|perbaikan|memperbaiki|kesimpulan|terdeteksi|ditemukan|halaman|pengguna|aplikasi|aplikasimu|webmu|web-mu|siap\s?pakai|tidak ada|belum ada|harus|bisa|akan)\b/i;
const ID_MARKERS_RE =
  /\b(yang|dan|atau|untuk|dengan|tidak|belum|sudah|adalah|halaman|perbaikan|masalah|kesimpulan|saran|sarannya|ditemukan|terdeteksi|berjalan|gunakan|diperiksa|aman|pakai|pengguna|aplikasi|gagal|kosong|laporan|semua|bisa|harus|juga|hanya|lebih|kalau|jika)\b/gi;

function looksIndonesian(text) {
  const s = String(text || '');
  if (!s) return false;
  if (ID_STRONG_RE.test(s)) return true;
  const hits = s.match(ID_MARKERS_RE) || [];
  return hits.length >= 3;
}

function aiOutputIsIndonesian(ai) {
  const parts = [ai && ai.conclusion, ...((ai && ai.problems) || []), ...((ai && ai.suggestions) || [])];
  return parts.some((p) => looksIndonesian(p));
}

function aiMatchesLanguage(ai, lang) {
  if (lang === 'id') return aiOutputIsIndonesian(ai);
  return !aiOutputIsIndonesian(ai);
}

/* ------------------------------------------------------------------ */
/*  System prompt + JSON output contract                               */
/* ------------------------------------------------------------------ */

function buildSystemPrompt(lang) {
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

function buildUserPayload(report, lang) {
  const T = LANG_PLAIN[lang] || PLAIN;
  const compact = {
    targetUrl: report.targetUrl,
    mode: report.mode === 'chaos' ? 'Chaos Stress Test' : 'Smoke Test',
    pagesChecked: report.pagesChecked,
    passedCount: report.passedCount,
    warningsCount: report.warningsCount,
    criticalCount: report.criticalCount,
    issues: (report.issues || []).slice(0, MAX_ISSUES_SENT).map((i) => ({
      type: i.type,
      meaning: T.meaning[i.type] || i.type,
      severity: i.severity,
      title: String(i.title || '').slice(0, 90),
      viewport: i.viewport,
      page: String(i.url || '').slice(0, 80)
    }))
  };
  const tail =
    lang === 'id'
      ? '\n\nData hasil QA ada di bawah ("meaning" = penjelasan sederhana per jenis masalah, silakan pakai):\n'
      : '\n\nQA result data below ("meaning" = plain-English explanation per issue type, feel free to use it):\n';
  const closing = lang === 'id' ? '\nBalas dalam Bahasa Indonesia saja.' : '\nRespond in English only.';
  return tail + JSON.stringify(compact) + closing;
}

/* ------------------------------------------------------------------ */
/*  Providers                                                          */
/* ------------------------------------------------------------------ */

function extractJson(text) {
  if (!text) return null;
  let t = String(text).trim().replace(/^```(?:json)?/i, '').replace(/```$/, '').trim();
  const a = t.indexOf('{');
  const b = t.lastIndexOf('}');
  if (a === -1 || b === -1 || b <= a) return null;
  try {
    return JSON.parse(t.slice(a, b + 1));
  } catch {
    return null;
  }
}

const asStrArr = (v, max = 6) =>
  Array.isArray(v)
    ? v
        .map((x) => (typeof x === 'string' ? x.trim() : x && typeof x === 'object' && x.text ? String(x.text).trim() : ''))
        .filter(Boolean)
        .slice(0, max)
    : typeof v === 'string' && v.trim()
      ? [v.trim()]
      : [];

/**
 * Generic OpenAI-compatible chat call (shared by the report explainer and
 * the in-app assistant).
 */
async function callOpenAI(key, base, model, messages) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LLM_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, temperature: 0.6, messages })
    });
    if (!res.ok) throw new Error(`OpenAI HTTP ${res.status}`);
    const data = await res.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : null;
    if (!content || !String(content).trim()) throw new Error('Empty AI response');
    return { text: String(content), model };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Try an OpenAI-compatible provider for the report summary.
 * @param {object} report
 * @param {'en'|'id'} lang
 * @param {{ apiKey?: string|null, baseUrl?: string|null }} [cfg] — optional
 *        per-request override (Settings popover). Falls back to env vars.
 */
async function tryOpenAI(report, lang, cfg = {}) {
  const key = (typeof cfg.apiKey === 'string' && cfg.apiKey.trim()) || process.env.OPENAI_API_KEY;
  if (!key) return null;
  const base = (
    (typeof cfg.baseUrl === 'string' && cfg.baseUrl.trim()) ||
    process.env.OPENAI_BASE_URL ||
    'https://api.openai.com/v1'
  ).replace(/\/$/, '');
  const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
  const out = await callOpenAI(key, base, model, [
    { role: 'system', content: buildSystemPrompt(lang) },
    { role: 'user', content: buildUserPayload(report, lang) }
  ]);
  const parsed = extractJson(out.text);
  if (!parsed || !parsed.conclusion) throw new Error('Unexpected AI response format');
  return { ...parsed, model: out.model, source: 'ai' };
}

/* ------------------------------------------------------------------ */
/*  Google Gemini (3.x / 2.5) via the OpenAI-compatible endpoint       */
/* ------------------------------------------------------------------ */

const GEMINI_BASE = 'https://generativelanguage.googleapis.com/v1beta/openai';
const GEMINI_MODELS = new Set([
  /* current generation — the only family Google still opens for new keys */
  'gemini-3.5-flash',       // fast, everyday analysis (default)
  'gemini-3.5-flash-lite',  // cheapest
  'gemini-3.8-flash',       // newest
  'gemini-flash-latest',    // always-current alias
  'gemini-pro-latest',      // always-current pro alias
  /* legacy — kept for older API keys (Google closed 2.5 to new keys) */
  'gemini-2.5-flash',
  'gemini-2.5-pro',
  'gemini-2.5-flash-lite',
  'gemini-2.0-flash'
]);
const GEMINI_DEFAULT_MODEL = 'gemini-3.5-flash';

/**
 * Generic Gemini chat call (shared with the assistant).
 */
async function callGemini(key, base, model, messages) {
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), LLM_TIMEOUT_MS);
  try {
    const res = await fetch(`${base}/chat/completions`, {
      method: 'POST',
      signal: ctrl.signal,
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${key}` },
      body: JSON.stringify({ model, temperature: 0.6, messages })
    });
    if (!res.ok) {
      const t = await res.text().catch(() => '');
      throw new Error(`Gemini HTTP ${res.status}${t ? ` — ${t.slice(0, 140)}` : ''}`);
    }
    const data = await res.json();
    const content = data && data.choices && data.choices[0] && data.choices[0].message ? data.choices[0].message.content : null;
    if (!content || !String(content).trim()) throw new Error('Empty Gemini response');
    return { text: String(content), model };
  } finally {
    clearTimeout(timer);
  }
}

async function tryGemini(report, lang, cfg = {}) {
  const key =
    (typeof cfg.apiKey === 'string' && cfg.apiKey.trim()) ||
    process.env.GEMINI_API_KEY ||
    process.env.GOOGLE_API_KEY;
  if (!key) return null;
  const base = (process.env.GEMINI_BASE_URL || GEMINI_BASE).replace(/\/$/, '');
  const model =
    (cfg.model && GEMINI_MODELS.has(cfg.model) && cfg.model) ||
    (GEMINI_MODELS.has(process.env.GEMINI_MODEL) ? process.env.GEMINI_MODEL : '') ||
    GEMINI_DEFAULT_MODEL;
  const messages = [
    { role: 'system', content: buildSystemPrompt(lang) },
    { role: 'user', content: buildUserPayload(report, lang) }
  ];
  try {
    const out = await callGemini(key, base, model, messages);
    const parsed = extractJson(out.text);
    if (!parsed || !parsed.conclusion) throw new Error('Unexpected Gemini response format');
    return { ...parsed, model: out.model, source: 'ai' };
  } catch (e) {
    /* Google keeps retiring model families; on that exact error retry once
       with the current default so old selections never break the summary */
    if (
      model !== GEMINI_DEFAULT_MODEL &&
      e && /no longer available/i.test(String(e.message || ''))
    ) {
      const out = await callGemini(key, base, GEMINI_DEFAULT_MODEL, messages);
      const parsed = extractJson(out.text);
      if (!parsed || !parsed.conclusion) throw new Error('Unexpected Gemini response format');
      return { ...parsed, model: out.model, source: 'ai' };
    }
    throw e;
  }
}

let sdkPromise = null;
/**
 * Generic z-ai built-in chat call (shared with the assistant).
 * Returns { text } — one retry on transient hiccups, hard timeout.
 */
async function callZai(messages) {
  if (sdkPromise === null) {
    sdkPromise = import('z-ai-web-dev-sdk')
      .then((m) => (typeof m.default === 'function' ? m.default : null))
      .catch(() => false); // package not installed → fallback quietly
  }
  const ZAI = await sdkPromise;
  if (!ZAI) return null;
  const zai = await ZAI.create();
  const attempt = async () => {
    const completion = await zai.chat.completions.create({
      messages,
      thinking: { type: 'disabled' }
    });
    const content = completion && completion.choices && completion.choices[0] && completion.choices[0].message
      ? completion.choices[0].message.content
      : null;
    if (!content || !String(content).trim()) throw new Error('Empty z-ai response');
    return { text: String(content), model: 'zai-chat' };
  };
  const withTimeout = (p) =>
    Promise.race([
      p,
      new Promise((_, rej) => setTimeout(() => rej(new Error('z-ai SDK timeout')), LLM_TIMEOUT_MS))
    ]);
  try {
    return await withTimeout(attempt());
  } catch {
    return await withTimeout(attempt()); // one retry
  }
}

async function tryZaiSDK(report, lang) {
  const out = await callZai([
    { role: 'system', content: buildSystemPrompt(lang) },
    { role: 'user', content: buildUserPayload(report, lang) }
  ]);
  if (!out) return null;
  const parsed = extractJson(out.text);
  if (!parsed || !parsed.conclusion) throw new Error('Unexpected AI response format');
  return { ...parsed, model: out.model, source: 'ai' };
}

/* ------------------------------------------------------------------ */
/*  Generic provider chain — used by the in-app AI assistant           */
/* ------------------------------------------------------------------ */

/**
 * Send an arbitrary chat through the configured AI providers, in order:
 * Gemini → OpenAI-compatible (e.g. Groq) → built-in z-ai. Throws when every
 * provider fails, so the caller can fall back to a local answer.
 * @param {Array<{role,content}>} messages
 * @param {{ provider?: string|null, model?: string|null, apiKey?: string|null, baseUrl?: string|null }} [aiCfg]
 * @returns {Promise<{text: string, model: string}>}
 */
export async function askLLM(messages, aiCfg = {}) {
  const cfg = aiCfg || {};
  const provider =
    cfg.provider === 'gemini' || cfg.provider === 'openai' || cfg.provider === 'auto' ? cfg.provider : 'auto';
  const chain =
    provider === 'openai'
      ? [
          ['OpenAI-compatible', 'openai'],
          ['Gemini', 'gemini'],
          ['built-in z-ai', 'zai']
        ]
      : [
          ['Gemini', 'gemini'],
          ['OpenAI-compatible', 'openai'],
          ['built-in z-ai', 'zai']
        ];
  let lastErr = null;
  for (const [label, kind] of chain) {
    try {
      if (kind === 'gemini') {
        const key =
          (typeof cfg.apiKey === 'string' && cfg.apiKey.trim()) ||
          process.env.GEMINI_API_KEY ||
          process.env.GOOGLE_API_KEY;
        if (!key) continue;
        const base = (process.env.GEMINI_BASE_URL || GEMINI_BASE).replace(/\/$/, '');
        const model =
          (cfg.model && GEMINI_MODELS.has(cfg.model) && cfg.model) ||
          (GEMINI_MODELS.has(process.env.GEMINI_MODEL) ? process.env.GEMINI_MODEL : '') ||
          GEMINI_DEFAULT_MODEL;
        const out = await callGemini(key, base, model, messages);
        console.log(`[assistant] answered by ${label} (${out.model})`);
        return out;
      }
      if (kind === 'openai') {
        const key = (typeof cfg.apiKey === 'string' && cfg.apiKey.trim()) || process.env.OPENAI_API_KEY;
        if (!key) continue;
        const base = (
          (typeof cfg.baseUrl === 'string' && cfg.baseUrl.trim()) ||
          process.env.OPENAI_BASE_URL ||
          'https://api.openai.com/v1'
        ).replace(/\/$/, '');
        const model = process.env.OPENAI_MODEL || 'gpt-4o-mini';
        const out = await callOpenAI(key, base, model, messages);
        console.log(`[assistant] answered by ${label} (${out.model})`);
        return out;
      }
      const out = await callZai(messages);
      if (!out) continue;
      console.log(`[assistant] answered by ${label} (${out.model})`);
      return out;
    } catch (e) {
      lastErr = e;
      console.error(`[assistant] ${label} failed:`, e && e.message ? e.message : e);
    }
  }
  throw lastErr || new Error('No AI provider available');
}

/* ------------------------------------------------------------------ */
/*  Smart rule-based fallback                                          */
/* ------------------------------------------------------------------ */

function shortHost(url) {
  try {
    const p = new URL(url);
    return p.host + (p.pathname && p.pathname !== '/' ? p.pathname.slice(0, 24) : '');
  } catch {
    return String(url || '').slice(0, 40);
  }
}

function ruleBasedExplanation(report, lang = 'en') {
  const T = LANG_PLAIN[lang] || PLAIN;
  const issues = report.issues || [];
  const nPages = Number(report.pagesChecked) || 0;
  const nWarn = Number(report.warningsCount) || 0;
  const nCrit = Number(report.criticalCount) || 0;

  const status = nCrit > 0 ? 'critical' : nWarn > 0 ? 'minor' : 'ok';

  const conclusion = nPages === 0
    ? T.emptyConclusion
    : status === 'critical'
      ? T.critConclusion(nCrit, nPages)
      : status === 'minor'
        ? T.minorConclusion(nWarn, nPages)
        : T.okConclusion(nPages);

  // group issues by type, keep the order "worst first"
  const byType = new Map();
  for (const i of issues) {
    const t = i.type || 'console';
    if (!byType.has(t)) byType.set(t, { count: 0, urls: [] });
    const g = byType.get(t);
    g.count += 1;
    if (g.urls.length < 2 && i.url) g.urls.push(shortHost(i.url));
  }
  const order = [
    'unreachable', 'crash', 'pageerror',
    'sec-sqli', 'sec-file-exposed', 'sec-db-admin', 'sec-secret', 'sec-xss', 'sec-db-error',
    'sec-cors', 'sec-graphql', 'sec-debug', 'sec-listing', 'sec-cookie', 'sec-transport', 'sec-header',
    'network-5xx', 'no-validation', 'network-4xx', 'network-fail', 'overflow', 'slow', 'console'
  ];
  const sortedTypes = [...byType.keys()].sort((a, b) => {
    const ia = order.indexOf(a) === -1 ? 99 : order.indexOf(a);
    const ib = order.indexOf(b) === -1 ? 99 : order.indexOf(b);
    return ia - ib;
  });

  const problems = sortedTypes.slice(0, 5).map((t) => {
    const g = byType.get(t);
    const meaning = T.meaning[t] || t;
    const impact = T.impact[t] || '';
    const urls = g.urls.length ? g.urls.join(', ') : '';
    return T.bullet(g.count, meaning, impact, urls);
  });

  const suggestions = sortedTypes.slice(0, 4).map((t) => T.fix[t] || `Investigate issues of type ${t}`);
  if (status === 'ok') {
    suggestions.length = 0;
    suggestions.push(...T.cleanTips);
  } else if (suggestions.length) {
    suggestions.push(T.recheck);
  }

  return {
    conclusion,
    problems: problems.length ? problems : [lang === 'id' ? 'Tidak ada masalah ditemukan — semuanya aman.' : 'No issues found — all clear.'],
    suggestions,
    source: 'local'
  };
}

/* ------------------------------------------------------------------ */
/*  Public API                                                         */
/* ------------------------------------------------------------------ */

/**
 * @param {object} report { targetUrl, mode, pagesChecked, passedCount,
 *   warningsCount, criticalCount, issues:[{type,severity,title,url,viewport}] }
 * @param {'en'|'id'} language 'en' (English, default) or 'id' (Bahasa Indonesia)
 * @param {{ apiKey?: string|null, baseUrl?: string|null }} [aiCfg] — optional
 *        OpenAI-compatible credentials from the UI Settings (env vars still
 *        work when omitted; request values win when provided).
 */
export async function explainReport(report, language = 'en', aiCfg = null) {
  const lang = language === 'id' ? 'id' : 'en';
  const T = LANG_PLAIN[lang];
  const nWarn = Number(report.warningsCount) || 0;
  const nCrit = Number(report.criticalCount) || 0;
  const status = nCrit > 0 ? 'critical' : nWarn > 0 ? 'minor' : 'ok';

  const base = {
    language: lang,
    status,
    badge: BADGE[status],
    generatedAt: Date.now()
  };

  const local = ruleBasedExplanation(report, lang);
  const merge = (ai) => {
    // Guarantee: if the AI drifted out of the requested language, discard it
    // and show the matching rule-based summary instead — never mixed languages.
    if (!aiMatchesLanguage(ai, lang)) {
      console.error(
        `[explain] AI response was not in the requested language (${lang}) — falling back to the rule-based ${lang === 'id' ? 'Indonesian' : 'English'} summary.`
      );
      return { ...base, ...local, source: 'local' };
    }
    // AI text wins, but empty sections get filled from the rule-based generator
    let problems = asStrArr(ai.problems, 5);
    let suggestions = asStrArr(ai.suggestions, 5);
    if (!problems.length)
      problems =
        status === 'ok'
          ? [T.bullet(0, lang === 'id' ? 'tidak ada masalah ditemukan' : 'no issues found', lang === 'id' ? 'semuanya berfungsi seperti seharusnya' : 'everything works as expected', '')]
          : local.problems;
    if (!suggestions.length) suggestions = status === 'ok' ? T.cleanTips : local.suggestions;
    return {
      ...base,
      conclusion: String(ai.conclusion).slice(0, 600),
      problems,
      suggestions,
      source: 'ai',
      model: ai.model
    };
  };

  /* Provider chain, chosen per request (Settings popover) or by env keys.
     'auto' → Gemini 2.5 first (falls through silently when no key), then the
     OpenAI-compatible provider, then the built-in z-ai SDK. */
  const cfg = aiCfg || {};
  const provider =
    cfg.provider === 'gemini' || cfg.provider === 'openai' || cfg.provider === 'auto' ? cfg.provider : 'auto';
  const chain =
    provider === 'openai'
      ? [
          ['OpenAI-compatible', tryOpenAI],
          ['z-ai-web-dev-sdk', tryZaiSDK],
          ['Gemini', tryGemini]
        ]
      : [
          ['Gemini', tryGemini],
          ['OpenAI-compatible', tryOpenAI],
          ['z-ai-web-dev-sdk', tryZaiSDK]
        ];

  for (const [label, fn] of chain) {
    try {
      const ai = await fn(report, lang, cfg);
      if (ai && ai.conclusion) return merge(ai);
    } catch (e) {
      console.error(`[explain] ${label} failed, trying the next provider:`, e && e.message ? e.message : e);
    }
  }

  // smart rule-based fallback (no key / all providers failed)
  return { ...base, ...local };
}

export { BADGE };
