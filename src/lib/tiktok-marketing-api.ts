import type { SupabaseClient } from '@supabase/supabase-js';
import { getTodayDateWIB } from './format';

const TIKTOK_ADS_BASE = 'https://business-api.tiktok.com';

const KEYS = {
  APP_ID: 'TIKTOK_ADS_APP_ID',
  APP_SECRET: 'TIKTOK_ADS_APP_SECRET',
  ACCESS_TOKEN: 'TIKTOK_ADS_ACCESS_TOKEN',
  ADVERTISER_ID: 'TIKTOK_ADS_ADVERTISER_ID',
  ADVERTISER_NAME: 'TIKTOK_ADS_ADVERTISER_NAME',
  STORE_ID: 'TIKTOK_ADS_GMV_STORE_ID',
  CONNECTED_AT: 'TIKTOK_ADS_CONNECTED_AT',
  LAST_SYNC_AT: 'TIKTOK_ADS_LAST_SYNC_AT',
  LAST_SYNC_NOTE: 'TIKTOK_ADS_LAST_SYNC_NOTE',
  LAST_TODAY_SPEND: 'TIKTOK_ADS_LAST_TODAY_SPEND',
} as const;

export interface TikTokMarketingConfig {
  app_id: string;
  app_secret: string;
  access_token: string;
  advertiser_id: string;
  advertiser_name: string;
  gmv_store_id: string;
  connected_at: string | null;
  last_sync_at: string | null;
  last_sync_note: string | null;
  last_today_spend: number;
}

export interface TikTokMarketingPublicStatus {
  app_id: string;
  has_secret: boolean;
  connected: boolean;
  advertiser_id: string;
  advertiser_name: string;
  gmv_store_id: string;
  connected_at: string | null;
  last_sync_at: string | null;
  last_sync_note: string | null;
  last_today_spend: number;
}

export interface TikTokAdsDailyMetric {
  date: string;
  gmv_max_spend: number;
  standard_spend: number;
  total_spend: number;
  gmv_revenue: number;
  orders: number;
  roi: number;
  impressions: number;
  clicks: number;
}

export interface TikTokAdsSyncResult {
  ok: boolean;
  days_synced: number;
  rows_upserted: number;
  today_spend_rp: number;
  total_period_spend_rp: number;
  daily_metrics: TikTokAdsDailyMetric[];
  message: string;
  error?: string;
}

export function toPublicTikTokMarketingStatus(
  cfg: TikTokMarketingConfig
): TikTokMarketingPublicStatus {
  return {
    app_id: cfg.app_id,
    has_secret: Boolean(cfg.app_secret),
    connected: Boolean(cfg.access_token && cfg.advertiser_id),
    advertiser_id: cfg.advertiser_id,
    advertiser_name: cfg.advertiser_name,
    gmv_store_id: cfg.gmv_store_id,
    connected_at: cfg.connected_at,
    last_sync_at: cfg.last_sync_at,
    last_sync_note: cfg.last_sync_note,
    last_today_spend: cfg.last_today_spend,
  };
}

export async function getTikTokMarketingConfig(
  supabase: SupabaseClient
): Promise<TikTokMarketingConfig> {
  const { data } = await supabase
    .from('app_settings')
    .select('key, value')
    .in('key', Object.values(KEYS));

  const map = new Map<string, string>();
  for (const row of (data ?? []) as Array<{ key?: string; value?: string }>) {
    if (row.key) map.set(row.key, String(row.value || ''));
  }

  return {
    app_id: map.get(KEYS.APP_ID) || '',
    app_secret: map.get(KEYS.APP_SECRET) || '',
    access_token: map.get(KEYS.ACCESS_TOKEN) || '',
    advertiser_id: map.get(KEYS.ADVERTISER_ID) || '',
    advertiser_name: map.get(KEYS.ADVERTISER_NAME) || '',
    gmv_store_id: map.get(KEYS.STORE_ID) || '',
    connected_at: map.get(KEYS.CONNECTED_AT) || null,
    last_sync_at: map.get(KEYS.LAST_SYNC_AT) || null,
    last_sync_note: map.get(KEYS.LAST_SYNC_NOTE) || null,
    last_today_spend: Number(map.get(KEYS.LAST_TODAY_SPEND) || 0) || 0,
  };
}

export async function saveTikTokMarketingConfig(
  supabase: SupabaseClient,
  patch: Partial<{
    app_id: string;
    app_secret: string;
    access_token: string;
    advertiser_id: string;
    advertiser_name: string;
    gmv_store_id: string;
    connected_at: string;
    last_sync_at: string;
    last_sync_note: string;
    last_today_spend: number;
  }>
): Promise<TikTokMarketingConfig> {
  const now = new Date().toISOString();
  const upserts: Array<{ key: string; value: string; updated_at: string }> = [];
  const push = (k: string, v: string | number | undefined) => {
    if (v === undefined) return;
    upserts.push({ key: k, value: String(v), updated_at: now });
  };
  push(KEYS.APP_ID, patch.app_id?.trim());
  if (patch.app_secret !== undefined && patch.app_secret.trim() !== '') {
    push(KEYS.APP_SECRET, patch.app_secret.trim());
  }
  push(KEYS.ACCESS_TOKEN, patch.access_token?.trim());
  push(KEYS.ADVERTISER_ID, patch.advertiser_id?.trim());
  push(KEYS.ADVERTISER_NAME, patch.advertiser_name?.trim());
  push(KEYS.STORE_ID, patch.gmv_store_id?.trim());
  push(KEYS.CONNECTED_AT, patch.connected_at);
  push(KEYS.LAST_SYNC_AT, patch.last_sync_at);
  push(KEYS.LAST_SYNC_NOTE, patch.last_sync_note);
  if (patch.last_today_spend !== undefined) {
    push(KEYS.LAST_TODAY_SPEND, Math.max(0, Math.round(Number(patch.last_today_spend || 0))));
  }

  if (upserts.length > 0) {
    await supabase.from('app_settings').upsert(upserts, { onConflict: 'key' });
  }
  return getTikTokMarketingConfig(supabase);
}

export async function disconnectTikTokMarketing(supabase: SupabaseClient): Promise<void> {
  await supabase
    .from('app_settings')
    .delete()
    .in('key', [
      KEYS.ACCESS_TOKEN,
      KEYS.ADVERTISER_ID,
      KEYS.ADVERTISER_NAME,
      KEYS.STORE_ID,
      KEYS.CONNECTED_AT,
    ]);
}

export function buildTikTokMarketingAuthUrl(params: {
  appId: string;
  redirectUri: string;
  state: string;
}): string {
  const qs = new URLSearchParams({
    app_id: params.appId.trim(),
    state: params.state,
    redirect_uri: params.redirectUri,
  });
  return `${TIKTOK_ADS_BASE}/portal/auth?${qs.toString()}`;
}

export async function exchangeTikTokMarketingAuthCode(params: {
  appId: string;
  appSecret: string;
  authCode: string;
}): Promise<{
  ok: boolean;
  access_token?: string;
  advertiser_ids?: string[];
  error?: string;
}> {
  try {
    const res = await fetch(`${TIKTOK_ADS_BASE}/open_api/v1.3/oauth2/access_token/`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        app_id: params.appId.trim(),
        secret: params.appSecret.trim(),
        auth_code: params.authCode.trim(),
      }),
    });
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: { access_token?: string; advertiser_ids?: string[] };
    };
    if (!res.ok || json.code !== 0 || !json.data?.access_token) {
      return {
        ok: false,
        error: json.message || `TikTok Marketing OAuth error (HTTP ${res.status}, code ${json.code})`,
      };
    }
    return {
      ok: true,
      access_token: String(json.data.access_token),
      advertiser_ids: Array.isArray(json.data.advertiser_ids)
        ? json.data.advertiser_ids.map(String)
        : [],
    };
  } catch (err) {
    return {
      ok: false,
      error: err instanceof Error ? err.message : 'Gagal menghubungi TikTok Marketing API',
    };
  }
}

export async function fetchTikTokMarketingAdvertisers(params: {
  appId: string;
  appSecret: string;
  accessToken: string;
}): Promise<Array<{ advertiser_id: string; advertiser_name: string }>> {
  try {
    const qs = new URLSearchParams({
      app_id: params.appId.trim(),
      secret: params.appSecret.trim(),
    });
    const res = await fetch(
      `${TIKTOK_ADS_BASE}/open_api/v1.3/oauth2/advertiser/get/?${qs.toString()}`,
      {
        headers: { 'Access-Token': params.accessToken.trim() },
      }
    );
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      data?: { list?: Array<{ advertiser_id?: string; advertiser_name?: string }> };
    };
    if (json.code !== 0 || !Array.isArray(json.data?.list)) return [];
    return json.data.list
      .filter((a) => Boolean(a.advertiser_id))
      .map((a) => ({
        advertiser_id: String(a.advertiser_id),
        advertiser_name: String(a.advertiser_name || a.advertiser_id),
      }));
  } catch {
    return [];
  }
}

export async function fetchTikTokGmvMaxStores(params: {
  accessToken: string;
  advertiserId: string;
}): Promise<Array<{ store_id: string; store_name: string }>> {
  try {
    const qs = new URLSearchParams({
      advertiser_id: params.advertiserId.trim(),
    });
    const res = await fetch(
      `${TIKTOK_ADS_BASE}/open_api/v1.3/gmv_max/store/list/?${qs.toString()}`,
      {
        headers: { 'Access-Token': params.accessToken.trim() },
      }
    );
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      data?: {
        store_list?: Array<{ store_id?: string; store_name?: string; is_gmv_max_available?: boolean }>;
      };
    };
    if (json.code !== 0 || !Array.isArray(json.data?.store_list)) return [];
    return json.data.store_list
      .filter((s) => Boolean(s.store_id))
      .map((s) => ({
        store_id: String(s.store_id),
        store_name: String(s.store_name || s.store_id),
      }));
  } catch {
    return [];
  }
}

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

/**
 * Tarik laporan belanja iklan near-realtime dari TikTok Marketing API:
 * 1. GMV Max Report (`/open_api/v1.3/gmv_max/report/get/`) bila `gmv_store_id` tersedia.
 * 2. TikTok Ads Manager Integrated Report (`/open_api/v1.3/report/integrated/get/`) untuk kampanye reguler / Shop Ads.
 */
export async function fetchTikTokRealtimeAdsMetrics(params: {
  accessToken: string;
  advertiserId: string;
  gmvStoreId?: string;
  startDate: string;
  endDate: string;
}): Promise<{
  ok: boolean;
  daily: TikTokAdsDailyMetric[];
  sources_used: string[];
  error?: string;
}> {
  const byDate = new Map<string, TikTokAdsDailyMetric>();
  const touch = (date: string) => {
    const clean = String(date || '').slice(0, 10);
    let slot = byDate.get(clean);
    if (!slot) {
      slot = {
        date: clean,
        gmv_max_spend: 0,
        standard_spend: 0,
        total_spend: 0,
        gmv_revenue: 0,
        orders: 0,
        roi: 0,
        impressions: 0,
        clicks: 0,
      };
      byDate.set(clean, slot);
    }
    return slot;
  };

  const sourcesUsed: string[] = [];
  const errors: string[] = [];

  // 1) GMV Max Report (Product GMV Max + Live GMV Max)
  if (params.gmvStoreId) {
    try {
      const qs = new URLSearchParams({
        advertiser_id: params.advertiserId,
        store_ids: JSON.stringify([params.gmvStoreId]),
        start_date: params.startDate,
        end_date: params.endDate,
        dimensions: JSON.stringify(['stat_time_day']),
        metrics: JSON.stringify(['cost', 'orders', 'gross_revenue', 'roi']),
        page: '1',
        page_size: '100',
      });
      const res = await fetch(
        `${TIKTOK_ADS_BASE}/open_api/v1.3/gmv_max/report/get/?${qs.toString()}`,
        {
          headers: { 'Access-Token': params.accessToken },
        }
      );
      const json = (await res.json().catch(() => ({}))) as {
        code?: number;
        message?: string;
        data?: {
          list?: Array<{
            dimensions?: { stat_time_day?: string };
            metrics?: { cost?: string | number; orders?: string | number; gross_revenue?: string | number; roi?: string | number };
          }>;
        };
      };
      if (json.code === 0 && Array.isArray(json.data?.list)) {
        sourcesUsed.push('GMV Max API');
        for (const row of json.data.list) {
          const dt = row.dimensions?.stat_time_day;
          if (!dt) continue;
          const slot = touch(dt);
          slot.gmv_max_spend += Math.round(Number(row.metrics?.cost || 0));
          slot.gmv_revenue += Math.round(Number(row.metrics?.gross_revenue || 0));
          slot.orders += Math.round(Number(row.metrics?.orders || 0));
          slot.roi = Number(row.metrics?.roi || 0);
        }
      } else if (json.message) {
        errors.push(`GMV Max: ${json.message}`);
      }
    } catch (err) {
      errors.push(`GMV Max: ${err instanceof Error ? err.message : 'Network error'}`);
    }
  }

  // 2) Standard TikTok Ads Manager Integrated Report
  try {
    const qs = new URLSearchParams({
      advertiser_id: params.advertiserId,
      report_type: 'BASIC',
      data_level: 'AUCTION_ADVERTISER',
      dimensions: JSON.stringify(['stat_time_day']),
      metrics: JSON.stringify(['spend', 'impressions', 'clicks', 'conversion']),
      start_date: params.startDate,
      end_date: params.endDate,
      page: '1',
      page_size: '100',
    });
    const res = await fetch(
      `${TIKTOK_ADS_BASE}/open_api/v1.3/report/integrated/get/?${qs.toString()}`,
      {
        headers: { 'Access-Token': params.accessToken },
      }
    );
    const json = (await res.json().catch(() => ({}))) as {
      code?: number;
      message?: string;
      data?: {
        list?: Array<{
          dimensions?: { stat_time_day?: string };
          metrics?: { spend?: string | number; impressions?: string | number; clicks?: string | number };
        }>;
      };
    };
    if (json.code === 0 && Array.isArray(json.data?.list)) {
      sourcesUsed.push('Ads Manager Report API');
      for (const row of json.data.list) {
        const dt = row.dimensions?.stat_time_day;
        if (!dt) continue;
        const slot = touch(dt);
        slot.standard_spend += Math.round(Number(row.metrics?.spend || 0));
        slot.impressions += Math.round(Number(row.metrics?.impressions || 0));
        slot.clicks += Math.round(Number(row.metrics?.clicks || 0));
      }
    } else if (json.message) {
      errors.push(`Ads Report: ${json.message}`);
    }
  } catch (err) {
    errors.push(`Ads Report: ${err instanceof Error ? err.message : 'Network error'}`);
  }

  if (sourcesUsed.length === 0) {
    return {
      ok: false,
      daily: [],
      sources_used: [],
      error: errors.join(' | ') || 'Gagal menarik laporan dari TikTok Marketing API.',
    };
  }

  const daily = Array.from(byDate.values())
    .map((d) => {
      // Hindari double-count jika Ads Manager melaporkan angka identik dengan GMV Max
      const total =
        d.gmv_max_spend > 0 && d.standard_spend > 0
          ? Math.max(d.gmv_max_spend, d.standard_spend)
          : d.gmv_max_spend + d.standard_spend;
      return {
        ...d,
        total_spend: total,
        roi: d.roi > 0 ? d.roi : total > 0 && d.gmv_revenue > 0 ? Number((d.gmv_revenue / total).toFixed(2)) : 0,
      };
    })
    .sort((a, b) => a.date.localeCompare(b.date));

  return {
    ok: true,
    daily,
    sources_used: sourcesUsed,
  };
}

/**
 * Sinkronkan belanja Ads TikTok near-realtime ke tabel `ad_spends` secara idempoten.
 * - Otomatis menggantikan baris estimasi harian (`daily_extra_ads_tiktok_*`) pada tanggal yang sudah punya data real-time.
 * - Mengurangi porsi `tiktok_gmv_max_*` settlement yang sudah tercatat pada tanggal sama agar total harian = 100% eksak tanpa double-count.
 */
export async function syncTikTokMarketingAdsRealtime(
  supabase: SupabaseClient,
  options?: { daysBack?: number; storeName?: string }
): Promise<TikTokAdsSyncResult> {
  const cfg = await getTikTokMarketingConfig(supabase);
  if (!cfg.access_token || !cfg.advertiser_id) {
    return {
      ok: false,
      days_synced: 0,
      rows_upserted: 0,
      today_spend_rp: 0,
      total_period_spend_rp: 0,
      daily_metrics: [],
      message: 'TikTok Marketing API belum terhubung (OAuth belum dilakukan).',
      error: 'TikTok Marketing API belum terhubung.',
    };
  }

  const todayWib = getTodayDateWIB();
  const daysBack = Math.min(30, Math.max(1, Number(options?.daysBack ?? 7)));
  const startDate = shiftDateYmd(todayWib, -(daysBack - 1));

  // Auto-discover GMV Max store_id jika belum tersimpan
  let gmvStoreId = cfg.gmv_store_id;
  if (!gmvStoreId) {
    const stores = await fetchTikTokGmvMaxStores({
      accessToken: cfg.access_token,
      advertiserId: cfg.advertiser_id,
    });
    if (stores[0]?.store_id) {
      gmvStoreId = stores[0].store_id;
      await saveTikTokMarketingConfig(supabase, { gmv_store_id: gmvStoreId });
    }
  }

  const metricsRes = await fetchTikTokRealtimeAdsMetrics({
    accessToken: cfg.access_token,
    advertiserId: cfg.advertiser_id,
    gmvStoreId,
    startDate,
    endDate: todayWib,
  });

  if (!metricsRes.ok) {
    await saveTikTokMarketingConfig(supabase, {
      last_sync_at: new Date().toISOString(),
      last_sync_note: `Gagal sync Ads real-time: ${metricsRes.error}`,
    });
    return {
      ok: false,
      days_synced: 0,
      rows_upserted: 0,
      today_spend_rp: 0,
      total_period_spend_rp: 0,
      daily_metrics: [],
      message: metricsRes.error || 'Gagal menarik data TikTok Marketing API.',
      error: metricsRes.error,
    };
  }

  // Cek total GMV Max Settlement per hari yang sudah masuk di `ad_spends` agar total harian eksak tanpa double-count
  const { data: existingGmvRows } = await supabase
    .from('ad_spends')
    .select('ad_date, spend_amount')
    .eq('platform', 'tiktok_ads')
    .ilike('settlement_batch_key', 'tiktok_gmv_max_%')
    .gte('ad_date', startDate)
    .lte('ad_date', todayWib);

  const gmvSettledByDate = new Map<string, number>();
  for (const r of (existingGmvRows ?? []) as Array<{ ad_date?: string; spend_amount?: number }>) {
    if (!r.ad_date) continue;
    gmvSettledByDate.set(
      r.ad_date,
      (gmvSettledByDate.get(r.ad_date) || 0) + Number(r.spend_amount || 0)
    );
  }

  let rowsUpserted = 0;
  let todaySpend = 0;
  let totalPeriodSpend = 0;
  const storeName = options?.storeName || cfg.advertiser_name || 'TikTok SAPAPA';

  for (const day of metricsRes.daily) {
    if (day.date === todayWib) todaySpend = day.total_spend;
    totalPeriodSpend += day.total_spend;

    // Hapus estimasi preset harian untuk tanggal ini karena sudah digantikan data real-time resmi!
    await supabase
      .from('ad_spends')
      .delete()
      .eq('settlement_batch_key', `daily_extra_ads_tiktok_${day.date}`);

    const gmvSettled = gmvSettledByDate.get(day.date) || 0;
    const netRealtimeToStore = Math.max(0, day.total_spend - gmvSettled);
    const batchKey = `tiktok_marketing_api_${day.date}`;

    const { data: existingRt } = await supabase
      .from('ad_spends')
      .select('id, spend_amount')
      .eq('settlement_batch_key', batchKey)
      .maybeSingle();

    const note =
      gmvSettled > 0
        ? `Real-Time TikTok Marketing API (${metricsRes.sources_used.join(' + ')}): Total Rp ${day.total_spend.toLocaleString('id-ID')} − GMV Max Settlement Rp ${gmvSettled.toLocaleString('id-ID')}`
        : `Real-Time TikTok Marketing API (${metricsRes.sources_used.join(' + ')}): Total Rp ${day.total_spend.toLocaleString('id-ID')}${day.roi > 0 ? ` · ROI ${day.roi}x` : ''}`;

    if (netRealtimeToStore <= 0) {
      if (existingRt) {
        await supabase.from('ad_spends').delete().eq('id', existingRt.id);
      }
      continue;
    }

    if (existingRt) {
      await supabase
        .from('ad_spends')
        .update({
          spend_amount: netRealtimeToStore,
          campaign_name: `TikTok Ads Real-Time (${day.date})`,
          notes: note,
        })
        .eq('id', existingRt.id);
      rowsUpserted += 1;
    } else {
      const { error } = await supabase.from('ad_spends').insert({
        ad_date: day.date,
        platform: 'tiktok_ads',
        store_name: storeName,
        campaign_name: `TikTok Ads Real-Time (${day.date})`,
        spend_amount: netRealtimeToStore,
        settlement_batch_key: batchKey,
        notes: note,
      });
      if (!error) rowsUpserted += 1;
    }
  }

  const nowIso = new Date().toISOString();
  const summaryMsg = `Sync Ads Real-Time (${metricsRes.sources_used.join(' + ')}): Hari ini Rp ${todaySpend.toLocaleString('id-ID')} · ${daysBack} hari terakhir Rp ${totalPeriodSpend.toLocaleString('id-ID')} (${metricsRes.daily.length} hari).`;
  await saveTikTokMarketingConfig(supabase, {
    last_sync_at: nowIso,
    last_sync_note: summaryMsg,
    last_today_spend: todaySpend,
  });

  return {
    ok: true,
    days_synced: metricsRes.daily.length,
    rows_upserted: rowsUpserted,
    today_spend_rp: todaySpend,
    total_period_spend_rp: totalPeriodSpend,
    daily_metrics: metricsRes.daily,
    message: summaryMsg,
  };
}
