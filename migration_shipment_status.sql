-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: STATUS PESANAN (SELESAI, DIBATALKAN, DIRETUR)
-- ============================================================================

ALTER TABLE public.shipments
  DROP CONSTRAINT IF EXISTS shipments_delivery_status_check;

ALTER TABLE public.shipments
  ADD CONSTRAINT shipments_delivery_status_check
  CHECK (delivery_status IN ('shipped', 'delivered', 'returned', 'cancelled'));
