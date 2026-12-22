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
import { invalidateServerCache } from '@/lib/server-ttl-cache';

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

  // Cari toko TikTok yang cocok (berdasarkan shop_id, atau fallback 1 toko TikTok connected untuk custom app 1:1)
  let matchedStore: MarketplaceStoreRecord | null = null;
  if (shopId) {
    const { data } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'tiktok')
      .eq('shop_id', shopId)
      .maybeSingle();
    matchedStore = (data as MarketplaceStoreRecord | null) ?? null;
  }
  if (!matchedStore) {
    const { data: ttStores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'tiktok')
      .not('app_secret', 'is', null)
      .limit(5);
    for (const candidate of (ttStores ?? []) as MarketplaceStoreRecord[]) {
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

    if (
      matchedStore &&
      matchedStore.auto_sync_orders &&
      matchedStore.status === 'connected' &&
      orderId &&
      [1, 4, 11].includes(eventType)
    ) {
      const fresh = await ensureFreshTikTokStore(supabase, matchedStore);
      if (fresh.ok) {
        const detailRes = await fetchTikTokOrderDetail({
          store: fresh.store,
          orderIds: [orderId],
        });
        if (detailRes.ok && detailRes.orders.length > 0) {
          const upsertRes = await upsertTikTokOrdersIntoOpsHub(
            supabase,
            fresh.store,
            detailRes.orders
          );
          invalidateServerCache();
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
