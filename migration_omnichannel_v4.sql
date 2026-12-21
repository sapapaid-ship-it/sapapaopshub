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
      'Halo Kak {nama_pembeli}! Untuk pembelian grosir/reseller SAPAPA tersedia harga khusus mulai minimal 6 pcs (boleh campur warna & ukuran). Boleh infokan model yang diminati agar kami kirimkan pricelist-nya ya Kak!'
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

NOTIFY pgrst, 'reload schema';
