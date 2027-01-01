import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission, requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { getTodayDateWIB } from '@/lib/format';
import {
  buildEstimatedOrderFeeBreakdown,
  ChannelFeeSettingRow,
  decodeOrderNotesWithFees,
  OrderFeeBreakdown,
  stripFeeMarkerFromNotes,
} from '@/lib/marketplace-fees';
import {
  buildBuyerIdentityKey,
  BuyerRiskAssessment,
  classifyBuyerRisk,
  normalizeBuyerName,
  normalizeBuyerPhone,
} from '@/lib/buyer-risk';
import { allocateOrderAdsCost } from '@/lib/daily-extra-ads';
import { applyAdsPpn } from '@/lib/ads-tax';
import { loadProductImagesMap } from '@/lib/product-image-store';

export const maxDuration = 60;
import {
  appendPrintHistoryEntry,
  getAutoSyncSellerCenterPrintSetting,
  getOrderPrintStatusMap,
  markOrdersPrinted,
  markOrdersUnprinted,
  OrderPrintInfo,
  PrintDocType,
  setAutoSyncSellerCenterPrintSetting,
} from '@/lib/order-print-status';

export type SellerCenterStage =
  | 'semua'
  | 'perlu_dikirim'
  | 'dikirim'
  | 'selesai'
  | 'retur'
  | 'dibatalkan';

interface OrderDbRow {
  id: string;
  order_no: string;
  channel: string;
  store_name: string | null;
  order_date: string;
  customer_name: string | null;
  customer_phone: string | null;
  status: string;
  gross_amount: number;
  admin_fee: number;
  net_amount: number;
  total_hpp: number;
  notes: string | null;
  created_at: string;
  order_items?: Array<{ qty?: number }> | null;
}

interface OrderItemDbRow {
  id: string;
  order_id: string;
  variant_id: string | null;
  sku: string;
  product_name: string | null;
  qty: number;
  unit_price: number;
  unit_hpp: number;
  subtotal: number;
}

interface ShipmentDbRow {
  id: string;
  tracking_no: string;
  order_no: string | null;
  channel: string;
  courier: string | null;
  delivery_status: string;
  shipped_at: string | null;
  scanned_by: string | null;
  courier_last_status: string | null;
  item_summary: string | null;
  order_note: string | null;
}

interface ReturnDbRow {
  id: string;
  return_no: string;
  order_no: string | null;
  channel: string;
  sku: string;
  qty: number;
  original_tracking_no: string | null;
  return_tracking_no: string | null;
  courier: string | null;
  reason: string | null;
  status: string;
  return_kind: string | null;
  marketplace_status: string | null;
  arrival_status: string | null;
  office_scanned: boolean | null;
  refund_amount: number | null;
  buyer_username: string | null;
  item_summary: string | null;
  created_at: string;
}

interface CustomerProfileRow {
  customer_key: string;
  phone: string | null;
  is_cod_blacklist: boolean;
  blacklist_reason: string | null;
}

function daysBetweenWib(startDateStr: string | null | undefined, todayWib: string): number {
  if (!startDateStr) return 0;
  const cleanStart = String(startDateStr).slice(0, 10);
  const t1 = Date.parse(`${cleanStart}T00:00:00Z`);
  const t2 = Date.parse(`${todayWib}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0;
  return Math.max(0, Math.floor((t2 - t1) / 86400000));
}

function shiftWibYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

const ZERO_FEE_BREAKDOWN: OrderFeeBreakdown = {
  source: 'estimated',
  catalog_price: 0,
  seller_discount: 0,
  platform_discount: 0,
  buyer_paid: 0,
  seller_revenue: 0,
  platform_commission: 0,
  dynamic_commission: 0,
  program_cashback_fee: 0,
  shipping_program_fee: 0,
  fixed_process_fee: 0,
  pph22_tax: 0,
  affiliate_commission: 0,
  gmv_max_ads_fee: 0,
  other_fee: 0,
  total_fees: 0,
  total_fees_pct: 0,
  net_settlement: 0,
  items: [],
};

function resolveStage(
  order: OrderDbRow,
  ship: ShipmentDbRow | undefined,
  ret: ReturnDbRow | undefined
): Exclude<SellerCenterStage, 'semua'> {
  const ordStatus = String(order.status || '').toLowerCase();
  const shipStatus = String(ship?.delivery_status || '').toLowerCase();
  const noteStr = `${order.notes || ''} ${ship?.order_note || ''}`.toUpperCase();

  if (
    shipStatus === 'returned' ||
    (ret && ret.return_kind !== 'batal_gagal_kirim') ||
    noteStr.includes('[TO_RETURN') ||
    ordStatus === 'returned'
  ) {
    return 'retur';
  }
  if (ordStatus === 'cancelled' || shipStatus === 'cancelled') {
    return 'dibatalkan';
  }
  if (order.channel === 'reseller' && !ship) {
    return 'selesai';
  }
  if (shipStatus === 'delivered') {
    return 'selesai';
  }
  if (shipStatus === 'shipped') {
    return 'dikirim';
  }
  return 'perlu_dikirim';
}

export async function GET(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('resi');
  if (errorResponse) return errorResponse;
  const isOwner = user.role === 'owner' || user.role === 'viewer';

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      can_see_profit: isOwner,
      orders: [],
      counts: { semua: 0, perlu_dikirim: 0, dikirim: 0, selesai: 0, retur: 0, dibatalkan: 0 },
      summary: {
        total_omzet: 0,
        total_admin_fee: 0,
        avg_fee_pct: 0,
        total_net_settlement: 0,
        total_hpp: 0,
        total_ads: 0,
        acos_pct: 0,
        roas: 0,
        est_profit: 0,
        net_profit_after_ads: 0,
        margin_after_ads_pct: 0,
        total_orders: 0,
      },
      in_transit_summary: {
        perlu_dikirim: { count: 0, total_pcs: 0, omzet: 0, est_net_cair: 0, est_profit_after_ads: 0, cod_count: 0, cod_omzet: 0, non_cod_count: 0, non_cod_omzet: 0 },
        dikirim: { count: 0, total_pcs: 0, omzet: 0, est_net_cair: 0, est_profit_after_ads: 0, cod_count: 0, cod_omzet: 0, non_cod_count: 0, non_cod_omzet: 0, age_0_2d: 0, age_3_5d: 0, age_over_5d: 0, by_courier: [] },
        total_berlangsung_omzet: 0,
        total_berlangsung_cair: 0,
      },
      return_validation_summary: {
        total_returns: 0,
        need_physical_scan: 0,
        scanned_need_restock: 0,
        validated_restock: 0,
        rts_cancelled_count: 0,
        total_refund_at_risk: 0,
      },
      pending_physical_returns: [],
      print_counts: { all: 0, unprinted: 0, printed: 0 },
      auto_sync_sc_print: true,
      sub_status_counts: { all: 0, awaiting_shipment: 0, awaiting_collection: 0 },
      content_counts: { all: 0, single: 0, multi: 0 },
      couriers: [],
      stores: [],
      total: 0,
      page: 1,
      limit: 30,
    });
  }

  const sp = req.nextUrl.searchParams;
  const stage = (sp.get('stage') || 'semua').toLowerCase() as SellerCenterStage;
  const channel = (sp.get('channel') || 'all').toLowerCase();
  const courierFilter = (sp.get('courier') || 'all').trim();
  const paymentFilter = (sp.get('payment') || 'all').toLowerCase();
  const printStatusFilter = (sp.get('print_status') || 'all').toLowerCase() as
    | 'all'
    | 'unprinted'
    | 'printed';
  const subStatusFilter = (sp.get('sub_status') || 'all').toLowerCase() as
    | 'all'
    | 'awaiting_shipment'
    | 'awaiting_collection';
  const contentFilter = (sp.get('content') || 'all').toLowerCase() as 'all' | 'single' | 'multi';
  const sortMode = (sp.get('sort') || 'newest').toLowerCase() as
    | 'newest'
    | 'oldest'
    | 'sku'
    | 'amount_desc';
  const rawPeriod = (sp.get('period') || '').trim().toLowerCase();
  const explicitDateFrom = (sp.get('date_from') || '').trim();
  const explicitDateTo = (sp.get('date_to') || '').trim();
  const q = (sp.get('q') || '').trim().toLowerCase();
  const parsedPage = Number(sp.get('page') || 1);
  const rawLimitParam = sp.get('limit');
  const parsedLimit = rawLimitParam !== null && rawLimitParam !== '' ? Number(rawLimitParam) : 50;
  const page = Number.isFinite(parsedPage) ? Math.max(1, Math.floor(parsedPage)) : 1;
  const limit =
    Number.isFinite(parsedLimit) && parsedLimit === 0
      ? 1000
      : Number.isFinite(parsedLimit)
        ? Math.min(1000, Math.max(10, Math.floor(parsedLimit)))
        : 50;
  const todayWib = getTodayDateWIB();

  // Default window 7 hari terakhir (seperti TikTok/Shopee Seller Center) agar initial load < 1 detik
  // meski histori menembus puluhan ribu transaksi — dengan jaminan 100% pesanan `pending_scan` (Perlu Dikirim)
  // selalu ikut tertarik + pencarian `q` otomatis menembus seluruh histori via SQL index!
  const activePeriod: 'today' | '7d' | '30d' | 'all' | 'custom' =
    explicitDateFrom || explicitDateTo
      ? 'custom'
      : rawPeriod === 'today' || rawPeriod === '7d' || rawPeriod === '30d' || rawPeriod === 'all'
        ? rawPeriod
        : '7d';

  const dateFrom =
    explicitDateFrom ||
    (activePeriod === 'today'
      ? todayWib
      : activePeriod === '7d'
        ? shiftWibYmd(todayWib, -6)
        : activePeriod === '30d'
          ? shiftWibYmd(todayWib, -29)
          : '');
  const dateTo = explicitDateTo;

  const respCacheKey = `seller-center:resp:${isOwner ? 1 : 0}:${activePeriod}:${stage}:${channel}:${courierFilter}:${paymentFilter}:${printStatusFilter}:${subStatusFilter}:${contentFilter}:${sortMode}:${dateFrom}:${dateTo}:${q}:${page}:${limit}`;
  const responseBody = await getOrComputeCached(respCacheKey, 30_000, async () => {
    // Cache DATASET TEROLAH (orders + shipments + returns + fee/ads) selama 120 detik terpisah dari printMap!
    // Sehingga aksi "Tandai Sudah Print / Reset Print / Cetak Resi" HANYA me-refresh printMap (~180ms)
    // tanpa perlu men-download ulang 4.700+ baris pesanan dari Supabase!
    const datasetCacheKey = `seller-center:ds:${isOwner ? 1 : 0}:${channel}:${dateFrom}:${dateTo}`;
    // Tetap select `notes` di server untuk non-owner agar deteksi COD & [TO_RETURN] tetap akurat
    // (blok ||FEE:... selalu di-strip sebelum dikirim ke client!).
    const orderSelectCols =
      'id, order_no, channel, store_name, order_date, customer_name, customer_phone, status, gross_amount, admin_fee, net_amount, total_hpp, notes, created_at, order_items(qty)';

    const [dataset, printMeta] = await Promise.all([
      getOrComputeCached(datasetCacheKey, 120_000, async () => {
      const useDateWindow = Boolean(dateFrom);
      const shipFromIso = dateFrom ? `${shiftWibYmd(dateFrom, -2)}T00:00:00+07:00` : '';
      const adsFromDate = dateFrom ? shiftWibYmd(dateFrom, -14) : '';

      const [
        { data: ordData },
        { data: shipData },
        { data: pendingShipData },
        { data: retData },
        { data: feeData },
        { data: adsData },
        { data: profData },
      ] = await Promise.all([
        fetchAllRows<OrderDbRow>(
          (from, to) => {
            let qOrd = supabase
              .from('orders')
              .select(orderSelectCols)
              .order('order_date', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to);
            if (channel !== 'all') qOrd = qOrd.eq('channel', channel);
            if (dateFrom) qOrd = qOrd.gte('order_date', dateFrom);
            if (dateTo) qOrd = qOrd.lte('order_date', dateTo);
            return qOrd;
          },
          { pageSize: 1000, maxRows: 50000, concurrency: 3 }
        ),
        fetchAllRows<ShipmentDbRow>(
          (from, to) => {
            let qShp = supabase
              .from('shipments')
              .select(
                'id, tracking_no, order_no, channel, courier, delivery_status, shipped_at, scanned_by, courier_last_status, item_summary, order_note'
              )
              .not('order_no', 'is', null)
              .order('shipped_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to);
            if (channel !== 'all') qShp = qShp.eq('channel', channel);
            if (shipFromIso) {
              qShp = qShp.or(`shipped_at.gte.${shipFromIso},shipped_at.is.null`);
            }
            return qShp;
          },
          { pageSize: 1000, maxRows: 50000, concurrency: 3 }
        ),
        // Jamin 100% seluruh pesanan `pending_scan` (Perlu Dikirim) selalu masuk meski order_date > 7 hari
        useDateWindow
          ? fetchAllRows<ShipmentDbRow>(
              (from, to) => {
                let qPend = supabase
                  .from('shipments')
                  .select(
                    'id, tracking_no, order_no, channel, courier, delivery_status, shipped_at, scanned_by, courier_last_status, item_summary, order_note'
                  )
                  .eq('delivery_status', 'pending_scan')
                  .not('order_no', 'is', null)
                  .order('id', { ascending: false })
                  .range(from, to);
                if (channel !== 'all') qPend = qPend.eq('channel', channel);
                return qPend;
              },
              { pageSize: 1000, maxRows: 5000, concurrency: 2 }
            )
          : Promise.resolve({ data: [] as ShipmentDbRow[], error: null }),
        fetchAllRows<ReturnDbRow>(
          (from, to) =>
            supabase
              .from('returns')
              .select(
                'id, return_no, order_no, channel, sku, qty, original_tracking_no, return_tracking_no, courier, reason, status, return_kind, marketplace_status, arrival_status, office_scanned, refund_amount, buyer_username, item_summary, created_at'
              )
              .order('created_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to),
          { pageSize: 1000, maxRows: 10000, concurrency: 2 }
        ),
        supabase.from('marketplace_fee_settings').select('*'),
        isOwner
          ? fetchAllRows<{
              ad_date?: string;
              platform?: string;
              spend_amount?: number;
              settlement_batch_key?: string | null;
            }>(
              (from, to) => {
                let qAds = supabase
                  .from('ad_spends')
                  .select('id, ad_date, platform, spend_amount, settlement_batch_key')
                  .order('ad_date', { ascending: false })
                  .order('id', { ascending: false })
                  .range(from, to);
                if (adsFromDate) qAds = qAds.gte('ad_date', adsFromDate);
                return qAds;
              },
              { pageSize: 1000, maxRows: 5000, concurrency: 2 }
            )
          : Promise.resolve({
              data: [] as Array<{
                ad_date?: string;
                platform?: string;
                spend_amount?: number;
                settlement_batch_key?: string | null;
              }>,
              error: null,
            }),
        // Hanya tarik profil yang benar-benar masuk COD blacklist (hemat ~99.9% baris dibanding scan 10.000 profil!)
        fetchAllRows<CustomerProfileRow>(
          (from, to) =>
            supabase
              .from('customer_profiles')
              .select('customer_key, phone, is_cod_blacklist, blacklist_reason')
              .eq('is_cod_blacklist', true)
              .order('customer_key', { ascending: true })
              .range(from, to),
          { pageSize: 1000, maxRows: 5000, concurrency: 1 }
        ),
      ]);

      // Gabungkan shipments + pendingShipData dan tarik parent order jika ada pending_scan yang lebih tua dari dateFrom
      const ordersList: OrderDbRow[] = [...ordData];
      const existingOrderNoSet = new Set(ordersList.map((o) => o.order_no.trim()));
      const shipByOrderNo = new Map<string, ShipmentDbRow>();
      for (const s of shipData) {
        const ono = s.order_no ? s.order_no.trim() : '';
        // shipData sudah terurut DESC — jangan timpa shipment terbaru dengan baris lama!
        if (ono && !shipByOrderNo.has(ono)) shipByOrderNo.set(ono, s);
      }
      const missingPendingOrderNos: string[] = [];
      for (const ps of pendingShipData) {
        const ono = ps.order_no ? ps.order_no.trim() : '';
        if (!ono) continue;
        if (!shipByOrderNo.has(ono)) shipByOrderNo.set(ono, ps);
        if (!existingOrderNoSet.has(ono)) {
          existingOrderNoSet.add(ono);
          missingPendingOrderNos.push(ono);
        }
      }
      if (missingPendingOrderNos.length > 0) {
        for (let i = 0; i < missingPendingOrderNos.length; i += 200) {
          const { data: extraOrds } = await supabase
            .from('orders')
            .select(
              'id, order_no, channel, store_name, order_date, customer_name, customer_phone, status, gross_amount, admin_fee, net_amount, total_hpp, notes, created_at'
            )
            .in('order_no', missingPendingOrderNos.slice(i, i + 200));
          for (const eo of (extraOrds ?? []) as OrderDbRow[]) {
            ordersList.push(eo);
          }
        }
      }

      // Urutkan terbaru lebih dulu di memori (jauh lebih cepat daripada 3-kolom ORDER BY di Postgres!)
      ordersList.sort((a, b) => {
        if (a.order_date !== b.order_date) return a.order_date < b.order_date ? 1 : -1;
        const ca = a.created_at || '';
        const cb = b.created_at || '';
        if (ca !== cb) return ca < cb ? 1 : -1;
        return a.id < b.id ? 1 : -1;
      });

      const feeSettingByChannel = new Map<string, ChannelFeeSettingRow>();
      for (const fs of (feeData ?? []) as ChannelFeeSettingRow[]) {
        feeSettingByChannel.set(String(fs.channel).toLowerCase(), fs);
      }

      const retByOrderNo = new Map<string, ReturnDbRow>();
      const retByTracking = new Map<string, ReturnDbRow>();
      const orderCustomerByNo = new Map<string, { name: string; phone: string }>();
      for (const o of ordersList) {
        orderCustomerByNo.set(o.order_no.trim(), {
          name: String(o.customer_name || ''),
          phone: String(o.customer_phone || ''),
        });
      }
      for (const r of retData) {
        const ono = r.order_no ? r.order_no.trim() : '';
        if (ono && !retByOrderNo.has(ono)) retByOrderNo.set(ono, r);
        if (r.original_tracking_no) {
          const k = r.original_tracking_no.trim().toUpperCase();
          if (!retByTracking.has(k)) retByTracking.set(k, r);
        }
        if (r.return_tracking_no) {
          const k = r.return_tracking_no.trim().toUpperCase();
          if (!retByTracking.has(k)) retByTracking.set(k, r);
        }
      }

      // ---- Bangun Peta Risiko Pembeli (Sering Retur / Batal / Blacklist COD) ----
      const isMaskedOrShortName = (raw: string | null | undefined): boolean => {
        const s = String(raw || '').trim();
        if (!s || s.includes('*')) return true;
        const alphaOnly = s.replace(/[^a-zA-Z]/g, '');
        return alphaOnly.length < 3;
      };
      const blacklistByKey = new Map<string, string | null>();
      const blacklistByCleanName = new Map<string, string | null>();
      const blacklistByPhone = new Map<string, string | null>();
      for (const p of (profData ?? []) as CustomerProfileRow[]) {
        if (!p.is_cod_blacklist) continue;
        if (p.customer_key) {
          const rawKey = String(p.customer_key).trim().toLowerCase();
          blacklistByKey.set(rawKey, p.blacklist_reason);
          if (!isMaskedOrShortName(p.customer_key) && !rawKey.includes('|')) {
            blacklistByCleanName.set(normalizeBuyerName(p.customer_key), p.blacklist_reason);
          }
        }
        const ph = normalizeBuyerPhone(p.phone);
        if (ph) blacklistByPhone.set(ph, p.blacklist_reason);
      }

      interface BuyerHistoryStats {
        total: number;
        completed: number;
        cancelled: number;
        returns: number;
        reasons: string[];
      }
      const buyerStatsByKey = new Map<string, BuyerHistoryStats>();
      const touchBuyer = (key: string) => {
        let st = buyerStatsByKey.get(key);
        if (!st) {
          st = { total: 0, completed: 0, cancelled: 0, returns: 0, reasons: [] };
          buyerStatsByKey.set(key, st);
        }
        return st;
      };

      for (const o of ordersList) {
        const keys: string[] = [];
        const idKey = buildBuyerIdentityKey(o.customer_name, o.customer_phone);
        if (idKey) keys.push(`k:${idKey}`);
        const ph = normalizeBuyerPhone(o.customer_phone);
        if (ph) keys.push(`p:${ph}`);
        if (keys.length === 0) continue;

        const ship = shipByOrderNo.get(o.order_no.trim());
        const ret =
          retByOrderNo.get(o.order_no.trim()) ||
          (ship?.tracking_no ? retByTracking.get(ship.tracking_no.trim().toUpperCase()) : undefined);
        const stg = resolveStage(o, ship, ret);

        for (const k of keys) {
          const b = touchBuyer(k);
          b.total += 1;
          if (stg === 'dibatalkan') b.cancelled += 1;
          else if (stg === 'selesai') b.completed += 1;
        }
      }

      // Samakan window retur dengan window ordersList agar tidak membagi all-time returns dengan 7-day orders!
      for (const r of retData) {
        if (String(r.status || '').toLowerCase() === 'rejected') continue;
        if (dateFrom && r.created_at) {
          const retYmd = new Date(new Date(r.created_at).getTime() + 7 * 3600 * 1000)
            .toISOString()
            .slice(0, 10);
          if (retYmd < dateFrom) continue;
        }
        const ordCust = r.order_no ? orderCustomerByNo.get(r.order_no.trim()) : undefined;
        const rawName = ordCust?.name || r.buyer_username || '';
        const rawPhone = ordCust?.phone || '';
        const keys: string[] = [];
        const idKey = buildBuyerIdentityKey(rawName, rawPhone);
        if (idKey) keys.push(`k:${idKey}`);
        const ph = normalizeBuyerPhone(rawPhone);
        if (ph) keys.push(`p:${ph}`);
        for (const k of keys) {
          const b = touchBuyer(k);
          b.returns += 1;
          if (r.reason && b.reasons.length < 3 && !b.reasons.includes(r.reason)) {
            b.reasons.push(r.reason);
          }
        }
      }

      function getBuyerRiskForOrder(name: string | null, phone: string | null): BuyerRiskAssessment {
        const idKey = buildBuyerIdentityKey(name, phone);
        const kKey = idKey ? `k:${idKey}` : '';
        const phNorm = normalizeBuyerPhone(phone);
        const pKey = phNorm ? `p:${phNorm}` : '';
        const byId = kKey ? buyerStatsByKey.get(kKey) : undefined;
        const byPhone = pKey ? buyerStatsByKey.get(pKey) : undefined;
        const merged: BuyerHistoryStats = {
          total: Math.max(byId?.total || 0, byPhone?.total || 0),
          completed: Math.max(byId?.completed || 0, byPhone?.completed || 0),
          cancelled: Math.max(byId?.cancelled || 0, byPhone?.cancelled || 0),
          returns: Math.max(byId?.returns || 0, byPhone?.returns || 0),
          reasons: Array.from(new Set([...(byId?.reasons || []), ...(byPhone?.reasons || [])])),
        };
        const normName = normalizeBuyerName(name);
        const allowNameOnlyMatch = !isMaskedOrShortName(name);
        const isBl =
          Boolean(idKey && blacklistByKey.has(idKey)) ||
          Boolean(allowNameOnlyMatch && normName && blacklistByCleanName.has(normName)) ||
          Boolean(phNorm && blacklistByPhone.has(phNorm));
        const blReason =
          (idKey ? blacklistByKey.get(idKey) : null) ||
          (allowNameOnlyMatch && normName ? blacklistByCleanName.get(normName) : null) ||
          (phNorm ? blacklistByPhone.get(phNorm) : null) ||
          null;
        return classifyBuyerRisk({
          total_orders: merged.total,
          completed_orders: merged.completed,
          return_count: merged.returns,
          cancel_count: merged.cancelled,
          is_cod_blacklist: isBl,
          blacklist_reason: blReason,
          recent_return_reasons: merged.reasons,
        });
      }

      // ---- Hitung Rasio ACOS Harian & Channel dari `ad_spends` ----
      const adsTotalByChanDate = new Map<string, number>();
      const adsExtraByChanDate = new Map<string, number>();
      const adsTotalByChannelAll = new Map<string, number>();
      const adsExtraByChannelAll = new Map<string, number>();
      const datesWithAdsByChan = new Map<string, Set<string>>();

      if (isOwner) {
        for (const a of (adsData ?? []) as Array<{
          ad_date?: string;
          platform?: string;
          spend_amount?: number;
          settlement_batch_key?: string | null;
        }>) {
          const dt = String(a.ad_date || '');
          const plat = String(a.platform || '').toLowerCase();
          const ch = plat.includes('tiktok')
            ? 'tiktok'
            : plat.includes('shopee')
              ? 'shopee'
              : plat.includes('lazada')
                ? 'lazada'
                : 'other';
          const amt = applyAdsPpn(Number(a.spend_amount || 0));
          const isGmvSettlement = String(a.settlement_batch_key || '').startsWith('tiktok_gmv_max_');
          adsTotalByChannelAll.set(ch, (adsTotalByChannelAll.get(ch) || 0) + amt);
          if (!isGmvSettlement) {
            adsExtraByChannelAll.set(ch, (adsExtraByChannelAll.get(ch) || 0) + amt);
          }
          if (dt) {
            const k = `${ch}|${dt}`;
            adsTotalByChanDate.set(k, (adsTotalByChanDate.get(k) || 0) + amt);
            if (!isGmvSettlement) {
              adsExtraByChanDate.set(k, (adsExtraByChanDate.get(k) || 0) + amt);
            }
            if (!datesWithAdsByChan.has(ch)) datesWithAdsByChan.set(ch, new Set());
            datesWithAdsByChan.get(ch)!.add(dt);
          }
        }
      }

      const omzetByChanDate = new Map<string, number>();
      const omzetByChannelAll = new Map<string, number>();
      if (isOwner) {
        for (const o of ordersList) {
          const stLow = String(o.status || '').toLowerCase();
          if (stLow === 'cancelled' || stLow === 'returned') continue;
          const ch = String(o.channel || 'tiktok').toLowerCase();
          const g = Number(o.gross_amount || 0);
          if (o.order_date) {
            omzetByChanDate.set(
              `${ch}|${o.order_date}`,
              (omzetByChanDate.get(`${ch}|${o.order_date}`) || 0) + g
            );
          }
        }
        // Saat filter `Hari Ini` / jendela tanggal aktif, sisa pesanan `Perlu Dikirim` dari hari kemarin
        // hanya membawa sebagian omzet tanggal kemarin — tarik total omzet harian utuh 14 hari (ter-cache 60 dtk)
        // agar rasio ACOS harian tidak pernah membengkak palsu pada pesanan carryover kemarin!
        if (useDateWindow) {
          const fourteenDaysAgo = shiftWibYmd(todayWib, -14);
          const fullDayOmzetObj = await getOrComputeCached<Record<string, number>>(
            `seller-center:full-day-omzet:${fourteenDaysAgo}:${todayWib}`,
            60_000,
            async () => {
              const { data: recentRevRows } = await fetchAllRows<{
                order_date?: string | null;
                channel?: string | null;
                status?: string | null;
                gross_amount?: number | null;
              }>(
                (from, to) =>
                  supabase
                    .from('orders')
                    .select('order_date, channel, status, gross_amount')
                    .gte('order_date', fourteenDaysAgo)
                    .lte('order_date', todayWib)
                    .neq('status', 'cancelled')
                    .neq('status', 'returned')
                    .order('id', { ascending: true })
                    .range(from, to),
                { pageSize: 1000, maxRows: 30000, concurrency: 3 }
              );
              const out: Record<string, number> = {};
              for (const row of recentRevRows ?? []) {
                if (!row.order_date) continue;
                const c = String(row.channel || 'tiktok').toLowerCase();
                const key = `${c}|${row.order_date}`;
                out[key] = (out[key] || 0) + Number(row.gross_amount || 0);
              }
              return out;
            }
          );
          for (const [k, fullOmz] of Object.entries(fullDayOmzetObj)) {
            const cur = omzetByChanDate.get(k) || 0;
            if (fullOmz > cur) omzetByChanDate.set(k, fullOmz);
          }
        }
        for (const [ch, dtSet] of datesWithAdsByChan.entries()) {
          let sumFullOmz = 0;
          let sumFullAds = 0;
          let sumFullExtra = 0;
          const minFullOmz = ch === 'shopee' ? 3_000_000 : 10_000_000;
          for (const dt of dtSet) {
            const k = `${ch}|${dt}`;
            const omz = omzetByChanDate.get(k) || 0;
            if (omz >= minFullOmz) {
              sumFullOmz += omz;
              sumFullAds += adsTotalByChanDate.get(k) || 0;
              sumFullExtra += adsExtraByChanDate.get(k) || 0;
            }
          }
          if (sumFullOmz > 0) {
            omzetByChannelAll.set(ch, sumFullOmz);
            adsTotalByChannelAll.set(ch, sumFullAds);
            adsExtraByChannelAll.set(ch, sumFullExtra);
          } else {
            let fallbackOmz = 0;
            for (const dt of dtSet) fallbackOmz += omzetByChanDate.get(`${ch}|${dt}`) || 0;
            omzetByChannelAll.set(ch, fallbackOmz);
          }
        }
      }

      const couriersSet = new Set<string>();
      const storesSet = new Set<string>();

      const buildProcessedRow = (o: OrderDbRow, shipOverride?: ShipmentDbRow) => {
        const ship = shipOverride ?? shipByOrderNo.get(o.order_no.trim());
        const ret =
          retByOrderNo.get(o.order_no.trim()) ||
          (ship?.tracking_no ? retByTracking.get(ship.tracking_no.trim().toUpperCase()) : undefined);
        const computedStage = resolveStage(o, ship, ret);
        const ch = o.channel.toLowerCase();
        const gross = Number(o.gross_amount || 0);
        const hpp = Number(o.total_hpp || 0);

        // Non-owner tidak memerlukan JSON.parse rincian biaya & alokasi Ads -> hemat ~80% CPU!
        let cleanNote: string;
        let feeBreakdown: OrderFeeBreakdown;
        if (isOwner) {
          const decoded = decodeOrderNotesWithFees(o.notes, o.channel);
          cleanNote = decoded.cleanNote;
          feeBreakdown =
            decoded.breakdown ||
            buildEstimatedOrderFeeBreakdown({
              channel: ch,
              sellerRevenue: gross,
              feeSetting: feeSettingByChannel.get(ch) ?? null,
            });
        } else {
          cleanNote = stripFeeMarkerFromNotes(o.notes);
          feeBreakdown = ZERO_FEE_BREAKDOWN;
        }

        const upperClean = `${cleanNote} ${ship?.order_note || ''}`.toUpperCase();
        const isCod = upperClean.includes('COD') && !upperClean.includes('NON-COD');
        const courier = ship?.courier || 'Belum Ada Resi';
        if (ship?.courier) couriersSet.add(ship.courier);
        if (o.store_name) storesSet.add(o.store_name);

        const isDeadOrder = computedStage === 'dibatalkan' || computedStage === 'retur';
        const effectiveFees = !isOwner || isDeadOrder ? 0 : feeBreakdown.total_fees;
        const effectiveNet = !isOwner || isDeadOrder ? 0 : feeBreakdown.net_settlement;

        const adsAlloc = isOwner
          ? allocateOrderAdsCost({
              channel: ch,
              orderDate: o.order_date,
              todayWib,
              grossAmount: gross,
              isDeadOrder,
              isActualSettlement: feeBreakdown.source === 'actual_settlement',
              actualGmvMaxAds: ch === 'tiktok' ? Number(feeBreakdown.gmv_max_ads_fee || 0) : 0,
              dayTotalAds: adsTotalByChanDate.get(`${ch}|${o.order_date}`) || 0,
              dayExtraAds: adsExtraByChanDate.get(`${ch}|${o.order_date}`) || 0,
              dayOmzet: omzetByChanDate.get(`${ch}|${o.order_date}`) || 0,
              rollingChannelAds: adsTotalByChannelAll.get(ch) || 0,
              rollingChannelExtraAds: adsExtraByChannelAll.get(ch) || 0,
              rollingChannelOmzet: omzetByChannelAll.get(ch) || 0,
            })
          : {
              ads_cost: 0,
              extra_ads_deduct_from_net: 0,
              ads_source: 'none' as const,
              ads_pct: 0,
            };

        const adsCost = adsAlloc.ads_cost;
        const adsSource = adsAlloc.ads_source;
        const adsPct = adsAlloc.ads_pct;

        const daysInTransit = daysBetweenWib(ship?.shipped_at || o.order_date, todayWib);
        const buyerRisk = getBuyerRiskForOrder(o.customer_name, o.customer_phone);

        const itemSummaryParts = ship?.item_summary
          ? ship.item_summary
              .split(/[,;]/)
              .map((p) => p.trim())
              .filter(Boolean)
          : [];
        const embeddedItems = Array.isArray(o.order_items) ? o.order_items : [];
        const embeddedPcs = embeddedItems.reduce(
          (acc, it) => acc + Math.max(0, Number(it.qty || 0)),
          0
        );
        const summaryPcs =
          itemSummaryParts.length > 0
            ? itemSummaryParts.reduce((acc, part) => {
                const mFront = part.match(/^(\d+)\s*x/i);
                const mBack = part.match(/\(x(\d+)\)/i);
                return acc + (mFront ? Number(mFront[1]) : mBack ? Number(mBack[1]) : 1);
              }, 0) || 1
            : 1;
        const approxPcs = embeddedPcs > 0 ? embeddedPcs : summaryPcs;
        const feeRowCh = feeSettingByChannel.get(ch);
        const opsPackPerPcs = feeRowCh
          ? Math.max(0, Number(feeRowCh.ops_packing_cost ?? 0))
          : 1750;
        const opsPackingCost = !isOwner || isDeadOrder ? 0 : approxPcs * opsPackPerPcs;
        const estProfitBeforeExtraAds =
          !isOwner || isDeadOrder ? 0 : effectiveNet - hpp - opsPackingCost;
        const netProfitAfterAds =
          !isOwner || isDeadOrder
            ? 0
            : estProfitBeforeExtraAds - adsAlloc.extra_ads_deduct_from_net;
        const marginAfterAdsPct =
          isOwner && !isDeadOrder && gross > 0
            ? Number(((netProfitAfterAds / gross) * 100).toFixed(1))
            : 0;
        const isMultiItem = itemSummaryParts.length > 1 || approxPcs > 1;
        const hasRealTracking = Boolean(
          ship?.tracking_no &&
            !ship.tracking_no.startsWith('ORD-') &&
            !ship.tracking_no.startsWith('TT-') &&
            !ship.tracking_no.startsWith('SHP-')
        );
        const subStatus: 'awaiting_shipment' | 'awaiting_collection' | null =
          computedStage === 'perlu_dikirim'
            ? hasRealTracking
              ? 'awaiting_collection'
              : 'awaiting_shipment'
            : null;
        const skuSortKey = (ship?.item_summary || cleanNote || o.order_no).toUpperCase();
        const searchHay = [
          o.order_no,
          o.customer_name || '',
          o.customer_phone || '',
          o.store_name || '',
          ship?.tracking_no || '',
          ret?.return_tracking_no || '',
          ship?.item_summary || '',
          cleanNote,
        ]
          .join(' ')
          .toLowerCase();

        return {
          order: o,
          cleanNote,
          feeBreakdown,
          effectiveFees,
          effectiveNet,
          adsCost,
          adsSource,
          adsPct,
          opsPackingCost,
          estProfitBeforeExtraAds,
          netProfitAfterAds,
          marginAfterAdsPct,
          daysInTransit,
          buyerRisk,
          approxPcs,
          isMultiItem,
          subStatus,
          skuSortKey,
          searchHay,
          ship,
          ret,
          stage: computedStage,
          isCod,
          courier,
        };
      };

      const allProcessedRows = ordersList.map((o) => buildProcessedRow(o));

      // ---- Ringkasan Validasi Fisik Paket Retur, Batal & Gagal Kirim (dari seluruh tabel `returns`) ----
      const filteredReturns = retData.filter((r) => {
        if (channel !== 'all' && String(r.channel || '').toLowerCase() !== channel) return false;
        return true;
      });
      let needPhysicalScan = 0;
      let scannedNeedRestock = 0;
      let validatedRestock = 0;
      let rtsCancelledCount = 0;
      let totalRefundAtRisk = 0;
      const pendingPhysicalReturns: Array<{
        id: string;
        return_no: string;
        order_no: string;
        channel: string;
        sku: string;
        qty: number;
        item_summary: string;
        buyer_username: string;
        original_tracking_no: string | null;
        return_tracking_no: string | null;
        courier: string;
        reason: string;
        return_kind: string;
        marketplace_status: string;
        arrival_status: string;
        office_scanned: boolean;
        refund_amount: number;
        created_at: string;
      }> = [];

      for (const r of filteredReturns) {
        const isScanned = Boolean(r.office_scanned) || r.arrival_status === 'sudah_datang';
        if (r.return_kind === 'batal_gagal_kirim') rtsCancelledCount += 1;
        if (r.status === 'valid_restock') {
          validatedRestock += 1;
        } else if (r.status === 'pending') {
          totalRefundAtRisk += Number(r.refund_amount || 0);
          if (!isScanned) {
            needPhysicalScan += 1;
            if (pendingPhysicalReturns.length < 40) {
              pendingPhysicalReturns.push({
                id: r.id,
                return_no: r.return_no,
                order_no: r.order_no || '-',
                channel: r.channel,
                sku: r.sku,
                qty: r.qty,
                item_summary: r.item_summary || `${r.qty}x ${r.sku}`,
                buyer_username:
                  r.buyer_username ||
                  orderCustomerByNo.get(String(r.order_no || ''))?.name ||
                  'Customer',
                original_tracking_no: r.original_tracking_no,
                return_tracking_no: r.return_tracking_no,
                courier: r.courier || 'Kurir',
                reason: r.reason || 'Retur / Gagal Kirim',
                return_kind: r.return_kind || 'retur_pembeli',
                marketplace_status: r.marketplace_status || 'PENDING',
                arrival_status: r.arrival_status || 'belum_datang',
                office_scanned: isScanned,
                refund_amount: isOwner ? Number(r.refund_amount || 0) : 0,
                created_at: r.created_at,
              });
            }
          } else {
            scannedNeedRestock += 1;
          }
        }
      }

      return {
        allProcessedRows,
        buildProcessedRow,
        existingOrderNoSet,
        adsRows: adsData,
        couriers: Array.from(couriersSet).sort(),
        stores: Array.from(storesSet).sort(),
        returnValidationSummary: {
          total_returns: filteredReturns.length,
          need_physical_scan: needPhysicalScan,
          scanned_need_restock: scannedNeedRestock,
          validated_restock: validatedRestock,
          rts_cancelled_count: rtsCancelledCount,
          total_refund_at_risk: isOwner ? totalRefundAtRisk : 0,
        },
        pendingPhysicalReturns,
      };
    }),
      getOrComputeCached('seller-center:print-meta', 15_000, async () => {
        const [pm, autoSc] = await Promise.all([
          getOrderPrintStatusMap(supabase),
          getAutoSyncSellerCenterPrintSetting(supabase),
        ]);
        return { printMap: pm, autoSyncSc: autoSc };
      }),
    ]);

    const { printMap, autoSyncSc: autoSyncScPrint } = printMeta;
    const resolvePrintInfo = (row: (typeof dataset.allProcessedRows)[number]): OrderPrintInfo => {
      const storedPrint = printMap.get(row.order.order_no.trim());
      if (storedPrint) return storedPrint;
      if (row.stage === 'dikirim' || row.stage === 'selesai' || row.stage === 'retur') {
        return {
          is_printed: true,
          printed_at: row.ship?.shipped_at || row.order.created_at || null,
          printed_by: 'Sudah Terkirim',
          print_count: 1,
          doc_type: 'label',
        };
      }
      return {
        is_printed: false,
        printed_at: null,
        printed_by: null,
        print_count: 0,
        doc_type: null,
      };
    };

    // Jika user mengetik pencarian (`q >= 3 karakter`) pada mode rentang singkat (`today`/`7d`/`30d`),
    // lakukan pencarian SQL langsung menembus seluruh histori (orders, shipments, DAN returns) agar nomor pesanan/resi lama tetap langsung ketemu!
    let sourceRows = dataset.allProcessedRows;
    if (q.length >= 3 && dateFrom) {
      const safeQ = q.replace(/[,%()]/g, '').trim();
      if (safeQ.length >= 3) {
        const [{ data: extraOrdHits }, { data: extraShipHits }, { data: extraRetHits }] =
          await Promise.all([
            supabase
              .from('orders')
              .select(
                'id, order_no, channel, store_name, order_date, customer_name, customer_phone, status, gross_amount, admin_fee, net_amount, total_hpp, notes, created_at'
              )
              .or(
                `order_no.ilike.%${safeQ}%,customer_name.ilike.%${safeQ}%,customer_phone.ilike.%${safeQ}%`
              )
              .order('order_date', { ascending: false })
              .limit(60),
            supabase
              .from('shipments')
              .select(
                'id, tracking_no, order_no, channel, courier, delivery_status, shipped_at, scanned_by, courier_last_status, item_summary, order_note'
              )
              .or(
                `tracking_no.ilike.%${safeQ}%,order_no.ilike.%${safeQ}%,item_summary.ilike.%${safeQ}%`
              )
              .not('order_no', 'is', null)
              .limit(60),
            supabase
              .from('returns')
              .select('order_no')
              .or(
                `return_tracking_no.ilike.%${safeQ}%,original_tracking_no.ilike.%${safeQ}%,order_no.ilike.%${safeQ}%`
              )
              .not('order_no', 'is', null)
              .limit(40),
          ]);

        const extraOrderByNo = new Map<string, OrderDbRow>();
        const extraShipByNo = new Map<string, ShipmentDbRow>();
        for (const s of (extraShipHits ?? []) as ShipmentDbRow[]) {
          if (s.order_no) extraShipByNo.set(s.order_no.trim(), s);
        }
        for (const o of (extraOrdHits ?? []) as OrderDbRow[]) {
          const ono = o.order_no.trim();
          if (!dataset.existingOrderNoSet.has(ono)) extraOrderByNo.set(ono, o);
        }
        const extraLinkedNos = new Set<string>(extraShipByNo.keys());
        for (const r of (extraRetHits ?? []) as Array<{ order_no?: string | null }>) {
          if (r.order_no) extraLinkedNos.add(String(r.order_no).trim());
        }
        const shipOnlyMissingNos = Array.from(extraLinkedNos).filter(
          (ono) => !dataset.existingOrderNoSet.has(ono) && !extraOrderByNo.has(ono)
        );
        if (shipOnlyMissingNos.length > 0) {
          const { data: parentOrds } = await supabase
            .from('orders')
            .select(
              'id, order_no, channel, store_name, order_date, customer_name, customer_phone, status, gross_amount, admin_fee, net_amount, total_hpp, notes, created_at'
            )
            .in('order_no', shipOnlyMissingNos.slice(0, 60));
          for (const po of (parentOrds ?? []) as OrderDbRow[]) {
            extraOrderByNo.set(po.order_no.trim(), po);
          }
        }
        if (extraOrderByNo.size > 0) {
          const extraNosNeedShip = Array.from(extraOrderByNo.keys()).filter(
            (ono) => !extraShipByNo.has(ono)
          );
          if (extraNosNeedShip.length > 0) {
            const { data: missingShips } = await supabase
              .from('shipments')
              .select(
                'id, tracking_no, order_no, channel, courier, delivery_status, shipped_at, scanned_by, courier_last_status, item_summary, order_note'
              )
              .in('order_no', extraNosNeedShip.slice(0, 60));
            for (const ms of (missingShips ?? []) as ShipmentDbRow[]) {
              if (ms.order_no) extraShipByNo.set(ms.order_no.trim(), ms);
            }
          }
          const extraProcessed = Array.from(extraOrderByNo.values()).map((eo) =>
            dataset.buildProcessedRow(eo, extraShipByNo.get(eo.order_no.trim()))
          );
          sourceRows = [...dataset.allProcessedRows, ...extraProcessed];
        }
      }
    }

    const baseRows = sourceRows.filter((row) => {
      if (channel !== 'all' && row.order.channel.toLowerCase() !== channel) return false;
      if (
        courierFilter !== 'all' &&
        row.courier.toLowerCase() !== courierFilter.toLowerCase()
      ) {
        return false;
      }
      if (paymentFilter === 'cod' && !row.isCod) return false;
      if (paymentFilter === 'non_cod' && row.isCod) return false;
      // Saat pencarian aktif (`q`), jangan potong hasil temuan historis oleh `dateFrom` default
      if (explicitDateFrom && row.order.order_date < explicitDateFrom) return false;
      if (explicitDateTo && row.order.order_date > explicitDateTo) return false;
      if (q && !row.searchHay.includes(q)) return false;
      return true;
    });

    const adsRows = dataset.adsRows;

  // ---- Ringkasan Rinci Pesanan Berlangsung & Omzet di Perjalanan ----
  const perluSummary = {
    count: 0,
    total_pcs: 0,
    omzet: 0,
    est_net_cair: 0,
    est_profit_after_ads: 0,
    cod_count: 0,
    cod_omzet: 0,
    non_cod_count: 0,
    non_cod_omzet: 0,
  };
  const dikirimSummary = {
    count: 0,
    total_pcs: 0,
    omzet: 0,
    est_net_cair: 0,
    est_profit_after_ads: 0,
    cod_count: 0,
    cod_omzet: 0,
    non_cod_count: 0,
    non_cod_omzet: 0,
    age_0_2d: 0,
    age_3_5d: 0,
    age_over_5d: 0,
  };
  const dikirimByCourier = new Map<string, { courier: string; count: number; omzet: number; pcs: number }>();

  const counts = {
    semua: baseRows.length,
    perlu_dikirim: 0,
    dikirim: 0,
    selesai: 0,
    retur: 0,
    dibatalkan: 0,
  };

  for (const r of baseRows) {
    counts[r.stage] += 1;
    const g = Number(r.order.gross_amount || 0);
    if (r.stage === 'perlu_dikirim') {
      perluSummary.count += 1;
      perluSummary.total_pcs += r.approxPcs;
      perluSummary.omzet += g;
      perluSummary.est_net_cair += r.effectiveNet;
      perluSummary.est_profit_after_ads += r.netProfitAfterAds;
      if (r.isCod) {
        perluSummary.cod_count += 1;
        perluSummary.cod_omzet += g;
      } else {
        perluSummary.non_cod_count += 1;
        perluSummary.non_cod_omzet += g;
      }
    } else if (r.stage === 'dikirim') {
      dikirimSummary.count += 1;
      dikirimSummary.total_pcs += r.approxPcs;
      dikirimSummary.omzet += g;
      dikirimSummary.est_net_cair += r.effectiveNet;
      dikirimSummary.est_profit_after_ads += r.netProfitAfterAds;
      if (r.isCod) {
        dikirimSummary.cod_count += 1;
        dikirimSummary.cod_omzet += g;
      } else {
        dikirimSummary.non_cod_count += 1;
        dikirimSummary.non_cod_omzet += g;
      }
      if (r.daysInTransit <= 2) dikirimSummary.age_0_2d += 1;
      else if (r.daysInTransit <= 5) dikirimSummary.age_3_5d += 1;
      else dikirimSummary.age_over_5d += 1;

      const cKey = r.courier || 'Lainnya';
      const cur = dikirimByCourier.get(cKey) || { courier: cKey, count: 0, omzet: 0, pcs: 0 };
      cur.count += 1;
      cur.omzet += g;
      cur.pcs += r.approxPcs;
      dikirimByCourier.set(cKey, cur);
    }
  }

  const stageBase =
    stage === 'semua' ? baseRows : baseRows.filter((r) => r.stage === stage);

  // Hitung badge filter Seller Center (Status Label Print, Sub-Status Perlu Dikirim, Konten Pesanan)
  const printCounts = {
    all: stageBase.length,
    unprinted: 0,
    printed: 0,
  };
  const subStatusCounts = {
    all: 0,
    awaiting_shipment: 0,
    awaiting_collection: 0,
  };
  const contentCounts = {
    all: stageBase.length,
    single: 0,
    multi: 0,
  };
  for (const r of stageBase) {
    if (resolvePrintInfo(r).is_printed) printCounts.printed += 1;
    else printCounts.unprinted += 1;

    if (r.subStatus) {
      subStatusCounts.all += 1;
      if (r.subStatus === 'awaiting_shipment') subStatusCounts.awaiting_shipment += 1;
      else subStatusCounts.awaiting_collection += 1;
    }

    if (r.isMultiItem) contentCounts.multi += 1;
    else contentCounts.single += 1;
  }

  const allowSubStatusFilter = stage === 'semua' || stage === 'perlu_dikirim';
  const stageFiltered = stageBase.filter((r) => {
    const isPrintedNow = resolvePrintInfo(r).is_printed;
    if (printStatusFilter === 'printed' && !isPrintedNow) return false;
    if (printStatusFilter === 'unprinted' && isPrintedNow) return false;
    if (allowSubStatusFilter && subStatusFilter === 'awaiting_shipment' && r.subStatus !== 'awaiting_shipment') {
      return false;
    }
    if (allowSubStatusFilter && subStatusFilter === 'awaiting_collection' && r.subStatus !== 'awaiting_collection') {
      return false;
    }
    if (contentFilter === 'single' && r.isMultiItem) return false;
    if (contentFilter === 'multi' && !r.isMultiItem) return false;
    return true;
  });

  if (sortMode === 'oldest') {
    stageFiltered.sort((a, b) =>
      `${a.order.order_date}|${a.order.created_at || ''}`.localeCompare(
        `${b.order.order_date}|${b.order.created_at || ''}`
      )
    );
  } else if (sortMode === 'sku') {
    stageFiltered.sort((a, b) =>
      a.skuSortKey.localeCompare(b.skuSortKey, 'id', { numeric: true })
    );
  } else if (sortMode === 'amount_desc' && isOwner) {
    stageFiltered.sort(
      (a, b) => Number(b.order.gross_amount || 0) - Number(a.order.gross_amount || 0)
    );
  }

  let totalOmzet = 0;
  let totalAdminFee = 0;
  let totalAffiliateFee = 0;
  let totalNetSettlement = 0;
  let totalHpp = 0;
  let totalOpsPacking = 0;
  let totalOrderGmvMaxAds = 0;
  let totalAllocatedAds = 0;
  let totalAllocatedNetProfitAfterAds = 0;
  let minOrderDate = '';
  let maxOrderDate = '';

  for (const r of stageFiltered) {
    if (r.order.order_date) {
      if (!minOrderDate || r.order.order_date < minOrderDate) minOrderDate = r.order.order_date;
      if (!maxOrderDate || r.order.order_date > maxOrderDate) maxOrderDate = r.order.order_date;
    }
    if (r.stage !== 'dibatalkan' && r.stage !== 'retur') {
      totalOmzet += Number(r.order.gross_amount || 0);
      totalAdminFee += r.effectiveFees;
      totalAffiliateFee += Number(r.feeBreakdown.affiliate_commission || 0);
      totalNetSettlement += r.effectiveNet;
      totalHpp += Number(r.order.total_hpp || 0);
      totalOpsPacking += r.opsPackingCost;
      if (r.order.channel.toLowerCase() === 'tiktok') {
        totalOrderGmvMaxAds += Number(r.feeBreakdown.gmv_max_ads_fee || 0);
      }
      totalAllocatedAds += r.adsCost;
      totalAllocatedNetProfitAfterAds += r.netProfitAfterAds;
    }
  }

  const isSubsetView =
    stage !== 'semua' ||
    Boolean(q) ||
    courierFilter !== 'all' ||
    paymentFilter !== 'all' ||
    printStatusFilter !== 'all' ||
    subStatusFilter !== 'all' ||
    contentFilter !== 'all';

  const effectiveFrom = dateFrom || minOrderDate;
  const effectiveTo = dateTo || maxOrderDate;
  let tiktokAdsFromTable = 0;
  let nonTiktokAdsFromTable = 0;
  for (const a of (adsRows ?? []) as Array<{
    ad_date?: string;
    platform?: string;
    spend_amount?: number;
  }>) {
    const dt = String(a.ad_date || '');
    const plat = String(a.platform || '').toLowerCase();
    if (effectiveFrom && dt < effectiveFrom) continue;
    if (effectiveTo && dt > effectiveTo) continue;
    if (channel === 'tiktok' && !plat.includes('tiktok')) continue;
    if (channel === 'shopee' && !plat.includes('shopee')) continue;
    if (channel === 'lazada' && !plat.includes('lazada')) continue;
    if (channel === 'reseller') continue;
    const amt = applyAdsPpn(Number(a.spend_amount || 0));
    if (plat.includes('tiktok')) tiktokAdsFromTable += amt;
    else nonTiktokAdsFromTable += amt;
  }

  // Hitung per-channel agar GMV Max TikTok TIDAK menelan biaya Shopee/Meta Ads!
  // GMV Max dasar (100%) sudah terpotong di totalNetSettlement; tambahkan PPN 11% + Ads luar settlement.
  const totalOrderGmvMaxWithPpn = applyAdsPpn(totalOrderGmvMaxAds);
  const tiktokAdsEffective = Math.max(tiktokAdsFromTable, totalOrderGmvMaxWithPpn);
  const totalAdsFullView = tiktokAdsEffective + nonTiktokAdsFromTable;
  const extraAdsNotInOrderFees =
    Math.max(0, tiktokAdsEffective - totalOrderGmvMaxAds) + nonTiktokAdsFromTable;
  const totalAds = isSubsetView ? totalAllocatedAds : totalAdsFullView;
  const avgFeePct =
    totalOmzet > 0 ? Number(((totalAdminFee / totalOmzet) * 100).toFixed(2)) : 0;
  const acosPct = totalOmzet > 0 ? Number(((totalAds / totalOmzet) * 100).toFixed(2)) : 0;
  const roas = totalAds > 0 ? Number((totalOmzet / totalAds).toFixed(2)) : 0;
  const estProfit = totalNetSettlement - totalHpp - totalOpsPacking;
  const netProfitAfterAds = isSubsetView
    ? totalAllocatedNetProfitAfterAds
    : estProfit - extraAdsNotInOrderFees;
  const marginAfterAdsPct =
    totalOmzet > 0 ? Number(((netProfitAfterAds / totalOmzet) * 100).toFixed(1)) : 0;

  const startIdx = (page - 1) * limit;
  const pageSlice = stageFiltered.slice(startIdx, startIdx + limit);

  const pageOrderIds = pageSlice.map((r) => r.order.id);
  const itemsByOrderId = new Map<string, Array<OrderItemDbRow & { image_url: string | null; full_image_url: string | null }>>();
  const imgMap = await loadProductImagesMap(supabase);

  if (pageOrderIds.length > 0) {
    const idChunks: string[][] = [];
    for (let i = 0; i < pageOrderIds.length; i += 150) {
      idChunks.push(pageOrderIds.slice(i, i + 150));
    }
    const itemResults = await Promise.all(
      idChunks.map((chunk) =>
        supabase
          .from('order_items')
          .select('id, order_id, variant_id, sku, product_name, qty, unit_price, unit_hpp, subtotal')
          .in('order_id', chunk)
      )
    );
    const allPageItems: OrderItemDbRow[] = [];
    const missingVarIds = new Set<string>();
    for (const res of itemResults) {
      for (const it of (res.data ?? []) as OrderItemDbRow[]) {
        allPageItems.push(it);
        if (it.variant_id && !imgMap.by_variant_id[it.variant_id]?.url) {
          missingVarIds.add(it.variant_id);
        }
      }
    }

    // Fallback by product_id hanya bila ada variant_id yang belum punya foto varian langsung
    const prodIdByVarId = new Map<string, string>();
    if (missingVarIds.size > 0) {
      const { data: vRows } = await supabase
        .from('product_variants')
        .select('id, product_id')
        .in('id', Array.from(missingVarIds));
      for (const vr of (vRows ?? []) as Array<{ id: string; product_id: string }>) {
        if (vr.id && vr.product_id) prodIdByVarId.set(vr.id, vr.product_id);
      }
    }

    for (const it of allPageItems) {
      const vid = it.variant_id || '';
      const pid = vid ? prodIdByVarId.get(vid) || '' : '';
      const media =
        (vid ? imgMap.by_variant_id[vid] : undefined) ||
        (pid ? imgMap.by_product_id[pid] : undefined) ||
        null;
      const hydrated = {
        ...it,
        image_url: media?.url || null,
        full_image_url: media?.full_url || media?.url || null,
      };
      if (!itemsByOrderId.has(it.order_id)) itemsByOrderId.set(it.order_id, []);
      itemsByOrderId.get(it.order_id)!.push(hydrated);
    }
  }

  const enriched = pageSlice.map((r) => {
    const rawItems = itemsByOrderId.get(r.order.id) ?? [];
    const items = isOwner
      ? rawItems
      : rawItems.map((it) => ({ ...it, unit_price: 0, unit_hpp: 0, subtotal: 0 }));
    const totalQty = items.reduce((s, it) => s + Math.max(1, Number(it.qty || 1)), 0);
    const gross = Number(r.order.gross_amount || 0);
    const hpp = Number(r.order.total_hpp || 0);
    const isDead = r.stage === 'dibatalkan' || r.stage === 'retur';
    const safeFeeBreakdown: OrderFeeBreakdown = isOwner
      ? r.feeBreakdown
      : {
          source: 'estimated',
          catalog_price: 0,
          seller_discount: 0,
          platform_discount: 0,
          buyer_paid: 0,
          seller_revenue: 0,
          platform_commission: 0,
          dynamic_commission: 0,
          program_cashback_fee: 0,
          shipping_program_fee: 0,
          fixed_process_fee: 0,
          pph22_tax: 0,
          affiliate_commission: 0,
          gmv_max_ads_fee: 0,
          other_fee: 0,
          total_fees: 0,
          total_fees_pct: 0,
          net_settlement: 0,
          items: [],
        };
    return {
      id: r.order.id,
      order_no: r.order.order_no,
      channel: r.order.channel,
      store_name: r.order.store_name || '-',
      order_date: r.order.order_date,
      created_at: r.order.created_at,
      customer_name: r.order.customer_name || 'Customer',
      customer_phone: r.order.customer_phone,
      order_status: r.order.status,
      stage: r.stage,
      sub_status: r.subStatus,
      is_cod: r.isCod,
      print_info: resolvePrintInfo(r),
      gross_amount: isOwner ? gross : 0,
      admin_fee: isOwner ? r.effectiveFees : 0,
      admin_fee_pct: isOwner && !isDead ? r.feeBreakdown.total_fees_pct : 0,
      net_amount: isOwner ? r.effectiveNet : 0,
      total_hpp: isOwner ? hpp : 0,
      ops_packing_cost: isOwner ? r.opsPackingCost : 0,
      est_profit: isOwner ? r.estProfitBeforeExtraAds : 0,
      ads_cost: isOwner ? r.adsCost : 0,
      ads_source: isOwner ? r.adsSource : ('none' as const),
      ads_pct: isOwner ? r.adsPct : 0,
      net_profit_after_ads: isOwner ? r.netProfitAfterAds : 0,
      margin_after_ads_pct: isOwner ? r.marginAfterAdsPct : 0,
      days_in_transit: r.daysInTransit,
      buyer_risk: r.buyerRisk,
      fee_breakdown: safeFeeBreakdown,
      notes: r.cleanNote,
      total_qty: totalQty || r.approxPcs || 1,
      items,
      shipment: r.ship
        ? {
            id: r.ship.id,
            tracking_no: r.ship.tracking_no,
            courier: r.ship.courier || 'Lainnya',
            delivery_status: r.ship.delivery_status,
            shipped_at: r.ship.shipped_at,
            scanned_by: r.ship.scanned_by,
            courier_last_status: r.ship.courier_last_status,
          }
        : null,
      return_info: r.ret
        ? {
            id: r.ret.id,
            return_no: r.ret.return_no,
            reason: r.ret.reason,
            return_status: r.ret.status,
            return_kind: r.ret.return_kind,
            marketplace_status: r.ret.marketplace_status,
            return_tracking_no: r.ret.return_tracking_no,
            arrival_status: r.ret.arrival_status,
            office_scanned: Boolean(r.ret.office_scanned) || r.ret.arrival_status === 'sudah_datang',
            refund_amount: isOwner ? Number(r.ret.refund_amount || 0) : 0,
          }
        : null,
    };
  });

    return {
      ok: true,
      can_see_profit: isOwner,
      orders: enriched,
      counts,
      summary: {
        total_omzet: isOwner ? totalOmzet : 0,
        total_admin_fee: isOwner ? totalAdminFee : 0,
        total_affiliate_fee: isOwner ? totalAffiliateFee : 0,
        avg_affiliate_pct:
          isOwner && totalOmzet > 0
            ? Number(((totalAffiliateFee / totalOmzet) * 100).toFixed(2))
            : 0,
        avg_fee_pct: isOwner ? avgFeePct : 0,
        total_net_settlement: isOwner ? totalNetSettlement : 0,
        total_hpp: isOwner ? totalHpp : 0,
        total_ops_packing: isOwner ? totalOpsPacking : 0,
        total_ads: isOwner ? totalAds : 0,
        acos_pct: isOwner ? acosPct : 0,
        roas: isOwner ? roas : 0,
        est_profit: isOwner ? estProfit : 0,
        net_profit_after_ads: isOwner ? netProfitAfterAds : 0,
        margin_after_ads_pct: isOwner ? marginAfterAdsPct : 0,
        total_orders: stageFiltered.length,
      },
      in_transit_summary: {
        perlu_dikirim: isOwner
          ? perluSummary
          : {
              ...perluSummary,
              omzet: 0,
              cod_omzet: 0,
              non_cod_omzet: 0,
              est_net_cair: 0,
              est_profit_after_ads: 0,
            },
        dikirim: {
          ...(isOwner
            ? dikirimSummary
            : {
                ...dikirimSummary,
                omzet: 0,
                cod_omzet: 0,
                non_cod_omzet: 0,
                est_net_cair: 0,
                est_profit_after_ads: 0,
              }),
          by_courier: isOwner
            ? Array.from(dikirimByCourier.values()).sort((a, b) => b.omzet - a.omzet)
            : Array.from(dikirimByCourier.values())
                .map((c) => ({ ...c, omzet: 0 }))
                .sort((a, b) => b.count - a.count),
        },
        total_berlangsung_omzet: isOwner ? perluSummary.omzet + dikirimSummary.omzet : 0,
        total_berlangsung_cair: isOwner
          ? perluSummary.est_net_cair + dikirimSummary.est_net_cair
          : 0,
      },
      return_validation_summary: dataset.returnValidationSummary,
      pending_physical_returns: dataset.pendingPhysicalReturns,
      print_counts: printCounts,
      auto_sync_sc_print: autoSyncScPrint,
      sub_status_counts: subStatusCounts,
      content_counts: contentCounts,
      couriers: dataset.couriers,
      stores: dataset.stores,
      period: activePeriod,
      date_from: dateFrom,
      date_to: dateTo,
      total: stageFiltered.length,
      page,
      limit,
    };
  });

  return NextResponse.json(responseBody, {
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });
}

export async function PATCH(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('resi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    action?:
      | 'update_stage'
      | 'mark_printed'
      | 'mark_unprinted'
      | 'mark_all_ready_pickup_printed'
      | 'toggle_auto_sync_sc_print';
    enabled?: boolean;
    order_no?: string;
    order_nos?: string[];
    channel?: string;
    doc_type?: PrintDocType;
    target_stage?: 'perlu_dikirim' | 'dikirim' | 'selesai' | 'retur' | 'dibatalkan';
  };

  if (body.action === 'toggle_auto_sync_sc_print') {
    if (user.role !== 'owner') {
      return NextResponse.json(
        { ok: false, error: 'Forbidden: Pengaturan global Auto-Sync Print hanya untuk Owner.' },
        { status: 403 }
      );
    }
    const nextEnabled = Boolean(body.enabled);
    await setAutoSyncSellerCenterPrintSetting(supabase, nextEnabled);
    await logActivity(user, {
      module: 'resi',
      action: 'toggle_auto_sync_sc_print',
      summary: `${nextEnabled ? 'Mengaktifkan' : 'Menonaktifkan'} Auto-Sinkron Status Print dari Seller Center`,
      metadata: { enabled: nextEnabled },
    });
    invalidateServerCache('seller-center:resp:');
    invalidateServerCache('seller-center:print-meta');
    invalidateServerCache('dashboard:');
    return NextResponse.json({
      ok: true,
      action: 'toggle_auto_sync_sc_print',
      auto_sync_sc_print: nextEnabled,
      message: nextEnabled
        ? 'Auto-Sync Print Seller Center AKTIF: pesanan Siap Pickup yang diatur di Seller Center otomatis ditandai Sudah Diprint.'
        : 'Auto-Sync Print Seller Center NONAKTIF: status print hanya berubah saat dicetak/ditandai di SAPAOPSHUB.',
    });
  }

  if (user.role === 'admin_cs') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Role Admin CS hanya memiliki akses baca pesanan & pelacakan resi.' },
      { status: 403 }
    );
  }

  // Aksi 1-klik: Samakan baseline — tandai semua pesanan "Siap Pickup (Ada Resi)" yang belum diprint sebagai Sudah Diprint
  if (body.action === 'mark_all_ready_pickup_printed') {
    const chFilter = String(body.channel || 'all').toLowerCase();
    const [{ data: pendingShips }, currentPrintMap] = await Promise.all([
      fetchAllRows<{ order_no: string | null; tracking_no: string | null; channel: string }>(
        (from, to) => {
          let q = supabase
            .from('shipments')
            .select('order_no, tracking_no, channel')
            .eq('delivery_status', 'pending_scan')
            .not('order_no', 'is', null)
            .order('id', { ascending: false })
            .range(from, to);
          if (chFilter !== 'all') q = q.eq('channel', chFilter);
          return q;
        },
        { pageSize: 1000, maxRows: 15000 }
      ),
      getOrderPrintStatusMap(supabase),
    ]);

    const readyOrderNos = Array.from(
      new Set(
        (pendingShips ?? [])
          .filter((s) => {
            const trk = String(s.tracking_no || '').trim();
            const ono = String(s.order_no || '').trim();
            return (
              Boolean(ono) &&
              Boolean(trk) &&
              !trk.startsWith('ORD-') &&
              !trk.startsWith('TT-') &&
              !trk.startsWith('SHP-') &&
              !currentPrintMap.has(ono)
            );
          })
          .map((s) => String(s.order_no).trim())
      )
    );

    if (readyOrderNos.length === 0) {
      return NextResponse.json({
        ok: true,
        action: 'mark_all_ready_pickup_printed',
        updated: 0,
        message: 'Semua pesanan Siap Pickup (Ada Resi) sudah berstatus Sudah Diprint.',
      });
    }

    const res = await markOrdersPrinted(supabase, {
      orderNos: readyOrderNos,
      printedBy: `${user.full_name || user.username} (Sync Seller Center)`,
      docType: 'manual',
    });

    await logActivity(user, {
      module: 'resi',
      action: 'mark_all_ready_pickup_printed',
      summary: `Samakan baseline print: menandai ${res.updated} pesanan Siap Pickup (Ada Resi) sebagai Sudah Diprint`,
      metadata: { updated: res.updated, channel: chFilter },
    });
    await appendPrintHistoryEntry(supabase, {
      actor_name: user.full_name || user.username,
      actor_username: user.username,
      actor_role: user.role,
      action: 'sync_baseline',
      label: 'Samakan Baseline SC',
      summary: `Menandai sekaligus ${res.updated} pesanan Siap Pickup (Ada Resi) sebagai Sudah Diprint agar sinkron dengan Seller Center.`,
      arranged_count: 0,
      printed_count: res.updated,
      blocked_count: 0,
      total_pages: 0,
      doc_type: 'manual',
      order_nos: readyOrderNos,
    });
    invalidateServerCache('seller-center:resp:');
    invalidateServerCache('seller-center:print-meta');
    invalidateServerCache('dashboard:');

    return NextResponse.json({
      ok: true,
      action: 'mark_all_ready_pickup_printed',
      updated: res.updated,
      message: `Baseline disamakan! ${res.updated} pesanan Siap Pickup (Ada Resi) kini ditandai Sudah Diprint — pesanan baru selanjutnya otomatis masuk Belum Diprint.`,
    });
  }

  // Aksi baru: Tandai Sudah Diprint / Reset Belum Diprint (Single & Massal)
  if (body.action === 'mark_printed' || body.action === 'mark_unprinted') {
    const targetNos = Array.from(
      new Set(
        [
          ...(Array.isArray(body.order_nos) ? body.order_nos : []),
          ...(body.order_no ? [body.order_no] : []),
        ]
          .map((x) => String(x || '').trim())
          .filter(Boolean)
      )
    );
    if (targetNos.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Pilih minimal 1 nomor pesanan terlebih dahulu.' },
        { status: 400 }
      );
    }

    if (body.action === 'mark_printed') {
      const res = await markOrdersPrinted(supabase, {
        orderNos: targetNos,
        printedBy: user.full_name || user.username,
        docType: body.doc_type || 'manual',
      });
      const docTypeUsed = body.doc_type || 'manual';
      await logActivity(user, {
        module: 'resi',
        action: 'mark_orders_printed',
        target_id: targetNos.slice(0, 3).join(','),
        summary: `Menandai ${res.updated} pesanan sebagai SUDAH DIPRINT (${docTypeUsed})`,
        metadata: { count: res.updated, doc_type: docTypeUsed },
      });
      await appendPrintHistoryEntry(supabase, {
        actor_name: user.full_name || user.username,
        actor_username: user.username,
        actor_role: user.role,
        action: docTypeUsed === 'slip' ? 'print_slip' : 'mark_printed',
        label: docTypeUsed === 'slip' ? 'Cetak Slip Packing' : 'Tandai Sudah Print',
        summary:
          docTypeUsed === 'slip'
            ? `Mencetak Slip Packing Internal untuk ${res.updated} pesanan.`
            : `Menandai manual ${res.updated} pesanan sebagai Sudah Diprint.`,
        arranged_count: 0,
        printed_count: res.updated,
        blocked_count: 0,
        total_pages: docTypeUsed === 'slip' ? res.updated : 0,
        doc_type: docTypeUsed,
        order_nos: targetNos,
      });
      invalidateServerCache('seller-center:resp:');
      invalidateServerCache('seller-center:print-meta');
      return NextResponse.json({
        ok: true,
        action: 'mark_printed',
        updated: res.updated,
        printed_at: res.printed_at,
        message: `${res.updated} pesanan ditandai SUDAH DIPRINT.`,
      });
    }

    const res = await markOrdersUnprinted(supabase, targetNos);
    await logActivity(user, {
      module: 'resi',
      action: 'mark_orders_unprinted',
      target_id: targetNos.slice(0, 3).join(','),
      summary: `Reset ${targetNos.length} pesanan kembali ke BELUM DIPRINT`,
      metadata: { count: res.updated },
    });
    await appendPrintHistoryEntry(supabase, {
      actor_name: user.full_name || user.username,
      actor_role: user.role,
      actor_username: user.username,
      action: 'mark_unprinted',
      label: 'Reset Belum Print',
      summary: `Mengembalikan ${targetNos.length} pesanan ke antrian Belum Diprint.`,
      arranged_count: 0,
      printed_count: targetNos.length,
      blocked_count: 0,
      total_pages: 0,
      order_nos: targetNos,
    });
    invalidateServerCache('seller-center:resp:');
    invalidateServerCache('seller-center:print-meta');
    invalidateServerCache('dashboard:');
    return NextResponse.json({
      ok: true,
      action: 'mark_unprinted',
      updated: res.updated,
      message: `${targetNos.length} pesanan dikembalikan ke status BELUM DIPRINT.`,
    });
  }

  const orderNo = String(body.order_no || '').trim();
  const target = body.target_stage;
  if (!orderNo || !target) {
    return NextResponse.json(
      { ok: false, error: 'order_no dan target_stage wajib diisi.' },
      { status: 400 }
    );
  }

  const deliveryMap: Record<
    NonNullable<typeof target>,
    'pending_scan' | 'shipped' | 'delivered' | 'returned' | 'cancelled'
  > = {
    perlu_dikirim: 'pending_scan',
    dikirim: 'shipped',
    selesai: 'delivered',
    retur: 'returned',
    dibatalkan: 'cancelled',
  };
  const nextDeliveryStatus = deliveryMap[target];

  const { data: ord } = await supabase
    .from('orders')
    .select('id, channel, store_name, status')
    .eq('order_no', orderNo)
    .maybeSingle();

  if (!ord) {
    return NextResponse.json({ ok: false, error: 'Pesanan tidak ditemukan.' }, { status: 404 });
  }

  const nextOrderStatus = target === 'dibatalkan' ? 'cancelled' : 'completed';
  await supabase.from('orders').update({ status: nextOrderStatus }).eq('id', ord.id);

  const { data: existingShip } = await supabase
    .from('shipments')
    .select('id')
    .eq('order_no', orderNo)
    .maybeSingle();

  if (existingShip) {
    await supabase
      .from('shipments')
      .update({
        delivery_status: nextDeliveryStatus,
        scanned_by: user.full_name || user.username,
      })
      .eq('id', existingShip.id);
  } else {
    await supabase.from('shipments').insert({
      tracking_no: `ORD-${orderNo}`,
      order_no: orderNo,
      channel: ord.channel || 'tiktok',
      courier: 'Manual',
      delivery_status: nextDeliveryStatus,
      shipped_at: new Date().toISOString(),
      scanned_by: user.full_name || user.username,
      store_name: ord.store_name,
    });
  }

  await logActivity(user, {
    module: 'resi',
    action: 'update_order_stage',
    target_id: orderNo,
    summary: `Mengubah status pesanan ${orderNo} -> ${target.replace('_', ' ')}`,
  });
  invalidateServerCache('seller-center:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('paket-rekap:');
  invalidateServerCache('resi:');

  return NextResponse.json({ ok: true, order_no: orderNo, stage: target });
}
