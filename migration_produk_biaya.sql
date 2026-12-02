-- ============================================================================
-- SAPAPA Ops Hub - Migrasi Master Produk, Margin, Biaya Ads & Marketplace Fee
-- Jalankan file ini di Supabase SQL Editor jika database sudah dibuat sebelumnya
-- ============================================================================

-- 1. Tambah kolom biaya packing & harga jual per channel di product_variants
ALTER TABLE product_variants
  ADD COLUMN IF NOT EXISTS packing_cost NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS harga_jual_shopee NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS harga_jual_tiktok NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS harga_jual_lazada NUMERIC(14, 2) NOT NULL DEFAULT 0;

-- 2. Tabel Pengaturan Biaya Marketplace (marketplace_fee_settings)
CREATE TABLE IF NOT EXISTS marketplace_fee_settings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  channel TEXT NOT NULL UNIQUE CHECK (channel IN ('shopee', 'tiktok', 'lazada', 'reseller')),
  admin_fee_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  extra_program_fee_pct NUMERIC(5, 2) NOT NULL DEFAULT 0,
  fixed_fee_per_order NUMERIC(12, 2) NOT NULL DEFAULT 0,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

INSERT INTO marketplace_fee_settings (channel, admin_fee_pct, extra_program_fee_pct, fixed_fee_per_order)
VALUES
  ('shopee', 6.50, 4.00, 1250),
  ('tiktok', 5.50, 3.50, 1000),
  ('lazada', 6.00, 3.00, 1000),
  ('reseller', 0.00, 0.00, 0)
ON CONFLICT (channel) DO NOTHING;

-- 3. Tabel Biaya Ads / Iklan (ad_spends)
CREATE TABLE IF NOT EXISTS ad_spends (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ad_date DATE NOT NULL DEFAULT CURRENT_DATE,
  platform TEXT NOT NULL CHECK (platform IN ('shopee_ads', 'tiktok_ads', 'meta_ads', 'lainnya')),
  product_id UUID REFERENCES products(id) ON DELETE SET NULL,
  campaign_name TEXT,
  spend_amount NUMERIC(12, 2) NOT NULL DEFAULT 0 CHECK (spend_amount >= 0),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_ad_spends_ad_date ON ad_spends(ad_date DESC);
CREATE INDEX IF NOT EXISTS idx_ad_spends_platform ON ad_spends(platform);

-- 4. View Ringkasan Profit Bersih Real & ROAS Harian (v_daily_profit_summary)
CREATE OR REPLACE VIEW v_daily_profit_summary AS
WITH daily_orders AS (
  SELECT
    order_date AS report_date,
    COALESCE(SUM(gross_amount), 0)::NUMERIC(14, 2) AS omzet_kotor,
    COALESCE(SUM(admin_fee), 0)::NUMERIC(14, 2) AS biaya_marketplace,
    COALESCE(SUM(total_hpp), 0)::NUMERIC(14, 2) AS total_hpp
  FROM orders
  WHERE status <> 'cancelled'
  GROUP BY order_date
),
daily_ads AS (
  SELECT
    ad_date AS report_date,
    COALESCE(SUM(spend_amount), 0)::NUMERIC(14, 2) AS total_ads
  FROM ad_spends
  GROUP BY ad_date
),
daily_hosts AS (
  SELECT
    session_date AS report_date,
    COALESCE(SUM(base_fee + commission_amount), 0)::NUMERIC(14, 2) AS biaya_host
  FROM hosts_affiliates
  GROUP BY session_date
),
all_dates AS (
  SELECT report_date FROM daily_orders
  UNION
  SELECT report_date FROM daily_ads
  UNION
  SELECT report_date FROM daily_hosts
)
SELECT
  d.report_date,
  COALESCE(o.omzet_kotor, 0)::NUMERIC(14, 2) AS omzet_kotor,
  COALESCE(o.biaya_marketplace, 0)::NUMERIC(14, 2) AS biaya_marketplace,
  COALESCE(o.total_hpp, 0)::NUMERIC(14, 2) AS total_hpp,
  COALESCE(a.total_ads, 0)::NUMERIC(14, 2) AS total_ads,
  COALESCE(h.biaya_host, 0)::NUMERIC(14, 2) AS biaya_host,
  (
    COALESCE(o.omzet_kotor, 0)
    - COALESCE(o.biaya_marketplace, 0)
    - COALESCE(o.total_hpp, 0)
    - COALESCE(a.total_ads, 0)
    - COALESCE(h.biaya_host, 0)
  )::NUMERIC(14, 2) AS profit_bersih_real,
  CASE
    WHEN COALESCE(a.total_ads, 0) > 0
      THEN ROUND((COALESCE(o.omzet_kotor, 0) / a.total_ads)::NUMERIC, 2)
    ELSE 0
  END AS roas
FROM all_dates d
LEFT JOIN daily_orders o ON o.report_date = d.report_date
LEFT JOIN daily_ads a ON a.report_date = d.report_date
LEFT JOIN daily_hosts h ON h.report_date = d.report_date
ORDER BY d.report_date DESC;
