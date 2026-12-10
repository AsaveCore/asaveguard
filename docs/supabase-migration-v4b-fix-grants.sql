-- ============================================================================
--  AsaveGuard — migration v4b: PERBAIKAN GRANTS + RPC YANG HILANG
--  Jalankan di Supabase Dashboard → SQL Editor. IDEMPOTEN — aman diulang.
--
--  Latar belakang (audit 2026-12-10):
--    Tabel registered_devices, user_quotas, scan_audit_logs ADA tetapi
--    service_role TIDAK punya hak (42501 permission denied), dan RPC
--    claim_device_quota / get_device_quota (v4) serta consume_device_run
--    (v6) TIDAK ADA di schema cache (PGRST202). Akibatnya:
--      • /api/claim-free-quota → 503 (sudah ditangani fallback KV di Worker)
--      • insertScanAudit       → gagal diam-diam (fail-open)
--      • debit kuota via RPC   → fallback KV counter
--    File ini mengembalikan jalur DATABASE sebagai sumber kebenaran.
--
--  Urutan yang disarankan (semua idempoten):
--    1. supabase-migration-v4-device-quota.sql   (RPC claim/get_device_quota)
--    2. supabase-migration-v6-consume-run.sql    (RPC consume_device_run)
--    3. supabase-migration-v6-scan-audit-logs.sql (tabel audit)
--    4. FILE INI (grants)  ← pastikan dijalankan TERAKHIR
-- ============================================================================

-- 1) Cabut hak dari anon/authenticated (keamanan — klien tidak boleh langsung)
do $$
declare r text;
begin
  for r in select rolname from pg_roles where rolname in ('anon', 'authenticated') loop
    execute format('revoke all on public.registered_devices from %I', r);
    execute format('revoke all on public.user_quotas        from %I', r);
    execute format('revoke all on public.scan_audit_logs    from %I', r);
  end loop;
end $$;

-- 2) service_role (kunci Worker) → akses penuh ketiga tabel tersebut
grant all on public.registered_devices to service_role;
grant all on public.user_quotas        to service_role;
grant all on public.scan_audit_logs    to service_role;

-- 3) RPC device-quota hanya boleh dipanggil service_role
do $$
declare r text; fn text;
begin
  if exists (select 1 from pg_roles where rolname = 'service_role') then
    foreach fn in array array[
      'claim_device_quota(uuid,text,text,text,text,text,integer)',
      'get_device_quota(text)'
    ] loop
      execute format('grant execute on function public.%s to service_role', fn);
    end loop;
  end if;
  for r in select rolname from pg_roles where rolname in ('anon', 'authenticated') loop
    execute format('revoke all on function public.claim_device_quota(uuid,text,text,text,text,text,integer) from %I', r);
    execute format('revoke all on function public.get_device_quota(text) from %I', r);
  end loop;
end $$;

-- ============================================================================
--  Sanity check (SQL Editor, setelah file ini dijalankan):
--    select count(*) from public.registered_devices;   -- harus 0 error 42501
--    select count(*) from public.user_quotas;          -- harus 0 error 42501
--    select count(*) from public.scan_audit_logs;      -- harus 0 error 42501
--    select * from public.get_device_quota('admin');   -- harus [] / baris kuota
--  Setelah ini, /api/claim-free-quota memakai jalur DB (bukan fallback KV)
--  secara otomatis — tidak perlu deploy ulang Worker.
-- ============================================================================
