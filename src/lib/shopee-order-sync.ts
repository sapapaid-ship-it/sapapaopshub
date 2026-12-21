import type { SupabaseClient } from '@supabase/supabase-js';
import { detectCourier } from './courier-detector';
import { getTodayDateWIB } from './format';
import {
  fetchShopeeOrderDetails,
  fetchShopeeOrderListPage,
  fetchShopeeTrackingNumber,
  MarketplaceStoreRecord,
  parseShopeeExpireIso,
  refreshShopeeAccessToken,
  SkuMappingRecord,
} from './marketplace-connectors';
import { fetchAllRows } from './supabase-paginate';
import { canonicalizeTrackingForCourier, expandSicepatTrackingVariants } from './tracking-utils';
import {
  buildOmnichannelSkuIndex,
  MasterVariantForResolver,
  OmnichannelSkuIndex,
  resolveMarketplaceLineItem,
} from './omnichannel-sku-resolver';
import {
  buildEstimatedOrderFeeBreakdown,
  encodeOrderNotesWithFees,
} from './marketplace-fees';

export interface ShopeeSyncSummary {
  ok: boolean;
  fetched: number;
  orders_upserted: number;
  shipments_upserted: number;
  shipments_linked: number;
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

export interface NormalizedShopeeOrder {
  orderNo: string;
  shopeeStatus: string;
  isCancelled: boolean;
  isReturnRequested: boolean;
  targetDeliveryStatus: 'pending_scan' | 'shipped' | 'delivered' | 'cancelled';
  orderDate: string;
  customerName: string;
  customerPhone: string | null;
  orderNote: string;
  canonicalTracking: string;
  courier: string;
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
}): NormalizedShopeeOrder | null {
  const { rawOrder, variantById, variantBySku, mappingBySku } = params;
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

  const isCancelled = shopeeStatus === 'CANCELLED' || shopeeStatus === 'IN_CANCEL';
  const isReturnRequested = shopeeStatus === 'TO_RETURN';
  const targetDeliveryStatus: 'pending_scan' | 'shipped' | 'delivered' | 'cancelled' =
    isCancelled
      ? 'cancelled'
      : shopeeStatus === 'COMPLETED'
        ? 'delivered'
        : shopeeStatus === 'SHIPPED' || shopeeStatus === 'TO_CONFIRM_RECEIVE'
          ? 'shipped'
          : 'pending_scan';
  const orderDate = toWibDate(rawOrder.create_time);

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
  const cancelReason = isCancelled
    ? String(rawOrder.cancel_reason || rawOrder.cancel_by || '').trim()
    : '';

  const orderNote = [
    buyerMsg,
    sellerNote,
    isReturnRequested ? '[TO_RETURN Shopee]' : '',
    cancelReason ? `[Batal: ${cancelReason}]` : '',
    isCod ? 'COD (API Shopee)' : 'Non-COD (API Shopee)',
  ]
    .filter(Boolean)
    .join(' | ');

  const packages = Array.isArray(rawOrder.package_list)
    ? (rawOrder.package_list as Array<Record<string, unknown>>)
    : [];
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
      ''
  ).trim();

  const courier = canonicalTracking
    ? detectCourier(canonicalTracking)
    : rawCarrier || 'Lainnya';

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

  for (const li of rawItems) {
    const modelSku = String(li.model_sku || '').trim();
    const itemSku = String(li.item_sku || '').trim();
    const modelName = String(li.model_name || '').trim();
    const itemName = String(li.item_name || '').trim();
    const sellerSkuRaw = (modelSku || itemSku || modelName || itemName || 'UNKNOWN').toUpperCase();

    const liQty = Math.max(1, Number(li.model_quantity_purchased ?? li.quantity ?? 1));
    const liPrice = Number(li.model_discounted_price ?? li.model_original_price ?? 0);
    const liDisplayName = [itemName, modelName].filter(Boolean).join(' - ');

    const resolved = resolveMarketplaceLineItem({
      sellerSku: sellerSkuRaw,
      skuName: modelName,
      productTitle: itemName,
      channel: 'shopee',
      index: resolvedIndex,
    });
    const compCount = Math.max(1, resolved.length);

    for (const comp of resolved) {
      const skuKey = comp.sku.toUpperCase();
      const addQty = liQty * comp.qty_multiplier;
      const unitPrice =
        compCount === 1
          ? liPrice || comp.fallback_price
          : Math.round((liPrice || comp.fallback_price) / compCount);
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
          unit_hpp: comp.unit_hpp,
        });
      }
    }
  }

  const finalItems = Array.from(groupedItems.values());
  const grossFromOrder = Number(rawOrder.total_amount || 0);
  const grossFromItems = finalItems.reduce((s, it) => s + it.unit_price * it.qty, 0);
  const grossAmount = grossFromOrder > 0 ? grossFromOrder : grossFromItems;
  const totalHpp = finalItems.reduce((s, it) => s + it.unit_hpp * it.qty, 0);
  const itemSummary = finalItems
    .map((it) => `${it.qty}x ${it.sku}`)
    .join(', ')
    .slice(0, 220);

  return {
    orderNo,
    shopeeStatus,
    isCancelled,
    isReturnRequested,
    targetDeliveryStatus,
    orderDate,
    customerName,
    customerPhone,
    orderNote,
    canonicalTracking,
    courier,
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
  // Refresh bila sudah lewat atau tersisa < 30 menit (Shopee access_token berlaku 4 jam)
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
 * (tanpa N+1 query sehingga 500 order selesai dalam ~2-3 detik, anti-timeout Vercel!):
 * - Resi baru masuk sebagai `pending_scan` (tidak pernah menimpa hasil scan fisik USB scanner kantor!).
 * - Resi yang sudah lebih dulu di-scan di Stasiun Scanner Kantor otomatis tertaut (`order_no`, `item_summary`, `store_name`).
 * - Pesanan `CANCELLED` / `IN_CANCEL` langsung ditandai `cancelled` agar meja packing memberi alarm merah.
 */
export async function upsertShopeeOrdersIntoOpsHub(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  rawOrders: Array<Record<string, unknown>>,
  trackingByOrderSn: Map<string, string> = new Map()
): Promise<ShopeeSyncSummary> {
  if (rawOrders.length === 0) {
    return {
      ok: true,
      fetched: 0,
      orders_upserted: 0,
      shipments_upserted: 0,
      shipments_linked: 0,
      skipped: 0,
    };
  }

  const [{ data: variantRows }, { data: mapRows }] = await Promise.all([
    fetchAllRows<VariantLookupRow>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, sku, color, size, hpp, harga_jual_shopee, harga_fix, products(name)')
        .range(from, to)
    ),
    supabase.from('sku_mappings').select('*').eq('channel', 'shopee'),
  ]);

  const variantById = new Map<string, VariantLookupRow>();
  const variantBySku = new Map<string, VariantLookupRow>();
  for (const v of variantRows) {
    variantById.set(v.id, v);
    variantBySku.set(v.sku.trim().toUpperCase(), v);
  }

  const mappingBySku = new Map<string, SkuMappingRecord>();
  for (const m of (mapRows ?? []) as SkuMappingRecord[]) {
    if (!m.store_id || m.store_id === store.id) {
      mappingBySku.set(m.marketplace_sku.trim().toUpperCase(), m);
    }
  }

  const skuIndex = buildOmnichannelSkuIndex(
    variantRows,
    (mapRows ?? []) as SkuMappingRecord[],
    store.id
  );

  const normalizedByOrderNo = new Map<string, NormalizedShopeeOrder>();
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
    });
    if (!norm) {
      skipped += 1;
      continue;
    }
    normalizedByOrderNo.set(norm.orderNo, norm);
  }

  const normList = Array.from(normalizedByOrderNo.values());
  if (normList.length === 0) {
    return {
      ok: true,
      fetched: rawOrders.length,
      orders_upserted: 0,
      shipments_upserted: 0,
      shipments_linked: 0,
      skipped,
    };
  }

  let ordersUpserted = 0;
  let shipmentsUpserted = 0;
  let shipmentsLinked = 0;

  // 1. BATCH SELECT existing orders
  const existingOrderMap = new Map<string, { id: string; status: string }>();
  const allOrderNos = normList.map((n) => n.orderNo);
  for (let i = 0; i < allOrderNos.length; i += 200) {
    const { data: rows } = await supabase
      .from('orders')
      .select('id, order_no, status')
      .in('order_no', allOrderNos.slice(i, i + 200));
    for (const r of rows ?? []) {
      existingOrderMap.set(String(r.order_no), { id: String(r.id), status: String(r.status) });
    }
  }

  // 2. BATCH INSERT new orders + order_items
  const newOrderList = normList.filter((n) => !existingOrderMap.has(n.orderNo));
  const cancelOrderUpdates = normList.filter((n) => {
    const ex = existingOrderMap.get(n.orderNo);
    return Boolean(ex && n.isCancelled && ex.status !== 'cancelled');
  });

  const insertedItemsQueue: Array<Record<string, unknown>> = [];
  for (let i = 0; i < newOrderList.length; i += 100) {
    const slice = newOrderList.slice(i, i + 100);
    const payloadRows = slice.map((n) => {
      const est = buildEstimatedOrderFeeBreakdown({
        channel: 'shopee',
        sellerRevenue: n.grossAmount,
      });
      return {
        order_no: n.orderNo,
        channel: 'shopee',
        order_date: n.orderDate,
        customer_name: n.customerName,
        customer_phone: n.customerPhone,
        status: n.isCancelled ? 'cancelled' : 'completed',
        gross_amount: n.grossAmount,
        admin_fee: n.isCancelled ? 0 : est.total_fees,
        net_amount: n.isCancelled ? 0 : est.net_settlement,
        total_hpp: n.totalHpp,
        store_name: store.store_name,
        notes: encodeOrderNotesWithFees(n.orderNote, est),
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

  for (let i = 0; i < cancelOrderUpdates.length; i += 15) {
    const batch = cancelOrderUpdates.slice(i, i + 15);
    await Promise.all(
      batch.map((n) =>
        supabase
          .from('orders')
          .update({ status: 'cancelled', notes: n.orderNote })
          .eq('id', existingOrderMap.get(n.orderNo)!.id)
      )
    );
    ordersUpserted += batch.length;
  }

  // 3. BATCH SELECT existing shipments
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
  const existingShipMap = new Map<
    string,
    {
      id: string;
      order_no: string | null;
      delivery_status: string;
      item_summary: string | null;
      store_name: string | null;
      order_note: string | null;
    }
  >();
  for (let i = 0; i < allTrackVariants.length; i += 200) {
    const { data: rows } = await supabase
      .from('shipments')
      .select('id, tracking_no, order_no, delivery_status, item_summary, store_name, order_note')
      .in('tracking_no', allTrackVariants.slice(i, i + 200));
    for (const r of rows ?? []) {
      existingShipMap.set(String(r.tracking_no).toUpperCase(), {
        id: String(r.id),
        order_no: r.order_no ? String(r.order_no) : null,
        delivery_status: String(r.delivery_status),
        item_summary: r.item_summary ? String(r.item_summary) : null,
        store_name: r.store_name ? String(r.store_name) : null,
        order_note: r.order_note ? String(r.order_note) : null,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const newShipRows: Array<Record<string, unknown>> = [];
  const patchTasks: Array<{ id: string; patch: Record<string, unknown> }> = [];

  for (const norm of withTrackByCanonical.values()) {
    const variants = expandSicepatTrackingVariants(norm.canonicalTracking);
    let existingShip:
      | {
          id: string;
          order_no: string | null;
          delivery_status: string;
          item_summary: string | null;
          store_name: string | null;
          order_note: string | null;
        }
      | undefined;
    for (const v of variants) {
      const hit = existingShipMap.get(v.toUpperCase());
      if (hit) {
        existingShip = hit;
        break;
      }
    }

    if (!existingShip) {
      newShipRows.push({
        tracking_no: norm.canonicalTracking,
        order_no: norm.orderNo,
        channel: 'shopee',
        courier: norm.courier,
        delivery_status: norm.targetDeliveryStatus,
        shipped_at: nowIso,
        scanned_by: 'api_shopee',
        store_name: store.store_name,
        item_summary: norm.itemSummary || null,
        order_note: norm.orderNote,
      });
    } else {
      const shipPatch: Record<string, unknown> = {};
      if (!existingShip.order_no) {
        shipPatch.order_no = norm.orderNo;
        shipmentsLinked += 1;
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
      if (
        norm.targetDeliveryStatus === 'cancelled' &&
        existingShip.delivery_status === 'pending_scan'
      ) {
        shipPatch.delivery_status = 'cancelled';
      } else if (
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

  return {
    ok: true,
    fetched: rawOrders.length,
    orders_upserted: ordersUpserted,
    shipments_upserted: shipmentsUpserted,
    shipments_linked: shipmentsLinked,
    skipped,
  };
}

/**
 * Ambil tracking number Shopee secara paralel terkendali (batch 6) khusus untuk order yang belum punya resi di DB.
 */
async function resolveMissingTrackingNumbers(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  rawOrders: Array<Record<string, unknown>>,
  prefilledMap?: Map<string, string>
): Promise<Map<string, string>> {
  const result = new Map<string, string>(prefilledMap ? Array.from(prefilledMap.entries()) : []);
  const candidates: Array<{ orderSn: string; packageNumber?: string | null }> = [];

  for (const ord of rawOrders) {
    const sn = String(ord.order_sn || '').trim();
    const st = String(ord.order_status || '').toUpperCase();
    if (!sn || st === 'UNPAID' || result.has(sn)) continue;

    const inlineTrack = String(ord.tracking_no || ord.tracking_number || '').trim();
    if (inlineTrack) {
      result.set(sn, inlineTrack);
      continue;
    }

    const packages = Array.isArray(ord.package_list)
      ? (ord.package_list as Array<Record<string, unknown>>)
      : [];
    const pkgNo = packages[0]?.package_number ? String(packages[0].package_number) : null;
    candidates.push({ orderSn: sn, packageNumber: pkgNo });
  }

  if (candidates.length === 0) return result;

  // Cek shipments yang sudah punya order_no agar tidak memanggil get_tracking_number berulang kali
  const alreadyHasTrack = new Set<string>();
  const snList = candidates.map((c) => c.orderSn);
  for (let i = 0; i < snList.length; i += 100) {
    const slice = snList.slice(i, i + 100);
    const { data: existingShips } = await supabase
      .from('shipments')
      .select('order_no, tracking_no')
      .in('order_no', slice);
    for (const row of existingShips ?? []) {
      if (row.order_no && row.tracking_no) {
        alreadyHasTrack.add(String(row.order_no));
        result.set(String(row.order_no), String(row.tracking_no));
      }
    }
  }

  const toFetch = candidates.filter((c) => !alreadyHasTrack.has(c.orderSn));
  const CONCURRENCY = 6;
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

/**
 * Tarik pesanan Shopee (maks 14 hari / hingga 500 pesanan terbaru) + detail + nomor resi ke SAPAPA OPS HUB.
 */
export async function syncShopeeOrdersForStore(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  lookbackDays = 7
): Promise<ShopeeSyncSummary> {
  const ready = await ensureFreshShopeeStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      fetched: 0,
      orders_upserted: 0,
      shipments_upserted: 0,
      shipments_linked: 0,
      skipped: 0,
      error: ready.error,
    };
  }

  // Shopee membatasi time_to - time_from maksimal 15 hari per request
  const safeDays = Math.min(14, Math.max(1, Math.floor(lookbackDays || 7)));
  const timeTo = Math.floor(Date.now() / 1000);
  const timeFrom = timeTo - safeDays * 24 * 3600;

  const allOrderSns: string[] = [];
  let cursor: string | undefined;

  for (let page = 0; page < 5; page++) {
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
        skipped: 0,
        error: listRes.error,
      };
    }
    allOrderSns.push(...listRes.orderSnList);
    if (!listRes.more || !listRes.nextCursor || listRes.orderSnList.length === 0) break;
    cursor = listRes.nextCursor;
  }

  if (allOrderSns.length === 0) {
    return {
      ok: true,
      fetched: 0,
      orders_upserted: 0,
      shipments_upserted: 0,
      shipments_linked: 0,
      skipped: 0,
    };
  }

  const rawOrders: Array<Record<string, unknown>> = [];
  for (let i = 0; i < allOrderSns.length; i += 50) {
    const chunk = allOrderSns.slice(i, i + 50);
    const detRes = await fetchShopeeOrderDetails({
      store: ready.store,
      orderSnList: chunk,
    });
    if (!detRes.ok) {
      return {
        ok: false,
        fetched: rawOrders.length,
        orders_upserted: 0,
        shipments_upserted: 0,
        shipments_linked: 0,
        skipped: 0,
        error: detRes.error,
      };
    }
    rawOrders.push(...detRes.orders);
  }

  const trackingMap = await resolveMissingTrackingNumbers(supabase, ready.store, rawOrders);
  return upsertShopeeOrdersIntoOpsHub(supabase, ready.store, rawOrders, trackingMap);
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
  return upsertShopeeOrdersIntoOpsHub(supabase, ready.store, detRes.orders, trackingMap);
}
