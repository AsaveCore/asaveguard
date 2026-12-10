-- ============================================================================
--  AsaveGuard — migration v7: DEV & ADMIN CONSOLE (pembayaran, pengguna, audit)
--  Jalankan di Supabase Dashboard → SQL Editor SETELAH v4 (device-quota),
--  v5 (payments) dan v6 (consume-run + scan-audit-logs). IDEMPOTEN.
--
--  Tujuan — mendukung halaman /dev (Dev & Admin Console di Worker):
--    1. user_quotas mendapat kolom langganan Pro:
--         plan_type       : 'free' | 'pro_monthly' | 'pro_yearly'
--         quota_remaining : sisa run PRO (100 saat approve)
--         expires_at      : masa aktif PRO (+30 hari bulanan, +365 tahunan)
--    2. payments.status menerima 'approved' (selain pending/verified/rejected).
--    3. RPC approve_payment(p_reference_code) — atomik, dipanggil Worker
--       (service_role) dari POST /api/dev/approve-payment:
--         • payments.status  → 'approved', verified_at = now()
--         • user_quotas      → plan_type 'pro_monthly'/'pro_yearly',
--                              quota_remaining = 100,
--                              expires_at = now() + 30/365 hari
--         • app_users.plan   → 'paid' (badge PRO + run langsung aktif)
--    4. get_device_quota diperluas: mengembalikan plan_type + expires_at
--       agar Worker bisa menurunkan pangkat PRO yang kedaluwarsa (lazy).
--
--  Keamanan: semua RPC hanya untuk service_role; tabel tetap terkunci
--  dari anon/authenticated (RLS tanpa policy, hak sudah dicabut v4/v5/v6).
-- ============================================================================

-- 1) user_quotas: kolom langganan Pro (idempoten) ----------------------------
alter table public.user_quotas
  add column if not exists plan_type       text not null default 'free',
  add column if not exists quota_remaining integer,
  add column if not exists expires_at      timestamptz;

-- backfill: sisa run lama (kolom quota) menjadi nilai quota_remaining awal
update public.user_quotas
   set quota_remaining = quota
 where quota_remaining is null;

-- 2) payments: izinkan status 'approved' -------------------------------------
alter table public.payments drop constraint if exists payments_status_check;
alter table public.payments
  add constraint payments_status_check
  check (status in ('pending', 'approved', 'verified', 'rejected'));

create index if not exists idx_payments_status
  on public.payments (status, created_at desc);

-- 3) RPC utama: approve_payment — atomik, idempoten ---------------------------
drop function if exists public.approve_payment(text);
create or replace function public.approve_payment(p_reference_code text)
returns table (
  ok         boolean,
  message    text,
  email      text,
  plan_type  text,
  expires_at timestamptz
)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_pay  public.payments%ROWTYPE;
  v_plan text;
  v_exp  timestamptz;
begin
  select * into v_pay
    from public.payments
   where reference_code = p_reference_code
   limit 1;

  if not found then
    return query select false, 'Kode referensi tidak ditemukan'::text,
                       null::text, null::text, null::timestamptz;
    return;
  end if;

  -- idempoten: sudah pernah di-approve → kembalikan status terkini
  if v_pay.status in ('approved', 'verified') then
    select uq.plan_type, uq.expires_at into v_plan, v_exp
      from public.user_quotas uq
     where uq.user_id = v_pay.user_id
     limit 1;
    return query select true, 'sudah_disetujui'::text, v_pay.email, v_plan, v_exp;
    return;
  end if;

  -- 1. tandai pembayaran approved
  update public.payments
     set status = 'approved', verified_at = now()
   where id = v_pay.id;

  -- 2. paket: monthly → +30 hari, yearly → +365 hari
  if v_pay.plan_type = 'yearly' then
    v_plan := 'pro_yearly';
    v_exp  := now() + make_interval(days => 365);
  else
    v_plan := 'pro_monthly';
    v_exp  := now() + make_interval(days => 30);
  end if;

  -- 3. aktifkan Pro di user_quotas (upsert — baris mungkin belum ada)
  insert into public.user_quotas
    (user_id, quota, quota_remaining, plan_type, expires_at, status, granted_at, updated_at)
  values
    (v_pay.user_id, 100, 100, v_plan, v_exp, 'active', now(), now())
  on conflict (user_id) do update
    set quota           = greatest(public.user_quotas.quota, 100),
        quota_remaining = 100,
        plan_type       = excluded.plan_type,
        expires_at      = excluded.expires_at,
        status          = 'active',
        updated_at      = now();

  -- 4. badge plan di app_users → 'paid' (PRO langsung aktif di dashboard)
  update public.app_users
     set plan = 'paid'
   where id = v_pay.user_id;

  return query select true, 'approved'::text, v_pay.email, v_plan, v_exp;
end $$;

-- 4) get_device_quota diperluas (kolom pro untuk deteksi kedaluwarsa) --------
drop function if exists public.get_device_quota(text);
create or replace function public.get_device_quota(p_username text)
returns table (quota integer, status text, plan_type text, expires_at timestamptz)
language sql
security definer
set search_path = public
as $$
  select uq.quota, uq.status, uq.plan_type, uq.expires_at
  from public.user_quotas uq
  join public.app_users au on au.id = uq.user_id
  where au.username = p_username
$$;

-- 5) Keamanan: RPC dev-console hanya untuk service_role ----------------------
do $$
declare
  r  text;
  fn text;
begin
  foreach fn in array array[
    'approve_payment(text)',
    'get_device_quota(text)'
  ] loop
    execute format('revoke execute on function public.%s from public', fn);
    for r in select rolname from pg_roles where rolname in ('anon', 'authenticated') loop
      execute format('revoke execute on function public.%s from %I', fn, r);
    end loop;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function public.%s to service_role', fn);
    end if;
  end loop;

  -- pastikan service_role punya akses penuh ke tabel pendukung /dev
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant select, update on public.payments      to service_role';
    execute 'grant all on public.user_quotas              to service_role';
    execute 'grant select on public.app_users             to service_role';
    execute 'grant select on public.scan_audit_logs       to service_role';
  end if;
end $$;

-- ============================================================================
--  Sanity check (SQL Editor):
--    -- kolom baru:
--    select column_name from information_schema.columns
--     where table_schema='public' and table_name='user_quotas';
--    -- status payments kini menerima 'approved':
--    select conname, pg_get_constraintdef(oid) from pg_constraint
--     where conrelid = 'public.payments'::regclass and contype='c';
--    -- uji approve (ganti dengan kode referensi sungguhan):
--    -- select * from public.approve_payment('XXXXXXXX');
-- ============================================================================
