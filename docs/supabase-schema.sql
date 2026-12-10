-- ============================================================================
--  AsaveGuard (QA Tester) — Skema Akun, Trial, VIP & Sesi untuk Supabase
-- ----------------------------------------------------------------------------
--  Cara pakai:
--    1. Buka Supabase Dashboard → SQL Editor → New query
--    2. Paste seluruh file ini → Run
--    3. Ambil connection string: Project Settings → Database → Connection
--       string → URI (untuk server Express yang selalu hidup, pakai mode
--       "Session" / direct connection, port 5432)
--    4. Set di .env aplikasi:  DATABASE_URL=postgresql://...  →  npm start
--
--  File ini idempotent — aman dijalankan ulang kapan saja (v2, menggantikan
--  skema lama; database yang sudah memakai skema v1 otomatis dimutakhirkan).
--
--  Model akses:
--   - TRIAL  : 3x percobaan gratis (per perangkat sebelum login, lalu per akun)
--   - VIP    : email di tabel vip_emails → GRATIS SELAMANYA (otomatis)
--   - PAID   : akun berbayar (aktifkan via SQL, lihat tabel payments)
--  Login: username/password ATAU OAuth Google & GitHub (password_hash NULL).
-- ============================================================================

-- 1) Ekstensi: bcrypt untuk password, digest untuk hash token sesi -----------
create extension if not exists pgcrypto;

-- 2) Tabel akun --------------------------------------------------------------
create table if not exists public.app_users (
  id            uuid primary key default gen_random_uuid(),
  username      text not null unique,
  email         text unique,
  display_name  text,
  password_hash text,                         -- bcrypt: crypt(pw, gen_salt('bf', 10))
                                                -- NULL = akun OAuth (Google/GitHub), tanpa password
  role          text not null default 'tester'
                check (role in ('admin', 'tester', 'viewer')),
  plan          text not null default 'trial'
                check (plan in ('trial', 'vip', 'paid')),
  runs_used     integer not null default 0,   -- pemakaian run untuk plan 'trial'
  is_active     boolean not null default true,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  last_login_at timestamptz,
  constraint app_users_username_format
    check (username ~ '^[A-Za-z0-9._-]{3,32}$')
);

-- penyesuaian untuk database yang sudah memakai skema v1 (idempotent):
do $$ begin
  alter table public.app_users add column if not exists plan text;
  alter table public.app_users add column if not exists runs_used integer not null default 0;
  alter table public.app_users alter column password_hash drop not null;
  update public.app_users set plan = 'trial' where plan is null;
  -- pemilik (admin) tidak pernah di-paywall saat upgrade dari skema v1:
  update public.app_users set plan = 'vip' where username = 'admin' and plan = 'trial';
  if not exists (select 1 from pg_constraint where conname = 'app_users_plan_check') then
    alter table public.app_users add constraint app_users_plan_check
      check (plan in ('trial', 'vip', 'paid'));
  end if;
end $$;

-- 3) Email VIP — akun yang terdaftar di sini GRATIS SELAMANYA -----------------
create table if not exists public.vip_emails (
  email      text primary key,
  note       text,
  created_at timestamptz not null default now(),
  constraint vip_emails_lower check (email = lower(email))
);

insert into public.vip_emails (email, note) values
  ('payshermann12@gmail.com',   'VIP selamanya'),
  ('payshermann26@gmail.com',   'VIP selamanya'),
  ('pay.shermann.ps@gmail.com', 'VIP selamanya'),
  ('orcap180@gmail.com',        'VIP selamanya')
on conflict (email) do nothing;

-- 4) Trial anonim — 3x percobaan gratis per perangkat (sebelum login) --------
create table if not exists public.trial_usage (
  device_id     text primary key,             -- UUID dari cookie asvg_device
  runs_used     integer not null default 0,
  first_used_at timestamptz not null default now(),
  last_used_at  timestamptz not null default now(),
  ip_address    text,
  user_agent    text
);

-- 5) Permintaan upgrade (paywall → konfirmasi pembayaran) --------------------
create table if not exists public.payments (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references public.app_users (id) on delete set null,
  email      text not null,
  plan       text not null default 'paid',
  amount_idr integer not null default 0,      -- 0 = harga belum ditetapkan (atur via SQL)
  status     text not null default 'pending'  -- pending | paid | rejected
             check (status in ('pending', 'paid', 'rejected')),
  note       text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

-- 6) Tabel sesi login ---------------------------------------------------------
create table if not exists public.user_sessions (
  id           uuid primary key default gen_random_uuid(),
  user_id      uuid not null references public.app_users (id) on delete cascade,
  token_hash   text not null unique,          -- SHA-256 hex dari token, BUKAN token mentah
  user_agent   text,
  ip_address   text,
  created_at   timestamptz not null default now(),
  last_seen_at timestamptz not null default now(),
  expires_at   timestamptz not null
);
create index if not exists idx_user_sessions_user_id on public.user_sessions (user_id);
create index if not exists idx_user_sessions_expires on public.user_sessions (expires_at);

-- 7) OPSIONAL — riwayat hasil test per akun (hapus bagian ini bila tak dipakai)
create table if not exists public.test_runs (
  id          uuid primary key default gen_random_uuid(),
  user_id     uuid references public.app_users (id) on delete set null,
  target_url  text not null,
  mode        text not null,                  -- smoke | chaos | security
  status      text not null default 'running',
  stats       jsonb not null default '{}'::jsonb,   -- {pages,pass,warn,error,clicks}
  issues      jsonb not null default '[]'::jsonb,
  started_at  timestamptz not null default now(),
  finished_at timestamptz
);
create index if not exists idx_test_runs_user on public.test_runs (user_id, started_at desc);

-- 8) Trigger updated_at otomatis ---------------------------------------------
create or replace function public.set_updated_at()
returns trigger
language plpgsql
as $$
begin
  new.updated_at = now();
  return new;
end;
$$;

drop trigger if exists trg_app_users_updated on public.app_users;
create trigger trg_app_users_updated
  before update on public.app_users
  for each row execute function public.set_updated_at();

-- 9) Verifikasi login — password dicek DI DALAM database ----------------------
--    Mengembalikan 1 baris user (beserta plan-nya) bila kredensial benar &
--    akun aktif, 0 baris bila salah. Akun OAuth (password_hash NULL) tidak
--    bisa login lewat password. Waktu respons dibuat setara untuk user tak
--    dikenal (bcrypt palsu) agar tidak bisa mengonfirmasi daftar username.
--    (drop dulu: v1 punya return type lama yang tidak bisa di-replace langsung)
drop function if exists public.verify_user_login(text, text);
create or replace function public.verify_user_login(p_username text, p_password text)
returns table (id uuid, username text, role text, plan text, runs_used integer)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_user public.app_users;
begin
  select * into v_user from public.app_users u where u.username = p_username limit 1;

  if v_user.id is null then
    perform crypt(p_password, gen_salt('bf', 10));  -- timing equalization
    return;
  end if;

  if not v_user.is_active or v_user.password_hash is null then
    return;
  end if;

  if v_user.password_hash = crypt(p_password, v_user.password_hash) then
    update public.app_users au set last_login_at = now() where au.id = v_user.id;
    return query select v_user.id, v_user.username, v_user.role, v_user.plan, v_user.runs_used;
  end if;
end;
$$;

-- 10) Sesi: buat / cek / hapus / bersihkan ------------------------------------
create or replace function public.create_user_session(
  p_user_id   uuid,
  p_token     text,
  p_user_agent text default null,
  p_ip        text default null,
  p_ttl       interval default interval '7 days'
)
returns timestamptz
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_expires timestamptz;
begin
  insert into public.user_sessions (user_id, token_hash, user_agent, ip_address, expires_at)
  values (
    p_user_id,
    encode(digest(p_token, 'sha256'), 'hex'),
    left(p_user_agent, 300),
    p_ip,
    now() + p_ttl
  )
  returning expires_at into v_expires;
  return v_expires;
end;
$$;

-- Cek token → kembalikan user-nya bila sesi masih berlaku & akun aktif;
-- sekalian memperbarui last_seen_at (session touch).
drop function if exists public.get_valid_session(text);
create or replace function public.get_valid_session(p_token text)
returns table (user_id uuid, username text, plan text, runs_used integer)
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_hash text := encode(digest(p_token, 'sha256'), 'hex');
  v_user uuid;
  v_name text;
  v_plan text;
  v_runs integer;
begin
  select s.user_id, u.username, u.plan, u.runs_used into v_user, v_name, v_plan, v_runs
  from public.user_sessions s
  join public.app_users u on u.id = s.user_id
  where s.token_hash = v_hash
    and s.expires_at > now()
    and u.is_active
  limit 1;

  if v_user is not null then
    update public.user_sessions set last_seen_at = now() where token_hash = v_hash;
    return query select v_user, v_name, v_plan, v_runs;
  end if;
end;
$$;

create or replace function public.destroy_user_session(p_token text)
returns void
language plpgsql
security definer
set search_path = public, extensions
as $$
begin
  delete from public.user_sessions
  where token_hash = encode(digest(p_token, 'sha256'), 'hex');
end;
$$;

-- Hapus sesi kedaluwarsa; kembalikan jumlah baris yang dihapus.
create or replace function public.purge_expired_sessions()
returns integer
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_deleted integer;
begin
  delete from public.user_sessions where expires_at < now();
  get diagnostics v_deleted = row_count;
  return v_deleted;
end;
$$;

-- 11) Helper trial: hitung pemakaian anonim & akun ----------------------------
create or replace function public.incr_trial_device(p_device_id text, p_ip text, p_user_agent text)
returns integer
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_runs integer;
begin
  insert into public.trial_usage (device_id, runs_used, ip_address, user_agent, last_used_at)
  values (p_device_id, 1, p_ip, left(p_user_agent, 300), now())
  on conflict (device_id) do update
    set runs_used = public.trial_usage.runs_used + 1,
        last_used_at = now();
  select runs_used into v_runs from public.trial_usage where device_id = p_device_id;
  return v_runs;
end;
$$;

create or replace function public.incr_user_runs(p_user_id uuid)
returns integer
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_runs integer;
begin
  update public.app_users
     set runs_used = runs_used + 1
   where id = p_user_id
   returning runs_used into v_runs;
  return coalesce(v_runs, 0);
end;
$$;

-- Naikkan plan ke 'vip' bila email user ada di daftar VIP (dipanggil saat
-- login OAuth / pembuatan akun; juga menautkan email bila masih kosong).
create or replace function public.apply_vip_by_email(p_user_id uuid, p_email text)
returns text
language plpgsql
security definer
set search_path = public, extensions
as $$
declare
  v_plan text;
begin
  update public.app_users au
     set plan = case when exists (
                select 1 from public.vip_emails v where v.email = lower(coalesce(p_email, ''))
              ) then 'vip' else au.plan end,
         email = coalesce(au.email, nullif(lower(coalesce(p_email, '')), ''))
   where au.id = p_user_id
   returning plan into v_plan;
  return coalesce(v_plan, 'trial');
end;
$$;

-- 12) Keamanan: RLS + hak akses ------------------------------------------------
--    RLS aktif; TIDAK ada policy untuk anon/authenticated, dan semua hak
--    tabel dicabut dari anon key. Yang bisa mengakses: role pemilik tabel
--    (postgres) / service_role — dipakai aplikasi Express via DATABASE_URL.
alter table public.app_users     enable row level security;
alter table public.user_sessions enable row level security;
alter table public.test_runs     enable row level security;
alter table public.vip_emails    enable row level security;
alter table public.trial_usage   enable row level security;
alter table public.payments      enable row level security;

do $$
declare
  r  text;
  fn text;
begin
  -- cabut semua hak tabel dari role Supabase "anon"/"authenticated" (jika ada)
  for r in select rolname from pg_roles where rolname in ('anon', 'authenticated') loop
    execute format('revoke all on public.app_users     from %I', r);
    execute format('revoke all on public.user_sessions from %I', r);
    execute format('revoke all on public.test_runs     from %I', r);
    execute format('revoke all on public.vip_emails    from %I', r);
    execute format('revoke all on public.trial_usage   from %I', r);
    execute format('revoke all on public.payments      from %I', r);
  end loop;

  -- fungsi sensitif tidak boleh dipanggil lewat anon key (anti brute-force RPC)
  foreach fn in array array[
    'verify_user_login(text,text)',
    'create_user_session(uuid,text,text,text,interval)',
    'get_valid_session(text)',
    'destroy_user_session(text)',
    'purge_expired_sessions()',
    'incr_trial_device(text,text,text)',
    'incr_user_runs(uuid)',
    'apply_vip_by_email(uuid,text)'
  ] loop
    execute format('revoke execute on function public.%s from public', fn);
    for r in select rolname from pg_roles where rolname in ('anon', 'authenticated') loop
      execute format('revoke execute on function public.%s from %I', fn, r);
    end loop;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function public.%s to service_role', fn);
    end if;
  end loop;

  -- pastikan service_role (bila ada) punya akses penuh ke tabel
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    execute 'grant all on public.app_users     to service_role';
    execute 'grant all on public.user_sessions to service_role';
    execute 'grant all on public.test_runs     to service_role';
    execute 'grant all on public.vip_emails    to service_role';
    execute 'grant all on public.trial_usage   to service_role';
    execute 'grant all on public.payments      to service_role';
  end if;
end $$;

-- 13) Akun awal: admin / asaveguard --------------------------------------------
--    Aman dijalankan ulang: password TIDAK akan ditimpa bila akun sudah ada.
--    Ganti password lewat SQL setelah login pertama:
--      update public.app_users
--         set password_hash = crypt('PasswordBaruAnda', gen_salt('bf', 10))
--       where username = 'admin';
insert into public.app_users (username, display_name, password_hash, role, plan)
values ('admin', 'Administrator', crypt('asaveguard', gen_salt('bf', 10)), 'admin', 'vip')
on conflict (username) do nothing;

-- Contoh menambah akun lain:
-- insert into public.app_users (username, password_hash, role, plan)
-- values ('qa2', crypt('PasswordKuat#2026', gen_salt('bf', 10)), 'tester', 'trial');

-- Mengaktifkan akun yang sudah bayar (setelah pembayaran dikonfirmasi):
--   update public.app_users set plan = 'paid'
--    where email = 'orang@example.com';
--   update public.payments set status = 'paid', decided_at = now()
--    where email = 'orang@example.com' and status = 'pending';

-- 14) Opsional: pembersihan otomatis sesi kedaluwarsa tiap 1 jam -----------
--     Aktifkan bila project Supabase Anda punya pg_cron:
-- create extension if not exists pg_cron;
-- select cron.schedule(
--   'asaveguard-purge-sessions', '0 * * * *',
--   $$select public.purge_expired_sessions()$$
-- );
-- (Tanpa pg_cron pun aman — server Express menjalankan purge berkala.)

-- ============================================================================
--  Sanity check (jalankan manual di SQL Editor bila ingin memverifikasi):
--    select * from public.verify_user_login('admin', 'asaveguard');   -- 1 baris, plan vip
--    select * from public.verify_user_login('admin', 'salah');        -- 0 baris
--    select email from public.vip_emails;                             -- 4 email VIP
--    select public.incr_trial_device('test-device', null, null);      -- 1,2,3,…
-- ============================================================================
