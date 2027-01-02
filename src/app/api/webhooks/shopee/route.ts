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
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { canonicalizeTrackingForCourier } from '@/lib/tracking-utils';
import { detectCourier } from '@/lib/courier-detector';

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

  // 1. Cache signing keys & daftar toko Shopee 60 detik agar ratusan push massal tidak menghantam DB!
  const { pushKeyVal, storesList } = await getOrComputeCached(
    'webhook:shopee:auth-ctx',
    60_000,
    async () => {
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
      return {
        pushKeyVal: pushKeyRow?.value ? String(pushKeyRow.value).trim() : '',
        storesList: (shopeeStores ?? []) as MarketplaceStoreRecord[],
      };
    }
  );

  let matchedStore: MarketplaceStoreRecord | null = shopId
    ? storesList.find((s) => String(s.shop_id || '').trim() === shopId) ?? null
    : null;

  const candidateKeys = Array.from(
    new Set(
      [
        pushKeyVal,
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

  // FAST NO-OP untuk code 15 (Shipping Document Ready):
  // Saat cetak massal 75-150 paket, Shopee menembak 75-150 event code 15 secara bersamaan.
  // Event ini tidak mengubah status pesanan/stok -> balas 200 OK instan (0 query DB & 0 hapus cache)!
  if (eventCodeNum === 15) {
    return NextResponse.json({ ok: true, received: true, skipped_noop: 'code_15' });
  }

  // 2. Proses event Push Mechanism Shopee secara ringan & anti-badai DB
  let syncNote = `Webhook Shopee diterima (event code: ${eventCode})`;
  let itemsProcessed = 1;
  let shouldWriteSyncLog = true;

  try {
    const dataObj = (payload.data ?? {}) as Record<string, unknown>;
    const orderSn = String(dataObj.ordersn || dataObj.order_sn || '').trim();
    const pushedTrackingNo = String(
      dataObj.tracking_no || dataObj.tracking_number || ''
    ).trim();

    if (eventCodeNum === 0) {
      syncNote = 'Shopee Push Mechanism verification ping diterima & tervalidasi HMAC.';
    } else if (eventCodeNum === 2 && matchedStore) {
      await supabase
        .from('marketplace_stores')
        .update({
          status: 'disconnected',
          last_sync_note: 'Otorisasi toko Shopee dicabut dari Seller Center (Webhook code 2).',
          updated_at: new Date().toISOString(),
        })
        .eq('id', matchedStore.id);
      invalidateServerCache('webhook:shopee:');
      syncNote = `Shop Deauthorization diterima untuk toko ${matchedStore.store_name}.`;
    } else if (
      matchedStore &&
      matchedStore.auto_sync_orders &&
      matchedStore.status === 'connected' &&
      [3, 4, 29].includes(eventCodeNum)
    ) {
      const rawPushStatus = String(dataObj.status || dataObj.order_status || '').toUpperCase();
      // Hanya CANCELLED final yang boleh auto-restore stok sebelum kirim!
      // TO_RETURN (pengajuan retur, barang belum balik) & IN_CANCEL (belum disetujui) TIDAK boleh auto-restore prematur!
      const isFinalCancelledPush = rawPushStatus === 'CANCELLED';
      const isReturnOrPendingCancel =
        rawPushStatus === 'IN_CANCEL' ||
        rawPushStatus === 'TO_RETURN' ||
        eventCodeNum === 29;

      // FAST PATH #1: code 4 (Tracking No Push) — ditembak massal 50-100x saat Atur Pengiriman!
      // Jika order sudah ada di `shipments`, cukup 1 query UPDATE tracking_no (~15ms, 0 scan katalog, 0 hapus cache)!
      if (eventCodeNum === 4 && orderSn && pushedTrackingNo) {
        const cleanTrk = canonicalizeTrackingForCourier(pushedTrackingNo);
        const { data: existingShip } = await supabase
          .from('shipments')
          .select('id, tracking_no, courier')
          .eq('order_no', orderSn)
          .eq('channel', 'shopee')
          .limit(1)
          .maybeSingle();

        if (existingShip) {
          const detCourier = detectCourier(cleanTrk);
          const curCourier = String(existingShip.courier || '').trim();
          const patch: Record<string, unknown> = {};
          if (cleanTrk && existingShip.tracking_no !== cleanTrk) {
            patch.tracking_no = cleanTrk;
          }
          // Jangan pernah menimpa kurir 'Instant' menjadi 'ID Express' saat Shopee push resi awal ID26... pada SPX Instant!
          const shouldUpdateCourier =
            detCourier &&
            detCourier !== 'Lainnya' &&
            curCourier !== detCourier &&
            !(curCourier === 'Instant' && detCourier === 'ID Express');
          if (shouldUpdateCourier) {
            patch.courier = detCourier;
          }
          if (Object.keys(patch).length > 0) {
            await supabase.from('shipments').update(patch).eq('id', existingShip.id);
            invalidateServerCache('seller-center:');
            invalidateServerCache('dashboard:');
            invalidateServerCache('resi:');
            invalidateServerCache('fulfillment:');
          }
          shouldWriteSyncLog = false;
          return NextResponse.json({ ok: true, received: true, fast_path: 'code_4_tracking_update' });
        }
      }

      // FAST PATH #2: code 3 (Order Status Update) untuk transisi status rutin pada order yang SUDAH ada di DB
      // (PROCESSED saat Atur Pengiriman massal, SHIPPED saat kurir pickup, COMPLETED saat diterima).
      // PENTING: Jika order sebelumnya sempat `cancelled` atau ditandai `IN_CANCEL` (pembeli mencabut pembatalan!),
      // JANGAN pakai fast path — jatuhkan ke FULL PATH agar status order, resi, biaya Escrow & antrean retur pulih total!
      if (
        eventCodeNum === 3 &&
        orderSn &&
        ['PROCESSED', 'SHIPPED', 'TO_CONFIRM_RECEIVE', 'COMPLETED'].includes(rawPushStatus)
      ) {
        const { data: existingShip } = await supabase
          .from('shipments')
          .select('id, delivery_status, tracking_no, courier_last_status, is_pinned, issue_tag')
          .eq('order_no', orderSn)
          .eq('channel', 'shopee')
          .limit(1)
          .maybeSingle();

        const wasCancelledOrInCancel = Boolean(
          existingShip &&
            (existingShip.delivery_status === 'cancelled' ||
              /^(IN_CANCEL|CANCELLED)/i.test(String(existingShip.courier_last_status || '').trim()) ||
              (existingShip.is_pinned &&
                /batal|in_cancel|cancel/i.test(String(existingShip.issue_tag || ''))))
        );

        if (existingShip && !wasCancelledOrInCancel) {
          if (rawPushStatus === 'PROCESSED') {
            shouldWriteSyncLog = false;
            return NextResponse.json({ ok: true, received: true, fast_path: 'code_3_processed_noop' });
          }
          const targetDelivery = rawPushStatus === 'COMPLETED' ? 'delivered' : 'shipped';
          const nextCourierStatus = `Shopee ${rawPushStatus}`;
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
          shouldWriteSyncLog = false;
          return NextResponse.json({ ok: true, received: true, fast_path: `code_3_${targetDelivery}` });
        }
      }

      // FULL PATH: Pesanan BARU (`READY_TO_SHIP`), PEMBATALAN (`CANCELLED`/`IN_CANCEL`), atau RETUR (`TO_RETURN`/code 29)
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
          const autoStock = isReturnOrPendingCancel
            ? { deducted_variants: 0, restored_variants: 0, cross_channel_pushed: 0 }
            : await applyWebhookOrderStockDeductionAndSync(supabase, {
                sourceStore: matchedStore,
                orderNo: orderSn,
                isCancelledEvent: isFinalCancelledPush,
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
      invalidateServerCache('dashboard:');
      invalidateServerCache('resi:');
    }

    if (shouldWriteSyncLog) {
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
    }
  } catch {
    // Pastikan Shopee selalu menerima 200 OK agar tidak mengulang push terus-menerus
  }

  return NextResponse.json({ ok: true, received: true });
}
