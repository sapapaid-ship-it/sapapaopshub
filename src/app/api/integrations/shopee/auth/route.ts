import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { buildShopeeAuthUrl, MarketplaceStoreRecord } from '@/lib/marketplace-connectors';

export async function GET(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;
  if (user.role === 'viewer') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Akun Viewer tidak diizinkan menghubungkan OAuth toko.' },
      { status: 403 }
    );
  }

  const storeId = req.nextUrl.searchParams.get('store_id')?.trim();
  if (!storeId) {
    return NextResponse.json({ ok: false, error: 'Parameter store_id wajib diisi.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const { data, error } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('id', storeId)
    .single();

  if (error || !data) {
    return NextResponse.json({ ok: false, error: 'Toko tidak ditemukan.' }, { status: 404 });
  }

  const store = data as MarketplaceStoreRecord;
  if (!store.partner_id || !store.app_secret) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Partner ID dan Partner Key (App Secret) Shopee belum diisi pada konfigurasi toko ini.',
      },
      { status: 400 }
    );
  }

  const origin = req.nextUrl.origin;
  const effectiveMode = store.mode === 'sandbox' ? 'sandbox' : 'live';
  const redirectUrl = `${origin}/api/integrations/shopee/callback?store_id=${encodeURIComponent(store.id)}`;
  const authUrl = buildShopeeAuthUrl({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    redirectUrl,
    mode: effectiveMode,
  });

  return NextResponse.json({
    ok: true,
    auth_url: authUrl,
    redirect_url: redirectUrl,
    mode: effectiveMode,
  });
}
