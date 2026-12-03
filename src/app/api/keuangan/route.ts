import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import {
  DEMO_BALANCE_SHEET_ITEMS,
  DEMO_INCOME_STATEMENT,
  DEMO_INVENTORY_VALUATION,
} from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import { BalanceSheetGroup, IncomeStatementData } from '@/lib/types';

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner'], 'keuangan');
  if (auth.errorResponse) return auth.errorResponse;

  const monthParam =
    req.nextUrl.searchParams.get('month') || getTodayDateWIB().slice(0, 7);
  const startParam = req.nextUrl.searchParams.get('start') || '';
  const endParam = req.nextUrl.searchParams.get('end') || '';

  const supabase = getSupabaseAdmin();

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      income_statement: {
        ...DEMO_INCOME_STATEMENT,
        period_label:
          startParam && endParam ? `${startParam} s/d ${endParam}` : monthParam,
      },
      inventory_valuation: DEMO_INVENTORY_VALUATION,
      balance_sheet_items: DEMO_BALANCE_SHEET_ITEMS,
      accumulated_net_profit: DEMO_INCOME_STATEMENT.laba_bersih,
    });
  }

  const [invRes, bsRes, allMonthsRes] = await Promise.all([
    supabase.from('v_inventory_valuation').select('*').maybeSingle(),
    supabase
      .from('balance_sheet_items')
      .select('*')
      .order('group_type', { ascending: true })
      .order('id', { ascending: true }),
    supabase.from('v_monthly_income_statement').select('*'),
  ]);

  let incomeStatement: IncomeStatementData;

  if (startParam && endParam) {
    // Hitung Laba Rugi berdasarkan rentang tanggal spesifik
    const [ordRes, retRes, adsRes, hostRes, cfRes] = await Promise.all([
      supabase
        .from('orders')
        .select('channel, gross_amount, admin_fee, total_hpp')
        .neq('status', 'cancelled')
        .gte('order_date', startParam)
        .lte('order_date', endParam),
      supabase
        .from('returns')
        .select('refund_amount')
        .in('status', ['valid_restock', 'valid_damaged'])
        .gte('created_at', `${startParam}T00:00:00+07:00`)
        .lte('created_at', `${endParam}T23:59:59+07:00`),
      supabase
        .from('ad_spends')
        .select('spend_amount')
        .gte('ad_date', startParam)
        .lte('ad_date', endParam),
      supabase
        .from('hosts_affiliates')
        .select('base_fee, commission_amount')
        .gte('session_date', startParam)
        .lte('session_date', endParam),
      supabase
        .from('cashflow')
        .select('amount')
        .eq('flow_type', 'out')
        .gte('flow_date', startParam)
        .lte('flow_date', endParam),
    ]);

    const orders = ordRes.data ?? [];
    const sumCh = (ch: string) =>
      orders
        .filter((o: { channel: string }) => o.channel === ch)
        .reduce((s: number, o: { gross_amount: number }) => s + Number(o.gross_amount || 0), 0);

    const omzetShopee = sumCh('shopee');
    const omzetTiktok = sumCh('tiktok');
    const omzetLazada = sumCh('lazada');
    const omzetReseller = sumCh('reseller');
    const pendapatanKotor = omzetShopee + omzetTiktok + omzetLazada + omzetReseller;
    const biayaMarketplace = orders.reduce(
      (s: number, o: { admin_fee: number }) => s + Number(o.admin_fee || 0),
      0
    );
    const totalHpp = orders.reduce(
      (s: number, o: { total_hpp: number }) => s + Number(o.total_hpp || 0),
      0
    );
    const potonganRetur = (retRes.data ?? []).reduce(
      (s: number, r: { refund_amount: number }) => s + Number(r.refund_amount || 0),
      0
    );
    const biayaAds = (adsRes.data ?? []).reduce(
      (s: number, a: { spend_amount: number }) => s + Number(a.spend_amount || 0),
      0
    );
    const komisiHost = (hostRes.data ?? []).reduce(
      (s: number, h: { base_fee: number; commission_amount: number }) =>
        s + Number(h.base_fee || 0) + Number(h.commission_amount || 0),
      0
    );
    const biayaOperasional = (cfRes.data ?? []).reduce(
      (s: number, c: { amount: number }) => s + Number(c.amount || 0),
      0
    );

    const pendapatanBersih = pendapatanKotor - potonganRetur - biayaMarketplace;
    const labaKotor = pendapatanBersih - totalHpp;
    const labaBersih = labaKotor - biayaAds - komisiHost - biayaOperasional;

    incomeStatement = {
      period_label: `${startParam} s/d ${endParam}`,
      omzet_shopee: omzetShopee,
      omzet_tiktok: omzetTiktok,
      omzet_lazada: omzetLazada,
      omzet_reseller: omzetReseller,
      pendapatan_kotor: pendapatanKotor,
      potongan_retur: potonganRetur,
      biaya_marketplace: biayaMarketplace,
      pendapatan_bersih: pendapatanBersih,
      total_hpp: totalHpp,
      laba_kotor: labaKotor,
      biaya_ads: biayaAds,
      komisi_host: komisiHost,
      biaya_operasional: biayaOperasional,
      laba_bersih: labaBersih,
      margin_bersih_pct:
        pendapatanKotor > 0
          ? Number(((labaBersih / pendapatanKotor) * 100).toFixed(2))
          : 0,
    };
  } else {
    const foundMonth = (allMonthsRes.data ?? []).find(
      (m: { report_month: string }) => m.report_month === monthParam
    );
    incomeStatement = foundMonth
      ? {
          period_label: foundMonth.report_month,
          omzet_shopee: Number(foundMonth.omzet_shopee),
          omzet_tiktok: Number(foundMonth.omzet_tiktok),
          omzet_lazada: Number(foundMonth.omzet_lazada),
          omzet_reseller: Number(foundMonth.omzet_reseller),
          pendapatan_kotor: Number(foundMonth.pendapatan_kotor),
          potongan_retur: Number(foundMonth.potongan_retur),
          biaya_marketplace: Number(foundMonth.biaya_marketplace),
          pendapatan_bersih: Number(foundMonth.pendapatan_bersih),
          total_hpp: Number(foundMonth.total_hpp),
          laba_kotor: Number(foundMonth.laba_kotor),
          biaya_ads: Number(foundMonth.biaya_ads),
          komisi_host: Number(foundMonth.komisi_host),
          biaya_operasional: Number(foundMonth.biaya_operasional),
          laba_bersih: Number(foundMonth.laba_bersih),
          margin_bersih_pct: Number(foundMonth.margin_bersih_pct),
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
  }

  const accumulatedNetProfit = (allMonthsRes.data ?? []).reduce(
    (s: number, m: { laba_bersih: number }) => s + Number(m.laba_bersih || 0),
    0
  );

  return NextResponse.json({
    ok: true,
    is_demo: false,
    income_statement: incomeStatement,
    inventory_valuation: invRes.data ?? {
      total_inventory_value: 0,
      total_stock_pcs: 0,
      total_skus: 0,
    },
    balance_sheet_items: (bsRes.data ?? []).map((b: Record<string, unknown>) => ({
      ...b,
      amount: Number(b.amount),
    })),
    accumulated_net_profit: accumulatedNetProfit,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner'], 'keuangan');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    id?: number;
    group_type?: BalanceSheetGroup;
    account_name?: string;
    amount?: number;
    notes?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  if (!body.group_type || !body.account_name) {
    return NextResponse.json(
      { ok: false, error: 'group_type dan account_name wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: `Mode Demo: Pos neraca "${body.account_name}" diperbarui.`,
    });
  }

  if (body.id) {
    const { error } = await supabase
      .from('balance_sheet_items')
      .update({
        group_type: body.group_type,
        account_name: body.account_name.trim(),
        amount: Number(body.amount || 0),
        notes: body.notes || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', body.id);

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true, message: 'Pos neraca diperbarui.' });
  }

  const { error } = await supabase.from('balance_sheet_items').insert({
    entry_date: getTodayDateWIB(),
    group_type: body.group_type,
    account_name: body.account_name.trim(),
    amount: Number(body.amount || 0),
    notes: body.notes || null,
  });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, message: 'Pos neraca ditambahkan.' });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireRole(['owner'], 'keuangan');
  if (auth.errorResponse) return auth.errorResponse;

  const id = req.nextUrl.searchParams.get('id');
  if (!id) {
    return NextResponse.json({ ok: false, error: 'id wajib diisi.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Pos neraca dihapus.',
    });
  }

  const { error } = await supabase
    .from('balance_sheet_items')
    .delete()
    .eq('id', Number(id));

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, message: 'Pos neraca dihapus.' });
}
