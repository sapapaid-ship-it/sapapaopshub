import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import {
  exchangeTikTokAuthCode,
  fetchTikTokAuthorizedShops,
  MarketplaceStoreRecord,
  parseTikTokExpireIso,
} from '@/lib/marketplace-connectors';

export async function GET(req: NextRequest) {
  const { errorResponse } = await requireRole(['owner', 'admin_toko'], 'integrasi');
  if (errorResponse) return errorResponse;

  const code = (
    req.nextUrl.searchParams.get('code') ||
    req.nextUrl.searchParams.get('auth_code') ||
    ''
  ).trim();
  const stateStoreId = req.nextUrl.searchParams.get('state')?.trim() || '';
  const redirectBase = `${req.nextUrl.origin}/integrasi`;

  if (!code) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok&reason=${encodeURIComponent('Parameter OAuth code TikTok tidak ditemukan.')}`
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok&reason=${encodeURIComponent('Database tidak tersedia.')}`
    );
  }

  let store: MarketplaceStoreRecord | null = null;
  if (stateStoreId) {
    const res = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('id', stateStoreId)
      .eq('channel', 'tiktok')
      .maybeSingle();
    store = (res.data as MarketplaceStoreRecord | null) ?? null;
  } else {
    // Fallback jika user membuka Authorization Link langsung dari TikTok Partner Center (tanpa parameter state)
    const res = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'tiktok')
      .not('app_key', 'is', null)
      .not('app_secret', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(1);
    store = ((res.data ?? [])[0] as MarketplaceStoreRecord | undefined) ?? null;
  }

  if (!store) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=tiktok&reason=${encodeURIComponent('Toko TikTok belum terdaftar di menu Integrasi. Tambahkan toko + App Key & Secret terlebih dahulu.')}`
    );
  }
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

  const accessExpiry = parseTikTokExpireIso(tokenRes.access_token_expire_in, 7 * 24 * 3600);
  const refreshExpiry = tokenRes.refresh_token_expire_in
    ? parseTikTokExpireIso(tokenRes.refresh_token_expire_in, 30 * 24 * 3600)
    : null;

  // Otomatis panggil /authorization/202309/shops untuk mengambil shop_cipher wajib API v202309
  let resolvedShopCipher = store.shop_id || null;
  let resolvedShopLabel = tokenRes.seller_name || store.store_name;
  try {
    const shopsRes = await fetchTikTokAuthorizedShops({
      appKey: store.app_key,
      appSecret: store.app_secret,
      accessToken: tokenRes.access_token,
      mode: store.mode === 'manual' ? 'live' : store.mode,
    });
    if (shopsRes.ok && shopsRes.shops.length > 0) {
      const matched =
        shopsRes.shops.find(
          (s) => s.name.toLowerCase() === store.store_name.toLowerCase()
        ) || shopsRes.shops[0];
      if (matched.cipher) {
        resolvedShopCipher = matched.cipher;
        if (matched.name) resolvedShopLabel = matched.name;
      }
    }
  } catch {
    // Tetap simpan token meski fetch shop_cipher nanti diulang saat sync pertama
  }

  const nextMode = store.mode === 'manual' ? 'live' : store.mode;
  await supabase
    .from('marketplace_stores')
    .update({
      shop_id: resolvedShopCipher,
      mode: nextMode,
      access_token: tokenRes.access_token,
      refresh_token: tokenRes.refresh_token || null,
      token_expires_at: accessExpiry,
      refresh_expires_at: refreshExpiry,
      status: 'connected',
      last_sync_at: now.toISOString(),
      last_sync_status: 'success',
      last_sync_note: `OAuth TikTok Shop terhubung (${resolvedShopLabel}${resolvedShopCipher ? ' · shop_cipher aktif' : ''}).`,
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
    message: `Toko TikTok Shop "${store.store_name}" berhasil terhubung via OAuth${resolvedShopCipher ? ` (shop_cipher: ${resolvedShopCipher.slice(0, 14)}...)` : ''}.`,
  });

  return NextResponse.redirect(
    `${redirectBase}?oauth=success&channel=tiktok&store=${encodeURIComponent(store.store_name)}`
  );
}
