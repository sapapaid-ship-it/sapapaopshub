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

export async function GET() {
  return NextResponse.json({ ok: true, service: 'shopee-webhook' });
}

export async function HEAD() {
  return new NextResponse(null, { status: 200 });
}

export async function POST(req: NextRequest) {
  const rawBody = await req.text();
  const signature = req.headers.get('authorization') || '';

  let payload: Record<string, unknown> = {};
  if (rawBody.trim()) {
    try {
      payload = JSON.parse(rawBody) as Record<string, unknown>;
    } catch {
      return NextResponse.json({ ok: false, error: 'Invalid JSON body' }, { status: 400 });
    }
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, received: true });
  }

  const shopId = payload.shop_id ? String(payload.shop_id).trim() : null;
  const eventCodeNum = payload.code !== undefined ? Number(payload.code) : -1;
  const eventCode = payload.code !== undefined ? String(payload.code) : 'unknown';
  const isReadOnlyVerifyPing =
    eventCodeNum === 0 ||
    (!rawBody.trim() && !shopId) ||
    (eventCodeNum === -1 && !shopId && Object.keys(payload).length === 0);
  const webhookUrls = buildWebhookUrlCandidates(req);

  // 1. Kumpulkan semua kandidat signing key Shopee:
  //    - `SHOPEE_PUSH_PARTNER_KEY` (kunci khusus Push Mechanism di app_settings / env)
  //    - `app_secret` toko terkait / seluruh toko Shopee (`Live API Partner Key`)
  //    - `process.env.SHOPEE_PARTNER_KEY`
  const [{ data: pushKeyRow }, { data: shopeeStores }] = await Promise.all([
    supabase
      .from('app_settings')
      .select('value')
      .eq('key', 'SHOPEE_PUSH_PARTNER_KEY')
      .maybeSingle(),
    supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'shopee')
      .limit(10),
  ]);

  const storesList = (shopeeStores ?? []) as MarketplaceStoreRecord[];
  let matchedStore: MarketplaceStoreRecord | null = shopId
    ? storesList.find((s) => String(s.shop_id || '').trim() === shopId) ?? null
    : null;

  const candidateKeys = Array.from(
    new Set(
      [
        pushKeyRow?.value ? String(pushKeyRow.value).trim() : '',
        process.env.SHOPEE_PUSH_PARTNER_KEY?.trim() || '',
        matchedStore?.app_secret?.trim() || '',
        ...storesList.map((s) => String(s.app_secret || '').trim()),
        process.env.SHOPEE_PARTNER_KEY?.trim() || '',
      ].filter(Boolean)
    )
  );

  let signatureVerified = false;
  if (signature) {
    for (const key of candidateKeys) {
      if (
        verifyShopeeWebhookSignatureCandidates({
          webhookUrls,
          rawBody,
          partnerKey: key,
          receivedSignature: signature,
        })
      ) {
        signatureVerified = true;
        if (!matchedStore) {
          matchedStore =
            storesList.find((s) => s.app_secret && s.app_secret.trim() === key) ??
            storesList.find((s) => s.status === 'connected') ??
            null;
        }
        break;
      }
    }
  }

  // Shopee Push Mechanism "Verify" & "Deployment Service Area Verify" mengirim ping read-only (`code: 0` / kosong).
  // Izinkan respons 200 OK khusus untuk ping read-only ini (0 mutasi DB), namun WAJIB 401 untuk semua event nyata tanpa HMAC valid!
  if (!signatureVerified) {
    if (isReadOnlyVerifyPing) {
      return NextResponse.json({
        ok: true,
        received: true,
        verify_ping: true,
        hmac_verified: false,
      });
    }
    return NextResponse.json(
      { ok: false, error: 'Invalid or unconfigured Shopee webhook HMAC signature.' },
      { status: 401 }
    );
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
      // code 3 = Order Status Update, code 4 = Tracking No Push,
      // code 15 = Shipping Document Status Push (label siap cetak, BUKAN batal/retur!),
      // code 29 = Return Updates Push
      const rawPushStatus = String(dataObj.status || dataObj.order_status || '').toUpperCase();
      const isCancelledPush =
        rawPushStatus === 'CANCELLED' ||
        rawPushStatus === 'IN_CANCEL' ||
        rawPushStatus === 'TO_RETURN' ||
        eventCodeNum === 29;
      const parts: string[] = [];

      if (orderSn && eventCodeNum !== 15) {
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
      } else if (eventCodeNum === 15) {
        parts.push(
          `Webhook Shopee code 15 (Shipping Document Ready)${orderSn ? ` order ${orderSn}` : ''}.`
        );
      }

      // Sinkronkan tabel `returns` langsung bila menerima event Retur (code 29) atau status TO_RETURN
      if (eventCodeNum === 29 || rawPushStatus === 'TO_RETURN') {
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
