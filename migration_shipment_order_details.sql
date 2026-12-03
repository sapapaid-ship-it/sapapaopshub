-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: RINCIAN NAMA BARANG & CATATAN PESANAN PER RESI
-- Jalankan di Supabase SQL Editor (aman dijalankan berulang / idempotent)
-- ============================================================================

ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS item_summary TEXT,
  ADD COLUMN IF NOT EXISTS order_note TEXT;

COMMENT ON COLUMN public.shipments.item_summary IS
  'Ringkasan nama barang / SKU & qty yang dikirim pada resi ini';
COMMENT ON COLUMN public.shipments.order_note IS
  'Catatan pesanan / catatan pembeli / instruksi packing untuk resi ini';
