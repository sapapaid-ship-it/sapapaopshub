-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: REKONSILIASI PENGHASILAN & ADS MINGGUAN
-- Sinkronisasi ID Pesanan (Terkirim vs Dibayarkan, Selesai/Batal, Pesanan Minus)
-- serta Push Data Pembayaran Ads Mingguan (Shopee & TikTok)
-- ============================================================================

-- 1. Tabel Batch Upload Penghasilan Mingguan
CREATE TABLE IF NOT EXISTS public.settlement_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_key TEXT NOT NULL UNIQUE, -- e.g. 'shopee|sapapa.id|2026-11-22|2026-11-28'
  channel TEXT NOT NULL CHECK (channel IN ('shopee', 'tiktok', 'lazada', 'reseller')),
  store_name TEXT NOT NULL DEFAULT 'SAPAPA',
  period_start DATE NOT NULL,
  period_end DATE NOT NULL,
  file_name TEXT NOT NULL,
  total_rows INTEGER NOT NULL DEFAULT 0,
  orders_settled_count INTEGER NOT NULL DEFAULT 0,
  orders_cancelled_count INTEGER NOT NULL DEFAULT 0,
  orders_negative_alert_count INTEGER NOT NULL DEFAULT 0,
  orders_negative_refund_count INTEGER NOT NULL DEFAULT 0,
  adjustments_count INTEGER NOT NULL DEFAULT 0,
  total_settled_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_revenue_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_fee_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_adjustment_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_ads_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ads_breakdown JSONB DEFAULT '{}'::jsonb,
  uploaded_by TEXT DEFAULT 'owner',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_settlement_batches_channel_period
  ON public.settlement_batches(channel, period_start DESC);
CREATE INDEX IF NOT EXISTS idx_settlement_batches_store_name
  ON public.settlement_batches(store_name);

-- 2. Tabel Detail Baris Penghasilan / Rekonsiliasi per Transaksi
CREATE TABLE IF NOT EXISTS public.settlement_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_id UUID NOT NULL REFERENCES public.settlement_batches(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('shopee', 'tiktok', 'lazada', 'reseller')),
  store_name TEXT NOT NULL DEFAULT 'SAPAPA',
  order_no TEXT,
  transaction_date DATE,
  transaction_type TEXT NOT NULL,
  category TEXT NOT NULL CHECK (
    category IN (
      'settled_paid',
      'cancelled_zero',
      'negative_alert',
      'negative_refund',
      'adjustment',
      'ads_payment',
      'withdrawal'
    )
  ),
  settlement_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  revenue_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  refund_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  fee_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ads_fee_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  description TEXT,
  reason_detail TEXT,
  needs_action BOOLEAN NOT NULL DEFAULT FALSE,
  action_status TEXT NOT NULL DEFAULT 'open' CHECK (
    action_status IN ('none', 'open', 'investigating', 'disputed', 'resolved')
  ),
  action_note TEXT,
  is_matched_order BOOLEAN NOT NULL DEFAULT FALSE,
  is_matched_shipment BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_settlement_items_batch_id ON public.settlement_items(batch_id);
CREATE INDEX IF NOT EXISTS idx_settlement_items_order_no ON public.settlement_items(order_no);
CREATE INDEX IF NOT EXISTS idx_settlement_items_category ON public.settlement_items(category);
CREATE INDEX IF NOT EXISTS idx_settlement_items_needs_action ON public.settlement_items(needs_action, action_status);
CREATE INDEX IF NOT EXISTS idx_settlement_items_store_name ON public.settlement_items(store_name);

-- 3. Kolom Sinkronisasi Pembayaran di Tabel ORDERS
ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS settlement_status TEXT NOT NULL DEFAULT 'unpaid',
  ADD COLUMN IF NOT EXISTS settled_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS settled_at DATE,
  ADD COLUMN IF NOT EXISTS settlement_note TEXT,
  ADD COLUMN IF NOT EXISTS settlement_batch_id UUID REFERENCES public.settlement_batches(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_orders_settlement_status ON public.orders(settlement_status);

-- 4. Kolom Sinkronisasi Pembayaran di Tabel SHIPMENTS
ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS settlement_status TEXT NOT NULL DEFAULT 'unpaid',
  ADD COLUMN IF NOT EXISTS settled_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS settled_at DATE,
  ADD COLUMN IF NOT EXISTS settlement_note TEXT;

CREATE INDEX IF NOT EXISTS idx_shipments_settlement_status ON public.shipments(settlement_status);

-- 5. Kolom Idempotency di Tabel AD_SPENDS agar Push Ads Mingguan Anti-Duplikat
ALTER TABLE public.ad_spends
  ADD COLUMN IF NOT EXISTS settlement_batch_key TEXT;

CREATE INDEX IF NOT EXISTS idx_ad_spends_settlement_batch_key
  ON public.ad_spends(settlement_batch_key);
