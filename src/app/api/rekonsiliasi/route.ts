import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'viewer', 'admin_gudang', 'admin_cs', 'admin_keuangan'], 'rekonsiliasi');
  if (auth.errorResponse) return auth.errorResponse;

  const sp = req.nextUrl.searchParams;
  const channel = (sp.get('channel') || 'all').trim().toLowerCase();
  const store = (sp.get('store') || 'all').trim();
  const syncFilter = (sp.get('sync_filter') || 'all').trim();
  const search = (sp.get('search') || '').trim().toLowerCase();

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      kpi: {
        total_batches: 0,
        total_settled_amount: 0,
        total_ads_pushed: 0,
        open_negative_alerts: 0,
        open_negative_amount: 0,
        shipped_total: 0,
        shipped_paid: 0,
        shipped_unpaid: 0,
        shipped_cancelled: 0,
        shipped_negative: 0,
      },
      stores: ['SAPAPA'],
      batches: [],
      alerts: [],
      adjustments: [],
      sync_rows: [],
    });
  }

  try {
    const baseData = await getOrComputeCached(
      `rekonsiliasi:${channel}:${store}`,
      45_000,
      async () => {
        let batchQuery = supabase
          .from('settlement_batches')
          .select('*')
          .order('period_end', { ascending: false })
          .order('created_at', { ascending: false })
          .limit(50);
        if (channel !== 'all') batchQuery = batchQuery.eq('channel', channel);
        if (store !== 'all') batchQuery = batchQuery.eq('store_name', store);

        const alertPromise = fetchAllRows<Record<string, unknown>>(
          (from, to) => {
            let q = supabase
              .from('settlement_items')
              .select('*')
              .eq('needs_action', true)
              .order('action_status', { ascending: true })
              .order('settlement_amount', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to);
            if (channel !== 'all') q = q.eq('channel', channel);
            if (store !== 'all') q = q.eq('store_name', store);
            return q;
          },
          { pageSize: 1000, maxRows: 10000, initialParallel: true }
        );

        let adjQuery = supabase
          .from('settlement_items')
          .select('*')
          .in('category', ['adjustment', 'negative_refund'])
          .order('transaction_date', { ascending: false })
          .limit(500);
        if (channel !== 'all') adjQuery = adjQuery.eq('channel', channel);
        if (store !== 'all') adjQuery = adjQuery.eq('store_name', store);

        const shpPromise = fetchAllRows<Record<string, unknown>>(
          (from, to) => {
            let q = supabase
              .from('shipments')
              .select(
                'id, tracking_no, order_no, channel, store_name, courier, shipped_at, delivery_status, settlement_status, settled_amount, settled_at, settlement_note'
              )
              .order('shipped_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to);
            if (channel !== 'all') q = q.eq('channel', channel);
            if (store !== 'all') q = q.eq('store_name', store);
            return q;
          },
          { pageSize: 1000, maxRows: 50000, initialParallel: true }
        );

        const [batchRes, alertRes, adjRes, shpRes, allStoresBatch, allStoresShp, mpStores] =
          await Promise.all([
            batchQuery,
            alertPromise,
            adjQuery,
            shpPromise,
            supabase.from('settlement_batches').select('store_name'),
            supabase.from('shipments').select('store_name').order('shipped_at', { ascending: false }).limit(1000),
            supabase.from('marketplace_stores').select('store_name').not('store_name', 'is', null),
          ]);

        return {
          batchRes,
          alertRes,
          adjRes,
          shpRes,
          allStoresBatch: {
            data: [...(allStoresBatch.data ?? []), ...(mpStores.data ?? [])],
          },
          allStoresShp,
        };
      }
    );

    const { batchRes, alertRes, adjRes, shpRes, allStoresBatch, allStoresShp } = baseData;

    if (batchRes.error) {
      return NextResponse.json({
        ok: false,
        needs_migration: true,
        error: `Tabel rekonsiliasi belum dimigrasi di Supabase (${batchRes.error.message}). Jalankan migration_weekly_settlement.sql terlebih dahulu.`,
      });
    }

    const batches = batchRes.data ?? [];
    let alerts = alertRes.data ?? [];
    let adjustments = adjRes.data ?? [];
    const shipments = shpRes.data ?? [];

    if (search) {
      alerts = alerts.filter(
        (a) =>
          String(a.order_no || '').toLowerCase().includes(search) ||
          String(a.description || '').toLowerCase().includes(search) ||
          String(a.reason_detail || '').toLowerCase().includes(search)
      );
      adjustments = adjustments.filter(
        (a) =>
          String(a.order_no || '').toLowerCase().includes(search) ||
          String(a.description || '').toLowerCase().includes(search) ||
          String(a.reason_detail || '').toLowerCase().includes(search)
      );
    }

    // Build Sync Rows from Shipments
    let syncRows = shipments.map((s) => {
      const st = String(s.settlement_status || 'unpaid');
      return {
        id: s.id,
        order_no: s.order_no || '-',
        tracking_no: s.tracking_no,
        channel: s.channel,
        store_name: s.store_name || 'SAPAPA',
        courier: s.courier,
        shipped_at: s.shipped_at,
        delivery_status: s.delivery_status,
        settlement_status: st,
        settled_amount: Number(s.settled_amount || 0),
        settled_at: s.settled_at,
        settlement_note: s.settlement_note || '',
      };
    });

    const shippedTotal = syncRows.length;
    const shippedPaid = syncRows.filter((r) => r.settlement_status === 'settled').length;
    const shippedUnpaid = syncRows.filter((r) => r.settlement_status === 'unpaid').length;
    const shippedCancelled = syncRows.filter(
      (r) => r.settlement_status === 'cancelled_zero'
    ).length;
    const shippedNegative = syncRows.filter(
      (r) =>
        r.settlement_status === 'negative_alert' ||
        r.settlement_status === 'negative_refund'
    ).length;

    if (syncFilter === 'paid') {
      syncRows = syncRows.filter((r) => r.settlement_status === 'settled');
    } else if (syncFilter === 'unpaid') {
      syncRows = syncRows.filter((r) => r.settlement_status === 'unpaid');
    } else if (syncFilter === 'cancelled') {
      syncRows = syncRows.filter((r) => r.settlement_status === 'cancelled_zero');
    } else if (syncFilter === 'negative') {
      syncRows = syncRows.filter(
        (r) =>
          r.settlement_status === 'negative_alert' ||
          r.settlement_status === 'negative_refund'
      );
    }

    if (search) {
      syncRows = syncRows.filter(
        (r) =>
          String(r.order_no || '').toLowerCase().includes(search) ||
          String(r.tracking_no || '').toLowerCase().includes(search) ||
          String(r.store_name || '').toLowerCase().includes(search) ||
          String(r.settlement_note || '').toLowerCase().includes(search)
      );
    }

    const openAlerts = (alertRes.data ?? []).filter(
      (a) => a.action_status !== 'resolved'
    );
    const openNegativeAmount = openAlerts.reduce(
      (sum, a) => sum + Number(a.settlement_amount || 0),
      0
    );

    const totalSettledAmount = batches.reduce(
      (s, b) => s + Number(b.total_settled_amount || 0),
      0
    );
    const totalAdsPushed = batches.reduce(
      (s, b) => s + Number(b.total_ads_amount || 0),
      0
    );

    const storeSet = new Set<string>(['SAPAPA']);
    for (const r of allStoresBatch.data ?? []) {
      if (r.store_name) storeSet.add(String(r.store_name));
    }
    for (const r of allStoresShp.data ?? []) {
      if (r.store_name) storeSet.add(String(r.store_name));
    }

    return NextResponse.json({
      ok: true,
      kpi: {
        total_batches: batches.length,
        total_settled_amount: totalSettledAmount,
        total_ads_pushed: totalAdsPushed,
        open_negative_alerts: openAlerts.length,
        open_negative_amount: openNegativeAmount,
        shipped_total: shippedTotal,
        shipped_paid: shippedPaid,
        shipped_unpaid: shippedUnpaid,
        shipped_cancelled: shippedCancelled,
        shipped_negative: shippedNegative,
      },
      stores: Array.from(storeSet).sort(),
      batches,
      alerts,
      adjustments,
      sync_rows: syncRows,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Gagal memuat data rekonsiliasi.',
      },
      { status: 500 }
    );
  }
}

export async function PATCH(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs', 'admin_keuangan'], 'rekonsiliasi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, is_demo: true });
  }

  let body: {
    id?: string;
    action_status?: 'open' | 'investigating' | 'disputed' | 'resolved';
    action_note?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  if (!body.id || !body.action_status) {
    return NextResponse.json(
      { ok: false, error: 'id dan action_status wajib diisi.' },
      { status: 400 }
    );
  }

  const { error } = await supabase
    .from('settlement_items')
    .update({
      action_status: body.action_status,
      action_note: body.action_note ?? null,
      updated_at: new Date().toISOString(),
    })
    .eq('id', body.id);

  if (error) {
    return NextResponse.json(
      { ok: false, error: error.message },
      { status: 500 }
    );
  }

  invalidateServerCache('rekonsiliasi:');
  invalidateServerCache('dashboard-insights:');
  return NextResponse.json({ ok: true });
}
