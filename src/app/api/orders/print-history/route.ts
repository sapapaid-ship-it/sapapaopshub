import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { getTodayDateWIB } from '@/lib/format';
import {
  getOrderPrintStatusMap,
  getPrintHistoryEntries,
  type PrintHistoryActionType,
  type PrintHistoryBatchEntry,
} from '@/lib/order-print-status';

export const dynamic = 'force-dynamic';

const TRACKED_ACTIVITY_ACTIONS = [
  'tiktok_arrange_and_print_labels',
  'tiktok_print_official_labels',
  'tiktok_arrange_shipment',
  'shopee_arrange_shipment',
  'tiktok_reprint_label_override',
  'mark_orders_printed',
  'mark_orders_unprinted',
  'mark_all_ready_pickup_printed',
];

function mapActivityToBatch(row: {
  id: string | number;
  created_at: string;
  actor_name: string | null;
  actor_username: string | null;
  actor_role: string | null;
  action: string;
  target_id: string | null;
  summary: string | null;
  metadata: Record<string, unknown> | null;
}): PrintHistoryBatchEntry {
  const meta = (row.metadata ?? {}) as Record<string, unknown>;
  const rawAction = String(row.action || '');
  let action: PrintHistoryActionType = 'print_labels';
  let label = 'Print Resi Resmi';

  if (rawAction === 'tiktok_arrange_and_print_labels') {
    action = 'arrange_and_print';
    label = 'Atur & Print Massal';
  } else if (rawAction === 'tiktok_arrange_shipment' || rawAction === 'shopee_arrange_shipment') {
    action = 'arrange_shipment';
    label = rawAction === 'shopee_arrange_shipment' ? 'Atur Pengiriman Shopee' : 'Atur Pengiriman Saja';
  } else if (rawAction === 'tiktok_reprint_label_override') {
    action = 'reprint_override';
    label = 'Cetak Ulang Terkontrol';
  } else if (rawAction === 'tiktok_print_official_labels') {
    action = 'print_labels';
    label = 'Print Label Resi';
  } else if (rawAction === 'mark_orders_printed') {
    const dt = String(meta.doc_type || 'manual');
    action = dt === 'slip' ? 'print_slip' : 'mark_printed';
    label = dt === 'slip' ? 'Cetak Slip Packing' : 'Tandai Sudah Print';
  } else if (rawAction === 'mark_orders_unprinted') {
    action = 'mark_unprinted';
    label = 'Reset Belum Print';
  } else if (rawAction === 'mark_all_ready_pickup_printed') {
    action = 'sync_baseline';
    label = 'Samakan Baseline SC';
  }

  const orderNosFromTarget = row.target_id
    ? String(row.target_id)
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean)
    : [];

  return {
    id: `act_${row.id}`,
    created_at: row.created_at,
    actor_name: String(row.actor_name || row.actor_username || 'Tim Gudang'),
    actor_username: String(row.actor_username || 'system'),
    actor_role: String(row.actor_role || 'staff'),
    action,
    label,
    summary: String(row.summary || label),
    arranged_count: Number(meta.arrangedCount ?? 0),
    printed_count: Number(meta.mergedCount ?? meta.markedPrintedCount ?? meta.count ?? meta.updated ?? 0),
    blocked_count: Number(meta.blockedDuplicatesCount ?? 0),
    total_pages: Number(meta.totalPages ?? 0),
    handover_method: meta.handoverMethod ? String(meta.handoverMethod) : null,
    doc_type: meta.doc_type ? String(meta.doc_type) : null,
    reprint_reason: meta.reprintReason ? String(meta.reprintReason) : null,
    order_nos: Array.isArray(meta.orderNos)
      ? (meta.orderNos as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)
      : orderNosFromTarget,
    top_skus: [],
  };
}

function toWibDateStr(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '';
  return new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('resi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const sp = req.nextUrl.searchParams;
  const q = (sp.get('q') || '').trim().toLowerCase();
  const filter = (sp.get('filter') || 'all').toLowerCase() as
    | 'all'
    | 'ops_hub'
    | 'reprint'
    | 'seller_center';
  const orderLimit = Math.min(300, Math.max(30, Number(sp.get('limit') || 150)));
  const todayWib = getTodayDateWIB();

  const [storedBatches, activityRes, printMap] = await Promise.all([
    getPrintHistoryEntries(supabase),
    supabase
      .from('activity_logs')
      .select('id, created_at, actor_name, actor_username, actor_role, action, target_id, summary, metadata')
      .in('action', TRACKED_ACTIVITY_ACTIONS)
      .order('created_at', { ascending: false })
      .limit(150),
    getOrderPrintStatusMap(supabase),
  ]);

  // Gabungkan riwayat batch terstruktur (`ORDER_PRINT_HISTORY_V1`) dengan `activity_logs` lama (hindari duplikat)
  const mergedBatches: PrintHistoryBatchEntry[] = [...storedBatches];
  const activityRows = (activityRes.data ?? []) as Array<{
    id: string | number;
    created_at: string;
    actor_name: string | null;
    actor_username: string | null;
    actor_role: string | null;
    action: string;
    target_id: string | null;
    summary: string | null;
    metadata: Record<string, unknown> | null;
  }>;

  for (const act of activityRows) {
    const mapped = mapActivityToBatch(act);
    const actMs = Date.parse(mapped.created_at);
    const isDup = storedBatches.some((b) => {
      if (b.action !== mapped.action) return false;
      const bMs = Date.parse(b.created_at);
      return Number.isFinite(actMs) && Number.isFinite(bMs) && Math.abs(bMs - actMs) <= 15_000;
    });
    if (!isDup) {
      mergedBatches.push(mapped);
    }
  }
  mergedBatches.sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)));

  // Filter batch berdasarkan query pencarian
  const filteredBatches = mergedBatches.filter((b) => {
    if (filter === 'reprint' && b.action !== 'reprint_override') return false;
    if (filter === 'seller_center' && b.action !== 'sync_baseline') return false;
    if (filter === 'ops_hub' && b.action === 'sync_baseline') return false;
    if (!q) return true;
    const hay = [
      b.label,
      b.summary,
      b.actor_name,
      b.actor_username,
      b.reprint_reason || '',
      b.order_nos.join(' '),
      (b.top_skus || []).map((s) => s.sku).join(' '),
    ]
      .join(' ')
      .toLowerCase();
    return hay.includes(q);
  });

  // Ringkasan KPI Hari Ini
  let todayBatches = 0;
  let todayArranged = 0;
  let todayPrintedOps = 0;
  for (const b of mergedBatches) {
    if (toWibDateStr(b.created_at) === todayWib) {
      todayBatches += 1;
      todayArranged += b.arranged_count;
      if (b.action !== 'sync_baseline' && b.action !== 'mark_unprinted') {
        todayPrintedOps += b.printed_count;
      }
    }
  }

  // Susun daftar log per pesanan dari ORDER_PRINT_STATUS_V1 (terbaru dulu)
  const allPrintedRaw = Array.from(printMap.entries())
    .map(([order_no, info]) => {
      const byLower = String(info.printed_by || '').toLowerCase();
      const isSellerCenterAuto =
        byLower.includes('seller center') || byLower.includes('auto-sync');
      return {
        order_no,
        printed_at: info.printed_at || '',
        printed_by: info.printed_by || 'Tim Gudang',
        print_count: info.print_count,
        doc_type: info.doc_type || 'label',
        reprint_reason: info.reprint_reason || null,
        package_id: info.package_id || null,
        source: isSellerCenterAuto ? ('seller_center' as const) : ('ops_hub' as const),
      };
    })
    .sort((a, b) => b.printed_at.localeCompare(a.printed_at));

  const reprintOrdersCount = allPrintedRaw.filter((x) => x.print_count > 1).length;
  const autoSyncScCount = allPrintedRaw.filter((x) => x.source === 'seller_center').length;
  const opsHubOrdersCount = allPrintedRaw.length - autoSyncScCount;

  const preFilteredOrders = allPrintedRaw.filter((item) => {
    if (filter === 'ops_hub' && item.source !== 'ops_hub') return false;
    if (filter === 'seller_center' && item.source !== 'seller_center') return false;
    if (filter === 'reprint' && item.print_count <= 1) return false;
    return true;
  });

  // Bila ada query `q`, kita perkaya hingga 600 kandidat terbaru agar pencarian resi/SKU/pembeli akurat
  const candidateSlice = preFilteredOrders.slice(0, q ? 600 : orderLimit);
  const candidateOrderNos = candidateSlice.map((x) => x.order_no);

  const shipMap = new Map<
    string,
    { tracking_no: string | null; courier: string | null; delivery_status: string | null; item_summary: string | null }
  >();
  const ordMap = new Map<
    string,
    { customer_name: string | null; channel: string | null; order_date: string | null; status: string | null }
  >();

  for (let i = 0; i < candidateOrderNos.length; i += 200) {
    const chunk = candidateOrderNos.slice(i, i + 200);
    const [{ data: ships }, { data: ords }] = await Promise.all([
      supabase
        .from('shipments')
        .select('order_no, tracking_no, courier, delivery_status, item_summary')
        .in('order_no', chunk),
      supabase
        .from('orders')
        .select('order_no, customer_name, channel, order_date, status')
        .in('order_no', chunk),
    ]);
    for (const s of ships ?? []) {
      const ono = String(s.order_no || '').trim();
      if (ono && !shipMap.has(ono)) {
        shipMap.set(ono, {
          tracking_no: s.tracking_no ? String(s.tracking_no) : null,
          courier: s.courier ? String(s.courier) : null,
          delivery_status: s.delivery_status ? String(s.delivery_status) : null,
          item_summary: s.item_summary ? String(s.item_summary) : null,
        });
      }
    }
    for (const o of ords ?? []) {
      const ono = String(o.order_no || '').trim();
      if (ono && !ordMap.has(ono)) {
        ordMap.set(ono, {
          customer_name: o.customer_name ? String(o.customer_name) : null,
          channel: o.channel ? String(o.channel) : null,
          order_date: o.order_date ? String(o.order_date) : null,
          status: o.status ? String(o.status) : null,
        });
      }
    }
  }

  const enrichedOrders = candidateSlice
    .map((item) => {
      const s = shipMap.get(item.order_no);
      const o = ordMap.get(item.order_no);
      return {
        ...item,
        tracking_no: s?.tracking_no || null,
        courier: s?.courier || '-',
        delivery_status: s?.delivery_status || 'pending_scan',
        item_summary: s?.item_summary || '-',
        customer_name: o?.customer_name || '-',
        channel: o?.channel || 'tiktok',
        order_date: o?.order_date || '-',
        order_status: o?.status || 'completed',
      };
    })
    .filter((row) => {
      if (!q) return true;
      const hay = [
        row.order_no,
        row.tracking_no || '',
        row.courier,
        row.item_summary,
        row.customer_name,
        row.printed_by,
        row.reprint_reason || '',
      ]
        .join(' ')
        .toLowerCase();
      return hay.includes(q);
    })
    .slice(0, orderLimit);

  return NextResponse.json(
    {
      ok: true,
      summary: {
        total_batches: mergedBatches.length,
        today_batches: todayBatches,
        today_arranged: todayArranged,
        today_printed_ops: todayPrintedOps,
        total_printed_orders: allPrintedRaw.length,
        ops_hub_orders_count: opsHubOrdersCount,
        reprint_orders_count: reprintOrdersCount,
        auto_sync_sc_count: autoSyncScCount,
      },
      batches: filteredBatches.slice(0, 100),
      printed_orders: enrichedOrders,
    },
    { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } }
  );
}
