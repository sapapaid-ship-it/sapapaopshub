import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { exchangeShopeeAuthCode, MarketplaceStoreRecord } from '@/lib/marketplace-connectors';

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const storeId = req.nextUrl.searchParams.get('store_id')?.trim();
  const code = req.nextUrl.searchParams.get('code')?.trim();
  const shopId = req.nextUrl.searchParams.get('shop_id')?.trim();

  const redirectBase = `${req.nextUrl.origin}/integrasi`;
  if (!storeId || !code || !shopId) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=shopee&reason=${encodeURIComponent('Parameter OAuth code/shop_id tidak lengkap.')}`
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=shopee&reason=${encodeURIComponent('Database tidak tersedia.')}`
    );
  }

  const { data } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('id', storeId)
    .single();

  if (!data) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=shopee&reason=${encodeURIComponent('Toko tidak ditemukan.')}`
    );
  }

  const store = data as MarketplaceStoreRecord;
  if (!store.partner_id || !store.app_secret) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=shopee&reason=${encodeURIComponent('Partner ID / Key belum tersimpan.')}`
    );
  }

  const tokenRes = await exchangeShopeeAuthCode({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    code,
    shopId,
    mode: store.mode,
  });

  const now = new Date();
  if (!tokenRes.ok || !tokenRes.access_token) {
    await supabase.from('marketplace_sync_logs').insert({
      store_id: store.id,
      store_name: store.store_name,
      channel: 'shopee',
      sync_type: 'oauth',
      direction: 'inbound',
      status: 'failed',
      message: `Gagal tukar token OAuth Shopee: ${tokenRes.error || 'Unknown error'}`,
    });
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=shopee&reason=${encodeURIComponent(tokenRes.error || 'Gagal tukar token')}`
    );
  }

  const expiresAt = new Date(now.getTime() + (tokenRes.expire_in || 14400) * 1000).toISOString();
  await supabase
    .from('marketplace_stores')
    .update({
      shop_id: shopId,
      access_token: tokenRes.access_token,
      refresh_token: tokenRes.refresh_token || null,
      token_expires_at: expiresAt,
      status: 'connected',
      last_sync_at: now.toISOString(),
      last_sync_status: 'success',
      last_sync_note: `OAuth Shopee berhasil terhubung (Shop ID ${shopId}).`,
      updated_at: now.toISOString(),
    })
    .eq('id', store.id);

  await supabase.from('marketplace_sync_logs').insert({
    store_id: store.id,
    store_name: store.store_name,
    channel: 'shopee',
    sync_type: 'oauth',
    direction: 'inbound',
    status: 'success',
    items_processed: 1,
    message: `Toko Shopee "${store.store_name}" (Shop ID ${shopId}) berhasil terhubung via OAuth.`,
  });

  return NextResponse.redirect(`${redirectBase}?oauth=success&channel=shopee&store=${encodeURIComponent(store.store_name)}`);
}
