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
import {
  loadChannelDirectCatalog,
  saveChannelDirectCatalog,
  type DirectMpChannel,
} from '@/lib/marketplace-direct-catalog';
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
  const auth = await requireRole(['owner', 'admin_toko', 'admin_gudang'], 'produk');
  if (auth.errorResponse) return auth.errorResponse;
  if (auth.user.role === 'viewer') {
    return NextResponse.json({ ok: false, error: 'Forbidden: Akun Viewer hanya baca-saja.' }, { status: 403 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });

  const body = (await req.json().catch(() => ({}))) as {
    mode?: 'price' | 'stock' | 'status';
    items?: PushItemInput[];
  };

  const rawItems = Array.isArray(body.items) ? body.items.slice(0, 50) : [];
  if (!body.mode || !['price', 'stock', 'status'].includes(body.mode) || rawItems.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Parameter mode (price/stock/status) dan minimal 1 item wajib diisi (maks 50 item/batch).' },
      { status: 400 }
    );
  }

  // Deduplikasi item-level untuk mode `status` agar 1 produk tidak dipanggil berulang kali untuk tiap variasi
  const items: PushItemInput[] =
    body.mode === 'status'
      ? Array.from(
          new Map(rawItems.map((it) => [`${it.channel}:${it.store_id}:${it.item_id}`, it])).values()
        )
      : rawItems;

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
          const defaultWhId = wh.defaultWarehouseId || wh.warehouses[0]?.id || '';
          if (defaultWhId) ttWarehouseMap.set(s.id, defaultWhId);
        }
      }
    }
  }

  const results: Array<{ item_id: string; model_id: string; channel: string; ok: boolean; error?: string }> = [];
  const succeededMutations: PushItemInput[] = [];

  // Eksekusi paralel berbatas (5 concurrent) agar 50 item selesai ~6 detik tanpa timeout 60s
  const CONCURRENCY = 5;
  for (let i = 0; i < items.length; i += CONCURRENCY) {
    const batch = items.slice(i, i + CONCURRENCY);
    const batchRes = await Promise.all(
      batch.map(async (it) => {
        const store = freshStores.get(it.store_id);
        if (!store || store.channel !== it.channel) {
          return {
            item: it,
            res: { item_id: it.item_id, model_id: String(it.model_id || ''), channel: it.channel, ok: false, error: 'Toko tidak sesuai channel / token expired' },
          };
        }

        let r: { ok: boolean; error?: string; message?: string } = { ok: false, error: 'Input nilai tidak valid' };
        if (body.mode === 'price') {
          const p = Number(it.new_price);
          if (!Number.isFinite(p) || p < 100 || p > 50_000_000) {
            r = { ok: false, error: 'Harga harus berada di rentang Rp 100 – Rp 50.000.000.' };
          } else {
            r =
              it.channel === 'shopee'
                ? await pushShopeePriceUpdate({ store, itemId: it.item_id, modelId: it.model_id, originalPrice: p })
                : await pushTikTokPriceUpdate({ store, productId: it.item_id, skuId: String(it.model_id || ''), priceAmount: p });
          }
        } else if (body.mode === 'stock') {
          const st = Number(it.new_stock);
          if (!Number.isFinite(st) || st < 0 || st > 999_999) {
            r = { ok: false, error: 'Stok harus berada di rentang 0 – 999.999 pcs.' };
          } else {
            r =
              it.channel === 'shopee'
                ? await pushShopeeStockUpdate({ store, itemId: it.item_id, modelId: it.model_id, stock: Math.floor(st) })
                : await pushTikTokStockUpdate({
                    store,
                    productId: it.item_id,
                    skuId: String(it.model_id || ''),
                    warehouseId: ttWarehouseMap.get(it.store_id) || '',
                    stock: Math.floor(st),
                  });
          }
        } else if (body.mode === 'status' && typeof it.set_active === 'boolean') {
          r =
            it.channel === 'shopee'
              ? await pushShopeeUnlistStatus({ store, itemId: it.item_id, unlist: !it.set_active })
              : await pushTikTokProductStatus({ store, productIds: [it.item_id], activate: it.set_active });
        }

        return {
          item: it,
          res: {
            item_id: it.item_id,
            model_id: String(it.model_id || ''),
            channel: it.channel,
            ok: r.ok,
            error: r.ok ? undefined : String(r.error || r.message || 'Gagal push ke marketplace'),
          },
        };
      })
    );

    for (const entry of batchRes) {
      results.push(entry.res);
      if (entry.res.ok) succeededMutations.push(entry.item);
    }
  }

  // SINKRONISASI REAL-TIME: Perbarui snapshot Direct MP Catalog di app_settings agar /produk & /produk-bulk langsung sinkron!
  if (succeededMutations.length > 0) {
    const affectedChannels = Array.from(new Set(succeededMutations.map((m) => m.channel))) as DirectMpChannel[];
    for (const ch of affectedChannels) {
      try {
        const cat = await loadChannelDirectCatalog(supabase, ch);
        if (cat.items.length > 0) {
          const chMuts = succeededMutations.filter((m) => m.channel === ch);
          let changed = false;
          for (const row of cat.items) {
            for (const mut of chMuts) {
              const sameItem = String(row.item_id) === String(mut.item_id);
              const sameModel =
                body.mode === 'status' ||
                !mut.model_id ||
                String(row.model_id || '0') === String(mut.model_id || '0');
              if (sameItem && sameModel) {
                if (body.mode === 'price' && typeof mut.new_price === 'number') {
                  row.price = Math.round(mut.new_price);
                  row.original_price = Math.round(mut.new_price);
                  changed = true;
                } else if (body.mode === 'stock' && typeof mut.new_stock === 'number') {
                  row.stock_qty = Math.floor(mut.new_stock);
                  changed = true;
                } else if (body.mode === 'status' && typeof mut.set_active === 'boolean') {
                  row.marketplace_status =
                    ch === 'shopee'
                      ? mut.set_active
                        ? 'NORMAL'
                        : 'UNLIST'
                      : mut.set_active
                        ? 'ACTIVATE'
                        : 'SELLER_DEACTIVATED';
                  changed = true;
                }
              }
            }
          }
          if (changed) {
            await saveChannelDirectCatalog(supabase, cat);
          }
        }
      } catch {
        // non-fatal; invalidate cache tetap jalan di bawah
      }
    }
  }

  invalidateServerCache('mp-direct:');
  invalidateServerCache('produk:');

  const succeeded = results.filter((x) => x.ok).length;
  const failed = results.length - succeeded;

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
