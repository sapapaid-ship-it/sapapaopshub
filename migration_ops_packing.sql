-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: BIAYA OPERASIONAL + PACKING PER CHANNEL
-- Jalankan di Supabase SQL Editor (aman dijalankan berulang / idempotent)
-- ============================================================================

ALTER TABLE public.marketplace_fee_settings
  ADD COLUMN IF NOT EXISTS ops_packing_cost NUMERIC(12,2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.marketplace_fee_settings.ops_packing_cost IS
  'Biaya operasional + packing standar per order/pcs per channel (Rp)';
