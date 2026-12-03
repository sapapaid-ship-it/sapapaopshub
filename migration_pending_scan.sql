-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: STATUS PENDING_SCAN (BELUM DI-SCAN KIRIM)
-- ============================================================================

ALTER TABLE public.shipments
  DROP CONSTRAINT IF EXISTS shipments_delivery_status_check;

ALTER TABLE public.shipments
  ADD CONSTRAINT shipments_delivery_status_check
  CHECK (delivery_status IN ('pending_scan', 'shipped', 'delivered', 'returned', 'cancelled'));
