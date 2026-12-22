import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import {
  disconnectTikTokMarketing,
  getTikTokMarketingConfig,
  saveTikTokMarketingConfig,
  syncTikTokMarketingAdsRealtime,
  toPublicTikTokMarketingStatus,
} from '@/lib/tiktok-marketing-api';

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  const redirectUrl = `${req.nextUrl.origin}/api/integrations/tiktok-ads/callback`;
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      config: {
        app_id: '',
        has_secret: false,
        connected: false,
        advertiser_id: '',
        advertiser_name: '',
        gmv_store_id: '',
        connected_at: null,
        last_sync_at: null,
        last_sync_note: null,
        last_today_spend: 0,
      },
      redirect_url: redirectUrl,
    });
  }

  const cfg = await getTikTokMarketingConfig(supabase);
  return NextResponse.json({
    ok: true,
    config: toPublicTikTokMarketingStatus(cfg),
    redirect_url: redirectUrl,
  });
}

export async function POST(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    action?: 'save_config' | 'sync_realtime' | 'disconnect';
    app_id?: string;
    app_secret?: string;
    access_token?: string;
    advertiser_id?: string;
    advertiser_name?: string;
    gmv_store_id?: string;
    days_back?: number;
  };

  if (body.action === 'disconnect') {
    await disconnectTikTokMarketing(supabase);
    await logActivity(user, {
      module: 'integrasi',
      action: 'disconnect_tiktok_ads',
      summary: 'Memutus koneksi OAuth TikTok Marketing API (Ads Real-Time)',
    });
    const cfg = await getTikTokMarketingConfig(supabase);
    return NextResponse.json({
      ok: true,
      config: toPublicTikTokMarketingStatus(cfg),
      message: 'Koneksi TikTok Marketing API diputus.',
    });
  }

  if (body.action === 'sync_realtime') {
    const res = await syncTikTokMarketingAdsRealtime(supabase, {
      daysBack: Number(body.days_back || 7),
    });
    const cfg = await getTikTokMarketingConfig(supabase);
    await logActivity(user, {
      module: 'keuangan',
      action: 'sync_tiktok_ads_realtime',
      summary: res.message,
      metadata: {
        ok: res.ok,
        today_spend_rp: res.today_spend_rp,
        total_period_spend_rp: res.total_period_spend_rp,
      },
    });
    return NextResponse.json(
      {
        ok: res.ok,
        config: toPublicTikTokMarketingStatus(cfg),
        result: res,
        message: res.message,
        error: res.error,
      },
      { status: res.ok ? 200 : 400 }
    );
  }

  // Default: save_config
  const saved = await saveTikTokMarketingConfig(supabase, {
    app_id: body.app_id,
    app_secret: body.app_secret,
    access_token: body.access_token,
    advertiser_id: body.advertiser_id,
    advertiser_name: body.advertiser_name,
    gmv_store_id: body.gmv_store_id,
    connected_at: body.access_token && body.advertiser_id ? new Date().toISOString() : undefined,
  });

  await logActivity(user, {
    module: 'integrasi',
    action: 'save_tiktok_ads_config',
    summary: `Menyimpan konfigurasi TikTok Marketing API (App ID: ${saved.app_id || '-'})`,
  });

  return NextResponse.json({
    ok: true,
    config: toPublicTikTokMarketingStatus(saved),
    message: 'Konfigurasi TikTok Marketing API berhasil disimpan.',
  });
}
