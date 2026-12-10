-- ============================================================================
--  AsaveGuard — migration v4: DEVICE FINGERPRINTING & KUOTA GRATIS (anti-abuse)
--  Jalankan di Supabase Dashboard → SQL Editor, SETELAH supabase-schema.sql
--  (dan supabase-migration-v2.sql / -v3-worker.sql bila ada).
--  File ini IDEMPOTEN — aman dijalankan ulang kapan saja.
--
--  Tujuan:
--    Mencegah penyalahgunaan kuota gratis (10 run) saat pengguna berganti
--    akun di perangkat yang sama. Setiap perangkat (device_id hasil
--    FingerprintJS) hanya boleh memberi kuota gratis ke SATU akun.
--
--  Alur (dipanggil Worker /api/claim-free-quota → RPC claim_device_quota):
--    1. Device BELUM terdaftar  → simpan device_id, device_type, ip_address
--       ke registered_devices (pemilik = akun pertama), lalu berikan 10 kuota
--       ke user_quotas untuk user_id tersebut.
--    2. Device SUDAH terdaftar & dipakai akun BERBEDA → kuota akun baru
--       diset 0 dan status 'denied' dikembalikan (front-end menampilkan
--       peringatan).
--    3. Device SUDAH terdaftar & akun yang SAMA → kuota tetap (idempoten).
--    4. KECUALI akun DEV/VIP (email terdaftar di public.vip_emails):
--       selalu lolos — unlimited, kuota tidak pernah dinol-kan. Perangkat
--       tetap dicatat untuk statistik.
--
--  Keamanan ("jangan sampai bocor"):
--    - RLS aktif di kedua tabel baru, TANPA policy anon/authenticated.
--    - Semua hak tabel dicabut dari anon/authenticated; hanya service_role
--      (kunci server Worker) yang bisa membaca/menulis.
--    - RPC hanya bisa dipanggil service_role — klien tidak bisa memanggil
--      RPC langsung untuk "mencuci" perangkat.
-- ============================================================================

-- 1) Perangkat terdaftar — satu baris per device_id hasil FingerprintJS -----
create table if not exists public.registered_devices (
  id            uuid primary key default gen_random_uuid(),
  device_id     text not null unique,          -- visitorId FingerprintJS (atau fallback)
  device_type   text not null default 'computer'
                check (device_type in ('android', 'computer')),
  ip_address    text,                          -- dari header CF-Connecting-IP (Worker)
  user_agent    text,
  first_user_id uuid references public.app_users (id) on delete set null,  -- pemilik kuota gratis
  first_email   text,
  last_user_id  uuid references public.app_users (id) on delete set null,  -- pemakai terakhir (diagnostik)
  last_email    text,
  claims_count  integer not null default 1,    -- berapa kali device ini klaim kuota
  first_seen_at timestamptz not null default now(),
  last_seen_at  timestamptz not null default now()
);
create index if not exists idx_registered_devices_first_user on public.registered_devices (first_user_id);
create index if not exists idx_registered_devices_last_user  on public.registered_devices (last_user_id);

-- 2) Kuota gratis per akun (device-bound) -------------------------------------
create table if not exists public.user_quotas (
  user_id    uuid primary key references public.app_users (id) on delete cascade,
  quota      integer not null default 0,       -- sisa run gratis (10 saat diklaim)
  device_id  text,                             -- device yang memberi/menolak kuota
  status     text not null default 'active'
             check (status in ('active', 'denied')),
  granted_at timestamptz,                      -- kapan kuota pertama diberikan
  updated_at timestamptz not null default now()
);

-- 3) Email VIP/DEV — KECUALIAN: unlimited, tidak pernah dinol-kan -------------
--    (idempoten — sesuai instruksi pemilik, 4 akun dev "VIP selamanya")
insert into public.vip_emails (email, note) values
  ('payshermann12@gmail.com',   'VIP selamanya'),
  ('payshermann26@gmail.com',   'VIP selamanya'),
  ('pay.shermann.ps@gmail.com', 'VIP selamanya'),
  ('orcap180@gmail.com',        'VIP selamanya')
on conflict (email) do nothing;

-- 4) RPC utama: claim_device_quota --------------------------------------------
--    Dipanggil Worker dengan service_role. Semua referensi kolom memakai
--    alias (rd., uq., ve.) agar tidak kena SQLSTATE 42702 (ambigu dengan
--    out-parameter `status`/`quota`).
drop function if exists public.claim_device_quota(
  uuid, text, text, text, text, text, integer);
create or replace function public.claim_device_quota(
  p_user_id     uuid,
  p_email       text,
  p_device_id   text,
  p_device_type text   default 'computer',
  p_ip_address  text   default null,
  p_user_agent  text   default null,
  p_free_quota  integer default 10
)
returns table (
  status      text,        -- 'ok' | 'denied' | 'invalid'
  quota       integer,     -- sisa kuota gratis akun (null bila unlimited)
  device_bound boolean,    -- true = perangkat sudah dipakai akun lain
  unlimited   boolean,     -- true = akun VIP/dev (bebas perangkat)
  new_device  boolean,     -- true = perangkat baru pertama kali didaftarkan
  message     text
)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_mail  text := lower(coalesce(trim(p_email), ''));
  v_dev   text := coalesce(trim(p_device_id), '');
  v_type  text := coalesce(nullif(trim(p_device_type), ''), 'computer');
  v_isvip boolean := false;
  v_row   public.registered_devices%ROWTYPE;
  v_new   boolean := false;
begin
  -- validasi device_id (8–200 karakter printable)
  if v_dev is null or length(v_dev) < 8 or length(v_dev) > 200 then
    return query select 'invalid'::text, 0::integer, false::boolean, false::boolean,
                        false::boolean,
                        'device_id tidak valid (wajib 8-200 karakter)'::text;
    return;
  end if;
  if v_type not in ('android', 'computer') then
    v_type := 'computer';
  end if;

  -- kecualian akun dev/VIP: unlimited — perangkat tetap dicatat, kuota aman
  select exists (select 1 from public.vip_emails ve where ve.email = v_mail)
    into v_isvip;

  -- catat / perbarui perangkat secara ATOMIK (tahan race condition):
  --   insert baru → first_user_id = akun pemilik;
  --   konflik     → last_seen/last_user diperbarui, first_user_id TIDAK berubah.
  insert into public.registered_devices
    (device_id, device_type, ip_address, user_agent,
     first_user_id, first_email, last_user_id, last_email, claims_count)
  values
    (v_dev, v_type, left(coalesce(p_ip_address, ''), 60),
     left(coalesce(p_user_agent, ''), 300),
     p_user_id, v_mail, p_user_id, v_mail, 1)
  on conflict (device_id) do update
    set last_seen_at = now(),
        claims_count = public.registered_devices.claims_count + 1,
        last_user_id = p_user_id,
        last_email   = v_mail,
        ip_address   = coalesce(nullif(p_ip_address, ''), public.registered_devices.ip_address),
        user_agent   = coalesce(nullif(left(coalesce(p_user_agent, ''), 300), ''),
                                public.registered_devices.user_agent),
        device_type  = v_type
  returning * into v_row;

  v_new := (v_row.claims_count = 1);

  if v_isvip then
    return query
      select 'ok'::text,
             coalesce((select uq.quota from public.user_quotas uq
                        where uq.user_id = p_user_id), 0)::integer,
             false::boolean, true::boolean, v_new,
             'Akun VIP/dev — unlimited, bebas perangkat'::text;
    return;
  end if;

  -- perangkat lama dipakai akun BERBEDA → tolak + kuota akun ini = 0
  if v_row.first_user_id is not distinct from null
     or v_row.first_user_id = p_user_id then
    -- perangkat baru / milik akun ini → berikan kuota gratis (idempoten)
    insert into public.user_quotas (user_id, quota, device_id, status, granted_at)
    values (p_user_id, p_free_quota, v_dev, 'active', now())
    on conflict (user_id) do update
      set quota      = greatest(public.user_quotas.quota, p_free_quota),
          device_id  = v_dev,
          status     = 'active',
          granted_at = coalesce(public.user_quotas.granted_at, now()),
          updated_at = now();
    return query
      select 'ok'::text,
             coalesce((select uq.quota from public.user_quotas uq
                        where uq.user_id = p_user_id), p_free_quota)::integer,
             false::boolean, false::boolean, v_new,
             case when v_new
               then 'Perangkat baru didaftarkan — kuota gratis diberikan'
               else 'Perangkat milik akun ini — kuota tetap'
             end::text;
    return;
  end if;

  -- perangkat sudah dimiliki akun lain → kuota akun ini diset 0 + denied
  insert into public.user_quotas (user_id, quota, device_id, status, granted_at)
  values (p_user_id, 0, v_dev, 'denied', null)
  on conflict (user_id) do update
    set quota      = 0,
        device_id  = v_dev,
        status     = 'denied',
        granted_at = null,
        updated_at = now();
  return query select 'denied'::text, 0::integer, true::boolean, false::boolean,
      v_new,
      'Perangkat ini sudah pernah dipakai akun lain — kuota gratis dinonaktifkan untuk akun ini di perangkat ini.'::text;
end $$;

-- 5) Helper untuk badge kuota (/api/trial): sisa kuota per username -----------
drop function if exists public.get_device_quota(text);
create or replace function public.get_device_quota(p_username text)
returns table (quota integer, status text)
language sql
security definer
set search_path = public
as $$
  select uq.quota, uq.status
  from public.user_quotas uq
  join public.app_users au on au.id = uq.user_id
  where au.username = p_username
$$;

-- 6) Keamanan: RLS + hak akses (paritas dengan supabase-schema.sql §12) -------
alter table public.registered_devices enable row level security;
alter table public.user_quotas        enable row level security;

do $$
declare
  r  text;
  fn text;
begin
  -- cabut semua hak tabel baru dari anon/authenticated (jika ada)
  for r in select rolname from pg_roles where rolname in ('anon', 'authenticated') loop
    execute format('revoke all on public.registered_devices from %I', r);
    execute format('revoke all on public.user_quotas        from %I', r);
  end loop;

  -- RPC device-quota hanya boleh dipanggil service_role (server Worker)
  foreach fn in array array[
    'claim_device_quota(uuid,text,text,text,text,text,integer)',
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

  -- service_role: akses penuh ke tabel baru (dipakai Worker)
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant all on public.registered_devices to service_role';
    execute 'grant all on public.user_quotas        to service_role';
  end if;
end $$;

-- ============================================================================
--  Sanity check (SQL Editor, setelah file dijalankan):
--    select email, note from public.vip_emails;                       -- 4 email VIP
--    -- simulasi: klaim perangkat baru untuk akun admin (vip → unlimited)
--    select * from public.claim_device_quota(
--      (select id from public.app_users where username='admin'),
--      'payshermann12@gmail.com', 'test-device-0001', 'computer',
--      '1.2.3.4', 'sanity-check', 10);
--      → status 'ok', unlimited = true
--    -- simulasi: perangkat yang sama dipakai akun lain → denied
--    select * from public.claim_device_quota(
--      (select id from public.app_users limit 1 offset 1),
--      'orang-lain@example.com', 'test-device-0001', 'computer',
--      null, null, 10);
--      → status 'denied', quota = 0, device_bound = true
--    -- bersihkan data simulasi:
--    delete from public.registered_devices where device_id like 'test-device-%';
--    delete from public.user_quotas
--      where user_id in (select id from public.app_users
--                         where email in ('payshermann12@gmail.com','orang-lain@example.com'));
-- ============================================================================
