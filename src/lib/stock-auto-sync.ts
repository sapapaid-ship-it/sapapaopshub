import type { SupabaseClient } from '@supabase/supabase-js';
import {
  computeBundleAvailableStock,
  computeEffectiveStockForStore,
  fetchTikTokProductDetail,
  fetchTikTokWarehouses,
  MarketplaceStoreRecord,
  OmnichannelChannel,
  pushShopeeStockUpdate,
  pushTikTokStockUpdate,
  SkuMappingRecord,
} from './marketplace-connectors';
import { fetchAllRows } from './supabase-paginate';
import { ensureFreshTikTokStore } from './tiktok-order-sync';
import { ensureFreshShopeeStore } from './shopee-order-sync';

// ============================================================================
// SAPAPA MULTI-CHANNEL AUTO-SYNC STOK & ANTI-OVERSELL ENGINE
// 1 Gudang Master -> Sinkron Otomatis Real-Time ke TikTok Shop + Shopee + Offline
// ============================================================================

const STOCK_LOCKS_SETTING_KEY = 'STOCK_LOCKS_V1';
const TIKTOK_WAREHOUSE_CACHE_KEY = 'TIKTOK_WAREHOUSE_IDS_V1';

export type StockLockChannel = 'tiktok' | 'shopee' | 'lazada' | 'tokopedia' | 'reseller' | 'promo_all';

export interface StockLockRecord {
  id: string;
  variant_id: string;
  sku: string;
  product_name: string;
  color: string;
  size: string;
  locked_qty: number;
  reserved_channel: StockLockChannel;
  label: string;
  expires_at: string | null;
  is_active: boolean;
  created_at: string;
  created_by: string;
}

export interface StoreStockSyncStats {
  store_id: string;
  store_name: string;
  channel: OmnichannelChannel;
  mode: 'manual' | 'sandbox' | 'live';
  status: 'connected' | 'disconnected' | 'token_expired';
  is_live_ready: boolean;
  auto_sync_stock: boolean;
  auto_sync_orders: boolean;
  safety_stock_buffer: number;
  stock_allocation_pct: number;
  max_stock_cap: number | null;
  last_sync_at: string | null;
  last_sync_status: string | null;
  last_sync_note: string | null;
  mapped_count: number;
  delta_count: number;
  oversell_risk_count: number;
  synced_ok_count: number;
}

export interface PlannedMappingStockRow {
  mapping_id: string;
  store_id: string;
  store_name: string;
  channel: OmnichannelChannel;
  marketplace_sku: string;
  marketplace_item_id: string | null;
  marketplace_model_id: string | null;
  mapping_type: 'single' | 'bundle';
  primary_variant_id: string;
  master_sku: string;
  product_name: string;
  color: string;
  size: string;
  warehouse_stock: number;
  locked_other_channels: number;
  available_after_locks: number;
  safety_buffer: number;
  allocation_pct: number;
  max_cap: number | null;
  safe_target_stock: number;
  last_pushed_stock: number | null;
  last_pushed_at: string | null;
  delta: number;
  needs_push: boolean;
  is_oversell_risk: boolean;
  risk_reason: string | null;
}

export interface StockSyncExecutionStoreResult {
  store_id: string;
  store_name: string;
  channel: OmnichannelChannel;
  mode: 'live' | 'simulasi_antrean' | 'dry_run';
  eligible_count: number;
  skipped_unchanged: number;
  processed: number;
  failed: number;
  note: string;
  sample_changes: Array<{
    marketplace_sku: string;
    master_sku: string;
    from: number | null;
    to: number;
    warehouse_stock: number;
    locked_other: number;
    is_oversell_risk: boolean;
  }>;
  sample_errors: string[];
}

export interface StockSyncExecutionResult {
  ok: boolean;
  dry_run: boolean;
  mode: 'delta' | 'oversell_risk' | 'all';
  trigger_source: string;
  total_stores: number;
  total_eligible: number;
  total_processed: number;
  total_failed: number;
  total_skipped_unchanged: number;
  duration_ms: number;
  stores: StockSyncExecutionStoreResult[];
}

// ============================================================================
// 1. PROMO / FLASH SALE / RESELLER VIP STOCK LOCK PERSISTENCE (Zero Migration!)
// ============================================================================

export function isStockLockCurrentlyActive(lock: StockLockRecord, nowMs = Date.now()): boolean {
  if (!lock.is_active || lock.locked_qty <= 0) return false;
  if (lock.expires_at) {
    const expMs = Date.parse(lock.expires_at);
    if (Number.isFinite(expMs) && expMs < nowMs) return false;
  }
  return true;
}

export async function getStockLocks(supabase: SupabaseClient): Promise<StockLockRecord[]> {
  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', STOCK_LOCKS_SETTING_KEY)
      .maybeSingle();
    if (!data?.value) return [];
    const parsed = JSON.parse(String(data.value));
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item): item is StockLockRecord => Boolean(item && item.id && item.variant_id))
      .map((item) => ({
        ...item,
        locked_qty: Math.max(0, Math.floor(Number(item.locked_qty || 0))),
        is_active: Boolean(item.is_active),
      }));
  } catch {
    return [];
  }
}

export async function saveStockLocks(
  supabase: SupabaseClient,
  locks: StockLockRecord[]
): Promise<StockLockRecord[]> {
  const cleaned = locks.map((l) => ({
    ...l,
    locked_qty: Math.max(0, Math.floor(Number(l.locked_qty || 0))),
  }));
  await supabase.from('app_settings').upsert(
    {
      key: STOCK_LOCKS_SETTING_KEY,
      value: JSON.stringify(cleaned),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  );
  return cleaned;
}

/**
 * Hitung total qty stok yang DIKUNCI untuk channel LAIN / cadangan promo sehingga
 * TIDAK boleh dijual oleh `targetChannel`.
 * - Jika `reserved_channel === 'promo_all'`, qty dikurangi dari SEMUA channel online.
 * - Jika `reserved_channel === 'reseller'`, qty dikurangi dari SEMUA channel online (cadangan Reseller/Offline).
 * - Jika `reserved_channel === 'tiktok'`, qty dikurangi dari Shopee/Lazada/Tokopedia (bukan dari TikTok sendiri).
 */
export function computeLockedQtyForChannel(
  locks: StockLockRecord[],
  variantId: string,
  targetChannel: OmnichannelChannel,
  nowMs = Date.now()
): number {
  let locked = 0;
  for (const lock of locks) {
    if (lock.variant_id !== variantId) continue;
    if (!isStockLockCurrentlyActive(lock, nowMs)) continue;
    if (lock.reserved_channel === 'promo_all') {
      locked += lock.locked_qty;
    } else if (lock.reserved_channel !== targetChannel) {
      locked += lock.locked_qty;
    }
  }
  return Math.max(0, locked);
}

// ============================================================================
// 2. TIKTOK WAREHOUSE ID RESOLVER & CACHE (Prevents v202309 inventory/update 400)
// ============================================================================

async function resolveTikTokWarehouseId(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  sampleProductId?: string | null
): Promise<string | null> {
  // 1. Cek cache di app_settings dulu agar sangat cepat (~10ms)
  let cacheMap: Record<string, string> = {};
  try {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', TIKTOK_WAREHOUSE_CACHE_KEY)
      .maybeSingle();
    if (data?.value) {
      const parsed = JSON.parse(String(data.value));
      if (parsed && typeof parsed === 'object') {
        cacheMap = parsed as Record<string, string>;
      }
    }
  } catch {
    // Abaikan cache error
  }

  const cacheKey = store.shop_id || store.id;
  if (cacheMap[cacheKey]) {
    return cacheMap[cacheKey];
  }

  let resolvedId: string | null = null;

  // 2. Coba GET /logistics/202309/warehouses
  const whRes = await fetchTikTokWarehouses({ store });
  if (whRes.ok && whRes.defaultWarehouseId) {
    resolvedId = whRes.defaultWarehouseId;
  }

  // 3. Fallback: baca warehouse_id langsung dari 1 detail produk aktif TikTok
  if (!resolvedId && sampleProductId) {
    const prodRes = await fetchTikTokProductDetail({
      store,
      productId: sampleProductId,
    });
    if (prodRes.ok && prodRes.product) {
      const skus = Array.isArray(prodRes.product.skus)
        ? (prodRes.product.skus as Array<Record<string, unknown>>)
        : [];
      for (const sku of skus) {
        const invList = Array.isArray(sku.inventory)
          ? (sku.inventory as Array<Record<string, unknown>>)
          : [];
        const wh = invList.find((inv) => inv.warehouse_id)?.warehouse_id;
        if (wh) {
          resolvedId = String(wh).trim();
          break;
        }
      }
    }
  }

  // Simpan ke cache app_settings
  if (resolvedId) {
    try {
      cacheMap[cacheKey] = resolvedId;
      await supabase.from('app_settings').upsert(
        {
          key: TIKTOK_WAREHOUSE_CACHE_KEY,
          value: JSON.stringify(cacheMap),
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'key' }
      );
    } catch {
      // Non-fatal
    }
  }

  return resolvedId;
}

// ============================================================================
// 3. STOCK PLAN & ANTI-OVERSELL RADAR COMPUTATION (Uses fetchAllRows — Zero 1000-row cap!)
// ============================================================================

export async function buildMultiChannelStockPlan(
  supabase: SupabaseClient,
  options?: {
    storeIds?: string[];
    excludeStoreId?: string | null;
    variantIds?: string[];
    onlyAutoSyncStores?: boolean;
  }
): Promise<{
  stores: MarketplaceStoreRecord[];
  storeStats: StoreStockSyncStats[];
  plannedRows: PlannedMappingStockRow[];
  locks: StockLockRecord[];
  activeLocksCount: number;
  totalLockedUnits: number;
}> {
  const variantFilterSet =
    options?.variantIds && options.variantIds.length > 0
      ? new Set(options.variantIds.filter(Boolean))
      : null;

  const [storesRes, locks, variantsRes, mappingsRes] = await Promise.all([
    supabase.from('marketplace_stores').select('*').order('created_at', { ascending: true }),
    getStockLocks(supabase),
    variantFilterSet && variantFilterSet.size <= 200
      ? supabase
          .from('product_variants')
          .select('id, sku, color, size, stock_qty, products(name)')
          .in('id', Array.from(variantFilterSet))
          .then((r) => ({ data: (r.data ?? []) as Array<Record<string, unknown>>, error: r.error }))
      : fetchAllRows<Record<string, unknown>>((from, to) =>
          supabase
            .from('product_variants')
            .select('id, sku, color, size, stock_qty, products(name)')
            .order('id', { ascending: true })
            .range(from, to)
        ),
    fetchAllRows<SkuMappingRecord>((from, to) =>
      supabase
        .from('sku_mappings')
        .select('*')
        .eq('sync_enabled', true)
        .order('id', { ascending: true })
        .range(from, to)
    ),
  ]);

  let stores = ((storesRes.data ?? []) as MarketplaceStoreRecord[]).filter((st) => {
    if (options?.excludeStoreId && st.id === options.excludeStoreId) return false;
    if (options?.storeIds && options.storeIds.length > 0 && !options.storeIds.includes(st.id)) {
      return false;
    }
    if (options?.onlyAutoSyncStores && !st.auto_sync_stock) return false;
    return true;
  });

  // Jika hanya sebagian variantIds yg difilter namun mapping bundling melibatkan komponen lain,
  // ambil komponen pelengkap agar kalkulasi bundle tetap 100% akurat!
  const allMappings = mappingsRes.data ?? [];
  const relevantMappings = variantFilterSet
    ? allMappings.filter((m) =>
        Array.isArray(m.components) && m.components.some((c) => variantFilterSet.has(c.variant_id))
      )
    : allMappings;

  const variantInfoMap = new Map<
    string,
    { sku: string; product_name: string; color: string; size: string; stock_qty: number }
  >();
  for (const v of variantsRes.data ?? []) {
    const prod = v.products as { name?: string } | null;
    variantInfoMap.set(String(v.id), {
      sku: String(v.sku || '').toUpperCase(),
      product_name: String(prod?.name || v.sku || '-'),
      color: String(v.color || '-'),
      size: String(v.size || '-'),
      stock_qty: Math.max(0, Math.floor(Number(v.stock_qty || 0))),
    });
  }

  // Pastikan komponen ekstra dari paket bundling juga dimuat stoknya
  if (variantFilterSet) {
    const missingIds = new Set<string>();
    for (const m of relevantMappings) {
      for (const c of m.components || []) {
        if (c.variant_id && !variantInfoMap.has(c.variant_id)) {
          missingIds.add(c.variant_id);
        }
      }
    }
    if (missingIds.size > 0) {
      const ids = Array.from(missingIds);
      for (let i = 0; i < ids.length; i += 200) {
        const { data: extraRows } = await supabase
          .from('product_variants')
          .select('id, sku, color, size, stock_qty, products(name)')
          .in('id', ids.slice(i, i + 200));
        for (const v of (extraRows ?? []) as Array<Record<string, unknown>>) {
          const prod = v.products as { name?: string } | null;
          variantInfoMap.set(String(v.id), {
            sku: String(v.sku || '').toUpperCase(),
            product_name: String(prod?.name || v.sku || '-'),
            color: String(v.color || '-'),
            size: String(v.size || '-'),
            stock_qty: Math.max(0, Math.floor(Number(v.stock_qty || 0))),
          });
        }
      }
    }
  }

  const nowMs = Date.now();
  const activeLocks = locks.filter((l) => isStockLockCurrentlyActive(l, nowMs));
  const totalLockedUnits = activeLocks.reduce((sum, l) => sum + l.locked_qty, 0);

  // Raw stock map untuk gudang
  const rawStockMap = new Map<string, number>();
  for (const [vid, info] of variantInfoMap.entries()) {
    rawStockMap.set(vid, info.stock_qty);
  }

  // Per-channel stock map setelah dikurangi stock lock untuk channel LAIN
  const channelAdjustedStockMaps = new Map<OmnichannelChannel, Map<string, number>>();
  const getAdjustedStockMap = (ch: OmnichannelChannel): Map<string, number> => {
    const existing = channelAdjustedStockMaps.get(ch);
    if (existing) return existing;
    const m = new Map<string, number>();
    for (const [vid, rawQty] of rawStockMap.entries()) {
      const lockedForOthers = computeLockedQtyForChannel(activeLocks, vid, ch, nowMs);
      m.set(vid, Math.max(0, rawQty - lockedForOthers));
    }
    channelAdjustedStockMaps.set(ch, m);
    return m;
  };

  const plannedRows: PlannedMappingStockRow[] = [];
  const storeStats: StoreStockSyncStats[] = [];

  for (const st of stores) {
    const storeMappings = relevantMappings.filter(
      (m) => m.channel === st.channel && (!m.store_id || m.store_id === st.id)
    );
    const adjustedMap = getAdjustedStockMap(st.channel);

    let deltaCount = 0;
    let oversellRiskCount = 0;
    let syncedOkCount = 0;

    for (const m of storeMappings) {
      const comps = Array.isArray(m.components) ? m.components : [];
      if (comps.length === 0) continue;

      const primaryComp = comps[0];
      const primaryInfo = variantInfoMap.get(primaryComp.variant_id);
      const rawWarehouseStock = computeBundleAvailableStock(comps, rawStockMap);
      const afterLocksAvail = computeBundleAvailableStock(comps, adjustedMap);
      const lockedOtherChannels = Math.max(0, rawWarehouseStock - afterLocksAvail);

      const safetyBuffer =
        m.safety_stock_override !== null && m.safety_stock_override !== undefined
          ? Math.max(0, Math.floor(Number(m.safety_stock_override)))
          : Math.max(0, Math.floor(Number(st.safety_stock_buffer ?? 2)));
      const allocationPct = Math.min(100, Math.max(0, Number(st.stock_allocation_pct ?? 100)));
      const maxCap = st.max_stock_cap ?? null;

      const safeTargetStock = computeEffectiveStockForStore({
        warehouseStock: afterLocksAvail,
        safetyBuffer,
        allocationPct,
        maxCap,
      });

      const lastPushed =
        m.last_pushed_stock !== null && m.last_pushed_stock !== undefined
          ? Math.max(0, Math.floor(Number(m.last_pushed_stock)))
          : null;

      const delta = lastPushed === null ? safeTargetStock : safeTargetStock - lastPushed;
      const needsPush = lastPushed === null || lastPushed !== safeTargetStock;

      let isOversellRisk = false;
      let riskReason: string | null = null;
      if (lastPushed !== null && lastPushed > safeTargetStock) {
        isOversellRisk = true;
        if (lockedOtherChannels > 0) {
          riskReason = `Marketplace ${lastPushed} > target ${safeTargetStock} (${lockedOtherChannels} pcs terkunci promo)`;
        } else if (rawWarehouseStock <= safetyBuffer) {
          riskReason = `Stok gudang (${rawWarehouseStock}) ≤ buffer (${safetyBuffer}), etalase masih ${lastPushed}`;
        } else {
          riskReason = `Etalase (${lastPushed}) lebih tinggi dari target aman (${safeTargetStock})`;
        }
      } else if (lastPushed === null && afterLocksAvail <= safetyBuffer) {
        isOversellRisk = true;
        riskReason =
          afterLocksAvail === 0
            ? 'Stok tersedia KOSONG (0) & belum pernah di-push (rawan etalase masih > 0!)'
            : `Stok tersedia tipis (${afterLocksAvail} ≤ buffer ${safetyBuffer}) & belum pernah di-push`;
      }

      if (needsPush) deltaCount += 1;
      else syncedOkCount += 1;
      if (isOversellRisk) oversellRiskCount += 1;

      plannedRows.push({
        mapping_id: m.id,
        store_id: st.id,
        store_name: st.store_name,
        channel: st.channel,
        marketplace_sku: m.marketplace_sku,
        marketplace_item_id: m.marketplace_item_id,
        marketplace_model_id: m.marketplace_model_id,
        mapping_type: m.mapping_type,
        primary_variant_id: primaryComp.variant_id,
        master_sku: primaryInfo?.sku || primaryComp.sku || m.marketplace_sku,
        product_name: primaryInfo?.product_name || m.marketplace_product_name || '-',
        color: primaryInfo?.color || '-',
        size: primaryInfo?.size || '-',
        warehouse_stock: rawWarehouseStock,
        locked_other_channels: lockedOtherChannels,
        available_after_locks: afterLocksAvail,
        safety_buffer: safetyBuffer,
        allocation_pct: allocationPct,
        max_cap: maxCap,
        safe_target_stock: safeTargetStock,
        last_pushed_stock: lastPushed,
        last_pushed_at: m.last_pushed_at,
        delta,
        needs_push: needsPush,
        is_oversell_risk: isOversellRisk,
        risk_reason: riskReason,
      });
    }

    const isLiveReady =
      st.mode !== 'manual' &&
      st.status === 'connected' &&
      Boolean(st.access_token && st.shop_id && st.app_secret) &&
      (st.channel === 'shopee'
        ? Boolean(st.partner_id)
        : st.channel === 'tiktok'
          ? Boolean(st.app_key)
          : true);

    storeStats.push({
      store_id: st.id,
      store_name: st.store_name,
      channel: st.channel,
      mode: st.mode,
      status: st.status,
      is_live_ready: isLiveReady,
      auto_sync_stock: Boolean(st.auto_sync_stock),
      auto_sync_orders: Boolean(st.auto_sync_orders),
      safety_stock_buffer: Number(st.safety_stock_buffer ?? 2),
      stock_allocation_pct: Number(st.stock_allocation_pct ?? 100),
      max_stock_cap: st.max_stock_cap ?? null,
      last_sync_at: st.last_sync_at,
      last_sync_status: st.last_sync_status,
      last_sync_note: st.last_sync_note,
      mapped_count: storeMappings.length,
      delta_count: deltaCount,
      oversell_risk_count: oversellRiskCount,
      synced_ok_count: syncedOkCount,
    });
  }

  return {
    stores,
    storeStats,
    plannedRows,
    locks,
    activeLocksCount: activeLocks.length,
    totalLockedUnits,
  };
}

// ============================================================================
// 4. PARALLEL BOUNDED MULTI-CHANNEL STOCK PUSH EXECUTION ENGINE
// ============================================================================

async function runWithConcurrency<T>(
  items: T[],
  limit: number,
  worker: (item: T) => Promise<void>
): Promise<void> {
  if (items.length === 0) return;
  let index = 0;
  const poolSize = Math.max(1, Math.min(limit, items.length));
  await Promise.all(
    Array.from({ length: poolSize }, async () => {
      while (index < items.length) {
        const current = items[index++];
        await worker(current);
      }
    })
  );
}

export async function syncVariantStockAcrossChannels(
  supabase: SupabaseClient,
  params: {
    storeIds?: string[];
    excludeStoreId?: string | null;
    variantIds?: string[];
    triggerSource: string;
    mode?: 'delta' | 'oversell_risk' | 'all';
    dryRun?: boolean;
    onlyAutoSyncStores?: boolean;
    concurrency?: number;
  }
): Promise<StockSyncExecutionResult> {
  const startedAt = Date.now();
  const mode = params.mode || 'delta';
  const dryRun = Boolean(params.dryRun);
  const concurrency = Math.max(1, Math.min(10, params.concurrency ?? 6));

  const plan = await buildMultiChannelStockPlan(supabase, {
    storeIds: params.storeIds,
    excludeStoreId: params.excludeStoreId,
    variantIds: params.variantIds,
    onlyAutoSyncStores: params.onlyAutoSyncStores,
  });

  const nowIso = new Date().toISOString();
  const storeResults: StockSyncExecutionStoreResult[] = [];
  let totalEligible = 0;
  let totalProcessed = 0;
  let totalFailed = 0;
  let totalSkippedUnchanged = 0;

  for (const rawStore of plan.stores) {
    let store = rawStore;
    const allStoreRows = plan.plannedRows.filter((r) => r.store_id === store.id);
    const eligibleRows = allStoreRows.filter((r) => {
      if (mode === 'all') return true;
      if (mode === 'oversell_risk') return r.is_oversell_risk;
      return r.needs_push;
    });
    const skippedUnchanged = Math.max(0, allStoreRows.length - eligibleRows.length);
    totalEligible += eligibleRows.length;
    totalSkippedUnchanged += skippedUnchanged;

    const sampleChanges = eligibleRows.slice(0, 20).map((r) => ({
      marketplace_sku: r.marketplace_sku,
      master_sku: r.master_sku,
      from: r.last_pushed_stock,
      to: r.safe_target_stock,
      warehouse_stock: r.warehouse_stock,
      locked_other: r.locked_other_channels,
      is_oversell_risk: r.is_oversell_risk,
    }));

    // Mode Dry-Run: kembalikan proyeksi tanpa menyentuh API marketplace atau DB!
    if (dryRun) {
      storeResults.push({
        store_id: store.id,
        store_name: store.store_name,
        channel: store.channel,
        mode: 'dry_run',
        eligible_count: eligibleRows.length,
        skipped_unchanged: skippedUnchanged,
        processed: eligibleRows.length,
        failed: 0,
        note:
          eligibleRows.length === 0
            ? `Simulasi: 0 SKU berubah (${skippedUnchanged} SKU sudah sinkron).`
            : `Simulasi (Dry-Run): ${eligibleRows.length} SKU siap di-push (${skippedUnchanged} dilewati karena tidak berubah).`,
        sample_changes: sampleChanges,
        sample_errors: [],
      });
      totalProcessed += eligibleRows.length;
      continue;
    }

    // Jika tidak ada SKU berubah pada mode delta/oversell_risk, skip API calls!
    if (eligibleRows.length === 0) {
      storeResults.push({
        store_id: store.id,
        store_name: store.store_name,
        channel: store.channel,
        mode:
          store.mode !== 'manual' &&
          store.status === 'connected' &&
          Boolean(store.access_token && store.shop_id && store.app_secret) &&
          (store.channel === 'shopee'
            ? Boolean(store.partner_id)
            : store.channel === 'tiktok'
              ? Boolean(store.app_key)
              : true)
            ? 'live'
            : 'simulasi_antrean',
        eligible_count: 0,
        skipped_unchanged: skippedUnchanged,
        processed: 0,
        failed: 0,
        note: `Semua ${skippedUnchanged} SKU sudah sinkron (0 delta).`,
        sample_changes: [],
        sample_errors: [],
      });
      continue;
    }

    // Refresh token OAuth jika live connected
    if (store.channel === 'tiktok' && store.status === 'connected' && store.access_token) {
      const fresh = await ensureFreshTikTokStore(supabase, store);
      if (fresh.ok) store = fresh.store;
    } else if (store.channel === 'shopee' && store.status === 'connected' && store.access_token) {
      const fresh = await ensureFreshShopeeStore(supabase, store);
      if (fresh.ok) store = fresh.store;
    }

    const isLiveConnected =
      store.mode !== 'manual' &&
      store.status === 'connected' &&
      Boolean(store.access_token && store.shop_id && store.app_secret) &&
      (store.channel === 'shopee'
        ? Boolean(store.partner_id)
        : store.channel === 'tiktok'
          ? Boolean(store.app_key)
          : true);

    // Resolve & cache TikTok warehouse_id 1x per store sebelum push paralel
    let tiktokWarehouseId: string | null = null;
    if (isLiveConnected && store.channel === 'tiktok') {
      const sampleProdId = eligibleRows.find((r) => r.marketplace_item_id)?.marketplace_item_id;
      tiktokWarehouseId = await resolveTikTokWarehouseId(supabase, store, sampleProdId);
    }

    let processed = 0;
    let failed = 0;
    const errors: string[] = [];
    const succeededUpdates: Array<{ mapping_id: string; stock: number }> = [];

    await runWithConcurrency(eligibleRows, concurrency, async (row) => {
      if (isLiveConnected && !row.marketplace_item_id) {
        failed += 1;
        if (errors.length < 8) {
          errors.push(
            `${row.marketplace_sku}: marketplace_item_id kosong — jalankan Sinkron Katalog ${store.channel.toUpperCase()} terlebih dulu.`
          );
        }
        return;
      }
      if (isLiveConnected && row.marketplace_item_id) {
        let pushRes: { ok: boolean; message: string } = {
          ok: false,
          message: `Channel ${store.channel} belum memiliki push adapter live.`,
        };
        try {
          if (store.channel === 'shopee') {
            pushRes = await pushShopeeStockUpdate({
              store,
              itemId: row.marketplace_item_id,
              modelId: row.marketplace_model_id,
              stock: row.safe_target_stock,
            });
          } else if (store.channel === 'tiktok' && row.marketplace_model_id) {
            pushRes = await pushTikTokStockUpdate({
              store,
              productId: row.marketplace_item_id,
              skuId: row.marketplace_model_id,
              stock: row.safe_target_stock,
              warehouseId: tiktokWarehouseId,
            });
          } else if (store.channel === 'tiktok' && !row.marketplace_model_id) {
            pushRes = {
              ok: false,
              message: 'marketplace_model_id (TikTok SKU ID) kosong — jalankan Sinkron Katalog TikTok terlebih dulu.',
            };
          }
        } catch (err) {
          pushRes = {
            ok: false,
            message: err instanceof Error ? err.message : 'Network error saat push stok.',
          };
        }

        if (pushRes.ok) {
          processed += 1;
          succeededUpdates.push({
            mapping_id: row.mapping_id,
            stock: row.safe_target_stock,
          });
        } else {
          failed += 1;
          if (errors.length < 8) {
            errors.push(`${row.marketplace_sku}: ${pushRes.message}`);
          }
        }
      } else {
        // Toko belum OAuth Live (misal Shopee masih Under Review): hitung & antrekan target stok aman
        processed += 1;
        succeededUpdates.push({
          mapping_id: row.mapping_id,
          stock: row.safe_target_stock,
        });
      }
    });

    // Batch update sku_mappings.last_pushed_stock secara paralel terkendali
    // CATATAN PENTING: JANGAN ubah `updated_at` saat push stok otomatis!
    // `updated_at` dipakai khusus untuk urutan Riwayat Pencocokan Produk agar tidak tercampur dengan push stok background.
    for (let i = 0; i < succeededUpdates.length; i += 20) {
      const slice = succeededUpdates.slice(i, i + 20);
      await Promise.all(
        slice.map((u) =>
          supabase
            .from('sku_mappings')
            .update({
              last_pushed_stock: u.stock,
              last_pushed_at: nowIso,
            })
            .eq('id', u.mapping_id)
        )
      );
    }

    const logStatus =
      failed === 0
        ? isLiveConnected
          ? 'success'
          : 'queued'
        : processed > 0
          ? 'partial'
          : 'failed';

    const triggerLabel = params.triggerSource.replace(/_/g, ' ');
    const note = isLiveConnected
      ? `[${triggerLabel}] Push live ${processed} SKU berhasil${skippedUnchanged > 0 ? ` (${skippedUnchanged} tetap)` : ''}${failed > 0 ? `, ${failed} gagal (${errors.slice(0, 3).join('; ')})` : ''}.`
      : `[${triggerLabel}] Simulasi/antrean ${processed} SKU dihitung (buffer -${store.safety_stock_buffer}, alokasi ${store.stock_allocation_pct}%). Siap auto-push begitu OAuth Live aktif.`;

    await Promise.all([
      supabase
        .from('marketplace_stores')
        .update({
          last_sync_at: nowIso,
          last_sync_status: logStatus,
          last_sync_note: note,
          updated_at: nowIso,
        })
        .eq('id', store.id),
      supabase.from('marketplace_sync_logs').insert({
        store_id: store.id,
        store_name: store.store_name,
        channel: store.channel,
        sync_type: 'stock_push',
        direction: 'outbound',
        status: logStatus,
        items_processed: processed,
        items_failed: failed,
        message: note,
        payload: {
          trigger_source: params.triggerSource,
          mode,
          skipped_unchanged: skippedUnchanged,
          sample_changes: sampleChanges.slice(0, 8),
          sample_errors: errors,
        },
      }),
    ]);

    totalProcessed += processed;
    totalFailed += failed;

    storeResults.push({
      store_id: store.id,
      store_name: store.store_name,
      channel: store.channel,
      mode: isLiveConnected ? 'live' : 'simulasi_antrean',
      eligible_count: eligibleRows.length,
      skipped_unchanged: skippedUnchanged,
      processed,
      failed,
      note,
      sample_changes: sampleChanges,
      sample_errors: errors,
    });
  }

  return {
    ok: true,
    dry_run: dryRun,
    mode,
    trigger_source: params.triggerSource,
    total_stores: storeResults.length,
    total_eligible: totalEligible,
    total_processed: totalProcessed,
    total_failed: totalFailed,
    total_skipped_unchanged: totalSkippedUnchanged,
    duration_ms: Date.now() - startedAt,
    stores: storeResults,
  };
}

// ============================================================================
// 5. IDEMPOTENT WEBHOOK STOCK DEDUCTION + SAFE NON-BLOCKING AUTO-SYNC HOOKS
// ============================================================================

/**
 * Kurangi stok gudang secara idempoten (anti double-deduct!) ketika pesanan BARU
 * masuk melalui webhook real-time (TikTok / Shopee), lalu kembalikan daftar `variant_id`
 * yang terdampak agar bisa langsung di-push ke channel LAIN.
 *
 * Hanya memotong stok jika:
 * 1. Toko sumber mengaktifkan `auto_sync_stock === true`
 * 2. Order baru belum pernah dipotong oleh `webhook_order_auto` di `inventory_movements`
 * 3. Status order bukan `cancelled`
 */
export async function applyWebhookOrderStockDeductionAndSync(
  supabase: SupabaseClient,
  params: {
    sourceStore: MarketplaceStoreRecord;
    orderNo: string;
    isCancelledEvent?: boolean;
  }
): Promise<{
  deducted_variants: number;
  restored_variants: number;
  cross_channel_pushed: number;
}> {
  const { sourceStore, orderNo, isCancelledEvent } = params;
  if (!orderNo || !sourceStore.auto_sync_stock) {
    return { deducted_variants: 0, restored_variants: 0, cross_channel_pushed: 0 };
  }

  try {
    const { data: orderRow } = await supabase
      .from('orders')
      .select('id, order_no, status, order_items(variant_id, sku, qty)')
      .eq('order_no', orderNo)
      .maybeSingle();

    if (!orderRow) {
      return { deducted_variants: 0, restored_variants: 0, cross_channel_pushed: 0 };
    }

    const items = Array.isArray(orderRow.order_items)
      ? (orderRow.order_items as Array<{ variant_id?: string | null; sku?: string | null; qty?: number | null }>)
      : [];
    const qtyByVariant = new Map<string, number>();
    for (const it of items) {
      if (!it.variant_id) continue;
      const vid = String(it.variant_id);
      const q = Math.max(1, Math.floor(Number(it.qty || 1)));
      qtyByVariant.set(vid, (qtyByVariant.get(vid) || 0) + q);
    }
    if (qtyByVariant.size === 0) {
      return { deducted_variants: 0, restored_variants: 0, cross_channel_pushed: 0 };
    }

    const orderIsCancelled = Boolean(isCancelledEvent || orderRow.status === 'cancelled');
    const affectedVariantIds = Array.from(qtyByVariant.keys());
    let deductedVariants = 0;
    let restoredVariants = 0;

    // Cek mutasi sebelumnya untuk order ini agar 100% idempoten
    const { data: existingMovs } = await supabase
      .from('inventory_movements')
      .select('id, reference_type')
      .eq('reference_id', orderNo)
      .in('reference_type', ['webhook_order_auto', 'webhook_cancel_auto']);

    const alreadyDeducted = (existingMovs ?? []).some(
      (m) => m.reference_type === 'webhook_order_auto'
    );
    const alreadyRestored = (existingMovs ?? []).some(
      (m) => m.reference_type === 'webhook_cancel_auto'
    );

    if (!orderIsCancelled && !alreadyDeducted) {
      const movRows = Array.from(qtyByVariant.entries()).map(([vid, qty]) => ({
        variant_id: vid,
        movement_type: 'out',
        qty_change: -qty,
        reference_type: 'webhook_order_auto',
        reference_id: orderNo,
        notes: `Auto-Sync Order Webhook ${sourceStore.channel.toUpperCase()} (${sourceStore.store_name}) #${orderNo}`,
        created_by: `webhook_${sourceStore.channel}`,
      }));
      const { error: mvErr } = await supabase.from('inventory_movements').insert(movRows);
      if (!mvErr) {
        deductedVariants = movRows.length;
      }
    } else if (orderIsCancelled && alreadyDeducted && !alreadyRestored) {
      // Hanya auto-kembalikan stok jika paket BELUM pernah di-scan keluar oleh staf gudang!
      const { data: shipRow } = await supabase
        .from('shipments')
        .select('delivery_status, scanned_by')
        .eq('order_no', orderNo)
        .limit(1)
        .maybeSingle();
      const scannedByVal = String(shipRow?.scanned_by || '').trim().toLowerCase();
      const isApiScanner =
        !scannedByVal ||
        scannedByVal === 'api_tiktok' ||
        scannedByVal === 'api_shopee' ||
        scannedByVal === 'excel-import' ||
        scannedByVal === 'pdf_label';
      const notShippedYet =
        !shipRow ||
        (isApiScanner &&
          (shipRow.delivery_status === 'pending_scan' || shipRow.delivery_status === 'cancelled'));

      if (notShippedYet) {
        const movRows = Array.from(qtyByVariant.entries()).map(([vid, qty]) => ({
          variant_id: vid,
          movement_type: 'in',
          qty_change: qty,
          reference_type: 'webhook_cancel_auto',
          reference_id: orderNo,
          notes: `Auto-Restore Batal Sebelum Kirim ${sourceStore.channel.toUpperCase()} #${orderNo}`,
          created_by: `webhook_${sourceStore.channel}`,
        }));
        const { error: mvErr } = await supabase.from('inventory_movements').insert(movRows);
        if (!mvErr) {
          restoredVariants = movRows.length;
        }
      }
    }

    if (deductedVariants === 0 && restoredVariants === 0) {
      return { deducted_variants: 0, restored_variants: 0, cross_channel_pushed: 0 };
    }

    // Push stok terbaru ke SEMUA channel LAIN yang auto_sync_stock === true (anti-oversell!)
    const syncRes = await triggerAutoStockSyncSafe(supabase, {
      variantIds: affectedVariantIds,
      excludeStoreId: sourceStore.id,
      triggerSource: `webhook_${sourceStore.channel}`,
      timeoutMs: 4500,
    });

    return {
      deducted_variants: deductedVariants,
      restored_variants: restoredVariants,
      cross_channel_pushed: syncRes?.total_processed ?? 0,
    };
  } catch {
    return { deducted_variants: 0, restored_variants: 0, cross_channel_pushed: 0 };
  }
}

/**
 * Helper aman & anti-error untuk dipanggil setelah mutasi stok di POS Offline/Reseller,
 * Retur Auto-Approve Hijau, Stock-In Manual, Stock Opname, Konveksi, dan Webhook.
 *
 * - Cepat (< 30ms) jika belum ada toko yang mengaktifkan `auto_sync_stock = true`.
 * - Dibatasi `timeoutMs` (default 4.5s) agar endpoint utama tidak pernah lambat/timeout.
 * - Tidak pernah melempar error ke caller.
 */
export async function triggerAutoStockSyncSafe(
  supabase: SupabaseClient,
  params: {
    variantIds: string[];
    triggerSource: string;
    excludeStoreId?: string | null;
    timeoutMs?: number;
  }
): Promise<StockSyncExecutionResult | null> {
  const cleanIds = Array.from(new Set(params.variantIds.filter(Boolean)));
  if (cleanIds.length === 0) return null;

  try {
    // Fast-path check: apakah ada toko yang menyalakan auto_sync_stock?
    let q = supabase
      .from('marketplace_stores')
      .select('id')
      .eq('auto_sync_stock', true);
    if (params.excludeStoreId) {
      q = q.neq('id', params.excludeStoreId);
    }
    const { data: activeStores } = await q.limit(1);
    if (!activeStores || activeStores.length === 0) {
      return null;
    }

    const timeoutMs = Math.max(1500, Math.min(12000, params.timeoutMs ?? 4500));
    const syncPromise = syncVariantStockAcrossChannels(supabase, {
      variantIds: cleanIds,
      excludeStoreId: params.excludeStoreId ?? null,
      triggerSource: params.triggerSource,
      mode: 'delta',
      dryRun: false,
      onlyAutoSyncStores: true,
      concurrency: 6,
    });

    const result = await Promise.race<StockSyncExecutionResult | null>([
      syncPromise,
      new Promise<null>((resolve) => setTimeout(() => resolve(null), timeoutMs)),
    ]);
    return result;
  } catch {
    return null;
  }
}
