import { NextRequest, NextResponse } from 'next/server';
import { PDFDocument } from 'pdf-lib';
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
  const pkgMap = new Map<
    string,
    {
      packageId: string;
      orderNos: string[];
      liveStatus: string;
      trackingNo: string | null;
    }
  >();
  const missingPkgOrders: string[] = [];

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
    const existing = pkgMap.get(pkgId);
    if (existing) {
      if (oid && !existing.orderNos.includes(oid)) existing.orderNos.push(oid);
    } else {
      pkgMap.set(pkgId, {
        packageId: pkgId,
        orderNos: oid ? [oid] : [],
        liveStatus: st,
        trackingNo: trk,
      });
    }
  }

  const packages = Array.from(pkgMap.values());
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
  let mergedCount = 0;
  let totalPages = 0;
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
          for (const pg of pages) {
            mergedPdf.addPage(pg);
            totalPages += 1;
          }
          mergedCount += 1;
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

  const skippedCount = results.filter((r) => !r.label_ok).length;
  let pdfBase64: string | null = null;
  if (mergedCount > 0) {
    const mergedBytes = await mergedPdf.save();
    pdfBase64 = Buffer.from(mergedBytes).toString('base64');
  }

  await logActivity(user, {
    module: 'fulfillment',
    action: 'tiktok_print_official_labels',
    summary: `Cetak Label Resi Resmi TikTok (${docSize} ${docType}): ${mergedCount} paket digabung (${totalPages} halaman), ${skippedCount} dilewati.`,
    metadata: { mergedCount, totalPages, skippedCount, arrangedCount },
  });

  const labelTypeText =
    docType === 'SHIPPING_LABEL_AND_PACKING_SLIP' ? 'Resi + Packing Slip' : 'Label Resi Resmi';
  return NextResponse.json({
    ok: mergedCount > 0,
    action,
    document_type: docType,
    document_size: docSize,
    arranged_count: arrangedCount,
    merged_count: mergedCount,
    total_pages: totalPages,
    skipped_count: skippedCount,
    scope_missing: scopeMissingForShip,
    pdf_base64: pdfBase64,
    doc_urls: pdfDocUrls,
    results,
    message:
      mergedCount > 0
        ? `Berhasil menggabungkan ${mergedCount} ${labelTypeText} TikTok (${docSize} Thermal, ${totalPages} hal.)${skippedCount > 0 ? ` · ${skippedCount} paket dilewati` : ''}.`
        : results[0]?.error ||
          'Belum ada label resmi yang siap dicetak pada pesanan terpilih (pastikan status sudah Siap Pickup / Awaiting Collection).',
  });
}
