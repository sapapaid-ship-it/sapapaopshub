import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import {
  fetchShopeeShopInfo,
  fetchShopeeShopPerformance,
  fetchShopeeShopProfile,
  fetchTikTokReturnsPage,
  MarketplaceStoreRecord,
} from '@/lib/marketplace-connectors';
import { ensureFreshShopeeStore } from '@/lib/shopee-order-sync';
import { ensureFreshTikTokStore } from '@/lib/tiktok-order-sync';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

const METRIC_LABELS: Record<string, string> = {
  late_shipment_rate: 'Tingkat Keterlambatan Pengiriman (LSR)',
  non_fulfillment_rate: 'Tingkat Pesanan Tidak Terselesaikan (NFR)',
  preparation_time: 'Masa Pengemasan (Hari)',
  fast_handover_rate: 'Kecepatan Serah Terima Kurir',
  return_refund_rate: 'Tingkat Pengembalian & Refund',
  response_rate: 'Persentase Chat Dibalas',
  response_time: 'Kecepatan Balas Chat',
  shop_rating: 'Rating Keseluruhan Toko',
  severe_listing_violations: 'Pelanggaran Produk Berat',
  pre_order_listing_pct: 'Persentase Produk Pre-Order',
  cancellation_rate: 'Tingkat Pembatalan',
};

function metricCategory(metricType: number): 'Fulfillment' | 'Listing' | 'Customer Service' {
  if (metricType === 1) return 'Fulfillment';
  if (metricType === 2) return 'Listing';
  return 'Customer Service';
}

function formatMetricUnit(val: number | null, unit: number): string {
  if (val === null || !Number.isFinite(val)) return '-';
  if (unit === 2) return `${val}%`;
  if (unit === 3) return `${val} detik`;
  if (unit === 4) return `${val} hari`;
  if (unit === 5) return `${val} jam`;
  return String(val);
}

function isMetricPassing(val: number | null, targetVal: number | null, comp: string): boolean | null {
  if (val === null || targetVal === null || !comp) return null;
  if (comp === '<') return val < targetVal;
  if (comp === '<=') return val <= targetVal;
  if (comp === '>') return val > targetVal;
  if (comp === '>=') return val >= targetVal;
  return null;
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission('dashboard');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, shopee: null, tiktok: null });
  }

  const force = req.nextUrl.searchParams.get('refresh') === '1';
  if (force) invalidateServerCache('performa-toko:live');

  const payload = await getOrComputeCached('performa-toko:live', 60_000, async () => {
    const { data: rawStores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('status', 'connected')
      .in('channel', ['shopee', 'tiktok']);
    const stores = (rawStores ?? []) as MarketplaceStoreRecord[];
    const shopeeRaw = stores.find((s) => s.channel === 'shopee');
    const tiktokRaw = stores.find((s) => s.channel === 'tiktok');

    const nowSec = Math.floor(Date.now() / 1000);
    const d30Iso = new Date(Date.now() - 30 * 86400 * 1000).toISOString().slice(0, 10);

    const [shopeeData, tiktokData] = await Promise.all([
      (async () => {
        if (!shopeeRaw) return null;
        try {
          const fresh = await ensureFreshShopeeStore(supabase, shopeeRaw);
          if (!fresh.ok || !fresh.store) {
            return { store_name: shopeeRaw.store_name, ok: false, error: fresh.error || 'Token expired' };
          }
          const [perf, info, prof] = await Promise.all([
            fetchShopeeShopPerformance({ store: fresh.store }),
            fetchShopeeShopInfo({
              partnerId: String(fresh.store.partner_id || ''),
              partnerKey: String(fresh.store.app_secret || ''),
              accessToken: String(fresh.store.access_token || ''),
              shopId: String(fresh.store.shop_id || ''),
              mode: fresh.store.mode,
            }),
            fetchShopeeShopProfile({ store: fresh.store }),
          ]);
          const metrics = perf.metric_list.map((m) => {
            const name = String(m.metric_name || 'metric');
            const cur = m.current_period != null ? Number(m.current_period) : null;
            const prev = m.last_period != null ? Number(m.last_period) : null;
            const unit = Number(m.unit || 1);
            const tgtObj = (m.target as { value?: number; comparator?: string } | undefined) || {};
            const tgtVal = tgtObj.value != null ? Number(tgtObj.value) : null;
            const comp = String(tgtObj.comparator || '');
            const passing = isMetricPassing(cur, tgtVal, comp);
            return {
              metric_id: Number(m.metric_id || 0),
              metric_name: name,
              label: METRIC_LABELS[name] || name.replace(/_/g, ' '),
              category: metricCategory(Number(m.metric_type || 1)),
              current_display: formatMetricUnit(cur, unit),
              last_display: formatMetricUnit(prev, unit),
              target_display: tgtVal !== null ? `${comp} ${formatMetricUnit(tgtVal, unit)}` : '-',
              passing,
            };
          });
          return {
            ok: perf.ok,
            store_name: prof.shop_name || info.shop_name || fresh.store.store_name,
            shop_logo: prof.shop_logo || null,
            shop_status: info.status || 'NORMAL',
            overall: perf.overall_performance || null,
            metrics,
            error: perf.error || null,
          };
        } catch (e) {
          return { store_name: shopeeRaw.store_name, ok: false, error: e instanceof Error ? e.message : 'Shopee health error' };
        }
      })(),
      (async () => {
        if (!tiktokRaw) return null;
        try {
          const fresh = await ensureFreshTikTokStore(supabase, tiktokRaw);
          // Hitung EXACT count di PostgreSQL (tidak terpotong 15.000 baris & 100% akurat untuk antrean shipments)
          const [totalOrdRes, cancelledOrdRes, pendingShipRes, shippedRes, ttRet] = await Promise.all([
            supabase
              .from('orders')
              .select('id', { count: 'exact', head: true })
              .eq('channel', 'tiktok')
              .gte('order_date', d30Iso),
            supabase
              .from('orders')
              .select('id', { count: 'exact', head: true })
              .eq('channel', 'tiktok')
              .eq('status', 'cancelled')
              .gte('order_date', d30Iso),
            supabase
              .from('shipments')
              .select('id', { count: 'exact', head: true })
              .eq('channel', 'tiktok')
              .in('delivery_status', ['pending_scan', 'pending', 'ready_to_ship']),
            supabase
              .from('shipments')
              .select('id', { count: 'exact', head: true })
              .eq('channel', 'tiktok')
              .in('delivery_status', ['shipped', 'delivered'])
              .gte('created_at', `${d30Iso}T00:00:00Z`),
            fresh.ok && fresh.store
              ? fetchTikTokReturnsPage({ store: fresh.store, createTimeGe: nowSec - 30 * 86400, pageSize: 50 })
              : Promise.resolve({ ok: false, returns: [], totalCount: 0, error: fresh.error }),
          ]);

          const totalOrders = Number(totalOrdRes.count ?? 0);
          const cancelled = Number(cancelledOrdRes.count ?? 0);
          const pending = Number(pendingShipRes.count ?? 0);
          const completed = Number(shippedRes.count ?? Math.max(0, totalOrders - cancelled));
          const returned = ttRet.ok ? Math.max(ttRet.totalCount, ttRet.returns.length) : 0;

          const cancelRate = totalOrders > 0 ? Number(((cancelled / totalOrders) * 100).toFixed(2)) : 0;
          const returnRate = totalOrders > 0 ? Number(((returned / totalOrders) * 100).toFixed(2)) : 0;
          const fulfillmentRate = totalOrders > 0 ? Number((((totalOrders - cancelled) / totalOrders) * 100).toFixed(2)) : 100;

          return {
            ok: Boolean(fresh.ok),
            store_name: tiktokRaw.store_name,
            token_expires_at: tiktokRaw.token_expires_at,
            period_days: 30,
            total_orders: totalOrders,
            completed_shipped: completed,
            pending_active: pending,
            cancelled_count: cancelled,
            return_count: returned,
            metrics: [
              {
                label: 'Tingkat Pembatalan (Cancel Rate 30H — Termasuk Belum Bayar)',
                current_display: `${cancelRate}%`,
                target_display: '< 5%',
                passing: cancelRate < 5,
                category: 'Fulfillment',
              },
              {
                label: 'Tingkat Retur & Refund (30H Live API)',
                current_display: `${returnRate}%`,
                target_display: '< 3%',
                passing: returnRate < 3,
                category: 'Fulfillment',
              },
              {
                label: 'Fulfillment Success Rate (30H)',
                current_display: `${fulfillmentRate}%`,
                target_display: '>= 95%',
                passing: fulfillmentRate >= 95,
                category: 'Fulfillment',
              },
              {
                label: 'Antrean Belum Dikirim Saat Ini (Live Shipments)',
                current_display: `${pending.toLocaleString('id-ID')} pesanan`,
                target_display: 'Terkendali',
                passing: pending < 500,
                category: 'Fulfillment',
              },
            ],
          };
        } catch (e) {
          return {
            ok: false,
            store_name: tiktokRaw.store_name,
            period_days: 30,
            total_orders: 0,
            completed_shipped: 0,
            pending_active: 0,
            cancelled_count: 0,
            return_count: 0,
            metrics: [],
            error: e instanceof Error ? e.message : 'TikTok health error',
          };
        }
      })(),
    ]);

    return { ok: true, shopee: shopeeData, tiktok: tiktokData };
  });

  return NextResponse.json(payload);
}
