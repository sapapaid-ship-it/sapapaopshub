import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import {
  DEMO_AD_SPENDS,
  DEMO_FEE_SETTINGS,
  DEMO_PROFIT_MONTH,
} from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import {
  buildEstimatedOrderFeeBreakdown,
  ChannelFeeSettingRow,
  decodeOrderNotesWithFees,
} from '@/lib/marketplace-fees';

interface OrderForBiaya {
  id: string;
  order_no: string;
  channel: string;
  store_name: string | null;
  order_date: string;
  customer_name: string | null;
  status: string;
  gross_amount: number;
  admin_fee: number;
  net_amount: number;
  total_hpp: number;
  notes: string | null;
}

export async function GET() {
  const auth = await requireRole(['owner', 'admin_keuangan'], 'biaya');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  const todayWib = getTodayDateWIB();
  const monthPrefix = todayWib.slice(0, 7);

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      ad_spends: DEMO_AD_SPENDS,
      fee_settings: DEMO_FEE_SETTINGS,
      month_summary: {
        total_ads: DEMO_PROFIT_MONTH.total_ads,
        omzet_kotor: DEMO_PROFIT_MONTH.omzet_kotor,
        total_marketplace_fees: 0,
        total_hpp: 0,
        roas: DEMO_PROFIT_MONTH.roas,
        acos_pct: 0,
        order_count: 0,
        avg_ads_per_order: 0,
        net_profit_after_ads: 0,
        margin_after_ads_pct: 0,
      },
      actual_tiktok_telemetry: null,
      order_margin_preview: [],
    });
  }

  const [adsRes, feeRes, ordersMonthRes, settledTtRes] = await Promise.all([
    supabase
      .from('ad_spends')
      .select('*, products(name)')
      .order('ad_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(120),
    supabase
      .from('marketplace_fee_settings')
      .select('*')
      .order('channel', { ascending: true }),
    fetchAllRows<OrderForBiaya>(
      (from, to) =>
        supabase
          .from('orders')
          .select('id, order_no, channel, store_name, order_date, customer_name, status, gross_amount, admin_fee, net_amount, total_hpp, notes')
          .gte('order_date', `${monthPrefix}-01`)
          .neq('status', 'cancelled')
          .order('order_date', { ascending: false })
          .order('created_at', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 5000 }
    ),
    supabase
      .from('orders')
      .select('notes')
      .eq('channel', 'tiktok')
      .neq('status', 'cancelled')
      .ilike('notes', '%"s":"a"%')
      .order('order_date', { ascending: false })
      .limit(600),
  ]);

  if (adsRes.error) {
    return NextResponse.json({ ok: false, error: adsRes.error.message }, { status: 500 });
  }

  const feeSettingsList = (feeRes.data?.length ? feeRes.data : DEMO_FEE_SETTINGS) as ChannelFeeSettingRow[];
  const feeSettingMap = new Map<string, ChannelFeeSettingRow>();
  for (const fs of feeSettingsList) {
    feeSettingMap.set(String(fs.channel).toLowerCase(), fs);
  }

  const adSpends = (adsRes.data ?? []).map((a: Record<string, unknown>) => {
    const prod = a.products as { name?: string } | null;
    return {
      ...a,
      spend_amount: Number(a.spend_amount),
      product_name: prod?.name ?? null,
    };
  });

  // Hitung ringkasan Ads & Omzet per channel & tanggal bulan ini untuk alokasi Ads per pesanan
  const monthOrders = ordersMonthRes.data ?? [];
  const monthAdsRows = adSpends.filter((a) => String((a as Record<string, unknown>).ad_date || '').startsWith(monthPrefix));
  const totalAdsTableMonth = monthAdsRows.reduce((s, a) => s + Number(a.spend_amount || 0), 0);

  const adsByChanDate = new Map<string, number>();
  const adsByChannel = new Map<string, number>();
  for (const a of monthAdsRows) {
    const rec = a as Record<string, unknown>;
    const dt = String(rec.ad_date || '');
    const plat = String(rec.platform || '').toLowerCase();
    const ch = plat.includes('tiktok') ? 'tiktok' : plat.includes('shopee') ? 'shopee' : plat.includes('lazada') ? 'lazada' : 'other';
    const amt = Number(a.spend_amount || 0);
    adsByChannel.set(ch, (adsByChannel.get(ch) || 0) + amt);
    if (dt) adsByChanDate.set(`${ch}|${dt}`, (adsByChanDate.get(`${ch}|${dt}`) || 0) + amt);
  }

  const omzetByChanDate = new Map<string, number>();
  const omzetByChannel = new Map<string, number>();
  let omzetMonth = 0;
  let totalFeesMonth = 0;
  let totalNetMonth = 0;
  let totalHppMonth = 0;
  let totalGmvMaxInOrders = 0;

  const decodedOrders = monthOrders.map((o) => {
    const ch = String(o.channel || 'tiktok').toLowerCase();
    const gross = Number(o.gross_amount || 0);
    const hpp = Number(o.total_hpp || 0);
    const dec = decodeOrderNotesWithFees(o.notes);
    const fb =
      dec.breakdown ||
      buildEstimatedOrderFeeBreakdown({
        channel: ch,
        sellerRevenue: gross,
        feeSetting: feeSettingMap.get(ch) ?? null,
      });

    omzetMonth += gross;
    totalFeesMonth += fb.total_fees;
    totalNetMonth += fb.net_settlement;
    totalHppMonth += hpp;
    totalGmvMaxInOrders += Number(fb.gmv_max_ads_fee || 0);
    omzetByChannel.set(ch, (omzetByChannel.get(ch) || 0) + gross);
    if (o.order_date) {
      omzetByChanDate.set(`${ch}|${o.order_date}`, (omzetByChanDate.get(`${ch}|${o.order_date}`) || 0) + gross);
    }
    return { order: o, channel: ch, gross, hpp, fb };
  });

  const totalAdsEffective = Math.max(totalAdsTableMonth, totalGmvMaxInOrders);
  const extraAdsNotInOrderFees = Math.max(0, totalAdsEffective - totalGmvMaxInOrders);
  const netProfitAfterAdsMonth = totalNetMonth - totalHppMonth - extraAdsNotInOrderFees;
  const roasMonth =
    totalAdsEffective > 0 ? Number((omzetMonth / totalAdsEffective).toFixed(2)) : 0;
  const acosMonth =
    omzetMonth > 0 ? Number(((totalAdsEffective / omzetMonth) * 100).toFixed(2)) : 0;
  const avgAdsPerOrder =
    decodedOrders.length > 0 ? Math.round(totalAdsEffective / decodedOrders.length) : 0;
  const marginAfterAdsPct =
    omzetMonth > 0 ? Number(((netProfitAfterAdsMonth / omzetMonth) * 100).toFixed(1)) : 0;

  // Preview 25 pesanan terbaru dengan alokasi Biaya Ads & Margin Riil per pesanan
  const orderMarginPreview = decodedOrders.slice(0, 25).map(({ order, channel, gross, hpp, fb }) => {
    let adsCost = 0;
    let adsSource: 'actual' | 'allocated' | 'none' = 'none';
    if (fb.gmv_max_ads_fee > 0) {
      adsCost = fb.gmv_max_ads_fee;
      adsSource = 'actual';
    } else if (channel !== 'reseller' && gross > 0) {
      const dayKey = `${channel}|${order.order_date}`;
      const dayAds = adsByChanDate.get(dayKey) || 0;
      const dayOmz = omzetByChanDate.get(dayKey) || 0;
      const chAds = adsByChannel.get(channel) || 0;
      const chOmz = omzetByChannel.get(channel) || 0;
      const rate = dayAds > 0 && dayOmz > 0 ? dayAds / dayOmz : chAds > 0 && chOmz > 0 ? chAds / chOmz : 0;
      if (rate > 0) {
        adsCost = Math.round(gross * Math.min(0.45, rate));
        adsSource = 'allocated';
      }
    }
    const netProfit =
      adsSource === 'actual' ? fb.net_settlement - hpp : fb.net_settlement - hpp - adsCost;
    const marginPct = gross > 0 ? Number(((netProfit / gross) * 100).toFixed(1)) : 0;
    return {
      order_no: order.order_no,
      order_date: order.order_date,
      channel,
      customer_name: order.customer_name || 'Customer',
      gross_amount: gross,
      total_hpp: hpp,
      marketplace_fee: fb.total_fees,
      marketplace_fee_pct: fb.total_fees_pct,
      fee_source: fb.source,
      ads_cost: adsCost,
      ads_source: adsSource,
      ads_pct: gross > 0 ? Number(((adsCost / gross) * 100).toFixed(1)) : 0,
      net_settlement: fb.net_settlement,
      net_profit_after_ads: netProfit,
      margin_after_ads_pct: marginPct,
    };
  });

  // Telemetri aktual potongan TikTok dari pesanan yang sudah settlement resmi
  let sRev = 0,
    sPc = 0,
    sDc = 0,
    sPf = 0,
    sSf = 0,
    sFx = 0,
    sAd = 0,
    sAf = 0,
    sOt = 0,
    sTf = 0,
    sCnt = 0;
  for (const row of (settledTtRes.data ?? []) as Array<{ notes?: string | null }>) {
    const { breakdown } = decodeOrderNotesWithFees(row.notes);
    if (!breakdown || breakdown.source !== 'actual_settlement') continue;
    sCnt += 1;
    sRev += breakdown.seller_revenue;
    sPc += breakdown.platform_commission;
    sDc += breakdown.dynamic_commission;
    sPf += breakdown.program_cashback_fee;
    sSf += breakdown.shipping_program_fee;
    sFx += breakdown.fixed_process_fee;
    sAd += breakdown.gmv_max_ads_fee;
    sAf += breakdown.affiliate_commission;
    sOt += breakdown.other_fee;
    sTf += breakdown.total_fees;
  }
  const toPct = (v: number) => (sRev > 0 ? Number(((v / sRev) * 100).toFixed(2)) : 0);
  const actualTiktokTelemetry =
    sCnt > 0
      ? {
          settled_count: sCnt,
          total_revenue: sRev,
          platform_commission_pct: toPct(sPc),
          dynamic_commission_pct: toPct(sDc),
          program_cashback_pct: toPct(sPf),
          shipping_program_pct: toPct(sSf),
          other_pct: toPct(sOt),
          avg_fixed_fee: Math.round(sFx / sCnt),
          gmv_max_ads_pct: toPct(sAd),
          affiliate_pct: toPct(sAf),
          non_ads_marketplace_pct: toPct(sPc + sDc + sPf + sSf + sOt),
          recommended_admin_pct: toPct(sPc),
          recommended_program_pct: toPct(sDc + sPf + sSf + sOt),
          total_all_fees_pct: toPct(sTf),
        }
      : null;

  return NextResponse.json({
    ok: true,
    is_demo: false,
    ad_spends: adSpends,
    fee_settings: feeSettingsList,
    month_summary: {
      total_ads: totalAdsEffective,
      omzet_kotor: omzetMonth,
      total_marketplace_fees: totalFeesMonth,
      total_hpp: totalHppMonth,
      roas: roasMonth,
      acos_pct: acosMonth,
      order_count: decodedOrders.length,
      avg_ads_per_order: avgAdsPerOrder,
      net_profit_after_ads: netProfitAfterAdsMonth,
      margin_after_ads_pct: marginAfterAdsPct,
    },
    actual_tiktok_telemetry: actualTiktokTelemetry,
    order_margin_preview: orderMarginPreview,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_keuangan'], 'biaya');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    ad_date?: string;
    platform?: string;
    product_id?: string | null;
    campaign_name?: string;
    spend_amount?: number;
    notes?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const spend = Number(body.spend_amount);
  if (Number.isNaN(spend) || spend <= 0) {
    return NextResponse.json(
      { ok: false, error: 'Nominal biaya iklan harus lebih dari 0.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Biaya iklan berhasil dicatat.',
    });
  }

  const { error } = await supabase.from('ad_spends').insert({
    ad_date: body.ad_date || getTodayDateWIB(),
    platform: body.platform || 'shopee_ads',
    product_id: body.product_id || null,
    campaign_name: body.campaign_name || null,
    spend_amount: spend,
    notes: body.notes || null,
  });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(auth.user, {
    module: 'keuangan',
    action: 'create_ad_spend',
    target_id: String(body.platform || 'shopee_ads'),
    summary: `Catat biaya iklan ${body.platform || 'shopee_ads'} Rp ${spend.toLocaleString('id-ID')} (${body.campaign_name || 'Campaign'})`,
    metadata: { platform: body.platform, spend_amount: spend },
  });

  return NextResponse.json({
    ok: true,
    message: 'Biaya iklan berhasil disimpan.',
  });
}

export async function PUT(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_keuangan'], 'biaya');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    channel?: string;
    admin_fee_pct?: number;
    extra_program_fee_pct?: number;
    fixed_fee_per_order?: number;
    ops_packing_cost?: number;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  if (!body.channel) {
    return NextResponse.json({ ok: false, error: 'Channel wajib diisi.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: `Mode Demo: Pengaturan biaya ${body.channel.toUpperCase()} diperbarui.`,
    });
  }

  const { error } = await supabase.from('marketplace_fee_settings').upsert(
    {
      channel: body.channel,
      admin_fee_pct: Number(body.admin_fee_pct || 0),
      extra_program_fee_pct: Number(body.extra_program_fee_pct || 0),
      fixed_fee_per_order: Number(body.fixed_fee_per_order || 0),
      ops_packing_cost: Number(body.ops_packing_cost || 0),
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'channel' }
  );

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    message: `Pengaturan biaya ${body.channel.toUpperCase()} berhasil disimpan.`,
  });
}
