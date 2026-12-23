import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from './supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from './server-ttl-cache';

export const LIVE_CATALOG_STATUS_KEY = 'LIVE_CATALOG_STATUS_V1';

export type VariantArchiveReason = 'live' | 'habis' | 'tidak_live' | 'arsip_manual';

export interface LiveCatalogSnapshot {
  version: 1;
  updated_at: string;
  tiktok_synced_at?: string;
  shopee_synced_at?: string;
  tiktok_live_item_ids: string[];
  shopee_live_item_ids: string[];
  tiktok_stock_by_variant: Record<string, number>;
  shopee_stock_by_variant: Record<string, number>;
  manual_active_product_ids: string[];
  manual_archived_product_ids: string[];
  stats: {
    live_products: number;
    archived_products: number;
    live_variants: number;
    archived_variants: number;
    habis_variants: number;
    tidak_live_variants: number;
  };
}

export function emptyLiveCatalogSnapshot(): LiveCatalogSnapshot {
  return {
    version: 1,
    updated_at: '',
    tiktok_live_item_ids: [],
    shopee_live_item_ids: [],
    tiktok_stock_by_variant: {},
    shopee_stock_by_variant: {},
    manual_active_product_ids: [],
    manual_archived_product_ids: [],
    stats: {
      live_products: 0,
      archived_products: 0,
      live_variants: 0,
      archived_variants: 0,
      habis_variants: 0,
      tidak_live_variants: 0,
    },
  };
}

export async function loadLiveCatalogSnapshot(
  supabase: SupabaseClient
): Promise<LiveCatalogSnapshot> {
  return getOrComputeCached('live-catalog:snapshot', 60_000, async () => {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', LIVE_CATALOG_STATUS_KEY)
      .maybeSingle();
    if (!data?.value) return emptyLiveCatalogSnapshot();
    try {
      const parsed =
        typeof data.value === 'string'
          ? (JSON.parse(data.value) as Partial<LiveCatalogSnapshot>)
          : (data.value as Partial<LiveCatalogSnapshot>);
      return {
        version: 1,
        updated_at: parsed.updated_at || '',
        tiktok_synced_at: parsed.tiktok_synced_at,
        shopee_synced_at: parsed.shopee_synced_at,
        tiktok_live_item_ids: Array.isArray(parsed.tiktok_live_item_ids)
          ? parsed.tiktok_live_item_ids
          : [],
        shopee_live_item_ids: Array.isArray(parsed.shopee_live_item_ids)
          ? parsed.shopee_live_item_ids
          : [],
        tiktok_stock_by_variant: parsed.tiktok_stock_by_variant || {},
        shopee_stock_by_variant: parsed.shopee_stock_by_variant || {},
        manual_active_product_ids: Array.isArray(parsed.manual_active_product_ids)
          ? parsed.manual_active_product_ids
          : [],
        manual_archived_product_ids: Array.isArray(parsed.manual_archived_product_ids)
          ? parsed.manual_archived_product_ids
          : [],
        stats: parsed.stats || emptyLiveCatalogSnapshot().stats,
      };
    } catch {
      return emptyLiveCatalogSnapshot();
    }
  });
}

export async function saveLiveCatalogSnapshot(
  supabase: SupabaseClient,
  snapshot: LiveCatalogSnapshot
): Promise<void> {
  await supabase.from('app_settings').upsert(
    {
      key: LIVE_CATALOG_STATUS_KEY,
      value: JSON.stringify(snapshot),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  );
  invalidateServerCache('live-catalog:');
  invalidateServerCache('produk:');
  invalidateServerCache('stock:');
}

export interface VariantLiveClassification {
  is_active: boolean;
  is_live_marketplace: boolean;
  archive_reason: VariantArchiveReason;
  tiktok_live_stock: number | null;
  shopee_live_stock: number | null;
}

export function classifyVariantLiveStatus(params: {
  variantId: string;
  productId: string;
  stockQty: number;
  productIsActive: boolean;
  createdAt?: string | null;
  snapshot: LiveCatalogSnapshot;
}): VariantLiveClassification {
  const { variantId, productId, stockQty, productIsActive, createdAt, snapshot } = params;
  const hasSnapshot = Boolean(snapshot.updated_at);
  const ttHas = Object.prototype.hasOwnProperty.call(
    snapshot.tiktok_stock_by_variant,
    variantId
  );
  const shHas = Object.prototype.hasOwnProperty.call(
    snapshot.shopee_stock_by_variant,
    variantId
  );
  const ttStock = ttHas ? Number(snapshot.tiktok_stock_by_variant[variantId] ?? 0) : null;
  const shStock = shHas ? Number(snapshot.shopee_stock_by_variant[variantId] ?? 0) : null;

  const isManualArchived = snapshot.manual_archived_product_ids.includes(productId);
  const isManualActive = snapshot.manual_active_product_ids.includes(productId);

  if (isManualArchived) {
    return {
      is_active: false,
      is_live_marketplace: false,
      archive_reason: 'arsip_manual',
      tiktok_live_stock: ttStock,
      shopee_live_stock: shStock,
    };
  }

  if (isManualActive && productIsActive) {
    return {
      is_active: true,
      is_live_marketplace: true,
      archive_reason: 'live',
      tiktok_live_stock: ttStock,
      shopee_live_stock: shStock,
    };
  }

  if (!hasSnapshot) {
    // Fallback sebelum sinkronisasi katalog live pertama dijalankan
    const live = productIsActive && stockQty > 0;
    return {
      is_active: productIsActive,
      is_live_marketplace: live,
      archive_reason: live ? 'live' : stockQty <= 0 ? 'habis' : 'tidak_live',
      tiktok_live_stock: ttStock,
      shopee_live_stock: shStock,
    };
  }

  if (!productIsActive) {
    return {
      is_active: false,
      is_live_marketplace: false,
      archive_reason: ttHas || shHas ? 'habis' : 'tidak_live',
      tiktok_live_stock: ttStock,
      shopee_live_stock: shStock,
    };
  }

  // Produk aktif di DB — cek status stok live varian di TikTok ACTIVATE / Shopee NORMAL
  if ((ttStock ?? 0) > 0 || (shStock ?? 0) > 0) {
    return {
      is_active: true,
      is_live_marketplace: true,
      archive_reason: 'live',
      tiktok_live_stock: ttStock,
      shopee_live_stock: shStock,
    };
  }

  if (ttHas || shHas) {
    return {
      is_active: true,
      is_live_marketplace: false,
      archive_reason: 'habis',
      tiktok_live_stock: ttStock,
      shopee_live_stock: shStock,
    };
  }

  // Produk/varian yang baru ditambahkan manual oleh Owner setelah sync terakhir
  if (createdAt && createdAt > snapshot.updated_at && stockQty > 0) {
    return {
      is_active: true,
      is_live_marketplace: true,
      archive_reason: 'live',
      tiktok_live_stock: ttStock,
      shopee_live_stock: shStock,
    };
  }

  return {
    is_active: productIsActive,
    is_live_marketplace: false,
    archive_reason: 'tidak_live',
    tiktok_live_stock: ttStock,
    shopee_live_stock: shStock,
  };
}

export interface ReconcileLiveArchiveSummary {
  live_products: number;
  archived_products: number;
  newly_archived_products: number;
  newly_activated_products: number;
  live_variants: number;
  archived_variants: number;
  habis_variants: number;
  tidak_live_variants: number;
}

/**
 * Sinkronisasi status `products.is_active` di Supabase berdasarkan daftar produk LIVE aktual
 * dari TikTok Shop (`ACTIVATE`) & Shopee (`NORMAL`):
 * - Produk yang punya >= 1 varian LIVE di TikTok atau Shopee dengan stok > 0 -> `is_active = true` (Live)
 * - Produk yang semua variannya habis (stok 0) atau tidak lagi live di marketplace -> `is_active = false` (Arsip)
 * Tidak menghapus data apapun agar riwayat pesanan, retur & HPP tetap 100% utuh!
 */
export async function reconcileLiveArchiveCatalog(
  supabase: SupabaseClient,
  update: {
    tiktok?: { itemIds: string[]; stockByVariant: Record<string, number> } | null;
    shopee?: { itemIds: string[]; stockByVariant: Record<string, number> } | null;
  }
): Promise<ReconcileLiveArchiveSummary> {
  const prev = await loadLiveCatalogSnapshot(supabase);
  const nowIso = new Date().toISOString();

  const next: LiveCatalogSnapshot = {
    ...prev,
    version: 1,
    updated_at: nowIso,
    tiktok_synced_at: update.tiktok ? nowIso : prev.tiktok_synced_at,
    shopee_synced_at: update.shopee ? nowIso : prev.shopee_synced_at,
    tiktok_live_item_ids: update.tiktok
      ? Array.from(new Set(update.tiktok.itemIds))
      : prev.tiktok_live_item_ids,
    shopee_live_item_ids: update.shopee
      ? Array.from(new Set(update.shopee.itemIds))
      : prev.shopee_live_item_ids,
    tiktok_stock_by_variant: update.tiktok
      ? { ...update.tiktok.stockByVariant }
      : prev.tiktok_stock_by_variant,
    shopee_stock_by_variant: update.shopee
      ? { ...update.shopee.stockByVariant }
      : prev.shopee_stock_by_variant,
    manual_active_product_ids: prev.manual_active_product_ids || [],
    manual_archived_product_ids: prev.manual_archived_product_ids || [],
    stats: prev.stats,
  };

  const [{ data: products }, { data: variants }] = await Promise.all([
    fetchAllRows<{ id: string; is_active: boolean | null }>((from, to) =>
      supabase.from('products').select('id, is_active').order('id', { ascending: true }).range(from, to)
    ),
    fetchAllRows<{ id: string; product_id: string }>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, product_id')
        .order('id', { ascending: true })
        .range(from, to)
    ),
  ]);

  const variantsByProduct = new Map<string, string[]>();
  for (const v of variants) {
    const pid = String(v.product_id);
    if (!variantsByProduct.has(pid)) variantsByProduct.set(pid, []);
    variantsByProduct.get(pid)!.push(String(v.id));
  }

  const manualActiveSet = new Set(next.manual_active_product_ids);
  const manualArchivedSet = new Set(next.manual_archived_product_ids);

  const toActivate: string[] = [];
  const toArchive: string[] = [];
  let liveProducts = 0;
  let archivedProducts = 0;
  let liveVariants = 0;
  let archivedVariants = 0;
  let habisVariants = 0;
  let tidakLiveVariants = 0;

  for (const p of products) {
    const pid = String(p.id);
    const curActive = p.is_active !== false;
    const vids = variantsByProduct.get(pid) ?? [];

    let hasAnyLiveVariant = false;
    for (const vid of vids) {
      const ttVal = next.tiktok_stock_by_variant[vid];
      const shVal = next.shopee_stock_by_variant[vid];
      if ((ttVal ?? 0) > 0 || (shVal ?? 0) > 0) {
        hasAnyLiveVariant = true;
      }
    }

    let targetActive: boolean;
    if (manualArchivedSet.has(pid)) {
      targetActive = false;
    } else if (manualActiveSet.has(pid)) {
      targetActive = true;
    } else {
      targetActive = hasAnyLiveVariant;
    }

    if (targetActive) {
      liveProducts += 1;
      if (!curActive) toActivate.push(pid);
    } else {
      archivedProducts += 1;
      if (curActive) toArchive.push(pid);
    }

    for (const vid of vids) {
      const ttHas = Object.prototype.hasOwnProperty.call(next.tiktok_stock_by_variant, vid);
      const shHas = Object.prototype.hasOwnProperty.call(next.shopee_stock_by_variant, vid);
      const ttVal = ttHas ? Number(next.tiktok_stock_by_variant[vid] ?? 0) : 0;
      const shVal = shHas ? Number(next.shopee_stock_by_variant[vid] ?? 0) : 0;
      const isVarLive =
        targetActive && (manualActiveSet.has(pid) || ttVal > 0 || shVal > 0);
      if (isVarLive) {
        liveVariants += 1;
      } else {
        archivedVariants += 1;
        if (ttHas || shHas) habisVariants += 1;
        else tidakLiveVariants += 1;
      }
    }
  }

  for (let i = 0; i < toActivate.length; i += 200) {
    await supabase
      .from('products')
      .update({ is_active: true })
      .in('id', toActivate.slice(i, i + 200));
  }
  for (let i = 0; i < toArchive.length; i += 200) {
    await supabase
      .from('products')
      .update({ is_active: false })
      .in('id', toArchive.slice(i, i + 200));
  }

  next.stats = {
    live_products: liveProducts,
    archived_products: archivedProducts,
    live_variants: liveVariants,
    archived_variants: archivedVariants,
    habis_variants: habisVariants,
    tidak_live_variants: tidakLiveVariants,
  };

  await saveLiveCatalogSnapshot(supabase, next);

  return {
    live_products: liveProducts,
    archived_products: archivedProducts,
    newly_archived_products: toArchive.length,
    newly_activated_products: toActivate.length,
    live_variants: liveVariants,
    archived_variants: archivedVariants,
    habis_variants: habisVariants,
    tidak_live_variants: tidakLiveVariants,
  };
}

/**
 * Override manual Owner untuk mengarsipkan atau mengaktifkan kembali 1+ produk dari halaman Master Produk.
 */
export async function setManualProductArchiveStatus(
  supabase: SupabaseClient,
  productIds: string[],
  isActive: boolean
): Promise<number> {
  const uniqueIds = Array.from(new Set(productIds.filter(Boolean)));
  if (uniqueIds.length === 0) return 0;

  for (let i = 0; i < uniqueIds.length; i += 200) {
    await supabase
      .from('products')
      .update({ is_active: isActive })
      .in('id', uniqueIds.slice(i, i + 200));
  }

  const snap = await loadLiveCatalogSnapshot(supabase);
  const activeSet = new Set(snap.manual_active_product_ids);
  const archivedSet = new Set(snap.manual_archived_product_ids);
  for (const pid of uniqueIds) {
    if (isActive) {
      archivedSet.delete(pid);
      activeSet.add(pid);
    } else {
      activeSet.delete(pid);
      archivedSet.add(pid);
    }
  }
  snap.manual_active_product_ids = Array.from(activeSet);
  snap.manual_archived_product_ids = Array.from(archivedSet);
  await saveLiveCatalogSnapshot(supabase, snap);

  return uniqueIds.length;
}
