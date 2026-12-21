import type { SupabaseClient } from '@supabase/supabase-js';
import { detectCourier } from './courier-detector';
import { getTodayDateWIB } from './format';
import {
  fetchTikTokAuthorizedShops,
  fetchTikTokOrdersPage,
  fetchTikTokProductDetail,
  fetchTikTokProductsPage,
  fetchTikTokStatements,
  fetchTikTokStatementTransactions,
  MarketplaceStoreRecord,
  parseTikTokExpireIso,
  refreshTikTokAccessToken,
  SkuMappingRecord,
} from './marketplace-connectors';
import { fetchAllRows } from './supabase-paginate';
import { canonicalizeTrackingForCourier, expandSicepatTrackingVariants } from './tracking-utils';
import {
  buildOmnichannelSkuIndex,
  MasterVariantForResolver,
  resolveMarketplaceLineItem,
} from './omnichannel-sku-resolver';
import {
  buildEstimatedOrderFeeBreakdown,
  decodeOrderNotesWithFees,
  encodeOrderNotesWithFees,
  OrderFeeBreakdown,
  parseTikTokFinanceTransaction,
} from './marketplace-fees';

export interface TikTokSyncSummary {
  ok: boolean;
  fetched: number;
  orders_upserted: number;
  shipments_upserted: number;
  shipments_linked: number;
  skipped: number;
  error?: string;
}

function toWibDate(unixSec: unknown): string {
  const n = Number(unixSec || 0);
  if (!Number.isFinite(n) || n <= 0) return getTodayDateWIB();
  const ms = n > 1e12 ? n : n * 1000;
  const wib = new Date(ms + 7 * 3600 * 1000);
  return wib.toISOString().slice(0, 10);
}

/**
 * Pastikan access_token TikTok segar (auto-refresh bila tinggal < 1 jam)
 * dan `shop_id` berisi `shop_cipher` valid dari `/authorization/202309/shops`.
 */
export async function ensureFreshTikTokStore(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord
): Promise<{ ok: boolean; store: MarketplaceStoreRecord; error?: string }> {
  let current = { ...store };

  const appKey = current.app_key;
  const appSecret = current.app_secret;
  let accessToken = current.access_token;

  if (!appKey || !appSecret || !accessToken) {
    return {
      ok: false,
      store: current,
      error: 'App Key / App Secret / Access Token TikTok belum terhubung OAuth.',
    };
  }

  // 1. Auto-refresh token bila akan kadaluarsa dalam 1 jam
  const expMs = current.token_expires_at ? new Date(current.token_expires_at).getTime() : 0;
  const needsRefresh = expMs > 0 && expMs - Date.now() < 3600 * 1000;
  if (needsRefresh && current.refresh_token) {
    const refreshed = await refreshTikTokAccessToken({
      appKey,
      appSecret,
      refreshToken: current.refresh_token,
    });
    if (refreshed.ok && refreshed.access_token) {
      accessToken = refreshed.access_token;
      const nextExpiresAt = parseTikTokExpireIso(refreshed.access_token_expire_in);
      const nextRefreshExpiresAt = refreshed.refresh_token_expire_in
        ? parseTikTokExpireIso(refreshed.refresh_token_expire_in, 30 * 24 * 3600)
        : current.refresh_expires_at;

      current = {
        ...current,
        access_token: accessToken,
        refresh_token: refreshed.refresh_token || current.refresh_token,
        token_expires_at: nextExpiresAt,
        refresh_expires_at: nextRefreshExpiresAt,
        status: 'connected',
      };

      await supabase
        .from('marketplace_stores')
        .update({
          access_token: accessToken,
          refresh_token: current.refresh_token,
          token_expires_at: nextExpiresAt,
          refresh_expires_at: nextRefreshExpiresAt,
          status: 'connected',
          updated_at: new Date().toISOString(),
        })
        .eq('id', current.id);
    } else if (expMs < Date.now()) {
      await supabase
        .from('marketplace_stores')
        .update({ status: 'token_expired', updated_at: new Date().toISOString() })
        .eq('id', current.id);
      return {
        ok: false,
        store: current,
        error: `Token TikTok kadaluarsa & gagal refresh: ${refreshed.error || 'Otorisasi ulang via OAuth.'}`,
      };
    }
  }

  // 2. Pastikan `shop_id` sudah menyimpan `shop_cipher` (format biasanya diawali "ROW_" / "TTP_" bukan kosong)
  if (!current.shop_id || /^\d+$/.test(current.shop_id)) {
    const shopsRes = await fetchTikTokAuthorizedShops({
      appKey,
      appSecret,
      accessToken,
      mode: current.mode,
    });
    if (shopsRes.ok && shopsRes.shops.length > 0) {
      const matched =
        shopsRes.shops.find(
          (s) =>
            s.name.toLowerCase() === current.store_name.toLowerCase() ||
            s.id === current.shop_id
        ) || shopsRes.shops[0];
      if (matched.cipher) {
        current = {
          ...current,
          shop_id: matched.cipher,
          store_name: current.store_name || matched.name,
        };
        await supabase
          .from('marketplace_stores')
          .update({
            shop_id: matched.cipher,
            updated_at: new Date().toISOString(),
          })
          .eq('id', current.id);
      }
    } else if (!current.shop_id) {
      return {
        ok: false,
        store: current,
        error: `Gagal mengambil shop_cipher TikTok: ${shopsRes.error || 'Pastikan scope Shop Authorized Information aktif.'}`,
      };
    }
  }

  return { ok: true, store: current };
}

interface PreparedTikTokOrder {
  orderNo: string;
  isCancelled: boolean;
  targetDeliveryStatus: 'pending_scan' | 'shipped' | 'delivered' | 'cancelled';
  orderDate: string;
  customerName: string;
  customerPhone: string | null;
  orderNote: string;
  encodedNoteWithFees: string;
  canonicalTracking: string;
  courier: string;
  grossAmount: number;
  adminFee: number;
  netAmount: number;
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

/**
 * Konversi & simpan daftar order mentah TikTok v202309 ke `orders`, `order_items`, dan `shipments`
 * secara BATCH (tanpa N+1 query sehingga 500 order selesai dalam ~2-3 detik, anti-timeout Vercel!):
 * - Resi baru masuk sebagai `pending_scan` (bukan langsung `shipped` atau `delivered`).
 * - Tidak menimpa status `shipped` / `delivered` / `returned` yang sudah ada.
 * - Pesanan `CANCELLED` ditandai `cancelled` agar meja packing langsung memberi alarm merah!
 */
export async function upsertTikTokOrdersIntoOpsHub(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  rawOrders: Array<Record<string, unknown>>
): Promise<TikTokSyncSummary> {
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

  // Muat master product_variants (lengkap color + size) & sku_mappings sekali saja
  const [{ data: variantRows }, { data: mapRows }] = await Promise.all([
    fetchAllRows<MasterVariantForResolver>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, sku, color, size, hpp, harga_jual_tiktok, harga_fix, products(name)')
        .range(from, to)
    ),
    supabase.from('sku_mappings').select('*').eq('channel', 'tiktok'),
  ]);

  const skuIndex = buildOmnichannelSkuIndex(
    variantRows,
    (mapRows ?? []) as SkuMappingRecord[],
    store.id
  );

  // 1. Normalisasi semua order di memori & deduplikasi berdasarkan `orderNo`
  const preparedByOrderNo = new Map<string, PreparedTikTokOrder>();
  let skipped = 0;

  for (const raw of rawOrders) {
    const orderNo = String(raw.id || raw.order_id || '').trim();
    if (!orderNo) {
      skipped += 1;
      continue;
    }

    const ttStatus = String(raw.status || raw.order_status || '').toUpperCase();
    if (ttStatus === 'UNPAID') {
      skipped += 1;
      continue;
    }

    const isCancelled = ttStatus === 'CANCELLED';
    const targetDeliveryStatus: 'pending_scan' | 'shipped' | 'delivered' | 'cancelled' =
      isCancelled
        ? 'cancelled'
        : ttStatus === 'COMPLETED' || ttStatus === 'DELIVERED'
          ? 'delivered'
          : ttStatus === 'IN_TRANSIT'
            ? 'shipped'
            : 'pending_scan';
    const orderDate = toWibDate(raw.create_time);
    const recipient = (raw.recipient_address ?? {}) as Record<string, unknown>;
    const customerName = String(
      recipient.name || raw.buyer_username || 'Customer TikTok Shop'
    ).trim();
    const customerPhone = recipient.phone_number ? String(recipient.phone_number).trim() : null;
    const isCod =
      Boolean(raw.is_cod) ||
      String(raw.payment_method_name || '').toUpperCase().includes('COD');
    const buyerMsg = String(raw.buyer_message || '').trim();
    const orderNote = [
      buyerMsg,
      isCod ? 'COD (API TikTok Shop)' : 'Non-COD (API TikTok Shop)',
    ]
      .filter(Boolean)
      .join(' | ');

    const packages = Array.isArray(raw.packages)
      ? (raw.packages as Array<Record<string, unknown>>)
      : [];
    const rawLineItems = Array.isArray(raw.line_items)
      ? (raw.line_items as Array<Record<string, unknown>>)
      : [];

    const rawTracking = String(
      raw.tracking_number ||
        packages.find((p) => p.tracking_number)?.tracking_number ||
        rawLineItems.find((li) => li.tracking_number)?.tracking_number ||
        ''
    ).trim();
    const canonicalTracking = rawTracking ? canonicalizeTrackingForCourier(rawTracking) : '';

    const rawProvider = String(
      raw.shipping_provider ||
        packages.find((p) => p.shipping_provider_name)?.shipping_provider_name ||
        rawLineItems.find((li) => li.shipping_provider_name)?.shipping_provider_name ||
        ''
    ).trim();
    const courier = canonicalTracking ? detectCourier(canonicalTracking) : rawProvider || 'Lainnya';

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

    for (const li of rawLineItems) {
      const sellerSkuRaw = String(li.seller_sku || li.sku_name || 'UNKNOWN').trim().toUpperCase();
      const liSkuName = String(li.sku_name || '').trim();
      const liProdTitle = String(li.product_name || '').trim();
      const liQty = Math.max(1, Number(li.quantity || 1));
      const liPrice = Number(li.sale_price || li.original_price || 0);
      const liDisplayName = [liProdTitle, liSkuName].filter(Boolean).join(' - ');

      const resolved = resolveMarketplaceLineItem({
        sellerSku: sellerSkuRaw,
        skuName: liSkuName,
        productTitle: liProdTitle,
        channel: 'tiktok',
        index: skuIndex,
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
    const payment = (raw.payment ?? {}) as Record<string, unknown>;
    const catalogPrice = Number(payment.original_total_product_price || 0);
    const sellerDiscount = Number(payment.seller_discount || 0);
    const platformDiscount = Number(payment.platform_discount || 0);
    const buyerPaidProducts = Number(payment.sub_total || 0);
    const grossFromItems = finalItems.reduce((s, it) => s + it.unit_price * it.qty, 0);
    // Pendapatan Kotor Seller aktual per pesanan = harga dibayar pembeli + subsidi voucher platform (setara catalog - seller_discount)
    const sellerRevenue =
      buyerPaidProducts > 0
        ? Math.round(buyerPaidProducts + platformDiscount)
        : catalogPrice > 0
          ? Math.max(0, Math.round(catalogPrice - sellerDiscount))
          : grossFromItems;
    const grossAmount = sellerRevenue;
    const totalHpp = finalItems.reduce((s, it) => s + it.unit_hpp * it.qty, 0);

    const estBreakdown = buildEstimatedOrderFeeBreakdown({
      channel: 'tiktok',
      sellerRevenue: grossAmount,
      catalogPrice: catalogPrice || grossAmount,
      sellerDiscount,
      platformDiscount,
      buyerPaid: buyerPaidProducts || grossAmount,
    });
    const adminFee = isCancelled ? 0 : estBreakdown.total_fees;
    const netAmount = isCancelled ? 0 : estBreakdown.net_settlement;
    const encodedNoteWithFees = encodeOrderNotesWithFees(orderNote, estBreakdown);

    const itemSummary = finalItems
      .map((it) => `${it.qty}x ${it.sku}`)
      .join(', ')
      .slice(0, 220);

    preparedByOrderNo.set(orderNo, {
      orderNo,
      isCancelled,
      targetDeliveryStatus,
      orderDate,
      customerName,
      customerPhone,
      orderNote,
      encodedNoteWithFees,
      canonicalTracking,
      courier,
      grossAmount,
      adminFee,
      netAmount,
      totalHpp,
      itemSummary,
      items: finalItems,
    });
  }

  const preparedList = Array.from(preparedByOrderNo.values());
  if (preparedList.length === 0) {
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

  // 2. BATCH SELECT existing orders (chunks of 200)
  const existingOrderMap = new Map<
    string,
    { id: string; status: string; admin_fee: number; notes: string | null }
  >();
  const allOrderNos = preparedList.map((p) => p.orderNo);
  for (let i = 0; i < allOrderNos.length; i += 200) {
    const chunk = allOrderNos.slice(i, i + 200);
    const { data: rows } = await supabase
      .from('orders')
      .select('id, order_no, status, admin_fee, notes')
      .in('order_no', chunk);
    for (const r of rows ?? []) {
      existingOrderMap.set(String(r.order_no), {
        id: String(r.id),
        status: String(r.status),
        admin_fee: Number(r.admin_fee || 0),
        notes: r.notes ? String(r.notes) : null,
      });
    }
  }

  // 3. BATCH INSERT new orders + order_items, dan update order existing yang belum punya rincian biaya / berubah batal
  const newOrderPrepared = preparedList.filter((p) => !existingOrderMap.has(p.orderNo));
  const existingFeeBackfillList = preparedList.filter((p) => {
    const ex = existingOrderMap.get(p.orderNo);
    if (!ex) return false;
    const decoded = decodeOrderNotesWithFees(ex.notes);
    // Jangan timpa order yang sudah punya settlement aktual dari Finance API!
    if (decoded.breakdown?.source === 'actual_settlement') return false;
    return !decoded.breakdown || ex.admin_fee === 0;
  });
  const cancelOrderIds = preparedList
    .filter((p) => {
      const ex = existingOrderMap.get(p.orderNo);
      return Boolean(ex && p.isCancelled && ex.status !== 'cancelled');
    })
    .map((p) => existingOrderMap.get(p.orderNo)!.id);

  const insertedItemsQueue: Array<Record<string, unknown>> = [];
  for (let i = 0; i < newOrderPrepared.length; i += 100) {
    const slice = newOrderPrepared.slice(i, i + 100);
    const payloadRows = slice.map((p) => ({
      order_no: p.orderNo,
      channel: 'tiktok',
      order_date: p.orderDate,
      customer_name: p.customerName,
      customer_phone: p.customerPhone,
      status: p.isCancelled ? 'cancelled' : 'completed',
      gross_amount: p.grossAmount,
      admin_fee: p.adminFee,
      net_amount: p.netAmount,
      total_hpp: p.totalHpp,
      store_name: store.store_name,
      notes: p.encodedNoteWithFees,
    }));

    const { data: insertedRows } = await supabase
      .from('orders')
      .upsert(payloadRows, { onConflict: 'order_no', ignoreDuplicates: true })
      .select('id, order_no');

    for (const ins of insertedRows ?? []) {
      ordersUpserted += 1;
      const prep = preparedByOrderNo.get(String(ins.order_no));
      if (prep && prep.items.length > 0) {
        for (const it of prep.items) {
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

  if (existingFeeBackfillList.length > 0) {
    for (let i = 0; i < existingFeeBackfillList.length; i += 20) {
      const batch = existingFeeBackfillList.slice(i, i + 20);
      await Promise.all(
        batch.map((p) =>
          supabase
            .from('orders')
            .update({
              gross_amount: p.grossAmount,
              admin_fee: p.adminFee,
              net_amount: p.netAmount,
              notes: p.encodedNoteWithFees,
            })
            .eq('id', existingOrderMap.get(p.orderNo)!.id)
        )
      );
    }
  }

  if (cancelOrderIds.length > 0) {
    for (let i = 0; i < cancelOrderIds.length; i += 200) {
      await supabase
        .from('orders')
        .update({ status: 'cancelled', admin_fee: 0, net_amount: 0 })
        .in('id', cancelOrderIds.slice(i, i + 200));
    }
    ordersUpserted += cancelOrderIds.length;
  }

  // 4. BATCH SELECT existing shipments across all tracking variants
  const withTrackingByCanonical = new Map<string, PreparedTikTokOrder>();
  for (const p of preparedList) {
    if (p.canonicalTracking) {
      withTrackingByCanonical.set(p.canonicalTracking, p);
    }
  }

  const allTrackVariants = Array.from(
    new Set(
      Array.from(withTrackingByCanonical.keys()).flatMap((t) => expandSicepatTrackingVariants(t))
    )
  );

  const existingShipMap = new Map<
    string,
    { id: string; order_no: string | null; delivery_status: string; item_summary: string | null; store_name: string | null }
  >();
  for (let i = 0; i < allTrackVariants.length; i += 200) {
    const chunk = allTrackVariants.slice(i, i + 200);
    const { data: rows } = await supabase
      .from('shipments')
      .select('id, tracking_no, order_no, delivery_status, item_summary, store_name')
      .in('tracking_no', chunk);
    for (const r of rows ?? []) {
      existingShipMap.set(String(r.tracking_no).toUpperCase(), {
        id: String(r.id),
        order_no: r.order_no ? String(r.order_no) : null,
        delivery_status: String(r.delivery_status),
        item_summary: r.item_summary ? String(r.item_summary) : null,
        store_name: r.store_name ? String(r.store_name) : null,
      });
    }
  }

  const nowIso = new Date().toISOString();
  const newShipRows: Array<Record<string, unknown>> = [];
  const patchTasks: Array<{ id: string; patch: Record<string, unknown> }> = [];

  for (const p of withTrackingByCanonical.values()) {
    const variants = expandSicepatTrackingVariants(p.canonicalTracking);
    let existingShip:
      | { id: string; order_no: string | null; delivery_status: string; item_summary: string | null; store_name: string | null }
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
        tracking_no: p.canonicalTracking,
        order_no: p.orderNo,
        channel: 'tiktok',
        courier: p.courier,
        delivery_status: p.targetDeliveryStatus,
        shipped_at: nowIso,
        scanned_by: 'api_tiktok',
        store_name: store.store_name,
        item_summary: p.itemSummary || null,
        order_note: p.orderNote,
      });
    } else {
      const shipPatch: Record<string, unknown> = {};
      if (!existingShip.order_no) {
        shipPatch.order_no = p.orderNo;
        shipmentsLinked += 1;
      }
      if (p.itemSummary && existingShip.item_summary !== p.itemSummary) {
        shipPatch.item_summary = p.itemSummary;
      }
      if (store.store_name && existingShip.store_name !== store.store_name) {
        shipPatch.store_name = store.store_name;
      }
      // Promosikan status pengiriman dari marketplace tanpa pernah menimpa `delivered` atau `returned`
      if (
        p.targetDeliveryStatus === 'cancelled' &&
        existingShip.delivery_status === 'pending_scan'
      ) {
        shipPatch.delivery_status = 'cancelled';
      } else if (
        p.targetDeliveryStatus === 'delivered' &&
        (existingShip.delivery_status === 'pending_scan' ||
          existingShip.delivery_status === 'shipped')
      ) {
        shipPatch.delivery_status = 'delivered';
      } else if (
        p.targetDeliveryStatus === 'shipped' &&
        existingShip.delivery_status === 'pending_scan'
      ) {
        shipPatch.delivery_status = 'shipped';
      }
      if (Object.keys(shipPatch).length > 0) {
        patchTasks.push({ id: existingShip.id, patch: shipPatch });
      }
    }
  }

  // 5. BATCH INSERT new shipments (chunks of 100)
  for (let i = 0; i < newShipRows.length; i += 100) {
    const slice = newShipRows.slice(i, i + 100);
    const { data: insShips } = await supabase
      .from('shipments')
      .upsert(slice, { onConflict: 'tracking_no', ignoreDuplicates: true })
      .select('id');
    shipmentsUpserted += (insShips ?? []).length;
  }

  // 6. Parallel bounded UPDATE untuk shipments existing yang memang berubah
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
 * Tarik pesanan TikTok Shop (hingga `maxPages` halaman x 100 pesanan dalam N hari terakhir) & simpan ke SAPAPA OPS HUB secara batch.
 */
export async function syncTikTokOrdersForStore(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  lookbackDays = 7,
  maxPages = 10
): Promise<TikTokSyncSummary> {
  const ready = await ensureFreshTikTokStore(supabase, store);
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

  const createTimeGe = Math.floor((Date.now() - Math.max(1, lookbackDays) * 24 * 3600 * 1000) / 1000);
  const allOrders: Array<Record<string, unknown>> = [];
  let pageToken: string | undefined;
  const pageCap = Math.min(40, Math.max(1, maxPages));

  for (let page = 0; page < pageCap; page++) {
    const res = await fetchTikTokOrdersPage({
      store: ready.store,
      createTimeGe,
      pageSize: 100,
      pageToken,
    });
    if (!res.ok) {
      return {
        ok: false,
        fetched: allOrders.length,
        orders_upserted: 0,
        shipments_upserted: 0,
        shipments_linked: 0,
        skipped: 0,
        error: res.error,
      };
    }
    allOrders.push(...res.orders);
    if (!res.nextPageToken || res.orders.length === 0) break;
    pageToken = res.nextPageToken;
  }

  return upsertTikTokOrdersIntoOpsHub(supabase, ready.store, allOrders);
}

export interface TikTokStockPullSummary {
  ok: boolean;
  products_fetched: number;
  skus_fetched: number;
  variants_matched: number;
  variants_updated: number;
  prices_updated: number;
  mappings_linked: number;
  unmatched_skus: number;
  total_stock_synced: number;
  error?: string;
}

function extractTikTokSkuColorSize(salesAttrs: unknown): string {
  if (!Array.isArray(salesAttrs) || salesAttrs.length === 0) return '';
  let colorVal = '';
  let sizeVal = '';
  const leftovers: string[] = [];

  for (const attr of salesAttrs as Array<Record<string, unknown>>) {
    const name = String(attr.name || '').toLowerCase();
    const val = String(attr.value_name || '').trim();
    if (!val) continue;
    if (/warna|color|colour|motif/.test(name) && !colorVal) {
      colorVal = val;
    } else if (/ukuran|size/.test(name) && !sizeVal) {
      sizeVal = val;
    } else {
      leftovers.push(val);
    }
  }
  if (!colorVal && leftovers.length > 0) colorVal = leftovers.shift() || '';
  if (!sizeVal && leftovers.length > 0) sizeVal = leftovers.shift() || '';
  return [colorVal, sizeVal].filter(Boolean).join(', ');
}

/**
 * Tarik jumlah stok live seluruh produk aktif TikTok Shop (`ACTIVATE`) lalu sinkronkan ke
 * `product_variants.stock_qty` di Master Katalog SAPAPA OPS HUB + isi `marketplace_item_id` & `marketplace_model_id`
 * pada `sku_mappings` agar siap untuk Push Stok 2 arah.
 */
export async function syncTikTokStockToOpsHub(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord
): Promise<TikTokStockPullSummary> {
  const ready = await ensureFreshTikTokStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      products_fetched: 0,
      skus_fetched: 0,
      variants_matched: 0,
      variants_updated: 0,
      prices_updated: 0,
      mappings_linked: 0,
      unmatched_skus: 0,
      total_stock_synced: 0,
      error: ready.error,
    };
  }

  // 1. Kumpulkan semua ID produk aktif di TikTok Shop
  const productIds: string[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 10; page++) {
    const res = await fetchTikTokProductsPage({
      store: ready.store,
      status: 'ACTIVATE',
      pageSize: 100,
      pageToken,
    });
    if (!res.ok) {
      return {
        ok: false,
        products_fetched: productIds.length,
        skus_fetched: 0,
        variants_matched: 0,
        variants_updated: 0,
        prices_updated: 0,
        mappings_linked: 0,
        unmatched_skus: 0,
        total_stock_synced: 0,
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

  if (productIds.length === 0) {
    return {
      ok: true,
      products_fetched: 0,
      skus_fetched: 0,
      variants_matched: 0,
      variants_updated: 0,
      prices_updated: 0,
      mappings_linked: 0,
      unmatched_skus: 0,
      total_stock_synced: 0,
    };
  }

  // 2. Muat Master Katalog & SKU Mapping sekali saja sambil menarik detail produk TikTok paralel (batch 12)
  const [{ data: variantRows }, { data: mapRows }] = await Promise.all([
    fetchAllRows<MasterVariantForResolver & { stock_qty?: number }>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, sku, color, size, stock_qty, hpp, harga_jual_tiktok, harga_fix, products(name)')
        .range(from, to)
    ),
    supabase.from('sku_mappings').select('*').eq('channel', 'tiktok'),
  ]);

  const currentStockById = new Map<string, number>();
  const currentPriceById = new Map<string, number>();
  for (const v of variantRows) {
    currentStockById.set(v.id, Number(v.stock_qty || 0));
    currentPriceById.set(v.id, Number(v.harga_jual_tiktok || 0));
  }

  const mapByMasterSku = new Map<string, SkuMappingRecord>();
  for (const m of (mapRows ?? []) as SkuMappingRecord[]) {
    if (!m.store_id || m.store_id === ready.store.id) {
      mapByMasterSku.set(m.marketplace_sku.trim().toUpperCase(), m);
    }
  }

  const skuIndex = buildOmnichannelSkuIndex(
    variantRows,
    (mapRows ?? []) as SkuMappingRecord[],
    ready.store.id
  );

  const detailedProducts: Array<Record<string, unknown>> = [];
  const CONCURRENCY = 12;
  for (let i = 0; i < productIds.length; i += CONCURRENCY) {
    const batch = productIds.slice(i, i + CONCURRENCY);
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
    for (const item of settled) {
      if (item) detailedProducts.push(item);
    }
  }

  // 3. Petakan setiap SKU TikTok (seller_sku + Warna + Ukuran + Judul) -> varian Master Katalog
  let skusFetched = 0;
  let unmatchedSkus = 0;
  const resolvedStockByVariantId = new Map<
    string,
    {
      variantId: string;
      masterSku: string;
      qty: number;
      livePrice: number;
      tiktokProductId: string;
      tiktokSkuId: string;
    }
  >();

  for (const prod of detailedProducts) {
    const productId = String(prod.id || '').trim();
    const title = String(prod.title || '').trim();
    const skus = Array.isArray(prod.skus) ? (prod.skus as Array<Record<string, unknown>>) : [];

    for (const sku of skus) {
      skusFetched += 1;
      const tiktokSkuId = String(sku.id || '').trim();
      const sellerSku = String(sku.seller_sku || '').trim();
      const skuName = extractTikTokSkuColorSize(sku.sales_attributes);

      const invList = Array.isArray(sku.inventory)
        ? (sku.inventory as Array<Record<string, unknown>>)
        : [];
      const qty = invList.reduce(
        (sum, inv) => sum + Math.max(0, Math.floor(Number(inv.quantity || 0))),
        0
      );

      const priceObj = (sku.price ?? {}) as Record<string, unknown>;
      const livePrice = Math.max(
        0,
        Math.round(Number(priceObj.sale_price || priceObj.tax_exclusive_price || 0))
      );

      const [resolved] = resolveMarketplaceLineItem({
        sellerSku: sellerSku || title,
        skuName,
        productTitle: title,
        channel: 'tiktok',
        index: skuIndex,
      });

      if (!resolved || !resolved.variant_id) {
        unmatchedSkus += 1;
        continue;
      }

      const prev = resolvedStockByVariantId.get(resolved.variant_id);
      if (!prev || qty > prev.qty) {
        resolvedStockByVariantId.set(resolved.variant_id, {
          variantId: resolved.variant_id,
          masterSku: resolved.sku.toUpperCase(),
          qty,
          livePrice: livePrice > 0 ? livePrice : prev?.livePrice || 0,
          tiktokProductId: productId,
          tiktokSkuId,
        });
      }
    }
  }

  // 4. Batch update `product_variants.stock_qty` & `harga_jual_tiktok` + tautkan `marketplace_item_id` / `marketplace_model_id`
  const variantUpdates: Array<{ variantId: string; patch: Record<string, unknown>; stockChanged: boolean; priceChanged: boolean }> = [];
  const mappingUpdates: Array<{
    id: string;
    marketplace_item_id: string;
    marketplace_model_id: string;
    last_pushed_stock: number;
  }> = [];
  let totalStockSynced = 0;

  for (const entry of resolvedStockByVariantId.values()) {
    totalStockSynced += entry.qty;
    const prevQty = currentStockById.get(entry.variantId);
    const prevPrice = currentPriceById.get(entry.variantId) || 0;
    const patch: Record<string, unknown> = {};
    const stockChanged = prevQty !== entry.qty;
    const priceChanged = entry.livePrice > 0 && prevPrice !== entry.livePrice;
    if (stockChanged) patch.stock_qty = entry.qty;
    if (priceChanged) patch.harga_jual_tiktok = entry.livePrice;
    if (Object.keys(patch).length > 0) {
      variantUpdates.push({ variantId: entry.variantId, patch, stockChanged, priceChanged });
    }
    const existingMap = mapByMasterSku.get(entry.masterSku);
    if (existingMap && entry.tiktokProductId && entry.tiktokSkuId) {
      mappingUpdates.push({
        id: existingMap.id,
        marketplace_item_id: entry.tiktokProductId,
        marketplace_model_id: entry.tiktokSkuId,
        last_pushed_stock: entry.qty,
      });
    }
  }

  const nowIso = new Date().toISOString();
  for (let i = 0; i < variantUpdates.length; i += 25) {
    const batch = variantUpdates.slice(i, i + 25);
    await Promise.all(
      batch.map((u) =>
        supabase.from('product_variants').update(u.patch).eq('id', u.variantId)
      )
    );
  }

  for (let i = 0; i < mappingUpdates.length; i += 25) {
    const batch = mappingUpdates.slice(i, i + 25);
    await Promise.all(
      batch.map((m) =>
        supabase
          .from('sku_mappings')
          .update({
            marketplace_item_id: m.marketplace_item_id,
            marketplace_model_id: m.marketplace_model_id,
            last_pushed_stock: m.last_pushed_stock,
            last_pushed_at: nowIso,
            updated_at: nowIso,
          })
          .eq('id', m.id)
      )
    );
  }

  return {
    ok: true,
    products_fetched: detailedProducts.length,
    skus_fetched: skusFetched,
    variants_matched: resolvedStockByVariantId.size,
    variants_updated: variantUpdates.filter((u) => u.stockChanged).length,
    prices_updated: variantUpdates.filter((u) => u.priceChanged).length,
    mappings_linked: mappingUpdates.length,
    unmatched_skus: unmatchedSkus,
    total_stock_synced: totalStockSynced,
  };
}

export interface TikTokFinanceSyncSummary {
  ok: boolean;
  statements_checked: number;
  transactions_scanned: number;
  orders_settled_updated: number;
  gmv_max_ads_synced_rp: number;
  ad_spend_rows_upserted: number;
  total_actual_fees_rp: number;
  total_actual_revenue_rp: number;
  avg_fee_pct: number;
  error?: string;
}

/**
 * Tarik rincian biaya settlement aktual TikTok Shop Finance v202501:
 * - Memperbarui `orders.gross_amount`, `orders.admin_fee`, `orders.net_amount`, dan rincian biaya aktual (% & Rp)
 *   per pesanan (Komisi Platform, Dinamis, Voucher Xtra, Proses Rp 1.250, GMV Max Ads, Affiliate, Ongkir).
 * - Otomatis mencatat total harian **Biaya Ads GMV Max** ke tabel `ad_spends` secara idempoten (`settlement_batch_key`).
 */
export async function syncTikTokFinanceSettlements(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  statementLimit = 5
): Promise<TikTokFinanceSyncSummary> {
  const ready = await ensureFreshTikTokStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      statements_checked: 0,
      transactions_scanned: 0,
      orders_settled_updated: 0,
      gmv_max_ads_synced_rp: 0,
      ad_spend_rows_upserted: 0,
      total_actual_fees_rp: 0,
      total_actual_revenue_rp: 0,
      avg_fee_pct: 0,
      error: ready.error,
    };
  }

  const stRes = await fetchTikTokStatements({
    store: ready.store,
    pageSize: Math.min(14, Math.max(1, statementLimit)),
  });
  if (!stRes.ok) {
    return {
      ok: false,
      statements_checked: 0,
      transactions_scanned: 0,
      orders_settled_updated: 0,
      gmv_max_ads_synced_rp: 0,
      ad_spend_rows_upserted: 0,
      total_actual_fees_rp: 0,
      total_actual_revenue_rp: 0,
      avg_fee_pct: 0,
      error: stRes.error,
    };
  }

  let transactionsScanned = 0;
  let totalActualFees = 0;
  let totalActualRevenue = 0;
  let totalGmvMaxAds = 0;
  let adSpendUpserted = 0;
  const breakdownByOrderNo = new Map<string, OrderFeeBreakdown>();

  for (const stmt of stRes.statements.slice(0, statementLimit)) {
    const stmtId = String(stmt.id || '').trim();
    if (!stmtId) continue;
    const stmtDate = toWibDate(stmt.statement_time || stmt.payment_time);
    let stmtGmvAds = 0;

    let pageToken: string | undefined;
    for (let page = 0; page < 6; page++) {
      const txRes = await fetchTikTokStatementTransactions({
        store: ready.store,
        statementId: stmtId,
        pageSize: 100,
        pageToken,
      });
      if (!txRes.ok) break;
      for (const tx of txRes.transactions) {
        transactionsScanned += 1;
        const oid = String(tx.order_id || '').trim();
        const parsed = parseTikTokFinanceTransaction(tx);
        if (!parsed) continue;
        totalActualRevenue += parsed.seller_revenue;
        totalActualFees += parsed.total_fees;
        stmtGmvAds += parsed.gmv_max_ads_fee;
        if (oid) {
          breakdownByOrderNo.set(oid, parsed);
        }
      }
      if (!txRes.nextPageToken || txRes.transactions.length === 0) break;
      pageToken = txRes.nextPageToken;
    }

    // Otomatis catat Biaya Ads GMV Max statement harian ke `ad_spends` secara idempoten
    if (stmtGmvAds > 0) {
      totalGmvMaxAds += stmtGmvAds;
      const batchKey = `tiktok_gmv_max_${stmtId}`;
      const { data: existingAd } = await supabase
        .from('ad_spends')
        .select('id, spend_amount')
        .eq('settlement_batch_key', batchKey)
        .maybeSingle();

      if (existingAd) {
        if (Number(existingAd.spend_amount || 0) !== stmtGmvAds) {
          await supabase
            .from('ad_spends')
            .update({ spend_amount: stmtGmvAds })
            .eq('id', existingAd.id);
          adSpendUpserted += 1;
        }
      } else {
        const { error: adInsErr } = await supabase.from('ad_spends').insert({
          ad_date: stmtDate,
          platform: 'tiktok_ads',
          store_name: ready.store.store_name,
          campaign_name: `TikTok GMV Max Ads (Statement ${stmtDate})`,
          spend_amount: stmtGmvAds,
          settlement_batch_key: batchKey,
          notes: `Auto-sync dari TikTok Finance API v202501 (Statement #${stmtId})`,
        });
        if (!adInsErr) adSpendUpserted += 1;
      }
    }
  }

  // Perbarui seluruh order yang ada di database `orders` dengan angka settlement 100% aktual
  const matchedOrderNos = Array.from(breakdownByOrderNo.keys());
  let ordersUpdated = 0;
  for (let i = 0; i < matchedOrderNos.length; i += 200) {
    const slice = matchedOrderNos.slice(i, i + 200);
    const { data: existingOrders } = await supabase
      .from('orders')
      .select('id, order_no, notes')
      .in('order_no', slice);

    const patches = (existingOrders ?? []).map((ord) => {
      const b = breakdownByOrderNo.get(String(ord.order_no))!;
      const prev = decodeOrderNotesWithFees(ord.notes);
      const merged: OrderFeeBreakdown = {
        ...b,
        platform_discount: prev.breakdown?.platform_discount || b.platform_discount,
        buyer_paid: prev.breakdown?.buyer_paid || b.buyer_paid,
      };
      return {
        id: String(ord.id),
        gross_amount: merged.seller_revenue,
        admin_fee: merged.total_fees,
        net_amount: merged.net_settlement,
        notes: encodeOrderNotesWithFees(prev.cleanNote || 'API TikTok Shop', merged),
      };
    });

    for (let j = 0; j < patches.length; j += 20) {
      const batch = patches.slice(j, j + 20);
      await Promise.all(
        batch.map((p) =>
          supabase
            .from('orders')
            .update({
              gross_amount: p.gross_amount,
              admin_fee: p.admin_fee,
              net_amount: p.net_amount,
              notes: p.notes,
            })
            .eq('id', p.id)
        )
      );
      ordersUpdated += batch.length;
    }
  }

  const avgFeePct =
    totalActualRevenue > 0
      ? Number(((totalActualFees / totalActualRevenue) * 100).toFixed(2))
      : 0;

  return {
    ok: true,
    statements_checked: Math.min(statementLimit, stRes.statements.length),
    transactions_scanned: transactionsScanned,
    orders_settled_updated: ordersUpdated,
    gmv_max_ads_synced_rp: totalGmvMaxAds,
    ad_spend_rows_upserted: adSpendUpserted,
    total_actual_fees_rp: totalActualFees,
    total_actual_revenue_rp: totalActualRevenue,
    avg_fee_pct: avgFeePct,
  };
}
