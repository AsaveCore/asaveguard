-- ============================================================================
--  AsaveGuard — migration v3.1: dukungan akun untuk Cloudflare Workers (REST)
--  Jalankan di Supabase Dashboard → SQL Editor, SETELAH supabase-schema.sql
--  (dan supabase-migration-v2.sql bila ada).
--
--  v3.1: PERBAIKAN BUG — versi v3 lama gagal dengan SQLSTATE 42702
--  ("column reference \"email\" is ambiguous"). Penyebabnya: kolom
--  `returns table (id uuid, username text, email text, …)` menjadi
--  variabel PL/pgSQL sehingga bentrok dengan kolom app_users yang sama
--  namanya. Solusinya: semua referensi kolom kini memakai alias tabel
--  (u.email, au.id, …). Jalankan ulang file ini untuk memperbaiki fungsi
--  yang sudah terpasang.
--
--  Apa yang ditambahkan:
--    public.upsert_oauth_user(p_email, p_name) — satu panggilan RPC dari
--    Worker untuk membuat/memperbarui akun OAuth (Google/GitHub) di tabel
--    public.app_users yang sama dengan edisi Node.js, termasuk promo VIP
--    via apply_vip_by_email dan penomoran unik username (base, base-2, …).
--
--  Password login TIDAK butuh fungsi baru — Worker memanggil
--  public.verify_user_login yang sudah ada (bcrypt dicek di dalam DB).
--
--  KUNCI UNTUK WORKER: service_role, bukan anon.
--    Supabase Dashboard → Project Settings → API keys → service_role.
--    Di Worker disimpan sebagai secret:
--      npx wrangler secret put SUPABASE_SERVICE_KEY
--    Anon key sengaja TIDAK diberi akses (supabase-schema.sql §12 mencabut
--    hak anon atas fungsi login/tabel — anti brute-force). Anon key memang
--    kunci publik untuk frontend; Worker ini adalah server, jadi wajib
--    service_role.
-- ============================================================================

-- 1) RPC create-or-update akun OAuth (satu transaksi, dipanggil Worker) ------
drop function if exists public.upsert_oauth_user(text, text);
create or replace function public.upsert_oauth_user(p_email text, p_name text)
returns table (id uuid, username text, email text, plan text, runs_used int)
language plpgsql
security definer            -- berjalan sebagai pemilik fungsi (postgres)
set search_path = public
as $$
declare
  mail    text := lower(coalesce(trim(p_email), ''));
  base    text;
  uname   text;
  v_user  public.app_users%ROWTYPE;
begin
  if mail is null or mail !~* '^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$' then
    raise exception 'upsert_oauth_user: email tidak valid';
  end if;

  -- username dasar dari local-part email (paritas dengan edisi Node.js)
  base := regexp_replace(split_part(mail, '@', 1), '[^A-Za-z0-9._-]', '', 'g');
  base := left(coalesce(nullif(base, ''), 'user'), 24);

  select * into v_user from public.app_users u where lower(u.email) = mail limit 1;
  if found then
    -- akun sudah ada → perbarui nama tampilan + waktu login terakhir
    update public.app_users as au
       set display_name  = coalesce(p_name, au.display_name),
           last_login_at = now()
     where au.id = v_user.id
    returning * into v_user;
  else
    -- akun baru → username unik: base, base-2, base-3, …
    uname := base;
    for i in 2 .. 200 loop
      exit when not exists (select 1 from public.app_users au where au.username = uname);
      uname := left(base || '-' || i::text, 32);
    end loop;
    insert into public.app_users (username, email, display_name, plan)
    values (uname, mail, p_name, 'trial')     -- OAuth baru = trial, dipromosikan di bawah
    returning * into v_user;
  end if;

  -- promo VIP bila email terdaftar di public.vip_emails (idempoten)
  perform public.apply_vip_by_email(v_user.id, mail);

  select * into v_user from public.app_users au where au.id = v_user.id;
  return query select v_user.id, v_user.username, v_user.email, v_user.plan, v_user.runs_used;
end $$;

-- 2) Hak akses: hanya service_role (kunci server Worker) ---------------------
revoke execute on function public.upsert_oauth_user(text, text) from public;
do $$
declare r text;
begin
  for r in select rolname from pg_roles where rolname in ('anon', 'authenticated') loop
    execute format('revoke execute on function public.upsert_oauth_user(text, text) from %I', r);
  end loop;
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    grant execute on function public.upsert_oauth_user(text, text) to service_role;
  end if;
end $$;

-- ============================================================================
--  Sanity check (SQL Editor):
--    select * from public.upsert_oauth_user('orcap180@gmail.com', 'Orcap');
--      → 1 baris, plan 'vip' (email ada di vip_emails)
--    select * from public.verify_user_login('admin', 'asaveguard');
--      → 1 baris, plan 'vip'  (login password dari Worker)
--    select * from public.verify_user_login('admin', 'salah');
--      → 0 baris
--
--  Menambah akun password baru:
--    insert into public.app_users (username, password_hash, role, plan)
--    values ('qa2', crypt('PasswordKuat#2026', gen_salt('bf', 10)), 'tester', 'trial');
-- ============================================================================
