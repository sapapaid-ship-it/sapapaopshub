import type { SupabaseClient } from '@supabase/supabase-js';
import { getTodayDateWIB } from './format';
import { fetchAllRows } from './supabase-paginate';

export interface DailyExtraAdsConfig {
  tiktok_daily_extra_ads: number;
  shopee_daily_extra_ads: number;
}

const KEY_TIKTOK = 'DAILY_EXTRA_ADS_TIKTOK';
const KEY_SHOPEE = 'DAILY_EXTRA_ADS_SHOPEE';
export const DEFAULT_TIKTOK_DAILY_EXTRA_ADS = 7500000;

export async function getDailyExtraAdsConfig(
  supabase: SupabaseClient
): Promise<DailyExtraAdsConfig> {
  const { data } = await supabase
    .from('app_settings')
    .select('key, value')
    .in('key', [KEY_TIKTOK, KEY_SHOPEE]);

  let ttVal: number | null = null;
  let shpVal: number | null = null;
  for (const r of (data ?? []) as Array<{ key?: string; value?: string }>) {
    if (r.key === KEY_TIKTOK) ttVal = Math.max(0, Math.round(Number(r.value || 0)));
    if (r.key === KEY_SHOPEE) shpVal = Math.max(0, Math.round(Number(r.value || 0)));
  }

  return {
    tiktok_daily_extra_ads: ttVal !== null ? ttVal : DEFAULT_TIKTOK_DAILY_EXTRA_ADS,
    shopee_daily_extra_ads: shpVal !== null ? shpVal : 0,
  };
}

export async function saveDailyExtraAdsConfig(
  supabase: SupabaseClient,
  config: Partial<DailyExtraAdsConfig>
): Promise<DailyExtraAdsConfig> {
  const now = new Date().toISOString();
  const upserts: Array<{ key: string; value: string; updated_at: string }> = [];
  if (config.tiktok_daily_extra_ads !== undefined) {
    upserts.push({
      key: KEY_TIKTOK,
      value: String(Math.max(0, Math.round(Number(config.tiktok_daily_extra_ads || 0)))),
      updated_at: now,
    });
  }
  if (config.shopee_daily_extra_ads !== undefined) {
    upserts.push({
      key: KEY_SHOPEE,
      value: String(Math.max(0, Math.round(Number(config.shopee_daily_extra_ads || 0)))),
      updated_at: now,
    });
  }
  if (upserts.length > 0) {
    await supabase.from('app_settings').upsert(upserts, { onConflict: 'key' });
  }
  return getDailyExtraAdsConfig(supabase);
}

/**
 * Sinkronkan Tambahan Biaya Ads Harian (di luar potongan GMV Max settlement — mis. top-up Rp 7.500.000/hari)
 * secara idempoten ke `ad_spends` untuk seluruh hari penjualan penuh pada bulan/periode aktif.
 */
export async function syncDailyExtraAdsSpend(
  supabase: SupabaseClient,
  options?: { storeName?: string; targetDates?: string[] }
): Promise<{ ok: boolean; upserted: number; removed: number; daily_tiktok_rp: number; dates_synced: string[] }> {
  const cfg = await getDailyExtraAdsConfig(supabase);
  const dailyTt = cfg.tiktok_daily_extra_ads;
  const todayWib = getTodayDateWIB();

  // Tentukan tanggal perdagangan aktif TikTok (hanya tanggal yang BENAR-BENAR punya >= 50 order non-batal di DB, atau hari ini bila sudah ada order)
  // Jangan ikutkan tanggal yang hanya punya statement payout lama tapi 0 order di DB agar tidak timbul Ads "hantu" tanpa omzet!
  let activeDates = new Set<string>(options?.targetDates ?? []);
  const startWindow = new Date(Date.now() - 10 * 86400 * 1000 + 7 * 3600 * 1000)
    .toISOString()
    .slice(0, 10);

  if (activeDates.size === 0) {
    const { data: recentOrders } = await fetchAllRows<{ order_date?: string; gross_amount?: number }>(
      (from, to) =>
        supabase
          .from('orders')
          .select('order_date, gross_amount')
          .eq('channel', 'tiktok')
          .neq('status', 'cancelled')
          .gte('order_date', startWindow)
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000 }
    );

    const statsByDate = new Map<string, { cnt: number; gross: number }>();
    for (const o of recentOrders) {
      if (!o.order_date) continue;
      const cur = statsByDate.get(o.order_date) || { cnt: 0, gross: 0 };
      cur.cnt += 1;
      cur.gross += Number(o.gross_amount || 0);
      statsByDate.set(o.order_date, cur);
    }
    for (const [dt, st] of statsByDate.entries()) {
      // Hanya hari penjualan penuh (>= 120 pesanan atau omzet >= Rp 12 jt) atau hari ini (WIB)
      if (st.cnt >= 120 || st.gross >= 12_000_000 || (dt === todayWib && st.cnt > 0)) {
        activeDates.add(dt);
      }
    }
  }

  // Bersihkan baris auto-sync lama di jendela 10 hari yang tanggalnya tidak lagi masuk activeDates (mis. tanggal tanpa order di DB)
  let removed = 0;
  if (!options?.targetDates || options.targetDates.length === 0) {
    const { data: existingWindowExtras } = await supabase
      .from('ad_spends')
      .select('id, ad_date, settlement_batch_key')
      .ilike('settlement_batch_key', 'daily_extra_ads_tiktok_%')
      .gte('ad_date', startWindow);
    for (const row of (existingWindowExtras ?? []) as Array<{ id: string; ad_date: string }>) {
      if (!activeDates.has(String(row.ad_date))) {
        await supabase.from('ad_spends').delete().eq('id', row.id);
        removed += 1;
      }
    }
  }

  const sortedDates = Array.from(activeDates).sort();
  let upserted = 0;
  const storeName = options?.storeName || 'TikTok SAPAPA';

  for (const dt of sortedDates) {
    const batchKey = `daily_extra_ads_tiktok_${dt}`;
    const { data: existing } = await supabase
      .from('ad_spends')
      .select('id, spend_amount')
      .eq('settlement_batch_key', batchKey)
      .maybeSingle();

    if (dailyTt <= 0) {
      if (existing) {
        await supabase.from('ad_spends').delete().eq('id', existing.id);
        removed += 1;
      }
      continue;
    }

    if (existing) {
      if (Number(existing.spend_amount || 0) !== dailyTt) {
        await supabase
          .from('ad_spends')
          .update({
            spend_amount: dailyTt,
            notes: `Auto-sync Tambahan Biaya Ads Harian (Top-Up/Ads Manager Rp ${dailyTt.toLocaleString('id-ID')}/hari)`,
          })
          .eq('id', existing.id);
        upserted += 1;
      }
    } else {
      const { error } = await supabase.from('ad_spends').insert({
        ad_date: dt,
        platform: 'tiktok_ads',
        store_name: storeName,
        campaign_name: `Tambahan Biaya Ads Harian TikTok (${dt})`,
        spend_amount: dailyTt,
        settlement_batch_key: batchKey,
        notes: `Auto-sync Tambahan Biaya Ads Harian (Top-Up/Ads Manager Rp ${dailyTt.toLocaleString('id-ID')}/hari)`,
      });
      if (!error) upserted += 1;
    }
  }

  return {
    ok: true,
    upserted,
    removed,
    daily_tiktok_rp: dailyTt,
    dates_synced: sortedDates,
  };
}

/**
 * Hitung alokasi Biaya Ads per pesanan (menghindari double-counting GMV Max Settlement
 * dan menghindari lonjakan ACOS palsu di pagi hari ketika omzet hari ini masih parsial).
 */
export function allocateOrderAdsCost(params: {
  channel: string;
  orderDate: string;
  grossAmount: number;
  isDeadOrder: boolean;
  actualGmvMaxAds: number;
  dayTotalAds: number;
  dayExtraAds: number;
  dayOmzet: number;
  rollingChannelAds: number;
  rollingChannelExtraAds: number;
  rollingChannelOmzet: number;
}): {
  ads_cost: number;
  extra_ads_deduct_from_net: number;
  ads_source: 'actual' | 'actual_plus_allocated' | 'allocated' | 'none';
  ads_pct: number;
} {
  const { channel, grossAmount, isDeadOrder, actualGmvMaxAds } = params;
  if (isDeadOrder || grossAmount <= 0 || channel === 'reseller') {
    return { ads_cost: 0, extra_ads_deduct_from_net: 0, ads_source: 'none', ads_pct: 0 };
  }

  // Gunakan rasio harian hanya jika hari itu sudah memiliki omzet representatif (>= Rp 10 jt),
  // bila masih pagi hari / parsial, gunakan rasio rolling 7-14 hari penuh agar ACOS per pesanan akurat!
  const useDayRate = params.dayOmzet >= 10_000_000 && params.dayTotalAds > 0;
  const totalRate = useDayRate
    ? params.dayTotalAds / params.dayOmzet
    : params.rollingChannelOmzet > 0
      ? params.rollingChannelAds / params.rollingChannelOmzet
      : 0;
  const extraRate = useDayRate
    ? params.dayExtraAds / params.dayOmzet
    : params.rollingChannelOmzet > 0
      ? params.rollingChannelExtraAds / params.rollingChannelOmzet
      : 0;

  const clampedTotalRate = Math.min(0.45, Math.max(0, totalRate));
  const clampedExtraRate = Math.min(0.45, Math.max(0, extraRate));

  if (actualGmvMaxAds > 0) {
    // GMV Max sudah terpotong di net_settlement; hanya alokasikan tambahan biaya Ads luar settlement!
    const extraAds = Math.round(grossAmount * clampedExtraRate);
    const totalOrderAds = actualGmvMaxAds + extraAds;
    return {
      ads_cost: totalOrderAds,
      extra_ads_deduct_from_net: extraAds,
      ads_source: extraAds > 0 ? 'actual_plus_allocated' : 'actual',
      ads_pct: Number(((totalOrderAds / grossAmount) * 100).toFixed(1)),
    };
  }

  if (clampedTotalRate > 0) {
    const allocAds = Math.round(grossAmount * clampedTotalRate);
    return {
      ads_cost: allocAds,
      extra_ads_deduct_from_net: allocAds,
      ads_source: 'allocated',
      ads_pct: Number(((allocAds / grossAmount) * 100).toFixed(1)),
    };
  }

  return { ads_cost: 0, extra_ads_deduct_from_net: 0, ads_source: 'none', ads_pct: 0 };
}
