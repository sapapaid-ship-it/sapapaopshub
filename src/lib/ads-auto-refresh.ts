import type { SupabaseClient } from '@supabase/supabase-js';
import type { MarketplaceStoreRecord } from './marketplace-connectors';
import { syncShopeeAdsPerformance } from './shopee-order-sync';
import { syncDailyExtraAdsSpend } from './daily-extra-ads';
import { syncTikTokMarketingAdsRealtime } from './tiktok-marketing-api';
import { invalidateServerCache } from './server-ttl-cache';
import { invalidatePersistentPrefix } from './persistent-cache';

const AUTO_ADS_REFRESH_KEY = 'AUTO_ADS_REFRESH_TS_V1';
const DEFAULT_COOLDOWN_MS = 30 * 60 * 1000; // 30 menit agar ringan & selalu aktual sepanjang hari

let lastCheckedMemoryMs = 0;
let inFlightPromise: Promise<AutoRefreshAdsResult> | null = null;

export interface AutoRefreshAdsResult {
  ok: boolean;
  ran: boolean;
  shopee_rows_upserted: number;
  tiktok_rt_rows_upserted: number;
  tiktok_extra_upserted: number;
}

/**
 * Sinkronisasi ringan Biaya Ads terkini (Shopee Ads API v2 Real-Time + TikTok Marketing API +
 * Pelengkap Harian TikTok) secara otomatis dengan throttle 30 menit (in-memory + DB) agar:
 * - Kartu "Biaya Ads (+PPN 11%)" di Dashboard & /ads selalu real-time sepanjang hari tanpa klik manual
 * - Nol tambahan latensi saat dipanggil di dalam Next.js `after()`
 */
export async function maybeAutoRefreshRecentAds(
  supabase: SupabaseClient,
  options?: { force?: boolean; daysBack?: number; cooldownMs?: number }
): Promise<AutoRefreshAdsResult> {
  const force = Boolean(options?.force);
  const cooldownMs = Math.max(60_000, Number(options?.cooldownMs || DEFAULT_COOLDOWN_MS));
  const now = Date.now();

  if (!force && lastCheckedMemoryMs > 0 && now - lastCheckedMemoryMs < cooldownMs) {
    return { ok: true, ran: false, shopee_rows_upserted: 0, tiktok_rt_rows_upserted: 0, tiktok_extra_upserted: 0 };
  }
  if (inFlightPromise) return inFlightPromise;

  inFlightPromise = (async (): Promise<AutoRefreshAdsResult> => {
    try {
      if (!force) {
        const { data: tsRow } = await supabase
          .from('app_settings')
          .select('value')
          .eq('key', AUTO_ADS_REFRESH_KEY)
          .maybeSingle();
        const dbLastMs = Number(tsRow?.value || 0);
        if (Number.isFinite(dbLastMs) && dbLastMs > 0 && now - dbLastMs < cooldownMs) {
          lastCheckedMemoryMs = dbLastMs;
          return { ok: true, ran: false, shopee_rows_upserted: 0, tiktok_rt_rows_upserted: 0, tiktok_extra_upserted: 0 };
        }
      }

      // Klaim timestamp lebih dulu agar concurrent Lambda tidak menembak Shopee Ads API berkali-kali
      lastCheckedMemoryMs = now;
      await supabase.from('app_settings').upsert(
        {
          key: AUTO_ADS_REFRESH_KEY,
          value: String(now),
          updated_at: new Date(now).toISOString(),
        },
        { onConflict: 'key' }
      );

      const { data: stores } = await supabase
        .from('marketplace_stores')
        .select('*')
        .eq('status', 'connected')
        .in('channel', ['shopee', 'tiktok']);

      const connStores = (stores ?? []) as MarketplaceStoreRecord[];
      const shopeeStores = connStores.filter((s) => s.channel === 'shopee' && s.access_token);
      const ttStore = connStores.find((s) => s.channel === 'tiktok');
      const daysBack = Math.min(14, Math.max(2, Number(options?.daysBack || 7)));

      const [shopeeResults, ttRtRes, ttExtraRes] = await Promise.all([
        Promise.allSettled(
          shopeeStores.map((st) => syncShopeeAdsPerformance(supabase, st, daysBack))
        ),
        ttStore
          ? syncTikTokMarketingAdsRealtime(supabase, {
              daysBack,
              storeName: ttStore.store_name,
            }).catch(() => null)
          : Promise.resolve(null),
        syncDailyExtraAdsSpend(supabase, {
          storeName: ttStore?.store_name || 'TikTok SAPAPA',
        }).catch(() => null),
      ]);

      let shopeeRows = 0;
      for (const r of shopeeResults) {
        if (r.status === 'fulfilled' && r.value.ok) {
          shopeeRows += r.value.rows_upserted;
        }
      }
      const ttRtRows = ttRtRes && ttRtRes.ok ? ttRtRes.rows_upserted : 0;
      const ttExtraRows =
        ttExtraRes && ttExtraRes.ok ? ttExtraRes.upserted + ttExtraRes.removed : 0;

      if (shopeeRows > 0 || ttRtRows > 0 || ttExtraRows > 0) {
        invalidateServerCache('dashboard:');
        invalidateServerCache('ads:');
        invalidateServerCache('biaya:');
        invalidateServerCache('keuangan:');
        await Promise.all([
          invalidatePersistentPrefix(supabase, 'dashboard:'),
          invalidatePersistentPrefix(supabase, 'ads:'),
          invalidatePersistentPrefix(supabase, 'biaya:'),
          invalidatePersistentPrefix(supabase, 'keuangan:'),
        ]);
      }

      return {
        ok: true,
        ran: true,
        shopee_rows_upserted: shopeeRows,
        tiktok_rt_rows_upserted: ttRtRows,
        tiktok_extra_upserted: ttExtraRows,
      };
    } catch {
      return { ok: false, ran: false, shopee_rows_upserted: 0, tiktok_rt_rows_upserted: 0, tiktok_extra_upserted: 0 };
    } finally {
      inFlightPromise = null;
    }
  })();

  return inFlightPromise;
}
