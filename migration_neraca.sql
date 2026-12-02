-- ============================================================================
-- SAPAPA Ops Hub - Migrasi Laporan Keuangan (Laba Rugi & Neraca)
-- Jalankan file ini di Supabase SQL Editor jika database sudah dibuat sebelumnya
-- ============================================================================

-- 1. Tabel Balance Sheet Items (Posisi Aset, Kewajiban & Ekuitas Manual)
CREATE TABLE IF NOT EXISTS balance_sheet_items (
  id BIGSERIAL PRIMARY KEY,
  entry_date DATE NOT NULL DEFAULT CURRENT_DATE,
  group_type TEXT NOT NULL CHECK (
    group_type IN (
      'aset_kas',
      'aset_piutang_marketplace',
      'aset_tetap',
      'kewajiban_utang',
      'ekuitas_modal',
      'ekuitas_prive'
    )
  ),
  account_name TEXT NOT NULL,
  amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_balance_sheet_group ON balance_sheet_items(group_type);

-- 2. View: Valuasi Persediaan Stok Gudang Otomatis (v_inventory_valuation)
CREATE OR REPLACE VIEW v_inventory_valuation AS
SELECT
  COALESCE(SUM(pv.stock_qty * (pv.hpp + COALESCE(pv.packing_cost, 0))), 0)::NUMERIC(14, 2) AS total_inventory_value,
  COALESCE(SUM(pv.stock_qty), 0)::INTEGER AS total_stock_pcs,
  COUNT(pv.id)::INTEGER AS total_skus
FROM product_variants pv
JOIN products p ON p.id = pv.product_id
WHERE p.is_active = TRUE;

-- 3. View: Laporan Laba Rugi Bulanan Otomatis (v_monthly_income_statement)
CREATE OR REPLACE VIEW v_monthly_income_statement AS
WITH m_orders AS (
  SELECT
    TO_CHAR(order_date, 'YYYY-MM') AS report_month,
    COALESCE(SUM(gross_amount) FILTER (WHERE channel = 'shopee'), 0)::NUMERIC(14, 2) AS omzet_shopee,
    COALESCE(SUM(gross_amount) FILTER (WHERE channel = 'tiktok'), 0)::NUMERIC(14, 2) AS omzet_tiktok,
    COALESCE(SUM(gross_amount) FILTER (WHERE channel = 'lazada'), 0)::NUMERIC(14, 2) AS omzet_lazada,
    COALESCE(SUM(gross_amount) FILTER (WHERE channel = 'reseller'), 0)::NUMERIC(14, 2) AS omzet_reseller,
    COALESCE(SUM(gross_amount), 0)::NUMERIC(14, 2) AS pendapatan_kotor,
    COALESCE(SUM(admin_fee), 0)::NUMERIC(14, 2) AS biaya_marketplace,
    COALESCE(SUM(total_hpp), 0)::NUMERIC(14, 2) AS total_hpp
  FROM orders
  WHERE status <> 'cancelled'
  GROUP BY TO_CHAR(order_date, 'YYYY-MM')
),
m_returns AS (
  SELECT
    TO_CHAR(created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM') AS report_month,
    COALESCE(SUM(refund_amount), 0)::NUMERIC(14, 2) AS potongan_retur
  FROM returns
  WHERE status IN ('valid_restock', 'valid_damaged')
  GROUP BY TO_CHAR(created_at AT TIME ZONE 'Asia/Jakarta', 'YYYY-MM')
),
m_ads AS (
  SELECT
    TO_CHAR(ad_date, 'YYYY-MM') AS report_month,
    COALESCE(SUM(spend_amount), 0)::NUMERIC(14, 2) AS biaya_ads
  FROM ad_spends
  GROUP BY TO_CHAR(ad_date, 'YYYY-MM')
),
m_hosts AS (
  SELECT
    TO_CHAR(session_date, 'YYYY-MM') AS report_month,
    COALESCE(SUM(base_fee + commission_amount), 0)::NUMERIC(14, 2) AS komisi_host
  FROM hosts_affiliates
  GROUP BY TO_CHAR(session_date, 'YYYY-MM')
),
m_cashflow AS (
  SELECT
    TO_CHAR(flow_date, 'YYYY-MM') AS report_month,
    COALESCE(SUM(amount), 0)::NUMERIC(14, 2) AS biaya_operasional
  FROM cashflow
  WHERE flow_type = 'out'
  GROUP BY TO_CHAR(flow_date, 'YYYY-MM')
),
all_months AS (
  SELECT report_month FROM m_orders
  UNION SELECT report_month FROM m_returns
  UNION SELECT report_month FROM m_ads
  UNION SELECT report_month FROM m_hosts
  UNION SELECT report_month FROM m_cashflow
),
calc AS (
  SELECT
    m.report_month,
    COALESCE(o.omzet_shopee, 0) AS omzet_shopee,
    COALESCE(o.omzet_tiktok, 0) AS omzet_tiktok,
    COALESCE(o.omzet_lazada, 0) AS omzet_lazada,
    COALESCE(o.omzet_reseller, 0) AS omzet_reseller,
    COALESCE(o.pendapatan_kotor, 0) AS pendapatan_kotor,
    COALESCE(r.potongan_retur, 0) AS potongan_retur,
    COALESCE(o.biaya_marketplace, 0) AS biaya_marketplace,
    (COALESCE(o.pendapatan_kotor, 0) - COALESCE(r.potongan_retur, 0) - COALESCE(o.biaya_marketplace, 0))::NUMERIC(14, 2) AS pendapatan_bersih,
    COALESCE(o.total_hpp, 0) AS total_hpp,
    COALESCE(a.biaya_ads, 0) AS biaya_ads,
    COALESCE(h.komisi_host, 0) AS komisi_host,
    COALESCE(c.biaya_operasional, 0) AS biaya_operasional
  FROM all_months m
  LEFT JOIN m_orders o ON o.report_month = m.report_month
  LEFT JOIN m_returns r ON r.report_month = m.report_month
  LEFT JOIN m_ads a ON a.report_month = m.report_month
  LEFT JOIN m_hosts h ON h.report_month = m.report_month
  LEFT JOIN m_cashflow c ON c.report_month = m.report_month
)
SELECT
  report_month,
  omzet_shopee,
  omzet_tiktok,
  omzet_lazada,
  omzet_reseller,
  pendapatan_kotor,
  potongan_retur,
  biaya_marketplace,
  pendapatan_bersih,
  total_hpp,
  (pendapatan_bersih - total_hpp)::NUMERIC(14, 2) AS laba_kotor,
  biaya_ads,
  komisi_host,
  biaya_operasional,
  (pendapatan_bersih - total_hpp - biaya_ads - komisi_host - biaya_operasional)::NUMERIC(14, 2) AS laba_bersih,
  CASE
    WHEN pendapatan_kotor > 0
      THEN ROUND(((pendapatan_bersih - total_hpp - biaya_ads - komisi_host - biaya_operasional) / pendapatan_kotor * 100)::NUMERIC, 2)
    ELSE 0
  END AS margin_bersih_pct
FROM calc
ORDER BY report_month DESC;
