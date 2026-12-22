import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { fetchAllRows } from '@/lib/supabase-paginate';
import {
  computeBundleAvailableStock,
  computeEffectiveStockForStore,
  isMissingTableError,
  MarketplaceStoreRecord,
  pushShopeeStockUpdate,
  pushTikTokStockUpdate,
  SkuMappingRecord,
} from '@/lib/marketplace-connectors';
import {
  ensureFreshTikTokStore,
  syncTikTokFinanceSettlements,
  syncTikTokOrdersForStore,
  syncTikTokReturnsAndFailedPackages,
  syncTikTokStockToOpsHub,
} from '@/lib/tiktok-order-sync';
import {
  ensureFreshShopeeStore,
  syncShopeeOrdersForStore,
} from '@/lib/shopee-order-sync';
import { syncTikTokMarketingAdsRealtime } from '@/lib/tiktok-marketing-api';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, logs: [], migration_required: false });
  }

  const limit = Math.min(200, Math.max(10, Number(req.nextUrl.searchParams.get('limit') || 60)));
  const { data, error } = await supabase
    .from('marketplace_sync_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);

  if (error) {
    if (isMissingTableError(error)) {
      return NextResponse.json({
        ok: true,
        logs: [],
        migration_required: true,
        migration_file: 'migration_omnichannel_v4.sql',
      });
    }
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    logs: data ?? [],
    migration_required: false,
  });
}

export async function POST(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    action?: 'push_stock' | 'sync_orders' | 'pull_stock' | 'sync_finance' | 'sync_returns';
    store_id?: string;
  };
  const action: 'push_stock' | 'sync_orders' | 'pull_stock' | 'sync_finance' | 'sync_returns' =
    body.action === 'sync_orders'
      ? 'sync_orders'
      : body.action === 'pull_stock'
        ? 'pull_stock'
        : body.action === 'sync_finance'
          ? 'sync_finance'
          : body.action === 'sync_returns'
            ? 'sync_returns'
            : 'push_stock';
  const targetStoreId = body.store_id ? String(body.store_id).trim() : null;

  let storeQuery = supabase.from('marketplace_stores').select('*');
  if (targetStoreId) {
    storeQuery = storeQuery.eq('id', targetStoreId);
  }
  const { data: storesData, error: storeErr } = await storeQuery;
  if (storeErr) {
    if (isMissingTableError(storeErr)) {
      return NextResponse.json(
        {
          ok: false,
          migration_required: true,
          error: 'Tabel Omnichannel belum dibuat. Jalankan migration_omnichannel_v4.sql terlebih dahulu.',
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ ok: false, error: storeErr.message }, { status: 500 });
  }

  const stores = (storesData ?? []) as MarketplaceStoreRecord[];
  if (stores.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Belum ada toko yang terdaftar. Tambahkan toko terlebih dahulu.' },
      { status: 400 }
    );
  }

  const nowIso = new Date().toISOString();

  if (action === 'sync_orders') {
    const summary: Array<{ store: string; status: string; note: string; imported?: number }> = [];
    for (const store of stores) {
      const hasLiveCreds =
        store.mode !== 'manual' &&
        store.status === 'connected' &&
        Boolean(store.access_token);

      if (hasLiveCreds && store.channel === 'shopee') {
        const syncRes = await syncShopeeOrdersForStore(supabase, store, 7);
        const status = syncRes.ok ? 'success' : 'failed';
        const note = syncRes.ok
          ? `Tarik ${syncRes.fetched} order Shopee: ${syncRes.orders_upserted} order baru/diperbarui, ${syncRes.shipments_upserted} resi baru, ${syncRes.shipments_linked} resi gudang tertaut otomatis.`
          : `Sync order Shopee gagal: ${syncRes.error || 'Error API'}`;

        await supabase
          .from('marketplace_stores')
          .update({
            last_sync_at: nowIso,
            last_sync_status: status,
            last_sync_note: note,
            updated_at: nowIso,
          })
          .eq('id', store.id);

        await supabase.from('marketplace_sync_logs').insert({
          store_id: store.id,
          store_name: store.store_name,
          channel: store.channel,
          sync_type: 'orders',
          direction: 'inbound',
          status,
          items_processed: syncRes.orders_upserted + syncRes.shipments_upserted,
          items_failed: syncRes.ok ? 0 : 1,
          message: note,
          payload: syncRes as unknown as Record<string, unknown>,
        });

        summary.push({
          store: store.store_name,
          status,
          note,
          imported: syncRes.orders_upserted,
        });
        continue;
      }

      if (hasLiveCreds && store.channel === 'tiktok') {
        const syncRes = await syncTikTokOrdersForStore(supabase, store, 7);
        const [finRes, retRes] = syncRes.ok
          ? await Promise.all([
              syncTikTokFinanceSettlements(supabase, store, 3),
              syncTikTokReturnsAndFailedPackages(supabase, store, 14),
            ])
          : [null, null];
        const status = syncRes.ok ? 'success' : 'failed';
        const finSuffix =
          finRes && finRes.ok
            ? ` · Finance: ${finRes.orders_settled_updated} settlement aktual (${finRes.avg_fee_pct}%, GMV Max Ads Rp ${finRes.gmv_max_ads_synced_rp.toLocaleString('id-ID')})`
            : '';
        const retSuffix =
          retRes && retRes.ok
            ? ` · Retur/Gagal: ${retRes.returns_inserted + retRes.rts_cancelled_inserted} baru (${retRes.pending_physical_validation} menunggu validasi fisik).`
            : '';
        const note = syncRes.ok
          ? `Tarik ${syncRes.fetched} order TikTok: ${syncRes.orders_upserted} order baru/diperbarui, ${syncRes.shipments_upserted} resi baru, ${syncRes.shipments_linked} resi gudang tertaut.${finSuffix}${retSuffix}`
          : `Sync order TikTok gagal: ${syncRes.error || 'Error API'}`;

        await supabase
          .from('marketplace_stores')
          .update({
            last_sync_at: nowIso,
            last_sync_status: status,
            last_sync_note: note,
            updated_at: nowIso,
          })
          .eq('id', store.id);

        await supabase.from('marketplace_sync_logs').insert({
          store_id: store.id,
          store_name: store.store_name,
          channel: store.channel,
          sync_type: 'orders',
          direction: 'inbound',
          status,
          items_processed: syncRes.orders_upserted + syncRes.shipments_upserted,
          items_failed: syncRes.ok ? 0 : 1,
          message: note,
          payload: syncRes as unknown as Record<string, unknown>,
        });

        summary.push({
          store: store.store_name,
          status,
          note,
          imported: syncRes.orders_upserted,
        });
        continue;
      }

      const note = hasLiveCreds
        ? `Koneksi API ${store.channel.toUpperCase()} (${store.mode}) aktif — siap menerima webhook & polling order.`
        : `Mode ${store.mode.toUpperCase()} / belum OAuth — gunakan Mass Upload 10 PDF (/upload) hingga kredensial API aktif.`;

      await supabase
        .from('marketplace_stores')
        .update({
          last_sync_at: nowIso,
          last_sync_status: hasLiveCreds ? 'success' : 'queued',
          last_sync_note: note,
          updated_at: nowIso,
        })
        .eq('id', store.id);

      await supabase.from('marketplace_sync_logs').insert({
        store_id: store.id,
        store_name: store.store_name,
        channel: store.channel,
        sync_type: 'orders',
        direction: 'inbound',
        status: hasLiveCreds ? 'success' : 'queued',
        items_processed: 0,
        items_failed: 0,
        message: note,
      });

      summary.push({
        store: store.store_name,
        status: hasLiveCreds ? 'success' : 'queued',
        note,
      });
    }

    await logActivity(user, {
      module: 'integrasi',
      action: 'sync_orders',
      summary: `Menjalankan sync order omnichannel untuk ${stores.length} toko`,
    });

    return NextResponse.json({
      ok: true,
      action,
      summary,
      message: summary.map((s) => `${s.store}: ${s.note}`).join(' | '),
    });
  }

  if (action === 'pull_stock') {
    const summary: Array<{ store: string; status: string; note: string }> = [];
    for (const store of stores) {
      const hasLiveCreds =
        store.mode !== 'manual' &&
        store.status === 'connected' &&
        Boolean(store.access_token);

      if (hasLiveCreds && store.channel === 'tiktok') {
        const pullRes = await syncTikTokStockToOpsHub(supabase, store);
        const status = pullRes.ok ? 'success' : 'failed';
        const note = pullRes.ok
          ? `Tarik stok & harga live TikTok (${pullRes.products_fetched} produk / ${pullRes.skus_fetched} SKU): ${pullRes.variants_matched} varian tertaut (${pullRes.variants_updated} stok & ${pullRes.prices_updated} harga jual diperbarui, ${pullRes.products_created} produk & ${pullRes.variants_created} varian baru otomatis diimpor, ${pullRes.mappings_linked} SKU ID ditautkan).`
          : `Tarik stok TikTok gagal: ${pullRes.error || 'Error API'}`;

        await supabase
          .from('marketplace_stores')
          .update({
            last_sync_at: nowIso,
            last_sync_status: status,
            last_sync_note: note,
            updated_at: nowIso,
          })
          .eq('id', store.id);

        await supabase.from('marketplace_sync_logs').insert({
          store_id: store.id,
          store_name: store.store_name,
          channel: store.channel,
          sync_type: 'stock_push',
          direction: 'inbound',
          status,
          items_processed: pullRes.variants_updated,
          items_failed: pullRes.ok ? 0 : 1,
          message: note,
          payload: pullRes as unknown as Record<string, unknown>,
        });

        summary.push({ store: store.store_name, status, note });
        continue;
      }

      summary.push({
        store: store.store_name,
        status: 'queued',
        note: `Tarik stok live saat ini aktif untuk TikTok Shop OAuth Live.`,
      });
    }

    await logActivity(user, {
      module: 'integrasi',
      action: 'pull_stock',
      summary: `Menarik stok live marketplace ke Master Katalog untuk ${stores.length} toko`,
    });

    return NextResponse.json({
      ok: true,
      action,
      summary,
      message: summary.map((s) => `${s.store}: ${s.note}`).join(' | '),
    });
  }

  if (action === 'sync_finance') {
    const summary: Array<{ store: string; status: string; note: string }> = [];
    for (const store of stores) {
      const hasLiveCreds =
        store.mode !== 'manual' &&
        store.status === 'connected' &&
        Boolean(store.access_token);

      if (hasLiveCreds && store.channel === 'tiktok') {
        const finRes = await syncTikTokFinanceSettlements(supabase, store, 5);
        const rtAdsRes = await syncTikTokMarketingAdsRealtime(supabase, {
          daysBack: 7,
          storeName: store.store_name,
        }).catch(() => null);
        const rtSuffix =
          rtAdsRes && rtAdsRes.ok
            ? ` · Ads Real-Time Hari Ini: Rp ${rtAdsRes.today_spend_rp.toLocaleString('id-ID')}`
            : '';
        const status = finRes.ok ? 'success' : 'failed';
        const note = finRes.ok
          ? `Sync Finance TikTok (${finRes.statements_checked} statement / ${finRes.transactions_scanned} transaksi): ${finRes.orders_settled_updated} order terupdate potongan aktual (${finRes.avg_fee_pct}%), GMV Max Ads Rp ${finRes.gmv_max_ads_synced_rp.toLocaleString('id-ID')} tercatat ke Biaya Ads.${rtSuffix}`
          : `Sync Finance TikTok gagal: ${finRes.error || 'Error API'}`;

        await supabase
          .from('marketplace_stores')
          .update({
            last_sync_at: nowIso,
            last_sync_status: status,
            last_sync_note: note,
            updated_at: nowIso,
          })
          .eq('id', store.id);

        await supabase.from('marketplace_sync_logs').insert({
          store_id: store.id,
          store_name: store.store_name,
          channel: store.channel,
          sync_type: 'settlement',
          direction: 'inbound',
          status,
          items_processed: finRes.orders_settled_updated + finRes.ad_spend_rows_upserted,
          items_failed: finRes.ok ? 0 : 1,
          message: note,
          payload: finRes as unknown as Record<string, unknown>,
        });

        summary.push({ store: store.store_name, status, note });
        continue;
      }

      summary.push({
        store: store.store_name,
        status: 'queued',
        note: 'Sync Finance aktual saat ini aktif untuk TikTok Shop OAuth Live.',
      });
    }

    await logActivity(user, {
      module: 'integrasi',
      action: 'sync_finance',
      summary: `Menarik settlement biaya & GMV Max Ads dari marketplace untuk ${stores.length} toko`,
    });

    return NextResponse.json({
      ok: true,
      action,
      summary,
      message: summary.map((s) => `${s.store}: ${s.note}`).join(' | '),
    });
  }

  if (action === 'sync_returns') {
    const summary: Array<{ store: string; status: string; note: string }> = [];
    for (const store of stores) {
      const hasLiveCreds =
        store.mode !== 'manual' &&
        store.status === 'connected' &&
        Boolean(store.access_token);

      if (hasLiveCreds && store.channel === 'tiktok') {
        const retRes = await syncTikTokReturnsAndFailedPackages(supabase, store, 30);
        const status = retRes.ok ? 'success' : 'failed';
        const note = retRes.ok
          ? `Sync Retur & Gagal Kirim TikTok (${retRes.returns_fetched} pengajuan retur): ${retRes.returns_inserted} retur baru + ${retRes.rts_cancelled_inserted} paket batal/RTS baru (${retRes.pending_physical_validation} menunggu validasi scan fisik kantor).`
          : `Sync Retur TikTok gagal: ${retRes.error || 'Error API'}`;

        await supabase
          .from('marketplace_stores')
          .update({
            last_sync_at: nowIso,
            last_sync_status: status,
            last_sync_note: note,
            updated_at: nowIso,
          })
          .eq('id', store.id);

        await supabase.from('marketplace_sync_logs').insert({
          store_id: store.id,
          store_name: store.store_name,
          channel: store.channel,
          sync_type: 'orders',
          direction: 'inbound',
          status,
          items_processed: retRes.returns_inserted + retRes.rts_cancelled_inserted + retRes.returns_updated,
          items_failed: retRes.ok ? 0 : 1,
          message: note,
          payload: retRes as unknown as Record<string, unknown>,
        });

        summary.push({ store: store.store_name, status, note });
        continue;
      }

      summary.push({
        store: store.store_name,
        status: 'queued',
        note: 'Auto-sync Retur & Gagal Kirim saat ini aktif untuk TikTok Shop OAuth Live.',
      });
    }

    await logActivity(user, {
      module: 'integrasi',
      action: 'sync_returns',
      summary: `Menarik data paket Retur, Batal & Gagal Kirim untuk ${stores.length} toko`,
    });

    return NextResponse.json({
      ok: true,
      action,
      summary,
      message: summary.map((s) => `${s.store}: ${s.note}`).join(' | '),
    });
  }

  // action === 'push_stock': hitung alokasi stok per toko & mapping, push live jika OAuth aktif atau simulasi/antre jika manual
  const { data: variantRows } = await fetchAllRows<{ id: string; stock_qty: number }>((from, to) =>
    supabase.from('product_variants').select('id, stock_qty').range(from, to)
  );
  const stockMap = new Map<string, number>();
  for (const v of variantRows) {
    stockMap.set(v.id, Number(v.stock_qty || 0));
  }

  const { data: mappingsData } = await supabase
    .from('sku_mappings')
    .select('*')
    .eq('sync_enabled', true);
  const allMappings = (mappingsData ?? []) as SkuMappingRecord[];

  const results: Array<{
    store_id: string;
    store_name: string;
    channel: string;
    processed: number;
    failed: number;
    mode: string;
    note: string;
  }> = [];

  for (const rawStore of stores) {
    let store = rawStore;
    if (store.channel === 'tiktok' && store.status === 'connected' && store.access_token) {
      const fresh = await ensureFreshTikTokStore(supabase, store);
      if (fresh.ok) store = fresh.store;
    } else if (store.channel === 'shopee' && store.status === 'connected' && store.access_token) {
      const fresh = await ensureFreshShopeeStore(supabase, store);
      if (fresh.ok) store = fresh.store;
    }
    const storeMappings = allMappings.filter(
      (m) => m.channel === store.channel && (!m.store_id || m.store_id === store.id)
    );
    const isLiveConnected =
      store.mode !== 'manual' &&
      store.status === 'connected' &&
      Boolean(store.access_token && store.shop_id);

    let processed = 0;
    let failed = 0;
    const errors: string[] = [];

    for (const m of storeMappings) {
      const rawAvail = computeBundleAvailableStock(m.components || [], stockMap);
      const effectiveStock = computeEffectiveStockForStore({
        warehouseStock: rawAvail,
        safetyBuffer:
          m.safety_stock_override !== null && m.safety_stock_override !== undefined
            ? Number(m.safety_stock_override)
            : Number(store.safety_stock_buffer ?? 2),
        allocationPct: Number(store.stock_allocation_pct ?? 100),
        maxCap: store.max_stock_cap,
      });

      if (isLiveConnected && m.marketplace_item_id) {
        let pushRes: { ok: boolean; message: string } = {
          ok: false,
          message: `Channel ${store.channel} belum memiliki push adapter otomatis.`,
        };
        if (store.channel === 'shopee') {
          pushRes = await pushShopeeStockUpdate({
            store,
            itemId: m.marketplace_item_id,
            modelId: m.marketplace_model_id,
            stock: effectiveStock,
          });
        } else if (store.channel === 'tiktok' && m.marketplace_model_id) {
          pushRes = await pushTikTokStockUpdate({
            store,
            productId: m.marketplace_item_id,
            skuId: m.marketplace_model_id,
            stock: effectiveStock,
          });
        }

        if (pushRes.ok) {
          processed += 1;
          await supabase
            .from('sku_mappings')
            .update({ last_pushed_stock: effectiveStock, last_pushed_at: nowIso })
            .eq('id', m.id);
        } else {
          failed += 1;
          if (errors.length < 5) errors.push(`${m.marketplace_sku}: ${pushRes.message}`);
        }
      } else {
        // Mode simulasi / antrean sebelum OAuth Live aktif: tetap hitung & simpan target stok push!
        processed += 1;
        await supabase
          .from('sku_mappings')
          .update({ last_pushed_stock: effectiveStock, last_pushed_at: nowIso })
          .eq('id', m.id);
      }
    }

    const logStatus =
      storeMappings.length === 0
        ? 'queued'
        : failed === 0
          ? isLiveConnected
            ? 'success'
            : 'queued'
          : processed > 0
            ? 'partial'
            : 'failed';

    const note =
      storeMappings.length === 0
        ? 'Belum ada SKU Mapping aktif untuk toko ini. Klik Auto-Map SKU di tab SKU Mapping.'
        : isLiveConnected
          ? `Push live ${processed} SKU berhasil${failed > 0 ? `, ${failed} gagal (${errors.join('; ')})` : ''}.`
          : `Simulasi/antrean ${processed} SKU selesai dihitung (safety buffer ${store.safety_stock_buffer}, alokasi ${store.stock_allocation_pct}%). Siap push otomatis begitu OAuth Live aktif.`;

    await supabase
      .from('marketplace_stores')
      .update({
        last_sync_at: nowIso,
        last_sync_status: logStatus,
        last_sync_note: note,
        updated_at: nowIso,
      })
      .eq('id', store.id);

    await supabase.from('marketplace_sync_logs').insert({
      store_id: store.id,
      store_name: store.store_name,
      channel: store.channel,
      sync_type: 'stock_push',
      direction: 'outbound',
      status: logStatus,
      items_processed: processed,
      items_failed: failed,
      message: note,
      payload: errors.length > 0 ? { sample_errors: errors } : {},
    });

    results.push({
      store_id: store.id,
      store_name: store.store_name,
      channel: store.channel,
      processed,
      failed,
      mode: isLiveConnected ? 'live' : 'simulasi_antrean',
      note,
    });
  }

  await logActivity(user, {
    module: 'integrasi',
    action: 'push_stock',
    summary: `Push/kalkulasi stok omnichannel untuk ${stores.length} toko (${results.reduce((a, b) => a + b.processed, 0)} SKU diproses)`,
  });

  return NextResponse.json({
    ok: true,
    action,
    results,
    message: `Sinkronisasi stok selesai untuk ${stores.length} toko.`,
  });
}
