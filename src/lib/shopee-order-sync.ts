import type { SupabaseClient } from '@supabase/supabase-js';
import { detectCourier, normalizeCourierName } from './courier-detector';
import { getTodayDateWIB } from './format';
import {
  fetchShopeeAdsDailyPerformance,
  fetchShopeeAdsTotalBalance,
  fetchShopeeEscrowDetail,
  fetchShopeeEscrowList,
  fetchShopeeItemBaseInfo,
  fetchShopeeItemListPage,
  fetchShopeeModelList,
  fetchShopeeOrderDetails,
  fetchShopeeOrderListPage,
  fetchShopeeReturnListPage,
  fetchShopeeTrackingNumber,
  MarketplaceStoreRecord,
  parseShopeeExpireIso,
  refreshShopeeAccessToken,
  SkuMappingRecord,
} from './marketplace-connectors';
import { fetchAllRows } from './supabase-paginate';
import { getOrComputeCached } from './server-ttl-cache';
import { loadDirectMpHppMap, makeDirectMpOverrideKey } from './mp-direct-overrides';
import { canonicalizeTrackingForCourier, expandSicepatTrackingVariants } from './tracking-utils';
import {
  buildOmnichannelSkuIndex,
  MasterVariantForResolver,
  OmnichannelSkuIndex,
  resolveMarketplaceLineItem,
} from './omnichannel-sku-resolver';
import {
  buildEstimatedOrderFeeBreakdown,
  ChannelFeeSettingRow,
  decodeOrderNotesWithFees,
  encodeOrderNotesWithFees,
  OrderFeeBreakdown,
  parseShopeeEscrowDetail,
} from './marketplace-fees';
import { autoMarkReadyPickupFromSellerCenter } from './order-print-status';

export interface ShopeeSyncSummary {
  ok: boolean;
  fetched: number;
  orders_upserted: number;
  shipments_upserted: number;
  shipments_linked: number;
  escrow_enriched?: number;
  skipped: number;
  error?: string;
}

export interface VariantLookupRow extends MasterVariantForResolver {
  id: string;
  sku: string;
  color?: string | null;
  size?: string | null;
  hpp: number;
  harga_jual_shopee?: number | null;
  harga_fix: number;
  products?: { name?: string } | Array<{ name?: string }> | null;
}

function isShopeeLostInTransitText(text: string): boolean {
  return /parcel\s*lost|paket\s*hilang|lost\s*in\s*transit|hilang.*kompensasi/i.test(text);
}

function isShopeeFailedDeliveryText(text: string): boolean {
  if (!text || isShopeeLostInTransitText(text)) return false;
  return /failed\s*delivery|delivery\s*failed|logistics_delivery_failed|pengiriman\s*paket\s*gagal|gagal\s*kirim|ditolak\s*pembeli|undeliver/i.test(
    text
  );
}

export interface NormalizedShopeeOrder {
  orderNo: string;
  shopeeStatus: string;
  isCancelled: boolean;
  isPendingCancel: boolean;
  isReturnRequested: boolean;
  cancelReason: string;
  logisticsStatus: string;
  hasPickupDone: boolean;
  cancelledCourierStatus: string | null;
  targetDeliveryStatus: 'pending_scan' | 'shipped' | 'delivered' | 'returned' | 'cancelled';
  orderDate: string;
  shippedAtIso: string;
  hasRealShipTimestamp: boolean;
  customerName: string;
  customerPhone: string | null;
  orderNote: string;
  canonicalTracking: string;
  courier: string;
  catalogPrice: number;
  grossAmount: number;
  totalHpp: number;
  itemSummary: string;
  items: Array<{
    variant_id: string | null;
    sku: string;
    product_name: string;
    qty: number;
    unit_price: number;
    unit_hpp: number;
  }>;
}

function toWibDate(unixSec: unknown): string {
  const n = Number(unixSec || 0);
  if (!Number.isFinite(n) || n <= 0) return getTodayDateWIB();
  const ms = n > 1e12 ? n : n * 1000;
  const wib = new Date(ms + 7 * 3600 * 1000);
  return wib.toISOString().slice(0, 10);
}

function toIsoFromUnix(unixSec: unknown): string | null {
  const n = Number(unixSec || 0);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
}

/**
 * Pure mapper untuk konversi 1 order mentah Shopee API v2 (`get_order_detail`) + nomor resi
 * ke format operasional SAPAPA OPS HUB (bisa diuji unit test tanpa akses jaringan).
 */
export function normalizeShopeeOrderPayload(params: {
  rawOrder: Record<string, unknown>;
  trackingNumber?: string | null;
  variantById: Map<string, VariantLookupRow>;
  variantBySku: Map<string, VariantLookupRow>;
  mappingBySku: Map<string, SkuMappingRecord>;
  skuIndex?: OmnichannelSkuIndex;
  directHppMap?: Map<string, number>;
}): NormalizedShopeeOrder | null {
  const { rawOrder, variantById, mappingBySku } = params;
  const resolvedIndex =
    params.skuIndex ||
    buildOmnichannelSkuIndex(
      Array.from(variantById.values()),
      Array.from(mappingBySku.values())
    );
  const orderNo = String(rawOrder.order_sn || '').trim();
  if (!orderNo) return null;

  const shopeeStatus = String(rawOrder.order_status || '').trim().toUpperCase();
  // Skip UNPAID agar tidak mengotori antrean gudang & meja packing
  if (shopeeStatus === 'UNPAID') return null;

  // Hanya CANCELLED final yang membatalkan order! IN_CANCEL = pembeli baru mengajukan batal (masih bisa dicabut pembeli / ditolak seller).
  const isCancelled = shopeeStatus === 'CANCELLED';
  const isPendingCancel = shopeeStatus === 'IN_CANCEL';
  const isReturnRequested = shopeeStatus === 'TO_RETURN';
  const targetDeliveryStatus: 'pending_scan' | 'shipped' | 'delivered' | 'returned' | 'cancelled' =
    isCancelled
      ? 'cancelled'
      : isReturnRequested
        ? 'returned'
        : shopeeStatus === 'COMPLETED'
          ? 'delivered'
          : shopeeStatus === 'SHIPPED' || shopeeStatus === 'TO_CONFIRM_RECEIVE'
            ? 'shipped'
            : 'pending_scan';
  const orderDate = toWibDate(rawOrder.create_time);
  const realShipIso =
    targetDeliveryStatus === 'shipped' || targetDeliveryStatus === 'delivered'
      ? toIsoFromUnix(rawOrder.pickup_done_time) ||
        toIsoFromUnix(rawOrder.update_time) ||
        toIsoFromUnix(rawOrder.pay_time) ||
        toIsoFromUnix(rawOrder.create_time)
      : toIsoFromUnix(rawOrder.update_time) ||
        toIsoFromUnix(rawOrder.pay_time) ||
        toIsoFromUnix(rawOrder.create_time);
  const hasRealShipTimestamp = Boolean(realShipIso);
  const shippedAtIso = realShipIso || `${orderDate}T12:00:00+07:00`;

  const recipient = (rawOrder.recipient_address ?? {}) as Record<string, unknown>;
  const customerName = String(
    recipient.name || rawOrder.buyer_username || 'Customer Shopee'
  ).trim();
  const customerPhone = recipient.phone ? String(recipient.phone).trim() : null;

  const isCod =
    Boolean(rawOrder.cod) ||
    String(rawOrder.payment_method || '').toUpperCase().includes('COD') ||
    String(rawOrder.payment_method || '').toUpperCase().includes('CASH ON DELIVERY');

  const buyerMsg = String(rawOrder.message_to_seller || '').trim();
  const sellerNote = String(rawOrder.note || '').trim();
  const cancelReason =
    isCancelled || isPendingCancel
      ? String(rawOrder.cancel_reason || rawOrder.buyer_cancel_reason || rawOrder.cancel_by || '').trim()
      : '';

  const orderNote = [
    buyerMsg,
    sellerNote,
    isReturnRequested ? '[TO_RETURN Shopee]' : '',
    isPendingCancel
      ? `[Pengajuan Batal IN_CANCEL${cancelReason ? `: ${cancelReason}` : ''}]`
      : cancelReason
        ? `[Batal: ${cancelReason}]`
        : '',
    isCod ? 'COD (API Shopee)' : 'Non-COD (API Shopee)',
  ]
    .filter(Boolean)
    .join(' | ');

  const packages = Array.isArray(rawOrder.package_list)
    ? (rawOrder.package_list as Array<Record<string, unknown>>)
    : [];
  const logisticsStatus = String(
    packages.find((p) => p.logistics_status)?.logistics_status || ''
  )
    .trim()
    .toUpperCase();
  const hasPickupDone = Boolean(
    rawOrder.pickup_done_time && Number(rawOrder.pickup_done_time) > 0
  );
  const cancelDetailParts = [
    cancelReason,
    logisticsStatus.includes('FAILED') ? logisticsStatus : '',
  ].filter(Boolean);
  const cancelledCourierStatus = isCancelled
    ? cancelDetailParts.length > 0
      ? `CANCELLED (${cancelDetailParts.join(' | ')})`
      : hasPickupDone
        ? 'CANCELLED (PICKED_UP)'
        : shopeeStatus
    : isPendingCancel
      ? cancelReason
        ? `IN_CANCEL (${cancelReason})`
        : 'IN_CANCEL (Pengajuan Pembeli)'
      : null;
  const rawItems = Array.isArray(rawOrder.item_list)
    ? (rawOrder.item_list as Array<Record<string, unknown>>)
    : [];

  const rawTracking = String(
    params.trackingNumber ||
      rawOrder.tracking_no ||
      rawOrder.tracking_number ||
      packages.find((p) => p.tracking_number)?.tracking_number ||
      ''
  ).trim();
  const canonicalTracking = rawTracking ? canonicalizeTrackingForCourier(rawTracking) : '';

  const rawCarrier = String(
    rawOrder.shipping_carrier ||
      packages.find((p) => p.shipping_carrier)?.shipping_carrier ||
      rawOrder.checkout_shipping_carrier ||
      ''
  ).trim();

  const normalizedCarrier = normalizeCourierName(rawCarrier);
  const detectedFromTrack = canonicalTracking ? detectCourier(canonicalTracking) : 'Lainnya';
  // Prioritaskan Instant / Cargo dari API Shopee agar resi awal SPX Instant (ID26...) tidak pernah salah terbaca "ID Express"!
  const courier =
    normalizedCarrier === 'Instant' || normalizedCarrier === 'Cargo'
      ? normalizedCarrier
      : detectedFromTrack !== 'Lainnya'
        ? detectedFromTrack
        : normalizedCarrier;

  const groupedItems = new Map<
    string,
    {
      variant_id: string | null;
      sku: string;
      product_name: string;
      qty: number;
      unit_price: number;
      unit_hpp: number;
    }
  >();

  let catalogPriceSum = 0;

  for (const li of rawItems) {
    const modelSku = String(li.model_sku || '').trim();
    const itemSku = String(li.item_sku || '').trim();
    const modelName = String(li.model_name || '').trim();
    const itemName = String(li.item_name || '').trim();
    const sellerSkuRaw = (modelSku || itemSku || modelName || itemName || 'UNKNOWN').toUpperCase();

    const liQty = Math.max(1, Number(li.model_quantity_purchased ?? li.quantity ?? 1));
    const liOrigPrice = Number(li.model_original_price ?? 0);
    const liPrice = Number(li.model_discounted_price ?? li.model_original_price ?? 0);
    catalogPriceSum += (liOrigPrice > 0 ? liOrigPrice : liPrice) * liQty;
    const liDisplayName = [itemName, modelName].filter(Boolean).join(' - ');

    const resolved = resolveMarketplaceLineItem({
      sellerSku: sellerSkuRaw,
      skuName: modelName,
      productTitle: itemName,
      itemId: li.item_id as string | number | undefined,
      modelId: (li.model_id as string | number | undefined) ?? '0',
      channel: 'shopee',
      index: resolvedIndex,
    });
    const compCount = Math.max(1, resolved.length);

    const shDirectHpp =
      params.directHppMap && li.item_id !== undefined
        ? params.directHppMap.get(
            makeDirectMpOverrideKey(
              'shopee',
              li.item_id as string | number,
              (li.model_id as string | number | undefined) ?? '0'
            )
          ) || 0
        : 0;

    for (const comp of resolved) {
      const skuKey = comp.sku.toUpperCase();
      const addQty = liQty * comp.qty_multiplier;
      const unitPrice =
        compCount === 1
          ? liPrice || comp.fallback_price
          : Math.round((liPrice || comp.fallback_price) / compCount);
      const effectiveUnitHpp =
        compCount === 1 && shDirectHpp > 0 ? shDirectHpp : comp.unit_hpp;
      const prev = groupedItems.get(skuKey);
      if (prev) {
        prev.qty += addQty;
      } else {
        groupedItems.set(skuKey, {
          variant_id: comp.variant_id,
          sku: skuKey,
          product_name: comp.product_name || liDisplayName || skuKey,
          qty: addQty,
          unit_price: unitPrice,
          unit_hpp: effectiveUnitHpp,
        });
      }
    }
  }

  const finalItems = Array.from(groupedItems.values());
  const grossFromItems = finalItems.reduce((s, it) => s + it.unit_price * it.qty, 0);
  const grossFromOrder = Number(rawOrder.total_amount || 0);
  // Gunakan harga jual item aktual per pesanan (sebelum voucher subsidi platform Shopee) agar konsisten dengan TikTok & Escrow!
  const grossAmount = grossFromItems > 0 ? Math.round(grossFromItems) : Math.round(grossFromOrder);
  const catalogPrice = catalogPriceSum > 0 ? Math.round(catalogPriceSum) : grossAmount;
  const totalHpp = finalItems.reduce((s, it) => s + it.unit_hpp * it.qty, 0);
  const itemSummary = finalItems
    .map((it) => `${it.qty}x ${it.sku}`)
    .join(', ')
    .slice(0, 220);

  return {
    orderNo,
    shopeeStatus,
    isCancelled,
    isPendingCancel,
    isReturnRequested,
    cancelReason,
    logisticsStatus,
    hasPickupDone,
    cancelledCourierStatus,
    targetDeliveryStatus,
    orderDate,
    shippedAtIso,
    hasRealShipTimestamp,
    customerName,
    customerPhone,
    orderNote,
    canonicalTracking,
    courier,
    catalogPrice,
    grossAmount,
    totalHpp,
    itemSummary,
    items: finalItems,
  };
}

/**
 * Pastikan access_token Shopee segar (auto-refresh bila tinggal < 30 menit karena masa berlaku token Shopee hanya 4 jam).
 */
export async function ensureFreshShopeeStore(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  forceRefresh = false
): Promise<{ ok: boolean; store: MarketplaceStoreRecord; error?: string }> {
  let current = { ...store };
  const partnerId = current.partner_id;
  const partnerKey = current.app_secret;
  const shopId = current.shop_id;
  const accessToken = current.access_token;

  if (!partnerId || !partnerKey || !shopId || !accessToken) {
    return {
      ok: false,
      store: current,
      error: 'Partner ID / Partner Key / Shop ID / Access Token Shopee belum terhubung OAuth.',
    };
  }

  const expMs = current.token_expires_at ? new Date(current.token_expires_at).getTime() : 0;
  const needsRefresh =
    forceRefresh || (expMs > 0 && expMs - Date.now() < 30 * 60 * 1000);

  if (needsRefresh && current.refresh_token) {
    const refreshed = await refreshShopeeAccessToken({
      partnerId,
      partnerKey,
      shopId,
      refreshToken: current.refresh_token,
      mode: current.mode,
    });

    if (refreshed.ok && refreshed.access_token) {
      const nextExpiresAt = parseShopeeExpireIso(refreshed.expire_in, 14400);
      const nextRefreshExpiresAt = new Date(Date.now() + 30 * 24 * 3600 * 1000).toISOString();

      current = {
        ...current,
        access_token: refreshed.access_token,
        refresh_token: refreshed.refresh_token || current.refresh_token,
        token_expires_at: nextExpiresAt,
        refresh_expires_at: nextRefreshExpiresAt,
        status: 'connected',
      };

      await supabase
        .from('marketplace_stores')
        .update({
          access_token: current.access_token,
          refresh_token: current.refresh_token,
          token_expires_at: nextExpiresAt,
          refresh_expires_at: nextRefreshExpiresAt,
          status: 'connected',
          updated_at: new Date().toISOString(),
        })
        .eq('id', current.id);
    } else if (expMs > 0 && expMs < Date.now()) {
      await supabase
        .from('marketplace_stores')
        .update({ status: 'token_expired', updated_at: new Date().toISOString() })
        .eq('id', current.id);
      return {
        ok: false,
        store: current,
        error: `Token Shopee kadaluarsa & gagal refresh: ${refreshed.error || 'Klik Hubungkan OAuth ulang.'}`,
      };
    }
  }

  return { ok: true, store: current };
}

/**
 * Simpan daftar order Shopee v2 ke `orders`, `order_items`, dan `shipments` secara BATCH
 * dengan enrichment rincian harga jual & potongan biaya AKTUAL per pesanan dari Shopee Escrow API,
 * proteksi Auto-Sync Print Seller Center (`PROCESSED`), dan update status pengiriman.
 */
export async function upsertShopeeOrdersIntoOpsHub(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  rawOrders: Array<Record<string, unknown>>,
  trackingByOrderSn: Map<string, string> = new Map(),
  options?: {
    skipAutoMarkSellerCenterPrint?: boolean;
    skipEscrowFetch?: boolean;
    escrowByOrderSn?: Map<string, OrderFeeBreakdown>;
  }
): Promise<ShopeeSyncSummary> {
  if (rawOrders.length === 0) {
    return {
      ok: true,
      fetched: 0,
      orders_upserted: 0,
      shipments_upserted: 0,
      shipments_linked: 0,
      escrow_enriched: 0,
      skipped: 0,
    };
  }

  // Cache katalog varian, SKU mapping & tarif Shopee 60 dtk agar cetak massal / webhook tidak scan ulang DB
  const { variantRows, mapRows, feeSettingRow } = await getOrComputeCached(
    'sync:catalog:shopee',
    60_000,
    async () => {
      const [{ data: vRows }, { data: mRows }, { data: fRow }] = await Promise.all([
        fetchAllRows<VariantLookupRow>(
          (from, to) =>
            supabase
              .from('product_variants')
              .select('id, sku, color, size, hpp, harga_jual_shopee, harga_fix, products(name)')
              .range(from, to),
          { concurrency: 2 }
        ),
        fetchAllRows<SkuMappingRecord>(
          (from, to) =>
            supabase.from('sku_mappings').select('*').eq('channel', 'shopee').range(from, to),
          { concurrency: 2 }
        ),
        supabase
          .from('marketplace_fee_settings')
          .select('channel, admin_fee_pct, extra_program_fee_pct, fixed_fee_per_order, ops_packing_cost')
          .eq('channel', 'shopee')
          .maybeSingle(),
      ]);
      return { variantRows: vRows, mapRows: mRows, feeSettingRow: fRow };
    }
  );

  const shopeeFeeSetting = (feeSettingRow as ChannelFeeSettingRow | null) ?? null;

  const variantById = new Map<string, VariantLookupRow>();
  const variantBySku = new Map<string, VariantLookupRow>();
  for (const v of variantRows) {
    variantById.set(v.id, v);
    variantBySku.set(v.sku.trim().toUpperCase(), v);
  }

  const mappingBySku = new Map<string, SkuMappingRecord>();
  for (const m of mapRows) {
    if (!m.store_id || m.store_id === store.id) {
      mappingBySku.set(m.marketplace_sku.trim().toUpperCase(), m);
    }
  }

  const skuIndex = buildOmnichannelSkuIndex(variantRows, mapRows, store.id);
  const directHppMap = await loadDirectMpHppMap(supabase);

  const normalizedByOrderNo = new Map<string, NormalizedShopeeOrder>();
  const readyPickupFromScOrderNos: string[] = [];
  let skipped = 0;

  for (const rawOrder of rawOrders) {
    const sn = String(rawOrder.order_sn || '').trim();
    const norm = normalizeShopeeOrderPayload({
      rawOrder,
      trackingNumber: trackingByOrderSn.get(sn) || null,
      variantById,
      variantBySku,
      mappingBySku,
      skuIndex,
      directHppMap,
    });
    if (!norm) {
      skipped += 1;
      continue;
    }
    normalizedByOrderNo.set(norm.orderNo, norm);
    if (
      norm.shopeeStatus === 'PROCESSED' &&
      norm.canonicalTracking &&
      !norm.canonicalTracking.startsWith('ORD-') &&
      !norm.canonicalTracking.startsWith('SHP-')
    ) {
      readyPickupFromScOrderNos.push(norm.orderNo);
    }
  }

  const normList = Array.from(normalizedByOrderNo.values());
  if (normList.length === 0) {
    return {
      ok: true,
      fetched: rawOrders.length,
      orders_upserted: 0,
      shipments_upserted: 0,
      shipments_linked: 0,
      escrow_enriched: 0,
      skipped,
    };
  }

  // 1. BATCH SELECT existing orders (cek status, total_hpp & apakah sudah actual_settlement)
  const existingOrderMap = new Map<
    string,
    { id: string; status: string; admin_fee: number; net_amount: number; total_hpp: number; notes: string | null }
  >();
  const allOrderNos = normList.map((n) => n.orderNo);
  for (let i = 0; i < allOrderNos.length; i += 200) {
    const { data: rows } = await supabase
      .from('orders')
      .select('id, order_no, status, admin_fee, net_amount, total_hpp, notes')
      .in('order_no', allOrderNos.slice(i, i + 200));
    for (const r of rows ?? []) {
      existingOrderMap.set(String(r.order_no), {
        id: String(r.id),
        status: String(r.status),
        admin_fee: Number(r.admin_fee || 0),
        net_amount: Number(r.net_amount || 0),
        total_hpp: Number(r.total_hpp || 0),
        notes: r.notes ? String(r.notes) : null,
      });
    }
  }

  // 1b. Tarik rincian biaya & harga aktual PER PESANAN dari Shopee Escrow API untuk order baru atau yang belum `actual_settlement`
  const escrowMap = new Map<string, OrderFeeBreakdown>(
    options?.escrowByOrderSn ? Array.from(options.escrowByOrderSn.entries()) : []
  );
  let escrowEnriched = 0;

  if (!options?.skipEscrowFetch) {
    const escrowTargets = normList
      .filter((n) => {
        if (n.isCancelled || escrowMap.has(n.orderNo)) return false;
        const ex = existingOrderMap.get(n.orderNo);
        // Jika order dulu sempat berstatus `cancelled` (mis. pernah IN_CANCEL lalu dicabut pembeli) tapi Shopee kini aktif,
        // wajib tarik Escrow aktual agar biaya admin & dana bersih langsung pulih!
        if (!ex || ex.status === 'cancelled') return true;
        const decoded = decodeOrderNotesWithFees(ex.notes);
        return decoded.breakdown?.source !== 'actual_settlement';
      })
      .slice(0, 200);

    for (let i = 0; i < escrowTargets.length; i += 10) {
      const batch = escrowTargets.slice(i, i + 10);
      const settled = await Promise.all(
        batch.map(async (n) => {
          try {
            const res = await fetchShopeeEscrowDetail({ store, orderSn: n.orderNo });
            if (res.ok && res.order_income) {
              const parsed = parseShopeeEscrowDetail(res.order_income);
              if (parsed) return { orderNo: n.orderNo, breakdown: parsed };
            }
          } catch {
            // fallback ke estimasi bila timeout
          }
          return null;
        })
      );
      for (const hit of settled) {
        if (hit) {
          escrowMap.set(hit.orderNo, hit.breakdown);
          escrowEnriched += 1;
        }
      }
    }
  }

  let ordersUpserted = 0;
  let shipmentsUpserted = 0;
  let shipmentsLinked = 0;

  // 2. BATCH INSERT new orders + order_items
  const newOrderList = normList.filter((n) => !existingOrderMap.has(n.orderNo));
  // Order yang dulu sempat ditandai `cancelled` (mis. pernah IN_CANCEL lalu pembeli mencabut pembatalan) namun di Shopee kini AKTIF kembali!
  const restoreOrderUpdates = normList.filter((n) => {
    const ex = existingOrderMap.get(n.orderNo);
    return Boolean(ex && ex.status === 'cancelled' && !n.isCancelled && !n.isReturnRequested);
  });
  const existingBackfillList = normList.filter((n) => {
    const ex = existingOrderMap.get(n.orderNo);
    if (!ex || n.isCancelled || ex.status === 'cancelled') return false;
    const decoded = decodeOrderNotesWithFees(ex.notes);
    if (decoded.breakdown?.source === 'actual_settlement') {
      return ex.total_hpp === 0 && n.totalHpp > 0;
    }
    return escrowMap.has(n.orderNo) || !decoded.breakdown || (ex.total_hpp === 0 && n.totalHpp > 0);
  });
  const cancelOrderUpdates = normList.filter((n) => {
    const ex = existingOrderMap.get(n.orderNo);
    if (!ex || !n.isCancelled) return false;
    if (ex.status !== 'cancelled') return true;
    // Bersihkan juga pesanan yang sudah berstatus cancelled tetapi sempat tertimpa admin_fee/net_amount positif
    return ex.net_amount >= 0 && (ex.admin_fee > 0 || ex.net_amount > 0);
  });

  const buildOrderBreakdown = (n: NormalizedShopeeOrder): OrderFeeBreakdown => {
    const actual = escrowMap.get(n.orderNo);
    if (actual) return actual;
    return buildEstimatedOrderFeeBreakdown({
      channel: 'shopee',
      sellerRevenue: n.grossAmount,
      catalogPrice: n.catalogPrice,
      feeSetting: shopeeFeeSetting,
    });
  };

  const insertedItemsQueue: Array<Record<string, unknown>> = [];
  for (let i = 0; i < newOrderList.length; i += 100) {
    const slice = newOrderList.slice(i, i + 100);
    const payloadRows = slice.map((n) => {
      const brk = buildOrderBreakdown(n);
      const gross = brk.seller_revenue > 0 ? brk.seller_revenue : n.grossAmount;
      return {
        order_no: n.orderNo,
        channel: 'shopee',
        order_date: n.orderDate,
        customer_name: n.customerName,
        customer_phone: n.customerPhone,
        status: n.isCancelled ? 'cancelled' : 'completed',
        gross_amount: gross,
        admin_fee: n.isCancelled ? 0 : brk.total_fees,
        net_amount: n.isCancelled ? 0 : brk.net_settlement,
        total_hpp: n.totalHpp,
        store_name: store.store_name,
        notes: encodeOrderNotesWithFees(n.orderNote, brk),
      };
    });

    const { data: insertedRows } = await supabase
      .from('orders')
      .upsert(payloadRows, { onConflict: 'order_no', ignoreDuplicates: true })
      .select('id, order_no');

    for (const ins of insertedRows ?? []) {
      ordersUpserted += 1;
      const norm = normalizedByOrderNo.get(String(ins.order_no));
      if (norm && norm.items.length > 0) {
        for (const it of norm.items) {
          insertedItemsQueue.push({
            order_id: ins.id,
            variant_id: it.variant_id,
            sku: it.sku,
            product_name: it.product_name,
            qty: it.qty,
            unit_price: it.unit_price,
            unit_hpp: it.unit_hpp,
            subtotal: it.unit_price * it.qty,
          });
        }
      }
    }
  }

  for (let i = 0; i < insertedItemsQueue.length; i += 250) {
    await supabase.from('order_items').insert(insertedItemsQueue.slice(i, i + 250));
  }

  // Backfill order existing (upgrade ke actual_settlement Escrow atau isi HPP yang tadinya 0)
  for (let i = 0; i < existingBackfillList.length; i += 15) {
    const batch = existingBackfillList.slice(i, i + 15);
    await Promise.all(
      batch.map((n) => {
        const ex = existingOrderMap.get(n.orderNo)!;
        const decoded = decodeOrderNotesWithFees(ex.notes);
        const patch: Record<string, unknown> = {};
        const actual = escrowMap.get(n.orderNo);
        if (actual) {
          patch.gross_amount = actual.seller_revenue > 0 ? actual.seller_revenue : n.grossAmount;
          patch.admin_fee = actual.total_fees;
          patch.net_amount = actual.net_settlement;
          patch.notes = encodeOrderNotesWithFees(decoded.cleanNote || n.orderNote, actual);
        } else if (!decoded.breakdown) {
          const est = buildOrderBreakdown(n);
          patch.admin_fee = est.total_fees;
          patch.net_amount = est.net_settlement;
          patch.notes = encodeOrderNotesWithFees(decoded.cleanNote || n.orderNote, est);
        }
        if (ex.total_hpp === 0 && n.totalHpp > 0) {
          patch.total_hpp = n.totalHpp;
        }
        if (Object.keys(patch).length === 0) return Promise.resolve();
        return supabase.from('orders').update(patch).eq('id', ex.id);
      })
    );
  }

  for (let i = 0; i < restoreOrderUpdates.length; i += 15) {
    const batch = restoreOrderUpdates.slice(i, i + 15);
    await Promise.all(
      batch.map((n) => {
        const ex = existingOrderMap.get(n.orderNo)!;
        const brk = buildOrderBreakdown(n);
        const gross = brk.seller_revenue > 0 ? brk.seller_revenue : n.grossAmount;
        const patch: Record<string, unknown> = {
          status: 'completed',
          gross_amount: gross,
          admin_fee: brk.total_fees,
          net_amount: brk.net_settlement,
          notes: encodeOrderNotesWithFees(n.orderNote, brk),
        };
        if (ex.total_hpp === 0 && n.totalHpp > 0) {
          patch.total_hpp = n.totalHpp;
        }
        return supabase.from('orders').update(patch).eq('id', ex.id);
      })
    );
    ordersUpserted += batch.length;
  }

  for (let i = 0; i < cancelOrderUpdates.length; i += 15) {
    const batch = cancelOrderUpdates.slice(i, i + 15);
    await Promise.all(
      batch.map((n) =>
        supabase
          .from('orders')
          .update({ status: 'cancelled', admin_fee: 0, net_amount: 0, notes: n.orderNote })
          .eq('id', existingOrderMap.get(n.orderNo)!.id)
      )
    );
    ordersUpserted += batch.length;
  }

  // 3. BATCH SELECT existing shipments (by tracking variants + order_no)
  const withTrackByCanonical = new Map<string, NormalizedShopeeOrder>();
  for (const n of normList) {
    if (n.canonicalTracking) {
      withTrackByCanonical.set(n.canonicalTracking, n);
    }
  }
  const allTrackVariants = Array.from(
    new Set(
      Array.from(withTrackByCanonical.keys()).flatMap((t) => expandSicepatTrackingVariants(t))
    )
  );
  type ExistingShipInfo = {
    id: string;
    tracking_no: string;
    order_no: string | null;
    courier: string | null;
    delivery_status: string;
    shipped_at: string | null;
    scanned_by: string | null;
    courier_last_status: string | null;
    item_summary: string | null;
    store_name: string | null;
    order_note: string | null;
    is_pinned: boolean | null;
    issue_tag: string | null;
  };
  const existingShipMap = new Map<string, ExistingShipInfo>();
  const existingShipByOrderMap = new Map<string, ExistingShipInfo>();

  for (let i = 0; i < allTrackVariants.length; i += 200) {
    const { data: rows } = await supabase
      .from('shipments')
      .select('id, tracking_no, order_no, courier, delivery_status, shipped_at, scanned_by, courier_last_status, item_summary, store_name, order_note, is_pinned, issue_tag')
      .in('tracking_no', allTrackVariants.slice(i, i + 200));
    for (const r of rows ?? []) {
      const info: ExistingShipInfo = {
        id: String(r.id),
        tracking_no: String(r.tracking_no),
        order_no: r.order_no ? String(r.order_no) : null,
        courier: r.courier ? String(r.courier) : null,
        delivery_status: String(r.delivery_status),
        shipped_at: r.shipped_at ? String(r.shipped_at) : null,
        scanned_by: r.scanned_by ? String(r.scanned_by) : null,
        courier_last_status: r.courier_last_status ? String(r.courier_last_status) : null,
        item_summary: r.item_summary ? String(r.item_summary) : null,
        store_name: r.store_name ? String(r.store_name) : null,
        order_note: r.order_note ? String(r.order_note) : null,
        is_pinned: typeof r.is_pinned === 'boolean' ? r.is_pinned : null,
        issue_tag: r.issue_tag ? String(r.issue_tag) : null,
      };
      existingShipMap.set(info.tracking_no.toUpperCase(), info);
      if (info.order_no) existingShipByOrderMap.set(info.order_no, info);
    }
  }
  for (let i = 0; i < allOrderNos.length; i += 200) {
    const { data: rows } = await supabase
      .from('shipments')
      .select('id, tracking_no, order_no, courier, delivery_status, shipped_at, scanned_by, courier_last_status, item_summary, store_name, order_note, is_pinned, issue_tag')
      .in('order_no', allOrderNos.slice(i, i + 200));
    for (const r of rows ?? []) {
      const info: ExistingShipInfo = {
        id: String(r.id),
        tracking_no: String(r.tracking_no),
        order_no: r.order_no ? String(r.order_no) : null,
        courier: r.courier ? String(r.courier) : null,
        delivery_status: String(r.delivery_status),
        shipped_at: r.shipped_at ? String(r.shipped_at) : null,
        scanned_by: r.scanned_by ? String(r.scanned_by) : null,
        courier_last_status: r.courier_last_status ? String(r.courier_last_status) : null,
        item_summary: r.item_summary ? String(r.item_summary) : null,
        store_name: r.store_name ? String(r.store_name) : null,
        order_note: r.order_note ? String(r.order_note) : null,
        is_pinned: typeof r.is_pinned === 'boolean' ? r.is_pinned : null,
        issue_tag: r.issue_tag ? String(r.issue_tag) : null,
      };
      if (info.order_no) existingShipByOrderMap.set(info.order_no, info);
      existingShipMap.set(info.tracking_no.toUpperCase(), info);
    }
  }

  const nowSyncIso = new Date().toISOString();
  const isCourierActiveOrDoneShp = (st: string) =>
    st === 'SHIPPED' || st === 'TO_CONFIRM_RECEIVE' || st === 'COMPLETED' || st === 'TO_RETURN';
  const newShipRows: Array<Record<string, unknown>> = [];
  const patchTasks: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const restoredActiveOrderNos = new Set<string>(restoreOrderUpdates.map((n) => n.orderNo));

  for (const norm of withTrackByCanonical.values()) {
    const variants = expandSicepatTrackingVariants(norm.canonicalTracking);
    let existingShip: ExistingShipInfo | undefined = existingShipByOrderMap.get(norm.orderNo);
    if (!existingShip) {
      for (const v of variants) {
        const hit = existingShipMap.get(v.toUpperCase());
        if (hit) {
          existingShip = hit;
          break;
        }
      }
    }

    if (!existingShip) {
      newShipRows.push({
        tracking_no: norm.canonicalTracking,
        order_no: norm.orderNo,
        channel: 'shopee',
        courier: norm.courier,
        delivery_status: norm.targetDeliveryStatus,
        shipped_at: norm.shippedAtIso,
        scanned_by: 'api_shopee',
        store_name: store.store_name,
        courier_last_status: isCourierActiveOrDoneShp(norm.shopeeStatus)
          ? norm.shopeeStatus
          : norm.isCancelled || norm.isPendingCancel
            ? norm.cancelledCourierStatus || norm.shopeeStatus
            : null,
        courier_last_checked_at:
          isCourierActiveOrDoneShp(norm.shopeeStatus) || norm.isCancelled || norm.isPendingCancel
            ? nowSyncIso
            : null,
        is_pinned: norm.isPendingCancel ? true : false,
        issue_tag: norm.isPendingCancel ? 'Pengajuan Batal Shopee (IN_CANCEL) — Belum Final' : null,
        item_summary: norm.itemSummary || null,
        order_note: norm.orderNote,
      });
    } else {
      const shipPatch: Record<string, unknown> = {};
      if (!existingShip.order_no) {
        shipPatch.order_no = norm.orderNo;
        shipmentsLinked += 1;
      }
      const conflictRow = existingShipMap.get(norm.canonicalTracking.toUpperCase());
      const isPlaceholderTrk =
        existingShip.tracking_no.startsWith('ORD-') || existingShip.tracking_no.startsWith('SHP-');
      const isReissuedPendingTrk =
        existingShip.delivery_status === 'pending_scan' &&
        existingShip.tracking_no.toUpperCase() !== norm.canonicalTracking.toUpperCase();
      if (
        norm.canonicalTracking &&
        (isPlaceholderTrk || isReissuedPendingTrk) &&
        (!conflictRow || conflictRow.id === existingShip.id)
      ) {
        shipPatch.tracking_no = norm.canonicalTracking;
        shipPatch.courier = norm.courier;
      } else if (
        norm.courier &&
        norm.courier !== 'Lainnya' &&
        (!existingShip.courier ||
          existingShip.courier === 'Lainnya' ||
          existingShip.courier === 'Belum Ada Resi' ||
          (norm.courier === 'Instant' && existingShip.courier !== 'Instant'))
      ) {
        shipPatch.courier = norm.courier;
      }
      if (norm.itemSummary && existingShip.item_summary !== norm.itemSummary) {
        shipPatch.item_summary = norm.itemSummary;
      }
      if (store.store_name && existingShip.store_name !== store.store_name) {
        shipPatch.store_name = store.store_name;
      }
      if (
        norm.isReturnRequested &&
        !String(existingShip.order_note || '').includes('[TO_RETURN Shopee]')
      ) {
        shipPatch.order_note = norm.orderNote;
      }
      if (norm.targetDeliveryStatus === 'cancelled') {
        if (
          existingShip.delivery_status === 'pending_scan' ||
          existingShip.delivery_status === 'shipped'
        ) {
          shipPatch.delivery_status = 'cancelled';
        }
        const targetCancelStatus = norm.cancelledCourierStatus || norm.shopeeStatus;
        const curLast = String(existingShip.courier_last_status || '').trim();
        const curHasDetail = /^CANCELLED\s*\(.+\)$/i.test(curLast);
        const targetHasDetail = /^CANCELLED\s*\(.+\)$/i.test(targetCancelStatus);
        // Jangan pernah menimpa status gagal kirim spesifik (mis. "CANCELLED (Failed Delivery | LOGISTICS_DELIVERY_FAILED)") dengan "CANCELLED" polos!
        if (
          (targetHasDetail && curLast !== targetCancelStatus) ||
          (!curHasDetail && curLast !== targetCancelStatus)
        ) {
          shipPatch.courier_last_status = targetCancelStatus;
          shipPatch.courier_last_checked_at = nowSyncIso;
        }
      } else if (norm.isPendingCancel) {
        // IN_CANCEL = pengajuan batal belum final: JANGAN set cancelled; pulihkan ke pending_scan bila dulu sempat ter-cancel,
        // lalu tandai peringatan IN_CANCEL agar gudang tahan kirim sampai ada kepastian di Seller Center!
        if (existingShip.delivery_status === 'cancelled') {
          shipPatch.delivery_status = 'pending_scan';
          restoredActiveOrderNos.add(norm.orderNo);
        }
        const targetInCancelStatus = norm.cancelledCourierStatus || 'IN_CANCEL';
        if (String(existingShip.courier_last_status || '') !== targetInCancelStatus) {
          shipPatch.courier_last_status = targetInCancelStatus;
          shipPatch.courier_last_checked_at = nowSyncIso;
        }
        if (!existingShip.is_pinned) shipPatch.is_pinned = true;
        if (existingShip.issue_tag !== 'Pengajuan Batal Shopee (IN_CANCEL) — Belum Final') {
          shipPatch.issue_tag = 'Pengajuan Batal Shopee (IN_CANCEL) — Belum Final';
        }
      } else if (
        norm.targetDeliveryStatus === 'returned' &&
        existingShip.delivery_status !== 'returned' &&
        existingShip.delivery_status !== 'cancelled'
      ) {
        shipPatch.delivery_status = 'returned';
      } else {
        // Pesanan AKTIF di Shopee (READY_TO_SHIP / PROCESSED / SHIPPED / TO_CONFIRM_RECEIVE / COMPLETED):
        // 1) Jika sebelumnya sempat terkunci `cancelled` (mis. pembeli mencabut pembatalan), PULIHKAN otomatis!
        const curLastUpper = String(existingShip.courier_last_status || '').trim().toUpperCase();
        const wasCancelTagged =
          existingShip.delivery_status === 'cancelled' ||
          curLastUpper.startsWith('IN_CANCEL') ||
          curLastUpper.startsWith('CANCELLED') ||
          Boolean(
            existingShip.is_pinned &&
              /batal|in_cancel|cancel/i.test(String(existingShip.issue_tag || ''))
          );
        if (wasCancelTagged) {
          restoredActiveOrderNos.add(norm.orderNo);
          if (existingShip.delivery_status === 'cancelled') {
            shipPatch.delivery_status = norm.targetDeliveryStatus;
          }
          if (existingShip.is_pinned) shipPatch.is_pinned = false;
          if (existingShip.issue_tag) shipPatch.issue_tag = null;
          if (!isCourierActiveOrDoneShp(norm.shopeeStatus) && (curLastUpper.startsWith('IN_CANCEL') || curLastUpper.startsWith('CANCELLED'))) {
            shipPatch.courier_last_status = null;
            shipPatch.courier_last_checked_at = nowSyncIso;
          }
          if (
            String(existingShip.order_note || '').includes('[Batal:') ||
            String(existingShip.order_note || '').includes('[Pengajuan Batal')
          ) {
            shipPatch.order_note = norm.orderNote;
          }
        }
        // 2) Promosi status pengiriman normal
        if (
          norm.targetDeliveryStatus === 'delivered' &&
          (existingShip.delivery_status === 'pending_scan' ||
            existingShip.delivery_status === 'shipped')
        ) {
          shipPatch.delivery_status = 'delivered';
        } else if (
          norm.targetDeliveryStatus === 'shipped' &&
          existingShip.delivery_status === 'pending_scan'
        ) {
          shipPatch.delivery_status = 'shipped';
        }
      }
      // Selalu sinkronkan `courier_last_status` saat Shopee sudah SHIPPED / TO_CONFIRM_RECEIVE / COMPLETED / TO_RETURN agar tidak nyangkut di "BELUM SCAN KURIR"!
      if (
        isCourierActiveOrDoneShp(norm.shopeeStatus) &&
        existingShip.courier_last_status !== norm.shopeeStatus
      ) {
        shipPatch.courier_last_status = norm.shopeeStatus;
        shipPatch.courier_last_checked_at = nowSyncIso;
      }
      if (
        (!existingShip.scanned_by || existingShip.scanned_by === 'api_shopee') &&
        norm.hasRealShipTimestamp
      ) {
        const curMs = existingShip.shipped_at ? new Date(existingShip.shipped_at).getTime() : 0;
        const targetMs = new Date(norm.shippedAtIso).getTime();
        if (Number.isFinite(targetMs) && (!curMs || Math.abs(curMs - targetMs) > 3600 * 1000)) {
          shipPatch.shipped_at = norm.shippedAtIso;
        }
      }
      if (Object.keys(shipPatch).length > 0) {
        patchTasks.push({ id: existingShip.id, patch: shipPatch });
      }
    }
  }

  for (let i = 0; i < newShipRows.length; i += 100) {
    const slice = newShipRows.slice(i, i + 100);
    const { data: insShips } = await supabase
      .from('shipments')
      .upsert(slice, { onConflict: 'tracking_no', ignoreDuplicates: true })
      .select('id');
    shipmentsUpserted += (insShips ?? []).length;
  }

  for (let i = 0; i < patchTasks.length; i += 15) {
    const batch = patchTasks.slice(i, i + 15);
    await Promise.all(
      batch.map((t) => supabase.from('shipments').update(t.patch).eq('id', t.id))
    );
  }

  // 3b. Hapus catatan `returns` (batal_gagal_kirim) prematur yang belum discan fisik kantor jika pesanan Shopee kini AKTIF kembali!
  const restoredList = Array.from(restoredActiveOrderNos);
  for (let i = 0; i < restoredList.length; i += 100) {
    await supabase
      .from('returns')
      .delete()
      .in('order_no', restoredList.slice(i, i + 100))
      .eq('channel', 'shopee')
      .eq('return_kind', 'batal_gagal_kirim')
      .eq('office_scanned', false)
      .eq('status', 'pending');
  }

  // 4. Simpan placeholder `SHP-<orderNo>` untuk order Shopee tanpa resi (termasuk READY_TO_SHIP / pending_scan!)
  // agar nama jasa kirim (Pos Indonesia, SPX Express, JNE, J&T, dll.) langsung terdeteksi di filter kurir
  // SEBELUM atur pengiriman / cetak resi, sekaligus menjaga status selesai/dikirim tidak terjebak di "Perlu Dikirim".
  const noTrackingOrders = normList.filter(
    (n) =>
      !n.canonicalTracking &&
      (n.targetDeliveryStatus === 'pending_scan' ||
        n.targetDeliveryStatus === 'delivered' ||
        n.targetDeliveryStatus === 'shipped' ||
        n.targetDeliveryStatus === 'returned' ||
        (n.isCancelled &&
          (existingShipByOrderMap.has(n.orderNo) ||
            n.hasPickupDone ||
            n.logisticsStatus.includes('FAILED') ||
            isShopeeFailedDeliveryText(n.cancelReason))))
  );
  if (noTrackingOrders.length > 0) {
    const ntInserts: Array<Record<string, unknown>> = [];
    const ntUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    for (const n of noTrackingOrders) {
      const ex = existingShipByOrderMap.get(n.orderNo);
      const normalizedCourier = normalizeCourierName(n.courier);
      if (ex) {
        const patch: Record<string, unknown> = {};
        if (
          normalizedCourier !== 'Lainnya' &&
          (!ex.courier || ex.courier === 'Lainnya' || ex.courier === 'Belum Ada Resi')
        ) {
          patch.courier = normalizedCourier;
        }
        if (n.itemSummary && ex.item_summary !== n.itemSummary) {
          patch.item_summary = n.itemSummary;
        }
        if (
          (ex.delivery_status === 'pending_scan' &&
            (n.targetDeliveryStatus === 'shipped' ||
              n.targetDeliveryStatus === 'delivered' ||
              n.targetDeliveryStatus === 'returned' ||
              n.targetDeliveryStatus === 'cancelled')) ||
          (ex.delivery_status === 'shipped' &&
            (n.targetDeliveryStatus === 'delivered' ||
              n.targetDeliveryStatus === 'returned' ||
              n.targetDeliveryStatus === 'cancelled')) ||
          (ex.delivery_status === 'delivered' && n.targetDeliveryStatus === 'returned') ||
          (ex.delivery_status === 'cancelled' && !n.isCancelled && !n.isReturnRequested)
        ) {
          patch.delivery_status = n.targetDeliveryStatus;
          if (ex.delivery_status === 'cancelled' && !n.isPendingCancel) {
            patch.is_pinned = false;
            patch.issue_tag = null;
            patch.courier_last_status = isCourierActiveOrDoneShp(n.shopeeStatus) ? n.shopeeStatus : null;
            patch.courier_last_checked_at = nowSyncIso;
          }
        }
        if (n.isCancelled && n.cancelledCourierStatus) {
          const curLast = String(ex.courier_last_status || '').trim();
          const curHasDetail = /^CANCELLED\s*\(.+\)$/i.test(curLast);
          const targetHasDetail = /^CANCELLED\s*\(.+\)$/i.test(n.cancelledCourierStatus);
          if ((targetHasDetail && curLast !== n.cancelledCourierStatus) || (!curHasDetail && curLast !== n.cancelledCourierStatus)) {
            patch.courier_last_status = n.cancelledCourierStatus;
            patch.courier_last_checked_at = nowSyncIso;
          }
        }
        if (Object.keys(patch).length > 0) {
          ntUpdates.push({ id: ex.id, patch });
        }
      } else {
        ntInserts.push({
          tracking_no: `SHP-${n.orderNo}`,
          order_no: n.orderNo,
          channel: 'shopee',
          courier: normalizedCourier,
          delivery_status: n.targetDeliveryStatus,
          shipped_at: n.shippedAtIso,
          scanned_by: 'api_shopee',
          store_name: store.store_name,
          courier_last_status: n.isCancelled ? n.cancelledCourierStatus || n.shopeeStatus : null,
          courier_last_checked_at: n.isCancelled ? nowSyncIso : null,
          item_summary: n.itemSummary || null,
          order_note: n.orderNote,
        });
      }
    }
    if (ntInserts.length > 0) {
      for (let i = 0; i < ntInserts.length; i += 100) {
        await supabase
          .from('shipments')
          .upsert(ntInserts.slice(i, i + 100), { onConflict: 'tracking_no', ignoreDuplicates: true });
      }
      shipmentsUpserted += ntInserts.length;
    }
    for (let i = 0; i < ntUpdates.length; i += 20) {
      await Promise.all(
        ntUpdates.slice(i, i + 20).map((u) =>
          supabase.from('shipments').update(u.patch).eq('id', u.id)
        )
      );
    }
  }

  // 5. Auto-Sync status print untuk pesanan PROCESSED (Siap Pickup / Ada Resi) yang diatur langsung di Shopee Seller Center
  if (!options?.skipAutoMarkSellerCenterPrint && readyPickupFromScOrderNos.length > 0) {
    await autoMarkReadyPickupFromSellerCenter(supabase, {
      readyOrderNos: readyPickupFromScOrderNos,
      sourceLabel: 'Shopee Seller Center (Auto-Sync)',
    });
  }

  return {
    ok: true,
    fetched: rawOrders.length,
    orders_upserted: ordersUpserted,
    shipments_upserted: shipmentsUpserted,
    shipments_linked: shipmentsLinked,
    escrow_enriched: escrowEnriched,
    skipped,
  };
}

/**
 * Ambil tracking number Shopee secara paralel terkendali (batch 8) khusus untuk order yang belum punya resi di DB.
 */
async function resolveMissingTrackingNumbers(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  rawOrders: Array<Record<string, unknown>>,
  prefilledMap?: Map<string, string>
): Promise<Map<string, string>> {
  const result = new Map<string, string>(prefilledMap ? Array.from(prefilledMap.entries()) : []);
  const candidates: Array<{ orderSn: string; packageNumber?: string | null; priority: number }> = [];

  for (const ord of rawOrders) {
    const sn = String(ord.order_sn || '').trim();
    const st = String(ord.order_status || '').toUpperCase();
    // READY_TO_SHIP belum punya tracking number di Shopee -> hemat panggilan API!
    if (!sn || st === 'UNPAID' || st === 'READY_TO_SHIP' || result.has(sn)) continue;

    const inlineTrack = String(ord.tracking_no || ord.tracking_number || '').trim();
    if (inlineTrack) {
      result.set(sn, inlineTrack);
      continue;
    }

    const packages = Array.isArray(ord.package_list)
      ? (ord.package_list as Array<Record<string, unknown>>)
      : [];
    const pkgNo = packages[0]?.package_number ? String(packages[0].package_number) : null;
    const logSt = String(packages[0]?.logistics_status || '').toUpperCase();
    const cr = String(ord.cancel_reason || '');
    const hasPickup = Boolean(ord.pickup_done_time && Number(ord.pickup_done_time) > 0);
    const isCancel = st === 'CANCELLED';
    const isFailedOrPickedUpCancel =
      isCancel && (hasPickup || logSt.includes('FAILED') || isShopeeFailedDeliveryText(cr));
    // Lewati pesanan batal SEBELUM pickup agar kuota get_tracking_number tidak terbuang & seluruh Failed Delivery pasti kebagian resi asli!
    if (isCancel && !isFailedOrPickedUpCancel) continue;

    const priority = isFailedOrPickedUpCancel || st === 'TO_RETURN' ? 0 : st === 'PROCESSED' || st === 'SHIPPED' ? 1 : 2;
    candidates.push({ orderSn: sn, packageNumber: pkgNo, priority });
  }

  candidates.sort((a, b) => a.priority - b.priority);

  if (candidates.length === 0) return result;

  const alreadyHasTrack = new Set<string>();
  const snList = candidates.map((c) => c.orderSn);
  for (let i = 0; i < snList.length; i += 100) {
    const slice = snList.slice(i, i + 100);
    const { data: existingShips } = await supabase
      .from('shipments')
      .select('order_no, tracking_no')
      .in('order_no', slice);
    for (const row of existingShips ?? []) {
      const trk = String(row.tracking_no || '').trim();
      if (row.order_no && trk && !trk.startsWith('ORD-') && !trk.startsWith('SHP-')) {
        alreadyHasTrack.add(String(row.order_no));
        result.set(String(row.order_no), trk);
      }
    }
  }

  const toFetch = candidates.filter((c) => !alreadyHasTrack.has(c.orderSn)).slice(0, 350);
  const CONCURRENCY = 12;
  for (let i = 0; i < toFetch.length; i += CONCURRENCY) {
    const batch = toFetch.slice(i, i + CONCURRENCY);
    const settled = await Promise.all(
      batch.map(async (item) => {
        try {
          const res = await fetchShopeeTrackingNumber({
            store,
            orderSn: item.orderSn,
            packageNumber: item.packageNumber,
          });
          return { orderSn: item.orderSn, tracking: res.ok ? res.tracking_number : '' };
        } catch {
          return { orderSn: item.orderSn, tracking: '' };
        }
      })
    );
    for (const s of settled) {
      if (s.tracking) result.set(s.orderSn, s.tracking);
    }
  }

  return result;
}

export interface ShopeeReconcileStatusSummary {
  ok: boolean;
  live_ready_to_ship: number;
  live_processed: number;
  live_perlu_dikirim_total: number;
  stale_checked: number;
  promoted_to_delivered: number;
  promoted_to_shipped: number;
  promoted_to_cancelled: number;
  error?: string;
}

/**
 * Rekonsiliasi status aktif Shopee agar tab "Perlu Dikirim" di SAPAPA OPS HUB 100% cocok 1:1
 * dengan Shopee Seller Center (`READY_TO_SHIP + PROCESSED + RETRY_SHIP`).
 */
export async function reconcileActiveShopeeStatuses(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  options?: { alreadyUpsertedOrderSns?: Set<string> }
): Promise<ShopeeReconcileStatusSummary> {
  const ready = await ensureFreshShopeeStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      live_ready_to_ship: 0,
      live_processed: 0,
      live_perlu_dikirim_total: 0,
      stale_checked: 0,
      promoted_to_delivered: 0,
      promoted_to_shipped: 0,
      promoted_to_cancelled: 0,
      error: ready.error,
    };
  }

  const timeTo = Math.floor(Date.now() / 1000);
  const timeFrom = timeTo - 14 * 86400;

  const fetchAllSnsByStatus = async (
    orderStatus: 'READY_TO_SHIP' | 'PROCESSED' | 'RETRY_SHIP'
  ): Promise<string[]> => {
    const out: string[] = [];
    let cursor: string | undefined;
    for (let page = 0; page < 5; page++) {
      const res = await fetchShopeeOrderListPage({
        store: ready.store,
        timeFrom,
        timeTo,
        timeRangeField: 'create_time',
        orderStatus,
        pageSize: 100,
        cursor,
      });
      if (!res.ok) break;
      out.push(...res.orderSnList);
      if (!res.more || !res.nextCursor || res.orderSnList.length === 0) break;
      cursor = res.nextCursor;
    }
    return out;
  };

  const [rtsSns, procSns, retrySns] = await Promise.all([
    fetchAllSnsByStatus('READY_TO_SHIP'),
    fetchAllSnsByStatus('PROCESSED'),
    fetchAllSnsByStatus('RETRY_SHIP'),
  ]);

  const livePerluSns = Array.from(new Set([...rtsSns, ...procSns, ...retrySns]));
  const livePerluSet = new Set(livePerluSns);

  const perluToFetch = options?.alreadyUpsertedOrderSns
    ? livePerluSns.filter((sn) => !options.alreadyUpsertedOrderSns!.has(sn))
    : livePerluSns;

  if (perluToFetch.length > 0) {
    const rawLive: Array<Record<string, unknown>> = [];
    const perluChunks: string[][] = [];
    for (let i = 0; i < perluToFetch.length; i += 50) {
      perluChunks.push(perluToFetch.slice(i, i + 50));
    }
    for (let i = 0; i < perluChunks.length; i += 4) {
      const wave = await Promise.all(
        perluChunks.slice(i, i + 4).map((chunk) =>
          fetchShopeeOrderDetails({
            store: ready.store,
            orderSnList: chunk,
          })
        )
      );
      for (const det of wave) {
        if (det.ok) rawLive.push(...det.orders);
      }
    }
    if (rawLive.length > 0) {
      const trkMap = await resolveMissingTrackingNumbers(supabase, ready.store, rawLive);
      await upsertShopeeOrdersIntoOpsHub(supabase, ready.store, rawLive, trkMap, {
        skipEscrowFetch: true,
      });
    }
  }

  // Temukan order Shopee di DB yang masih terlihat "Perlu Dikirim" namun tidak lagi ada di livePerluSet
  const [{ data: shOrders }, { data: shShips }] = await Promise.all([
    fetchAllRows<{ id: string; order_no: string; status: string }>((from, to) =>
      supabase
        .from('orders')
        .select('id, order_no, status')
        .eq('channel', 'shopee')
        .neq('status', 'cancelled')
        .range(from, to)
    ),
    fetchAllRows<{ id: string; order_no: string | null; delivery_status: string }>((from, to) =>
      supabase
        .from('shipments')
        .select('id, order_no, delivery_status')
        .eq('channel', 'shopee')
        .not('order_no', 'is', null)
        .range(from, to)
    ),
  ]);

  const shipByOrd = new Map<string, { id: string; delivery_status: string }>();
  for (const s of shShips) {
    if (s.order_no) {
      shipByOrd.set(String(s.order_no).trim(), {
        id: String(s.id),
        delivery_status: String(s.delivery_status),
      });
    }
  }

  const staleSns: string[] = [];
  for (const o of shOrders) {
    const ono = String(o.order_no || '').trim();
    if (!ono || livePerluSet.has(ono)) continue;
    const ship = shipByOrd.get(ono);
    if (!ship || ship.delivery_status === 'pending_scan') {
      staleSns.push(ono);
    }
  }

  let promotedDelivered = 0;
  let promotedShipped = 0;
  let promotedCancelled = 0;
  const refreshedRaw: Array<Record<string, unknown>> = [];

  const staleChunks: string[][] = [];
  for (let i = 0; i < staleSns.length; i += 50) {
    staleChunks.push(staleSns.slice(i, i + 50));
  }
  for (let i = 0; i < staleChunks.length; i += 4) {
    const wave = await Promise.all(
      staleChunks.slice(i, i + 4).map((chunk) =>
        fetchShopeeOrderDetails({
          store: ready.store,
          orderSnList: chunk,
        })
      )
    );
    for (const det of wave) {
      if (!det.ok) continue;
      for (const o of det.orders) {
        const st = String(o.order_status || '').toUpperCase();
        if (st === 'COMPLETED') promotedDelivered += 1;
        else if (st === 'SHIPPED' || st === 'TO_CONFIRM_RECEIVE') promotedShipped += 1;
        else if (st === 'CANCELLED') promotedCancelled += 1;
        refreshedRaw.push(o);
      }
    }
  }

  if (refreshedRaw.length > 0) {
    const trkMap = await resolveMissingTrackingNumbers(supabase, ready.store, refreshedRaw);
    await upsertShopeeOrdersIntoOpsHub(supabase, ready.store, refreshedRaw, trkMap, {
      skipEscrowFetch: true,
    });
  }

  return {
    ok: true,
    live_ready_to_ship: rtsSns.length + retrySns.length,
    live_processed: procSns.length,
    live_perlu_dikirim_total: livePerluSns.length,
    stale_checked: staleSns.length,
    promoted_to_delivered: promotedDelivered,
    promoted_to_shipped: promotedShipped,
    promoted_to_cancelled: promotedCancelled,
  };
}

/**
 * Tarik pesanan Shopee (maks 14 hari / hingga 600 pesanan terbaru) + detail + nomor resi + escrow aktual + rekonsiliasi status.
 */
export async function syncShopeeOrdersForStore(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  lookbackDays = 7,
  options?: {
    skipReconcile?: boolean;
    maxPages?: number;
    timeFromSec?: number;
    timeToSec?: number;
    skipEscrowFetch?: boolean;
  }
): Promise<ShopeeSyncSummary> {
  const ready = await ensureFreshShopeeStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      fetched: 0,
      orders_upserted: 0,
      shipments_upserted: 0,
      shipments_linked: 0,
      escrow_enriched: 0,
      skipped: 0,
      error: ready.error,
    };
  }

  const safeDays = Math.min(14, Math.max(1, Math.floor(lookbackDays || 7)));
  const timeTo = options?.timeToSec ? Math.floor(options.timeToSec) : Math.floor(Date.now() / 1000);
  const timeFrom = options?.timeFromSec
    ? Math.floor(options.timeFromSec)
    : timeTo - safeDays * 24 * 3600;
  const maxPages = Math.min(25, Math.max(1, options?.maxPages ?? 6));

  const allOrderSns: string[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < maxPages; page++) {
    const listRes = await fetchShopeeOrderListPage({
      store: ready.store,
      timeFrom,
      timeTo,
      timeRangeField: 'create_time',
      pageSize: 100,
      cursor,
    });
    if (!listRes.ok) {
      return {
        ok: false,
        fetched: allOrderSns.length,
        orders_upserted: 0,
        shipments_upserted: 0,
        shipments_linked: 0,
        escrow_enriched: 0,
        skipped: 0,
        error: listRes.error,
      };
    }
    allOrderSns.push(...listRes.orderSnList);
    if (!listRes.more || !listRes.nextCursor || listRes.orderSnList.length === 0) break;
    cursor = listRes.nextCursor;
  }

  let upsertSummary: ShopeeSyncSummary = {
    ok: true,
    fetched: 0,
    orders_upserted: 0,
    shipments_upserted: 0,
    shipments_linked: 0,
    escrow_enriched: 0,
    skipped: 0,
  };

  if (allOrderSns.length > 0) {
    const rawOrders: Array<Record<string, unknown>> = [];
    const detailChunks: string[][] = [];
    for (let i = 0; i < allOrderSns.length; i += 50) {
      detailChunks.push(allOrderSns.slice(i, i + 50));
    }
    for (let i = 0; i < detailChunks.length; i += 4) {
      const wave = await Promise.all(
        detailChunks.slice(i, i + 4).map((chunk) =>
          fetchShopeeOrderDetails({
            store: ready.store,
            orderSnList: chunk,
          })
        )
      );
      for (const detRes of wave) {
        if (!detRes.ok) {
          return {
            ok: false,
            fetched: rawOrders.length,
            orders_upserted: 0,
            shipments_upserted: 0,
            shipments_linked: 0,
            escrow_enriched: 0,
            skipped: 0,
            error: detRes.error,
          };
        }
        rawOrders.push(...detRes.orders);
      }
    }

    const trackingMap = await resolveMissingTrackingNumbers(supabase, ready.store, rawOrders);
    upsertSummary = await upsertShopeeOrdersIntoOpsHub(supabase, ready.store, rawOrders, trackingMap, {
      skipEscrowFetch: Boolean(options?.skipEscrowFetch),
    });
  }

  if (upsertSummary.ok && !options?.skipReconcile) {
    await reconcileActiveShopeeStatuses(supabase, ready.store, {
      alreadyUpsertedOrderSns: new Set(allOrderSns),
    });
  }

  return upsertSummary;
}

/**
 * Sinkronisasi cepat 1 pesanan Shopee berdasarkan `order_sn` (dipanggil real-time oleh Webhook Push code 3 & 4).
 */
export async function syncSingleShopeeOrderBySn(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  orderSn: string,
  knownTrackingNo?: string | null
): Promise<ShopeeSyncSummary> {
  const cleanSn = orderSn.trim();
  if (!cleanSn) {
    return {
      ok: false,
      fetched: 0,
      orders_upserted: 0,
      shipments_upserted: 0,
      shipments_linked: 0,
      escrow_enriched: 0,
      skipped: 0,
      error: 'order_sn kosong.',
    };
  }

  const ready = await ensureFreshShopeeStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      fetched: 0,
      orders_upserted: 0,
      shipments_upserted: 0,
      shipments_linked: 0,
      escrow_enriched: 0,
      skipped: 0,
      error: ready.error,
    };
  }

  const detRes = await fetchShopeeOrderDetails({
    store: ready.store,
    orderSnList: [cleanSn],
  });
  if (!detRes.ok) {
    return {
      ok: false,
      fetched: 0,
      orders_upserted: 0,
      shipments_upserted: 0,
      shipments_linked: 0,
      escrow_enriched: 0,
      skipped: 0,
      error: detRes.error,
    };
  }

  const prefilled = new Map<string, string>();
  if (knownTrackingNo && knownTrackingNo.trim()) {
    prefilled.set(cleanSn, knownTrackingNo.trim());
  }
  const trackingMap = await resolveMissingTrackingNumbers(
    supabase,
    ready.store,
    detRes.orders,
    prefilled
  );
  return upsertShopeeOrdersIntoOpsHub(supabase, ready.store, detRes.orders, trackingMap, {
    // Tarik live Escrow Detail untuk 1 order webhook (~250ms, fail-safe fallback ke estimasi)
    // agar pesanan Shopee baru LANGSUNG memakai potongan biaya 100% AKTUAL sejak detik pertama!
    skipEscrowFetch: false,
    // Webhook satuan Shopee TIDAK boleh auto-mark status print agar tidak balapan dengan batch cetak aktif Ops Hub!
    skipAutoMarkSellerCenterPrint: true,
  });
}

// ============================================================================
// SHOPEE FINANCE / ESCROW ACTUAL PER-ORDER FEE SYNC (100% AKURAT PER PESANAN!)
// ============================================================================

export interface ShopeeFinanceSyncSummary {
  ok: boolean;
  orders_scanned: number;
  orders_settled_updated: number;
  total_actual_revenue_rp: number;
  total_actual_fees_rp: number;
  total_affiliate_fee_rp: number;
  avg_fee_pct: number;
  error?: string;
}

/**
 * Tarik rincian biaya AKTUAL per pesanan Shopee via `/api/v2/payment/get_escrow_detail`:
 * - Harga jual aktual tiap pesanan (`order_selling_price - voucher_from_seller`)
 * - Potongan aktual tiap pesanan (`commission_fee`, `service_fee`, `order_ams_commission_fee` Afiliasi,
 *   `seller_order_processing_fee` Rp 1.250, `withholding_tax` PPh 22, proteksi kirim, biaya teknis/ads escrow)
 * - Dana cair bersih (`escrow_amount`) — 100% cocok dengan Shopee Seller Center!
 */
export async function syncShopeeFinanceSettlements(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  maxOrders = 120
): Promise<ShopeeFinanceSyncSummary> {
  const ready = await ensureFreshShopeeStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      orders_scanned: 0,
      orders_settled_updated: 0,
      total_actual_revenue_rp: 0,
      total_actual_fees_rp: 0,
      total_affiliate_fee_rp: 0,
      avg_fee_pct: 0,
      error: ready.error,
    };
  }

  const { data: recentOrders } = await fetchAllRows<{
    id: string;
    order_no: string;
    gross_amount: number;
    admin_fee: number;
    net_amount: number;
    notes: string | null;
    status: string;
    order_date: string;
    settlement_status?: string | null;
  }>(
    (from, to) =>
      supabase
        .from('orders')
        .select('id, order_no, gross_amount, admin_fee, net_amount, notes, status, order_date, settlement_status')
        .eq('channel', 'shopee')
        .neq('status', 'cancelled')
        .order('order_date', { ascending: false })
        .order('created_at', { ascending: false })
        .range(from, to),
    { pageSize: 1000, maxRows: 25000, initialParallel: true }
  );

  // Cek pesanan yang sudah berstatus delivered agar Escrow-nya langsung ditandai settlement_status='settled'
  const deliveredOrderNos = new Set<string>();
  const { data: delivShips } = await fetchAllRows<{ order_no: string | null }>(
    (from, to) =>
      supabase
        .from('shipments')
        .select('order_no')
        .eq('channel', 'shopee')
        .eq('delivery_status', 'delivered')
        .not('order_no', 'is', null)
        .range(from, to),
    { pageSize: 1000, maxRows: 25000, initialParallel: true }
  );
  for (const s of delivShips ?? []) {
    if (s.order_no) deliveredOrderNos.add(String(s.order_no).trim());
  }

  // Tarik seluruh daftar escrow 14 hari terakhir dari Shopee `get_escrow_list` (hingga 25 halaman = 2.500 order):
  // 1) Tandai semua order yang benar-benar sudah cair sebagai `settlement_status = 'settled'` (mencegah angka "Uang di Jalan" menggelembung!)
  // 2) Deteksi semua pesanan minus (`payout_amount < 0`) untuk enrichment detail ongkir retur
  const negativeEscrowOrderNos = new Set<string>();
  const releasedEscrowOrderNos = new Set<string>();
  try {
    const nowSec = Math.floor(Date.now() / 1000);
    for (let pageNo = 1; pageNo <= 25; pageNo += 1) {
      const escRes = await fetchShopeeEscrowList({
        store: ready.store,
        releaseTimeFrom: nowSec - 14 * 86400,
        releaseTimeTo: nowSec,
        pageNo,
        pageSize: 100,
      });
      if (!escRes.ok) break;
      for (const item of escRes.escrow_list) {
        const sn = String(item.order_sn || '').trim();
        if (!sn) continue;
        releasedEscrowOrderNos.add(sn);
        if (Number(item.payout_amount || 0) < 0) {
          negativeEscrowOrderNos.add(sn);
        }
      }
      if (!escRes.more || escRes.escrow_list.length === 0) break;
    }

    // Batch-update status `settled` untuk seluruh order yang sudah rilis cair dari Shopee Escrow
    if (releasedEscrowOrderNos.size > 0) {
      const releasedArr = Array.from(releasedEscrowOrderNos);
      for (let i = 0; i < releasedArr.length; i += 100) {
        const chunk = releasedArr.slice(i, i + 100);
        await Promise.all([
          supabase
            .from('orders')
            .update({ settlement_status: 'settled' })
            .eq('channel', 'shopee')
            .neq('settlement_status', 'settled')
            .in('order_no', chunk),
          supabase
            .from('shipments')
            .update({ settlement_status: 'settled' })
            .eq('channel', 'shopee')
            .neq('settlement_status', 'settled')
            .in('order_no', chunk),
          supabase
            .from('shipments')
            .update({ delivery_status: 'delivered' })
            .eq('channel', 'shopee')
            .eq('delivery_status', 'shipped')
            .in('order_no', chunk),
        ]);
      }
    }
  } catch {
    // non-fatal
  }

  const candidates = (recentOrders ?? [])
    .map((o) => ({
      id: String(o.id),
      order_no: String(o.order_no || '').trim(),
      status: String(o.status || ''),
      settlement_status: String(o.settlement_status || ''),
      net_amount: Number(o.net_amount || 0),
      notes: o.notes ? String(o.notes) : null,
      decoded: decodeOrderNotesWithFees(o.notes ? String(o.notes) : null, 'shopee'),
    }))
    .filter((o) => Boolean(o.order_no));

  // Prioritaskan:
  // 1) Pesanan minus/retur yang belum punya angka minus
  // 2) Pesanan yang belum punya actual_settlement (EST -> ACTUAL)
  // 3) Pesanan yang baru rilis cair di `get_escrow_list` (refresh komponen post-shipment spt proteksi kirim / biaya teknis escrow)
  // 4) Pesanan actual lainnya (refresh berkala)
  const priorityNegOrRet = candidates.filter(
    (c) =>
      (negativeEscrowOrderNos.has(c.order_no) || c.status === 'returned') &&
      c.net_amount >= 0
  );
  const prioritySet = new Set(priorityNegOrRet.map((c) => c.id));
  const notActualYet = candidates.filter(
    (c) => !prioritySet.has(c.id) && c.decoded.breakdown?.source !== 'actual_settlement'
  );
  for (const c of notActualYet) prioritySet.add(c.id);
  const newlyReleasedNeedFinalRefresh = candidates.filter(
    (c) =>
      !prioritySet.has(c.id) &&
      releasedEscrowOrderNos.has(c.order_no) &&
      c.settlement_status !== 'settled'
  );
  for (const c of newlyReleasedNeedFinalRefresh) prioritySet.add(c.id);
  const unsettledFirst = [
    ...priorityNegOrRet,
    ...notActualYet,
    ...newlyReleasedNeedFinalRefresh,
    ...candidates.filter((c) => !prioritySet.has(c.id)),
  ].slice(0, maxOrders);

  let updated = 0;
  let totalRev = 0;
  let totalFees = 0;
  let totalAff = 0;

  for (let i = 0; i < unsettledFirst.length; i += 8) {
    const batch = unsettledFirst.slice(i, i + 8);
    const results = await Promise.all(
      batch.map(async (ord) => {
        const res = await fetchShopeeEscrowDetail({ store: ready.store, orderSn: ord.order_no });
        if (!res.ok || !res.order_income) return null;
        const parsed = parseShopeeEscrowDetail(res.order_income, ord.decoded.breakdown);
        if (!parsed) return null;
        const inc = res.order_income as Record<string, unknown>;
        const lostComp = Math.max(0, Math.round(Number(inc.seller_lost_compensation || 0)));
        const rsfClaim = Math.max(0, Math.round(Number(inc.rsf_seller_protection_fee_claim_amount || 0)));
        return { ord, parsed, compAmount: lostComp + rsfClaim };
      })
    );

    const dbTasks: Array<PromiseLike<unknown>> = [];
    for (const hit of results) {
      if (!hit) continue;
      const { ord, parsed, compAmount } = hit;
      totalRev += parsed.seller_revenue;
      totalFees += parsed.total_fees;
      totalAff += parsed.affiliate_commission;
      updated += 1;
      const shouldMarkSettled =
        releasedEscrowOrderNos.has(ord.order_no) ||
        deliveredOrderNos.has(ord.order_no) ||
        ord.status === 'returned' ||
        parsed.net_settlement < 0;
      dbTasks.push(
        supabase
          .from('orders')
          .update({
            gross_amount: parsed.seller_revenue,
            admin_fee: parsed.total_fees,
            net_amount: parsed.net_settlement,
            notes: encodeOrderNotesWithFees(ord.decoded.cleanNote, parsed),
            ...(shouldMarkSettled
              ? { settlement_status: 'settled', settled_amount: parsed.net_settlement }
              : {}),
          })
          .eq('id', ord.id)
      );
      if (compAmount > 0) {
        const refId = `shopee_reimb_${ord.order_no}`;
        dbTasks.push(
          (async () => {
            const { data: ex } = await supabase
              .from('cashflow')
              .select('id, amount')
              .eq('reference_id', refId)
              .maybeSingle();
            if (ex) {
              if (Number(ex.amount || 0) !== compAmount) {
                await supabase.from('cashflow').update({ amount: compAmount }).eq('id', ex.id);
              }
            } else {
              await supabase.from('cashflow').insert({
                flow_date: getTodayDateWIB(),
                flow_type: 'in',
                category: 'kompensasi_marketplace',
                channel: 'shopee',
                amount: compAmount,
                description: `Kompensasi Kurir/Proteksi Shopee (Order #${ord.order_no})`,
                reference_id: refId,
              });
            }
          })()
        );
      }
    }
    if (dbTasks.length > 0) await Promise.all(dbTasks);
  }

  return {
    ok: true,
    orders_scanned: unsettledFirst.length,
    orders_settled_updated: updated,
    total_actual_revenue_rp: totalRev,
    total_actual_fees_rp: totalFees,
    total_affiliate_fee_rp: totalAff,
    avg_fee_pct: totalRev > 0 ? Number(((totalFees / totalRev) * 100).toFixed(2)) : 0,
  };
}

// ============================================================================
// SHOPEE CATALOG / PRODUCT MATCHING & SYNC KE MASTER DAFTAR PRODUK
// - Memakai logika pintar `OmnichannelSkuIndex` untuk menyamakan produk Shopee ke Master SKU
//   yang sama dengan TikTok (tidak membuat produk duplikat!)
// - Memperbarui `harga_jual_shopee` katalog tanpa menimpa `harga_jual_tiktok` atau `stock_qty` master
// - Menautkan `sku_mappings` (`marketplace_item_id`, `marketplace_model_id`) untuk auto-sync stok lintas channel
// ============================================================================

export interface ShopeeProductSyncSummary {
  ok: boolean;
  products_fetched: number;
  models_fetched: number;
  variants_matched: number;
  prices_updated: number;
  mappings_upserted: number;
  unmatched_models: number;
  unmatched_samples: string[];
  live_item_ids?: string[];
  live_stock_by_variant?: Record<string, number>;
  error?: string;
}

export async function syncShopeeProductsToOpsHub(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  maxItems = 600
): Promise<ShopeeProductSyncSummary> {
  const ready = await ensureFreshShopeeStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      products_fetched: 0,
      models_fetched: 0,
      variants_matched: 0,
      prices_updated: 0,
      mappings_upserted: 0,
      unmatched_models: 0,
      unmatched_samples: [],
      error: ready.error,
    };
  }

  // 1. Tarik semua item_id aktif Shopee (`NORMAL`)
  const allItemIds: number[] = [];
  let offset = 0;
  for (let page = 0; page < 10; page++) {
    const res = await fetchShopeeItemListPage({
      store: ready.store,
      offset,
      pageSize: 100,
      itemStatus: 'NORMAL',
    });
    if (!res.ok) {
      return {
        ok: false,
        products_fetched: allItemIds.length,
        models_fetched: 0,
        variants_matched: 0,
        prices_updated: 0,
        mappings_upserted: 0,
        unmatched_models: 0,
        unmatched_samples: [],
        error: res.error,
      };
    }
    allItemIds.push(...res.itemIds);
    if (!res.hasNextPage || res.itemIds.length === 0 || allItemIds.length >= maxItems) break;
    offset = res.nextOffset;
  }

  const targetItemIds = Array.from(new Set(allItemIds)).slice(0, maxItems);
  if (targetItemIds.length === 0) {
    return {
      ok: true,
      products_fetched: 0,
      models_fetched: 0,
      variants_matched: 0,
      prices_updated: 0,
      mappings_upserted: 0,
      unmatched_models: 0,
      unmatched_samples: [],
    };
  }

  // 2. Tarik info dasar item (chunks of 50) + muat Master Katalog & mapping existing secara paralel
  const [baseItems, variantsRes, existingMapRes] = await Promise.all([
    (async () => {
      const out: Array<Record<string, unknown>> = [];
      for (let i = 0; i < targetItemIds.length; i += 50) {
        const res = await fetchShopeeItemBaseInfo({
          store: ready.store,
          itemIdList: targetItemIds.slice(i, i + 50),
        });
        if (res.ok) out.push(...res.items);
      }
      return out;
    })(),
    fetchAllRows<VariantLookupRow & { stock_qty?: number }>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, sku, color, size, hpp, harga_jual_shopee, harga_fix, stock_qty, products(name)')
        .range(from, to)
    ),
    fetchAllRows<SkuMappingRecord>((from, to) =>
      supabase.from('sku_mappings').select('*').eq('channel', 'shopee').range(from, to)
    ),
  ]);

  const variantRows = variantsRes.data;
  const existingMaps = existingMapRes.data;
  const skuIndex = buildOmnichannelSkuIndex(variantRows, existingMaps, ready.store.id);

  const variantById = new Map<string, VariantLookupRow & { stock_qty?: number }>();
  for (const v of variantRows) variantById.set(v.id, v);

  const mapByItemModelKey = new Map<string, SkuMappingRecord>();
  for (const m of existingMaps) {
    if (m.store_id && m.store_id !== ready.store.id) continue;
    const key = `${String(m.marketplace_item_id || '')}:${String(m.marketplace_model_id || '0')}`;
    if (m.marketplace_item_id) mapByItemModelKey.set(key, m);
  }

  // 3. Tarik daftar model untuk item ber-variasi (`has_model = true`) secara paralel terkendali (concurrency 20)
  const itemsWithModel = baseItems.filter((it) => Boolean(it.has_model));
  const modelsByItemId = new Map<number, Array<Record<string, unknown>>>();

  for (let i = 0; i < itemsWithModel.length; i += 20) {
    const batch = itemsWithModel.slice(i, i + 20);
    const settled = await Promise.all(
      batch.map(async (it) => {
        const iid = Number(it.item_id || 0);
        if (!iid) return null;
        const mRes = await fetchShopeeModelList({ store: ready.store, itemId: iid });
        return { iid, models: mRes.ok ? mRes.models : [] };
      })
    );
    for (const s of settled) {
      if (s && s.models.length > 0) modelsByItemId.set(s.iid, s.models);
    }
  }

  // 4. Cocokkan tiap SKU/Variasi Shopee ke Master Katalog SAPAPA (`product_variants`)
  let modelsFetched = 0;
  let unmatchedModels = 0;
  const unmatchedSamples: string[] = [];
  const matchedVariantIds = new Set<string>();
  const bestPriceByVariantId = new Map<string, { price: number; stock: number }>();
  const liveStockByVariant: Record<string, number> = {};
  const mappingUpserts: Array<{
    existingId?: string;
    payload: Record<string, unknown>;
  }> = [];
  const seenMappingKeys = new Set<string>();
  const nowIso = new Date().toISOString();

  const extractShopeeStock = (obj: Record<string, unknown>): number => {
    const sv2 = (obj.stock_info_v2 ?? {}) as Record<string, unknown>;
    const summary = (sv2.summary_info ?? {}) as Record<string, unknown>;
    if (summary.total_available_stock !== undefined) {
      return Math.max(0, Math.floor(Number(summary.total_available_stock || 0)));
    }
    const sellerStock = Array.isArray(sv2.seller_stock)
      ? (sv2.seller_stock as Array<Record<string, unknown>>)
      : [];
    if (sellerStock.length > 0) {
      return sellerStock.reduce((s, st) => s + Math.max(0, Math.floor(Number(st.stock || 0))), 0);
    }
    return 0;
  };

  const extractShopeePrice = (obj: Record<string, unknown>): number => {
    const priceArr = Array.isArray(obj.price_info)
      ? (obj.price_info as Array<Record<string, unknown>>)
      : [];
    const first = priceArr[0];
    if (!first) return 0;
    return Math.max(0, Math.round(Number(first.current_price || first.original_price || 0)));
  };

  for (const item of baseItems) {
    const itemId = Number(item.item_id || 0);
    if (!itemId) continue;
    const itemName = String(item.item_name || '').trim();
    const itemSku = String(item.item_sku || '').trim();
    const models = modelsByItemId.get(itemId) ?? [];

    const unitList =
      models.length > 0
        ? models.map((m) => ({
            modelId: String(m.model_id || '0'),
            modelName: String(m.model_name || '').trim(),
            modelSku: String(m.model_sku || itemSku || '').trim(),
            price: extractShopeePrice(m) || extractShopeePrice(item),
            stock: extractShopeeStock(m),
          }))
        : [
            {
              modelId: '0',
              modelName: '',
              modelSku: itemSku,
              price: extractShopeePrice(item),
              stock: extractShopeeStock(item),
            },
          ];

    for (const u of unitList) {
      modelsFetched += 1;
      const itemModelKey = `${itemId}:${u.modelId}`;
      const existingMap = mapByItemModelKey.get(itemModelKey);

      let matchedVariantId = '';
      let matchedMasterSku = '';

      if (existingMap && Array.isArray(existingMap.components) && existingMap.components.length === 1) {
        const comp = existingMap.components[0];
        if (comp?.variant_id && variantById.has(comp.variant_id)) {
          matchedVariantId = comp.variant_id;
          matchedMasterSku = variantById.get(comp.variant_id)!.sku.toUpperCase();
        }
      }

      if (!matchedVariantId) {
        const [resolved] = resolveMarketplaceLineItem({
          sellerSku: u.modelSku || itemSku || itemName,
          skuName: u.modelName,
          productTitle: itemName,
          itemId,
          modelId: u.modelId,
          channel: 'shopee',
          index: skuIndex,
        });
        const isKidsInput = /\bkids\b|\banak\b/i.test(`${itemName} ${u.modelSku}`);
        const isKidsResolved = resolved ? /\bkids\b|\banak\b/i.test(resolved.sku) : false;
        if (resolved && resolved.variant_id && !(isKidsInput && !isKidsResolved)) {
          matchedVariantId = resolved.variant_id;
          matchedMasterSku = resolved.sku.toUpperCase();
        }
      }

      if (!matchedVariantId) {
        unmatchedModels += 1;
        if (unmatchedSamples.length < 15) {
          unmatchedSamples.push(
            `${u.modelSku || itemName.slice(0, 32)}${u.modelName ? ` (${u.modelName})` : ''}`
          );
        }
        continue;
      }

      matchedVariantIds.add(matchedVariantId);
      const prevShLive = liveStockByVariant[matchedVariantId] ?? 0;
      liveStockByVariant[matchedVariantId] = Math.max(prevShLive, u.stock);

      // Catat harga katalog Shopee paling aktif (prioritaskan listing yang ada stoknya)
      if (u.price > 0) {
        const prev = bestPriceByVariantId.get(matchedVariantId);
        if (!prev || (u.stock > 0 && prev.stock === 0) || u.stock > prev.stock) {
          bestPriceByVariantId.set(matchedVariantId, { price: u.price, stock: u.stock });
        }
      }

      if (!seenMappingKeys.has(itemModelKey)) {
        seenMappingKeys.add(itemModelKey);
        const nextProductName = itemName.slice(0, 180);
        const isExistingManual = Boolean(
          existingMap && String(existingMap.notes || '').toLowerCase().includes('cocok manual')
        );
        const existingCompVarId =
          existingMap &&
          Array.isArray(existingMap.components) &&
          existingMap.components.length === 1
            ? String(existingMap.components[0]?.variant_id || '')
            : '';
        const structuralChanged =
          !existingMap ||
          existingCompVarId !== matchedVariantId ||
          String(existingMap.marketplace_item_id || '') !== String(itemId) ||
          String(existingMap.marketplace_model_id || '0') !== u.modelId ||
          String(existingMap.marketplace_product_name || '') !== nextProductName;
        const stockChanged = Number(existingMap?.last_pushed_stock ?? -1) !== u.stock;

        if (isExistingManual && existingMap) {
          // Lindungi 100% baris Cocok Manual Admin: JANGAN timpa notes/components/updated_at!
          if (stockChanged) {
            mappingUpserts.push({
              existingId: existingMap.id,
              payload: {
                last_pushed_stock: u.stock,
                last_pushed_at: nowIso,
              },
            });
          }
        } else if (structuralChanged) {
          const mpSkuLabel = `${u.modelSku || itemName.slice(0, 48)}${u.modelName ? ` (${u.modelName})` : ''} #${itemId}`.slice(0, 120);
          mappingUpserts.push({
            existingId: existingMap?.id,
            payload: {
              store_id: ready.store.id,
              channel: 'shopee',
              marketplace_sku: existingMap?.marketplace_sku || mpSkuLabel,
              marketplace_item_id: String(itemId),
              marketplace_model_id: u.modelId,
              marketplace_product_name: nextProductName,
              mapping_type: 'single',
              components: [{ variant_id: matchedVariantId, sku: matchedMasterSku, qty: 1 }],
              sync_enabled: existingMap?.sync_enabled ?? true,
              last_pushed_stock: u.stock,
              last_pushed_at: nowIso,
              notes: 'Auto-link katalog Shopee -> Master SKU (Omnichannel Resolver)',
              updated_at: nowIso,
            },
          });
        } else if (existingMap && stockChanged) {
          // Hanya stok yang berubah: jangan bump `updated_at` agar tidak memenuhi Riwayat Pencocokan
          mappingUpserts.push({
            existingId: existingMap.id,
            payload: {
              last_pushed_stock: u.stock,
              last_pushed_at: nowIso,
            },
          });
        }
      }
    }
  }

  // 5. Batch update `harga_jual_shopee` pada Master `product_variants` (TIDAK menimpa `stock_qty` atau `harga_jual_tiktok`)
  const priceUpdates: Array<{ id: string; harga_jual_shopee: number }> = [];
  for (const [varId, info] of bestPriceByVariantId.entries()) {
    const v = variantById.get(varId);
    if (!v || info.price <= 0) continue;
    if (Number(v.harga_jual_shopee || 0) !== info.price) {
      priceUpdates.push({ id: varId, harga_jual_shopee: info.price });
    }
  }

  for (let i = 0; i < priceUpdates.length; i += 25) {
    const batch = priceUpdates.slice(i, i + 25);
    await Promise.all(
      batch.map((u) =>
        supabase
          .from('product_variants')
          .update({ harga_jual_shopee: u.harga_jual_shopee })
          .eq('id', u.id)
      )
    );
  }

  // 6. Batch upsert `sku_mappings` Shopee (hanya tulis baris yang benar-benar baru atau berubah!)
  const toUpdateMaps = mappingUpserts.filter((m) => Boolean(m.existingId));
  const toInsertMaps = mappingUpserts.filter((m) => !m.existingId).map((m) => m.payload);

  for (let i = 0; i < toUpdateMaps.length; i += 25) {
    const batch = toUpdateMaps.slice(i, i + 25);
    await Promise.all(
      batch.map((m) => supabase.from('sku_mappings').update(m.payload).eq('id', m.existingId!))
    );
  }

  for (let i = 0; i < toInsertMaps.length; i += 100) {
    const slice = toInsertMaps.slice(i, i + 100);
    await supabase.from('sku_mappings').insert(slice);
  }

  return {
    ok: true,
    products_fetched: baseItems.length,
    models_fetched: modelsFetched,
    variants_matched: matchedVariantIds.size,
    prices_updated: priceUpdates.length,
    mappings_upserted: seenMappingKeys.size,
    unmatched_models: unmatchedModels,
    unmatched_samples: unmatchedSamples,
    live_item_ids: baseItems.map((b) => String(b.item_id || '')).filter(Boolean),
    live_stock_by_variant: liveStockByVariant,
  };
}

// ============================================================================
// SHOPEE RETURNS & GAGAL KIRIM (RTS) SYNC KE TABEL `returns` (SCANNER FISIK!)
// ============================================================================

export interface ShopeeReturnSyncSummary {
  ok: boolean;
  returns_fetched: number;
  returns_inserted: number;
  returns_updated: number;
  rts_cancelled_inserted: number;
  pending_physical_validation: number;
  error?: string;
}

export async function syncShopeeReturnsAndFailedPackages(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  lookbackDays = 30
): Promise<ShopeeReturnSyncSummary> {
  const ready = await ensureFreshShopeeStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      returns_fetched: 0,
      returns_inserted: 0,
      returns_updated: 0,
      rts_cancelled_inserted: 0,
      pending_physical_validation: 0,
      error: ready.error,
    };
  }

  const timeTo = Math.floor(Date.now() / 1000);
  // Shopee membatasi window get_return_list maksimal 15 hari per request -> pecah 2 jendela bila > 15 hari
  const totalDays = Math.min(30, Math.max(1, Math.floor(lookbackDays || 14)));
  const windows: Array<{ from: number; to: number }> = [];
  let cursorTo = timeTo;
  let remaining = totalDays;
  while (remaining > 0) {
    const span = Math.min(14, remaining);
    windows.push({ from: cursorTo - span * 86400, to: cursorTo });
    cursorTo -= span * 86400;
    remaining -= span;
  }

  const rawReturns: Array<Record<string, unknown>> = [];
  for (const win of windows) {
    for (let pageNo = 0; pageNo < 5; pageNo++) {
      const res = await fetchShopeeReturnListPage({
        store: ready.store,
        createTimeFrom: win.from,
        createTimeTo: win.to,
        pageNo,
        pageSize: 50,
      });
      if (!res.ok) break;
      rawReturns.push(...res.returns);
      if (!res.more || res.returns.length === 0) break;
    }
  }

  // 1b. Tarik order Shopee yang BARU SAJA berubah jadi CANCELLED (by update_time) agar paket order 1-2 minggu lalu
  //     yang baru mengalami Failed Delivery (LOGISTICS_DELIVERY_FAILED) hari ini langsung ter-update + dapat resi asli!
  try {
    const recentCancelDays = Math.min(10, Math.max(2, Math.floor(lookbackDays || 5)));
    const cancelFrom = timeTo - recentCancelDays * 86400;
    const cancelSns: string[] = [];
    let cancelCursor: string | undefined;
    for (let page = 0; page < 3; page++) {
      const cList = await fetchShopeeOrderListPage({
        store: ready.store,
        timeFrom: cancelFrom,
        timeTo,
        timeRangeField: 'update_time',
        orderStatus: 'CANCELLED',
        pageSize: 100,
        cursor: cancelCursor,
      });
      if (!cList.ok || cList.orderSnList.length === 0) break;
      cancelSns.push(...cList.orderSnList);
      if (!cList.more || !cList.nextCursor) break;
      cancelCursor = cList.nextCursor;
    }
    if (cancelSns.length > 0) {
      const uniqueCancelSns = Array.from(new Set(cancelSns)).slice(0, 250);
      const failedOrPickedUpOrders: Array<Record<string, unknown>> = [];
      for (let i = 0; i < uniqueCancelSns.length; i += 50) {
        const det = await fetchShopeeOrderDetails({
          store: ready.store,
          orderSnList: uniqueCancelSns.slice(i, i + 50),
        });
        if (!det.ok) continue;
        for (const ord of det.orders) {
          const cr = String(ord.cancel_reason || '');
          const pkgs = Array.isArray(ord.package_list)
            ? (ord.package_list as Array<Record<string, unknown>>)
            : [];
          const logSt = String(pkgs[0]?.logistics_status || '').toUpperCase();
          const hasPickup = Boolean(ord.pickup_done_time && Number(ord.pickup_done_time) > 0);
          if (
            !isShopeeLostInTransitText(`${cr} ${logSt}`) &&
            (logSt.includes('FAILED') || isShopeeFailedDeliveryText(cr) || hasPickup)
          ) {
            failedOrPickedUpOrders.push(ord);
          }
        }
      }
      if (failedOrPickedUpOrders.length > 0) {
        const trkMap = await resolveMissingTrackingNumbers(
          supabase,
          ready.store,
          failedOrPickedUpOrders
        );
        await upsertShopeeOrdersIntoOpsHub(
          supabase,
          ready.store,
          failedOrPickedUpOrders,
          trkMap,
          { skipAutoMarkSellerCenterPrint: true, skipEscrowFetch: true }
        );
      }
    }
  } catch {
    // Non-fatal: lanjut proses retur & shipments yang sudah ada di DB
  }

  const [{ data: existingRetRows }, { data: variantRows }, { data: mapRows }, { data: cancelledShipRows }] =
    await Promise.all([
      fetchAllRows<{
        id: string;
        return_no: string;
        order_no: string | null;
        return_tracking_no: string | null;
        return_kind: string | null;
        buyer_username: string | null;
      }>((from, to) =>
        supabase
          .from('returns')
          .select('id, return_no, order_no, return_tracking_no, return_kind, buyer_username')
          .eq('channel', 'shopee')
          .range(from, to)
      ),
      fetchAllRows<VariantLookupRow>((from, to) =>
        supabase
          .from('product_variants')
          .select('id, sku, color, size, hpp, harga_jual_shopee, harga_fix, products(name)')
          .range(from, to)
      ),
      fetchAllRows<SkuMappingRecord>((from, to) =>
        supabase.from('sku_mappings').select('*').eq('channel', 'shopee').range(from, to)
      ),
      fetchAllRows<{
        id: string;
        order_no: string | null;
        tracking_no: string | null;
        courier: string | null;
        item_summary: string | null;
        order_note: string | null;
        delivery_status: string | null;
        scanned_by: string | null;
        courier_last_status: string | null;
        issue_tag: string | null;
      }>((from, to) =>
        supabase
          .from('shipments')
          .select('id, order_no, tracking_no, courier, item_summary, order_note, delivery_status, scanned_by, courier_last_status, issue_tag')
          .eq('channel', 'shopee')
          .in('delivery_status', ['cancelled', 'returned'])
          .not('tracking_no', 'is', null)
          .range(from, to)
      ),
    ]);

  const skuIndex = buildOmnichannelSkuIndex(variantRows, mapRows, ready.store.id);
  const existingByReturnNo = new Map(existingRetRows.map((r) => [String(r.return_no), r]));
  const existingByOrderNo = new Map(
    existingRetRows.filter((r) => r.order_no).map((r) => [String(r.order_no), r])
  );
  const usedReturnTrackings = new Set(
    existingRetRows
      .filter((r) => r.return_tracking_no)
      .map((r) => String(r.return_tracking_no).toUpperCase())
  );

  // Kumpulkan semua order_sn terkait untuk melengkapi nama pembeli, resi asal & SKU
  const relatedOrderSns = Array.from(
    new Set([
      ...rawReturns.map((r) => String(r.order_sn || '').trim()).filter(Boolean),
      ...cancelledShipRows.map((s) => String(s.order_no || '').trim()).filter(Boolean),
    ])
  );

  const orderInfoMap = new Map<
    string,
    { id: string; customer_name: string | null; gross_amount: number; notes: string | null; status: string | null }
  >();
  const shipByOrderMap = new Map<string, { id: string; tracking_no: string | null; courier: string | null }>();
  const itemByOrderMap = new Map<string, { variant_id: string | null; sku: string; qty: number }>();

  for (let i = 0; i < relatedOrderSns.length; i += 200) {
    const chunk = relatedOrderSns.slice(i, i + 200);
    const [{ data: ordRows }, { data: shpRows }] = await Promise.all([
      supabase
        .from('orders')
        .select('id, order_no, customer_name, gross_amount, notes, status')
        .in('order_no', chunk),
      supabase
        .from('shipments')
        .select('id, order_no, tracking_no, courier')
        .in('order_no', chunk),
    ]);
    for (const o of ordRows ?? []) {
      orderInfoMap.set(String(o.order_no), {
        id: String(o.id),
        customer_name: o.customer_name ? String(o.customer_name) : null,
        gross_amount: Number(o.gross_amount || 0),
        notes: o.notes ? String(o.notes) : null,
        status: o.status ? String(o.status) : null,
      });
    }
    for (const s of shpRows ?? []) {
      if (s.order_no && !shipByOrderMap.has(String(s.order_no))) {
        shipByOrderMap.set(String(s.order_no), {
          id: String(s.id),
          tracking_no: s.tracking_no ? String(s.tracking_no) : null,
          courier: s.courier ? String(s.courier) : null,
        });
      }
    }
    const foundOrdIds = (ordRows ?? []).map((o) => String(o.id));
    if (foundOrdIds.length > 0) {
      const { data: oiRows } = await supabase
        .from('order_items')
        .select('order_id, variant_id, sku, qty')
        .in('order_id', foundOrdIds);
      const idToNo = new Map((ordRows ?? []).map((o) => [String(o.id), String(o.order_no)]));
      for (const oi of oiRows ?? []) {
        const ono = idToNo.get(String(oi.order_id));
        if (ono && !itemByOrderMap.has(ono)) {
          itemByOrderMap.set(ono, {
            variant_id: oi.variant_id ? String(oi.variant_id) : null,
            sku: String(oi.sku || 'UNKNOWN'),
            qty: Math.max(1, Number(oi.qty || 1)),
          });
        }
      }
    }
  }

  let returnsInserted = 0;
  let returnsUpdated = 0;
  const newReturnPayloads: Array<Record<string, unknown>> = [];
  const updateTasks: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const shipmentToMarkReturnedIds = new Set<string>();
  const shipmentToRestoreDeliveredIds = new Set<string>();
  const staleUnscannedReturnIdsToDelete: string[] = [];
  const nonPhysicalOrderNos = new Set<string>();

  for (const r of rawReturns) {
    const returnSn = String(r.return_sn || '').trim();
    const orderSn = String(r.order_sn || '').trim();
    if (!returnSn) continue;

    const returnNo = `SHP-RET-${returnSn}`;
    const returnStatus = String(r.status || 'REQUESTED').toUpperCase();
    const reasonText = String(r.text_reason || r.reason || 'Pengajuan Retur Shopee').trim();
    const rawRetTracking = String(r.tracking_number || '').trim();
    const refundAmount = Math.round(Number(r.refund_amount || r.amount_before_discount || 0));
    const userObj = (r.user ?? {}) as Record<string, unknown>;
    const itemsArr = Array.isArray(r.item) ? (r.item as Array<Record<string, unknown>>) : [];
    const firstItem = itemsArr[0] ?? {};
    const sellerSku = String(firstItem.model_sku || firstItem.item_sku || '').trim();
    const prodName = String(firstItem.name || '').trim();
    const [resolved] = resolveMarketplaceLineItem({
      sellerSku: sellerSku || prodName,
      skuName: String(firstItem.model_name || ''),
      productTitle: prodName,
      channel: 'shopee',
      index: skuIndex,
    });

    const ordInfo = orderSn ? orderInfoMap.get(orderSn) : undefined;
    const shipInfo = orderSn ? shipByOrderMap.get(orderSn) : undefined;
    const fallbackItem = orderSn ? itemByOrderMap.get(orderSn) : undefined;

    const buyerUsername =
      ordInfo?.customer_name || (userObj.username ? String(userObj.username) : null);
    const origTracking = shipInfo?.tracking_no || null;
    const canonicalRetTracking = rawRetTracking ? canonicalizeTrackingForCourier(rawRetTracking) : null;
    const retDetected = canonicalRetTracking ? detectCourier(canonicalRetTracking) : 'Lainnya';
    const origDetected = origTracking ? detectCourier(origTracking) : 'Lainnya';
    const courier =
      retDetected !== 'Lainnya'
        ? retDetected
        : shipInfo?.courier
          ? normalizeCourierName(shipInfo.courier)
          : origDetected !== 'Lainnya'
            ? origDetected
            : 'SPX Express';

    const sku = resolved?.sku || fallbackItem?.sku || sellerSku || 'UNKNOWN';
    const variantId = resolved?.variant_id || fallbackItem?.variant_id || null;
    const qty = Math.max(
      1,
      itemsArr.reduce((s, it) => s + Math.max(1, Number(it.amount || 1)), 0) || fallbackItem?.qty || 1
    );
    const itemSummary =
      itemsArr.length > 0
        ? itemsArr
            .map((it) => `${Number(it.amount || 1)}x ${String(it.model_sku || it.item_sku || it.name || 'Item')}`)
            .join(', ')
            .slice(0, 220)
        : `${qty}x ${sku}`;
    const returnKind = r.needs_logistics === false ? 'refund_tanpa_kembali' : 'retur_pembeli';
    const rawReasonUp = String(r.reason || '').toUpperCase();
    const isNonPhysicalBuyerReturn =
      returnKind === 'refund_tanpa_kembali' ||
      returnStatus === 'CANCELLED' ||
      returnStatus === 'CLOSED' ||
      returnStatus.includes('REJECT') ||
      ((rawReasonUp === 'NOT_RECEIPT' || rawReasonUp === 'NON_RECEIPT') && !canonicalRetTracking);

    if (shipInfo?.id && !isNonPhysicalBuyerReturn) shipmentToMarkReturnedIds.add(shipInfo.id);
    if (isNonPhysicalBuyerReturn) {
      if (orderSn) nonPhysicalOrderNos.add(orderSn);
      const staleEx = existingByReturnNo.get(returnNo) || (orderSn ? existingByOrderNo.get(orderSn) : undefined);
      if (staleEx && staleEx.id !== 'new') {
        staleUnscannedReturnIdsToDelete.push(staleEx.id);
      }
      if (shipInfo?.id) shipmentToRestoreDeliveredIds.add(shipInfo.id);
      continue;
    }

    const existing = existingByReturnNo.get(returnNo) || (orderSn ? existingByOrderNo.get(orderSn) : undefined);
    if (existing) {
      const patch: Record<string, unknown> = {
        marketplace_return_no: returnSn,
        marketplace_status: returnStatus,
        refund_amount: refundAmount,
        item_summary: itemSummary,
        courier,
      };
      if (buyerUsername && !existing.buyer_username) patch.buyer_username = buyerUsername;
      if (
        canonicalRetTracking &&
        !existing.return_tracking_no &&
        !usedReturnTrackings.has(canonicalRetTracking.toUpperCase())
      ) {
        patch.return_tracking_no = canonicalRetTracking;
        usedReturnTrackings.add(canonicalRetTracking.toUpperCase());
      }
      updateTasks.push({ id: existing.id, patch });
    } else {
      let safeRetTracking: string | null = null;
      if (canonicalRetTracking && !usedReturnTrackings.has(canonicalRetTracking.toUpperCase())) {
        safeRetTracking = canonicalRetTracking;
        usedReturnTrackings.add(canonicalRetTracking.toUpperCase());
      }
      newReturnPayloads.push({
        return_no: returnNo,
        order_id: ordInfo?.id || null,
        order_no: orderSn || returnSn,
        channel: 'shopee',
        variant_id: variantId,
        sku,
        qty,
        reason: reasonText,
        status: 'pending',
        refund_amount: refundAmount,
        original_tracking_no: origTracking,
        return_tracking_no: safeRetTracking,
        courier,
        arrival_status: 'belum_datang',
        office_scanned: false,
        return_kind: returnKind,
        marketplace_return_no: returnSn,
        marketplace_status: returnStatus,
        marketplace_sub_status: String(r.reason || 'SHOPEE_RETURN'),
        item_summary: itemSummary,
        buyer_username: buyerUsername,
        source_format: 'api_shopee_return',
        notes: `Auto-sync API Shopee Retur (${returnStatus}) — Perlu validasi scan fisik kantor.`,
      });
      existingByReturnNo.set(returnNo, {
        id: 'new',
        return_no: returnNo,
        order_no: orderSn || returnSn,
        return_tracking_no: safeRetTracking,
        return_kind: returnKind,
        buyer_username: buyerUsername,
      });
      if (orderSn) existingByOrderNo.set(orderSn, existingByReturnNo.get(returnNo)!);
    }
  }

  // Hanya tarik (a) Pengiriman Gagal / Ditolak Pembeli (RTS Kurir) dan (b) Resi Batal yang SUDAH keluar gudang/ter-scan!
  const isStaffScanVal = (sb: string | null | undefined) => {
    const low = String(sb || '').trim().toLowerCase();
    return Boolean(
      low &&
        !['api_tiktok', 'api_shopee', 'api_lazada', 'system', 'sync', 'tiktok_sync', 'shopee_sync', 'import_excel'].includes(low) &&
        !low.startsWith('api_') &&
        !low.startsWith('auto_') &&
        !low.includes('menunggu scan')
    );
  };
  let rtsCancelledInserted = 0;
  const rtsPayloads: Array<Record<string, unknown>> = [];
  let resolvedPlaceholderTrackingCount = 0;
  for (const s of cancelledShipRows) {
    const orderNo = String(s.order_no || '').trim();
    let tracking = String(s.tracking_no || '').trim();
    if (!orderNo) continue;
    const delSt = String(s.delivery_status || '').toLowerCase();
    const curSt = String(s.courier_last_status || '').toUpperCase();
    const issueLow = String(s.issue_tag || '').toLowerCase();
    const ordInfo = orderInfoMap.get(orderNo);
    const combinedFailText = `${curSt} ${issueLow} ${String(s.order_note || '')} ${String(ordInfo?.notes || '')}`;
    if (nonPhysicalOrderNos.has(orderNo)) continue;
    // JANGAN ubah `delivery_status === 'returned'` bekas retur dibatalkan menjadi `pengiriman_gagal`!
    if (delSt === 'returned' && curSt !== 'TO_RETURN') continue;
    if (isShopeeLostInTransitText(combinedFailText)) continue;
    const isFailedDelivery =
      curSt === 'TO_RETURN' || isShopeeFailedDeliveryText(combinedFailText);
    const isBatalAfterLeavingWarehouse =
      isStaffScanVal(s.scanned_by) ||
      issueLow.includes('late_cancel') ||
      issueLow.includes('batal telat') ||
      curSt.includes('IN_TRANSIT') ||
      curSt.includes('PICKED_UP');
    if (!isFailedDelivery && !isBatalAfterLeavingWarehouse) continue;

    // Jika ini Failed Delivery tapi nomor resi di shipments masih placeholder SHP-/ORD-, ambil resi asli dari Shopee API!
    const isPlaceholderTrk = !tracking || tracking.startsWith('ORD-') || tracking.startsWith('SHP-');
    if (isPlaceholderTrk) {
      if (isFailedDelivery && resolvedPlaceholderTrackingCount < 30) {
        resolvedPlaceholderTrackingCount += 1;
        const trkRes = await fetchShopeeTrackingNumber({ store: ready.store, orderSn: orderNo }).catch(() => ({
          ok: false,
          tracking_number: '',
        }));
        if (trkRes.ok && trkRes.tracking_number) {
          tracking = canonicalizeTrackingForCourier(trkRes.tracking_number);
          const detC = detectCourier(tracking);
          await supabase
            .from('shipments')
            .update({
              tracking_no: tracking,
              ...(detC !== 'Lainnya' ? { courier: detC } : {}),
            })
            .eq('id', s.id);
        } else {
          continue;
        }
      } else {
        continue;
      }
    }

    const existingRet = existingByOrderNo.get(orderNo);
    if (existingRet) {
      if (
        isFailedDelivery &&
        existingRet.id !== 'new' &&
        existingRet.id !== 'new_rts' &&
        existingRet.return_kind === 'batal_gagal_kirim'
      ) {
        updateTasks.push({
          id: existingRet.id,
          patch: {
            return_kind: 'pengiriman_gagal',
            marketplace_status: 'FAILED_DELIVERY_RTS',
            marketplace_sub_status: 'FAILED_DELIVERY_RTS',
          },
        });
      }
      continue;
    }
    const returnNo = `SHP-RTS-${orderNo}`;
    if (existingByReturnNo.has(returnNo)) continue;

    const itInfo = itemByOrderMap.get(orderNo);

    rtsPayloads.push({
      return_no: returnNo,
      order_id: ordInfo?.id || null,
      order_no: orderNo,
      channel: 'shopee',
      variant_id: itInfo?.variant_id || null,
      sku: itInfo?.sku || 'UNKNOWN',
      qty: itInfo?.qty || 1,
      reason: isFailedDelivery
        ? 'Pengiriman Gagal / Ditolak Pembeli Shopee (RTS Kurir) — Wajib Validasi Fisik'
        : 'Resi Batal Sudah RTS Shopee (Telanjur Keluar Gudang) — Wajib Validasi Fisik',
      status: 'pending',
      refund_amount: ordInfo?.gross_amount || 0,
      original_tracking_no: tracking,
      return_tracking_no: null,
      courier: s.courier || detectCourier(tracking),
      arrival_status: 'belum_datang',
      office_scanned: false,
      return_kind: isFailedDelivery ? 'pengiriman_gagal' : 'batal_gagal_kirim',
      marketplace_return_no: orderNo,
      marketplace_status: isFailedDelivery ? 'FAILED_DELIVERY_RTS' : 'BATAL_RTS',
      marketplace_sub_status: isFailedDelivery ? 'FAILED_DELIVERY_RTS' : 'BATAL_AFTER_SHIP',
      item_summary: s.item_summary || `${itInfo?.qty || 1}x ${itInfo?.sku || 'Item'}`,
      buyer_username: ordInfo?.customer_name || null,
      source_format: 'api_shopee_rts',
      notes: isFailedDelivery
        ? 'Auto-sync Pengiriman Gagal / Ditolak Pembeli Shopee — wajib scan fisik saat paket kembali.'
        : 'Auto-sync Resi Batal Sudah RTS Shopee — wajib scan fisik saat paket kembali.',
    });
    existingByOrderNo.set(orderNo, {
      id: 'new_rts',
      return_no: returnNo,
      order_no: orderNo,
      return_tracking_no: null,
      return_kind: isFailedDelivery ? 'pengiriman_gagal' : 'batal_gagal_kirim',
      buyer_username: ordInfo?.customer_name || null,
    });
  }

  for (let i = 0; i < newReturnPayloads.length; i += 50) {
    const { data: ins } = await supabase
      .from('returns')
      .upsert(newReturnPayloads.slice(i, i + 50), { onConflict: 'return_no', ignoreDuplicates: true })
      .select('id');
    returnsInserted += (ins ?? []).length;
  }

  for (let i = 0; i < rtsPayloads.length; i += 50) {
    const { data: ins } = await supabase
      .from('returns')
      .upsert(rtsPayloads.slice(i, i + 50), { onConflict: 'return_no', ignoreDuplicates: true })
      .select('id');
    rtsCancelledInserted += (ins ?? []).length;
  }

  for (let i = 0; i < updateTasks.length; i += 20) {
    const batch = updateTasks.slice(i, i + 20);
    await Promise.all(
      batch.map((t) => supabase.from('returns').update(t.patch).eq('id', t.id))
    );
    returnsUpdated += batch.length;
  }

  const shipReturnIds = Array.from(shipmentToMarkReturnedIds);
  for (let i = 0; i < shipReturnIds.length; i += 100) {
    await supabase
      .from('shipments')
      .update({ delivery_status: 'returned' })
      .in('id', shipReturnIds.slice(i, i + 100))
      .neq('delivery_status', 'returned');
  }

  // Bersihkan antrian merah lama bila retur dibatalkan/ditolak/refund-only & pulihkan shipments ke 'delivered'
  if (staleUnscannedReturnIdsToDelete.length > 0) {
    for (let i = 0; i < staleUnscannedReturnIdsToDelete.length; i += 100) {
      await supabase
        .from('returns')
        .delete()
        .in('id', staleUnscannedReturnIdsToDelete.slice(i, i + 100))
        .eq('office_scanned', false)
        .neq('arrival_status', 'sudah_datang');
    }
  }
  const restoreIds = Array.from(shipmentToRestoreDeliveredIds).filter(
    (id) => !shipmentToMarkReturnedIds.has(id)
  );
  for (let i = 0; i < restoreIds.length; i += 100) {
    await supabase
      .from('shipments')
      .update({ delivery_status: 'delivered' })
      .in('id', restoreIds.slice(i, i + 100))
      .eq('delivery_status', 'returned');
  }

  const { count: pendingPhysical } = await supabase
    .from('returns')
    .select('id', { count: 'exact', head: true })
    .eq('channel', 'shopee')
    .eq('status', 'pending')
    .or('office_scanned.eq.false,arrival_status.eq.belum_datang');

  return {
    ok: true,
    returns_fetched: rawReturns.length,
    returns_inserted: returnsInserted,
    returns_updated: returnsUpdated,
    rts_cancelled_inserted: rtsCancelledInserted,
    pending_physical_validation: pendingPhysical ?? 0,
  };
}

// ============================================================================
// SHOPEE ADS REAL-TIME API V2 SYNC -> `ad_spends` (`platform = 'shopee_ads'`)
// ============================================================================

export interface ShopeeAdsSyncSummary {
  ok: boolean;
  days_synced: number;
  rows_upserted: number;
  total_spend_rp: number;
  total_broad_gmv_rp: number;
  today_spend_rp: number;
  today_gmv_rp: number;
  avg_roas: number;
  ads_balance_rp: number;
  error?: string;
}

function isoToDmy(iso: string): string {
  const [y, m, d] = iso.split('-');
  return `${d}-${m}-${y}`;
}

/**
 * Tarik Biaya Iklan Shopee REAL-TIME harian (`/api/v2/ads/get_all_cpc_ads_daily_performance`
 * & saldo `/api/v2/ads/get_total_balance`) lalu simpan secara idempoten ke tabel `ad_spends`.
 */
export async function syncShopeeAdsPerformance(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  daysBack = 14
): Promise<ShopeeAdsSyncSummary> {
  const ready = await ensureFreshShopeeStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      days_synced: 0,
      rows_upserted: 0,
      total_spend_rp: 0,
      total_broad_gmv_rp: 0,
      today_spend_rp: 0,
      today_gmv_rp: 0,
      avg_roas: 0,
      ads_balance_rp: 0,
      error: ready.error,
    };
  }

  const todayIso = getTodayDateWIB();
  const safeDays = Math.min(60, Math.max(1, Math.floor(daysBack || 14)));
  const endMs = Date.parse(`${todayIso}T00:00:00Z`);

  // Pecah menjadi potongan maks 28 hari agar 100% aman dari batas rentang Shopee Ads API
  const ranges: Array<{ startDmy: string; endDmy: string }> = [];
  let cursorEndMs = endMs;
  let remaining = safeDays;
  while (remaining > 0) {
    const span = Math.min(28, remaining);
    const startIso = new Date(cursorEndMs - (span - 1) * 86400 * 1000).toISOString().slice(0, 10);
    const endIso = new Date(cursorEndMs).toISOString().slice(0, 10);
    ranges.push({ startDmy: isoToDmy(startIso), endDmy: isoToDmy(endIso) });
    cursorEndMs -= span * 86400 * 1000;
    remaining -= span;
  }

  const [balRes, ...perfResults] = await Promise.all([
    fetchShopeeAdsTotalBalance({ store: ready.store }),
    ...ranges.map((rng) =>
      fetchShopeeAdsDailyPerformance({
        store: ready.store,
        startDateDmy: rng.startDmy,
        endDateDmy: rng.endDmy,
      })
    ),
  ]);

  const byDate = new Map<
    string,
    {
      iso_date: string;
      expense: number;
      broad_gmv: number;
      direct_gmv: number;
      broad_roas: number;
      clicks: number;
      broad_order: number;
    }
  >();
  let firstErr = '';
  for (const pr of perfResults) {
    if (!pr.ok) {
      if (!firstErr) firstErr = pr.error || 'Error Shopee Ads API';
      continue;
    }
    for (const r of pr.rows) {
      byDate.set(r.iso_date, r);
    }
  }

  if (byDate.size === 0 && firstErr) {
    return {
      ok: false,
      days_synced: 0,
      rows_upserted: 0,
      total_spend_rp: 0,
      total_broad_gmv_rp: 0,
      today_spend_rp: 0,
      today_gmv_rp: 0,
      avg_roas: 0,
      ads_balance_rp: balRes.ok ? balRes.total_balance : 0,
      error: firstErr,
    };
  }

  const rows = Array.from(byDate.values()).sort((a, b) => a.iso_date.localeCompare(b.iso_date));
  const storeKeyPrefix = `shopee_ads_daily_${ready.store.id}_`;
  const scopedBatchKeys = rows.map((r) => `${storeKeyPrefix}${r.iso_date}`);
  const legacyBatchKeys = rows.map((r) => `shopee_ads_daily_${r.iso_date}`);
  const allLookupKeys = Array.from(new Set([...scopedBatchKeys, ...legacyBatchKeys]));

  const { data: existingRows } =
    allLookupKeys.length > 0
      ? await supabase
          .from('ad_spends')
          .select('id, store_name, settlement_batch_key, spend_amount, notes')
          .in('settlement_batch_key', allLookupKeys)
      : { data: [] };

  const existingByKey = new Map<
    string,
    { id: string; spend_amount: number; notes: string; store_name: string }
  >();
  for (const x of existingRows ?? []) {
    const bk = String(x.settlement_batch_key || '');
    const sn = String(x.store_name || '');
    // Legacy key tanpa store_id hanya dicocokkan ke toko dengan store_name sama agar multi-toko tidak saling timpa!
    if (bk.startsWith(storeKeyPrefix) || sn.toLowerCase() === ready.store.store_name.toLowerCase()) {
      existingByKey.set(bk, {
        id: String(x.id),
        spend_amount: Number(x.spend_amount || 0),
        notes: String(x.notes || ''),
        store_name: sn,
      });
    }
  }

  let rowsUpserted = 0;
  let totalSpend = 0;
  let totalGmv = 0;
  let todaySpend = 0;
  let todayGmv = 0;

  for (const r of rows) {
    totalSpend += r.expense;
    totalGmv += r.broad_gmv;
    if (r.iso_date === todayIso) {
      todaySpend = r.expense;
      todayGmv = r.broad_gmv;
    }
    if (r.expense <= 0) continue;

    const batchKey = `${storeKeyPrefix}${r.iso_date}`;
    const legacyKey = `shopee_ads_daily_${r.iso_date}`;
    const noteText = `Auto-sync Shopee Ads API v2 · GMV Rp ${r.broad_gmv.toLocaleString('id-ID')} · ROAS ${r.broad_roas.toFixed(2)}x · ${r.broad_order} order · ${r.clicks.toLocaleString('id-ID')} klik`;
    const ex = existingByKey.get(batchKey) ?? existingByKey.get(legacyKey);
    if (ex) {
      if (ex.spend_amount !== r.expense || ex.notes !== noteText) {
        await supabase
          .from('ad_spends')
          .update({
            spend_amount: r.expense,
            store_name: ready.store.store_name,
            settlement_batch_key: batchKey,
            campaign_name: `Shopee Ads Real-Time (${r.iso_date})`,
            notes: noteText,
          })
          .eq('id', ex.id);
        rowsUpserted += 1;
      }
    } else {
      const { error: insErr } = await supabase.from('ad_spends').insert({
        ad_date: r.iso_date,
        platform: 'shopee_ads',
        store_name: ready.store.store_name,
        campaign_name: `Shopee Ads Real-Time (${r.iso_date})`,
        spend_amount: r.expense,
        settlement_batch_key: batchKey,
        notes: noteText,
      });
      if (!insErr) rowsUpserted += 1;
    }
  }

  return {
    ok: true,
    days_synced: rows.length,
    rows_upserted: rowsUpserted,
    total_spend_rp: totalSpend,
    total_broad_gmv_rp: totalGmv,
    today_spend_rp: todaySpend,
    today_gmv_rp: todayGmv,
    avg_roas: totalSpend > 0 ? Number((totalGmv / totalSpend).toFixed(2)) : 0,
    ads_balance_rp: balRes.ok ? balRes.total_balance : 0,
  };
}
