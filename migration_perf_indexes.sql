-- ============================================================================
-- MIGRATION: Performance Indexes (Mempercepat Query Dashboard, Resi & Penjualan)
-- ============================================================================

CREATE INDEX IF NOT EXISTS idx_orders_date_store_channel
  ON public.orders(order_date DESC, store_name, channel)
  WHERE status <> 'cancelled';

CREATE INDEX IF NOT EXISTS idx_orders_order_date_id
  ON public.orders(order_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_orders_channel_date_id
  ON public.orders(channel, order_date DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_shipments_shipped_at_id
  ON public.shipments(shipped_at DESC, id DESC);

CREATE INDEX IF NOT EXISTS idx_shipments_pending_scan
  ON public.shipments(channel, delivery_status, id DESC)
  WHERE delivery_status = 'pending_scan';

CREATE INDEX IF NOT EXISTS idx_shipments_order_no
  ON public.shipments(order_no)
  WHERE order_no IS NOT NULL;

CREATE INDEX IF NOT EXISTS idx_shipments_channel_order_no
  ON public.shipments(channel, order_no)
  WHERE order_no IS NOT NULL;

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

CREATE INDEX IF NOT EXISTS idx_customer_profiles_blacklist
  ON public.customer_profiles(customer_key)
  WHERE is_cod_blacklist = true;

CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at_desc
  ON public.activity_logs(created_at DESC);

CREATE INDEX IF NOT EXISTS idx_sync_logs_created_at_desc
  ON public.marketplace_sync_logs(created_at DESC);

ANALYZE public.orders;
ANALYZE public.order_items;
ANALYZE public.shipments;
ANALYZE public.returns;
ANALYZE public.product_variants;
ANALYZE public.customer_profiles;
ANALYZE public.activity_logs;
ANALYZE public.marketplace_sync_logs;
