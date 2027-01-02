import { NextRequest, NextResponse } from 'next/server';
import { PDFDocument } from 'pdf-lib';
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
export const maxDuration = 60;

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

function getResiPdfPaths(b: PrintHistoryBatchEntry): string[] {
  if (Array.isArray(b.resi_pdf_paths) && b.resi_pdf_paths.length > 0) {
    return Array.from(new Set(b.resi_pdf_paths.filter(Boolean)));
  }
  return b.resi_pdf_path ? [b.resi_pdf_path] : [];
}

function getPicklistPdfPaths(b: PrintHistoryBatchEntry): string[] {
  if (Array.isArray(b.picklist_pdf_paths) && b.picklist_pdf_paths.length > 0) {
    return Array.from(new Set(b.picklist_pdf_paths.filter(Boolean)));
  }
  return b.picklist_pdf_path ? [b.picklist_pdf_path] : [];
}

/**
 * Gabungkan riwayat chunk lama (sebelum adanya `batch_group_id`, mis. 35+35+35+35+35+25 = 200 paket)
 * menjadi 1 baris batch utuh agar daftar Riwayat Print langsung rapi sesuai jumlah batch yang diatur!
 */
function coalesceLegacyChunkBatches(
  entries: PrintHistoryBatchEntry[]
): PrintHistoryBatchEntry[] {
  const COALESCABLE_ACTIONS = new Set<PrintHistoryActionType>([
    'arrange_and_print',
    'print_labels',
    'arrange_shipment',
  ]);
  const MAX_GAP_MS = 120_000;
  // Entries datang dalam urutan DESC (terbaru dulu)
  const out: PrintHistoryBatchEntry[] = [];
  let i = 0;
  while (i < entries.length) {
    const head = entries[i];
    if (
      head.batch_group_id ||
      !COALESCABLE_ACTIONS.has(head.action) ||
      head.id.startsWith('act_')
    ) {
      out.push(head);
      i += 1;
      continue;
    }

    const headSize = Math.max(head.printed_count, head.arranged_count);
    const group: PrintHistoryBatchEntry[] = [head];
    // Hanya kunci 35 jika head=35; jika head=25 jangan langsung kunci 25 karena bisa jadi ekor dari batch 35x5+25=200!
    let detectedFullChunk: 35 | 25 | null = headSize === 35 ? 35 : null;
    let j = i + 1;
    while (j < entries.length && headSize <= 35) {
      const prevInGroup = group[group.length - 1];
      const cand = entries[j];
      if (
        cand.batch_group_id ||
        cand.id.startsWith('act_') ||
        cand.action !== head.action ||
        cand.actor_username !== head.actor_username ||
        inferBatchChannel(cand) !== inferBatchChannel(head) ||
        cand.label !== head.label
      ) {
        break;
      }
      const tPrev = Date.parse(prevInGroup.created_at);
      const tCand = Date.parse(cand.created_at);
      if (!Number.isFinite(tPrev) || !Number.isFinite(tCand)) break;
      const gap = tPrev - tCand;
      if (gap < 0 || gap > MAX_GAP_MS) break;

      const candSize = Math.max(cand.printed_count, cand.arranged_count);
      const prevSize = Math.max(prevInGroup.printed_count, prevInGroup.arranged_count);

      if (detectedFullChunk === 35) {
        // Dalam seri chunk 35-an lama, chunk sebelumnya harus penuh (35);
        // jika < 35 (mis. 25 di akhir batch 200 sebelumnya), itu batas akhir batch terdahulu -> STOP!
        if (candSize !== 35) break;
      } else if (detectedFullChunk === 25) {
        // Dalam seri chunk 25-an, chunk sebelumnya harus penuh (25) atau mendekati penuh (22-25 bila ada 1-3 gagal di gelombang tersebut)
        if (candSize < 22 || candSize > 25) break;
      } else {
        // Belum tahu seri 35 atau 25 (karena head adalah ekor batch, mis. 17 atau 1-2 retry Shopee)
        if (candSize === 35) {
          detectedFullChunk = 35;
        } else if (candSize === 25) {
          detectedFullChunk = 25;
        } else if (prevSize <= 5 && candSize >= 20 && candSize <= 25 && gap <= 65_000) {
          // Ekor retry otomatis 1-5 paket tepat setelah gelombang 20-25 (mis. Shopee 23 -> 1 -> 1)
          detectedFullChunk = 25;
        } else if (prevSize <= 3 && candSize <= 3 && gap <= 65_000) {
          // Dua gelombang retry 1-3 paket beruntun tepat di akhir batch (mis. 23 -> 1 -> 1)
        } else {
          break;
        }
      }

      group.push(cand);
      j += 1;
    }

    if (group.length === 1) {
      out.push(head);
    } else {
      // Urutkan kronologis (lama -> baru) untuk urutan halaman PDF yang konsisten
      const chrono = [...group].reverse();
      const ids = chrono.map((g) => g.id);
      const totalArranged = chrono.reduce((s, g) => s + g.arranged_count, 0);
      const totalPrinted = chrono.reduce((s, g) => s + g.printed_count, 0);
      const totalBlocked = chrono.reduce((s, g) => s + g.blocked_count, 0);
      const totalPages = chrono.reduce((s, g) => s + g.total_pages, 0);
      const totalPickPages = chrono.reduce((s, g) => s + (g.picklist_pages || 0), 0);
      const totalPcs = chrono.reduce((s, g) => s + (g.total_pcs || 0), 0);
      const resiPaths = Array.from(new Set(chrono.flatMap((g) => getResiPdfPaths(g))));
      const pickPaths = Array.from(new Set(chrono.flatMap((g) => getPicklistPdfPaths(g))));
      const orderNos = Array.from(new Set(chrono.flatMap((g) => g.order_nos || [])));
      const skuAgg = new Map<
        string,
        { sku: string; qty: number; packages: number; color?: string; size?: string; rack_location?: string; product_name?: string }
      >();
      for (const g of chrono) {
        for (const s of g.top_skus ?? []) {
          const k = `${s.sku}|${s.color || ''}|${s.size || ''}|${s.rack_location || ''}|${s.product_name || ''}`;
          const ex = skuAgg.get(k);
          if (ex) {
            ex.qty += s.qty;
            ex.packages += s.packages;
          } else {
            skuAgg.set(k, { ...s });
          }
        }
      }
      const ch = inferBatchChannel(head);
      const chTag = ch === 'shopee' ? 'Shopee' : ch === 'tiktok' ? 'TikTok' : ch.toUpperCase();
      const mainCount =
        head.action === 'arrange_shipment' ? totalArranged : totalPrinted || totalArranged;
      const mergedSummary =
        head.action === 'arrange_shipment'
          ? `Atur Pengiriman ${chTag} Batch ${totalArranged} paket (${chrono.length} gelombang, belum diprint).`
          : `${head.label} Batch ${mainCount} paket: ${totalArranged > 0 ? `${totalArranged} diatur pengiriman, ` : ''}${totalPrinted} paket dicetak (${totalPages} hal. · ${chrono.length} gelombang)${totalBlocked > 0 ? `, ${totalBlocked} diblokir` : ''}.`;

      out.push({
        ...head,
        id: `grp_${ids.join(',')}`,
        created_at: head.created_at,
        started_at: chrono[0].created_at,
        wave_count: chrono.length,
        arranged_count: totalArranged,
        printed_count: totalPrinted,
        blocked_count: totalBlocked,
        total_pages: totalPages,
        picklist_pages: totalPickPages,
        total_pcs: totalPcs,
        resi_pdf_path: resiPaths[0] || null,
        picklist_pdf_path: pickPaths[0] || null,
        resi_pdf_paths: resiPaths,
        picklist_pdf_paths: pickPaths,
        order_nos: orderNos,
        top_skus: Array.from(skuAgg.values())
          .sort((a, b) => b.qty - a.qty)
          .slice(0, 120),
        summary: mergedSummary,
      });
    }
    i = j;
  }
  return out;
}

async function mergePdfBuffersServer(buffers: Uint8Array[]): Promise<Uint8Array> {
  if (buffers.length === 1) return buffers[0];
  const combined = await PDFDocument.create();
  for (const buf of buffers) {
    const src = await PDFDocument.load(buf, { ignoreEncryption: true });
    const pages = await combined.copyPages(src, src.getPageIndices());
    for (const pg of pages) combined.addPage(pg);
  }
  return combined.save();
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

  // MODE DOWNLOAD / VIEW PDF LANGSUNG DARI RIWAYAT (Mendukung Batch Utuh Multi-Gelombang & Legacy Grouped!)
  if ((pdfKind === 'resi' || pdfKind === 'picklist') && entryId) {
    const storedBatches = await getPrintHistoryEntries(supabase);
    let target: PrintHistoryBatchEntry | undefined;

    if (entryId.startsWith('grp_')) {
      const subIds = entryId
        .slice(4)
        .split(',')
        .map((x) => x.trim())
        .filter(Boolean);
      const subMap = new Map(storedBatches.map((b) => [b.id, b]));
      const foundSubs = subIds
        .map((id) => subMap.get(id))
        .filter((b): b is PrintHistoryBatchEntry => Boolean(b));
      if (foundSubs.length > 0) {
        const last = foundSubs[foundSubs.length - 1];
        const resiPaths = Array.from(new Set(foundSubs.flatMap((g) => getResiPdfPaths(g))));
        const pickPaths = Array.from(new Set(foundSubs.flatMap((g) => getPicklistPdfPaths(g))));
        const skuAgg = new Map<
          string,
          { sku: string; qty: number; packages: number; color?: string; size?: string; rack_location?: string; product_name?: string }
        >();
        for (const g of foundSubs) {
          for (const s of g.top_skus ?? []) {
            const k = `${s.sku}|${s.color || ''}|${s.size || ''}|${s.rack_location || ''}|${s.product_name || ''}`;
            const ex = skuAgg.get(k);
            if (ex) {
              ex.qty += s.qty;
              ex.packages += s.packages;
            } else {
              skuAgg.set(k, { ...s });
            }
          }
        }
        target = {
          ...last,
          id: entryId,
          wave_count: foundSubs.length,
          arranged_count: foundSubs.reduce((s, g) => s + g.arranged_count, 0),
          printed_count: foundSubs.reduce((s, g) => s + g.printed_count, 0),
          blocked_count: foundSubs.reduce((s, g) => s + g.blocked_count, 0),
          total_pages: foundSubs.reduce((s, g) => s + g.total_pages, 0),
          resi_pdf_path: resiPaths[0] || null,
          picklist_pdf_path: pickPaths[0] || null,
          resi_pdf_paths: resiPaths,
          picklist_pdf_paths: pickPaths,
          order_nos: Array.from(new Set(foundSubs.flatMap((g) => g.order_nos || []))),
          top_skus: Array.from(skuAgg.values()).sort((a, b) => b.qty - a.qty),
        };
      }
    } else {
      target = storedBatches.find((b) => b.id === entryId);
    }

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
      const resiPaths = getResiPdfPaths(target);
      if (resiPaths.length === 0) {
        return NextResponse.json(
          {
            ok: false,
            needs_live_reprint: true,
            error: 'Arsip PDF Resi belum tersimpan untuk batch lama ini. Gunakan tombol Cetak Ulang untuk menarik ulang dari API marketplace.',
          },
          { status: 404 }
        );
      }
      const downloaded = (
        await Promise.all(resiPaths.map((p) => downloadPrintBatchPdf(supabase, p)))
      ).filter((buf): buf is Uint8Array => Boolean(buf && buf.byteLength > 0));
      if (downloaded.length === 0) {
        return NextResponse.json(
          { ok: false, error: 'File PDF Resi tidak ditemukan di penyimpanan.' },
          { status: 404 }
        );
      }
      const mergedBytes = await mergePdfBuffersServer(downloaded);
      const filename = `SAPAPA-Resi-${ch.toUpperCase()}-${target.printed_count || target.order_nos.length}Pkt-${dateStamp}.pdf`;
      return new NextResponse(Buffer.from(mergedBytes), {
        status: 200,
        headers: {
          'Content-Type': 'application/pdf',
          'Content-Disposition': `inline; filename="${filename}"`,
          'Cache-Control': 'private, max-age=300',
        },
      });
    }

    // pdfKind === 'picklist' -> jika single-wave & punya arsip storage pakai langsung;
    // jika multi-wave (>1 gelombang) generate 1 PDF Picklist A4 UTUH gabungan seluruh order batch!
    const pickPaths = getPicklistPdfPaths(target);
    const isSingleWave = (target.wave_count || 1) <= 1 && pickPaths.length === 1;
    if (isSingleWave && pickPaths[0]) {
      const storedBytes = await downloadPrintBatchPdf(supabase, pickPaths[0]);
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

  // Gabungkan riwayat batch terstruktur (`ORDER_PRINT_HISTORY_V1`, otomatis satukan sub-batch chunk lama)
  // dengan `activity_logs` lama (hindari duplikat terhadap rentang waktu batch!)
  const coalescedStored = coalesceLegacyChunkBatches(storedBatches);
  const mergedBatches: PrintHistoryBatchEntry[] = [...coalescedStored];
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
    const isDup = coalescedStored.some((b) => {
      if (b.action !== mapped.action) return false;
      if (b.channel && mapped.channel && b.channel !== mapped.channel) return false;
      const bEndMs = Date.parse(b.created_at);
      const bStartMs = Date.parse(b.started_at || b.created_at);
      if (!Number.isFinite(actMs) || !Number.isFinite(bEndMs)) return false;
      const low = Math.min(bStartMs || bEndMs, bEndMs) - 20_000;
      const high = Math.max(bStartMs || bEndMs, bEndMs) + 20_000;
      return actMs >= low && actMs <= high;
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
        const resiPaths = getResiPdfPaths(b);
        const pickPaths = getPicklistPdfPaths(b);
        return {
          ...b,
          channel: ch,
          has_resi_pdf: resiPaths.length > 0,
          has_picklist_pdf: Boolean(
            pickPaths.length > 0 ||
              (b.action !== 'mark_unprinted' &&
                b.action !== 'sync_baseline' &&
                (b.order_nos.length > 0 || (b.top_skus?.length ?? 0) > 0))
          ),
          resi_pdf_path: undefined,
          picklist_pdf_path: undefined,
          resi_pdf_paths: undefined,
          picklist_pdf_paths: undefined,
        };
      }),
      printed_orders: enrichedOrders,
    },
    { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } }
  );
}
