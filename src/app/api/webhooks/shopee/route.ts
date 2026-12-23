import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import {
  MarketplaceStoreRecord,
  verifyShopeeWebhookSignatureCandidates,
} from '@/lib/marketplace-connectors';
import {
  syncShopeeReturnsAndFailedPackages,
  syncSingleShopeeOrderBySn,
} from '@/lib/shopee-order-sync';
import { applyWebhookOrderStockDeductionAndSync } from '@/lib/stock-auto-sync';
import { invalidateServerCache } from '@/lib/server-ttl-cache';

function buildWebhookUrlCandidates(req: NextRequest): string[] {
  const urls: string[] = [req.nextUrl.toString()];
  const proto = req.headers.get('x-forwarded-proto') || 'https';
  const host = req.headers.get('x-forwarded-host') || req.headers.get('host');
  if (host) {
    urls.push(`${proto}://${host}${req.nextUrl.pathname}${req.nextUrl.search}`);
    urls.push(`${proto}://${host}${req.nextUrl.pathname}`);
    urls.push(`https://${host}${req.nextUrl.pathname}`);
  }
  return Array.from(new Set(urls));
}

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signature = req.headers.get('authorization') || '';

  let payload: Record<string, unknown> = {};
  try {
    payload = JSON.parse(rawBody || '{}') as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, received: true });
  }

  const shopId = payload.shop_id ? String(payload.shop_id).trim() : null;
  const eventCodeNum = payload.code !== undefined ? Number(payload.code) : -1;
  const eventCode = payload.code !== undefined ? String(payload.code) : 'unknown';
  const webhookUrls = buildWebhookUrlCandidates(req);

  // 1. Cocokkan store Shopee berdasarkan `shop_id` atau verifikasi HMAC terhadap semua Shopee partner key tersimpan
  let matchedStore: MarketplaceStoreRecord | null = null;
  let signatureVerified = false;

  if (shopId) {
    const { data } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'shopee')
      .eq('shop_id', shopId)
      .maybeSingle();
    matchedStore = (data as MarketplaceStoreRecord | null) ?? null;
  }

  if (matchedStore?.app_secret) {
    signatureVerified = verifyShopeeWebhookSignatureCandidates({
      webhookUrls,
      rawBody,
      partnerKey: matchedStore.app_secret,
      receivedSignature: signature,
    });
    if (!signatureVerified) {
      return NextResponse.json(
        { ok: false, error: 'Invalid Shopee webhook HMAC signature' },
        { status: 401 }
      );
    }
  } else {
    // Fallback untuk Push URL verification ping (code: 0 tanpa shop_id) atau multi-toko Sub-Account
    const { data: shopeeStores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'shopee')
      .not('app_secret', 'is', null)
      .limit(10);

    for (const candidate of (shopeeStores ?? []) as MarketplaceStoreRecord[]) {
      if (
        candidate.app_secret &&
        verifyShopeeWebhookSignatureCandidates({
          webhookUrls,
          rawBody,
          partnerKey: candidate.app_secret,
          receivedSignature: signature,
        })
      ) {
        matchedStore = candidate;
        signatureVerified = true;
        break;
      }
    }

    if (!signatureVerified && process.env.SHOPEE_PARTNER_KEY && signature) {
      signatureVerified = verifyShopeeWebhookSignatureCandidates({
        webhookUrls,
        rawBody,
        partnerKey: process.env.SHOPEE_PARTNER_KEY,
        receivedSignature: signature,
      });
    }

    if (!signatureVerified) {
      return NextResponse.json(
        { ok: false, error: 'Invalid or unconfigured Shopee webhook HMAC signature.' },
        { status: 401 }
      );
    }
  }

  // 2. Proses event Push Mechanism Shopee secara real-time
  let syncNote = `Webhook Shopee diterima (event code: ${eventCode})`;
  let itemsProcessed = 1;

  try {
    const dataObj = (payload.data ?? {}) as Record<string, unknown>;
    const orderSn = String(dataObj.ordersn || dataObj.order_sn || '').trim();
    const pushedTrackingNo = String(
      dataObj.tracking_no || dataObj.tracking_number || ''
    ).trim();

    if (eventCodeNum === 0) {
      syncNote = 'Shopee Push Mechanism verification ping diterima & tervalidasi HMAC.';
    } else if (eventCodeNum === 2 && matchedStore) {
      // Shop Deauthorization Push
      await supabase
        .from('marketplace_stores')
        .update({
          status: 'disconnected',
          last_sync_note: 'Otorisasi toko Shopee dicabut dari Seller Center (Webhook code 2).',
          updated_at: new Date().toISOString(),
        })
        .eq('id', matchedStore.id);
      syncNote = `Shop Deauthorization diterima untuk toko ${matchedStore.store_name}.`;
    } else if (
      matchedStore &&
      matchedStore.auto_sync_orders &&
      matchedStore.status === 'connected' &&
      [3, 4, 15, 29].includes(eventCodeNum)
    ) {
      // code 3 = Order Status Update, code 4 = Tracking No Push, code 15/29 = Return/Reverse event
      const rawPushStatus = String(dataObj.status || dataObj.order_status || '').toUpperCase();
      const isCancelledPush =
        rawPushStatus === 'CANCELLED' ||
        rawPushStatus === 'IN_CANCEL' ||
        rawPushStatus === 'TO_RETURN' ||
        eventCodeNum === 15 ||
        eventCodeNum === 29;
      const parts: string[] = [];

      if (orderSn) {
        const syncRes = await syncSingleShopeeOrderBySn(
          supabase,
          matchedStore,
          orderSn,
          pushedTrackingNo || null
        );
        if (syncRes.ok) {
          itemsProcessed = Math.max(1, syncRes.orders_upserted + syncRes.shipments_upserted);
          const autoStock = await applyWebhookOrderStockDeductionAndSync(supabase, {
            sourceStore: matchedStore,
            orderNo: orderSn,
            isCancelledEvent: isCancelledPush,
          });
          const stockSyncSuffix =
            autoStock.deducted_variants > 0
              ? ` | Auto-Sync Stok: -${autoStock.deducted_variants} varian, push ${autoStock.cross_channel_pushed} SKU ke channel lain.`
              : autoStock.restored_variants > 0
                ? ` | Auto-Restore Batal: +${autoStock.restored_variants} varian, push ${autoStock.cross_channel_pushed} SKU ke channel lain.`
                : '';
          parts.push(
            `Webhook Shopee code ${eventCode} order ${orderSn}${pushedTrackingNo ? ` (resi ${pushedTrackingNo})` : ''}: ${syncRes.orders_upserted} order & ${syncRes.shipments_upserted} resi baru, ${syncRes.shipments_linked} resi gudang tertaut.${stockSyncSuffix}`
          );
        } else {
          parts.push(
            `Webhook Shopee code ${eventCode} order ${orderSn} diterima, namun sync detail tertunda: ${syncRes.error || 'API error'}`
          );
        }
      }

      // Sinkronkan tabel `returns` langsung bila menerima event Retur/Reverse (code 15 / 29) atau status TO_RETURN/CANCELLED
      if (eventCodeNum === 15 || eventCodeNum === 29 || rawPushStatus === 'TO_RETURN') {
        const retRes = await syncShopeeReturnsAndFailedPackages(supabase, matchedStore, 3);
        if (retRes.ok) {
          parts.push(
            `Retur Shopee synced: +${retRes.returns_inserted} retur, +${retRes.rts_cancelled_inserted} batal/RTS.`
          );
        }
      }

      if (parts.length > 0) syncNote = parts.join(' | ');
      invalidateServerCache('seller-center:');
      invalidateServerCache('resi:');
      invalidateServerCache('paket-rekap:');
      invalidateServerCache('dashboard:');
      invalidateServerCache('dashboard-insights:');
      invalidateServerCache('keuangan:');
      invalidateServerCache('produk:');
      invalidateServerCache('integrasi:');
    }

    await supabase.from('marketplace_sync_logs').insert({
      store_id: matchedStore?.id ?? null,
      store_name: matchedStore?.store_name ?? (shopId ? `Shopee #${shopId}` : 'Shopee'),
      channel: 'shopee',
      sync_type: 'webhook',
      direction: 'inbound',
      status: 'success',
      items_processed: itemsProcessed,
      message: syncNote,
      payload,
    });
  } catch {
    // Pastikan Shopee selalu menerima 200 OK agar tidak mengulang push terus-menerus
  }

  return NextResponse.json({ ok: true, received: true });
}
