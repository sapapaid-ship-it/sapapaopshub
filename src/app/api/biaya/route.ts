import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { getOrComputePersistentCache, invalidatePersistentPrefix } from '@/lib/persistent-cache';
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
import {
  allocateOrderAdsCost,
  DEFAULT_TIKTOK_ADS_MODE,
  DEFAULT_TIKTOK_DAILY_EXTRA_ADS,
  getDailyExtraAdsConfig,
  saveDailyExtraAdsConfig,
  syncDailyExtraAdsSpend,
} from '@/lib/daily-extra-ads';
import { applyAdsPpn, calcAdsPpnTax } from '@/lib/ads-tax';
import { DEFAULT_OPS_PACKING_PER_PCS } from '@/lib/margin';

export const maxDuration = 60;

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
  order_items?: Array<{ qty?: number }> | null;
}

export async function GET() {
  const auth = await requireRole(['owner', 'viewer']);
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
      daily_extra_ads_config: {
        tiktok_daily_extra_ads: DEFAULT_TIKTOK_DAILY_EXTRA_ADS,
        tiktok_ads_mode: DEFAULT_TIKTOK_ADS_MODE,
        shopee_daily_extra_ads: 0,
      },
    });
  }

  const computedBiaya = await getOrComputePersistentCache(
    supabase,
    `biaya:computed:${monthPrefix}`,
    async () => {
    const [adsRes, feeRes, ordersMonthRes, dailyExtraCfg] = await Promise.all([
      fetchAllRows<Record<string, unknown>>(
        (from, to) =>
          supabase
            .from('ad_spends')
            .select('*, products(name)')
            .gte('ad_date', `${monthPrefix}-01`)
            .order('ad_date', { ascending: false })
            .order('created_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000, concurrency: 3 }
      ),
      supabase
        .from('marketplace_fee_settings')
        .select('*')
        .order('channel', { ascending: true }),
      fetchAllRows<OrderForBiaya>(
        (from, to) =>
          supabase
            .from('orders')
            .select('id, order_no, channel, store_name, order_date, customer_name, status, gross_amount, admin_fee, net_amount, total_hpp, notes, order_items(qty)')
            .gte('order_date', `${monthPrefix}-01`)
            .not('status', 'in', '("cancelled","returned")')
            .order('order_date', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 50000, concurrency: 5 }
      ),
      getDailyExtraAdsConfig(supabase),
    ]);

    if (adsRes.error) {
      return { error: adsRes.error.message, payload: null };
    }

  const feeSettingsList = (feeRes.data?.length ? feeRes.data : DEMO_FEE_SETTINGS) as ChannelFeeSettingRow[];
  const feeSettingMap = new Map<string, ChannelFeeSettingRow>();
  for (const fs of feeSettingsList) {
    feeSettingMap.set(String(fs.channel).toLowerCase(), fs);
  }

  const adSpends = (adsRes.data ?? []).map((a: Record<string, unknown>) => {
    const prod = a.products as { name?: string } | null;
    const rawSpend = Number(a.spend_amount || 0);
    return {
      ...a,
      spend_amount: rawSpend,
      spend_amount_with_ppn: applyAdsPpn(rawSpend),
      ppn_amount: calcAdsPpnTax(rawSpend),
      product_name: prod?.name ?? null,
    };
  });

  // Hitung ringkasan Ads & Omzet per channel & tanggal bulan ini (pisahkan GMV Max vs Extra Top-Up, incl. PPN 11%)
  const monthOrders = ordersMonthRes.data ?? [];
  const monthAdsRows = adSpends.filter((a) => String((a as Record<string, unknown>).ad_date || '').startsWith(monthPrefix));
  const totalAdsBeforePpnMonth = monthAdsRows.reduce((s, a) => s + Number(a.spend_amount || 0), 0);
  const totalAdsTableMonth = monthAdsRows.reduce((s, a) => s + applyAdsPpn(Number(a.spend_amount || 0)), 0);

  const adsTotalByChanDate = new Map<string, number>();
  const adsExtraByChanDate = new Map<string, number>();
  const adsTotalByChannel = new Map<string, number>();
  const adsTotalByChannelRaw = new Map<string, number>();
  const adsExtraByChannel = new Map<string, number>();
  const datesWithAdsByChan = new Map<string, Set<string>>();

  for (const a of monthAdsRows) {
    const rec = a as Record<string, unknown>;
    const dt = String(rec.ad_date || '');
    const plat = String(rec.platform || '').toLowerCase();
    const ch = plat.includes('tiktok') ? 'tiktok' : plat.includes('shopee') ? 'shopee' : plat.includes('lazada') ? 'lazada' : 'other';
    const amt = applyAdsPpn(Number(a.spend_amount || 0));
    const isGmvSettlement = String(rec.settlement_batch_key || '').startsWith('tiktok_gmv_max_');
    adsTotalByChannel.set(ch, (adsTotalByChannel.get(ch) || 0) + amt);
    adsTotalByChannelRaw.set(ch, (adsTotalByChannelRaw.get(ch) || 0) + amt);
    if (!isGmvSettlement) {
      adsExtraByChannel.set(ch, (adsExtraByChannel.get(ch) || 0) + amt);
    }
    if (dt) {
      const k = `${ch}|${dt}`;
      adsTotalByChanDate.set(k, (adsTotalByChanDate.get(k) || 0) + amt);
      if (!isGmvSettlement) {
        adsExtraByChanDate.set(k, (adsExtraByChanDate.get(k) || 0) + amt);
      }
      if (!datesWithAdsByChan.has(ch)) datesWithAdsByChan.set(ch, new Set());
      datesWithAdsByChan.get(ch)!.add(dt);
    }
  }

  const omzetByChanDate = new Map<string, number>();
  const omzetByChannel = new Map<string, number>();
  let omzetMonth = 0;
  let totalFeesMonth = 0;
  let totalNetMonth = 0;
  let totalHppMonth = 0;
  let totalOpsPackingMonth = 0;
  let totalGmvMaxInOrders = 0;
  let totalAffiliateMonth = 0;

  const decodedOrders = monthOrders.map((o) => {
    const ch = String(o.channel || 'tiktok').toLowerCase();
    const gross = Number(o.gross_amount || 0);
    const hpp = Number(o.total_hpp || 0);
    const dec = decodeOrderNotesWithFees(o.notes, ch);
    const fb =
      dec.breakdown ||
      buildEstimatedOrderFeeBreakdown({
        channel: ch,
        sellerRevenue: gross,
        feeSetting: feeSettingMap.get(ch) ?? null,
      });

    const oItems = Array.isArray(o.order_items) ? o.order_items : [];
    const orderPcs = Math.max(
      1,
      oItems.reduce((s, it) => s + Math.max(0, Number(it.qty || 0)), 0)
    );
    const feeCfg = feeSettingMap.get(ch);
    const opsPackUnit = feeCfg
      ? Math.max(0, Number(feeCfg.ops_packing_cost ?? 0))
      : DEFAULT_OPS_PACKING_PER_PCS;
    const opsPacking = orderPcs * opsPackUnit;

    omzetMonth += gross;
    totalFeesMonth += fb.total_fees;
    totalNetMonth += fb.net_settlement;
    totalHppMonth += hpp;
    totalOpsPackingMonth += opsPacking;
    // Hanya TikTok yang memotong GMV Max Ads di dalam settlement DAN mencatatnya terpisah di ad_spends
    if (ch === 'tiktok') {
      totalGmvMaxInOrders += Number(fb.gmv_max_ads_fee || 0);
    }
    totalAffiliateMonth += Number(fb.affiliate_commission || 0);
    if (o.order_date) {
      omzetByChanDate.set(`${ch}|${o.order_date}`, (omzetByChanDate.get(`${ch}|${o.order_date}`) || 0) + gross);
    }
    return { order: o, channel: ch, gross, hpp, opsPacking, fb };
  });

  for (const [ch, dtSet] of datesWithAdsByChan.entries()) {
    let sumFullOmz = 0;
    let sumFullAds = 0;
    let sumFullExtra = 0;
    const minFullOmz = ch === 'shopee' ? 3_000_000 : 10_000_000;
    for (const dt of dtSet) {
      const k = `${ch}|${dt}`;
      const omz = omzetByChanDate.get(k) || 0;
      if (omz >= minFullOmz) {
        sumFullOmz += omz;
        sumFullAds += adsTotalByChanDate.get(k) || 0;
        sumFullExtra += adsExtraByChanDate.get(k) || 0;
      }
    }
    if (sumFullOmz > 0) {
      omzetByChannel.set(ch, sumFullOmz);
      adsTotalByChannel.set(ch, sumFullAds);
      adsExtraByChannel.set(ch, sumFullExtra);
    } else {
      let fallbackOmz = 0;
      for (const dt of dtSet) fallbackOmz += omzetByChanDate.get(`${ch}|${dt}`) || 0;
      omzetByChannel.set(ch, fallbackOmz);
    }
  }

  // Hitung per-channel agar GMV Max TikTok TIDAK pernah menelan biaya Shopee/Meta Ads! (incl. PPN 11%)
  const tiktokAdsTableMonth = adsTotalByChannelRaw.get('tiktok') || 0;
  const nonTiktokAdsTableMonth = Math.max(0, totalAdsTableMonth - tiktokAdsTableMonth);
  const tiktokAdsBeforePpnMonth = monthAdsRows
    .filter((a) => String((a as Record<string, unknown>).platform || '').toLowerCase().includes('tiktok'))
    .reduce((s, a) => s + Number(a.spend_amount || 0), 0);
  const nonTiktokAdsBeforePpnMonth = Math.max(0, totalAdsBeforePpnMonth - tiktokAdsBeforePpnMonth);
  const tiktokAdsEffective = Math.max(tiktokAdsTableMonth, applyAdsPpn(totalGmvMaxInOrders));
  const totalAdsEffective = tiktokAdsEffective + nonTiktokAdsTableMonth;
  const totalAdsBeforePpnEffective =
    Math.max(tiktokAdsBeforePpnMonth, totalGmvMaxInOrders) + nonTiktokAdsBeforePpnMonth;
  const extraAdsNotInOrderFees =
    Math.max(0, tiktokAdsEffective - totalGmvMaxInOrders) + nonTiktokAdsTableMonth;
  const netProfitAfterAdsMonth =
    totalNetMonth - totalHppMonth - totalOpsPackingMonth - extraAdsNotInOrderFees;
  const roasMonth =
    totalAdsEffective > 0 ? Number((omzetMonth / totalAdsEffective).toFixed(2)) : 0;
  const acosMonth =
    omzetMonth > 0 ? Number(((totalAdsEffective / omzetMonth) * 100).toFixed(2)) : 0;
  const avgAdsPerOrder =
    decodedOrders.length > 0 ? Math.round(totalAdsEffective / decodedOrders.length) : 0;
  const marginAfterAdsPct =
    omzetMonth > 0 ? Number(((netProfitAfterAdsMonth / omzetMonth) * 100).toFixed(1)) : 0;

  // Preview 25 pesanan terbaru dengan alokasi Biaya Ads & Margin Riil per pesanan
  const orderMarginPreview = decodedOrders.slice(0, 25).map(({ order, channel, gross, hpp, opsPacking, fb }) => {
    const alloc = allocateOrderAdsCost({
      channel,
      orderDate: order.order_date,
      grossAmount: gross,
      isDeadOrder: false,
      actualGmvMaxAds: channel === 'tiktok' ? Number(fb.gmv_max_ads_fee || 0) : 0,
      dayTotalAds: adsTotalByChanDate.get(`${channel}|${order.order_date}`) || 0,
      dayExtraAds: adsExtraByChanDate.get(`${channel}|${order.order_date}`) || 0,
      dayOmzet: omzetByChanDate.get(`${channel}|${order.order_date}`) || 0,
      rollingChannelAds: adsTotalByChannel.get(channel) || 0,
      rollingChannelExtraAds: adsExtraByChannel.get(channel) || 0,
      rollingChannelOmzet: omzetByChannel.get(channel) || 0,
    });
    const netProfit = fb.net_settlement - hpp - opsPacking - alloc.extra_ads_deduct_from_net;
    const marginPct = gross > 0 ? Number(((netProfit / gross) * 100).toFixed(1)) : 0;
    return {
      order_no: order.order_no,
      order_date: order.order_date,
      channel,
      customer_name: order.customer_name || 'Customer',
      gross_amount: gross,
      total_hpp: hpp,
      ops_packing_cost: opsPacking,
      marketplace_fee: fb.total_fees,
      marketplace_fee_pct: fb.total_fees_pct,
      fee_source: fb.source,
      ads_cost: alloc.ads_cost,
      ads_source: alloc.ads_source,
      ads_pct: alloc.ads_pct,
      net_settlement: fb.net_settlement,
      net_profit_after_ads: netProfit,
      margin_after_ads_pct: marginPct,
    };
  });

  // Telemetri aktual potongan Shopee dari pesanan yang sudah Escrow resmi
  const computeTelemetry = (rows: Array<{ notes?: string | null }>, ch: string) => {
    let rev = 0,
      pc = 0,
      dc = 0,
      pf = 0,
      sf = 0,
      fx = 0,
      tx = 0,
      ad = 0,
      af = 0,
      ot = 0,
      tf = 0,
      cnt = 0;
    for (const row of rows) {
      const { breakdown } = decodeOrderNotesWithFees(row.notes, ch);
      if (!breakdown || breakdown.source !== 'actual_settlement') continue;
      cnt += 1;
      rev += breakdown.seller_revenue;
      pc += breakdown.platform_commission;
      dc += breakdown.dynamic_commission;
      pf += breakdown.program_cashback_fee;
      sf += breakdown.shipping_program_fee;
      fx += breakdown.fixed_process_fee;
      tx += breakdown.pph22_tax;
      ad += breakdown.gmv_max_ads_fee;
      af += breakdown.affiliate_commission;
      ot += breakdown.other_fee;
      tf += breakdown.total_fees;
    }
    const pct = (v: number) => (rev > 0 ? Number(((v / rev) * 100).toFixed(2)) : 0);
    if (cnt === 0) return null;
    const isShopee = ch === 'shopee';
    const extraNonAds = isShopee ? dc + pf + sf + tx + ad + ot : dc + pf + sf + tx + ot;
    return {
      settled_count: cnt,
      total_revenue: rev,
      platform_commission_pct: pct(pc),
      dynamic_commission_pct: pct(dc),
      program_cashback_pct: pct(pf),
      shipping_program_pct: pct(sf),
      pph22_pct: pct(tx),
      other_pct: pct(ot),
      avg_fixed_fee: Math.round(fx / cnt),
      gmv_max_ads_pct: pct(ad),
      affiliate_pct: pct(af),
      non_ads_marketplace_pct: pct(pc + extraNonAds),
      recommended_admin_pct: pct(pc),
      recommended_program_pct: pct(extraNonAds),
      total_all_fees_pct: pct(tf),
    };
  };

  // Hitung telemetri aktual langsung dari `decodedOrders` di memori (menghapus 2 full-table ILIKE scan berat!)
  const settledTiktokRows = decodedOrders
    .filter((d) => d.channel === 'tiktok' && d.fb.source === 'actual_settlement')
    .slice(0, 600)
    .map((d) => ({ notes: d.order.notes }));
  const settledShopeeRows = decodedOrders
    .filter((d) => d.channel === 'shopee' && d.fb.source === 'actual_settlement')
    .slice(0, 600)
    .map((d) => ({ notes: d.order.notes }));

  const actualTiktokTelemetry = computeTelemetry(settledTiktokRows, 'tiktok');
  const actualShopeeTelemetry = computeTelemetry(settledShopeeRows, 'shopee');

    return {
      error: null as string | null,
      payload: {
        ok: true,
        is_demo: false,
        ad_spends: adSpends,
        fee_settings: feeSettingsList,
        month_summary: {
          total_ads: totalAdsEffective,
          total_ads_before_ppn: totalAdsBeforePpnEffective,
          ads_ppn_amount: Math.max(0, totalAdsEffective - totalAdsBeforePpnEffective),
          omzet_kotor: omzetMonth,
          total_marketplace_fees: totalFeesMonth,
          total_affiliate_fees: totalAffiliateMonth,
          affiliate_pct:
            omzetMonth > 0 ? Number(((totalAffiliateMonth / omzetMonth) * 100).toFixed(2)) : 0,
          total_hpp: totalHppMonth,
          total_ops_packing: totalOpsPackingMonth,
          roas: roasMonth,
          acos_pct: acosMonth,
          order_count: decodedOrders.length,
          avg_ads_per_order: avgAdsPerOrder,
          net_profit_after_ads: netProfitAfterAdsMonth,
          margin_after_ads_pct: marginAfterAdsPct,
        },
        actual_tiktok_telemetry: actualTiktokTelemetry,
        actual_shopee_telemetry: actualShopeeTelemetry,
        order_margin_preview: orderMarginPreview,
        daily_extra_ads_config: dailyExtraCfg,
      },
    };
  });

  if (computedBiaya.error || !computedBiaya.payload) {
    return NextResponse.json(
      { ok: false, error: computedBiaya.error || 'Gagal memuat data biaya.' },
      { status: 500 }
    );
  }

  return NextResponse.json(computedBiaya.payload, {
    headers: { 'Cache-Control': 'private, max-age=15, stale-while-revalidate=60' },
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    action?: string;
    tiktok_daily_extra_ads?: number;
    tiktok_ads_mode?: 'total_target' | 'extra_only';
    shopee_daily_extra_ads?: number;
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

  const supabase = getSupabaseAdmin();

  if (body.action === 'save_daily_extra_ads') {
    if (!supabase) {
      return NextResponse.json({
        ok: true,
        is_demo: true,
        message: 'Mode Demo: Pengaturan biaya Ads harian disimpan.',
      });
    }
    const saved = await saveDailyExtraAdsConfig(supabase, {
      tiktok_daily_extra_ads: Number(body.tiktok_daily_extra_ads ?? 0),
      tiktok_ads_mode: body.tiktok_ads_mode === 'extra_only' ? 'extra_only' : 'total_target',
      ...(body.shopee_daily_extra_ads !== undefined
        ? { shopee_daily_extra_ads: Number(body.shopee_daily_extra_ads) }
        : {}),
    });
    const syncRes = await syncDailyExtraAdsSpend(supabase);
    const modeLabel =
      saved.tiktok_ads_mode === 'total_target' ? 'Target Total Harian' : 'Tambahan Luar Settlement';
    await logActivity(auth.user, {
      module: 'keuangan',
      action: 'save_daily_extra_ads',
      target_id: 'tiktok_ads',
      summary: `Set Biaya Ads Harian TikTok (${modeLabel}) Rp ${saved.tiktok_daily_extra_ads.toLocaleString('id-ID')}/hari (${syncRes.dates_synced.length} hari aktif disinkronkan)`,
      metadata: { ...saved, ...syncRes },
    });
    invalidateServerCache('biaya:');
    invalidateServerCache('keuangan:');
    invalidateServerCache('dashboard:');
    invalidateServerCache('dashboard-insights:');
    invalidateServerCache('seller-center:');
    invalidateServerCache('produk:');
    await Promise.all([
      invalidatePersistentPrefix(supabase, 'biaya:'),
      invalidatePersistentPrefix(supabase, 'dashboard:'),
      invalidatePersistentPrefix(supabase, 'keuangan:'),
      invalidatePersistentPrefix(supabase, 'produk:'),
    ]);
    return NextResponse.json({
      ok: true,
      daily_extra_ads_config: saved,
      sync_result: syncRes,
      message: `Biaya Ads Harian TikTok (${modeLabel}) Rp ${saved.tiktok_daily_extra_ads.toLocaleString('id-ID')}/hari tersimpan & langsung tersinkron untuk ${syncRes.dates_synced.length} hari aktif!`,
    });
  }

  const spend = Number(body.spend_amount);
  if (Number.isNaN(spend) || spend <= 0) {
    return NextResponse.json(
      { ok: false, error: 'Nominal biaya iklan harus lebih dari 0.' },
      { status: 400 }
    );
  }

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Biaya iklan berhasil dicatat.',
    });
  }

  const platform = String(body.platform || 'shopee_ads');
  const defaultStoreName = platform.includes('shopee')
    ? 'SAPAPA GROUP'
    : platform.includes('tiktok')
      ? 'TikTok SAPAPA'
      : null;

  const { error } = await supabase.from('ad_spends').insert({
    ad_date: body.ad_date || getTodayDateWIB(),
    platform,
    store_name: defaultStoreName,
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
  invalidateServerCache('biaya:');
  invalidateServerCache('fee:');
  invalidateServerCache('keuangan:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('dashboard-insights:');
  invalidateServerCache('seller-center:');
  invalidateServerCache('produk:');
  await Promise.all([
    invalidatePersistentPrefix(supabase, 'biaya:'),
    invalidatePersistentPrefix(supabase, 'dashboard:'),
    invalidatePersistentPrefix(supabase, 'keuangan:'),
    invalidatePersistentPrefix(supabase, 'produk:'),
  ]);

  return NextResponse.json({
    ok: true,
    message: 'Biaya iklan berhasil disimpan.',
  });
}

export async function PUT(req: NextRequest) {
  const auth = await requireRole(['owner']);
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

  invalidateServerCache('biaya:');
  invalidateServerCache('fee:');
  invalidateServerCache('sync:catalog:');
  invalidateServerCache('keuangan:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('dashboard-insights:');
  invalidateServerCache('seller-center:');
  invalidateServerCache('produk:');
  await Promise.all([
    invalidatePersistentPrefix(supabase, 'biaya:'),
    invalidatePersistentPrefix(supabase, 'dashboard:'),
    invalidatePersistentPrefix(supabase, 'keuangan:'),
    invalidatePersistentPrefix(supabase, 'in-transit:'),
    invalidatePersistentPrefix(supabase, 'produk:'),
  ]);

  return NextResponse.json({
    ok: true,
    message: `Pengaturan biaya ${body.channel.toUpperCase()} berhasil disimpan.`,
  });
}
