import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { formatNumber, formatRupiah, getTodayDateWIB } from '@/lib/format';
import {
  DEMO_DAILY_REPORT,
  DEMO_LOW_STOCK,
  DEMO_PROFIT_TODAY,
  DEMO_RESI_SUMMARY,
  DEMO_RETURNS,
} from '@/lib/demo-data';
import {
  DailyProfitSummary,
  DailyReportRow,
  LowStockAlertRow,
  ResiSummary,
} from '@/lib/types';

export async function GET(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  const dateParam = req.nextUrl.searchParams.get('date') || getTodayDateWIB();
  const supabase = getSupabaseAdmin();

  let channels: DailyReportRow[] = [];
  let lowStock: LowStockAlertRow[] = [];
  let pendingReturnsCount = 0;
  let resiSummary: ResiSummary = DEMO_RESI_SUMMARY;
  let profitSummary: DailyProfitSummary = DEMO_PROFIT_TODAY;
  let isDemo = false;

  if (!supabase) {
    isDemo = true;
    channels = DEMO_DAILY_REPORT;
    lowStock = DEMO_LOW_STOCK;
    pendingReturnsCount = DEMO_RETURNS.filter((r) => r.status === 'pending').length;
    resiSummary = DEMO_RESI_SUMMARY;
    profitSummary = DEMO_PROFIT_TODAY;
  } else {
    const [reportRes, lowStockRes, returnsRes, resiRes, profitRes] = await Promise.all([
      supabase
        .from('v_daily_wa_report')
        .select('*')
        .eq('report_date', dateParam),
      supabase.from('v_low_stock_alerts').select('*').limit(15),
      supabase
        .from('returns')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'pending'),
      supabase.from('v_resi_summary').select('*').maybeSingle(),
      supabase
        .from('v_daily_profit_summary')
        .select('*')
        .eq('report_date', dateParam)
        .maybeSingle(),
    ]);

    if (reportRes.error) {
      return NextResponse.json(
        { ok: false, error: reportRes.error.message },
        { status: 500 }
      );
    }

    channels = (reportRes.data ?? []) as DailyReportRow[];
    lowStock = (lowStockRes.data ?? []) as LowStockAlertRow[];
    pendingReturnsCount = returnsRes.count ?? 0;
    resiSummary = (resiRes.data as ResiSummary) ?? {
      total_resi_hari_ini: 0,
      resi_per_kurir: {},
      retur_belum_datang: 0,
      retur_sudah_datang_pending: 0,
      retur_overdue_7d: 0,
      retur_klaim: 0,
    };
    profitSummary = (profitRes.data as DailyProfitSummary) ?? {
      report_date: dateParam,
      omzet_kotor: 0,
      biaya_marketplace: 0,
      total_hpp: 0,
      total_ads: 0,
      biaya_host: 0,
      profit_bersih_real: 0,
      roas: 0,
    };
  }

  const summary = channels.reduce(
    (acc, row) => {
      acc.total_order += Number(row.total_order || 0);
      acc.total_pcs += Number(row.total_pcs || 0);
      acc.omzet_kotor += Number(row.omzet_kotor || 0);
      acc.potongan_admin += Number(row.potongan_admin || 0);
      acc.dana_bersih += Number(row.dana_bersih || 0);
      acc.total_hpp += Number(row.total_hpp || 0);
      acc.estimasi_profit += Number(row.estimasi_profit || 0);
      return acc;
    },
    {
      total_order: 0,
      total_pcs: 0,
      omzet_kotor: 0,
      potongan_admin: 0,
      dana_bersih: 0,
      total_hpp: 0,
      estimasi_profit: 0,
    }
  );

  const channelLines =
    channels.length > 0
      ? channels
          .map(
            (c) =>
              `• *${c.channel.toUpperCase()}*: ${formatNumber(c.total_order)} paket (${formatNumber(c.total_pcs)} pcs) | Bersih: ${formatRupiah(c.dana_bersih)} | Profit: ${formatRupiah(c.estimasi_profit)}`
          )
          .join('\n')
      : '• Belum ada transaksi tercatat hari ini.';

  const lowStockLines =
    lowStock.length > 0
      ? lowStock
          .slice(0, 8)
          .map(
            (item) =>
              `• \`${item.sku}\` ${item.product_name} (${item.color}/${item.size}) — Sisa *${item.stock_qty}* pcs`
          )
          .join('\n')
      : '• Semua stok aman.';

  const kurirEntries = Object.entries(resiSummary.resi_per_kurir || {});
  const kurirText =
    kurirEntries.length > 0
      ? kurirEntries.map(([k, v]) => `${k}: ${v}`).join(', ')
      : 'Belum ada';

  const whatsappText = [
    `📊 *LAPORAN HARIAN SAPAPA OPS HUB*`,
    `Tanggal: ${dateParam}${isDemo ? ' (Mode Demo)' : ''}`,
    ``,
    `*Ringkasan Total & Profit Bersih Real:*`,
    `• Total Paket: *${formatNumber(summary.total_order)}* (${formatNumber(summary.total_pcs)} pcs)`,
    `• Omzet Kotor: ${formatRupiah(profitSummary.omzet_kotor || summary.omzet_kotor)}`,
    `• Biaya Marketplace: -${formatRupiah(profitSummary.biaya_marketplace || summary.potongan_admin)}`,
    `• Total HPP (incl. Packing): -${formatRupiah(profitSummary.total_hpp || summary.total_hpp)}`,
    `• Biaya Ads Hari Ini: -${formatRupiah(profitSummary.total_ads)} (ROAS: *${profitSummary.roas}x*)`,
    `• Biaya Host/Live: -${formatRupiah(profitSummary.biaya_host)}`,
    `• *PROFIT BERSIH REAL*: *${formatRupiah(profitSummary.profit_bersih_real)}*`,
    ``,
    `*Per Channel:*`,
    channelLines,
    ``,
    `*Resi & Kedatangan Retur:*`,
    `• Resi Terkirim Hari Ini: *${resiSummary.total_resi_hari_ini}* (${kurirText})`,
    `• Retur Belum Datang: *${resiSummary.retur_belum_datang}* (Lewat 7 hari: *${resiSummary.retur_overdue_7d}*)`,
    `• Retur Sudah Datang (Butuh Cek): *${resiSummary.retur_sudah_datang_pending}*`,
    ``,
    `*Stok Menipis (${lowStock.length} SKU):*`,
    lowStockLines,
    ``,
    `📦 Retur Pending Validasi: *${pendingReturnsCount}* paket`,
  ].join('\n');

  return NextResponse.json({
    ok: true,
    is_demo: isDemo,
    date: dateParam,
    whatsapp_text: whatsappText,
    data: {
      summary,
      profit_summary: profitSummary,
      channels,
      low_stock: lowStock,
      pending_returns_count: pendingReturnsCount,
      resi_summary: resiSummary,
    },
  });
}
