import { NextResponse } from 'next/server';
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
import { DailyProfitSummary, DailyReportRow, LowStockAlertRow } from '@/lib/types';

export async function GET() {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs']);
  if (auth.errorResponse) return auth.errorResponse;
  const role = auth.user.role;
  const isOwner = role === 'owner';

  const today = getTodayDateWIB();
  const monthPrefix = today.slice(0, 7);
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
      date: today,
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

  const [reportRes, lowStockRes, returnsRes, cashflowRes, resiRes, profitMonthRes] =
    await Promise.all([
      supabase
        .from('v_daily_wa_report')
        .select('*')
        .eq('report_date', today),
      supabase.from('v_low_stock_alerts').select('*').limit(20),
      supabase
        .from('returns')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending'),
      supabase
        .from('cashflow')
        .select('*')
        .order('flow_date', { ascending: false })
        .order('created_at', { ascending: false })
        .limit(5),
      supabase.from('v_resi_summary').select('*').maybeSingle(),
      supabase
        .from('v_daily_profit_summary')
        .select('*')
        .gte('report_date', `${monthPrefix}-01`),
    ]);

  if (reportRes.error) {
    return NextResponse.json(
      { ok: false, error: reportRes.error.message },
      { status: 500 }
    );
  }

  const profitRows = (profitMonthRes.data ?? []) as DailyProfitSummary[];
  const profitToday: DailyProfitSummary = profitRows.find(
    (r) => r.report_date === today
  ) ?? {
    report_date: today,
    omzet_kotor: 0,
    biaya_marketplace: 0,
    total_hpp: 0,
    total_ads: 0,
    biaya_host: 0,
    profit_bersih_real: 0,
    roas: 0,
  };

  const profitMonth = profitRows.reduce(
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

  const rawChannels = (reportRes.data ?? []) as DailyReportRow[];
  const todayPackagesCount = rawChannels.reduce(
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
    date: today,
    today_packages_count: todayPackagesCount,
    channels: isOwner ? rawChannels : [],
    low_stock: lowStockRows,
    pending_returns_count: returnsRes.count ?? 0,
    recent_cashflow: isOwner ? cashflowRes.data ?? [] : [],
    resi_summary: resiRes.data ?? {
      total_resi_hari_ini: 0,
      resi_per_kurir: {},
      retur_belum_datang: 0,
      retur_sudah_datang_pending: 0,
      retur_overdue_7d: 0,
      retur_klaim: 0,
    },
    profit_today: isOwner ? profitToday : undefined,
    profit_month: isOwner ? profitMonth : undefined,
  });
}
