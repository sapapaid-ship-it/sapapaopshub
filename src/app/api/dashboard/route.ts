import { NextRequest, NextResponse, after } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { getOrComputePersistentCache } from '@/lib/persistent-cache';
import { requirePermission } from '@/lib/auth';
import {
  DEMO_CASHFLOW,
  DEMO_DAILY_REPORT,
  DEMO_LOW_STOCK,
  DEMO_PROFIT_MONTH,
  DEMO_PROFIT_TODAY,
  DEMO_RESI_SUMMARY,
  DEMO_RETURNS,
} from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import { Channel, DailyProfitSummary, DailyReportRow, LowStockAlertRow } from '@/lib/types';
import { decodeOrderNotesWithFees } from '@/lib/marketplace-fees';
import { DEFAULT_OPS_PACKING_PER_PCS } from '@/lib/margin';
import { applyAdsPpn } from '@/lib/ads-tax';
import { getOrderPrintStatusMap } from '@/lib/order-print-status';
import { loadProductThumbIndex } from '@/lib/product-image-store';
import { maybeAutoRefreshRecentAds } from '@/lib/ads-auto-refresh';

export const maxDuration = 60;

function isValidDateStr(v: string | null): v is string {
  return Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));
}

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function getWibHour(iso?: string | null): number {
  if (!iso) return 12;
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 12;
  const wibDate = new Date(ms + 7 * 3600 * 1000);
  return Math.max(0, Math.min(23, wibDate.getUTCHours()));
}

function getCurrentWibHour(): number {
  const wibNow = new Date(Date.now() + 7 * 3600 * 1000);
  return Math.max(0, Math.min(23, wibNow.getUTCHours()));
}

function isRealTrackingNo(track?: string | null): boolean {
  const t = String(track || '').trim().toUpperCase();
  if (!t || t.length < 5) return false;
  if (t.startsWith('ORD-') || t.startsWith('TT-') || t.startsWith('SHP-') || t === '-') return false;
  return true;
}

const DEFAULT_STORES = ['SAPAPA GROUP', 'TikTok SAPAPA', 'SAPAPA'];

let cachedStoresList: { stores: string[]; expiresAt: number } | null = null;

async function getCachedStores(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>
): Promise<string[]> {
  if (cachedStoresList && cachedStoresList.expiresAt > Date.now()) {
    return cachedStoresList.stores;
  }
  const [mpSt, ordSt, shpSt] = await Promise.all([
    supabase
      .from('marketplace_stores')
      .select('store_name')
      .not('store_name', 'is', null),
    supabase
      .from('orders')
      .select('store_name')
      .not('store_name', 'is', null)
      .order('order_date', { ascending: false })
      .order('id', { ascending: false })
      .limit(300),
    supabase
      .from('shipments')
      .select('store_name')
      .not('store_name', 'is', null)
      .order('shipped_at', { ascending: false })
      .limit(300),
  ]);
  const storeSet = new Set<string>(DEFAULT_STORES);
  for (const r of (mpSt.data ?? []) as Array<{ store_name?: string }>) {
    if (r.store_name && r.store_name.trim()) storeSet.add(r.store_name.trim());
  }
  for (const r of (ordSt.data ?? []) as Array<{ store_name?: string }>) {
    if (r.store_name && r.store_name.trim()) storeSet.add(r.store_name.trim());
  }
  for (const r of (shpSt.data ?? []) as Array<{ store_name?: string }>) {
    if (r.store_name && r.store_name.trim()) storeSet.add(r.store_name.trim());
  }
  const stores = Array.from(storeSet).sort();
  cachedStoresList = { stores, expiresAt: Date.now() + 5 * 60_000 };
  return stores;
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission('dashboard');
  if (auth.errorResponse) return auth.errorResponse;
  const role = auth.user.role;
  const isOwner = role === 'owner';
  const canSeeFinance = isOwner || role === 'viewer';
  const canUpload = isOwner || (role !== 'viewer' && auth.permissions.includes('upload'));

  const today = getTodayDateWIB();
  const { searchParams } = new URL(req.url);
  const startParam = searchParams.get('start_date') || searchParams.get('date');
  const endParam = searchParams.get('end_date') || startParam;
  const storeFilter = (searchParams.get('store') || 'all').trim();

  let startDate = isValidDateStr(startParam) ? startParam : today;
  let endDate = isValidDateStr(endParam) ? endParam : startDate;
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }

  const monthPrefix = endDate.slice(0, 7);
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    const lowStockSanitized = canSeeFinance
      ? DEMO_LOW_STOCK
      : DEMO_LOW_STOCK.map(({ hpp: _hpp, ...rest }) => ({ ...rest, hpp: 0 }));

    const totalPackages = DEMO_DAILY_REPORT.reduce(
      (s, c) => s + Number(c.total_order || 0),
      0
    );

    return NextResponse.json({
      ok: true,
      is_demo: true,
      role,
      can_see_finance: canSeeFinance,
      can_upload: canUpload,
      date: startDate === endDate ? startDate : `${startDate} s/d ${endDate}`,
      start_date: startDate,
      end_date: endDate,
      store: storeFilter,
      stores: DEFAULT_STORES,
      today_packages_count: totalPackages,
      channels: canSeeFinance ? DEMO_DAILY_REPORT : [],
      low_stock: lowStockSanitized,
      pending_returns_count: DEMO_RETURNS.filter((r) => r.status === 'pending').length,
      recent_cashflow: canSeeFinance ? DEMO_CASHFLOW : [],
      resi_summary: DEMO_RESI_SUMMARY,
      profit_today: canSeeFinance ? DEMO_PROFIT_TODAY : undefined,
      profit_month: canSeeFinance ? DEMO_PROFIT_MONTH : undefined,
      monthly_target_omzet: canSeeFinance ? 150_000_000 : undefined,
    });
  }

  const startIsoWib = `${startDate}T00:00:00+07:00`;
  const endIsoWib = `${endDate}T23:59:59.999+07:00`;
  const hasStoreFilter = storeFilter !== '' && storeFilter !== 'all';
  const [mY, mM] = monthPrefix.split('-').map(Number);
  const lastDay = mY && mM ? new Date(Date.UTC(mY, mM, 0)).getUTCDate() : 31;
  const monthStartDate = `${monthPrefix}-01`;
  const monthEndDate = `${monthPrefix}-${String(lastDay).padStart(2, '0')}`;

  // Tarik tarif ops_packing_cost / pcs per channel (cached 2 menit)
  const opsPackingByChannel = canSeeFinance
    ? await getOrComputeCached('fee:ops-packing-map', 120_000, async () => {
        const { data: feeRows } = await supabase
          .from('marketplace_fee_settings')
          .select('channel, ops_packing_cost');
        const m: Record<string, number> = {};
        for (const r of (feeRows ?? []) as Array<{ channel?: string; ops_packing_cost?: number | null }>) {
          if (r.channel) m[String(r.channel).toLowerCase()] = Math.max(0, Number(r.ops_packing_cost ?? 0));
        }
        return m;
      })
    : ({} as Record<string, number>);

  const getOpsPackingPerPcs = (ch: string): number => {
    const key = String(ch || 'shopee').toLowerCase();
    return Object.prototype.hasOwnProperty.call(opsPackingByChannel, key)
      ? opsPackingByChannel[key]
      : DEFAULT_OPS_PACKING_PER_PCS;
  };

  // Pisahkan agregasi BULANAN (19.000+ order) ke L2 Persistent SWR Cache (app_settings ~40ms lintas semua Lambda!)
  const monthSummaryAgg = canSeeFinance
    ? await getOrComputePersistentCache(
        supabase,
        `dashboard:month-agg:${monthPrefix}:${storeFilter}`,
        async () => {
          const [mOrd, mNegOrd, mCompIn, mAds, mHost] = await Promise.all([
            fetchAllRows<Record<string, unknown>>(
              (from, to) => {
                let q = supabase
                  .from('orders')
                  .select('id, channel, store_name, gross_amount, admin_fee, net_amount, total_hpp, notes, order_items(qty)')
                  .not('status', 'in', '("cancelled","returned")')
                  .gte('order_date', monthStartDate)
                  .lte('order_date', monthEndDate)
                  .order('order_date', { ascending: false })
                  .order('id', { ascending: false })
                  .range(from, to);
                if (hasStoreFilter) q = q.eq('store_name', storeFilter);
                return q;
              },
              { pageSize: 1000, maxRows: 50000, concurrency: 5 }
            ),
            fetchAllRows<{ channel?: string; net_amount?: number; notes?: string | null }>(
              (from, to) => {
                let q = supabase
                  .from('orders')
                  .select('id, channel, net_amount, notes')
                  .in('status', ['cancelled', 'returned'])
                  .lt('net_amount', 0)
                  .gte('order_date', monthStartDate)
                  .lte('order_date', monthEndDate)
                  .order('id', { ascending: false })
                  .range(from, to);
                if (hasStoreFilter) q = q.eq('store_name', storeFilter);
                return q;
              },
              { pageSize: 1000, maxRows: 10000, concurrency: 2 }
            ),
            !hasStoreFilter
              ? fetchAllRows<{ amount?: number }>((from, to) =>
                  supabase
                    .from('cashflow')
                    .select('id, amount')
                    .eq('flow_type', 'in')
                    .eq('category', 'kompensasi_marketplace')
                    .gte('flow_date', monthStartDate)
                    .lte('flow_date', monthEndDate)
                    .order('id', { ascending: true })
                    .range(from, to)
                )
              : Promise.resolve({ data: [] as Array<{ amount?: number }>, error: null }),
            fetchAllRows<{ spend_amount?: number; store_name?: string }>(
              (from, to) => {
                let q = supabase
                  .from('ad_spends')
                  .select('id, spend_amount, store_name')
                  .gte('ad_date', monthStartDate)
                  .lte('ad_date', monthEndDate)
                  .order('ad_date', { ascending: false })
                  .order('id', { ascending: false })
                  .range(from, to);
                if (hasStoreFilter) q = q.eq('store_name', storeFilter);
                return q;
              },
              { pageSize: 1000, maxRows: 10000, concurrency: 2 }
            ),
            !hasStoreFilter
              ? fetchAllRows<{ base_fee?: number; commission_amount?: number }>((from, to) =>
                  supabase
                    .from('hosts_affiliates')
                    .select('id, base_fee, commission_amount')
                    .gte('session_date', monthStartDate)
                    .lte('session_date', monthEndDate)
                    .order('id', { ascending: true })
                    .range(from, to)
                )
              : Promise.resolve({ data: [], error: null }),
          ]);

          let omzet = 0;
          let adminFee = 0;
          let affiliateFee = 0;
          let activeNegLoss = 0;
          let activeNegShip = 0;
          let activeNegCnt = 0;
          let hpp = 0;
          let opsPacking = 0;
          let totalPcs = 0;
          for (const ord of (mOrd.data ?? []) as Array<Record<string, unknown>>) {
            const ch = String(ord.channel || 'shopee').toLowerCase();
            const gross = Number(ord.gross_amount || 0);
            const netNum = Number(ord.net_amount || 0);
            const fb = decodeOrderNotesWithFees(typeof ord.notes === 'string' ? ord.notes : null, ch).breakdown;
            const gmvMax = ch === 'tiktok' ? Number(fb?.gmv_max_ads_fee || 0) : 0;
            const aff = Number(fb?.affiliate_commission || 0);
            const items = Array.isArray(ord.order_items)
              ? (ord.order_items as Array<{ qty?: number }>)
              : [];
            const orderPcs = Math.max(
              1,
              items.reduce((s, it) => s + Math.max(0, Number(it.qty || 0)), 0)
            );
            omzet += gross;
            if (gross === 0 && netNum < 0) {
              const loss = Math.abs(netNum);
              activeNegLoss += loss;
              activeNegShip += Math.min(loss, Number(fb?.shipping_program_fee || loss));
              activeNegCnt += 1;
            } else {
              adminFee += Math.max(0, Number(ord.admin_fee || 0) - gmvMax - aff);
            }
            affiliateFee += aff;
            hpp += Number(ord.total_hpp || 0);
            totalPcs += orderPcs;
            opsPacking += orderPcs * getOpsPackingPerPcs(ch);
          }
          const adsBeforePpn = ((mAds.data ?? []) as Array<{ spend_amount?: number }>).reduce(
            (s, a) => s + Number(a.spend_amount || 0),
            0
          );
          const ads = ((mAds.data ?? []) as Array<{ spend_amount?: number }>).reduce(
            (s, a) => s + applyAdsPpn(Number(a.spend_amount || 0)),
            0
          );
          let bebanMinus = activeNegLoss;
          let ongkirRetur = activeNegShip;
          let minusCount = activeNegCnt;
          for (const no of (mNegOrd.data ?? []) as Array<{ channel?: string; net_amount?: number; notes?: string | null }>) {
            const loss = Math.abs(Math.min(0, Number(no.net_amount || 0)));
            if (loss <= 0) continue;
            minusCount += 1;
            bebanMinus += loss;
            const fb = decodeOrderNotesWithFees(no.notes, String(no.channel || '')).breakdown;
            ongkirRetur += Math.min(loss, Number(fb?.shipping_program_fee || fb?.return_shipping_fee || 0));
          }
          const compRowsMonth = (mCompIn.data ?? []) as Array<{ amount?: number }>;
          const kompensasiMp = Math.round(
            compRowsMonth.reduce((s, r) => s + Math.max(0, Number(r.amount || 0)), 0)
          );
          const kompensasiMpCount = compRowsMonth.length;
          const host = hasStoreFilter
            ? 0
            : ((mHost.data ?? []) as Array<{ base_fee?: number; commission_amount?: number }>).reduce(
                (s, h) => s + Number(h.base_fee || 0) + Number(h.commission_amount || 0),
                0
              );
          return { omzet, adminFee, affiliateFee, bebanMinus, ongkirRetur, minusCount, kompensasiMp, kompensasiMpCount, hpp, opsPacking, totalPcs, ads, adsBeforePpn, host };
        }
      )
    : { omzet: 0, adminFee: 0, affiliateFee: 0, bebanMinus: 0, ongkirRetur: 0, minusCount: 0, kompensasiMp: 0, kompensasiMpCount: 0, hpp: 0, opsPacking: 0, totalPcs: 0, ads: 0, adsBeforePpn: 0, host: 0 };

  const {
    ordersPeriodRes,
    prevDayOrdersRes,
    recentOrdersRes,
    imgMapRes,
    pipelineShipRes,
    pipelineDeadOrderNos,
    printMapRes,
    activeStoresCount,
    negOrdersPeriodRes,
    compPeriodRes,
    lowStockRes,
    returnsRes,
    cashflowRes,
    resiBaseRes,
    shipRangeRes,
    adsPeriodRes,
    hostsPeriodRes,
    baseStores,
    targetSettingsRes,
  } = await getOrComputeCached(
    `dashboard:v2:${canSeeFinance ? '1' : '0'}:${startDate}:${endDate}:${storeFilter}`,
    20_000,
    async () => {
      const prevDayDate = shiftDateYmd(endDate, -1);
      const pipelineSinceIso = `${shiftDateYmd(today, -14)}T00:00:00+07:00`;

      const ordersPeriodPromise = fetchAllRows<Record<string, unknown>>(
        (from, to) => {
          let q = supabase
            .from('orders')
            .select(
              canSeeFinance
                ? 'id, channel, store_name, status, order_date, created_at, gross_amount, admin_fee, net_amount, total_hpp, estimated_profit, notes, order_items(qty)'
                : 'id, channel, store_name, status, order_date, created_at, gross_amount, order_items(qty)'
            )
            .not('status', 'in', '("cancelled","returned")')
            .gte('order_date', startDate)
            .lte('order_date', endDate)
            .order('order_date', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to);
          if (hasStoreFilter) q = q.eq('store_name', storeFilter);
          return q;
        },
        { pageSize: 1000, maxRows: 50000, concurrency: 3 }
      );

      // Query pembanding 1 hari sebelum endDate untuk kurva Omzet/Paket Per Jam (Hari ini vs Kemarin)
      const prevDayOrdersPromise = fetchAllRows<{
        id: string;
        created_at?: string | null;
        gross_amount?: number | null;
      }>(
        (from, to) => {
          let q = supabase
            .from('orders')
            .select('id, created_at, gross_amount')
            .not('status', 'in', '("cancelled","returned")')
            .eq('order_date', prevDayDate)
            .order('id', { ascending: false })
            .range(from, to);
          if (hasStoreFilter) q = q.eq('store_name', storeFilter);
          return q;
        },
        { pageSize: 1000, maxRows: 15000, concurrency: 2 }
      );

      // 8 pesanan terbaru untuk Live Ticker ("Baru Masuk")
      const recentOrdersPromise = (() => {
        let q = supabase
          .from('orders')
          .select('id, order_no, channel, store_name, customer_name, gross_amount, status, order_date, created_at, order_items(variant_id, product_name, sku, qty)')
          .not('status', 'in', '("cancelled","returned")')
          .order('created_at', { ascending: false })
          .limit(8);
        if (hasStoreFilter) q = q.eq('store_name', storeFilter);
        return q;
      })();

      // Status antrean 4-Tahap Alur Pesanan:
      // 1) Seluruh `pending_scan` aktif (selaras 1:1 dengan tab "Perlu Dikirim" di /pesanan)
      // 2) `shipped` 14 hari terakhir (Tahap 4 "Sedang Dikirim")
      // 3) Cross-check status aktual di tabel `orders` + `returns` agar pesanan batal/retur TIDAK PERNAH masuk antrean!
      const pipelinePendingPromise = fetchAllRows<{
        id?: string;
        order_no?: string | null;
        tracking_no?: string | null;
        delivery_status?: string | null;
        scanned_by?: string | null;
        store_name?: string | null;
      }>(
        (from, to) => {
          let q = supabase
            .from('shipments')
            .select('id, order_no, tracking_no, delivery_status, scanned_by, store_name')
            .eq('delivery_status', 'pending_scan')
            .order('id', { ascending: false })
            .range(from, to);
          if (hasStoreFilter) q = q.eq('store_name', storeFilter);
          return q;
        },
        { pageSize: 1000, maxRows: 10000, concurrency: 2 }
      );

      const pipelineShippedPromise = fetchAllRows<{
        id?: string;
        order_no?: string | null;
        tracking_no?: string | null;
        delivery_status?: string | null;
        scanned_by?: string | null;
        store_name?: string | null;
      }>(
        (from, to) => {
          let q = supabase
            .from('shipments')
            .select('id, order_no, tracking_no, delivery_status, scanned_by, store_name')
            .eq('delivery_status', 'shipped')
            .gte('shipped_at', pipelineSinceIso)
            .order('id', { ascending: false })
            .range(from, to);
          if (hasStoreFilter) q = q.eq('store_name', storeFilter);
          return q;
        },
        { pageSize: 1000, maxRows: 15000, concurrency: 2 }
      );

      const pipelineShipPromise = Promise.all([pipelinePendingPromise, pipelineShippedPromise]).then(
        async ([pendRes, shpRes]) => {
          const combined = [...(pendRes.data ?? []), ...(shpRes.data ?? [])];
          const allOrdNos = Array.from(
            new Set(
              combined
                .map((r) => String(r.order_no || '').trim())
                .filter(Boolean)
            )
          );
          const deadSet = new Set<string>();
          if (allOrdNos.length > 0) {
            // Cek dalam batch paralel ringan memakai index `orders.order_no` & `returns.order_no`
            const chunks: string[][] = [];
            for (let i = 0; i < allOrdNos.length; i += 250) {
              chunks.push(allOrdNos.slice(i, i + 250));
            }
            const [ordChecks, retChecks] = await Promise.all([
              Promise.all(
                chunks.map((c) =>
                  supabase
                    .from('orders')
                    .select('order_no, status')
                    .in('order_no', c)
                    .in('status', ['cancelled', 'returned'])
                )
              ),
              Promise.all(
                chunks.map((c) =>
                  supabase
                    .from('returns')
                    .select('order_no, return_kind')
                    .in('order_no', c)
                )
              ),
            ]);
            for (const r of ordChecks) {
              for (const row of (r.data ?? []) as Array<{ order_no?: string | null }>) {
                if (row.order_no) deadSet.add(String(row.order_no).trim());
              }
            }
            for (const r of retChecks) {
              for (const row of (r.data ?? []) as Array<{
                order_no?: string | null;
                return_kind?: string | null;
              }>) {
                if (row.order_no && row.return_kind !== 'batal_gagal_kirim') {
                  deadSet.add(String(row.order_no).trim());
                }
              }
            }
          }
          return { data: combined, deadOrderNos: Array.from(deadSet) };
        }
      );

      const activeStoresPromise = supabase
        .from('marketplace_stores')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'connected');

      const shipRangePromise = fetchAllRows<{ courier?: string; store_name?: string }>(
        (from, to) => {
          let q = supabase
            .from('shipments')
            .select('id, courier, store_name')
            .in('delivery_status', ['shipped', 'delivered', 'returned'])
            .gte('shipped_at', startIsoWib)
            .lte('shipped_at', endIsoWib)
            .order('shipped_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to);
          if (hasStoreFilter) q = q.eq('store_name', storeFilter);
          return q;
        },
        { pageSize: 1000, maxRows: 50000, concurrency: 3 }
      );

      const adsPeriodQuery = canSeeFinance
        ? fetchAllRows<{ spend_amount?: number; store_name?: string }>(
            (from, to) => {
              let q = supabase
                .from('ad_spends')
                .select('id, spend_amount, store_name')
                .gte('ad_date', startDate)
                .lte('ad_date', endDate)
                .order('ad_date', { ascending: false })
                .order('id', { ascending: false })
                .range(from, to);
              if (hasStoreFilter) q = q.eq('store_name', storeFilter);
              return q;
            },
            { pageSize: 1000, maxRows: 10000, concurrency: 2 }
          )
        : Promise.resolve({ data: [] as Array<{ spend_amount?: number; store_name?: string }>, error: null });

      const negOrdersPeriodPromise = canSeeFinance
        ? fetchAllRows<{ channel?: string; net_amount?: number; notes?: string | null }>(
            (from, to) => {
              let q = supabase
                .from('orders')
                .select('id, channel, net_amount, notes')
                .in('status', ['cancelled', 'returned'])
                .lt('net_amount', 0)
                .gte('order_date', startDate)
                .lte('order_date', endDate)
                .order('id', { ascending: false })
                .range(from, to);
              if (hasStoreFilter) q = q.eq('store_name', storeFilter);
              return q;
            },
            { pageSize: 1000, maxRows: 10000, concurrency: 2 }
          )
        : Promise.resolve({ data: [] as Array<{ channel?: string; net_amount?: number; notes?: string | null }>, error: null });

      const compPeriodPromise =
        canSeeFinance && !hasStoreFilter
          ? fetchAllRows<{ amount?: number }>((from, to) =>
              supabase
                .from('cashflow')
                .select('id, amount')
                .eq('flow_type', 'in')
                .eq('category', 'kompensasi_marketplace')
                .gte('flow_date', startDate)
                .lte('flow_date', endDate)
                .order('id', { ascending: true })
                .range(from, to)
            )
          : Promise.resolve({ data: [] as Array<{ amount?: number }>, error: null });

      const [
        oPer,
        prevDayO,
        recO,
        imgM,
        pipeShp,
        pMap,
        actSt,
        negOPer,
        compPer,
        lowS,
        retR,
        cfR,
        resiB,
        shpR,
        adsP,
        hPer,
        bSt,
        tSet,
      ] = await Promise.all([
        ordersPeriodPromise,
        prevDayOrdersPromise,
        recentOrdersPromise,
        loadProductThumbIndex(supabase),
        pipelineShipPromise,
        getOrderPrintStatusMap(supabase).catch(() => new Map()),
        activeStoresPromise,
        negOrdersPeriodPromise,
        compPeriodPromise,
        supabase.from('v_low_stock_alerts').select('*').limit(20),
        supabase
          .from('returns')
          .select('id', { count: 'exact', head: true })
          .eq('status', 'pending'),
        canSeeFinance
          ? supabase
              .from('cashflow')
              .select('*')
              .gte('flow_date', startDate)
              .lte('flow_date', endDate)
              .order('flow_date', { ascending: false })
              .order('created_at', { ascending: false })
              .limit(5)
          : Promise.resolve({ data: [], error: null }),
        supabase.from('v_resi_summary').select('*').maybeSingle(),
        shipRangePromise,
        adsPeriodQuery,
        canSeeFinance
          ? supabase
              .from('hosts_affiliates')
              .select('base_fee, commission_amount')
              .gte('session_date', startDate)
              .lte('session_date', endDate)
          : Promise.resolve({ data: [], error: null }),
        getCachedStores(supabase),
        canSeeFinance
          ? supabase
              .from('app_settings')
              .select('key, value')
              .in('key', [
                `MONTHLY_OMZET_TARGET_${monthPrefix}`,
                'MONTHLY_OMZET_TARGET_DEFAULT',
                'GOOGLE_BACKUP_CONFIG_V1',
              ])
          : Promise.resolve({ data: [], error: null }),
      ]);
      return {
        ordersPeriodRes: oPer,
        prevDayOrdersRes: prevDayO,
        recentOrdersRes: recO,
        imgMapRes: imgM,
        pipelineShipRes: pipeShp,
        pipelineDeadOrderNos: pipeShp.deadOrderNos,
        printMapRes: pMap,
        activeStoresCount: actSt.count ?? 0,
        negOrdersPeriodRes: negOPer,
        compPeriodRes: compPer,
        lowStockRes: lowS,
        returnsRes: retR,
        cashflowRes: cfR,
        resiBaseRes: resiB,
        shipRangeRes: shpR,
        adsPeriodRes: adsP,
        hostsPeriodRes: hPer,
        baseStores: bSt,
        targetSettingsRes: tSet,
      };
    }
  );

  if (ordersPeriodRes.error) {
    return NextResponse.json(
      { ok: false, error: ordersPeriodRes.error.message },
      { status: 500 }
    );
  }

  // Gabungkan daftar toko cache + toko yang muncul pada periode aktif
  const storeSet = new Set<string>(baseStores);
  for (const r of (ordersPeriodRes.data ?? []) as Array<{ store_name?: string }>) {
    if (r.store_name && r.store_name.trim()) storeSet.add(r.store_name.trim());
  }
  for (const r of (shipRangeRes.data ?? []) as Array<{ store_name?: string }>) {
    if (r.store_name && r.store_name.trim()) storeSet.add(r.store_name.trim());
  }
  const storesList = Array.from(storeSet).sort();

  // Agregasi per channel untuk rentang tanggal & toko terpilih
  const channelMap = new Map<Channel, DailyReportRow>();
  let periodOmzetKotor = 0;
  let periodAdminFee = 0;
  let periodAffiliateFee = 0;
  let periodActiveNegLoss = 0;
  let periodActiveNegShip = 0;
  let periodActiveNegCnt = 0;
  let periodTotalHpp = 0;
  let periodOpsPacking = 0;
  let periodTotalPcs = 0;

  for (const ord of (ordersPeriodRes.data ?? []) as Array<Record<string, unknown>>) {
    const ch = String(ord.channel || 'shopee') as Channel;
    const prev = channelMap.get(ch) ?? {
      report_date: startDate === endDate ? startDate : `${startDate}..${endDate}`,
      channel: ch,
      total_order: 0,
      total_pcs: 0,
      omzet_kotor: 0,
      potongan_admin: 0,
      dana_bersih: 0,
      total_hpp: 0,
      estimasi_profit: 0,
    };

    const items = Array.isArray(ord.order_items)
      ? (ord.order_items as Array<{ qty?: number }>)
      : [];
    const orderPcs = Math.max(
      1,
      items.reduce((s, it) => s + Math.max(0, Number(it.qty || 0)), 0)
    );
    const opsPackingOrder = canSeeFinance ? orderPcs * getOpsPackingPerPcs(ch) : 0;

    const gross = Number(ord.gross_amount || 0);
    // Pisahkan potongan GMV Max Ads khusus TikTok (sudah di `ad_spends`) & Komisi Afiliasi (tampil terpisah agar transparan)
    const fb = decodeOrderNotesWithFees(typeof ord.notes === 'string' ? ord.notes : null, ch).breakdown;
    const gmvMaxInOrder = ch === 'tiktok' ? Number(fb?.gmv_max_ads_fee || 0) : 0;
    const affInOrder = Number(fb?.affiliate_commission || 0);
    const adminExAdsAndAff = Math.max(0, Number(ord.admin_fee || 0) - gmvMaxInOrder - affInOrder);
    const net = Number(ord.net_amount || 0);
    const netExGmvMax = net + gmvMaxInOrder;
    const hpp = Number(ord.total_hpp || 0);
    const estProfit = netExGmvMax - hpp - opsPackingOrder;

    prev.total_order += 1;
    prev.total_pcs += orderPcs;
    prev.omzet_kotor += gross;
    prev.potongan_admin += adminExAdsAndAff + affInOrder;
    prev.dana_bersih += netExGmvMax;
    prev.total_hpp += hpp;
    prev.estimasi_profit += estProfit;
    channelMap.set(ch, prev);

    periodOmzetKotor += gross;
    if (gross === 0 && net < 0) {
      const loss = Math.abs(net);
      periodActiveNegLoss += loss;
      periodActiveNegShip += Math.min(loss, Number(fb?.shipping_program_fee || loss));
      periodActiveNegCnt += 1;
    } else {
      periodAdminFee += adminExAdsAndAff;
    }
    periodAffiliateFee += affInOrder;
    periodTotalHpp += hpp;
    periodOpsPacking += opsPackingOrder;
    periodTotalPcs += orderPcs;
  }

  const aggregatedChannels = Array.from(channelMap.values());

  const totalAdsPeriodBeforePpn = ((adsPeriodRes.data ?? []) as Array<{ spend_amount?: number }>).reduce(
    (s, a) => s + Number(a.spend_amount || 0),
    0
  );
  const totalAdsPeriod = ((adsPeriodRes.data ?? []) as Array<{ spend_amount?: number }>).reduce(
    (s, a) => s + applyAdsPpn(Number(a.spend_amount || 0)),
    0
  );
  const totalHostPeriod = hasStoreFilter
    ? 0
    : ((hostsPeriodRes.data ?? []) as Array<{ base_fee?: number; commission_amount?: number }>).reduce(
        (s, h) => s + Number(h.base_fee || 0) + Number(h.commission_amount || 0),
        0
      );

  let periodBebanMinus = periodActiveNegLoss;
  let periodOngkirRetur = periodActiveNegShip;
  let periodMinusCount = periodActiveNegCnt;
  for (const no of (negOrdersPeriodRes.data ?? []) as Array<{ channel?: string; net_amount?: number; notes?: string | null }>) {
    const loss = Math.abs(Math.min(0, Number(no.net_amount || 0)));
    if (loss <= 0) continue;
    periodMinusCount += 1;
    periodBebanMinus += loss;
    const fb = decodeOrderNotesWithFees(no.notes, String(no.channel || '')).breakdown;
    periodOngkirRetur += Math.min(loss, Number(fb?.shipping_program_fee || fb?.return_shipping_fee || 0));
  }

  const compPeriodRows = (compPeriodRes.data ?? []) as Array<{ amount?: number }>;
  const periodKompensasiMp = Math.round(
    compPeriodRows.reduce((s, r) => s + Math.max(0, Number(r.amount || 0)), 0)
  );
  const periodKompensasiMpCount = compPeriodRows.length;

  const profitPeriod: DailyProfitSummary = {
    report_date: startDate === endDate ? startDate : `${startDate} s/d ${endDate}`,
    omzet_kotor: periodOmzetKotor,
    biaya_marketplace: periodAdminFee,
    biaya_afiliasi: periodAffiliateFee,
    beban_pesanan_minus: Math.round(periodBebanMinus),
    beban_ongkir_pengembalian: Math.round(periodOngkirRetur),
    pesanan_minus_count: periodMinusCount,
    kompensasi_marketplace: periodKompensasiMp,
    kompensasi_marketplace_count: periodKompensasiMpCount,
    total_hpp: periodTotalHpp,
    biaya_ops_packing: periodOpsPacking,
    total_pcs: periodTotalPcs,
    total_ads: totalAdsPeriod,
    total_ads_before_ppn: totalAdsPeriodBeforePpn,
    ads_ppn_amount: Math.max(0, totalAdsPeriod - totalAdsPeriodBeforePpn),
    biaya_host: totalHostPeriod,
    profit_bersih_real:
      periodOmzetKotor -
      periodAdminFee -
      periodAffiliateFee -
      periodBebanMinus +
      periodKompensasiMp -
      periodTotalHpp -
      periodOpsPacking -
      totalAdsPeriod -
      totalHostPeriod,
    roas:
      totalAdsPeriod > 0
        ? Number((periodOmzetKotor / totalAdsPeriod).toFixed(2))
        : 0,
  };

  const monthOmzet = monthSummaryAgg.omzet;
  const monthAdminFee = monthSummaryAgg.adminFee;
  const monthAffiliateFee = monthSummaryAgg.affiliateFee;
  const monthBebanMinus = monthSummaryAgg.bebanMinus;
  const monthOngkirRetur = monthSummaryAgg.ongkirRetur;
  const monthMinusCount = monthSummaryAgg.minusCount;
  const monthKompensasiMp = monthSummaryAgg.kompensasiMp;
  const monthKompensasiMpCount = monthSummaryAgg.kompensasiMpCount;
  const monthHpp = monthSummaryAgg.hpp;
  const monthOpsPacking = monthSummaryAgg.opsPacking;
  const monthTotalPcs = monthSummaryAgg.totalPcs;
  const monthAdsTotal = monthSummaryAgg.ads;
  const monthAdsBeforePpn = monthSummaryAgg.adsBeforePpn;
  const monthHostTotal = monthSummaryAgg.host;

  const profitMonth: DailyProfitSummary = {
    report_date: monthPrefix,
    omzet_kotor: monthOmzet,
    biaya_marketplace: monthAdminFee,
    biaya_afiliasi: monthAffiliateFee,
    beban_pesanan_minus: Math.round(monthBebanMinus),
    beban_ongkir_pengembalian: Math.round(monthOngkirRetur),
    pesanan_minus_count: monthMinusCount,
    kompensasi_marketplace: monthKompensasiMp,
    kompensasi_marketplace_count: monthKompensasiMpCount,
    total_hpp: monthHpp,
    biaya_ops_packing: monthOpsPacking,
    total_pcs: monthTotalPcs,
    total_ads: monthAdsTotal,
    total_ads_before_ppn: monthAdsBeforePpn,
    ads_ppn_amount: Math.max(0, monthAdsTotal - monthAdsBeforePpn),
    biaya_host: monthHostTotal,
    profit_bersih_real:
      monthOmzet -
      monthAdminFee -
      monthAffiliateFee -
      monthBebanMinus +
      monthKompensasiMp -
      monthHpp -
      monthOpsPacking -
      monthAdsTotal -
      monthHostTotal,
    roas: monthAdsTotal > 0 ? Number((monthOmzet / monthAdsTotal).toFixed(2)) : 0,
  };

  const perKurir: Record<string, number> = {};
  for (const s of (shipRangeRes.data ?? []) as Array<{ courier?: string }>) {
    const c = s.courier || 'Lainnya';
    perKurir[c] = (perKurir[c] || 0) + 1;
  }
  const totalResiPeriod = (shipRangeRes.data ?? []).length;

  const baseResi = resiBaseRes.data ?? {
    retur_belum_datang: 0,
    retur_sudah_datang_pending: 0,
    retur_overdue_7d: 0,
    retur_klaim: 0,
  };

  const todayPackagesCount = aggregatedChannels.reduce(
    (s, c) => s + Number(c.total_order || 0),
    0
  );
  const lowStockRows = ((lowStockRes.data ?? []) as LowStockAlertRow[]).map(
    (item) => (canSeeFinance ? item : { ...item, hpp: 0 })
  );

  const targetMap = new Map<string, string>(
    ((targetSettingsRes.error ? [] : targetSettingsRes.data ?? []) as Array<{
      key: string;
      value: string;
    }>).map((r) => [r.key, r.value])
  );
  const rawMonthlyTarget = Number(
    targetMap.get(`MONTHLY_OMZET_TARGET_${monthPrefix}`) ??
      targetMap.get('MONTHLY_OMZET_TARGET_DEFAULT') ??
      0
  );
  const monthlyTargetOmzet =
    Number.isFinite(rawMonthlyTarget) && rawMonthlyTarget > 0 ? rawMonthlyTarget : 0;

  let backupSpreadsheetUrl: string | null = null;
  if (role === 'owner') {
    const rawBackupCfg = targetMap.get('GOOGLE_BACKUP_CONFIG_V1');
    if (rawBackupCfg) {
      try {
        const parsedCfg =
          typeof rawBackupCfg === 'string'
            ? (JSON.parse(rawBackupCfg) as { spreadsheet_url?: string })
            : (rawBackupCfg as { spreadsheet_url?: string });
        const candidate = String(parsedCfg?.spreadsheet_url || '').trim();
        if (candidate.startsWith('https://docs.google.com/')) {
          backupSpreadsheetUrl = candidate;
        }
      } catch {
        backupSpreadsheetUrl = null;
      }
    }
  }

  // === COMMAND CENTER V2 DATA: Hourly Curve, Live Order Feed & 4-Stage Pipeline ===
  const hourlyBuckets = Array.from({ length: 24 }, (_, h) => ({
    hour: h,
    label: `${String(h).padStart(2, '0')}.00`,
    today_omzet: 0,
    yesterday_omzet: 0,
    today_orders: 0,
    yesterday_orders: 0,
  }));

  const isSingleDay = startDate === endDate;
  const isTodaySelected = isSingleDay && endDate === today;
  const cutoffHour = isTodaySelected ? getCurrentWibHour() : 23;

  for (const ord of (ordersPeriodRes.data ?? []) as Array<Record<string, unknown>>) {
    // Jika rentang multi-hari, fokus kurva jam pada tanggal endDate agar tetap komparatif vs H-1
    if (!isSingleDay && String(ord.order_date || '') !== endDate) continue;
    const h = getWibHour(typeof ord.created_at === 'string' ? ord.created_at : null);
    hourlyBuckets[h].today_orders += 1;
    if (canSeeFinance) {
      hourlyBuckets[h].today_omzet += Math.max(0, Number(ord.gross_amount || 0));
    }
  }

  let yesterdayFullOmzet = 0;
  let yesterdaySameHourOmzet = 0;
  let yesterdayFullOrders = 0;
  let yesterdaySameHourOrders = 0;
  for (const ord of (prevDayOrdersRes.data ?? []) as Array<{
    created_at?: string | null;
    gross_amount?: number | null;
  }>) {
    const h = getWibHour(ord.created_at);
    const gross = Math.max(0, Number(ord.gross_amount || 0));
    hourlyBuckets[h].yesterday_orders += 1;
    yesterdayFullOrders += 1;
    if (h <= cutoffHour) yesterdaySameHourOrders += 1;
    if (canSeeFinance) {
      hourlyBuckets[h].yesterday_omzet += gross;
      yesterdayFullOmzet += gross;
      if (h <= cutoffHour) yesterdaySameHourOmzet += gross;
    }
  }

  let peakHour = 0;
  let peakVal = -1;
  for (const b of hourlyBuckets) {
    const v = canSeeFinance ? b.today_omzet : b.today_orders;
    if (v > peakVal) {
      peakVal = v;
      peakHour = b.hour;
    }
  }

  const endDayOmzet = hourlyBuckets.reduce((s, b) => s + b.today_omzet, 0);
  const endDayOrders = hourlyBuckets.reduce((s, b) => s + b.today_orders, 0);
  const omzetDeltaPct =
    canSeeFinance && yesterdaySameHourOmzet > 0
      ? Number((((endDayOmzet - yesterdaySameHourOmzet) / yesterdaySameHourOmzet) * 100).toFixed(1))
      : null;
  const ordersDeltaPct =
    yesterdaySameHourOrders > 0
      ? Number((((endDayOrders - yesterdaySameHourOrders) / yesterdaySameHourOrders) * 100).toFixed(1))
      : null;

  const recentOrders = ((recentOrdersRes.data ?? []) as Array<Record<string, unknown>>).map((o) => {
    const items = Array.isArray(o.order_items)
      ? (o.order_items as Array<{ variant_id?: string | null; product_name?: string | null; sku?: string | null; qty?: number | null }>)
      : [];
    const totalQty = items.reduce((s, it) => s + Math.max(1, Number(it.qty || 1)), 0) || 1;
    const first = items[0];
    const baseName = String(first?.product_name || first?.sku || o.order_no || 'Pesanan').trim();
    const extraCount = items.length > 1 ? ` +${items.length - 1} lainnya` : '';
    let imageUrl: string | null = null;
    for (const it of items) {
      const vid = it.variant_id ? String(it.variant_id) : '';
      const thumbUrl = vid ? imgMapRes?.v?.[vid] : null;
      if (thumbUrl) {
        imageUrl = thumbUrl;
        break;
      }
    }
    return {
      id: String(o.id),
      order_no: String(o.order_no || ''),
      channel: String(o.channel || 'shopee'),
      store_name: String(o.store_name || (String(o.channel || '').toUpperCase())),
      item_label: `${baseName.slice(0, 44)}${extraCount}`,
      total_qty: totalQty,
      gross_amount: canSeeFinance ? Math.round(Number(o.gross_amount || 0)) : 0,
      created_at: String(o.created_at || `${o.order_date || today}T12:00:00+07:00`),
      status: String(o.status || 'processing'),
      image_url: imageUrl,
    };
  });

  // 4-Tahap Alur Pesanan (sinkron 1:1 dengan Seller Center & /pesanan: exclude batal/retur, dedup per order_no, baca Map print dengan benar!)
  const deadOrderSet = new Set<string>(pipelineDeadOrderNos ?? []);
  const seenPipelineOrders = new Set<string>();
  const hasPrintedOrder = (ordNo: string): boolean => {
    if (!ordNo || !printMapRes) return false;
    if (printMapRes instanceof Map) return printMapRes.has(ordNo);
    return Boolean((printMapRes as Record<string, unknown>)[ordNo]);
  };
  let stage1ToProcess = 0;
  let stage2ToPrint = 0;
  let stage3ToPickup = 0;
  let stage4Shipped = 0;
  // Proses `shipped` lebih dulu atau dedup per order_no agar order yang sudah shipped tidak pernah dihitung juga di pending_scan
  const orderedPipeRows = [
    ...((pipelineShipRes.data ?? []) as Array<{
      order_no?: string | null;
      tracking_no?: string | null;
      delivery_status?: string | null;
      scanned_by?: string | null;
    }>).filter((s) => String(s.delivery_status || '').toLowerCase() === 'shipped'),
    ...((pipelineShipRes.data ?? []) as Array<{
      order_no?: string | null;
      tracking_no?: string | null;
      delivery_status?: string | null;
      scanned_by?: string | null;
    }>).filter((s) => String(s.delivery_status || '').toLowerCase() === 'pending_scan'),
  ];
  for (const sh of orderedPipeRows) {
    const ordNo = String(sh.order_no || '').trim();
    if (ordNo) {
      if (deadOrderSet.has(ordNo) || seenPipelineOrders.has(ordNo)) continue;
      seenPipelineOrders.add(ordNo);
    }
    const st = String(sh.delivery_status || '').toLowerCase();
    if (st === 'shipped') {
      stage4Shipped += 1;
      continue;
    }
    if (st === 'pending_scan') {
      const hasRealTrack = isRealTrackingNo(sh.tracking_no);
      const isPrinted = hasPrintedOrder(ordNo);
      if (!hasRealTrack) {
        stage1ToProcess += 1;
      } else if (!isPrinted) {
        stage2ToPrint += 1;
      } else {
        stage3ToPickup += 1;
      }
    }
  }
  const totalQueue = stage1ToProcess + stage2ToPrint + stage3ToPickup;
  let recommendedStage: 1 | 2 | 3 | 0 = 0;
  if (totalQueue > 0) {
    const maxStageCount = Math.max(stage1ToProcess, stage2ToPrint, stage3ToPickup);
    recommendedStage =
      stage1ToProcess === maxStageCount
        ? 1
        : stage2ToPrint === maxStageCount
          ? 2
          : 3;
  }

  if (canSeeFinance && endDate >= today) {
    after(async () => {
      await maybeAutoRefreshRecentAds(supabase, { daysBack: 5 });
    });
  }

  return NextResponse.json({
    ok: true,
    is_demo: false,
    role,
    can_see_finance: canSeeFinance,
    can_upload: canUpload,
    date: startDate === endDate ? startDate : `${startDate} s/d ${endDate}`,
    start_date: startDate,
    end_date: endDate,
    store: storeFilter,
    stores: storesList,
    active_stores_count: activeStoresCount || Math.min(storesList.length, 2),
    updated_at: new Date().toISOString(),
    today_packages_count: todayPackagesCount,
    total_pcs_period: periodTotalPcs,
    channels: canSeeFinance ? aggregatedChannels : [],
    low_stock: lowStockRows,
    pending_returns_count: returnsRes.count ?? 0,
    recent_cashflow: canSeeFinance ? cashflowRes.data ?? [] : [],
    resi_summary: {
      total_resi_hari_ini: totalResiPeriod,
      resi_per_kurir: perKurir,
      retur_belum_datang: baseResi.retur_belum_datang ?? 0,
      retur_sudah_datang_pending: baseResi.retur_sudah_datang_pending ?? 0,
      retur_overdue_7d: baseResi.retur_overdue_7d ?? 0,
      retur_klaim: baseResi.retur_klaim ?? 0,
    },
    profit_today: canSeeFinance ? profitPeriod : undefined,
    profit_month: canSeeFinance ? profitMonth : undefined,
    monthly_target_omzet: canSeeFinance ? monthlyTargetOmzet : undefined,
    backup_spreadsheet_url: role === 'owner' ? backupSpreadsheetUrl : undefined,
    command_center: {
      cutoff_hour: cutoffHour,
      is_today: isTodaySelected,
      hourly_series: hourlyBuckets,
      yesterday_full_omzet: canSeeFinance ? Math.round(yesterdayFullOmzet) : 0,
      yesterday_same_hour_omzet: canSeeFinance ? Math.round(yesterdaySameHourOmzet) : 0,
      yesterday_full_orders: yesterdayFullOrders,
      yesterday_same_hour_orders: yesterdaySameHourOrders,
      omzet_delta_pct: omzetDeltaPct,
      orders_delta_pct: ordersDeltaPct,
      avg_order_value:
        canSeeFinance && todayPackagesCount > 0
          ? Math.round(periodOmzetKotor / todayPackagesCount)
          : 0,
      peak_hour_label: `${String(peakHour).padStart(2, '0')}.00`,
      peak_omzet: canSeeFinance ? Math.round(hourlyBuckets[peakHour]?.today_omzet || 0) : 0,
      peak_orders: hourlyBuckets[peakHour]?.today_orders || 0,
      recent_orders: recentOrders,
      order_pipeline: {
        stage1_to_process: stage1ToProcess,
        stage2_to_print: stage2ToPrint,
        stage3_to_pickup: stage3ToPickup,
        stage4_shipped: stage4Shipped,
        total_queue: totalQueue,
        recommended_stage: recommendedStage,
        attention_overdue: baseResi.retur_overdue_7d ?? 0,
        attention_low_stock: lowStockRows.length,
      },
    },
  }, { headers: { 'Cache-Control': 'private, max-age=15, stale-while-revalidate=45' } });
}
