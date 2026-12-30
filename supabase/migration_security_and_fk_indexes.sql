-- ============================================================================
-- SAPAOPSHUB — Security Hardening & Performance Foreign-Key Indexes
-- Aman dijalankan berulang (idempoten). Jalankan di Supabase SQL Editor.
-- ============================================================================

-- 1. Aktifkan RLS di seluruh tabel public (backend eksklusif memakai service_role_key)
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT tablename FROM pg_tables WHERE schemaname = 'public'
  LOOP
    EXECUTE format('ALTER TABLE public.%I ENABLE ROW LEVEL SECURITY;', r.tablename);
  END LOOP;
END $$;

-- 2. Ubah 6 View agar memakai security_invoker = true & cabut akses anon/authenticated langsung
ALTER VIEW IF EXISTS public.v_daily_wa_report SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_low_stock_alerts SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_resi_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_daily_profit_summary SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_inventory_valuation SET (security_invoker = true);
ALTER VIEW IF EXISTS public.v_monthly_income_statement SET (security_invoker = true);

DO $$
DECLARE
  v TEXT;
BEGIN
  FOREACH v IN ARRAY ARRAY[
    'v_daily_wa_report',
    'v_low_stock_alerts',
    'v_resi_summary',
    'v_daily_profit_summary',
    'v_inventory_valuation',
    'v_monthly_income_statement'
  ] LOOP
    IF EXISTS (
      SELECT 1 FROM pg_views WHERE schemaname = 'public' AND viewname = v
    ) THEN
      EXECUTE format('REVOKE ALL ON public.%I FROM anon, authenticated;', v);
    END IF;
  END LOOP;
END $$;

-- 3. Kunci search_path trigger function agar kebal terhadap search_path hijacking
DO $$
BEGIN
  IF EXISTS (
    SELECT 1 FROM pg_proc p
    JOIN pg_namespace n ON n.oid = p.pronamespace
    WHERE n.nspname = 'public' AND p.proname = 'fn_update_variant_stock'
  ) THEN
    ALTER FUNCTION public.fn_update_variant_stock() SET search_path = public, pg_temp;
  END IF;
END $$;

-- 4. Covering Index untuk 12 Foreign Key agar JOIN, audit stok, retur & settlement makin cepat
CREATE INDEX IF NOT EXISTS idx_ad_spends_product_id ON public.ad_spends (product_id);
CREATE INDEX IF NOT EXISTS idx_konveksi_payments_purchase_id ON public.konveksi_payments (purchase_id);
CREATE INDEX IF NOT EXISTS idx_konveksi_purchase_items_purchase_id ON public.konveksi_purchase_items (purchase_id);
CREATE INDEX IF NOT EXISTS idx_konveksi_purchase_items_variant_id ON public.konveksi_purchase_items (variant_id);
CREATE INDEX IF NOT EXISTS idx_marketplace_sync_logs_store_id ON public.marketplace_sync_logs (store_id);
CREATE INDEX IF NOT EXISTS idx_order_items_variant_id ON public.order_items (variant_id);
CREATE INDEX IF NOT EXISTS idx_orders_settlement_batch_id ON public.orders (settlement_batch_id);
CREATE INDEX IF NOT EXISTS idx_returns_order_id ON public.returns (order_id);
CREATE INDEX IF NOT EXISTS idx_returns_variant_id ON public.returns (variant_id);
CREATE INDEX IF NOT EXISTS idx_settlement_items_batch_id ON public.settlement_items (batch_id);
CREATE INDEX IF NOT EXISTS idx_stock_opname_items_opname_id ON public.stock_opname_items (opname_id);
CREATE INDEX IF NOT EXISTS idx_stock_opname_items_variant_id ON public.stock_opname_items (variant_id);

NOTIFY pgrst, 'reload schema';
