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

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs']);
  if (auth.errorResponse) return auth.errorResponse;
  const role = auth.user.role;
  const isOwner = role === 'owner';

  const today = getTodayDateWIB();
  const { searchParams } = new URL(req.url);
  const startParam = searchParams.get('start_date') || searchParams.get('date');
  const endParam = searchParams.get('end_date') || startParam;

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

  // Konversi rentang tanggal WIB ke rentang TIMESTAMPTZ untuk tabel shipments
  const startIsoWib = `${startDate}T00:00:00+07:00`;
  const endIsoWib = `${endDate}T23:59:59.999+07:00`;

  const [
    reportRes,
    lowStockRes,
    returnsRes,
    cashflowRes,
    resiBaseRes,
    shipRangeRes,
    profitPeriodRes,
    profitMonthRes,
  ] = await Promise.all([
    supabase
      .from('v_daily_wa_report')
      .select('*')
      .gte('report_date', startDate)
      .lte('report_date', endDate),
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
    supabase
      .from('shipments')
      .select('courier')
      .gte('shipped_at', startIsoWib)
      .lte('shipped_at', endIsoWib)
      .limit(2000),
    supabase
      .from('v_daily_profit_summary')
      .select('*')
      .gte('report_date', startDate)
      .lte('report_date', endDate),
    supabase
      .from('v_daily_profit_summary')
      .select('*')
      .gte('report_date', `${monthPrefix}-01`)
      .lte('report_date', `${monthPrefix}-31`),
  ]);

  if (reportRes.error) {
    return NextResponse.json(
      { ok: false, error: reportRes.error.message },
      { status: 500 }
    );
  }

  // Agregasi per channel untuk rentang tanggal terpilih
  const channelMap = new Map<Channel, DailyReportRow>();
  for (const row of (reportRes.data ?? []) as DailyReportRow[]) {
    const ch = row.channel;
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
    prev.total_order += Number(row.total_order || 0);
    prev.total_pcs += Number(row.total_pcs || 0);
    prev.omzet_kotor += Number(row.omzet_kotor || 0);
    prev.potongan_admin += Number(row.potongan_admin || 0);
    prev.dana_bersih += Number(row.dana_bersih || 0);
    prev.total_hpp += Number(row.total_hpp || 0);
    prev.estimasi_profit += Number(row.estimasi_profit || 0);
    channelMap.set(ch, prev);
  }
  const aggregatedChannels = Array.from(channelMap.values());

  const reduceProfit = (
    rows: DailyProfitSummary[],
    label: string
  ): DailyProfitSummary => {
    const sum = rows.reduce(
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
        report_date: label,
        omzet_kotor: 0,
        biaya_marketplace: 0,
        total_hpp: 0,
        total_ads: 0,
        biaya_host: 0,
        profit_bersih_real: 0,
        roas: 0,
      } as DailyProfitSummary
    );
    sum.roas =
      sum.total_ads > 0
        ? Number((sum.omzet_kotor / sum.total_ads).toFixed(2))
        : 0;
    return sum;
  };

  const profitPeriod = reduceProfit(
    (profitPeriodRes.data ?? []) as DailyProfitSummary[],
    startDate === endDate ? startDate : `${startDate} s/d ${endDate}`
  );
  const profitMonth = reduceProfit(
    (profitMonthRes.data ?? []) as DailyProfitSummary[],
    monthPrefix
  );

  // Hitung resi terkirim pada rentang tanggal terpilih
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
