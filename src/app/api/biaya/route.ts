import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import {
  DEMO_AD_SPENDS,
  DEMO_FEE_SETTINGS,
  DEMO_PROFIT_MONTH,
} from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';

export async function GET() {
  const auth = await requireRole(['owner', 'admin_keuangan'], 'biaya');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  const monthPrefix = getTodayDateWIB().slice(0, 7);

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      ad_spends: DEMO_AD_SPENDS,
      fee_settings: DEMO_FEE_SETTINGS,
      month_summary: {
        total_ads: DEMO_PROFIT_MONTH.total_ads,
        omzet_kotor: DEMO_PROFIT_MONTH.omzet_kotor,
        roas: DEMO_PROFIT_MONTH.roas,
      },
    });
  }

  const [adsRes, feeRes, profitRes] = await Promise.all([
    supabase
      .from('ad_spends')
      .select('*, products(name)')
      .order('ad_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(100),
    supabase
      .from('marketplace_fee_settings')
      .select('*')
      .order('channel', { ascending: true }),
    supabase
      .from('v_daily_profit_summary')
      .select('report_date, omzet_kotor, total_ads')
      .gte('report_date', `${monthPrefix}-01`),
  ]);

  if (adsRes.error) {
    return NextResponse.json({ ok: false, error: adsRes.error.message }, { status: 500 });
  }

  const adSpends = (adsRes.data ?? []).map((a: Record<string, unknown>) => {
    const prod = a.products as { name?: string } | null;
    return {
      ...a,
      spend_amount: Number(a.spend_amount),
      product_name: prod?.name ?? null,
    };
  });

  const monthRows = profitRes.data ?? [];
  const totalAdsMonth = monthRows.reduce(
    (s: number, r: { total_ads: number }) => s + Number(r.total_ads || 0),
    0
  );
  const omzetMonth = monthRows.reduce(
    (s: number, r: { omzet_kotor: number }) => s + Number(r.omzet_kotor || 0),
    0
  );
  const roasMonth =
    totalAdsMonth > 0 ? Number((omzetMonth / totalAdsMonth).toFixed(2)) : 0;

  return NextResponse.json({
    ok: true,
    is_demo: false,
    ad_spends: adSpends,
    fee_settings: feeRes.data?.length ? feeRes.data : DEMO_FEE_SETTINGS,
    month_summary: {
      total_ads: totalAdsMonth,
      omzet_kotor: omzetMonth,
      roas: roasMonth,
    },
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
