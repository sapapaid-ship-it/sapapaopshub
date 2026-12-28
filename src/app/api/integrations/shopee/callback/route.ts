import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import {
  exchangeShopeeAuthCode,
  fetchShopeeShopInfo,
  MarketplaceStoreRecord,
  parseShopeeExpireIso,
} from '@/lib/marketplace-connectors';

export async function GET(req: NextRequest) {
  const { errorResponse } = await requireRole(['owner', 'admin_toko'], 'integrasi');
  if (errorResponse) return errorResponse;

  const storeId = req.nextUrl.searchParams.get('store_id')?.trim() || '';
  const code = req.nextUrl.searchParams.get('code')?.trim() || '';
  const shopId = req.nextUrl.searchParams.get('shop_id')?.trim() || '';
  const mainAccountId = req.nextUrl.searchParams.get('main_account_id')?.trim() || '';

  const redirectBase = `${req.nextUrl.origin}/integrasi`;
  if (!code || (!shopId && !mainAccountId)) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=shopee&reason=${encodeURIComponent('Parameter OAuth code atau shop_id/main_account_id Shopee tidak lengkap.')}`
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=shopee&reason=${encodeURIComponent('Database tidak tersedia.')}`
    );
  }

  // Cari toko Shopee target (via store_id, atau fallback toko Shopee terbaru yang punya Partner ID & Key)
  let store: MarketplaceStoreRecord | null = null;
  if (storeId) {
    const { data } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('id', storeId)
      .eq('channel', 'shopee')
      .maybeSingle();
    store = (data as MarketplaceStoreRecord | null) ?? null;
  } else {
    const { data } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('channel', 'shopee')
      .not('partner_id', 'is', null)
      .not('app_secret', 'is', null)
      .order('updated_at', { ascending: false })
      .limit(1);
    store = ((data ?? [])[0] as MarketplaceStoreRecord | undefined) ?? null;
  }

  if (!store) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=shopee&reason=${encodeURIComponent('Toko Shopee belum terdaftar di menu Integrasi. Tambahkan toko + Partner ID & Partner Key terlebih dahulu.')}`
    );
  }
  if (!store.partner_id || !store.app_secret) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=shopee&reason=${encodeURIComponent('Partner ID / Partner Key Shopee belum tersimpan.')}`
    );
  }

  const effectiveMode = store.mode === 'sandbox' ? 'sandbox' : 'live';
  const tokenRes = await exchangeShopeeAuthCode({
    partnerId: store.partner_id,
    partnerKey: store.app_secret,
    code,
    shopId: shopId || null,
    mainAccountId: mainAccountId || null,
    mode: effectiveMode,
  });

  const now = new Date();
  const nowIso = now.toISOString();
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

  const accessExpiry = parseShopeeExpireIso(tokenRes.expire_in, 14400);
  const refreshExpiry = new Date(now.getTime() + 30 * 24 * 3600 * 1000).toISOString();
  const resolvedShopIds =
    tokenRes.shop_id_list && tokenRes.shop_id_list.length > 0
      ? tokenRes.shop_id_list
      : shopId
        ? [shopId]
        : [];

  if (resolvedShopIds.length === 0) {
    return NextResponse.redirect(
      `${redirectBase}?oauth=error&channel=shopee&reason=${encodeURIComponent('Shopee tidak mengembalikan shop_id pada otorisasi ini.')}`
    );
  }

  // Ambil daftar seluruh toko Shopee yang sudah ada untuk pencocokan multi-toko (Sub-Account sapapa.id:main)
  const { data: allShopeeStoresRaw } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('channel', 'shopee');
  const existingShopeeStores = (allShopeeStoresRaw ?? []) as MarketplaceStoreRecord[];
  const usedStoreIds = new Set<string>();
  const connectedLabels: string[] = [];

  for (let idx = 0; idx < resolvedShopIds.length; idx++) {
    const sid = resolvedShopIds[idx];
    let officialShopName = '';
    try {
      const info = await fetchShopeeShopInfo({
        partnerId: store.partner_id,
        partnerKey: store.app_secret,
        accessToken: tokenRes.access_token,
        shopId: sid,
        mode: effectiveMode,
      });
      if (info.ok && info.shop_name) {
        officialShopName = info.shop_name.trim();
      }
    } catch {
      // Tetap lanjut meski get_shop_info gagal
    }

    // Prioritas pencocokan baris `marketplace_stores`:
    // 1. Jika hanya 1 toko (single shop), gunakan baris `store` yang dipilih user.
    // 2. Cocokkan berdasarkan `shop_id` yang sama.
    // 3. Cocokkan berdasarkan `store_name` case-insensitive.
    // 4. Fallback ke baris `store` utama bila belum dipakai.
    let targetRow: MarketplaceStoreRecord | undefined;
    if (resolvedShopIds.length === 1) {
      targetRow = store;
    } else {
      targetRow =
        existingShopeeStores.find((s) => !usedStoreIds.has(s.id) && s.shop_id === sid) ||
        (officialShopName
          ? existingShopeeStores.find(
              (s) =>
                !usedStoreIds.has(s.id) &&
                s.store_name.trim().toLowerCase() === officialShopName.toLowerCase()
            )
          : undefined) ||
        (!usedStoreIds.has(store.id) && idx === 0 ? store : undefined);
    }

    const label = officialShopName || targetRow?.store_name || `Shopee #${sid}`;
    const noteText = `OAuth Shopee ${effectiveMode.toUpperCase()} terhubung (${label} · Shop ID ${sid}${mainAccountId ? ` · Main Account ${mainAccountId}` : ''}).`;

    if (targetRow) {
      usedStoreIds.add(targetRow.id);
      await supabase
        .from('marketplace_stores')
        .update({
          shop_id: sid,
          mode: effectiveMode,
          partner_id: store.partner_id,
          app_secret: store.app_secret,
          access_token: tokenRes.access_token,
          refresh_token: tokenRes.refresh_token || null,
          token_expires_at: accessExpiry,
          refresh_expires_at: refreshExpiry,
          status: 'connected',
          last_sync_at: nowIso,
          last_sync_status: 'success',
          last_sync_note: noteText,
          updated_at: nowIso,
        })
        .eq('id', targetRow.id);

      await supabase.from('marketplace_sync_logs').insert({
        store_id: targetRow.id,
        store_name: targetRow.store_name,
        channel: 'shopee',
        sync_type: 'oauth',
        direction: 'inbound',
        status: 'success',
        items_processed: 1,
        message: noteText,
      });
      connectedLabels.push(targetRow.store_name);
    } else {
      // Auto-buat baris toko baru untuk toko tambahan dari otorisasi Sub-Account Main Account
      const { data: created } = await supabase
        .from('marketplace_stores')
        .insert({
          store_name: label,
          channel: 'shopee',
          shop_id: sid,
          owner_entity_name: store.owner_entity_name,
          nib_number: store.nib_number,
          mode: effectiveMode,
          status: 'connected',
          partner_id: store.partner_id,
          app_secret: store.app_secret,
          access_token: tokenRes.access_token,
          refresh_token: tokenRes.refresh_token || null,
          token_expires_at: accessExpiry,
          refresh_expires_at: refreshExpiry,
          auto_sync_orders: store.auto_sync_orders,
          auto_sync_stock: store.auto_sync_stock,
          safety_stock_buffer: store.safety_stock_buffer,
          stock_allocation_pct: store.stock_allocation_pct,
          max_stock_cap: store.max_stock_cap,
          last_sync_at: nowIso,
          last_sync_status: 'success',
          last_sync_note: noteText,
          updated_at: nowIso,
        })
        .select('id')
        .maybeSingle();

      await supabase.from('marketplace_sync_logs').insert({
        store_id: created?.id ?? null,
        store_name: label,
        channel: 'shopee',
        sync_type: 'oauth',
        direction: 'inbound',
        status: 'success',
        items_processed: 1,
        message: noteText,
      });
      connectedLabels.push(label);
    }
  }

  return NextResponse.redirect(
    `${redirectBase}?oauth=success&channel=shopee&store=${encodeURIComponent(connectedLabels.join(', '))}`
  );
}
