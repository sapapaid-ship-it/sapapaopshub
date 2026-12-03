-- ============================================================================
-- MIGRATION: Returns & Failed Delivery v2 (Weekly Marketplace + Daily Office Scan)
-- ============================================================================
-- Menambahkan kolom terstruktur untuk memisahkan data mingguan marketplace
-- (Shopee Failed, Shopee Pengembalian, TikTok Failed, TikTok Pengembalian)
-- dari validasi scan fisik harian di kantor (office_scanned).
-- ============================================================================

ALTER TABLE public.returns
  ADD COLUMN IF NOT EXISTS return_kind TEXT NOT NULL DEFAULT 'customer_return',
  ADD COLUMN IF NOT EXISTS marketplace_return_no TEXT,
  ADD COLUMN IF NOT EXISTS marketplace_status TEXT,
  ADD COLUMN IF NOT EXISTS marketplace_sub_status TEXT,
  ADD COLUMN IF NOT EXISTS item_summary TEXT,
  ADD COLUMN IF NOT EXISTS buyer_username TEXT,
  ADD COLUMN IF NOT EXISTS compensation_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS office_scanned BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS office_scanned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_format TEXT;

-- Backfill: data lama yang sudah berstatus 'sudah_datang' dianggap sudah discan kantor
UPDATE public.returns
SET
  office_scanned = TRUE,
  office_scanned_at = COALESCE(arrived_at, created_at)
WHERE arrival_status = 'sudah_datang'
  AND office_scanned = FALSE;

CREATE INDEX IF NOT EXISTS idx_returns_return_kind ON public.returns(return_kind);
CREATE INDEX IF NOT EXISTS idx_returns_marketplace_return_no ON public.returns(marketplace_return_no);
CREATE INDEX IF NOT EXISTS idx_returns_office_scanned ON public.returns(office_scanned);

NOTIFY pgrst, 'reload schema';
