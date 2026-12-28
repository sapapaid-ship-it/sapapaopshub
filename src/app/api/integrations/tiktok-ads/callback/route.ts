import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { invalidateServerCache } from '@/lib/server-ttl-cache';

export const maxDuration = 60;
import {
  exchangeTikTokMarketingAuthCode,
  fetchTikTokGmvMaxStores,
  fetchTikTokMarketingAdvertisers,
  getTikTokMarketingConfig,
  saveTikTokMarketingConfig,
  syncTikTokMarketingAdsRealtime,
} from '@/lib/tiktok-marketing-api';

export async function GET(req: NextRequest) {
  const { errorResponse } = await requireRole(['owner']);
  if (errorResponse) return errorResponse;

  const authCode = (
    req.nextUrl.searchParams.get('auth_code') ||
    req.nextUrl.searchParams.get('code') ||
    ''
  ).trim();
  const state = (req.nextUrl.searchParams.get('state') || '').trim();
  const redirectBase = `${req.nextUrl.origin}/integrasi`;

  if (!authCode) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok-ads&reason=${encodeURIComponent('Parameter auth_code TikTok Ads tidak ditemukan.')}`
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok-ads&reason=${encodeURIComponent('Database tidak tersedia.')}`
    );
  }

  // Wajib validasi OAuth state secara fail-closed + timing-safe agar anti-CSRF
  const { data: stRow } = await supabase
    .from('app_settings')
    .select('value')
    .eq('key', 'TIKTOK_ADS_OAUTH_STATE')
    .maybeSingle();
  const expectedState = String(stRow?.value || '').trim();
  const stateValid =
    expectedState.length >= 8 &&
    state.length === expectedState.length &&
    timingSafeEqual(Buffer.from(state, 'utf8'), Buffer.from(expectedState, 'utf8'));
  if (!stateValid) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok-ads&reason=${encodeURIComponent('OAuth state tidak valid, kosong, atau sudah kedaluwarsa. Silakan ulangi klik Hubungkan TikTok Ads.')}`
    );
  }
  // Hapus state sekali pakai agar tidak bisa di-replay
  await supabase.from('app_settings').delete().eq('key', 'TIKTOK_ADS_OAUTH_STATE');

  const cfg = await getTikTokMarketingConfig(supabase);
  if (!cfg.app_id || !cfg.app_secret) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok-ads&reason=${encodeURIComponent('App ID & Secret TikTok Marketing API belum disimpan di menu Integrasi.')}`
    );
  }

  const tokenRes = await exchangeTikTokMarketingAuthCode({
    appId: cfg.app_id,
    appSecret: cfg.app_secret,
    authCode,
  });

  if (!tokenRes.ok || !tokenRes.access_token) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok-ads&reason=${encodeURIComponent(tokenRes.error || 'Gagal tukar token TikTok Marketing API.')}`
    );
  }

  const advertisers = await fetchTikTokMarketingAdvertisers({
    appId: cfg.app_id,
    appSecret: cfg.app_secret,
    accessToken: tokenRes.access_token,
  });

  const primaryAdvId =
    advertisers[0]?.advertiser_id || tokenRes.advertiser_ids?.[0] || cfg.advertiser_id || '';
  const primaryAdvName = advertisers[0]?.advertiser_name || 'TikTok Ads SAPAPA';

  let gmvStoreId = cfg.gmv_store_id || '';
  if (primaryAdvId) {
    const gmvStores = await fetchTikTokGmvMaxStores({
      accessToken: tokenRes.access_token,
      advertiserId: primaryAdvId,
    });
    if (gmvStores[0]?.store_id) gmvStoreId = gmvStores[0].store_id;
  }

  await saveTikTokMarketingConfig(supabase, {
    access_token: tokenRes.access_token,
    advertiser_id: primaryAdvId,
    advertiser_name: primaryAdvName,
    gmv_store_id: gmvStoreId,
    connected_at: new Date().toISOString(),
  });

  // Langsung tarik spend real-time 7 hari terakhir termasuk HARI INI!
  if (primaryAdvId) {
    await syncTikTokMarketingAdsRealtime(supabase, { daysBack: 7 });
  }
  invalidateServerCache('biaya:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('dashboard-insights:');
  invalidateServerCache('keuangan:');
  invalidateServerCache('seller-center:');
  invalidateServerCache('integrasi:');

  return NextResponse.redirect(
    `${redirectBase}?oauth=success&channel=tiktok-ads&store=${encodeURIComponent(primaryAdvName)}`
  );
}
