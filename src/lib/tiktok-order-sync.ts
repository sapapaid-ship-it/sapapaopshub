import type { SupabaseClient } from '@supabase/supabase-js';
import { detectCourier, normalizeCourierName } from './courier-detector';
import { getTodayDateWIB } from './format';
import {
  fetchTikTokAuthorizedShops,
  fetchTikTokOrderDetail,
  fetchTikTokOrdersPage,
  fetchTikTokProductDetail,
  fetchTikTokProductsPage,
  fetchTikTokReturnsPage,
  fetchTikTokStatements,
  fetchTikTokStatementTransactions,
  MarketplaceStoreRecord,
  parseTikTokExpireIso,
  refreshTikTokAccessToken,
  SkuMappingRecord,
} from './marketplace-connectors';
import { fetchAllRows } from './supabase-paginate';
import { getOrComputeCached } from './server-ttl-cache';
import { loadDirectMpHppMap, makeDirectMpOverrideKey } from './mp-direct-overrides';
import { canonicalizeTrackingForCourier, expandSicepatTrackingVariants } from './tracking-utils';
import {
  buildOmnichannelSkuIndex,
  MasterVariantForResolver,
  resolveMarketplaceLineItem,
} from './omnichannel-sku-resolver';
import {
  aggregateTikTokOrderTransactions,
  buildEstimatedOrderFeeBreakdown,
  ChannelFeeSettingRow,
  decodeOrderNotesWithFees,
  encodeOrderNotesWithFees,
  OrderFeeBreakdown,
  parseTikTokFinanceTransaction,
} from './marketplace-fees';
import { syncDailyExtraAdsSpend } from './daily-extra-ads';
import { autoMarkReadyPickupFromSellerCenter } from './order-print-status';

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

function toIsoFromUnix(unixSec: unknown): string | null {
  const n = Number(unixSec || 0);
  if (!Number.isFinite(n) || n <= 0) return null;
  const ms = n > 1e12 ? n : n * 1000;
  const d = new Date(ms);
  return Number.isNaN(d.getTime()) ? null : d.toISOString();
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

function isLostInTransitReason(text: string): boolean {
  return /parcel\s*lost|paket\s*hilang|lost\s*in\s*transit|hilang.*kompensasi/i.test(text);
}

function isFailedDeliveryReason(text: string): boolean {
  if (!text || isLostInTransitReason(text)) return false;
  return /pengiriman\s*paket\s*gagal|package\s*delivery\s*failed|penghantaran\s*bungkusan\s*gagal|failed\s*delivery|delivery\s*failed|gagal\s*kirim|ditolak\s*pembeli|undeliver|logistics_delivery_failed/i.test(
    text
  );
}

interface PreparedTikTokOrder {
  orderNo: string;
  ttStatus: string;
  isCancelled: boolean;
  cancelReason: string;
  hasCollectionTime: boolean;
  cancelledCourierStatus: string | null;
  targetDeliveryStatus: 'pending_scan' | 'shipped' | 'delivered' | 'cancelled';
  orderDate: string;
  shippedAtIso: string;
  hasRealShipTimestamp: boolean;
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
  rawOrders: Array<Record<string, unknown>>,
  options?: {
    skipAutoMarkSellerCenterPrint?: boolean;
  }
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

  // Cache katalog varian, SKU mapping & tarif TikTok 60 dtk agar cetak massal / webhook tidak scan ulang DB
  const { variantRows, mapRows, feeSettingRow } = await getOrComputeCached(
    'sync:catalog:tiktok',
    60_000,
    async () => {
      const [{ data: vRows }, { data: mRows }, { data: fRow }] = await Promise.all([
        fetchAllRows<MasterVariantForResolver>(
          (from, to) =>
            supabase
              .from('product_variants')
              .select('id, sku, color, size, hpp, harga_jual_tiktok, harga_fix, products(name)')
              .range(from, to),
          { concurrency: 2 }
        ),
        fetchAllRows<SkuMappingRecord>(
          (from, to) =>
            supabase.from('sku_mappings').select('*').eq('channel', 'tiktok').range(from, to),
          { concurrency: 2 }
        ),
        supabase.from('marketplace_fee_settings').select('*').eq('channel', 'tiktok').maybeSingle(),
      ]);
      return { variantRows: vRows, mapRows: mRows, feeSettingRow: fRow };
    }
  );
  const tiktokFeeSetting = (feeSettingRow ?? null) as ChannelFeeSettingRow | null;
  const directHppMap = await loadDirectMpHppMap(supabase);

  const skuIndex = buildOmnichannelSkuIndex(
    variantRows,
    (mapRows ?? []) as SkuMappingRecord[],
    store.id
  );

  // 1. Normalisasi semua order di memori & deduplikasi berdasarkan `orderNo`
  const preparedByOrderNo = new Map<string, PreparedTikTokOrder>();
  const readyPickupFromScOrderNos: string[] = [];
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
    const cancelReason = isCancelled ? String(raw.cancel_reason || '').trim() : '';
    const hasCollectionTime = Boolean(raw.collection_time && Number(raw.collection_time) > 0);
    const cancelledCourierStatus = isCancelled
      ? cancelReason
        ? `CANCELLED (${cancelReason})`
        : hasCollectionTime
          ? 'CANCELLED (PICKED_UP)'
          : 'CANCELLED'
      : null;
    const targetDeliveryStatus: 'pending_scan' | 'shipped' | 'delivered' | 'cancelled' =
      isCancelled
        ? 'cancelled'
        : ttStatus === 'COMPLETED' || ttStatus === 'DELIVERED'
          ? 'delivered'
          : ttStatus === 'IN_TRANSIT'
            ? 'shipped'
            : 'pending_scan';
    const orderDate = toWibDate(raw.create_time);
    const realShipIso =
      targetDeliveryStatus === 'shipped' || targetDeliveryStatus === 'delivered'
        ? toIsoFromUnix(raw.collection_time) ||
          toIsoFromUnix(raw.rts_time) ||
          toIsoFromUnix(raw.paid_time) ||
          toIsoFromUnix(raw.create_time)
        : toIsoFromUnix(raw.rts_time) ||
          toIsoFromUnix(raw.paid_time) ||
          toIsoFromUnix(raw.create_time);
    const hasRealShipTimestamp = Boolean(realShipIso);
    const shippedAtIso = realShipIso || `${orderDate}T12:00:00+07:00`;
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
      cancelReason ? `[Batal: ${cancelReason}]` : '',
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
    if (
      ttStatus === 'AWAITING_COLLECTION' &&
      canonicalTracking &&
      !canonicalTracking.startsWith('ORD-') &&
      !canonicalTracking.startsWith('TT-')
    ) {
      readyPickupFromScOrderNos.push(orderNo);
    }

    const rawProvider = String(
      raw.shipping_provider ||
        packages.find((p) => p.shipping_provider_name)?.shipping_provider_name ||
        rawLineItems.find((li) => li.shipping_provider_name)?.shipping_provider_name ||
        ''
    ).trim();
    const rawDeliveryOption = String(raw.delivery_option_name || '').trim();
    const normalizedProvider = normalizeCourierName(
      [rawProvider, rawDeliveryOption].filter(Boolean).join(' ')
    );
    const detectedFromTrack = canonicalTracking ? detectCourier(canonicalTracking) : 'Lainnya';
    const courier =
      normalizedProvider === 'Instant' || normalizedProvider === 'Cargo'
        ? normalizedProvider
        : detectedFromTrack !== 'Lainnya'
          ? detectedFromTrack
          : normalizedProvider;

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
        itemId: li.product_id as string | number | undefined,
        modelId: (li.sku_id as string | number | undefined) ?? undefined,
        channel: 'tiktok',
        index: skuIndex,
      });
      const compCount = Math.max(1, resolved.length);

      const ttDirectHpp =
        li.product_id !== undefined
          ? directHppMap.get(
              makeDirectMpOverrideKey(
                'tiktok',
                li.product_id as string | number,
                (li.sku_id as string | number | undefined) ?? '0'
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
          compCount === 1 && ttDirectHpp > 0 ? ttDirectHpp : comp.unit_hpp;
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

    const payment = (raw.payment ?? {}) as Record<string, unknown>;
    const catalogPrice = Number(payment.original_total_product_price || 0);
    const sellerDiscount = Number(payment.seller_discount || 0);
    const platformDiscount = Number(payment.platform_discount || 0);
    const buyerPaidProducts = Number(payment.sub_total || 0);
    const paymentTotalAmt = Number(payment.total_amount || 0);
    // Deteksi Sample Gratis Kreator Affiliate (is_sample_order atau seluruh nilai pembayaran & harga item = 0)
    // DILARANG keras memakai fallback_price agar sample gratis tidak berubah menjadi omzet fiktif!
    const isSampleOrder =
      Boolean(raw.is_sample_order) ||
      (catalogPrice === 0 &&
        buyerPaidProducts === 0 &&
        paymentTotalAmt === 0 &&
        rawLineItems.length > 0 &&
        rawLineItems.every(
          (li) => Number(li.sale_price || 0) === 0 && Number(li.original_price || 0) === 0
        ));

    const finalItems = Array.from(groupedItems.values()).map((it) =>
      isSampleOrder ? { ...it, unit_price: 0 } : it
    );
    const grossFromItems = finalItems.reduce((s, it) => s + it.unit_price * it.qty, 0);
    // Pendapatan Kotor Seller aktual per pesanan = harga dibayar pembeli + subsidi voucher platform (setara catalog - seller_discount)
    const sellerRevenue = isSampleOrder
      ? 0
      : buyerPaidProducts > 0
        ? Math.round(buyerPaidProducts + platformDiscount)
        : catalogPrice > 0
          ? Math.max(0, Math.round(catalogPrice - sellerDiscount))
          : grossFromItems;
    const grossAmount = sellerRevenue;
    const totalHpp = finalItems.reduce((s, it) => s + it.unit_hpp * it.qty, 0);

    const effectiveOrderNote = isSampleOrder
      ? [orderNote, '[SAMPLE GRATIS KREATOR]'].filter(Boolean).join(' | ')
      : orderNote;

    const estBreakdown = buildEstimatedOrderFeeBreakdown({
      channel: 'tiktok',
      sellerRevenue: grossAmount,
      catalogPrice: isSampleOrder ? 0 : catalogPrice || grossAmount,
      sellerDiscount: isSampleOrder ? 0 : sellerDiscount,
      platformDiscount: isSampleOrder ? 0 : platformDiscount,
      buyerPaid: isSampleOrder ? 0 : buyerPaidProducts || grossAmount,
      feeSetting: tiktokFeeSetting,
    });
    if (isSampleOrder) {
      estBreakdown.is_sample_order = true;
    }
    const adminFee = isCancelled || isSampleOrder ? 0 : estBreakdown.total_fees;
    const netAmount = isCancelled || isSampleOrder ? 0 : estBreakdown.net_settlement;
    const encodedNoteWithFees = encodeOrderNotesWithFees(effectiveOrderNote, estBreakdown);

    const itemSummary = finalItems
      .map((it) => `${it.qty}x ${it.sku}`)
      .join(', ')
      .slice(0, 220);

    preparedByOrderNo.set(orderNo, {
      orderNo,
      ttStatus,
      isCancelled,
      cancelReason,
      hasCollectionTime,
      cancelledCourierStatus,
      targetDeliveryStatus,
      orderDate,
      shippedAtIso,
      hasRealShipTimestamp,
      customerName,
      customerPhone,
      orderNote: effectiveOrderNote,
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
    { id: string; status: string; admin_fee: number; net_amount: number; total_hpp: number; notes: string | null }
  >();
  const allOrderNos = preparedList.map((p) => p.orderNo);
  for (let i = 0; i < allOrderNos.length; i += 200) {
    const chunk = allOrderNos.slice(i, i + 200);
    const { data: rows } = await supabase
      .from('orders')
      .select('id, order_no, status, admin_fee, net_amount, total_hpp, notes')
      .in('order_no', chunk);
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

  // 3. BATCH INSERT new orders + order_items, dan update order existing yang belum punya rincian biaya / HPP / berubah batal
  const newOrderPrepared = preparedList.filter((p) => !existingOrderMap.has(p.orderNo));
  const existingFeeBackfillList = preparedList.filter((p) => {
    const ex = existingOrderMap.get(p.orderNo);
    // PENTING: Jangan pernah menimpa balik admin_fee/net_amount pada pesanan yang sudah batal (`cancelled`)!
    if (!ex || p.isCancelled || ex.status === 'cancelled') return false;
    const decoded = decodeOrderNotesWithFees(ex.notes);
    // Jangan timpa order yang sudah punya settlement aktual dari Finance API!
    if (decoded.breakdown?.source === 'actual_settlement') {
      return ex.total_hpp === 0 && p.totalHpp > 0;
    }
    return !decoded.breakdown || ex.admin_fee === 0 || (ex.total_hpp === 0 && p.totalHpp > 0);
  });
  const cancelOrderIds = preparedList
    .filter((p) => {
      const ex = existingOrderMap.get(p.orderNo);
      if (!ex || !p.isCancelled) return false;
      if (ex.status !== 'cancelled') return true;
      // Bersihkan juga pesanan batal yang sempat tertimpa admin_fee/net_amount positif (jaga pesanan minus net_amount < 0!)
      return ex.net_amount >= 0 && (ex.admin_fee > 0 || ex.net_amount > 0);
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
        batch.map((p) => {
          const ex = existingOrderMap.get(p.orderNo)!;
          const decoded = decodeOrderNotesWithFees(ex.notes);
          const patch: Record<string, unknown> = {};
          if (decoded.breakdown?.source !== 'actual_settlement') {
            patch.gross_amount = p.grossAmount;
            patch.admin_fee = p.adminFee;
            patch.net_amount = p.netAmount;
            patch.notes = p.encodedNoteWithFees;
          }
          if (ex.total_hpp === 0 && p.totalHpp > 0) {
            patch.total_hpp = p.totalHpp;
          }
          return supabase.from('orders').update(patch).eq('id', ex.id);
        })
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

  // 4. BATCH SELECT existing shipments across all tracking variants AND by order_no (mendukung TikTok Gabung Paket / Combined Shipment!)
  const ordersWithTracking = preparedList.filter((p) => Boolean(p.canonicalTracking));
  const allOrderNosForShip = preparedList.map((p) => p.orderNo);

  const allTrackVariants = Array.from(
    new Set(
      ordersWithTracking.flatMap((p) => [
        ...expandSicepatTrackingVariants(p.canonicalTracking),
        `${p.canonicalTracking}#${p.orderNo.slice(-6)}`,
      ])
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
  };
  const existingShipMap = new Map<string, ExistingShipInfo>();
  const existingShipByOrderMap = new Map<string, ExistingShipInfo>();

  for (let i = 0; i < allTrackVariants.length; i += 200) {
    const chunk = allTrackVariants.slice(i, i + 200);
    const { data: rows } = await supabase
      .from('shipments')
      .select('id, tracking_no, order_no, courier, delivery_status, shipped_at, scanned_by, courier_last_status, item_summary, store_name')
      .in('tracking_no', chunk);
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
      };
      existingShipMap.set(info.tracking_no.toUpperCase(), info);
      if (info.order_no) existingShipByOrderMap.set(info.order_no, info);
    }
  }

  for (let i = 0; i < allOrderNosForShip.length; i += 200) {
    const chunk = allOrderNosForShip.slice(i, i + 200);
    const { data: rows } = await supabase
      .from('shipments')
      .select('id, tracking_no, order_no, courier, delivery_status, shipped_at, scanned_by, courier_last_status, item_summary, store_name')
      .in('order_no', chunk);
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
      };
      existingShipMap.set(info.tracking_no.toUpperCase(), info);
      if (info.order_no) existingShipByOrderMap.set(info.order_no, info);
    }
  }

  const nowSyncIso = new Date().toISOString();
  const isCourierActiveOrDoneTt = (st: string) =>
    st === 'IN_TRANSIT' || st === 'DELIVERED' || st === 'COMPLETED';
  const newShipRows: Array<Record<string, unknown>> = [];
  const patchTasks: Array<{ id: string; patch: Record<string, unknown> }> = [];
  const claimedTrackings = new Set<string>();

  for (const p of ordersWithTracking) {
    const combinedTrackingKey = `${p.canonicalTracking}#${p.orderNo.slice(-6)}`;
    // 1) Cek apakah order_no ini sudah punya baris shipment sendiri
    let existingShip = existingShipByOrderMap.get(p.orderNo);

    // 2) Jika belum, cari berdasarkan nomor resi fisik (hanya pakai jika belum dimiliki order lain!)
    let isCombinedSibling = false;
    if (!existingShip) {
      const variants = expandSicepatTrackingVariants(p.canonicalTracking);
      for (const v of variants) {
        const hit = existingShipMap.get(v.toUpperCase());
        if (hit) {
          if (!hit.order_no || hit.order_no === p.orderNo) {
            existingShip = hit;
          } else {
            // Nomor resi ini sudah dipakai order lain (TikTok Combine Package / Gabung Paket)!
            isCombinedSibling = true;
          }
          break;
        }
      }
      if (!existingShip && isCombinedSibling) {
        existingShip = existingShipMap.get(combinedTrackingKey.toUpperCase());
      }
    }

    if (!existingShip) {
      const primaryKeyUpper = p.canonicalTracking.toUpperCase();
      const useCombinedKey = isCombinedSibling || claimedTrackings.has(primaryKeyUpper);
      const finalTrackingNo = useCombinedKey ? combinedTrackingKey : p.canonicalTracking;
      claimedTrackings.add(finalTrackingNo.toUpperCase());
      if (!useCombinedKey) claimedTrackings.add(primaryKeyUpper);

      newShipRows.push({
        tracking_no: finalTrackingNo,
        order_no: p.orderNo,
        channel: 'tiktok',
        courier: p.courier,
        delivery_status: p.targetDeliveryStatus,
        shipped_at: p.shippedAtIso,
        scanned_by: 'api_tiktok',
        store_name: store.store_name,
        courier_last_status: isCourierActiveOrDoneTt(p.ttStatus)
          ? p.ttStatus
          : p.isCancelled
            ? p.cancelledCourierStatus || 'CANCELLED'
            : null,
        courier_last_checked_at:
          isCourierActiveOrDoneTt(p.ttStatus) || p.isCancelled ? nowSyncIso : null,
        item_summary: p.itemSummary || null,
        order_note: useCombinedKey
          ? `${p.orderNote} [GABUNG RESI ${p.canonicalTracking}]`
          : p.orderNote,
      });
    } else {
      const shipPatch: Record<string, unknown> = {};
      if (!existingShip.order_no) {
        shipPatch.order_no = p.orderNo;
        shipmentsLinked += 1;
      }
      const isPlaceholderTrk =
        existingShip.tracking_no.startsWith('ORD-') || existingShip.tracking_no.startsWith('TT-');
      // Jika pesanan masih pending_scan & driver Instant berganti (mis. Gojek GK-... -> Grab IN-...), update resi ke nomor terbaru!
      const isReissuedPendingTrk =
        existingShip.delivery_status === 'pending_scan' &&
        existingShip.tracking_no.toUpperCase() !== p.canonicalTracking.toUpperCase() &&
        !existingShip.tracking_no.includes('#');
      if (p.canonicalTracking && (isPlaceholderTrk || isReissuedPendingTrk)) {
        const primaryKeyUpper = p.canonicalTracking.toUpperCase();
        const conflictRow = existingShipMap.get(primaryKeyUpper);
        const canUsePrimary =
          (!conflictRow || conflictRow.id === existingShip.id) &&
          !claimedTrackings.has(primaryKeyUpper);
        const targetTrack = canUsePrimary ? p.canonicalTracking : combinedTrackingKey;
        const targetConflict = existingShipMap.get(targetTrack.toUpperCase());
        if (!targetConflict || targetConflict.id === existingShip.id) {
          shipPatch.tracking_no = targetTrack;
          claimedTrackings.add(targetTrack.toUpperCase());
          shipPatch.courier = p.courier;
        }
      } else if (
        p.courier &&
        p.courier !== 'Lainnya' &&
        (!existingShip.courier ||
          existingShip.courier === 'Lainnya' ||
          existingShip.courier === 'TikTok Logistics' ||
          existingShip.courier === 'Belum Ada Resi' ||
          (p.courier === 'Instant' && existingShip.courier !== 'Instant'))
      ) {
        shipPatch.courier = p.courier;
      }
      if (p.itemSummary && existingShip.item_summary !== p.itemSummary) {
        shipPatch.item_summary = p.itemSummary;
      }
      if (store.store_name && existingShip.store_name !== store.store_name) {
        shipPatch.store_name = store.store_name;
      }
      // Promosikan status pengiriman dari marketplace tanpa pernah menimpa `delivered` atau `returned`
      if (p.targetDeliveryStatus === 'cancelled') {
        if (
          existingShip.delivery_status === 'pending_scan' ||
          existingShip.delivery_status === 'shipped'
        ) {
          shipPatch.delivery_status = 'cancelled';
        }
        const targetCancelStatus = p.cancelledCourierStatus || 'CANCELLED';
        const curLast = String(existingShip.courier_last_status || '').trim();
        const curHasDetail = /^CANCELLED\s*\(.+\)$/i.test(curLast);
        const targetHasDetail = /^CANCELLED\s*\(.+\)$/i.test(targetCancelStatus);
        // Jangan pernah menimpa status gagal kirim spesifik (mis. "CANCELLED (Pengiriman paket gagal)") dengan "CANCELLED" polos!
        if (
          (targetHasDetail && curLast !== targetCancelStatus) ||
          (!curHasDetail && curLast !== targetCancelStatus)
        ) {
          shipPatch.courier_last_status = targetCancelStatus;
          shipPatch.courier_last_checked_at = nowSyncIso;
        }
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
      // Selalu sinkronkan `courier_last_status` saat TikTok sudah IN_TRANSIT / DELIVERED / COMPLETED agar tidak nyangkut di "BELUM SCAN KURIR"!
      if (
        isCourierActiveOrDoneTt(p.ttStatus) &&
        existingShip.courier_last_status !== p.ttStatus
      ) {
        shipPatch.courier_last_status = p.ttStatus;
        shipPatch.courier_last_checked_at = nowSyncIso;
      }
      // Untuk resi yang berasal dari sync API (bukan scan scanner kantor), selaraskan `shipped_at` ke waktu pickup/kirim aktual TikTok
      if (
        (!existingShip.scanned_by || existingShip.scanned_by === 'api_tiktok') &&
        p.hasRealShipTimestamp
      ) {
        const curMs = existingShip.shipped_at ? new Date(existingShip.shipped_at).getTime() : 0;
        const targetMs = new Date(p.shippedAtIso).getTime();
        if (Number.isFinite(targetMs) && (!curMs || Math.abs(curMs - targetMs) > 3600 * 1000)) {
          shipPatch.shipped_at = p.shippedAtIso;
        }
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

  // 7. Simpan placeholder `TT-<orderNo>` untuk pesanan TikTok tanpa nomor resi (termasuk AWAITING_SHIPMENT / pending_scan!)
  // agar kurir (J&T, GTL, Pos Indonesia, dll.) langsung bisa difilter SEBELUM atur pengiriman / print,
  // sekaligus mencegah order delivered/shipped tanpa resi terjebak di "Perlu Dikirim".
  const noTrackingOrders = preparedList.filter(
    (p) =>
      !p.canonicalTracking &&
      (p.targetDeliveryStatus === 'pending_scan' ||
        p.targetDeliveryStatus === 'delivered' ||
        p.targetDeliveryStatus === 'shipped' ||
        (p.isCancelled && existingShipByOrderMap.has(p.orderNo)))
  );
  if (noTrackingOrders.length > 0) {
    const ntInserts: Array<Record<string, unknown>> = [];
    const ntUpdates: Array<{ id: string; patch: Record<string, unknown> }> = [];
    for (const p of noTrackingOrders) {
      const ex = existingShipByOrderMap.get(p.orderNo);
      const normalizedCourier = normalizeCourierName(p.courier);
      if (ex) {
        const patch: Record<string, unknown> = {};
        if (
          normalizedCourier !== 'Lainnya' &&
          (!ex.courier ||
            ex.courier === 'Lainnya' ||
            ex.courier === 'TikTok Logistics' ||
            ex.courier === 'Belum Ada Resi')
        ) {
          patch.courier = normalizedCourier;
        }
        if (p.itemSummary && ex.item_summary !== p.itemSummary) {
          patch.item_summary = p.itemSummary;
        }
        if (
          (ex.delivery_status === 'pending_scan' &&
            (p.targetDeliveryStatus === 'shipped' ||
              p.targetDeliveryStatus === 'delivered' ||
              p.targetDeliveryStatus === 'cancelled')) ||
          (ex.delivery_status === 'shipped' &&
            (p.targetDeliveryStatus === 'delivered' || p.targetDeliveryStatus === 'cancelled'))
        ) {
          patch.delivery_status = p.targetDeliveryStatus;
        }
        if (p.isCancelled && p.cancelledCourierStatus) {
          const curLast = String(ex.courier_last_status || '').trim();
          const curHasDetail = /^CANCELLED\s*\(.+\)$/i.test(curLast);
          const targetHasDetail = /^CANCELLED\s*\(.+\)$/i.test(p.cancelledCourierStatus);
          if (
            (targetHasDetail && curLast !== p.cancelledCourierStatus) ||
            (!curHasDetail && curLast !== p.cancelledCourierStatus)
          ) {
            patch.courier_last_status = p.cancelledCourierStatus;
            patch.courier_last_checked_at = nowSyncIso;
          }
        }
        if (Object.keys(patch).length > 0) {
          ntUpdates.push({ id: ex.id, patch });
        }
      } else if (!p.isCancelled) {
        ntInserts.push({
          tracking_no: `TT-${p.orderNo}`,
          order_no: p.orderNo,
          channel: 'tiktok',
          courier: normalizedCourier,
          delivery_status: p.targetDeliveryStatus,
          shipped_at: p.shippedAtIso,
          scanned_by: 'api_tiktok',
          store_name: store.store_name,
          item_summary: p.itemSummary || null,
          order_note: p.orderNote,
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

  // Auto-sinkron status print untuk pesanan AWAITING_COLLECTION yang diatur pengiriman langsung dari TikTok Seller Center
  if (!options?.skipAutoMarkSellerCenterPrint && readyPickupFromScOrderNos.length > 0) {
    await autoMarkReadyPickupFromSellerCenter(supabase, {
      readyOrderNos: readyPickupFromScOrderNos,
      sourceLabel: 'Seller Center (Auto-Sync)',
    });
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
  maxPages = 10,
  options?: {
    createTimeGe?: number;
    createTimeLt?: number;
    skipReconcile?: boolean;
  }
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

  const createTimeGe =
    options?.createTimeGe && options.createTimeGe > 0
      ? Math.floor(options.createTimeGe)
      : Math.floor((Date.now() - Math.max(1, lookbackDays) * 24 * 3600 * 1000) / 1000);
  const createTimeLt =
    options?.createTimeLt && options.createTimeLt > 0
      ? Math.floor(options.createTimeLt)
      : undefined;
  const allOrders: Array<Record<string, unknown>> = [];
  let pageToken: string | undefined;
  const pageCap = Math.min(40, Math.max(1, maxPages));

  for (let page = 0; page < pageCap; page++) {
    const res = await fetchTikTokOrdersPage({
      store: ready.store,
      createTimeGe,
      createTimeLt,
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

  const upsertSummary = await upsertTikTokOrdersIntoOpsHub(supabase, ready.store, allOrders);
  if (upsertSummary.ok && !options?.skipReconcile) {
    // Otomatis rekonsiliasi status "Perlu Dikirim" agar 100% cocok dengan Seller Center TikTok (AWAITING_SHIPMENT + AWAITING_COLLECTION)
    const upsertedIds = new Set(
      allOrders.map((o) => String(o.id || o.order_id || '').trim()).filter(Boolean)
    );
    await reconcileActiveTikTokStatuses(supabase, ready.store, {
      alreadyUpsertedOrderIds: upsertedIds,
    });
  }
  return upsertSummary;
}

export interface TikTokReconcileStatusSummary {
  ok: boolean;
  live_awaiting_shipment: number;
  live_awaiting_collection: number;
  live_perlu_dikirim_total: number;
  stale_checked: number;
  promoted_to_delivered: number;
  promoted_to_shipped: number;
  promoted_to_cancelled: number;
  error?: string;
}

/**
 * Rekonsiliasi status aktif TikTok Shop agar tab "Perlu Dikirim" di SAPAPA OPS HUB 100% cocok 1:1
 * dengan TikTok Seller Center (`AWAITING_SHIPMENT + AWAITING_COLLECTION`):
 * 1. Tarik semua pesanan `AWAITING_SHIPMENT` & `AWAITING_COLLECTION` langsung dari TikTok API.
 * 2. Cek seluruh pesanan TikTok di DB yang masih `pending_scan` atau belum punya baris shipment,
 *    tanyakan status live terkininya ke TikTok API, lalu promosikan ke `delivered` / `shipped` / `cancelled`.
 */
export async function reconcileActiveTikTokStatuses(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  options?: { alreadyUpsertedOrderIds?: Set<string> }
): Promise<TikTokReconcileStatusSummary> {
  const ready = await ensureFreshTikTokStore(supabase, store);
  if (!ready.ok) {
    return {
      ok: false,
      live_awaiting_shipment: 0,
      live_awaiting_collection: 0,
      live_perlu_dikirim_total: 0,
      stale_checked: 0,
      promoted_to_delivered: 0,
      promoted_to_shipped: 0,
      promoted_to_cancelled: 0,
      error: ready.error,
    };
  }

  const fetchAllByStatus = async (
    status: 'AWAITING_SHIPMENT' | 'AWAITING_COLLECTION'
  ): Promise<Array<Record<string, unknown>>> => {
    const out: Array<Record<string, unknown>> = [];
    let pageToken: string | undefined;
    for (let page = 0; page < 10; page++) {
      const res = await fetchTikTokOrdersPage({
        store: ready.store,
        orderStatus: status,
        pageSize: 100,
        pageToken,
      });
      if (!res.ok) break;
      out.push(...res.orders);
      if (!res.nextPageToken || res.orders.length === 0) break;
      pageToken = res.nextPageToken;
    }
    return out;
  };

  const [awaitingShipment, awaitingCollection] = await Promise.all([
    fetchAllByStatus('AWAITING_SHIPMENT'),
    fetchAllByStatus('AWAITING_COLLECTION'),
  ]);

  const livePerluOrders = [...awaitingShipment, ...awaitingCollection];
  const livePerluIdSet = new Set(
    livePerluOrders.map((o) => String(o.id || o.order_id || '').trim()).filter(Boolean)
  );

  // Pastikan semua order Perlu Dikirim live sudah ada di DB (skip yang baru saja di-upsert)
  const livePerluToUpsert = options?.alreadyUpsertedOrderIds
    ? livePerluOrders.filter((o) => {
        const id = String(o.id || o.order_id || '').trim();
        return Boolean(id) && !options.alreadyUpsertedOrderIds!.has(id);
      })
    : livePerluOrders;
  if (livePerluToUpsert.length > 0) {
    await upsertTikTokOrdersIntoOpsHub(supabase, ready.store, livePerluToUpsert);
  }

  // Temukan semua order TikTok di DB yang masih tampak sebagai "Perlu Dikirim" namun TIDAK ada di livePerluIdSet
  const [{ data: ttOrders }, { data: ttShips }] = await Promise.all([
    fetchAllRows<{ id: string; order_no: string; status: string }>((from, to) =>
      supabase
        .from('orders')
        .select('id, order_no, status')
        .eq('channel', 'tiktok')
        .neq('status', 'cancelled')
        .range(from, to)
    ),
    fetchAllRows<{ id: string; order_no: string | null; delivery_status: string }>((from, to) =>
      supabase
        .from('shipments')
        .select('id, order_no, delivery_status')
        .eq('channel', 'tiktok')
        .not('order_no', 'is', null)
        .range(from, to)
    ),
  ]);

  const shipByOrd = new Map<string, { id: string; delivery_status: string }>();
  for (const s of ttShips) {
    if (s.order_no) {
      shipByOrd.set(String(s.order_no).trim(), {
        id: String(s.id),
        delivery_status: String(s.delivery_status),
      });
    }
  }

  const staleOrderIds: string[] = [];
  for (const o of ttOrders) {
    const ono = String(o.order_no || '').trim();
    if (!ono || livePerluIdSet.has(ono)) continue;
    const ship = shipByOrd.get(ono);
    if (!ship || ship.delivery_status === 'pending_scan') {
      staleOrderIds.push(ono);
    }
  }

  let promotedDelivered = 0;
  let promotedShipped = 0;
  let promotedCancelled = 0;

  // Query detail live TikTok (chunk 50, paralel 4 wave) & update semua order yang sudah berpindah status!
  const refreshedRawOrders: Array<Record<string, unknown>> = [];
  const unpaidToCancelNos: string[] = [];
  const staleChunks: string[][] = [];
  for (let i = 0; i < staleOrderIds.length; i += 50) {
    staleChunks.push(staleOrderIds.slice(i, i + 50));
  }
  for (let i = 0; i < staleChunks.length; i += 4) {
    const wave = await Promise.all(
      staleChunks.slice(i, i + 4).map((chunk) =>
        fetchTikTokOrderDetail({ store: ready.store, orderIds: chunk })
      )
    );
    for (const det of wave) {
      if (!det.ok) continue;
      for (const o of det.orders) {
        const st = String(o.status || '').toUpperCase();
        if (st === 'COMPLETED' || st === 'DELIVERED') {
          promotedDelivered += 1;
          refreshedRawOrders.push(o);
        } else if (st === 'IN_TRANSIT') {
          promotedShipped += 1;
          refreshedRawOrders.push(o);
        } else if (st === 'CANCELLED') {
          promotedCancelled += 1;
          refreshedRawOrders.push(o);
        } else if (st === 'UNPAID') {
          promotedCancelled += 1;
          const oid = String(o.id || o.order_id || '').trim();
          if (oid) unpaidToCancelNos.push(oid);
        }
      }
    }
  }

  if (refreshedRawOrders.length > 0) {
    await upsertTikTokOrdersIntoOpsHub(supabase, ready.store, refreshedRawOrders);
  }
  if (unpaidToCancelNos.length > 0) {
    await supabase
      .from('orders')
      .update({ status: 'cancelled', admin_fee: 0, net_amount: 0 })
      .in('order_no', unpaidToCancelNos);
  }

  return {
    ok: true,
    live_awaiting_shipment: awaitingShipment.length,
    live_awaiting_collection: awaitingCollection.length,
    live_perlu_dikirim_total: livePerluIdSet.size,
    stale_checked: staleOrderIds.length,
    promoted_to_delivered: promotedDelivered,
    promoted_to_shipped: promotedShipped,
    promoted_to_cancelled: promotedCancelled,
  };
}

export interface TikTokStockPullSummary {
  ok: boolean;
  products_fetched: number;
  skus_fetched: number;
  variants_matched: number;
  variants_updated: number;
  prices_updated: number;
  products_created: number;
  variants_created: number;
  mappings_linked: number;
  unmatched_skus: number;
  total_stock_synced: number;
  live_item_ids?: string[];
  live_stock_by_variant?: Record<string, number>;
  error?: string;
}

function extractTikTokSkuColorSizeParts(salesAttrs: unknown): {
  color: string;
  size: string;
  combined: string;
} {
  if (!Array.isArray(salesAttrs) || salesAttrs.length === 0) {
    return { color: '', size: '', combined: '' };
  }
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
  return {
    color: colorVal,
    size: sizeVal,
    combined: [colorVal, sizeVal].filter(Boolean).join(', '),
  };
}

function deriveCategoryFromTitle(title: string): string {
  const t = title.toLowerCase();
  if (/selimut|bedong|sleepsack|bayi/.test(t)) return 'Selimut Bayi';
  if (/one\s*set|setelan/.test(t)) return 'One Set';
  if (/celana|kulot|baggy|jogger|jeans|cargo/.test(t)) return 'Celana';
  if (/kaos|t-shirt|tshirt|crop\s*top|tee/.test(t)) return 'Kaos';
  if (/jaket|jacket|coat|vest|rompi|cardigan|blazer/.test(t)) return 'Outerwear';
  if (/hoodie|sweater|crewneck|halfzip|zipper|sherpa/.test(t)) return 'Sweater & Hoodie';
  return 'Fashion';
}

function deriveCleanProductName(title: string, sampleSellerSku: string): string {
  const cleanTitle = title.replace(/\s+/g, ' ').trim();
  const sSku = sampleSellerSku.replace(/\s+/g, ' ').trim();
  // Jika seller_sku deskriptif (3-45 char dan bukan kode tunggal seperti "M" atau "075" tanpa konteks), gunakan atau gabung rapi
  if (sSku.length >= 4 && sSku.length <= 42 && !/^[a-z0-9]{1,3}$/i.test(sSku)) {
    // Jika seller_sku ada suffix warna/ukuran seperti "Rabbitzip-Putih-XL", ambil prefix produknya
    const parts = sSku.split(/\s*-\s*/);
    const base = parts.length >= 3 ? parts[0].trim() : sSku;
    if (base.length >= 4) return base;
  }
  // Ambil maksimal 60 karakter rapi dari judul TikTok
  return cleanTitle.length > 60 ? `${cleanTitle.slice(0, 57).trim()}...` : cleanTitle || sSku || 'Produk TikTok';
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
      products_created: 0,
      variants_created: 0,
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
        products_created: 0,
        variants_created: 0,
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
      products_created: 0,
      variants_created: 0,
      mappings_linked: 0,
      unmatched_skus: 0,
      total_stock_synced: 0,
    };
  }

  // 2. Muat Master Katalog & SELURUH SKU Mapping TikTok (paginasi penuh >1.000 baris!)
  const [{ data: productRows }, { data: variantRows }, { data: mapRows }] = await Promise.all([
    fetchAllRows<{ id: string; name: string }>((from, to) =>
      supabase.from('products').select('id, name').range(from, to)
    ),
    fetchAllRows<MasterVariantForResolver & { stock_qty?: number }>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, sku, color, size, stock_qty, hpp, harga_jual_tiktok, harga_fix, products(name)')
        .range(from, to)
    ),
    fetchAllRows<SkuMappingRecord>((from, to) =>
      supabase.from('sku_mappings').select('*').eq('channel', 'tiktok').range(from, to)
    ),
  ]);

  const productByNameLower = new Map<string, string>();
  for (const pr of productRows) {
    productByNameLower.set(String(pr.name || '').trim().toLowerCase(), String(pr.id));
  }

  const currentStockById = new Map<string, number>();
  const currentPriceById = new Map<string, number>();
  const variantSkuById = new Map<string, string>();
  const existingVariantSkuUpper = new Set<string>();
  for (const v of variantRows) {
    currentStockById.set(v.id, Number(v.stock_qty || 0));
    currentPriceById.set(v.id, Number(v.harga_jual_tiktok || 0));
    variantSkuById.set(v.id, String(v.sku || '').toUpperCase());
    existingVariantSkuUpper.add(String(v.sku || '').trim().toUpperCase());
  }

  const mapByMasterSku = new Map<string, SkuMappingRecord>();
  const mapByModelId = new Map<string, SkuMappingRecord>();
  for (const m of mapRows) {
    if (!m.store_id || m.store_id === ready.store.id) {
      mapByMasterSku.set(m.marketplace_sku.trim().toUpperCase(), m);
      if (m.marketplace_model_id) {
        mapByModelId.set(String(m.marketplace_model_id).trim(), m);
      }
    }
  }

  const skuIndex = buildOmnichannelSkuIndex(
    variantRows,
    mapRows,
    ready.store.id
  );

  const detailedProducts: Array<Record<string, unknown>> = [];
  const CONCURRENCY = 20;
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

  // 3. Petakan setiap SKU TikTok -> varian Master Katalog (prioritas 1: marketplace_model_id eksak; prioritas 2: resolver; prioritas 3: auto-import 100% produk/varian baru!)
  let skusFetched = 0;
  let unmatchedSkus = 0;
  let productsCreated = 0;
  let variantsCreated = 0;
  const nowIso = new Date().toISOString();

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

  interface PendingUnmatchedSku {
    productId: string;
    title: string;
    tiktokSkuId: string;
    sellerSku: string;
    color: string;
    size: string;
    combinedAttr: string;
    qty: number;
    livePrice: number;
  }
  const unmatchedByProdId = new Map<string, PendingUnmatchedSku[]>();

  for (const prod of detailedProducts) {
    const productId = String(prod.id || '').trim();
    const title = String(prod.title || '').trim();
    const skus = Array.isArray(prod.skus) ? (prod.skus as Array<Record<string, unknown>>) : [];

    for (const sku of skus) {
      skusFetched += 1;
      const tiktokSkuId = String(sku.id || '').trim();
      const sellerSku = String(sku.seller_sku || '').trim();
      const attrParts = extractTikTokSkuColorSizeParts(sku.sales_attributes);
      const skuName = attrParts.combined;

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

      // Prioritas 1: Cocokkan langsung lewat TikTok SKU ID (marketplace_model_id) yang sudah tertaut
      let matchedVariantId = '';
      let matchedMasterSku = '';
      const exactModelMap = tiktokSkuId ? mapByModelId.get(tiktokSkuId) : undefined;
      if (exactModelMap && Array.isArray(exactModelMap.components) && exactModelMap.components.length === 1) {
        const comp = exactModelMap.components[0];
        if (comp?.variant_id && currentStockById.has(comp.variant_id)) {
          matchedVariantId = comp.variant_id;
          matchedMasterSku = variantSkuById.get(comp.variant_id) || String(comp.sku || '').toUpperCase();
        }
      }

      // Prioritas 2: Omnichannel SKU Resolver (cegah salah cocok produk Kids -> Dewasa!)
      if (!matchedVariantId) {
        const [resolved] = resolveMarketplaceLineItem({
          sellerSku: sellerSku || title,
          skuName,
          productTitle: title,
          channel: 'tiktok',
          index: skuIndex,
        });
        const isKidsInput = /\bkids\b|\banak\b/i.test(`${title} ${sellerSku}`);
        const isKidsResolved = resolved ? /\bkids\b|\banak\b/i.test(resolved.sku) : false;
        if (resolved && resolved.variant_id && !(isKidsInput && !isKidsResolved)) {
          matchedVariantId = resolved.variant_id;
          matchedMasterSku = resolved.sku.toUpperCase();
        }
      }

      if (!matchedVariantId) {
        if (!unmatchedByProdId.has(productId)) unmatchedByProdId.set(productId, []);
        unmatchedByProdId.get(productId)!.push({
          productId,
          title,
          tiktokSkuId,
          sellerSku,
          color: attrParts.color || 'All Color',
          size: attrParts.size || 'Allsize',
          combinedAttr: skuName,
          qty,
          livePrice,
        });
        continue;
      }

      const prev = resolvedStockByVariantId.get(matchedVariantId);
      if (!prev || qty > prev.qty) {
        resolvedStockByVariantId.set(matchedVariantId, {
          variantId: matchedVariantId,
          masterSku: matchedMasterSku,
          qty,
          livePrice: livePrice > 0 ? livePrice : prev?.livePrice || 0,
          tiktokProductId: productId,
          tiktokSkuId,
        });
      }
    }
  }

  // 3b. Auto-Import produk & varian aktif TikTok yang belum ada di Master Katalog agar 100% sinkron!
  for (const [prodId, items] of unmatchedByProdId.entries()) {
    if (items.length === 0) continue;
    const sample = items[0];
    const prodName = deriveCleanProductName(sample.title, sample.sellerSku);
    let dbProductId = productByNameLower.get(prodName.toLowerCase());

    if (!dbProductId) {
      const { data: createdProd, error: prodErr } = await supabase
        .from('products')
        .insert({
          name: prodName,
          category: deriveCategoryFromTitle(sample.title),
          description: `Auto-sync dari TikTok Shop (${sample.title.slice(0, 140)})`,
          is_active: items.some((x) => x.qty > 0),
        })
        .select('id')
        .single();
      if (prodErr || !createdProd?.id) {
        unmatchedSkus += items.length;
        continue;
      }
      dbProductId = String(createdProd.id);
      productByNameLower.set(prodName.toLowerCase(), dbProductId);
      productsCreated += 1;
    }

    for (const it of items) {
      const baseCode = (it.sellerSku || prodName)
        .replace(/[^\p{L}\p{N}\s-]/gu, '')
        .replace(/\s+/g, ' ')
        .trim()
        .slice(0, 32);
      const sizePart = it.size.trim().slice(0, 18) || 'Allsize';
      const colorPart = it.color.trim().slice(0, 24) || 'Standard';
      let candidateSku = `${baseCode}- ${sizePart} -${colorPart}`.replace(/\s+/g, ' ').trim();
      if (existingVariantSkuUpper.has(candidateSku.toUpperCase())) {
        candidateSku = `${candidateSku}-${it.tiktokSkuId.slice(-4)}`;
      }
      existingVariantSkuUpper.add(candidateSku.toUpperCase());

      const { data: createdVar, error: varErr } = await supabase
        .from('product_variants')
        .insert({
          product_id: dbProductId,
          sku: candidateSku,
          color: colorPart,
          size: sizePart,
          hpp: 0,
          packing_cost: 0,
          harga_jual_tiktok: it.livePrice,
          harga_fix: it.livePrice,
          stock_qty: it.qty,
          min_stock_alert: 10,
        })
        .select('id')
        .single();

      if (varErr || !createdVar?.id) {
        unmatchedSkus += 1;
        continue;
      }
      const newVarId = String(createdVar.id);
      variantsCreated += 1;
      currentStockById.set(newVarId, it.qty);
      currentPriceById.set(newVarId, it.livePrice);

      const mpSkuKey = `${it.sellerSku || prodName}${it.combinedAttr ? ` (${it.combinedAttr})` : ''}`.slice(0, 120);
      await supabase.from('sku_mappings').insert({
        store_id: ready.store.id,
        channel: 'tiktok',
        marketplace_sku: mpSkuKey,
        marketplace_item_id: prodId,
        marketplace_model_id: it.tiktokSkuId,
        marketplace_product_name: it.title.slice(0, 180),
        mapping_type: 'single',
        components: [{ variant_id: newVarId, sku: candidateSku, qty: 1 }],
        sync_enabled: true,
        last_pushed_stock: it.qty,
        last_pushed_at: nowIso,
        notes: 'Auto-import dari katalog aktif TikTok Shop API',
      });

      resolvedStockByVariantId.set(newVarId, {
        variantId: newVarId,
        masterSku: candidateSku.toUpperCase(),
        qty: it.qty,
        livePrice: it.livePrice,
        tiktokProductId: prodId,
        tiktokSkuId: it.tiktokSkuId,
      });
    }
  }

  // 4. Sinkronkan perubahan stok lewat `inventory_movements` (agar trigger Postgres & ledger stok tetap 100% cocok!)
  //    dan perbarui `harga_jual_tiktok` + tautkan `marketplace_item_id` / `marketplace_model_id`
  const priceUpdates: Array<{ variantId: string; price: number }> = [];
  const stockAdjustMovements: Array<{
    variant_id: string;
    movement_type: 'adjustment';
    qty_change: number;
    reference_type: string;
    reference_id: string;
    notes: string;
    created_by: string;
  }> = [];
  const mappingUpdates: Array<{
    id: string;
    marketplace_item_id: string;
    marketplace_model_id: string;
    last_pushed_stock: number;
    idsChanged: boolean;
  }> = [];
  let totalStockSynced = 0;
  let totalExistingLinked = 0;

  for (const entry of resolvedStockByVariantId.values()) {
    totalStockSynced += entry.qty;
    const prevQty = Number(currentStockById.get(entry.variantId) ?? 0);
    const prevPrice = currentPriceById.get(entry.variantId) || 0;
    const diff = entry.qty - prevQty;
    if (diff !== 0) {
      stockAdjustMovements.push({
        variant_id: entry.variantId,
        movement_type: 'adjustment',
        qty_change: diff,
        reference_type: 'tiktok_pull_stock',
        reference_id: entry.masterSku,
        notes: `Tarik stok live TikTok Shop (${ready.store.store_name}): ${prevQty} -> ${entry.qty}`,
        created_by: 'api_tiktok',
      });
    }
    if (entry.livePrice > 0 && prevPrice !== entry.livePrice) {
      priceUpdates.push({ variantId: entry.variantId, price: entry.livePrice });
    }
    const fallbackMasterMap = mapByMasterSku.get(entry.masterSku);
    const safeMasterMap =
      fallbackMasterMap &&
      (!fallbackMasterMap.marketplace_model_id ||
        String(fallbackMasterMap.marketplace_model_id) === entry.tiktokSkuId)
        ? fallbackMasterMap
        : undefined;
    const existingMap = mapByModelId.get(entry.tiktokSkuId) || safeMasterMap;
    if (existingMap && entry.tiktokProductId && entry.tiktokSkuId) {
      totalExistingLinked += 1;
      const idsChanged =
        String(existingMap.marketplace_item_id || '') !== entry.tiktokProductId ||
        String(existingMap.marketplace_model_id || '') !== entry.tiktokSkuId;
      const stockChanged = Number(existingMap.last_pushed_stock ?? -1) !== entry.qty;
      if (idsChanged || stockChanged) {
        mappingUpdates.push({
          id: existingMap.id,
          marketplace_item_id: entry.tiktokProductId,
          marketplace_model_id: entry.tiktokSkuId,
          last_pushed_stock: entry.qty,
          idsChanged,
        });
      }
    }
  }

  for (let i = 0; i < stockAdjustMovements.length; i += 100) {
    await supabase.from('inventory_movements').insert(stockAdjustMovements.slice(i, i + 100));
  }

  for (let i = 0; i < priceUpdates.length; i += 25) {
    const batch = priceUpdates.slice(i, i + 25);
    await Promise.all(
      batch.map((u) =>
        supabase
          .from('product_variants')
          .update({ harga_jual_tiktok: u.price })
          .eq('id', u.variantId)
      )
    );
  }

  for (let i = 0; i < mappingUpdates.length; i += 25) {
    const batch = mappingUpdates.slice(i, i + 25);
    await Promise.all(
      batch.map((m) =>
        supabase
          .from('sku_mappings')
          .update(
            m.idsChanged
              ? {
                  marketplace_item_id: m.marketplace_item_id,
                  marketplace_model_id: m.marketplace_model_id,
                  last_pushed_stock: m.last_pushed_stock,
                  last_pushed_at: nowIso,
                  updated_at: nowIso,
                }
              : {
                  last_pushed_stock: m.last_pushed_stock,
                  last_pushed_at: nowIso,
                }
          )
          .eq('id', m.id)
      )
    );
  }

  const liveStockByVariant: Record<string, number> = {};
  for (const entry of resolvedStockByVariantId.values()) {
    liveStockByVariant[entry.variantId] = entry.qty;
  }

  return {
    ok: true,
    products_fetched: detailedProducts.length,
    skus_fetched: skusFetched,
    variants_matched: resolvedStockByVariantId.size,
    variants_updated: stockAdjustMovements.length,
    prices_updated: priceUpdates.length,
    products_created: productsCreated,
    variants_created: variantsCreated,
    mappings_linked: totalExistingLinked + variantsCreated,
    unmatched_skus: unmatchedSkus,
    total_stock_synced: totalStockSynced,
    live_item_ids: productIds,
    live_stock_by_variant: liveStockByVariant,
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
  statementLimit = 10,
  statementOffset = 0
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

  const fetchCount = Math.min(50, Math.max(1, statementOffset + statementLimit));
  const stRes = await fetchTikTokStatements({
    store: ready.store,
    pageSize: fetchCount,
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
  // Kumpulkan SEMUA transaksi per `order_id` (karena 1 order bisa punya >1 baris: order utama + ongkir -Rp 990 susulan, atau order + clawback retur!)
  const txsByOrderNo = new Map<string, Array<Record<string, unknown>>>();

  const targetStatements = stRes.statements.slice(
    Math.max(0, statementOffset),
    Math.max(0, statementOffset) + Math.max(1, statementLimit)
  );

  for (const stmt of targetStatements) {
    const stmtId = String(stmt.id || '').trim();
    if (!stmtId) continue;
    const stmtDate = toWibDate(stmt.statement_time || stmt.payment_time);
    let stmtGmvAds = 0;
    let stmtLogReimb = 0;
    let stmtPlatReimb = 0;

    let pageToken: string | undefined;
    for (let page = 0; page < 20; page++) {
      const txRes = await fetchTikTokStatementTransactions({
        store: ready.store,
        statementId: stmtId,
        pageSize: 100,
        pageToken,
      });
      if (!txRes.ok) break;
      for (const tx of txRes.transactions) {
        transactionsScanned += 1;
        const txType = String(tx.type || 'ORDER').toUpperCase();
        if (txType === 'LOGISTICS_REIMBURSEMENT') {
          const amt = Math.round(Number(tx.settlement_amount || 0));
          if (amt > 0) stmtLogReimb += amt;
          continue;
        }
        if (txType === 'PLATFORM_REIMBURSEMENT') {
          const amt = Math.round(Number(tx.settlement_amount || 0));
          if (amt > 0) stmtPlatReimb += amt;
          continue;
        }
        if (txType !== 'ORDER') continue;
        const oid = String(tx.order_id || '').trim();
        const singleParsed = parseTikTokFinanceTransaction(tx);
        if (singleParsed) {
          stmtGmvAds += singleParsed.gmv_max_ads_fee;
        }
        if (oid) {
          const list = txsByOrderNo.get(oid) ?? [];
          list.push(tx);
          txsByOrderNo.set(oid, list);
        }
      }
      if (!txRes.nextPageToken || txRes.transactions.length === 0) break;
      pageToken = txRes.nextPageToken;
    }

    // Otomatis catat Kompensasi Kurir & Platform TikTok (`LOGISTICS_REIMBURSEMENT` + `PLATFORM_REIMBURSEMENT`) secara idempoten ke `cashflow`
    const stmtTotalReimb = stmtLogReimb + stmtPlatReimb;
    if (stmtTotalReimb > 0) {
      const refId = `tiktok_reimb_${stmtId}`;
      const desc = `Kompensasi Kurir & Platform TikTok (Stmt ${stmtDate}${stmtLogReimb > 0 ? ` · Logistik Rp ${stmtLogReimb.toLocaleString('id-ID')}` : ''}${stmtPlatReimb > 0 ? ` · Platform Rp ${stmtPlatReimb.toLocaleString('id-ID')}` : ''})`;
      const { data: exReimb } = await supabase
        .from('cashflow')
        .select('id, amount')
        .eq('reference_id', refId)
        .maybeSingle();
      if (exReimb) {
        if (Number(exReimb.amount || 0) !== stmtTotalReimb) {
          await supabase
            .from('cashflow')
            .update({ amount: stmtTotalReimb, description: desc })
            .eq('id', exReimb.id);
        }
      } else {
        await supabase.from('cashflow').insert({
          flow_date: stmtDate,
          flow_type: 'in',
          category: 'kompensasi_marketplace',
          channel: 'tiktok',
          amount: stmtTotalReimb,
          description: desc,
          reference_id: refId,
        });
      }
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

  const breakdownByOrderNo = new Map<string, OrderFeeBreakdown>();
  for (const [oid, txList] of txsByOrderNo.entries()) {
    const agg = aggregateTikTokOrderTransactions(txList);
    if (!agg) continue;
    totalActualRevenue += agg.seller_revenue;
    totalActualFees += agg.total_fees;
    breakdownByOrderNo.set(oid, agg);
  }

  // Perbarui seluruh order yang ada di database `orders` dengan angka settlement 100% aktual (termasuk pesanan minus, ongkir retur, & sample kreator!)
  const matchedOrderNos = Array.from(breakdownByOrderNo.keys());
  let ordersUpdated = 0;
  for (let i = 0; i < matchedOrderNos.length; i += 200) {
    const slice = matchedOrderNos.slice(i, i + 200);
    const { data: existingOrders } = await supabase
      .from('orders')
      .select('id, order_no, status, notes')
      .in('order_no', slice);

    const patches = (existingOrders ?? []).map((ord) => {
      const b = breakdownByOrderNo.get(String(ord.order_no))!;
      const prev = decodeOrderNotesWithFees(ord.notes, 'tiktok');
      const isSample =
        Boolean(prev.breakdown?.is_sample_order) ||
        prev.cleanNote.includes('[SAMPLE GRATIS KREATOR]');
      const merged: OrderFeeBreakdown = {
        ...b,
        is_sample_order: isSample,
        platform_discount: b.seller_revenue > 0 ? prev.breakdown?.platform_discount || b.platform_discount : 0,
        buyer_paid: b.seller_revenue > 0 ? prev.breakdown?.buyer_paid || b.buyer_paid : 0,
      };
      return {
        id: String(ord.id),
        gross_amount: merged.seller_revenue,
        admin_fee: merged.total_fees,
        net_amount: merged.net_settlement,
        settled_amount: merged.net_settlement,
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
              settled_amount: p.settled_amount,
              settlement_status: 'settled',
              notes: p.notes,
            })
            .eq('id', p.id)
        )
      );
      ordersUpdated += batch.length;
    }

    // Tandai juga baris shipments terkait sebagai `settled` (+ naikkan shipped -> delivered)
    await Promise.all([
      supabase
        .from('shipments')
        .update({ settlement_status: 'settled' })
        .eq('channel', 'tiktok')
        .neq('settlement_status', 'settled')
        .in('order_no', slice),
      supabase
        .from('shipments')
        .update({ delivery_status: 'delivered' })
        .eq('channel', 'tiktok')
        .eq('delivery_status', 'shipped')
        .in('order_no', slice),
    ]);
  }

  // Otomatis sinkronkan juga Tambahan Biaya Ads Harian (luar settlement) sesuai pengaturan `/biaya`
  await syncDailyExtraAdsSpend(supabase, { storeName: ready.store.store_name });

  const avgFeePct =
    totalActualRevenue > 0
      ? Number(((totalActualFees / totalActualRevenue) * 100).toFixed(2))
      : 0;

  return {
    ok: true,
    statements_checked: targetStatements.length,
    transactions_scanned: transactionsScanned,
    orders_settled_updated: ordersUpdated,
    gmv_max_ads_synced_rp: totalGmvMaxAds,
    ad_spend_rows_upserted: adSpendUpserted,
    total_actual_fees_rp: totalActualFees,
    total_actual_revenue_rp: totalActualRevenue,
    avg_fee_pct: avgFeePct,
  };
}

export interface TikTokReturnSyncSummary {
  ok: boolean;
  returns_fetched: number;
  returns_inserted: number;
  returns_updated: number;
  rts_cancelled_inserted: number;
  pending_physical_validation: number;
  error?: string;
}

/**
 * Sinkronisasi otomatis seluruh paket Retur/Refund TikTok (`POST /return_refund/202309/returns/search`)
 * DAN paket Dibatalkan / Gagal Kirim COD yang sudah memiliki resi (`shipments.delivery_status = 'cancelled'`)
 * ke tabel `returns` agar langsung terlihat di Seller Center & Stasiun Validasi Fisik Kantor (`office_scanned = false`).
 * Tidak pernah menimpa `office_scanned = true`, `arrival_status = 'sudah_datang'`, atau `status = 'valid_restock'`.
 */
export async function syncTikTokReturnsAndFailedPackages(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  lookbackDays = 30
): Promise<TikTokReturnSyncSummary> {
  const ready = await ensureFreshTikTokStore(supabase, store);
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

  // 1. Tarik seluruh pengajuan Retur/Refund TikTok 30 hari terakhir (maks 6 halaman = 300 retur)
  const createTimeGe = Math.floor((Date.now() - Math.max(1, lookbackDays) * 86400 * 1000) / 1000);
  const rawReturns: Array<Record<string, unknown>> = [];
  let pageToken: string | undefined;
  for (let page = 0; page < 6; page++) {
    const res = await fetchTikTokReturnsPage({
      store: ready.store,
      createTimeGe,
      pageSize: 50,
      pageToken,
    });
    if (!res.ok) {
      return {
        ok: false,
        returns_fetched: rawReturns.length,
        returns_inserted: 0,
        returns_updated: 0,
        rts_cancelled_inserted: 0,
        pending_physical_validation: 0,
        error: res.error,
      };
    }
    rawReturns.push(...res.returns);
    if (!res.nextPageToken || res.returns.length === 0) break;
    pageToken = res.nextPageToken;
  }

  // 1b. Tarik order TikTok yang BARU SAJA berubah jadi CANCELLED (by update_time, termasuk order 1-2 minggu lalu yang baru Gagal Kirim hari ini!)
  //     sehingga status `orders`, `shipments.delivery_status`, dan `courier_last_status` selalu ikut ter-update tanpa terjebak di `shipped`!
  try {
    const recentCancelDays = Math.min(10, Math.max(2, Math.floor(lookbackDays || 5)));
    const updateTimeGe = Math.floor((Date.now() - recentCancelDays * 86400 * 1000) / 1000);
    const recentlyFailedOrders: Array<Record<string, unknown>> = [];
    let cancelPageToken: string | undefined;
    for (let page = 0; page < 3; page++) {
      const cRes = await fetchTikTokOrdersPage({
        store: ready.store,
        updateTimeGe,
        orderStatus: 'CANCELLED',
        pageSize: 100,
        pageToken: cancelPageToken,
      });
      if (!cRes.ok || cRes.orders.length === 0) break;
      for (const ord of cRes.orders) {
        const cr = String(ord.cancel_reason || '');
        const hasCol = Boolean(ord.collection_time && Number(ord.collection_time) > 0);
        if (!isLostInTransitReason(cr) && (isFailedDeliveryReason(cr) || hasCol)) {
          recentlyFailedOrders.push(ord);
        }
      }
      if (!cRes.nextPageToken) break;
      cancelPageToken = cRes.nextPageToken;
    }
    if (recentlyFailedOrders.length > 0) {
      await upsertTikTokOrdersIntoOpsHub(supabase, ready.store, recentlyFailedOrders, {
        skipAutoMarkSellerCenterPrint: true,
      });
    }
  } catch {
    // Non-fatal: lanjut proses retur & shipments yang sudah ada di DB
  }

  // 2. Muat master SKU, existing orders, shipments, & returns untuk pencocokan & anti-duplikat
  const [
    { data: variantRows },
    { data: mapRows },
    { data: existingReturns },
    { data: cancelledShipRows },
  ] = await Promise.all([
    fetchAllRows<MasterVariantForResolver>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, sku, color, size, hpp, harga_jual_tiktok, harga_fix, products(name)')
        .range(from, to)
    ),
    fetchAllRows<SkuMappingRecord>((from, to) =>
      supabase.from('sku_mappings').select('*').eq('channel', 'tiktok').range(from, to)
    ),
    fetchAllRows<{
      id: string;
      return_no: string;
      order_no: string;
      return_tracking_no: string | null;
      return_kind: string | null;
      status: string;
      arrival_status: string;
      office_scanned: boolean;
      buyer_username: string | null;
    }>((from, to) =>
      supabase
        .from('returns')
        .select('id, return_no, order_no, return_tracking_no, return_kind, status, arrival_status, office_scanned, buyer_username')
        .eq('channel', 'tiktok')
        .range(from, to)
    ),
    fetchAllRows<{
      id: string;
      order_no: string | null;
      tracking_no: string;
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
        .eq('channel', 'tiktok')
        .in('delivery_status', ['cancelled', 'returned'])
        .range(from, to)
    ),
  ]);

  const skuIndex = buildOmnichannelSkuIndex(
    variantRows,
    (mapRows ?? []) as SkuMappingRecord[],
    ready.store.id
  );

  const existingByReturnNo = new Map(existingReturns.map((r) => [String(r.return_no), r]));
  const existingByOrderNo = new Map(existingReturns.map((r) => [String(r.order_no), r]));
  const usedReturnTrackings = new Set(
    existingReturns.map((r) => String(r.return_tracking_no || '').trim().toUpperCase()).filter(Boolean)
  );

  // Kumpulkan semua order_id dari API Retur & Cancelled Shipments agar bisa cocokkan nama pembeli & resi awal
  const orderIdsToLookup = Array.from(
    new Set([
      ...rawReturns.map((r) => String(r.order_id || '').trim()),
      ...cancelledShipRows.map((s) => String(s.order_no || '').trim()),
    ].filter(Boolean))
  );

  const orderInfoMap = new Map<
    string,
    { id: string; customer_name: string | null; gross_amount: number; notes: string | null; status: string | null }
  >();
  const shipByOrderMap = new Map<string, { id: string; tracking_no: string; courier: string }>();
  const itemByOrderMap = new Map<
    string,
    { variant_id: string | null; sku: string; qty: number; product_name: string | null }
  >();

  for (let i = 0; i < orderIdsToLookup.length; i += 200) {
    const slice = orderIdsToLookup.slice(i, i + 200);
    const [{ data: ordRows }, { data: shpRows }] = await Promise.all([
      supabase
        .from('orders')
        .select('id, order_no, customer_name, gross_amount, notes, status')
        .in('order_no', slice),
      supabase
        .from('shipments')
        .select('id, order_no, tracking_no, courier')
        .in('order_no', slice),
    ]);
    const foundOrdIds: string[] = [];
    for (const o of ordRows ?? []) {
      orderInfoMap.set(String(o.order_no), {
        id: String(o.id),
        customer_name: o.customer_name ? String(o.customer_name) : null,
        gross_amount: Number(o.gross_amount || 0),
        notes: o.notes ? String(o.notes) : null,
        status: o.status ? String(o.status) : null,
      });
      foundOrdIds.push(String(o.id));
    }
    for (const s of shpRows ?? []) {
      if (s.order_no) {
        shipByOrderMap.set(String(s.order_no), {
          id: String(s.id),
          tracking_no: String(s.tracking_no || ''),
          courier: String(s.courier || 'Kurir'),
        });
      }
    }
    if (foundOrdIds.length > 0) {
      const { data: oiRows } = await supabase
        .from('order_items')
        .select('order_id, variant_id, sku, qty, product_name')
        .in('order_id', foundOrdIds);
      const idToOrderNo = new Map(
        (ordRows ?? []).map((o) => [String(o.id), String(o.order_no)])
      );
      for (const oi of oiRows ?? []) {
        const ono = idToOrderNo.get(String(oi.order_id));
        if (ono && !itemByOrderMap.has(ono)) {
          itemByOrderMap.set(ono, {
            variant_id: oi.variant_id ? String(oi.variant_id) : null,
            sku: String(oi.sku || 'UNKNOWN'),
            qty: Math.max(1, Number(oi.qty || 1)),
            product_name: oi.product_name ? String(oi.product_name) : null,
          });
        }
      }
    }
  }

  // Ambil nama pembeli & resi asli langsung dari TikTok Order Detail untuk retur yang order-nya lebih lama dari 7 hari
  const missingBuyerOrderIds = Array.from(
    new Set(
      rawReturns
        .map((r) => String(r.order_id || '').trim())
        .filter((oid) => oid && !orderInfoMap.has(oid))
    )
  ).slice(0, 200);

  const ttDetailByOrderId = new Map<
    string,
    { buyer_name: string | null; tracking_no: string | null; courier: string | null }
  >();
  for (let i = 0; i < missingBuyerOrderIds.length; i += 50) {
    const chunk = missingBuyerOrderIds.slice(i, i + 50);
    const det = await fetchTikTokOrderDetail({ store: ready.store, orderIds: chunk });
    if (!det.ok) continue;
    for (const o of det.orders) {
      const oid = String(o.id || o.order_id || '').trim();
      if (!oid) continue;
      const rec = (o.recipient_address ?? {}) as Record<string, unknown>;
      const buyerName = String(rec.name || o.buyer_username || '').trim() || null;
      const tracking = String(o.tracking_number || '').trim() || null;
      const provider = String(o.shipping_provider || '').trim() || null;
      ttDetailByOrderId.set(oid, {
        buyer_name: buyerName,
        tracking_no: tracking,
        courier: tracking ? detectCourier(tracking) : provider || null,
      });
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
    const returnId = String(r.return_id || '').trim();
    const orderId = String(r.order_id || '').trim();
    if (!returnId || !orderId) continue;

    const returnNo = `TT-RET-${returnId}`;
    const returnType = String(r.return_type || 'RETURN_AND_REFUND').toUpperCase();
    const returnStatus = String(r.return_status || 'PENDING').toUpperCase();
    const reasonText = String(r.return_reason_text || r.return_reason || 'Pengajuan Retur TikTok').trim();
    const rawRetTracking = String(r.return_tracking_number || '').trim();
    const providerName = String(r.return_provider_name || '').trim();
    const refundObj = (r.refund_amount ?? {}) as Record<string, unknown>;
    const refundAmount = Math.round(Number(refundObj.refund_total || refundObj.refund_subtotal || 0));

    const lineItems = Array.isArray(r.return_line_items)
      ? (r.return_line_items as Array<Record<string, unknown>>)
      : [];
    const firstLine = lineItems[0] ?? {};
    const sellerSku = String(firstLine.seller_sku || '').trim();
    const skuName = String(firstLine.sku_name || '').trim();
    const prodName = String(firstLine.product_name || '').trim();
    const [resolved] = resolveMarketplaceLineItem({
      sellerSku: sellerSku || prodName,
      skuName,
      productTitle: prodName,
      channel: 'tiktok',
      index: skuIndex,
    });

    const ordInfo = orderInfoMap.get(orderId);
    const shipInfo = shipByOrderMap.get(orderId);
    const ttDet = ttDetailByOrderId.get(orderId);
    const fallbackItem = itemByOrderMap.get(orderId);

    const buyerUsername =
      ordInfo?.customer_name || ttDet?.buyer_name || null;
    const origTracking = shipInfo?.tracking_no || ttDet?.tracking_no || null;
    const courier =
      (rawRetTracking ? detectCourier(rawRetTracking) : '') ||
      providerName ||
      shipInfo?.courier ||
      ttDet?.courier ||
      (origTracking ? detectCourier(origTracking) : 'Lainnya');
    const canonicalRetTracking = rawRetTracking
      ? canonicalizeTrackingForCourier(rawRetTracking)
      : null;

    const sku = resolved?.sku || fallbackItem?.sku || sellerSku || 'UNKNOWN';
    const variantId = resolved?.variant_id || fallbackItem?.variant_id || null;
    const qty = Math.max(1, lineItems.length || fallbackItem?.qty || 1);
    const itemSummary = lineItems.length > 0
      ? lineItems
          .map((li) => `${String(li.seller_sku || li.product_name || 'Item')} (${String(li.sku_name || '-')})`)
          .join(', ')
          .slice(0, 220)
      : `${qty}x ${sku}`;
    const returnKind =
      returnType === 'REFUND' ? 'refund_tanpa_kembali' : 'retur_pembeli';
    const arbitrationStatus = String(r.arbitration_status || '').toUpperCase();
    const isNonPhysicalBuyerReturn =
      returnKind === 'refund_tanpa_kembali' ||
      returnType === 'REFUND_ONLY' ||
      returnType === 'CANCEL' ||
      returnStatus.includes('CANCEL') ||
      returnStatus.includes('REJECT') ||
      returnStatus.includes('CLOSED') ||
      arbitrationStatus === 'SUPPORT_SELLER';

    if (shipInfo?.id && !isNonPhysicalBuyerReturn) {
      shipmentToMarkReturnedIds.add(shipInfo.id);
    }
    if (isNonPhysicalBuyerReturn) {
      // Tidak ada barang fisik kembali (refund dana saja / retur dibatalkan / seller menang arbitrase):
      // hapus antrian merah lama bila belum discan kantor & pulihkan shipments.delivery_status ke 'delivered'!
      nonPhysicalOrderNos.add(orderId);
      const staleEx = existingByReturnNo.get(returnNo) || existingByOrderNo.get(orderId);
      if (staleEx && staleEx.id !== 'new' && !staleEx.office_scanned && staleEx.arrival_status !== 'sudah_datang') {
        staleUnscannedReturnIdsToDelete.push(staleEx.id);
      }
      if (shipInfo?.id) {
        shipmentToRestoreDeliveredIds.add(shipInfo.id);
      }
      continue;
    }

    const existing = existingByReturnNo.get(returnNo) || existingByOrderNo.get(orderId);
    if (existing) {
      const patch: Record<string, unknown> = {
        marketplace_return_no: returnId,
        marketplace_status: returnStatus,
        marketplace_sub_status: returnType,
        refund_amount: refundAmount,
        item_summary: itemSummary,
        courier,
      };
      if (buyerUsername && !existing.buyer_username) {
        patch.buyer_username = buyerUsername;
      }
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
        order_no: orderId,
        channel: 'tiktok',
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
        marketplace_return_no: returnId,
        marketplace_status: returnStatus,
        marketplace_sub_status: returnType,
        item_summary: itemSummary,
        buyer_username: buyerUsername,
        source_format: 'api_tiktok_return',
        notes: `Auto-sync API TikTok Retur (${returnType} • ${returnStatus}) — Perlu validasi scan fisik kantor.`,
      });
      existingByReturnNo.set(returnNo, {
        id: 'new',
        return_no: returnNo,
        order_no: orderId,
        return_tracking_no: safeRetTracking,
        return_kind: returnKind,
        status: 'pending',
        arrival_status: 'belum_datang',
        office_scanned: false,
        buyer_username: buyerUsername,
      });
      existingByOrderNo.set(orderId, existingByReturnNo.get(returnNo)!);
    }
  }

  // 3. Sinkronkan HANYA (a) Pengiriman Gagal / Ditolak Pembeli (RTS Kurir) dan (b) Resi Batal yang SUDAH keluar gudang/ter-scan!
  // Pesanan batal sebelum kirim (belum pernah di-scan keluar & belum dibawa kurir) TIDAK boleh masuk antrean validasi fisik!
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
  for (const s of cancelledShipRows) {
    const orderNo = String(s.order_no || '').trim();
    const tracking = String(s.tracking_no || '').trim();
    if (
      !orderNo ||
      !tracking ||
      tracking.startsWith('ORD-') ||
      tracking.startsWith('TT-') ||
      tracking.startsWith('SHP-')
    ) {
      continue;
    }
    const delSt = String(s.delivery_status || '').toLowerCase();
    const curSt = String(s.courier_last_status || '').toUpperCase();
    const issueLow = String(s.issue_tag || '').toLowerCase();
    const ordInfo = orderInfoMap.get(orderNo);
    const combinedFailText = `${curSt} ${issueLow} ${String(s.order_note || '')} ${String(ordInfo?.notes || '')}`;
    if (nonPhysicalOrderNos.has(orderNo)) continue;
    // JANGAN pernah mengubah `delivery_status === 'returned'` bekas retur pembeli yang sudah dibatalkan/diterima customer menjadi `pengiriman_gagal`!
    // Pengiriman Gagal HANYA sah jika status resi `cancelled` dengan indikasi gagal kirim / ditolak kurir, bukan order COMPLETED/DELIVERED!
    if (delSt === 'returned') continue;
    if (isLostInTransitReason(combinedFailText)) continue;
    const isFailedDelivery = isFailedDeliveryReason(combinedFailText);
    const isBatalAfterLeavingWarehouse =
      isStaffScanVal(s.scanned_by) ||
      issueLow.includes('late_cancel') ||
      issueLow.includes('batal telat') ||
      curSt.includes('IN_TRANSIT') ||
      curSt.includes('PICKED_UP');

    if (!isFailedDelivery && !isBatalAfterLeavingWarehouse) {
      // Batal sebelum kirim (barang masih di gudang, tidak pernah keluar) -> lewati!
      continue;
    }

    const existingRet = existingByOrderNo.get(orderNo);
    if (existingRet) {
      // Self-heal: jika dulu tercatat sebagai batal_gagal_kirim padahal sebenarnya Pengiriman Gagal, perbaiki kategorinya tanpa menyentuh status kedatangan/scan!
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
    const returnNo = `TT-RTS-${orderNo}`;
    if (existingByReturnNo.has(returnNo)) continue;

    const itInfo = itemByOrderMap.get(orderNo);

    rtsPayloads.push({
      return_no: returnNo,
      order_id: ordInfo?.id || null,
      order_no: orderNo,
      channel: 'tiktok',
      variant_id: itInfo?.variant_id || null,
      sku: itInfo?.sku || 'UNKNOWN',
      qty: itInfo?.qty || 1,
      reason: isFailedDelivery
        ? 'Pengiriman Gagal / Ditolak Pembeli (RTS Kurir) — Wajib Validasi Fisik'
        : 'Resi Batal Sudah RTS (Telanjur Keluar Gudang) — Wajib Validasi Fisik',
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
      source_format: 'api_tiktok_rts',
      notes: isFailedDelivery
        ? 'Auto-sync Pengiriman Gagal / Ditolak Pembeli TikTok — wajib scan fisik saat paket kembali.'
        : 'Auto-sync Resi Batal Sudah RTS TikTok — wajib scan fisik saat paket kembali.',
    });
    existingByOrderNo.set(orderNo, {
      id: 'new_rts',
      return_no: returnNo,
      order_no: orderNo,
      return_tracking_no: null,
      return_kind: isFailedDelivery ? 'pengiriman_gagal' : 'batal_gagal_kirim',
      status: 'pending',
      arrival_status: 'belum_datang',
      office_scanned: false,
      buyer_username: ordInfo?.customer_name || null,
    });
  }

  for (let i = 0; i < newReturnPayloads.length; i += 50) {
    const slice = newReturnPayloads.slice(i, i + 50);
    const { data: ins } = await supabase
      .from('returns')
      .upsert(slice, { onConflict: 'return_no', ignoreDuplicates: true })
      .select('id');
    returnsInserted += (ins ?? []).length;
  }

  for (let i = 0; i < rtsPayloads.length; i += 50) {
    const slice = rtsPayloads.slice(i, i + 50);
    const { data: ins } = await supabase
      .from('returns')
      .upsert(slice, { onConflict: 'return_no', ignoreDuplicates: true })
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

  // Bersihkan antrian merah lama untuk retur yg dibatalkan/ditolak/refund-only & pulihkan shipments ke 'delivered'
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
    .eq('channel', 'tiktok')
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
