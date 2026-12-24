import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { getSessionUser, requirePermission } from '@/lib/auth';
import { getRoleInfo } from '@/lib/permissions';
import { logActivity } from '@/lib/activity-logger';
import {
  isMissingTableError,
  MarketplaceStoreRecord,
} from '@/lib/marketplace-connectors';
import {
  syncTikTokFinanceSettlements,
  syncTikTokOrdersForStore,
  syncTikTokReturnsAndFailedPackages,
  syncTikTokStockToOpsHub,
} from '@/lib/tiktok-order-sync';
import {
  syncShopeeAdsPerformance,
  syncShopeeFinanceSettlements,
  syncShopeeOrdersForStore,
  syncShopeeProductsToOpsHub,
  syncShopeeReturnsAndFailedPackages,
} from '@/lib/shopee-order-sync';
import { syncTikTokMarketingAdsRealtime } from '@/lib/tiktok-marketing-api';
import { syncVariantStockAcrossChannels } from '@/lib/stock-auto-sync';
import { reconcileLiveArchiveCatalog } from '@/lib/product-live-archive';
import { invalidateServerCache } from '@/lib/server-ttl-cache';

export const maxDuration = 60;

function stripFinancialNoteForNonOwner(text: string | null | undefined): string {
  if (!text) return '';
  const raw = String(text);
  if (/^Sync (Finance|Escrow)/i.test(raw)) return 'Sinkronisasi selesai.';
  return raw
    .replace(/\s*·\s*Shopee Ads[^·]*/gi, '')
    .replace(/\s*·\s*Finance:[^·]*/gi, '')
    .replace(/\s*·\s*Escrow Aktual:[^·]*/gi, '')
    .trim();
}

export async function GET(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;
  const isOwner = user.role === 'owner';

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, logs: [], migration_required: false });
  }

  const limit = Math.min(200, Math.max(10, Number(req.nextUrl.searchParams.get('limit') || 60)));
  let q = supabase
    .from('marketplace_sync_logs')
    .select('*')
    .order('created_at', { ascending: false })
    .limit(limit);
  if (!isOwner) {
    q = q.not('sync_type', 'in', '("settlement","ads")');
  }
  const { data, error } = await q;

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

  const safeLogs = isOwner
    ? (data ?? [])
    : (data ?? []).map((row: Record<string, unknown>) => ({
        ...row,
        message: stripFinancialNoteForNonOwner(row.message as string | null),
        payload: null,
      }));

  return NextResponse.json({
    ok: true,
    logs: safeLogs,
    migration_required: false,
  });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json(
      { ok: false, error: 'Unauthorized: Silakan login terlebih dahulu.' },
      { status: 401 }
    );
  }
  const roleInfo = await getRoleInfo(user.role);
  const isOwner = user.role === 'owner';

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    action?: 'push_stock' | 'sync_orders' | 'pull_stock' | 'sync_finance' | 'sync_returns';
    store_id?: string;
    mode?: string;
    delta_only?: boolean;
    dry_run?: boolean;
    create_time_ge?: number;
    create_time_lt?: number;
    max_pages?: number;
    skip_reconcile?: boolean;
    skip_side_syncs?: boolean;
    statement_limit?: number;
    statement_offset?: number;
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

  if (action === 'sync_finance' && !isOwner) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Forbidden: Sinkronisasi Biaya Settlement & Ads khusus untuk Owner.',
      },
      { status: 403 }
    );
  }

  const canRunOrderSync =
    isOwner ||
    roleInfo.permissions.includes('integrasi') ||
    roleInfo.permissions.includes('resi');
  const canRunCatalogPull =
    isOwner ||
    roleInfo.permissions.includes('integrasi') ||
    roleInfo.permissions.includes('produk');
  const canRunStockPush = isOwner || roleInfo.permissions.includes('integrasi');

  if (
    (action === 'sync_orders' || action === 'sync_returns') &&
    !canRunOrderSync
  ) {
    return NextResponse.json(
      {
        ok: false,
        error: `Forbidden: Role "${roleInfo.label}" tidak memiliki izin sinkronisasi pesanan.`,
      },
      { status: 403 }
    );
  }
  if (action === 'pull_stock' && !canRunCatalogPull) {
    return NextResponse.json(
      {
        ok: false,
        error: `Forbidden: Role "${roleInfo.label}" tidak memiliki izin sinkronisasi katalog produk.`,
      },
      { status: 403 }
    );
  }
  if (action === 'push_stock' && !canRunStockPush) {
    return NextResponse.json(
      {
        ok: false,
        error: `Forbidden: Role "${roleInfo.label}" tidak memiliki izin push stok omnichannel.`,
      },
      { status: 403 }
    );
  }
  invalidateServerCache();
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
    // Jalankan Shopee & TikTok SECARA PARALEL agar tidak menyentuh timeout 60 detik Vercel!
    const summary = await Promise.all(
      stores.map(async (store): Promise<{ store: string; status: string; note: string; imported?: number }> => {
      const hasLiveCreds =
        store.mode !== 'manual' &&
        store.status === 'connected' &&
        Boolean(store.access_token);

      if (hasLiveCreds && store.channel === 'shopee') {
        const syncRes = await syncShopeeOrdersForStore(supabase, store, 3, {
          maxPages: 3,
          skipEscrowFetch: true,
        });
        const [retRes, adsRes] =
          syncRes.ok && !(isOwner && body.skip_side_syncs)
            ? await Promise.all([
                syncShopeeReturnsAndFailedPackages(supabase, store, 5),
                isOwner ? syncShopeeAdsPerformance(supabase, store, 7).catch(() => null) : Promise.resolve(null),
              ])
            : [null, null];
        const status = syncRes.ok ? 'success' : 'failed';
        const escSuffix =
          isOwner && syncRes.escrow_enriched && syncRes.escrow_enriched > 0
            ? ` · Escrow Aktual: ${syncRes.escrow_enriched} order`
            : '';
        const adsSuffix =
          isOwner && adsRes && adsRes.ok
            ? ` · Shopee Ads Hari Ini: Rp ${adsRes.today_spend_rp.toLocaleString('id-ID')} (ROAS ${adsRes.avg_roas}x, Saldo Rp ${adsRes.ads_balance_rp.toLocaleString('id-ID')})`
            : '';
        const retSuffix =
          retRes && retRes.ok
            ? ` · Retur/Gagal: ${retRes.returns_inserted + retRes.rts_cancelled_inserted} baru (${retRes.pending_physical_validation} menunggu scan fisik).`
            : '';
        const publicNote = syncRes.ok
          ? `Tarik ${syncRes.fetched} order Shopee: ${syncRes.orders_upserted} order baru/diperbarui, ${syncRes.shipments_upserted} resi baru, ${syncRes.shipments_linked} resi gudang tertaut.${retSuffix}`
          : `Sync order Shopee gagal: ${syncRes.error || 'Error API'}`;
        const note = syncRes.ok
          ? `Tarik ${syncRes.fetched} order Shopee: ${syncRes.orders_upserted} order baru/diperbarui, ${syncRes.shipments_upserted} resi baru, ${syncRes.shipments_linked} resi gudang tertaut.${escSuffix}${adsSuffix}${retSuffix}`
          : `Sync order Shopee gagal: ${syncRes.error || 'Error API'}`;

        await Promise.all([
          supabase
            .from('marketplace_stores')
            .update({
              last_sync_at: nowIso,
              last_sync_status: status,
              last_sync_note: publicNote,
              updated_at: nowIso,
            })
            .eq('id', store.id),
          supabase.from('marketplace_sync_logs').insert({
            store_id: store.id,
            store_name: store.store_name,
            channel: store.channel,
            sync_type: 'orders',
            direction: 'inbound',
            status,
            items_processed: syncRes.orders_upserted + syncRes.shipments_upserted,
            items_failed: syncRes.ok ? 0 : 1,
            message: publicNote,
            payload: syncRes as unknown as Record<string, unknown>,
          }),
        ]);

        return {
          store: store.store_name,
          status,
          note: isOwner ? note : publicNote,
          imported: syncRes.orders_upserted,
        };
      }

      if (hasLiveCreds && store.channel === 'tiktok') {
        const customRange = isOwner && Boolean(body.create_time_ge || body.create_time_lt);
        const syncRes = await syncTikTokOrdersForStore(
          supabase,
          store,
          3,
          customRange ? Math.min(40, Math.max(1, Number(body.max_pages || 20))) : 3,
          customRange
            ? {
                createTimeGe: body.create_time_ge,
                createTimeLt: body.create_time_lt,
                skipReconcile: Boolean(body.skip_reconcile),
              }
            : undefined
        );
        const [finRes, retRes] =
          syncRes.ok && !(isOwner && body.skip_side_syncs)
            ? await Promise.all([
                isOwner ? syncTikTokFinanceSettlements(supabase, store, 1) : Promise.resolve(null),
                syncTikTokReturnsAndFailedPackages(supabase, store, 5),
              ])
            : [null, null];
        const status = syncRes.ok ? 'success' : 'failed';
        const finSuffix =
          isOwner && finRes && finRes.ok
            ? ` · Finance: ${finRes.orders_settled_updated} settlement aktual (${finRes.avg_fee_pct}%, GMV Max Ads Rp ${finRes.gmv_max_ads_synced_rp.toLocaleString('id-ID')})`
            : '';
        const retSuffix =
          retRes && retRes.ok
            ? ` · Retur/Gagal: ${retRes.returns_inserted + retRes.rts_cancelled_inserted} baru (${retRes.pending_physical_validation} menunggu validasi fisik).`
            : '';
        const publicNote = syncRes.ok
          ? `Tarik ${syncRes.fetched} order TikTok: ${syncRes.orders_upserted} order baru/diperbarui, ${syncRes.shipments_upserted} resi baru, ${syncRes.shipments_linked} resi gudang tertaut.${retSuffix}`
          : `Sync order TikTok gagal: ${syncRes.error || 'Error API'}`;
        const note = syncRes.ok
          ? `Tarik ${syncRes.fetched} order TikTok: ${syncRes.orders_upserted} order baru/diperbarui, ${syncRes.shipments_upserted} resi baru, ${syncRes.shipments_linked} resi gudang tertaut.${finSuffix}${retSuffix}`
          : `Sync order TikTok gagal: ${syncRes.error || 'Error API'}`;

        await Promise.all([
          supabase
            .from('marketplace_stores')
            .update({
              last_sync_at: nowIso,
              last_sync_status: status,
              last_sync_note: publicNote,
              updated_at: nowIso,
            })
            .eq('id', store.id),
          supabase.from('marketplace_sync_logs').insert({
            store_id: store.id,
            store_name: store.store_name,
            channel: store.channel,
            sync_type: 'orders',
            direction: 'inbound',
            status,
            items_processed: syncRes.orders_upserted + syncRes.shipments_upserted,
            items_failed: syncRes.ok ? 0 : 1,
            message: publicNote,
            payload: syncRes as unknown as Record<string, unknown>,
          }),
        ]);

        return {
          store: store.store_name,
          status,
          note: isOwner ? note : publicNote,
          imported: syncRes.orders_upserted,
        };
      }

      const note = hasLiveCreds
        ? `Koneksi API ${store.channel.toUpperCase()} (${store.mode}) aktif — siap menerima webhook & polling order.`
        : `Mode ${store.mode.toUpperCase()} / belum OAuth — gunakan Mass Upload 10 PDF (/upload) hingga kredensial API aktif.`;

      await Promise.all([
        supabase
          .from('marketplace_stores')
          .update({
            last_sync_at: nowIso,
            last_sync_status: hasLiveCreds ? 'success' : 'queued',
            last_sync_note: note,
            updated_at: nowIso,
          })
          .eq('id', store.id),
        supabase.from('marketplace_sync_logs').insert({
          store_id: store.id,
          store_name: store.store_name,
          channel: store.channel,
          sync_type: 'orders',
          direction: 'inbound',
          status: hasLiveCreds ? 'success' : 'queued',
          items_processed: 0,
          items_failed: 0,
          message: note,
        }),
      ]);

      return {
        store: store.store_name,
        status: hasLiveCreds ? 'success' : 'queued',
        note,
      };
    })
    );

    await logActivity(user, {
      module: 'integrasi',
      action: 'sync_orders',
      summary: `Menjalankan sync order omnichannel untuk ${stores.length} toko`,
    });
    invalidateServerCache();

    return NextResponse.json({
      ok: true,
      action,
      summary,
      message: summary.map((s) => `${s.store}: ${s.note}`).join(' | '),
    });
  }

  if (action === 'pull_stock') {
    let tiktokLivePayload: { itemIds: string[]; stockByVariant: Record<string, number> } | null = null;
    let shopeeLivePayload: { itemIds: string[]; stockByVariant: Record<string, number> } | null = null;

    // Jalankan tarik katalog TikTok & Shopee SECARA PARALEL agar tidak menyentuh timeout 60 detik!
    const summary = await Promise.all(
      stores.map(async (store): Promise<{ store: string; status: string; note: string }> => {
      const hasLiveCreds =
        store.mode !== 'manual' &&
        store.status === 'connected' &&
        Boolean(store.access_token);

      if (hasLiveCreds && store.channel === 'tiktok') {
        const pullRes = await syncTikTokStockToOpsHub(supabase, store);
        const status = pullRes.ok ? 'success' : 'failed';
        if (pullRes.ok && pullRes.live_item_ids && pullRes.live_stock_by_variant) {
          tiktokLivePayload = {
            itemIds: pullRes.live_item_ids,
            stockByVariant: pullRes.live_stock_by_variant,
          };
        }
        const { live_item_ids: _ttItems, live_stock_by_variant: _ttStocks, ...logPayload } = pullRes;
        void _ttItems;
        void _ttStocks;
        const note = pullRes.ok
          ? `Tarik stok & harga live TikTok (${pullRes.products_fetched} produk / ${pullRes.skus_fetched} SKU): ${pullRes.variants_matched} varian tertaut (${pullRes.variants_updated} stok & ${pullRes.prices_updated} harga jual diperbarui, ${pullRes.products_created} produk & ${pullRes.variants_created} varian baru otomatis diimpor, ${pullRes.mappings_linked} SKU ID ditautkan).`
          : `Tarik stok TikTok gagal: ${pullRes.error || 'Error API'}`;

        await Promise.all([
          supabase
            .from('marketplace_stores')
            .update({
              last_sync_at: nowIso,
              last_sync_status: status,
              last_sync_note: note,
              updated_at: nowIso,
            })
            .eq('id', store.id),
          supabase.from('marketplace_sync_logs').insert({
            store_id: store.id,
            store_name: store.store_name,
            channel: store.channel,
            sync_type: 'stock_push',
            direction: 'inbound',
            status,
            items_processed: pullRes.variants_updated,
            items_failed: pullRes.ok ? 0 : 1,
            message: note,
            payload: logPayload as unknown as Record<string, unknown>,
          }),
        ]);

        return { store: store.store_name, status, note };
      }

      if (hasLiveCreds && store.channel === 'shopee') {
        const pullRes = await syncShopeeProductsToOpsHub(supabase, store);
        const status = pullRes.ok ? 'success' : 'failed';
        if (pullRes.ok && pullRes.live_item_ids && pullRes.live_stock_by_variant) {
          shopeeLivePayload = {
            itemIds: pullRes.live_item_ids,
            stockByVariant: pullRes.live_stock_by_variant,
          };
        }
        const { live_item_ids: _shItems, live_stock_by_variant: _shStocks, ...logPayload } = pullRes;
        void _shItems;
        void _shStocks;
        const note = pullRes.ok
          ? `Sinkron Katalog Shopee (${pullRes.products_fetched} produk / ${pullRes.models_fetched} variasi): ${pullRes.variants_matched} Master SKU tertaut otomatis (${pullRes.mappings_upserted} mapping Shopee, ${pullRes.prices_updated} harga jual Shopee diperbarui tanpa menimpa stok TikTok; ${pullRes.unmatched_models} variasi belum cocok).`
          : `Sinkron katalog Shopee gagal: ${pullRes.error || 'Error API'}`;

        await Promise.all([
          supabase
            .from('marketplace_stores')
            .update({
              last_sync_at: nowIso,
              last_sync_status: status,
              last_sync_note: note,
              updated_at: nowIso,
            })
            .eq('id', store.id),
          supabase.from('marketplace_sync_logs').insert({
            store_id: store.id,
            store_name: store.store_name,
            channel: store.channel,
            sync_type: 'stock_push',
            direction: 'inbound',
            status,
            items_processed: pullRes.mappings_upserted,
            items_failed: pullRes.ok ? 0 : 1,
            message: note,
            payload: logPayload as unknown as Record<string, unknown>,
          }),
        ]);

        return { store: store.store_name, status, note };
      }

      return {
        store: store.store_name,
        status: 'queued',
        note: `Tarik katalog/stok live saat ini aktif untuk TikTok Shop & Shopee OAuth Live.`,
      };
    })
    );

    const archiveSummary =
      tiktokLivePayload || shopeeLivePayload
        ? await reconcileLiveArchiveCatalog(supabase, {
            tiktok: tiktokLivePayload,
            shopee: shopeeLivePayload,
          }).catch(() => null)
        : null;

    await logActivity(user, {
      module: 'integrasi',
      action: 'pull_stock',
      summary: `Menarik katalog, harga & stok live marketplace ke Master Katalog untuk ${stores.length} toko${
        archiveSummary
          ? ` (Master Live: ${archiveSummary.live_products} produk / ${archiveSummary.live_variants} SKU · Arsip: ${archiveSummary.archived_products} produk / ${archiveSummary.archived_variants} SKU)`
          : ''
      }`,
    });
    invalidateServerCache();

    const archiveSuffix = archiveSummary
      ? ` | Master Produk Live: ${archiveSummary.live_products} produk (${archiveSummary.live_variants} SKU) aktif · ${archiveSummary.archived_products} produk (${archiveSummary.archived_variants} SKU) habis/tidak live diarsipkan otomatis.`
      : '';

    return NextResponse.json({
      ok: true,
      action,
      summary,
      archive_summary: archiveSummary,
      message: summary.map((s) => `${s.store}: ${s.note}`).join(' | ') + archiveSuffix,
    });
  }

  if (action === 'sync_finance') {
    const summary = await Promise.all(
      stores.map(async (store): Promise<{ store: string; status: string; note: string }> => {
        const hasLiveCreds =
          store.mode !== 'manual' &&
          store.status === 'connected' &&
          Boolean(store.access_token);

        if (hasLiveCreds && store.channel === 'tiktok') {
          const stLimit = Math.min(25, Math.max(1, Number(body.statement_limit || 5)));
          const stOffset = Math.max(0, Number(body.statement_offset || 0));
          const finRes = await syncTikTokFinanceSettlements(supabase, store, stLimit, stOffset);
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
          const publicNote = finRes.ok
            ? `Sync Finance TikTok (${finRes.statements_checked} statement) selesai.`
            : `Sync Finance TikTok gagal: ${finRes.error || 'Error API'}`;

          await Promise.all([
            supabase
              .from('marketplace_stores')
              .update({
                last_sync_at: nowIso,
                last_sync_status: status,
                last_sync_note: publicNote,
                updated_at: nowIso,
              })
              .eq('id', store.id),
            supabase.from('marketplace_sync_logs').insert({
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
            }),
          ]);

          return { store: store.store_name, status, note };
        }

        if (hasLiveCreds && store.channel === 'shopee') {
          const [finRes, adsRes] = await Promise.all([
            syncShopeeFinanceSettlements(supabase, store, 150),
            syncShopeeAdsPerformance(supabase, store, 30).catch(() => null),
          ]);
          const status = finRes.ok ? 'success' : 'failed';
          const adsSuffix =
            adsRes && adsRes.ok
              ? ` · Shopee Ads Real-Time (${adsRes.days_synced} hari): Total Rp ${adsRes.total_spend_rp.toLocaleString('id-ID')} (Hari ini Rp ${adsRes.today_spend_rp.toLocaleString('id-ID')}, ROAS ${adsRes.avg_roas}x, Saldo Rp ${adsRes.ads_balance_rp.toLocaleString('id-ID')})`
              : '';
          const note = finRes.ok
            ? `Sync Escrow & Ads Shopee (${finRes.orders_scanned} order dipindai): ${finRes.orders_settled_updated} order terupdate harga & potongan aktual (${finRes.avg_fee_pct}%, Afiliasi AMS Rp ${finRes.total_affiliate_fee_rp.toLocaleString('id-ID')}).${adsSuffix}`
            : `Sync Escrow Shopee gagal: ${finRes.error || 'Error API'}`;
          const publicNote = finRes.ok
            ? `Sync Escrow Shopee (${finRes.orders_scanned} order dipindai) selesai.`
            : `Sync Escrow Shopee gagal: ${finRes.error || 'Error API'}`;

          await Promise.all([
            supabase
              .from('marketplace_stores')
              .update({
                last_sync_at: nowIso,
                last_sync_status: status,
                last_sync_note: publicNote,
                updated_at: nowIso,
              })
              .eq('id', store.id),
            supabase.from('marketplace_sync_logs').insert({
              store_id: store.id,
              store_name: store.store_name,
              channel: store.channel,
              sync_type: 'settlement',
              direction: 'inbound',
              status,
              items_processed: finRes.orders_settled_updated,
              items_failed: finRes.ok ? 0 : 1,
              message: note,
              payload: finRes as unknown as Record<string, unknown>,
            }),
          ]);

          return { store: store.store_name, status, note };
        }

        return {
          store: store.store_name,
          status: 'queued',
          note: 'Sync Finance aktual saat ini aktif untuk TikTok Shop & Shopee OAuth Live.',
        };
      })
    );

    await logActivity(user, {
      module: 'integrasi',
      action: 'sync_finance',
      summary: `Menarik settlement biaya & Escrow aktual dari marketplace untuk ${stores.length} toko`,
    });
    invalidateServerCache();

    return NextResponse.json({
      ok: true,
      action,
      summary,
      message: summary.map((s) => `${s.store}: ${s.note}`).join(' | '),
    });
  }

  if (action === 'sync_returns') {
    const summary = await Promise.all(
      stores.map(async (store): Promise<{ store: string; status: string; note: string }> => {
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

          await Promise.all([
            supabase
              .from('marketplace_stores')
              .update({
                last_sync_at: nowIso,
                last_sync_status: status,
                last_sync_note: note,
                updated_at: nowIso,
              })
              .eq('id', store.id),
            supabase.from('marketplace_sync_logs').insert({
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
            }),
          ]);

          return { store: store.store_name, status, note };
        }

        if (hasLiveCreds && store.channel === 'shopee') {
          const retRes = await syncShopeeReturnsAndFailedPackages(supabase, store, 30);
          const status = retRes.ok ? 'success' : 'failed';
          const note = retRes.ok
            ? `Sync Retur & Gagal Kirim Shopee (${retRes.returns_fetched} pengajuan retur): ${retRes.returns_inserted} retur baru + ${retRes.rts_cancelled_inserted} paket batal/RTS baru (${retRes.pending_physical_validation} menunggu validasi scan fisik kantor).`
            : `Sync Retur Shopee gagal: ${retRes.error || 'Error API'}`;

          await Promise.all([
            supabase
              .from('marketplace_stores')
              .update({
                last_sync_at: nowIso,
                last_sync_status: status,
                last_sync_note: note,
                updated_at: nowIso,
              })
              .eq('id', store.id),
            supabase.from('marketplace_sync_logs').insert({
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
            }),
          ]);

          return { store: store.store_name, status, note };
        }

        return {
          store: store.store_name,
          status: 'queued',
          note: 'Auto-sync Retur & Gagal Kirim saat ini aktif untuk TikTok Shop & Shopee OAuth Live.',
        };
      })
    );

    await logActivity(user, {
      module: 'integrasi',
      action: 'sync_returns',
      summary: `Menarik data paket Retur, Batal & Gagal Kirim untuk ${stores.length} toko`,
    });
    invalidateServerCache();

    return NextResponse.json({
      ok: true,
      action,
      summary,
      message: summary.map((s) => `${s.store}: ${s.note}`).join(' | '),
    });
  }

  // action === 'push_stock': delegasikan ke Multi-Channel Auto-Sync Engine (fetchAllRows, concurrency pool, TikTok warehouse_id & Stock Lock!)
  const pushModeRaw = String(body.mode || (body.delta_only ? 'delta' : 'delta')).toLowerCase();
  const pushMode: 'delta' | 'oversell_risk' | 'all' =
    pushModeRaw === 'all'
      ? 'all'
      : pushModeRaw === 'oversell_risk'
        ? 'oversell_risk'
        : 'delta';
  const dryRun = Boolean(body.dry_run);

  const execRes = await syncVariantStockAcrossChannels(supabase, {
    storeIds: stores.map((s) => s.id),
    triggerSource: dryRun ? 'integrasi_push_dry_run' : 'integrasi_push_stock',
    mode: pushMode,
    dryRun,
    onlyAutoSyncStores: false,
    concurrency: 6,
  });

  const results = execRes.stores.map((s) => ({
    store_id: s.store_id,
    store_name: s.store_name,
    channel: s.channel,
    processed: s.processed,
    failed: s.failed,
    skipped_unchanged: s.skipped_unchanged,
    mode: s.mode,
    note: s.note,
  }));

  if (!dryRun) {
    await logActivity(user, {
      module: 'integrasi',
      action: 'push_stock',
      summary: `Push/kalkulasi stok omnichannel (${pushMode}) untuk ${stores.length} toko (${execRes.total_processed} SKU diproses, ${execRes.total_skipped_unchanged} tetap, ${execRes.total_failed} gagal)`,
    });
  }

  return NextResponse.json({
    ok: true,
    action,
    dry_run: dryRun,
    mode: pushMode,
    results,
    message: dryRun
      ? `Simulasi push stok selesai (${execRes.total_eligible} SKU siap push, ${execRes.total_skipped_unchanged} tetap).`
      : `Sinkronisasi stok (${pushMode}) selesai untuk ${stores.length} toko: ${execRes.total_processed} SKU diproses${execRes.total_skipped_unchanged > 0 ? `, ${execRes.total_skipped_unchanged} tetap` : ''}${execRes.total_failed > 0 ? `, ${execRes.total_failed} gagal` : ''}.`,
  });
}
