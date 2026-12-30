import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { DEMO_FEE_SETTINGS } from '@/lib/demo-data';
import type { MarketplaceStoreRecord } from '@/lib/marketplace-connectors';
import {
  loadCombinedDirectMpCatalog,
  loadMpDirectOverrides,
  makeDirectMpId,
  pullDirectShopeeCatalog,
  pullDirectTikTokCatalog,
  saveMpDirectOverrides,
  type DirectMpChannel,
  type DirectMpPullResult,
} from '@/lib/marketplace-direct-catalog';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = await requirePermission('produk');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner' || auth.user.role === 'viewer';

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      can_see_finance: isOwner,
      items: [],
      fee_settings: isOwner ? DEMO_FEE_SETTINGS : [],
      summary: {
        tiktok: {
          store_name: 'TikTok Shop',
          synced_at: '',
          total_products: 0,
          total_variants: 0,
          live_products: 0,
          live_variants: 0,
          habis_variants: 0,
          archived_variants: 0,
        },
        shopee: {
          store_name: 'Shopee',
          synced_at: '',
          total_products: 0,
          total_variants: 0,
          live_products: 0,
          live_variants: 0,
          habis_variants: 0,
          archived_variants: 0,
        },
      },
    });
  }

  const channelFilter = (req.nextUrl.searchParams.get('channel') || 'all').toLowerCase();

  const payload = await getOrComputeCached(
    `produk:mp-catalog:${isOwner ? '1' : '0'}:${channelFilter}`,
    30_000,
    async () => {
      const [catalog, feeRes] = await Promise.all([
        loadCombinedDirectMpCatalog(supabase),
        isOwner
          ? supabase
              .from('marketplace_fee_settings')
              .select('*')
              .order('channel', { ascending: true })
          : Promise.resolve({ data: null }),
      ]);

      let items = catalog.items;
      if (channelFilter === 'tiktok' || channelFilter === 'shopee') {
        items = items.filter((it) => it.channel === channelFilter);
      }

      const safeItems = isOwner
        ? items
        : items.map((it) => ({
            ...it,
            hpp: 0,
            packing_cost: 0,
          }));

      return {
        ok: true,
        is_demo: false,
        can_see_finance: isOwner,
        items: safeItems,
        summary: catalog.summary,
        fee_settings: isOwner
          ? feeRes.data?.length
            ? feeRes.data
            : DEMO_FEE_SETTINGS
          : [],
      };
    }
  );

  return NextResponse.json(payload, {
    headers: { 'Cache-Control': 'private, max-age=15, stale-while-revalidate=45', Vary: 'Cookie' },
  });
}

/**
 * POST /api/produk/mp-catalog
 * Tarik langsung semua produk dari masing-masing marketplace (TikTok &/atau Shopee)
 * TANPA sinkronisasi / penyamaan SKU lintas marketplace.
 */
export async function POST(req: NextRequest) {
  const auth = await requirePermission('produk');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    action?: string;
    channel?: 'all' | 'tiktok' | 'shopee';
  };
  const targetChannel =
    body.channel === 'tiktok' || body.channel === 'shopee' ? body.channel : 'all';

  const { data: storesData, error: storeErr } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('status', 'connected');

  if (storeErr) {
    return NextResponse.json({ ok: false, error: storeErr.message }, { status: 500 });
  }

  const stores = ((storesData ?? []) as MarketplaceStoreRecord[]).filter(
    (s) =>
      s.mode !== 'manual' &&
      Boolean(s.access_token) &&
      (s.channel === 'tiktok' || s.channel === 'shopee') &&
      (targetChannel === 'all' || s.channel === targetChannel)
  );

  if (stores.length === 0) {
    return NextResponse.json(
      {
        ok: false,
        error: `Tidak ada toko ${targetChannel === 'all' ? 'TikTok/Shopee' : targetChannel.toUpperCase()} aktif yang terhubung OAuth.`,
      },
      { status: 400 }
    );
  }

  const results: DirectMpPullResult[] = await Promise.all(
    stores.map(async (store) => {
      const res =
        store.channel === 'tiktok'
          ? await pullDirectTikTokCatalog(supabase, store)
          : await pullDirectShopeeCatalog(supabase, store);

      const note = res.ok
        ? `Tarik langsung katalog ${res.channel.toUpperCase()}: ${res.products_fetched} produk (${res.variants_fetched} varian) · Live berstok: ${res.live_products} produk (${res.live_variants} varian) · Habis: ${res.habis_variants} varian.`
        : `Tarik katalog ${res.channel.toUpperCase()} gagal: ${res.error || 'Error API'}`;

      await Promise.all([
        supabase
          .from('marketplace_stores')
          .update({
            last_sync_at: res.synced_at,
            last_sync_status: res.ok ? 'success' : 'failed',
            last_sync_note: note,
            updated_at: res.synced_at,
          })
          .eq('id', store.id),
        supabase.from('marketplace_sync_logs').insert({
          store_id: store.id,
          store_name: store.store_name,
          channel: store.channel,
          sync_type: 'catalog_pull',
          direction: 'inbound',
          status: res.ok ? 'success' : 'failed',
          items_processed: res.variants_fetched,
          items_failed: res.ok ? 0 : 1,
          message: note,
          payload: res as unknown as Record<string, unknown>,
        }),
      ]);

      return res;
    })
  );

  invalidateServerCache('mp-direct:');
  invalidateServerCache('produk:');

  const okList = results.filter((r) => r.ok);
  const failList = results.filter((r) => !r.ok);

  const summaryParts = results.map((r) =>
    r.ok
      ? `${r.channel === 'tiktok' ? 'TikTok Shop' : 'Shopee'} (${r.store_name}): ${r.live_products} produk live / ${r.live_variants} varian berstok (total ${r.products_fetched} produk · ${r.habis_variants} varian habis)`
      : `${r.channel.toUpperCase()} gagal: ${r.error || 'Error API'}`
  );

  await logActivity(auth.user, {
    module: 'produk',
    action: 'pull_direct_mp_catalog',
    target_id: targetChannel,
    summary: `Tarik katalog langsung per marketplace (${targetChannel}): ${summaryParts.join(' | ')}`,
    metadata: { results },
  });

  return NextResponse.json({
    ok: okList.length > 0,
    results,
    message:
      failList.length > 0 && okList.length === 0
        ? summaryParts.join(' | ')
        : `Tarik katalog langsung selesai! ${summaryParts.join(' | ')}`,
  });
}

interface BulkMpRowUpdate {
  id?: string;
  channel?: string;
  item_id?: string;
  model_id?: string;
  hpp?: number;
  packing_cost?: number;
  min_stock_alert?: number;
  rack_location?: string;
  category?: string;
  manual_archived?: boolean;
}

/**
 * PATCH /api/produk/mp-catalog
 * Edit metadata internal per-MP (HPP & Biaya Packing khusus Owner; Rak, Min Stok, Kategori, Arsip untuk Owner & Admin Gudang).
 */
export async function PATCH(req: NextRequest) {
  const auth = await requirePermission('produk');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner';

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  let body: {
    action?: 'update_single' | 'bulk_set' | 'bulk_rows' | 'set_archive_status';
    id?: string;
    ids?: string[];
    is_active?: boolean;
    hpp?: number;
    packing_cost?: number;
    min_stock_alert?: number;
    rack_location?: string;
    category?: string;
    fields?: {
      hpp?: number;
      packing_cost?: number;
      min_stock_alert?: number;
      rack_location?: string;
      category?: string;
    };
    updates?: BulkMpRowUpdate[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload JSON tidak valid.' }, { status: 400 });
  }

  const overrides = await loadMpDirectOverrides(supabase);
  const nowIso = new Date().toISOString();

  if (body.action === 'set_archive_status') {
    const ids = Array.isArray(body.ids) ? Array.from(new Set(body.ids.filter(Boolean))) : [];
    if (ids.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Pilih minimal 1 varian untuk diarsipkan atau diaktifkan.' },
        { status: 400 }
      );
    }
    const targetActive = Boolean(body.is_active);
    for (const id of ids) {
      overrides.by_id[id] = {
        ...(overrides.by_id[id] || {}),
        manual_archived: !targetActive,
        updated_at: nowIso,
      };
    }
    await saveMpDirectOverrides(supabase, overrides);
    await logActivity(auth.user, {
      module: 'produk',
      action: targetActive ? 'mp_unarchive' : 'mp_archive',
      target_id: `${ids.length} varian`,
      summary: `${targetActive ? 'Mengaktifkan kembali' : 'Mengarsipkan'} ${ids.length} varian marketplace`,
    });
    return NextResponse.json({
      ok: true,
      updated_count: ids.length,
      message: targetActive
        ? `${ids.length} varian berhasil diaktifkan kembali (mengikuti status stok live marketplace).`
        : `${ids.length} varian berhasil dipindahkan ke Arsip OpsHub.`,
    });
  }

  if (body.action === 'bulk_set') {
    const ids = Array.isArray(body.ids) ? Array.from(new Set(body.ids.filter(Boolean))) : [];
    if (ids.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Pilih minimal 1 varian produk untuk edit massal.' },
        { status: 400 }
      );
    }
    const f = body.fields ?? {};
    let hasChange = false;
    for (const id of ids) {
      const cur = { ...(overrides.by_id[id] || {}) };
      if (isOwner && f.hpp !== undefined && Number.isFinite(Number(f.hpp))) {
        cur.hpp = Math.max(0, Math.round(Number(f.hpp)));
        hasChange = true;
      }
      if (isOwner && f.packing_cost !== undefined && Number.isFinite(Number(f.packing_cost))) {
        cur.packing_cost = Math.max(0, Math.round(Number(f.packing_cost)));
        hasChange = true;
      }
      if (f.min_stock_alert !== undefined && Number.isFinite(Number(f.min_stock_alert))) {
        cur.min_stock_alert = Math.max(0, Math.round(Number(f.min_stock_alert)));
        hasChange = true;
      }
      if (f.rack_location !== undefined && String(f.rack_location).trim() !== '') {
        cur.rack_location = String(f.rack_location).trim().slice(0, 40);
        hasChange = true;
      }
      if (f.category !== undefined && String(f.category).trim() !== '') {
        cur.category = String(f.category).trim().slice(0, 48);
        hasChange = true;
      }
      cur.updated_at = nowIso;
      overrides.by_id[id] = cur;
    }

    if (!hasChange) {
      return NextResponse.json(
        { ok: false, error: 'Isi minimal satu kolom yang ingin diubah.' },
        { status: 400 }
      );
    }

    await saveMpDirectOverrides(supabase, overrides);
    await logActivity(auth.user, {
      module: 'produk',
      action: 'mp_bulk_set',
      target_id: `${ids.length} varian`,
      summary: `Edit massal ${ids.length} varian katalog marketplace`,
    });
    return NextResponse.json({
      ok: true,
      updated_count: ids.length,
      message: `Edit massal berhasil! ${ids.length} varian marketplace diperbarui.`,
    });
  }

  if (body.action === 'bulk_rows') {
    const rows = Array.isArray(body.updates) ? body.updates : [];
    if (rows.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Tidak ada baris perubahan untuk disimpan.' },
        { status: 400 }
      );
    }

    let updatedCount = 0;
    for (const r of rows) {
      let id = String(r.id || '').trim();
      if (!id && r.channel && r.item_id) {
        const ch = String(r.channel).toLowerCase().includes('shopee')
          ? ('shopee' as DirectMpChannel)
          : ('tiktok' as DirectMpChannel);
        id = makeDirectMpId(ch, String(r.item_id), String(r.model_id || '0'));
      }
      if (!id) continue;

      const cur = { ...(overrides.by_id[id] || {}) };
      let rowChanged = false;
      if (isOwner && r.hpp !== undefined && Number.isFinite(Number(r.hpp))) {
        cur.hpp = Math.max(0, Math.round(Number(r.hpp)));
        rowChanged = true;
      }
      if (isOwner && r.packing_cost !== undefined && Number.isFinite(Number(r.packing_cost))) {
        cur.packing_cost = Math.max(0, Math.round(Number(r.packing_cost)));
        rowChanged = true;
      }
      if (r.min_stock_alert !== undefined && Number.isFinite(Number(r.min_stock_alert))) {
        cur.min_stock_alert = Math.max(0, Math.round(Number(r.min_stock_alert)));
        rowChanged = true;
      }
      if (r.rack_location !== undefined) {
        cur.rack_location = String(r.rack_location || '').trim().slice(0, 40);
        rowChanged = true;
      }
      if (r.category !== undefined && String(r.category).trim() !== '') {
        cur.category = String(r.category).trim().slice(0, 48);
        rowChanged = true;
      }
      if (r.manual_archived !== undefined) {
        cur.manual_archived = Boolean(r.manual_archived);
        rowChanged = true;
      }
      if (rowChanged) {
        cur.updated_at = nowIso;
        overrides.by_id[id] = cur;
        updatedCount += 1;
      }
    }

    if (updatedCount > 0) {
      await saveMpDirectOverrides(supabase, overrides);
      await logActivity(auth.user, {
        module: 'produk',
        action: 'mp_bulk_rows',
        target_id: `${updatedCount} varian`,
        summary: `Edit massal per-baris / Excel pada ${updatedCount} varian katalog marketplace`,
      });
    }

    return NextResponse.json({
      ok: true,
      updated_count: updatedCount,
      message: `Edit massal selesai: ${updatedCount} varian berhasil diperbarui.`,
    });
  }

  // Default: update_single
  const id = String(body.id || '').trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: 'id varian wajib diisi.' }, { status: 400 });
  }
  const cur = { ...(overrides.by_id[id] || {}) };
  if (isOwner && body.hpp !== undefined && Number.isFinite(Number(body.hpp))) {
    cur.hpp = Math.max(0, Math.round(Number(body.hpp)));
  }
  if (isOwner && body.packing_cost !== undefined && Number.isFinite(Number(body.packing_cost))) {
    cur.packing_cost = Math.max(0, Math.round(Number(body.packing_cost)));
  }
  if (body.min_stock_alert !== undefined && Number.isFinite(Number(body.min_stock_alert))) {
    cur.min_stock_alert = Math.max(0, Math.round(Number(body.min_stock_alert)));
  }
  if (body.rack_location !== undefined) {
    cur.rack_location = String(body.rack_location || '').trim().slice(0, 40);
  }
  if (body.category !== undefined && String(body.category).trim() !== '') {
    cur.category = String(body.category).trim().slice(0, 48);
  }
  cur.updated_at = nowIso;
  overrides.by_id[id] = cur;

  await saveMpDirectOverrides(supabase, overrides);

  return NextResponse.json({
    ok: true,
    message: isOwner
      ? 'Data HPP, Packing & Lokasi Rak varian berhasil diperbarui.'
      : 'Data Lokasi Rak & Min Stok varian berhasil diperbarui.',
  });
}
