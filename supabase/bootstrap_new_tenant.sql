-- ============================================================================
-- SAPAOPSHUB — BOOTSTRAP DATABASE BERSIH UNTUK SELLER BARU (SINGLE-TENANT)
-- ============================================================================
-- Cara pakai:
--   1. Buat Supabase Project baru khusus 1 seller.
--   2. Buka Supabase Dashboard -> SQL Editor -> New Query.
--   3. Paste seluruh isi file ini dan klik RUN.
--   4. Deploy Vercel Project seller dengan env NEXT_PUBLIC_TENANT_MODE=commercial
--      & INITIAL_OWNER_PASSWORD=<password_awal>.
--   5. Login pertama kali dengan username "owner" + INITIAL_OWNER_PASSWORD
--      (akun Owner otomatis terbentuk saat login pertama).
--
-- File ini berisi 100% skema tabel, view, index & role standar tanpa data toko
-- internal mana pun. Aman dijalankan ulang (idempotent).
-- ============================================================================



-- >>> BEGIN: schema.sql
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
-- <<< END: schema.sql


-- >>> BEGIN: migration_app_settings.sql
-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: PENGATURAN APLIKASI (API KEY BINDERBYTE & AI)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.app_settings IS
  'Menyimpan konfigurasi aplikasi milik Owner seperti BINDERBYTE_API_KEY dan GEMINI_API_KEY';
-- <<< END: migration_app_settings.sql


-- >>> BEGIN: migration_auth.sql
-- ============================================================================
-- SAPAPA Ops Hub - Migrasi Login & Multi-Role (Owner, Admin Gudang, Admin CS)
-- Jalankan file ini di Supabase SQL Editor jika database sudah dibuat sebelumnya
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
-- <<< END: migration_auth.sql


-- >>> BEGIN: migration_roles_permissions.sql
-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: DYNAMIC ROLES & PERMISSIONS (KELOLA TIM & ROLE)
-- ============================================================================

-- 1. Tabel Master Role & Hak Akses Menu/Fitur
CREATE TABLE IF NOT EXISTS public.app_roles (
  slug TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT,
  permissions JSONB NOT NULL DEFAULT '[]'::jsonb,
  is_system BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 2. Seed Role Default + Preset Admin Keuangan
INSERT INTO public.app_roles (slug, label, description, permissions, is_system)
VALUES
  (
    'owner',
    'Owner',
    'Akses penuh ke seluruh fitur, laporan keuangan, dan manajemen tim.',
    '["dashboard","resi","upload","produk","stok","konveksi","operasional","absensi","rekonsiliasi","biaya","keuangan","users"]'::jsonb,
    TRUE
  ),
  (
    'admin_gudang',
    'Admin Gudang',
    'Operasional gudang, scan resi, upload label/pesanan, stok, pembelian konveksi & absensi.',
    '["dashboard","resi","upload","stok","konveksi","absensi","rekonsiliasi"]'::jsonb,
    TRUE
  ),
  (
    'admin_cs',
    'Admin CS',
    'Customer service, cek resi/pesanan, stok & order reseller, absensi.',
    '["dashboard","resi","stok","operasional","absensi"]'::jsonb,
    TRUE
  ),
  (
    'admin_keuangan',
    'Admin Keuangan',
    'Rekonsiliasi penghasilan mingguan, pembelian konveksi, biaya ads & laporan keuangan.',
    '["dashboard","rekonsiliasi","konveksi","biaya","keuangan","absensi"]'::jsonb,
    FALSE
  )
ON CONFLICT (slug) DO NOTHING;

-- 3. Lepas constraint CHECK lama di app_users.role agar mendukung role kustom baru
DO $$
DECLARE
  r RECORD;
BEGIN
  FOR r IN
    SELECT conname
    FROM pg_constraint
    WHERE conrelid = 'public.app_users'::regclass
      AND contype = 'c'
      AND pg_get_constraintdef(oid) ILIKE '%role%'
  LOOP
    EXECUTE format('ALTER TABLE public.app_users DROP CONSTRAINT IF EXISTS %I', r.conname);
  END LOOP;
END $$;

-- <<< END: migration_roles_permissions.sql


-- >>> BEGIN: migration_produk_biaya.sql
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
-- <<< END: migration_produk_biaya.sql


-- >>> BEGIN: migration_ops_packing.sql
-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: BIAYA OPERASIONAL + PACKING PER CHANNEL
-- Jalankan di Supabase SQL Editor (aman dijalankan berulang / idempotent)
-- ============================================================================

ALTER TABLE public.marketplace_fee_settings
  ADD COLUMN IF NOT EXISTS ops_packing_cost NUMERIC(12,2) NOT NULL DEFAULT 0;

COMMENT ON COLUMN public.marketplace_fee_settings.ops_packing_cost IS
  'Biaya operasional + packing standar per order/pcs per channel (Rp)';
-- <<< END: migration_ops_packing.sql


-- >>> BEGIN: migration_resi.sql
-- ============================================================================
-- SAPAPA Ops Hub - Migrasi Fitur Resi Terkirim & Tracking Kedatangan Retur
-- Jalankan file ini di Supabase SQL Editor jika database sudah dibuat sebelumnya
-- ============================================================================

-- 1. Tabel Data Resi Terkirim (shipments)
CREATE TABLE IF NOT EXISTS shipments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_no TEXT NOT NULL UNIQUE,
  order_no TEXT,
  channel TEXT NOT NULL DEFAULT 'shopee' CHECK (channel IN ('shopee', 'tiktok', 'lazada', 'reseller')),
  courier TEXT NOT NULL DEFAULT 'SPX',
  shipped_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  scanned_by TEXT DEFAULT 'admin',
  delivery_status TEXT NOT NULL DEFAULT 'shipped' CHECK (delivery_status IN ('shipped', 'delivered', 'returned')),
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_shipments_tracking_no ON shipments(tracking_no);
CREATE INDEX IF NOT EXISTS idx_shipments_order_no ON shipments(order_no);
CREATE INDEX IF NOT EXISTS idx_shipments_shipped_at ON shipments(shipped_at DESC);
CREATE INDEX IF NOT EXISTS idx_shipments_courier ON shipments(courier);

-- 2. Tambah kolom resi & kedatangan fisik pada tabel returns
ALTER TABLE returns
  ADD COLUMN IF NOT EXISTS original_tracking_no TEXT,
  ADD COLUMN IF NOT EXISTS return_tracking_no TEXT UNIQUE,
  ADD COLUMN IF NOT EXISTS courier TEXT DEFAULT 'SPX',
  ADD COLUMN IF NOT EXISTS arrival_status TEXT NOT NULL DEFAULT 'belum_datang'
    CHECK (arrival_status IN ('belum_datang', 'sudah_datang', 'tidak_datang_klaim')),
  ADD COLUMN IF NOT EXISTS arrived_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS received_by TEXT,
  ADD COLUMN IF NOT EXISTS unboxing_note TEXT;

CREATE INDEX IF NOT EXISTS idx_returns_return_tracking_no ON returns(return_tracking_no);
CREATE INDEX IF NOT EXISTS idx_returns_original_tracking_no ON returns(original_tracking_no);
CREATE INDEX IF NOT EXISTS idx_returns_arrival_status ON returns(arrival_status);

-- 3. SQL View: v_resi_summary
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
-- <<< END: migration_resi.sql


-- >>> BEGIN: migration_shipment_status.sql
-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: STATUS PESANAN (SELESAI, DIBATALKAN, DIRETUR)
-- ============================================================================

ALTER TABLE public.shipments
  DROP CONSTRAINT IF EXISTS shipments_delivery_status_check;

ALTER TABLE public.shipments
  ADD CONSTRAINT shipments_delivery_status_check
  CHECK (delivery_status IN ('shipped', 'delivered', 'returned', 'cancelled'));
-- <<< END: migration_shipment_status.sql


-- >>> BEGIN: migration_pending_scan.sql
-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: STATUS PENDING_SCAN (BELUM DI-SCAN KIRIM)
-- ============================================================================

ALTER TABLE public.shipments
  DROP CONSTRAINT IF EXISTS shipments_delivery_status_check;

ALTER TABLE public.shipments
  ADD CONSTRAINT shipments_delivery_status_check
  CHECK (delivery_status IN ('pending_scan', 'shipped', 'delivered', 'returned', 'cancelled'));
-- <<< END: migration_pending_scan.sql


-- >>> BEGIN: migration_shipment_order_details.sql
-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: RINCIAN NAMA BARANG & CATATAN PESANAN PER RESI
-- Jalankan di Supabase SQL Editor (aman dijalankan berulang / idempotent)
-- ============================================================================

ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS item_summary TEXT,
  ADD COLUMN IF NOT EXISTS order_note TEXT;

COMMENT ON COLUMN public.shipments.item_summary IS
  'Ringkasan nama barang / SKU & qty yang dikirim pada resi ini';
COMMENT ON COLUMN public.shipments.order_note IS
  'Catatan pesanan / catatan pembeli / instruksi packing untuk resi ini';
-- <<< END: migration_shipment_order_details.sql


-- >>> BEGIN: migration_shipment_pin.sql
-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: PIN / TANDAI PESANAN BERMASALAH (PENGEMBALIAN)
-- ============================================================================

ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS is_pinned BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS issue_tag TEXT;

CREATE INDEX IF NOT EXISTS idx_shipments_is_pinned ON public.shipments(is_pinned DESC, shipped_at DESC);

COMMENT ON COLUMN public.shipments.is_pinned IS
  'TRUE jika pesanan di-pin/ditandai bermasalah (mis. kendala pengembalian/retur)';
COMMENT ON COLUMN public.shipments.issue_tag IS
  'Label/alasan tanda masalah (mis. Pengembalian Bermasalah, Klaim Ekspedisi, dll.)';
-- <<< END: migration_shipment_pin.sql


-- >>> BEGIN: migration_tracking.sql
-- ============================================================================
-- SAPAPA Ops Hub - Migrasi Pelacakan Status Jasa Kirim (Live Tracking)
-- Jalankan file ini di Supabase SQL Editor jika database sudah dibuat sebelumnya
-- ============================================================================

ALTER TABLE shipments
  ADD COLUMN IF NOT EXISTS courier_last_status TEXT,
  ADD COLUMN IF NOT EXISTS courier_last_location TEXT,
  ADD COLUMN IF NOT EXISTS courier_last_checked_at TIMESTAMPTZ;

ALTER TABLE returns
  ADD COLUMN IF NOT EXISTS courier_last_status TEXT,
  ADD COLUMN IF NOT EXISTS courier_last_location TEXT,
  ADD COLUMN IF NOT EXISTS courier_last_checked_at TIMESTAMPTZ;
-- <<< END: migration_tracking.sql


-- >>> BEGIN: migration_returns_v2.sql
-- ============================================================================
-- MIGRATION: Returns & Failed Delivery v2 (Weekly Marketplace + Daily Office Scan)
-- ============================================================================
-- Menambahkan kolom terstruktur untuk memisahkan data mingguan marketplace
-- (Shopee Failed, Shopee Pengembalian, TikTok Failed, TikTok Pengembalian)
-- dari validasi scan fisik harian di kantor (office_scanned).
-- ============================================================================

ALTER TABLE public.returns
  ADD COLUMN IF NOT EXISTS return_kind TEXT NOT NULL DEFAULT 'customer_return',
  ADD COLUMN IF NOT EXISTS marketplace_return_no TEXT,
  ADD COLUMN IF NOT EXISTS marketplace_status TEXT,
  ADD COLUMN IF NOT EXISTS marketplace_sub_status TEXT,
  ADD COLUMN IF NOT EXISTS item_summary TEXT,
  ADD COLUMN IF NOT EXISTS buyer_username TEXT,
  ADD COLUMN IF NOT EXISTS compensation_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS office_scanned BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS office_scanned_at TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS source_format TEXT;

-- Backfill: data lama yang sudah berstatus 'sudah_datang' dianggap sudah discan kantor
UPDATE public.returns
SET
  office_scanned = TRUE,
  office_scanned_at = COALESCE(arrived_at, created_at)
WHERE arrival_status = 'sudah_datang'
  AND office_scanned = FALSE;

CREATE INDEX IF NOT EXISTS idx_returns_return_kind ON public.returns(return_kind);
CREATE INDEX IF NOT EXISTS idx_returns_marketplace_return_no ON public.returns(marketplace_return_no);
CREATE INDEX IF NOT EXISTS idx_returns_office_scanned ON public.returns(office_scanned);

-- <<< END: migration_returns_v2.sql


-- >>> BEGIN: migration_store_name.sql
-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: MULTI-TOKO (NAMA TOKO / STORE_NAME)
-- ============================================================================

ALTER TABLE public.orders
  ADD COLUMN IF NOT EXISTS store_name TEXT NOT NULL DEFAULT 'TOKO UTAMA';

ALTER TABLE public.shipments
  ADD COLUMN IF NOT EXISTS store_name TEXT NOT NULL DEFAULT 'TOKO UTAMA';

ALTER TABLE public.ad_spends
  ADD COLUMN IF NOT EXISTS store_name TEXT NOT NULL DEFAULT 'TOKO UTAMA';

CREATE INDEX IF NOT EXISTS idx_orders_store_name ON public.orders(store_name);
CREATE INDEX IF NOT EXISTS idx_shipments_store_name ON public.shipments(store_name);
CREATE INDEX IF NOT EXISTS idx_ad_spends_store_name ON public.ad_spends(store_name);
-- <<< END: migration_store_name.sql


-- >>> BEGIN: migration_ops_v2.sql
-- ============================================================================
-- SAPAPA Ops Hub - Migrasi v2: Host Konten, Absensi Selfie & Upload Foto Agent
-- Jalankan file ini di Supabase SQL Editor (https://supabase.com/dashboard)
-- ============================================================================

-- 1. Tambah kolom jumlah konten diupload pada hosts_affiliates
ALTER TABLE hosts_affiliates
  ADD COLUMN IF NOT EXISTS content_uploaded_count INTEGER NOT NULL DEFAULT 0;

-- 2. Tabel Absensi Karyawan / Tim dengan Foto Selfie (attendances)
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

-- 3. Tabel Upload Dokumen / Foto untuk Diolah Agent (document_uploads)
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
-- <<< END: migration_ops_v2.sql


-- >>> BEGIN: migration_ops_suite_v3.sql
-- ============================================================================
-- MIGRATION: Ops Suite v3 (Stock Opname Gudang + Audit Activity Logs)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.stock_opnames (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  opname_no TEXT NOT NULL UNIQUE,
  opname_date DATE NOT NULL DEFAULT CURRENT_DATE,
  status TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'applied')),
  total_skus INTEGER NOT NULL DEFAULT 0,
  total_diff_qty INTEGER NOT NULL DEFAULT 0,
  total_diff_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  notes TEXT,
  created_by TEXT,
  applied_by TEXT,
  applied_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS public.stock_opname_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  opname_id UUID NOT NULL REFERENCES public.stock_opnames(id) ON DELETE CASCADE,
  variant_id UUID REFERENCES public.product_variants(id) ON DELETE SET NULL,
  sku TEXT NOT NULL,
  product_name TEXT NOT NULL,
  system_qty INTEGER NOT NULL DEFAULT 0,
  physical_qty INTEGER NOT NULL DEFAULT 0,
  diff_qty INTEGER NOT NULL DEFAULT 0,
  unit_hpp NUMERIC(14, 2) NOT NULL DEFAULT 0,
  diff_value NUMERIC(14, 2) NOT NULL DEFAULT 0,
  reason TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_stock_opnames_date ON public.stock_opnames(opname_date DESC);
CREATE INDEX IF NOT EXISTS idx_stock_opname_items_opname_id ON public.stock_opname_items(opname_id);

CREATE TABLE IF NOT EXISTS public.activity_logs (
  id BIGSERIAL PRIMARY KEY,
  actor_username TEXT NOT NULL DEFAULT 'system',
  actor_name TEXT NOT NULL DEFAULT 'System',
  actor_role TEXT NOT NULL DEFAULT 'owner',
  module TEXT NOT NULL,
  action TEXT NOT NULL,
  target_id TEXT,
  summary TEXT NOT NULL,
  metadata JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_activity_logs_created_at ON public.activity_logs(created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_module ON public.activity_logs(module, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_activity_logs_actor ON public.activity_logs(actor_username, created_at DESC);

-- <<< END: migration_ops_suite_v3.sql


-- >>> BEGIN: migration_neraca.sql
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
-- <<< END: migration_neraca.sql


-- >>> BEGIN: migration_konveksi.sql
-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: PEMBELIAN DARI KONVEKSI (PDF NOTA & HUTANG)
-- ============================================================================

-- 1. Tabel Header Nota Pembelian Konveksi
CREATE TABLE IF NOT EXISTS public.konveksi_purchases (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  po_number TEXT NOT NULL UNIQUE,
  purchase_date DATE NOT NULL DEFAULT CURRENT_DATE,
  supplier_name TEXT NOT NULL,
  supplier_phone TEXT,
  payment_status TEXT NOT NULL DEFAULT 'unpaid' CHECK (
    payment_status IN ('unpaid', 'partial', 'paid')
  ),
  total_qty INTEGER NOT NULL DEFAULT 0,
  subtotal_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  shipping_cost NUMERIC(14, 2) NOT NULL DEFAULT 0,
  other_cost NUMERIC(14, 2) NOT NULL DEFAULT 0,
  total_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  paid_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  remaining_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  due_date DATE,
  stock_synced BOOLEAN NOT NULL DEFAULT FALSE,
  pdf_file_name TEXT,
  pdf_data_url TEXT,
  notes TEXT,
  created_by TEXT DEFAULT 'owner',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_konveksi_purchases_date
  ON public.konveksi_purchases(purchase_date DESC);
CREATE INDEX IF NOT EXISTS idx_konveksi_purchases_supplier
  ON public.konveksi_purchases(supplier_name);
CREATE INDEX IF NOT EXISTS idx_konveksi_purchases_payment_status
  ON public.konveksi_purchases(payment_status);

-- 2. Tabel Detail Item Barang per Nota Konveksi
CREATE TABLE IF NOT EXISTS public.konveksi_purchase_items (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id UUID NOT NULL REFERENCES public.konveksi_purchases(id) ON DELETE CASCADE,
  variant_id UUID REFERENCES public.product_variants(id) ON DELETE SET NULL,
  sku TEXT,
  item_name TEXT NOT NULL,
  color TEXT DEFAULT '-',
  size TEXT DEFAULT 'All Size',
  qty INTEGER NOT NULL DEFAULT 1 CHECK (qty > 0),
  unit_cost NUMERIC(14, 2) NOT NULL DEFAULT 0,
  subtotal NUMERIC(14, 2) NOT NULL DEFAULT 0,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_konveksi_purchase_items_purchase_id
  ON public.konveksi_purchase_items(purchase_id);
CREATE INDEX IF NOT EXISTS idx_konveksi_purchase_items_variant_id
  ON public.konveksi_purchase_items(variant_id);

-- 3. Tabel Riwayat Pembayaran (DP / Cicilan / Pelunasan) ke Konveksi
CREATE TABLE IF NOT EXISTS public.konveksi_payments (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  purchase_id UUID NOT NULL REFERENCES public.konveksi_purchases(id) ON DELETE CASCADE,
  payment_date DATE NOT NULL DEFAULT CURRENT_DATE,
  amount NUMERIC(14, 2) NOT NULL CHECK (amount > 0),
  payment_method TEXT NOT NULL DEFAULT 'Transfer Bank',
  notes TEXT,
  created_by TEXT DEFAULT 'owner',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_konveksi_payments_purchase_id
  ON public.konveksi_payments(purchase_id);
CREATE INDEX IF NOT EXISTS idx_konveksi_payments_date
  ON public.konveksi_payments(payment_date DESC);

-- <<< END: migration_konveksi.sql


-- >>> BEGIN: migration_weekly_settlement.sql
-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: REKONSILIASI PENGHASILAN & ADS MINGGUAN
-- Sinkronisasi ID Pesanan (Terkirim vs Dibayarkan, Selesai/Batal, Pesanan Minus)
-- serta Push Data Pembayaran Ads Mingguan (Shopee & TikTok)
-- ============================================================================

-- 1. Tabel Batch Upload Penghasilan Mingguan
CREATE TABLE IF NOT EXISTS public.settlement_batches (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  batch_key TEXT NOT NULL UNIQUE, -- e.g. 'shopee|toko-utama|2026-11-22|2026-11-28'
  channel TEXT NOT NULL CHECK (channel IN ('shopee', 'tiktok', 'lazada', 'reseller')),
  store_name TEXT NOT NULL DEFAULT 'TOKO UTAMA',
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
  store_name TEXT NOT NULL DEFAULT 'TOKO UTAMA',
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
-- <<< END: migration_weekly_settlement.sql


-- >>> BEGIN: migration_omnichannel_v4.sql
-- ============================================================================
-- MIGRATION: SAPAPA Omnichannel Suite v4
-- Fitur standar Omnichannel (BigSeller / Desty Omni / Jubelio / Ginee):
-- 1. Lokasi Rak Gudang (`product_variants.rack_location`)
-- 2. Multi-Store Marketplace Connections (`marketplace_stores`)
-- 3. SKU Mapping & Paket Bundling/Combo (`sku_mappings`)
-- 4. Log & Antrean Sinkronisasi Order/Stok/Webhook (`marketplace_sync_logs`)
-- 5. Log Verifikasi Packing & Video Packing (`packing_logs`)
-- 6. CRM Pelanggan, Repeat Buyer & Blacklist COD (`customer_profiles`)
-- 7. Pusat CS: Quick Reply Templates (`cs_quick_replies`) & Tiket Komplain (`cs_tickets`)
-- ============================================================================

-- 1. Lokasi Rak / Bin Gudang per Varian Produk
ALTER TABLE public.product_variants
  ADD COLUMN IF NOT EXISTS rack_location TEXT;

CREATE INDEX IF NOT EXISTS idx_product_variants_rack_location
  ON public.product_variants (rack_location);

-- 2. Registry Multi-Toko Marketplace & Koneksi API OAuth (Shopee, TikTok Shop, Lazada, Tokopedia)
CREATE TABLE IF NOT EXISTS public.marketplace_stores (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_name TEXT NOT NULL,
  channel TEXT NOT NULL CHECK (channel IN ('shopee', 'tiktok', 'lazada', 'tokopedia')),
  shop_id TEXT,
  owner_entity_name TEXT,
  nib_number TEXT,
  mode TEXT NOT NULL DEFAULT 'manual' CHECK (mode IN ('manual', 'sandbox', 'live')),
  status TEXT NOT NULL DEFAULT 'disconnected' CHECK (status IN ('connected', 'disconnected', 'token_expired')),
  partner_id TEXT,
  app_key TEXT,
  app_secret TEXT,
  access_token TEXT,
  refresh_token TEXT,
  token_expires_at TIMESTAMPTZ,
  refresh_expires_at TIMESTAMPTZ,
  auto_sync_orders BOOLEAN NOT NULL DEFAULT TRUE,
  auto_sync_stock BOOLEAN NOT NULL DEFAULT FALSE,
  safety_stock_buffer INTEGER NOT NULL DEFAULT 2 CHECK (safety_stock_buffer >= 0),
  stock_allocation_pct INTEGER NOT NULL DEFAULT 100 CHECK (stock_allocation_pct >= 0 AND stock_allocation_pct <= 100),
  max_stock_cap INTEGER,
  last_sync_at TIMESTAMPTZ,
  last_sync_status TEXT,
  last_sync_note TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_marketplace_stores_channel
  ON public.marketplace_stores (channel, status);

-- 3. SKU Mapping (Master SKU <-> SKU Marketplace) & Paket Bundling / Combo
CREATE TABLE IF NOT EXISTS public.sku_mappings (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  store_id UUID REFERENCES public.marketplace_stores(id) ON DELETE CASCADE,
  channel TEXT NOT NULL CHECK (channel IN ('shopee', 'tiktok', 'lazada', 'tokopedia')),
  marketplace_sku TEXT NOT NULL,
  marketplace_item_id TEXT,
  marketplace_model_id TEXT,
  marketplace_product_name TEXT,
  mapping_type TEXT NOT NULL DEFAULT 'single' CHECK (mapping_type IN ('single', 'bundle')),
  -- Array of { variant_id: string, sku: string, product_name?: string, qty: number }
  components JSONB NOT NULL DEFAULT '[]'::jsonb,
  safety_stock_override INTEGER,
  sync_enabled BOOLEAN NOT NULL DEFAULT TRUE,
  last_pushed_stock INTEGER,
  last_pushed_at TIMESTAMPTZ,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_sku_mappings_channel_sku
  ON public.sku_mappings (channel, marketplace_sku);
CREATE INDEX IF NOT EXISTS idx_sku_mappings_store_id
  ON public.sku_mappings (store_id);

-- 4. Log & Antrean Sinkronisasi API / Webhook / Stock Push
CREATE TABLE IF NOT EXISTS public.marketplace_sync_logs (
  id BIGSERIAL PRIMARY KEY,
  store_id UUID REFERENCES public.marketplace_stores(id) ON DELETE SET NULL,
  store_name TEXT,
  channel TEXT NOT NULL,
  sync_type TEXT NOT NULL CHECK (sync_type IN ('orders', 'stock_push', 'webhook', 'oauth', 'returns', 'settlement')),
  direction TEXT NOT NULL DEFAULT 'inbound' CHECK (direction IN ('inbound', 'outbound')),
  status TEXT NOT NULL DEFAULT 'success' CHECK (status IN ('success', 'partial', 'failed', 'queued')),
  items_processed INTEGER NOT NULL DEFAULT 0,
  items_failed INTEGER NOT NULL DEFAULT 0,
  message TEXT,
  payload JSONB NOT NULL DEFAULT '{}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_marketplace_sync_logs_created_at
  ON public.marketplace_sync_logs (created_at DESC);
CREATE INDEX IF NOT EXISTS idx_marketplace_sync_logs_store
  ON public.marketplace_sync_logs (store_id, created_at DESC);

-- 5. Log Verifikasi Packing Gudang & Bukti Video Packing (Scan-to-Pack)
CREATE TABLE IF NOT EXISTS public.packing_logs (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tracking_no TEXT NOT NULL,
  order_no TEXT,
  channel TEXT,
  store_name TEXT,
  courier TEXT,
  packer_name TEXT NOT NULL DEFAULT 'Gudang',
  items_verified JSONB NOT NULL DEFAULT '[]'::jsonb,
  total_pcs INTEGER NOT NULL DEFAULT 0,
  video_recorded BOOLEAN NOT NULL DEFAULT FALSE,
  video_filename TEXT,
  duration_sec INTEGER NOT NULL DEFAULT 0,
  notes TEXT,
  packed_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_packing_logs_tracking
  ON public.packing_logs (tracking_no);
CREATE INDEX IF NOT EXISTS idx_packing_logs_packed_at
  ON public.packing_logs (packed_at DESC);

-- 6. CRM Pelanggan, VIP, Repeat Buyer & Blacklist COD
CREATE TABLE IF NOT EXISTS public.customer_profiles (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  customer_key TEXT NOT NULL UNIQUE,
  customer_name TEXT NOT NULL,
  phone TEXT,
  channels TEXT[] NOT NULL DEFAULT '{}',
  is_vip BOOLEAN NOT NULL DEFAULT FALSE,
  is_cod_blacklist BOOLEAN NOT NULL DEFAULT FALSE,
  blacklist_reason TEXT,
  tags TEXT[] NOT NULL DEFAULT '{}',
  notes TEXT,
  updated_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_customer_profiles_flags
  ON public.customer_profiles (is_cod_blacklist, is_vip);

-- 7. Pusat CS: Template Balas Cepat Multi-Channel
CREATE TABLE IF NOT EXISTS public.cs_quick_replies (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  title TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'Umum',
  shortcut TEXT,
  channel_scope TEXT NOT NULL DEFAULT 'all',
  body TEXT NOT NULL,
  usage_count INTEGER NOT NULL DEFAULT 0,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- 8. Pusat CS: Tiket Komplain Pembeli & Klaim Kurir
CREATE TABLE IF NOT EXISTS public.cs_tickets (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  ticket_no TEXT NOT NULL UNIQUE,
  channel TEXT NOT NULL DEFAULT 'shopee',
  store_name TEXT,
  customer_name TEXT NOT NULL,
  order_no TEXT,
  tracking_no TEXT,
  issue_type TEXT NOT NULL DEFAULT 'komplain_produk',
  priority TEXT NOT NULL DEFAULT 'normal' CHECK (priority IN ('low', 'normal', 'high', 'urgent')),
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'waiting_courier', 'resolved', 'closed')),
  claim_amount NUMERIC(14, 2) NOT NULL DEFAULT 0,
  video_proof_ref TEXT,
  summary TEXT NOT NULL,
  resolution_note TEXT,
  assigned_to TEXT,
  created_by TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_cs_tickets_status
  ON public.cs_tickets (status, created_at DESC);

-- Starter Quick Replies (idempotent: hanya insert jika tabel masih kosong)
INSERT INTO public.cs_quick_replies (title, category, shortcut, channel_scope, body, created_by)
SELECT v.title, v.category, v.shortcut, v.channel_scope, v.body, 'system'
FROM (
  VALUES
    (
      'Konfirmasi Stok Ready',
      'Tanya Stok',
      '/ready',
      'all',
      'Halo Kak {nama_pembeli}! Stok produk dan warna yang Kakak tanyakan saat ini READY siap kirim hari ini ya Kak. Silakan langsung checkout sebelum kehabisan. Terima kasih!'
    ),
    (
      'Info Pengiriman & Nomor Resi',
      'Pengiriman',
      '/resi',
      'all',
      'Halo Kak {nama_pembeli}, pesanan Kakak sudah kami kemas dan serahkan ke ekspedisi {kurir} dengan nomor resi {no_resi}. Status pelacakan akan otomatis update maksimal 1x24 jam ya Kak.'
    ),
    (
      'Panduan Ukuran & Tinggi Badan',
      'Panduan Ukuran',
      '/size',
      'all',
      'Halo Kak {nama_pembeli}, supaya pas di badan boleh infokan Tinggi Badan (TB) dan Berat Badan (BB) Kakak? Nanti kami bantu rekomendasikan size yang paling nyaman ya Kak!'
    ),
    (
      'Handling Komplain / Video Unboxing',
      'Komplain & Retur',
      '/unboxing',
      'all',
      'Mohon maaf atas ketidaknyamanannya ya Kak {nama_pembeli}. Boleh dibantu kirimkan video unboxing resi {no_resi} tanpa jeda agar tim gudang kami bisa langsung verifikasi dengan rekaman CCTV/video packing kami dan segera proses solusinya?'
    ),
    (
      'Penawaran Harga Reseller / Grosir',
      'Reseller',
      '/reseller',
      'all',
      'Halo Kak {nama_pembeli}! Untuk pembelian grosir/reseller toko kami tersedia harga khusus mulai minimal 6 pcs (boleh campur warna & ukuran). Boleh infokan model yang diminati agar kami kirimkan pricelist-nya ya Kak!'
    )
) AS v(title, category, shortcut, channel_scope, body)
WHERE NOT EXISTS (SELECT 1 FROM public.cs_quick_replies LIMIT 1);

-- Tambahkan izin modul omnichannel baru ke role bawaan jika tabel app_roles ada (mendukung kolom `permissions` bertipe JSONB maupun TEXT[])
DO $$
DECLARE
  perm_type TEXT;
BEGIN
  SELECT data_type INTO perm_type
  FROM information_schema.columns
  WHERE table_schema = 'public'
    AND table_name = 'app_roles'
    AND column_name = 'permissions';

  IF perm_type = 'jsonb' THEN
    UPDATE public.app_roles
    SET permissions = (
      SELECT COALESCE(jsonb_agg(DISTINCT p), '[]'::jsonb)
      FROM (
        SELECT jsonb_array_elements_text(COALESCE(permissions, '[]'::jsonb)) AS p
        UNION
        SELECT unnest(ARRAY['integrasi', 'fulfillment', 'crm']::text[]) AS p
      ) t
    )
    WHERE slug = 'owner';

    UPDATE public.app_roles
    SET permissions = (
      SELECT COALESCE(jsonb_agg(DISTINCT p), '[]'::jsonb)
      FROM (
        SELECT jsonb_array_elements_text(COALESCE(permissions, '[]'::jsonb)) AS p
        UNION
        SELECT unnest(ARRAY['fulfillment', 'integrasi']::text[]) AS p
      ) t
    )
    WHERE slug = 'admin_gudang';

    UPDATE public.app_roles
    SET permissions = (
      SELECT COALESCE(jsonb_agg(DISTINCT p), '[]'::jsonb)
      FROM (
        SELECT jsonb_array_elements_text(COALESCE(permissions, '[]'::jsonb)) AS p
        UNION
        SELECT unnest(ARRAY['crm']::text[]) AS p
      ) t
    )
    WHERE slug = 'admin_cs';
  ELSIF perm_type = 'ARRAY' THEN
    EXECUTE $q$
      UPDATE public.app_roles
      SET permissions = (
        SELECT ARRAY(
          SELECT DISTINCT p
          FROM unnest(COALESCE(permissions, ARRAY[]::text[]) || ARRAY['integrasi', 'fulfillment', 'crm']::text[]) AS p
        )
      )
      WHERE slug = 'owner';

      UPDATE public.app_roles
      SET permissions = (
        SELECT ARRAY(
          SELECT DISTINCT p
          FROM unnest(COALESCE(permissions, ARRAY[]::text[]) || ARRAY['fulfillment', 'integrasi']::text[]) AS p
        )
      )
      WHERE slug = 'admin_gudang';

      UPDATE public.app_roles
      SET permissions = (
        SELECT ARRAY(
          SELECT DISTINCT p
          FROM unnest(COALESCE(permissions, ARRAY[]::text[]) || ARRAY['crm']::text[]) AS p
        )
      )
      WHERE slug = 'admin_cs';
    $q$;
  END IF;
END $$;

-- <<< END: migration_omnichannel_v4.sql


-- >>> BEGIN: migration_sapapa_sheets_parity_v5.sql
-- ============================================================================
-- MIGRATION: SAPAPA Google Sheets Full Parity v5
-- 1. Tabel `daily_package_recaps` untuk riwayat kalender "Data Total Paket"
-- 2. Kolom opsional link konten Host (`Data Host`)
-- 3. Kolom opsional Bukti Transfer & Nama Karyawan Kasbon (`Laporan Keuangan`)
-- Idempotent & aman dijalankan berulang di Supabase SQL Editor.
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.daily_package_recaps (
  recap_date DATE PRIMARY KEY,
  courier_counts JSONB NOT NULL DEFAULT '{}'::jsonb,
  total_paket INTEGER NOT NULL DEFAULT 0 CHECK (total_paket >= 0),
  source TEXT NOT NULL DEFAULT 'sheet_total_paket',
  notes TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_daily_package_recaps_date
  ON public.daily_package_recaps (recap_date DESC);

ALTER TABLE public.hosts_affiliates
  ADD COLUMN IF NOT EXISTS tiktok_free_url TEXT,
  ADD COLUMN IF NOT EXISTS tiktok_story_url TEXT,
  ADD COLUMN IF NOT EXISTS shopee_free_url TEXT,
  ADD COLUMN IF NOT EXISTS shopee_story_url TEXT,
  ADD COLUMN IF NOT EXISTS drive_url TEXT;

ALTER TABLE public.cashflow
  ADD COLUMN IF NOT EXISTS proof_url TEXT,
  ADD COLUMN IF NOT EXISTS employee_name TEXT;

CREATE INDEX IF NOT EXISTS idx_cashflow_employee_name
  ON public.cashflow (employee_name)
  WHERE employee_name IS NOT NULL;

-- <<< END: migration_sapapa_sheets_parity_v5.sql


-- >>> BEGIN: migration_perf_indexes.sql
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
-- <<< END: migration_perf_indexes.sql


-- >>> BEGIN: extra_system_roles_seed
INSERT INTO public.app_roles (slug, label, description, permissions, is_system)
VALUES
  (
    'staff_packing',
    'Staff Packing',
    'Cetak resi, packing pesanan & scan outbound gudang tanpa akses keuangan/HPP.',
    '["resi","fulfillment","absensi"]'::jsonb,
    TRUE
  ),
  (
    'admin_toko',
    'Admin Toko',
    'Operasional harian toko, pesanan, retur, stok, CRM & integrasi marketplace.',
    '["dashboard","resi","fulfillment","upload","integrasi","produk","stok","operasional","crm","absensi"]'::jsonb,
    TRUE
  ),
  (
    'viewer',
    'Viewer (Read-Only)',
    'Akses baca laporan & audit tanpa izin mengubah atau menghapus data.',
    '["dashboard","resi","produk","stok","keuangan","biaya","rekonsiliasi"]'::jsonb,
    TRUE
  )
ON CONFLICT (slug) DO NOTHING;
-- <<< END: extra_system_roles_seed


-- >>> BEGIN: migration_security_and_fk_indexes.sql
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
-- <<< END: migration_security_and_fk_indexes.sql

NOTIFY pgrst, 'reload schema';
