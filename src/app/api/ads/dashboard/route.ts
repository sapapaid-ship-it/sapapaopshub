import { NextRequest, NextResponse, after } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { getOrComputePersistentCache } from '@/lib/persistent-cache';
import { getTodayDateWIB } from '@/lib/format';
import { applyAdsPpn, ADS_PPN_RATE } from '@/lib/ads-tax';
import { maybeAutoRefreshRecentAds } from '@/lib/ads-auto-refresh';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

function isValidYmd(s: string | null): s is string {
  return Boolean(s && /^\d{4}-\d{2}-\d{2}$/.test(s.trim()));
}

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner';

  const supabase = getSupabaseAdmin();
  const todayWib = getTodayDateWIB();
  const defaultStart = `${todayWib.slice(0, 7)}-01`;

  const sp = req.nextUrl.searchParams;
  let startDate = isValidYmd(sp.get('start')) ? sp.get('start')!.trim() : defaultStart;
  let endDate = isValidYmd(sp.get('end')) ? sp.get('end')!.trim() : todayWib;
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      is_owner: isOwner,
      start_date: startDate,
      end_date: endDate,
      summary: {
        total_ads_raw: 0,
        total_ads_ppn: 0,
        ppn_amount: 0,
        omzet_kotor: 0,
        order_count: 0,
        roas: 0,
        acos_pct: 0,
        ads_per_order: 0,
      },
      platforms: [],
      daily: [],
      recent_entries: [],
      tiktok_api_connected: false,
    });
  }

  const data = await getOrComputePersistentCache(
    supabase,
    `ads:dashboard:${startDate}:${endDate}`,
    async () => {
      const [adsRes, ordersRes, ttCfgRes] = await Promise.all([
        fetchAllRows<{
          id: string;
          ad_date: string;
          platform: string;
          store_name?: string | null;
          campaign_name?: string | null;
          spend_amount: number;
          settlement_batch_key?: string | null;
          notes?: string | null;
        }>(
          (from, to) =>
            supabase
              .from('ad_spends')
              .select('id, ad_date, platform, store_name, campaign_name, spend_amount, settlement_batch_key, notes')
              .gte('ad_date', startDate)
              .lte('ad_date', endDate)
              .order('ad_date', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to),
          { pageSize: 1000, maxRows: 10000, concurrency: 3 }
        ),
        fetchAllRows<{
          order_date: string;
          channel: string;
          status: string;
          gross_amount: number;
        }>(
          (from, to) =>
            supabase
              .from('orders')
              .select('order_date, channel, status, gross_amount')
              .gte('order_date', startDate)
              .lte('order_date', endDate)
              .neq('status', 'cancelled')
              .neq('status', 'returned')
              .order('id', { ascending: true })
              .range(from, to),
          { pageSize: 1000, maxRows: 50000, concurrency: 5 }
        ),
        supabase
          .from('app_settings')
          .select('value')
          .eq('key', 'TIKTOK_MARKETING_API_CONFIG')
          .maybeSingle(),
      ]);

      let tiktokApiConnected = false;
      if (ttCfgRes.data?.value) {
        try {
          const p =
            typeof ttCfgRes.data.value === 'string'
              ? JSON.parse(ttCfgRes.data.value)
              : ttCfgRes.data.value;
          tiktokApiConnected = Boolean(p?.access_token && p?.advertiser_id);
        } catch {
          // ignore
        }
      }

      const dailyMap = new Map<
        string,
        {
          date: string;
          shopee_raw: number;
          shopee_ppn: number;
          tiktok_gmv_raw: number;
          tiktok_extra_raw: number;
          tiktok_rt_raw: number;
          tiktok_ppn: number;
          other_raw: number;
          other_ppn: number;
          total_raw: number;
          total_ppn: number;
          omzet_shopee: number;
          omzet_tiktok: number;
          omzet_total: number;
          orders_shopee: number;
          orders_tiktok: number;
          orders_total: number;
        }
      >();

      const touchDay = (dt: string) => {
        let d = dailyMap.get(dt);
        if (!d) {
          d = {
            date: dt,
            shopee_raw: 0,
            shopee_ppn: 0,
            tiktok_gmv_raw: 0,
            tiktok_extra_raw: 0,
            tiktok_rt_raw: 0,
            tiktok_ppn: 0,
            other_raw: 0,
            other_ppn: 0,
            total_raw: 0,
            total_ppn: 0,
            omzet_shopee: 0,
            omzet_tiktok: 0,
            omzet_total: 0,
            orders_shopee: 0,
            orders_tiktok: 0,
            orders_total: 0,
          };
          dailyMap.set(dt, d);
        }
        return d;
      };

      let totalAdsRaw = 0;
      let totalAdsPpn = 0;
      let shopeeRaw = 0;
      let shopeePpn = 0;
      let tiktokRaw = 0;
      let tiktokPpn = 0;
      let tiktokGmvRaw = 0;
      let tiktokExtraRaw = 0;
      let tiktokRtRaw = 0;
      let otherRaw = 0;
      let otherPpn = 0;

      for (const a of adsRes.data ?? []) {
        const dt = String(a.ad_date || '');
        if (!dt) continue;
        const d = touchDay(dt);
        const raw = Math.max(0, Math.round(Number(a.spend_amount || 0)));
        const withPpn = applyAdsPpn(raw);
        const plat = String(a.platform || '').toLowerCase();
        const key = String(a.settlement_batch_key || '');

        totalAdsRaw += raw;
        totalAdsPpn += withPpn;
        d.total_raw += raw;
        d.total_ppn += withPpn;

        if (plat.includes('shopee')) {
          shopeeRaw += raw;
          shopeePpn += withPpn;
          d.shopee_raw += raw;
          d.shopee_ppn += withPpn;
        } else if (plat.includes('tiktok')) {
          tiktokRaw += raw;
          tiktokPpn += withPpn;
          d.tiktok_ppn += withPpn;
          if (key.startsWith('tiktok_gmv_max_')) {
            tiktokGmvRaw += raw;
            d.tiktok_gmv_raw += raw;
          } else if (key.startsWith('tiktok_marketing_api_')) {
            tiktokRtRaw += raw;
            d.tiktok_rt_raw += raw;
          } else {
            tiktokExtraRaw += raw;
            d.tiktok_extra_raw += raw;
          }
        } else {
          otherRaw += raw;
          otherPpn += withPpn;
          d.other_raw += raw;
          d.other_ppn += withPpn;
        }
      }

      let omzetTotal = 0;
      let omzetShopee = 0;
      let omzetTiktok = 0;
      let ordersTotal = 0;
      let ordersShopee = 0;
      let ordersTiktok = 0;

      for (const o of ordersRes.data ?? []) {
        const dt = String(o.order_date || '');
        if (!dt) continue;
        const d = touchDay(dt);
        const g = Math.max(0, Number(o.gross_amount || 0));
        const ch = String(o.channel || '').toLowerCase();
        omzetTotal += g;
        ordersTotal += 1;
        d.omzet_total += g;
        d.orders_total += 1;
        if (ch === 'shopee') {
          omzetShopee += g;
          ordersShopee += 1;
          d.omzet_shopee += g;
          d.orders_shopee += 1;
        } else if (ch === 'tiktok') {
          omzetTiktok += g;
          ordersTiktok += 1;
          d.omzet_tiktok += g;
          d.orders_tiktok += 1;
        }
      }

      const daily = Array.from(dailyMap.values())
        .sort((a, b) => a.date.localeCompare(b.date))
        .map((d) => ({
          ...d,
          ppn_amount: Math.max(0, d.total_ppn - d.total_raw),
          roas: d.total_ppn > 0 ? Number((d.omzet_total / d.total_ppn).toFixed(2)) : 0,
          acos_pct: d.omzet_total > 0 ? Number(((d.total_ppn / d.omzet_total) * 100).toFixed(2)) : 0,
        }));

      const platforms = [
        {
          key: 'tiktok',
          label: 'TikTok Ads',
          connection_status: tiktokApiConnected
            ? 'Real-Time API'
            : 'GMV Max API + Target Harian',
          spend_raw: tiktokRaw,
          spend_ppn: tiktokPpn,
          ppn_amount: Math.max(0, tiktokPpn - tiktokRaw),
          gmv_max_raw: tiktokGmvRaw,
          daily_extra_raw: tiktokExtraRaw,
          realtime_api_raw: tiktokRtRaw,
          omzet: omzetTiktok,
          orders: ordersTiktok,
          roas: tiktokPpn > 0 ? Number((omzetTiktok / tiktokPpn).toFixed(2)) : 0,
          acos_pct: omzetTiktok > 0 ? Number(((tiktokPpn / omzetTiktok) * 100).toFixed(2)) : 0,
        },
        {
          key: 'shopee',
          label: 'Shopee Ads',
          connection_status: 'Real-Time API v2',
          spend_raw: shopeeRaw,
          spend_ppn: shopeePpn,
          ppn_amount: Math.max(0, shopeePpn - shopeeRaw),
          omzet: omzetShopee,
          orders: ordersShopee,
          roas: shopeePpn > 0 ? Number((omzetShopee / shopeePpn).toFixed(2)) : 0,
          acos_pct: omzetShopee > 0 ? Number(((shopeePpn / omzetShopee) * 100).toFixed(2)) : 0,
        },
        ...(otherRaw > 0
          ? [
              {
                key: 'other',
                label: 'Meta / Lainnya',
                connection_status: 'Manual',
                spend_raw: otherRaw,
                spend_ppn: otherPpn,
                ppn_amount: Math.max(0, otherPpn - otherRaw),
                omzet: 0,
                orders: 0,
                roas: 0,
                acos_pct: 0,
              },
            ]
          : []),
      ];

      return {
        summary: {
          total_ads_raw: totalAdsRaw,
          total_ads_ppn: totalAdsPpn,
          ppn_amount: Math.max(0, totalAdsPpn - totalAdsRaw),
          ppn_pct: Math.round(ADS_PPN_RATE * 100),
          omzet_kotor: omzetTotal,
          order_count: ordersTotal,
          roas: totalAdsPpn > 0 ? Number((omzetTotal / totalAdsPpn).toFixed(2)) : 0,
          acos_pct: omzetTotal > 0 ? Number(((totalAdsPpn / omzetTotal) * 100).toFixed(2)) : 0,
          ads_per_order: ordersTotal > 0 ? Math.round(totalAdsPpn / ordersTotal) : 0,
        },
        platforms,
        daily,
        recent_entries: (adsRes.data ?? []).slice(0, 60).map((a) => ({
          id: a.id,
          ad_date: a.ad_date,
          platform: a.platform,
          campaign_name: a.campaign_name || '-',
          spend_raw: Number(a.spend_amount || 0),
          spend_ppn: applyAdsPpn(Number(a.spend_amount || 0)),
          notes: a.notes || '',
        })),
        tiktok_api_connected: tiktokApiConnected,
      };
    }
  );

  if (endDate >= todayWib) {
    after(async () => {
      await maybeAutoRefreshRecentAds(supabase, { daysBack: 7 });
    });
  }

  return NextResponse.json(
    {
      ok: true,
      is_demo: false,
      is_owner: isOwner,
      today: todayWib,
      start_date: startDate,
      end_date: endDate,
      ...data,
    },
    { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } }
  );
}
