import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import {
  fetchTikTokOrderDetail,
  MarketplaceStoreRecord,
  verifyTikTokWebhookSignature,
} from '@/lib/marketplace-connectors';
import {
  ensureFreshTikTokStore,
  upsertTikTokOrdersIntoOpsHub,
} from '@/lib/tiktok-order-sync';
import { applyWebhookOrderStockDeductionAndSync } from '@/lib/stock-auto-sync';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signature = req.headers.get('authorization') || req.headers.get('x-tts-signature') || '';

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

  const shopId = payload.shop_id ? String(payload.shop_id) : null;
  const eventType = payload.type !== undefined ? Number(payload.type) : -1;

  // Cache daftar toko TikTok 60 detik agar puluhan webhook serentak saat cetak massal tidak membebani DB
  const ttStoresList = await getOrComputeCached<MarketplaceStoreRecord[]>(
    'webhook:tiktok:stores',
    60_000,
    async () => {
      const { data } = await supabase
        .from('marketplace_stores')
        .select('*')
        .eq('channel', 'tiktok')
        .limit(10);
      return (data ?? []) as MarketplaceStoreRecord[];
    }
  );

  let matchedStore: MarketplaceStoreRecord | null = shopId
    ? ttStoresList.find((s) => String(s.shop_id || '') === shopId) ?? null
    : null;
  if (!matchedStore) {
    for (const candidate of ttStoresList) {
      if (
        candidate.app_key &&
        candidate.app_secret &&
        verifyTikTokWebhookSignature({
          appKey: candidate.app_key,
          appSecret: candidate.app_secret,
          rawBody,
          receivedSignature: signature,
        })
      ) {
        matchedStore = candidate;
        break;
      }
    }
  }

  if (matchedStore?.app_key && matchedStore?.app_secret) {
    const valid = verifyTikTokWebhookSignature({
      appKey: matchedStore.app_key,
      appSecret: matchedStore.app_secret,
      rawBody,
      receivedSignature: signature,
    });
    if (!valid) {
      return NextResponse.json(
        { ok: false, error: 'Invalid TikTok Shop webhook HMAC signature' },
        { status: 401 }
      );
    }
  } else if (process.env.TIKTOK_APP_KEY && process.env.TIKTOK_APP_SECRET && signature) {
    const valid = verifyTikTokWebhookSignature({
      appKey: process.env.TIKTOK_APP_KEY,
      appSecret: process.env.TIKTOK_APP_SECRET,
      rawBody,
      receivedSignature: signature,
    });
    if (!valid) {
      return NextResponse.json(
        { ok: false, error: 'Invalid TikTok Shop webhook HMAC signature' },
        { status: 401 }
      );
    }
  } else {
    return NextResponse.json(
      { ok: false, error: 'TikTok Shop store/app credentials belum terkonfigurasi.' },
      { status: 401 }
    );
  }

  // Real-time auto-sync saat menerima event Order Status Change (1), Package Update (4), atau Cancellation (11)
  let syncNote = `Webhook TikTok Shop diterima (type: ${eventType})`;
  let itemsProcessed = 1;
  try {
    const dataObj = (payload.data ?? {}) as Record<string, unknown>;
    const orderId = dataObj.order_id ? String(dataObj.order_id).trim() : '';
    const orderStatus = String(dataObj.order_status || '').toUpperCase();

    if (
      matchedStore &&
      matchedStore.auto_sync_orders &&
      matchedStore.status === 'connected' &&
      orderId &&
      [1, 4, 11].includes(eventType)
    ) {
      // FAST PATH: Saat Atur Pengiriman / Print Massal TikTok, TikTok mengirim puluhan event type 4
      // (Package Update) & type 1 (AWAITING_COLLECTION / IN_TRANSIT / DELIVERED / COMPLETED) secara serentak!
      // Bila pesanan sudah ada di DB, cukup 1 query ringan — JANGAN scan ulang seluruh katalog & JANGAN wipe semua cache!
      if (
        eventType === 4 ||
        (eventType === 1 &&
          ['AWAITING_COLLECTION', 'IN_TRANSIT', 'DELIVERED', 'COMPLETED'].includes(orderStatus))
      ) {
        const { data: existingShip } = await supabase
          .from('shipments')
          .select('id, delivery_status, tracking_no, courier, courier_last_status')
          .eq('order_no', orderId)
          .eq('channel', 'tiktok')
          .limit(1)
          .maybeSingle();

        if (existingShip) {
          const curTrk = String(existingShip.tracking_no || '').trim().toUpperCase();
          const curCourier = String(existingShip.courier || '').trim();
          const hasRealTrk = Boolean(curTrk) && !curTrk.startsWith('ORD-') && !curTrk.startsWith('TT-');
          const isInstantOrMutablePending =
            existingShip.delivery_status === 'pending_scan' &&
            (curCourier === 'Instant' ||
              curCourier === 'Lainnya' ||
              !curCourier ||
              /^(GK-|IN-|TSPX-|GS-|GO-|GRAB|EM-)/.test(curTrk));
          if (eventType === 4 || orderStatus === 'AWAITING_COLLECTION') {
            // Hanya noop bila resi asli sudah tersimpan DAN bukan paket Instant pending_scan
            // (paket Instant sering ganti driver/resi Gojek GK-... <-> Grab IN-... lewat event type 4!).
            if (hasRealTrk && !isInstantOrMutablePending) {
              return NextResponse.json({ ok: true, received: true, fast_path: 'tiktok_arrange_noop' });
            }
          } else {
            const targetDelivery =
              orderStatus === 'DELIVERED' || orderStatus === 'COMPLETED' ? 'delivered' : 'shipped';
            const nextCourierStatus = `TikTok ${orderStatus}`;
            const statusChanged =
              existingShip.delivery_status !== targetDelivery &&
              existingShip.delivery_status !== 'delivered' &&
              existingShip.delivery_status !== 'returned';
            const courierStatusChanged =
              String(existingShip.courier_last_status || '') !== nextCourierStatus;
            if (statusChanged || courierStatusChanged) {
              const patch: Record<string, unknown> = {
                courier_last_status: nextCourierStatus,
                courier_last_checked_at: new Date().toISOString(),
              };
              if (statusChanged) {
                patch.delivery_status = targetDelivery;
                if (existingShip.delivery_status === 'pending_scan' && targetDelivery === 'shipped') {
                  patch.shipped_at = new Date().toISOString();
                }
              }
              await supabase.from('shipments').update(patch).eq('id', existingShip.id);
              invalidateServerCache('seller-center:');
              invalidateServerCache('dashboard:');
              invalidateServerCache('resi:');
              invalidateServerCache('paket-rekap:');
              invalidateServerCache('fulfillment:');
            }
            return NextResponse.json({ ok: true, received: true, fast_path: `tiktok_${targetDelivery}` });
          }
        }
      }

      const fresh = await ensureFreshTikTokStore(supabase, matchedStore);
      if (fresh.ok) {
        const detailRes = await fetchTikTokOrderDetail({
          store: fresh.store,
          orderIds: [orderId],
        });
        if (detailRes.ok && detailRes.orders.length > 0) {
          // PENTING: Webhook real-time TIDAK boleh menandai status print (skipAutoMarkSellerCenterPrint: true)!
          // Saat Ops Hub menjalankan Atur Pengiriman & Cetak Massal (35 paket), TikTok segera mengirim 35 webhook
          // serentak sebelum PDF selesai diunduh — auto-mark dari webhook sebelumnya menyebabkan race condition
          // yang menimpa/menghapus status print batch aktif dan memicu double print!
          const upsertRes = await upsertTikTokOrdersIntoOpsHub(
            supabase,
            fresh.store,
            detailRes.orders,
            { skipAutoMarkSellerCenterPrint: true }
          );
          invalidateServerCache('seller-center:');
          invalidateServerCache('resi:');
          invalidateServerCache('dashboard:');
          invalidateServerCache('paket-rekap:');
          invalidateServerCache('fulfillment:');
          itemsProcessed = Math.max(1, upsertRes.orders_upserted + upsertRes.shipments_upserted);
          const autoStock = await applyWebhookOrderStockDeductionAndSync(supabase, {
            sourceStore: fresh.store,
            orderNo: orderId,
            isCancelledEvent: eventType === 11,
          });
          const stockSyncSuffix =
            autoStock.deducted_variants > 0
              ? ` | Auto-Sync Stok: -${autoStock.deducted_variants} varian, push ${autoStock.cross_channel_pushed} SKU ke channel lain.`
              : autoStock.restored_variants > 0
                ? ` | Auto-Restore Batal: +${autoStock.restored_variants} varian, push ${autoStock.cross_channel_pushed} SKU ke channel lain.`
                : '';
          syncNote = `Webhook type ${eventType} order ${orderId}: ${upsertRes.orders_upserted} order & ${upsertRes.shipments_upserted} resi tersinkron real-time.${stockSyncSuffix}`;
        }
      }
    }

    await supabase.from('marketplace_sync_logs').insert({
      store_id: matchedStore?.id ?? null,
      store_name: matchedStore?.store_name ?? (shopId ? `TikTok #${shopId}` : 'TikTok Shop'),
      channel: 'tiktok',
      sync_type: 'webhook',
      direction: 'inbound',
      status: 'success',
      items_processed: itemsProcessed,
      message: syncNote,
      payload,
    });
  } catch {
    // Kembalikan 200 OK agar TikTok tidak mengulang push terus-menerus
  }

  return NextResponse.json({ ok: true, received: true });
}
