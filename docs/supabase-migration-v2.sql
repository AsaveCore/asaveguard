-- ============================================================================
--  AsaveGuard — MIGRASI v1 → v2 (trial 3x + VIP + OAuth Google/GitHub)
-- ----------------------------------------------------------------------------
--  Untuk database yang SUDAH pernah menjalankan skema v1 lama.
--  Catatan: supabase-schema.sql (v2) saat ini sudah idempotent dan melakukan
--  migrasi yang sama — file ini disediakan hanya bila Anda ingin menjalankan
--  perubahan secara terpisah/terkontrol.
-- ============================================================================

create extension if not exists pgcrypto;

-- kolom baru di app_users
alter table public.app_users add column if not exists plan text;
alter table public.app_users add column if not exists runs_used integer not null default 0;
alter table public.app_users alter column password_hash drop not null;
update public.app_users set plan = 'trial' where plan is null;
update public.app_users set plan = 'vip' where username = 'admin' and plan = 'trial';
do $$ begin
  if not exists (select 1 from pg_constraint where conname = 'app_users_plan_check') then
    alter table public.app_users add constraint app_users_plan_check
      check (plan in ('trial', 'vip', 'paid'));
  end if;
end $$;

-- email VIP (gratis selamanya)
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

-- trial anonim per perangkat
create table if not exists public.trial_usage (
  device_id     text primary key,
  runs_used     integer not null default 0,
  first_used_at timestamptz not null default now(),
  last_used_at  timestamptz not null default now(),
  ip_address    text,
  user_agent    text
);

-- permintaan upgrade
create table if not exists public.payments (
  id         uuid primary key default gen_random_uuid(),
  user_id    uuid references public.app_users (id) on delete set null,
  email      text not null,
  plan       text not null default 'paid',
  amount_idr integer not null default 0,
  status     text not null default 'pending' check (status in ('pending', 'paid', 'rejected')),
  note       text,
  created_at timestamptz not null default now(),
  decided_at timestamptz
);

-- fungsi login/sesi versi baru + helper trial (identik dengan skema v2):
-- copy bagian 9, 10, 11 dari download/supabase-schema.sql ke sini bila
-- menjalankan file ini tanpa file utama.
