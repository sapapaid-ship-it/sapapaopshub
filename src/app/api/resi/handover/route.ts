import { NextRequest, NextResponse } from 'next/server';
import { PDFDocument, StandardFonts, rgb } from 'pdf-lib';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission, requireRole } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getTodayDateWIB } from '@/lib/format';
import { detectCourier } from '@/lib/courier-detector';

export const maxDuration = 60;

interface HandoverShipmentRow {
  id: string;
  tracking_no: string;
  order_no: string | null;
  channel: string;
  courier: string | null;
  store_name: string | null;
  item_summary: string | null;
  shipped_at: string | null;
  scanned_by: string | null;
  delivery_status: string;
  created_at: string;
}

interface StoredHandoverMetadata {
  handover_no: string;
  handover_date: string;
  signed_at: string;
  courier: string;
  courier_name: string;
  courier_phone: string | null;
  vehicle_plate: string | null;
  total_bags: number;
  total_packages: number;
  staff_name: string;
  notes: string | null;
  channels: Record<string, number>;
  tracking_nos: string[];
  items?: Array<{
    tracking_no: string;
    order_no: string | null;
    channel: string;
    item_summary: string | null;
  }>;
  signature_data_url: string;
  photo_data_url: string | null;
}

function courierShortCode(courier: string): string {
  const up = courier.toUpperCase();
  if (up.includes('J&T') || up.includes('JNT')) return 'JNT';
  if (up.includes('SPX') || up.includes('SHOPEE')) return 'SPX';
  if (up.includes('GTL') || up.includes('GOTO')) return 'GTL';
  if (up.includes('SICEPAT')) return 'SCP';
  if (up.includes('JNE')) return 'JNE';
  if (up.includes('POS')) return 'POS';
  if (up.includes('NINJA')) return 'NJV';
  if (up.includes('LAZADA') || up.includes('LEX')) return 'LEX';
  return up.replace(/[^A-Z0-9]/g, '').slice(0, 4) || 'KRR';
}

function safeAscii(s: string | null | undefined): string {
  return String(s || '')
    .replace(/[^\x20-\x7E]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function formatWibDateTime(iso: string): string {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return iso;
  const wib = new Date(ms + 7 * 3600 * 1000).toISOString();
  return `${wib.slice(0, 10)} ${wib.slice(11, 16)} WIB`;
}

function decodeBase64DataUrl(dataUrl: string | null | undefined): {
  mime: 'png' | 'jpg' | null;
  bytes: Uint8Array | null;
} {
  if (!dataUrl || typeof dataUrl !== 'string') return { mime: null, bytes: null };
  const match = dataUrl.match(/^data:image\/(png|jpeg|jpg);base64,([A-Za-z0-9+/=]+)$/);
  if (!match) return { mime: null, bytes: null };
  const mime = match[1] === 'png' ? 'png' : 'jpg';
  const buf = Buffer.from(match[2], 'base64');
  return { mime, bytes: new Uint8Array(buf) };
}

async function buildHandoverPdfBase64(meta: StoredHandoverMetadata): Promise<{
  pdfBase64: string;
  totalPages: number;
}> {
  const pdf = await PDFDocument.create();
  const fontBold = await pdf.embedFont(StandardFonts.HelveticaBold);
  const fontReg = await pdf.embedFont(StandardFonts.Helvetica);

  const pageW = 595.28; // A4 width pt
  const pageH = 841.89; // A4 height pt
  const marginX = 36;

  const p1 = pdf.addPage([pageW, pageH]);

  // 1. Header Obsidian Banner
  p1.drawRectangle({
    x: 0,
    y: pageH - 76,
    width: pageW,
    height: 76,
    color: rgb(0.09, 0.09, 0.085),
  });
  p1.drawText('SAPAPA.ID — BERITA ACARA SERAH TERIMA PAKET', {
    x: marginX,
    y: pageH - 32,
    size: 14,
    font: fontBold,
    color: rgb(0.98, 0.97, 0.96),
  });
  p1.drawText(
    safeAscii(
      'Kp. Sindang Mulya 003/019, Desa Karamat Mulya, Kec. Soreang, Kab. Bandung 40914 | SAPAOPSHUB'
    ),
    {
      x: marginX,
      y: pageH - 49,
      size: 8.2,
      font: fontReg,
      color: rgb(0.78, 0.76, 0.72),
    }
  );
  p1.drawText(safeAscii(`NO. DOKUMEN: ${meta.handover_no}`), {
    x: marginX,
    y: pageH - 64,
    size: 9,
    font: fontBold,
    color: rgb(0.95, 0.92, 0.85),
  });
  p1.drawText(safeAscii(`WAKTU SERAH: ${formatWibDateTime(meta.signed_at)}`), {
    x: pageW - marginX - 185,
    y: pageH - 64,
    size: 8.5,
    font: fontReg,
    color: rgb(0.85, 0.83, 0.78),
  });

  // 2. Info Grid Box (2 kolom)
  let y = pageH - 96;
  p1.drawRectangle({
    x: marginX,
    y: y - 92,
    width: pageW - marginX * 2,
    height: 92,
    color: rgb(0.975, 0.97, 0.955),
    borderColor: rgb(0.86, 0.84, 0.8),
    borderWidth: 0.8,
  });

  const leftRows: Array<[string, string]> = [
    ['Tanggal Pengiriman', meta.handover_date],
    ['Jasa Kirim / Ekspedisi', meta.courier],
    ['Total Paket Diserahkan', `${meta.total_packages} Paket`],
    ['Jumlah Karung / Koli', `${meta.total_bags} Karung / Koli`],
    ['Diserahkan Oleh (Gudang)', meta.staff_name],
  ];
  const rightRows: Array<[string, string]> = [
    ['Nama Kurir Penerima', meta.courier_name],
    ['No. HP Kurir', meta.courier_phone || '-'],
    ['No. Plat Kendaraan', meta.vehicle_plate || '-'],
    [
      'Rincian Channel',
      Object.entries(meta.channels || {})
        .map(([k, v]) => `${k.toUpperCase()}: ${v}`)
        .join(', ') || '-',
    ],
    ['Catatan', meta.notes || '-'],
  ];

  let ry = y - 17;
  for (const [label, val] of leftRows) {
    p1.drawText(safeAscii(`${label}:`), {
      x: marginX + 10,
      y: ry,
      size: 8.2,
      font: fontReg,
      color: rgb(0.4, 0.38, 0.35),
    });
    p1.drawText(safeAscii(val).slice(0, 34), {
      x: marginX + 118,
      y: ry,
      size: 8.5,
      font: fontBold,
      color: rgb(0.09, 0.09, 0.085),
    });
    ry -= 16;
  }

  ry = y - 17;
  const col2X = marginX + (pageW - marginX * 2) / 2 + 6;
  for (const [label, val] of rightRows) {
    p1.drawText(safeAscii(`${label}:`), {
      x: col2X,
      y: ry,
      size: 8.2,
      font: fontReg,
      color: rgb(0.4, 0.38, 0.35),
    });
    p1.drawText(safeAscii(val).slice(0, 32), {
      x: col2X + 102,
      y: ry,
      size: 8.5,
      font: fontBold,
      color: rgb(0.09, 0.09, 0.085),
    });
    ry -= 16;
  }

  // 3. Legal Statement
  y -= 108;
  p1.drawText(
    safeAscii(
      'PERNYATAAN SERAH TERIMA: Dengan menandatangani Berita Acara ini, pihak Jasa Kirim menyatakan telah menerima secara fisik'
    ),
    { x: marginX, y, size: 7.8, font: fontReg, color: rgb(0.25, 0.24, 0.22) }
  );
  y -= 11;
  p1.drawText(
    safeAscii(
      'seluruh paket sesuai jumlah dan daftar nomor resi terlampir dalam kondisi tersegel, utuh, dan siap diproses pengiriman.'
    ),
    { x: marginX, y, size: 7.8, font: fontReg, color: rgb(0.25, 0.24, 0.22) }
  );

  // 4. Signature & Photo Proof Section
  y -= 14;
  const boxH = 112;
  const sigBoxW = meta.photo_data_url ? 172 : 250;
  const staffBoxW = meta.photo_data_url ? 150 : 250;
  const gap = 12;

  // Box A: Staf Gudang
  p1.drawRectangle({
    x: marginX,
    y: y - boxH,
    width: staffBoxW,
    height: boxH,
    borderColor: rgb(0.84, 0.82, 0.78),
    borderWidth: 0.8,
  });
  p1.drawText('PIHAK PENGIRIM (GUDANG)', {
    x: marginX + 8,
    y: y - 14,
    size: 7.5,
    font: fontBold,
    color: rgb(0.35, 0.33, 0.3),
  });
  p1.drawText('SAPAPA.ID', {
    x: marginX + 8,
    y: y - 56,
    size: 13,
    font: fontBold,
    color: rgb(0.75, 0.73, 0.69),
  });
  p1.drawLine({
    start: { x: marginX + 10, y: y - boxH + 26 },
    end: { x: marginX + staffBoxW - 10, y: y - boxH + 26 },
    thickness: 0.6,
    color: rgb(0.65, 0.63, 0.6),
  });
  p1.drawText(safeAscii(meta.staff_name).slice(0, 24), {
    x: marginX + 10,
    y: y - boxH + 14,
    size: 8.2,
    font: fontBold,
    color: rgb(0.1, 0.1, 0.1),
  });
  p1.drawText('Staf Gudang / Admin', {
    x: marginX + 10,
    y: y - boxH + 5,
    size: 7,
    font: fontReg,
    color: rgb(0.45, 0.43, 0.4),
  });

  // Box B: Tanda Tangan Digital Kurir
  const sigX = marginX + staffBoxW + gap;
  p1.drawRectangle({
    x: sigX,
    y: y - boxH,
    width: sigBoxW,
    height: boxH,
    borderColor: rgb(0.84, 0.82, 0.78),
    borderWidth: 0.8,
  });
  p1.drawText('TANDA TANGAN KURIR PENERIMA', {
    x: sigX + 8,
    y: y - 14,
    size: 7.5,
    font: fontBold,
    color: rgb(0.35, 0.33, 0.3),
  });

  const sigDecoded = decodeBase64DataUrl(meta.signature_data_url);
  if (sigDecoded.bytes && sigDecoded.mime) {
    try {
      const sigImg =
        sigDecoded.mime === 'png'
          ? await pdf.embedPng(sigDecoded.bytes)
          : await pdf.embedJpg(sigDecoded.bytes);
      const maxW = sigBoxW - 18;
      const maxH = boxH - 46;
      const scale = Math.min(maxW / sigImg.width, maxH / sigImg.height, 1);
      const dw = sigImg.width * scale;
      const dh = sigImg.height * scale;
      p1.drawImage(sigImg, {
        x: sigX + (sigBoxW - dw) / 2,
        y: y - boxH + 28 + (maxH - dh) / 2,
        width: dw,
        height: dh,
      });
    } catch {
      // Abaikan jika image corrupt
    }
  }
  p1.drawLine({
    start: { x: sigX + 10, y: y - boxH + 26 },
    end: { x: sigX + sigBoxW - 10, y: y - boxH + 26 },
    thickness: 0.6,
    color: rgb(0.65, 0.63, 0.6),
  });
  p1.drawText(safeAscii(meta.courier_name).slice(0, 26), {
    x: sigX + 10,
    y: y - boxH + 14,
    size: 8.2,
    font: fontBold,
    color: rgb(0.1, 0.1, 0.1),
  });
  p1.drawText(
    safeAscii(`${meta.courier}${meta.vehicle_plate ? ` (${meta.vehicle_plate})` : ''}`).slice(0, 32),
    {
      x: sigX + 10,
      y: y - boxH + 5,
      size: 7,
      font: fontReg,
      color: rgb(0.45, 0.43, 0.4),
    }
  );

  // Box C: Foto Bukti Karung / Pickup (jika ada)
  if (meta.photo_data_url) {
    const photoX = sigX + sigBoxW + gap;
    const photoW = pageW - marginX - photoX;
    p1.drawRectangle({
      x: photoX,
      y: y - boxH,
      width: photoW,
      height: boxH,
      borderColor: rgb(0.84, 0.82, 0.78),
      borderWidth: 0.8,
    });
    p1.drawText('FOTO BUKTI PICKUP / KARUNG', {
      x: photoX + 8,
      y: y - 14,
      size: 7.5,
      font: fontBold,
      color: rgb(0.35, 0.33, 0.3),
    });
    const photoDecoded = decodeBase64DataUrl(meta.photo_data_url);
    if (photoDecoded.bytes && photoDecoded.mime) {
      try {
        const photoImg =
          photoDecoded.mime === 'png'
            ? await pdf.embedPng(photoDecoded.bytes)
            : await pdf.embedJpg(photoDecoded.bytes);
        const maxW = photoW - 14;
        const maxH = boxH - 26;
        const scale = Math.min(maxW / photoImg.width, maxH / photoImg.height);
        const dw = photoImg.width * scale;
        const dh = photoImg.height * scale;
        p1.drawImage(photoImg, {
          x: photoX + (photoW - dw) / 2,
          y: y - boxH + 6 + (maxH - dh) / 2,
          width: dw,
          height: dh,
        });
      } catch {
        // Abaikan jika foto gagal di-embed
      }
    }
  }

  // 5. Daftar Nomor Resi (3 kolom rapi & padat agar hemat halaman!)
  y -= boxH + 22;
  const trackings = meta.tracking_nos ?? [];
  p1.drawText(safeAscii(`DAFTAR NOMOR RESI DISERAHKAN (${trackings.length} PAKET)`), {
    x: marginX,
    y,
    size: 9.5,
    font: fontBold,
    color: rgb(0.09, 0.09, 0.085),
  });
  y -= 8;
  p1.drawLine({
    start: { x: marginX, y },
    end: { x: pageW - marginX, y },
    thickness: 1,
    color: rgb(0.15, 0.14, 0.13),
  });
  y -= 14;

  const colCount = 3;
  const colW = (pageW - marginX * 2) / colCount;
  const rowH = 13.5;

  let currentPage = p1;
  let currentCol = 0;
  let colStartY = y;
  let curY = y;

  for (let i = 0; i < trackings.length; i++) {
    if (curY < 44) {
      currentCol += 1;
      if (currentCol >= colCount) {
        currentPage = pdf.addPage([pageW, pageH]);
        currentPage.drawText(
          safeAscii(`${meta.handover_no} — Lampiran Daftar Resi (${meta.courier}, ${meta.handover_date})`),
          {
            x: marginX,
            y: pageH - 34,
            size: 9,
            font: fontBold,
            color: rgb(0.12, 0.11, 0.1),
          }
        );
        currentPage.drawLine({
          start: { x: marginX, y: pageH - 41 },
          end: { x: pageW - marginX, y: pageH - 41 },
          thickness: 0.8,
          color: rgb(0.78, 0.76, 0.72),
        });
        currentCol = 0;
        colStartY = pageH - 56;
      }
      curY = colStartY;
    }

    const xPos = marginX + currentCol * colW;
    const numStr = `${String(i + 1).padStart(3, ' ')}.`;
    const trkStr = safeAscii(trackings[i]).slice(0, 24);
    currentPage.drawText(numStr, {
      x: xPos,
      y: curY,
      size: 7.5,
      font: fontReg,
      color: rgb(0.45, 0.43, 0.4),
    });
    currentPage.drawText(trkStr, {
      x: xPos + 22,
      y: curY,
      size: 8,
      font: fontBold,
      color: rgb(0.09, 0.09, 0.085),
    });
    curY -= rowH;
  }

  // Footer page numbers
  const pages = pdf.getPages();
  const totalPages = pages.length;
  pages.forEach((pg, idx) => {
    pg.drawLine({
      start: { x: marginX, y: 28 },
      end: { x: pageW - marginX, y: 28 },
      thickness: 0.5,
      color: rgb(0.84, 0.82, 0.78),
    });
    pg.drawText(
      safeAscii(
        `Dokumen Digital Resmi SAPAOPSHUB · ${meta.handover_no} · Kurir: ${meta.courier_name} (${meta.courier})`
      ),
      { x: marginX, y: 16, size: 7, font: fontReg, color: rgb(0.45, 0.43, 0.4) }
    );
    pg.drawText(`Hal. ${idx + 1} / ${totalPages}`, {
      x: pageW - marginX - 42,
      y: 16,
      size: 7.2,
      font: fontBold,
      color: rgb(0.3, 0.28, 0.26),
    });
  });

  const bytes = await pdf.save();
  return { pdfBase64: Buffer.from(bytes).toString('base64'), totalPages };
}

// ============================================================================
// GET /api/resi/handover
// - ?date=YYYY-MM-DD (default hari ini WIB): rekap paket per kurir + sudah/belum BA + riwayat BA
// - ?handover_id=<id>: detail lengkap 1 Berita Acara (termasuk tanda tangan, foto, seluruh resi)
// - ?search_tracking=<resi>: lacak cepat resi masuk Berita Acara mana + bukti serah terima
// ============================================================================
export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('resi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  const sp = req.nextUrl.searchParams;
  const dateStr = sp.get('date') || getTodayDateWIB();
  const handoverId = sp.get('handover_id')?.trim();
  const searchTracking = sp.get('search_tracking')?.trim().toUpperCase();

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      date: dateStr,
      total_packages: 0,
      total_handed_over: 0,
      total_remaining: 0,
      couriers: [],
      history: [],
    });
  }

  // Detail 1 Berita Acara lengkap (TTD + Foto + Daftar Resi)
  if (handoverId) {
    const { data: row, error } = await supabase
      .from('activity_logs')
      .select('id, target_id, summary, metadata, created_at')
      .eq('module', 'handover_manifest')
      .eq('id', handoverId)
      .maybeSingle();
    if (error || !row) {
      return NextResponse.json(
        { ok: false, error: 'Berita Acara tidak ditemukan.' },
        { status: 404 }
      );
    }
    const meta = (row.metadata ?? {}) as unknown as StoredHandoverMetadata;
    return NextResponse.json({
      ok: true,
      handover: {
        id: String(row.id),
        ...meta,
      },
    });
  }

  // Pencarian cepat bukti serah terima berdasarkan Nomor Resi
  if (searchTracking) {
    const { data: logs } = await supabase
      .from('activity_logs')
      .select('id, target_id, summary, metadata, created_at')
      .eq('module', 'handover_manifest')
      .order('created_at', { ascending: false })
      .limit(500);

    const matches: Array<{ id: string } & StoredHandoverMetadata> = [];
    for (const row of (logs ?? []) as Array<{
      id: number | string;
      metadata: Record<string, unknown> | null;
    }>) {
      const meta = (row.metadata ?? {}) as unknown as StoredHandoverMetadata;
      const list = Array.isArray(meta.tracking_nos) ? meta.tracking_nos : [];
      if (
        list.some((t) => String(t).toUpperCase().includes(searchTracking)) ||
        String(meta.handover_no || '').toUpperCase().includes(searchTracking) ||
        String(meta.courier_name || '').toUpperCase().includes(searchTracking)
      ) {
        matches.push({ id: String(row.id), ...meta });
      }
    }

    return NextResponse.json({
      ok: true,
      query: searchTracking,
      matches: matches.slice(0, 15),
    });
  }

  // Ambil paket outbound pada tanggal terpilih & riwayat Berita Acara secara paralel
  const startIso = `${dateStr}T00:00:00+07:00`;
  const endIso = `${dateStr}T23:59:59.999+07:00`;

  const [{ data: shipRows, error: shipErr }, { data: historyRows }] = await Promise.all([
    fetchAllRows<HandoverShipmentRow>((from, to) =>
      supabase
        .from('shipments')
        .select(
          'id, tracking_no, order_no, channel, courier, store_name, item_summary, shipped_at, scanned_by, delivery_status, created_at'
        )
        .in('delivery_status', ['shipped', 'delivered'])
        .gte('shipped_at', startIso)
        .lte('shipped_at', endIso)
        .order('shipped_at', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)
    ),
    supabase
      .from('activity_logs')
      .select('id, target_id, summary, metadata, created_at')
      .eq('module', 'handover_manifest')
      .order('created_at', { ascending: false })
      .limit(300),
  ]);

  if (shipErr) {
    return NextResponse.json({ ok: false, error: shipErr.message }, { status: 500 });
  }

  // Petakan nomor resi yang SUDAH masuk Berita Acara pada tanggal ini (mendukung multiple shift pickup!)
  const handedOverTrackToDoc = new Map<string, string>();
  const history = ((historyRows ?? []) as Array<{
    id: number | string;
    target_id: string | null;
    metadata: Record<string, unknown> | null;
    created_at: string;
  }>).map((row) => {
    const meta = (row.metadata ?? {}) as Partial<StoredHandoverMetadata>;
    const trackList = Array.isArray(meta.tracking_nos) ? meta.tracking_nos : [];
    if (meta.handover_date === dateStr) {
      for (const tn of trackList) {
        handedOverTrackToDoc.set(String(tn).toUpperCase(), String(meta.handover_no || row.target_id || ''));
      }
    }
    return {
      id: String(row.id),
      handover_no: String(meta.handover_no || row.target_id || ''),
      handover_date: String(meta.handover_date || row.created_at.slice(0, 10)),
      signed_at: String(meta.signed_at || row.created_at),
      courier: String(meta.courier || 'Kurir'),
      courier_name: String(meta.courier_name || '-'),
      courier_phone: meta.courier_phone || null,
      vehicle_plate: meta.vehicle_plate || null,
      total_bags: Number(meta.total_bags || 1),
      total_packages: Number(meta.total_packages || trackList.length),
      staff_name: String(meta.staff_name || '-'),
      notes: meta.notes || null,
      channels: meta.channels || {},
      has_signature: Boolean(meta.signature_data_url),
      has_photo: Boolean(meta.photo_data_url),
    };
  });

  // Kelompokkan paket tanggal terpilih per ekspedisi
  const byCourier = new Map<
    string,
    {
      courier: string;
      total_packages: number;
      handed_over_count: number;
      remaining_count: number;
      channels: Record<string, number>;
      shipments: Array<{
        id: string;
        tracking_no: string;
        order_no: string | null;
        channel: string;
        item_summary: string | null;
        shipped_at: string | null;
        scanned_by: string | null;
        already_handed_over: boolean;
        handover_no: string | null;
      }>;
    }
  >();

  let totalHandedOver = 0;
  let totalRemaining = 0;

  for (const s of shipRows) {
    const cleanTn = String(s.tracking_no || '').trim().toUpperCase();
    if (!cleanTn) continue;
    const courier = s.courier || detectCourier(cleanTn);
    const existingDoc = handedOverTrackToDoc.get(cleanTn) || null;
    const isHanded = Boolean(existingDoc);
    if (isHanded) totalHandedOver += 1;
    else totalRemaining += 1;

    const entry = byCourier.get(courier) || {
      courier,
      total_packages: 0,
      handed_over_count: 0,
      remaining_count: 0,
      channels: {},
      shipments: [],
    };
    entry.total_packages += 1;
    if (isHanded) entry.handed_over_count += 1;
    else entry.remaining_count += 1;
    entry.channels[s.channel] = (entry.channels[s.channel] || 0) + 1;
    entry.shipments.push({
      id: s.id,
      tracking_no: cleanTn,
      order_no: s.order_no,
      channel: s.channel,
      item_summary: s.item_summary,
      shipped_at: s.shipped_at,
      scanned_by: s.scanned_by,
      already_handed_over: isHanded,
      handover_no: existingDoc,
    });
    byCourier.set(courier, entry);
  }

  const couriers = Array.from(byCourier.values()).sort(
    (a, b) => b.remaining_count - a.remaining_count || b.total_packages - a.total_packages
  );

  return NextResponse.json(
    {
      ok: true,
      date: dateStr,
      total_packages: shipRows.length,
      total_handed_over: totalHandedOver,
      total_remaining: totalRemaining,
      couriers,
      history,
    },
    { headers: { 'Cache-Control': 'private, max-age=5, stale-while-revalidate=15' } }
  );
}

// ============================================================================
// POST /api/resi/handover
// - action: 'create_handover' -> simpan Berita Acara bertanda tangan + opsional foto karung
// - action: 'generate_pdf' -> unduh file PDF A4 resmi siap cetak / kirim klaim ekspedisi
// ============================================================================
export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs', 'staff_packing', 'admin_toko'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;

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

  const action = String(body.action || 'create_handover');

  // ACTION 1: Generate PDF A4 Resmi dari Berita Acara tersimpan
  if (action === 'generate_pdf') {
    const handoverId = String(body.handover_id || '').trim();
    if (!handoverId) {
      return NextResponse.json({ ok: false, error: 'handover_id wajib diisi.' }, { status: 400 });
    }
    const { data: row, error } = await supabase
      .from('activity_logs')
      .select('id, metadata')
      .eq('module', 'handover_manifest')
      .eq('id', handoverId)
      .maybeSingle();

    if (error || !row) {
      return NextResponse.json(
        { ok: false, error: 'Berita Acara tidak ditemukan.' },
        { status: 404 }
      );
    }

    const meta = (row.metadata ?? {}) as unknown as StoredHandoverMetadata;
    const { pdfBase64, totalPages } = await buildHandoverPdfBase64(meta);

    return NextResponse.json({
      ok: true,
      filename: `${meta.handover_no || 'Berita-Acara-Kurir'}.pdf`,
      total_pages: totalPages,
      pdf_base64: pdfBase64,
    });
  }

  // ACTION 2: Simpan Berita Acara Serah Terima Digital Baru
  if (action === 'create_handover') {
    const handoverDate = String(body.handover_date || getTodayDateWIB()).trim();
    const courier = String(body.courier || '').trim();
    const courierName = String(body.courier_name || '').trim();
    const courierPhone = body.courier_phone ? String(body.courier_phone).trim() : null;
    const vehiclePlate = body.vehicle_plate
      ? String(body.vehicle_plate).trim().toUpperCase()
      : null;
    const totalBags = Math.max(1, Math.min(999, Math.round(Number(body.total_bags || 1))));
    const notes = body.notes ? String(body.notes).trim() : null;
    const signatureDataUrl = String(body.signature_data_url || '').trim();
    const photoDataUrl = body.photo_data_url ? String(body.photo_data_url).trim() : null;
    const staffName = String(body.staff_name || auth.user.full_name || 'Admin Gudang').trim();

    if (!courier) {
      return NextResponse.json({ ok: false, error: 'Nama ekspedisi wajib dipilih.' }, { status: 400 });
    }
    if (!courierName || courierName.length < 2) {
      return NextResponse.json(
        { ok: false, error: 'Nama kurir penerima wajib diisi.' },
        { status: 400 }
      );
    }
    const RASTER_IMG_RE = /^data:image\/(jpeg|jpg|png|webp);base64,/i;
    if (!RASTER_IMG_RE.test(signatureDataUrl)) {
      return NextResponse.json(
        { ok: false, error: 'Tanda tangan digital kurir wajib berupa gambar PNG/JPEG/WEBP.' },
        { status: 400 }
      );
    }
    if (signatureDataUrl.length > 250_000) {
      return NextResponse.json(
        { ok: false, error: 'Ukuran gambar tanda tangan terlalu besar.' },
        { status: 400 }
      );
    }
    if (photoDataUrl && !RASTER_IMG_RE.test(photoDataUrl)) {
      return NextResponse.json(
        { ok: false, error: 'Format foto bukti wajib berupa gambar PNG/JPEG/WEBP.' },
        { status: 400 }
      );
    }
    if (photoDataUrl && photoDataUrl.length > 500_000) {
      return NextResponse.json(
        { ok: false, error: 'Ukuran foto bukti terlalu besar (maks 500 KB setelah kompresi).' },
        { status: 400 }
      );
    }

    const rawTrackingNos = Array.isArray(body.tracking_nos)
      ? Array.from(
          new Set(
            body.tracking_nos
              .map((x) => String(x || '').trim().toUpperCase())
              .filter(Boolean)
          )
        )
      : [];

    if (rawTrackingNos.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Minimal 1 nomor resi paket wajib dipilih untuk Berita Acara.' },
        { status: 400 }
      );
    }

    // Validasi server-side: tolak paket yang sudah berstatus cancelled/returned agar tidak masuk Berita Acara Kurir!
    const cancelledTrackCheck: string[] = [];
    for (let i = 0; i < rawTrackingNos.length; i += 200) {
      const { data: badShips } = await supabase
        .from('shipments')
        .select('tracking_no')
        .in('tracking_no', rawTrackingNos.slice(i, i + 200))
        .in('delivery_status', ['cancelled', 'returned']);
      for (const b of badShips ?? []) {
        if (b.tracking_no) cancelledTrackCheck.push(String(b.tracking_no));
      }
    }
    if (cancelledTrackCheck.length > 0) {
      return NextResponse.json(
        {
          ok: false,
          error: `Terdapat ${cancelledTrackCheck.length} resi BATAL/RETUR (${cancelledTrackCheck.slice(0, 5).join(', ')}) — keluarkan dulu sebelum membuat Berita Acara!`,
        },
        { status: 400 }
      );
    }

    const channelsObj =
      body.channels && typeof body.channels === 'object'
        ? (body.channels as Record<string, number>)
        : {};

    // Hitung nomor urut shift hari ini untuk ekspedisi tersebut (misal BA-JNT-20261222-01)
    const code = courierShortCode(courier);
    const compactDate = handoverDate.replace(/-/g, '');
    const prefix = `BA-${code}-${compactDate}-`;
    const { count: existingShiftCount } = await supabase
      .from('activity_logs')
      .select('id', { count: 'exact', head: true })
      .eq('module', 'handover_manifest')
      .ilike('target_id', `${prefix}%`);

    const seq = String((existingShiftCount ?? 0) + 1).padStart(2, '0');
    const handoverNo = `${prefix}${seq}`;
    const signedAt = new Date().toISOString();

    const metadata: StoredHandoverMetadata = {
      handover_no: handoverNo,
      handover_date: handoverDate,
      signed_at: signedAt,
      courier,
      courier_name: courierName,
      courier_phone: courierPhone,
      vehicle_plate: vehiclePlate,
      total_bags: totalBags,
      total_packages: rawTrackingNos.length,
      staff_name: staffName,
      notes,
      channels: channelsObj,
      tracking_nos: rawTrackingNos,
      signature_data_url: signatureDataUrl,
      photo_data_url: photoDataUrl,
    };

    const { data: inserted, error: insErr } = await supabase
      .from('activity_logs')
      .insert({
        actor_username: auth.user.username,
        actor_name: staffName,
        actor_role: auth.user.role,
        module: 'handover_manifest',
        action: 'signed_handover',
        target_id: handoverNo,
        summary: `Berita Acara ${handoverNo}: Serah terima ${rawTrackingNos.length} paket (${totalBags} karung) ke ${courier} — Kurir: ${courierName}${vehiclePlate ? ` (${vehiclePlate})` : ''}`,
        metadata,
      })
      .select('id')
      .single();

    if (insErr || !inserted) {
      return NextResponse.json(
        { ok: false, error: insErr?.message || 'Gagal menyimpan Berita Acara.' },
        { status: 500 }
      );
    }

    const { pdfBase64, totalPages } = await buildHandoverPdfBase64(metadata);

    return NextResponse.json({
      ok: true,
      handover: {
        id: String(inserted.id),
        handover_no: handoverNo,
        handover_date: handoverDate,
        signed_at: signedAt,
        courier,
        courier_name: courierName,
        total_packages: rawTrackingNos.length,
        total_bags: totalBags,
      },
      filename: `${handoverNo}.pdf`,
      total_pages: totalPages,
      pdf_base64: pdfBase64,
      message: `Berita Acara ${handoverNo} berhasil disimpan (${rawTrackingNos.length} paket · ${totalBags} karung · TTD ${courierName}) & PDF resmi siap cetak!`,
    });
  }

  return NextResponse.json({ ok: false, error: 'Action tidak dikenali.' }, { status: 400 });
}

// ============================================================================
// DELETE /api/resi/handover?id=<id> (Koreksi khusus Owner)
// ============================================================================
export async function DELETE(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const id = req.nextUrl.searchParams.get('id')?.trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: 'Parameter id wajib diisi.' }, { status: 400 });
  }

  const { error } = await supabase
    .from('activity_logs')
    .delete()
    .eq('module', 'handover_manifest')
    .eq('id', id);

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, message: 'Berita Acara berhasil dihapus.' });
}
