# Deploy AsaveGuard ke Cloudflare Workers

Edisi Workers menjalankan **UI React + API dashboard** di jaringan global Cloudflare
(workers.dev / domain custom). Engine pengujian Playwright **tidak bisa berjalan di
Workers** (serverless tidak bisa menyalakan Chromium), jadi tombol **Start Test** saat
ini masih placeholder — fase 1 sesuai rencana. Untuk tes penuh, jalankan edisi Node.js
(`npm start`) di VPS/komputer Anda sendiri, boleh dikombinasikan dengan Cloudflare Tunnel.

---

## 0. Prasyarat

- Node.js 18+ (20/22 direkomendasikan) di mesin Anda
- Akun Cloudflare (plan gratis cukup)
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

## 5. (Opsional) Domain custom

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

## 6. Deploy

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

## 7. Verifikasi cepat setelah deploy

```bash
curl -s https://asaveguard.<subdomain>.workers.dev/api/trial
# {"authenticated":false,...,"plan":"trial","trialLimit":3,"remaining":3,...}

curl -s -X POST https://asaveguard.<subdomain>.workers.dev/api/login \
  -H 'Content-Type: application/json' \
  -d '{"username":"admin","password":"password-anda"}'
# {"ok":true,"token":"v1....","username":"admin","plan":"vip"}
```

Lalu buka URL-nya di browser: landing page → login → dashboard.

---

## Yang aktif vs yang belum (fase 1)

| Fitur | Status di Workers |
| --- | --- |
| Landing page, Login (EN/ID), tema gelap/terang | Aktif |
| Login username/password + cookie HttpOnly (HMAC stateless) | Aktif |
| Badge trial (3 run) + daftar VIP + permintaan upgrade (KV) | Aktif |
| Dashboard: CommandBar, Terminal, KPI, Discovery Feed, CCTV shell | Aktif (idle) |
| AI Assistant (basis pengetahuan lokal EN/ID) | Aktif |
| AI Summary (mesin aturan lokal) | Aktif (terpanggil setelah run) |
| **Start Test (engine Playwright)** | **Placeholder — pesan jelas muncul di UI** |
| Screenshot / Live Browser / PDF report | Menunggu engine (fase 2) |
| OAuth Google/GitHub | Belum (tombol menampilkan petunjuk setup) |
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
