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

interface PreparedTikTokOrder {
  orderNo: string;
  isCancelled: boolean;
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

  // Muat master product_variants & sku_mappings sekali saja
  const [{ data: variantRows }, { data: mapRows }] = await Promise.all([
    fetchAllRows<{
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
    ),
    supabase.from('sku_mappings').select('*').eq('channel', 'tiktok'),
  ]);

  const variantById = new Map<string, (typeof variantRows)[number]>();
  const variantBySku = new Map<string, (typeof variantRows)[number]>();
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

    preparedByOrderNo.set(orderNo, {
      orderNo,
      isCancelled,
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
  const existingOrderMap = new Map<string, { id: string; status: string }>();
  const allOrderNos = preparedList.map((p) => p.orderNo);
  for (let i = 0; i < allOrderNos.length; i += 200) {
    const chunk = allOrderNos.slice(i, i + 200);
    const { data: rows } = await supabase
      .from('orders')
      .select('id, order_no, status')
      .in('order_no', chunk);
    for (const r of rows ?? []) {
      existingOrderMap.set(String(r.order_no), { id: String(r.id), status: String(r.status) });
    }
  }

  // 3. BATCH INSERT new orders + order_items, dan BATCH UPDATE cancelled orders
  const newOrderPrepared = preparedList.filter((p) => !existingOrderMap.has(p.orderNo));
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
      admin_fee: 0,
      net_amount: p.grossAmount,
      total_hpp: p.totalHpp,
      store_name: store.store_name,
      notes: p.orderNote,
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

  if (cancelOrderIds.length > 0) {
    for (let i = 0; i < cancelOrderIds.length; i += 200) {
      await supabase
        .from('orders')
        .update({ status: 'cancelled' })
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
        delivery_status: p.isCancelled ? 'cancelled' : 'pending_scan',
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
      if (p.isCancelled && existingShip.delivery_status === 'pending_scan') {
        shipPatch.delivery_status = 'cancelled';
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
 * Tarik pesanan TikTok Shop (hingga 10 halaman / 500 pesanan dalam N hari terakhir) & simpan ke SAPAPA OPS HUB secara batch.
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
