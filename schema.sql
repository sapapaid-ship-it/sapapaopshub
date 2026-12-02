-- ============================================================================
-- SAPAPA Ops Hub - Supabase PostgreSQL Schema
-- Operasional Toko Fashion Online (Shopee, TikTok Shop, Lazada, Reseller)
-- ============================================================================

-- Enable UUID extension
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- ============================================================================
-- 1. PRODUCTS & VARIANTS
-- ============================================================================
CREATE TABLE IF NOT EXISTS products (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Fashion',
  description TEXT,
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS product_variants (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  product_id UUID NOT NULL REFERENCES products(id) ON DELETE CASCADE,
  sku TEXT NOT NULL UNIQUE,
  color TEXT NOT NULL DEFAULT '-',
  size TEXT NOT NULL DEFAULT 'All Size',
  hpp NUMERIC(14, 2) NOT NULL DEFAULT 0,
  packing_cost NUMERIC(14, 2) NOT NULL DEFAULT 0,
  harga_jual_shopee NUMERIC(14, 2) NOT NULL DEFAULT 0,
  harga_jual_tiktok NUMERIC(14, 2) NOT NULL DEFAULT 0,
  harga_jual_lazada NUMERIC(14, 2) NOT NULL DEFAULT 0,
  harga_fix NUMERIC(14, 2) NOT NULL DEFAULT 0,
  harga_reseller NUMERIC(14, 2) NOT NULL DEFAULT 0,
  stock_qty INTEGER NOT NULL DEFAULT 0,
  min_stock_alert INTEGER NOT NULL DEFAULT 5,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_product_variants_sku ON product_variants(sku);
CREATE INDEX IF NOT EXISTS idx_product_variants_product_id ON product_variants(product_id);

-- ============================================================================
-- 2. INVENTORY MOVEMENTS + AUTO STOCK TRIGGER
-- ============================================================================
CREATE TABLE IF NOT EXISTS inventory_movements (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  variant_id UUID NOT NULL REFERENCES product_variants(id) ON DELETE CASCADE,
  movement_type TEXT NOT NULL CHECK (movement_type IN ('in', 'out', 'return_restock', 'adjustment')),
  qty_change INTEGER NOT NULL, -- Positif untuk masuk/retur, Negatif untuk keluar
  reference_type TEXT,         -- 'order', 'manual', 'return', 'bot', 'excel_import'
  reference_id TEXT,
  notes TEXT,
  created_by TEXT DEFAULT 'system',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_inventory_movements_variant_id ON inventory_movements(variant_id);
CREATE INDEX IF NOT EXISTS idx_inventory_movements_created_at ON inventory_movements(created_at DESC);

CREATE OR REPLACE FUNCTION fn_update_variant_stock()
RETURNS TRIGGER AS $$
BEGIN
  UPDATE product_variants
  SET stock_qty = GREATEST(0, stock_qty + NEW.qty_change),
      updated_at = NOW()
  WHERE id = NEW.variant_id;
  RETURN NEW;
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS trg_update_variant_stock ON inventory_movements;
CREATE TRIGGER trg_update_variant_stock
AFTER INSERT ON inventory_movements
FOR EACH ROW
EXECUTE FUNCTION fn_update_variant_stock();

-- ============================================================================
-- 3. ORDERS & ORDER ITEMS (Anti-Duplikat berdasarkan order_no)
-- ============================================================================
CREATE TABLE IF NOT EXISTS orders (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_no TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL CHECK (channel IN ('shopee', 'tiktok', 'lazada', 'reseller')),
  order_date DATE NOT NULL DEFAULT CURRENT_DATE,
  customer_name TEXT,
  customer_phone TEXT,
  status TEXT NOT NULL DEFAULT 'completed',
  gross_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  admin_fee NUMERIC(14, 2) NOT NULL DEFAULT 0,
  net_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_hpp NUMERIC(14, 2) NOT NULL DEFAULT 0,
  estimated_profit NUMERIC(14, 2) GENERATED ALWAYS AS (net_amount - total_hpp) STORED,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_orders_order_no ON orders(order_no);
CREATE INDEX IF NOT EXISTS idx_orders_order_date ON orders(order_date DESC);
CREATE INDEX IF NOT EXISTS idx_orders_channel ON orders(channel);

CREATE TABLE IF NOT EXISTS order_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id UUID NOT NULL REFERENCES orders(id) ON DELETE CASCADE,
  variant_id UUID REFERENCES product_variants(id) ON DELETE SET NULL,
  sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1 CHECK (qty > 0),
  unit_price NUMERIC(14, 2) NOT NULL DEFAULT 0,
  unit_hpp NUMERIC(14, 2) NOT NULL DEFAULT 0,
  subtotal NUMERIC(14, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_order_items_order_id ON order_items(order_id);
CREATE INDEX IF NOT EXISTS idx_order_items_sku ON order_items(sku);

-- ============================================================================
-- 4. SHIPMENTS (Data Resi Terkirim)
-- ============================================================================
CREATE TABLE IF NOT EXISTS shipments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_no TEXT NOT NULL UNIQUE,
  order_no TEXT,
  channel TEXT NOT NULL DEFAULT 'shopee' CHECK (channel IN ('shopee', 'tiktok', 'lazada', 'reseller')),
  courier TEXT NOT NULL DEFAULT 'SPX',
  shipped_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  scanned_by TEXT DEFAULT 'admin',
  delivery_status TEXT NOT NULL DEFAULT 'shipped' CHECK (delivery_status IN ('shipped', 'delivered', 'returned')),
  courier_last_status TEXT,
  courier_last_location TEXT,
  courier_last_checked_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shipments_tracking_no ON shipments(tracking_no);
CREATE INDEX IF NOT EXISTS idx_shipments_order_no ON shipments(order_no);
CREATE INDEX IF NOT EXISTS idx_shipments_shipped_at ON shipments(shipped_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipments_courier ON shipments(courier);

-- ============================================================================
-- 5. RETURNS (Retur Paket & Tracking Kedatangan Fisik)
-- ============================================================================
CREATE TABLE IF NOT EXISTS returns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  return_no TEXT NOT NULL UNIQUE,
  order_id UUID REFERENCES orders(id) ON DELETE SET NULL,
  order_no TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('shopee', 'tiktok', 'lazada', 'reseller')),
  variant_id UUID REFERENCES product_variants(id) ON DELETE SET NULL,
  sku TEXT NOT NULL,
  qty INTEGER NOT NULL DEFAULT 1 CHECK (qty > 0),
  reason TEXT,
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'valid_restock', 'valid_damaged', 'rejected')),
  refund_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  validated_by TEXT,
  validated_at TIMESTAMPTZ,
  notes TEXT,
  original_tracking_no TEXT,
  return_tracking_no TEXT UNIQUE,
  courier TEXT DEFAULT 'SPX',
  arrival_status TEXT NOT NULL DEFAULT 'belum_datang' CHECK (arrival_status IN ('belum_datang', 'sudah_datang', 'tidak_datang_klaim')),
  arrived_at TIMESTAMPTZ,
  received_by TEXT,
  unboxing_note TEXT,
  courier_last_status TEXT,
  courier_last_location TEXT,
  courier_last_checked_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_returns_status ON returns(status);
CREATE INDEX IF NOT EXISTS idx_returns_order_no ON returns(order_no);
CREATE INDEX IF NOT EXISTS idx_returns_return_tracking_no ON returns(return_tracking_no);
CREATE INDEX IF NOT EXISTS idx_returns_original_tracking_no ON returns(original_tracking_no);
CREATE INDEX IF NOT EXISTS idx_returns_arrival_status ON returns(arrival_status);

-- ============================================================================
-- 5. HOSTS & AFFILIATES
-- ============================================================================
CREATE TABLE IF NOT EXISTS hosts_affiliates (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  handle TEXT,
  role TEXT NOT NULL DEFAULT 'host_live' CHECK (role IN ('host_live', 'affiliate')),
  session_date DATE NOT NULL DEFAULT CURRENT_DATE,
  session_hours NUMERIC(5, 2) NOT NULL DEFAULT 0,
  content_uploaded_count INTEGER NOT NULL DEFAULT 0,
  base_fee NUMERIC(14, 2) NOT NULL DEFAULT 0,
  sales_generated NUMERIC(14, 2) NOT NULL DEFAULT 0,
  commission_rate NUMERIC(5, 2) NOT NULL DEFAULT 0, -- dalam persen, misal 5.00
  commission_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'unpaid' CHECK (status IN ('unpaid', 'paid')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_hosts_session_date ON hosts_affiliates(session_date DESC);

-- ============================================================================
-- 6. CASHFLOW (Keuangan Masuk & Keluar)
-- ============================================================================
CREATE TABLE IF NOT EXISTS cashflow (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  flow_date DATE NOT NULL DEFAULT CURRENT_DATE,
  flow_type TEXT NOT NULL CHECK (flow_type IN ('in', 'out')),
  category TEXT NOT NULL,
  channel TEXT DEFAULT 'general',
  amount NUMERIC(14, 2) NOT NULL CHECK (amount >= 0),
  description TEXT,
  reference_id TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cashflow_flow_date ON cashflow(flow_date DESC);

-- ============================================================================
-- 7. WHATSAPP WHITELIST & CHAT LOGS (Grok Bot Integration)
-- ============================================================================
CREATE TABLE IF NOT EXISTS wa_whitelist (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_number TEXT NOT NULL UNIQUE,
  name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('owner', 'admin', 'warehouse', 'bot')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS chat_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  phone_number TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  command TEXT,
  message TEXT NOT NULL,
  response TEXT,
  status TEXT DEFAULT 'ok',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_chat_logs_created_at ON chat_logs(created_at DESC);

-- ============================================================================
-- 8. SQL VIEWS
-- ============================================================================

-- View: Rekap Harian per Channel untuk Laporan WA & Dashboard
CREATE OR REPLACE VIEW v_daily_wa_report AS
SELECT
  o.order_date AS report_date,
  o.channel,
  COUNT(DISTINCT o.id)::INTEGER AS total_order,
  COALESCE(SUM(oi.total_qty), 0)::INTEGER AS total_pcs,
  COALESCE(SUM(o.gross_amount), 0)::NUMERIC(14, 2) AS omzet_kotor,
  COALESCE(SUM(o.admin_fee), 0)::NUMERIC(14, 2) AS potongan_admin,
  COALESCE(SUM(o.net_amount), 0)::NUMERIC(14, 2) AS dana_bersih,
  COALESCE(SUM(o.total_hpp), 0)::NUMERIC(14, 2) AS total_hpp,
  COALESCE(SUM(o.estimated_profit), 0)::NUMERIC(14, 2) AS estimasi_profit
FROM orders o
LEFT JOIN (
  SELECT order_id, SUM(qty) AS total_qty
  FROM order_items
  GROUP BY order_id
) oi ON oi.order_id = o.id
WHERE o.status <> 'cancelled'
GROUP BY o.order_date, o.channel
ORDER BY o.order_date DESC, o.channel ASC;

-- View: Daftar SKU dengan Stok Menipis (stock_qty <= min_stock_alert)
CREATE OR REPLACE VIEW v_low_stock_alerts AS
SELECT
  pv.id AS variant_id,
  p.id AS product_id,
  p.name AS product_name,
  p.category,
  pv.sku,
  pv.color,
  pv.size,
  pv.stock_qty,
  pv.min_stock_alert,
  pv.hpp,
  pv.harga_fix,
  pv.harga_reseller,
  pv.updated_at
FROM product_variants pv
JOIN products p ON p.id = pv.product_id
WHERE pv.stock_qty <= pv.min_stock_alert
  AND p.is_active = TRUE
ORDER BY pv.stock_qty ASC, pv.sku ASC;

-- View: Ringkasan Resi Terkirim & Kedatangan Retur
CREATE OR REPLACE VIEW v_resi_summary AS
WITH today_shipments AS (
  SELECT
    courier,
    COUNT(*)::INTEGER AS total_sent
  FROM shipments
  WHERE (shipped_at AT TIME ZONE 'Asia/Jakarta')::DATE = (NOW() AT TIME ZONE 'Asia/Jakarta')::DATE
  GROUP BY courier
),
return_stats AS (
  SELECT
    COUNT(*) FILTER (WHERE arrival_status = 'belum_datang')::INTEGER AS retur_belum_datang,
    COUNT(*) FILTER (WHERE arrival_status = 'sudah_datang' AND status = 'pending')::INTEGER AS retur_sudah_datang_pending,
    COUNT(*) FILTER (WHERE arrival_status = 'belum_datang' AND created_at < NOW() - INTERVAL '7 days')::INTEGER AS retur_overdue_7d,
    COUNT(*) FILTER (WHERE arrival_status = 'tidak_datang_klaim')::INTEGER AS retur_klaim
  FROM returns
)
SELECT
  (SELECT COALESCE(SUM(total_sent), 0)::INTEGER FROM today_shipments) AS total_resi_hari_ini,
  (SELECT COALESCE(jsonb_object_agg(courier, total_sent), '{}'::jsonb) FROM today_shipments) AS resi_per_kurir,
  rs.retur_belum_datang,
  rs.retur_sudah_datang_pending,
  rs.retur_overdue_7d,
  rs.retur_klaim
FROM return_stats rs;

-- ============================================================================
-- 9. PENGATURAN BIAYA MARKETPLACE & BIAYA ADS
-- ============================================================================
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

-- View: Ringkasan Profit Bersih Real & ROAS Harian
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

-- ============================================================================
-- 10. APP USERS (Login & Multi-Role: owner, admin_gudang, admin_cs)
-- ============================================================================
CREATE TABLE IF NOT EXISTS app_users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin_gudang', 'admin_cs')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_users_username ON app_users(username);
CREATE INDEX IF NOT EXISTS idx_app_users_role ON app_users(role);

-- ============================================================================
-- 11. LAPORAN KEUANGAN: LABA RUGI & NERACA (BALANCE SHEET)
-- ============================================================================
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

CREATE OR REPLACE VIEW v_inventory_valuation AS
SELECT
  COALESCE(SUM(pv.stock_qty * (pv.hpp + COALESCE(pv.packing_cost, 0))), 0)::NUMERIC(14, 2) AS total_inventory_value,
  COALESCE(SUM(pv.stock_qty), 0)::INTEGER AS total_stock_pcs,
  COUNT(pv.id)::INTEGER AS total_skus
FROM product_variants pv
JOIN products p ON p.id = pv.product_id
WHERE p.is_active = TRUE;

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

-- ============================================================================
-- 12. ABSENSI SELFIE & UPLOAD FOTO DOKUMEN UNTUK AGENT
-- ============================================================================
CREATE TABLE IF NOT EXISTS attendances (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT,
  employee_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin_gudang',
  attendance_date DATE NOT NULL DEFAULT CURRENT_DATE,
  check_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  check_out_at TIMESTAMPTZ,
  shift_status TEXT NOT NULL DEFAULT 'hadir' CHECK (shift_status IN ('hadir', 'terlambat', 'izin', 'sakit')),
  selfie_data_url TEXT,
  location_note TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attendances_date ON attendances(attendance_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendances_employee ON attendances(employee_name);

CREATE TABLE IF NOT EXISTS document_uploads (
  id BIGSERIAL PRIMARY KEY,
  upload_type TEXT NOT NULL CHECK (
    upload_type IN (
      'barang_keluar_marketplace',
      'barang_keluar_reseller',
      'barang_masuk'
    )
  ),
  channel TEXT DEFAULT 'shopee',
  file_name TEXT NOT NULL,
  file_data_url TEXT NOT NULL,
  notes TEXT,
  ai_status TEXT NOT NULL DEFAULT 'pending_agent' CHECK (ai_status IN ('pending_agent', 'processed', 'failed')),
  ai_extracted_json JSONB,
  uploaded_by TEXT DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_uploads_status ON document_uploads(ai_status);
CREATE INDEX IF NOT EXISTS idx_document_uploads_created ON document_uploads(created_at DESC);
