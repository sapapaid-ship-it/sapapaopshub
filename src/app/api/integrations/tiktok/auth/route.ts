import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { buildTikTokAuthUrl, MarketplaceStoreRecord } from '@/lib/marketplace-connectors';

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
  if (!store.partner_id) {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Service ID TikTok Shop (mis. 7721148743085655860 dari Partner Center) wajib diisi pada menu Edit Toko untuk membuka OAuth.',
      },
      { status: 400 }
    );
  }
  if (!store.app_key || !store.app_secret) {
    return NextResponse.json(
      {
        ok: false,
        error: 'App Key dan App Secret TikTok Shop belum diisi pada konfigurasi toko ini.',
      },
      { status: 400 }
    );
  }

  const authUrl = buildTikTokAuthUrl({
    serviceId: store.partner_id,
    appKey: store.app_key,
    state: store.id,
  });

  return NextResponse.json({
    ok: true,
    auth_url: authUrl,
    redirect_url: `${req.nextUrl.origin}/api/integrations/tiktok/callback`,
  });
}
