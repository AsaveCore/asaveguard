# Deploy AsaveGuard ke Cloudflare Workers

Edisi Workers menjalankan **UI React + API dashboard** di jaringan global Cloudflare
(workers.dev / domain custom). Sejak fase 2, tombol **Start Test** menjalankan scan
SUNGGUHAN lewat **Cloudflare Browser Rendering** (headless Chromium di edge, driver
`@cloudflare/playwright`) yang hidup di dalam Durable Object `ScanCoordinator`:
element discovery, chaos click, audit keamanan, dan Live CCTV screenshot dipantau
langsung dari dashboard. Kuota tetap berlaku (1 run per scan; whitelist penuh untuk
`*.workers.dev`, `*.pages.dev`, `*.vercel.app`, `*.netlify.app`).

**Syarat engine:** plan Workers **Paid** (Browser Rendering tidak tersedia di Free)
dan **Wrangler 4** — bundling `@cloudflare/playwright` gagal di Wrangler 3
(`npx wrangler@latest deploy`). Tanpa binding Browser, scan menjawab pesan jelas
(`NO_BROWSER_BINDING`) tanpa merusak UI.

---

## 0. Prasyarat

- Node.js 18+ (20/22 direkomendasikan) di mesin Anda
- Akun Cloudflare **plan Paid** untuk Browser Rendering (UI/API tetap jalan di Free)
- Repo ini sudah di-clone: `git clone https://github.com/AsaveCore/asaveguard.git`

## 1. Build UI (wajib sebelum deploy)

```bash
npm install
npm run build        # menghasilkan dist/ — aset statis yang di-upload
```

## 2. Login ke Cloudflare

```bash
npx wrangler login
```

Browser terbuka → klik **Allow**. Cek dengan `npx wrangler whoami`.

## 3. (Opsional tapi disarankan) Aktifkan trial counter persisten

Tanpa langkah ini trial tetap jalan, tapi hitungan disimpan di memori isolate
(reset kalau isolate di-recycle). Untuk permanen:

```bash
npx wrangler kv namespace create TRIAL
```

Output-nya berisi `id = "xxxxxxxx..."`. Buka `wrangler.toml`, hapus tanda `#`
pada blok `[[kv_namespaces]]` dan tempel id tersebut. (Binding **KV** juga dipakai
untuk menyimpan permintaan upgrade dari modal Upgrade.)

## 4. Set kredensial login (jangan pakai default di publik!)

```bash
npx wrangler secret put AUTH_USERNAME    # mis. admin
npx wrangler secret put AUTH_PASSWORD    # password kuat Anda
npx wrangler secret put SESSION_SECRET   # string acak 32+ karakter (mis. dari: openssl rand -hex 32)
```

Kalau dilewati, dipakai default `admin / asaveguard` — **wajib diganti** sebelum
dibagikan ke publik.

## 5. Login via Google & GitHub (OAuth)

Ada **dua cara** mengaktifkan tombol "Lanjut dengan Google/GitHub", dan keduanya
bisa dipakai bersamaan — Worker memilih jalur terbaik secara otomatis:

**Cara 1 — Supabase bridge (default, paling mudah, tanpa secrets tambahan)**

Selama `SUPABASE_URL` tercantum di `wrangler.toml` dan secret
`SUPABASE_SERVICE_KEY` sudah di-set, tombol OAuth langsung aktif. Worker
meminjam OAuth client yang **sudah** didaftarkan di Supabase
(dashboard → **Authentication → Providers**) lewat alur PKCE:

```bash
npx wrangler secret put SUPABASE_SERVICE_KEY
npx wrangler deploy
```

Tidak perlu menambahkan redirect URI baru di Google Cloud Console maupun di
GitHub OAuth App — callback tetap `https://<project-ref>.supabase.co/auth/v1/callback`
seperti saat mengonfigurasi Supabase. Satu-satunya syarat: domain aplikasi
(harus persis dengan `PUBLIC_ORIGIN`) tercantum di daftar
**Authentication → URL Configuration → Redirect URLs** di Supabase.

**Cara 2 — OAuth client sendiri (direct, opsional)**

> **PENTING — jangan pernah pakai `localhost` untuk deployment publik.**
> Redirect URI yang didaftarkan di Google/GitHub dan `redirect_uri` yang dikirim
> aplikasi **harus persis sama** dan harus domain publik. Kalau aplikasi dikirim
> ke `http://localhost:3000/...`, setelah memilih akun Google browser pengunjung
> diarahkan ke komputer mereka sendiri (localhost) dan login gagal. Origin publik
> dikontrol lewat var `PUBLIC_ORIGIN` di `wrangler.toml` — pastikan bernilai
> domain yang benar, mis. `https://asaveguard.pundify.tech`.

**a. Buat OAuth client di Google**

1. Buka <https://console.cloud.google.com> → **APIs & Services → Credentials →
   Create credentials → OAuth client ID** (Application type: **Web application**).
2. Tambahkan **Authorized redirect URI** — ganti dengan domain publik Anda
   (sama dengan `PUBLIC_ORIGIN`):
   `https://asaveguard.pundify.tech/api/auth/google/callback`
   (Untuk testing lokal saja boleh tambahan: `http://localhost:8787/api/auth/google/callback`.)
3. Catat **Client ID** dan **Client secret**.

**b. Buat OAuth App di GitHub**

1. Buka <https://github.com/settings/developers> → **OAuth Apps → New OAuth App**.
2. **Authorization callback URL**:
   `https://asaveguard.pundify.tech/api/auth/github/callback`
3. Catat **Client ID**, lalu tekan **Generate a new client secret**.

**c. Simpan sebagai secrets, lalu deploy ulang**

```bash
npx wrangler secret put GOOGLE_CLIENT_ID
npx wrangler secret put GOOGLE_CLIENT_SECRET
npx wrangler secret put GITHUB_CLIENT_ID
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler deploy
```

Pastikan juga di `wrangler.toml`:

```toml
[vars]
PUBLIC_ORIGIN = "https://asaveguard.pundify.tech"
```

Setelah keempat secrets terpasang, tombol Google/GitHub di halaman login langsung
aktif — `GET /api/trial` kini melaporkan `"providers":{"google":true,"github":true}`.
Akun OAuth baru otomatis dapat plan `trial` (6 run gratis per akun); email yang
terdaftar di daftar VIP dipromosikan ke `vip` saat login. Kalau aplikasi di-deploy
di belakang domain fronting/proxy (mis. `*.pundify.tech` yang meneruskan request ke
`*.workers.dev`), Worker membaca origin publik dari `PUBLIC_ORIGIN` terlebih dahulu,
lalu dari header `x-forwarded-host`/`x-forwarded-proto` — jadi redirect_uri selalu
domain publik, bukan hostname internal. Kedua provider mencocokkan redirect URI
secara persis, jadi callback yang didaftarkan harus sama dengan yang dikirim app.
Berlaku juga untuk redirect non-OAuth: pengunjung anonim yang membuka `/app` lewat
host mana pun (termasuk `*.workers.dev`) dibalas ke `<PUBLIC_ORIGIN>/login`, dan
callback OAuth sukses mengarah ke `<PUBLIC_ORIGIN>/app` — semua jalur berakhir di
`https://asaveguard.pundify.tech`.

## 6. (Opsional) Domain custom

Pastikan domainnya berada di akun Cloudflare yang sama (zone aktif). Buka
`wrangler.toml`, hapus tanda `#` pada blok `routes` dan ganti hostname:

```toml
routes = [
  { pattern = "qa.domainanda.com", custom_domain = true }
]
```

Deploy ulang setelah mengubahnya. Cloudflare otomatis membuat DNS + sertifikat TLS.
Tanpa domain custom, aplikasi sudah langsung hidup di
`https://asaveguard.<subdomain-akun>.workers.dev` (HTTPS otomatis).

## 7. Deploy

```bash
npx wrangler deploy
```

Selesai. Output berisi URL live, mis. `https://asaveguard.<subdomain>.workers.dev`.

Perintah berguna sehari-hari:

| Perintah | Fungsi |
| --- | --- |
| `npx wrangler dev` | Jalankan versi Workers di lokal (port 8787) untuk tes |
| `npx wrangler tail` | Lihat log realtime dari Worker yang live |
| `npx wrangler secret list` | Daftar secrets yang sudah diset |
| `npx wrangler deploy` | Deploy ulang setiap kali kode/aset berubah |

## 8. Verifikasi cepat setelah deploy

```bash
curl -s https://asaveguard.<subdomain>.workers.dev/api/trial
# {"authenticated":false,...,"plan":"trial","trialLimit":6,"remaining":6,...}

curl -s -X POST https://asaveguard.<subdomain>.workers.dev/api/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"password-anda"}'
# {"ok":true,"token":"v1....","username":"admin","plan":"vip"}
```

Lalu buka URL-nya di browser: landing page → login → dashboard.

## 9. Akun login di Supabase (database) — konsep & cara aktifkan

Konsepnya: **edisi Worker dan edisi Node.js berbagi satu database akun** — tabel
`public.app_users` di Supabase (skema: `docs/supabase-schema.sql`). Password
diverifikasi **di dalam database** (bcrypt, fungsi `verify_user_login`), akun
OAuth dibuat/diperbarui lewat fungsi `upsert_oauth_user`, dan email di tabel
`vip_emails` otomatis mendapat plan `vip`. Sesi tetap berupa cookie HMAC
stateless ber-TTL 7 hari — jadi pengguna yang sudah login TIDAK diminta mengisi
form lagi selama cookie-nya hidup (database menyimpan *siapa Anda*, cookie
menyimpan *status login di browser itu*).

Langkah aktivasinya:

1. **Skema database** — jalankan di Supabase SQL Editor (sekali):
   `docs/supabase-schema.sql` → `docs/supabase-migration-v3-worker.sql`
   (v3 menambah fungsi `upsert_oauth_user` + grant untuk service_role).
2. **URL project** — sudah terpasang sebagai var di `wrangler.toml`
   (`SUPABASE_URL`). Kalau ganti project, ubah nilainya di sana.
3. **Kunci service_role** — ini kunci SERVER, bukan anon key:

   ```bash
   npx wrangler secret put SUPABASE_SERVICE_KEY
   # ambil nilainya: Supabase Dashboard → Project Settings → API keys → service_role
   ```

   **Kenapa bukan anon key?** Anon key adalah kunci *publik* untuk frontend dan
   `supabase-schema.sql` §12 sengaja mencabut hak `anon` atas fungsi/tabel login
   (anti brute-force). Worker ini adalah server, jadi wajib memakai
   `service_role` (di-bypass RLS, tidak pernah bocor ke browser karena hanya
   hidup sebagai secret di Cloudflare).
4. `npx wrangler deploy` → login Google/GitHub/username-password kini
   tersimpan di `app_users`. Tanpa `SUPABASE_SERVICE_KEY`, Worker kembali ke
   mode fallback (registry KV/memori) sehingga aplikasi tetap jalan.

Verifikasi: `select * from public.upsert_oauth_user('email-anda@gmail.com', 'Nama');`
harus mengembalikan 1 baris; kalau emailnya terdaftar di `vip_emails`, kolom
`plan` langsung `vip`.

---

## 10. Dev & Admin Console (/dev) — khusus email admin

Halaman `/dev` adalah konsol internal untuk mengelola aplikasi:

- **4 kartu metrik** — Total Users · Active PRO Users · Pending Payments · Total Scans Run.
- **Tab Konfirmasi Pembayaran** — tabel `payments` (email, paket, nominal,
  kode referensi, status, tanggal) + tombol **Approve Pro** per baris pending.
  Approve memanggil `POST /api/dev/approve-payment` yang menjalankan RPC
  `approve_payment` (service_role): `payments.status → 'approved'`,
  `user_quotas` → `pro_monthly`/`pro_yearly` + `quota_remaining = 100` +
  `expires_at` (+30 hari bulanan / +365 hari tahunan), dan
  `app_users.plan → 'paid'` (badge PRO langsung aktif tanpa re-login).
- **Tab Daftar Pengguna** — seluruh akun Free vs 👑 PRO (filter All | Pro Only |
  Free Only + pencarian email), sisa kuota, dan masa aktif.
- **Tab Log Audit Keamanan** — 50 pemindaian terbaru dari `scan_audit_logs`
  (user, target, mode, active probes, consent, IP, hasil gate).
- **Tab Pengaturan** — dipindah dari ikon gerigi dashboard (AI key, base URL,
  proxy browser). Ikon gerigi di dashboard kini hilang.

Keamanan akses (Strict Admin Guard):

- Hanya email di var/secret **`ADMIN_EMAIL`** yang boleh membuka `/dev`
  (default `wrangler.toml`: `orcap180@gmail.com` — ubah sesuai kebutuhan).
- Pengguna biasa yang membuka `/dev` di-redirect balik ke halaman utama `/`;
  pengunjung anonim di-redirect ke `/login`.
- Semua endpoint `/api/dev/*` menjawab 403 untuk non-admin (401 tanpa sesi).
- Flag admin dicetak di dalam token sesi saat login; sesi lama tetap
  dikenali lewat pengecekan email di database (cache KV 1 jam).

Langkah aktivasinya:

1. Jalankan migrasi di Supabase SQL Editor (idempoten):
   `docs/supabase-migration-v7-dev-console.sql` — menambah kolom langganan Pro
   di `user_quotas` (`plan_type`, `quota_remaining`, `expires_at`), mengizinkan
   status payments `'approved'`, membuat RPC `approve_payment`, dan
   memperluas `get_device_quota`.
2. Pastikan email admin benar (default `orcap180@gmail.com`):

   ```bash
   npx wrangler secret put ADMIN_EMAIL   # atau ubah [vars] di wrangler.toml
   ```

3. Login dengan akun Google yang emailnya cocok → tombol kecil
   **⚙ Dev Console** muncul di kanan atas dashboard → buka `/dev`.

---

## Yang aktif vs yang belum (fase 1)

| Fitur | Status di Workers |
| --- | --- |
| Landing page, Login (EN/ID), tema gelap/terang | Aktif |
| Login username/password + cookie HttpOnly (HMAC stateless) | Aktif |
| Badge trial (6 run) + permintaan upgrade (KV) | Aktif |
| Dashboard: CommandBar, Terminal, KPI, Discovery Feed, CCTV shell | Aktif (idle) |
| AI Assistant (basis pengetahuan lokal EN/ID) | Aktif |
| AI Summary (mesin aturan lokal) | Aktif (terpanggil setelah run) |
| **Start Test (engine Playwright)** | **Placeholder — pesan jelas muncul di UI** |
| Screenshot / Live Browser / PDF report | Menunggu engine (fase 2) |
| OAuth Google/GitHub | **Aktif otomatis via Supabase bridge** (secret `SUPABASE_SERVICE_KEY` + `SUPABASE_URL`); atau direct dengan 4 secrets (`*_CLIENT_ID` / `*_CLIENT_SECRET`), lihat §5 |
| **Login gate — tanpa akses anonim** | **Aktif** — semua `/api/*` (kecuali permukaan login: `/api/trial`, `/api/auth/*`, `/api/login`, `/api/logout`) menjawab 401 tanpa sesi, dan `/app` redirect ke `/login`. Tidak ada mode trial anonim. |
| Native App (.apk via Appium) | Belum (modul Node.js) |

## Arsitektur singkat

```
Browser ── https://asaveguard.<subdomain>.workers.dev
              │
   ┌──────────┴───────────┐
   │ Static assets (dist) │ ← index.html, JS, CSS, logo (edge cache)
   └──────────┬───────────┘
              │ /api/*
   ┌──────────┴───────────┐
   │ worker/index.js      │ ← auth HMAC stateless, trial, SSE, assistant,
   │ (Cloudflare Worker)  │    explain-report, billing, placeholders
   └──────────┬───────────┘
              │ (opsional)
        Workers KV        ← trial counter + permintaan upgrade (persisten)
```

## Keamanan

- Cookie sesi: HttpOnly, Secure, SameSite=Lax, TTL 7 hari; token diverifikasi HMAC-SHA256.
- Login gagal diberi jeda 300 ms (meredam brute force).
- Jangan commit secrets; semuanya lewat `wrangler secret put`.
- Sesudah deploy dan verifikasi, rotasi API token/password jika pernah dibagikan di tempat publik.
