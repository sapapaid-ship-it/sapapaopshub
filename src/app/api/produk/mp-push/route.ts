import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import {
  fetchTikTokWarehouses,
  MarketplaceStoreRecord,
  pushShopeePriceUpdate,
  pushShopeeStockUpdate,
  pushShopeeUnlistStatus,
  pushTikTokPriceUpdate,
  pushTikTokProductStatus,
  pushTikTokStockUpdate,
} from '@/lib/marketplace-connectors';
import { ensureFreshShopeeStore } from '@/lib/shopee-order-sync';
import { ensureFreshTikTokStore } from '@/lib/tiktok-order-sync';
import { logActivity } from '@/lib/activity-logger';
import { invalidateServerCache } from '@/lib/server-ttl-cache';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

interface PushItemInput {
  channel: 'tiktok' | 'shopee';
  store_id: string;
  item_id: string;
  model_id?: string | null;
  product_name?: string;
  new_price?: number;
  new_stock?: number;
  set_active?: boolean;
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_toko']);
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });

  const body = (await req.json().catch(() => ({}))) as {
    mode?: 'price' | 'stock' | 'status';
    items?: PushItemInput[];
  };

  const items = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
  if (!body.mode || items.length === 0) {
    return NextResponse.json({ ok: false, error: 'Parameter mode dan minimal 1 item wajib diisi (maks 50 item/batch).' }, { status: 400 });
  }

  const storeIds = Array.from(new Set(items.map((i) => i.store_id).filter(Boolean)));
  const { data: rawStores } = await supabase
    .from('marketplace_stores')
    .select('*')
    .in('id', storeIds);

  const freshStores = new Map<string, MarketplaceStoreRecord>();
  const ttWarehouseMap = new Map<string, string>();

  for (const s of (rawStores ?? []) as MarketplaceStoreRecord[]) {
    if (s.channel === 'shopee') {
      const f = await ensureFreshShopeeStore(supabase, s);
      if (f.ok && f.store) freshStores.set(s.id, f.store);
    } else if (s.channel === 'tiktok') {
      const f = await ensureFreshTikTokStore(supabase, s);
      if (f.ok && f.store) {
        freshStores.set(s.id, f.store);
        if (body.mode === 'stock') {
          const wh = await fetchTikTokWarehouses({ store: f.store });
          const defaultWh = wh.warehouses.find((w) => w.is_default) || wh.warehouses[0];
          if (defaultWh?.id) ttWarehouseMap.set(s.id, defaultWh.id);
        }
      }
    }
  }

  const results: Array<{ item_id: string; model_id: string; channel: string; ok: boolean; error?: string }> = [];

  for (const it of items) {
    const store = freshStores.get(it.store_id);
    if (!store) {
      results.push({ item_id: it.item_id, model_id: String(it.model_id || ''), channel: it.channel, ok: false, error: 'Toko tidak aktif / token expired' });
      continue;
    }

    let r: { ok: boolean; error?: string } = { ok: false, error: 'Mode tidak dikenal' };
    if (body.mode === 'price' && typeof it.new_price === 'number' && it.new_price >= 100) {
      r =
        it.channel === 'shopee'
          ? await pushShopeePriceUpdate({ store, itemId: it.item_id, modelId: it.model_id, originalPrice: it.new_price })
          : await pushTikTokPriceUpdate({ store, productId: it.item_id, skuId: String(it.model_id || ''), priceAmount: it.new_price });
    } else if (body.mode === 'stock' && typeof it.new_stock === 'number' && it.new_stock >= 0) {
      r =
        it.channel === 'shopee'
          ? await pushShopeeStockUpdate({ store, itemId: it.item_id, modelId: it.model_id, stock: Math.floor(it.new_stock) })
          : await pushTikTokStockUpdate({
              store,
              productId: it.item_id,
              skuId: String(it.model_id || ''),
              warehouseId: ttWarehouseMap.get(it.store_id) || '',
              stock: Math.floor(it.new_stock),
            });
    } else if (body.mode === 'status' && typeof it.set_active === 'boolean') {
      r =
        it.channel === 'shopee'
          ? await pushShopeeUnlistStatus({ store, itemId: it.item_id, unlist: !it.set_active })
          : await pushTikTokProductStatus({ store, productIds: [it.item_id], activate: it.set_active });
    }
    results.push({ item_id: it.item_id, model_id: String(it.model_id || ''), channel: it.channel, ok: r.ok, error: r.error });
  }

  const succeeded = results.filter((x) => x.ok).length;
  const failed = results.length - succeeded;

  invalidateServerCache('mp-catalog');
  await logActivity(auth.user, {
    module: 'produk',
    action: `BULK_PUSH_${body.mode.toUpperCase()}`,
    target_id: `${succeeded}/${results.length}`,
    summary: `Push ${body.mode} massal ke marketplace: ${succeeded} berhasil, ${failed} gagal`,
  });

  return NextResponse.json({
    ok: succeeded > 0,
    mode: body.mode,
    succeeded,
    failed,
    results,
  });
}
