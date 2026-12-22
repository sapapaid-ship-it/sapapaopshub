import { NextRequest, NextResponse } from 'next/server';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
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
import { markOrdersPrinted } from '@/lib/order-print-status';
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
        // Sisa kata taruh di baris terakhir (dipotong rapi bila terlalu panjang)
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

export const maxDuration = 60;

interface PackageActionResult {
  order_nos: string[];
  package_id: string;
  live_status: string;
  tracking_no: string | null;
  arranged: boolean;
  label_ok: boolean;
  error?: string;
}

export async function POST(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('resi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  let body: {
    action?: 'print_labels' | 'arrange_shipment' | 'arrange_and_print';
    order_nos?: string[];
    document_type?: 'SHIPPING_LABEL' | 'SHIPPING_LABEL_AND_PACKING_SLIP';
    document_size?: 'A6' | 'A5';
    handover_method?: 'PICKUP' | 'DROP_OFF';
    sort_by_sku?: boolean;
    include_picklist_cover?: boolean;
    include_unboxing_notice?: boolean;
    unboxing_title?: string;
    unboxing_text?: string;
    mark_printed?: boolean;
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
  const orderNos = Array.from(
    new Set(
      (body.order_nos ?? [])
        .map((x) => String(x || '').trim())
        .filter((x) => /^\d{8,}$/.test(x))
    )
  ).slice(0, 60);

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
  for (let i = 0; i < orderNos.length; i += 50) {
    const det = await fetchTikTokOrderDetail({
      store,
      orderIds: orderNos.slice(i, i + 50),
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

  // Deduplikasi berdasarkan package_id (mendukung TikTok Combine Package / Gabung Paket agar label tidak tercetak ganda!)
  interface PackageItemMeta {
    sku: string;
    product_name: string;
    color: string;
    size: string;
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
    }
  >();
  const missingPkgOrders: string[] = [];

  // Tarik item SKU, warna, size & lokasi rak dari DB agar resi bisa diurutkan otomatis per barang/warna/rak!
  const dbOrderItemMap = new Map<string, PackageItemMeta[]>();
  if (orderNos.length > 0) {
    const { data: dbOrders } = await supabase
      .from('orders')
      .select('id, order_no')
      .in('order_no', orderNos);
    const ordIdToNo = new Map<string, string>();
    const dbOrderIds: string[] = [];
    for (const o of (dbOrders ?? []) as Array<{ id: string; order_no: string }>) {
      ordIdToNo.set(String(o.id), String(o.order_no));
      dbOrderIds.push(String(o.id));
    }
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
  }

  for (const ord of liveOrders) {
    const oid = String(ord.id || ord.order_id || '').trim();
    const st = String(ord.status || '').toUpperCase();
    const trk = String(ord.tracking_number || '').trim() || null;
    const pkgs = Array.isArray(ord.packages)
      ? (ord.packages as Array<{ id?: string }>)
      : [];
    const pkgId = String(pkgs[0]?.id || '').trim();
    if (!pkgId) {
      if (oid) missingPkgOrders.push(oid);
      continue;
    }

    // Ambil rincian item (prioritas DB agar punya lokasi rak & warna rapi, fallback ke line_items live TikTok)
    let orderItems: PackageItemMeta[] = oid ? [...(dbOrderItemMap.get(oid) ?? [])] : [];
    if (orderItems.length === 0 && Array.isArray(ord.line_items)) {
      const groupedLive = new Map<string, PackageItemMeta>();
      for (const li of ord.line_items as Array<Record<string, unknown>>) {
        const sku = String(li.seller_sku || li.sku_name || 'UNKNOWN').trim().toUpperCase();
        const skuName = String(li.sku_name || '').trim();
        const prodName = String(li.product_name || sku).trim();
        const key = `${sku}|${skuName}`;
        const prev = groupedLive.get(key);
        if (prev) {
          prev.qty += 1;
        } else {
          groupedLive.set(key, {
            sku,
            product_name: prodName,
            color: skuName,
            size: '',
            rack_location: '',
            qty: 1,
          });
        }
      }
      orderItems = Array.from(groupedLive.values());
    }

    const existing = pkgMap.get(pkgId);
    if (existing) {
      if (oid && !existing.orderNos.includes(oid)) existing.orderNos.push(oid);
      existing.items.push(...orderItems);
    } else {
      pkgMap.set(pkgId, {
        packageId: pkgId,
        orderNos: oid ? [oid] : [],
        liveStatus: st,
        trackingNo: trk,
        items: orderItems,
        sortKey: '',
        isMultiSku: false,
      });
    }
  }

  // Hitung sortKey per paket: Single-SKU terurut (Rak -> Produk -> Warna -> Size -> SKU -> Qty), lalu Multi-SKU di akhir!
  const packages = Array.from(pkgMap.values()).map((pkg) => {
    const mergedItemsMap = new Map<string, PackageItemMeta>();
    for (const it of pkg.items) {
      const k = `${it.sku}|${it.color}|${it.size}`;
      const prev = mergedItemsMap.get(k);
      if (prev) prev.qty += it.qty;
      else mergedItemsMap.set(k, { ...it });
    }
    const items = Array.from(mergedItemsMap.values()).sort((a, b) =>
      `${a.rack_location}|${a.product_name}|${a.color}|${a.size}|${a.sku}`.localeCompare(
        `${b.rack_location}|${b.product_name}|${b.color}|${b.size}|${b.sku}`,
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

  // 2. Jika diminta Atur Pengiriman (`arrange_shipment` / `arrange_and_print`), proses semua paket `AWAITING_SHIPMENT`
  const wantArrange = action === 'arrange_shipment' || action === 'arrange_and_print';
  if (wantArrange) {
    const toArrange = packages.filter((p) => p.liveStatus === 'AWAITING_SHIPMENT');
    for (let i = 0; i < toArrange.length; i += 5) {
      const batch = toArrange.slice(i, i + 5);
      await Promise.all(
        batch.map(async (pkg) => {
          let chosenSlot: { start_time: number; end_time: number } | null = null;
          if (handoverMethod === 'PICKUP') {
            const slotRes = await fetchTikTokPackageHandoverSlots({
              store,
              packageId: pkg.packageId,
            });
            if (slotRes.ok && slotRes.pickup_slots.length > 0) {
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
          const shipRes = await shipTikTokPackage({
            store,
            packageId: pkg.packageId,
            handoverMethod,
            pickupSlot: chosenSlot,
          });
          if (shipRes.ok) {
            pkg.liveStatus = 'AWAITING_COLLECTION';
            arrangedCount += 1;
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
        await upsertTikTokOrdersIntoOpsHub(supabase, store, refreshed);
        for (const rOrd of refreshed) {
          const rid = String(rOrd.id || '').trim();
          const rTrk = String(rOrd.tracking_number || '').trim() || null;
          for (const p of packages) {
            if (p.orderNos.includes(rid) && rTrk) p.trackingNo = rTrk;
          }
        }
      }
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
      metadata: { arrangedCount, total: packages.length, scopeMissingForShip },
    });

    return NextResponse.json({
      ok: arrangedCount > 0 || !scopeMissingForShip,
      action,
      arranged_count: arrangedCount,
      already_ready_count: packages.filter(
        (p) => p.liveStatus === 'AWAITING_COLLECTION' && !arrangedOrderIds.includes(p.orderNos[0] || '')
      ).length,
      scope_missing: scopeMissingForShip,
      results,
      message: scopeMissingForShip
        ? 'Izin API "Ship Package / Fulfillment Management" belum dicentang di TikTok Partner Center. Aktifkan scope tersebut + OAuth ulang untuk Request Pickup langsung dari sini (sementara Cetak Resi Resmi untuk pesanan yang sudah Siap Pickup tetap langsung jalan!).'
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

  for (let i = 0; i < packages.length; i += 6) {
    const batch = packages.slice(i, i + 6);
    const fetched = await Promise.all(
      batch.map(async (pkg) => {
        if (pkg.liveStatus === 'AWAITING_SHIPMENT') {
          return {
            pkg,
            ok: false,
            error: scopeMissingForShip
              ? 'Belum diatur pengiriman (scope API Ship Package belum aktif di Partner Center).'
              : 'Pesanan masih Menunggu Atur Pengiriman (klik Atur Pengiriman terlebih dahulu).',
            buf: null as Uint8Array | null,
            docUrl: null as string | null,
          };
        }
        const docRes = await fetchTikTokShippingDocument({
          store,
          packageId: pkg.packageId,
          documentType: docType,
          documentSize: docSize,
        });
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
          const skuSummaryLine = safePdfAscii(
            item.pkg.items
              .map((it) => `${it.qty}x ${it.sku}${it.color ? ` (${it.color}${it.size ? `/${it.size}` : ''})` : ''}`)
              .join(', ')
          );
          for (let pgIdx = 0; pgIdx < pages.length; pgIdx += 1) {
            const pg = pages[pgIdx];
            mergedPdf.addPage(pg);
            totalPages += 1;

            // Tempelkan kotak Custom Resi "WAJIB VIDEO UNBOXING" pada ruang kosong bawah halaman label pertama
            if (includeUnboxingNotice && pgIdx === 0) {
              try {
                const pw = pg.getWidth();
                const ph = pg.getHeight();
                const scaleX = pw / 298;
                const scaleY = ph / 420;
                const marginX = Math.round(16 * scaleX);
                const boxW = pw - marginX * 2;

                if (docType === 'SHIPPING_LABEL_AND_PACKING_SLIP') {
                  // Format Resi + Packing Slip: ruang kosong tersedia rapi di margin paling bawah (y = 5..33 pt)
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
                  // Format SHIPPING_LABEL (J&T / GTL / dll): ruang kosong luas di bagian bawah (y = 12..126 pt)
                  // 1) Baris ringkas isi paket/SKU tepat di atas kotak unboxing (membantu packer terutama pada label GTL!)
                  if (skuSummaryLine) {
                    const totalPcsPkg = item.pkg.items.reduce((s, it) => s + it.qty, 0);
                    const isiFontSize = Math.max(6.4, 6.8 * scaleY);
                    const isiPrefix = `ISI (${totalPcsPkg} pcs): `;
                    let isiText = `${isiPrefix}${skuSummaryLine}`;
                    while (
                      isiText.length > 16 &&
                      stampFontBold.widthOfTextAtSize(isiText, isiFontSize) > boxW
                    ) {
                      isiText = `${isiText.slice(0, -4).trimEnd()}...`;
                    }
                    pg.drawText(isiText, {
                      x: marginX,
                      y: Math.round(115 * scaleY),
                      size: isiFontSize,
                      font: stampFontBold,
                      color: rgb(0, 0, 0),
                    });
                  }

                  // 2) Kotak tegas monokrom (thermal-printer friendly) "WAJIB VIDEO UNBOXING"
                  const boxY = Math.round(14 * scaleY);
                  const boxH = Math.round(94 * scaleY);
                  const headerH = Math.round(20 * scaleY);

                  pg.drawRectangle({
                    x: marginX,
                    y: boxY,
                    width: boxW,
                    height: boxH,
                    color: rgb(1, 1, 1),
                    borderColor: rgb(0, 0, 0),
                    borderWidth: 1.4,
                  });
                  pg.drawRectangle({
                    x: marginX,
                    y: boxY + boxH - headerH,
                    width: boxW,
                    height: headerH,
                    color: rgb(0, 0, 0),
                  });

                  const titleSize = Math.max(7.6, 8.2 * scaleY);
                  const cleanTitle = safePdfAscii(unboxingTitle);
                  const titleW = stampFontBold.widthOfTextAtSize(cleanTitle, titleSize);
                  const titleX = Math.max(marginX + 6, marginX + (boxW - titleW) / 2);
                  pg.drawText(cleanTitle, {
                    x: titleX,
                    y: boxY + boxH - headerH + Math.round(6.2 * scaleY),
                    size: titleSize,
                    font: stampFontBold,
                    color: rgb(1, 1, 1),
                  });

                  const bodySize = Math.max(7.0, 7.6 * scaleY);
                  const bodyLines = wrapPdfLines(
                    unboxingText,
                    stampFontReg,
                    bodySize,
                    boxW - 16,
                    5
                  );
                  let curY = boxY + boxH - headerH - Math.round(14 * scaleY);
                  for (const ln of bodyLines) {
                    pg.drawText(ln, {
                      x: marginX + 8,
                      y: curY,
                      size: bodySize,
                      font: stampFontReg,
                      color: rgb(0, 0, 0),
                    });
                    curY -= Math.round(11.2 * scaleY);
                  }

                  // Garis tipis + catatan kaki kecil
                  pg.drawLine({
                    start: { x: marginX + 8, y: boxY + Math.round(15 * scaleY) },
                    end: { x: marginX + boxW - 8, y: boxY + Math.round(15 * scaleY) },
                    thickness: 0.6,
                    color: rgb(0.25, 0.25, 0.25),
                  });
                  const footTxt = 'Tunjukkan label resi & segel paket sebelum membuka — SAPAPA.ID';
                  const footSize = Math.max(6.0, 6.4 * scaleY);
                  const footW = stampFontBold.widthOfTextAtSize(footTxt, footSize);
                  pg.drawText(footTxt, {
                    x: Math.max(marginX + 6, marginX + (boxW - footW) / 2),
                    y: boxY + Math.round(5.5 * scaleY),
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
            arranged: arrangedOrderIds.some((id) => item.pkg.orderNos.includes(id)),
            label_ok: true,
          });
        } catch {
          results.push({
            order_nos: item.pkg.orderNos,
            package_id: item.pkg.packageId,
            live_status: item.pkg.liveStatus,
            tracking_no: item.pkg.trackingNo,
            arranged: false,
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
            arranged: false,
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

  // Susun ringkasan Picklist Ambil Rak berdasarkan paket yang berhasil digabung (terurut sama persis dengan urutan resi!)
  const picklistMap = new Map<
    string,
    {
      sku: string;
      product_name: string;
      color: string;
      size: string;
      rack_location: string;
      total_qty: number;
      package_count: number;
    }
  >();
  for (const pkg of mergedPackages) {
    const seenSkuInPkg = new Set<string>();
    for (const it of pkg.items) {
      const k = `${it.rack_location}|${it.sku}|${it.color}|${it.size}`;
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
          rack_location: it.rack_location,
          total_qty: it.qty,
          package_count: 1,
        });
        seenSkuInPkg.add(k);
      }
    }
  }
  const picklistSummary = Array.from(picklistMap.values());

  // Tambahkan Halaman Sampul Picklist Ambil Rak (A6 100x150mm) di halaman depan PDF agar tim gudang langsung ambil barang per SKU/Warna!
  const safeAscii = (s: string) =>
    String(s || '')
      .replace(/[^\x20-\x7E]/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

  if (mergedCount > 0 && includePicklistCover && picklistSummary.length > 0) {
    try {
      const fontBold = await mergedPdf.embedFont(StandardFonts.HelveticaBold);
      const fontReg = await mergedPdf.embedFont(StandardFonts.Helvetica);
      const pageW = docSize === 'A5' ? 419.53 : 283.46;
      const pageH = docSize === 'A5' ? 595.28 : 425.2;
      const rowsPerPage = docSize === 'A5' ? 24 : 15;
      const totalPcs = picklistSummary.reduce((s, r) => s + r.total_qty, 0);
      const wibNow = new Date(Date.now() + 7 * 3600 * 1000)
        .toISOString()
        .replace('T', ' ')
        .slice(0, 16);

      const coverChunks: Array<typeof picklistSummary> = [];
      for (let i = 0; i < picklistSummary.length; i += rowsPerPage) {
        coverChunks.push(picklistSummary.slice(i, i + rowsPerPage));
      }

      for (let cIdx = 0; cIdx < coverChunks.length; cIdx++) {
        const pg = mergedPdf.insertPage(cIdx, [pageW, pageH]);
        picklistCoverPages += 1;
        totalPages += 1;

        // Header bar gelap
        pg.drawRectangle({
          x: 0,
          y: pageH - 42,
          width: pageW,
          height: 42,
          color: rgb(0.06, 0.09, 0.16),
        });
        pg.drawText('PICKLIST AMBIL RAK - SAPAPA', {
          x: 12,
          y: pageH - 19,
          size: 10.5,
          font: fontBold,
          color: rgb(1, 1, 1),
        });
        pg.drawText(
          safeAscii(
            `${wibNow} WIB | ${mergedCount} Pkt | ${totalPcs} Pcs${sortBySku ? ' | URUT SKU' : ''} (${cIdx + 1}/${coverChunks.length})`
          ),
          {
            x: 12,
            y: pageH - 33,
            size: 7.2,
            font: fontReg,
            color: rgb(0.82, 0.86, 0.94),
          }
        );

        // Column headers
        let y = pageH - 56;
        pg.drawText('BARANG / SKU / WARNA', {
          x: 12,
          y,
          size: 7.5,
          font: fontBold,
          color: rgb(0.25, 0.3, 0.4),
        });
        pg.drawText('RAK', {
          x: pageW - 92,
          y,
          size: 7.5,
          font: fontBold,
          color: rgb(0.25, 0.3, 0.4),
        });
        pg.drawText('QTY', {
          x: pageW - 46,
          y,
          size: 7.5,
          font: fontBold,
          color: rgb(0.25, 0.3, 0.4),
        });
        y -= 5;
        pg.drawLine({
          start: { x: 10, y },
          end: { x: pageW - 10, y },
          thickness: 0.8,
          color: rgb(0.75, 0.78, 0.84),
        });
        y -= 13;

        for (const row of coverChunks[cIdx]) {
          const titleLine = safeAscii(row.sku).slice(0, 28);
          const subParts = [row.product_name, row.color, row.size]
            .map((x) => safeAscii(x))
            .filter(Boolean)
            .join(' / ');
          const subLine = subParts.slice(0, 34);
          const rackTxt = safeAscii(row.rack_location || '-').slice(0, 9);

          pg.drawText(`[ ] ${titleLine}`, {
            x: 12,
            y,
            size: 8,
            font: fontBold,
            color: rgb(0.06, 0.09, 0.16),
          });
          pg.drawText(rackTxt, {
            x: pageW - 92,
            y,
            size: 7.5,
            font: fontReg,
            color: rgb(0.2, 0.25, 0.35),
          });
          pg.drawText(`${row.total_qty} pcs`, {
            x: pageW - 48,
            y,
            size: 8.5,
            font: fontBold,
            color: rgb(0.06, 0.09, 0.16),
          });

          y -= 9;
          pg.drawText(safeAscii(`${subLine} (${row.package_count} pkt)`).slice(0, 42), {
            x: 24,
            y,
            size: 6.5,
            font: fontReg,
            color: rgb(0.4, 0.45, 0.55),
          });
          y -= 4;
          pg.drawLine({
            start: { x: 10, y },
            end: { x: pageW - 10, y },
            thickness: 0.35,
            color: rgb(0.88, 0.9, 0.94),
          });
          y -= 10;
        }

        // Footer
        pg.drawText(
          safeAscii('Urutan label resi di halaman berikutnya 100% mengikuti urutan SKU di atas.'),
          {
            x: 12,
            y: 12,
            size: 6.5,
            font: fontReg,
            color: rgb(0.35, 0.4, 0.5),
          }
        );
      }
    } catch {
      // Tetap lanjutkan PDF label utama bila cover gagal dirender
    }
  }

  const skippedCount = results.filter((r) => !r.label_ok).length;
  let pdfBase64: string | null = null;
  let markedPrintedCount = 0;
  if (mergedCount > 0) {
    const mergedBytes = await mergedPdf.save();
    pdfBase64 = Buffer.from(mergedBytes).toString('base64');

    if (body.mark_printed !== false) {
      const printedOrderNos = results
        .filter((r) => r.label_ok)
        .flatMap((r) => r.order_nos);
      if (printedOrderNos.length > 0) {
        const markRes = await markOrdersPrinted(supabase, {
          orderNos: printedOrderNos,
          printedBy: user.full_name || user.username,
          docType: 'label',
        });
        markedPrintedCount = markRes.updated;
        invalidateServerCache('seller-center:');
      }
    }
  }

  await logActivity(user, {
    module: 'fulfillment',
    action: 'tiktok_print_official_labels',
    summary: `Cetak Label Resi Resmi TikTok (${docSize} ${docType}${sortBySku ? ' · Urut SKU/Warna' : ''}): ${mergedCount} paket digabung (${totalPages} halaman), ${skippedCount} dilewati.`,
    metadata: {
      mergedCount,
      totalPages,
      skippedCount,
      arrangedCount,
      sortBySku,
      picklistCoverPages,
      markedPrintedCount,
    },
  });

  const labelTypeText =
    docType === 'SHIPPING_LABEL_AND_PACKING_SLIP' ? 'Resi + Packing Slip' : 'Label Resi Resmi';
  return NextResponse.json({
    ok: mergedCount > 0,
    action,
    document_type: docType,
    document_size: docSize,
    sort_by_sku: sortBySku,
    picklist_cover_pages: picklistCoverPages,
    picklist_summary: picklistSummary,
    arranged_count: arrangedCount,
    merged_count: mergedCount,
    marked_printed_count: markedPrintedCount,
    total_pages: totalPages,
    skipped_count: skippedCount,
    scope_missing: scopeMissingForShip,
    pdf_base64: pdfBase64,
    doc_urls: pdfDocUrls,
    results,
    message:
      mergedCount > 0
        ? `Berhasil menggabungkan ${mergedCount} ${labelTypeText} TikTok (${docSize} Thermal${sortBySku ? ' · TERURUT per Barang/Warna/SKU' : ''}${picklistCoverPages > 0 ? ` + ${picklistCoverPages} hal. Picklist Ambil Rak` : ''}, total ${totalPages} hal.)${skippedCount > 0 ? ` · ${skippedCount} paket dilewati` : ''}.`
        : results[0]?.error ||
          'Belum ada label resmi yang siap dicetak pada pesanan terpilih (pastikan status sudah Siap Pickup / Awaiting Collection).',
  });
}
