import crypto from 'crypto';
import { after, NextRequest, NextResponse } from 'next/server';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import {
  buildStandalonePicklistPdfBytes,
  formatMarketplaceLabelItem,
  type ThermalPicklistRow,
} from '@/lib/thermal-label-stamp';
import { uploadPrintBatchPdf } from '@/lib/print-pdf-storage';
import { loadMpDirectOverrides, makeDirectMpId } from '@/lib/marketplace-direct-catalog';
import {
  fetchTikTokOrderDetail,
  fetchTikTokPackageHandoverSlots,
  fetchTikTokShippingDocument,
  MarketplaceStoreRecord,
  shipTikTokPackage,
} from '@/lib/marketplace-connectors';
import {
  ensureFreshTikTokStore,
  upsertTikTokOrdersIntoOpsHub,
} from '@/lib/tiktok-order-sync';
import {
  acquirePrintLocks,
  appendPrintHistoryEntry,
  findPrintedPackageConflict,
  getActivePrintLocks,
  getOrderPrintStatusMap,
  markOrdersArrangedUnprinted,
  markOrdersPrinted,
  releasePrintLocks,
} from '@/lib/order-print-status';
import { invalidateServerCache } from '@/lib/server-ttl-cache';

const DEFAULT_UNBOXING_TITLE = 'PERHATIAN — WAJIB VIDEO UNBOXING';
const DEFAULT_UNBOXING_TEXT =
  'Rekam VIDEO UNBOXING utuh tanpa jeda/edit dari awal buka paket hingga label resi & isi terlihat jelas. Komplain kekurangan/kerusakan tanpa video unboxing tidak dapat diproses. Terima kasih — SAPAPA.ID';

function safePdfAscii(s: string): string {
  return String(s || '')
    .replace(/[—–]/g, '-')
    .replace(/[“”]/g, '"')
    .replace(/[‘’]/g, "'")
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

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

function wrapPdfLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, size: number) => number },
  fontSize: number,
  maxWidth: number,
  maxLines: number
): string[] {
  const words = safePdfAscii(text).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      current = w;
      if (lines.length >= maxLines - 1) {
        continue;
      }
    }
  }
  if (current) lines.push(current);
  if (lines.length > maxLines) {
    const kept = lines.slice(0, maxLines);
    let last = kept[maxLines - 1];
    while (last.length > 4 && font.widthOfTextAtSize(`${last}...`, fontSize) > maxWidth) {
      last = last.slice(0, -1).trimEnd();
    }
    kept[maxLines - 1] = `${last}...`;
    return kept;
  }
  return lines;
}

function wrapExactPdfLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, size: number) => number },
  fontSize: number,
  maxWidth: number
): string[] {
  const words = safePdfAscii(text).split(' ').filter(Boolean);
  if (words.length === 0) return [];
  const lines: string[] = [];
  let current = '';
  for (const w of words) {
    const candidate = current ? `${current} ${w}` : w;
    if (font.widthOfTextAtSize(candidate, fontSize) <= maxWidth) {
      current = candidate;
    } else {
      if (current) lines.push(current);
      if (font.widthOfTextAtSize(w, fontSize) <= maxWidth) {
        current = w;
      } else {
        // Pecah token SKU sangat panjang tanpa spasi agar tidak pernah keluar kotak
        let chunk = '';
        for (const ch of w) {
          if (font.widthOfTextAtSize(chunk + ch, fontSize) <= maxWidth) {
            chunk += ch;
          } else {
            if (chunk) lines.push(chunk);
            chunk = ch;
          }
        }
        current = chunk;
      }
    }
  }
  if (current) lines.push(current);
  return lines;
}

function fitBoldItemLines(
  text: string,
  font: { widthOfTextAtSize: (t: string, size: number) => number },
  maxWidth: number,
  scaleY: number,
  perItemLines?: string[]
): { fontSize: number; lines: string[] } {
  const clean = safePdfAscii(text);
  if (!clean) return { fontSize: 10 * scaleY, lines: [] };

  // 0) Jika pesanan berisi 2-3 item berbeda, prioritaskan 1 item per baris agar qty (1x/2x) tidak terpisah dari nama SKU
  const cleanPerItems = (perItemLines ?? []).map((x) => safePdfAscii(x)).filter(Boolean);
  if (cleanPerItems.length === 2) {
    for (const baseSz of [10.8, 10.2, 9.6, 9.0, 8.5]) {
      const sz = Math.max(8.2, baseSz * scaleY);
      if (cleanPerItems.every((ln) => font.widthOfTextAtSize(ln, sz) <= maxWidth)) {
        return { fontSize: sz, lines: cleanPerItems };
      }
    }
  } else if (cleanPerItems.length === 3) {
    for (const baseSz of [8.6, 8.2, 7.8]) {
      const sz = Math.max(7.4, baseSz * scaleY);
      if (cleanPerItems.every((ln) => font.widthOfTextAtSize(ln, sz) <= maxWidth)) {
        return { fontSize: sz, lines: cleanPerItems };
      }
    }
  }

  // 1) Prioritas 1 baris BESAR & BOLD (10.5pt - 12.5pt) untuk pesanan single-SKU / singkat
  for (const baseSz of [12.5, 12.0, 11.5, 11.0, 10.5, 10.0]) {
    const sz = Math.max(9.5, baseSz * scaleY);
    if (font.widthOfTextAtSize(clean, sz) <= maxWidth) {
      return { fontSize: sz, lines: [clean] };
    }
  }

  // 2) Jika agak panjang atau 2 item, bungkus rapi ke 2 baris BESAR & BOLD (8.8pt - 10.8pt)
  for (const baseSz of [10.8, 10.2, 9.6, 9.2, 8.8]) {
    const sz = Math.max(8.4, baseSz * scaleY);
    const wrapped = wrapExactPdfLines(clean, font, sz, maxWidth);
    if (wrapped.length <= 2) {
      return { fontSize: sz, lines: wrapped };
    }
  }

  // 3) Pesanan multi-SKU (3+ item): bungkus rapi maks 3 baris tetap tebal & mudah dibaca
  const fallbackSz = Math.max(7.6, 8.0 * scaleY);
  const wrapped3 = wrapExactPdfLines(clean, font, fallbackSz, maxWidth);
  if (wrapped3.length <= 3) {
    return { fontSize: fallbackSz, lines: wrapped3 };
  }
  const kept = wrapped3.slice(0, 3);
  let last = kept[2];
  while (last.length > 4 && font.widthOfTextAtSize(`${last}...`, fallbackSz) > maxWidth) {
    last = last.slice(0, -1).trimEnd();
  }
  kept[2] = `${last}...`;
  return { fontSize: fallbackSz, lines: kept };
}

export const maxDuration = 60;

interface PackageActionResult {
  order_nos: string[];
  package_id: string;
  live_status: string;
  tracking_no: string | null;
  arranged: boolean;
  label_ok: boolean;
  reprint_number?: number;
  error?: string;
}

interface BlockedPrintItem {
  order_no: string;
  code:
    | 'ALREADY_PRINTED'
    | 'COMBINED_PKG_ALREADY_PRINTED'
    | 'IN_FLIGHT_LOCKED'
    | 'ALREADY_SHIPPED'
    | 'CANCELLED_OR_RETURNED'
    | 'LIVE_TIKTOK_CANCELLED'
    | 'LIVE_TIKTOK_ALREADY_SHIPPED';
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

  let body: {
    action?: 'print_labels' | 'arrange_shipment' | 'arrange_and_print';
    order_nos?: string[];
    exclude_order_nos?: string[];
    auto_select_unprinted_batch?: boolean;
    batch_limit?: number;
    sub_status_filter?: 'all' | 'awaiting_shipment' | 'awaiting_collection';
    courier_filter?: string;
    document_type?: 'SHIPPING_LABEL' | 'SHIPPING_LABEL_AND_PACKING_SLIP';
    document_size?: 'A6' | 'A5';
    handover_method?: 'PICKUP' | 'DROP_OFF';
    sort_by_sku?: boolean;
    include_picklist_cover?: boolean;
    include_unboxing_notice?: boolean;
    unboxing_title?: string;
    unboxing_text?: string;
    mark_printed?: boolean;
    allow_reprint?: boolean;
    reprint_reason?: string;
    batch_group_id?: string;
    requested_total?: number;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload JSON tidak valid.' }, { status: 400 });
  }

  const action =
    body.action === 'arrange_shipment' || body.action === 'arrange_and_print'
      ? body.action
      : 'print_labels';
  const wantsPrint = action !== 'arrange_shipment';
  const allowReprint = body.allow_reprint === true;
  const reprintReason = String(body.reprint_reason || '').trim().slice(0, 140);
  const batchGroupId = body.batch_group_id ? String(body.batch_group_id).trim().slice(0, 64) : null;
  const requestedTotal = Math.max(0, Number(body.requested_total || 0));
  const actorName = user.full_name || user.username;

  if (wantsPrint && allowReprint && reprintReason.length < 3) {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Alasan cetak ulang wajib diisi (minimal 3 karakter) untuk keamanan audit anti-double-print.',
      },
      { status: 400 }
    );
  }

  const batchLimit = Math.max(1, Math.min(50, Number(body.batch_limit || 40)));
  const subStatusFilter =
    body.sub_status_filter === 'awaiting_shipment' ||
    body.sub_status_filter === 'awaiting_collection'
      ? body.sub_status_filter
      : 'all';
  const courierFilter = String(body.courier_filter || 'all').trim();

  // Muat status cetak & kunci serentak TERBARU langsung dari DB (nol cache!)
  const [printStatusMap, activeLocksMap] = await Promise.all([
    getOrderPrintStatusMap(supabase),
    getActivePrintLocks(supabase),
  ]);

  let orderNos = Array.from(
    new Set(
      (body.order_nos ?? [])
        .map((x) => String(x || '').trim())
        .filter((x) => /^\d{8,}$/.test(x))
    )
  ).slice(0, 50);

  let remainingUnprintedCount: number | null = null;
  let autoSelectedTotalPool = 0;

  // Mode Massal Otomatis: query SUPER RINGAN langsung dari `shipments` pending_scan (~50-400 baris, BUKAN 50.000 baris!)
  if (orderNos.length === 0 && body.auto_select_unprinted_batch) {
    const { data: pendingShips } = await fetchAllRows<{
      order_no: string | null;
      tracking_no: string | null;
      courier: string | null;
      delivery_status: string | null;
    }>(
      (from, to) =>
        supabase
          .from('shipments')
          .select('order_no, tracking_no, courier, delivery_status')
          .eq('channel', 'tiktok')
          .eq('delivery_status', 'pending_scan')
          .not('order_no', 'is', null)
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 3000, concurrency: 2 }
    );

    const shipByOrder = new Map<
      string,
      { tracking_no: string; courier: string; delivery_status: string }
    >();
    const pendingNos: string[] = [];
    for (const s of pendingShips ?? []) {
      const ono = String(s.order_no || '').trim();
      if (!ono || !/^\d{8,}$/.test(ono) || shipByOrder.has(ono)) continue;
      shipByOrder.set(ono, {
        tracking_no: String(s.tracking_no || '').trim(),
        courier: String(s.courier || 'Lainnya').trim(),
        delivery_status: String(s.delivery_status || 'pending_scan').toLowerCase(),
      });
      pendingNos.push(ono);
    }

    const activeOrderMap = new Map<string, { status: string; order_date: string; created_at: string }>();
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
          status: String(o.status || ''),
          order_date: String(o.order_date || ''),
          created_at: String(o.created_at || ''),
        });
      }
      for (const r of retChunk ?? []) {
        if (r.order_no) returnOrderSet.add(String(r.order_no).trim());
      }
    }

    const ttOrders = Array.from(activeOrderMap.entries())
      .map(([order_no, meta]) => ({ order_no, ...meta }))
      .sort((a, b) =>
        `${a.order_date}|${a.created_at}`.localeCompare(`${b.order_date}|${b.created_at}`)
      );

    const excludeSet = new Set(
      (Array.isArray(body.exclude_order_nos) ? body.exclude_order_nos : [])
        .map((x: unknown) => String(x || '').trim())
        .filter(Boolean)
    );
    const eligibleAuto: string[] = [];
    for (const o of ttOrders) {
      const ono = o.order_no;
      if (excludeSet.has(ono)) continue;
      const ordSt = o.status.toLowerCase();
      if (ordSt === 'cancelled' || ordSt === 'returned') continue;
      if (returnOrderSet.has(ono)) continue;

      const ship = shipByOrder.get(ono);
      const shipSt = ship?.delivery_status || 'pending_scan';
      if (shipSt !== 'pending_scan') continue;

      const trk = ship?.tracking_no || '';
      const hasRealTracking = Boolean(trk) && !trk.startsWith('ORD-') && !trk.startsWith('TT-');
      if (subStatusFilter === 'awaiting_shipment' && hasRealTracking) continue;
      if (subStatusFilter === 'awaiting_collection' && !hasRealTracking) continue;
      if (action === 'arrange_shipment' && hasRealTracking) continue;
      if (wantsPrint && printStatusMap.has(ono)) continue;
      if (activeLocksMap.has(ono)) continue;
      if (
        courierFilter &&
        courierFilter !== 'all' &&
        (ship?.courier || 'Belum Ada Resi').toLowerCase() !== courierFilter.toLowerCase()
      ) {
        continue;
      }

      eligibleAuto.push(ono);
    }

    autoSelectedTotalPool = eligibleAuto.length;
    orderNos = eligibleAuto.slice(0, batchLimit);
    remainingUnprintedCount = Math.max(0, eligibleAuto.length - orderNos.length);

    if (orderNos.length === 0) {
      const lockedActiveCount = activeLocksMap.size;
      return NextResponse.json({
        ok: false,
        no_unprinted_orders: true,
        remaining_unprinted_count: 0,
        blocked_duplicates: [],
        error:
          lockedActiveCount > 0
            ? `Tidak ada pesanan Belum Diprint tersisa (${lockedActiveCount} pesanan sedang aktif diproses cetak oleh staff lain).`
            : 'Semua pesanan TikTok "Perlu Dikirim" pada filter ini sudah berstatus Sudah Diprint (0 tersisa).',
      });
    }
  }

  if (orderNos.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Pilih minimal 1 pesanan TikTok Shop terlebih dahulu.' },
      { status: 400 }
    );
  }

  const docType =
    body.document_type === 'SHIPPING_LABEL_AND_PACKING_SLIP'
      ? 'SHIPPING_LABEL_AND_PACKING_SLIP'
      : 'SHIPPING_LABEL';
  const docSize = body.document_size === 'A5' ? 'A5' : 'A6';
  const handoverMethod = body.handover_method === 'DROP_OFF' ? 'DROP_OFF' : 'PICKUP';
  const sortBySku = body.sort_by_sku !== false;
  const includePicklistCover = body.include_picklist_cover !== false;
  const includeUnboxingNotice = body.include_unboxing_notice !== false;
  const unboxingTitle =
    safePdfAscii(body.unboxing_title || '').slice(0, 64) || DEFAULT_UNBOXING_TITLE;
  const unboxingText =
    safePdfAscii(body.unboxing_text || '').slice(0, 320) || DEFAULT_UNBOXING_TEXT;

  // ============================================================================
  // VALIDASI KETAT ANTI-DOUBLE-PRINT (LAPIS 1 & 2: STATUS CETAK DB + STATUS ORDER/SHIPMENT)
  // ============================================================================
  const blockedDuplicates: BlockedPrintItem[] = [];
  const preValidatedOrderNos: string[] = [];

  const [{ data: dbOrderRows }, { data: dbShipRows }, { data: dbReturnRows }] = await Promise.all([
    supabase
      .from('orders')
      .select('id, order_no, status')
      .in('order_no', orderNos),
    supabase
      .from('shipments')
      .select('order_no, delivery_status, tracking_no')
      .in('order_no', orderNos),
    supabase
      .from('returns')
      .select('order_no, status')
      .in('order_no', orderNos),
  ]);

  const dbOrderStatusMap = new Map<string, string>();
  const ordIdToNo = new Map<string, string>();
  const dbOrderIds: string[] = [];
  for (const o of (dbOrderRows ?? []) as Array<{ id: string; order_no: string; status?: string | null }>) {
    const ono = String(o.order_no);
    dbOrderStatusMap.set(ono, String(o.status || '').toLowerCase());
    ordIdToNo.set(String(o.id), ono);
    dbOrderIds.push(String(o.id));
  }

  const dbShipStatusMap = new Map<string, string>();
  for (const s of (dbShipRows ?? []) as Array<{ order_no: string; delivery_status?: string | null }>) {
    const ono = String(s.order_no || '');
    if (ono && !dbShipStatusMap.has(ono)) {
      dbShipStatusMap.set(ono, String(s.delivery_status || '').toLowerCase());
    }
  }

  const dbReturnSet = new Set(
    ((dbReturnRows ?? []) as Array<{ order_no?: string | null }>)
      .map((r) => String(r.order_no || '').trim())
      .filter(Boolean)
  );

  for (const ono of orderNos) {
    const ordSt = dbOrderStatusMap.get(ono) || '';
    const shpSt = dbShipStatusMap.get(ono) || '';
    const prevPrint = printStatusMap.get(ono);

    // Lapis 2A: HARD BLOCK — pesanan batal/retur DILARANG KERAS dicetak walaupun allow_reprint=true
    if (
      ordSt === 'cancelled' ||
      ordSt === 'returned' ||
      shpSt === 'cancelled' ||
      shpSt === 'returned' ||
      dbReturnSet.has(ono)
    ) {
      blockedDuplicates.push({
        order_no: ono,
        code: 'CANCELLED_OR_RETURNED',
        reason: 'Pesanan berstatus DIBATALKAN / RETUR — dilarang dicetak agar tidak terkirim.',
        printed_by: prevPrint?.printed_by ?? null,
        printed_at: prevPrint?.printed_at ?? null,
        print_count: prevPrint?.print_count ?? 0,
      });
      continue;
    }

    if (wantsPrint) {
      // Lapis 2B: Pesanan sudah terkirim/selesai tidak boleh tercetak ulang tanpa izin cetak ulang eksplisit
      if ((shpSt === 'shipped' || shpSt === 'delivered') && !allowReprint) {
        blockedDuplicates.push({
          order_no: ono,
          code: 'ALREADY_SHIPPED',
          reason:
            shpSt === 'delivered'
              ? 'Pesanan sudah SELESAI diterima pembeli — diblokir dari cetak ulang.'
              : 'Paket sudah DISCAN TERKIRIM ke kurir — diblokir agar tidak double packing.',
          printed_by: prevPrint?.printed_by ?? null,
          printed_at: prevPrint?.printed_at ?? null,
          print_count: prevPrint?.print_count ?? 1,
        });
        continue;
      }

      // Lapis 1: Pesanan sudah pernah dicetak! Blokir ketat kecuali mode Cetak Ulang Terkontrol (`allow_reprint: true`)
      if (prevPrint?.is_printed && !allowReprint) {
        blockedDuplicates.push({
          order_no: ono,
          code: 'ALREADY_PRINTED',
          reason: `Sudah pernah dicetak ${prevPrint.print_count}x oleh ${prevPrint.printed_by || 'Tim Gudang'} pada ${formatWibShort(prevPrint.printed_at)}.`,
          printed_by: prevPrint.printed_by,
          printed_at: prevPrint.printed_at,
          print_count: prevPrint.print_count,
        });
        continue;
      }
    }

    preValidatedOrderNos.push(ono);
  }

  if (preValidatedOrderNos.length === 0) {
    const first = blockedDuplicates[0];
    return NextResponse.json(
      {
        ok: false,
        double_print_blocked: true,
        blocked_duplicates: blockedDuplicates,
        remaining_unprinted_count: remainingUnprintedCount,
        error:
          blockedDuplicates.length === 1 && first
            ? `BLOKIR DOUBLE PRINT (#${first.order_no}): ${first.reason}`
            : `BLOKIR DOUBLE PRINT: Seluruh ${blockedDuplicates.length} pesanan yang dipilih tidak dapat dicetak (${first?.reason || 'sudah pernah dicetak / dibatalkan'}).`,
      },
      { status: 409 }
    );
  }

  // ============================================================================
  // LAPIS 4: KUNCI SERENTAK (IN-FLIGHT LOCK) — CEGAH 2 ADMIN / KLIK GANDA BERSAMAAN
  // ============================================================================
  const lockRes = await acquirePrintLocks(supabase, {
    orderNos: preValidatedOrderNos,
    actor: actorName,
    ttlMs: 75_000,
  });

  for (const b of lockRes.blocked) {
    blockedDuplicates.push({
      order_no: b.order_no,
      code: 'IN_FLIGHT_LOCKED',
      reason: `Sedang diproses cetak oleh ${b.locked_by} saat ini (kunci anti-double-print aktif ${b.expires_in_sec} dtk).`,
      printed_by: b.locked_by,
    });
  }

  const lockedOrderNos = lockRes.acquired;
  if (lockedOrderNos.length === 0) {
    const firstLock = lockRes.blocked[0];
    return NextResponse.json(
      {
        ok: false,
        double_print_blocked: true,
        blocked_duplicates: blockedDuplicates,
        remaining_unprinted_count: remainingUnprintedCount,
        error: firstLock
          ? `BLOKIR CETAK SERENTAK: Pesanan sedang diproses oleh ${firstLock.locked_by}. Tunggu selesai agar tidak terjadi double print.`
          : 'Pesanan sedang dikunci proses cetak lain.',
      },
      { status: 409 }
    );
  }

  try {
    // LAPIS 4B (POST-LOCK TOCTOU GUARD): Setelah kunci atomik diperoleh, baca ulang status print terbaru
    // agar pesanan yang BARU SAJA selesai dicetak 1 detik lalu oleh tab/wave lain langsung diblokir!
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
            reason: `Baru saja dicetak (${freshPrev.print_count}x) oleh ${freshPrev.printed_by || 'Tim Gudang'} pada ${formatWibShort(freshPrev.printed_at)} — diblokir post-lock anti-double-print.`,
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
              ? `BLOKIR DOUBLE PRINT (#${first.order_no}): ${first.reason}`
              : 'Seluruh pesanan terpilih sudah berstatus Sudah Diprint.',
          },
          { status: 409 }
        );
      }
    }

    const { data: stores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'tiktok')
      .eq('status', 'connected')
      .limit(1);

    const rawStore = (stores?.[0] as MarketplaceStoreRecord | undefined) ?? null;
    if (!rawStore) {
      return NextResponse.json(
        { ok: false, error: 'Toko TikTok Shop belum terhubung OAuth.' },
        { status: 400 }
      );
    }

    const ready = await ensureFreshTikTokStore(supabase, rawStore);
    if (!ready.ok) {
      return NextResponse.json({ ok: false, error: ready.error }, { status: 400 });
    }
    const store = ready.store;

    // 1. Tarik detail live dari TikTok API (chunk 50) untuk mendapat package_id & status terkini
    const liveOrders: Array<Record<string, unknown>> = [];
    for (let i = 0; i < activeOrderNos.length; i += 50) {
      const det = await fetchTikTokOrderDetail({
        store,
        orderIds: activeOrderNos.slice(i, i + 50),
      });
      if (det.ok) {
        liveOrders.push(...det.orders);
      }
    }

    if (liveOrders.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Detail pesanan tidak ditemukan di TikTok Shop API.' },
        { status: 404 }
      );
    }

    interface PackageItemMeta {
      sku: string;
      product_name: string;
      color: string;
      size: string;
      variant_label?: string;
      rack_location: string;
      qty: number;
    }

    const pkgMap = new Map<
      string,
      {
        packageId: string;
        orderNos: string[];
        liveStatus: string;
        trackingNo: string | null;
        items: PackageItemMeta[];
        sortKey: string;
        isMultiSku: boolean;
        prevPrintCount: number;
      }
    >();
    const missingPkgOrders: string[] = [];

    // Tarik item SKU, warna, size & lokasi rak dari DB agar resi bisa diurutkan otomatis per barang/warna/rak
    const dbOrderItemMap = new Map<string, PackageItemMeta[]>();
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

    const mpDirectOverrides = await loadMpDirectOverrides(supabase).catch(() => ({
      version: 1 as const,
      updated_at: '',
      by_id: {} as Record<string, { rack_location?: string }>,
    }));

    // Lapis 3: Validasi Status LIVE TikTok (tangkap pesanan yang baru dibatalkan pembeli beberapa detik lalu!)
    const liveOrdersToSyncDb: Array<Record<string, unknown>> = [];
    for (const ord of liveOrders) {
      const oid = String(ord.id || ord.order_id || '').trim();
      const st = String(ord.status || '').toUpperCase();
      const trk = String(ord.tracking_number || '').trim() || null;

      if (st === 'CANCELLED' || st === 'CANCEL_PENDING' || st === 'UNPAID') {
        liveOrdersToSyncDb.push(ord);
        blockedDuplicates.push({
          order_no: oid,
          code: 'LIVE_TIKTOK_CANCELLED',
          reason: `Status LIVE TikTok saat ini ${st} — diblokir otomatis sebelum cetak agar paket batal tidak terkirim!`,
        });
        continue;
      }

      if (
        wantsPrint &&
        !allowReprint &&
        (st === 'IN_TRANSIT' || st === 'DELIVERED' || st === 'COMPLETED')
      ) {
        liveOrdersToSyncDb.push(ord);
        blockedDuplicates.push({
          order_no: oid,
          code: 'LIVE_TIKTOK_ALREADY_SHIPPED',
          reason: `Status LIVE TikTok sudah ${st} — diblokir agar tidak double packing.`,
        });
        continue;
      }

      const pkgs = Array.isArray(ord.packages)
        ? (ord.packages as Array<{ id?: string }>)
        : [];
      const pkgId = String(pkgs[0]?.id || '').trim();
      if (!pkgId) {
        if (oid) missingPkgOrders.push(oid);
        continue;
      }

      const dbMetaList = oid ? (dbOrderItemMap.get(oid) ?? []) : [];
      const defaultRack = dbMetaList.find((x) => x.rack_location)?.rack_location || '';
      let orderItems: PackageItemMeta[] = [];
      // Gunakan 100% nama produk, variasi, & SKU asli dari TikTok Shop (JANGAN diubah ke Master SKU OpsHub!)
      if (Array.isArray(ord.line_items) && ord.line_items.length > 0) {
        const groupedLive = new Map<string, PackageItemMeta>();
        let liIdx = 0;
        for (const li of ord.line_items as Array<Record<string, unknown>>) {
          const nativeSku = String(li.seller_sku || li.sku_name || li.product_name || 'SKU').trim();
          const rawVarName = String(li.sku_name || '').trim().replace(/,\s*/g, ', ');
          const varParts = rawVarName.split(',').map((s) => s.trim()).filter(Boolean);
          const prodName = String(li.product_name || nativeSku || 'Produk').trim();
          const key = `${prodName}|${rawVarName}|${nativeSku}`;
          const prev = groupedLive.get(key);
          const ttProdId = String(li.product_id || '').trim();
          const ttSkuId = String(li.sku_id || '0').trim() || '0';
          const directRack = ttProdId
            ? String(mpDirectOverrides.by_id[makeDirectMpId('tiktok', ttProdId, ttSkuId)]?.rack_location || '').trim()
            : '';
          if (prev) {
            prev.qty += 1;
          } else {
            groupedLive.set(key, {
              sku: nativeSku,
              product_name: prodName,
              color: varParts[0] || '',
              size: varParts.slice(1).join(' ') || '',
              variant_label: rawVarName,
              rack_location: directRack || dbMetaList[liIdx]?.rack_location || defaultRack,
              qty: 1,
            });
          }
          liIdx += 1;
        }
        orderItems = Array.from(groupedLive.values());
      } else {
        orderItems = [...dbMetaList];
      }

      const existing = pkgMap.get(pkgId);
      const prevCnt = oid ? printStatusMap.get(oid)?.print_count || 0 : 0;
      if (existing) {
        if (oid && !existing.orderNos.includes(oid)) existing.orderNos.push(oid);
        existing.items.push(...orderItems);
        existing.prevPrintCount = Math.max(existing.prevPrintCount, prevCnt);
      } else {
        pkgMap.set(pkgId, {
          packageId: pkgId,
          orderNos: oid ? [oid] : [],
          liveStatus: st,
          trackingNo: trk,
          items: orderItems,
          sortKey: '',
          isMultiSku: false,
          prevPrintCount: prevCnt,
        });
      }
    }

    // Lapis 3B: Cross-check Paket Gabungan TikTok (Combined Package) terhadap riwayat print `package_id`!
    const eligiblePackagesRaw: Array<{
      packageId: string;
      orderNos: string[];
      liveStatus: string;
      trackingNo: string | null;
      items: PackageItemMeta[];
      sortKey: string;
      isMultiSku: boolean;
      prevPrintCount: number;
    }> = [];

    for (const pkg of pkgMap.values()) {
      if (wantsPrint && !allowReprint) {
        const conflict = findPrintedPackageConflict(printStatusMap, pkg.packageId, pkg.orderNos);
        if (conflict) {
          for (const ono of pkg.orderNos) {
            blockedDuplicates.push({
              order_no: ono,
              code: 'COMBINED_PKG_ALREADY_PRINTED',
              reason: `Paket gabungan (ID ${pkg.packageId}) sudah pernah dicetak ${conflict.info.print_count}x melalui pesanan #${conflict.order_no} oleh ${conflict.info.printed_by || 'Tim Gudang'} pada ${formatWibShort(conflict.info.printed_at)}.`,
              printed_by: conflict.info.printed_by,
              printed_at: conflict.info.printed_at,
              print_count: conflict.info.print_count,
            });
          }
          continue;
        }
      }
      eligiblePackagesRaw.push(pkg);
    }

    if (eligiblePackagesRaw.length === 0 && blockedDuplicates.length > 0) {
      if (liveOrdersToSyncDb.length > 0) {
        try {
          await upsertTikTokOrdersIntoOpsHub(supabase, store, liveOrdersToSyncDb, {
            skipAutoMarkSellerCenterPrint: true,
          });
          invalidateServerCache('seller-center:');
        invalidateServerCache('dashboard:');
        } catch {
          // Jangan halangi respons 409 jika sync cleanup gagal sementara
        }
      }
      const first = blockedDuplicates[0];
      return NextResponse.json(
        {
          ok: false,
          double_print_blocked: true,
          blocked_duplicates: blockedDuplicates,
          remaining_unprinted_count: remainingUnprintedCount,
          error: `BLOKIR DOUBLE PRINT / BATAL LIVE: ${first.reason}`,
        },
        { status: 409 }
      );
    }

    // Hitung sortKey per paket: Single-SKU terurut (Rak -> Produk -> Warna -> Size -> SKU -> Qty), lalu Multi-SKU di akhir
    const packages = eligiblePackagesRaw.map((pkg) => {
      const mergedItemsMap = new Map<string, PackageItemMeta>();
      for (const it of pkg.items) {
        const k = `${it.product_name}|${it.variant_label || `${it.color}|${it.size}`}|${it.sku}`;
        const prev = mergedItemsMap.get(k);
        if (prev) prev.qty += it.qty;
        else mergedItemsMap.set(k, { ...it });
      }
      const items = Array.from(mergedItemsMap.values()).sort((a, b) =>
        `${a.rack_location}|${a.product_name}|${a.variant_label || a.color}|${a.size}|${a.sku}`.localeCompare(
          `${b.rack_location}|${b.product_name}|${b.variant_label || b.color}|${b.size}|${b.sku}`,
          'id',
          { numeric: true }
        )
      );
      const isMultiSku = items.length > 1;
      const first = items[0];
      const totalQty = items.reduce((s, x) => s + x.qty, 0);
      const sortKey = first
        ? `${isMultiSku ? '1' : '0'}|${(first.rack_location || 'ZZZ').toUpperCase()}|${first.product_name.toUpperCase()}|${first.color.toUpperCase()}|${first.size.toUpperCase()}|${first.sku}|${String(totalQty).padStart(3, '0')}|${pkg.packageId}`
        : `2|ZZZ|${pkg.packageId}`;
      return {
        ...pkg,
        items,
        isMultiSku,
        sortKey,
      };
    });

    if (sortBySku) {
      packages.sort((a, b) => a.sortKey.localeCompare(b.sortKey, 'id', { numeric: true }));
    }

    const results: PackageActionResult[] = [];
    let arrangedCount = 0;
    let scopeMissingForShip = false;
    const arrangedOrderIds: string[] = [];
    const arrangedPkgIds = new Set<string>();

    // 2. Atur Pengiriman Massal (`arrange_shipment` / `arrange_and_print`) — proses paralel 8 paket per gelombang!
    const wantArrange = action === 'arrange_shipment' || action === 'arrange_and_print';
    if (wantArrange) {
      const toArrange = packages.filter((p) => p.liveStatus === 'AWAITING_SHIPMENT');
      for (let i = 0; i < toArrange.length; i += 8) {
        const batch = toArrange.slice(i, i + 8);
        await Promise.all(
          batch.map(async (pkg) => {
            let effectiveHandover: 'PICKUP' | 'DROP_OFF' = handoverMethod;
            let chosenSlot: { start_time: number; end_time: number } | null = null;
            if (handoverMethod === 'PICKUP') {
              const slotRes = await fetchTikTokPackageHandoverSlots({
                store,
                packageId: pkg.packageId,
              });
              if (slotRes.ok) {
                if (!slotRes.can_pickup && slotRes.can_drop_off) {
                  effectiveHandover = 'DROP_OFF';
                } else if (slotRes.pickup_slots.length > 0) {
                  const firstAvail =
                    slotRes.pickup_slots.find((s) => s.available) || slotRes.pickup_slots[0];
                  if (firstAvail) {
                    chosenSlot = {
                      start_time: firstAvail.start_time,
                      end_time: firstAvail.end_time,
                    };
                  }
                }
              }
            }
            const shipRes = await shipTikTokPackage({
              store,
              packageId: pkg.packageId,
              handoverMethod: effectiveHandover,
              pickupSlot: chosenSlot,
            });
            if (shipRes.ok) {
              pkg.liveStatus = 'AWAITING_COLLECTION';
              arrangedCount += 1;
              arrangedPkgIds.add(pkg.packageId);
              arrangedOrderIds.push(...pkg.orderNos);
            } else {
              if (shipRes.scope_missing) scopeMissingForShip = true;
              results.push({
                order_nos: pkg.orderNos,
                package_id: pkg.packageId,
                live_status: pkg.liveStatus,
                tracking_no: pkg.trackingNo,
                arranged: false,
                label_ok: false,
                error: shipRes.scope_missing
                  ? 'Scope API "Fulfillment Management (Ship Package)" belum diaktifkan di TikTok Partner Center.'
                  : shipRes.error || 'Gagal atur pengiriman',
              });
            }
          })
        );
      }

      // Refresh order yang baru berhasil diatur pengirimannya agar nomor resi langsung masuk ke tabel shipments
      if (arrangedOrderIds.length > 0) {
        const refreshed: Array<Record<string, unknown>> = [];
        for (let i = 0; i < arrangedOrderIds.length; i += 50) {
          const det = await fetchTikTokOrderDetail({
            store,
            orderIds: arrangedOrderIds.slice(i, i + 50),
          });
          if (det.ok) refreshed.push(...det.orders);
        }
        if (refreshed.length > 0) {
          await upsertTikTokOrdersIntoOpsHub(supabase, store, refreshed, {
            skipAutoMarkSellerCenterPrint: true,
          });
          for (const rOrd of refreshed) {
            const rid = String(rOrd.id || '').trim();
            const rTrk = String(rOrd.tracking_number || '').trim() || null;
            for (const p of packages) {
              if (p.orderNos.includes(rid) && rTrk) p.trackingNo = rTrk;
            }
          }
        }
        // Jika aksi adalah "Atur Saja" (tanpa print), catat sebagai arranged_unprinted agar Auto-Sync SC tidak keliru menandai Sudah Diprint!
        if (action === 'arrange_shipment') {
          await markOrdersArrangedUnprinted(supabase, arrangedOrderIds);
        }
        invalidateServerCache('seller-center:');
        invalidateServerCache('dashboard:');
      }
    }

    // Jika action hanya `arrange_shipment`, langsung kembalikan ringkasan
    if (action === 'arrange_shipment') {
      for (const pkg of packages) {
        if (!results.some((r) => r.package_id === pkg.packageId)) {
          results.push({
            order_nos: pkg.orderNos,
            package_id: pkg.packageId,
            live_status: pkg.liveStatus,
            tracking_no: pkg.trackingNo,
            arranged: pkg.liveStatus === 'AWAITING_COLLECTION',
            label_ok: false,
          });
        }
      }

      await logActivity(user, {
        module: 'fulfillment',
        action: 'tiktok_arrange_shipment',
        summary: `Atur Pengiriman TikTok (${handoverMethod}): ${arrangedCount}/${packages.length} paket berhasil diproses.`,
        metadata: { arrangedCount, total: packages.length, scopeMissingForShip, handoverMethod },
      });

      if (arrangedCount > 0 || packages.length > 0) {
        const skuCountMap = new Map<string, { sku: string; qty: number; packages: number }>();
        for (const pkg of packages) {
          if (!arrangedPkgIds.has(pkg.packageId)) continue;
          for (const it of pkg.items) {
            const prev = skuCountMap.get(it.sku);
            if (prev) {
              prev.qty += it.qty;
              prev.packages += 1;
            } else {
              skuCountMap.set(it.sku, { sku: it.sku, qty: it.qty, packages: 1 });
            }
          }
        }
        await appendPrintHistoryEntry(supabase, {
          batch_group_id: batchGroupId,
          requested_total: requestedTotal || undefined,
          actor_name: actorName,
          actor_username: user.username,
          actor_role: user.role,
          action: 'arrange_shipment',
          label: 'Atur Pengiriman TikTok',
          channel: 'tiktok',
          summary: `Atur Pengiriman TikTok (${handoverMethod}): ${arrangedCount}/${packages.length} paket dijadwalkan & dapat resi (belum diprint).`,
          arranged_count: arrangedCount,
          printed_count: 0,
          blocked_count: blockedDuplicates.length,
          total_pages: 0,
          handover_method: handoverMethod,
          order_nos: arrangedOrderIds.length > 0 ? arrangedOrderIds : packages.flatMap((p) => p.orderNos),
          top_skus: Array.from(skuCountMap.values()).sort((a, b) => b.qty - a.qty),
        });
      }

      const failedOrders: Array<{
        order_no: string;
        channel: 'tiktok';
        stage: 'arrange' | 'print';
        reason: string;
        tracking_no?: string | null;
      }> = [];
      const seenResultOrders = new Set<string>();
      for (const r of results) {
        for (const ono of r.order_nos) {
          seenResultOrders.add(ono);
          if (!r.arranged) {
            failedOrders.push({
              order_no: ono,
              channel: 'tiktok',
              stage: 'arrange',
              reason: r.error || `Gagal atur pengiriman (status: ${r.live_status || 'UNKNOWN'}).`,
              tracking_no: r.tracking_no,
            });
          }
        }
      }
      const blockedSet = new Set(blockedDuplicates.map((b) => b.order_no));
      for (const ono of orderNos) {
        if (!seenResultOrders.has(ono) && !blockedSet.has(ono)) {
          failedOrders.push({
            order_no: ono,
            channel: 'tiktok',
            stage: 'arrange',
            reason: 'Pesanan tidak ditemukan atau belum memiliki paket aktif di TikTok Shop API.',
          });
        }
      }

      return NextResponse.json({
        ok: arrangedCount > 0 || (failedOrders.length === 0 && !scopeMissingForShip),
        action,
        requested_count: orderNos.length,
        arranged_count: arrangedCount,
        failed_count: failedOrders.length,
        failed_orders: failedOrders,
        already_ready_count: packages.filter(
          (p) => p.liveStatus === 'AWAITING_COLLECTION' && !arrangedPkgIds.has(p.packageId)
        ).length,
        blocked_duplicates: blockedDuplicates,
        remaining_unprinted_count: remainingUnprintedCount,
        scope_missing: scopeMissingForShip,
        results,
        message: scopeMissingForShip
          ? 'Izin API "Ship Package / Fulfillment Management" belum dicentang di TikTok Partner Center.'
          : failedOrders.length > 0
            ? `Atur Pengiriman (${handoverMethod}): ${arrangedCount} berhasil, ${failedOrders.length} GAGAL diatur pengiriman.`
            : `Atur Pengiriman (${handoverMethod}) selesai: ${arrangedCount} paket baru berhasil dijadwalkan & nomor resi diperbarui.`,
      });
    }

    // 3. Cetak & Gabungkan Label Resi Resmi TikTok (Thermal A6 100x150mm / A5) menjadi 1 file PDF!
    const mergedPdf = await PDFDocument.create();
    const stampFontBold = await mergedPdf.embedFont(StandardFonts.HelveticaBold);
    const stampFontReg = await mergedPdf.embedFont(StandardFonts.Helvetica);
    let mergedCount = 0;
    let totalPages = 0;
    let picklistCoverPages = 0;
    const mergedPackages: typeof packages = [];
    const pdfDocUrls: Array<{ package_id: string; order_nos: string[]; doc_url: string }> = [];

    for (let i = 0; i < packages.length; i += 8) {
      const batch = packages.slice(i, i + 8);
      const fetched = await Promise.all(
        batch.map(async (pkg) => {
          if (pkg.liveStatus === 'AWAITING_SHIPMENT') {
            return {
              pkg,
              ok: false,
              error: scopeMissingForShip
                ? 'Belum diatur pengiriman (scope API Ship Package belum aktif di Partner Center).'
                : 'Pesanan masih Menunggu Atur Pengiriman (gunakan tombol Atur Pengiriman & Print Resi).',
              buf: null as Uint8Array | null,
              docUrl: null as string | null,
            };
          }
          let docRes = await fetchTikTokShippingDocument({
            store,
            packageId: pkg.packageId,
            documentType: docType,
            documentSize: docSize,
          });
          // Auto-retry 1x setelah 1.2 detik khusus paket yang baru saja diatur pengirimannya agar resi TikTok sempat terbit!
          if ((!docRes.ok || !docRes.doc_url) && arrangedPkgIds.has(pkg.packageId)) {
            await new Promise((r) => setTimeout(r, 1200));
            docRes = await fetchTikTokShippingDocument({
              store,
              packageId: pkg.packageId,
              documentType: docType,
              documentSize: docSize,
            });
          }
          if (!docRes.ok || !docRes.doc_url) {
            return {
              pkg,
              ok: false,
              error: docRes.error || 'Dokumen label tidak tersedia.',
              buf: null,
              docUrl: null,
            };
          }
          try {
            const pdfResp = await fetch(docRes.doc_url);
            if (!pdfResp.ok) {
              return {
                pkg,
                ok: false,
                error: `Gagal mengunduh PDF label (HTTP ${pdfResp.status}).`,
                buf: null,
                docUrl: docRes.doc_url,
              };
            }
            const ab = await pdfResp.arrayBuffer();
            return {
              pkg,
              ok: true,
              error: undefined,
              buf: new Uint8Array(ab),
              docUrl: docRes.doc_url,
            };
          } catch (err) {
            return {
              pkg,
              ok: false,
              error: err instanceof Error ? err.message : 'Gagal download PDF label.',
              buf: null,
              docUrl: docRes.doc_url,
            };
          }
        })
      );

      for (const item of fetched) {
        if (item.ok && item.buf) {
          try {
            const srcDoc = await PDFDocument.load(item.buf);
            const pages = await mergedPdf.copyPages(srcDoc, srcDoc.getPageIndices());
            const maxLabelChars = item.pkg.items.length > 1 ? 38 : 60;
            const perItemTexts = item.pkg.items.map((it) =>
              formatMarketplaceLabelItem(it, maxLabelChars)
            );
            const skuSummaryLine = safePdfAscii(perItemTexts.join(', '));
            const isReprintPkg = allowReprint && item.pkg.prevPrintCount >= 1;
            const nextPrintNumber = item.pkg.prevPrintCount + 1;

            for (let pgIdx = 0; pgIdx < pages.length; pgIdx += 1) {
              const pg = pages[pgIdx];
              mergedPdf.addPage(pg);
              totalPages += 1;

              if (pgIdx === 0) {
                const pw = pg.getWidth();
                const ph = pg.getHeight();
                const scaleX = pw / 298;
                const scaleY = ph / 420;
                const marginX = Math.round(16 * scaleX);
                const boxW = pw - marginX * 2;

                // Stempel tegas anti-double-packing khusus jika label ini adalah CETAK ULANG terkontrol!
                if (isReprintPkg) {
                  try {
                    const badgeH = Math.round(13 * scaleY);
                    const badgeY = ph - badgeH - Math.round(3 * scaleY);
                    const badgeText = `*** CETAK ULANG #${nextPrintNumber} - PASTIKAN PAKET BELUM DIPACKING ***`;
                    const badgeSize = Math.max(5.5, 6.0 * scaleY);
                    pg.drawRectangle({
                      x: marginX,
                      y: badgeY,
                      width: boxW,
                      height: badgeH,
                      color: rgb(0, 0, 0),
                    });
                    const bw = stampFontBold.widthOfTextAtSize(badgeText, badgeSize);
                    pg.drawText(badgeText, {
                      x: Math.max(marginX + 4, marginX + (boxW - bw) / 2),
                      y: badgeY + Math.round(3.6 * scaleY),
                      size: badgeSize,
                      font: stampFontBold,
                      color: rgb(1, 1, 1),
                    });
                  } catch {
                    // ignore
                  }
                }

                // Stempel kotak "ISI PAKET / NAMA BARANG" BESAR & BOLD pada ruang kosong bawah resi A6
                if (docType !== 'SHIPPING_LABEL_AND_PACKING_SLIP' && skuSummaryLine) {
                  try {
                    const totalPcsPkg = item.pkg.items.reduce((s, it) => s + it.qty, 0);
                    const isiBoxY = includeUnboxingNotice
                      ? Math.round(81 * scaleY)
                      : Math.round(70 * scaleY);
                    const isiBoxH = includeUnboxingNotice
                      ? Math.round(44 * scaleY)
                      : Math.round(55 * scaleY);
                    const badgeH = Math.round(12.5 * scaleY);
                    const padX = Math.round(6 * scaleX);

                    // Kotak putih berbingkai tegas agar nama barang langsung menonjol di kertas thermal
                    pg.drawRectangle({
                      x: marginX,
                      y: isiBoxY,
                      width: boxW,
                      height: isiBoxH,
                      color: rgb(1, 1, 1),
                      borderColor: rgb(0, 0, 0),
                      borderWidth: 1.5,
                    });

                    // Label badge hitam kecil di sudut kiri atas kotak: "ISI (N pcs)"
                    const badgeLabel = `ISI (${totalPcsPkg} pcs)`;
                    const badgeFontSize = Math.max(6.8, 7.2 * scaleY);
                    const badgeW = Math.min(
                      boxW,
                      Math.round(stampFontBold.widthOfTextAtSize(badgeLabel, badgeFontSize) + 12 * scaleX)
                    );
                    pg.drawRectangle({
                      x: marginX,
                      y: isiBoxY + isiBoxH - badgeH,
                      width: badgeW,
                      height: badgeH,
                      color: rgb(0, 0, 0),
                    });
                    pg.drawText(badgeLabel, {
                      x: marginX + Math.round(6 * scaleX),
                      y: isiBoxY + isiBoxH - badgeH + Math.round(3.4 * scaleY),
                      size: badgeFontSize,
                      font: stampFontBold,
                      color: rgb(1, 1, 1),
                    });

                    // Info Lokasi Rak di kanan atas kotak (bila tersedia) untuk mempercepat ambil barang
                    const uniqueRacks = Array.from(
                      new Set(
                        item.pkg.items
                          .map((it) => safePdfAscii(it.rack_location || '').trim())
                          .filter(Boolean)
                      )
                    );
                    if (uniqueRacks.length > 0) {
                      const rackTxt = safePdfAscii(`RAK: ${uniqueRacks.slice(0, 2).join(', ')}`);
                      const rackSize = Math.max(6.8, 7.2 * scaleY);
                      const rackW = stampFontBold.widthOfTextAtSize(rackTxt, rackSize);
                      if (badgeW + rackW + 14 * scaleX < boxW) {
                        pg.drawText(rackTxt, {
                          x: marginX + boxW - rackW - padX,
                          y: isiBoxY + isiBoxH - badgeH + Math.round(3.2 * scaleY),
                          size: rackSize,
                          font: stampFontBold,
                          color: rgb(0, 0, 0),
                        });
                      }
                    }

                    // Nama produk & variasi asli TikTok: BOLD & BESAR (otomatis pilih ukuran terbesar)
                    const fitted = fitBoldItemLines(
                      skuSummaryLine,
                      stampFontBold,
                      boxW - padX * 2,
                      scaleY,
                      perItemTexts
                    );
                    const bodyAreaH = isiBoxH - badgeH;
                    const lineGap = fitted.fontSize * 1.18;
                    const totalTextH =
                      fitted.lines.length > 0
                        ? fitted.fontSize + (fitted.lines.length - 1) * lineGap
                        : fitted.fontSize;
                    let textY =
                      isiBoxY +
                      (bodyAreaH + totalTextH) / 2 -
                      fitted.fontSize * 0.82;

                    for (const ln of fitted.lines) {
                      pg.drawText(ln, {
                        x: marginX + padX,
                        y: textY,
                        size: fitted.fontSize,
                        font: stampFontBold,
                        color: rgb(0, 0, 0),
                      });
                      textY -= lineGap;
                    }
                  } catch {
                    // Tetap lanjutkan bila stempel isi gagal
                  }
                }

                // Tempelkan kotak Custom Resi "WAJIB VIDEO UNBOXING" pada ruang kosong bawah halaman label pertama
                if (includeUnboxingNotice) {
                  try {
                    if (docType === 'SHIPPING_LABEL_AND_PACKING_SLIP') {
                      const boxH = Math.round(28 * scaleY);
                      const boxY = Math.round(5 * scaleY);
                      pg.drawRectangle({
                        x: marginX,
                        y: boxY,
                        width: boxW,
                        height: boxH,
                        color: rgb(1, 1, 1),
                        borderColor: rgb(0, 0, 0),
                        borderWidth: 1,
                      });
                      const compactTitleSize = Math.max(5.8, 6.2 * scaleY);
                      const compactBodySize = Math.max(5.1, 5.4 * scaleY);
                      pg.drawText(safePdfAscii(unboxingTitle).slice(0, 56), {
                        x: marginX + 5,
                        y: boxY + boxH - Math.round(8.5 * scaleY),
                        size: compactTitleSize,
                        font: stampFontBold,
                        color: rgb(0, 0, 0),
                      });
                      const bodyLines = wrapPdfLines(
                        unboxingText,
                        stampFontReg,
                        compactBodySize,
                        boxW - 10,
                        2
                      );
                      let lineY = boxY + boxH - Math.round(16 * scaleY);
                      for (const ln of bodyLines) {
                        pg.drawText(ln, {
                          x: marginX + 5,
                          y: lineY,
                          size: compactBodySize,
                          font: stampFontReg,
                          color: rgb(0, 0, 0),
                        });
                        lineY -= Math.round(7.2 * scaleY);
                      }
                    } else {
                      const boxY = Math.round(8 * scaleY);
                      const boxH = Math.round(69 * scaleY);
                      const headerH = Math.round(15 * scaleY);

                      pg.drawRectangle({
                        x: marginX,
                        y: boxY,
                        width: boxW,
                        height: boxH,
                        color: rgb(1, 1, 1),
                        borderColor: rgb(0, 0, 0),
                        borderWidth: 1.3,
                      });
                      pg.drawRectangle({
                        x: marginX,
                        y: boxY + boxH - headerH,
                        width: boxW,
                        height: headerH,
                        color: rgb(0, 0, 0),
                      });

                      const titleSize = Math.max(7.0, 7.4 * scaleY);
                      const cleanTitle = safePdfAscii(unboxingTitle);
                      const titleW = stampFontBold.widthOfTextAtSize(cleanTitle, titleSize);
                      const titleX = Math.max(marginX + 6, marginX + (boxW - titleW) / 2);
                      pg.drawText(cleanTitle, {
                        x: titleX,
                        y: boxY + boxH - headerH + Math.round(4.4 * scaleY),
                        size: titleSize,
                        font: stampFontBold,
                        color: rgb(1, 1, 1),
                      });

                      const bodySize = Math.max(6.0, 6.4 * scaleY);
                      const bodyLines = wrapPdfLines(
                        unboxingText,
                        stampFontReg,
                        bodySize,
                        boxW - 14,
                        4
                      );
                      let curY = boxY + boxH - headerH - Math.round(10.5 * scaleY);
                      for (const ln of bodyLines) {
                        pg.drawText(ln, {
                          x: marginX + 7,
                          y: curY,
                          size: bodySize,
                          font: stampFontReg,
                          color: rgb(0, 0, 0),
                        });
                        curY -= Math.round(8.4 * scaleY);
                      }

                      pg.drawLine({
                        start: { x: marginX + 7, y: boxY + Math.round(13 * scaleY) },
                        end: { x: marginX + boxW - 7, y: boxY + Math.round(13 * scaleY) },
                        thickness: 0.6,
                        color: rgb(0.25, 0.25, 0.25),
                      });
                      const footTxt = 'Tunjukkan label resi & segel paket sebelum membuka - SAPAPA.ID';
                      const footSize = Math.max(5.4, 5.7 * scaleY);
                      const footW = stampFontBold.widthOfTextAtSize(footTxt, footSize);
                      pg.drawText(footTxt, {
                        x: Math.max(marginX + 6, marginX + (boxW - footW) / 2),
                        y: boxY + Math.round(4.2 * scaleY),
                        size: footSize,
                        font: stampFontBold,
                        color: rgb(0, 0, 0),
                      });
                    }
                  } catch {
                    // Tetap pertahankan halaman resi asli bila overlay gagal
                  }
                }
              }
            }
            mergedCount += 1;
            mergedPackages.push(item.pkg);
            if (item.docUrl) {
              pdfDocUrls.push({
                package_id: item.pkg.packageId,
                order_nos: item.pkg.orderNos,
                doc_url: item.docUrl,
              });
            }
            results.push({
              order_nos: item.pkg.orderNos,
              package_id: item.pkg.packageId,
              live_status: item.pkg.liveStatus,
              tracking_no: item.pkg.trackingNo,
              arranged: arrangedPkgIds.has(item.pkg.packageId),
              label_ok: true,
              reprint_number: isReprintPkg ? nextPrintNumber : undefined,
            });
          } catch {
            results.push({
              order_nos: item.pkg.orderNos,
              package_id: item.pkg.packageId,
              live_status: item.pkg.liveStatus,
              tracking_no: item.pkg.trackingNo,
              arranged: arrangedPkgIds.has(item.pkg.packageId),
              label_ok: false,
              error: 'Format PDF label dari TikTok tidak dapat digabungkan.',
            });
          }
        } else {
          if (!results.some((r) => r.package_id === item.pkg.packageId)) {
            results.push({
              order_nos: item.pkg.orderNos,
              package_id: item.pkg.packageId,
              live_status: item.pkg.liveStatus,
              tracking_no: item.pkg.trackingNo,
              arranged: arrangedPkgIds.has(item.pkg.packageId),
              label_ok: false,
              error: item.error,
            });
          }
        }
      }
    }

    for (const oid of missingPkgOrders) {
      results.push({
        order_nos: [oid],
        package_id: '-',
        live_status: 'NO_PACKAGE',
        tracking_no: null,
        arranged: false,
        label_ok: false,
        error: 'Pesanan belum memiliki Package ID di TikTok.',
      });
    }

    // Susun ringkasan Picklist Ambil Rak berdasarkan nama produk & variasi asli TikTok
    const picklistMap = new Map<string, ThermalPicklistRow>();
    for (const pkg of mergedPackages) {
      const seenSkuInPkg = new Set<string>();
      for (const it of pkg.items) {
        const k = `${it.rack_location}|${it.product_name}|${it.variant_label || `${it.color}|${it.size}`}|${it.sku}`;
        const prev = picklistMap.get(k);
        if (prev) {
          prev.total_qty += it.qty;
          if (!seenSkuInPkg.has(k)) {
            prev.package_count += 1;
            seenSkuInPkg.add(k);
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
          seenSkuInPkg.add(k);
        }
      }
    }
    const picklistSummary: ThermalPicklistRow[] = Array.from(picklistMap.values());
    const totalPcsBatch = picklistSummary.reduce((s, r) => s + r.total_qty, 0);

    // Buat file PDF Picklist A4 TERPISAH (tidak lagi ditempel di dalam PDF Resi thermal A6!)
    let picklistPdfBase64: string | null = null;
    let picklistBytes: Uint8Array | null = null;
    if (mergedCount > 0 && includePicklistCover && picklistSummary.length > 0) {
      try {
        const plBuilt = await buildStandalonePicklistPdfBytes({
          picklistSummary,
          mergedCount,
          channelLabel: 'TIKTOK SHOP',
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

    const skippedCount = results.filter((r) => !r.label_ok).length;
    let pdfBase64: string | null = null;
    let resiBytes: Uint8Array | null = null;
    let markedPrintedCount = 0;
    const printedOrderNoSet = new Set<string>();

    // Sinkronkan order TikTok yang terdeteksi batal / sudah terkirim live ke DB (paritas penuh dengan Shopee!)
    if (liveOrdersToSyncDb.length > 0) {
      try {
        await upsertTikTokOrdersIntoOpsHub(supabase, store, liveOrdersToSyncDb, {
          skipAutoMarkSellerCenterPrint: true,
        });
        invalidateServerCache('seller-center:');
        invalidateServerCache('dashboard:');
      } catch {
        // Jangan gagalkan respons cetak bila sync cleanup sementara gagal
      }
    }

    if (mergedCount > 0) {
      resiBytes = await mergedPdf.save();
      pdfBase64 = Buffer.from(resiBytes).toString('base64');

      if (body.mark_printed !== false) {
        const printedOrderNos: string[] = [];
        const packageIdByOrderNo: Record<string, string> = {};
        for (const r of results) {
          if (!r.label_ok) continue;
          for (const ono of r.order_nos) {
            printedOrderNos.push(ono);
            printedOrderNoSet.add(ono);
            if (r.package_id && r.package_id !== '-') {
              packageIdByOrderNo[ono] = r.package_id;
            }
          }
        }
        if (printedOrderNos.length > 0) {
          const markRes = await markOrdersPrinted(supabase, {
            orderNos: printedOrderNos,
            printedBy: actorName,
            docType: 'label',
            reprintReason: allowReprint ? reprintReason : undefined,
            packageIdByOrderNo,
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
    }

    // Jika arrange_and_print berhasil mengatur pengiriman tapi gagal unduh PDF sebagian,
    // catat ke arranged_unprinted agar Auto-Sync SC TIDAK keliru menandainya "Sudah Diprint"!
    if (action === 'arrange_and_print') {
      const arrangedButNotPrinted: string[] = [];
      for (const r of results) {
        if (r.arranged && !r.label_ok) {
          for (const ono of r.order_nos) {
            if (!printedOrderNoSet.has(ono)) arrangedButNotPrinted.push(ono);
          }
        }
      }
      if (arrangedButNotPrinted.length > 0) {
        await markOrdersArrangedUnprinted(supabase, arrangedButNotPrinted);
      }
    }

    const historySummary = allowReprint
      ? `CETAK ULANG TERKONTROL (${docSize}): ${mergedCount} paket dicetak ulang — Alasan: "${reprintReason}"`
      : `${action === 'arrange_and_print' ? 'Atur Pengiriman & Cetak Resi Massal' : 'Cetak Label Resi Resmi TikTok'} (${docSize}): ${arrangedCount > 0 ? `${arrangedCount} diatur pengiriman, ` : ''}${mergedCount} paket dicetak (${totalPages} hal.), ${blockedDuplicates.length} diblokir anti-double-print.`;

    const historyEntryId: string | null =
      mergedCount > 0 || arrangedCount > 0
        ? `ph_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`
        : null;
    const processedOrderNos = results
      .filter((r) => r.label_ok || r.arranged)
      .flatMap((r) => r.order_nos);
    const resiBytesSnapshot = resiBytes;
    const picklistBytesSnapshot = picklistBytes;

    // Jalankan upload arsip PDF, activity log, dan Riwayat Print di background via Next.js `after()`
    // agar PDF langsung terkirim ke browser tanpa risiko 504 timeout setelah `markOrdersPrinted`!
    after(async () => {
      try {
        await logActivity(user, {
          module: 'fulfillment',
          action: allowReprint
            ? 'tiktok_reprint_label_override'
            : action === 'arrange_and_print'
              ? 'tiktok_arrange_and_print_labels'
              : 'tiktok_print_official_labels',
          summary: historySummary,
          metadata: {
            action,
            mergedCount,
            totalPages,
            skippedCount,
            arrangedCount,
            blockedDuplicatesCount: blockedDuplicates.length,
            allowReprint,
            reprintReason: allowReprint ? reprintReason : undefined,
            sortBySku,
            picklistCoverPages,
            markedPrintedCount,
            autoSelectedTotalPool,
            remainingUnprintedCount,
          },
        });
        if (historyEntryId) {
          const [upResi, upPick] = await Promise.all([
            resiBytesSnapshot
              ? uploadPrintBatchPdf(supabase, {
                  entryId: historyEntryId,
                  channel: 'tiktok',
                  kind: 'resi',
                  bytes: resiBytesSnapshot,
                })
              : Promise.resolve(null),
            picklistBytesSnapshot
              ? uploadPrintBatchPdf(supabase, {
                  entryId: historyEntryId,
                  channel: 'tiktok',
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
              ? 'Cetak Ulang TikTok'
              : action === 'arrange_and_print'
                ? 'Atur & Print TikTok'
                : 'Print Resi TikTok',
            channel: 'tiktok',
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
            order_nos: processedOrderNos,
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

    const failedOrders: Array<{
      order_no: string;
      channel: 'tiktok';
      stage: 'arrange' | 'print';
      reason: string;
      tracking_no?: string | null;
    }> = [];
    const seenResultOrders = new Set<string>();
    for (const r of results) {
      for (const ono of r.order_nos) {
        seenResultOrders.add(ono);
        if (!r.label_ok) {
          const isArrangeErr =
            action === 'arrange_and_print' &&
            !r.arranged &&
            (r.live_status === 'AWAITING_SHIPMENT' ||
              String(r.error || '').toLowerCase().includes('atur pengiriman') ||
              String(r.error || '').toLowerCase().includes('ship package'));
          failedOrders.push({
            order_no: ono,
            channel: 'tiktok',
            stage: isArrangeErr ? 'arrange' : 'print',
            reason: r.error || 'Gagal mengunduh / menggabungkan label resi TikTok.',
            tracking_no: r.tracking_no,
          });
        }
      }
    }
    const blockedSet = new Set(blockedDuplicates.map((b) => b.order_no));
    for (const ono of orderNos) {
      if (!seenResultOrders.has(ono) && !blockedSet.has(ono)) {
        failedOrders.push({
          order_no: ono,
          channel: 'tiktok',
          stage: action === 'arrange_and_print' ? 'arrange' : 'print',
          reason: 'Pesanan tidak ditemukan di TikTok Shop API atau belum siap cetak.',
        });
      }
    }

    const labelTypeText =
      docType === 'SHIPPING_LABEL_AND_PACKING_SLIP' ? 'Resi + Packing Slip' : 'Label Resi Resmi';
    const arrangePrefix =
      arrangedCount > 0 ? `${arrangedCount} paket berhasil diatur pengiriman & ` : '';
    const failSuffix =
      failedOrders.length > 0 ? ` · ${failedOrders.length} GAGAL` : '';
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
      channel: 'tiktok',
      history_entry_id: historyEntryId,
      action,
      allow_reprint: allowReprint,
      document_type: docType,
      document_size: docSize,
      sort_by_sku: sortBySku,
      picklist_cover_pages: picklistCoverPages,
      picklist_pages: picklistCoverPages,
      picklist_summary: picklistSummary,
      total_pcs: totalPcsBatch,
      requested_count: orderNos.length,
      arranged_count: arrangedCount,
      merged_count: mergedCount,
      marked_printed_count: markedPrintedCount,
      total_pages: totalPages,
      skipped_count: skippedCount,
      failed_count: failedOrders.length,
      failed_orders: failedOrders,
      blocked_duplicates: blockedDuplicates,
      remaining_unprinted_count: remainingUnprintedCount,
      scope_missing: scopeMissingForShip,
      pdf_base64: pdfBase64,
      picklist_pdf_base64: picklistPdfBase64,
      has_stored_resi_pdf: Boolean(resiBytesSnapshot),
      has_stored_picklist_pdf: Boolean(picklistBytesSnapshot),
      doc_urls: pdfDocUrls,
      results,
      message:
        mergedCount > 0
          ? `${allowReprint ? '[CETAK ULANG TERKONTROL] ' : ''}${arrangePrefix}berhasil membuat 2 PDF TikTok terpisah: PDF Resi (${mergedCount} paket · ${totalPages} hal. ${docSize}${sortBySku ? ' · Urut SKU/Warna' : ''})${picklistCoverPages > 0 ? ` + PDF Picklist A4 (${picklistCoverPages} hal. · ${totalPcsBatch} pcs)` : ''}${failSuffix}${dupSuffix}${remSuffix}.`
          : failedOrders[0]?.reason ||
            results[0]?.error ||
            blockedDuplicates[0]?.reason ||
            'Belum ada label resmi yang siap dicetak pada pesanan terpilih.',
    });
  } finally {
    await releasePrintLocks(supabase, lockRes.token, lockedOrderNos);
  }
}
