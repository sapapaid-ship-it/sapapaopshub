import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { detectCourier, mapBinderbyteCourier } from '@/lib/courier-detector';
import {
  DEMO_RESI_SUMMARY,
  DEMO_RETURNS,
  DEMO_SHIPMENTS,
} from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import { ArrivalStatus, ReturnStatus } from '@/lib/types';

async function resolveBinderbyteApiKey(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>
): Promise<string> {
  let apiKey = (process.env.BINDERBYTE_API_KEY || '').trim();
  const { data } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', 'BINDERBYTE_API_KEY')
    .maybeSingle();
  if (data?.value && String(data.value).trim()) {
    apiKey = String(data.value).trim();
  }
  return apiKey;
}

async function checkBinderbyteLiveWithKey(
  apiKey: string,
  trackingNo: string,
  courier: string
): Promise<{
  isCancelled: boolean;
  isReturned: boolean;
  isDelivered: boolean;
  lastStatus: string | null;
  lastLocation: string | null;
} | null> {
  if (!apiKey) return null;
  const code = mapBinderbyteCourier(courier);
  if (!code) return null;

  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 3000);
    const url = `https://api.binderbyte.com/v1/track?api_key=${encodeURIComponent(
      apiKey
    )}&courier=${encodeURIComponent(code)}&awb=${encodeURIComponent(trackingNo)}`;
    const res = await fetch(url, { cache: 'no-store', signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return null;
    const json = await res.json();
    if (json.status !== 200 || !json.data?.summary) return null;

    const summaryStatus = String(json.data.summary.status || '');
    const lastHistory = Array.isArray(json.data.history) ? json.data.history[0] : null;
    const lastDesc = String(lastHistory?.desc || summaryStatus || '');
    const lastLoc = String(lastHistory?.location || '');
    const combinedUpper = `${summaryStatus} ${lastDesc}`.toUpperCase();

    return {
      isCancelled:
        combinedUpper.includes('CANCEL') ||
        combinedUpper.includes('BATAL') ||
        combinedUpper.includes('VOID'),
      isReturned:
        combinedUpper.includes('RETURN') ||
        combinedUpper.includes('RTS') ||
        combinedUpper.includes('DIKEMBALIKAN'),
      isDelivered: combinedUpper.includes('DELIVERED'),
      lastStatus: lastDesc || null,
      lastLocation: lastLoc || null,
    };
  } catch {
    return null;
  }
}

function isValidTrackingFormat(tn: string): boolean {
  if (!tn || tn.length < 6 || tn.length > 42) return false;
  if (!/^[A-Z0-9_-]+$/.test(tn)) return false;
  if (!/\d/.test(tn)) return false;
  return true;
}

export async function GET() {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      shipments: DEMO_SHIPMENTS,
      returns: DEMO_RETURNS,
      summary: DEMO_RESI_SUMMARY,
    });
  }

  const [shipRes, retRes, sumRes] = await Promise.all([
    supabase
      .from('shipments')
      .select('*')
      .order('is_pinned', { ascending: false })
      .order('shipped_at', { ascending: false })
      .limit(500),
    supabase
      .from('returns')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(100),
    supabase.from('v_resi_summary').select('*').maybeSingle(),
  ]);

  if (shipRes.error) {
    return NextResponse.json(
      { ok: false, error: shipRes.error.message },
      { status: 500 }
    );
  }

  const rawShipments = (shipRes.data ?? []) as Array<Record<string, unknown>>;

  // Enrich shipments dengan data orders + order_items berdasarkan order_no
  const orderNos = Array.from(
    new Set(
      rawShipments
        .map((s) => String(s.order_no || '').trim())
        .filter(Boolean)
    )
  );

  const orderInfoMap = new Map<
    string,
    {
      customer_name: string | null;
      notes: string | null;
      items: Array<{ sku: string; product_name: string; qty: number }>;
    }
  >();

  for (let i = 0; i < orderNos.length; i += 200) {
    const chunk = orderNos.slice(i, i + 200);
    const { data: ordRows } = await supabase
      .from('orders')
      .select('order_no, customer_name, notes, order_items(sku, product_name, qty)')
      .in('order_no', chunk);

    for (const o of (ordRows ?? []) as Array<Record<string, unknown>>) {
      const key = String(o.order_no || '').trim();
      const rawItems = Array.isArray(o.order_items)
        ? (o.order_items as Array<Record<string, unknown>>).map((it) => ({
            sku: String(it.sku || '-'),
            product_name: String(it.product_name || '-'),
            qty: Number(it.qty || 1),
          }))
        : [];
      orderInfoMap.set(key, {
        customer_name: o.customer_name ? String(o.customer_name) : null,
        notes: o.notes ? String(o.notes) : null,
        items: rawItems,
      });
    }
  }

  const enrichedShipments = rawShipments.map((s) => {
    const ordKey = String(s.order_no || '').trim();
    const ord = ordKey ? orderInfoMap.get(ordKey) : undefined;
    const joinedItems = ord?.items ?? [];
    const fallbackSummary =
      joinedItems.length > 0
        ? joinedItems
            .map((it) => `${it.product_name} [${it.sku}] (x${it.qty})`)
            .join('; ')
        : null;
    const ordNoteClean =
      ord?.notes && !ord.notes.startsWith('Imported from ') ? ord.notes : null;

    return {
      ...s,
      customer_name: ord?.customer_name ?? null,
      items: joinedItems,
      item_summary: (s.item_summary as string | null) || fallbackSummary,
      order_note:
        (s.order_note as string | null) ||
        ordNoteClean ||
        (s.notes as string | null) ||
        null,
    };
  });

  return NextResponse.json({
    ok: true,
    is_demo: false,
    shipments: enrichedShipments,
    returns: retRes.data ?? [],
    summary: sumRes.data ?? {
      total_resi_hari_ini: 0,
      resi_per_kurir: {},
      retur_belum_datang: 0,
      retur_sudah_datang_pending: 0,
      retur_overdue_7d: 0,
      retur_klaim: 0,
    },
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const action = String(body.action || '');
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    if (action === 'rapid_scan') {
      const rawList = Array.isArray(body.tracking_nos)
        ? body.tracking_nos
        : body.tracking_no
          ? [body.tracking_no]
          : [];
      const list = rawList
        .map((x) => String(x || '').trim().toUpperCase())
        .filter(Boolean);
      const overrideCourier = body.courier ? String(body.courier) : '';

      const results = list.map((trackingNo) => {
        const courier =
          overrideCourier && overrideCourier !== 'auto'
            ? overrideCourier
            : detectCourier(trackingNo);
        const matchedReturn = DEMO_RETURNS.find(
          (r) =>
            (r.return_tracking_no ?? '').toUpperCase() === trackingNo ||
            (r.original_tracking_no ?? '').toUpperCase() === trackingNo
        );
        if (matchedReturn) {
          return {
            tracking_no: trackingNo,
            courier,
            kind: 'retur_datang' as const,
            status: 'success' as const,
            message: `Retur ${matchedReturn.return_no} ditandai SUDAH DATANG`,
            return_id: matchedReturn.id,
          };
        }
        const dup = DEMO_SHIPMENTS.find(
          (s) => s.tracking_no.toUpperCase() === trackingNo
        );
        if (dup) {
          return {
            tracking_no: trackingNo,
            courier,
            kind: 'terkirim' as const,
            status: 'duplicate' as const,
            message: `DUPLIKAT! Resi ${trackingNo} sudah tercatat`,
          };
        }
        return {
          tracking_no: trackingNo,
          courier,
          kind: 'terkirim' as const,
          status: 'success' as const,
          message: `Resi terkirim (${courier}) tersimpan`,
          shipment: {
            id: `shp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
            tracking_no: trackingNo,
            order_no: body.order_no ? String(body.order_no).trim() : null,
            channel: String(body.channel || 'shopee'),
            courier,
            shipped_at: new Date().toISOString(),
            scanned_by: String(body.scanned_by || auth.user.full_name),
            delivery_status: 'shipped',
            notes: null,
            created_at: new Date().toISOString(),
          },
        };
      });

      return NextResponse.json({
        ok: true,
        is_demo: true,
        results,
      });
    }

    // Mode Demo: cek duplikat sederhana terhadap DEMO_SHIPMENTS
    if (action === 'scan_shipment') {
      const trackingNo = String(body.tracking_no || '').trim().toUpperCase();
      const dup = DEMO_SHIPMENTS.find(
        (s) => s.tracking_no.toUpperCase() === trackingNo
      );
      if (dup) {
        return NextResponse.json(
          {
            ok: false,
            error: `DUPLIKAT! Nomor resi ${trackingNo} sudah pernah di-scan.`,
          },
          { status: 409 }
        );
      }
      return NextResponse.json({
        ok: true,
        is_demo: true,
        message: `Mode Demo: Resi ${trackingNo} (${body.courier || 'SPX'}) berhasil dicatat.`,
        shipment: {
          id: `shp-${Date.now()}`,
          tracking_no: trackingNo,
          order_no: body.order_no ? String(body.order_no).trim() : null,
          channel: String(body.channel || 'shopee'),
          courier: String(body.courier || 'SPX'),
          shipped_at: new Date().toISOString(),
          scanned_by: String(body.scanned_by || 'Admin Packing'),
          delivery_status: 'shipped',
          notes: body.notes ? String(body.notes) : null,
          created_at: new Date().toISOString(),
        },
      });
    }

    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Aksi berhasil disimulasikan.',
    });
  }

  // 0. Rapid Scan & Bulk Paste (Batch hingga 1000 resi, Auto-deteksi ekspedisi & jenis resi)
  if (action === 'rapid_scan') {
    const rawEntries = Array.isArray(body.entries)
      ? (body.entries as Array<{
          tracking_no?: string;
          order_no?: string;
          item_summary?: string;
          order_note?: string;
        }>)
      : [];

    const entryMap = new Map<
      string,
      { order_no: string | null; item_summary: string | null; order_note: string | null }
    >();
    const rawList: string[] = [];
    const batchDuplicateCount = new Map<string, number>();

    if (rawEntries.length > 0) {
      for (const e of rawEntries) {
        const tn = String(e?.tracking_no || '').trim().toUpperCase();
        if (!tn) continue;
        batchDuplicateCount.set(tn, (batchDuplicateCount.get(tn) || 0) + 1);
        rawList.push(tn);
        if (!entryMap.has(tn)) {
          entryMap.set(tn, {
            order_no: e.order_no ? String(e.order_no).trim() : null,
            item_summary: e.item_summary ? String(e.item_summary).trim() : null,
            order_note: e.order_note ? String(e.order_note).trim() : null,
          });
        }
      }
    } else {
      const arr = Array.isArray(body.tracking_nos)
        ? body.tracking_nos
        : body.tracking_no
          ? [body.tracking_no]
          : [];
      for (const x of arr) {
        const tn = String(x || '').trim().toUpperCase();
        if (!tn) continue;
        batchDuplicateCount.set(tn, (batchDuplicateCount.get(tn) || 0) + 1);
        rawList.push(tn);
      }
    }

    const list = Array.from(new Set(rawList));
    if (list.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Minimal 1 nomor resi wajib diisi.' },
        { status: 400 }
      );
    }
    if (list.length > 1000) {
      return NextResponse.json(
        {
          ok: false,
          error: `Maksimal 1.000 resi per sekali proses (diterima ${list.length} resi).`,
        },
        { status: 400 }
      );
    }

    // Pisahkan resi yang formatnya tidak valid agar HANYA resi bermasalah yang ditandai (tidak menggagalkan batch!)
    const invalidFormatList = list.filter((tn) => !isValidTrackingFormat(tn));
    const validFormatList = list.filter((tn) => isValidTrackingFormat(tn));

    const overrideCourier = body.courier ? String(body.courier) : '';
    const scannedBy = String(body.scanned_by || auth.user.full_name);
    const channel = String(body.channel || 'shopee');
    const scanIntent: 'ship' | 'cancel' =
      body.scan_intent === 'cancel' ? 'cancel' : 'ship';
    const linkedOrderNo = body.order_no ? String(body.order_no).trim() : null;
    const defaultItemSummary = body.item_summary ? String(body.item_summary).trim() : null;
    const defaultOrderNote = body.order_note ? String(body.order_note).trim() : null;

    const CHUNK_SIZE = 200;
    const chunkArray = <T,>(arr: T[], size: number): T[][] => {
      const out: T[][] = [];
      for (let i = 0; i < arr.length; i += size) {
        out.push(arr.slice(i, i + size));
      }
      return out;
    };

    // 1) Batch-query tabel returns (return_tracking_no & original_tracking_no)
    const matchedReturnMap = new Map<
      string,
      { id: string; return_no: string; courier: string | null }
    >();
    for (const chunk of chunkArray(validFormatList, CHUNK_SIZE)) {
      const [r1, r2] = await Promise.all([
        supabase
          .from('returns')
          .select('id, return_no, courier, return_tracking_no')
          .in('return_tracking_no', chunk),
        supabase
          .from('returns')
          .select('id, return_no, courier, original_tracking_no')
          .in('original_tracking_no', chunk),
      ]);
      for (const row of r1.data ?? []) {
        const key = String(row.return_tracking_no || '').toUpperCase();
        if (key) matchedReturnMap.set(key, row);
      }
      for (const row of r2.data ?? []) {
        const key = String(row.original_tracking_no || '').toUpperCase();
        if (key && !matchedReturnMap.has(key)) matchedReturnMap.set(key, row);
      }
    }

    const returnIdsToUpdate = Array.from(
      new Set(Array.from(matchedReturnMap.values()).map((r) => r.id))
    );
    for (const idChunk of chunkArray(returnIdsToUpdate, CHUNK_SIZE)) {
      await supabase
        .from('returns')
        .update({
          arrival_status: 'sudah_datang',
          arrived_at: new Date().toISOString(),
          received_by: scannedBy,
        })
        .in('id', idChunk);
    }

    // 2) Batch-query tabel shipments untuk cek duplikat, pending_scan, & status batal
    const nonReturnList = validFormatList.filter((tn) => !matchedReturnMap.has(tn));
    const existingShipmentMap = new Map<
      string,
      {
        id: string;
        tracking_no: string;
        order_no: string | null;
        delivery_status: string;
        courier_last_status: string | null;
      }
    >();
    for (const chunk of chunkArray(nonReturnList, CHUNK_SIZE)) {
      const { data: existingRows } = await supabase
        .from('shipments')
        .select('id, tracking_no, order_no, delivery_status, courier_last_status')
        .in('tracking_no', chunk);
      for (const row of existingRows ?? []) {
        existingShipmentMap.set(String(row.tracking_no).toUpperCase(), {
          id: String(row.id),
          tracking_no: String(row.tracking_no).toUpperCase(),
          order_no: row.order_no ? String(row.order_no) : null,
          delivery_status: String(row.delivery_status || 'shipped'),
          courier_last_status: row.courier_last_status ? String(row.courier_last_status) : null,
        });
      }
    }

    // 2b) Batch-query tabel orders untuk cek apakah order_no terkait sudah berstatus cancelled di DB
    const candidateOrderNos = Array.from(
      new Set(
        nonReturnList
          .map((tn) => {
            const ex = existingShipmentMap.get(tn);
            const meta = entryMap.get(tn);
            return ex?.order_no || meta?.order_no || (list.length === 1 ? linkedOrderNo : null);
          })
          .filter((x): x is string => Boolean(x))
      )
    );
    const cancelledOrderSet = new Set<string>();
    for (const chunk of chunkArray(candidateOrderNos, CHUNK_SIZE)) {
      const { data: ordRows } = await supabase
        .from('orders')
        .select('order_no, status, settlement_status')
        .in('order_no', chunk);
      for (const o of ordRows ?? []) {
        if (o.status === 'cancelled' || o.settlement_status === 'cancelled_zero') {
          cancelledOrderSet.add(String(o.order_no));
        }
      }
    }

    // 2c) Validasi live BinderByte per resi (termasuk saat Bulk Upload, paralel 6 resi sekaligus, maks 60 resi)
    const binderApiKey =
      scanIntent === 'ship' ? await resolveBinderbyteApiKey(supabase) : '';
    const liveCheckMap = new Map<
      string,
      {
        isCancelled: boolean;
        isReturned: boolean;
        isDelivered: boolean;
        lastStatus: string | null;
        lastLocation: string | null;
      }
    >();

    if (binderApiKey && scanIntent === 'ship') {
      const toLiveCheck = nonReturnList
        .filter((tn) => {
          const ex = existingShipmentMap.get(tn);
          return !ex || ex.delivery_status === 'pending_scan';
        })
        .slice(0, 60);

      for (const liveChunk of chunkArray(toLiveCheck, 6)) {
        await Promise.all(
          liveChunk.map(async (tn) => {
            const det =
              overrideCourier && overrideCourier !== 'auto'
                ? overrideCourier
                : detectCourier(tn);
            const live = await checkBinderbyteLiveWithKey(binderApiKey, tn, det);
            if (live) liveCheckMap.set(tn, live);
          })
        );
      }
    }

    // Helper: kembalikan stok jika pesanan divalidasi batal via scan
    const restoreOrderStockIfNeeded = async (orderNo: string | null, trackingNo: string) => {
      if (!orderNo) return;
      const { data: ord } = await supabase
        .from('orders')
        .select('id, status, order_items(variant_id, qty, sku)')
        .eq('order_no', orderNo)
        .maybeSingle();
      if (!ord || ord.status === 'cancelled') return;

      await supabase
        .from('orders')
        .update({
          status: 'cancelled',
          gross_amount: 0,
          admin_fee: 0,
          net_amount: 0,
          total_hpp: 0,
        })
        .eq('id', ord.id);

      const items = Array.isArray(ord.order_items)
        ? (ord.order_items as Array<{ variant_id: string | null; qty: number; sku: string }>)
        : [];
      const restockPayloads = items
        .filter((it) => it.variant_id && Number(it.qty) > 0)
        .map((it) => ({
          variant_id: it.variant_id as string,
          movement_type: 'return_restock',
          qty_change: Math.abs(Number(it.qty)),
          reference_type: 'cancel_scan',
          reference_id: trackingNo,
          notes: `Stok dikembalikan otomatis (Validasi Batal resi ${trackingNo})`,
          created_by: scannedBy,
        }));
      if (restockPayloads.length > 0) {
        await supabase.from('inventory_movements').insert(restockPayloads);
      }
    };

    // 3) Siapkan payload bulk insert untuk resi baru
    const toInsert: Array<{
      tracking_no: string;
      order_no: string | null;
      channel: string;
      courier: string;
      scanned_by: string;
      delivery_status: 'pending_scan' | 'shipped' | 'delivered' | 'returned' | 'cancelled';
      item_summary: string | null;
      order_note: string | null;
      courier_last_status?: string | null;
      courier_last_location?: string | null;
      courier_last_checked_at?: string | null;
      is_pinned?: boolean;
      issue_tag?: string | null;
    }> = [];

    const results: Array<{
      tracking_no: string;
      courier: string;
      kind: 'retur_datang' | 'terkirim' | 'batal' | 'bermasalah';
      status: 'success' | 'duplicate' | 'cancelled' | 'warning' | 'error';
      message: string;
      issue_tag?: string | null;
    }> = [];

    // Laporkan resi dengan format tidak valid (tanpa menghentikan resi valid lainnya)
    for (const badTn of invalidFormatList) {
      results.push({
        tracking_no: badTn,
        courier: '-',
        kind: 'bermasalah',
        status: 'error',
        issue_tag: 'Format Resi Tidak Valid',
        message: `FORMAT TIDAK VALID! "${badTn}" dilewati (minimal 6 karakter alfanumerik & mengandung angka).`,
      });
    }

    let syncedFromPendingCount = 0;

    for (const trackingNo of validFormatList) {
      const detected =
        overrideCourier && overrideCourier !== 'auto'
          ? overrideCourier
          : detectCourier(trackingNo);
      const dupInSameBatch = (batchDuplicateCount.get(trackingNo) || 1) > 1;

      // MODE VALIDASI BATAL / CANCEL
      if (scanIntent === 'cancel') {
        const existingShp = existingShipmentMap.get(trackingNo);
        if (existingShp) {
          await supabase
            .from('shipments')
            .update({
              delivery_status: 'cancelled',
              is_pinned: true,
              issue_tag: 'Dibatalkan (Validasi Scan)',
              scanned_by: scannedBy,
            })
            .eq('id', existingShp.id);
          await restoreOrderStockIfNeeded(existingShp.order_no, trackingNo);
        } else {
          const meta = entryMap.get(trackingNo);
          toInsert.push({
            tracking_no: trackingNo,
            order_no: meta?.order_no ?? linkedOrderNo,
            channel,
            courier: detected,
            scanned_by: scannedBy,
            delivery_status: 'cancelled',
            item_summary: meta?.item_summary ?? defaultItemSummary,
            order_note: meta?.order_note ?? defaultOrderNote,
            is_pinned: true,
            issue_tag: 'Dibatalkan (Validasi Scan)',
          });
          await restoreOrderStockIfNeeded(meta?.order_no ?? linkedOrderNo, trackingNo);
        }

        results.push({
          tracking_no: trackingNo,
          courier: detected,
          kind: 'batal',
          status: 'cancelled',
          issue_tag: 'Dibatalkan (Validasi Scan)',
          message: `VALIDASI BATAL! Resi ${trackingNo} ditandai DIBATALKAN & stok otomatis dikembalikan.`,
        });
        continue;
      }

      const retMatch = matchedReturnMap.get(trackingNo);
      if (retMatch) {
        results.push({
          tracking_no: trackingNo,
          courier: retMatch.courier || detected,
          kind: 'retur_datang',
          status: 'success',
          message: `Retur ${retMatch.return_no} otomatis ditandai SUDAH DATANG.`,
        });
        continue;
      }

      const existingShp = existingShipmentMap.get(trackingNo);
      if (existingShp) {
        const orderCancelledInDb = Boolean(
          existingShp.order_no && cancelledOrderSet.has(existingShp.order_no)
        );
        if (existingShp.delivery_status === 'cancelled' || orderCancelledInDb) {
          await supabase
            .from('shipments')
            .update({
              delivery_status: 'cancelled',
              is_pinned: true,
              issue_tag: 'Pesanan Dibatalkan — Jangan Dikirim',
            })
            .eq('id', existingShp.id);
          results.push({
            tracking_no: trackingNo,
            courier: detected,
            kind: 'batal',
            status: 'cancelled',
            issue_tag: 'Pesanan Dibatalkan — Jangan Dikirim',
            message: `BATAL! Pesanan resi ${trackingNo} berstatus DIBATALKAN — DITANDAI BERMASALAH, JANGAN DIKIRIM!`,
          });
        } else if (existingShp.delivery_status === 'pending_scan') {
          // Resi hasil upload PDF/label -> sekarang divalidasi & disinkronkan sebagai TERKIRIM!
          // PENTING: status 'delivered' (Selesai) HANYA datang dari rekonsiliasi uang masuk mingguan!
          let nextStatus: 'shipped' | 'cancelled' | 'returned' = 'shipped';
          let lastDesc = existingShp.courier_last_status;
          let lastLoc: string | null = null;
          let checkedAt: string | null = null;
          let pinFlag = false;
          let issueTag: string | null = null;

          const live = liveCheckMap.get(trackingNo);
          if (live) {
            lastDesc = live.isDelivered
              ? `[Sampai Pembeli — Menunggu Uang Cair] ${live.lastStatus || 'Delivered'}`
              : live.lastStatus;
            lastLoc = live.lastLocation;
            checkedAt = new Date().toISOString();
            if (live.isCancelled) {
              nextStatus = 'cancelled';
              pinFlag = true;
              issueTag = 'Dibatalkan Kurir';
            } else if (live.isReturned) {
              nextStatus = 'returned';
              pinFlag = true;
              issueTag = 'Retur / RTS Kurir';
            }
          }

          await supabase
            .from('shipments')
            .update({
              delivery_status: nextStatus,
              scanned_by: scannedBy,
              shipped_at: new Date().toISOString(),
              courier_last_status: lastDesc,
              courier_last_location: lastLoc,
              courier_last_checked_at: checkedAt,
              ...(pinFlag ? { is_pinned: true, issue_tag: issueTag } : {}),
            })
            .eq('id', existingShp.id);

          if (nextStatus === 'cancelled') {
            await restoreOrderStockIfNeeded(existingShp.order_no, trackingNo);
            results.push({
              tracking_no: trackingNo,
              courier: detected,
              kind: 'batal',
              status: 'cancelled',
              issue_tag: issueTag,
              message: `BATAL! Kurir mendeteksi resi ${trackingNo} DIBATALKAN — DITANDAI BERMASALAH!`,
            });
          } else if (nextStatus === 'returned') {
            results.push({
              tracking_no: trackingNo,
              courier: detected,
              kind: 'bermasalah',
              status: 'warning',
              issue_tag: issueTag,
              message: `RETUR/RTS! Kurir mendeteksi resi ${trackingNo} diretur — DITANDAI BERMASALAH!`,
            });
          } else {
            syncedFromPendingCount += 1;
            results.push({
              tracking_no: trackingNo,
              courier: detected,
              kind: 'terkirim',
              status: 'success',
              message: `Validasi OK! Resi ${trackingNo} (${detected}) disinkronkan TERKIRIM.${dupInSameBatch ? ' (Duplikat dalam file dilewati)' : ''}`,
            });
          }
        } else {
          results.push({
            tracking_no: trackingNo,
            courier: detected,
            kind: 'terkirim',
            status: 'duplicate',
            issue_tag: 'Resi Duplikat',
            message: `DUPLIKAT! Resi ${trackingNo} sudah pernah di-scan (${existingShp.delivery_status}).`,
          });
        }
        continue;
      }

      // Resi baru -> validasi terhadap status order di DB + live tracking kurir + deteksi kurir
      const meta = entryMap.get(trackingNo);
      const effectiveOrderNo = meta?.order_no ?? linkedOrderNo;
      const orderCancelledInDb = Boolean(
        effectiveOrderNo && cancelledOrderSet.has(effectiveOrderNo)
      );

      let liveStatus: 'shipped' | 'returned' | 'cancelled' = 'shipped';
      let lastDesc: string | null = null;
      let lastLoc: string | null = null;
      let checkedAt: string | null = null;
      let pinFlag = false;
      let issueTag: string | null = null;

      if (orderCancelledInDb) {
        liveStatus = 'cancelled';
        pinFlag = true;
        issueTag = 'Pesanan Dibatalkan — Jangan Dikirim';
      } else {
        const live = liveCheckMap.get(trackingNo);
        if (live) {
          lastDesc = live.isDelivered
            ? `[Sampai Pembeli — Menunggu Uang Cair] ${live.lastStatus || 'Delivered'}`
            : live.lastStatus;
          lastLoc = live.lastLocation;
          checkedAt = new Date().toISOString();
          if (live.isCancelled) {
            liveStatus = 'cancelled';
            pinFlag = true;
            issueTag = 'Dibatalkan Kurir';
          } else if (live.isReturned) {
            liveStatus = 'returned';
            pinFlag = true;
            issueTag = 'Retur / RTS Kurir';
          }
        }
      }

      // Jika ekspedisi tidak terdeteksi ("Lainnya"), tetap simpan tetapi tandai resi ini saja untuk dicek
      if (!pinFlag && detected === 'Lainnya') {
        pinFlag = true;
        issueTag = 'Kurir Tidak Terdeteksi (Cek Resi)';
      }

      toInsert.push({
        tracking_no: trackingNo,
        order_no: effectiveOrderNo,
        channel,
        courier: detected,
        scanned_by: scannedBy,
        delivery_status: liveStatus,
        item_summary: meta?.item_summary ?? defaultItemSummary,
        order_note: meta?.order_note ?? defaultOrderNote,
        courier_last_status: lastDesc,
        courier_last_location: lastLoc,
        courier_last_checked_at: checkedAt,
        is_pinned: pinFlag,
        issue_tag: issueTag,
      });

      if (liveStatus === 'cancelled') {
        results.push({
          tracking_no: trackingNo,
          courier: detected,
          kind: 'batal',
          status: 'cancelled',
          issue_tag: issueTag,
          message: `BATAL! Resi ${trackingNo} berstatus DIBATALKAN (${lastDesc || issueTag}) — DITANDAI BERMASALAH, JANGAN DIKIRIM!`,
        });
      } else if (liveStatus === 'returned' || pinFlag) {
        results.push({
          tracking_no: trackingNo,
          courier: detected,
          kind: 'bermasalah',
          status: 'warning',
          issue_tag: issueTag,
          message: `PERLU CEK! Resi ${trackingNo} tersimpan namun ditandai bermasalah (${issueTag}).`,
        });
      } else {
        results.push({
          tracking_no: trackingNo,
          courier: detected,
          kind: 'terkirim',
          status: 'success',
          message: lastLoc
            ? `Validasi OK (${detected}) tersimpan • Posisi: ${lastLoc}`
            : `Validasi OK (${detected}) tersimpan.${dupInSameBatch ? ' (Duplikat dalam file dilewati)' : ''}`,
        });
      }
    }

    // 4) Resilient Bulk Insert: jika 1 chunk gagal DB, otomatis fallback insert per-resi
    //    agar semua resi valid tetap tersimpan dan HANYA resi bermasalah yang ditandai error!
    const failedInsertMap = new Map<string, string>();
    for (const insertChunk of chunkArray(toInsert, 100)) {
      const { error: insErr } = await supabase
        .from('shipments')
        .insert(insertChunk);
      if (insErr) {
        // Fallback 1-per-1 agar resi valid lainnya tetap masuk!
        for (const singleRow of insertChunk) {
          const { error: singleErr } = await supabase
            .from('shipments')
            .insert(singleRow);
          if (singleErr) {
            failedInsertMap.set(singleRow.tracking_no, singleErr.message);
          }
        }
      }
    }

    if (failedInsertMap.size > 0) {
      for (const r of results) {
        const failMsg = failedInsertMap.get(r.tracking_no);
        if (failMsg) {
          r.kind = 'bermasalah';
          r.status = failMsg.toLowerCase().includes('duplicate') ? 'duplicate' : 'error';
          r.issue_tag = 'Gagal Simpan DB';
          r.message = `GAGAL SIMPAN! Resi ${r.tracking_no}: ${failMsg}`;
        }
      }
    }

    const validationSummary = {
      total: results.length,
      valid_saved: results.filter((r) => r.status === 'success').length,
      synced_from_pending: syncedFromPendingCount,
      retur_datang: results.filter((r) => r.kind === 'retur_datang').length,
      problem_count: results.filter(
        (r) => r.status === 'cancelled' || r.status === 'warning' || r.status === 'error'
      ).length,
      duplicate_count: results.filter((r) => r.status === 'duplicate').length,
    };

    return NextResponse.json({
      ok: true,
      is_demo: false,
      results,
      validation_summary: validationSummary,
    });
  }

  // 1. Scan Resi Terkirim
  if (action === 'scan_shipment') {
    const trackingNo = String(body.tracking_no || '').trim().toUpperCase();
    if (!trackingNo) {
      return NextResponse.json(
        { ok: false, error: 'Nomor resi wajib diisi.' },
        { status: 400 }
      );
    }

    const { data: existing } = await supabase
      .from('shipments')
      .select('id, tracking_no')
      .eq('tracking_no', trackingNo)
      .maybeSingle();

    if (existing) {
      return NextResponse.json(
        {
          ok: false,
          error: `DUPLIKAT! Nomor resi ${trackingNo} sudah tercatat sebelumnya.`,
        },
        { status: 409 }
      );
    }

    const { data: inserted, error } = await supabase
      .from('shipments')
      .insert({
        tracking_no: trackingNo,
        order_no: body.order_no ? String(body.order_no).trim() : null,
        channel: String(body.channel || 'shopee'),
        courier: String(body.courier || 'SPX'),
        scanned_by: String(body.scanned_by || 'Admin Packing'),
        delivery_status: 'shipped',
        notes: body.notes ? String(body.notes) : null,
      })
      .select()
      .single();

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      message: `Resi ${trackingNo} tersimpan.`,
      shipment: inserted,
    });
  }

  // 2. Scan Kedatangan Paket Retur (by return_tracking_no atau original_tracking_no)
  if (action === 'scan_return_arrival') {
    const tracking = String(body.tracking_no || '').trim().toUpperCase();
    if (!tracking) {
      return NextResponse.json(
        { ok: false, error: 'Nomor resi retur wajib diisi.' },
        { status: 400 }
      );
    }

    const { data: found, error: findErr } = await supabase
      .from('returns')
      .select('*')
      .or(`return_tracking_no.ilike.${tracking},original_tracking_no.ilike.${tracking}`)
      .maybeSingle();

    if (findErr || !found) {
      return NextResponse.json(
        {
          ok: false,
          error: `Resi retur "${tracking}" tidak ditemukan di daftar retur.`,
        },
        { status: 404 }
      );
    }

    const { error: updErr } = await supabase
      .from('returns')
      .update({
        arrival_status: 'sudah_datang',
        arrived_at: new Date().toISOString(),
        received_by: String(body.received_by || 'Admin Gudang'),
        unboxing_note: body.unboxing_note ? String(body.unboxing_note) : found.unboxing_note,
      })
      .eq('id', found.id);

    if (updErr) {
      return NextResponse.json({ ok: false, error: updErr.message }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      message: `Paket retur ${found.return_no} (${tracking}) ditandai SUDAH DATANG.`,
    });
  }

  // 3. Catat Retur Baru dengan Resi
  if (action === 'create_return') {
    const sku = String(body.sku || '').trim().toUpperCase();
    const orderNo = String(body.order_no || '').trim();
    const returnTrackingNo = body.return_tracking_no
      ? String(body.return_tracking_no).trim().toUpperCase()
      : null;
    const originalTrackingNo = body.original_tracking_no
      ? String(body.original_tracking_no).trim().toUpperCase()
      : null;

    const { data: variant } = await supabase
      .from('product_variants')
      .select('id, sku')
      .ilike('sku', sku)
      .maybeSingle();

    const returnNo = `RET-${getTodayDateWIB().replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;

    const { error } = await supabase.from('returns').insert({
      return_no: returnNo,
      order_no: orderNo || returnNo,
      channel: String(body.channel || 'shopee'),
      variant_id: variant?.id ?? null,
      sku: variant?.sku ?? (sku || 'UNKNOWN'),
      qty: Math.max(1, Number(body.qty || 1)),
      reason: String(body.reason || ''),
      status: 'pending',
      original_tracking_no: originalTrackingNo,
      return_tracking_no: returnTrackingNo,
      courier: String(body.courier || 'SPX'),
      arrival_status: 'belum_datang',
      notes: String(body.notes || ''),
    });

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      message: `Retur ${returnNo} berhasil dicatat (menunggu kedatangan).`,
    });
  }

  // 4. Bulk Import Resi Retur dari Marketplace (Excel/CSV atau Bulk Paste)
  if (action === 'bulk_import_returns') {
    const rawItems = Array.isArray(body.returns)
      ? (body.returns as Array<{
          return_tracking_no?: string;
          original_tracking_no?: string;
          order_no?: string;
          channel?: string;
          courier?: string;
          sku?: string;
          qty?: number;
          reason?: string;
          refund_amount?: number;
        }>)
      : [];

    if (rawItems.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Tidak ada data resi retur untuk diimpor.' },
        { status: 400 }
      );
    }

    const defaultChannel = String(body.channel || 'shopee');

    // Cek duplikat return_tracking_no yang sudah ada di tabel returns
    const allRetTrackings = Array.from(
      new Set(
        rawItems
          .map((r) => String(r.return_tracking_no || '').trim().toUpperCase())
          .filter(Boolean)
      )
    );
    const existingTrackSet = new Set<string>();
    for (let i = 0; i < allRetTrackings.length; i += 200) {
      const chunk = allRetTrackings.slice(i, i + 200);
      const { data: exRows } = await supabase
        .from('returns')
        .select('return_tracking_no')
        .in('return_tracking_no', chunk);
      for (const row of exRows ?? []) {
        if (row.return_tracking_no) {
          existingTrackSet.add(String(row.return_tracking_no).toUpperCase());
        }
      }
    }

    // Ambil map SKU -> variant_id untuk link otomatis saat restock nanti
    const allSkus = Array.from(
      new Set(
        rawItems
          .map((r) => String(r.sku || '').trim().toUpperCase())
          .filter((s) => s && s !== 'UNKNOWN')
      )
    );
    const variantIdMap = new Map<string, string>();
    for (let i = 0; i < allSkus.length; i += 200) {
      const chunk = allSkus.slice(i, i + 200);
      const { data: vRows } = await supabase
        .from('product_variants')
        .select('id, sku')
        .in('sku', chunk);
      for (const v of vRows ?? []) {
        variantIdMap.set(String(v.sku).toUpperCase(), String(v.id));
      }
    }

    const todayCompact = getTodayDateWIB().replace(/-/g, '');
    const toInsert: Array<Record<string, unknown>> = [];
    const origTrackToSync: string[] = [];
    const orderNoToSync: string[] = [];
    let skippedDuplicate = 0;

    for (let idx = 0; idx < rawItems.length; idx++) {
      const item = rawItems[idx];
      const retTrack = String(item.return_tracking_no || '').trim().toUpperCase();
      const origTrack = String(item.original_tracking_no || '').trim().toUpperCase();
      const orderNo = String(item.order_no || '').trim() || `ORD-RET-${todayCompact}-${idx + 1}`;

      if (!retTrack && !origTrack) continue;
      if (retTrack && existingTrackSet.has(retTrack)) {
        skippedDuplicate += 1;
        continue;
      }
      if (retTrack) existingTrackSet.add(retTrack);

      const courier =
        item.courier && item.courier !== 'Lainnya'
          ? item.courier
          : detectCourier(retTrack || origTrack);
      const skuUpper = String(item.sku || 'UNKNOWN').trim().toUpperCase() || 'UNKNOWN';
      const retNo = `RET-${todayCompact}-${Math.floor(1000 + Math.random() * 9000)}-${idx + 1}`;

      toInsert.push({
        return_no: retNo,
        order_no: orderNo,
        channel: item.channel || defaultChannel,
        variant_id: variantIdMap.get(skuUpper) ?? null,
        sku: skuUpper,
        qty: Math.max(1, Math.round(Number(item.qty || 1))),
        reason: item.reason ? String(item.reason).trim() : 'Upload Resi Retur Marketplace',
        refund_amount: Number(item.refund_amount || 0),
        status: 'pending',
        original_tracking_no: origTrack || null,
        return_tracking_no: retTrack || null,
        courier,
        arrival_status: 'belum_datang',
        notes: 'Diimpor dari data retur marketplace (siap scan saat paket datang)',
      });

      if (origTrack) origTrackToSync.push(origTrack);
      if (orderNo) orderNoToSync.push(orderNo);
    }

    for (let i = 0; i < toInsert.length; i += 100) {
      const chunk = toInsert.slice(i, i + 100);
      const { error: insErr } = await supabase.from('returns').insert(chunk);
      if (insErr) {
        return NextResponse.json(
          { ok: false, error: `Gagal impor resi retur: ${insErr.message}` },
          { status: 500 }
        );
      }
    }

    // Sinkronkan status di tabel shipments (tandai 'returned' & issue_tag 'Paket Retur Belum Sampai')
    let syncedShipments = 0;
    for (let i = 0; i < origTrackToSync.length; i += 200) {
      const chunk = origTrackToSync.slice(i, i + 200);
      const { data: upd } = await supabase
        .from('shipments')
        .update({
          delivery_status: 'returned',
          issue_tag: 'Paket Retur Belum Sampai',
        })
        .in('tracking_no', chunk)
        .select('id');
      syncedShipments += (upd ?? []).length;
    }
    for (let i = 0; i < orderNoToSync.length; i += 200) {
      const chunk = orderNoToSync.slice(i, i + 200);
      const { data: upd } = await supabase
        .from('shipments')
        .update({
          delivery_status: 'returned',
          issue_tag: 'Paket Retur Belum Sampai',
        })
        .in('order_no', chunk)
        .select('id');
      syncedShipments += (upd ?? []).length;
    }

    return NextResponse.json({
      ok: true,
      inserted: toInsert.length,
      skipped_duplicate: skippedDuplicate,
      synced_shipments: syncedShipments,
      message: `Berhasil upload ${toInsert.length} resi retur marketplace (${skippedDuplicate} duplikat dilewati). Siap langsung di-scan saat paket datang ke gudang!`,
    });
  }

  return NextResponse.json(
    { ok: false, error: 'Aksi tidak dikenali.' },
    { status: 400 }
  );
}

export async function PATCH(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    shipment_id?: string;
    order_no?: string;
    item_summary?: string;
    order_note?: string;
    delivery_status?: 'shipped' | 'delivered' | 'returned' | 'cancelled';
    is_pinned?: boolean;
    issue_tag?: string | null;
    return_id?: string;
    arrival_status?: ArrivalStatus;
    status?: ReturnStatus;
    received_by?: string;
    unboxing_note?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  // Update rincian barang, status pesanan, pin masalah & catatan pesanan pada resi terkirim
  if (body.shipment_id) {
    const supabase = getSupabaseAdmin();
    if (!supabase) {
      return NextResponse.json({
        ok: true,
        is_demo: true,
        message: 'Mode Demo: Rincian & tanda pin resi diperbarui.',
      });
    }

    const updateFields: Record<string, unknown> = {};
    if (body.order_no !== undefined) updateFields.order_no = body.order_no.trim() || null;
    if (body.item_summary !== undefined) updateFields.item_summary = body.item_summary.trim() || null;
    if (body.order_note !== undefined) updateFields.order_note = body.order_note.trim() || null;
    if (body.is_pinned !== undefined) updateFields.is_pinned = Boolean(body.is_pinned);
    if (body.issue_tag !== undefined) {
      updateFields.issue_tag = body.issue_tag ? body.issue_tag.trim() || null : null;
    }
    if (
      body.delivery_status &&
      ['pending_scan', 'shipped', 'delivered', 'returned', 'cancelled'].includes(
        body.delivery_status
      )
    ) {
      updateFields.delivery_status = body.delivery_status;
    }

    const { error } = await supabase
      .from('shipments')
      .update(updateFields)
      .eq('id', body.shipment_id);

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    // Sinkronkan status ke tabel orders jika ada ID Pesanan terkait
    if (body.order_no && body.delivery_status) {
      const mappedOrderStatus =
        body.delivery_status === 'cancelled'
          ? 'cancelled'
          : body.delivery_status === 'returned'
            ? 'returned'
            : 'completed';
      await supabase
        .from('orders')
        .update({ status: mappedOrderStatus })
        .eq('order_no', body.order_no.trim());
    }

    return NextResponse.json({
      ok: true,
      message: 'Rincian & status pesanan pada resi berhasil disimpan.',
    });
  }

  if (auth.user.role === 'admin_cs') {
    return NextResponse.json(
      { ok: false, error: 'Admin CS tidak memiliki izin mengubah status retur.' },
      { status: 403 }
    );
  }

  if (!body.return_id) {
    return NextResponse.json({ ok: false, error: 'return_id wajib diisi.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Status retur diperbarui.',
    });
  }

  const { data: existing, error: findErr } = await supabase
    .from('returns')
    .select('*')
    .eq('id', body.return_id)
    .single();

  if (findErr || !existing) {
    return NextResponse.json({ ok: false, error: 'Data retur tidak ditemukan.' }, { status: 404 });
  }

  const updates: Record<string, unknown> = {};
  if (body.arrival_status) {
    updates.arrival_status = body.arrival_status;
    if (body.arrival_status === 'sudah_datang' && !existing.arrived_at) {
      updates.arrived_at = new Date().toISOString();
      updates.received_by = body.received_by || 'Admin Gudang';
    }
  }
  if (body.unboxing_note !== undefined) {
    updates.unboxing_note = body.unboxing_note;
  }
  if (body.status) {
    updates.status = body.status;
    updates.validated_by = body.received_by || 'Admin Gudang';
    updates.validated_at = new Date().toISOString();
    // Jika divalidasi restock/damaged, otomatis tandai sudah_datang
    if (
      (body.status === 'valid_restock' || body.status === 'valid_damaged') &&
      existing.arrival_status === 'belum_datang'
    ) {
      updates.arrival_status = 'sudah_datang';
      updates.arrived_at = new Date().toISOString();
    }
  }

  const { error: updErr } = await supabase
    .from('returns')
    .update(updates)
    .eq('id', body.return_id);

  if (updErr) {
    return NextResponse.json({ ok: false, error: updErr.message }, { status: 500 });
  }

  if (
    existing.status !== 'valid_restock' &&
    body.status === 'valid_restock' &&
    existing.variant_id
  ) {
    await supabase.from('inventory_movements').insert({
      variant_id: existing.variant_id,
      movement_type: 'return_restock',
      qty_change: Number(existing.qty),
      reference_type: 'return',
      reference_id: existing.return_no,
      notes: `Restock otomatis retur valid ${existing.return_no}`,
      created_by: body.received_by || 'Admin Gudang',
    });
  }

  return NextResponse.json({
    ok: true,
    message:
      body.status === 'valid_restock'
        ? 'Retur valid & stok otomatis dikembalikan ke gudang!'
        : 'Status retur berhasil diperbarui.',
  });
}
