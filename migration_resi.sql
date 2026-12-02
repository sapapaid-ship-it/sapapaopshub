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
