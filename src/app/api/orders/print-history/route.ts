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
import { downloadPrintBatchPdf } from '@/lib/print-pdf-storage';
import {
  buildStandalonePicklistPdfBytes,
  type ThermalPicklistRow,
} from '@/lib/thermal-label-stamp';

export const dynamic = 'force-dynamic';

const TRACKED_ACTIVITY_ACTIONS = [
  'tiktok_arrange_and_print_labels',
  'tiktok_print_official_labels',
  'tiktok_arrange_shipment',
  'shopee_arrange_and_print_labels',
  'shopee_print_official_labels',
  'shopee_arrange_shipment',
  'shopee_reprint_label_override',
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

  if (rawAction === 'tiktok_arrange_and_print_labels' || rawAction === 'shopee_arrange_and_print_labels') {
    action = 'arrange_and_print';
    label = 'Atur & Print Massal';
  } else if (rawAction === 'tiktok_arrange_shipment' || rawAction === 'shopee_arrange_shipment') {
    action = 'arrange_shipment';
    label = rawAction === 'shopee_arrange_shipment' ? 'Atur Pengiriman Shopee' : 'Atur Pengiriman Saja';
  } else if (rawAction === 'tiktok_reprint_label_override' || rawAction === 'shopee_reprint_label_override') {
    action = 'reprint_override';
    label = 'Cetak Ulang Terkontrol';
  } else if (rawAction === 'tiktok_print_official_labels' || rawAction === 'shopee_print_official_labels') {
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

  const metaChannelRaw = String(meta.channel || '').toLowerCase();
  const inferredChannel: 'tiktok' | 'shopee' | 'lazada' | 'mixed' | null =
    metaChannelRaw === 'shopee' || rawAction === 'shopee_arrange_shipment'
      ? 'shopee'
      : metaChannelRaw === 'tiktok'
        ? 'tiktok'
        : orderNosFromTarget.some((o) => /^\d{8,}$/.test(o))
          ? 'tiktok'
          : orderNosFromTarget.some((o) => /^[A-Z0-9]{10,24}$/i.test(o))
            ? 'shopee'
            : null;

  return {
    id: `act_${row.id}`,
    created_at: row.created_at,
    actor_name: String(row.actor_name || row.actor_username || 'Tim Gudang'),
    actor_username: String(row.actor_username || 'system'),
    actor_role: String(row.actor_role || 'staff'),
    action,
    label,
    channel: inferredChannel,
    summary: String(row.summary || label),
    arranged_count: Number(meta.arrangedCount ?? 0),
    printed_count: Number(meta.mergedCount ?? meta.markedPrintedCount ?? meta.count ?? meta.updated ?? 0),
    blocked_count: Number(meta.blockedDuplicatesCount ?? 0),
    total_pages: Number(meta.totalPages ?? 0),
    picklist_pages: Number(meta.picklistCoverPages ?? 0),
    resi_pdf_path: null,
    picklist_pdf_path: null,
    handover_method: meta.handoverMethod ? String(meta.handoverMethod) : null,
    doc_type: meta.doc_type ? String(meta.doc_type) : null,
    reprint_reason: meta.reprintReason ? String(meta.reprintReason) : null,
    order_nos: Array.isArray(meta.orderNos)
      ? (meta.orderNos as unknown[]).map((x) => String(x || '').trim()).filter(Boolean)
      : orderNosFromTarget,
    top_skus: [],
  };
}

function inferBatchChannel(b: PrintHistoryBatchEntry): 'tiktok' | 'shopee' | 'lazada' | 'mixed' {
  if (b.channel) return b.channel;
  const txt = `${b.label} ${b.summary}`.toLowerCase();
  const hasSh = txt.includes('shopee') || b.order_nos.some((o) => !/^\d{8,}$/.test(o) && /^[A-Z0-9]{10,24}$/i.test(o));
  const hasTt = txt.includes('tiktok') || b.order_nos.some((o) => /^\d{8,}$/.test(o));
  if (hasSh && hasTt) return 'mixed';
  if (hasSh) return 'shopee';
  if (hasTt) return 'tiktok';
  return 'tiktok';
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
  const pdfKind = (sp.get('pdf') || '').toLowerCase();
  const entryId = (sp.get('entry_id') || '').trim();

  // MODE DOWNLOAD / VIEW PDF LANGSUNG DARI RIWAYAT (PDF Resi tersimpan ATAU PDF Picklist A4!)
  if ((pdfKind === 'resi' || pdfKind === 'picklist') && entryId) {
    const storedBatches = await getPrintHistoryEntries(supabase);
    let target: PrintHistoryBatchEntry | undefined = storedBatches.find((b) => b.id === entryId);

    if (!target && entryId.startsWith('act_')) {
      const actId = entryId.slice(4);
      const { data: actRow } = await supabase
        .from('activity_logs')
        .select('id, created_at, actor_name, actor_username, actor_role, action, target_id, summary, metadata')
        .eq('id', actId)
        .maybeSingle();
      if (actRow) {
        target = mapActivityToBatch(actRow as Parameters<typeof mapActivityToBatch>[0]);
      }
    }

    if (!target) {
      return NextResponse.json(
        { ok: false, error: 'Riwayat batch cetak tidak ditemukan.' },
        { status: 404 }
      );
    }

    const ch = inferBatchChannel(target);
    const chLabel = ch === 'shopee' ? 'SHOPEE' : ch === 'tiktok' ? 'TIKTOK SHOP' : ch.toUpperCase();
    const dateStamp = toWibDateStr(target.created_at) || getTodayDateWIB();

    if (pdfKind === 'resi') {
      if (!target.resi_pdf_path) {
        return NextResponse.json(
          {
            ok: false,
            needs_live_reprint: true,
            error: 'Arsip PDF Resi belum tersimpan untuk batch lama ini. Gunakan tombol Cetak Ulang untuk menarik ulang dari API marketplace.',
          },
          { status: 404 }
        );
      }
      const bytes = await downloadPrintBatchPdf(supabase, target.resi_pdf_path);
      if (!bytes) {
        return NextResponse.json(
          { ok: false, error: 'File PDF Resi tidak ditemukan di penyimpanan.' },
          { status: 404 }
        );
      }
      const filename = `SAPAPA-Resi-${ch.toUpperCase()}-${target.printed_count || target.order_nos.length}Pkt-${dateStamp}.pdf`;
      return new NextResponse(Buffer.from(bytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="${filename}"`,
          'Cache-Control': 'private, max-age=300',
        },
      });
    }

    // pdfKind === 'picklist' -> cek storage dulu, kalau batch lama generate on-the-fly dari top_skus / order_items!
    if (target.picklist_pdf_path) {
      const storedBytes = await downloadPrintBatchPdf(supabase, target.picklist_pdf_path);
      if (storedBytes) {
        const filename = `SAPAPA-Picklist-${ch.toUpperCase()}-${target.printed_count || target.order_nos.length}Pkt-${dateStamp}.pdf`;
        return new NextResponse(Buffer.from(storedBytes), {
          status: 200,
          headers: {
            'Content-Type': 'application/pdf',
            'Content-Disposition': `inline; filename="${filename}"`,
            'Cache-Control': 'private, max-age=300',
          },
        });
      }
    }

    // Generate Picklist PDF A4 on-the-fly untuk batch lama yang belum punya arsip storage (chunk per 200 order!)
    let rows: ThermalPicklistRow[] = [];
    if (target.order_nos.length > 0) {
      const ordRows: Array<{
        order_no: string;
        order_items?: Array<{ variant_id?: string | null; sku?: string; product_name?: string; qty?: number }>;
      }> = [];
      for (let i = 0; i < target.order_nos.length; i += 200) {
        const { data: chunkOrds } = await supabase
          .from('orders')
          .select('order_no, order_items(variant_id, sku, product_name, qty)')
          .in('order_no', target.order_nos.slice(i, i + 200));
        if (chunkOrds) {
          ordRows.push(...(chunkOrds as typeof ordRows));
        }
      }

      const variantIds = new Set<string>();
      for (const o of ordRows) {
        for (const it of o.order_items ?? []) {
          if (it.variant_id) variantIds.add(String(it.variant_id));
        }
      }
      const varMetaMap = new Map<string, { color: string; size: string; rack: string }>();
      const varIdList = Array.from(variantIds);
      for (let i = 0; i < varIdList.length; i += 200) {
        const { data: vRows } = await supabase
          .from('product_variants')
          .select('id, color, size, rack_location')
          .in('id', varIdList.slice(i, i + 200));
        for (const v of (vRows ?? []) as Array<{ id: string; color?: string; size?: string; rack_location?: string }>) {
          varMetaMap.set(v.id, {
            color: String(v.color || ''),
            size: String(v.size || ''),
            rack: String(v.rack_location || '-'),
          });
        }
      }

      const agg = new Map<string, ThermalPicklistRow>();
      for (const o of ordRows) {
        const seen = new Set<string>();
        for (const it of o.order_items ?? []) {
          const vm = it.variant_id ? varMetaMap.get(String(it.variant_id)) : undefined;
          const sku = String(it.sku || 'UNKNOWN').trim().toUpperCase();
          const color = vm?.color || '';
          const size = vm?.size || '';
          const rack = vm?.rack || '-';
          const k = `${rack}|${sku}|${color}|${size}`;
          const prev = agg.get(k);
          const qty = Math.max(1, Number(it.qty || 1));
          if (prev) {
            prev.total_qty += qty;
            if (!seen.has(k)) {
              prev.package_count += 1;
              seen.add(k);
            }
          } else {
            agg.set(k, {
              sku,
              product_name: String(it.product_name || sku),
              color,
              size,
              rack_location: rack,
              total_qty: qty,
              package_count: 1,
            });
            seen.add(k);
          }
        }
      }
      rows = Array.from(agg.values());
    }

    if (rows.length === 0 && target.top_skus && target.top_skus.length > 0) {
      rows = target.top_skus.map((s) => ({
        sku: s.sku,
        product_name: s.product_name || s.sku,
        color: s.color || '',
        size: s.size || '',
        rack_location: s.rack_location || '-',
        total_qty: s.qty,
        package_count: s.packages,
      }));
    }

    if (rows.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Tidak ada rincian SKU pada riwayat batch ini untuk dibuatkan Picklist PDF.' },
        { status: 404 }
      );
    }

    const built = await buildStandalonePicklistPdfBytes({
      picklistSummary: rows,
      mergedCount: target.printed_count || target.arranged_count || target.order_nos.length,
      channelLabel: chLabel,
      allowReprint: target.action === 'reprint_override',
      sortBySku: true,
      actorName: target.actor_name,
      batchLabel: target.label,
      createdAtIso: target.created_at,
    });
    const filename = `SAPAPA-Picklist-${ch.toUpperCase()}-${target.printed_count || target.order_nos.length}Pkt-${dateStamp}.pdf`;
    return new NextResponse(Buffer.from(built.bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/pdf',
        'Content-Disposition': `inline; filename="${filename}"`,
        'Cache-Control': 'private, max-age=300',
      },
    });
  }

  const q = (sp.get('q') || '').trim().toLowerCase();
  const filter = (sp.get('filter') || 'all').toLowerCase() as
    | 'all'
    | 'ops_hub'
    | 'reprint'
    | 'seller_center';
  const rawLimit = Number(sp.get('limit') || 150);
  const orderLimit = Number.isFinite(rawLimit) ? Math.min(300, Math.max(30, Math.floor(rawLimit))) : 150;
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
      if (b.channel && mapped.channel && b.channel !== mapped.channel) return false;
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
      batches: filteredBatches.slice(0, 100).map((b) => {
        const ch = inferBatchChannel(b);
        return {
          ...b,
          channel: ch,
          has_resi_pdf: Boolean(b.resi_pdf_path),
          has_picklist_pdf: Boolean(
            b.picklist_pdf_path ||
              (b.action !== 'mark_unprinted' &&
                b.action !== 'sync_baseline' &&
                (b.order_nos.length > 0 || (b.top_skus?.length ?? 0) > 0))
          ),
          resi_pdf_path: undefined,
          picklist_pdf_path: undefined,
        };
      }),
      printed_orders: enrichedOrders,
    },
    { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } }
  );
}
