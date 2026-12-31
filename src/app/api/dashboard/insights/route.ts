import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { getOrComputePersistentCache } from '@/lib/persistent-cache';
import { requirePermission } from '@/lib/auth';
import { getTodayDateWIB } from '@/lib/format';
import { decodeOrderNotesWithFees } from '@/lib/marketplace-fees';
import { DEFAULT_OPS_PACKING_PER_PCS } from '@/lib/margin';
import { applyAdsPpn } from '@/lib/ads-tax';

export const maxDuration = 60;

function isValidDateStr(v: string | null): v is string {
  return Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));
}

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission('dashboard');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner' || auth.user.role === 'viewer';
  const canSeeKonveksi = isOwner || auth.permissions.includes('konveksi');
  const canSeeRekonsiliasi = isOwner || auth.permissions.includes('rekonsiliasi');

  const today = getTodayDateWIB();
  const { searchParams } = new URL(req.url);
  const storeFilter = (searchParams.get('store') || 'all').trim();
  const rawDays = Number(searchParams.get('days') || 14);
  const trendDays = Number.isFinite(rawDays)
    ? Math.min(30, Math.max(7, Math.round(rawDays)))
    : 14;
  const startParam = searchParams.get('start_date');
  const endParam = searchParams.get('end_date');

  const endDate = isValidDateStr(endParam) ? endParam : today;
  const startDate = isValidDateStr(startParam)
    ? startParam
    : shiftDateYmd(endDate, -(trendDays - 1));

  // Pastikan grafik tren minimal 7 hari agar grafik garis bermakna
  const trendStart =
    startDate === endDate ? shiftDateYmd(endDate, -(trendDays - 1)) : startDate;
  const dueSoonLimit = shiftDateYmd(today, 3);
  const hasStoreFilter = storeFilter !== '' && storeFilter !== 'all';

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    const demoSeries = Array.from({ length: 14 }, (_, i) => {
      const d = shiftDateYmd(today, -(13 - i));
      const omzet = 4_200_000 + ((i * 730_000) % 2_600_000);
      const ads = 420_000 + ((i * 95_000) % 260_000);
      const admin = Math.round(omzet * 0.13);
      const hpp = Math.round(omzet * 0.52);
      return {
        date: d,
        omzet,
        ads,
        admin_fee: admin,
        hpp,
        profit_bersih: omzet - admin - hpp - ads,
      };
    });
    const totOmzet = demoSeries.reduce((s, r) => s + r.omzet, 0);
    const totAds = demoSeries.reduce((s, r) => s + r.ads, 0);
    const totBeforeAds = demoSeries.reduce(
      (s, r) => s + (r.omzet - r.admin_fee - r.hpp),
      0
    );
    const grossMarginBeforeAds = totOmzet > 0 ? totBeforeAds / totOmzet : 0;

    return NextResponse.json({
      ok: true,
      is_demo: true,
      is_owner: isOwner,
      action_center: {
        return_discrepancies: { count: 3, items: [] },
        negative_settlements: { count: isOwner ? 2 : 0, total_minus: isOwner ? -185000 : 0, items: [] },
        konveksi_due: { count: isOwner ? 1 : 0, total_remaining: isOwner ? 4500000 : 0, items: [] },
        low_stock_critical: { count: 4, items: [] },
        unregistered_products: { count: 0, total_orders: 0, total_qty: 0, items: [] },
      },
      trend: {
        start_date: demoSeries[0].date,
        end_date: demoSeries[demoSeries.length - 1].date,
        series: isOwner ? demoSeries : [],
      },
      true_roas: isOwner
        ? {
            omzet: totOmzet,
            total_ads: totAds,
            actual_roas: totAds > 0 ? Number((totOmzet / totAds).toFixed(2)) : 0,
            margin_before_ads_pct: Number((grossMarginBeforeAds * 100).toFixed(1)),
            break_even_roas:
              grossMarginBeforeAds > 0
                ? Number((1 / grossMarginBeforeAds).toFixed(2))
                : 0,
            net_profit_real: totBeforeAds - totAds,
            is_profitable_ads:
              totAds === 0 ||
              (grossMarginBeforeAds > 0 && totOmzet / totAds >= 1 / grossMarginBeforeAds),
          }
        : null,
    });
  }

  const insightsPayload = await getOrComputePersistentCache(
    supabase,
    `dashboard-insights:v2:${isOwner ? '1' : '0'}:${canSeeKonveksi ? '1' : '0'}:${canSeeRekonsiliasi ? '1' : '0'}:${trendStart}:${endDate}:${storeFilter}`,
    async () => {
  const {
    unscannedReturnsRes,
    negSettlementRes,
    konveksiDueRes,
    lowStockRes,
    unregisteredOrderItemsRes,
    trendOrdersRes,
    trendAdsRes,
    trendHostRes,
    trendFeeRes,
  } = await getOrComputeCached(
    `dashboard-insights:${isOwner ? '1' : '0'}:${canSeeKonveksi ? '1' : '0'}:${canSeeRekonsiliasi ? '1' : '0'}:${trendStart}:${endDate}:${storeFilter}`,
    180_000,
    async () => {
      const trendOrdersPromise = isOwner
        ? fetchAllRows<Record<string, unknown>>(
            (from, to) => {
              let q = supabase
                .from('orders')
                .select('id, channel, order_date, gross_amount, admin_fee, net_amount, total_hpp, store_name, notes, order_items(qty)')
                .not('status', 'in', '("cancelled","returned")')
                .gte('order_date', trendStart)
                .lte('order_date', endDate)
                .order('order_date', { ascending: false })
                .order('id', { ascending: false })
                .range(from, to);
              if (hasStoreFilter) q = q.eq('store_name', storeFilter);
              return q;
            },
            { pageSize: 1000, maxRows: 50000, concurrency: 5 }
          )
        : Promise.resolve({ data: [] as Record<string, unknown>[], error: null });

      const trendAdsPromise = isOwner
        ? fetchAllRows<Record<string, unknown>>((from, to) => {
            let q = supabase
              .from('ad_spends')
              .select('id, ad_date, spend_amount, store_name')
              .gte('ad_date', trendStart)
              .lte('ad_date', endDate)
              .order('ad_date', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to);
            if (hasStoreFilter) q = q.eq('store_name', storeFilter);
            return q;
          })
        : Promise.resolve({ data: [] as Record<string, unknown>[], error: null });

      const unregCutoffDate = shiftDateYmd(today, -60);
      const unregisteredOrderItemsPromise = fetchAllRows<Record<string, unknown>>(
        (from, to) => {
          let q = supabase
            .from('order_items')
            .select('id, sku, product_name, qty, orders!inner(order_no, store_name, order_date, status)')
            .is('variant_id', null)
            .neq('orders.status', 'cancelled')
            .gte('orders.order_date', unregCutoffDate)
            .order('id', { ascending: false })
            .range(from, to);
          if (hasStoreFilter) q = q.eq('orders.store_name', storeFilter);
          return q;
        },
        { pageSize: 1000, maxRows: 3000 }
      );

      const [uRet, negSet, konvDue, lowStk, unregOi, tOrd, tAds, tHost, tFee] = await Promise.all([
        fetchAllRows<Record<string, unknown>>(
          (from, to) =>
            supabase
              .from('returns')
              .select(
                'id, order_no, return_tracking_no, channel, marketplace_status, refund_amount, created_at'
              )
              .eq('arrival_status', 'belum_datang')
              .order('created_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to),
          { pageSize: 1000, maxRows: 5000 }
        ),
        canSeeRekonsiliasi
          ? supabase
              .from('settlement_items')
              .select('id, order_no, channel, store_name, settlement_amount, reason_detail, transaction_date')
              .eq('needs_action', true)
              .in('action_status', ['open', 'investigating'])
              .order('settlement_amount', { ascending: true })
              .limit(200)
          : Promise.resolve({ data: [], error: null }),
        canSeeKonveksi
          ? supabase
              .from('konveksi_purchases')
              .select('id, po_number, supplier_name, due_date, remaining_amount, payment_status')
              .in('payment_status', ['unpaid', 'partial'])
              .not('due_date', 'is', null)
              .lte('due_date', dueSoonLimit)
              .order('due_date', { ascending: true })
              .limit(50)
          : Promise.resolve({ data: [], error: null }),
        supabase.from('v_low_stock_alerts').select('*').limit(15),
        unregisteredOrderItemsPromise,
        trendOrdersPromise,
        trendAdsPromise,
        isOwner && !hasStoreFilter
          ? supabase
              .from('hosts_affiliates')
              .select('session_date, base_fee, commission_amount')
              .gte('session_date', trendStart)
              .lte('session_date', endDate)
              .limit(1000)
          : Promise.resolve({ data: [], error: null }),
        isOwner
          ? supabase.from('marketplace_fee_settings').select('channel, ops_packing_cost')
          : Promise.resolve({ data: [], error: null }),
      ]);
      return {
        unscannedReturnsRes: uRet,
        negSettlementRes: negSet,
        konveksiDueRes: konvDue,
        lowStockRes: lowStk,
        unregisteredOrderItemsRes: unregOi,
        trendOrdersRes: tOrd,
        trendAdsRes: tAds,
        trendHostRes: tHost,
        trendFeeRes: tFee,
      };
    }
  );

  // 1. Selisih Klaim Retur (marketplace klaim selesai / hilang-rusak tapi belum discan fisik kantor)
  const rawReturns = (unscannedReturnsRes.data ?? []) as Array<Record<string, unknown>>;
  const discrepancies = rawReturns.filter((r) => {
    const st = String(r.marketplace_status || '').toLowerCase();
    return (
      st.includes('selesai dikirim ke penjual') ||
      st.includes('pengiriman pengembalian barang selesai') ||
      st === 'completed' ||
      st === 'accepted' ||
      st === 'refund_paid' ||
      st === 'processing_complete' ||
      st.includes('hilang') ||
      st.includes('rusak')
    );
  });

  // 2. Pesanan Minus belum di-take action (graceful if settlement table empty)
  const negRows = (negSettlementRes.error ? [] : negSettlementRes.data ?? []) as Array<
    Record<string, unknown>
  >;
  const negTotal = negRows.reduce((s, r) => s + Number(r.settlement_amount || 0), 0);

  // 3. Hutang Konveksi jatuh tempo <= 3 hari / lewat jatuh tempo
  const konvRows = (konveksiDueRes.error ? [] : konveksiDueRes.data ?? []) as Array<
    Record<string, unknown>
  >;
  const konvTotal = konvRows.reduce((s, r) => s + Number(r.remaining_amount || 0), 0);

  // 4. Stok kritis
  const lowRows = (lowStockRes.data ?? []) as Array<Record<string, unknown>>;

  // 4b. Pesanan dengan Produk/SKU yang belum terdaftar di Master Produk (variant_id IS NULL)
  const unregRaw = (
    unregisteredOrderItemsRes.error ? [] : unregisteredOrderItemsRes.data ?? []
  ) as Array<Record<string, unknown>>;
  const unregOrderNos = new Set<string>();
  let unregTotalQty = 0;
  const unregMap = new Map<
    string,
    {
      sku: string;
      product_name: string;
      order_count: number;
      total_qty: number;
      latest_order_no: string;
      latest_date: string;
      store_name: string;
    }
  >();
  for (const row of unregRaw) {
    const ord = row.orders as
      | { order_no?: string; store_name?: string; order_date?: string }
      | null;
    const skuLabel = String(row.sku || '').trim() || 'UNKNOWN';
    const prodLabel = String(row.product_name || '').trim() || skuLabel;
    const qty = Math.max(1, Math.round(Number(row.qty || 1)));
    const orderNo = String(ord?.order_no || '');
    const orderDate = String(ord?.order_date || '');
    const stName = String(ord?.store_name || 'SAPAPA');

    if (orderNo) unregOrderNos.add(orderNo);
    unregTotalQty += qty;

    const key = (skuLabel !== 'UNKNOWN' ? skuLabel : prodLabel).toUpperCase();
    const cur = unregMap.get(key) ?? {
      sku: skuLabel,
      product_name: prodLabel,
      order_count: 0,
      total_qty: 0,
      latest_order_no: orderNo,
      latest_date: orderDate,
      store_name: stName,
    };
    cur.order_count += 1;
    cur.total_qty += qty;
    if (orderDate > cur.latest_date) {
      cur.latest_date = orderDate;
      cur.latest_order_no = orderNo;
      cur.store_name = stName;
    }
    unregMap.set(key, cur);
  }
  const unregisteredItemsSorted = Array.from(unregMap.values()).sort(
    (a, b) => b.total_qty - a.total_qty
  );

  // 5. Grafik Tren Harian + True ROAS & Break-Even ROAS (khusus Owner)
  const dailyMap = new Map<
    string,
    {
      date: string;
      omzet: number;
      admin_fee: number;
      hpp: number;
      ops_packing: number;
      ads: number;
      host: number;
      profit_bersih: number;
    }
  >();

  // Isi seluruh tanggal agar grafik tidak bolong
  let cursor = trendStart;
  let guard = 0;
  while (cursor <= endDate && guard < 62) {
    dailyMap.set(cursor, {
      date: cursor,
      omzet: 0,
      admin_fee: 0,
      hpp: 0,
      ops_packing: 0,
      ads: 0,
      host: 0,
      profit_bersih: 0,
    });
    cursor = shiftDateYmd(cursor, 1);
    guard += 1;
  }

  const opsPackByCh = new Map<string, number>();
  for (const f of ((trendFeeRes?.data ?? []) as Array<{ channel?: string; ops_packing_cost?: number | null }>)) {
    if (f.channel) opsPackByCh.set(String(f.channel).toLowerCase(), Math.max(0, Number(f.ops_packing_cost ?? 0)));
  }

  for (const o of (trendOrdersRes.data ?? []) as Array<Record<string, unknown>>) {
    const d = String(o.order_date || '').slice(0, 10);
    const slot = dailyMap.get(d);
    if (!slot) continue;
    const ch = String(o.channel || '').toLowerCase();
    slot.omzet += Number(o.gross_amount || 0);
    const gmvMax =
      ch === 'tiktok'
        ? Number(
            decodeOrderNotesWithFees(typeof o.notes === 'string' ? o.notes : null, ch).breakdown
              ?.gmv_max_ads_fee || 0
          )
        : 0;
    slot.admin_fee += Math.max(0, Number(o.admin_fee || 0) - gmvMax);
    slot.hpp += Number(o.total_hpp || 0);
    const oItems = Array.isArray(o.order_items) ? (o.order_items as Array<{ qty?: number }>) : [];
    const orderPcs = Math.max(1, oItems.reduce((s, it) => s + Math.max(0, Number(it.qty || 0)), 0));
    const opsRate = opsPackByCh.has(ch) ? opsPackByCh.get(ch)! : DEFAULT_OPS_PACKING_PER_PCS;
    slot.ops_packing += orderPcs * opsRate;
  }
  for (const a of (trendAdsRes.data ?? []) as Array<Record<string, unknown>>) {
    const d = String(a.ad_date || '').slice(0, 10);
    const slot = dailyMap.get(d);
    if (!slot) continue;
    slot.ads += applyAdsPpn(Number(a.spend_amount || 0));
  }
  for (const h of (trendHostRes.data ?? []) as Array<Record<string, unknown>>) {
    const d = String(h.session_date || '').slice(0, 10);
    const slot = dailyMap.get(d);
    if (!slot) continue;
    slot.host += Number(h.base_fee || 0) + Number(h.commission_amount || 0);
  }

  const series = Array.from(dailyMap.values()).map((s) => ({
    date: s.date,
    omzet: Math.round(s.omzet),
    admin_fee: Math.round(s.admin_fee),
    hpp: Math.round(s.hpp),
    ops_packing: Math.round(s.ops_packing),
    ads: Math.round(s.ads),
    profit_bersih: Math.round(s.omzet - s.admin_fee - s.hpp - s.ops_packing - s.ads - s.host),
  }));

  const sumOmzet = series.reduce((s, r) => s + r.omzet, 0);
  const sumAds = series.reduce((s, r) => s + r.ads, 0);
  const sumAdmin = series.reduce((s, r) => s + r.admin_fee, 0);
  const sumHpp = series.reduce((s, r) => s + r.hpp, 0);
  const sumOpsPacking = series.reduce((s, r) => s + r.ops_packing, 0);
  const sumHost = Array.from(dailyMap.values()).reduce((s, r) => s + r.host, 0);
  const profitBeforeAds = sumOmzet - sumAdmin - sumHpp - sumOpsPacking - sumHost;
  const marginBeforeAds = sumOmzet > 0 ? profitBeforeAds / sumOmzet : 0;
  const actualRoas = sumAds > 0 ? sumOmzet / sumAds : 0;
  const breakEvenRoas = marginBeforeAds > 0 ? 1 / marginBeforeAds : 0;

    return {
    ok: true,
    is_demo: false,
    is_owner: isOwner,
    action_center: {
      return_discrepancies: {
        count: discrepancies.length,
        items: discrepancies.slice(0, 5).map((r) => ({
          id: r.id,
          order_no: r.order_no,
          tracking_no: r.return_tracking_no,
          channel: r.channel,
          marketplace_status: r.marketplace_status,
          refund_amount: isOwner ? Number(r.refund_amount || 0) : 0,
        })),
      },
      negative_settlements: {
        count: negRows.length,
        total_minus: Math.round(negTotal),
        items: negRows.slice(0, 5).map((r) => ({
          id: r.id,
          order_no: r.order_no,
          channel: r.channel,
          store_name: r.store_name,
          settlement_amount: Number(r.settlement_amount || 0),
          reason_detail: r.reason_detail,
        })),
      },
      konveksi_due: {
        count: konvRows.length,
        total_remaining: Math.round(konvTotal),
        items: konvRows.slice(0, 5).map((r) => ({
          id: r.id,
          po_number: r.po_number,
          supplier_name: r.supplier_name,
          due_date: r.due_date,
          remaining_amount: Number(r.remaining_amount || 0),
          is_overdue: String(r.due_date || '') < today,
        })),
      },
      low_stock_critical: {
        count: lowRows.length,
        items: lowRows.slice(0, 5).map((r) => ({
          sku: r.sku,
          product_name: r.product_name,
          color: r.color,
          size: r.size,
          stock_qty: Number(r.stock_qty || 0),
          min_stock_alert: Number(r.min_stock_alert || 5),
        })),
      },
      unregistered_products: {
        count: unregisteredItemsSorted.length,
        total_orders: unregOrderNos.size,
        total_qty: unregTotalQty,
        items: unregisteredItemsSorted.slice(0, 10),
      },
    },
    trend: {
      start_date: trendStart,
      end_date: endDate,
      series: isOwner ? series : [],
    },
    true_roas: isOwner
      ? {
          omzet: sumOmzet,
          total_ads: sumAds,
          actual_roas: Number(actualRoas.toFixed(2)),
          margin_before_ads_pct: Number((marginBeforeAds * 100).toFixed(1)),
          break_even_roas: Number(breakEvenRoas.toFixed(2)),
          net_profit_real: Math.round(profitBeforeAds - sumAds),
          is_profitable_ads:
            sumAds === 0 || (breakEvenRoas > 0 && actualRoas >= breakEvenRoas),
        }
      : null,
  };
    },
    { freshMs: 180_000, staleMs: 1_800_000 }
  );

  return NextResponse.json(insightsPayload, {
    headers: { 'Cache-Control': 'private, max-age=20, stale-while-revalidate=60' },
  });
}
