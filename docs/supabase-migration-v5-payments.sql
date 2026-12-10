-- ============================================================================
--  AsaveGuard — migration v5: PAYMENTS (permintaan upgrade Pro Bulanan/Tahunan)
--  Jalankan di Supabase Dashboard → SQL Editor, SETELAH supabase-schema.sql
--  (dan supabase-migration-v2.sql / -v3-worker.sql / -v4-device-quota.sql
--  bila ada). File ini IDEMPOTEN — aman dijalankan ulang kapan saja.
--
--  Tujuan:
--    Menyimpan permintaan upgrade dari modal "Upgrade AsaveGuard"
--    (Worker → POST /api/billing/request):
--      monthly : Rp 100.000 → 100 AI test runs / bulan  (Rp 1.000 / run)
--      yearly  : Rp 900.000 → 100 AI test runs / bulan  (total 1.200 / tahun)
--    Worker menyimpan: user_id, email, plan_type, amount, reference_code
--    unik 8 karakter, dan status 'pending'. Admin tinggal menandai baris
--    jadi 'verified' setelah pembayaran dicek (rekening/QRIS).
--
--  Perilaku penting:
--    - SATU baris 'pending' per akun (partial unique index): membuka ulang
--      modal selalu menampilkan kode referensi yang sama, tidak ada kirim
--      ulang ganda.
--    - GET /api/billing/request membaca baris 'pending' milik sesi sendiri.
--
--  Keamanan ("jangan sampai bocor"):
--    - RLS aktif TANPA policy anon/authenticated → pengguna biasa tidak
--      bisa membaca/menulis tabel ini sama sekali.
--    - Semua hak dicabut dari anon/authenticated; hanya service_role
--      (kunci server Worker) yang punya akses penuh.
--    - Kode referensi unik (unique index) — tidak bisa dipalsukan ganda.
-- ============================================================================

-- 1) Tabel payments ----------------------------------------------------------
create table if not exists public.payments (
  id             uuid primary key default gen_random_uuid(),
  user_id        uuid not null references public.app_users (id) on delete cascade,
  email          text,                                -- salinan email akun (memudahkan verifikasi admin)
  plan_type      text not null check (plan_type in ('monthly', 'yearly')),
  amount         integer not null check (amount in (100000, 900000)),  -- nominal rupiah sesuai paket
  reference_code text not null,                       -- kode referensi unik 8 karakter
  status         text not null default 'pending'
                 check (status in ('pending', 'verified', 'rejected')),
  created_at     timestamptz not null default now(),
  verified_at    timestamptz                          -- diisi admin saat pembayaran diverifikasi
);

-- kode referensi harus unik
create unique index if not exists payments_reference_code_key
  on public.payments (reference_code);

-- satu permintaan 'pending' per akun — buka ulang modal TIDAK membuat baru
create unique index if not exists payments_one_pending_per_user
  on public.payments (user_id) where status = 'pending';

create index if not exists idx_payments_user on public.payments (user_id);

-- 2) Keamanan: cabut akses anon/authenticated, beri akses service_role -------
do $$
declare
  r record;
begin
  -- RLS aktif tanpa policy → anon/authenticated memang tidak punya jalur
  alter table public.payments enable row level security;

  for r in select rolname from pg_roles where rolname in ('anon', 'authenticated') loop
    execute format('revoke all on public.payments from %I', r.rolname);
  end loop;

  -- service_role: akses penuh ke tabel baru (dipakai Worker)
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant all on public.payments to service_role';
  end if;
end $$;

-- ============================================================================
--  Sanity check (SQL Editor, setelah file dijalankan):
--    -- struktur:
--    select column_name, data_type, is_nullable from information_schema.columns
--      where table_schema='public' and table_name='payments' order by ordinal_position;
--    -- (setelah ada permintaan dari modal):
--    select reference_code, plan_type, amount, status, email, created_at
--      from public.payments order by created_at desc limit 10;
--    -- tandai terverifikasi setelah pembayaran dicek:
--    -- update public.payments set status='verified', verified_at=now()
--    --  where reference_code='XXXXXXXX';
-- ============================================================================
