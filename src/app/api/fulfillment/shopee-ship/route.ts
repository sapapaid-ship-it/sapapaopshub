import crypto from 'crypto';
import { after, NextRequest, NextResponse } from 'next/server';
import { PDFDocument, StandardFonts } from 'pdf-lib';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import {
  createShopeeShippingDocument,
  downloadShopeeShippingDocument,
  fetchShopeeOrderDetails,
  fetchShopeeShippingParameter,
  fetchShopeeTrackingNumber,
  getShopeeShippingDocumentResult,
  MarketplaceStoreRecord,
  shipShopeeOrder,
} from '@/lib/marketplace-connectors';
import {
  ensureFreshShopeeStore,
  upsertShopeeOrdersIntoOpsHub,
} from '@/lib/shopee-order-sync';
import {
  acquirePrintLocks,
  appendPrintHistoryEntry,
  getActivePrintLocks,
  getOrderPrintStatusMap,
  markOrdersArrangedUnprinted,
  markOrdersPrinted,
  releasePrintLocks,
} from '@/lib/order-print-status';
import { invalidateServerCache } from '@/lib/server-ttl-cache';
import {
  buildStandalonePicklistPdfBytes,
  DEFAULT_UNBOXING_TEXT,
  DEFAULT_UNBOXING_TITLE,
  stampThermalLabelPage,
  type ThermalPackageItemMeta,
  type ThermalPicklistRow,
} from '@/lib/thermal-label-stamp';
import { uploadPrintBatchPdf } from '@/lib/print-pdf-storage';
import { loadMpDirectOverrides, makeDirectMpId } from '@/lib/marketplace-direct-catalog';

export const maxDuration = 60;

function formatWibShort(iso: string | null | undefined): string {
  if (!iso) return '-';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso);
  const d = new Date(ms + 7 * 3600 * 1000);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${dd}/${mm} ${hh}:${mi} WIB`;
}

function sleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms));
}

interface BlockedPrintItem {
  order_no: string;
  code:
    | 'ALREADY_PRINTED'
    | 'IN_FLIGHT_LOCKED'
    | 'ALREADY_SHIPPED'
    | 'CANCELLED_OR_RETURNED'
    | 'LIVE_SHOPEE_CANCELLED'
    | 'LIVE_SHOPEE_ALREADY_SHIPPED';
  reason: string;
  printed_by?: string | null;
  printed_at?: string | null;
  print_count?: number;
}

export async function POST(req: NextRequest) {
  const { user, errorResponse } = await requireRole(['owner', 'admin_gudang', 'admin_toko', 'staff_packing'], 'resi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    action?: 'arrange_shipment' | 'print_labels' | 'arrange_and_print';
    order_nos?: string[];
    exclude_order_nos?: string[];
    auto_select_unprinted_batch?: boolean;
    batch_limit?: number;
    sub_status_filter?: 'all' | 'awaiting_shipment' | 'awaiting_collection';
    courier_filter?: string;
    document_type?: 'THERMAL_AIR_WAYBILL' | 'NORMAL_AIR_WAYBILL';
    handover_method?: 'PICKUP' | 'DROP_OFF';
    mark_printed?: boolean;
    sort_by_sku?: boolean;
    include_picklist_cover?: boolean;
    include_unboxing_notice?: boolean;
    unboxing_title?: string;
    unboxing_text?: string;
    allow_reprint?: boolean;
    reprint_reason?: string;
    batch_group_id?: string;
    requested_total?: number;
  };

  const action =
    body.action === 'arrange_shipment' || body.action === 'print_labels'
      ? body.action
      : 'arrange_and_print';
  const wantsPrint = action !== 'arrange_shipment';
  const allowReprint = Boolean(body.allow_reprint);
  const reprintReason = String(body.reprint_reason || '').trim().slice(0, 140);
  const batchGroupId = body.batch_group_id ? String(body.batch_group_id).trim().slice(0, 64) : null;
  const requestedTotal = Math.max(0, Number(body.requested_total || 0));
  const actorName = user.full_name || user.username || 'Tim Gudang';

  if (wantsPrint && allowReprint && reprintReason.length < 3) {
    return NextResponse.json(
      {
        ok: false,
        double_print_blocked: true,
        error:
          'Alasan cetak ulang wajib diisi (minimal 3 karakter) untuk keamanan audit anti-double-print.',
      },
      { status: 400 }
    );
  }

  const autoSelectBatch = Boolean(body.auto_select_unprinted_batch);
  const batchLimit = Math.min(50, Math.max(1, Number(body.batch_limit || 40)));
  const subStatusFilter = body.sub_status_filter || 'all';
  const courierFilter = String(body.courier_filter || 'all').trim();

  const docType =
    body.document_type === 'NORMAL_AIR_WAYBILL' ? 'NORMAL_AIR_WAYBILL' : 'THERMAL_AIR_WAYBILL';
  const handoverMethod = body.handover_method === 'DROP_OFF' ? 'DROP_OFF' : 'PICKUP';
  const sortBySku = body.sort_by_sku !== false;
  const includePicklistCover = body.include_picklist_cover !== false && sortBySku;
  const includeUnboxingNotice = body.include_unboxing_notice !== false;
  const unboxingTitle =
    String(body.unboxing_title || '').trim().slice(0, 72) || DEFAULT_UNBOXING_TITLE;
  const unboxingText =
    String(body.unboxing_text || '').trim().slice(0, 260) || DEFAULT_UNBOXING_TEXT;

  const [printStatusMap, activeLocksMap] = await Promise.all([
    getOrderPrintStatusMap(supabase),
    getActivePrintLocks(supabase),
  ]);

  let rawOrderNos = Array.from(
    new Set(
      (Array.isArray(body.order_nos) ? body.order_nos : [])
        .map((x) => String(x || '').trim())
        .filter((x) => /^[A-Z0-9]{10,24}$/i.test(x))
    )
  ).slice(0, 50);

  let autoSelectedTotalPool = 0;
  let remainingUnprintedCount: number | null = null;

  if (autoSelectBatch && rawOrderNos.length === 0) {
    // Query SUPER RINGAN: langsung mulai dari `shipments` yang `delivery_status = 'pending_scan'` (~50-300 baris, BUKAN 50.000 baris!)
    const { data: pendingShips } = await fetchAllRows<{
      order_no: string | null;
      tracking_no: string | null;
      delivery_status: string;
      courier: string | null;
    }>(
      (from, to) =>
        supabase
          .from('shipments')
          .select('order_no, tracking_no, delivery_status, courier')
          .eq('channel', 'shopee')
          .eq('delivery_status', 'pending_scan')
          .not('order_no', 'is', null)
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 3000, concurrency: 2 }
    );

    const shipByOrder = new Map<
      string,
      { tracking_no: string | null; delivery_status: string; courier: string | null }
    >();
    const pendingNos: string[] = [];
    for (const s of pendingShips) {
      const ono = String(s.order_no || '').trim();
      if (!ono || !/^[A-Z0-9]{10,24}$/i.test(ono) || shipByOrder.has(ono)) continue;
      shipByOrder.set(ono, {
        tracking_no: s.tracking_no ? String(s.tracking_no) : null,
        delivery_status: String(s.delivery_status),
        courier: s.courier ? String(s.courier) : null,
      });
      pendingNos.push(ono);
    }

    const activeOrderMap = new Map<string, { order_date: string; created_at: string }>();
    const returnOrderSet = new Set<string>();
    for (let i = 0; i < pendingNos.length; i += 200) {
      const chunk = pendingNos.slice(i, i + 200);
      const [{ data: ordChunk }, { data: retChunk }] = await Promise.all([
        supabase
          .from('orders')
          .select('order_no, status, order_date, created_at')
          .in('order_no', chunk)
          .neq('status', 'cancelled'),
        supabase.from('returns').select('order_no').in('order_no', chunk),
      ]);
      for (const o of ordChunk ?? []) {
        activeOrderMap.set(String(o.order_no).trim(), {
          order_date: String(o.order_date || ''),
          created_at: String(o.created_at || ''),
        });
      }
      for (const r of retChunk ?? []) {
        if (r.order_no) returnOrderSet.add(String(r.order_no).trim());
      }
    }

    // Urutkan FIFO (paling lama masuk dicetak duluan)
    const shOrders = Array.from(activeOrderMap.entries())
      .map(([order_no, meta]) => ({ order_no, ...meta }))
      .sort((a, b) =>
        `${a.order_date}|${a.created_at}`.localeCompare(`${b.order_date}|${b.created_at}`)
      );

    const excludeSet = new Set(
      (Array.isArray(body.exclude_order_nos) ? body.exclude_order_nos : [])
        .map((x: unknown) => String(x || '').trim())
        .filter(Boolean)
    );
    const eligiblePool: string[] = [];
    for (const o of shOrders) {
      const ono = o.order_no;
      if (excludeSet.has(ono)) continue;
      if (returnOrderSet.has(ono)) continue;
      const sh = shipByOrder.get(ono);
      if (!sh || sh.delivery_status !== 'pending_scan') continue;
      const trk = String(sh.tracking_no || '').trim();
      const hasRealTracking = Boolean(trk && !trk.startsWith('ORD-') && !trk.startsWith('SHP-'));
      if (subStatusFilter === 'awaiting_shipment' && hasRealTracking) continue;
      if (subStatusFilter === 'awaiting_collection' && !hasRealTracking) continue;
      if (action === 'arrange_shipment' && hasRealTracking) continue;
      if (
        courierFilter &&
        courierFilter !== 'all' &&
        (sh.courier || 'Belum Ada Resi').toLowerCase() !== courierFilter.toLowerCase()
      ) {
        continue;
      }
      if (wantsPrint && printStatusMap.has(ono)) continue;
      if (activeLocksMap.has(ono)) continue;
      eligiblePool.push(ono);
    }

    autoSelectedTotalPool = eligiblePool.length;
    rawOrderNos = eligiblePool.slice(0, batchLimit);
    remainingUnprintedCount = Math.max(0, autoSelectedTotalPool - rawOrderNos.length);

    if (rawOrderNos.length === 0) {
      return NextResponse.json({
        ok: true,
        channel: 'shopee',
        action,
        no_unprinted_orders: true,
        arranged_count: 0,
        merged_count: 0,
        marked_printed_count: 0,
        total_pages: 0,
        failed_count: 0,
        failed_orders: [],
        blocked_duplicates: [],
        remaining_unprinted_count: 0,
        message:
          action === 'arrange_shipment'
            ? 'Semua pesanan Shopee Perlu Dikirim sudah memiliki resi / siap pickup.'
            : 'Semua pesanan Shopee Perlu Dikirim sudah berstatus SUDAH DIPRINT (0 antrian tersisa — aman dari double print!).',
      });
    }
  }

  if (rawOrderNos.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Pilih minimal 1 nomor pesanan Shopee terlebih dahulu.' },
      { status: 400 }
    );
  }

  // Lapis 1 & 2 Anti-Double-Print: Cek status DB & riwayat cetak permanen
  const [{ data: dbOrdRows }, { data: dbShipRows }, { data: dbRetRows }] = await Promise.all([
    supabase
      .from('orders')
      .select('id, order_no, status')
      .in('order_no', rawOrderNos),
    supabase
      .from('shipments')
      .select('order_no, delivery_status, tracking_no')
      .in('order_no', rawOrderNos),
    supabase
      .from('returns')
      .select('order_no, status')
      .in('order_no', rawOrderNos),
  ]);

  const dbOrderByNo = new Map<string, { id: string; status: string }>();
  const ordIdToNo = new Map<string, string>();
  const dbOrderIds: string[] = [];
  for (const r of dbOrdRows ?? []) {
    const ono = String(r.order_no);
    dbOrderByNo.set(ono, { id: String(r.id), status: String(r.status) });
    ordIdToNo.set(String(r.id), ono);
    dbOrderIds.push(String(r.id));
  }
  const dbShipByNo = new Map<string, { delivery_status: string; tracking_no: string | null }>();
  for (const s of dbShipRows ?? []) {
    if (s.order_no && !dbShipByNo.has(String(s.order_no))) {
      dbShipByNo.set(String(s.order_no), {
        delivery_status: String(s.delivery_status),
        tracking_no: s.tracking_no ? String(s.tracking_no) : null,
      });
    }
  }
  const dbReturnNoSet = new Set(
    (dbRetRows ?? []).map((r) => String(r.order_no || '').trim()).filter(Boolean)
  );

  const blockedDuplicates: BlockedPrintItem[] = [];
  const candidateOrderNos: string[] = [];

  for (const ono of rawOrderNos) {
    const dbOrd = dbOrderByNo.get(ono);
    const dbShip = dbShipByNo.get(ono);

    if (
      dbOrd?.status === 'cancelled' ||
      dbShip?.delivery_status === 'cancelled' ||
      dbShip?.delivery_status === 'returned' ||
      dbReturnNoSet.has(ono)
    ) {
      blockedDuplicates.push({
        order_no: ono,
        code: 'CANCELLED_OR_RETURNED',
        reason: 'Pesanan Shopee berstatus Dibatalkan / Retur — diblokir otomatis.',
      });
      continue;
    }

    if (
      wantsPrint &&
      !allowReprint &&
      (dbShip?.delivery_status === 'shipped' || dbShip?.delivery_status === 'delivered')
    ) {
      blockedDuplicates.push({
        order_no: ono,
        code: 'ALREADY_SHIPPED',
        reason: `Pesanan sudah berstatus ${dbShip.delivery_status === 'delivered' ? 'Selesai' : 'Dikirim'} — diblokir agar tidak double kirim.`,
      });
      continue;
    }

    const prevPrint = printStatusMap.get(ono);
    if (wantsPrint && !allowReprint && prevPrint?.is_printed) {
      blockedDuplicates.push({
        order_no: ono,
        code: 'ALREADY_PRINTED',
        reason: `Sudah pernah dicetak ${prevPrint.print_count}x oleh ${prevPrint.printed_by || 'Staff'} pada ${formatWibShort(prevPrint.printed_at)}.`,
        printed_by: prevPrint.printed_by,
        printed_at: prevPrint.printed_at,
        print_count: prevPrint.print_count,
      });
      continue;
    }

    candidateOrderNos.push(ono);
  }

  if (candidateOrderNos.length === 0) {
    const first = blockedDuplicates[0];
    return NextResponse.json(
      {
        ok: false,
        double_print_blocked: true,
        blocked_duplicates: blockedDuplicates,
        remaining_unprinted_count: remainingUnprintedCount,
        error: first
          ? `BLOKIR ANTI-DOUBLE-PRINT (${blockedDuplicates.length} pesanan Shopee): ${first.reason}`
          : 'Tidak ada pesanan Shopee yang memenuhi syarat cetak.',
      },
      { status: 409 }
    );
  }

  // Lapis 3: Kunci In-Flight serentak
  const lockRes = await acquirePrintLocks(supabase, {
    orderNos: candidateOrderNos,
    actor: actorName,
    ttlMs: 75_000,
  });
  for (const blk of lockRes.blocked) {
    blockedDuplicates.push({
      order_no: blk.order_no,
      code: 'IN_FLIGHT_LOCKED',
      reason: `Sedang diproses cetak oleh ${blk.locked_by} (coba lagi dalam ~${blk.expires_in_sec} dtk).`,
      printed_by: blk.locked_by,
    });
  }
  const lockedOrderNos = lockRes.acquired;
  if (lockedOrderNos.length === 0) {
    return NextResponse.json(
      {
        ok: false,
        double_print_blocked: true,
        blocked_duplicates: blockedDuplicates,
        error: 'Pesanan Shopee sedang diproses cetak di tab/staff lain — diblokir agar tidak double print.',
      },
      { status: 409 }
    );
  }

  try {
    // Lapis 3B (Post-Lock TOCTOU Guard): Setelah kunci atomik diperoleh, verifikasi ulang status print terbaru
    // agar pesanan yang baru saja dicetak oleh tab/wave lain langsung diblokir!
    let activeOrderNos = lockedOrderNos;
    if (wantsPrint && !allowReprint) {
      const freshPrintMap = await getOrderPrintStatusMap(supabase);
      const verified: string[] = [];
      for (const ono of lockedOrderNos) {
        const freshPrev = freshPrintMap.get(ono);
        if (freshPrev?.is_printed) {
          blockedDuplicates.push({
            order_no: ono,
            code: 'ALREADY_PRINTED',
            reason: `Baru saja dicetak (${freshPrev.print_count}x) oleh ${freshPrev.printed_by || 'Staff'} pada ${formatWibShort(freshPrev.printed_at)} — diblokir post-lock anti-double-print.`,
            printed_by: freshPrev.printed_by,
            printed_at: freshPrev.printed_at,
            print_count: freshPrev.print_count,
          });
          continue;
        }
        verified.push(ono);
      }
      activeOrderNos = verified;
      if (activeOrderNos.length === 0) {
        const first = blockedDuplicates[0];
        return NextResponse.json(
          {
            ok: false,
            double_print_blocked: true,
            blocked_duplicates: blockedDuplicates,
            remaining_unprinted_count: remainingUnprintedCount,
            error: first
              ? `BLOKIR ANTI-DOUBLE-PRINT (${blockedDuplicates.length} pesanan Shopee): ${first.reason}`
              : 'Seluruh pesanan Shopee terpilih sudah berstatus Sudah Diprint.',
          },
          { status: 409 }
        );
      }
    }

    const { data: stores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'shopee')
      .eq('status', 'connected')
      .order('created_at', { ascending: true });

    const shopeeStore = ((stores ?? []) as MarketplaceStoreRecord[]).find(
      (s) => s.mode !== 'manual' && s.access_token && s.partner_id && s.app_secret && s.shop_id
    );
    if (!shopeeStore) {
      return NextResponse.json(
        { ok: false, error: 'Toko Shopee OAuth Live belum terhubung.' },
        { status: 400 }
      );
    }

    const ready = await ensureFreshShopeeStore(supabase, shopeeStore);
    if (!ready.ok) {
      return NextResponse.json(
        { ok: false, error: ready.error || 'Token Shopee gagal diperbarui.' },
        { status: 401 }
      );
    }
    const store = ready.store;

    // Tarik detail live dari Shopee API (chunk 50)
    const liveOrders: Array<Record<string, unknown>> = [];
    for (let i = 0; i < activeOrderNos.length; i += 50) {
      const det = await fetchShopeeOrderDetails({
        store,
        orderSnList: activeOrderNos.slice(i, i + 50),
      });
      if (det.ok) liveOrders.push(...det.orders);
    }
    if (liveOrders.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Detail pesanan tidak ditemukan di Shopee API.' },
        { status: 404 }
      );
    }

    // Muat metadata item SKU, warna, size & rak dari DB untuk pengurutan Picklist
    const dbOrderItemMap = new Map<string, ThermalPackageItemMeta[]>();
    if (dbOrderIds.length > 0) {
      const { data: oiRows } = await supabase
        .from('order_items')
        .select('order_id, variant_id, sku, product_name, qty')
        .in('order_id', dbOrderIds);
      const variantIds = Array.from(
        new Set(
          (oiRows ?? [])
            .map((r: { variant_id?: string | null }) => r.variant_id)
            .filter((v): v is string => Boolean(v))
        )
      );
      const variantMap = new Map<
        string,
        { sku: string; color: string; size: string; rack_location: string; product_name: string }
      >();
      if (variantIds.length > 0) {
        const { data: vRows } = await supabase
          .from('product_variants')
          .select('id, sku, color, size, rack_location, products(name)')
          .in('id', variantIds);
        for (const v of (vRows ?? []) as Array<{
          id: string;
          sku?: string | null;
          color?: string | null;
          size?: string | null;
          rack_location?: string | null;
          products?: { name?: string | null } | Array<{ name?: string | null }> | null;
        }>) {
          const prodObj = Array.isArray(v.products) ? v.products[0] : v.products;
          variantMap.set(String(v.id), {
            sku: String(v.sku || '').trim(),
            color: String(v.color || '').trim(),
            size: String(v.size || '').trim(),
            rack_location: String(v.rack_location || '').trim(),
            product_name: String(prodObj?.name || '').trim(),
          });
        }
      }
      for (const oi of (oiRows ?? []) as Array<{
        order_id: string;
        variant_id?: string | null;
        sku?: string | null;
        product_name?: string | null;
        qty?: number | null;
      }>) {
        const ono = ordIdToNo.get(String(oi.order_id));
        if (!ono) continue;
        const v = oi.variant_id ? variantMap.get(String(oi.variant_id)) : undefined;
        const list = dbOrderItemMap.get(ono) ?? [];
        list.push({
          sku: String(v?.sku || oi.sku || 'UNKNOWN').trim().toUpperCase(),
          product_name: String(v?.product_name || oi.product_name || oi.sku || 'Produk').trim(),
          color: v?.color || '',
          size: v?.size || '',
          rack_location: v?.rack_location || '',
          qty: Math.max(1, Number(oi.qty || 1)),
        });
        dbOrderItemMap.set(ono, list);
      }
    }

    // Lapis 4: Validasi Status LIVE Shopee
    interface ShopeePkgJob {
      orderSn: string;
      packageNumber: string;
      isSplitOrder: boolean;
      liveStatus: string;
      trackingNo: string;
      items: ThermalPackageItemMeta[];
      sortKey: string;
      prevPrintCount: number;
      docType: 'THERMAL_AIR_WAYBILL' | 'NORMAL_AIR_WAYBILL';
      docFailReason?: string;
    }

    const mpDirectOverrides = await loadMpDirectOverrides(supabase).catch(() => ({
      version: 1 as const,
      updated_at: '',
      by_id: {} as Record<string, { rack_location?: string }>,
    }));

    const rawJobs: ShopeePkgJob[] = [];
    const liveCancelledOrShipped: Array<Record<string, unknown>> = [];

    for (const ord of liveOrders) {
      const sn = String(ord.order_sn || '').trim();
      if (!sn) continue;
      const st = String(ord.order_status || '').toUpperCase();
      if (st === 'CANCELLED' || st === 'IN_CANCEL' || st === 'TO_RETURN') {
        blockedDuplicates.push({
          order_no: sn,
          code: 'LIVE_SHOPEE_CANCELLED',
          reason: `Status LIVE Shopee "${st}" — diblokir otomatis agar tidak dikirim.`,
        });
        liveCancelledOrShipped.push(ord);
        continue;
      }
      if (wantsPrint && !allowReprint && (st === 'SHIPPED' || st === 'TO_CONFIRM_RECEIVE' || st === 'COMPLETED')) {
        blockedDuplicates.push({
          order_no: sn,
          code: 'LIVE_SHOPEE_ALREADY_SHIPPED',
          reason: `Status LIVE Shopee "${st}" (sudah diserahkan ke kurir) — diblokir.`,
        });
        liveCancelledOrShipped.push(ord);
        continue;
      }
      const pkgs = Array.isArray(ord.package_list)
        ? (ord.package_list as Array<Record<string, unknown>>)
        : [];
      const packageNumber = String(pkgs[0]?.package_number || '').trim();
      const isSplitOrder = Boolean(ord.split_up) || pkgs.length > 1;
      const rawItems = Array.isArray(ord.item_list)
        ? (ord.item_list as Array<Record<string, unknown>>)
        : [];
      const dbMetaList = dbOrderItemMap.get(sn) ?? [];
      const defaultRack = dbMetaList.find((x) => x.rack_location)?.rack_location || '';
      // Gunakan 100% nama produk, variasi, & SKU asli dari Shopee (JANGAN diubah ke Master SKU OpsHub!)
      const nativeShopeeItems: ThermalPackageItemMeta[] = rawItems.map((li, idx) => {
        const rawModelName = String(li.model_name || '').trim().replace(/,\s*/g, ', ');
        const modelParts = rawModelName.split(',').map((s) => s.trim()).filter(Boolean);
        const nativeSku = String(li.model_sku || li.item_sku || li.item_name || 'SKU').trim();
        const nativeName = String(li.item_name || nativeSku || 'Produk').trim();
        const shItemId = String(li.item_id || '').trim();
        const shModelId = String(li.model_id || '0').trim() || '0';
        const directRack = shItemId
          ? String(mpDirectOverrides.by_id[makeDirectMpId('shopee', shItemId, shModelId)]?.rack_location || '').trim()
          : '';
        return {
          sku: nativeSku,
          product_name: nativeName,
          color: modelParts[0] || '',
          size: modelParts.slice(1).join(' ') || '',
          variant_label: rawModelName,
          rack_location: directRack || dbMetaList[idx]?.rack_location || defaultRack,
          qty: Math.max(1, Number(li.model_quantity_purchased || 1)),
        };
      });
      const itemsSrc = nativeShopeeItems.length > 0 ? nativeShopeeItems : dbMetaList;
      const mergedItemMap = new Map<string, ThermalPackageItemMeta>();
      for (const it of itemsSrc) {
        const k = `${it.product_name}|${it.variant_label || `${it.color}|${it.size}`}|${it.sku}`;
        const prev = mergedItemMap.get(k);
        if (prev) prev.qty += it.qty;
        else mergedItemMap.set(k, { ...it });
      }
      const items = Array.from(mergedItemMap.values()).sort((a, b) =>
        `${a.rack_location}|${a.product_name}|${a.variant_label || a.color}|${a.size}|${a.sku}`.localeCompare(
          `${b.rack_location}|${b.product_name}|${b.variant_label || b.color}|${b.size}|${b.sku}`,
          'id',
          { numeric: true }
        )
      );
      const first = items[0];
      const isMulti = items.length > 1;
      const totalQty = items.reduce((s, x) => s + x.qty, 0);
      const sortKey = first
        ? `${isMulti ? '1' : '0'}|${(first.rack_location || 'ZZZ').toUpperCase()}|${first.product_name.toUpperCase()}|${(first.variant_label || first.color).toUpperCase()}|${first.size.toUpperCase()}|${first.sku.toUpperCase()}|${String(totalQty).padStart(3, '0')}|${sn}`
        : `2|ZZZ|${sn}`;

      rawJobs.push({
        orderSn: sn,
        packageNumber,
        isSplitOrder,
        liveStatus: st,
        trackingNo: String(dbShipByNo.get(sn)?.tracking_no || '').trim(),
        items,
        sortKey,
        prevPrintCount: printStatusMap.get(sn)?.print_count || 0,
        docType,
      });
    }

    if (liveCancelledOrShipped.length > 0) {
      await upsertShopeeOrdersIntoOpsHub(supabase, store, liveCancelledOrShipped, new Map(), {
        skipAutoMarkSellerCenterPrint: true,
        skipEscrowFetch: true,
      });
      invalidateServerCache('seller-center:');
      invalidateServerCache('dashboard:');
    }

    if (rawJobs.length === 0) {
      const first = blockedDuplicates[0];
      return NextResponse.json(
        {
          ok: false,
          double_print_blocked: true,
          blocked_duplicates: blockedDuplicates,
          error: first
            ? `BLOKIR DOUBLE PRINT / BATAL LIVE: ${first.reason}`
            : 'Tidak ada pesanan Shopee siap diproses.',
        },
        { status: 409 }
      );
    }

    if (sortBySku) {
      rawJobs.sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'id', { numeric: true }));
    }

    // 2. Atur Pengiriman Massal (`READY_TO_SHIP` / `RETRY_SHIP`) — paralel 6 paket per gelombang
    let arrangedCount = 0;
    const arrangedSns: string[] = [];
    const results: Array<{
      order_nos: string[];
      package_id: string;
      live_status: string;
      tracking_no: string | null;
      arranged: boolean;
      label_ok: boolean;
      error?: string;
    }> = [];

    const wantArrange = action === 'arrange_shipment' || action === 'arrange_and_print';
    if (wantArrange) {
      const toArrange = rawJobs.filter(
        (j) => j.liveStatus === 'READY_TO_SHIP' || j.liveStatus === 'RETRY_SHIP'
      );
      for (let i = 0; i < toArrange.length; i += 6) {
        const batch = toArrange.slice(i, i + 6);
        await Promise.all(
          batch.map(async (job) => {
            const spRes = await fetchShopeeShippingParameter({
              store,
              orderSn: job.orderSn,
              packageNumber: job.packageNumber || null,
              isSplitOrder: job.isSplitOrder,
            });
            let effMethod: 'PICKUP' | 'DROP_OFF' = handoverMethod;
            if (spRes.ok) {
              if (handoverMethod === 'PICKUP' && !spRes.can_pickup && spRes.can_dropoff) {
                effMethod = 'DROP_OFF';
              } else if (handoverMethod === 'DROP_OFF' && !spRes.can_dropoff && spRes.can_pickup) {
                effMethod = 'PICKUP';
              }
            } else {
              results.push({
                order_nos: [job.orderSn],
                package_id: job.packageNumber || job.orderSn,
                live_status: job.liveStatus,
                tracking_no: job.trackingNo || null,
                arranged: false,
                label_ok: false,
                error: `Parameter kirim Shopee gagal: ${spRes.error || 'tidak tersedia'}`,
              });
              return;
            }
            const shipRes = await shipShopeeOrder({
              store,
              orderSn: job.orderSn,
              packageNumber: job.packageNumber || null,
              isSplitOrder: job.isSplitOrder,
              handoverMethod: effMethod,
              pickupAddressId: spRes.pickup_address_id,
              pickupTimeId: spRes.pickup_time_id,
              dropoffBranchId: spRes.dropoff_branch_id,
            });
            if (shipRes.ok) {
              job.liveStatus = 'PROCESSED';
              arrangedCount += 1;
              arrangedSns.push(job.orderSn);
            } else {
              results.push({
                order_nos: [job.orderSn],
                package_id: job.packageNumber || job.orderSn,
                live_status: job.liveStatus,
                tracking_no: job.trackingNo || null,
                arranged: false,
                label_ok: false,
                error: shipRes.error || 'Gagal atur pengiriman Shopee',
              });
            }
          })
        );
      }

      if (arrangedSns.length > 0) {
        // Beri jeda 1.4 dtk agar Shopee selesai menerbitkan nomor resi AWB (dan retry 1x untuk yang belum keluar)
        await sleep(1400);
        const trkMap = new Map<string, string>();
        const fetchTrkForList = async (sns: string[]) => {
          for (let i = 0; i < sns.length; i += 6) {
            const chunk = sns.slice(i, i + 6);
            await Promise.all(
              chunk.map(async (sn) => {
                const job = rawJobs.find((j) => j.orderSn === sn);
                const tRes = await fetchShopeeTrackingNumber({
                  store,
                  orderSn: sn,
                  packageNumber: job?.packageNumber || null,
                });
                if (tRes.ok && tRes.tracking_number) {
                  trkMap.set(sn, tRes.tracking_number);
                  if (job) job.trackingNo = tRes.tracking_number;
                }
              })
            );
          }
        };
        await fetchTrkForList(arrangedSns);
        const stillMissingTrk = arrangedSns.filter((sn) => !trkMap.has(sn));
        if (stillMissingTrk.length > 0) {
          await sleep(1500);
          await fetchTrkForList(stillMissingTrk);
        }
        const refreshed: Array<Record<string, unknown>> = [];
        for (let i = 0; i < arrangedSns.length; i += 50) {
          const det = await fetchShopeeOrderDetails({
            store,
            orderSnList: arrangedSns.slice(i, i + 50),
          });
          if (det.ok) refreshed.push(...det.orders);
        }
        if (refreshed.length > 0) {
          await upsertShopeeOrdersIntoOpsHub(supabase, store, refreshed, trkMap, {
            skipAutoMarkSellerCenterPrint: true,
            skipEscrowFetch: true,
          });
        }
        if (action === 'arrange_shipment') {
          await markOrdersArrangedUnprinted(supabase, arrangedSns);
        }
        invalidateServerCache('seller-center:');
      invalidateServerCache('dashboard:');
      }
    }

    if (action === 'arrange_shipment') {
      for (const job of rawJobs) {
        if (!results.some((r) => r.order_nos.includes(job.orderSn))) {
          results.push({
            order_nos: [job.orderSn],
            package_id: job.packageNumber || job.orderSn,
            live_status: job.liveStatus,
            tracking_no: job.trackingNo || null,
            arranged: arrangedSns.includes(job.orderSn) || job.liveStatus === 'PROCESSED',
            label_ok: false,
          });
        }
      }

      const skuMap = new Map<string, { sku: string; qty: number; packages: number }>();
      for (const job of rawJobs) {
        if (!arrangedSns.includes(job.orderSn)) continue;
        for (const it of job.items) {
          const prev = skuMap.get(it.sku);
          if (prev) {
            prev.qty += it.qty;
            prev.packages += 1;
          } else {
            skuMap.set(it.sku, { sku: it.sku, qty: it.qty, packages: 1 });
          }
        }
      }

      const failedOrders: Array<{
        order_no: string;
        channel: 'shopee';
        stage: 'arrange' | 'print';
        reason: string;
        tracking_no?: string | null;
      }> = [];
      const seenOrders = new Set<string>();
      for (const r of results) {
        for (const ono of r.order_nos) {
          seenOrders.add(ono);
          if (!r.arranged) {
            failedOrders.push({
              order_no: ono,
              channel: 'shopee',
              stage: 'arrange',
              reason: r.error || `Gagal atur pengiriman Shopee (status: ${r.live_status || 'UNKNOWN'}).`,
              tracking_no: r.tracking_no,
            });
          }
        }
      }
      const blockedSet = new Set(blockedDuplicates.map((b) => b.order_no));
      for (const ono of rawOrderNos) {
        if (!seenOrders.has(ono) && !blockedSet.has(ono)) {
          failedOrders.push({
            order_no: ono,
            channel: 'shopee',
            stage: 'arrange',
            reason: 'Pesanan tidak ditemukan atau tidak tersedia di Shopee API.',
          });
        }
      }

      await logActivity(user, {
        module: 'fulfillment',
        action: 'shopee_arrange_shipment',
        summary: `Atur Pengiriman Shopee (${handoverMethod}): ${arrangedCount}/${rawJobs.length} paket berhasil diproses${failedOrders.length > 0 ? `, ${failedOrders.length} gagal` : ''}.`,
        metadata: {
          arrangedCount,
          total: rawJobs.length,
          handoverMethod,
          failedCount: failedOrders.length,
          sampleError: failedOrders[0]?.reason,
        },
      });
      if (arrangedCount > 0) {
        await appendPrintHistoryEntry(supabase, {
          batch_group_id: batchGroupId,
          requested_total: requestedTotal || undefined,
          actor_name: actorName,
          actor_username: user.username,
          actor_role: user.role,
          action: 'arrange_shipment',
          label: 'Atur Pengiriman Shopee',
          channel: 'shopee',
          summary: `Atur Pengiriman Shopee (${handoverMethod}): ${arrangedCount}/${rawJobs.length} paket dijadwalkan & dapat resi (belum diprint).`,
          arranged_count: arrangedCount,
          printed_count: 0,
          blocked_count: blockedDuplicates.length,
          total_pages: 0,
          handover_method: handoverMethod,
          order_nos: arrangedSns,
          top_skus: Array.from(skuMap.values()).sort((a, b) => b.qty - a.qty),
        });
      }

      return NextResponse.json({
        ok: arrangedCount > 0 || (failedOrders.length === 0 && rawJobs.some((j) => j.liveStatus === 'PROCESSED')),
        channel: 'shopee',
        action,
        requested_count: rawOrderNos.length,
        arranged_count: arrangedCount,
        failed_count: failedOrders.length,
        failed_orders: failedOrders,
        blocked_duplicates: blockedDuplicates,
        remaining_unprinted_count: remainingUnprintedCount,
        results,
        message:
          failedOrders.length > 0
            ? `Atur Pengiriman Shopee (${handoverMethod}): ${arrangedCount} berhasil, ${failedOrders.length} GAGAL diatur pengiriman.`
            : `Atur Pengiriman Shopee (${handoverMethod}) selesai: ${arrangedCount} paket baru berhasil dijadwalkan & nomor resi diperbarui.`,
      });
    }

    // 3. Buat & Unduh PDF Label Resi Resmi Thermal A6 Shopee + Stempel ISI Besar & Bold + Wajib Unboxing + Picklist Rak!
    const printableJobs = rawJobs.filter(
      (j) => j.liveStatus !== 'READY_TO_SHIP' && j.liveStatus !== 'RETRY_SHIP'
    );

    // Pastikan tracking_number terisi untuk create_shipping_document
    const missingTrkJobs = printableJobs.filter(
      (j) => !j.trackingNo || j.trackingNo.startsWith('ORD-') || j.trackingNo.startsWith('SHP-')
    );
    for (let i = 0; i < missingTrkJobs.length; i += 6) {
      await Promise.all(
        missingTrkJobs.slice(i, i + 6).map(async (j) => {
          const tRes = await fetchShopeeTrackingNumber({
            store,
            orderSn: j.orderSn,
            packageNumber: j.packageNumber || null,
          });
          if (tRes.ok && tRes.tracking_number) j.trackingNo = tRes.tracking_number;
        })
      );
    }

    if (printableJobs.length > 0) {
      const orderPayload = printableJobs.map((j) => ({
        order_sn: j.orderSn,
        package_number: j.packageNumber || undefined,
        tracking_number: j.trackingNo || undefined,
      }));
      const createRes = await createShopeeShippingDocument({
        store,
        orderList: orderPayload,
        documentType: docType,
      });

      // Fallback otomatis ke NORMAL_AIR_WAYBILL HANYA bila kurir benar-benar tidak mendukung THERMAL_AIR_WAYBILL
      const fallbackNormalJobs: ShopeePkgJob[] = [];
      if (!createRes.ok) {
        const batchErr = createRes.error || 'Gagal membuat dokumen pengiriman Shopee.';
        for (const j of printableJobs) {
          j.docFailReason = batchErr;
        }
      } else if (createRes.results.length > 0) {
        for (const cr of createRes.results) {
          if (cr.fail_error || cr.fail_message) {
            const job = printableJobs.find((j) => j.orderSn === cr.order_sn);
            if (job) {
              const errMsg = String(cr.fail_message || cr.fail_error || '');
              const isThermalUnsupported =
                docType === 'THERMAL_AIR_WAYBILL' &&
                /thermal|document.?type|not\s*support|invalid.?shipping.?document/i.test(errMsg) &&
                !errMsg.toLowerCase().includes('already');
              if (isThermalUnsupported) {
                job.docType = 'NORMAL_AIR_WAYBILL';
                fallbackNormalJobs.push(job);
              } else if (!errMsg.toLowerCase().includes('already')) {
                job.docFailReason = errMsg;
              }
            }
          }
        }
      }
      if (fallbackNormalJobs.length > 0) {
        const fbRes = await createShopeeShippingDocument({
          store,
          orderList: fallbackNormalJobs.map((j) => ({
            order_sn: j.orderSn,
            package_number: j.packageNumber || undefined,
            tracking_number: j.trackingNo || undefined,
          })),
          documentType: 'NORMAL_AIR_WAYBILL',
        });
        for (const fr of fbRes.results) {
          if (fr.fail_error || fr.fail_message) {
            const job = fallbackNormalJobs.find((j) => j.orderSn === fr.order_sn);
            if (job) job.docFailReason = String(fr.fail_message || fr.fail_error || '');
          }
        }
      }

      // Poll kesiapan dokumen Shopee (maks 6 kali, pisahkan berdasarkan docType)
      const pollDocGroup = async (
        jobs: ShopeePkgJob[],
        targetDocType: 'THERMAL_AIR_WAYBILL' | 'NORMAL_AIR_WAYBILL'
      ) => {
        if (jobs.length === 0) return;
        const payload = jobs.map((j) => ({
          order_sn: j.orderSn,
          package_number: j.packageNumber || undefined,
        }));
        for (let attempt = 0; attempt < 6; attempt++) {
          await sleep(attempt === 0 ? 800 : 1000);
          const checkRes = await getShopeeShippingDocumentResult({
            store,
            orderList: payload,
            documentType: targetDocType,
          });
          if (!checkRes.ok) continue;
          for (const cr of checkRes.results) {
            if (cr.status === 'FAILED' && (cr.fail_message || cr.fail_error)) {
              const job = jobs.find((j) => j.orderSn === cr.order_sn);
              if (job) job.docFailReason = String(cr.fail_message || cr.fail_error);
            }
          }
          const allDone =
            checkRes.results.length > 0 &&
            checkRes.results.every((r) => r.status === 'READY' || r.status === 'FAILED');
          if (allDone) break;
        }
      };
      await Promise.all([
        pollDocGroup(
          printableJobs.filter((j) => j.docType === 'THERMAL_AIR_WAYBILL'),
          'THERMAL_AIR_WAYBILL'
        ),
        pollDocGroup(
          printableJobs.filter((j) => j.docType === 'NORMAL_AIR_WAYBILL'),
          'NORMAL_AIR_WAYBILL'
        ),
      ]);
    }

    const mergedPdf = await PDFDocument.create();
    const stampFontBold = await mergedPdf.embedFont(StandardFonts.HelveticaBold);
    const stampFontReg = await mergedPdf.embedFont(StandardFonts.Helvetica);
    let mergedCount = 0;
    let totalPages = 0;
    const mergedJobs: ShopeePkgJob[] = [];

    // Unduh per pesanan (waves of 6) agar urutan halaman 100% terurut SKU/Warna & stempel ISI tiap paket akurat!
    for (let i = 0; i < rawJobs.length; i += 6) {
      const batch = rawJobs.slice(i, i + 6);
      const downloaded = await Promise.all(
        batch.map(async (job) => {
          if (job.liveStatus === 'READY_TO_SHIP' || job.liveStatus === 'RETRY_SHIP') {
            return { job, ok: false, error: 'Pesanan Shopee belum diatur pengiriman (masih READY_TO_SHIP).' };
          }
          let dl = await downloadShopeeShippingDocument({
            store,
            orderList: [
              { order_sn: job.orderSn, package_number: job.packageNumber || undefined },
            ],
            documentType: job.docType,
          });
          if (!dl.ok) {
            // Retry 1x setelah jeda singkat bila dokumen Shopee baru selesai digenerate
            await sleep(1200);
            dl = await downloadShopeeShippingDocument({
              store,
              orderList: [
                { order_sn: job.orderSn, package_number: job.packageNumber || undefined },
              ],
              documentType: job.docType,
            });
          }
          if (!dl.ok || !dl.pdfBytes) {
            return {
              job,
              ok: false,
              error: dl.error || job.docFailReason || 'Gagal mengunduh PDF resi Shopee.',
            };
          }
          return { job, ok: true, buf: dl.pdfBytes };
        })
      );

      for (const item of downloaded) {
        if (!item.ok || !item.buf) {
          if (!results.some((r) => r.order_nos.includes(item.job.orderSn))) {
            results.push({
              order_nos: [item.job.orderSn],
              package_id: item.job.packageNumber || item.job.orderSn,
              live_status: item.job.liveStatus,
              tracking_no: item.job.trackingNo || null,
              arranged: arrangedSns.includes(item.job.orderSn),
              label_ok: false,
              error: item.error,
            });
          }
          continue;
        }
        try {
          const srcDoc = await PDFDocument.load(item.buf);
          const pages = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices());
          const isReprintPkg = allowReprint && item.job.prevPrintCount >= 1;
          const nextPrintNum = item.job.prevPrintCount + 1;

          for (let pgIdx = 0; pgIdx < pages.length; pgIdx++) {
            const pg = pages[pgIdx];
            mergedPdf.addPage(pg);
            totalPages += 1;
            if (pgIdx === 0) {
              stampThermalLabelPage({
                page: pg,
                fontBold: stampFontBold,
                fontReg: stampFontReg,
                items: item.job.items,
                isReprint: isReprintPkg,
                nextPrintNumber: nextPrintNum,
                includeUnboxingNotice,
                unboxingTitle,
                unboxingText,
                compactMode: true,
              });
            }
          }
          mergedCount += 1;
          mergedJobs.push(item.job);
          results.push({
            order_nos: [item.job.orderSn],
            package_id: item.job.packageNumber || item.job.orderSn,
            live_status: item.job.liveStatus,
            tracking_no: item.job.trackingNo || null,
            arranged: arrangedSns.includes(item.job.orderSn),
            label_ok: true,
          });
        } catch {
          results.push({
            order_nos: [item.job.orderSn],
            package_id: item.job.packageNumber || item.job.orderSn,
            live_status: item.job.liveStatus,
            tracking_no: item.job.trackingNo || null,
            arranged: arrangedSns.includes(item.job.orderSn),
            label_ok: false,
            error: 'Format PDF label Shopee tidak dapat digabungkan.',
          });
        }
      }
    }

    // Susun Picklist Ambil Rak berdasarkan nama produk & variasi asli Shopee
    const picklistMap = new Map<string, ThermalPicklistRow>();
    for (const job of mergedJobs) {
      const seen = new Set<string>();
      for (const it of job.items) {
        const k = `${it.rack_location}|${it.product_name}|${it.variant_label || `${it.color}|${it.size}`}|${it.sku}`;
        const prev = picklistMap.get(k);
        if (prev) {
          prev.total_qty += it.qty;
          if (!seen.has(k)) {
            prev.package_count += 1;
            seen.add(k);
          }
        } else {
          picklistMap.set(k, {
            sku: it.sku,
            product_name: it.product_name,
            color: it.color,
            size: it.size,
            variant_label: it.variant_label,
            rack_location: it.rack_location,
            total_qty: it.qty,
            package_count: 1,
          });
          seen.add(k);
        }
      }
    }
    const picklistSummary = Array.from(picklistMap.values());
    const totalPcsBatch = picklistSummary.reduce((s, r) => s + r.total_qty, 0);
    let picklistCoverPages = 0;
    let picklistBytes: Uint8Array | null = null;
    let picklistPdfBase64: string | null = null;

    // Buat file PDF Picklist A4 TERPISAH dari file Resi Thermal A6 Shopee!
    if (mergedCount > 0 && includePicklistCover && picklistSummary.length > 0) {
      try {
        const plBuilt = await buildStandalonePicklistPdfBytes({
          picklistSummary,
          mergedCount,
          channelLabel: 'SHOPEE',
          allowReprint,
          sortBySku,
          actorName,
        });
        picklistBytes = plBuilt.bytes;
        picklistCoverPages = plBuilt.pageCount;
        picklistPdfBase64 = Buffer.from(plBuilt.bytes).toString('base64');
      } catch {
        // Tetap lanjutkan PDF label utama bila picklist gagal dirender
      }
    }

    let pdfBase64: string | null = null;
    let resiBytes: Uint8Array | null = null;
    let markedPrintedCount = 0;
    const printedOrderNos = mergedJobs.map((j) => j.orderSn);

    if (mergedCount > 0) {
      resiBytes = await mergedPdf.save();
      pdfBase64 = Buffer.from(resiBytes).toString('base64');

      if (body.mark_printed !== false && printedOrderNos.length > 0) {
        const pkgIdByOrder: Record<string, string> = {};
        for (const j of mergedJobs) {
          if (j.packageNumber) pkgIdByOrder[j.orderSn] = j.packageNumber;
        }
        const markRes = await markOrdersPrinted(supabase, {
          orderNos: printedOrderNos,
          printedBy: actorName,
          docType: 'label',
          reprintReason: allowReprint ? reprintReason : undefined,
          packageIdByOrderNo: pkgIdByOrder,
        });
        markedPrintedCount = markRes.updated;
        if (arrangedCount > 0) {
          invalidateServerCache('seller-center:');
          invalidateServerCache('dashboard:');
        } else {
          invalidateServerCache('seller-center:resp:');
          invalidateServerCache('seller-center:print-meta');
          invalidateServerCache('dashboard:');
        }
      }
    }

    // Jika arrange_and_print berhasil atur pengiriman tapi gagal unduh PDF sebagian,
    // catat ke arranged_unprinted agar Auto-Sync SC tidak keliru menandai Sudah Diprint!
    if (action === 'arrange_and_print') {
      const printedSet = new Set(printedOrderNos);
      const arrangedButNotPrinted: string[] = [];
      for (const r of results) {
        if (r.arranged && !r.label_ok) {
          for (const ono of r.order_nos) {
            if (!printedSet.has(ono)) arrangedButNotPrinted.push(ono);
          }
        }
      }
      if (arrangedButNotPrinted.length > 0) {
        await markOrdersArrangedUnprinted(supabase, arrangedButNotPrinted);
      }
    }

    const failedOrders: Array<{
      order_no: string;
      channel: 'shopee';
      stage: 'arrange' | 'print';
      reason: string;
      tracking_no?: string | null;
    }> = [];
    const seenOrders = new Set<string>();
    for (const r of results) {
      for (const ono of r.order_nos) {
        seenOrders.add(ono);
        if (!r.label_ok) {
          const isArrangeErr =
            action === 'arrange_and_print' &&
            !r.arranged &&
            (r.live_status === 'READY_TO_SHIP' ||
              r.live_status === 'RETRY_SHIP' ||
              String(r.error || '').toLowerCase().includes('atur pengiriman') ||
              String(r.error || '').toLowerCase().includes('ship_order'));
          failedOrders.push({
            order_no: ono,
            channel: 'shopee',
            stage: isArrangeErr ? 'arrange' : 'print',
            reason: r.error || 'Gagal mengunduh / menggabungkan label resi Shopee.',
            tracking_no: r.tracking_no,
          });
        }
      }
    }
    const blockedSet = new Set(blockedDuplicates.map((b) => b.order_no));
    for (const ono of rawOrderNos) {
      if (!seenOrders.has(ono) && !blockedSet.has(ono)) {
        failedOrders.push({
          order_no: ono,
          channel: 'shopee',
          stage: action === 'arrange_and_print' ? 'arrange' : 'print',
          reason: 'Pesanan tidak ditemukan di Shopee API atau belum siap cetak.',
        });
      }
    }

    const historySummary = allowReprint
      ? `CETAK ULANG TERKONTROL Shopee (A6): ${mergedCount} paket dicetak ulang — Alasan: "${reprintReason}"`
      : `${action === 'arrange_and_print' ? 'Atur Pengiriman & Cetak Resi Shopee' : 'Cetak Label Resi Shopee'} (A6): ${arrangedCount > 0 ? `${arrangedCount} diatur pengiriman, ` : ''}${mergedCount} paket dicetak (${totalPages} hal.), ${failedOrders.length > 0 ? `${failedOrders.length} gagal, ` : ''}${blockedDuplicates.length} diblokir anti-double-print.`;

    const historyEntryId: string | null =
      mergedCount > 0 || arrangedCount > 0
        ? `ph_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
        : null;
    const resiBytesSnapshot = resiBytes;
    const picklistBytesSnapshot = picklistBytes;
    const historyOrderNos = printedOrderNos.length > 0 ? printedOrderNos : arrangedSns;

    // Jalankan upload arsip PDF, activity log, dan Riwayat Print di background via Next.js `after()`
    // agar PDF langsung terkirim ke browser tanpa risiko 504 timeout setelah `markOrdersPrinted`!
    after(async () => {
      try {
        await logActivity(user, {
          module: 'fulfillment',
          action: allowReprint
            ? 'shopee_reprint_label_override'
            : action === 'arrange_and_print'
              ? 'shopee_arrange_and_print_labels'
              : 'shopee_print_official_labels',
          summary: historySummary,
          metadata: {
            channel: 'shopee',
            action,
            mergedCount,
            totalPages,
            arrangedCount,
            failedCount: failedOrders.length,
            sampleError: failedOrders[0]?.reason,
            blockedDuplicatesCount: blockedDuplicates.length,
            allowReprint,
            reprintReason: allowReprint ? reprintReason : undefined,
            markedPrintedCount,
          },
        });
        if (historyEntryId) {
          const [upResi, upPick] = await Promise.all([
            resiBytesSnapshot
              ? uploadPrintBatchPdf(supabase, {
                  entryId: historyEntryId,
                  channel: 'shopee',
                  kind: 'resi',
                  bytes: resiBytesSnapshot,
                })
              : Promise.resolve(null),
            picklistBytesSnapshot
              ? uploadPrintBatchPdf(supabase, {
                  entryId: historyEntryId,
                  channel: 'shopee',
                  kind: 'picklist',
                  bytes: picklistBytesSnapshot,
                })
              : Promise.resolve(null),
          ]);
          await appendPrintHistoryEntry(supabase, {
            id: historyEntryId,
            batch_group_id: batchGroupId,
            requested_total: requestedTotal || undefined,
            actor_name: actorName,
            actor_username: user.username,
            actor_role: user.role,
            action: allowReprint
              ? 'reprint_override'
              : action === 'arrange_and_print'
                ? 'arrange_and_print'
                : 'print_labels',
            label: allowReprint
              ? 'Cetak Ulang Shopee'
              : action === 'arrange_and_print'
                ? 'Atur & Print Shopee'
                : 'Print Resi Shopee',
            channel: 'shopee',
            summary: historySummary,
            arranged_count: arrangedCount,
            printed_count: mergedCount,
            blocked_count: blockedDuplicates.length,
            total_pages: totalPages,
            picklist_pages: picklistCoverPages,
            total_pcs: totalPcsBatch,
            resi_pdf_path: upResi,
            picklist_pdf_path: upPick,
            handover_method: arrangedCount > 0 ? handoverMethod : null,
            doc_type: docType,
            reprint_reason: allowReprint ? reprintReason : null,
            order_nos: historyOrderNos,
            top_skus: picklistSummary.slice(0, 100).map((s) => ({
              sku: s.sku,
              qty: s.total_qty,
              packages: s.package_count,
              color: s.color,
              size: s.size,
              rack_location: s.rack_location,
              product_name: s.product_name,
            })),
          });
        }
      } catch {
        // non-fatal background archive
      }
    });

    const arrangePrefix = arrangedCount > 0 ? `${arrangedCount} paket Shopee diatur pengiriman & ` : '';
    const failSuffix = failedOrders.length > 0 ? ` · ${failedOrders.length} GAGAL` : '';
    const dupSuffix =
      blockedDuplicates.length > 0
        ? ` · ${blockedDuplicates.length} diblokir (anti-double-print/batal)`
        : '';
    const remSuffix =
      remainingUnprintedCount !== null && remainingUnprintedCount > 0
        ? ` · Sisa ${remainingUnprintedCount} pesanan belum diprint`
        : '';

    return NextResponse.json({
      ok: mergedCount > 0,
      channel: 'shopee',
      history_entry_id: historyEntryId,
      action,
      allow_reprint: allowReprint,
      requested_count: rawOrderNos.length,
      arranged_count: arrangedCount,
      merged_count: mergedCount,
      marked_printed_count: markedPrintedCount,
      total_pages: totalPages,
      picklist_cover_pages: picklistCoverPages,
      picklist_pages: picklistCoverPages,
      picklist_summary: picklistSummary,
      total_pcs: totalPcsBatch,
      failed_count: failedOrders.length,
      failed_orders: failedOrders,
      blocked_duplicates: blockedDuplicates,
      remaining_unprinted_count: remainingUnprintedCount,
      pdf_base64: pdfBase64,
      picklist_pdf_base64: picklistPdfBase64,
      has_stored_resi_pdf: Boolean(resiBytesSnapshot),
      has_stored_picklist_pdf: Boolean(picklistBytesSnapshot),
      results,
      message:
        mergedCount > 0
          ? `${allowReprint ? '[CETAK ULANG TERKONTROL] ' : ''}${arrangePrefix}berhasil membuat 2 PDF Shopee terpisah: PDF Resi (${mergedCount} paket · ${totalPages} hal. A6${sortBySku ? ' · Urut SKU/Warna' : ''})${picklistCoverPages > 0 ? ` + PDF Picklist A4 (${picklistCoverPages} hal. · ${totalPcsBatch} pcs)` : ''}${failSuffix}${dupSuffix}${remSuffix}.`
          : failedOrders[0]?.reason ||
            results[0]?.error ||
            blockedDuplicates[0]?.reason ||
            'Belum ada label resmi Shopee yang siap dicetak.',
    });
  } finally {
    await releasePrintLocks(supabase, lockRes.token, lockedOrderNos);
  }
}
