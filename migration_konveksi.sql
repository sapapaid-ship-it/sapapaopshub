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

NOTIFY pgrst, 'reload schema';
