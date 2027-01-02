import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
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

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  const rawDateParam = (req.nextUrl.searchParams.get('date') || '').trim();
  const dateParam = /^\d{4}-\d{2}-\d{2}$/.test(rawDateParam)
    ? rawDateParam
    : getTodayDateWIB();
  const supabase = getSupabaseAdmin();

  let channels: DailyReportRow[] = [];
  let lowStock: LowStockAlertRow[] = [];
  let pendingReturnsCount = 0;
  let returnDiscrepancyCount = 0;
  let negativeSettlementCount = 0;
  let konveksiDueCount = 0;
  let konveksiDueTotal = 0;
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
    const dueLimitDate = new Date(`${dateParam}T00:00:00Z`);
    dueLimitDate.setUTCDate(dueLimitDate.getUTCDate() + 3);
    const dueLimitYmd = dueLimitDate.toISOString().slice(0, 10);

    const [
      reportRes,
      lowStockRes,
      returnsRes,
      resiRes,
      profitRes,
      unscannedRetRes,
      negSettleRes,
      konvDueRes,
    ] = await Promise.all([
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
      fetchAllRows<{ id: string; marketplace_status?: string }>(
        (from, to) =>
          supabase
            .from('returns')
            .select('id, marketplace_status')
            .eq('arrival_status', 'belum_datang')
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000 }
      ),
      supabase
        .from('settlement_items')
        .select('id', { count: 'exact', head: true })
        .eq('needs_action', true)
        .in('action_status', ['open', 'investigating']),
      fetchAllRows<{ id: string; remaining_amount?: number }>(
        (from, to) =>
          supabase
            .from('konveksi_purchases')
            .select('id, remaining_amount')
            .in('payment_status', ['unpaid', 'partial'])
            .not('due_date', 'is', null)
            .lte('due_date', dueLimitYmd)
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 5000 }
      ),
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
    returnDiscrepancyCount = (unscannedRetRes.data ?? []).filter((r: { marketplace_status?: string }) => {
      const st = String(r.marketplace_status || '').toLowerCase();
      return (
        st.includes('selesai dikirim ke penjual') ||
        st.includes('pengiriman pengembalian barang selesai') ||
        st === 'completed' ||
        st.includes('hilang') ||
        st.includes('rusak')
      );
    }).length;
    negativeSettlementCount = negSettleRes.error ? 0 : negSettleRes.count ?? 0;
    const kRows = (konvDueRes.error ? [] : konvDueRes.data ?? []) as Array<{ remaining_amount?: number }>;
    konveksiDueCount = kRows.length;
    konveksiDueTotal = Math.round(kRows.reduce((s, r) => s + Number(r.remaining_amount || 0), 0));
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
    `📊 *LAPORAN HARIAN SAPAOPSHUB*`,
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
    `🚨 *Radar Masalah (Wajib Ditindak):*`,
    `• Selisih Klaim Retur (MP Selesai tapi Belum Scan): *${returnDiscrepancyCount}* paket`,
    `• Pesanan Minus Rekonsiliasi Terbuka: *${negativeSettlementCount}* order`,
    `• Tagihan Konveksi Jatuh Tempo ≤ 3 Hari: *${konveksiDueCount}* nota (${formatRupiah(konveksiDueTotal)})`,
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
      action_center: {
        return_discrepancies: returnDiscrepancyCount,
        negative_settlements: negativeSettlementCount,
        konveksi_due_count: konveksiDueCount,
        konveksi_due_total: konveksiDueTotal,
      },
      resi_summary: resiSummary,
    },
  });
}
