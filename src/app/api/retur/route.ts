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
  raw_status: string;
  status_bucket: 'action_needed' | 'in_transit' | 'completed' | 'disputed_rejected';
  status_label: string;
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
} {
  const s = rawStatus.toUpperCase();
  if (s === 'REQUESTED') {
    return { bucket: 'action_needed', label: 'Perlu Respon Seller', canApprove: true, canReject: true };
  }
  if (s === 'SELLER_DISPUTE') {
    return { bucket: 'disputed_rejected', label: 'Sengketa Seller (Diajukan)', canApprove: false, canReject: false };
  }
  if (s === 'PROCESSING' || s === 'ACCEPTED') {
    return { bucket: 'in_transit', label: s === 'ACCEPTED' ? 'Disetujui / Proses Retur' : 'Diproses', canApprove: false, canReject: false };
  }
  if (s === 'REFUND_PAID' || s === 'CLOSED') {
    return { bucket: 'completed', label: s === 'REFUND_PAID' ? 'Refund Selesai' : 'Selesai / Ditutup', canApprove: false, canReject: false };
  }
  if (s === 'JUDGING' || s === 'CANCELLED') {
    return { bucket: 'disputed_rejected', label: s === 'JUDGING' ? 'Ditinjau Shopee' : 'Dibatalkan', canApprove: false, canReject: false };
  }
  return { bucket: 'in_transit', label: rawStatus || 'Proses', canApprove: false, canReject: false };
}

function classifyTikTokReturn(rawStatus: string, returnType: string): {
  bucket: UnifiedReturnItem['status_bucket'];
  label: string;
  canApprove: boolean;
  canReject: boolean;
  approveDec?: 'APPROVE_REFUND' | 'APPROVE_RETURN' | 'APPROVE_RECEIVED_PACKAGE';
  rejectDec?: 'REJECT_REFUND' | 'REJECT_RETURN' | 'REJECT_RECEIVED_PACKAGE';
} {
  const s = rawStatus.toUpperCase();
  const isRefundOnly = returnType.toUpperCase().includes('REFUND') && !returnType.toUpperCase().includes('RETURN');
  if (s === 'RETURN_OR_REFUND_REQUEST_PENDING') {
    return {
      bucket: 'action_needed',
      label: 'Perlu Respon Seller',
      canApprove: true,
      canReject: true,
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
      approveDec: 'APPROVE_RECEIVED_PACKAGE',
      rejectDec: 'REJECT_RECEIVED_PACKAGE',
    };
  }
  if (s === 'RETURN_OR_REFUND_REQUEST_COMPLETE' || s === 'REFUND_OR_RETURN_REQUEST_COMPLETE') {
    return { bucket: 'completed', label: 'Refund / Retur Selesai', canApprove: false, canReject: false };
  }
  if (
    s.includes('REJECT') ||
    s.includes('CANCEL') ||
    s.includes('DISPUTE') ||
    s.includes('ARBITRATION')
  ) {
    return {
      bucket: 'disputed_rejected',
      label: s.includes('CANCEL') ? 'Dibatalkan' : s.includes('REJECT') ? 'Ditolak Seller' : 'Banding / Arbitrase',
      canApprove: false,
      canReject: false,
    };
  }
  return { bucket: 'in_transit', label: rawStatus.replace(/_/g, ' '), canApprove: false, canReject: false };
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission('resi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      can_act: auth.user.role === 'owner' || auth.user.role === 'admin_toko',
      days: 14,
      stores: [],
      summary: { total: 0, action_needed: 0, in_transit: 0, completed: 0, disputed_rejected: 0, total_refund_amount: 0, tiktok_count: 0, shopee_count: 0 },
      items: [],
    });
  }

  const sp = req.nextUrl.searchParams;
  const rawDays = Number(sp.get('days'));
  const days = Number.isFinite(rawDays) && rawDays >= 1 ? Math.min(30, Math.floor(rawDays)) : 14;
  const canSeeFinance = auth.user.role === 'owner' || auth.user.role === 'viewer';
  const forceRefresh = sp.get('refresh') === '1';
  const cacheKey = `retur:live:days:${days}`;
  if (forceRefresh) invalidateServerCache('retur:live:');

  const payload = await getOrComputeCached(cacheKey, 45_000, async () => {
    const { data: rawStores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('status', 'connected')
      .in('channel', ['shopee', 'tiktok']);

    const stores = (rawStores ?? []) as MarketplaceStoreRecord[];
    const nowSec = Math.floor(Date.now() / 1000);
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
            // Shopee API max range per call is 15 days -> chunk in 14-day windows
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
                  const rawStatus = String(r.status || 'UNKNOWN');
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
                  items.push({
                    id: `shopee:${sn}`,
                    channel: 'shopee',
                    store_id: store.id,
                    store_name: store.store_name,
                    return_id: sn,
                    order_no: String(r.order_sn || '-'),
                    return_type: Boolean(r.needs_logistics) ? 'RETURN_AND_REFUND' : 'REFUND_ONLY',
                    raw_status: rawStatus,
                    status_bucket: cls.bucket,
                    status_label: cls.label,
                    can_approve: cls.canApprove,
                    can_reject: cls.canReject,
                    buyer_username: String(userObj.username || '-'),
                    reason: String(r.reason || '-').replace(/_/g, ' '),
                    text_reason: String(r.text_reason || ''),
                    refund_amount: Number(r.refund_amount || 0),
                    tracking_number: r.tracking_number ? String(r.tracking_number) : null,
                    courier: r.logistics_status ? String(r.logistics_status) : null,
                    create_time: toIsoFromEpoch(r.create_time),
                    update_time: toIsoFromEpoch(r.update_time || r.create_time),
                    due_date: r.due_date ? toIsoFromEpoch(r.due_date) : null,
                    evidence_images: imgs,
                    evidence_videos: vids,
                    dispute_notes: dispNotes,
                    items: products,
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
                const rawStatus = String(r.return_status || r.status || 'UNKNOWN');
                const rType = String(r.return_type || 'RETURN_AND_REFUND');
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
                  raw_status: rawStatus,
                  status_bucket: cls.bucket,
                  status_label: cls.label,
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
                  due_date: r.seller_next_action_response && Array.isArray(r.seller_next_action_response) && (r.seller_next_action_response[0] as { deadline?: number })?.deadline
                    ? toIsoFromEpoch((r.seller_next_action_response[0] as { deadline?: number }).deadline)
                    : null,
                  evidence_images: [],
                  evidence_videos: [],
                  dispute_notes: [],
                  items: products,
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

    items.sort((a, b) => Date.parse(b.create_time) - Date.parse(a.create_time));

    const summary = {
      total: items.length,
      action_needed: items.filter((i) => i.status_bucket === 'action_needed').length,
      in_transit: items.filter((i) => i.status_bucket === 'in_transit').length,
      completed: items.filter((i) => i.status_bucket === 'completed').length,
      disputed_rejected: items.filter((i) => i.status_bucket === 'disputed_rejected').length,
      total_refund_amount: items.reduce((s, i) => s + Number(i.refund_amount || 0), 0),
      tiktok_count: items.filter((i) => i.channel === 'tiktok').length,
      shopee_count: items.filter((i) => i.channel === 'shopee').length,
    };

    return {
      ok: true,
      days,
      stores: storeDiagnostics,
      summary,
      items,
    };
  });

  // Masking finansial ketat untuk role non-Owner/non-Viewer (Admin Gudang, Packing, CS, Admin Toko)
  const safeItems = canSeeFinance
    ? payload.items
    : payload.items.map((it) => ({
        ...it,
        refund_amount: 0,
        items: it.items.map((p) => ({ ...p, refund_amount: 0 })),
      }));
  const safeSummary = canSeeFinance
    ? payload.summary
    : { ...payload.summary, total_refund_amount: 0 };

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
    action?: 'approve' | 'reject';
    decision?: string;
    reason?: string;
    comment?: string;
    email?: string;
  };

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
        disputeReason: body.reason || 'OTHER',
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
  // Sinkronkan status aksi retur ke tabel lokal `returns` jika record sudah tersimpan
  try {
    await supabase
      .from('returns')
      .update({
        status: body.action === 'approve' ? 'accepted' : 'rejected',
        updated_at: new Date().toISOString(),
      })
      .eq('return_no', body.return_id);
  } catch {
    // non-fatal jika kolom/baris belum ada di DB lokal
  }
  await logActivity(auth.user, {
    module: 'retur',
    action: body.action === 'approve' ? 'APPROVE_RETURN' : 'REJECT_RETURN',
    target_id: body.return_id,
    summary: `${body.action === 'approve' ? 'Setujui' : 'Tolak/Banding'} retur ${body.channel.toUpperCase()} #${body.return_id}`,
  });

  return NextResponse.json({ ok: true, message: `Retur #${body.return_id} berhasil diproses di ${body.channel.toUpperCase()}.` });
}
