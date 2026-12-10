-- ============================================================================
--  AsaveGuard — migration v6: SCAN AUDIT LOG (bukti audit + anti-penyalahgunaan)
--  Jalankan di Supabase Dashboard → SQL Editor, SETELAH supabase-schema.sql
--  (dan supabase-migration-v2/-v3/-v4/-v5 bila ada).
--  File ini IDEMPOTEN — aman dijalankan ulang kapan saja.
--
--  Tujuan:
--    Setiap pemanggilan endpoint pemindaian (Worker → POST /api/start)
--    mencatat SATU baris bukti audit SEBELUM proses scan berjalan:
--      • siapa      : user_id, user_email, device_id (FingerprintJS)
--      • dari mana  : ip_address (CF-Connecting-IP), user_agent
--      • apa        : target_url, scan_mode (smoke/chaos/security)
--      • persetujuan: active_probes_enabled, ownership_consent_accepted
--      • hasil gate : block_reason (blacklist:… / consent_missing / NULL)
--
--  Aturan penyalahgunaan yang ditegakkan Worker:
--      active_probes_enabled = true TANPA ownership_consent_accepted = true
--      → ditolak 403 Forbidden (baris audit tetap dicatat sebagai bukti).
--
--  Keamanan / kepatuhan ("append-only, tidak bisa dihapus pengguna"):
--    - RLS aktif TANPA policy untuk anon/authenticated → pengguna biasa
--      TIDAK bisa insert / read / update / delete apa pun.
--    - Semua hak dicabut dari anon/authenticated.
--    - service_role (kunci server Worker) hanya diberi INSERT + SELECT —
--      UPDATE dan DELETE sengaja TIDAK diberikan → tabel benar-benar
--      append-only bahkan dari sisi Worker. Admin membaca/mengelola lewat
--      Supabase Dashboard (SQL Editor berjalan sebagai postgres).
-- ============================================================================

-- 1) Tabel bukti audit --------------------------------------------------------
create table if not exists public.scan_audit_logs (
  id                         uuid primary key default gen_random_uuid(),
  user_id                    uuid references public.app_users (id) on delete set null,
  user_email                 text,
  device_id                  text,               -- visitorId FingerprintJS (fallback cookie asvg_dev)
  ip_address                 text,               -- header CF-Connecting-IP (Worker)
  target_url                 text,
  scan_mode                  text,               -- smoke | chaos | security
  active_probes_enabled      boolean not null default false,
  ownership_consent_accepted boolean not null default false,
  user_agent                 text,
  block_reason               text,               -- kolom tambahan (di luar spesifikasi minimum):
                                                 -- 'blacklist:<tipe>:<match>' / 'consent_missing' / NULL
  created_at                 timestamptz not null default now()
);

create index if not exists idx_scan_audit_user   on public.scan_audit_logs (user_id, created_at desc);
create index if not exists idx_scan_audit_target on public.scan_audit_logs (target_url);

-- 2) Keamanan: RLS append-only — hanya Worker (insert) & admin bisa akses ----
do $$
declare
  r record;
begin
  -- RLS aktif tanpa policy → anon/authenticated tidak punya jalur apa pun
  alter table public.scan_audit_logs enable row level security;

  for r in select rolname from pg_roles where rolname in ('anon', 'authenticated') loop
    execute format('revoke all on public.scan_audit_logs from %I', r.rolname);
  end loop;

  -- service_role: INSERT + SELECT saja — append-only (tidak ada UPDATE/DELETE)
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant insert, select on public.scan_audit_logs to service_role';
  end if;
end $$;

-- ============================================================================
--  Sanity check (SQL Editor, setelah file dijalankan):
--    -- struktur:
--    select column_name, data_type from information_schema.columns
--      where table_schema='public' and table_name='scan_audit_logs'
--      order by ordinal_position;
--    -- bukti audit terbaru (admin):
--    select created_at, user_email, target_url, scan_mode,
--           active_probes_enabled, ownership_consent_accepted, block_reason
--      from public.scan_audit_logs order by created_at desc limit 20;
--    -- percobaan pelanggaran (probes tanpa consent) yang ditolak Worker:
--    select * from public.scan_audit_logs where block_reason = 'consent_missing';
--    -- uji append-only (harus GAGAL saat dijalankan sebagai service_role):
--    -- update public.scan_audit_logs set target_url='x';  → permission denied
-- ============================================================================
