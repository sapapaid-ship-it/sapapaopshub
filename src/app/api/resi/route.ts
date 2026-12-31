import { after, NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { detectCourier, mapBinderbyteCourier } from '@/lib/courier-detector';
import {
  canonicalizeTrackingForCourier,
  expandSicepatTrackingVariants,
} from '@/lib/tracking-utils';
import {
  DEMO_RESI_SUMMARY,
  DEMO_RETURNS,
  DEMO_SHIPMENTS,
} from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import { ArrivalStatus, ReturnStatus } from '@/lib/types';
import { stripFeeMarkerFromNotes } from '@/lib/marketplace-fees';
import { triggerAutoStockSyncSafe } from '@/lib/stock-auto-sync';

export const maxDuration = 60;

async function resolveBinderbyteApiKey(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>
): Promise<string> {
  return getOrComputeCached('binderbyte:api_key', 300_000, async () => {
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
  });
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

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'viewer', 'admin_gudang', 'admin_cs', 'staff_packing', 'admin_toko'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner' || auth.user.role === 'viewer';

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

  const sp = req.nextUrl.searchParams;
  const searchQ = (sp.get('q') || '').trim();
  // Fast SQL search menembus seluruh histori resi (termasuk resi >7 hari / bulan lalu) — <150ms!
  if (searchQ.length >= 3) {
    const safeQ = searchQ.replace(/[,%()\\]/g, '').trim();
    if (safeQ.length >= 3) {
      const like = `%${safeQ}%`;
      const [{ data: shipHits }, { data: retHits }] = await Promise.all([
        supabase
          .from('shipments')
          .select(
            'id, tracking_no, order_no, channel, store_name, courier, delivery_status, shipped_at, scanned_by, item_summary, order_note, notes, courier_last_status, courier_last_location, courier_last_checked_at, is_pinned, issue_tag, created_at'
          )
          .or(`tracking_no.ilike.${like},order_no.ilike.${like},item_summary.ilike.${like}`)
          .order('shipped_at', { ascending: false })
          .limit(80),
        supabase
          .from('returns')
          .select(
            'id, return_no, order_no, channel, variant_id, sku, qty, reason, status, refund_amount, original_tracking_no, return_tracking_no, courier, arrival_status, arrived_at, received_by, validated_by, validated_at, unboxing_note, return_kind, marketplace_status, item_summary, buyer_username, office_scanned, office_scanned_at, source_format, created_at'
          )
          .or(
            `return_tracking_no.ilike.${like},original_tracking_no.ilike.${like},order_no.ilike.${like},return_no.ilike.${like}`
          )
          .order('created_at', { ascending: false })
          .limit(40),
      ]);
      const rawHits = (shipHits ?? []) as Array<Record<string, unknown>>;
      const hitOrderNos = Array.from(
        new Set(rawHits.map((s) => String(s.order_no || '').trim()).filter(Boolean))
      );
      const ordMap = new Map<string, { customer_name: string | null; notes: string | null }>();
      if (hitOrderNos.length > 0) {
        const { data: ordRows } = await supabase
          .from('orders')
          .select('order_no, customer_name, notes')
          .in('order_no', hitOrderNos);
        for (const o of (ordRows ?? []) as Array<Record<string, unknown>>) {
          ordMap.set(String(o.order_no || '').trim(), {
            customer_name: o.customer_name ? String(o.customer_name) : null,
            notes: o.notes ? String(o.notes) : null,
          });
        }
      }
      const enrichedHits = rawHits.map((s) => {
        const ord = s.order_no ? ordMap.get(String(s.order_no).trim()) : undefined;
        const strippedOrdNote = ord?.notes ? stripFeeMarkerFromNotes(ord.notes) : '';
        const ordNoteClean =
          strippedOrdNote && !strippedOrdNote.startsWith('Imported from ') ? strippedOrdNote : null;
        return {
          ...s,
          customer_name: ord?.customer_name ?? null,
          items: [],
          order_note:
            (s.order_note ? stripFeeMarkerFromNotes(String(s.order_note)) : null) ||
            ordNoteClean ||
            (s.notes ? stripFeeMarkerFromNotes(String(s.notes)) : null) ||
            null,
        };
      });
      const safeRetHits = isOwner
        ? ((retHits ?? []) as Array<Record<string, unknown>>)
        : ((retHits ?? []) as Array<Record<string, unknown>>).map((r) => ({ ...r, refund_amount: 0 }));
      return NextResponse.json(
        {
          ok: true,
          is_demo: false,
          search_mode: true,
          shipments: enrichedHits,
          returns: safeRetHits,
        },
        { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } }
      );
    }
  }

  const fetchAllHistory = sp.get('all') === '1';
  const rawDays = Number(sp.get('days') || 7);
  const daysWindow = Math.min(365, Math.max(1, Number.isFinite(rawDays) ? rawDays : 7));
  const sinceIso = new Date(Date.now() - daysWindow * 86400 * 1000).toISOString();
  const maxShipRows = fetchAllHistory
    ? 50000
    : daysWindow <= 7
      ? 3000
      : daysWindow <= 14
        ? 6000
        : 12000;

  const cachedPayload = await getOrComputeCached(
    `resi:enriched:${fetchAllHistory ? 'all' : daysWindow}`,
    90_000,
    async () => {
      const [sRes, rRes, smRes] = await Promise.all([
        fetchAllRows<Record<string, unknown>>(
          (from, to) => {
            let q = supabase
              .from('shipments')
              .select(
                'id, tracking_no, order_no, channel, store_name, courier, delivery_status, shipped_at, scanned_by, item_summary, order_note, notes, courier_last_status, courier_last_location, courier_last_checked_at, is_pinned, issue_tag, created_at'
              )
              .order('is_pinned', { ascending: false })
              .order('shipped_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to);
            if (!fetchAllHistory) {
              q = q.or(`shipped_at.gte.${sinceIso},shipped_at.is.null`);
            }
            return q;
          },
          { pageSize: 1000, maxRows: maxShipRows, concurrency: 4 }
        ),
        fetchAllRows<Record<string, unknown>>(
          (from, to) =>
            supabase
              .from('returns')
              .select(
                'id, return_no, order_no, channel, variant_id, sku, qty, reason, status, refund_amount, original_tracking_no, return_tracking_no, courier, arrival_status, arrived_at, received_by, validated_by, validated_at, unboxing_note, return_kind, marketplace_status, item_summary, buyer_username, office_scanned, office_scanned_at, source_format, created_at'
              )
              .order('created_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to),
          { pageSize: 1000, maxRows: 10000, concurrency: 3 }
        ),
        supabase.from('v_resi_summary').select('*').maybeSingle(),
      ]);

      if (sRes.error) {
        return { error: sRes.error.message, enrichedShipments: [] as Array<Record<string, unknown>>, rawReturns: [] as Array<Record<string, unknown>>, summary: null };
      }

      const rawShipments = (sRes.data ?? []) as Array<Record<string, unknown>>;
      // Pisahkan order yang belum punya item_summary (biasanya <20 baris!) agar hanya yang kosong saja
      // yang menjalankan JOIN order_items — memangkas 60 query berat menjadi ~6 query ringan (10x lebih cepat!)
      const missingSummarySet = new Set<string>();
      const lightOrderSet = new Set<string>();
      for (const s of rawShipments) {
        const ono = String(s.order_no || '').trim();
        if (!ono) continue;
        if (!s.item_summary) {
          missingSummarySet.add(ono);
        } else {
          lightOrderSet.add(ono);
        }
      }
      for (const ono of missingSummarySet) lightOrderSet.delete(ono);

      const orderInfoMap = new Map<
        string,
        {
          customer_name: string | null;
          notes: string | null;
          items: Array<{ sku: string; product_name: string; qty: number }>;
        }
      >();

      const missingChunks: string[][] = [];
      const missingArr = Array.from(missingSummarySet);
      for (let i = 0; i < missingArr.length; i += 200) {
        missingChunks.push(missingArr.slice(i, i + 200));
      }

      const lightChunks: string[][] = [];
      const lightArr = Array.from(lightOrderSet);
      for (let i = 0; i < lightArr.length; i += 400) {
        lightChunks.push(lightArr.slice(i, i + 400));
      }

      // Jalankan query berat (hanya yg missing item_summary) & query ringan (customer_name + notes saja) paralel
      await Promise.all([
        (async () => {
          for (let i = 0; i < missingChunks.length; i += 3) {
            const wave = missingChunks.slice(i, i + 3);
            const waveRes = await Promise.all(
              wave.map((chunk) =>
                supabase
                  .from('orders')
                  .select('order_no, customer_name, notes, order_items(sku, product_name, qty)')
                  .in('order_no', chunk)
              )
            );
            for (const res of waveRes) {
              for (const o of (res.data ?? []) as Array<Record<string, unknown>>) {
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
          }
        })(),
        (async () => {
          for (let i = 0; i < lightChunks.length; i += 4) {
            const wave = lightChunks.slice(i, i + 4);
            const waveRes = await Promise.all(
              wave.map((chunk) =>
                supabase
                  .from('orders')
                  .select('order_no, customer_name, notes')
                  .in('order_no', chunk)
              )
            );
            for (const res of waveRes) {
              for (const o of (res.data ?? []) as Array<Record<string, unknown>>) {
                const key = String(o.order_no || '').trim();
                orderInfoMap.set(key, {
                  customer_name: o.customer_name ? String(o.customer_name) : null,
                  notes: o.notes ? String(o.notes) : null,
                  items: [],
                });
              }
            }
          }
        })(),
      ]);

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
        const strippedOrdNote = ord?.notes ? stripFeeMarkerFromNotes(ord.notes) : '';
        const ordNoteClean =
          strippedOrdNote && !strippedOrdNote.startsWith('Imported from ') ? strippedOrdNote : null;

        return {
          ...s,
          customer_name: ord?.customer_name ?? null,
          items: joinedItems,
          item_summary: (s.item_summary as string | null) || fallbackSummary,
          order_note:
            (s.order_note ? stripFeeMarkerFromNotes(String(s.order_note)) : null) ||
            ordNoteClean ||
            (s.notes ? stripFeeMarkerFromNotes(String(s.notes)) : null) ||
            null,
        };
      });

      return {
        error: null as string | null,
        enrichedShipments,
        rawReturns: (rRes.data ?? []) as Array<Record<string, unknown>>,
        summary: smRes.data ?? null,
      };
    }
  );

  if (cachedPayload.error) {
    return NextResponse.json(
      { ok: false, error: cachedPayload.error },
      { status: 500 }
    );
  }

  const enrichedShipments = cachedPayload.enrichedShipments;
  const safeReturns = isOwner
    ? cachedPayload.rawReturns
    : cachedPayload.rawReturns.map((r: Record<string, unknown>) => ({ ...r, refund_amount: 0 }));

  return NextResponse.json(
    {
      ok: true,
      is_demo: false,
      shipments: enrichedShipments,
      returns: safeReturns,
      summary: cachedPayload.summary ?? {
        total_resi_hari_ini: 0,
        resi_per_kurir: {},
        retur_belum_datang: 0,
        retur_sudah_datang_pending: 0,
        retur_overdue_7d: 0,
        retur_klaim: 0,
      },
    },
    { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } }
  );
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'staff_packing', 'admin_toko'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;
  invalidateServerCache('resi:');
  invalidateServerCache('paket-rekap:');
  invalidateServerCache('seller-center:');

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
        const rawTn = String(e?.tracking_no || '').trim().toUpperCase();
        if (!rawTn) continue;
        const tn = canonicalizeTrackingForCourier(rawTn);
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
        const rawTn = String(x || '').trim().toUpperCase();
        if (!rawTn) continue;
        const tn = canonicalizeTrackingForCourier(rawTn);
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

    // 1) Batch-query tabel returns (HANYA jika scanIntent !== 'cancel' agar scan batal tidak menandai retur sudah datang!)
    const matchedReturnMap = new Map<
      string,
      {
        id: string;
        return_no: string;
        order_no: string | null;
        courier: string | null;
        arrival_status: string | null;
        office_scanned: boolean | null;
        return_tracking_no?: string | null;
        original_tracking_no?: string | null;
      }
    >();
    if (scanIntent !== 'cancel') {
      const expandedRetLookup = Array.from(
        new Set(validFormatList.flatMap((tn) => expandSicepatTrackingVariants(tn)))
      );
      for (const chunk of chunkArray(expandedRetLookup, CHUNK_SIZE)) {
        const [r1, r2] = await Promise.all([
          supabase
            .from('returns')
            .select(
              'id, return_no, order_no, courier, arrival_status, office_scanned, return_tracking_no, original_tracking_no'
            )
            .in('return_tracking_no', chunk),
          supabase
            .from('returns')
            .select(
              'id, return_no, order_no, courier, arrival_status, office_scanned, return_tracking_no, original_tracking_no'
            )
            .in('original_tracking_no', chunk),
        ]);
        for (const row of r1.data ?? []) {
          const key = String(row.return_tracking_no || '').toUpperCase();
          for (const vk of expandSicepatTrackingVariants(key)) {
            if (!matchedReturnMap.has(vk)) matchedReturnMap.set(vk, row);
          }
        }
        for (const row of r2.data ?? []) {
          const key = String(row.original_tracking_no || '').toUpperCase();
          for (const vk of expandSicepatTrackingVariants(key)) {
            if (!matchedReturnMap.has(vk)) matchedReturnMap.set(vk, row);
          }
        }
      }

      const newlyArrivedReturns = Array.from(
        new Map(
          Array.from(matchedReturnMap.values())
            .filter(
              (r) => !(r.arrival_status === 'sudah_datang' && r.office_scanned !== false)
            )
            .map((r) => [r.id, r])
        ).values()
      );
      const returnIdsToUpdate = newlyArrivedReturns.map((r) => r.id);
      const scanNowIso = new Date().toISOString();
      for (const idChunk of chunkArray(returnIdsToUpdate, CHUNK_SIZE)) {
        await supabase
          .from('returns')
          .update({
            arrival_status: 'sudah_datang',
            arrived_at: scanNowIso,
            received_by: scannedBy,
            office_scanned: true,
            office_scanned_at: scanNowIso,
          })
          .in('id', idChunk);
      }

      // Ikut tandai shipments terkait sebagai 'returned' saat paket retur discan datang
      const retShipTracks = Array.from(
        new Set(
          newlyArrivedReturns.flatMap((r) =>
            [
              ...expandSicepatTrackingVariants(String(r.return_tracking_no || '')),
              ...expandSicepatTrackingVariants(String(r.original_tracking_no || '')),
            ].filter(Boolean)
          )
        )
      );
      const retOrderNos = Array.from(
        new Set(
          newlyArrivedReturns
            .map((r) => String(r.order_no || '').trim())
            .filter(Boolean)
        )
      );
      for (const tChunk of chunkArray(retShipTracks, CHUNK_SIZE)) {
        await supabase
          .from('shipments')
          .update({ delivery_status: 'returned' })
          .in('tracking_no', tChunk);
      }
      for (const oChunk of chunkArray(retOrderNos, CHUNK_SIZE)) {
        await supabase
          .from('shipments')
          .update({ delivery_status: 'returned' })
          .in('order_no', oChunk);
      }
    }

    // 2) Batch-query tabel shipments secara dua arah (pad 00 & strip 00 untuk resi SiCepat)
    const nonReturnList = validFormatList.filter((tn) => !matchedReturnMap.has(tn));
    const expandedShipLookup = Array.from(
      new Set(nonReturnList.flatMap((tn) => expandSicepatTrackingVariants(tn)))
    );
    const existingShipmentMap = new Map<
      string,
      {
        id: string;
        tracking_no: string;
        order_no: string | null;
        courier: string | null;
        item_summary: string | null;
        store_name: string | null;
        channel: string | null;
        delivery_status: string;
        courier_last_status: string | null;
      }
    >();
    for (const chunk of chunkArray(expandedShipLookup, CHUNK_SIZE)) {
      const { data: existingRows } = await supabase
        .from('shipments')
        .select(
          'id, tracking_no, order_no, courier, item_summary, store_name, channel, delivery_status, courier_last_status'
        )
        .in('tracking_no', chunk);
      for (const row of existingRows ?? []) {
        const canonicalTn = String(row.tracking_no).toUpperCase();
        const entry = {
          id: String(row.id),
          tracking_no: canonicalTn,
          order_no: row.order_no ? String(row.order_no) : null,
          courier: row.courier ? String(row.courier) : null,
          item_summary: row.item_summary ? String(row.item_summary) : null,
          store_name: row.store_name ? String(row.store_name) : null,
          channel: row.channel ? String(row.channel) : null,
          delivery_status: String(row.delivery_status || 'shipped'),
          courier_last_status: row.courier_last_status ? String(row.courier_last_status) : null,
        };
        for (const vk of expandSicepatTrackingVariants(canonicalTn)) {
          if (!existingShipmentMap.has(vk)) existingShipmentMap.set(vk, entry);
        }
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
      // Pada bulk scan besar (>50 resi), batasi cek live BinderByte ke 12 resi agar tidak pernah timeout Vercel 60s
      // (sisanya bisa disinkronkan lewat tombol Sync Tracking Kurir)
      const liveCap = nonReturnList.length > 50 ? 12 : 30;
      const toLiveCheck = nonReturnList
        .filter((tn) => {
          const ex = existingShipmentMap.get(tn);
          return !ex || ex.delivery_status === 'pending_scan';
        })
        .slice(0, liveCap);

      for (const liveChunk of chunkArray(toLiveCheck, 6)) {
        await Promise.all(
          liveChunk.map(async (tn) => {
            const canonical = canonicalizeTrackingForCourier(tn);
            const det =
              overrideCourier && overrideCourier !== 'auto'
                ? overrideCourier
                : detectCourier(canonical);
            const live = await checkBinderbyteLiveWithKey(binderApiKey, canonical, det);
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
      order_no?: string | null;
      item_summary?: string | null;
      matched_order?: boolean;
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
    let unmatchedNoOrderCount = 0;
    const bulkShippedPendingIds: string[] = [];
    const customPendingUpdates: Array<{
      id: string;
      payload: Record<string, unknown>;
    }> = [];
    const scanBatchTimestamp = new Date().toISOString();

    for (const trackingNo of validFormatList) {
      const detected =
        overrideCourier && overrideCourier !== 'auto'
          ? overrideCourier
          : detectCourier(canonicalizeTrackingForCourier(trackingNo));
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
        const alreadyScannedRet =
          retMatch.arrival_status === 'sudah_datang' && retMatch.office_scanned !== false;
        results.push({
          tracking_no: trackingNo,
          courier: retMatch.courier || detected,
          kind: 'retur_datang',
          status: alreadyScannedRet ? 'duplicate' : 'success',
          order_no: retMatch.order_no,
          message: alreadyScannedRet
            ? `DUPLIKAT RETUR! Retur ${retMatch.return_no} sudah pernah di-scan datang di kantor.`
            : `Retur ${retMatch.return_no} otomatis ditandai SUDAH DATANG.`,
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

          const shouldHealCourier =
            detected === 'Instant'
              ? existingShp.courier !== 'Instant'
              : detected !== 'Lainnya' && (!existingShp.courier || existingShp.courier === 'Lainnya');
          if (!live && nextStatus === 'shipped' && !pinFlag && !shouldHealCourier) {
            // Kumpulkan ID untuk bulk UPDATE (.in('id', chunk)) agar 900+ resi selesai dalam <0.5 detik (anti timeout!)
            bulkShippedPendingIds.push(existingShp.id);
          } else {
            customPendingUpdates.push({
              id: existingShp.id,
              payload: {
                delivery_status: nextStatus,
                scanned_by: scannedBy,
                shipped_at: scanBatchTimestamp,
                ...(shouldHealCourier ? { courier: detected } : {}),
                courier_last_status: lastDesc,
                courier_last_location: lastLoc,
                courier_last_checked_at: checkedAt,
                ...(pinFlag ? { is_pinned: true, issue_tag: issueTag } : {}),
              },
            });
          }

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
            const matchedCourier =
              detected === 'Instant'
                ? 'Instant'
                : existingShp.courier && existingShp.courier !== 'Lainnya'
                  ? existingShp.courier
                  : detected !== 'Lainnya'
                    ? detected
                    : detectCourier(existingShp.tracking_no);
            const orderInfoPart = existingShp.order_no
              ? `Order ${existingShp.order_no}${existingShp.item_summary ? ` • ${existingShp.item_summary.slice(0, 60)}` : ''}`
              : `${matchedCourier}`;
            results.push({
              tracking_no: existingShp.tracking_no,
              courier: matchedCourier,
              kind: 'terkirim',
              status: 'success',
              order_no: existingShp.order_no,
              item_summary: existingShp.item_summary,
              matched_order: true,
              message: `Cocok Data Pesanan! ${orderInfoPart} → TERKIRIM.${dupInSameBatch ? ' (Duplikat dalam file dilewati)' : ''}`,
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

      // Auto-koreksi channel untuk resi eksklusif Shopee (SPXID / ID26...A / SHPE / Instant 33-39...) atau TikTok (GTL / GK- / IN- / TSPX-)
      const resolvedChannel =
        /^(SPXID|ID2\d{10,}|SHPE)/.test(trackingNo) || /^3[3-9]\d{15,18}$/.test(trackingNo)
          ? 'shopee'
          : /^(GTL\d|GK-\d|IN-\d|TSPX-\d)/.test(trackingNo)
            ? 'tiktok'
            : channel;

      toInsert.push({
        tracking_no: trackingNo,
        order_no: effectiveOrderNo,
        channel: resolvedChannel,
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
        if (!effectiveOrderNo) {
          unmatchedNoOrderCount += 1;
        }
        results.push({
          tracking_no: trackingNo,
          courier: detected,
          kind: 'terkirim',
          status: 'success',
          order_no: effectiveOrderNo,
          matched_order: Boolean(effectiveOrderNo),
          message: lastLoc
            ? `Tersimpan (${detected}) • Posisi: ${lastLoc}${!effectiveOrderNo ? ' • Menunggu upload data pesanan' : ''}`
            : !effectiveOrderNo
              ? `Tersimpan (${detected}) — Belum ada di Data Pesanan (otomatis terisi saat upload pesanan).${dupInSameBatch ? ' (Duplikat dalam file dilewati)' : ''}`
              : `Validasi OK (${detected}) tersimpan.${dupInSameBatch ? ' (Duplikat dalam file dilewati)' : ''}`,
        });
      }
    }

    // 3b) Eksekusi bulk update untuk semua resi pending_scan -> shipped secara cepat (chunk 200)
    if (bulkShippedPendingIds.length > 0) {
      for (const idChunk of chunkArray(bulkShippedPendingIds, CHUNK_SIZE)) {
        const { error: bulkUpdErr } = await supabase
          .from('shipments')
          .update({
            delivery_status: 'shipped',
            scanned_by: scannedBy,
            shipped_at: scanBatchTimestamp,
          })
          .in('id', idChunk);
        if (bulkUpdErr) {
          return NextResponse.json(
            { ok: false, error: `Gagal memperbarui status resi terkirim: ${bulkUpdErr.message}` },
            { status: 500 }
          );
        }
      }
    }

    if (customPendingUpdates.length > 0) {
      for (const batch of chunkArray(customPendingUpdates, 15)) {
        await Promise.all(
          batch.map((u) =>
            supabase.from('shipments').update(u.payload).eq('id', u.id)
          )
        );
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
      unmatched_no_order: unmatchedNoOrderCount,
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

  // 2. Scan Harian Kedatangan Paket Retur / Failed Delivery di Kantor (single atau batch)
  //    SATU-SATUNYA jalur resmi untuk memvalidasi status DITERIMA (sudah_datang + office_scanned = true).
  //    Jika paket datang lebih dulu sebelum file mingguan marketplace diupload, tetap dicatat & otomatis rekonsiliasi nanti!
  if (action === 'scan_return_arrival') {
    const rawList = Array.isArray(body.tracking_nos)
      ? body.tracking_nos
      : body.tracking_no
        ? [body.tracking_no]
        : [];
    const trackingList = Array.from(
      new Set(
        rawList
          .map((x) => canonicalizeTrackingForCourier(String(x || '').trim().toUpperCase()))
          .filter(Boolean)
      )
    );

    if (trackingList.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Nomor resi retur / pengiriman gagal wajib diisi.' },
        { status: 400 }
      );
    }

    const receivedBy = String(body.received_by || auth.user.full_name || 'Admin Gudang');
    const defaultChannel = String(body.channel || 'shopee');
    const overrideCourier =
      body.courier && String(body.courier).trim() !== 'auto'
        ? String(body.courier).trim()
        : '';
    const incomingKindRaw = String(body.incoming_kind || '').trim().toLowerCase();
    const incomingKind: 'failed_delivery' | 'customer_return' | 'unmatched_scan' =
      incomingKindRaw === 'failed_delivery'
        ? 'failed_delivery'
        : incomingKindRaw === 'customer_return'
          ? 'customer_return'
          : 'unmatched_scan';
    const unboxingNote = body.unboxing_note ? String(body.unboxing_note).trim() : null;
    const nowIso = new Date().toISOString();
    const todayCompact = getTodayDateWIB().replace(/-/g, '');

    // Cari seluruh data returns yang cocok (termasuk variasi 00-prefix SiCepat dua arah)
    const matchedByTrack = new Map<string, Record<string, unknown>>();
    const expandedRetScanList = Array.from(
      new Set(trackingList.flatMap((tn) => expandSicepatTrackingVariants(tn)))
    );
    for (let i = 0; i < expandedRetScanList.length; i += 200) {
      const chunk = expandedRetScanList.slice(i, i + 200);
      const [r1, r2] = await Promise.all([
        supabase.from('returns').select('*').in('return_tracking_no', chunk),
        supabase.from('returns').select('*').in('original_tracking_no', chunk),
      ]);
      for (const row of (r1.data ?? []) as Array<Record<string, unknown>>) {
        const key = String(row.return_tracking_no || '').toUpperCase();
        for (const vk of expandSicepatTrackingVariants(key)) {
          if (!matchedByTrack.has(vk)) matchedByTrack.set(vk, row);
        }
      }
      for (const row of (r2.data ?? []) as Array<Record<string, unknown>>) {
        const key = String(row.original_tracking_no || '').toUpperCase();
        for (const vk of expandSicepatTrackingVariants(key)) {
          if (!matchedByTrack.has(vk)) matchedByTrack.set(vk, row);
        }
      }
    }

    // Untuk resi yang belum ada di tabel returns (karena upload marketplace baru 1x seminggu),
    // cek tabel shipments (termasuk variasi 00-prefix SiCepat) agar otomatis dapat order_no, channel, kurir & rincian barang!
    const unmatchedTracks = trackingList.filter((tn) => !matchedByTrack.has(tn));
    const expandedUnmatchedShipTracks = Array.from(
      new Set(unmatchedTracks.flatMap((tn) => expandSicepatTrackingVariants(tn)))
    );
    const shipmentByTrack = new Map<string, Record<string, unknown>>();
    for (let i = 0; i < expandedUnmatchedShipTracks.length; i += 200) {
      const chunk = expandedUnmatchedShipTracks.slice(i, i + 200);
      const { data: shpRows } = await supabase
        .from('shipments')
        .select('id, tracking_no, order_no, channel, courier, item_summary')
        .in('tracking_no', chunk);
      for (const s of (shpRows ?? []) as Array<Record<string, unknown>>) {
        const key = String(s.tracking_no || '').toUpperCase();
        for (const vk of expandSicepatTrackingVariants(key)) {
          if (!shipmentByTrack.has(vk)) shipmentByTrack.set(vk, s);
        }
      }
    }

    const scanResults: Array<{
      tracking_no: string;
      courier: string;
      status: 'matched' | 'recorded_unmatched' | 'duplicate' | 'error';
      return_no?: string;
      order_no?: string;
      return_kind?: string;
      message: string;
    }> = [];

    const matchedIdsToMark: string[] = [];
    const shipTracksToMarkReturned: string[] = [];
    const shipOrdersToMarkReturned: string[] = [];
    const newUnmatchedRows: Array<Record<string, unknown>> = [];

    for (let idx = 0; idx < trackingList.length; idx++) {
      const tn = trackingList[idx];
      const existing = matchedByTrack.get(tn);

      if (existing) {
        const alreadyScanned =
          existing.arrival_status === 'sudah_datang' && existing.office_scanned !== false;
        if (alreadyScanned) {
          scanResults.push({
            tracking_no: tn,
            courier: String(existing.courier || detectCourier(tn)),
            status: 'duplicate',
            return_no: String(existing.return_no || ''),
            order_no: String(existing.order_no || ''),
            return_kind: String(existing.return_kind || 'customer_return'),
            message: `DUPLIKAT SCAN! Resi ${tn} (${existing.return_no}) sudah pernah discan fisik di kantor.`,
          });
          continue;
        }

        matchedIdsToMark.push(String(existing.id));
        if (existing.original_tracking_no) {
          shipTracksToMarkReturned.push(String(existing.original_tracking_no).toUpperCase());
        }
        if (existing.return_tracking_no) {
          shipTracksToMarkReturned.push(String(existing.return_tracking_no).toUpperCase());
        }
        if (existing.order_no) {
          shipOrdersToMarkReturned.push(String(existing.order_no));
        }

        const kindLabel =
          existing.return_kind === 'failed_delivery' ? 'Pengiriman Gagal (RTS)' : 'Retur Pembeli';
        scanResults.push({
          tracking_no: tn,
          courier: String(existing.courier || detectCourier(tn)),
          status: 'matched',
          return_no: String(existing.return_no || ''),
          order_no: String(existing.order_no || ''),
          return_kind: String(existing.return_kind || 'customer_return'),
          message: `VALID SCAN KANTOR! ${kindLabel} ${tn} (Order ${existing.order_no}) diterima di kantor.`,
        });
      } else {
        const matchedShp = shipmentByTrack.get(tn);
        const courier =
          overrideCourier ||
          (matchedShp?.courier ? String(matchedShp.courier) : detectCourier(tn));
        const channel = matchedShp?.channel ? String(matchedShp.channel) : defaultChannel;
        const orderNo = matchedShp?.order_no
          ? String(matchedShp.order_no)
          : `SCAN-${tn.slice(-8)}`;
        const retNo = `RET-SCAN-${todayCompact}-${Math.floor(1000 + Math.random() * 9000)}-${idx + 1}`;
        const kindLabelText =
          incomingKind === 'failed_delivery'
            ? 'Retur Gagal Kirim (RTS)'
            : incomingKind === 'customer_return'
              ? 'Pengembalian Pembeli'
              : 'Scan Fisik Harian Kantor';

        newUnmatchedRows.push({
          return_no: retNo,
          order_no: orderNo,
          channel,
          variant_id: null,
          sku: 'MENUNGGU-DATA-MP',
          item_summary: matchedShp?.item_summary ? String(matchedShp.item_summary) : null,
          qty: 1,
          reason: `${kindLabelText} — scan fisik kantor (menunggu data mingguan marketplace)`,
          refund_amount: 0,
          compensation_amount: 0,
          status: 'pending',
          return_kind: incomingKind,
          source_format: 'office_daily_scan',
          marketplace_status:
            incomingKind === 'customer_return'
              ? 'Pengembalian Diterima Kantor (Tunggu Upload MP)'
              : incomingKind === 'failed_delivery'
                ? 'RTS Diterima Kantor (Tunggu Upload MP)'
                : 'Menunggu Upload Mingguan Marketplace',
          original_tracking_no:
            matchedShp || incomingKind === 'failed_delivery' ? tn : null,
          return_tracking_no: tn,
          courier,
          arrival_status: 'sudah_datang',
          arrived_at: nowIso,
          received_by: receivedBy,
          office_scanned: true,
          office_scanned_at: nowIso,
          unboxing_note: unboxingNote,
          notes:
            `${kindLabelText} discan fisik harian di kantor sebelum data mingguan marketplace diupload. Otomatis tersinkron saat file mingguan diupload.`,
        });

        if (matchedShp) {
          shipTracksToMarkReturned.push(tn);
          if (matchedShp.order_no) {
            shipOrdersToMarkReturned.push(String(matchedShp.order_no));
          }
        }

        scanResults.push({
          tracking_no: tn,
          courier,
          status: 'recorded_unmatched',
          return_no: retNo,
          order_no: orderNo,
          return_kind: incomingKind,
          message: matchedShp
            ? `TERCATAT ${kindLabelText.toUpperCase()}! Resi ${tn} (Order ${orderNo}) diterima di kantor.`
            : `TERCATAT ${kindLabelText.toUpperCase()}! Resi ${tn} (${courier}) diterima di kantor.`,
        });
      }
    }

    // Update seluruh paket retur yang cocok menjadi SUDAH DATANG (validasi scan fisik kantor)
    for (let i = 0; i < matchedIdsToMark.length; i += 100) {
      const chunk = matchedIdsToMark.slice(i, i + 100);
      const updPayload: Record<string, unknown> = {
        arrival_status: 'sudah_datang',
        arrived_at: nowIso,
        received_by: receivedBy,
        office_scanned: true,
        office_scanned_at: nowIso,
      };
      if (unboxingNote) updPayload.unboxing_note = unboxingNote;
      const { error: updErr } = await supabase
        .from('returns')
        .update(updPayload)
        .in('id', chunk);
      if (updErr) {
        return NextResponse.json({ ok: false, error: updErr.message }, { status: 500 });
      }
    }

    // Insert paket yang datang sebelum file mingguan marketplace diupload (resilient 1-by-1 fallback)
    for (let i = 0; i < newUnmatchedRows.length; i += 100) {
      const chunk = newUnmatchedRows.slice(i, i + 100);
      const { error: insErr } = await supabase.from('returns').insert(chunk);
      if (insErr) {
        for (const single of chunk) {
          const { error: singleErr } = await supabase.from('returns').insert(single);
          if (singleErr) {
            const target = scanResults.find((r) => r.tracking_no === single.return_tracking_no);
            if (target) {
              target.status = 'error';
              target.message = `Gagal simpan scan ${single.return_tracking_no}: ${singleErr.message}`;
            }
          }
        }
      }
    }

    // Pindahkan sinkronisasi status shipments terkait & logActivity ke after() agar respons scan masuk instan!
    const uniqShipTracks = Array.from(new Set(shipTracksToMarkReturned));
    const uniqShipOrders = Array.from(new Set(shipOrdersToMarkReturned));

    const matchedCount = scanResults.filter((r) => r.status === 'matched').length;
    const unmatchedCount = scanResults.filter((r) => r.status === 'recorded_unmatched').length;
    const dupCount = scanResults.filter((r) => r.status === 'duplicate').length;

    const summaryMsg =
      scanResults.length === 1
        ? scanResults[0].message
        : `Scan harian selesai (${scanResults.length} resi): ${matchedCount} cocok data marketplace, ${unmatchedCount} dicatat tunggu file mingguan, ${dupCount} duplikat.`;

    after(async () => {
      try {
        const bgTasks: Promise<unknown>[] = [
          logActivity(auth.user, {
            module: 'retur',
            action: 'scan_return_arrival',
            target_id: trackingList.length === 1 ? trackingList[0] : `${trackingList.length} resi`,
            summary: summaryMsg,
            metadata: {
              matched_count: matchedCount,
              recorded_unmatched_count: unmatchedCount,
              duplicate_count: dupCount,
            },
          }),
        ];
        for (let i = 0; i < uniqShipTracks.length; i += 200) {
          const chunk = uniqShipTracks.slice(i, i + 200);
          bgTasks.push(
            Promise.resolve(
              supabase
                .from('shipments')
                .update({
                  delivery_status: 'returned',
                  issue_tag: null,
                  is_pinned: false,
                })
                .in('tracking_no', chunk)
            )
          );
        }
        for (let i = 0; i < uniqShipOrders.length; i += 200) {
          const chunk = uniqShipOrders.slice(i, i + 200);
          bgTasks.push(
            Promise.resolve(
              supabase
                .from('shipments')
                .update({
                  delivery_status: 'returned',
                  issue_tag: null,
                  is_pinned: false,
                })
                .in('order_no', chunk)
            )
          );
        }
        await Promise.allSettled(bgTasks);
      } catch (err) {
        console.error('[scan_return_arrival:after]', err);
      }
    });

    return NextResponse.json({
      ok: true,
      matched_count: matchedCount,
      recorded_unmatched_count: unmatchedCount,
      duplicate_count: dupCount,
      results: scanResults,
      message: summaryMsg,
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
      return_kind:
        body.return_kind === 'failed_delivery'
          ? 'failed_delivery'
          : body.return_kind === 'refund_only'
            ? 'refund_only'
            : 'customer_return',
      source_format: 'manual',
      original_tracking_no: originalTrackingNo,
      return_tracking_no: returnTrackingNo,
      courier: String(body.courier || 'SPX Express'),
      arrival_status: 'belum_datang',
      office_scanned: false,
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

  // 4. Bulk Import Data Mingguan Retur & Pengiriman Gagal Marketplace (Shopee & TikTok)
  //    ATURAN KETAT: Data marketplace TIDAK PERNAH otomatis menandai arrival_status = 'sudah_datang'!
  //    Status DITERIMA hanya datang dari hasil scan fisik harian di kantor (office_scanned = true).
  //    Jika paket sudah lebih dulu discan fisik di kantor sebelum file mingguan ini diupload,
  //    sistem otomatis MEREKONSILIASI (melengkapi order_no/SKU/status marketplace sambil MEMPERTAHANKAN status scan kantor).
  if (action === 'bulk_import_returns') {
    const rawItems = Array.isArray(body.returns)
      ? (body.returns as Array<{
          return_tracking_no?: string;
          original_tracking_no?: string;
          marketplace_return_no?: string;
          order_no?: string;
          channel?: string;
          return_kind?: string;
          source_format?: string;
          courier?: string;
          sku?: string;
          item_summary?: string;
          qty?: number;
          reason?: string;
          refund_amount?: number;
          compensation_amount?: number;
          marketplace_status?: string;
          marketplace_sub_status?: string;
          buyer_username?: string;
        }>)
      : [];

    if (rawItems.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Tidak ada data resi retur / pengiriman gagal untuk diimpor.' },
        { status: 400 }
      );
    }

    const defaultChannel = String(body.channel || 'shopee');

    // Cari data returns yang sudah ada di DB berdasarkan return_tracking_no, original_tracking_no, atau marketplace_return_no
    const allRetTrackings = Array.from(
      new Set(
        rawItems
          .flatMap((r) => [
            String(r.return_tracking_no || '').trim().toUpperCase(),
            String(r.original_tracking_no || '').trim().toUpperCase(),
          ])
          .filter(Boolean)
      )
    );
    const allMpRetNos = Array.from(
      new Set(
        rawItems
          .map((r) => String(r.marketplace_return_no || '').trim())
          .filter(Boolean)
      )
    );

    interface ExistingRetMeta {
      id: string;
      return_tracking_no: string | null;
      original_tracking_no: string | null;
      marketplace_return_no: string | null;
      arrival_status: string;
      office_scanned: boolean | null;
      return_kind: string | null;
      status: string;
      variant_id: string | null;
    }

    const existingByRetTrack = new Map<string, ExistingRetMeta>();
    const existingByOrigTrack = new Map<string, ExistingRetMeta>();
    const existingByMpRetNo = new Map<string, ExistingRetMeta>();

    const indexExisting = (rows: ExistingRetMeta[]) => {
      for (const row of rows) {
        if (row.return_tracking_no) {
          for (const vk of expandSicepatTrackingVariants(String(row.return_tracking_no))) {
            if (!existingByRetTrack.has(vk)) existingByRetTrack.set(vk, row);
          }
        }
        if (row.original_tracking_no) {
          for (const vk of expandSicepatTrackingVariants(String(row.original_tracking_no))) {
            if (!existingByOrigTrack.has(vk)) existingByOrigTrack.set(vk, row);
          }
        }
        if (row.marketplace_return_no) {
          existingByMpRetNo.set(String(row.marketplace_return_no), row);
        }
      }
    };

    const expandedBulkRetTrackings = Array.from(
      new Set(allRetTrackings.flatMap((tn) => expandSicepatTrackingVariants(tn)))
    );
    for (let i = 0; i < expandedBulkRetTrackings.length; i += 200) {
      const chunk = expandedBulkRetTrackings.slice(i, i + 200);
      const [r1, r2] = await Promise.all([
        supabase
          .from('returns')
          .select(
            'id, return_tracking_no, original_tracking_no, marketplace_return_no, arrival_status, office_scanned, return_kind, status, variant_id'
          )
          .in('return_tracking_no', chunk),
        supabase
          .from('returns')
          .select(
            'id, return_tracking_no, original_tracking_no, marketplace_return_no, arrival_status, office_scanned, return_kind, status, variant_id'
          )
          .in('original_tracking_no', chunk),
      ]);
      indexExisting((r1.data ?? []) as ExistingRetMeta[]);
      indexExisting((r2.data ?? []) as ExistingRetMeta[]);
    }

    for (let i = 0; i < allMpRetNos.length; i += 200) {
      const chunk = allMpRetNos.slice(i, i + 200);
      const { data: r3 } = await supabase
        .from('returns')
        .select(
          'id, return_tracking_no, original_tracking_no, marketplace_return_no, arrival_status, office_scanned, return_kind, status, variant_id'
        )
        .in('marketplace_return_no', chunk);
      indexExisting((r3 ?? []) as ExistingRetMeta[]);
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
    const toUpdate: Array<{ id: string; payload: Record<string, unknown> }> = [];
    const seenBatchTrack = new Set<string>();
    const unScannedOrigTracksToSync: string[] = [];
    const unScannedOrdersToSync: string[] = [];
    let reconciledWithOfficeScan = 0;
    let updatedExisting = 0;
    let skippedDuplicateInBatch = 0;

    for (let idx = 0; idx < rawItems.length; idx++) {
      const item = rawItems[idx];
      const retTrack = String(item.return_tracking_no || '').trim().toUpperCase();
      const origTrack = String(item.original_tracking_no || '').trim().toUpperCase();
      const mpRetNo = String(item.marketplace_return_no || '').trim();
      const orderNo = String(item.order_no || '').trim() || `ORD-RET-${todayCompact}-${idx + 1}`;
      const trackKey = retTrack || origTrack;

      if (!trackKey) continue;
      if (seenBatchTrack.has(trackKey)) {
        skippedDuplicateInBatch += 1;
        continue;
      }
      seenBatchTrack.add(trackKey);

      const courier =
        item.courier && item.courier !== 'Lainnya'
          ? item.courier
          : detectCourier(retTrack || origTrack);
      const skuUpper = String(item.sku || 'UNKNOWN').trim().toUpperCase() || 'UNKNOWN';
      const returnKind =
        item.return_kind === 'failed_delivery'
          ? 'failed_delivery'
          : item.return_kind === 'refund_only'
            ? 'refund_only'
            : 'customer_return';
      const sourceFormat = String(item.source_format || 'manual');
      const marketplaceStatus = item.marketplace_status
        ? String(item.marketplace_status).trim()
        : null;
      const marketplaceSubStatus = item.marketplace_sub_status
        ? String(item.marketplace_sub_status).trim()
        : null;
      const itemSummary = item.item_summary ? String(item.item_summary).trim() : null;
      const buyerUsername = item.buyer_username ? String(item.buyer_username).trim() : null;
      const compAmount = Number(item.compensation_amount || 0);

      const existing =
        (retTrack ? existingByRetTrack.get(retTrack) : undefined) ||
        (retTrack ? existingByOrigTrack.get(retTrack) : undefined) ||
        (origTrack ? existingByRetTrack.get(origTrack) : undefined) ||
        (origTrack ? existingByOrigTrack.get(origTrack) : undefined) ||
        (mpRetNo ? existingByMpRetNo.get(mpRetNo) : undefined);

      if (existing) {
        // PENTING: Hanya perbarui metadata marketplace! JANGAN PERNAH ubah arrival_status / office_scanned / status!
        const updatePayload: Record<string, unknown> = {
          order_no: orderNo,
          channel: item.channel || defaultChannel,
          return_kind: returnKind,
          source_format: sourceFormat,
          sku: skuUpper,
          qty: Math.max(1, Math.round(Number(item.qty || 1))),
          reason: item.reason ? String(item.reason).trim() : 'Upload Mingguan Marketplace',
          refund_amount: Number(item.refund_amount || 0),
          compensation_amount: compAmount,
          courier,
          marketplace_status: marketplaceStatus,
          marketplace_sub_status: marketplaceSubStatus,
          item_summary: itemSummary,
          buyer_username: buyerUsername,
        };
        if (mpRetNo) updatePayload.marketplace_return_no = mpRetNo;
        if (!existing.variant_id && variantIdMap.get(skuUpper)) {
          updatePayload.variant_id = variantIdMap.get(skuUpper);
        }
        if (origTrack && !existing.original_tracking_no) {
          updatePayload.original_tracking_no = origTrack;
        }
        if (
          retTrack &&
          !existing.return_tracking_no &&
          !existingByRetTrack.has(retTrack)
        ) {
          updatePayload.return_tracking_no = retTrack;
        }

        toUpdate.push({ id: existing.id, payload: updatePayload });
        const wasScannedAtOffice =
          existing.arrival_status === 'sudah_datang' || existing.office_scanned === true;
        if (wasScannedAtOffice) {
          reconciledWithOfficeScan += 1;
        } else {
          updatedExisting += 1;
          if (origTrack) unScannedOrigTracksToSync.push(origTrack);
          if (orderNo) unScannedOrdersToSync.push(orderNo);
        }
        continue;
      }

      const retNo = `RET-${todayCompact}-${Math.floor(1000 + Math.random() * 9000)}-${idx + 1}`;
      toInsert.push({
        return_no: retNo,
        order_no: orderNo,
        channel: item.channel || defaultChannel,
        variant_id: variantIdMap.get(skuUpper) ?? null,
        sku: skuUpper,
        item_summary: itemSummary,
        qty: Math.max(1, Math.round(Number(item.qty || 1))),
        reason: item.reason ? String(item.reason).trim() : 'Upload Mingguan Marketplace',
        refund_amount: Number(item.refund_amount || 0),
        compensation_amount: compAmount,
        status: 'pending',
        return_kind: returnKind,
        source_format: sourceFormat,
        marketplace_return_no: mpRetNo || null,
        marketplace_status: marketplaceStatus,
        marketplace_sub_status: marketplaceSubStatus,
        buyer_username: buyerUsername,
        original_tracking_no: origTrack || null,
        return_tracking_no: retTrack || null,
        courier,
        // SELALU 'belum_datang' & office_scanned = false sampai benar-benar discan fisik di kantor!
        arrival_status: 'belum_datang',
        office_scanned: false,
        office_scanned_at: null,
        notes:
          'Data mingguan marketplace (menunggu validasi scan fisik harian di kantor sebelum status diterima)',
      });

      if (origTrack) unScannedOrigTracksToSync.push(origTrack);
      if (orderNo) unScannedOrdersToSync.push(orderNo);
    }

    // Eksekusi insert baru secara resilient (chunk 100, fallback 1-per-1 jika ada konflik unik tak terduga)
    let insertedCount = 0;
    let insertFailedCount = 0;
    for (let i = 0; i < toInsert.length; i += 100) {
      const chunk = toInsert.slice(i, i + 100);
      const { error: insErr } = await supabase.from('returns').insert(chunk);
      if (!insErr) {
        insertedCount += chunk.length;
      } else {
        for (const single of chunk) {
          const { error: singleErr } = await supabase.from('returns').insert(single);
          if (singleErr) {
            insertFailedCount += 1;
          } else {
            insertedCount += 1;
          }
        }
      }
    }

    // Eksekusi update/rekonsiliasi data yang sudah ada secara paralel (10 sekaligus)
    for (let i = 0; i < toUpdate.length; i += 10) {
      const batch = toUpdate.slice(i, i + 10);
      await Promise.all(
        batch.map((u) => supabase.from('returns').update(u.payload).eq('id', u.id))
      );
    }

    // Sinkronkan status di tabel shipments HANYA untuk paket retur yang BELUM discan fisik di kantor
    let syncedShipments = 0;
    const uniqTracks = Array.from(new Set(unScannedOrigTracksToSync));
    for (let i = 0; i < uniqTracks.length; i += 200) {
      const chunk = uniqTracks.slice(i, i + 200);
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
    const uniqOrders = Array.from(new Set(unScannedOrdersToSync));
    for (let i = 0; i < uniqOrders.length; i += 200) {
      const chunk = uniqOrders.slice(i, i + 200);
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

    await logActivity(auth.user, {
      module: 'retur',
      action: 'bulk_import_returns',
      target_id: `${insertedCount + reconciledWithOfficeScan} paket`,
      summary: `Upload mingguan retur/gagal kirim: ${insertedCount} baru, ${reconciledWithOfficeScan} rekonsiliasi scan kantor, ${updatedExisting} update`,
      metadata: { inserted: insertedCount, reconciled: reconciledWithOfficeScan, updated: updatedExisting },
    });

    return NextResponse.json({
      ok: true,
      inserted: insertedCount,
      reconciled_with_scan: reconciledWithOfficeScan,
      updated_existing: updatedExisting,
      skipped_duplicate: skippedDuplicateInBatch,
      failed_insert: insertFailedCount,
      synced_shipments: syncedShipments,
      message: `Upload mingguan berhasil: ${insertedCount} paket baru masuk daftar Belum Datang (wajib scan fisik kantor), ${reconciledWithOfficeScan} paket otomatis rekonsiliasi dengan Scan Harian Kantor, ${updatedExisting} data marketplace diperbarui.${insertFailedCount > 0 ? ` (${insertFailedCount} gagal simpan)` : ''}`,
    });
  }

  return NextResponse.json(
    { ok: false, error: 'Aksi tidak dikenali.' },
    { status: 400 }
  );
}

export async function PATCH(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs', 'staff_packing', 'admin_toko'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;
  invalidateServerCache('resi:');
  invalidateServerCache('paket-rekap:');
  invalidateServerCache('seller-center:');
  invalidateServerCache('dashboard:');

  let body: {
    action?: 'bulk_correct';
    shipment_ids?: string[];
    channel?: string;
    store_name?: string;
    reason?: string;
    shipment_id?: string;
    order_no?: string;
    item_summary?: string;
    order_note?: string;
    delivery_status?: 'pending_scan' | 'shipped' | 'delivered' | 'returned' | 'cancelled';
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

  // KOREKSI MASSAL KHUSUS OWNER: Ubah Channel (Shopee/TikTok/Lazada/Reseller) & Nama Toko secara bulk (+ sinkron ke orders)
  if (body.action === 'bulk_correct') {
    if (auth.user.role !== 'owner') {
      return NextResponse.json(
        {
          ok: false,
          error: 'Forbidden: Fitur koreksi massal channel/toko resi hanya diizinkan untuk Owner.',
        },
        { status: 403 }
      );
    }
    const ids = Array.isArray(body.shipment_ids)
      ? Array.from(new Set(body.shipment_ids.filter(Boolean)))
      : [];
    if (ids.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Pilih minimal 1 resi untuk dikoreksi.' },
        { status: 400 }
      );
    }

    const patchPayload: Record<string, unknown> = {};
    if (body.channel && ['shopee', 'tiktok', 'lazada', 'reseller'].includes(body.channel)) {
      patchPayload.channel = body.channel;
    }
    if (body.store_name && body.store_name.trim()) {
      patchPayload.store_name = body.store_name.trim();
    }
    if (Object.keys(patchPayload).length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Pilih channel baru atau nama toko baru untuk dikoreksi.' },
        { status: 400 }
      );
    }

    const supabase = getSupabaseAdmin();
    if (!supabase) {
      return NextResponse.json({
        ok: true,
        is_demo: true,
        message: `Mode Demo: ${ids.length} resi dikoreksi.`,
      });
    }

    const linkedOrderNos = new Set<string>();
    for (let i = 0; i < ids.length; i += 200) {
      const chunk = ids.slice(i, i + 200);
      const { data: rows } = await supabase
        .from('shipments')
        .select('order_no')
        .in('id', chunk);
      for (const r of rows ?? []) {
        if (r.order_no) linkedOrderNos.add(String(r.order_no));
      }
      const { error } = await supabase
        .from('shipments')
        .update(patchPayload)
        .in('id', chunk);
      if (error) {
        return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
      }
    }

    const orderNoList = Array.from(linkedOrderNos);
    for (let i = 0; i < orderNoList.length; i += 200) {
      const chunk = orderNoList.slice(i, i + 200);
      await supabase.from('orders').update(patchPayload).in('order_no', chunk);
    }

    await logActivity(auth.user, {
      module: 'resi',
      action: 'owner_bulk_correct',
      target_id: `${ids.length} resi`,
      summary: `Koreksi Owner pada ${ids.length} resi (${orderNoList.length} pesanan terkait): ${Object.entries(patchPayload)
        .map(([k, v]) => `${k}=${v}`)
        .join(', ')}${body.reason ? ` — ${body.reason}` : ''}`,
      metadata: { count: ids.length, orders_updated: orderNoList.length, patch: patchPayload },
    });

    return NextResponse.json({
      ok: true,
      updated_shipments: ids.length,
      updated_orders: orderNoList.length,
      message: `Koreksi berhasil! ${ids.length} resi${orderNoList.length > 0 ? ` & ${orderNoList.length} data pesanan terkait` : ''} diperbarui.`,
    });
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

    const { data: updatedShip, error } = await supabase
      .from('shipments')
      .update(updateFields)
      .eq('id', body.shipment_id)
      .select('order_no')
      .maybeSingle();

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    // Sinkronkan status ke tabel orders (ambil order_no dari body atau dari row shipments di DB!)
    const resolvedOrderNo = String(body.order_no || updatedShip?.order_no || '').trim();
    if (resolvedOrderNo && body.delivery_status) {
      const mappedOrderStatus =
        body.delivery_status === 'cancelled'
          ? 'cancelled'
          : body.delivery_status === 'returned'
            ? 'returned'
            : 'completed';
      await supabase
        .from('orders')
        .update({ status: mappedOrderStatus })
        .eq('order_no', resolvedOrderNo);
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
  const isAlreadyOfficeScanned =
    existing.arrival_status === 'sudah_datang' && existing.office_scanned !== false;

  if (body.arrival_status) {
    // ATURAN KETAT: Status 'sudah_datang' (Diterima) WAJIB melalui scan manual resi di kantor!
    if (body.arrival_status === 'sudah_datang' && !isAlreadyOfficeScanned) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Status DITERIMA tidak bisa diubah langsung dari tombol. Wajib validasi melalui Scan Manual Resi di Kantor!',
        },
        { status: 400 }
      );
    }
    updates.arrival_status = body.arrival_status;
  }
  if (body.unboxing_note !== undefined) {
    updates.unboxing_note = body.unboxing_note;
  }
  if (body.status) {
    // ATURAN KETAT: Approval Valid & Restock / Valid Rusak WAJIB sudah melewati scan fisik kantor!
    if (
      (body.status === 'valid_restock' || body.status === 'valid_damaged') &&
      !isAlreadyOfficeScanned
    ) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Tidak bisa approve/restock! Paket belum divalidasi hasil scan fisik manual di kantor. Scan barcode resi terlebih dahulu.',
        },
        { status: 400 }
      );
    }
    updates.status = body.status;
    updates.validated_by = body.received_by || auth.user.full_name || 'Admin Gudang';
    updates.validated_at = new Date().toISOString();
  }

  // Kunci proteksi anti-double-restock: retur yang SUDAH valid_restock tidak boleh dibalikkan statusnya!
  if (body.status && existing.status === 'valid_restock' && body.status !== 'valid_restock') {
    return NextResponse.json(
      { ok: false, error: 'Retur ini sudah pernah di-restock ke gudang dan terkunci permanen untuk mencegah double-restock.' },
      { status: 409 }
    );
  }

  // Atomic guard pada valid_restock agar klik ganda tidak pernah menggandakan restock stok gudang!
  let updQuery = supabase
    .from('returns')
    .update(updates)
    .eq('id', body.return_id);
  if (body.status === 'valid_restock') {
    updQuery = updQuery.neq('status', 'valid_restock');
  }

  const { data: updatedRetRows, error: updErr } = await updQuery.select('id');

  if (updErr) {
    return NextResponse.json({ ok: false, error: updErr.message }, { status: 500 });
  }
  if (body.status === 'valid_restock' && (!updatedRetRows || updatedRetRows.length === 0)) {
    return NextResponse.json(
      { ok: false, error: 'Retur ini sudah pernah di-restock ke gudang.' },
      { status: 409 }
    );
  }

  if (existing.status !== 'valid_restock' && body.status === 'valid_restock') {
    const refIds = Array.from(
      new Set(
        [String(existing.return_no || ''), String(existing.order_no || ''), String(existing.original_tracking_no || '')].filter(
          (x) => x && !x.startsWith('SCAN-')
        )
      )
    );
    let alreadyRestocked = false;
    if (refIds.length > 0) {
      const { data: prevMvs } = await supabase
        .from('inventory_movements')
        .select('id')
        .in('reference_id', refIds)
        .in('reference_type', ['return', 'cancel_scan', 'webhook_cancel_auto'])
        .gt('qty_change', 0)
        .limit(1);
      alreadyRestocked = Boolean(prevMvs && prevMvs.length > 0);
    }

    if (!alreadyRestocked) {
      let restockItems: Array<{ variant_id: string; sku: string; qty: number }> = [];
      if (existing.order_no && !String(existing.order_no).startsWith('SCAN-')) {
        const { data: ordRow } = await supabase
          .from('orders')
          .select('id')
          .eq('order_no', String(existing.order_no))
          .maybeSingle();
        if (ordRow?.id) {
          const { data: oiRows } = await supabase
            .from('order_items')
            .select('variant_id, sku, qty')
            .eq('order_id', ordRow.id);
          restockItems = (oiRows ?? [])
            .filter((it) => Boolean(it.variant_id))
            .map((it) => ({
              variant_id: String(it.variant_id),
              sku: String(it.sku || 'UNKNOWN'),
              qty: Math.max(1, Number(it.qty || 1)),
            }));
        }
      }
      if (restockItems.length === 0 && existing.variant_id) {
        restockItems = [
          {
            variant_id: String(existing.variant_id),
            sku: String(existing.sku || 'UNKNOWN'),
            qty: Math.max(1, Number(existing.qty || 1)),
          },
        ];
      }
      if (restockItems.length > 0) {
        const movRows = restockItems.map((it) => ({
          variant_id: it.variant_id,
          movement_type: 'return_restock',
          qty_change: it.qty,
          reference_type: 'return',
          reference_id: existing.return_no,
          notes: `Restock otomatis retur valid ${existing.return_no} (${it.sku})`,
          created_by: body.received_by || auth.user.full_name || 'Admin Gudang',
        }));
        const { error: mvErr } = await supabase.from('inventory_movements').insert(movRows);
        if (mvErr) {
          return NextResponse.json(
            { ok: false, error: `Status diperbarui tapi gagal tambah stok: ${mvErr.message}` },
            { status: 500 }
          );
        }
        const capturedVariantIds = Array.from(new Set(restockItems.map((it) => it.variant_id)));
        after(async () => {
          try {
            await triggerAutoStockSyncSafe(supabase, {
              variantIds: capturedVariantIds,
              triggerSource: 'resi_return_restock',
            });
          } catch (err) {
            console.error('[api/resi:patch:after:stock_sync]', err);
          }
        });
      }
    }
  }

  after(async () => {
    try {
      await logActivity(auth.user, {
        module: 'retur',
        action: body.status ? `validate_${body.status}` : `arrival_${body.arrival_status}`,
        target_id: existing.return_tracking_no || existing.return_no,
        summary: `Update retur ${existing.return_no} (${existing.order_no}): ${body.status || body.arrival_status}`,
        metadata: { return_id: body.return_id, status: body.status, arrival_status: body.arrival_status },
      });
    } catch (err) {
      console.error('[api/resi:patch:after:log]', err);
    }
  });

  return NextResponse.json({
    ok: true,
    message:
      body.status === 'valid_restock'
        ? 'Retur valid & stok otomatis dikembalikan ke gudang!'
        : 'Status retur berhasil diperbarui.',
  });
}

// ============================================================================
// FITUR KOREKSI KHUSUS OWNER: Hapus Resi / Hapus Pesanan Terkait (+ Pulihkan Stok)
// ============================================================================
export async function DELETE(req: NextRequest) {
  // STRICT OWNER-ONLY: Tanpa parameter permission ke-2 sehingga HANYA role 'owner' yang diizinkan
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;
  invalidateServerCache();

  let body: {
    shipment_id?: string;
    shipment_ids?: string[];
    order_no?: string;
    delete_order?: boolean;
    return_id?: string;
    reason?: string;
  } = {};

  try {
    const text = await req.text();
    if (text.trim()) {
      body = JSON.parse(text);
    }
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload JSON tidak valid.' }, { status: 400 });
  }

  const sp = req.nextUrl.searchParams;
  const shipmentIds = Array.from(
    new Set(
      [
        ...(Array.isArray(body.shipment_ids) ? body.shipment_ids : []),
        body.shipment_id,
        sp.get('shipment_id') || undefined,
      ].filter((x): x is string => Boolean(x && String(x).trim()))
    )
  );
  const returnId = body.return_id || sp.get('return_id') || '';
  const directOrderNo = (body.order_no || sp.get('order_no') || '').trim();
  const deleteOrder =
    body.delete_order === true || sp.get('delete_order') === 'true' || Boolean(directOrderNo);
  const reason = String(body.reason || '').trim();

  if (shipmentIds.length === 0 && !returnId && !directOrderNo) {
    return NextResponse.json(
      { ok: false, error: 'Pilih minimal 1 resi, pesanan, atau retur untuk dihapus.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Koreksi penghapusan berhasil disimulasikan.',
    });
  }

  // Opsi A: Hapus 1 baris retur (koreksi Owner)
  if (returnId) {
    const { data: retRow } = await supabase
      .from('returns')
      .select('id, return_no, return_tracking_no, order_no')
      .eq('id', returnId)
      .maybeSingle();

    const { error } = await supabase.from('returns').delete().eq('id', returnId);
    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    await logActivity(auth.user, {
      module: 'retur',
      action: 'owner_delete_return',
      target_id: retRow?.return_tracking_no || retRow?.return_no || returnId,
      summary: `Koreksi Owner: Hapus data retur ${retRow?.return_no || returnId}${reason ? ` — Alasan: ${reason}` : ''}`,
      metadata: { return_id: returnId, reason: reason || null },
    });

    return NextResponse.json({
      ok: true,
      message: `Data retur ${retRow?.return_no || ''} berhasil dihapus (Koreksi Owner).`,
    });
  }

  // Opsi B: Hapus Resi (1 atau massal) + opsional Hapus Data Pesanan terkait & Pulihkan Stok
  const orderNosToDelete = new Set<string>();
  const deletedTrackings: string[] = [];

  if (directOrderNo) {
    orderNosToDelete.add(directOrderNo);
  }

  if (shipmentIds.length > 0) {
    for (let i = 0; i < shipmentIds.length; i += 200) {
      const chunk = shipmentIds.slice(i, i + 200);
      const { data: rows } = await supabase
        .from('shipments')
        .select('id, tracking_no, order_no')
        .in('id', chunk);
      for (const r of (rows ?? []) as Array<{ tracking_no?: string; order_no?: string | null }>) {
        if (r.tracking_no) deletedTrackings.push(String(r.tracking_no));
        if (deleteOrder && r.order_no) {
          orderNosToDelete.add(String(r.order_no));
        }
      }
      const { error: delShpErr } = await supabase
        .from('shipments')
        .delete()
        .in('id', chunk);
      if (delShpErr) {
        return NextResponse.json({ ok: false, error: delShpErr.message }, { status: 500 });
      }
    }
  } else if (directOrderNo) {
    // Jika menghapus langsung berdasarkan order_no, hapus juga shipments yang terhubung
    const { data: shpByOrd } = await supabase
      .from('shipments')
      .select('id, tracking_no')
      .eq('order_no', directOrderNo);
    for (const s of (shpByOrd ?? []) as Array<{ tracking_no?: string }>) {
      if (s.tracking_no) deletedTrackings.push(String(s.tracking_no));
    }
    await supabase.from('shipments').delete().eq('order_no', directOrderNo);
  }

  let deletedOrdersCount = 0;
  let restoredStockPcs = 0;

  if (deleteOrder && orderNosToDelete.size > 0) {
    const orderNoList = Array.from(orderNosToDelete);

    // 1. Cek status order & retur yang SUDAH pernah mengembalikan stok agar hapus order batal/retur TIDAK double-restore stok!
    for (let i = 0; i < orderNoList.length; i += 100) {
      const chunk = orderNoList.slice(i, i + 100);
      const [ordMetaRes, restockedRetRes] = await Promise.all([
        supabase
          .from('orders')
          .select('order_no, status')
          .in('order_no', chunk),
        supabase
          .from('returns')
          .select('order_no')
          .in('order_no', chunk)
          .eq('status', 'valid_restock'),
      ]);

      const skipRestoreOrders = new Set<string>();
      for (const o of (ordMetaRes.data ?? []) as Array<{ order_no: string; status: string }>) {
        if (o.status === 'cancelled') skipRestoreOrders.add(o.order_no);
      }
      for (const r of (restockedRetRes.data ?? []) as Array<{ order_no: string }>) {
        if (r.order_no) skipRestoreOrders.add(r.order_no);
      }

      const { data: mvs } = await supabase
        .from('inventory_movements')
        .select('id, variant_id, qty_change, reference_id')
        .in('reference_id', chunk)
        .lt('qty_change', 0);

      const restoreByVariant = new Map<string, number>();
      const mvIdsToDelete: string[] = [];
      for (const m of (mvs ?? []) as Array<{
        id: string;
        variant_id: string;
        qty_change: number;
        reference_id: string;
      }>) {
        const add = Math.abs(Number(m.qty_change || 0));
        if (
          add > 0 &&
          m.variant_id &&
          !skipRestoreOrders.has(String(m.reference_id || ''))
        ) {
          restoreByVariant.set(m.variant_id, (restoreByVariant.get(m.variant_id) || 0) + add);
          restoredStockPcs += add;
        }
        mvIdsToDelete.push(m.id);
      }

      if (restoreByVariant.size > 0) {
        const vids = Array.from(restoreByVariant.keys());
        const { data: vRows } = await supabase
          .from('product_variants')
          .select('id, stock_qty')
          .in('id', vids);
        for (const v of (vRows ?? []) as Array<{ id: string; stock_qty: number }>) {
          const add = restoreByVariant.get(v.id) || 0;
          if (add > 0) {
            await supabase
              .from('product_variants')
              .update({
                stock_qty: Number(v.stock_qty || 0) + add,
                updated_at: new Date().toISOString(),
              })
              .eq('id', v.id);
          }
        }
      }

      if (mvIdsToDelete.length > 0) {
        await supabase.from('inventory_movements').delete().in('id', mvIdsToDelete);
      }

      // 2. Hapus orders (order_items ikut terhapus via ON DELETE CASCADE)
      const { data: deletedOrds, error: delOrdErr } = await supabase
        .from('orders')
        .delete()
        .in('order_no', chunk)
        .select('id');
      if (delOrdErr) {
        return NextResponse.json({ ok: false, error: delOrdErr.message }, { status: 500 });
      }
      deletedOrdersCount += (deletedOrds ?? []).length;
    }
  }

  await logActivity(auth.user, {
    module: 'resi',
    action: deleteOrder ? 'owner_delete_resi_and_order' : 'owner_delete_resi',
    target_id:
      deletedTrackings.length === 1
        ? deletedTrackings[0]
        : `${deletedTrackings.length} resi`,
    summary: `Koreksi Owner: Hapus ${deletedTrackings.length} resi${deletedOrdersCount > 0 ? ` & ${deletedOrdersCount} pesanan (+${restoredStockPcs} pcs stok dipulihkan)` : ''}${reason ? ` — Alasan: ${reason}` : ''}`,
    metadata: {
      deleted_trackings_count: deletedTrackings.length,
      sample_trackings: deletedTrackings.slice(0, 10),
      deleted_orders_count: deletedOrdersCount,
      restored_stock_pcs: restoredStockPcs,
      reason: reason || null,
    },
  });

  return NextResponse.json({
    ok: true,
    deleted_shipments: deletedTrackings.length,
    deleted_orders: deletedOrdersCount,
    restored_stock_pcs: restoredStockPcs,
    message: `Koreksi Owner berhasil: ${deletedTrackings.length} resi dihapus${deletedOrdersCount > 0 ? `, ${deletedOrdersCount} pesanan terkait dihapus` : ''}${restoredStockPcs > 0 ? ` (+${restoredStockPcs} pcs stok dipulihkan)` : ''}.`,
  });
}
