-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: PIN / TANDAI PESANAN BERMASALAH (PENGEMBALIAN)
-- ============================================================================

ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS issue_tag TEXT;

CREATE INDEX IF NOT EXISTS idx_shipments_is_pinned ON public.shipments(is_pinned DESC, shipped_at DESC);

COMMENT ON COLUMN public.shipments.is_pinned IS
  'TRUE jika pesanan di-pin/ditandai bermasalah (mis. kendala pengembalian/retur)';
COMMENT ON COLUMN public.shipments.issue_tag IS
  'Label/alasan tanda masalah (mis. Pengembalian Bermasalah, Klaim Ekspedisi, dll.)';
