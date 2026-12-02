import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import {
  DEMO_INCOME_STATEMENT,
  DEMO_INVENTORY_VALUATION,
} from '@/lib/demo-data';
import { formatNumber, formatRupiah, getTodayDateWIB } from '@/lib/format';
import { IncomeStatementData, InventoryValuation } from '@/lib/types';

export async function GET(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  const monthParam =
    req.nextUrl.searchParams.get('month') || getTodayDateWIB().slice(0, 7);
  const supabase = getSupabaseAdmin();

  let isDemo = false;
  let income: IncomeStatementData;
  let inventory: InventoryValuation;

  if (!supabase) {
    isDemo = true;
    income = { ...DEMO_INCOME_STATEMENT, period_label: monthParam };
    inventory = DEMO_INVENTORY_VALUATION;
  } else {
    const [incRes, invRes] = await Promise.all([
      supabase
        .from('v_monthly_income_statement')
        .select('*')
        .eq('report_month', monthParam)
        .maybeSingle(),
      supabase.from('v_inventory_valuation').select('*').maybeSingle(),
    ]);

    if (incRes.error) {
      return NextResponse.json({ ok: false, error: incRes.error.message }, { status: 500 });
    }

    const row = incRes.data;
    income = row
      ? {
          period_label: row.report_month,
          omzet_shopee: Number(row.omzet_shopee),
          omzet_tiktok: Number(row.omzet_tiktok),
          omzet_lazada: Number(row.omzet_lazada),
          omzet_reseller: Number(row.omzet_reseller),
          pendapatan_kotor: Number(row.pendapatan_kotor),
          potongan_retur: Number(row.potongan_retur),
          biaya_marketplace: Number(row.biaya_marketplace),
          pendapatan_bersih: Number(row.pendapatan_bersih),
          total_hpp: Number(row.total_hpp),
          laba_kotor: Number(row.laba_kotor),
          biaya_ads: Number(row.biaya_ads),
          komisi_host: Number(row.komisi_host),
          biaya_operasional: Number(row.biaya_operasional),
          laba_bersih: Number(row.laba_bersih),
          margin_bersih_pct: Number(row.margin_bersih_pct),
        }
      : {
          period_label: monthParam,
          omzet_shopee: 0,
          omzet_tiktok: 0,
          omzet_lazada: 0,
          omzet_reseller: 0,
          pendapatan_kotor: 0,
          potongan_retur: 0,
          biaya_marketplace: 0,
          pendapatan_bersih: 0,
          total_hpp: 0,
          laba_kotor: 0,
          biaya_ads: 0,
          komisi_host: 0,
          biaya_operasional: 0,
          laba_bersih: 0,
          margin_bersih_pct: 0,
        };

    inventory = (invRes.data as InventoryValuation) ?? {
      total_inventory_value: 0,
      total_stock_pcs: 0,
      total_skus: 0,
    };
  }

  const whatsappText = [
    `💼 *RINGKASAN KEUANGAN SAPAPA (${monthParam})*${isDemo ? ' [Mode Demo]' : ''}`,
    ``,
    `*Laporan Laba Rugi:*`,
    `• Pendapatan Kotor: ${formatRupiah(income.pendapatan_kotor)}`,
    `• Pot. Retur & Biaya MP: -${formatRupiah(income.potongan_retur + income.biaya_marketplace)}`,
    `• Pendapatan Bersih: ${formatRupiah(income.pendapatan_bersih)}`,
    `• Total HPP (+Packing): -${formatRupiah(income.total_hpp)}`,
    `• Laba Kotor: *${formatRupiah(income.laba_kotor)}*`,
    `• Biaya Ads: -${formatRupiah(income.biaya_ads)}`,
    `• Komisi Host & Ops: -${formatRupiah(income.komisi_host + income.biaya_operasional)}`,
    `• *LABA BERSIH*: *${formatRupiah(income.laba_bersih)}* (Margin *${income.margin_bersih_pct}%*)`,
    ``,
    `*Valuasi Stok Gudang Saat Ini:*`,
    `• Nilai Persediaan (HPP): *${formatRupiah(inventory.total_inventory_value)}*`,
    `• Total Fisik: ${formatNumber(inventory.total_stock_pcs)} pcs (${inventory.total_skus} SKU aktif)`,
  ].join('\n');

  return NextResponse.json({
    ok: true,
    is_demo: isDemo,
    month: monthParam,
    whatsapp_text: whatsappText,
    data: {
      income_statement: income,
      inventory_valuation: inventory,
    },
  });
}
