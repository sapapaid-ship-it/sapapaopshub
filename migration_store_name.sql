-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: MULTI-TOKO (NAMA TOKO / STORE_NAME)
-- ============================================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS store_name TEXT NOT NULL DEFAULT 'SAPAPA';

ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS store_name TEXT NOT NULL DEFAULT 'SAPAPA';

ALTER TABLE public.ad_spends
  ADD COLUMN IF NOT EXISTS store_name TEXT NOT NULL DEFAULT 'SAPAPA';

CREATE INDEX IF NOT EXISTS idx_orders_store_name ON public.orders(store_name);
CREATE INDEX IF NOT EXISTS idx_shipments_store_name ON public.shipments(store_name);
CREATE INDEX IF NOT EXISTS idx_ad_spends_store_name ON public.ad_spends(store_name);
