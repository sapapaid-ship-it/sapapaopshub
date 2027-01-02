import { after, NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission, requireRole } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { detectCourier } from '@/lib/courier-detector';
import {
  canonicalizeTrackingForCourier,
  expandSicepatTrackingVariants,
} from '@/lib/tracking-utils';
import { getTodayDateWIB } from '@/lib/format';
import { logActivity } from '@/lib/activity-logger';
import {
  fetchShopeeOrderDetails,
  fetchTikTokOrderDetail,
  MarketplaceStoreRecord,
} from '@/lib/marketplace-connectors';
import {
  ensureFreshTikTokStore,
  syncTikTokReturnsAndFailedPackages,
} from '@/lib/tiktok-order-sync';
import {
  ensureFreshShopeeStore,
  syncShopeeReturnsAndFailedPackages,
  syncSingleShopeeOrderBySn,
} from '@/lib/shopee-order-sync';
import { triggerAutoStockSyncSafe } from '@/lib/stock-auto-sync';
import { getOrderPrintStatusMapCached } from '@/lib/order-print-status';

export const maxDuration = 60;

const SYSTEM_SCANNERS = new Set([
  '',
  'api_tiktok',
  'api_shopee',
  'api_lazada',
  'system',
  'sync',
  'tiktok_sync',
  'shopee_sync',
  'import_excel',
  'pdf-upload (menunggu scan)',
  'pesanan-upload (menunggu scan)',
]);

function isStaffScanned(scannedBy: string | null | undefined): boolean {
  const s = String(scannedBy || '').trim().toLowerCase();
  if (!s) return false;
  if (SYSTEM_SCANNERS.has(s)) return false;
  if (s.startsWith('api_') || s.startsWith('auto_') || s.includes('menunggu scan')) return false;
  return true;
}

function isCourierUnscannedStatus(lastCourierStatus: string | null | undefined): boolean {
  const lastSt = String(lastCourierStatus || '').toUpperCase();
  return (
    lastSt === '' ||
    lastSt.includes('AWAITING_COLLECTION') ||
    lastSt.includes('AWAITING_SHIPMENT') ||
    lastSt.includes('READY_TO_SHIP') ||
    lastSt.includes('PROCESSED') ||
    lastSt.includes('BELUM DISCAN KURIR') ||
    lastSt.includes('MENUNGGU PICKUP')
  );
}

function isRealTrackingNo(tn: string | null | undefined): boolean {
  const clean = stripTrackingSuffix(tn);
  if (!clean || clean.length < 6) return false;
  if (
    clean.startsWith('ORD-') ||
    clean.startsWith('TT-') ||
    clean.startsWith('SHP-') ||
    clean.startsWith('PENDING')
  ) {
    return false;
  }
  return true;
}

function isShopeeOrderSn(code: string): boolean {
  return /^\d{6}[A-Z0-9]{8}$/.test(code);
}

function detectChannelFromCode(canonical: string, rawCode: string): string {
  if (
    /^(SPXID|ID2\d{9,}|SHPE|SHP-)/i.test(canonical) ||
    /^3[3-9]\d{15,18}$/.test(canonical) ||
    isShopeeOrderSn(rawCode)
  ) {
    return 'shopee';
  }
  if (
    /^(GTL\d|JX\d|JY\d|TT-|GK-\d|IN-\d|TSPX-\d)/i.test(canonical) ||
    /^\d{15,22}$/.test(rawCode)
  ) {
    return 'tiktok';
  }
  if (/^(LXAD|LZ)/i.test(canonical)) {
    return 'lazada';
  }
  return 'unknown';
}

function stripTrackingSuffix(raw: string | null | undefined): string {
  const s = String(raw || '').trim().toUpperCase();
  if (!s) return '';
  const hashIdx = s.indexOf('#');
  return hashIdx > 0 ? s.slice(0, hashIdx) : s;
}

function toWibYmd(iso: string | null | undefined): string {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return iso.slice(0, 10);
  return new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

function classifyReturnCategory(row: {
  return_kind?: string | null;
  return_no?: string | null;
  reason?: string | null;
}): 'batal_gagal' | 'retur_pembeli' {
  const kind = String(row.return_kind || '').toLowerCase();
  const retNo = String(row.return_no || '').toUpperCase();
  const reason = String(row.reason || '').toLowerCase();
  if (
    kind === 'batal_gagal_kirim' ||
    kind === 'pengiriman_gagal' ||
    kind === 'failed_delivery' ||
    retNo.startsWith('TT-RTS-') ||
    retNo.startsWith('SHP-RTS-') ||
    retNo.startsWith('BATAL-') ||
    reason.includes('batal') ||
    reason.includes('gagal kirim') ||
    reason.includes('pengiriman gagal') ||
    reason.includes('rts')
  ) {
    return 'batal_gagal';
  }
  return 'retur_pembeli';
}

function classifyValidationBucket(row: {
  return_kind?: string | null;
  return_no?: string | null;
  marketplace_status?: string | null;
  reason?: string | null;
}): 'batal_rts' | 'pengiriman_gagal' | 'retur_pembeli' {
  const kind = String(row.return_kind || '').toLowerCase();
  const st = String(row.marketplace_status || '').toUpperCase();
  const reason = String(row.reason || '').toLowerCase();
  if (
    kind === 'pengiriman_gagal' ||
    kind === 'failed_delivery' ||
    st === 'FAILED_DELIVERY_RTS' ||
    st === 'FAILED_DELIVERY' ||
    reason.includes('pengiriman gagal') ||
    reason.includes('pengiriman paket gagal') ||
    reason.includes('package delivery failed') ||
    reason.includes('penghantaran bungkusan gagal') ||
    reason.includes('failed delivery') ||
    reason.includes('ditolak pembeli')
  ) {
    return 'pengiriman_gagal';
  }
  if (classifyReturnCategory(row) === 'batal_gagal') {
    return 'batal_rts';
  }
  return 'retur_pembeli';
}

function isNonPhysicalUnscannedReturn(row: {
  return_kind?: string | null;
  return_no?: string | null;
  marketplace_status?: string | null;
  arrival_status?: string | null;
  office_scanned?: boolean | null;
}): boolean {
  if (isRowGreen(row)) return false;
  const kind = String(row.return_kind || '').toLowerCase();
  const st = String(row.marketplace_status || '').toUpperCase();
  const retNo = String(row.return_no || '').toUpperCase();
  if (kind === 'refund_tanpa_kembali') return true;
  if (
    (retNo.startsWith('TT-RET-') || retNo.startsWith('SHP-RET-')) &&
    (st.includes('CANCEL') || st.includes('REJECT'))
  ) {
    return true;
  }
  return false;
}

function isRowGreen(row: {
  arrival_status?: string | null;
  office_scanned?: boolean | null;
}): boolean {
  return row.arrival_status === 'sudah_datang' && row.office_scanned !== false;
}

async function getConnectedTikTokStore(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>
): Promise<MarketplaceStoreRecord | null> {
  return getOrComputeCached('mp_store:connected:tiktok', 180_000, async () => {
    const { data: stores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'tiktok')
      .eq('status', 'connected')
      .limit(1);
    const raw = (stores?.[0] as MarketplaceStoreRecord | undefined) ?? null;
    if (!raw) return null;
    const ready = await ensureFreshTikTokStore(supabase, raw);
    return ready.ok ? ready.store : null;
  });
}

async function getConnectedShopeeStore(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>
): Promise<MarketplaceStoreRecord | null> {
  return getOrComputeCached('mp_store:connected:shopee', 180_000, async () => {
    const { data: stores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'shopee')
      .eq('status', 'connected')
      .limit(1);
    const raw = (stores?.[0] as MarketplaceStoreRecord | undefined) ?? null;
    if (!raw) return null;
    const ready = await ensureFreshShopeeStore(supabase, raw);
    return ready.ok ? ready.store : null;
  });
}

// ============================================================================
// GET /api/resi/workflow
// Snapshot real-time terintegrasi:
// 1) Outbound hari ini & per kurir
// 2) Daftar Cek Ulang Batal Telat & Gagal Scan Kurir
// 3) Daftar Validasi Fisik Retur, Pengembalian & Batal (Merah -> Hijau)
// ============================================================================
export async function GET(req: NextRequest) {
  const auth = await requirePermission('resi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      summary: {
        outbound_today: 0,
        late_cancel_count: 0,
        courier_unscanned_count: 0,
        red_validation_count: 0,
        red_batal_count: 0,
        red_retur_count: 0,
        red_overdue_7d_count: 0,
        green_validation_count: 0,
        green_today_count: 0,
        total_refund_at_risk_red: 0,
      },
      outbound_today: { total: 0, by_courier: [], recent_scans: [] },
      late_cancels: [],
      validation_queue: [],
    });
  }

  const summaryOnly = req.nextUrl.searchParams.get('summary_only') === '1';
  const isOwner = auth.user.role === 'owner' || auth.user.role === 'viewer';
  const todayWib = getTodayDateWIB();
  const todayStartIsoWib = `${todayWib}T00:00:00+07:00`;
  const sevenDaysAgoIso = new Date(Date.now() - 7 * 86400 * 1000).toISOString();
  const cacheHeaders = { 'Cache-Control': 'private, no-store', Vary: 'Cookie' };

  // Helper query tertarget: tarik HANYA paket pending_scan + outbound hari ini + paket scan staff/issue 7 hari
  // (memangkas 5.700 baris scan -> ~700-1.000 baris tanpa kehilangan 1 data pun!)
  async function fetchRelevantWorkflowShipments<T extends { id: string }>(
    selectCols: string
  ): Promise<T[]> {
    const [pendingRes, todayRes, issueRes, staffRes] = await Promise.all([
      fetchAllRows<T>(
        (from, to) =>
          supabase!
            .from('shipments')
            .select(selectCols)
            .eq('delivery_status', 'pending_scan')
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000, concurrency: 3 }
      ),
      fetchAllRows<T>(
        (from, to) =>
          supabase!
            .from('shipments')
            .select(selectCols)
            .gte('shipped_at', todayStartIsoWib)
            .order('shipped_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000, concurrency: 3 }
      ),
      fetchAllRows<T>(
        (from, to) =>
          supabase!
            .from('shipments')
            .select(selectCols)
            .gte('shipped_at', sevenDaysAgoIso)
            .not('issue_tag', 'is', null)
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 5000, concurrency: 2 }
      ),
      fetchAllRows<T>(
        (from, to) =>
          supabase!
            .from('shipments')
            .select(selectCols)
            .gte('shipped_at', sevenDaysAgoIso)
            .not('scanned_by', 'is', null)
            .not('scanned_by', 'ilike', 'api_%')
            .not('scanned_by', 'ilike', 'auto_%')
            .not('scanned_by', 'ilike', '%menunggu scan%')
            .not(
              'scanned_by',
              'in',
              '("","system","sync","tiktok_sync","shopee_sync","import_excel")'
            )
            .order('shipped_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000, concurrency: 3 }
      ),
    ]);
    const merged = new Map<string, T>();
    for (const batch of [todayRes.data, staffRes.data, issueRes.data, pendingRes.data]) {
      for (const row of batch ?? []) {
        if (!merged.has(row.id)) merged.set(row.id, row);
      }
    }
    return Array.from(merged.values());
  }

  // FAST PATH untuk badge header (?summary_only=1) — cache 60 dtk & query tertarget super ringan!
  if (summaryOnly) {
    const summaryData = await getOrComputeCached(`resi:workflow:summary:${todayWib}`, 60_000, async () => {
      const [shipLite, { data: retLite }, printStatusMap] = await Promise.all([
        fetchRelevantWorkflowShipments<{
          id: string;
          tracking_no: string;
          order_no: string | null;
          delivery_status: string;
          shipped_at: string | null;
          scanned_by: string | null;
          courier_last_status: string | null;
          issue_tag: string | null;
          created_at: string;
        }>(
          'id, tracking_no, order_no, delivery_status, shipped_at, scanned_by, courier_last_status, issue_tag, created_at'
        ),
        fetchAllRows<{
          id: string;
          return_no: string;
          order_no: string;
          reason: string | null;
          refund_amount: number | null;
          original_tracking_no: string | null;
          return_tracking_no: string | null;
          arrival_status: string;
          arrived_at: string | null;
          return_kind: string | null;
          marketplace_status: string | null;
          office_scanned: boolean | null;
          office_scanned_at: string | null;
          created_at: string;
        }>(
          (from, to) =>
            supabase
              .from('returns')
              .select(
                'id, return_no, order_no, reason, refund_amount, original_tracking_no, return_tracking_no, arrival_status, arrived_at, return_kind, marketplace_status, office_scanned, office_scanned_at, created_at'
              )
              .order('id', { ascending: false })
              .range(from, to),
          { pageSize: 1000, maxRows: 10000, concurrency: 3 }
        ),
        getOrderPrintStatusMapCached(supabase, 30_000),
      ]);

      const checkOrderNos = Array.from(
        new Set(
          shipLite
            .filter(
              (s) =>
                s.order_no &&
                (isStaffScanned(s.scanned_by) ||
                  toWibYmd(s.shipped_at || s.created_at) === todayWib ||
                  (s.delivery_status === 'pending_scan' &&
                    printStatusMap.has(String(s.order_no))))
            )
            .map((s) => String(s.order_no))
        )
      );
      const cancelledOrdSet = new Set<string>();
      const staffChunks: string[][] = [];
      for (let i = 0; i < checkOrderNos.length; i += 200) {
        staffChunks.push(checkOrderNos.slice(i, i + 200));
      }
      const staffOrdResults = await Promise.all(
        staffChunks.map((chunk) =>
          supabase
            .from('orders')
            .select('order_no, status')
            .in('order_no', chunk)
            .in('status', ['cancelled', 'returned'])
        )
      );
      for (const res of staffOrdResults) {
        for (const o of (res.data ?? []) as Array<{ order_no: string }>) {
          cancelledOrdSet.add(String(o.order_no));
        }
      }

      const greenOrdSet = new Set<string>();
      const greenTrkSet = new Set<string>();
      let redCount = 0;
      let redBatal = 0;
      let redBatalRts = 0;
      let redGagalKirim = 0;
      let redRetur = 0;
      let redOverdue7d = 0;
      let greenCount = 0;
      let greenToday = 0;
      let refundAtRisk = 0;
      const nowMs = Date.now();

      for (const r of retLite) {
        if (isNonPhysicalUnscannedReturn(r)) continue;
        const green = isRowGreen(r);
        if (green) {
          greenCount += 1;
          if (r.order_no) greenOrdSet.add(r.order_no);
          for (const t of [r.original_tracking_no, r.return_tracking_no]) {
            const clean = stripTrackingSuffix(t);
            if (clean) greenTrkSet.add(clean);
          }
          if (toWibYmd(r.office_scanned_at || r.arrived_at) === todayWib) greenToday += 1;
        } else {
          redCount += 1;
          if (classifyReturnCategory(r) === 'batal_gagal') redBatal += 1;
          else redRetur += 1;
          const bucket = classifyValidationBucket(r);
          if (bucket === 'pengiriman_gagal') redGagalKirim += 1;
          else if (bucket === 'batal_rts') redBatalRts += 1;
          const createdMs = r.created_at ? new Date(r.created_at).getTime() : nowMs;
          if (Math.floor((nowMs - createdMs) / 86400000) >= 7) redOverdue7d += 1;
          refundAtRisk += Number(r.refund_amount || 0);
        }
      }

      let outboundToday = 0;
      let printedPendingCount = 0;
      let lateCancelConfirmed = 0;
      let courierUnscanned = 0;
      const seenPendingTrack = new Set<string>();
      for (const s of shipLite) {
        const isCancelledOrd = Boolean(s.order_no && cancelledOrdSet.has(s.order_no));
        const shipYmd = toWibYmd(s.shipped_at || s.created_at);
        const staff = isStaffScanned(s.scanned_by);
        const cleanTn = stripTrackingSuffix(s.tracking_no);
        if (
          s.delivery_status !== 'pending_scan' &&
          shipYmd === todayWib &&
          s.delivery_status !== 'cancelled' &&
          s.delivery_status !== 'returned' &&
          !isCancelledOrd
        ) {
          outboundToday += 1;
        }
        if (
          !staff &&
          s.delivery_status === 'pending_scan' &&
          !isCancelledOrd &&
          s.order_no &&
          printStatusMap.has(String(s.order_no)) &&
          isRealTrackingNo(s.tracking_no)
        ) {
          if (!seenPendingTrack.has(cleanTn)) {
            seenPendingTrack.add(cleanTn);
            printedPendingCount += 1;
          }
        }
        const issueLower = String(s.issue_tag || '').toLowerCase();
        const isLateCancel =
          (staff && (s.delivery_status === 'cancelled' || isCancelledOrd)) ||
          issueLower.includes('batal telat') ||
          issueLower.includes('gagal scan kurir') ||
          issueLower.includes('stop! batal');
        if (isLateCancel) {
          const isGreen =
            Boolean(s.order_no && greenOrdSet.has(s.order_no)) ||
            Boolean(cleanTn && greenTrkSet.has(cleanTn));
          if (!isGreen) lateCancelConfirmed += 1;
          continue;
        }
        if (staff && s.delivery_status === 'shipped') {
          const scanMs = s.shipped_at ? new Date(s.shipped_at).getTime() : 0;
          const hrs = scanMs > 0 ? (nowMs - scanMs) / 3600000 : 0;
          if (hrs >= 4 && isCourierUnscannedStatus(s.courier_last_status)) {
            courierUnscanned += 1;
          }
        }
      }

      return {
        outbound_today: outboundToday,
        printed_pending_count: printedPendingCount,
        late_cancel_count: lateCancelConfirmed + courierUnscanned,
        late_cancel_confirmed: lateCancelConfirmed,
        courier_unscanned_count: courierUnscanned,
        red_validation_count: redCount,
        red_batal_count: redBatal,
        red_batal_rts_count: redBatalRts,
        red_gagal_kirim_count: redGagalKirim,
        red_retur_count: redRetur,
        red_overdue_7d_count: redOverdue7d,
        green_validation_count: greenCount,
        green_today_count: greenToday,
        total_refund_at_risk_red: Math.round(refundAtRisk),
      };
    });

    return NextResponse.json(
      {
        ok: true,
        summary: isOwner
          ? summaryData
          : { ...summaryData, total_refund_at_risk_red: 0 },
      },
      { headers: cacheHeaders }
    );
  }

  const fullPayload = await getOrComputeCached(`resi:workflow:full:${todayWib}`, 60_000, async () => {
    const [recentShipments, { data: allReturns }, printStatusMap] = await Promise.all([
      fetchRelevantWorkflowShipments<{
        id: string;
        tracking_no: string;
        order_no: string | null;
        channel: string;
        courier: string | null;
        delivery_status: string;
        shipped_at: string | null;
        scanned_by: string | null;
        item_summary: string | null;
        order_note: string | null;
        courier_last_status: string | null;
        courier_last_checked_at: string | null;
        is_pinned: boolean | null;
        issue_tag: string | null;
        created_at: string;
      }>(
        'id, tracking_no, order_no, channel, courier, delivery_status, shipped_at, scanned_by, item_summary, order_note, courier_last_status, courier_last_checked_at, is_pinned, issue_tag, created_at'
      ),
      fetchAllRows<{
        id: string;
        return_no: string;
        order_no: string;
        channel: string;
        variant_id: string | null;
        sku: string;
        qty: number;
        reason: string | null;
        status: string;
        refund_amount: number | null;
        original_tracking_no: string | null;
        return_tracking_no: string | null;
        courier: string | null;
        arrival_status: string;
        arrived_at: string | null;
        received_by: string | null;
        validated_by: string | null;
        validated_at: string | null;
        unboxing_note: string | null;
        return_kind: string | null;
        marketplace_status: string | null;
        item_summary: string | null;
        buyer_username: string | null;
        office_scanned: boolean | null;
        office_scanned_at: string | null;
        source_format: string | null;
        created_at: string;
      }>(
        (from, to) =>
          supabase
            .from('returns')
            .select(
              'id, return_no, order_no, channel, variant_id, sku, qty, reason, status, refund_amount, original_tracking_no, return_tracking_no, courier, arrival_status, arrived_at, received_by, validated_by, validated_at, unboxing_note, return_kind, marketplace_status, item_summary, buyer_username, office_scanned, office_scanned_at, source_format, created_at'
            )
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 15000, concurrency: 3 }
      ),
      getOrderPrintStatusMapCached(supabase, 30_000),
    ]);

  // Tarik status & customer_name dari tabel orders secara PARALEL (gelombang 6 chunk -> 8x lebih cepat!)
  const shipOrderNos = Array.from(
    new Set(
      recentShipments
        .filter((s) => {
          if (!s.order_no) return false;
          return (
            toWibYmd(s.shipped_at || s.created_at) === todayWib ||
            isStaffScanned(s.scanned_by) ||
            (s.delivery_status === 'pending_scan' &&
              printStatusMap.has(String(s.order_no)))
          );
        })
        .map((s) => String(s.order_no || '').trim())
        .filter(Boolean)
    )
  );
  const orderMap = new Map<
    string,
    { status: string; customer_name: string | null; gross_amount: number }
  >();
  const orderChunks: string[][] = [];
  for (let i = 0; i < shipOrderNos.length; i += 200) {
    orderChunks.push(shipOrderNos.slice(i, i + 200));
  }
  for (let w = 0; w < orderChunks.length; w += 6) {
    const wave = orderChunks.slice(w, w + 6);
    const waveRes = await Promise.all(
      wave.map((chunk) =>
        supabase
          .from('orders')
          .select('order_no, status, customer_name, gross_amount')
          .in('order_no', chunk)
      )
    );
    for (const res of waveRes) {
      for (const o of (res.data ?? []) as Array<{
        order_no: string;
        status: string;
        customer_name: string | null;
        gross_amount: number | null;
      }>) {
        orderMap.set(String(o.order_no), {
          status: String(o.status || ''),
          customer_name: o.customer_name ? String(o.customer_name) : null,
          gross_amount: Number(o.gross_amount || 0),
        });
      }
    }
  }

  // Indeks returns berdasarkan order_no & tracking untuk cek apakah sudah ada di antrian validasi
  const returnByOrderNo = new Map<string, (typeof allReturns)[number]>();
  const returnByTrack = new Map<string, (typeof allReturns)[number]>();
  for (const r of allReturns) {
    if (r.order_no && !returnByOrderNo.has(r.order_no)) {
      returnByOrderNo.set(r.order_no, r);
    }
    for (const t of [r.original_tracking_no, r.return_tracking_no]) {
      const clean = stripTrackingSuffix(t);
      if (clean && !returnByTrack.has(clean)) {
        returnByTrack.set(clean, r);
      }
    }
  }

  // 1) Hitung Outbound Hari Ini + Antrian Resi Sudah Diprint Menunggu Scan Validasi Gudang
  const outboundByCourierMap: Record<string, number> = {};
  const outboundByChannelMap: Record<string, number> = {};
  const outboundTodayRows: Array<{
    id: string;
    tracking_no: string;
    order_no: string | null;
    channel: string;
    courier: string;
    delivery_status: string;
    shipped_at: string | null;
    scanned_by: string | null;
    item_summary: string | null;
    customer_name: string | null;
    is_cancelled_alert: boolean;
  }> = [];

  const printedPendingByChannelMap: Record<string, number> = {};
  const printedPendingByCourierMap: Record<string, number> = {};
  const printedPendingSeenTracks = new Set<string>();
  const printedPendingItems: Array<{
    id: string;
    tracking_no: string;
    order_no: string;
    channel: string;
    courier: string;
    printed_at: string | null;
    printed_by: string | null;
    item_summary: string | null;
    customer_name: string | null;
    delivery_status: string;
  }> = [];

  for (const s of recentShipments) {
    const ord = s.order_no ? orderMap.get(s.order_no) : undefined;
    const cleanTn = stripTrackingSuffix(s.tracking_no);
    const courier = s.courier || detectCourier(cleanTn);
    const channel = s.channel || detectChannelFromCode(cleanTn, s.order_no || '');
    const isCancelOrRet =
      s.delivery_status === 'cancelled' ||
      s.delivery_status === 'returned' ||
      ord?.status === 'cancelled' ||
      ord?.status === 'returned';

    // Antrian Sudah Diprint (Belum Divalidasi Scanner Gudang) — HANYA paket pending_scan (belum dikirim/pickup!)
    if (
      !isStaffScanned(s.scanned_by) &&
      !isCancelOrRet &&
      s.delivery_status === 'pending_scan' &&
      s.order_no &&
      printStatusMap.has(s.order_no) &&
      isRealTrackingNo(s.tracking_no) &&
      !printedPendingSeenTracks.has(cleanTn)
    ) {
      printedPendingSeenTracks.add(cleanTn);
      const printRec = printStatusMap.get(s.order_no);
      printedPendingByChannelMap[channel] = (printedPendingByChannelMap[channel] || 0) + 1;
      printedPendingByCourierMap[courier] = (printedPendingByCourierMap[courier] || 0) + 1;
      printedPendingItems.push({
        id: s.id,
        tracking_no: cleanTn,
        order_no: s.order_no,
        channel,
        courier,
        printed_at: printRec?.printed_at || null,
        printed_by: printRec?.printed_by || null,
        item_summary: s.item_summary,
        customer_name: ord?.customer_name || null,
        delivery_status: s.delivery_status,
      });
    }

    if (s.delivery_status === 'pending_scan') continue;
    const shipYmd = toWibYmd(s.shipped_at || s.created_at);
    if (shipYmd !== todayWib) continue;
    const isCancelAlert =
      s.delivery_status === 'cancelled' || ord?.status === 'cancelled';
    if (!isCancelAlert && s.delivery_status !== 'returned' && ord?.status !== 'returned') {
      outboundByCourierMap[courier] = (outboundByCourierMap[courier] || 0) + 1;
      outboundByChannelMap[channel] = (outboundByChannelMap[channel] || 0) + 1;
    }
    outboundTodayRows.push({
      id: s.id,
      tracking_no: s.tracking_no,
      order_no: s.order_no,
      channel,
      courier,
      delivery_status: s.delivery_status,
      shipped_at: s.shipped_at,
      scanned_by: s.scanned_by,
      item_summary: s.item_summary,
      customer_name: ord?.customer_name || null,
      is_cancelled_alert: isCancelAlert,
    });
  }

  printedPendingItems.sort((a, b) => {
    const am = a.printed_at ? new Date(a.printed_at).getTime() : 0;
    const bm = b.printed_at ? new Date(b.printed_at).getTime() : 0;
    return bm - am;
  });

  const outboundByCourier = Object.entries(outboundByCourierMap)
    .map(([courier, count]) => ({ courier, count }))
    .sort((a, b) => b.count - a.count);
  const outboundByChannel = Object.entries(outboundByChannelMap)
    .map(([channel, count]) => ({ channel, count }))
    .sort((a, b) => b.count - a.count);
  const outboundTodayCount = outboundByCourier.reduce((sum, x) => sum + x.count, 0);
  const printedPendingByChannel = Object.entries(printedPendingByChannelMap)
    .map(([channel, count]) => ({ channel, count }))
    .sort((a, b) => b.count - a.count);
  const printedPendingByCourier = Object.entries(printedPendingByCourierMap)
    .map(([courier, count]) => ({ courier, count }))
    .sort((a, b) => b.count - a.count);

  // 2) Hitung Cek Ulang Batal Telat & Gagal Scan Jasa Kirim
  const nowMs = Date.now();
  const lateCancels: Array<{
    shipment_id: string;
    tracking_no: string;
    order_no: string | null;
    channel: string;
    courier: string;
    customer_name: string | null;
    item_summary: string | null;
    scanned_by: string | null;
    shipped_at: string | null;
    hours_since_scan: number;
    alert_type: 'late_cancel' | 'courier_not_picked_up';
    alert_label: string;
    courier_last_status: string | null;
    issue_tag: string | null;
    validation_color: 'red' | 'green' | 'none';
    return_id: string | null;
  }> = [];

  for (const s of recentShipments) {
    const staffScanned = isStaffScanned(s.scanned_by);
    const ord = s.order_no ? orderMap.get(s.order_no) : undefined;
    const cleanTn = stripTrackingSuffix(s.tracking_no);
    const linkedRet =
      (s.order_no ? returnByOrderNo.get(s.order_no) : undefined) ||
      (cleanTn ? returnByTrack.get(cleanTn) : undefined);

    const validationColor: 'red' | 'green' | 'none' = linkedRet
      ? isRowGreen(linkedRet)
        ? 'green'
        : 'red'
      : 'none';

    const scanMs = s.shipped_at ? new Date(s.shipped_at).getTime() : 0;
    const hoursSinceScan = scanMs > 0 ? Math.max(0, Math.round(((nowMs - scanMs) / 3600000) * 10) / 10) : 0;
    const lastCourierSt = String(s.courier_last_status || '').toUpperCase();
    const issueLower = String(s.issue_tag || '').toLowerCase();

    const isLateCancel =
      (staffScanned && (s.delivery_status === 'cancelled' || ord?.status === 'cancelled')) ||
      issueLower.includes('batal telat') ||
      issueLower.includes('gagal scan kurir') ||
      issueLower.includes('stop! batal');

    const courierNeverScanned =
      !isLateCancel &&
      staffScanned &&
      s.delivery_status === 'shipped' &&
      hoursSinceScan >= 4 &&
      isCourierUnscannedStatus(lastCourierSt);

    if (isLateCancel || courierNeverScanned) {
      // Jika sudah diverifikasi hijau di kantor, tidak perlu ganggu radar urgent
      if (isLateCancel && validationColor === 'green') continue;
      lateCancels.push({
        shipment_id: s.id,
        tracking_no: s.tracking_no,
        order_no: s.order_no,
        channel: s.channel,
        courier: s.courier || detectCourier(cleanTn),
        customer_name: ord?.customer_name || null,
        item_summary: s.item_summary,
        scanned_by: s.scanned_by,
        shipped_at: s.shipped_at,
        hours_since_scan: hoursSinceScan,
        alert_type: isLateCancel ? 'late_cancel' : 'courier_not_picked_up',
        alert_label: isLateCancel
          ? 'Batal Telat Setelah Scan Gudang (Gagal Scan Kurir)'
          : `Sudah Scan Gudang ${hoursSinceScan} Jam Lalu — Belum Discan Jasa Kirim`,
        courier_last_status: s.courier_last_status,
        issue_tag: s.issue_tag,
        validation_color: validationColor,
        return_id: linkedRet?.id || null,
      });
    }
  }

  // Urutkan late_cancel di paling atas, lalu yang paling lama belum discan kurir
  lateCancels.sort((a, b) => {
    if (a.alert_type !== b.alert_type) {
      return a.alert_type === 'late_cancel' ? -1 : 1;
    }
    return b.hours_since_scan - a.hours_since_scan;
  });

  // 3) Hitung Validasi Fisik 3 Kategori Inti: (1) Batal Sudah RTS, (2) Pengiriman Gagal/Ditolak Pembeli, (3) Retur Pembeli
  let redCount = 0;
  let redBatalCount = 0;
  let redBatalRtsCount = 0;
  let redGagalKirimCount = 0;
  let redReturCount = 0;
  let redOverdue7d = 0;
  let greenCount = 0;
  let greenTodayCount = 0;
  let totalRefundAtRiskRed = 0;

  const physicalReturns = allReturns.filter((r) => !isNonPhysicalUnscannedReturn(r));
  const validationRows = physicalReturns.map((r) => {
    const green = isRowGreen(r);
    const category = classifyReturnCategory(r);
    const validationBucket = classifyValidationBucket(r);
    const createdMs = r.created_at ? new Date(r.created_at).getTime() : nowMs;
    const daysWaiting = Math.max(0, Math.floor((nowMs - createdMs) / 86400000));
    const isOverdue7d = !green && daysWaiting >= 7;

    if (green) {
      greenCount += 1;
      if (toWibYmd(r.office_scanned_at || r.arrived_at) === todayWib) {
        greenTodayCount += 1;
      }
    } else {
      redCount += 1;
      if (category === 'batal_gagal') redBatalCount += 1;
      else redReturCount += 1;
      if (validationBucket === 'pengiriman_gagal') redGagalKirimCount += 1;
      else if (validationBucket === 'batal_rts') redBatalRtsCount += 1;
      if (isOverdue7d) redOverdue7d += 1;
      totalRefundAtRiskRed += Number(r.refund_amount || 0);
    }

    return {
      ...r,
      color_state: green ? ('green' as const) : ('red' as const),
      approved: r.status === 'valid_restock' || r.status === 'valid_damaged',
      category,
      validation_bucket: validationBucket,
      days_waiting: daysWaiting,
      is_overdue_7d: isOverdue7d,
    };
  });

  const lateCancelCount = lateCancels.filter((x) => x.alert_type === 'late_cancel').length;
  const courierUnscannedCount = lateCancels.filter(
    (x) => x.alert_type === 'courier_not_picked_up'
  ).length;

    const summary = {
      outbound_today: outboundTodayCount,
      printed_pending_count: printedPendingItems.length,
      late_cancel_count: lateCancelCount + courierUnscannedCount,
      late_cancel_confirmed: lateCancelCount,
      courier_unscanned_count: courierUnscannedCount,
      red_validation_count: redCount,
      red_batal_count: redBatalCount,
      red_batal_rts_count: redBatalRtsCount,
      red_gagal_kirim_count: redGagalKirimCount,
      red_retur_count: redReturCount,
      red_overdue_7d_count: redOverdue7d,
      green_validation_count: greenCount,
      green_today_count: greenTodayCount,
      total_refund_at_risk_red: Math.round(totalRefundAtRiskRed),
    };

    // Urutkan daftar validasi: MERAH (belum datang) di atas, lalu HIJAU (baru di-approve) di bawah!
  const redRows = validationRows
    .filter((r) => r.color_state === 'red')
    .sort((a, b) => new Date(b.created_at).getTime() - new Date(a.created_at).getTime());
  const greenRows = validationRows
    .filter((r) => r.color_state === 'green')
    .sort((a, b) => {
      const am = new Date(a.office_scanned_at || a.arrived_at || a.created_at).getTime();
      const bm = new Date(b.office_scanned_at || b.arrived_at || b.created_at).getTime();
      return bm - am;
    })
    .slice(0, 1000);

    return {
      ok: true,
      is_demo: false,
      summary,
      outbound_today: {
        total: outboundTodayCount,
        by_courier: outboundByCourier,
        by_channel: outboundByChannel,
        recent_scans: outboundTodayRows.slice(0, 120),
      },
      printed_pending: {
        total: printedPendingItems.length,
        by_channel: printedPendingByChannel,
        by_courier: printedPendingByCourier,
        items: printedPendingItems.slice(0, 250),
      },
      late_cancels: lateCancels.slice(0, 200),
      validation_queue: [...redRows, ...greenRows],
    };
  });

  if (!isOwner) {
    return NextResponse.json(
      {
        ...fullPayload,
        summary: { ...fullPayload.summary, total_refund_at_risk_red: 0 },
        validation_queue: fullPayload.validation_queue.map((r) => ({ ...r, refund_amount: 0 })),
      },
      { headers: cacheHeaders }
    );
  }

  return NextResponse.json(fullPayload, { headers: cacheHeaders });
}

// ============================================================================
// POST /api/resi/workflow
// Actions:
// - scan_outbound: Scan Resi Terkirim nyaman + Live Cancel Guard + Auto masuk antrian Merah jika batal
// - recheck_late_cancels_live: Cek ulang paket yg sudah discan ke TikTok Live -> deteksi batal telat & gagal scan kurir
// - scan_validate_arrival: Scan paket retur/batal/gagal datang -> Auto-Approve HIJAU + Auto-Restock
// - sync_returns_and_cancels: Tarik daftar retur & batal live TikTok + sweep order batal DB ke daftar Merah
// - import_cancelled_list: Import daftar resi/pesanan batal (dari download Excel/CSV Shopee/TikTok/Lazada) ke daftar Merah
// ============================================================================
export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'staff_packing', 'admin_toko'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;
  invalidateServerCache('resi:workflow:');
  invalidateServerCache('paket-rekap:');
  invalidateServerCache('fulfillment:');
  invalidateServerCache('resi:');
  invalidateServerCache('seller-center:');
  invalidateServerCache('dashboard:');

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload JSON tidak valid.' }, { status: 400 });
  }

  const action = String(body.action || '');
  const nowIso = new Date().toISOString();
  const todayCompact = getTodayDateWIB().replace(/-/g, '');
  const operatorName = String(body.operator_name || auth.user.full_name || 'Admin Gudang');

  // Helper idempotent untuk memastikan paket batal/gagal kirim masuk daftar MERAH validasi fisik
  async function ensureRedReturnRecord(opts: {
    orderNo: string;
    trackingNo: string | null;
    channel: string;
    courier: string;
    reason: string;
    itemSummary?: string | null;
    customerName?: string | null;
    refundAmount?: number;
    returnKind?: 'batal_gagal_kirim' | 'pengiriman_gagal' | 'retur_pembeli';
  }): Promise<{ inserted: boolean; id: string | null }> {
    const cleanTrack = stripTrackingSuffix(opts.trackingNo);
    const { data: existingByOrd } = await supabase!
      .from('returns')
      .select('id, arrival_status, office_scanned')
      .eq('order_no', opts.orderNo)
      .limit(1)
      .maybeSingle();
    if (existingByOrd) {
      return { inserted: false, id: String(existingByOrd.id) };
    }
    if (cleanTrack) {
      const variants = expandSicepatTrackingVariants(cleanTrack);
      const [t1, t2] = await Promise.all([
        supabase!.from('returns').select('id').in('original_tracking_no', variants).limit(1),
        supabase!.from('returns').select('id').in('return_tracking_no', variants).limit(1),
      ]);
      const existingByTrk = t1.data?.[0] || t2.data?.[0] || null;
      if (existingByTrk) {
        return { inserted: false, id: String(existingByTrk.id) };
      }
    }

    // Ambil order + item SKU dari DB agar lengkap saat validasi & auto-restock
    let orderId: string | null = null;
    let variantId: string | null = null;
    let sku = 'UNKNOWN';
    let qty = 1;
    let itemSummary = opts.itemSummary || null;
    let customerName = opts.customerName || null;
    let refundAmount = opts.refundAmount || 0;

    const { data: ord } = await supabase!
      .from('orders')
      .select('id, customer_name, gross_amount, order_items(variant_id, sku, product_name, qty)')
      .eq('order_no', opts.orderNo)
      .maybeSingle();
    if (ord) {
      orderId = String(ord.id);
      if (!customerName && ord.customer_name) customerName = String(ord.customer_name);
      if (!refundAmount && ord.gross_amount) refundAmount = Number(ord.gross_amount);
      const items = Array.isArray(ord.order_items)
        ? (ord.order_items as Array<{
            variant_id?: string | null;
            sku?: string | null;
            product_name?: string | null;
            qty?: number | null;
          }>)
        : [];
      if (items.length > 0) {
        variantId = items[0].variant_id || null;
        sku = String(items[0].sku || 'UNKNOWN').toUpperCase();
        qty = Math.max(1, items.reduce((s, it) => s + Number(it.qty || 1), 0));
        if (!itemSummary) {
          itemSummary = items
            .map((it) => `${it.qty || 1}x ${it.sku || it.product_name || 'Item'}`)
            .join(', ')
            .slice(0, 220);
        }
      }
    }

    const resolvedKind =
      opts.returnKind === 'retur_pembeli'
        ? 'retur_pembeli'
        : opts.returnKind === 'pengiriman_gagal'
          ? 'pengiriman_gagal'
          : 'batal_gagal_kirim';
    const retNo =
      resolvedKind === 'retur_pembeli'
        ? `RET-${opts.orderNo}`
        : resolvedKind === 'pengiriman_gagal'
          ? `GAGAL-${opts.orderNo}`
          : `BATAL-${opts.orderNo}`;
    const safeChannel = ['shopee', 'tiktok', 'lazada', 'reseller'].includes(opts.channel)
      ? opts.channel
      : 'tiktok';

    const { data: ins } = await supabase!
      .from('returns')
      .insert({
        return_no: retNo,
        order_id: orderId,
        order_no: opts.orderNo,
        channel: safeChannel,
        variant_id: variantId,
        sku,
        qty,
        reason: opts.reason,
        status: 'pending',
        refund_amount: Math.round(refundAmount),
        original_tracking_no: cleanTrack || null,
        return_tracking_no: null,
        courier: opts.courier || (cleanTrack ? detectCourier(cleanTrack) : 'Kurir'),
        arrival_status: 'belum_datang',
        office_scanned: false,
        return_kind: resolvedKind,
        marketplace_status:
          resolvedKind === 'retur_pembeli'
            ? 'RETURN'
            : resolvedKind === 'pengiriman_gagal'
              ? 'FAILED_DELIVERY'
              : 'CANCELLED_RTS',
        item_summary: itemSummary || `${qty}x ${sku}`,
        buyer_username: customerName,
        source_format: 'workflow_cancel_guard',
        notes:
          resolvedKind === 'retur_pembeli'
            ? 'Masuk dari Daftar Retur Pembeli — Wajib scan fisik di kantor.'
            : resolvedKind === 'pengiriman_gagal'
              ? 'Masuk otomatis dari Deteksi Pengiriman Gagal / Ditolak Pembeli — Wajib scan fisik di kantor.'
              : 'Masuk otomatis dari Deteksi Resi Batal Sudah RTS — Wajib scan fisik di kantor.',
      })
      .select('id')
      .maybeSingle();

    return { inserted: Boolean(ins?.id), id: ins?.id ? String(ins.id) : null };
  }

  // ==========================================================================
  // ACTION 1: SCAN OUTBOUND (Resi Terkirim Nyaman + Deteksi Batal Live!)
  // ==========================================================================
  if (action === 'scan_outbound') {
    const rawCode = String(body.code || body.tracking_no || '').trim().toUpperCase();
    if (!rawCode || rawCode.length < 5) {
      return NextResponse.json(
        { ok: false, error: 'Barcode resi terlalu pendek atau kosong.' },
        { status: 400 }
      );
    }

    const canonical = canonicalizeTrackingForCourier(stripTrackingSuffix(rawCode));
    const trackingVariants = expandSicepatTrackingVariants(canonical);
    const checkLiveMarketplace = body.check_live_tiktok !== false;
    const forceUnknown = body.force_unknown === true;
    const dryRun = body.dry_run === true;

    // 1. HOP 1 (PARALEL): Cari shipments + returns by tracking + cached printStatusMap (~0ms!)
    const looksLikeOrderCode = /^\d{8,}$/.test(rawCode) || isShopeeOrderSn(rawCode);
    const [
      { data: shpByTrack },
      { data: shpCombined },
      { data: shpByOrder },
      { data: retByTrk1 },
      { data: retByTrk2 },
      printStatusMap,
    ] = await Promise.all([
      supabase.from('shipments').select('*').in('tracking_no', trackingVariants).limit(5),
      supabase.from('shipments').select('*').ilike('tracking_no', `${canonical}#%`).limit(5),
      looksLikeOrderCode
        ? supabase.from('shipments').select('*').eq('order_no', rawCode).limit(5)
        : Promise.resolve({ data: [] }),
      supabase
        .from('returns')
        .select('id, return_no, order_no, reason, return_kind, arrival_status')
        .in('original_tracking_no', trackingVariants)
        .limit(1),
      supabase
        .from('returns')
        .select('id, return_no, order_no, reason, return_kind, arrival_status')
        .in('return_tracking_no', trackingVariants)
        .limit(1),
      getOrderPrintStatusMapCached(supabase, 30_000),
    ]);

    const matchedShipments = [
      ...((shpByTrack ?? []) as Array<Record<string, unknown>>),
      ...((shpCombined ?? []) as Array<Record<string, unknown>>),
      ...((shpByOrder ?? []) as Array<Record<string, unknown>>),
    ];
    const uniqueShipments = Array.from(
      new Map(matchedShipments.map((s) => [String(s.id), s])).values()
    );
    const primaryShp = uniqueShipments[0] ?? null;

    // 2. Cari order terkait (mendukung TikTok numeric maupun Shopee 14-char alfanumerik!)
    const linkedOrderNos = Array.from(
      new Set(
        uniqueShipments
          .map((s) => String(s.order_no || '').trim())
          .filter(Boolean)
      )
    );
    if (linkedOrderNos.length === 0 && looksLikeOrderCode) {
      linkedOrderNos.push(rawCode);
    }

    const patternChannel = detectChannelFromCode(canonical, rawCode);
    const earlyRetMatch = (retByTrk1?.[0] || retByTrk2?.[0] || null) as {
      id: string;
      return_no: string;
      order_no: string;
      reason: string | null;
      return_kind: string | null;
      arrival_status: string | null;
    } | null;

    const earlyShipCancelled = uniqueShipments.some(
      (s) => String(s.delivery_status) === 'cancelled' || String(s.delivery_status) === 'returned'
    );
    const earlyStaffScanned = uniqueShipments.find(
      (s) =>
        (s.delivery_status === 'shipped' || s.delivery_status === 'delivered') &&
        isStaffScanned(String(s.scanned_by || ''))
    );

    // FAST EXIT: jika resi sama sekali tidak ada di shipments/orders/returns & bukan forceUnknown
    if (!earlyShipCancelled && !earlyRetMatch && uniqueShipments.length === 0 && linkedOrderNos.length === 0 && !forceUnknown) {
      return NextResponse.json({
        ok: true,
        result: 'not_found',
        alarm: true,
        speech: 'Resi tidak ditemukan!',
        tracking_no: canonical,
        order_no: null,
        courier: detectCourier(canonical),
        channel: patternChannel !== 'unknown' ? patternChannel : 'unknown',
        is_printed: false,
        item_summary: null,
        customer_name: null,
        is_cod: false,
        message: `RESI TIDAK DITEMUKAN! ${canonical} belum masuk daftar cetak / database pesanan. Pastikan order sudah di-Sync & Diprint, atau klik "Catat Manual" jika paket benar valid.`,
      });
    }

    // Siapkan cek Live Cancel Marketplace SECARA PARALEL di Hop 2 (hemat 500–2500ms serial!)
    // Khusus Shopee: tetap cek live meski DB sempat `cancelled` / `IN_CANCEL` agar jika pembeli baru mencabut pembatalan,
    // scan outbound langsung self-heal dan lolos tanpa memblokir paket valid!
    const speculativeChannel =
      (primaryShp?.channel ? String(primaryShp.channel) : '') ||
      (patternChannel !== 'unknown' ? patternChannel : '');
    const canSelfHealShopeeCancel =
      speculativeChannel === 'shopee' &&
      (!earlyRetMatch || earlyRetMatch.return_kind === 'batal_gagal_kirim');
    const shouldSpeculativeLive =
      checkLiveMarketplace &&
      (!earlyShipCancelled || canSelfHealShopeeCancel) &&
      (!earlyRetMatch || canSelfHealShopeeCancel) &&
      !earlyStaffScanned &&
      linkedOrderNos.length > 0 &&
      (speculativeChannel === 'tiktok' || speculativeChannel === 'shopee');

    type LiveCancelResult = {
      cancelled: boolean;
      isPendingCancel?: boolean;
      liveActiveStatus?: string;
      reason: string;
      cancelOrderNosToUpdate: string[];
    };

    const runLiveCancelCheck = async (
      ch: string,
      orderNos: string[]
    ): Promise<LiveCancelResult> => {
      if (ch === 'tiktok') {
        const tiktokIds = orderNos.filter((o) => /^\d{8,}$/.test(o));
        if (tiktokIds.length === 0) return { cancelled: false, reason: '', cancelOrderNosToUpdate: [] };
        try {
          const store = await getConnectedTikTokStore(supabase);
          if (!store) return { cancelled: false, reason: '', cancelOrderNosToUpdate: [] };
          const det = await Promise.race([
            fetchTikTokOrderDetail({ store, orderIds: tiktokIds }),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1200)),
          ]);
          if (det && det.ok) {
            const cancelledLiveList = det.orders.filter((o) => {
              const st = String(o.status || '').toUpperCase();
              return st === 'CANCELLED' || st === 'CANCEL_COMPLETED';
            });
            if (cancelledLiveList.length > 0) {
              const first = cancelledLiveList[0];
              return {
                cancelled: true,
                reason: `Dibatalkan LIVE di TikTok Shop (${String(first.cancel_reason || 'Buyer/System Cancel')})`,
                cancelOrderNosToUpdate: cancelledLiveList
                  .map((o) => String(o.id || ''))
                  .filter(Boolean),
              };
            }
          }
        } catch {
          // Jangan gagalkan scan jika TikTok API sedang timeout
        }
      } else if (ch === 'shopee') {
        const shopeeSns = orderNos.filter((o) => /^[A-Z0-9]{10,24}$/i.test(o));
        if (shopeeSns.length === 0) return { cancelled: false, reason: '', cancelOrderNosToUpdate: [] };
        try {
          const shopeeStore = await getConnectedShopeeStore(supabase);
          if (!shopeeStore) return { cancelled: false, reason: '', cancelOrderNosToUpdate: [] };
          const det = await Promise.race([
            fetchShopeeOrderDetails({ store: shopeeStore, orderSnList: shopeeSns }),
            new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
          ]);
          if (det && det.ok && det.orders.length > 0) {
            const finalCancelledList = det.orders.filter((o) => {
              const st = String(o.order_status || '').toUpperCase();
              return st === 'CANCELLED' || st === 'TO_RETURN';
            });
            if (finalCancelledList.length > 0) {
              const first = finalCancelledList[0];
              const liveSt = String(first.order_status || '').toUpperCase();
              return {
                cancelled: true,
                isPendingCancel: false,
                reason: `Dibatalkan/RTS LIVE di Shopee (${liveSt}${first.cancel_reason ? `: ${String(first.cancel_reason)}` : ''})`,
                cancelOrderNosToUpdate: finalCancelledList
                  .filter((c) => String(c.order_status || '').toUpperCase() === 'CANCELLED' && c.order_sn)
                  .map((c) => String(c.order_sn)),
              };
            }
            const pendingCancelList = det.orders.filter(
              (o) => String(o.order_status || '').toUpperCase() === 'IN_CANCEL'
            );
            if (pendingCancelList.length > 0) {
              const first = pendingCancelList[0];
              const cReason = String(first.cancel_reason || first.buyer_cancel_reason || 'Pengajuan Pembeli').trim();
              return {
                cancelled: true,
                isPendingCancel: true,
                reason: `Pengajuan Batal LIVE di Shopee (IN_CANCEL — Belum Final: ${cReason})`,
                cancelOrderNosToUpdate: [],
              };
            }
            const activeStatuses = det.orders
              .map((o) => String(o.order_status || '').toUpperCase())
              .filter((st) =>
                ['READY_TO_SHIP', 'PROCESSED', 'RETRY_SHIP', 'SHIPPED', 'TO_CONFIRM_RECEIVE', 'COMPLETED'].includes(st)
              );
            if (activeStatuses.length === det.orders.length && activeStatuses.length > 0) {
              return {
                cancelled: false,
                liveActiveStatus: activeStatuses[0],
                reason: '',
                cancelOrderNosToUpdate: [],
              };
            }
          }
        } catch {
          // Jangan gagalkan scan jika Shopee API sedang timeout
        }
      }
      return { cancelled: false, reason: '', cancelOrderNosToUpdate: [] };
    };

    // HOP 2 (PARALEL PENUH): orders + returns by order_no + sibling double-scan check + Live Cancel Guard!
    const [{ data: ordRows }, { data: retByOrd }, { data: siblingShips }, speculativeLiveRes] =
      await Promise.all([
        linkedOrderNos.length > 0
          ? supabase
              .from('orders')
              .select('id, order_no, channel, status, customer_name, gross_amount, notes, order_items(sku, product_name, qty)')
              .in('order_no', linkedOrderNos)
          : Promise.resolve({ data: [] }),
        !earlyRetMatch && linkedOrderNos.length > 0
          ? supabase
              .from('returns')
              .select('id, return_no, order_no, reason, return_kind, arrival_status')
              .in('order_no', linkedOrderNos)
              .limit(1)
          : Promise.resolve({ data: [] }),
        !earlyStaffScanned && linkedOrderNos.length > 0
          ? supabase
              .from('shipments')
              .select('id, tracking_no, order_no, courier, delivery_status, scanned_by, shipped_at')
              .in('order_no', linkedOrderNos)
              .in('delivery_status', ['shipped', 'delivered'])
              .limit(10)
          : Promise.resolve({ data: [] }),
        shouldSpeculativeLive
          ? runLiveCancelCheck(speculativeChannel, linkedOrderNos)
          : Promise.resolve<LiveCancelResult | null>(null),
      ]);

    const orders = (ordRows ?? []) as Array<{
      id: string;
      order_no: string;
      channel: string;
      status: string;
      customer_name: string | null;
      gross_amount: number | null;
      notes: string | null;
      order_items?: Array<{ sku?: string; product_name?: string; qty?: number }>;
    }>;
    const primaryOrd = orders[0] ?? null;

    const matchedRet = (earlyRetMatch || retByOrd?.[0] || null) as {
      id: string;
      return_no: string;
      order_no: string;
      reason: string | null;
      return_kind: string | null;
      arrival_status: string | null;
    } | null;

    // Auto-deteksi Jasa Kirim & Marketplace 100% otomatis tanpa filter manual!
    // Jika pola resi jelas Instant (33x/34x... 19-digit Shopee Instant, GK- Gojek, IN- Grab, TSPX- Paxel),
    // selalu koreksi ke 'Instant' agar data lama yang salah cap 'ID Express' / 'Lainnya' langsung sembuh saat scan!
    const trackDetected = detectCourier(canonical);
    const storedCourier = primaryShp?.courier ? String(primaryShp.courier).trim() : '';
    const detectedCourier =
      trackDetected === 'Instant'
        ? 'Instant'
        : storedCourier && storedCourier !== 'Lainnya'
          ? storedCourier
          : trackDetected;
    const resolvedChannel =
      primaryOrd?.channel ||
      (primaryShp?.channel ? String(primaryShp.channel) : '') ||
      (patternChannel !== 'unknown' ? patternChannel : 'tiktok');
    const isPrintedInSystem = linkedOrderNos.some((ono) => printStatusMap.has(ono));

    const itemSummaryFromOrd = primaryOrd?.order_items?.length
      ? primaryOrd.order_items
          .map((it) => `${it.qty || 1}x ${it.sku || it.product_name || 'Item'}`)
          .join(', ')
      : null;
    const itemSummary =
      (primaryShp?.item_summary ? String(primaryShp.item_summary) : null) ||
      itemSummaryFromOrd;
    const customerName = primaryOrd?.customer_name || null;
    const isCod = Boolean(
      String(primaryShp?.order_note || primaryOrd?.notes || '')
        .toUpperCase()
        .includes('COD') &&
        !String(primaryShp?.order_note || primaryOrd?.notes || '')
          .toUpperCase()
          .includes('NON-COD')
    );

    // 4. CEK BATAL / RTS / RETUR DARI DB
    const dbHasPendingCancelFlag = uniqueShipments.some((s) =>
      /^IN_CANCEL/i.test(String(s.courier_last_status || '').trim())
    );
    let isCancelled =
      earlyShipCancelled ||
      dbHasPendingCancelFlag ||
      orders.some(
        (o) =>
          o.status === 'cancelled' ||
          o.status === 'returned' ||
          String(o.notes || '').toUpperCase().includes('[TO_RETURN')
      ) ||
      Boolean(matchedRet);
    let isPendingCancelOnly = dbHasPendingCancelFlag && !earlyShipCancelled && !matchedRet;
    let cancelReason = isCancelled
      ? matchedRet?.reason ||
        (dbHasPendingCancelFlag
          ? 'Pengajuan Batal Shopee (IN_CANCEL — belum final)'
          : 'Pesanan berstatus BATAL / RTS di sistem')
      : '';

    // 4B. JIKA RESI TIDAK TERDAFTAR SAMA SEKALI DI DB (belum sync / bukan resi valid)
    if (!isCancelled && uniqueShipments.length === 0 && orders.length === 0 && !forceUnknown) {
      return NextResponse.json({
        ok: true,
        result: 'not_found',
        alarm: true,
        speech: 'Resi tidak ditemukan!',
        tracking_no: canonical,
        order_no: null,
        courier: detectedCourier,
        channel: patternChannel !== 'unknown' ? patternChannel : 'unknown',
        is_printed: false,
        item_summary: null,
        customer_name: null,
        is_cod: false,
        message: `RESI TIDAK DITEMUKAN! ${canonical} belum masuk daftar cetak / database pesanan. Pastikan order sudah di-Sync & Diprint, atau klik "Catat Manual" jika paket benar valid.`,
      });
    }

    // 5. LIVE MARKETPLACE CANCEL GUARD + AUTO-HEAL BATAL DICABUT PEMBELI (Shopee)
    let liveCancelOrderNosToUpdate: string[] = [];
    const canLiveHealCancelledShopee =
      isCancelled &&
      resolvedChannel === 'shopee' &&
      (!matchedRet || matchedRet.return_kind === 'batal_gagal_kirim') &&
      !orders.some((o) => o.status === 'returned');
    if (
      (!isCancelled || canLiveHealCancelledShopee) &&
      checkLiveMarketplace &&
      !earlyStaffScanned &&
      linkedOrderNos.length > 0
    ) {
      const liveRes =
        shouldSpeculativeLive && speculativeChannel === resolvedChannel
          ? speculativeLiveRes
          : await runLiveCancelCheck(resolvedChannel, linkedOrderNos);
      if (liveRes?.cancelled) {
        isCancelled = true;
        isPendingCancelOnly = Boolean(liveRes.isPendingCancel);
        cancelReason = liveRes.reason;
        liveCancelOrderNosToUpdate = liveRes.cancelOrderNosToUpdate;
      } else if (isCancelled && liveRes?.liveActiveStatus && resolvedChannel === 'shopee') {
        // Pembeli sudah MENCABUT pembatalan di Shopee (status live kini PROCESSED/READY_TO_SHIP/SHIPPED)!
        // Pulihkan order, shipment, dan hapus retur batal prematur agar scan langsung lolos!
        isCancelled = false;
        isPendingCancelOnly = false;
        cancelReason = '';
        if (!dryRun) {
          const healOrders = [...linkedOrderNos];
          if (uniqueShipments.length > 0) {
            await supabase
              .from('shipments')
              .update({
                delivery_status: 'pending_scan',
                is_pinned: false,
                issue_tag: null,
                courier_last_status: null,
              })
              .in(
                'id',
                uniqueShipments.map((s) => String(s.id))
              );
          }
          await Promise.all([
            supabase
              .from('orders')
              .update({ status: 'completed' })
              .in('order_no', healOrders)
              .eq('status', 'cancelled'),
            supabase
              .from('returns')
              .delete()
              .in('order_no', healOrders)
              .eq('channel', 'shopee')
              .eq('return_kind', 'batal_gagal_kirim')
              .eq('office_scanned', false)
              .eq('status', 'pending'),
          ]);
          after(async () => {
            try {
              const shpStore = await getConnectedShopeeStore(supabase);
              if (shpStore) {
                for (const sn of healOrders) {
                  await syncSingleShopeeOrderBySn(supabase, shpStore, sn, canonical);
                }
              }
            } catch (err) {
              console.error('[scan_outbound:after:heal_uncancel]', err);
            }
          });
        }
      }
    }

    // JIKA PENGAJUAN BATAL (IN_CANCEL — BELUM FINAL) -> HOLD TANPA MENCANCEL ORDER & TANPA RETUR PALSU!
    if (isCancelled && isPendingCancelOnly) {
      if (!dryRun && uniqueShipments.length > 0) {
        await supabase
          .from('shipments')
          .update({
            is_pinned: true,
            issue_tag: 'Pengajuan Batal Shopee (IN_CANCEL) — Belum Final',
            courier_last_status: `IN_CANCEL (${cancelReason.slice(0, 120)})`,
            courier_last_checked_at: new Date().toISOString(),
          })
          .in(
            'id',
            uniqueShipments.map((s) => String(s.id))
          );
      }

      return NextResponse.json({
        ok: true,
        result: 'cancelled',
        alarm: true,
        speech: 'Pengajuan batal! Cek Shopee dulu!',
        tracking_no: canonical,
        order_no: linkedOrderNos[0] || null,
        courier: detectedCourier,
        channel: resolvedChannel,
        is_printed: isPrintedInSystem,
        item_summary: itemSummary,
        customer_name: customerName,
        is_cod: isCod,
        message: `TAHAN DULU! ${cancelReason} — Pembeli baru mengajukan pembatalan (belum final). Cek Seller Center Shopee; jika pembeli mencabut pembatalan, scan ulang akan otomatis lolos!`,
      });
    }

    // JIKA BATAL / RTS FINAL -> STOP! BUNYIKAN SUARA "BATAL!" & OTOMATIS MASUKKAN KE ANTRIAN MERAH!
    if (isCancelled) {
      if (!dryRun) {
        if (uniqueShipments.length > 0) {
          await supabase
            .from('shipments')
            .update({
              delivery_status: 'cancelled',
              is_pinned: true,
              issue_tag: 'STOP! Batal/RTS Terdeteksi Saat Scan Outbound',
            })
            .in(
              'id',
              uniqueShipments.map((s) => String(s.id))
            );
        }
        const primaryOrderNo = linkedOrderNos[0] || `BATAL-${canonical}`;
        const capturedCancelReason = cancelReason;
        const capturedOrdersToCancel = [...liveCancelOrderNosToUpdate];
        after(async () => {
          try {
            if (capturedOrdersToCancel.length > 0) {
              await supabase
                .from('orders')
                .update({ status: 'cancelled' })
                .in('order_no', capturedOrdersToCancel);
            }
            await ensureRedReturnRecord({
              orderNo: primaryOrderNo,
              trackingNo: canonical,
              channel: resolvedChannel,
              courier: detectedCourier,
              reason: `${capturedCancelReason} — Tertangkap saat scan validasi gudang! Cek fisik & kembalikan barang ke rak.`,
              itemSummary,
              customerName,
              refundAmount: Number(primaryOrd?.gross_amount || 0),
            });
          } catch (err) {
            console.error('[scan_outbound:after:cancelled]', err);
          }
        });
      }

      return NextResponse.json({
        ok: true,
        result: 'cancelled',
        alarm: true,
        speech: 'Batal! Paket batal!',
        tracking_no: canonical,
        order_no: linkedOrderNos[0] || null,
        courier: detectedCourier,
        channel: resolvedChannel,
        is_printed: isPrintedInSystem,
        item_summary: itemSummary,
        customer_name: customerName,
        is_cod: isCod,
        message: `STOP! PAKET BATAL / RTS (${cancelReason}) — JANGAN SERAHKAN KE KURIR! Paket otomatis masuk antrian Merah Validasi Fisik.`,
      });
    }

    // 6. CEK DOUBLE SCAN & DOUBLE PAKET (hasil siblingShips sudah siap dari Hop 2 — 0ms tambahan!)
    let alreadyStaffScanned = earlyStaffScanned;
    let doubleReason: 'rescan' | 'double_package_same_order' = 'rescan';

    if (!alreadyStaffScanned && siblingShips && siblingShips.length > 0) {
      const scannedSibling = (siblingShips as Array<Record<string, unknown>>).find((s) =>
        isStaffScanned(String(s.scanned_by || ''))
      );
      if (scannedSibling) {
        alreadyStaffScanned = scannedSibling;
        doubleReason = 'double_package_same_order';
      }
    }

    if (alreadyStaffScanned) {
      const prevTime = alreadyStaffScanned.shipped_at
        ? new Date(String(alreadyStaffScanned.shipped_at)).toLocaleTimeString('id-ID', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
            timeZone: 'Asia/Jakarta',
          })
        : '-';
      return NextResponse.json({
        ok: true,
        result: 'duplicate',
        double_reason: doubleReason,
        alarm: true,
        speech: 'Double! Double! Double!',
        tracking_no: canonical,
        order_no: linkedOrderNos[0] || null,
        courier: detectedCourier,
        channel: resolvedChannel,
        is_printed: isPrintedInSystem,
        item_summary: itemSummary,
        customer_name: customerName,
        is_cod: isCod,
        scanned_by: alreadyStaffScanned.scanned_by,
        shipped_at: alreadyStaffScanned.shipped_at,
        message:
          doubleReason === 'double_package_same_order'
            ? `DOUBLE PAKET! Pesanan #${linkedOrderNos[0]} SUDAH PERNAH DISCAN OK dengan resi ${String(alreadyStaffScanned.tracking_no || canonical)} oleh ${String(alreadyStaffScanned.scanned_by || 'Tim Gudang')} pukul ${prevTime} WIB! Cek kemungkinan cetak/packing ganda!`
            : `DOUBLE SCAN! Resi ${canonical} sudah pernah di-scan OK oleh ${String(alreadyStaffScanned.scanned_by || 'Tim Gudang')} pukul ${prevTime} WIB.`,
      });
    }

    // 7 & 8. SIMPAN STATUS TERVALIDASI OK + CEK RISIKO PEMBELI SECARA PARALEL (hemat 1 full DB hop!)
    const shouldCheckBuyerRisk = Boolean(
      customerName && customerName.length >= 3 && customerName !== '-' && !customerName.includes('*')
    );

    const writePromise = !dryRun
      ? uniqueShipments.length > 0
        ? supabase
            .from('shipments')
            .update({
              delivery_status: 'shipped',
              shipped_at: nowIso,
              scanned_by: operatorName,
              courier: detectedCourier,
            })
            .in(
              'id',
              uniqueShipments.map((s) => String(s.id))
            )
        : supabase.from('shipments').insert({
            tracking_no: canonical,
            order_no: linkedOrderNos[0] || null,
            channel: resolvedChannel,
            courier: detectedCourier,
            scanned_by: operatorName,
            shipped_at: nowIso,
            delivery_status: 'shipped',
            item_summary: itemSummary,
            is_pinned: detectedCourier === 'Lainnya',
            issue_tag: detectedCourier === 'Lainnya' ? 'Kurir Tidak Terdeteksi' : null,
          })
      : Promise.resolve(null);

    const buyerRiskPromise = shouldCheckBuyerRisk
      ? supabase
          .from('returns')
          .select('id', { count: 'exact', head: true })
          .neq('status', 'rejected')
          .ilike('buyer_username', customerName!)
      : Promise.resolve({ count: 0 });

    const [, buyerRiskRes] = await Promise.all([writePromise, buyerRiskPromise]);
    const priorRetCount = buyerRiskRes?.count ?? 0;
    const buyerWarning =
      priorRetCount >= 2
        ? `Pembeli ini punya riwayat ${priorRetCount}x retur/batal — pastikan QC barang & alamat ekstra teliti!`
        : null;

    return NextResponse.json({
      ok: true,
      result: 'ok',
      alarm: false,
      speech: 'Oke',
      tracking_no: canonical,
      order_no: linkedOrderNos[0] || null,
      combined_count: uniqueShipments.length > 1 ? uniqueShipments.length : 1,
      courier: detectedCourier,
      channel: resolvedChannel,
      is_printed: isPrintedInSystem,
      item_summary: itemSummary,
      customer_name: customerName,
      is_cod: isCod,
      buyer_warning: buyerWarning,
      message: uniqueShipments.length > 1
        ? `OKE! Paket Gabungan (${uniqueShipments.length} order · ${resolvedChannel.toUpperCase()} · ${detectedCourier}) tervalidasi siap kirim.`
        : linkedOrderNos[0]
          ? `OKE! ${resolvedChannel.toUpperCase()} · ${detectedCourier} • ${itemSummary || `Order ${linkedOrderNos[0]}`} tervalidasi siap kirim.${!isPrintedInSystem ? ' (Catatan: belum tercatat di log cetak Ops Hub)' : ''}`
          : `OKE! Resi ${canonical} (${resolvedChannel.toUpperCase()} · ${detectedCourier}) tercatat terkirim.`,
    });
  }

  // ==========================================================================
  // ACTION 2: CEK ULANG BATAL TELAT & GAGAL SCAN JASA KIRIM (LIVE TIKTOK & SHOPEE)
  // ==========================================================================
  if (action === 'recheck_late_cancels_live') {
    const [ttStore, shpStore] = await Promise.all([
      getConnectedTikTokStore(supabase),
      getConnectedShopeeStore(supabase),
    ]);
    if (!ttStore && !shpStore) {
      return NextResponse.json(
        { ok: false, error: 'Belum ada toko TikTok Shop maupun Shopee yang terhubung OAuth.' },
        { status: 400 }
      );
    }

    const tenDaysAgo = new Date(Date.now() - 10 * 86400 * 1000).toISOString();
    const { data: recentShipments } = await fetchAllRows<{
      id: string;
      tracking_no: string;
      order_no: string | null;
      channel: string;
      courier: string | null;
      delivery_status: string;
      courier_last_status: string | null;
      scanned_by: string | null;
      shipped_at: string | null;
      item_summary: string | null;
    }>(
      (from, to) =>
        supabase
          .from('shipments')
          .select('id, tracking_no, order_no, channel, courier, delivery_status, courier_last_status, scanned_by, shipped_at, item_summary')
          .in('channel', ['tiktok', 'shopee'])
          .in('delivery_status', ['shipped', 'pending_scan'])
          .gte('created_at', tenDaysAgo)
          .order('shipped_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 5000 }
    );

    const ttCandidates = recentShipments.filter(
      (s) => s.channel === 'tiktok' && s.order_no && /^\d{8,}$/.test(String(s.order_no))
    );
    const shpCandidates = recentShipments.filter(
      (s) => s.channel === 'shopee' && s.order_no && /^[A-Z0-9]{10,24}$/i.test(String(s.order_no))
    );

    // Prioritaskan paket yang sudah scan gudang namun `courier_last_status` masih kosong/belum scan kurir (TERLAMA duluan!)
    // agar paket 3-4 hari lalu yang belum terupdate status kurirnya selalu langsung terkejar!
    const sortByPriority = <
      T extends {
        scanned_by: string | null;
        delivery_status: string;
        courier_last_status: string | null;
        shipped_at: string | null;
      },
    >(
      arr: T[]
    ) =>
      arr.sort((a, b) => {
        const rank = (x: T) => {
          const staff = isStaffScanned(x.scanned_by);
          const unscanned = isCourierUnscannedStatus(x.courier_last_status);
          if (staff && x.delivery_status === 'shipped' && unscanned) return 0;
          if (staff) return 1;
          return 2;
        };
        const ra = rank(a);
        const rb = rank(b);
        if (ra !== rb) return ra - rb;
        const ta = a.shipped_at ? new Date(a.shipped_at).getTime() : 0;
        const tb = b.shipped_at ? new Date(b.shipped_at).getTime() : 0;
        // Untuk antrean unscanned: terlama dulu; untuk lainnya: terbaru dulu
        return ra === 0 ? ta - tb : tb - ta;
      });
    sortByPriority(ttCandidates);
    sortByPriority(shpCandidates);

    const ttOrderIds = ttStore
      ? Array.from(new Set(ttCandidates.map((s) => String(s.order_no)))).slice(0, 500)
      : [];
    const shpOrderSns = shpStore
      ? Array.from(new Set(shpCandidates.map((s) => String(s.order_no)))).slice(0, 500)
      : [];

    const liveStatusByOrder = new Map<
      string,
      { channel: 'tiktok' | 'shopee'; status: string; cancelReason: string }
    >();

    // Cek API LIVE TikTok Shop & Shopee SECARA PARALEL agar cepat (tidak menunggu satu per satu!)
    await Promise.all([
      (async () => {
        if (!ttStore || ttOrderIds.length === 0) return;
        const chunks: string[][] = [];
        for (let i = 0; i < ttOrderIds.length; i += 50) {
          chunks.push(ttOrderIds.slice(i, i + 50));
        }
        const results = await Promise.all(
          chunks.map((chunk) =>
            fetchTikTokOrderDetail({
              store: ttStore,
              orderIds: chunk,
            })
          )
        );
        for (const det of results) {
          if (!det.ok) continue;
          for (const o of det.orders) {
            const oid = String(o.id || o.order_id || '').trim();
            const st = String(o.status || '').toUpperCase();
            if (oid) {
              liveStatusByOrder.set(oid, {
                channel: 'tiktok',
                status: st,
                cancelReason: String(o.cancel_reason || '').trim(),
              });
            }
          }
        }
      })(),
      (async () => {
        if (!shpStore || shpOrderSns.length === 0) return;
        const chunks: string[][] = [];
        for (let i = 0; i < shpOrderSns.length; i += 50) {
          chunks.push(shpOrderSns.slice(i, i + 50));
        }
        const results = await Promise.all(
          chunks.map((chunk) =>
            fetchShopeeOrderDetails({
              store: shpStore,
              orderSnList: chunk,
            })
          )
        );
        for (const det of results) {
          if (!det.ok) continue;
          for (const o of det.orders) {
            const sn = String(o.order_sn || '').trim();
            const st = String(o.order_status || '').toUpperCase();
            if (sn) {
              const pkgs = Array.isArray(o.package_list)
                ? (o.package_list as Array<Record<string, unknown>>)
                : [];
              const logSt = String(pkgs[0]?.logistics_status || '').trim();
              const baseReason = String(o.cancel_reason || o.cancel_by || '').trim();
              const mergedReason = [baseReason, logSt.toUpperCase().includes('FAILED') ? logSt : '']
                .filter(Boolean)
                .join(' | ');
              liveStatusByOrder.set(sn, {
                channel: 'shopee',
                status: st,
                cancelReason: mergedReason,
              });
            }
          }
        }
      })(),
    ]);

    let lateCancelsFound = 0;
    let addedToValidationRed = 0;
    let courierNotPickedUpCount = 0;
    let courierConfirmedInTransit = 0;
    const nowMs = Date.now();
    const allCandidates = [...ttCandidates, ...shpCandidates];

    // Kelompokkan update status biasa secara batch (.in('id', ...)) agar tidak menjalankan 1000 query satu-persatu!
    const inTransitByStatus = new Map<string, string[]>();
    const deliveredByStatus = new Map<string, string[]>();
    const notPickedByStatus = new Map<string, string[]>();
    const failedDeliveryJobs: Array<{
      s: (typeof allCandidates)[number];
      oid: string;
      live: { channel: 'tiktok' | 'shopee'; status: string; cancelReason: string };
      chLabel: string;
    }> = [];
    const cancelledJobs: Array<{
      s: (typeof allCandidates)[number];
      oid: string;
      live: { channel: 'tiktok' | 'shopee'; status: string; cancelReason: string };
      staffScanned: boolean;
      chLabel: string;
    }> = [];

    for (const s of allCandidates) {
      const oid = String(s.order_no || '');
      const live = liveStatusByOrder.get(oid);
      if (!live) continue;

      const chLabel = live.channel === 'shopee' ? 'Shopee' : 'TikTok';
      const staffScanned = isStaffScanned(s.scanned_by);
      const scanMs = s.shipped_at ? new Date(s.shipped_at).getTime() : 0;
      const hoursSinceScan = scanMs > 0 ? (nowMs - scanMs) / 3600000 : 0;

      if (live.status === 'CANCELLED' || live.status === 'CANCEL_COMPLETED') {
        if (staffScanned || s.delivery_status === 'shipped') {
          lateCancelsFound += 1;
        }
        cancelledJobs.push({ s, oid, live, staffScanned, chLabel });
      } else if (live.status === 'IN_CANCEL') {
        // Pengajuan batal Shopee (IN_CANCEL) belum final — cukup tandai peringatan di `courier_last_status` tanpa mencancel order / buat retur palsu!
        const label = `IN_CANCEL (${live.cancelReason || 'Pengajuan Pembeli'})`;
        const list = notPickedByStatus.get(label) ?? [];
        list.push(s.id);
        notPickedByStatus.set(label, list);
      } else if (live.status === 'TO_RETURN' || live.status === 'FAILED_DELIVERY') {
        failedDeliveryJobs.push({ s, oid, live, chLabel });
      } else if (
        (live.status === 'AWAITING_COLLECTION' ||
          live.status === 'AWAITING_SHIPMENT' ||
          live.status === 'READY_TO_SHIP' ||
          live.status === 'PROCESSED') &&
        staffScanned &&
        hoursSinceScan >= 4
      ) {
        courierNotPickedUpCount += 1;
        const label = `BELUM DISCAN KURIR (${live.status})`;
        const list = notPickedByStatus.get(label) ?? [];
        list.push(s.id);
        notPickedByStatus.set(label, list);
      } else if (live.status === 'DELIVERED' || live.status === 'COMPLETED') {
        courierConfirmedInTransit += 1;
        const list = deliveredByStatus.get(live.status) ?? [];
        list.push(s.id);
        deliveredByStatus.set(live.status, list);
      } else if (
        live.status === 'IN_TRANSIT' ||
        live.status === 'SHIPPED' ||
        live.status === 'TO_CONFIRM_RECEIVE'
      ) {
        courierConfirmedInTransit += 1;
        const list = inTransitByStatus.get(live.status) ?? [];
        list.push(s.id);
        inTransitByStatus.set(live.status, list);
      }
    }

    const batchUpdatePromises: Array<PromiseLike<unknown>> = [];
    for (const [statusLabel, ids] of deliveredByStatus.entries()) {
      for (let i = 0; i < ids.length; i += 200) {
        batchUpdatePromises.push(
          supabase
            .from('shipments')
            .update({
              delivery_status: 'delivered',
              courier_last_status: statusLabel,
              courier_last_checked_at: nowIso,
            })
            .in('id', ids.slice(i, i + 200))
        );
      }
    }
    for (const [statusLabel, ids] of inTransitByStatus.entries()) {
      for (let i = 0; i < ids.length; i += 200) {
        batchUpdatePromises.push(
          supabase
            .from('shipments')
            .update({
              delivery_status: 'shipped',
              courier_last_status: statusLabel,
              courier_last_checked_at: nowIso,
            })
            .in('id', ids.slice(i, i + 200))
        );
      }
    }
    for (const [statusLabel, ids] of notPickedByStatus.entries()) {
      for (let i = 0; i < ids.length; i += 200) {
        batchUpdatePromises.push(
          supabase
            .from('shipments')
            .update({ courier_last_status: statusLabel, courier_last_checked_at: nowIso })
            .in('id', ids.slice(i, i + 200))
        );
      }
    }

    // Proses paket batal + gagal kirim + batch update status kurir + sync retur 5 hari terbaru (TikTok & Shopee) secara paralel
    const [, , , ttRetSync, shpRetSync] = await Promise.all([
      Promise.all(batchUpdatePromises),
      (async () => {
        for (const job of cancelledJobs) {
          await Promise.all([
            supabase.from('orders').update({ status: 'cancelled' }).eq('order_no', job.oid),
            supabase
              .from('shipments')
              .update({
                delivery_status: 'cancelled',
                is_pinned: job.staffScanned,
                issue_tag: job.staffScanned
                  ? 'Batal Telat (Sudah Scan Gudang — Gagal Scan Kurir)'
                  : `Dibatalkan Live ${job.chLabel}`,
                courier_last_status: `CANCELLED (${job.live.cancelReason || 'Batal'})`,
                courier_last_checked_at: nowIso,
              })
              .eq('id', job.s.id),
          ]);
          // HANYA masukkan ke antrian Validasi Fisik Merah jika paket memang sudah discan keluar / sudah RTS
          // dan bukan paket hilang yg sudah dikompensasi!
          const isLostComp = /parcel\s*lost|paket\s*hilang|lost\s*in\s*transit|hilang/i.test(
            job.live.cancelReason || ''
          );
          const isFailDel =
            !isLostComp &&
            /pengiriman.*gagal|penghantaran.*gagal|failed\s*delivery|delivery\s*failed|logistics_delivery_failed|gagal\s*kirim|ditolak|undeliver/i.test(
              job.live.cancelReason || ''
            );
          if (!isLostComp && (job.staffScanned || job.s.delivery_status === 'shipped' || isFailDel)) {
            const ins = await ensureRedReturnRecord({
              orderNo: job.oid,
              trackingNo: job.s.tracking_no,
              channel: job.live.channel,
              courier: job.s.courier || detectCourier(stripTrackingSuffix(job.s.tracking_no)),
              reason: isFailDel
                ? `Pengiriman Gagal / Ditolak Pembeli (${job.live.cancelReason || `Failed ${job.chLabel}`})`
                : job.staffScanned
                  ? `Batal Telat Setelah Scan Gudang — Sudah RTS (${job.live.cancelReason || `Cancel ${job.chLabel}`})`
                  : `Resi Batal Sudah RTS (${job.live.cancelReason || `Cancel ${job.chLabel}`})`,
              itemSummary: job.s.item_summary,
              returnKind: isFailDel ? 'pengiriman_gagal' : 'batal_gagal_kirim',
            });
            if (ins.inserted) addedToValidationRed += 1;
          }
        }
      })(),
      (async () => {
        for (const job of failedDeliveryJobs) {
          await Promise.all([
            supabase.from('orders').update({ status: 'returned' }).eq('order_no', job.oid),
            supabase
              .from('shipments')
              .update({
                delivery_status: 'returned',
                is_pinned: true,
                issue_tag: `Pengiriman Gagal / Retur Kurir (${job.live.status})`,
                courier_last_status: job.live.status,
                courier_last_checked_at: nowIso,
              })
              .eq('id', job.s.id),
          ]);
          const ins = await ensureRedReturnRecord({
            orderNo: job.oid,
            trackingNo: job.s.tracking_no,
            channel: job.live.channel,
            courier: job.s.courier || detectCourier(stripTrackingSuffix(job.s.tracking_no)),
            reason: `Pengiriman Gagal / Ditolak Pembeli (${job.chLabel} ${job.live.status})`,
            itemSummary: job.s.item_summary,
            returnKind: 'pengiriman_gagal',
          });
          if (ins.inserted) addedToValidationRed += 1;
        }
      })(),
      ttStore ? syncTikTokReturnsAndFailedPackages(supabase, ttStore, 5) : Promise.resolve(null),
      shpStore ? syncShopeeReturnsAndFailedPackages(supabase, shpStore, 5) : Promise.resolve(null),
    ]);
    invalidateServerCache('resi:workflow:');
    const totalChecked = ttOrderIds.length + shpOrderSns.length;
    const totalAddedRed =
      addedToValidationRed +
      (ttRetSync?.returns_inserted || 0) +
      (ttRetSync?.rts_cancelled_inserted || 0) +
      (shpRetSync?.returns_inserted || 0) +
      (shpRetSync?.rts_cancelled_inserted || 0);

    await logActivity(auth.user, {
      module: 'resi',
      action: 'recheck_late_cancels_live',
      summary: `Cek Ulang Batal Telat Live (TikTok & Shopee): ${totalChecked} order dicek, ${lateCancelsFound} batal telat, ${courierNotPickedUpCount} belum discan kurir, +${totalAddedRed} masuk antrian Merah.`,
      metadata: {
        checked_tiktok: ttOrderIds.length,
        checked_shopee: shpOrderSns.length,
        lateCancelsFound,
        courierNotPickedUpCount,
        addedToValidationRed: totalAddedRed,
        courierConfirmedInTransit,
      },
    });

    return NextResponse.json({
      ok: true,
      checked_orders: totalChecked,
      late_cancels_found: lateCancelsFound,
      courier_not_picked_up_count: courierNotPickedUpCount,
      courier_confirmed_in_transit: courierConfirmedInTransit,
      added_to_validation_red: totalAddedRed,
      message: `Cek Ulang Selesai! ${totalChecked} resi (TikTok: ${ttOrderIds.length}, Shopee: ${shpOrderSns.length}) dicek LIVE: ${lateCancelsFound} Batal Telat, ${courierNotPickedUpCount} belum discan kurir (>4 jam), ${courierConfirmedInTransit} aman dibawa kurir.`,
    });
  }

  // ==========================================================================
  // ACTION 3: SCAN VALIDASI FISIK RETUR / BATAL / GAGAL (MERAH -> HIJAU AUTO-APPROVE!)
  // ==========================================================================
  if (action === 'scan_validate_arrival') {
    const rawCode = String(body.code || body.tracking_no || '').trim().toUpperCase();
    if (!rawCode || rawCode.length < 5) {
      return NextResponse.json(
        { ok: false, error: 'Barcode resi / no. pesanan wajib diisi.' },
        { status: 400 }
      );
    }

    const canonical = canonicalizeTrackingForCourier(stripTrackingSuffix(rawCode));
    const trackingVariants = expandSicepatTrackingVariants(canonical);
    const condition: 'good' | 'damaged' =
      body.condition === 'damaged' ? 'damaged' : 'good';
    const autoRestock = body.auto_restock !== false;
    const note = body.note ? String(body.note).trim() : null;
    const incomingKind =
      body.incoming_kind === 'retur_pembeli' ? 'retur_pembeli' : 'batal_gagal_kirim';

    // 1. Cari cocok di tabel returns (return_tracking_no, original_tracking_no, prefix #suffix, atau order_no)
    const [r1, r2, r3, r4] = await Promise.all([
      supabase.from('returns').select('*').in('return_tracking_no', trackingVariants).limit(1),
      supabase.from('returns').select('*').in('original_tracking_no', trackingVariants).limit(1),
      supabase.from('returns').select('*').eq('order_no', rawCode).limit(1),
      supabase.from('returns').select('*').ilike('original_tracking_no', `${canonical}#%`).limit(1),
    ]);

    let matched = (r1.data?.[0] || r2.data?.[0] || r3.data?.[0] || r4.data?.[0] || null) as Record<
      string,
      unknown
    > | null;

    // 2. Fallback: jika belum ada di tabel returns, cek shipments & orders (mis. paket batal/RTS datang sebelum download list!)
    let createdOnTheFly = false;
    if (!matched) {
      const [{ data: shp1 }, { data: shp2 }, { data: shp3 }] = await Promise.all([
        supabase.from('shipments').select('*').in('tracking_no', trackingVariants).limit(1),
        supabase.from('shipments').select('*').ilike('tracking_no', `${canonical}#%`).limit(1),
        supabase.from('shipments').select('*').eq('order_no', rawCode).limit(1),
      ]);
      const shp = (shp1?.[0] || shp2?.[0] || shp3?.[0] || null) as Record<string, unknown> | null;
      const ordNo = shp?.order_no
        ? String(shp.order_no)
        : /^\d{8,}$/.test(rawCode)
          ? rawCode
          : `SCAN-${canonical.slice(-8)}`;

      // Coba cek apakah sudah ada return berdasarkan order_no hasil lookup shipment
      if (shp?.order_no) {
        const { data: retByShpOrd } = await supabase
          .from('returns')
          .select('*')
          .eq('order_no', String(shp.order_no))
          .limit(1)
          .maybeSingle();
        if (retByShpOrd) {
          matched = retByShpOrd as Record<string, unknown>;
        }
      }

      if (!matched) {
        // Ambil detail item dari orders jika ada
        let orderId: string | null = null;
        let variantId: string | null = null;
        let sku = 'MENUNGGU-DATA-MP';
        let qty = 1;
        let itemSummary = shp?.item_summary ? String(shp.item_summary) : null;
        let customerName: string | null = null;
        let refundAmount = 0;
        let channel = shp?.channel ? String(shp.channel) : 'tiktok';

        if (!ordNo.startsWith('SCAN-')) {
          const { data: ord } = await supabase
            .from('orders')
            .select('id, channel, customer_name, gross_amount, order_items(variant_id, sku, product_name, qty)')
            .eq('order_no', ordNo)
            .maybeSingle();
          if (ord) {
            orderId = String(ord.id);
            channel = String(ord.channel || channel);
            customerName = ord.customer_name ? String(ord.customer_name) : null;
            refundAmount = Number(ord.gross_amount || 0);
            const items = Array.isArray(ord.order_items)
              ? (ord.order_items as Array<{
                  variant_id?: string | null;
                  sku?: string | null;
                  product_name?: string | null;
                  qty?: number | null;
                }>)
              : [];
            if (items.length > 0) {
              variantId = items[0].variant_id || null;
              sku = String(items[0].sku || 'UNKNOWN').toUpperCase();
              qty = Math.max(1, items.reduce((s, it) => s + Number(it.qty || 1), 0));
              if (!itemSummary) {
                itemSummary = items
                  .map((it) => `${it.qty || 1}x ${it.sku || it.product_name || 'Item'}`)
                  .join(', ')
                  .slice(0, 220);
              }
            }
          }
        }

        const courier = shp?.courier ? String(shp.courier) : detectCourier(canonical);
        const safeChannel = ['shopee', 'tiktok', 'lazada', 'reseller'].includes(channel)
          ? channel
          : 'tiktok';
        const retNo = `RET-VALID-${todayCompact}-${Math.floor(1000 + Math.random() * 9000)}`;

        const { data: insertedRet, error: insErr } = await supabase
          .from('returns')
          .insert({
            return_no: retNo,
            order_id: orderId,
            order_no: ordNo,
            channel: safeChannel,
            variant_id: variantId,
            sku,
            qty,
            reason: shp
              ? 'Validasi Fisik Kantor (Paket Batal/Gagal/Retur Datang)'
              : 'Scan Fisik Masuk Kantor (Belum di daftar marketplace — otomatis rekonsiliasi saat upload)',
            status: 'pending',
            refund_amount: Math.round(refundAmount),
            original_tracking_no: shp ? canonical : null,
            return_tracking_no: shp ? null : canonical,
            courier,
            arrival_status: 'belum_datang',
            office_scanned: false,
            return_kind: incomingKind,
            item_summary: itemSummary || `${qty}x ${sku}`,
            buyer_username: customerName,
            source_format: shp ? 'office_scan_matched_shipment' : 'office_daily_scan',
          })
          .select('*')
          .single();

        if (insErr || !insertedRet) {
          return NextResponse.json(
            { ok: false, error: insErr?.message || 'Gagal mencatat paket masuk.' },
            { status: 500 }
          );
        }
        matched = insertedRet as Record<string, unknown>;
        createdOnTheFly = true;
      }
    }

    // 3. Cek apakah sudah HIJAU & APPROVED sebelumnya (Anti-Double Restock!)
    const alreadyGreenApproved =
      matched.arrival_status === 'sudah_datang' &&
      matched.office_scanned !== false &&
      (matched.status === 'valid_restock' || matched.status === 'valid_damaged');

    if (alreadyGreenApproved) {
      return NextResponse.json({
        ok: true,
        result: 'duplicate',
        color: 'green',
        alarm: true,
        speech: 'Sudah hijau! Paket ini sudah di-approve sebelumnya!',
        tracking_no: canonical,
        order_no: String(matched.order_no || ''),
        return_no: String(matched.return_no || ''),
        sku: String(matched.sku || ''),
        item_summary: String(matched.item_summary || matched.sku || ''),
        return_row: matched,
        message: `SUDAH HIJAU (APPROVED)! Paket ${matched.return_no} (Order ${matched.order_no}) sudah pernah divalidasi oleh ${String(matched.validated_by || matched.received_by || 'Tim Gudang')} — stok tidak ditambah ganda.`,
      });
    }

    // 4. Lengkapi daftar item/variant + cek anti-double-restock SECARA PARALEL (hemat 1 full DB hop!)
    let resolvedVariantId = matched.variant_id ? String(matched.variant_id) : null;
    let resolvedSku = String(matched.sku || 'UNKNOWN');
    const resolvedQty = Math.max(1, Number(matched.qty || 1));
    let orderItemsForRestock: Array<{ variant_id: string; sku: string; qty: number }> = [];

    const targetStatus =
      condition === 'damaged'
        ? 'valid_damaged'
        : autoRestock
          ? 'valid_restock'
          : 'pending';
    const refIdsToCheck = Array.from(
      new Set(
        [String(matched.return_no || ''), String(matched.order_no || ''), canonical].filter(
          (x) => x && !x.startsWith('SCAN-')
        )
      )
    );
    const shouldCheckOrderVars = Boolean(
      matched.order_no && !String(matched.order_no).startsWith('SCAN-')
    );
    const shouldCheckExistingRestock =
      targetStatus === 'valid_restock' &&
      autoRestock &&
      matched.status !== 'valid_restock' &&
      refIdsToCheck.length > 0;

    const [ordForVarRes, existingRestockRes] = await Promise.all([
      shouldCheckOrderVars
        ? supabase
            .from('orders')
            .select('id, order_items(variant_id, sku, qty)')
            .eq('order_no', String(matched.order_no))
            .maybeSingle()
        : Promise.resolve({ data: null }),
      shouldCheckExistingRestock
        ? supabase
            .from('inventory_movements')
            .select('id')
            .in('reference_id', refIdsToCheck)
            .in('reference_type', ['return', 'cancel_scan', 'webhook_cancel_auto'])
            .gt('qty_change', 0)
            .limit(1)
        : Promise.resolve({ data: [] }),
    ]);

    const ordForVar = ordForVarRes.data;
    const rawItems = Array.isArray(ordForVar?.order_items)
      ? (ordForVar.order_items as Array<{
          variant_id?: string | null;
          sku?: string | null;
          qty?: number | null;
        }>)
      : [];
    if (rawItems.length > 0) {
      if (!resolvedVariantId && rawItems[0]?.variant_id) {
        resolvedVariantId = String(rawItems[0].variant_id);
        if (resolvedSku === 'UNKNOWN' && rawItems[0].sku) resolvedSku = String(rawItems[0].sku);
      }
      const totalOrderItemQty = rawItems.reduce((s, it) => s + Math.max(1, Number(it.qty || 1)), 0);
      // Jika retur penuh pesanan (qty retur == total qty order) dan multi-SKU, restock per masing-masing varian!
      if (rawItems.length > 1 && totalOrderItemQty === resolvedQty) {
        orderItemsForRestock = rawItems
          .filter((it) => Boolean(it.variant_id))
          .map((it) => ({
            variant_id: String(it.variant_id),
            sku: String(it.sku || 'UNKNOWN'),
            qty: Math.max(1, Number(it.qty || 1)),
          }));
      }
    }
    if (orderItemsForRestock.length === 0 && resolvedVariantId) {
      orderItemsForRestock = [{ variant_id: resolvedVariantId, sku: resolvedSku, qty: resolvedQty }];
    }

    // 5. AUTO-APPROVE -> HIJAU! (Jika autoRestock=false & kondisi bagus, JANGAN set valid_restock palsu)
    const updatePayload: Record<string, unknown> = {
      arrival_status: 'sudah_datang',
      arrived_at: nowIso,
      office_scanned: true,
      office_scanned_at: nowIso,
      received_by: operatorName,
      status: targetStatus,
      ...(targetStatus !== 'pending' ? { validated_by: operatorName, validated_at: nowIso } : {}),
      ...(resolvedVariantId ? { variant_id: resolvedVariantId } : {}),
      ...(resolvedSku && resolvedSku !== 'UNKNOWN' ? { sku: resolvedSku } : {}),
      ...(note ? { unboxing_note: note } : {}),
    };

    let updQuery = supabase
      .from('returns')
      .update(updatePayload)
      .eq('id', String(matched.id));
    if (targetStatus === 'valid_restock') {
      updQuery = updQuery.neq('status', 'valid_restock');
    }
    const { data: updatedRows, error: updErr } = await updQuery.select('*');
    if (updErr) {
      return NextResponse.json({ ok: false, error: updErr.message }, { status: 500 });
    }

    const updatedRow = (updatedRows?.[0] ?? matched) as Record<string, unknown>;
    let restockedQty = 0;
    let restockedVariantIds: string[] = [];

    // Auto-restock melalui inventory_movements dengan proteksi anti-double-restock lintas jalur!
    const alreadyRestockedAcrossPaths = Boolean(
      existingRestockRes.data && existingRestockRes.data.length > 0
    );
    if (
      targetStatus === 'valid_restock' &&
      autoRestock &&
      orderItemsForRestock.length > 0 &&
      updatedRows &&
      updatedRows.length > 0 &&
      matched.status !== 'valid_restock' &&
      !alreadyRestockedAcrossPaths
    ) {
      const movementsToInsert = orderItemsForRestock.map((it) => ({
        variant_id: it.variant_id,
        movement_type: 'return_restock',
        qty_change: it.qty,
        reference_type: 'return',
        reference_id: String(matched.return_no || canonical),
        notes: `Auto-Approve Hijau Validasi Fisik Kantor (${canonical}) — ${it.sku}`,
        created_by: operatorName,
      }));
      const { error: mvErr } = await supabase.from('inventory_movements').insert(movementsToInsert);
      if (!mvErr) {
        restockedQty = movementsToInsert.reduce((s, m) => s + m.qty_change, 0);
        restockedVariantIds = Array.from(new Set(movementsToInsert.map((m) => m.variant_id)));
      }
    }

    // Pindahkan side-effect berat (Auto-Sync Stok ke TikTok/Shopee, update shipments, & logActivity)
    // ke Next.js after() agar respons scanner HIJAU langsung kembali dalam <300ms (hemat 2–5 detik!)
    const capturedOrderNo = matched.order_no ? String(matched.order_no) : '';
    const capturedReturnId = matched.id;
    const capturedReturnNo = String(matched.return_no || '');
    const capturedRestockedQty = restockedQty;
    after(async () => {
      try {
        const bgTasks: Promise<unknown>[] = [
          logActivity(auth.user, {
            module: 'retur',
            action: 'scan_auto_approve_green',
            target_id: canonical,
            summary: `Validasi Fisik HIJAU (${targetStatus}): ${capturedReturnNo} / Order ${capturedOrderNo}${capturedRestockedQty > 0 ? ` (+${capturedRestockedQty} pcs restock)` : ''}`,
            metadata: {
              return_id: capturedReturnId,
              condition,
              restockedQty: capturedRestockedQty,
              createdOnTheFly,
            },
          }),
        ];
        if (capturedOrderNo && !capturedOrderNo.startsWith('SCAN-')) {
          bgTasks.push(
            Promise.resolve(
              supabase
                .from('shipments')
                .update({ delivery_status: 'returned' })
                .eq('order_no', capturedOrderNo)
                .in('delivery_status', ['shipped', 'pending_scan'])
            )
          );
        }
        if (restockedVariantIds.length > 0) {
          bgTasks.push(
            triggerAutoStockSyncSafe(supabase, {
              variantIds: restockedVariantIds,
              triggerSource: 'return_auto_approve_restock',
            })
          );
        }
        await Promise.allSettled(bgTasks);
      } catch (err) {
        console.error('[scan_validate_arrival:after]', err);
      }
    });

    return NextResponse.json({
      ok: true,
      result: 'approved_green',
      color: 'green',
      alarm: false,
      speech:
        condition === 'damaged'
          ? 'Approved hijau kondisi rusak!'
          : restockedQty > 0
            ? 'Approved hijau! Paket datang dan stok masuk!'
            : 'Approved hijau! Paket cocok dan diterima!',
      tracking_no: canonical,
      order_no: String(updatedRow.order_no || ''),
      return_no: String(updatedRow.return_no || ''),
      sku: resolvedSku,
      qty: resolvedQty,
      restocked_qty: restockedQty,
      condition,
      created_on_the_fly: createdOnTheFly,
      item_summary: String(updatedRow.item_summary || `${resolvedQty}x ${resolvedSku}`),
      return_row: {
        ...updatedRow,
        refund_amount: auth.user.role === 'owner' ? Number(updatedRow.refund_amount || 0) : 0,
        color_state: 'green',
        approved: targetStatus !== 'pending',
      },
      message:
        condition === 'damaged'
          ? `APPROVED HIJAU (RUSAK)! ${updatedRow.return_no} — Order ${updatedRow.order_no} diterima fisik (tidak masuk stok jual).`
          : restockedQty > 0
            ? `APPROVED HIJAU! ${updatedRow.return_no} (${resolvedSku}) cocok datang & +${restockedQty} pcs otomatis masuk stok gudang!`
            : `APPROVED HIJAU! ${updatedRow.return_no} (Order ${updatedRow.order_no}) tervalidasi datang fisik di kantor.`,
    });
  }

  // ==========================================================================
  // ACTION 4: TARIK DAFTAR RETUR, PENGEMBALIAN & BATAL (LIVE TIKTOK + SHOPEE + SWEEP DB)
  // ==========================================================================
  if (action === 'sync_returns_and_cancels') {
    let tiktokSynced = { returns_inserted: 0, rts_cancelled_inserted: 0, returns_updated: 0 };
    let shopeeSynced = { returns_inserted: 0, rts_cancelled_inserted: 0, returns_updated: 0 };
    const [ttStore, shpStore] = await Promise.all([
      getConnectedTikTokStore(supabase),
      getConnectedShopeeStore(supabase),
    ]);
    const [ttRes, shpRes] = await Promise.all([
      ttStore ? syncTikTokReturnsAndFailedPackages(supabase, ttStore, 30) : Promise.resolve(null),
      shpStore ? syncShopeeReturnsAndFailedPackages(supabase, shpStore, 30) : Promise.resolve(null),
    ]);
    if (ttRes?.ok) {
      tiktokSynced = {
        returns_inserted: ttRes.returns_inserted,
        rts_cancelled_inserted: ttRes.rts_cancelled_inserted,
        returns_updated: ttRes.returns_updated,
      };
    }
    if (shpRes?.ok) {
      shopeeSynced = {
        returns_inserted: shpRes.returns_inserted,
        rts_cancelled_inserted: shpRes.rts_cancelled_inserted,
        returns_updated: shpRes.returns_updated,
      };
    }

    // Sweep SEMUA channel (TikTok, Shopee, Lazada) untuk shipments batal 30 hari terakhir yg belum masuk returns
    const thirtyDaysAgo = new Date(Date.now() - 30 * 86400 * 1000).toISOString();
    const { data: cancelledShps } = await fetchAllRows<{
      order_no: string | null;
      tracking_no: string;
      channel: string;
      courier: string | null;
      item_summary: string | null;
    }>(
      (from, to) =>
        supabase
          .from('shipments')
          .select('order_no, tracking_no, channel, courier, item_summary')
          .eq('delivery_status', 'cancelled')
          .gte('created_at', thirtyDaysAgo)
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 5000 }
    );

    let extraCancelledAdded = 0;
    for (const s of cancelledShps ?? []) {
      if (!s.order_no || !s.tracking_no) continue;
      const ins = await ensureRedReturnRecord({
        orderNo: s.order_no,
        trackingNo: s.tracking_no,
        channel: s.channel || 'tiktok',
        courier: s.courier || detectCourier(stripTrackingSuffix(s.tracking_no)),
        reason: 'Pesanan Dibatalkan / Gagal Kirim — Menunggu Validasi Scan Fisik Kantor',
        itemSummary: s.item_summary,
      });
      if (ins.inserted) extraCancelledAdded += 1;
    }

    const totalAdded =
      tiktokSynced.returns_inserted +
      tiktokSynced.rts_cancelled_inserted +
      shopeeSynced.returns_inserted +
      shopeeSynced.rts_cancelled_inserted +
      extraCancelledAdded;

    return NextResponse.json({
      ok: true,
      added_red: totalAdded,
      updated: tiktokSynced.returns_updated,
      message: `Sinkronisasi selesai! +${totalAdded} paket baru masuk daftar MERAH (wajib scan fisik saat datang dari kurir), ${tiktokSynced.returns_updated} data diperbarui.`,
    });
  }

  // ==========================================================================
  // ACTION 5: IMPORT DAFTAR BATAL / GAGAL / RETUR (EXCEL / CSV / PASTE) KE DAFTAR MERAH
  // ==========================================================================
  if (action === 'import_cancelled_list') {
    const rawItems = Array.isArray(body.items)
      ? (body.items as Array<{
          tracking_no?: string;
          order_no?: string;
          courier?: string;
          channel?: string;
          sku?: string;
          qty?: number;
          item_summary?: string;
          buyer_username?: string;
          reason?: string;
          return_kind?: string;
          refund_amount?: number;
        }>)
      : [];

    if (rawItems.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Tidak ada data paket batal/retur yang diunggah.' },
        { status: 400 }
      );
    }

    let insertedRed = 0;
    let alreadyGreen = 0;
    let alreadyRed = 0;

    for (const it of rawItems.slice(0, 500)) {
      const cleanTrack = canonicalizeTrackingForCourier(
        stripTrackingSuffix(it.tracking_no || '')
      );
      const orderNo = String(it.order_no || '').trim() || (cleanTrack ? `IMP-${cleanTrack.slice(-8)}` : '');
      if (!cleanTrack && !orderNo) continue;

      // Cek apakah sudah ada (JANGAN PERNAH ubah yang sudah HIJAU!)
      const variants = cleanTrack ? expandSicepatTrackingVariants(cleanTrack) : [];
      const { data: exByOrd } = await supabase
        .from('returns')
        .select('id, arrival_status, office_scanned')
        .eq('order_no', orderNo)
        .limit(1)
        .maybeSingle();

      let existing = exByOrd;
      if (!existing && variants.length > 0) {
        const [t1, t2] = await Promise.all([
          supabase
            .from('returns')
            .select('id, arrival_status, office_scanned')
            .in('original_tracking_no', variants)
            .limit(1),
          supabase
            .from('returns')
            .select('id, arrival_status, office_scanned')
            .in('return_tracking_no', variants)
            .limit(1),
        ]);
        existing = t1.data?.[0] || t2.data?.[0] || null;
      }

      if (existing) {
        if (isRowGreen(existing)) alreadyGreen += 1;
        else alreadyRed += 1;
        continue;
      }

      const kind =
        it.return_kind === 'retur_pembeli' || it.return_kind === 'customer_return'
          ? 'retur_pembeli'
          : 'batal_gagal_kirim';
      const channel =
        it.channel && ['shopee', 'tiktok', 'lazada', 'reseller'].includes(it.channel)
          ? it.channel
          : /^(SPXID|ID2\d{10,}|SHPE)/.test(cleanTrack)
            ? 'shopee'
            : 'tiktok';

      const res = await ensureRedReturnRecord({
        orderNo,
        trackingNo: cleanTrack || null,
        channel,
        courier: it.courier || (cleanTrack ? detectCourier(cleanTrack) : 'Kurir'),
        reason:
          it.reason ||
          (kind === 'retur_pembeli'
            ? 'Daftar Download Pengembalian Marketplace — Menunggu Scan Fisik'
            : 'Daftar Download Pesanan Batal / Gagal Kirim — Menunggu Scan Fisik'),
        itemSummary: it.item_summary || (it.sku ? `${it.qty || 1}x ${it.sku}` : null),
        customerName: it.buyer_username || null,
        refundAmount: Number(it.refund_amount || 0),
        returnKind: kind,
      });
      if (res.inserted) insertedRed += 1;
    }

    await logActivity(auth.user, {
      module: 'retur',
      action: 'import_cancelled_list',
      summary: `Upload daftar batal/retur: +${insertedRed} baru (Merah), ${alreadyGreen} sudah Hijau (aman), ${alreadyRed} sudah di daftar Merah.`,
      metadata: { insertedRed, alreadyGreen, alreadyRed },
    });

    return NextResponse.json({
      ok: true,
      inserted_red: insertedRed,
      already_green: alreadyGreen,
      already_red: alreadyRed,
      message: `Upload daftar batal/retur selesai: +${insertedRed} paket baru masuk antrian MERAH, ${alreadyGreen} sudah pernah di-approve HIJAU (aman), ${alreadyRed} sudah ada di daftar.`,
    });
  }

  return NextResponse.json({ ok: false, error: 'Action tidak dikenali.' }, { status: 400 });
}
