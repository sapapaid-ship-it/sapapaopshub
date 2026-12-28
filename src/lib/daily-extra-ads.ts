import type { SupabaseClient } from '@supabase/supabase-js';
import { getTodayDateWIB } from './format';
import { fetchAllRows } from './supabase-paginate';
import { applyAdsPpn } from './ads-tax';

export type DailyAdsMode = 'total_target' | 'extra_only';

export interface DailyExtraAdsConfig {
  tiktok_daily_extra_ads: number;
  tiktok_ads_mode: DailyAdsMode;
  shopee_daily_extra_ads: number;
}

const KEY_TIKTOK = 'DAILY_EXTRA_ADS_TIKTOK';
const KEY_TIKTOK_MODE = 'DAILY_ADS_MODE_TIKTOK';
const KEY_SHOPEE = 'DAILY_EXTRA_ADS_SHOPEE';
// Tengah rentang belanja Ads aktual TikTok SAPAPA (Rp 1.500.000 - Rp 2.000.000 / hari)
export const DEFAULT_TIKTOK_DAILY_EXTRA_ADS = 1750000;
export const DEFAULT_TIKTOK_ADS_MODE: DailyAdsMode = 'total_target';

export async function getDailyExtraAdsConfig(
  supabase: SupabaseClient
): Promise<DailyExtraAdsConfig> {
  const { data } = await supabase
    .from('app_settings')
    .select('key, value')
    .in('key', [KEY_TIKTOK, KEY_TIKTOK_MODE, KEY_SHOPEE]);

  let ttVal: number | null = null;
  let ttMode: DailyAdsMode = DEFAULT_TIKTOK_ADS_MODE;
  let shpVal: number | null = null;
  for (const r of (data ?? []) as Array<{ key?: string; value?: string }>) {
    if (r.key === KEY_TIKTOK) ttVal = Math.max(0, Math.round(Number(r.value || 0)));
    if (r.key === KEY_TIKTOK_MODE && (r.value === 'total_target' || r.value === 'extra_only')) {
      ttMode = r.value;
    }
    if (r.key === KEY_SHOPEE) shpVal = Math.max(0, Math.round(Number(r.value || 0)));
  }

  return {
    tiktok_daily_extra_ads: ttVal !== null ? ttVal : DEFAULT_TIKTOK_DAILY_EXTRA_ADS,
    tiktok_ads_mode: ttMode,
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
  if (config.tiktok_ads_mode !== undefined) {
    upserts.push({
      key: KEY_TIKTOK_MODE,
      value: config.tiktok_ads_mode === 'extra_only' ? 'extra_only' : 'total_target',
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
 * Sinkronkan Biaya Ads Harian TikTok (mis. kisaran Rp 1.500.000 - Rp 2.000.000/hari)
 * secara idempoten ke `ad_spends` untuk seluruh hari penjualan penuh:
 * - Mode `total_target` (default): melengkapi selisih `max(0, target - GMV_Max_hari_itu)` agar TOTAL Ads per hari persis sesuai target.
 * - Mode `extra_only`: menambahkan nominal penuh di luar GMV Max settlement.
 */
export async function syncDailyExtraAdsSpend(
  supabase: SupabaseClient,
  options?: { storeName?: string; targetDates?: string[] }
): Promise<{
  ok: boolean;
  upserted: number;
  removed: number;
  daily_tiktok_rp: number;
  tiktok_ads_mode: DailyAdsMode;
  dates_synced: string[];
}> {
  const cfg = await getDailyExtraAdsConfig(supabase);
  const dailyTt = cfg.tiktok_daily_extra_ads;
  const mode = cfg.tiktok_ads_mode;
  const todayWib = getTodayDateWIB();

  // Tentukan tanggal perdagangan aktif TikTok (jendela 31 hari agar mencakup 1 bulan penuh!)
  let activeDates = new Set<string>(options?.targetDates ?? []);
  const startWindow = new Date(Date.now() - 31 * 86400 * 1000 + 7 * 3600 * 1000)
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
      { pageSize: 1000, maxRows: 25000 }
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

  // Ambil total GMV Max Settlement per tanggal untuk mode `total_target` agar tidak melebihi target harian
  // Sekaligus cek tanggal yang sudah memiliki data Real-Time TikTok Marketing API (prioritas tertinggi!)
  const gmvMaxByDate = new Map<string, number>();
  const realtimeApiDates = new Set<string>();
  const [{ data: gmvRows }, { data: rtRows }] = await Promise.all([
    supabase
      .from('ad_spends')
      .select('ad_date, spend_amount')
      .eq('platform', 'tiktok_ads')
      .ilike('settlement_batch_key', 'tiktok_gmv_max_%')
      .gte('ad_date', startWindow),
    supabase
      .from('ad_spends')
      .select('ad_date')
      .eq('platform', 'tiktok_ads')
      .ilike('settlement_batch_key', 'tiktok_marketing_api_%')
      .gte('ad_date', startWindow),
  ]);
  for (const g of (gmvRows ?? []) as Array<{ ad_date?: string; spend_amount?: number }>) {
    if (!g.ad_date) continue;
    gmvMaxByDate.set(g.ad_date, (gmvMaxByDate.get(g.ad_date) || 0) + Number(g.spend_amount || 0));
  }
  for (const r of (rtRows ?? []) as Array<{ ad_date?: string }>) {
    if (r.ad_date) realtimeApiDates.add(String(r.ad_date));
  }

  // Bersihkan baris auto-sync lama di jendela 10 hari yang tanggalnya tidak lagi masuk activeDates atau sudah punya data real-time
  let removed = 0;
  if (!options?.targetDates || options.targetDates.length === 0) {
    const { data: existingWindowExtras } = await supabase
      .from('ad_spends')
      .select('id, ad_date, settlement_batch_key')
      .ilike('settlement_batch_key', 'daily_extra_ads_tiktok_%')
      .gte('ad_date', startWindow);
    for (const row of (existingWindowExtras ?? []) as Array<{ id: string; ad_date: string }>) {
      const d = String(row.ad_date);
      if (!activeDates.has(d) || realtimeApiDates.has(d)) {
        await supabase.from('ad_spends').delete().eq('id', row.id);
        removed += 1;
      }
    }
  }

  const sortedDates = Array.from(activeDates)
    .filter((dt) => !realtimeApiDates.has(dt))
    .sort();
  let upserted = 0;
  const storeName = options?.storeName || 'TikTok SAPAPA';

  for (const dt of sortedDates) {
    const batchKey = `daily_extra_ads_tiktok_${dt}`;
    const gmvForDt = gmvMaxByDate.get(dt) || 0;
    const effectiveExtra =
      mode === 'total_target' ? Math.max(0, dailyTt - gmvForDt) : Math.max(0, dailyTt);
    const noteText =
      mode === 'total_target'
        ? `Auto-sync Pelengkap Ads Harian (Target Total Rp ${dailyTt.toLocaleString('id-ID')}/hari − GMV Max Rp ${gmvForDt.toLocaleString('id-ID')})`
        : `Auto-sync Tambahan Biaya Ads Harian (Top-Up Luar Settlement Rp ${dailyTt.toLocaleString('id-ID')}/hari)`;

    const { data: existing } = await supabase
      .from('ad_spends')
      .select('id, spend_amount, notes')
      .eq('settlement_batch_key', batchKey)
      .maybeSingle();

    if (effectiveExtra <= 0) {
      if (existing) {
        await supabase.from('ad_spends').delete().eq('id', existing.id);
        removed += 1;
      }
      continue;
    }

    if (existing) {
      if (Number(existing.spend_amount || 0) !== effectiveExtra || existing.notes !== noteText) {
        await supabase
          .from('ad_spends')
          .update({
            spend_amount: effectiveExtra,
            campaign_name:
              mode === 'total_target'
                ? `Top-Up Ads TikTok Harian (${dt})`
                : `Tambahan Biaya Ads Harian TikTok (${dt})`,
            notes: noteText,
          })
          .eq('id', existing.id);
        upserted += 1;
      }
    } else {
      const { error } = await supabase.from('ad_spends').insert({
        ad_date: dt,
        platform: 'tiktok_ads',
        store_name: storeName,
        campaign_name:
          mode === 'total_target'
            ? `Top-Up Ads TikTok Harian (${dt})`
            : `Tambahan Biaya Ads Harian TikTok (${dt})`,
        spend_amount: effectiveExtra,
        settlement_batch_key: batchKey,
        notes: noteText,
      });
      if (!error) upserted += 1;
    }
  }

  return {
    ok: true,
    upserted,
    removed,
    daily_tiktok_rp: dailyTt,
    tiktok_ads_mode: mode,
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
  todayWib?: string;
  grossAmount: number;
  isDeadOrder: boolean;
  isActualSettlement?: boolean;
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

  // Untuk hari berjalan (`orderDate >= todayWib`), omzet masih parsial sampai 23:59 WIB — wajib gunakan rasio rolling
  // hari penuh agar ACOS per pesanan hari ini tidak melonjak palsu 2x lipat di pagi/siang hari!
  const isClosedPastDay = !params.todayWib || !params.orderDate || params.orderDate < params.todayWib;
  const minFullDayOmzet = channel === 'shopee' ? 3_000_000 : 10_000_000;
  const useDayRate = isClosedPastDay && params.dayOmzet >= minFullDayOmzet && params.dayTotalAds > 0;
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

  // Hanya TikTok yang memotong GMV Max Ads di settlement DAN mencatatnya terpisah di ad_spends (`tiktok_gmv_max_*`).
  // Untuk Shopee, `ads_escrow_top_up_fee_or_technical_support_fee` masuk potongan Escrow, sementara Shopee CPC Ads
  // dicatat terpisah di `ad_spends` (`shopee_ads_daily_*`), sehingga tidak boleh dianggap GMV Max TikTok.
  const effectiveGmvMax = channel === 'tiktok' ? actualGmvMaxAds : 0;

  if (channel === 'tiktok' && (effectiveGmvMax > 0 || params.isActualSettlement)) {
    // Jika pesanan TikTok sudah settled (`actual_settlement`), kita sudah tahu nominal GMV Max aktualnya (Rp X atau Rp 0).
    // Hanya alokasikan extra/top-up ads (`clampedExtraRate`) agar GMV Max TIDAK pernah terhitung ganda di order organik!
    const gmvMaxWithPpn = applyAdsPpn(effectiveGmvMax);
    const gmvMaxPpnOnly = Math.max(0, gmvMaxWithPpn - effectiveGmvMax);
    const extraAds = Math.round(grossAmount * clampedExtraRate);
    const totalOrderAds = gmvMaxWithPpn + extraAds;
    const adsSource: 'actual' | 'actual_plus_allocated' | 'allocated' | 'none' =
      effectiveGmvMax > 0
        ? extraAds > 0
          ? 'actual_plus_allocated'
          : 'actual'
        : extraAds > 0
          ? 'allocated'
          : 'none';
    return {
      ads_cost: totalOrderAds,
      extra_ads_deduct_from_net: extraAds + gmvMaxPpnOnly,
      ads_source: adsSource,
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
