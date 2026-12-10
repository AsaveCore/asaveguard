-- ================================================================================
--  AsaveGuard — migration v6: consume_device_run (quota debit per real scan)
--  Jalankan di Supabase SQL Editor SETELAH v4 (device-quota) dan v5 (payments).
--
--  Alur (dipanggil Worker /api/start SETELAH semua guard lolos):
--    1. akun di-resolve dari p_username (app_users)
--    2. baris user_quotas milik akun tersebut (device aktif) dicari
--    3. bila quota > 0  → quota -= 1, kembalikan sisa quota baru
--       bila quota = 0  → kembalikan 0 (run berikutnya akan ditolak 402)
--       tanpa baris     → kembalikan NULL (mode KV fallback di Worker)
--
--  CATATAN: selama migrasi ini belum dijalankan, Worker otomatis memakai
--  fallback counter KV (trial:user:<username>) — kuota tetap terdebit,
--  hanya tidak tersinkron dengan tabel user_quotas.
-- ================================================================================

-- 1) RPC utama: debit satu run gratis -----------------------------------------
drop function if exists public.consume_device_run(text, text);
create or replace function public.consume_device_run(
  p_username  text,
  p_device_id text default null          -- dipakai hanya untuk audit/log
)
returns integer                          -- sisa quota baru (null = tanpa baris)
language plpgsql
security definer
set search_path = public
as $$
declare
  v_user_id uuid;
  v_new     integer;
begin
  select au.id into v_user_id
  from public.app_users au
  where au.username = p_username
  limit 1;

  if v_user_id is null then
    return null;                         -- akun tidak ditemukan → KV fallback
  end if;

  -- baris kuota akun (klaim device-quota v4 membuat tepat satu baris/akun)
  update public.user_quotas uq
     set quota = greatest(uq.quota - 1, 0)
   where uq.user_id = v_user_id
     and uq.quota > 0
   returning uq.quota into v_new;

  if v_new is not null then
    return v_new;                        -- debit berhasil → sisa baru
  end if;

  -- tidak ada baris ATAU quota sudah 0
  if exists (select 1 from public.user_quotas uq where uq.user_id = v_user_id) then
    return 0;                            -- kuota habis
  end if;
  return null;                           -- belum pernah klaim → KV fallback
end;
$$;

-- 2) Keamanan: RPC hanya untuk service_role (paritas dengan v4 §6) ------------
do $$
declare
  r  text;
  fn text;
begin
  foreach fn in array array['consume_device_run(text,text)'] loop
    execute format('revoke execute on function public.%s from public', fn);
    for r in select rolname from pg_roles where rolname in ('anon', 'authenticated') loop
      execute format('revoke execute on function public.%s from %I', fn, r);
    end loop;
    if exists (select 1 from pg_roles where rolname = 'service_role') then
      execute format('grant execute on function public.%s to service_role', fn);
    end if;
  end loop;
end $$;
