-- ============================================================================
-- SAPAPA Ops Hub - Migrasi Pelacakan Status Jasa Kirim (Live Tracking)
-- Jalankan file ini di Supabase SQL Editor jika database sudah dibuat sebelumnya
-- ============================================================================

ALTER TABLE shipments
  ADD COLUMN IF NOT EXISTS courier_last_status TEXT,
  ADD COLUMN IF NOT EXISTS courier_last_location TEXT,
  ADD COLUMN IF NOT EXISTS courier_last_checked_at TIMESTAMPTZ;

ALTER TABLE returns
  ADD COLUMN IF NOT EXISTS courier_last_status TEXT,
  ADD COLUMN IF NOT EXISTS courier_last_location TEXT,
  ADD COLUMN IF NOT EXISTS courier_last_checked_at TIMESTAMPTZ;
