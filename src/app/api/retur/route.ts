import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission, requireRole } from '@/lib/auth';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import {
  approveTikTokReturn,
  confirmShopeeReturn,
  disputeShopeeReturn,
  fetchShopeeReturnListPage,
  fetchTikTokReturnsPage,
  MarketplaceStoreRecord,
  rejectTikTokReturn,
} from '@/lib/marketplace-connectors';
import { ensureFreshShopeeStore } from '@/lib/shopee-order-sync';
import { ensureFreshTikTokStore } from '@/lib/tiktok-order-sync';
import { logActivity } from '@/lib/activity-logger';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export type ReturnCategory = 'return_refund' | 'refund_only' | 'failed_delivery' | 'replacement';

export interface UnifiedReturnProduct {
  name: string;
  sku: string;
  variant: string;
  qty: number;
  image_url: string | null;
  refund_amount: number;
}

export interface UnifiedReturnItem {
  id: string;
  channel: 'tiktok' | 'shopee';
  store_id: string;
  store_name: string;
  return_id: string;
  order_no: string;
  return_type: string;
  return_category: ReturnCategory;
  raw_status: string;
  raw_status_label: string;
  status_bucket: 'action_needed' | 'in_transit' | 'completed' | 'disputed_rejected';
  status_label: string;
  should_exclude_revenue: boolean;
  can_approve: boolean;
  can_reject: boolean;
  suggested_tiktok_approve?: 'APPROVE_REFUND' | 'APPROVE_RETURN' | 'APPROVE_RECEIVED_PACKAGE';
  suggested_tiktok_reject?: 'REJECT_REFUND' | 'REJECT_RETURN' | 'REJECT_RECEIVED_PACKAGE';
  buyer_username: string;
  reason: string;
  text_reason: string;
  refund_amount: number;
  tracking_number: string | null;
  courier: string | null;
  create_time: string;
  update_time: string;
  due_date: string | null;
  evidence_images: string[];
  evidence_videos: Array<{ thumbnail_url?: string; video_url: string }>;
  dispute_notes: string[];
  items: UnifiedReturnProduct[];
  // Cross-check DB & Stasiun Gudang
  db_order_status: string | null;
  db_synced: boolean;
  warehouse_arrival: 'belum_datang' | 'sudah_datang' | 'tidak_datang_klaim' | null;
}

const RAW_STATUS_LABELS: Record<string, string> = {
  // TikTok Shop
  RETURN_OR_REFUND_REQUEST_PENDING: 'Perlu Respon Seller',
  REPLACEMENT_REQUEST_PENDING: 'Tukar Barang · Perlu Respon',
  AWAITING_BUYER_SHIP: 'Menunggu Pembeli Kirim',
  BUYER_SHIPPED_ITEM: 'Paket Retur Dalam Perjalanan',
  RETURN_OR_REFUND_REQUEST_COMPLETE: 'Refund / Retur Selesai',
  REFUND_OR_RETURN_REQUEST_COMPLETE: 'Refund / Retur Selesai',
  REPLACEMENT_REQUEST_COMPLETE: 'Tukar Barang Selesai',
  RETURN_OR_REFUND_REQUEST_CANCEL: 'Dibatalkan Pembeli',
  REFUND_OR_RETURN_REQUEST_REJECT: 'Ditolak Seller',
  // Shopee
  REQUESTED: 'Perlu Respon Seller',
  ACCEPTED: 'Disetujui · Proses Retur',
  PROCESSING: 'Diproses Shopee',
  SELLER_DISPUTE: 'Sengketa Seller',
  JUDGING: 'Ditinjau Shopee (Banding)',
  REFUND_PAID: 'Dana Refund Cair',
  CLOSED: 'Selesai / Ditutup',
  CANCELLED: 'Dibatalkan',
  // Cross-check Kurir RTS
  FAILED_DELIVERY_RTS: 'Pengiriman Gagal / RTS Kurir',
};

function labelForRawStatus(rawStatus: string): string {
  const key = rawStatus.toUpperCase();
  return RAW_STATUS_LABELS[key] || key.replace(/_/g, ' ');
}

function toIsoFromEpoch(v: unknown): string {
  const n = Number(v || 0);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString();
  const ms = n > 1e12 ? n : n * 1000;
  return new Date(ms).toISOString();
}

function classifyShopeeReturn(rawStatus: string): {
  bucket: UnifiedReturnItem['status_bucket'];
  label: string;
  canApprove: boolean;
  canReject: boolean;
  excludeRevenue: boolean;
} {
  const s = rawStatus.toUpperCase();
  if (s === 'REQUESTED') {
    return { bucket: 'action_needed', label: 'Perlu Respon Seller', canApprove: true, canReject: true, excludeRevenue: false };
  }
  if (s === 'SELLER_DISPUTE' || s === 'JUDGING') {
    return { bucket: 'disputed_rejected', label: s === 'SELLER_DISPUTE' ? 'Sengketa Seller' : 'Ditinjau Shopee', canApprove: false, canReject: false, excludeRevenue: false };
  }
  if (s === 'PROCESSING' || s === 'ACCEPTED') {
    return { bucket: 'in_transit', label: s === 'ACCEPTED' ? 'Disetujui · Proses Retur' : 'Diproses Shopee', canApprove: false, canReject: false, excludeRevenue: s === 'ACCEPTED' };
  }
  if (s === 'REFUND_PAID' || s === 'CLOSED') {
    return { bucket: 'completed', label: s === 'REFUND_PAID' ? 'Dana Refund Cair' : 'Selesai / Ditutup', canApprove: false, canReject: false, excludeRevenue: true };
  }
  if (s === 'CANCELLED') {
    return { bucket: 'disputed_rejected', label: 'Dibatalkan', canApprove: false, canReject: false, excludeRevenue: false };
  }
  return { bucket: 'in_transit', label: labelForRawStatus(s), canApprove: false, canReject: false, excludeRevenue: false };
}

function classifyTikTokReturn(rawStatus: string, returnType: string): {
  bucket: UnifiedReturnItem['status_bucket'];
  label: string;
  canApprove: boolean;
  canReject: boolean;
  excludeRevenue: boolean;
  approveDec?: 'APPROVE_REFUND' | 'APPROVE_RETURN' | 'APPROVE_RECEIVED_PACKAGE';
  rejectDec?: 'REJECT_REFUND' | 'REJECT_RETURN' | 'REJECT_RECEIVED_PACKAGE';
} {
  const s = rawStatus.toUpperCase();
  const isRefundOnly = returnType.toUpperCase().includes('REFUND') && !returnType.toUpperCase().includes('RETURN');
  if (s === 'RETURN_OR_REFUND_REQUEST_PENDING' || s === 'REPLACEMENT_REQUEST_PENDING') {
    return {
      bucket: 'action_needed',
      label: s === 'REPLACEMENT_REQUEST_PENDING' ? 'Tukar Barang · Perlu Respon' : 'Perlu Respon Seller',
      canApprove: true,
      canReject: true,
      excludeRevenue: false,
      approveDec: isRefundOnly ? 'APPROVE_REFUND' : 'APPROVE_RETURN',
      rejectDec: isRefundOnly ? 'REJECT_REFUND' : 'REJECT_RETURN',
    };
  }
  if (s === 'AWAITING_BUYER_SHIP' || s === 'BUYER_SHIPPED_ITEM') {
    return {
      bucket: 'in_transit',
      label: s === 'AWAITING_BUYER_SHIP' ? 'Menunggu Pembeli Kirim' : 'Paket Retur Dalam Perjalanan',
      canApprove: s === 'BUYER_SHIPPED_ITEM',
      canReject: s === 'BUYER_SHIPPED_ITEM',
      excludeRevenue: true,
      approveDec: 'APPROVE_RECEIVED_PACKAGE',
      rejectDec: 'REJECT_RECEIVED_PACKAGE',
    };
  }
  if (
    s === 'RETURN_OR_REFUND_REQUEST_COMPLETE' ||
    s === 'REFUND_OR_RETURN_REQUEST_COMPLETE' ||
    s === 'REPLACEMENT_REQUEST_COMPLETE'
  ) {
    return {
      bucket: 'completed',
      label: s === 'REPLACEMENT_REQUEST_COMPLETE' ? 'Tukar Barang Selesai' : 'Refund / Retur Selesai',
      canApprove: false,
      canReject: false,
      excludeRevenue: s !== 'REPLACEMENT_REQUEST_COMPLETE',
    };
  }
  if (s.includes('REJECT') || s.includes('CANCEL') || s.includes('DISPUTE') || s.includes('ARBITRATION')) {
    return {
      bucket: 'disputed_rejected',
      label: s.includes('CANCEL') ? 'Dibatalkan Pembeli' : s.includes('REJECT') ? 'Ditolak Seller' : 'Banding / Arbitrase',
      canApprove: false,
      canReject: false,
      excludeRevenue: false,
    };
  }
  return { bucket: 'in_transit', label: labelForRawStatus(s), canApprove: false, canReject: false, excludeRevenue: false };
}

function classifyCategory(channel: 'tiktok' | 'shopee', returnType: string): ReturnCategory {
  const t = returnType.toUpperCase();
  if (t === 'FAILED_DELIVERY_RTS') return 'failed_delivery';
  if (t.includes('REPLACE') || t.includes('EXCHANGE')) return 'replacement';
  if (t === 'REFUND' || t === 'REFUND_ONLY') return 'refund_only';
  if (channel === 'shopee' && t === 'REFUND_ONLY') return 'refund_only';
  return 'return_refund';
}

async function fetchUnifiedReturnsAndRts(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  days: number
) {
  const { data: rawStores } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('status', 'connected')
    .in('channel', ['shopee', 'tiktok']);

  const stores = (rawStores ?? []) as MarketplaceStoreRecord[];
  const nowSec = Math.floor(Date.now() / 1000);
  const cutoffIso = new Date((nowSec - days * 86400) * 1000).toISOString();
  const items: UnifiedReturnItem[] = [];
  const storeDiagnostics: Array<{ store_id: string; store_name: string; channel: string; ok: boolean; count: number; error?: string }> = [];

  await Promise.all(
    stores.map(async (rawStore) => {
      if (rawStore.channel === 'shopee') {
        try {
          const fresh = await ensureFreshShopeeStore(supabase, rawStore);
          if (!fresh.ok || !fresh.store) {
            storeDiagnostics.push({ store_id: rawStore.id, store_name: rawStore.store_name, channel: 'shopee', ok: false, count: 0, error: fresh.error || 'Token Shopee gagal di-refresh' });
            return;
          }
          const store = fresh.store;
          const seenSn = new Set<string>();
          const windows: Array<[number, number]> = [];
          let cursorEnd = nowSec;
          let remaining = days;
          while (remaining > 0) {
            const span = Math.min(14, remaining);
            const cursorStart = cursorEnd - span * 86400;
            windows.push([cursorStart, cursorEnd]);
            cursorEnd = cursorStart;
            remaining -= span;
          }
          let shopeeCount = 0;
          let lastErr: string | undefined;
          for (const [wFrom, wTo] of windows) {
            for (let pageNo = 0; pageNo < 4; pageNo += 1) {
              const res = await fetchShopeeReturnListPage({
                store,
                createTimeFrom: wFrom,
                createTimeTo: wTo,
                pageNo,
                pageSize: 50,
              });
              if (!res.ok) {
                lastErr = res.error;
                break;
              }
              for (const r of res.returns) {
                const sn = String(r.return_sn || '').trim();
                if (!sn || seenSn.has(sn)) continue;
                seenSn.add(sn);
                shopeeCount += 1;
                const rawStatus = String(r.status || 'UNKNOWN').toUpperCase();
                const cls = classifyShopeeReturn(rawStatus);
                const userObj = (r.user as Record<string, unknown> | undefined) || {};
                const rawItems = Array.isArray(r.item) ? (r.item as Array<Record<string, unknown>>) : [];
                const products: UnifiedReturnProduct[] = rawItems.map((it) => ({
                  name: String(it.name || 'Produk Shopee'),
                  sku: String(it.item_sku || it.model_sku || '-'),
                  variant: String(it.model_sku || ''),
                  qty: Math.max(1, Number(it.amount || 1)),
                  image_url: Array.isArray(it.images) && it.images[0] ? String(it.images[0]) : null,
                  refund_amount: Number(it.refund_amount || it.item_price || 0),
                }));
                const imgs = Array.isArray(r.image) ? r.image.map(String).filter(Boolean) : [];
                const vids = Array.isArray(r.buyer_videos)
                  ? (r.buyer_videos as Array<{ thumbnail_url?: string; video_url?: string }>)
                      .filter((v) => v.video_url)
                      .map((v) => ({ thumbnail_url: v.thumbnail_url, video_url: String(v.video_url) }))
                  : [];
                const dispNotes = Array.isArray(r.dispute_text_reason)
                  ? r.dispute_text_reason.map(String).filter(Boolean)
                  : [];
                const rType = Boolean(r.needs_logistics) ? 'RETURN_AND_REFUND' : 'REFUND_ONLY';
                const itemSum = products.reduce((acc, p) => acc + p.refund_amount * p.qty, 0);
                const refundVal = Number(r.refund_amount || 0) || Number(r.amount_before_discount || 0) || itemSum;
                items.push({
                  id: `shopee:${sn}`,
                  channel: 'shopee',
                  store_id: store.id,
                  store_name: store.store_name,
                  return_id: sn,
                  order_no: String(r.order_sn || '-'),
                  return_type: rType,
                  return_category: classifyCategory('shopee', rType),
                  raw_status: rawStatus,
                  raw_status_label: labelForRawStatus(rawStatus),
                  status_bucket: cls.bucket,
                  status_label: cls.label,
                  should_exclude_revenue: cls.excludeRevenue,
                  can_approve: cls.canApprove,
                  can_reject: cls.canReject,
                  buyer_username: String(userObj.username || '-'),
                  reason: String(r.reason || '-').replace(/_/g, ' '),
                  text_reason: String(r.text_reason || ''),
                  refund_amount: refundVal,
                  tracking_number: r.tracking_number ? String(r.tracking_number) : null,
                  courier: r.logistics_status ? String(r.logistics_status) : null,
                  create_time: toIsoFromEpoch(r.create_time),
                  update_time: toIsoFromEpoch(r.update_time || r.create_time),
                  due_date: r.due_date ? toIsoFromEpoch(r.due_date) : null,
                  evidence_images: imgs,
                  evidence_videos: vids,
                  dispute_notes: dispNotes,
                  items: products,
                  db_order_status: null,
                  db_synced: true,
                  warehouse_arrival: null,
                });
              }
              if (!res.more) break;
            }
          }
          storeDiagnostics.push({
            store_id: store.id,
            store_name: store.store_name,
            channel: 'shopee',
            ok: shopeeCount > 0 || !lastErr,
            count: shopeeCount,
            error: lastErr,
          });
        } catch (e) {
          storeDiagnostics.push({
            store_id: rawStore.id,
            store_name: rawStore.store_name,
            channel: 'shopee',
            ok: false,
            count: 0,
            error: e instanceof Error ? e.message : 'Shopee return error',
          });
        }
      } else if (rawStore.channel === 'tiktok') {
        try {
          const fresh = await ensureFreshTikTokStore(supabase, rawStore);
          if (!fresh.ok || !fresh.store) {
            storeDiagnostics.push({ store_id: rawStore.id, store_name: rawStore.store_name, channel: 'tiktok', ok: false, count: 0, error: fresh.error || 'Token TikTok gagal di-refresh' });
            return;
          }
          const store = fresh.store;
          const createTimeGe = nowSec - days * 86400;
          let pageToken: string | undefined;
          const seenTikTok = new Set<string>();
          let ttCount = 0;
          let lastErr: string | undefined;
          for (let page = 0; page < 6; page += 1) {
            const res = await fetchTikTokReturnsPage({
              store,
              createTimeGe,
              pageSize: 50,
              pageToken,
            });
            if (!res.ok) {
              lastErr = res.error;
              break;
            }
            for (const r of res.returns) {
              const rid = String(r.return_id || '').trim();
              if (!rid || seenTikTok.has(rid)) continue;
              seenTikTok.add(rid);
              ttCount += 1;
              const rawStatus = String(r.return_status || r.status || 'UNKNOWN').toUpperCase();
              const rType = String(r.return_type || 'RETURN_AND_REFUND').toUpperCase();
              const cls = classifyTikTokReturn(rawStatus, rType);
              const refundObj = (r.refund_amount as Record<string, unknown> | undefined) || {};
              const refundTotal = Number(refundObj.refund_total || refundObj.refund_subtotal || 0);
              const lineItems = Array.isArray(r.return_line_items)
                ? (r.return_line_items as Array<Record<string, unknown>>)
                : [];
              const products: UnifiedReturnProduct[] = lineItems.map((li) => {
                const pImg = li.product_image as { url?: string } | undefined;
                const liRef = li.refund_amount as { refund_total?: string | number } | undefined;
                return {
                  name: String(li.product_name || 'Produk TikTok'),
                  sku: String(li.seller_sku || '-'),
                  variant: String(li.sku_name || ''),
                  qty: 1,
                  image_url: pImg?.url ? String(pImg.url) : null,
                  refund_amount: Number(liRef?.refund_total || 0),
                };
              });
              items.push({
                id: `tiktok:${rid}`,
                channel: 'tiktok',
                store_id: store.id,
                store_name: store.store_name,
                return_id: rid,
                order_no: String(r.order_id || '-'),
                return_type: rType,
                return_category: classifyCategory('tiktok', rType),
                raw_status: rawStatus,
                raw_status_label: labelForRawStatus(rawStatus),
                status_bucket: cls.bucket,
                status_label: cls.label,
                should_exclude_revenue: cls.excludeRevenue,
                can_approve: cls.canApprove,
                can_reject: cls.canReject,
                suggested_tiktok_approve: cls.approveDec,
                suggested_tiktok_reject: cls.rejectDec,
                buyer_username:
                  String(r.role || '').toUpperCase() === 'SELLER'
                    ? 'Diajukan Seller (TikTok)'
                    : 'Pembeli TikTok',
                reason: String(r.return_reason_text || r.return_reason || '-').replace(/_/g, ' '),
                text_reason: String(r.return_reason_text || ''),
                refund_amount: refundTotal,
                tracking_number: r.return_tracking_number ? String(r.return_tracking_number) : null,
                courier: r.return_provider_name ? String(r.return_provider_name) : null,
                create_time: toIsoFromEpoch(r.create_time),
                update_time: toIsoFromEpoch(r.update_time || r.create_time),
                due_date:
                  r.seller_next_action_response &&
                  Array.isArray(r.seller_next_action_response) &&
                  (r.seller_next_action_response[0] as { deadline?: number })?.deadline
                    ? toIsoFromEpoch((r.seller_next_action_response[0] as { deadline?: number }).deadline)
                    : null,
                evidence_images: [],
                evidence_videos: [],
                dispute_notes: [],
                items: products,
                db_order_status: null,
                db_synced: true,
                warehouse_arrival: null,
              });
            }
            if (!res.nextPageToken) break;
            pageToken = res.nextPageToken;
          }
          storeDiagnostics.push({
            store_id: store.id,
            store_name: store.store_name,
            channel: 'tiktok',
            ok: ttCount > 0 || !lastErr,
            count: ttCount,
            error: lastErr,
          });
        } catch (e) {
          storeDiagnostics.push({
            store_id: rawStore.id,
            store_name: rawStore.store_name,
            channel: 'tiktok',
            ok: false,
            count: 0,
            error: e instanceof Error ? e.message : 'TikTok return error',
          });
        }
      }
    })
  );

  // 2. CROSS-CHECK PENGIRIMAN GAGAL / RTS KURIR dari tabel `returns` (`return_kind = 'pengiriman_gagal'`)
  //    + fallback `shipments` (`delivery_status = 'returned'`) agar halaman `/retur` 100% sinkron dengan `/resi`!
  const existingOrderNos = new Set(items.map((i) => i.order_no).filter((x) => x && x !== '-'));
  const [{ data: rtsShips }, { data: failedReturnRows }] = await Promise.all([
    supabase
      .from('shipments')
      .select('tracking_no, order_no, channel, courier, courier_last_status, shipped_at, created_at, notes')
      .eq('delivery_status', 'returned')
      .in('channel', ['tiktok', 'shopee'])
      .gte('created_at', cutoffIso)
      .order('created_at', { ascending: false })
      .limit(500),
    supabase
      .from('returns')
      .select('return_no, order_no, channel, courier, original_tracking_no, return_tracking_no, reason, refund_amount, buyer_username, item_summary, sku, qty, arrival_status, created_at, arrived_at')
      .eq('return_kind', 'pengiriman_gagal')
      .in('channel', ['tiktok', 'shopee'])
      .gte('created_at', cutoffIso)
      .order('created_at', { ascending: false })
      .limit(1000),
  ]);

  const extraFailedReturns = (failedReturnRows ?? []).filter(
    (r) => r.order_no && !existingOrderNos.has(String(r.order_no))
  );
  const failedReturnOrdSet = new Set(extraFailedReturns.map((r) => String(r.order_no)));
  const extraRtsShips = (rtsShips ?? []).filter(
    (s) =>
      s.order_no &&
      !existingOrderNos.has(String(s.order_no)) &&
      !failedReturnOrdSet.has(String(s.order_no))
  );
  const allRelevantOrderNos = Array.from(
    new Set([
      ...items.map((i) => i.order_no).filter((x) => x && x !== '-'),
      ...extraFailedReturns.map((r) => String(r.order_no)),
      ...extraRtsShips.map((s) => String(s.order_no)),
    ])
  );

  // Tarik `orders` + `returns` (status fisik gudang) secara batch untuk cross-check 100% akurat
  const orderMap = new Map<
    string,
    { id: string; order_no: string; status: string; gross_amount: number; customer_name: string | null }
  >();
  const returnWhMap = new Map<string, 'belum_datang' | 'sudah_datang' | 'tidak_datang_klaim'>();

  for (let i = 0; i < allRelevantOrderNos.length; i += 120) {
    const chunk = allRelevantOrderNos.slice(i, i + 120);
    const [ordRes, whRes] = await Promise.all([
      supabase
        .from('orders')
        .select('id, order_no, status, gross_amount, customer_name')
        .in('order_no', chunk),
      supabase
        .from('returns')
        .select('order_no, arrival_status')
        .in('order_no', chunk),
    ]);
    for (const o of ordRes.data ?? []) {
      orderMap.set(String(o.order_no), {
        id: String(o.id),
        order_no: String(o.order_no),
        status: String(o.status || 'completed'),
        gross_amount: Number(o.gross_amount || 0),
        customer_name: o.customer_name ? String(o.customer_name) : null,
      });
    }
    for (const w of whRes.data ?? []) {
      const arr = String(w.arrival_status || '');
      if (arr === 'belum_datang' || arr === 'sudah_datang' || arr === 'tidak_datang_klaim') {
        returnWhMap.set(String(w.order_no), arr);
      }
    }
  }

  // Tambahkan paket Pengiriman Gagal dari tabel `returns` (`return_kind = 'pengiriman_gagal'`)
  const seenRtsOrd = new Set<string>();
  for (const r of extraFailedReturns) {
    const ono = String(r.order_no || '').trim();
    if (!ono || seenRtsOrd.has(ono)) continue;
    seenRtsOrd.add(ono);
    const ch = String(r.channel || 'tiktok').toLowerCase() === 'shopee' ? 'shopee' : 'tiktok';
    const ord = orderMap.get(ono);
    const storeName = stores.find((st) => st.channel === ch)?.store_name || ch.toUpperCase();
    const arrived = String(r.arrival_status || '') === 'sudah_datang';
    const trk = String(r.original_tracking_no || r.return_tracking_no || '').trim() || null;
    items.push({
      id: `rts:${ch}:${ono}`,
      channel: ch,
      store_id: stores.find((st) => st.channel === ch)?.id || '',
      store_name: storeName,
      return_id: String(r.return_no || `RTS-${ono.slice(-10)}`),
      order_no: ono,
      return_type: 'FAILED_DELIVERY_RTS',
      return_category: 'failed_delivery',
      raw_status: 'FAILED_DELIVERY_RTS',
      raw_status_label: 'Pengiriman Gagal / RTS Kurir',
      status_bucket: arrived ? 'completed' : 'in_transit',
      status_label: arrived ? 'Sudah Diterima Gudang' : 'Pengiriman Gagal / RTS',
      should_exclude_revenue: true,
      can_approve: false,
      can_reject: false,
      buyer_username: String(r.buyer_username || ord?.customer_name || `Pembeli ${ch === 'shopee' ? 'Shopee' : 'TikTok'}`),
      reason: 'Pengiriman Gagal / Retur Kurir (RTS)',
      text_reason: String(r.reason || 'Paket gagal antar dan dikembalikan kurir ke pengirim'),
      refund_amount: Number(r.refund_amount || ord?.gross_amount || 0),
      tracking_number: trk,
      courier: r.courier ? String(r.courier) : null,
      create_time: String(r.created_at || new Date().toISOString()),
      update_time: String(r.arrived_at || r.created_at || new Date().toISOString()),
      due_date: null,
      evidence_images: [],
      evidence_videos: [],
      dispute_notes: [],
      items: [
        {
          name: String(r.item_summary || `Paket Pengiriman Gagal (${String(r.courier || 'Kurir')})`),
          sku: String(r.sku || trk || '-'),
          variant: ord?.status ? `Status DB: ${ord.status}` : '',
          qty: Math.max(1, Number(r.qty || 1)),
          image_url: null,
          refund_amount: Number(r.refund_amount || ord?.gross_amount || 0),
        },
      ],
      db_order_status: ord?.status || null,
      db_synced: !ord || ord.status === 'cancelled' || ord.status === 'returned',
      warehouse_arrival:
        r.arrival_status === 'sudah_datang' ||
        r.arrival_status === 'belum_datang' ||
        r.arrival_status === 'tidak_datang_klaim'
          ? r.arrival_status
          : returnWhMap.get(ono) || null,
    });
  }

  // Tambahkan fallback paket Pengiriman Gagal / RTS kurir dari `shipments` yang belum masuk daftar
  for (const s of extraRtsShips) {
    const ono = String(s.order_no || '').trim();
    if (!ono || seenRtsOrd.has(ono)) continue;
    seenRtsOrd.add(ono);
    const ch = String(s.channel || 'tiktok').toLowerCase() === 'shopee' ? 'shopee' : 'tiktok';
    const ord = orderMap.get(ono);
    const storeName = stores.find((st) => st.channel === ch)?.store_name || ch.toUpperCase();
    items.push({
      id: `rts:${ch}:${ono}`,
      channel: ch,
      store_id: stores.find((st) => st.channel === ch)?.id || '',
      store_name: storeName,
      return_id: `RTS-${String(s.tracking_no || ono).slice(-10)}`,
      order_no: ono,
      return_type: 'FAILED_DELIVERY_RTS',
      return_category: 'failed_delivery',
      raw_status: 'FAILED_DELIVERY_RTS',
      raw_status_label: 'Pengiriman Gagal / RTS Kurir',
      status_bucket: 'in_transit',
      status_label: 'Pengiriman Gagal / RTS',
      should_exclude_revenue: true,
      can_approve: false,
      can_reject: false,
      buyer_username: ord?.customer_name || `Pembeli ${ch === 'shopee' ? 'Shopee' : 'TikTok'}`,
      reason: 'Pengiriman Gagal / Retur Kurir (RTS)',
      text_reason: s.courier_last_status ? `Status Kurir: ${String(s.courier_last_status)}` : String(s.notes || 'Paket gagal antar dan dikembalikan kurir ke pengirim'),
      refund_amount: ord?.gross_amount || 0,
      tracking_number: s.tracking_no ? String(s.tracking_no) : null,
      courier: s.courier ? String(s.courier) : null,
      create_time: String(s.shipped_at || s.created_at || new Date().toISOString()),
      update_time: String(s.created_at || new Date().toISOString()),
      due_date: null,
      evidence_images: [],
      evidence_videos: [],
      dispute_notes: [],
      items: [
        {
          name: `Paket Pengiriman Gagal (${String(s.courier || 'Kurir')})`,
          sku: String(s.tracking_no || '-'),
          variant: ord?.status ? `Status DB: ${ord.status}` : '',
          qty: 1,
          image_url: null,
          refund_amount: ord?.gross_amount || 0,
        },
      ],
      db_order_status: ord?.status || null,
      db_synced: !ord || ord.status === 'cancelled' || ord.status === 'returned',
      warehouse_arrival: returnWhMap.get(ono) || null,
    });
  }

  // Tempel hasil cross-check `orders.status` & `returns.arrival_status` ke seluruh item buyer return juga
  for (const it of items) {
    const ord = orderMap.get(it.order_no);
    if (ord) {
      it.db_order_status = ord.status;
      if (it.buyer_username === 'Pembeli TikTok' && ord.customer_name) {
        it.buyer_username = ord.customer_name;
      }
      // Jika seharusnya dipotong dari omzet (disetujui/perjalanan/selesai/RTS), DB harus `returned` atau `cancelled`
      it.db_synced = it.should_exclude_revenue
        ? ord.status === 'returned' || ord.status === 'cancelled'
        : true;
    } else {
      it.db_synced = true;
    }
    it.warehouse_arrival = returnWhMap.get(it.order_no) || it.warehouse_arrival || null;
  }

  items.sort((a, b) => Date.parse(b.create_time) - Date.parse(a.create_time));

  // Hitung facet status spesifik per marketplace + kategori pengembalian
  const facetMaps: Record<'tiktok' | 'shopee', Map<string, { code: string; label: string; count: number }>> = {
    tiktok: new Map(),
    shopee: new Map(),
  };
  for (const it of items) {
    const m = facetMaps[it.channel];
    const prev = m.get(it.raw_status);
    if (prev) prev.count += 1;
    else m.set(it.raw_status, { code: it.raw_status, label: it.raw_status_label, count: 1 });
  }

  const unsyncedItems = items.filter((i) => !i.db_synced && i.should_exclude_revenue);

  const summary = {
    total: items.length,
    action_needed: items.filter((i) => i.status_bucket === 'action_needed').length,
    in_transit: items.filter((i) => i.status_bucket === 'in_transit').length,
    completed: items.filter((i) => i.status_bucket === 'completed').length,
    disputed_rejected: items.filter((i) => i.status_bucket === 'disputed_rejected').length,
    total_refund_amount: items.reduce((s, i) => s + Number(i.refund_amount || 0), 0),
    tiktok_count: items.filter((i) => i.channel === 'tiktok').length,
    shopee_count: items.filter((i) => i.channel === 'shopee').length,
    category_counts: {
      return_refund: items.filter((i) => i.return_category === 'return_refund').length,
      refund_only: items.filter((i) => i.return_category === 'refund_only').length,
      failed_delivery: items.filter((i) => i.return_category === 'failed_delivery').length,
      replacement: items.filter((i) => i.return_category === 'replacement').length,
    },
    cross_check: {
      unsynced_count: unsyncedItems.length,
      unsynced_value: unsyncedItems.reduce((s, i) => s + Number(i.refund_amount || 0), 0),
      warehouse_arrived: items.filter((i) => i.warehouse_arrival === 'sudah_datang').length,
      warehouse_pending: items.filter((i) => i.warehouse_arrival === 'belum_datang').length,
    },
  };

  return {
    ok: true,
    days,
    stores: storeDiagnostics,
    summary,
    status_facets: {
      tiktok: Array.from(facetMaps.tiktok.values()).sort((a, b) => b.count - a.count),
      shopee: Array.from(facetMaps.shopee.values()).sort((a, b) => b.count - a.count),
    },
    items,
  };
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission('resi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  const canSeeFinance = auth.user.role === 'owner' || auth.user.role === 'viewer';
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      can_see_finance: canSeeFinance,
      can_act: auth.user.role === 'owner' || auth.user.role === 'admin_toko',
      days: 14,
      stores: [],
      status_facets: { tiktok: [], shopee: [] },
      summary: {
        total: 0,
        action_needed: 0,
        in_transit: 0,
        completed: 0,
        disputed_rejected: 0,
        total_refund_amount: 0,
        tiktok_count: 0,
        shopee_count: 0,
        category_counts: { return_refund: 0, refund_only: 0, failed_delivery: 0, replacement: 0 },
        cross_check: { unsynced_count: 0, unsynced_value: 0, warehouse_arrived: 0, warehouse_pending: 0 },
      },
      items: [],
    });
  }

  const sp = req.nextUrl.searchParams;
  const rawDays = Number(sp.get('days'));
  const days = Number.isFinite(rawDays) && rawDays >= 1 ? Math.min(30, Math.floor(rawDays)) : 14;
  const forceRefresh = sp.get('refresh') === '1';
  const cacheKey = `retur:live:v2:days:${days}`;
  if (forceRefresh) invalidateServerCache('retur:live:');

  const payload = await getOrComputeCached(cacheKey, 45_000, () =>
    fetchUnifiedReturnsAndRts(supabase, days)
  );

  const safeItems = canSeeFinance
    ? payload.items
    : payload.items.map((it) => ({
        ...it,
        refund_amount: 0,
        items: it.items.map((p) => ({ ...p, refund_amount: 0 })),
      }));
  const safeSummary = canSeeFinance
    ? payload.summary
    : {
        ...payload.summary,
        total_refund_amount: 0,
        cross_check: { ...payload.summary.cross_check, unsynced_value: 0 },
      };

  return NextResponse.json({
    ...payload,
    summary: safeSummary,
    items: safeItems,
    can_see_finance: canSeeFinance,
    can_act: auth.user.role === 'owner' || auth.user.role === 'admin_toko',
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_toko']);
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    channel?: 'tiktok' | 'shopee';
    store_id?: string;
    return_id?: string;
    action?: 'approve' | 'reject' | 'sync_to_db';
    days?: number;
    decision?: string;
    reason?: string;
    comment?: string;
    email?: string;
  };

  // Aksi Cross-Check Sync: perbarui `orders.status = 'returned'` & `shipments.delivery_status = 'returned'`
  // untuk semua paket Retur/Refund/Pengiriman Gagal yang sudah dikonfirmasi/berjalan/selesai agar Laba & Omzet 100% bersih!
  if (body.action === 'sync_to_db') {
    const rawDays = Number(body.days);
    const syncDays = Number.isFinite(rawDays) && rawDays >= 1 ? Math.min(30, Math.floor(rawDays)) : 30;
    const data = await fetchUnifiedReturnsAndRts(supabase, syncDays);
    const toMarkReturned = Array.from(
      new Set(
        data.items
          .filter((i) => i.should_exclude_revenue && !i.db_synced && i.order_no && i.order_no !== '-')
          .map((i) => i.order_no)
      )
    );

    let updatedOrders = 0;
    let updatedShipments = 0;
    for (let i = 0; i < toMarkReturned.length; i += 80) {
      const chunk = toMarkReturned.slice(i, i + 80);
      const [ordUpd, shipUpd] = await Promise.all([
        supabase
          .from('orders')
          .update({ status: 'returned' })
          .in('order_no', chunk)
          .eq('status', 'completed')
          .select('order_no'),
        supabase
          .from('shipments')
          .update({ delivery_status: 'returned' })
          .in('order_no', chunk)
          .neq('delivery_status', 'returned')
          .select('order_no'),
      ]);
      updatedOrders += (ordUpd.data ?? []).length;
      updatedShipments += (shipUpd.data ?? []).length;
    }

    invalidateServerCache('retur:live:');
    invalidateServerCache('orders:seller-center:');
    invalidateServerCache('dashboard:');
    invalidateServerCache('net-margin:');

    await logActivity(auth.user, {
      module: 'retur',
      action: 'SYNC_RETURNS_RTS_TO_ORDERS',
      target_id: `${updatedOrders}`,
      summary: `Cross-check sinkronisasi ${updatedOrders} pesanan Retur/Refund/Gagal Kirim (${syncDays}H) ke status returned (bersih dari omzet & laba)`,
    });

    return NextResponse.json({
      ok: true,
      synced_orders: updatedOrders,
      synced_shipments: updatedShipments,
      message:
        updatedOrders > 0
          ? `Berhasil menyinkronkan ${updatedOrders} pesanan Retur/Refund/Gagal Kirim ke status "returned" — Omzet & Laba kini 100% bersih!`
          : 'Seluruh pesanan Retur, Refund & Pengiriman Gagal sudah 100% sinkron dengan database Keuangan & Laba.',
    });
  }

  if (!body.channel || !body.store_id || !body.return_id || !body.action) {
    return NextResponse.json({ ok: false, error: 'Parameter channel, store_id, return_id, dan action wajib diisi.' }, { status: 400 });
  }

  const { data: rawStore } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('id', body.store_id)
    .eq('channel', body.channel)
    .maybeSingle();

  if (!rawStore) {
    return NextResponse.json({ ok: false, error: `Toko ${body.channel.toUpperCase()} tidak ditemukan.` }, { status: 404 });
  }

  const storeRec = rawStore as MarketplaceStoreRecord;
  let result: { ok: boolean; error?: string } = { ok: false, error: 'Aksi tidak dikenal.' };

  if (body.channel === 'shopee') {
    const fresh = await ensureFreshShopeeStore(supabase, storeRec);
    if (!fresh.ok || !fresh.store) {
      return NextResponse.json({ ok: false, error: fresh.error || 'Token Shopee gagal di-refresh.' }, { status: 400 });
    }
    if (body.action === 'approve') {
      result = await confirmShopeeReturn({ store: fresh.store, returnSn: body.return_id });
    } else {
      result = await disputeShopeeReturn({
        store: fresh.store,
        returnSn: body.return_id,
        email: body.email || 'sapapa.id@gmail.com',
        disputeReasonId: 1,
        disputeTextReason: body.comment || 'Produk yang dikirim sudah sesuai deskripsi dan lolos QC gudang.',
      });
    }
  } else if (body.channel === 'tiktok') {
    const fresh = await ensureFreshTikTokStore(supabase, storeRec);
    if (!fresh.ok || !fresh.store) {
      return NextResponse.json({ ok: false, error: fresh.error || 'Token TikTok gagal di-refresh.' }, { status: 400 });
    }
    if (body.action === 'approve') {
      const dec = (body.decision as 'APPROVE_REFUND' | 'APPROVE_RETURN' | 'APPROVE_RECEIVED_PACKAGE') || 'APPROVE_RETURN';
      result = await approveTikTokReturn({ store: fresh.store, returnId: body.return_id, decision: dec });
    } else {
      const dec = (body.decision as 'REJECT_REFUND' | 'REJECT_RETURN' | 'REJECT_RECEIVED_PACKAGE') || 'REJECT_RETURN';
      result = await rejectTikTokReturn({
        store: fresh.store,
        returnId: body.return_id,
        decision: dec,
        rejectReason: body.reason || 'seller_reject_apply_package_has_exceeded_service_sla',
        comment: body.comment || 'Produk sudah sesuai pesanan dan lolos QC gudang.',
      });
    }
  }

  if (!result.ok) {
    return NextResponse.json({ ok: false, error: result.error || 'Gagal memproses retur di marketplace.' }, { status: 400 });
  }

  invalidateServerCache('retur:live:');
  invalidateServerCache('orders:seller-center:');
  try {
    await supabase
      .from('returns')
      .update({
        status: body.action === 'approve' ? 'accepted' : 'rejected',
        updated_at: new Date().toISOString(),
      })
      .eq('return_no', body.return_id);
  } catch {
    // non-fatal
  }
  await logActivity(auth.user, {
    module: 'retur',
    action: body.action === 'approve' ? 'APPROVE_RETURN' : 'REJECT_RETURN',
    target_id: body.return_id,
    summary: `${body.action === 'approve' ? 'Setujui' : 'Tolak/Banding'} retur ${body.channel.toUpperCase()} #${body.return_id}`,
  });

  return NextResponse.json({ ok: true, message: `Retur #${body.return_id} berhasil diproses di ${body.channel.toUpperCase()}.` });
}
