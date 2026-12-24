import type { SupabaseClient } from '@supabase/supabase-js';
import { getOrComputeCached, invalidateServerCache } from './server-ttl-cache';
import { fetchAllRows } from './supabase-paginate';
import {
  fetchShopeeItemBaseInfo,
  fetchShopeeItemListPage,
  fetchShopeeModelList,
  fetchTikTokProductDetail,
  fetchTikTokProductsPage,
  type MarketplaceStoreRecord,
} from './marketplace-connectors';
import { ensureFreshTikTokStore } from './tiktok-order-sync';
import { ensureFreshShopeeStore } from './shopee-order-sync';
import {
  loadMarketplacePhotoCatalog,
  type MarketplaceCatalogMediaItem,
} from './product-image-store';

export const MP_DIRECT_CATALOG_TIKTOK_KEY = 'MP_DIRECT_CATALOG_TIKTOK_V1';
export const MP_DIRECT_CATALOG_SHOPEE_KEY = 'MP_DIRECT_CATALOG_SHOPEE_V1';
export const MP_DIRECT_OVERRIDES_KEY = 'MP_DIRECT_OVERRIDES_V1';

export type DirectMpChannel = 'tiktok' | 'shopee';
export type DirectMpArchiveReason = 'live' | 'habis' | 'tidak_live' | 'arsip_manual';

/**
 * Representasi ringkas yang disimpan di app_settings per channel marketplace
 * (100% langsung mengikuti produk, variasi, SKU, harga, stok & foto asli MP tersebut,
 * tanpa cross-matching / penyamaan SKU lintas marketplace).
 */
export interface StoredMpCatalogEntry {
  id: string; // `${channel}:${item_id}:${model_id}`
  item_id: string;
  model_id: string;
  product_name: string;
  seller_sku: string;
  variant_name: string;
  color: string;
  size: string;
  category: string;
  marketplace_status: string; // 'ACTIVATE' | 'NORMAL' | 'INACTIVE'
  stock_qty: number;
  price: number;
  original_price: number;
  image_url: string | null;
  full_image_url: string | null;
}

export interface StoredMpChannelCatalog {
  version: 1;
  channel: DirectMpChannel;
  store_id: string;
  store_name: string;
  synced_at: string;
  total_products: number;
  total_variants: number;
  items: StoredMpCatalogEntry[];
}

export interface MpDirectOverrideEntry {
  hpp?: number;
  packing_cost?: number;
  min_stock_alert?: number;
  rack_location?: string;
  category?: string;
  manual_archived?: boolean;
  updated_at?: string;
}

export interface MpDirectOverridesStore {
  version: 1;
  updated_at: string;
  by_id: Record<string, MpDirectOverrideEntry>;
}

export interface DirectMpVariantRow extends StoredMpCatalogEntry {
  channel: DirectMpChannel;
  store_id: string;
  store_name: string;
  synced_at: string;
  hpp: number;
  packing_cost: number;
  min_stock_alert: number;
  rack_location: string;
  manual_archived: boolean;
  is_live_marketplace: boolean;
  archive_reason: DirectMpArchiveReason;
}

export interface DirectMpPullResult {
  ok: boolean;
  channel: DirectMpChannel;
  store_name: string;
  products_fetched: number;
  variants_fetched: number;
  live_products: number;
  live_variants: number;
  habis_variants: number;
  hpp_carried_over: number;
  synced_at: string;
  error?: string;
}

export function makeDirectMpId(
  channel: DirectMpChannel,
  itemId: string,
  modelId: string
): string {
  return `${channel}:${String(itemId).trim()}:${String(modelId || '0').trim() || '0'}`;
}

function deriveCategoryFromTitle(title: string): string {
  const t = String(title || '').toLowerCase();
  if (/selimut|bedong|sleepsack|bayi/.test(t)) return 'Selimut Bayi';
  if (/one\s*set|setelan/.test(t)) return 'One Set';
  if (/celana|kulot|baggy|jogger|jeans|cargo/.test(t)) return 'Celana';
  if (/kaos|t-shirt|tshirt|crop\s*top|tee/.test(t)) return 'Kaos';
  if (/jaket|jacket|coat|vest|rompi|cardigan|blazer/.test(t)) return 'Outerwear';
  if (/hoodie|sweater|crewneck|halfzip|zipper|sherpa|fleece/.test(t)) return 'Sweater & Hoodie';
  return 'Fashion';
}

function splitColorSize(rawVariant: string): { color: string; size: string; normalized: string } {
  const clean = String(rawVariant || '')
    .trim()
    .replace(/,\s*/g, ', ');
  if (!clean) return { color: '-', size: 'All Size', normalized: '' };
  const parts = clean
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    const a = parts[0];
    const b = parts.slice(1).join(' ');
    const isSize = (s: string) =>
      /^(XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL|S\/M|M\/L|L\/XL|XL\/XXL|ALL\s*SIZE|ALLSIZE|\d{1,2}\s*-\s*\d{1,2}\s*(TH|THN|TAHUN)?)$/i.test(
        s.trim()
      );
    if (isSize(a) && !isSize(b)) {
      return { color: b, size: a, normalized: clean };
    }
    return { color: a, size: b, normalized: clean };
  }
  return { color: parts[0] || '-', size: '-', normalized: clean };
}

function extractTikTokSkuAttrs(salesAttrs: unknown): {
  color: string;
  size: string;
  variant_name: string;
  sku_img: string | null;
} {
  if (!Array.isArray(salesAttrs) || salesAttrs.length === 0) {
    return { color: '-', size: 'All Size', variant_name: '', sku_img: null };
  }
  let colorVal = '';
  let sizeVal = '';
  let skuImg: string | null = null;
  const leftovers: string[] = [];

  for (const attr of salesAttrs as Array<Record<string, unknown>>) {
    const name = String(attr.name || '').toLowerCase();
    const val = String(attr.value_name || '').trim();
    const imgObj = attr.sku_img as { urls?: string[]; thumb_urls?: string[] } | undefined;
    if (!skuImg && imgObj) {
      skuImg = imgObj.thumb_urls?.[0] || imgObj.urls?.[0] || null;
    }
    if (!val) continue;
    if (/warna|color|colour|motif|varian/.test(name) && !colorVal) {
      colorVal = val;
    } else if (/ukuran|size/.test(name) && !sizeVal) {
      sizeVal = val;
    } else {
      leftovers.push(val);
    }
  }
  if (!colorVal && leftovers.length > 0) colorVal = leftovers.shift() || '';
  if (!sizeVal && leftovers.length > 0) sizeVal = leftovers.shift() || '';
  const combined = [colorVal, sizeVal, ...leftovers].filter(Boolean).join(', ');
  return {
    color: colorVal || '-',
    size: sizeVal || '-',
    variant_name: combined,
    sku_img: skuImg,
  };
}

function extractShopeeStock(obj: Record<string, unknown>): number {
  const sv2 = (obj.stock_info_v2 ?? {}) as Record<string, unknown>;
  const summary = (sv2.summary_info ?? {}) as Record<string, unknown>;
  if (summary.total_available_stock !== undefined) {
    return Math.max(0, Math.floor(Number(summary.total_available_stock || 0)));
  }
  const sellerStock = Array.isArray(sv2.seller_stock)
    ? (sv2.seller_stock as Array<Record<string, unknown>>)
    : [];
  if (sellerStock.length > 0) {
    return sellerStock.reduce(
      (s, st) => s + Math.max(0, Math.floor(Number(st.stock || 0))),
      0
    );
  }
  return 0;
}

function extractShopeePrices(obj: Record<string, unknown>): {
  current: number;
  original: number;
} {
  const priceArr = Array.isArray(obj.price_info)
    ? (obj.price_info as Array<Record<string, unknown>>)
    : [];
  const first = priceArr[0];
  if (!first) return { current: 0, original: 0 };
  const orig = Math.max(0, Math.round(Number(first.original_price || first.current_price || 0)));
  const cur = Math.max(0, Math.round(Number(first.current_price || first.original_price || 0)));
  return { current: cur, original: orig };
}

function extractShopeeTierImage(
  tierVariation: Array<Record<string, unknown>>,
  tierIndex: unknown
): string | null {
  if (!Array.isArray(tierVariation) || !Array.isArray(tierIndex)) return null;
  for (let t = 0; t < tierVariation.length; t++) {
    const idx = Number(tierIndex[t]);
    if (!Number.isInteger(idx) || idx < 0) continue;
    const tv = tierVariation[t];
    const optList = Array.isArray(tv?.option_list)
      ? (tv.option_list as Array<Record<string, unknown>>)
      : [];
    const opt = optList[idx];
    const imgObj = opt?.image as { image_url?: string } | undefined;
    if (imgObj?.image_url) return String(imgObj.image_url);
  }
  return null;
}

function channelSettingKey(channel: DirectMpChannel): string {
  return channel === 'tiktok' ? MP_DIRECT_CATALOG_TIKTOK_KEY : MP_DIRECT_CATALOG_SHOPEE_KEY;
}

export function emptyChannelCatalog(channel: DirectMpChannel): StoredMpChannelCatalog {
  return {
    version: 1,
    channel,
    store_id: '',
    store_name: channel === 'tiktok' ? 'TikTok Shop' : 'Shopee',
    synced_at: '',
    total_products: 0,
    total_variants: 0,
    items: [],
  };
}

export async function loadChannelDirectCatalog(
  supabase: SupabaseClient,
  channel: DirectMpChannel
): Promise<StoredMpChannelCatalog> {
  return getOrComputeCached(`mp-direct:catalog:${channel}`, 30_000, async () => {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', channelSettingKey(channel))
      .maybeSingle();
    if (!data?.value) return emptyChannelCatalog(channel);
    try {
      const parsed =
        typeof data.value === 'string'
          ? (JSON.parse(data.value) as Partial<StoredMpChannelCatalog>)
          : (data.value as Partial<StoredMpChannelCatalog>);
      const items = Array.isArray(parsed.items) ? parsed.items : [];
      return {
        version: 1,
        channel,
        store_id: String(parsed.store_id || ''),
        store_name: String(
          parsed.store_name || (channel === 'tiktok' ? 'TikTok Shop' : 'Shopee')
        ),
        synced_at: String(parsed.synced_at || ''),
        total_products: Number(parsed.total_products || 0),
        total_variants: Number(parsed.total_variants || items.length),
        items,
      };
    } catch {
      return emptyChannelCatalog(channel);
    }
  });
}

export async function saveChannelDirectCatalog(
  supabase: SupabaseClient,
  catalog: StoredMpChannelCatalog
): Promise<void> {
  await supabase.from('app_settings').upsert(
    {
      key: channelSettingKey(catalog.channel),
      value: JSON.stringify(catalog),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  );
  invalidateServerCache('mp-direct:');
  invalidateServerCache('produk:');
  invalidateServerCache('sync:catalog:');
}

export async function loadMpDirectOverrides(
  supabase: SupabaseClient
): Promise<MpDirectOverridesStore> {
  return getOrComputeCached('mp-direct:overrides', 30_000, async () => {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', MP_DIRECT_OVERRIDES_KEY)
      .maybeSingle();
    if (!data?.value) {
      return { version: 1, updated_at: '', by_id: {} };
    }
    try {
      const parsed =
        typeof data.value === 'string'
          ? (JSON.parse(data.value) as Partial<MpDirectOverridesStore>)
          : (data.value as Partial<MpDirectOverridesStore>);
      return {
        version: 1,
        updated_at: String(parsed.updated_at || ''),
        by_id:
          parsed.by_id && typeof parsed.by_id === 'object'
            ? (parsed.by_id as Record<string, MpDirectOverrideEntry>)
            : {},
      };
    } catch {
      return { version: 1, updated_at: '', by_id: {} };
    }
  });
}

export async function saveMpDirectOverrides(
  supabase: SupabaseClient,
  store: MpDirectOverridesStore
): Promise<void> {
  store.updated_at = new Date().toISOString();
  await supabase.from('app_settings').upsert(
    {
      key: MP_DIRECT_OVERRIDES_KEY,
      value: JSON.stringify(store),
      updated_at: store.updated_at,
    },
    { onConflict: 'key' }
  );
  invalidateServerCache('mp-direct:');
  invalidateServerCache('produk:');
  invalidateServerCache('sync:catalog:');
}

export async function mergeMpDirectOverrides(
  supabase: SupabaseClient,
  patchById: Record<string, MpDirectOverrideEntry>
): Promise<void> {
  const keys = Object.keys(patchById);
  if (keys.length === 0) return;
  // Baca langsung versi terbaru dari DB (tanpa cache) agar tarik paralel TikTok + Shopee tidak saling menimpa!
  const { data } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', MP_DIRECT_OVERRIDES_KEY)
    .maybeSingle();
  const baseById: Record<string, MpDirectOverrideEntry> = {};
  if (data?.value) {
    try {
      const parsed =
        typeof data.value === 'string'
          ? (JSON.parse(data.value) as Partial<MpDirectOverridesStore>)
          : (data.value as Partial<MpDirectOverridesStore>);
      if (parsed.by_id && typeof parsed.by_id === 'object') {
        Object.assign(baseById, parsed.by_id);
      }
    } catch {
      // ignore
    }
  }
  for (const k of keys) {
    baseById[k] = {
      ...(baseById[k] || {}),
      ...patchById[k],
    };
  }
  await saveMpDirectOverrides(supabase, {
    version: 1,
    updated_at: new Date().toISOString(),
    by_id: baseById,
  });
}

/**
 * Muat peta HPP/Packing/Rak eksisting dari sku_mappings + product_variants
 * khusus untuk auto-prefill pertama kali (tidak pernah menimpa editan Owner yang sudah ada!).
 */
async function loadLegacyHppCarryoverMap(
  supabase: SupabaseClient,
  channel: DirectMpChannel
): Promise<{
  byItemModel: Map<string, { hpp: number; packing_cost: number; rack_location: string }>;
  bySkuUpper: Map<string, { hpp: number; packing_cost: number; rack_location: string }>;
}> {
  const [mapsRes, varsRes] = await Promise.all([
    fetchAllRows<{
      marketplace_item_id: string | null;
      marketplace_model_id: string | null;
      components: Array<{ variant_id?: string }> | null;
    }>(
      (from, to) =>
        supabase
          .from('sku_mappings')
          .select('marketplace_item_id, marketplace_model_id, components')
          .eq('channel', channel)
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000, concurrency: 2 }
    ),
    fetchAllRows<{
      id: string;
      sku: string;
      hpp: number | null;
      packing_cost: number | null;
      rack_location?: string | null;
    }>(
      (from, to) =>
        supabase
          .from('product_variants')
          .select('id, sku, hpp, packing_cost, rack_location')
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 5000, concurrency: 2 }
    ),
  ]);

  const varById = new Map<
    string,
    { hpp: number; packing_cost: number; rack_location: string }
  >();
  const bySkuUpper = new Map<
    string,
    { hpp: number; packing_cost: number; rack_location: string }
  >();

  for (const v of varsRes.data ?? []) {
    const rec = {
      hpp: Math.max(0, Number(v.hpp || 0)),
      packing_cost: Math.max(0, Number(v.packing_cost || 0)),
      rack_location: String(v.rack_location || '').trim(),
    };
    varById.set(String(v.id), rec);
    if (v.sku && (rec.hpp > 0 || rec.rack_location)) {
      bySkuUpper.set(String(v.sku).trim().toUpperCase(), rec);
    }
  }

  const byItemModel = new Map<
    string,
    { hpp: number; packing_cost: number; rack_location: string }
  >();
  for (const m of mapsRes.data ?? []) {
    if (!m.marketplace_item_id) continue;
    const comps = Array.isArray(m.components) ? m.components : [];
    const firstVarId = comps[0]?.variant_id ? String(comps[0].variant_id) : '';
    if (!firstVarId) continue;
    const rec = varById.get(firstVarId);
    if (!rec || (rec.hpp <= 0 && !rec.rack_location)) continue;
    const key = `${String(m.marketplace_item_id).trim()}:${String(m.marketplace_model_id || '0').trim() || '0'}`;
    if (!byItemModel.has(key)) byItemModel.set(key, rec);
  }

  return { byItemModel, bySkuUpper };
}

function buildPhotoCacheLookup(items: MarketplaceCatalogMediaItem[], channel: DirectMpChannel) {
  const byItem = new Map<string, { url: string; full_url?: string }>();
  const byModel = new Map<string, { url: string; full_url?: string }>();
  for (const it of items) {
    if (it.channel !== channel) continue;
    if (it.image_url) {
      byItem.set(String(it.item_id), { url: it.image_url, full_url: it.full_url || it.image_url });
    }
    for (const m of it.models ?? []) {
      if (m.model_id && m.image_url) {
        byModel.set(`${it.item_id}:${m.model_id}`, {
          url: m.image_url,
          full_url: m.full_url || m.image_url,
        });
      }
    }
  }
  return { byItem, byModel };
}

/**
 * Tarik langsung 100% katalog aktif TikTok Shop (`ACTIVATE`) per toko — TANPA cross-matching
 * ke Shopee atau ke SKU Master manual!
 */
export async function pullDirectTikTokCatalog(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord
): Promise<DirectMpPullResult> {
  const nowIso = new Date().toISOString();
  const ready = await ensureFreshTikTokStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      channel: 'tiktok',
      store_name: store.store_name,
      products_fetched: 0,
      variants_fetched: 0,
      live_products: 0,
      live_variants: 0,
      habis_variants: 0,
      hpp_carried_over: 0,
      synced_at: nowIso,
      error: ready.error,
    };
  }

  // 1. Ambil SEMUA ID produk ACTIVATE TikTok Shop (hingga 3.000 produk)
  const productIds: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 30; page++) {
    const res = await fetchTikTokProductsPage({
      store: ready.store,
      status: 'ACTIVATE',
      pageSize: 100,
      pageToken,
    });
    if (!res.ok) {
      return {
        ok: false,
        channel: 'tiktok',
        store_name: ready.store.store_name,
        products_fetched: productIds.length,
        variants_fetched: 0,
        live_products: 0,
        live_variants: 0,
        habis_variants: 0,
        hpp_carried_over: 0,
        synced_at: nowIso,
        error: res.error,
      };
    }
    for (const p of res.products) {
      const pid = String(p.id || '').trim();
      if (pid) productIds.push(pid);
    }
    if (!res.nextPageToken || res.products.length === 0) break;
    pageToken = res.nextPageToken;
  }

  const uniqueProductIds = Array.from(new Set(productIds));

  // 2. Muat cache foto, overrides eksisting, & legacy HPP carryover secara paralel
  const [photoCatalog, overrides, legacyHpp] = await Promise.all([
    loadMarketplacePhotoCatalog(supabase),
    loadMpDirectOverrides(supabase),
    loadLegacyHppCarryoverMap(supabase, 'tiktok'),
  ]);
  const photoLookup = buildPhotoCacheLookup(photoCatalog.items, 'tiktok');

  // 3. Tarik detail setiap produk secara paralel (wave 25)
  const detailedProducts: Array<Record<string, unknown>> = [];
  for (let i = 0; i < uniqueProductIds.length; i += 25) {
    const batch = uniqueProductIds.slice(i, i + 25);
    const settled = await Promise.all(
      batch.map(async (pid) => {
        try {
          const det = await fetchTikTokProductDetail({ store: ready.store, productId: pid });
          return det.ok && det.product ? det.product : null;
        } catch {
          return null;
        }
      })
    );
    for (const prod of settled) {
      if (prod) detailedProducts.push(prod);
    }
  }

  const entries: StoredMpCatalogEntry[] = [];
  const liveProductSet = new Set<string>();
  let liveVariants = 0;
  let habisVariants = 0;
  let hppCarriedOver = 0;
  const overridePatches: Record<string, MpDirectOverrideEntry> = {};

  for (const prod of detailedProducts) {
    const itemId = String(prod.id || '').trim();
    if (!itemId) continue;
    const title = String(prod.title || 'Produk TikTok').trim();
    const category = deriveCategoryFromTitle(title);
    const status = String(prod.status || 'ACTIVATE').toUpperCase();
    const mainImgs = Array.isArray(prod.main_images)
      ? (prod.main_images as Array<{ urls?: string[]; thumb_urls?: string[] }>)
      : [];
    const liveMainFull = mainImgs[0]?.urls?.[0] || mainImgs[0]?.thumb_urls?.[0] || null;
    const liveMainThumb = mainImgs[0]?.thumb_urls?.[0] || liveMainFull;
    const cachedItemPhoto = photoLookup.byItem.get(itemId);

    const skus = Array.isArray(prod.skus) ? (prod.skus as Array<Record<string, unknown>>) : [];
    const skuList = skus.length > 0 ? skus : [{ id: '0', seller_sku: '', sales_attributes: [], inventory: [], price: {} }];

    for (const sku of skuList) {
      const modelId = String(sku.id || '0').trim() || '0';
      const sellerSku = String(sku.seller_sku || '').trim();
      const attrs = extractTikTokSkuAttrs(sku.sales_attributes);

      const invList = Array.isArray(sku.inventory)
        ? (sku.inventory as Array<Record<string, unknown>>)
        : [];
      const stockQty = invList.reduce(
        (sum, inv) => sum + Math.max(0, Math.floor(Number(inv.quantity || 0))),
        0
      );

      const priceObj = (sku.price ?? {}) as Record<string, unknown>;
      const salePrice = Math.max(
        0,
        Math.round(Number(priceObj.sale_price || priceObj.tax_exclusive_price || 0))
      );
      const origPrice = Math.max(
        salePrice,
        Math.round(Number(priceObj.original_price || priceObj.tax_exclusive_price || salePrice))
      );

      const cachedModPhoto = photoLookup.byModel.get(`${itemId}:${modelId}`);
      const imageUrl =
        cachedModPhoto?.url ||
        attrs.sku_img ||
        cachedItemPhoto?.url ||
        liveMainThumb ||
        null;
      const fullImageUrl =
        cachedModPhoto?.full_url ||
        attrs.sku_img ||
        cachedItemPhoto?.full_url ||
        liveMainFull ||
        imageUrl;

      const id = makeDirectMpId('tiktok', itemId, modelId);
      entries.push({
        id,
        item_id: itemId,
        model_id: modelId,
        product_name: title,
        seller_sku: sellerSku,
        variant_name: attrs.variant_name,
        color: attrs.color,
        size: attrs.size,
        category,
        marketplace_status: status,
        stock_qty: stockQty,
        price: salePrice,
        original_price: origPrice,
        image_url: imageUrl,
        full_image_url: fullImageUrl,
      });

      if (stockQty > 0) {
        liveProductSet.add(itemId);
        liveVariants += 1;
      } else {
        habisVariants += 1;
      }

      // Auto-carryover HPP & Lokasi Rak dari mapping lama hanya jika belum pernah diisi di overrides
      const curOv = overrides.by_id[id];
      if (!curOv || (curOv.hpp === undefined && !curOv.rack_location)) {
        const legacy =
          legacyHpp.byItemModel.get(`${itemId}:${modelId}`) ||
          (sellerSku ? legacyHpp.bySkuUpper.get(sellerSku.toUpperCase()) : undefined);
        if (legacy && (legacy.hpp > 0 || legacy.rack_location)) {
          overridePatches[id] = {
            ...(curOv || {}),
            ...(curOv?.hpp === undefined && legacy.hpp > 0 ? { hpp: legacy.hpp } : {}),
            ...(curOv?.packing_cost === undefined && legacy.packing_cost > 0
              ? { packing_cost: legacy.packing_cost }
              : {}),
            ...(!curOv?.rack_location && legacy.rack_location
              ? { rack_location: legacy.rack_location }
              : {}),
            updated_at: nowIso,
          };
          if (legacy.hpp > 0) hppCarriedOver += 1;
        }
      }
    }
  }

  const catalog: StoredMpChannelCatalog = {
    version: 1,
    channel: 'tiktok',
    store_id: ready.store.id,
    store_name: ready.store.store_name,
    synced_at: nowIso,
    total_products: detailedProducts.length,
    total_variants: entries.length,
    items: entries,
  };

  await Promise.all([
    saveChannelDirectCatalog(supabase, catalog),
    Object.keys(overridePatches).length > 0
      ? mergeMpDirectOverrides(supabase, overridePatches)
      : Promise.resolve(),
  ]);

  return {
    ok: true,
    channel: 'tiktok',
    store_name: ready.store.store_name,
    products_fetched: detailedProducts.length,
    variants_fetched: entries.length,
    live_products: liveProductSet.size,
    live_variants: liveVariants,
    habis_variants: habisVariants,
    hpp_carried_over: hppCarriedOver,
    synced_at: nowIso,
  };
}

/**
 * Tarik langsung 100% katalog aktif Shopee (`NORMAL`) per toko — TANPA cross-matching
 * ke TikTok atau ke SKU Master manual!
 */
export async function pullDirectShopeeCatalog(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  maxItems = 2500
): Promise<DirectMpPullResult> {
  const nowIso = new Date().toISOString();
  const ready = await ensureFreshShopeeStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      channel: 'shopee',
      store_name: store.store_name,
      products_fetched: 0,
      variants_fetched: 0,
      live_products: 0,
      live_variants: 0,
      habis_variants: 0,
      hpp_carried_over: 0,
      synced_at: nowIso,
      error: ready.error,
    };
  }

  // 1. Ambil SEMUA item_id aktif Shopee (`NORMAL`) hingga 2.500 produk
  const allItemIds: number[] = [];
  let offset = 0;
  for (let page = 0; page < 30; page++) {
    const res = await fetchShopeeItemListPage({
      store: ready.store,
      offset,
      pageSize: 100,
      itemStatus: 'NORMAL',
    });
    if (!res.ok) {
      return {
        ok: false,
        channel: 'shopee',
        store_name: ready.store.store_name,
        products_fetched: allItemIds.length,
        variants_fetched: 0,
        live_products: 0,
        live_variants: 0,
        habis_variants: 0,
        hpp_carried_over: 0,
        synced_at: nowIso,
        error: res.error,
      };
    }
    allItemIds.push(...res.itemIds);
    if (!res.hasNextPage || res.itemIds.length === 0 || allItemIds.length >= maxItems) break;
    offset = res.nextOffset;
  }

  const uniqueItemIds = Array.from(new Set(allItemIds)).slice(0, maxItems);

  // 2. Tarik info dasar item (waves of 4×50 = 200 items/wave) + cache foto + overrides + legacy HPP secara paralel
  const [baseItems, photoCatalog, overrides, legacyHpp] = await Promise.all([
    (async () => {
      const chunks: number[][] = [];
      for (let i = 0; i < uniqueItemIds.length; i += 50) {
        chunks.push(uniqueItemIds.slice(i, i + 50));
      }
      const out: Array<Record<string, unknown>> = [];
      for (let i = 0; i < chunks.length; i += 4) {
        const wave = await Promise.all(
          chunks.slice(i, i + 4).map((ch) =>
            fetchShopeeItemBaseInfo({ store: ready.store, itemIdList: ch })
          )
        );
        for (const r of wave) {
          if (r.ok) out.push(...r.items);
        }
      }
      return out;
    })(),
    loadMarketplacePhotoCatalog(supabase),
    loadMpDirectOverrides(supabase),
    loadLegacyHppCarryoverMap(supabase, 'shopee'),
  ]);
  const photoLookup = buildPhotoCacheLookup(photoCatalog.items, 'shopee');

  // 3. Tarik daftar model + tier_variation (untuk foto warna!) untuk item ber-variasi (wave 25)
  const itemsWithModel = baseItems.filter((it) => Boolean(it.has_model));
  const modelDataByItemId = new Map<
    number,
    { models: Array<Record<string, unknown>>; tier_variation: Array<Record<string, unknown>> }
  >();

  for (let i = 0; i < itemsWithModel.length; i += 25) {
    const batch = itemsWithModel.slice(i, i + 25);
    const settled = await Promise.all(
      batch.map(async (it) => {
        const iid = Number(it.item_id || 0);
        if (!iid) return null;
        try {
          const mRes = await fetchShopeeModelList({ store: ready.store, itemId: iid });
          return mRes.ok
            ? { iid, models: mRes.models, tier_variation: mRes.tier_variation }
            : null;
        } catch {
          return null;
        }
      })
    );
    for (const s of settled) {
      if (s && s.models.length > 0) {
        modelDataByItemId.set(s.iid, {
          models: s.models,
          tier_variation: s.tier_variation,
        });
      }
    }
  }

  const entries: StoredMpCatalogEntry[] = [];
  const liveProductSet = new Set<string>();
  let liveVariants = 0;
  let habisVariants = 0;
  let hppCarriedOver = 0;
  const overridePatches: Record<string, MpDirectOverrideEntry> = {};

  for (const item of baseItems) {
    const itemIdNum = Number(item.item_id || 0);
    if (!itemIdNum) continue;
    const itemId = String(itemIdNum);
    const itemName = String(item.item_name || 'Produk Shopee').trim();
    const itemSku = String(item.item_sku || '').trim();
    const itemStatus = String(item.item_status || 'NORMAL').toUpperCase();
    const category = deriveCategoryFromTitle(itemName);

    const imgObj = item.image as { image_url_list?: string[] } | undefined;
    const liveItemImg = imgObj?.image_url_list?.[0] || null;
    const cachedItemPhoto = photoLookup.byItem.get(itemId);

    const modelData = modelDataByItemId.get(itemIdNum);
    const itemPrices = extractShopeePrices(item);

    const units =
      modelData && modelData.models.length > 0
        ? modelData.models.map((m) => {
            const mp = extractShopeePrices(m);
            const tierImg = extractShopeeTierImage(modelData.tier_variation, m.tier_index);
            return {
              modelId: String(m.model_id || '0').trim() || '0',
              modelName: String(m.model_name || '').trim(),
              sellerSku: String(m.model_sku || itemSku || '').trim(),
              stockQty: extractShopeeStock(m),
              price: mp.current || itemPrices.current,
              originalPrice: mp.original || itemPrices.original,
              liveImg: tierImg || liveItemImg,
            };
          })
        : [
            {
              modelId: '0',
              modelName: '',
              sellerSku: itemSku,
              stockQty: extractShopeeStock(item),
              price: itemPrices.current,
              originalPrice: itemPrices.original,
              liveImg: liveItemImg,
            },
          ];

    for (const u of units) {
      const cs = splitColorSize(u.modelName);
      const cachedModPhoto = photoLookup.byModel.get(`${itemId}:${u.modelId}`);
      const imageUrl =
        cachedModPhoto?.url || u.liveImg || cachedItemPhoto?.url || liveItemImg || null;
      const fullImageUrl =
        cachedModPhoto?.full_url || u.liveImg || cachedItemPhoto?.full_url || liveItemImg || imageUrl;

      const id = makeDirectMpId('shopee', itemId, u.modelId);
      entries.push({
        id,
        item_id: itemId,
        model_id: u.modelId,
        product_name: itemName,
        seller_sku: u.sellerSku,
        variant_name: cs.normalized,
        color: cs.color,
        size: cs.size,
        category,
        marketplace_status: itemStatus,
        stock_qty: u.stockQty,
        price: u.price,
        original_price: u.originalPrice,
        image_url: imageUrl,
        full_image_url: fullImageUrl,
      });

      if (u.stockQty > 0) {
        liveProductSet.add(itemId);
        liveVariants += 1;
      } else {
        habisVariants += 1;
      }

      const curOv = overrides.by_id[id];
      if (!curOv || (curOv.hpp === undefined && !curOv.rack_location)) {
        const legacy =
          legacyHpp.byItemModel.get(`${itemId}:${u.modelId}`) ||
          (u.sellerSku ? legacyHpp.bySkuUpper.get(u.sellerSku.toUpperCase()) : undefined);
        if (legacy && (legacy.hpp > 0 || legacy.rack_location)) {
          overridePatches[id] = {
            ...(curOv || {}),
            ...(curOv?.hpp === undefined && legacy.hpp > 0 ? { hpp: legacy.hpp } : {}),
            ...(curOv?.packing_cost === undefined && legacy.packing_cost > 0
              ? { packing_cost: legacy.packing_cost }
              : {}),
            ...(!curOv?.rack_location && legacy.rack_location
              ? { rack_location: legacy.rack_location }
              : {}),
            updated_at: nowIso,
          };
          if (legacy.hpp > 0) hppCarriedOver += 1;
        }
      }
    }
  }

  const catalog: StoredMpChannelCatalog = {
    version: 1,
    channel: 'shopee',
    store_id: ready.store.id,
    store_name: ready.store.store_name,
    synced_at: nowIso,
    total_products: baseItems.length,
    total_variants: entries.length,
    items: entries,
  };

  await Promise.all([
    saveChannelDirectCatalog(supabase, catalog),
    Object.keys(overridePatches).length > 0
      ? mergeMpDirectOverrides(supabase, overridePatches)
      : Promise.resolve(),
  ]);

  return {
    ok: true,
    channel: 'shopee',
    store_name: ready.store.store_name,
    products_fetched: baseItems.length,
    variants_fetched: entries.length,
    live_products: liveProductSet.size,
    live_variants: liveVariants,
    habis_variants: habisVariants,
    hpp_carried_over: hppCarriedOver,
    synced_at: nowIso,
  };
}

/**
 * Gabungkan katalog langsung TikTok + Shopee + overrides Owner/Gudang menjadi daftar
 * siap tampil di halaman Master Produk (terpisah per marketplace, tanpa cross-sync).
 */
export async function loadCombinedDirectMpCatalog(supabase: SupabaseClient): Promise<{
  items: DirectMpVariantRow[];
  summary: {
    tiktok: {
      store_name: string;
      synced_at: string;
      total_products: number;
      total_variants: number;
      live_products: number;
      live_variants: number;
      habis_variants: number;
      archived_variants: number;
    };
    shopee: {
      store_name: string;
      synced_at: string;
      total_products: number;
      total_variants: number;
      live_products: number;
      live_variants: number;
      habis_variants: number;
      archived_variants: number;
    };
  };
}> {
  const [ttCat, shCat, overrides] = await Promise.all([
    loadChannelDirectCatalog(supabase, 'tiktok'),
    loadChannelDirectCatalog(supabase, 'shopee'),
    loadMpDirectOverrides(supabase),
  ]);

  const hydrate = (cat: StoredMpChannelCatalog) => {
    const liveProdIds = new Set<string>();
    let liveVars = 0;
    let habisVars = 0;
    let archivedVars = 0;

    const rows: DirectMpVariantRow[] = cat.items.map((it) => {
      const ov = overrides.by_id[it.id] || {};
      const manualArchived = Boolean(ov.manual_archived);
      const isStatusActive =
        it.marketplace_status === 'ACTIVATE' || it.marketplace_status === 'NORMAL';
      let archiveReason: DirectMpArchiveReason = 'live';
      let isLive = true;

      if (manualArchived) {
        archiveReason = 'arsip_manual';
        isLive = false;
      } else if (!isStatusActive) {
        archiveReason = 'tidak_live';
        isLive = false;
      } else if (it.stock_qty <= 0) {
        archiveReason = 'habis';
        isLive = false;
      }

      if (isLive) {
        liveProdIds.add(it.item_id);
        liveVars += 1;
      } else {
        archivedVars += 1;
        if (archiveReason === 'habis') habisVars += 1;
      }

      return {
        ...it,
        channel: cat.channel,
        store_id: cat.store_id,
        store_name: cat.store_name,
        synced_at: cat.synced_at,
        category: ov.category?.trim() || it.category || 'Fashion',
        hpp: Math.max(0, Number(ov.hpp ?? 0)),
        packing_cost: Math.max(0, Number(ov.packing_cost ?? 0)),
        min_stock_alert: Math.max(0, Math.round(Number(ov.min_stock_alert ?? 5))),
        rack_location: String(ov.rack_location || '').trim(),
        manual_archived: manualArchived,
        is_live_marketplace: isLive,
        archive_reason: archiveReason,
      };
    });

    return {
      rows,
      stats: {
        store_name: cat.store_name,
        synced_at: cat.synced_at,
        total_products: cat.total_products,
        total_variants: cat.items.length,
        live_products: liveProdIds.size,
        live_variants: liveVars,
        habis_variants: habisVars,
        archived_variants: archivedVars,
      },
    };
  };

  const tt = hydrate(ttCat);
  const sh = hydrate(shCat);

  return {
    items: [...tt.rows, ...sh.rows],
    summary: {
      tiktok: tt.stats,
      shopee: sh.stats,
    },
  };
}
