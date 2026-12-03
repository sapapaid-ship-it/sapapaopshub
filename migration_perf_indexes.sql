-- ============================================================================
-- MIGRATION: Performance Indexes (Mempercepat Query Dashboard, Resi & Penjualan)
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_orders_date_store_channel
  ON public.orders(order_date DESC, store_name, channel)
  WHERE status <> 'cancelled';

CREATE INDEX IF NOT EXISTS idx_shipments_pinned_shipped_at
  ON public.shipments(is_pinned DESC, shipped_at DESC);

CREATE INDEX IF NOT EXISTS idx_shipments_store_shipped_at
  ON public.shipments(store_name, shipped_at DESC);

CREATE INDEX IF NOT EXISTS idx_returns_created_at_desc
  ON public.returns(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_returns_arrival_created
  ON public.returns(arrival_status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_order_items_order_variant
  ON public.order_items(order_id, variant_id);

CREATE INDEX IF NOT EXISTS idx_ad_spends_date_store
  ON public.ad_spends(ad_date DESC, store_name);

ANALYZE public.orders;
ANALYZE public.order_items;
ANALYZE public.shipments;
ANALYZE public.returns;
ANALYZE public.product_variants;
