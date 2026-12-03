import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import {
  DEMO_CASHFLOW,
  DEMO_DAILY_REPORT,
  DEMO_LOW_STOCK,
  DEMO_PROFIT_MONTH,
  DEMO_PROFIT_TODAY,
  DEMO_RESI_SUMMARY,
  DEMO_RETURNS,
} from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import { Channel, DailyProfitSummary, DailyReportRow, LowStockAlertRow } from '@/lib/types';

function isValidDateStr(v: string | null): v is string {
  return Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));
}

const DEFAULT_STORES = ['SAPAPA', 'By.Fanna', 'your.outwear'];

let cachedStoresList: { stores: string[]; expiresAt: number } | null = null;

async function getCachedStores(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>
): Promise<string[]> {
  if (cachedStoresList && cachedStoresList.expiresAt > Date.now()) {
    return cachedStoresList.stores;
  }
  const [ordSt, shpSt] = await Promise.all([
    supabase
      .from('orders')
      .select('store_name')
      .not('store_name', 'is', null)
      .order('created_at', { ascending: false })
      .limit(300),
    supabase
      .from('shipments')
      .select('store_name')
      .not('store_name', 'is', null)
      .order('shipped_at', { ascending: false })
      .limit(300),
  ]);
  const storeSet = new Set<string>(DEFAULT_STORES);
  for (const r of (ordSt.data ?? []) as Array<{ store_name?: string }>) {
    if (r.store_name && r.store_name.trim()) storeSet.add(r.store_name.trim());
  }
  for (const r of (shpSt.data ?? []) as Array<{ store_name?: string }>) {
    if (r.store_name && r.store_name.trim()) storeSet.add(r.store_name.trim());
  }
  const stores = Array.from(storeSet).sort();
  cachedStoresList = { stores, expiresAt: Date.now() + 5 * 60_000 };
  return stores;
}

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs'], 'dashboard');
  if (auth.errorResponse) return auth.errorResponse;
  const role = auth.user.role;
  const isOwner = role === 'owner';

  const today = getTodayDateWIB();
  const { searchParams } = new URL(req.url);
  const startParam = searchParams.get('start_date') || searchParams.get('date');
  const endParam = searchParams.get('end_date') || startParam;
  const storeFilter = (searchParams.get('store') || 'all').trim();

  let startDate = isValidDateStr(startParam) ? startParam : today;
  let endDate = isValidDateStr(endParam) ? endParam : startDate;
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }

  const monthPrefix = endDate.slice(0, 7);
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    const lowStockSanitized = isOwner
      ? DEMO_LOW_STOCK
      : DEMO_LOW_STOCK.map(({ hpp: _hpp, ...rest }) => ({ ...rest, hpp: 0 }));

    const totalPackages = DEMO_DAILY_REPORT.reduce(
      (s, c) => s + Number(c.total_order || 0),
      0
    );

    return NextResponse.json({
      ok: true,
      is_demo: true,
      role,
      date: startDate === endDate ? startDate : `${startDate} s/d ${endDate}`,
      start_date: startDate,
      end_date: endDate,
      store: storeFilter,
      stores: DEFAULT_STORES,
      today_packages_count: totalPackages,
      channels: isOwner ? DEMO_DAILY_REPORT : [],
      low_stock: lowStockSanitized,
      pending_returns_count: DEMO_RETURNS.filter((r) => r.status === 'pending').length,
      recent_cashflow: isOwner ? DEMO_CASHFLOW : [],
      resi_summary: DEMO_RESI_SUMMARY,
      profit_today: isOwner ? DEMO_PROFIT_TODAY : undefined,
      profit_month: isOwner ? DEMO_PROFIT_MONTH : undefined,
    });
  }

  const startIsoWib = `${startDate}T00:00:00+07:00`;
  const endIsoWib = `${endDate}T23:59:59.999+07:00`;
  const hasStoreFilter = storeFilter !== '' && storeFilter !== 'all';

  // Query orders langsung agar bisa difilter per store_name dengan akurat
  let ordersPeriodQuery = supabase
    .from('orders')
    .select(
      'channel, store_name, status, gross_amount, admin_fee, net_amount, total_hpp, estimated_profit, order_items(qty)'
    )
    .neq('status', 'cancelled')
    .gte('order_date', startDate)
    .lte('order_date', endDate)
    .limit(5000);
  if (hasStoreFilter) {
    ordersPeriodQuery = ordersPeriodQuery.eq('store_name', storeFilter);
  }

  let shipRangeQuery = supabase
    .from('shipments')
    .select('courier, store_name')
    .gte('shipped_at', startIsoWib)
    .lte('shipped_at', endIsoWib)
    .limit(5000);
  if (hasStoreFilter) {
    shipRangeQuery = shipRangeQuery.eq('store_name', storeFilter);
  }

  let adsPeriodQuery = supabase
    .from('ad_spends')
    .select('spend_amount, store_name')
    .gte('ad_date', startDate)
    .lte('ad_date', endDate);
  if (hasStoreFilter) {
    adsPeriodQuery = adsPeriodQuery.eq('store_name', storeFilter);
  }

  const [
    ordersPeriodRes,
    lowStockRes,
    returnsRes,
    cashflowRes,
    resiBaseRes,
    shipRangeRes,
    adsPeriodRes,
    hostsPeriodRes,
    profitMonthRes,
    baseStores,
  ] = await Promise.all([
    ordersPeriodQuery,
    supabase.from('v_low_stock_alerts').select('*').limit(20),
    supabase
      .from('returns')
      .select('id', { count: 'exact', head: true })
      .eq('status', 'pending'),
    supabase
      .from('cashflow')
      .select('*')
      .gte('flow_date', startDate)
      .lte('flow_date', endDate)
      .order('flow_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(5),
    supabase.from('v_resi_summary').select('*').maybeSingle(),
    shipRangeQuery,
    adsPeriodQuery,
    supabase
      .from('hosts_affiliates')
      .select('base_fee, commission_amount')
      .gte('session_date', startDate)
      .lte('session_date', endDate),
    supabase
      .from('v_daily_profit_summary')
      .select('*')
      .gte('report_date', `${monthPrefix}-01`)
      .lte('report_date', `${monthPrefix}-31`),
    getCachedStores(supabase),
  ]);

  if (ordersPeriodRes.error) {
    return NextResponse.json(
      { ok: false, error: ordersPeriodRes.error.message },
      { status: 500 }
    );
  }

  // Gabungkan daftar toko cache + toko yang muncul pada periode aktif
  const storeSet = new Set<string>(baseStores);
  for (const r of (ordersPeriodRes.data ?? []) as Array<{ store_name?: string }>) {
    if (r.store_name && r.store_name.trim()) storeSet.add(r.store_name.trim());
  }
  for (const r of (shipRangeRes.data ?? []) as Array<{ store_name?: string }>) {
    if (r.store_name && r.store_name.trim()) storeSet.add(r.store_name.trim());
  }
  const storesList = Array.from(storeSet).sort();

  // Agregasi per channel untuk rentang tanggal & toko terpilih
  const channelMap = new Map<Channel, DailyReportRow>();
  let periodOmzetKotor = 0;
  let periodAdminFee = 0;
  let periodTotalHpp = 0;

  for (const ord of (ordersPeriodRes.data ?? []) as Array<Record<string, unknown>>) {
    const ch = String(ord.channel || 'shopee') as Channel;
    const prev = channelMap.get(ch) ?? {
      report_date: startDate === endDate ? startDate : `${startDate}..${endDate}`,
      channel: ch,
      total_order: 0,
      total_pcs: 0,
      omzet_kotor: 0,
      potongan_admin: 0,
      dana_bersih: 0,
      total_hpp: 0,
      estimasi_profit: 0,
    };

    const items = Array.isArray(ord.order_items)
      ? (ord.order_items as Array<{ qty?: number }>)
      : [];
    const orderPcs = items.reduce((s, it) => s + Number(it.qty || 0), 0);

    const gross = Number(ord.gross_amount || 0);
    const admin = Number(ord.admin_fee || 0);
    const net = Number(ord.net_amount || 0);
    const hpp = Number(ord.total_hpp || 0);
    const estProfit = Number(ord.estimated_profit ?? net - hpp);

    prev.total_order += 1;
    prev.total_pcs += orderPcs;
    prev.omzet_kotor += gross;
    prev.potongan_admin += admin;
    prev.dana_bersih += net;
    prev.total_hpp += hpp;
    prev.estimasi_profit += estProfit;
    channelMap.set(ch, prev);

    periodOmzetKotor += gross;
    periodAdminFee += admin;
    periodTotalHpp += hpp;
  }

  const aggregatedChannels = Array.from(channelMap.values());

  const totalAdsPeriod = ((adsPeriodRes.data ?? []) as Array<{ spend_amount?: number }>).reduce(
    (s, a) => s + Number(a.spend_amount || 0),
    0
  );
  const totalHostPeriod = hasStoreFilter
    ? 0
    : ((hostsPeriodRes.data ?? []) as Array<{ base_fee?: number; commission_amount?: number }>).reduce(
        (s, h) => s + Number(h.base_fee || 0) + Number(h.commission_amount || 0),
        0
      );

  const profitPeriod: DailyProfitSummary = {
    report_date: startDate === endDate ? startDate : `${startDate} s/d ${endDate}`,
    omzet_kotor: periodOmzetKotor,
    biaya_marketplace: periodAdminFee,
    total_hpp: periodTotalHpp,
    total_ads: totalAdsPeriod,
    biaya_host: totalHostPeriod,
    profit_bersih_real:
      periodOmzetKotor - periodAdminFee - periodTotalHpp - totalAdsPeriod - totalHostPeriod,
    roas:
      totalAdsPeriod > 0
        ? Number((periodOmzetKotor / totalAdsPeriod).toFixed(2))
        : 0,
  };

  const profitMonth = ((profitMonthRes.data ?? []) as DailyProfitSummary[]).reduce(
    (acc, r) => {
      acc.omzet_kotor += Number(r.omzet_kotor || 0);
      acc.biaya_marketplace += Number(r.biaya_marketplace || 0);
      acc.total_hpp += Number(r.total_hpp || 0);
      acc.total_ads += Number(r.total_ads || 0);
      acc.biaya_host += Number(r.biaya_host || 0);
      acc.profit_bersih_real += Number(r.profit_bersih_real || 0);
      return acc;
    },
    {
      report_date: monthPrefix,
      omzet_kotor: 0,
      biaya_marketplace: 0,
      total_hpp: 0,
      total_ads: 0,
      biaya_host: 0,
      profit_bersih_real: 0,
      roas: 0,
    } as DailyProfitSummary
  );
  profitMonth.roas =
    profitMonth.total_ads > 0
      ? Number((profitMonth.omzet_kotor / profitMonth.total_ads).toFixed(2))
      : 0;

  const perKurir: Record<string, number> = {};
  for (const s of (shipRangeRes.data ?? []) as Array<{ courier?: string }>) {
    const c = s.courier || 'Lainnya';
    perKurir[c] = (perKurir[c] || 0) + 1;
  }
  const totalResiPeriod = (shipRangeRes.data ?? []).length;

  const baseResi = resiBaseRes.data ?? {
    retur_belum_datang: 0,
    retur_sudah_datang_pending: 0,
    retur_overdue_7d: 0,
    retur_klaim: 0,
  };

  const todayPackagesCount = aggregatedChannels.reduce(
    (s, c) => s + Number(c.total_order || 0),
    0
  );
  const lowStockRows = ((lowStockRes.data ?? []) as LowStockAlertRow[]).map(
    (item) => (isOwner ? item : { ...item, hpp: 0 })
  );

  return NextResponse.json({
    ok: true,
    is_demo: false,
    role,
    date: startDate === endDate ? startDate : `${startDate} s/d ${endDate}`,
    start_date: startDate,
    end_date: endDate,
    store: storeFilter,
    stores: storesList,
    today_packages_count: todayPackagesCount,
    channels: isOwner ? aggregatedChannels : [],
    low_stock: lowStockRows,
    pending_returns_count: returnsRes.count ?? 0,
    recent_cashflow: isOwner ? cashflowRes.data ?? [] : [],
    resi_summary: {
      total_resi_hari_ini: totalResiPeriod,
      resi_per_kurir: perKurir,
      retur_belum_datang: baseResi.retur_belum_datang ?? 0,
      retur_sudah_datang_pending: baseResi.retur_sudah_datang_pending ?? 0,
      retur_overdue_7d: baseResi.retur_overdue_7d ?? 0,
      retur_klaim: baseResi.retur_klaim ?? 0,
    },
    profit_today: isOwner ? profitPeriod : undefined,
    profit_month: isOwner ? profitMonth : undefined,
  });
}
