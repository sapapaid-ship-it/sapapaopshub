import type { SupabaseClient } from '@supabase/supabase-js';
import { detectCourier } from './courier-detector';
import { getTodayDateWIB } from './format';
import {
  fetchTikTokAuthorizedShops,
  fetchTikTokOrdersPage,
  MarketplaceStoreRecord,
  parseTikTokExpireIso,
  refreshTikTokAccessToken,
  SkuMappingRecord,
} from './marketplace-connectors';
import { fetchAllRows } from './supabase-paginate';
import { canonicalizeTrackingForCourier, expandSicepatTrackingVariants } from './tracking-utils';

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

/**
 * Konversi & simpan daftar order mentah TikTok v202309 ke `orders`, `order_items`, dan `shipments`
 * sambil menjaga penuh aturan operasional SAPAPA:
 * - Resi baru masuk sebagai `pending_scan` (bukan langsung `shipped` atau `delivered`).
 * - Tidak menimpa status `shipped` / `delivered` yang sudah ada.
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

  // Muat master product_variants & sku_mappings untuk pencocokan SKU (termasuk bundling)
  const { data: variantRows } = await fetchAllRows<{
    id: string;
    sku: string;
    hpp: number;
    harga_jual_tiktok?: number;
    harga_fix: number;
    products?: { name?: string } | Array<{ name?: string }> | null;
  }>((from, to) =>
    supabase
      .from('product_variants')
      .select('id, sku, hpp, harga_jual_tiktok, harga_fix, products(name)')
      .range(from, to)
  );

  const variantById = new Map<string, (typeof variantRows)[number]>();
  const variantBySku = new Map<string, (typeof variantRows)[number]>();
  for (const v of variantRows) {
    variantById.set(v.id, v);
    variantBySku.set(v.sku.trim().toUpperCase(), v);
  }

  const mappingBySku = new Map<string, SkuMappingRecord>();
  const { data: mapRows } = await supabase
    .from('sku_mappings')
    .select('*')
    .eq('channel', 'tiktok');
  for (const m of (mapRows ?? []) as SkuMappingRecord[]) {
    if (!m.store_id || m.store_id === store.id) {
      mappingBySku.set(m.marketplace_sku.trim().toUpperCase(), m);
    }
  }

  let ordersUpserted = 0;
  let shipmentsUpserted = 0;
  let shipmentsLinked = 0;
  let skipped = 0;

  for (const raw of rawOrders) {
    const orderNo = String(raw.id || raw.order_id || '').trim();
    if (!orderNo) {
      skipped += 1;
      continue;
    }

    const ttStatus = String(raw.status || raw.order_status || '').toUpperCase();
    // Skip UNPAID agar tidak mengotori daftar siap kirim gudang
    if (ttStatus === 'UNPAID') {
      skipped += 1;
      continue;
    }

    const isCancelled = ttStatus === 'CANCELLED';
    const orderDate = toWibDate(raw.create_time);
    const recipient = (raw.recipient_address ?? {}) as Record<string, unknown>;
    const customerName = String(
      recipient.name || raw.buyer_username || 'Customer TikTok Shop'
    ).trim();
    const customerPhone = recipient.phone_number ? String(recipient.phone_number).trim() : null;
    const isCod = Boolean(raw.is_cod) || String(raw.payment_method_name || '').toUpperCase().includes('COD');
    const buyerMsg = String(raw.buyer_message || '').trim();
    const orderNote = [
      buyerMsg,
      isCod ? 'COD (API TikTok Shop)' : 'Non-COD (API TikTok Shop)',
    ]
      .filter(Boolean)
      .join(' | ');

    // Ambil nomor resi dari top-level, packages[0], atau line_items[0]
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

    const canonicalTracking = rawTracking
      ? canonicalizeTrackingForCourier(rawTracking)
      : '';

    const rawProvider = String(
      raw.shipping_provider ||
        packages.find((p) => p.shipping_provider_name)?.shipping_provider_name ||
        rawLineItems.find((li) => li.shipping_provider_name)?.shipping_provider_name ||
        ''
    ).trim();

    const courier = canonicalTracking
      ? detectCourier(canonicalTracking)
      : rawProvider || 'Lainnya';

    // Gabungkan line_items identik (TikTok v202309 sering mengirim 1 entry per 1 pcs!)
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
      const liQty = Math.max(1, Number(li.quantity || 1));
      const liPrice = Number(li.sale_price || li.original_price || 0);
      const liName = [String(li.product_name || '').trim(), String(li.sku_name || '').trim()]
        .filter(Boolean)
        .join(' - ');

      const mapped = mappingBySku.get(sellerSkuRaw);
      if (mapped && Array.isArray(mapped.components) && mapped.components.length > 0) {
        const compCount = mapped.components.length;
        for (const comp of mapped.components) {
          const v = variantById.get(comp.variant_id) || variantBySku.get(comp.sku.toUpperCase());
          const skuKey = (v?.sku || comp.sku).toUpperCase();
          const prodObj = v?.products
            ? Array.isArray(v.products)
              ? v.products[0]
              : v.products
            : null;
          const addQty = liQty * Math.max(1, Number(comp.qty || 1));
          const prev = groupedItems.get(skuKey);
          if (prev) {
            prev.qty += addQty;
          } else {
            groupedItems.set(skuKey, {
              variant_id: v?.id ?? null,
              sku: skuKey,
              product_name: prodObj?.name || comp.product_name || liName || skuKey,
              qty: addQty,
              unit_price: compCount === 1 ? liPrice : Math.round(liPrice / compCount),
              unit_hpp: Number(v?.hpp || 0),
            });
          }
        }
      } else {
        const v = variantBySku.get(sellerSkuRaw);
        const skuKey = (v?.sku || sellerSkuRaw).toUpperCase();
        const prodObj = v?.products
          ? Array.isArray(v.products)
            ? v.products[0]
            : v.products
          : null;
        const prev = groupedItems.get(skuKey);
        if (prev) {
          prev.qty += liQty;
        } else {
          groupedItems.set(skuKey, {
            variant_id: v?.id ?? null,
            sku: skuKey,
            product_name: prodObj?.name || liName || skuKey,
            qty: liQty,
            unit_price: liPrice || Number(v?.harga_jual_tiktok || v?.harga_fix || 0),
            unit_hpp: Number(v?.hpp || 0),
          });
        }
      }
    }

    const finalItems = Array.from(groupedItems.values());
    const payment = (raw.payment ?? {}) as Record<string, unknown>;
    const grossFromPay = Number(payment.sub_total || payment.total_amount || 0);
    const grossFromItems = finalItems.reduce((s, it) => s + it.unit_price * it.qty, 0);
    const grossAmount = grossFromPay > 0 ? grossFromPay : grossFromItems;
    const totalHpp = finalItems.reduce((s, it) => s + it.unit_hpp * it.qty, 0);
    const itemSummary = finalItems
      .map((it) => `${it.qty}x ${it.sku}`)
      .join(', ')
      .slice(0, 220);

    // 1. Cek apakah order sudah ada
    const { data: existingOrder } = await supabase
      .from('orders')
      .select('id, status')
      .eq('order_no', orderNo)
      .maybeSingle();

    let orderId = existingOrder?.id as string | undefined;
    if (!orderId) {
      const { data: insertedOrder, error: insOrdErr } = await supabase
        .from('orders')
        .insert({
          order_no: orderNo,
          channel: 'tiktok',
          order_date: orderDate,
          customer_name: customerName,
          customer_phone: customerPhone,
          status: isCancelled ? 'cancelled' : 'completed',
          gross_amount: grossAmount,
          admin_fee: 0,
          net_amount: grossAmount,
          total_hpp: totalHpp,
          store_name: store.store_name,
          notes: orderNote,
        })
        .select('id')
        .single();

      if (insOrdErr || !insertedOrder) {
        skipped += 1;
        continue;
      }
      orderId = insertedOrder.id;
      ordersUpserted += 1;

      if (finalItems.length > 0) {
        await supabase.from('order_items').insert(
          finalItems.map((it) => ({
            order_id: orderId,
            variant_id: it.variant_id,
            sku: it.sku,
            product_name: it.product_name,
            qty: it.qty,
            unit_price: it.unit_price,
            unit_hpp: it.unit_hpp,
            subtotal: it.unit_price * it.qty,
          }))
        );
      }
    } else if (isCancelled && existingOrder?.status !== 'cancelled') {
      await supabase
        .from('orders')
        .update({ status: 'cancelled' })
        .eq('id', orderId);
      ordersUpserted += 1;
    }

    // 2. Sinkronkan ke `shipments` jika nomor resi sudah terbit dari TikTok
    if (canonicalTracking) {
      const trackVariants = expandSicepatTrackingVariants(canonicalTracking);
      const { data: existingShipRows } = await supabase
        .from('shipments')
        .select('id, order_no, delivery_status')
        .in('tracking_no', trackVariants)
        .limit(1);

      const existingShip = existingShipRows?.[0];
      if (!existingShip) {
        const { error: shipInsErr } = await supabase.from('shipments').insert({
          tracking_no: canonicalTracking,
          order_no: orderNo,
          channel: 'tiktok',
          courier,
          delivery_status: isCancelled ? 'cancelled' : 'pending_scan',
          shipped_at: new Date().toISOString(),
          scanned_by: 'api_tiktok',
          store_name: store.store_name,
          item_summary: itemSummary || null,
          order_note: orderNote,
        });
        if (!shipInsErr) shipmentsUpserted += 1;
      } else {
        const shipPatch: Record<string, unknown> = {};
        if (!existingShip.order_no) {
          shipPatch.order_no = orderNo;
          shipmentsLinked += 1;
        }
        if (itemSummary) shipPatch.item_summary = itemSummary;
        if (store.store_name) shipPatch.store_name = store.store_name;
        if (isCancelled && existingShip.delivery_status === 'pending_scan') {
          shipPatch.delivery_status = 'cancelled';
        }
        if (Object.keys(shipPatch).length > 0) {
          await supabase.from('shipments').update(shipPatch).eq('id', existingShip.id);
        }
      }
    }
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
 * Tarik pesanan TikTok Shop (hingga 10 halaman / 500 pesanan dalam N hari terakhir) & simpan ke SAPAPA OPS HUB.
 */
export async function syncTikTokOrdersForStore(
  supabase: SupabaseClient,
  store: MarketplaceStoreRecord,
  lookbackDays = 7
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

  for (let page = 0; page < 10; page++) {
    const res = await fetchTikTokOrdersPage({
      store: ready.store,
      createTimeGe,
      pageSize: 50,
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
