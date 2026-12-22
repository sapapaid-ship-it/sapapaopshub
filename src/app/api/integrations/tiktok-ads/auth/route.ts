import { NextRequest, NextResponse } from 'next/server';
import crypto from 'node:crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import {
  buildTikTokMarketingAuthUrl,
  getTikTokMarketingConfig,
} from '@/lib/tiktok-marketing-api';

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const cfg = await getTikTokMarketingConfig(supabase);
  if (!cfg.app_id || !cfg.app_secret) {
    return NextResponse.json(
      {
        ok: false,
        error: 'App ID dan Secret TikTok Marketing API wajib diisi terlebih dahulu.',
      },
      { status: 400 }
    );
  }

  const state = crypto.randomBytes(16).toString('hex');
  await supabase.from('app_settings').upsert(
    {
      key: 'TIKTOK_ADS_OAUTH_STATE',
      value: state,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'key' }
  );

  const redirectUri = `${req.nextUrl.origin}/api/integrations/tiktok-ads/callback`;
  const authUrl = buildTikTokMarketingAuthUrl({
    appId: cfg.app_id,
    redirectUri,
    state,
  });

  return NextResponse.json({
    ok: true,
    auth_url: authUrl,
    redirect_url: redirectUri,
  });
}
