import type { SupabaseClient } from '@supabase/supabase-js';
import { getOrComputeCached, invalidateServerCache } from './server-ttl-cache';

export const PRODUCT_IMAGE_BUCKET = 'product-images';
export const PRODUCT_IMAGES_MAP_KEY = 'PRODUCT_IMAGES_MAP_V1';
export const PRODUCT_THUMB_INDEX_KEY = 'PRODUCT_THUMB_INDEX_V1';
export const MARKETPLACE_PHOTO_CATALOG_KEY = 'MARKETPLACE_PHOTO_CATALOG_V1';

export interface ProductThumbIndex {
  /** variant_id -> thumbnail URL */
  v: Record<string, string>;
  /** product_id -> thumbnail URL */
  p: Record<string, string>;
}

export interface ProductMediaRef {
  url: string;
  full_url?: string;
  source: 'tiktok' | 'shopee' | 'manual';
  dhash?: string;
  color_sig?: number[];
  updated_at?: string;
}

export interface ProductImagesMap {
  by_variant_id: Record<string, ProductMediaRef>;
  by_product_id: Record<string, ProductMediaRef>;
  by_mp_item: Record<string, { url: string; full_url?: string }>;
  by_mp_model: Record<string, { url: string; full_url?: string }>;
  updated_at: string;
  stats: {
    products_with_photo: number;
    variants_with_photo: number;
    tiktok_items: number;
    shopee_items: number;
  };
}

export interface MarketplaceCatalogModelPhoto {
  model_id: string;
  sku: string;
  model_name: string;
  color: string;
  size: string;
  stock?: number;
  price?: number;
  image_url?: string;
  full_url?: string;
  dhash?: string;
  color_sig?: number[];
}

export interface MarketplaceCatalogMediaItem {
  channel: 'tiktok' | 'shopee';
  item_id: string;
  title: string;
  image_url: string;
  full_url?: string;
  dhash: string;
  color_sig: number[];
  models: MarketplaceCatalogModelPhoto[];
}

export interface MarketplacePhotoCatalog {
  items: MarketplaceCatalogMediaItem[];
  updated_at: string;
}

let bucketReadyPromise: Promise<boolean> | null = null;

export async function ensureProductImageBucket(supabase: SupabaseClient): Promise<boolean> {
  if (!bucketReadyPromise) {
    bucketReadyPromise = (async () => {
      try {
        const { data: existing } = await supabase.storage.getBucket(PRODUCT_IMAGE_BUCKET);
        if (existing) return true;
        const { error } = await supabase.storage.createBucket(PRODUCT_IMAGE_BUCKET, {
          public: true,
          fileSizeLimit: 5 * 1024 * 1024,
          allowedMimeTypes: ['image/webp', 'image/jpeg', 'image/png'],
        });
        if (error && !String(error.message || '').toLowerCase().includes('already exists')) {
          bucketReadyPromise = null;
          return false;
        }
        return true;
      } catch {
        bucketReadyPromise = null;
        return false;
      }
    })();
  }
  return bucketReadyPromise;
}

export async function uploadProductThumb(
  supabase: SupabaseClient,
  path: string,
  bytes: Uint8Array | Buffer,
  contentType = 'image/webp'
): Promise<string | null> {
  const ready = await ensureProductImageBucket(supabase);
  if (!ready) return null;
  const cleanPath = path.replace(/^\/+/, '');
  if (!cleanPath || cleanPath.includes('..') || cleanPath.includes('\\')) return null;
  const { error } = await supabase.storage
    .from(PRODUCT_IMAGE_BUCKET)
    .upload(cleanPath, bytes, {
      contentType,
      upsert: true,
      cacheControl: '31536000',
    });
  if (error) return null;
  const { data } = supabase.storage.from(PRODUCT_IMAGE_BUCKET).getPublicUrl(cleanPath);
  return data?.publicUrl || null;
}

export function emptyProductImagesMap(): ProductImagesMap {
  return {
    by_variant_id: {},
    by_product_id: {},
    by_mp_item: {},
    by_mp_model: {},
    updated_at: '',
    stats: {
      products_with_photo: 0,
      variants_with_photo: 0,
      tiktok_items: 0,
      shopee_items: 0,
    },
  };
}

export async function loadProductImagesMap(
  supabase: SupabaseClient
): Promise<ProductImagesMap> {
  return getOrComputeCached('product-images:map', 60_000, async () => {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', PRODUCT_IMAGES_MAP_KEY)
      .maybeSingle();
    if (!data?.value) return emptyProductImagesMap();
    try {
      const parsed =
        typeof data.value === 'string'
          ? (JSON.parse(data.value) as Partial<ProductImagesMap>)
          : (data.value as Partial<ProductImagesMap>);
      return {
        by_variant_id: parsed.by_variant_id || {},
        by_product_id: parsed.by_product_id || {},
        by_mp_item: parsed.by_mp_item || {},
        by_mp_model: parsed.by_mp_model || {},
        updated_at: parsed.updated_at || '',
        stats: parsed.stats || {
          products_with_photo: Object.keys(parsed.by_product_id || {}).length,
          variants_with_photo: Object.keys(parsed.by_variant_id || {}).length,
          tiktok_items: 0,
          shopee_items: 0,
        },
      };
    } catch {
      return emptyProductImagesMap();
    }
  });
}

function buildThumbIndexFromFullMap(map: ProductImagesMap): ProductThumbIndex {
  const v: Record<string, string> = {};
  const p: Record<string, string> = {};
  for (const [vid, ref] of Object.entries(map.by_variant_id || {})) {
    if (ref?.url) v[vid] = ref.url;
  }
  for (const [pid, ref] of Object.entries(map.by_product_id || {})) {
    if (ref?.url) p[pid] = ref.url;
  }
  return { v, p };
}

/**
 * Index thumbnail ringan (~150 KB, >12x lebih kecil dari `PRODUCT_IMAGES_MAP_V1` 2.18 MB!)
 * khusus untuk jalur hot-path seperti Dashboard, Daftar Pesanan, dan Stok.
 */
export async function loadProductThumbIndex(
  supabase: SupabaseClient
): Promise<ProductThumbIndex> {
  return getOrComputeCached('product-images:thumb-index', 300_000, async () => {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', PRODUCT_THUMB_INDEX_KEY)
      .maybeSingle();
    if (data?.value) {
      try {
        const parsed =
          typeof data.value === 'string'
            ? (JSON.parse(data.value) as Partial<ProductThumbIndex>)
            : (data.value as Partial<ProductThumbIndex>);
        if (parsed && typeof parsed.v === 'object' && typeof parsed.p === 'object') {
          return { v: parsed.v || {}, p: parsed.p || {} };
        }
      } catch {
        // fallback ke full map
      }
    }
    const full = await loadProductImagesMap(supabase);
    const idx = buildThumbIndexFromFullMap(full);
    if (Object.keys(idx.v).length > 0 || Object.keys(idx.p).length > 0) {
      void supabase
        .from('app_settings')
        .upsert(
          {
            key: PRODUCT_THUMB_INDEX_KEY,
            value: JSON.stringify(idx),
            updated_at: new Date().toISOString(),
          },
          { onConflict: 'key' }
        )
        .then(() => undefined, () => undefined);
    }
    return idx;
  });
}

export async function saveProductImagesMap(
  supabase: SupabaseClient,
  map: ProductImagesMap
): Promise<void> {
  const nowIso = new Date().toISOString();
  const thumbIdx = buildThumbIndexFromFullMap(map);
  await Promise.all([
    supabase.from('app_settings').upsert(
      {
        key: PRODUCT_IMAGES_MAP_KEY,
        value: JSON.stringify(map),
        updated_at: nowIso,
      },
      { onConflict: 'key' }
    ),
    supabase.from('app_settings').upsert(
      {
        key: PRODUCT_THUMB_INDEX_KEY,
        value: JSON.stringify(thumbIdx),
        updated_at: nowIso,
      },
      { onConflict: 'key' }
    ),
  ]);
  invalidateServerCache('product-images:');
  invalidateServerCache('produk:');
  invalidateServerCache('stock:');
  invalidateServerCache('integrasi:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('seller-center:');
}

export async function loadMarketplacePhotoCatalog(
  supabase: SupabaseClient
): Promise<MarketplacePhotoCatalog> {
  return getOrComputeCached('product-images:catalog', 60_000, async () => {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', MARKETPLACE_PHOTO_CATALOG_KEY)
      .maybeSingle();
    if (!data?.value) return { items: [], updated_at: '' };
    try {
      const parsed =
        typeof data.value === 'string'
          ? (JSON.parse(data.value) as Partial<MarketplacePhotoCatalog>)
          : (data.value as Partial<MarketplacePhotoCatalog>);
      return {
        items: Array.isArray(parsed.items) ? parsed.items : [],
        updated_at: parsed.updated_at || '',
      };
    } catch {
      return { items: [], updated_at: '' };
    }
  });
}

export async function saveMarketplacePhotoCatalog(
  supabase: SupabaseClient,
  catalog: MarketplacePhotoCatalog
): Promise<void> {
  await supabase.from('app_settings').upsert(
    {
      key: MARKETPLACE_PHOTO_CATALOG_KEY,
      value: JSON.stringify(catalog),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  );
  invalidateServerCache('product-images:');
}
