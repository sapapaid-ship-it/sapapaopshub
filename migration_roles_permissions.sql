-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: DYNAMIC ROLES & PERMISSIONS (KELOLA TIM & ROLE)
-- ============================================================================

-- 1. Tabel Master Role & Hak Akses Menu/Fitur
CREATE TABLE IF NOT EXISTS public.app_roles (
  slug TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT,
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Seed Role Default + Preset Admin Keuangan
INSERT INTO public.app_roles (slug, label, description, permissions, is_system)
VALUES
  (
    'owner',
    'Owner',
    'Akses penuh ke seluruh fitur, laporan keuangan, dan manajemen tim.',
    '["dashboard","resi","upload","produk","stok","konveksi","operasional","absensi","rekonsiliasi","biaya","keuangan","users"]'::jsonb,
    TRUE
  ),
  (
    'admin_gudang',
    'Admin Gudang',
    'Operasional gudang, scan resi, upload label/pesanan, stok, pembelian konveksi & absensi.',
    '["dashboard","resi","upload","stok","konveksi","absensi","rekonsiliasi"]'::jsonb,
    TRUE
  ),
  (
    'admin_cs',
    'Admin CS',
    'Customer service, cek resi/pesanan, stok & order reseller, absensi.',
    '["dashboard","resi","stok","operasional","absensi"]'::jsonb,
    TRUE
  ),
  (
    'admin_keuangan',
    'Admin Keuangan',
    'Rekonsiliasi penghasilan mingguan, pembelian konveksi, biaya ads & laporan keuangan.',
    '["dashboard","rekonsiliasi","konveksi","biaya","keuangan","absensi"]'::jsonb,
    FALSE
  )
ON CONFLICT (slug) DO NOTHING;

-- 3. Lepas constraint CHECK lama di app_users.role agar mendukung role kustom baru
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.app_users'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.app_users DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

NOTIFY pgrst, 'reload schema';
