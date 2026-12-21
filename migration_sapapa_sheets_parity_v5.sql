-- ============================================================================
-- MIGRATION: SAPAPA Google Sheets Full Parity v5
-- 1. Tabel `daily_package_recaps` untuk riwayat kalender "Data Total Paket"
-- 2. Kolom opsional link konten Host (`Data Host`)
-- 3. Kolom opsional Bukti Transfer & Nama Karyawan Kasbon (`Laporan Keuangan`)
-- Idempotent & aman dijalankan berulang di Supabase SQL Editor.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.daily_package_recaps (
  recap_date DATE PRIMARY KEY,
  courier_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_paket INTEGER NOT NULL DEFAULT 0 CHECK (total_paket >= 0),
  source TEXT NOT NULL DEFAULT 'sheet_total_paket',
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_daily_package_recaps_date
  ON public.daily_package_recaps (recap_date DESC);

ALTER TABLE public.hosts_affiliates
  ADD COLUMN IF NOT EXISTS tiktok_free_url TEXT,
  ADD COLUMN IF NOT EXISTS tiktok_story_url TEXT,
  ADD COLUMN IF NOT EXISTS shopee_free_url TEXT,
  ADD COLUMN IF NOT EXISTS shopee_story_url TEXT,
  ADD COLUMN IF NOT EXISTS drive_url TEXT;

ALTER TABLE public.cashflow
  ADD COLUMN IF NOT EXISTS proof_url TEXT,
  ADD COLUMN IF NOT EXISTS employee_name TEXT;

CREATE INDEX IF NOT EXISTS idx_cashflow_employee_name
  ON public.cashflow (employee_name)
  WHERE employee_name IS NOT NULL;

NOTIFY pgrst, 'reload schema';
