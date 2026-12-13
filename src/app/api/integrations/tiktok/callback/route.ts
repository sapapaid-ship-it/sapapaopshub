import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { exchangeTikTokAuthCode, MarketplaceStoreRecord } from '@/lib/marketplace-connectors';

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const code = req.nextUrl.searchParams.get('code')?.trim();
  const stateStoreId = req.nextUrl.searchParams.get('state')?.trim();
  const redirectBase = `${req.nextUrl.origin}/integrasi`;

  if (!code || !stateStoreId) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok&reason=${encodeURIComponent('Parameter OAuth code/state TikTok tidak lengkap.')}`
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok&reason=${encodeURIComponent('Database tidak tersedia.')}`
    );
  }

  const { data } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('id', stateStoreId)
    .single();

  if (!data) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok&reason=${encodeURIComponent('Toko TikTok tidak ditemukan.')}`
    );
  }

  const store = data as MarketplaceStoreRecord;
  if (!store.app_key || !store.app_secret) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok&reason=${encodeURIComponent('App Key / Secret TikTok belum diisi.')}`
    );
  }

  const tokenRes = await exchangeTikTokAuthCode({
    appKey: store.app_key,
    appSecret: store.app_secret,
    authCode: code,
  });

  const now = new Date();
  if (!tokenRes.ok || !tokenRes.access_token) {
    await supabase.from('marketplace_sync_logs').insert({
      store_id: store.id,
      store_name: store.store_name,
      channel: 'tiktok',
      sync_type: 'oauth',
      direction: 'inbound',
      status: 'failed',
      message: `Gagal tukar token OAuth TikTok Shop: ${tokenRes.error || 'Unknown error'}`,
    });
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok&reason=${encodeURIComponent(tokenRes.error || 'Gagal tukar token')}`
    );
  }

  const accessExpiry = tokenRes.access_token_expire_in
    ? new Date(tokenRes.access_token_expire_in * 1000).toISOString()
    : new Date(now.getTime() + 7 * 24 * 3600 * 1000).toISOString();

  await supabase
    .from('marketplace_stores')
    .update({
      access_token: tokenRes.access_token,
      refresh_token: tokenRes.refresh_token || null,
      token_expires_at: accessExpiry,
      status: 'connected',
      last_sync_at: now.toISOString(),
      last_sync_status: 'success',
      last_sync_note: `OAuth TikTok Shop berhasil terhubung${tokenRes.seller_name ? ` (${tokenRes.seller_name})` : ''}.`,
      updated_at: now.toISOString(),
    })
    .eq('id', store.id);

  await supabase.from('marketplace_sync_logs').insert({
    store_id: store.id,
    store_name: store.store_name,
    channel: 'tiktok',
    sync_type: 'oauth',
    direction: 'inbound',
    status: 'success',
    items_processed: 1,
    message: `Toko TikTok Shop "${store.store_name}" berhasil terhubung via OAuth.`,
  });

  return NextResponse.redirect(`${redirectBase}?oauth=success&channel=tiktok&store=${encodeURIComponent(store.store_name)}`);
}
