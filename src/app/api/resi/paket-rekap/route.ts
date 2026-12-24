import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { logActivity } from '@/lib/activity-logger';
import { getTodayDateWIB } from '@/lib/format';
import {
  detectCourier,
  mapCourierToTotalPaketBucket,
  TOTAL_PAKET_COURIER_COLUMNS,
  TotalPaketCourierKey,
} from '@/lib/courier-detector';
import { isMissingTableError } from '@/lib/marketplace-connectors';
import { canonicalizeTrackingForCourier } from '@/lib/tracking-utils';
import { Channel } from '@/lib/types';

export const maxDuration = 60;

function emptyCounts(): Record<TotalPaketCourierKey, number> {
  return {
    spx: 0,
    jnt: 0,
    ninja: 0,
    jne: 0,
    pos: 0,
    lazada: 0,
    cargo: 0,
    wahana: 0,
    gtl: 0,
    sicepat_anteraja: 0,
    instant: 0,
    lainnya: 0,
  };
}

function toWibDateStr(iso: unknown): string {
  if (!iso) return '';
  const s = String(iso);
  if (/^\d{4}-\d{2}-\d{2}$/.test(s)) return s;
  const ms = new Date(s).getTime();
  if (Number.isNaN(ms)) return s.slice(0, 10);
  return new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

function shiftDate(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'viewer', 'admin_gudang', 'admin_cs', 'admin_keuangan', 'staff_packing', 'admin_toko'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;

  const today = getTodayDateWIB();
  const sp = req.nextUrl.searchParams;
  const monthParam = /^\d{4}-\d{2}$/.test(sp.get('month') || '')
    ? (sp.get('month') as string)
    : today.slice(0, 7);
  const selectedDate = /^\d{4}-\d{2}-\d{2}$/.test(sp.get('date') || '')
    ? (sp.get('date') as string)
    : today;
  const yearStr = monthParam.slice(0, 4);
  const yearStart = `${yearStr}-01-01`;
  const yearEnd = `${yearStr}-12-31`;
  const monthStart = `${monthParam}-01`;
  const [yrNum, moNum] = monthParam.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(yrNum, moNum, 0)).getUTCDate();
  const monthEnd = `${monthParam}-${String(daysInMonth).padStart(2, '0')}`;

  const yesterday = shiftDate(today, -1);
  const last7Start = shiftDate(today, -6);

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      month: monthParam,
      selected_date: selectedDate,
      today,
      courier_columns: TOTAL_PAKET_COURIER_COLUMNS,
      periods: {
        selected: { date: selectedDate, packages: 0, pcs: 0 },
        today: { date: today, packages: 0, pcs: 0 },
        yesterday: { date: yesterday, packages: 0, pcs: 0 },
        last_7_days: { from: last7Start, to: today, packages: 0, pcs: 0 },
        this_month: { from: monthStart, to: monthEnd, packages: 0, pcs: 0 },
      },
      missing_tracking_orders: 0,
      pending_unshipped_packages: 0,
      by_marketplace: [],
      by_courier: [],
      daily_calendar: [],
      month_totals: { counts: emptyCounts(), total_paket: 0 },
      monthly_trend: Array.from({ length: 12 }, (_, i) => ({
        month: `${yearStr}-${String(i + 1).padStart(2, '0')}`,
        total_paket: 0,
        live_shipments: 0,
        history_recap: 0,
      })),
    });
  }

  // Perluas window order 14 hari mundur agar paket awal bulan (order tgl 29-31 bulan lalu) tetap punya qty pcs akurat!
  const baseOrderStart = last7Start < monthStart ? last7Start : monthStart;
  const orderFetchStart = shiftDate(baseOrderStart, -14);
  const orderFetchEnd = today > monthEnd ? today : monthEnd;
  // Lintas tahun (1-7 Jan): pastikan shipment & recap mengambil sampai last7Start (akhir Des tahun sebelumnya)!
  const shipFetchStart = last7Start < yearStart ? last7Start : yearStart;

  const { shipRes, ordersMonthRes, historyRes } = await getOrComputeCached(
    `paket-rekap:${shipFetchStart}:${yearEnd}:${orderFetchStart}:${orderFetchEnd}`,
    120_000,
    async () => {
      const [sRes, oRes, hRes] = await Promise.all([
        fetchAllRows<{
          id: string;
          tracking_no: string;
          order_no: string | null;
          channel: string;
          courier: string;
          shipped_at: string;
          delivery_status: string;
        }>(
          (from, to) =>
            supabase
              .from('shipments')
              .select('id, tracking_no, order_no, channel, courier, shipped_at, delivery_status')
              .or(`shipped_at.gte.${shipFetchStart}T00:00:00+07:00,delivery_status.eq.pending_scan`)
              .lte('shipped_at', `${yearEnd}T23:59:59.999+07:00`)
              .neq('delivery_status', 'cancelled')
              .order('shipped_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to),
          { pageSize: 1000, maxRows: 100000, concurrency: 4 }
        ),
        fetchAllRows<{
          id: string;
          order_no: string;
          order_date: string;
          channel: string;
          status: string;
          order_items?: Array<{ qty: number }> | null;
        }>(
          (from, to) =>
            supabase
              .from('orders')
              .select('id, order_no, order_date, channel, status, order_items(qty)')
              .gte('order_date', orderFetchStart)
              .lte('order_date', orderFetchEnd)
              .order('order_date', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to),
          { pageSize: 1000, maxRows: 50000, concurrency: 4 }
        ),
        supabase
          .from('daily_package_recaps')
          .select('*')
          .gte('recap_date', shipFetchStart)
          .lte('recap_date', yearEnd),
      ]);
      return { shipRes: sRes, ordersMonthRes: oRes, historyRes: hRes };
    }
  );

  const cancelledOrderNoSet = new Set<string>();
  const ordersWide: typeof ordersMonthRes.data = [];
  for (const o of ordersMonthRes.data ?? []) {
    if (o.status === 'cancelled') {
      cancelledOrderNoSet.add(o.order_no.trim());
    } else {
      ordersWide.push(o);
    }
  }
  const allActiveShipments = (shipRes.data ?? []).filter(
    (s) => !(s.order_no && cancelledOrderNoSet.has(s.order_no.trim()))
  );
  // HANYA hitung paket yang benar-benar sudah dikirim / dipickup / selesai / retur (BUKAN `pending_scan` yang masih menunggu packing/pickup!)
  const shipments = allActiveShipments.filter(
    (s) =>
      s.delivery_status === 'shipped' ||
      s.delivery_status === 'delivered' ||
      s.delivery_status === 'returned'
  );
  const pendingScanShipments = allActiveShipments.filter(
    (s) => s.delivery_status === 'pending_scan'
  );
  const ordersMonth = ordersWide.filter(
    (o) => o.order_date >= monthStart && o.order_date <= monthEnd
  );
  const historyRows =
    historyRes.error && isMissingTableError(historyRes.error)
      ? []
      : ((historyRes.data ?? []) as Array<{
          recap_date: string;
          courier_counts?: Record<string, number> | null;
          total_paket?: number;
        }>);

  // Map qty per order_no untuk hitung Pcs (mencakup bulan ini + 7 hari terakhir lintas bulan)
  const orderQtyMap = new Map<string, number>();
  for (const ord of ordersWide) {
    const pcs = Array.isArray(ord.order_items)
      ? ord.order_items.reduce((s, it) => s + Number(it.qty || 0), 0)
      : 1;
    orderQtyMap.set(ord.order_no, Math.max(1, pcs));
  }

  // Hitung order bulan ini yang belum punya resi sama sekali di shipments (termasuk pending_scan sudah punya resi)
  const trackedOrderNos = new Set<string>();
  for (const s of allActiveShipments) {
    if (s.order_no) trackedOrderNos.add(s.order_no.trim());
  }
  const missingTrackingOrders = ordersMonth.filter(
    (o) => !trackedOrderNos.has(o.order_no.trim())
  ).length;
  const pendingUnshippedPackages = pendingScanShipments.length;

  // Map live shipments (terkirim aktual) per tanggal -> counts per bucket ekspedisi & unik paket
  const liveByDate = new Map<
    string,
    {
      counts: Record<TotalPaketCourierKey, number>;
      total: number;
      pcs: number;
      uniqueKeys: Set<string>;
      channelCounts: Map<string, { pkg: number; pcs: number }>;
      courierPcs: Record<TotalPaketCourierKey, number>;
    }
  >();
  for (const s of shipments) {
    const d = toWibDateStr(s.shipped_at);
    if (!d) continue;
    let entry = liveByDate.get(d);
    if (!entry) {
      entry = {
        counts: emptyCounts(),
        total: 0,
        pcs: 0,
        uniqueKeys: new Set(),
        channelCounts: new Map(),
        courierPcs: emptyCounts(),
      };
      liveByDate.set(d, entry);
    }
    const uniqKey = (s.order_no || s.tracking_no).trim();
    if (!entry.uniqueKeys.has(uniqKey)) {
      entry.uniqueKeys.add(uniqKey);
      const rawCourier = String(s.courier || '').trim();
      const genericCourier =
        !rawCourier ||
        rawCourier.toLowerCase() === 'lainnya' ||
        rawCourier.toLowerCase() === 'shopee logistics' ||
        rawCourier.toLowerCase().includes('reguler (cashless)');
      const resolvedCourier = genericCourier
        ? detectCourier(s.tracking_no) !== 'Lainnya'
          ? detectCourier(s.tracking_no)
          : rawCourier || 'Lainnya'
        : rawCourier;
      const bucket = mapCourierToTotalPaketBucket(resolvedCourier);
      const pcs = s.order_no ? orderQtyMap.get(s.order_no) ?? 1 : 1;
      const ch = String(s.channel || 'shopee').toLowerCase();
      entry.counts[bucket] += 1;
      entry.courierPcs[bucket] += pcs;
      entry.total += 1;
      entry.pcs += pcs;
      const chPrev = entry.channelCounts.get(ch) || { pkg: 0, pcs: 0 };
      chPrev.pkg += 1;
      chPrev.pcs += pcs;
      entry.channelCounts.set(ch, chPrev);
    }
  }

  const historyByDate = new Map<
    string,
    { counts: Record<TotalPaketCourierKey, number>; total: number }
  >();
  for (const h of historyRows) {
    const d = String(h.recap_date || '').slice(0, 10);
    if (!d) continue;
    const c = emptyCounts();
    const rawC = (h.courier_counts ?? {}) as Record<string, unknown>;
    let sum = 0;
    for (const col of TOTAL_PAKET_COURIER_COLUMNS) {
      const n = Math.max(0, Math.round(Number(rawC[col.key] || 0)));
      c[col.key] = n;
      sum += n;
    }
    historyByDate.set(d, { counts: c, total: Math.max(sum, Number(h.total_paket || 0)) });
  }

  // Gabungkan Kalender Harian 1..daysInMonth (pakai live jika > 0, fallback history recap jika live 0)
  const dailyCalendar: Array<{
    date: string;
    source: 'live' | 'history' | 'empty';
    counts: Record<TotalPaketCourierKey, number>;
    total_paket: number;
  }> = [];
  const monthTotals = emptyCounts();
  let monthGrandTotal = 0;

  for (let day = 1; day <= daysInMonth; day++) {
    const d = `${monthParam}-${String(day).padStart(2, '0')}`;
    const live = liveByDate.get(d);
    const hist = historyByDate.get(d);
    if (live && live.total > 0) {
      dailyCalendar.push({ date: d, source: 'live', counts: live.counts, total_paket: live.total });
      for (const col of TOTAL_PAKET_COURIER_COLUMNS) monthTotals[col.key] += live.counts[col.key];
      monthGrandTotal += live.total;
    } else if (hist && hist.total > 0) {
      dailyCalendar.push({ date: d, source: 'history', counts: hist.counts, total_paket: hist.total });
      for (const col of TOTAL_PAKET_COURIER_COLUMNS) monthTotals[col.key] += hist.counts[col.key];
      monthGrandTotal += hist.total;
    } else {
      dailyCalendar.push({ date: d, source: 'empty', counts: emptyCounts(), total_paket: 0 });
    }
  }

  // Tren 12 bulan untuk tahun terpilih
  const monthlyTrend = Array.from({ length: 12 }, (_, idx) => {
    const mKey = `${yearStr}-${String(idx + 1).padStart(2, '0')}`;
    const lastD = new Date(Date.UTC(Number(yearStr), idx + 1, 0)).getUTCDate();
    let combined = 0;
    let liveSum = 0;
    let histSum = 0;
    for (let d = 1; d <= lastD; d++) {
      const ymd = `${mKey}-${String(d).padStart(2, '0')}`;
      const lv = liveByDate.get(ymd)?.total || 0;
      const hs = historyByDate.get(ymd)?.total || 0;
      liveSum += lv;
      histSum += hs;
      combined += lv > 0 ? lv : hs;
    }
    return {
      month: mKey,
      total_paket: combined,
      live_shipments: liveSum,
      history_recap: histSum,
    };
  });

  // Helper agregasi periode (Selected / Today / Yesterday / 7D / Month)
  const sumPeriod = (fromYmd: string, toYmd: string) => {
    let packages = 0;
    let pcs = 0;
    const cursor = new Date(`${fromYmd}T00:00:00Z`);
    const endDt = new Date(`${toYmd}T00:00:00Z`);
    while (cursor <= endDt) {
      const ymd = cursor.toISOString().slice(0, 10);
      const lv = liveByDate.get(ymd);
      const hs = historyByDate.get(ymd);
      if (lv && lv.total > 0) {
        packages += lv.total;
        pcs += lv.pcs;
      } else if (hs && hs.total > 0) {
        packages += hs.total;
        pcs += hs.total;
      }
      cursor.setUTCDate(cursor.getUTCDate() + 1);
    }
    return { packages, pcs };
  };

  // Breakdown Per Marketplace & Per Ekspedisi (Tanggal Dipilih vs Bulan Ini)
  const channels: Array<{ key: Channel; label: string }> = [
    { key: 'shopee', label: 'Shopee' },
    { key: 'tiktok', label: 'TikTok Shop' },
    { key: 'lazada', label: 'Lazada' },
    { key: 'reseller', label: 'Reseller' },
  ];
  const mpStats = new Map<string, { day_pkg: number; day_pcs: number; month_pkg: number; month_pcs: number }>();
  for (const ch of channels) {
    mpStats.set(ch.key, { day_pkg: 0, day_pcs: 0, month_pkg: 0, month_pcs: 0 });
  }
  const courierStats = new Map<
    TotalPaketCourierKey,
    { day_pkg: number; day_pcs: number; month_pkg: number; month_pcs: number }
  >();
  for (const col of TOTAL_PAKET_COURIER_COLUMNS) {
    courierStats.set(col.key, { day_pkg: 0, day_pcs: 0, month_pkg: 0, month_pcs: 0 });
  }

  // Agregasi Marketplace & Ekspedisi 100% konsisten & ter-deduplikasi dari `dailyCalendar` + `liveByDate`
  for (const row of dailyCalendar) {
    if (row.source === 'live') {
      const lv = liveByDate.get(row.date);
      if (!lv) continue;
      for (const [ch, stats] of lv.channelCounts.entries()) {
        const mRow = mpStats.get(ch);
        if (mRow) {
          mRow.month_pkg += stats.pkg;
          mRow.month_pcs += stats.pcs;
          if (row.date === selectedDate) {
            mRow.day_pkg += stats.pkg;
            mRow.day_pcs += stats.pcs;
          }
        }
      }
      for (const col of TOTAL_PAKET_COURIER_COLUMNS) {
        const pkg = lv.counts[col.key] || 0;
        const pcs = lv.courierPcs[col.key] || 0;
        if (pkg <= 0) continue;
        const cRow = courierStats.get(col.key)!;
        cRow.month_pkg += pkg;
        cRow.month_pcs += pcs;
        if (row.date === selectedDate) {
          cRow.day_pkg += pkg;
          cRow.day_pcs += pcs;
        }
      }
    } else if (row.source === 'history') {
      for (const col of TOTAL_PAKET_COURIER_COLUMNS) {
        const val = row.counts[col.key] || 0;
        if (val <= 0) continue;
        const cRow = courierStats.get(col.key)!;
        cRow.month_pkg += val;
        cRow.month_pcs += val;
        if (row.date === selectedDate) {
          cRow.day_pkg += val;
          cRow.day_pcs += val;
        }
      }
    }
  }

  // Jika selectedDate berada di luar bulan kalender aktif, tetap isi angka day_pkg/day_pcs dari liveByDate!
  const selectedInCalendar = dailyCalendar.some((row) => row.date === selectedDate);
  if (!selectedInCalendar) {
    const lvSel = liveByDate.get(selectedDate);
    if (lvSel) {
      for (const [ch, stats] of lvSel.channelCounts.entries()) {
        const mRow = mpStats.get(ch);
        if (mRow) {
          mRow.day_pkg += stats.pkg;
          mRow.day_pcs += stats.pcs;
        }
      }
      for (const col of TOTAL_PAKET_COURIER_COLUMNS) {
        const pkg = lvSel.counts[col.key] || 0;
        const pcs = lvSel.courierPcs[col.key] || 0;
        if (pkg <= 0) continue;
        const cRow = courierStats.get(col.key)!;
        cRow.day_pkg += pkg;
        cRow.day_pcs += pcs;
      }
    }
  }

  return NextResponse.json({
    ok: true,
    is_demo: false,
    month: monthParam,
    selected_date: selectedDate,
    today,
    courier_columns: TOTAL_PAKET_COURIER_COLUMNS,
    periods: {
      selected: { date: selectedDate, ...sumPeriod(selectedDate, selectedDate) },
      today: { date: today, ...sumPeriod(today, today) },
      yesterday: { date: yesterday, ...sumPeriod(yesterday, yesterday) },
      last_7_days: { from: last7Start, to: today, ...sumPeriod(last7Start, today) },
      this_month: { from: monthStart, to: monthEnd, ...sumPeriod(monthStart, monthEnd) },
    },
    missing_tracking_orders: missingTrackingOrders,
    pending_unshipped_packages: pendingUnshippedPackages,
    by_marketplace: channels.map((ch) => ({
      channel: ch.key,
      label: ch.label,
      ...(mpStats.get(ch.key) || { day_pkg: 0, day_pcs: 0, month_pkg: 0, month_pcs: 0 }),
    })),
    by_courier: TOTAL_PAKET_COURIER_COLUMNS.map((col) => ({
      key: col.key,
      label: col.label,
      ...(courierStats.get(col.key) || { day_pkg: 0, day_pcs: 0, month_pkg: 0, month_pcs: 0 }),
    })),
    daily_calendar: dailyCalendar,
    month_totals: { counts: monthTotals, total_paket: monthGrandTotal },
    monthly_trend: monthlyTrend,
    history_table_ready: !historyRes.error,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'staff_packing', 'admin_toko'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;
  invalidateServerCache('paket-rekap:');
  invalidateServerCache('resi:');

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    action?: 'import_weekly_resi_sheet' | 'import_total_paket_history';
    rows?: Array<Record<string, unknown>>;
    store_name?: string;
  };

  if (body.action === 'import_weekly_resi_sheet') {
    const rawRows = Array.isArray(body.rows) ? body.rows : [];
    if (rawRows.length === 0) {
      return NextResponse.json({ ok: false, error: 'Tidak ada baris resi untuk diimpor.' }, { status: 400 });
    }
    const storeName = String(body.store_name || 'SAPAPA').trim() || 'SAPAPA';

    // Deduplikasi & normalisasi
    const dedupMap = new Map<
      string,
      {
        tracking_no: string;
        channel: Channel;
        courier: string;
        shipped_at: string;
        delivery_status: string;
        scanned_by: string;
        store_name: string;
        notes: string;
      }
    >();

    for (const r of rawRows) {
      const tn = canonicalizeTrackingForCourier(String(r.tracking_no || ''));
      if (!tn || tn.length < 6) continue;
      const dt = /^\d{4}-\d{2}-\d{2}$/.test(String(r.shipped_date || ''))
        ? String(r.shipped_date)
        : getTodayDateWIB();
      const chRaw = String(r.channel || '').toLowerCase();
      const channel: Channel =
        chRaw === 'shopee' || chRaw === 'tiktok' || chRaw === 'lazada' || chRaw === 'reseller'
          ? chRaw
          : tn.startsWith('SPX') || tn.startsWith('SHPE')
            ? 'shopee'
            : 'tiktok';
      const courier = String(r.courier || '').trim() || detectCourier(tn);
      dedupMap.set(tn, {
        tracking_no: tn,
        channel,
        courier,
        shipped_at: `${dt}T12:00:00+07:00`,
        delivery_status: 'shipped',
        scanned_by: auth.user.full_name || 'Import Sheet Resi',
        store_name: storeName,
        notes: `Import Sheet Resi Mingguan (${dt})`,
      });
    }

    const toInsert = Array.from(dedupMap.values());
    let inserted = 0;
    let skipped = 0;
    const CHUNK = 200;

    for (let i = 0; i < toInsert.length; i += CHUNK) {
      const slice = toInsert.slice(i, i + CHUNK);
      const tns = slice.map((x) => x.tracking_no);
      const { data: existing } = await supabase
        .from('shipments')
        .select('tracking_no')
        .in('tracking_no', tns);
      const existSet = new Set((existing ?? []).map((e) => String(e.tracking_no).toUpperCase()));
      const fresh = slice.filter((x) => !existSet.has(x.tracking_no.toUpperCase()));
      skipped += slice.length - fresh.length;
      if (fresh.length > 0) {
        const { error } = await supabase.from('shipments').insert(fresh);
        if (!error) inserted += fresh.length;
      }
    }

    await logActivity(auth.user, {
      module: 'resi',
      action: 'import_weekly_resi_sheet',
      summary: `Impor Sheet Resi Mingguan: ${inserted} resi baru disimpan (${skipped} sudah ada)`,
    });

    return NextResponse.json({
      ok: true,
      inserted,
      skipped,
      total: toInsert.length,
      message: `Impor Sheet Resi selesai: ${inserted} resi baru masuk database (${skipped} sudah ada sebelumnya).`,
    });
  }

  if (body.action === 'import_total_paket_history') {
    const rawRows = Array.isArray(body.rows) ? body.rows : [];
    if (rawRows.length === 0) {
      return NextResponse.json({ ok: false, error: 'Tidak ada data tanggal untuk diimpor.' }, { status: 400 });
    }

    const upsertRows = rawRows
      .filter((r) => /^\d{4}-\d{2}-\d{2}$/.test(String(r.recap_date || '')))
      .map((r) => ({
        recap_date: String(r.recap_date),
        courier_counts: (r.counts ?? {}) as Record<string, number>,
        total_paket: Math.max(0, Math.round(Number(r.total_paket || 0))),
        source: 'sheet_total_paket',
        updated_at: new Date().toISOString(),
      }));

    const { error } = await supabase
      .from('daily_package_recaps')
      .upsert(upsertRows, { onConflict: 'recap_date' });

    if (error) {
      if (isMissingTableError(error)) {
        return NextResponse.json(
          {
            ok: false,
            migration_required: true,
            error:
              'Tabel `daily_package_recaps` belum dibuat. Jalankan migration_sapapa_sheets_parity_v5.sql di Supabase SQL Editor terlebih dahulu.',
          },
          { status: 503 }
        );
      }
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    await logActivity(auth.user, {
      module: 'resi',
      action: 'import_total_paket_history',
      summary: `Impor riwayat Data Total Paket: ${upsertRows.length} hari diperbarui`,
    });

    return NextResponse.json({
      ok: true,
      imported: upsertRows.length,
      message: `Riwayat Data Total Paket berhasil disimpan untuk ${upsertRows.length} hari!`,
    });
  }

  return NextResponse.json({ ok: false, error: 'Action tidak dikenal.' }, { status: 400 });
}
