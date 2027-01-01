import type { SupabaseClient } from '@supabase/supabase-js';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { getOrComputePersistentCache } from '@/lib/persistent-cache';
import { getTodayDateWIB } from '@/lib/format';

export type InTransitStageKey = 'perlu_dikirim' | 'dikirim' | 'menunggu_cair';

export interface InTransitStageSummary {
  stage: InTransitStageKey;
  label: string;
  count: number;
  gross_amount: number;
  est_net_cair: number;
  cod_count: number;
  cod_net: number;
  non_cod_count: number;
  non_cod_net: number;
}

export interface InTransitChannelSummary {
  channel: string;
  label: string;
  count: number;
  gross_amount: number;
  est_net_cair: number;
  perlu_dikirim_count: number;
  perlu_dikirim_net: number;
  dikirim_count: number;
  dikirim_net: number;
  menunggu_cair_count: number;
  menunggu_cair_net: number;
}

export interface InTransitStoreSummary {
  channel: string;
  store_name: string;
  count: number;
  gross_amount: number;
  est_net_cair: number;
  perlu_dikirim_net: number;
  dikirim_net: number;
  menunggu_cair_net: number;
}

export interface InTransitOrderItem {
  order_no: string;
  tracking_no: string | null;
  channel: string;
  store_name: string;
  order_date: string;
  stage: InTransitStageKey;
  stage_label: string;
  courier: string;
  is_cod: boolean;
  days_age: number;
  gross_amount: number;
  est_fee: number;
  est_net_cair: number;
  customer_name: string | null;
}

export interface InTransitFundsResult {
  as_of: string;
  window_days: number;
  total_orders: number;
  total_gross: number;
  total_est_fee: number;
  total_est_net_cair: number;
  cod_orders: number;
  cod_est_net_cair: number;
  non_cod_orders: number;
  non_cod_est_net_cair: number;
  stages: {
    perlu_dikirim: InTransitStageSummary;
    dikirim: InTransitStageSummary;
    menunggu_cair: InTransitStageSummary;
  };
  aging: {
    d0_3: { count: number; est_net_cair: number };
    d4_7: { count: number; est_net_cair: number };
    over_7: { count: number; est_net_cair: number };
  };
  by_channel: InTransitChannelSummary[];
  by_store: InTransitStoreSummary[];
  excluded_return_count: number;
  excluded_return_net: number;
  live_released_filtered_count: number;
  orders?: InTransitOrderItem[];
}

// Cache ringan lintas request (10 menit) untuk order_no yang terkonfirmasi SUDAH cair dari API live /settlement
let liveReleasedCache: { orderNos: Set<string>; expiresAt: number } = {
  orderNos: new Set<string>(),
  expiresAt: 0,
};

export function registerLiveReleasedOrders(orderNos: Iterable<string>) {
  const now = Date.now();
  if (liveReleasedCache.expiresAt <= now) {
    liveReleasedCache = { orderNos: new Set<string>(), expiresAt: now + 10 * 60_000 };
  } else {
    liveReleasedCache.expiresAt = now + 10 * 60_000;
  }
  for (const raw of orderNos) {
    const clean = String(raw || '').trim();
    if (clean) liveReleasedCache.orderNos.add(clean);
  }
}

export function getCachedLiveReleasedOrders(): Set<string> {
  if (liveReleasedCache.expiresAt <= Date.now()) {
    return new Set<string>();
  }
  return liveReleasedCache.orderNos;
}

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

function daysBetweenYmd(startYmd: string, endYmd: string): number {
  const t1 = Date.parse(`${String(startYmd || '').slice(0, 10)}T00:00:00Z`);
  const t2 = Date.parse(`${String(endYmd || '').slice(0, 10)}T00:00:00Z`);
  if (!Number.isFinite(t1) || !Number.isFinite(t2)) return 0;
  return Math.max(0, Math.floor((t2 - t1) / 86_400_000));
}

function channelDisplayLabel(ch: string): string {
  if (ch === 'shopee') return 'Shopee';
  if (ch === 'tiktok') return 'TikTok Shop';
  if (ch === 'lazada') return 'Lazada';
  if (ch === 'tokopedia') return 'Tokopedia';
  return ch.toUpperCase();
}

function stageDisplayLabel(st: InTransitStageKey): string {
  if (st === 'perlu_dikirim') return 'Perlu Dikirim (Gudang)';
  if (st === 'dikirim') return 'Sedang di Jalan (Kurir)';
  return 'Sampai · Menunggu Cair';
}

interface RawOrderRow {
  id: string;
  order_no: string;
  channel: string;
  store_name: string | null;
  order_date: string;
  status: string;
  settlement_status: string | null;
  gross_amount: number | null;
  admin_fee: number | null;
  net_amount: number | null;
  customer_name?: string | null;
}

interface RawShipmentRow {
  order_no: string | null;
  tracking_no: string | null;
  courier: string | null;
  delivery_status: string | null;
  settlement_status: string | null;
  shipped_at: string | null;
  order_note: string | null;
}

interface RawReturnRow {
  order_no: string | null;
  status: string | null;
}

interface RawFeeSettingRow {
  channel: string;
  admin_fee_pct: number | null;
  extra_program_fee_pct: number | null;
  fixed_fee_per_order: number | null;
}

function makeEmptyStage(stage: InTransitStageKey): InTransitStageSummary {
  return {
    stage,
    label: stageDisplayLabel(stage),
    count: 0,
    gross_amount: 0,
    est_net_cair: 0,
    cod_count: 0,
    cod_net: 0,
    non_cod_count: 0,
    non_cod_net: 0,
  };
}

export function buildEmptyInTransitFunds(windowDays = 45): InTransitFundsResult {
  return {
    as_of: new Date().toISOString(),
    window_days: windowDays,
    total_orders: 0,
    total_gross: 0,
    total_est_fee: 0,
    total_est_net_cair: 0,
    cod_orders: 0,
    cod_est_net_cair: 0,
    non_cod_orders: 0,
    non_cod_est_net_cair: 0,
    stages: {
      perlu_dikirim: makeEmptyStage('perlu_dikirim'),
      dikirim: makeEmptyStage('dikirim'),
      menunggu_cair: makeEmptyStage('menunggu_cair'),
    },
    aging: {
      d0_3: { count: 0, est_net_cair: 0 },
      d4_7: { count: 0, est_net_cair: 0 },
      over_7: { count: 0, est_net_cair: 0 },
    },
    by_channel: [],
    by_store: [],
    excluded_return_count: 0,
    excluded_return_net: 0,
    live_released_filtered_count: 0,
  };
}

/**
 * Menghitung estimasi seluruh uang di jalan / belum cair lintas semua marketplace
 * (Shopee, TikTok Shop, Lazada) berdasarkan pesanan aktif yang belum berstatus settled/paid,
 * dengan pengecualian otomatis pesanan batal/retur dan cross-check daftar escrow yang sudah cair.
 */
export async function computeInTransitFunds(
  supabase: SupabaseClient,
  options?: {
    windowDays?: number;
    storeFilter?: string;
    includeOrders?: boolean;
    maxOrdersList?: number;
    liveReleasedOrderNos?: Set<string>;
    bypassCache?: boolean;
  }
): Promise<InTransitFundsResult> {
  const windowDays = Math.min(90, Math.max(7, Math.floor(options?.windowDays ?? 45)));
  const storeFilter = (options?.storeFilter || 'all').trim();
  const includeOrders = Boolean(options?.includeOrders);

  // Untuk ringkasan cepat (Dashboard & Neraca, tanpa daftar 1.200 order -> payload hanya ~3 KB!),
  // pakai L2 Persistent SWR Cache agar dingin/antar-Lambda merespons ~40ms alih-alih 2.5-5 detik!
  if (!includeOrders && (!options?.liveReleasedOrderNos || options.liveReleasedOrderNos.size === 0)) {
    return getOrComputePersistentCache(
      supabase,
      `in-transit:summary:${windowDays}:${storeFilter}`,
      () => computeInTransitFundsCore(supabase, options),
      { freshMs: 180_000, staleMs: 1_800_000, bypass: Boolean(options?.bypassCache) }
    );
  }

  return computeInTransitFundsCore(supabase, options);
}

async function computeInTransitFundsCore(
  supabase: SupabaseClient,
  options?: {
    windowDays?: number;
    storeFilter?: string;
    includeOrders?: boolean;
    maxOrdersList?: number;
    liveReleasedOrderNos?: Set<string>;
    bypassCache?: boolean;
  }
): Promise<InTransitFundsResult> {
  const windowDays = Math.min(90, Math.max(7, Math.floor(options?.windowDays ?? 45)));
  const storeFilter = (options?.storeFilter || 'all').trim();
  const includeOrders = Boolean(options?.includeOrders);
  const maxOrdersList = Math.min(2000, Math.max(100, Math.floor(options?.maxOrdersList ?? 600)));

  if (options?.liveReleasedOrderNos && options.liveReleasedOrderNos.size > 0) {
    registerLiveReleasedOrders(options.liveReleasedOrderNos);
  }
  const mergedReleased = new Set<string>(getCachedLiveReleasedOrders());
  if (options?.liveReleasedOrderNos) {
    for (const sn of options.liveReleasedOrderNos) {
      if (sn) mergedReleased.add(sn.trim());
    }
  }

  const todayWib = getTodayDateWIB();
  const startDate = shiftDateYmd(todayWib, -(windowDays - 1));
  const shipmentStartIso = `${shiftDateYmd(todayWib, -(windowDays + 7))}T00:00:00+07:00`;

  const cacheKey = `in-transit-funds:raw:v3:${windowDays}:${storeFilter}:${includeOrders ? '1' : '0'}`;

  const computeRaw = async () => {
    const orderSelectCols = includeOrders
      ? 'id, order_no, channel, store_name, order_date, status, settlement_status, gross_amount, admin_fee, net_amount, customer_name'
      : 'id, order_no, channel, store_name, order_date, status, settlement_status, gross_amount, admin_fee, net_amount';
    const shipSelectCols = includeOrders
      ? 'order_no, tracking_no, courier, delivery_status, settlement_status, shipped_at, order_note'
      : 'order_no, delivery_status, settlement_status, shipped_at, order_note';

    const [ordersRes, retRes, feeRes] = await Promise.all([
      fetchAllRows<RawOrderRow>(
        (from, to) => {
          let q = supabase
            .from('orders')
            .select(orderSelectCols)
            .in('channel', ['shopee', 'tiktok', 'lazada', 'tokopedia'])
            .not('status', 'in', '("cancelled","returned")')
            .not('settlement_status', 'in', '("settled","paid")')
            .gte('order_date', startDate)
            .order('order_date', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to);
          if (storeFilter && storeFilter !== 'all') {
            q = q.eq('store_name', storeFilter);
          }
          return q;
        },
        { pageSize: 1000, maxRows: 20000, concurrency: 5 }
      ),
      fetchAllRows<RawReturnRow>(
        (from, to) =>
          supabase
            .from('returns')
            .select('order_no, status')
            .in('status', ['pending', 'valid_restock', 'valid_damaged'])
            .gte('created_at', shipmentStartIso)
            .order('created_at', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000 }
      ),
      supabase
        .from('marketplace_fee_settings')
        .select('channel, admin_fee_pct, extra_program_fee_pct, fixed_fee_per_order'),
    ]);

    const ordersListRaw = ordersRes.data ?? [];
    // Tarik HANYA baris shipments milik pesanan unpaid melalui index `idx_shipments_order_no` (termasuk status `delivered`!)
    // sehingga 100% akurat tanpa pernah menyentuh puluhan ribu shipment yang sudah cair.
    const uniqueOrderNos = Array.from(
      new Set(ordersListRaw.map((o) => String(o.order_no || '').trim()).filter(Boolean))
    );
    const shipmentsListRaw: RawShipmentRow[] = [];
    const CHUNK_SIZE = 250;
    const chunks: string[][] = [];
    for (let i = 0; i < uniqueOrderNos.length; i += CHUNK_SIZE) {
      chunks.push(uniqueOrderNos.slice(i, i + CHUNK_SIZE));
    }
    for (let i = 0; i < chunks.length; i += 6) {
      const wave = chunks.slice(i, i + 6);
      const waveResults = await Promise.all(
        wave.map((orderNosChunk) =>
          supabase
            .from('shipments')
            .select(shipSelectCols)
            .in('order_no', orderNosChunk)
            .order('created_at', { ascending: false })
        )
      );
      for (const r of waveResults) {
        if (Array.isArray(r.data)) {
          shipmentsListRaw.push(...(r.data as unknown as RawShipmentRow[]));
        }
      }
    }

    return {
      orders: ordersListRaw,
      shipments: shipmentsListRaw,
      returns: retRes.data ?? [],
      feeSettings: (feeRes.data ?? []) as RawFeeSettingRow[],
    };
  };

  const raw = options?.bypassCache
    ? await computeRaw()
    : await getOrComputeCached(cacheKey, 180_000, computeRaw);

  const shipByOrderNo = new Map<string, RawShipmentRow>();
  for (const s of raw.shipments) {
    const key = String(s.order_no || '').trim();
    if (key && !shipByOrderNo.has(key)) {
      shipByOrderNo.set(key, s);
    }
  }

  const activeReturnOrderNos = new Set<string>();
  for (const r of raw.returns) {
    const key = String(r.order_no || '').trim();
    if (key) activeReturnOrderNos.add(key);
  }

  const feeSettingByChannel = new Map<string, RawFeeSettingRow>();
  for (const f of raw.feeSettings) {
    if (f.channel) feeSettingByChannel.set(String(f.channel).toLowerCase(), f);
  }

  const stages = {
    perlu_dikirim: makeEmptyStage('perlu_dikirim'),
    dikirim: makeEmptyStage('dikirim'),
    menunggu_cair: makeEmptyStage('menunggu_cair'),
  };
  const aging = {
    d0_3: { count: 0, est_net_cair: 0 },
    d4_7: { count: 0, est_net_cair: 0 },
    over_7: { count: 0, est_net_cair: 0 },
  };
  const channelMap = new Map<string, InTransitChannelSummary>();
  const storeMap = new Map<string, InTransitStoreSummary>();
  const ordersList: InTransitOrderItem[] = [];

  let totalOrders = 0;
  let totalGross = 0;
  let totalEstFee = 0;
  let totalEstNet = 0;
  let codOrders = 0;
  let codNet = 0;
  let nonCodOrders = 0;
  let nonCodNet = 0;
  let excludedReturnCount = 0;
  let excludedReturnNet = 0;
  let liveReleasedFilteredCount = 0;

  for (const o of raw.orders) {
    const orderNo = String(o.order_no || '').trim();
    if (!orderNo) continue;

    // 1. Lewati yang sudah tercatat cair di DB (`settled` atau `paid`)
    const ordSettle = String(o.settlement_status || '').toLowerCase();
    if (ordSettle === 'settled' || ordSettle === 'paid') continue;

    const ship = shipByOrderNo.get(orderNo);
    const shipSettle = String(ship?.settlement_status || '').toLowerCase();
    if (shipSettle === 'settled' || shipSettle === 'paid') continue;

    // 2. Lewati yang terkonfirmasi SUDAH rilis cair dari API live Shopee Escrow / TikTok Statement
    if (mergedReleased.has(orderNo)) {
      liveReleasedFilteredCount += 1;
      continue;
    }

    const ch = String(o.channel || 'shopee').toLowerCase();
    const gross = Math.max(0, Number(o.gross_amount || 0));
    let estFee = Math.max(0, Number(o.admin_fee || 0));
    let estNet = Number(o.net_amount ?? 0);

    // Fallback perhitungan bersih jika net_amount belum terisi
    if (estNet <= 0 && gross > 0) {
      if (estFee > 0 && estFee < gross) {
        estNet = gross - estFee;
      } else {
        const fsRow = feeSettingByChannel.get(ch);
        const defaultAdmin = ch === 'tiktok' ? 6.5 : ch === 'shopee' ? 8.25 : 7.0;
        const defaultExtra = ch === 'tiktok' ? 13.7 : ch === 'shopee' ? 12.5 : 6.0;
        const pct =
          (Number(fsRow?.admin_fee_pct ?? defaultAdmin) +
            Number(fsRow?.extra_program_fee_pct ?? defaultExtra)) /
          100;
        const fixed = Number(fsRow?.fixed_fee_per_order ?? 1250);
        estFee = Math.round(gross * pct + fixed);
        estNet = Math.max(0, gross - estFee);
      }
    }
    if (estNet < 0) continue; // Pesanan minus/beban retur tidak dihitung sebagai potensi uang masuk

    // 3. Pisahkan pesanan yang gagal kirim / batal / sedang retur
    const delSt = String(ship?.delivery_status || '').toLowerCase();
    if (delSt === 'cancelled') continue;
    if (delSt === 'returned' || activeReturnOrderNos.has(orderNo)) {
      excludedReturnCount += 1;
      excludedReturnNet += estNet;
      continue;
    }

    // 4. Klasifikasi 3 tahap pipeline pencairan
    let stage: InTransitStageKey;
    if (delSt === 'pending_scan') {
      stage = 'perlu_dikirim';
    } else if (delSt === 'shipped') {
      stage = 'dikirim';
    } else if (delSt === 'delivered') {
      stage = 'menunggu_cair';
    } else {
      // Tidak ada baris shipment (mis. order sangat baru atau belum terscan):
      // <= 1 hari dianggap perlu_dikirim, 2-5 hari dianggap dikirim, >5 hari menunggu_cair
      const ageFallback = daysBetweenYmd(o.order_date, todayWib);
      if (ageFallback <= 1) stage = 'perlu_dikirim';
      else if (ageFallback <= 5) stage = 'dikirim';
      else stage = 'menunggu_cair';
    }

    const noteUpper = String(ship?.order_note || '').toUpperCase();
    const isCod = noteUpper.includes('COD') && !noteUpper.includes('NON-COD');
    const ageDays = daysBetweenYmd(ship?.shipped_at ? ship.shipped_at.slice(0, 10) : o.order_date, todayWib);
    const storeName = String(o.store_name || '').trim() || channelDisplayLabel(ch);

    totalOrders += 1;
    totalGross += gross;
    totalEstFee += estFee;
    totalEstNet += estNet;

    if (isCod) {
      codOrders += 1;
      codNet += estNet;
    } else {
      nonCodOrders += 1;
      nonCodNet += estNet;
    }

    const stBucket = stages[stage];
    stBucket.count += 1;
    stBucket.gross_amount += gross;
    stBucket.est_net_cair += estNet;
    if (isCod) {
      stBucket.cod_count += 1;
      stBucket.cod_net += estNet;
    } else {
      stBucket.non_cod_count += 1;
      stBucket.non_cod_net += estNet;
    }

    if (ageDays <= 3) {
      aging.d0_3.count += 1;
      aging.d0_3.est_net_cair += estNet;
    } else if (ageDays <= 7) {
      aging.d4_7.count += 1;
      aging.d4_7.est_net_cair += estNet;
    } else {
      aging.over_7.count += 1;
      aging.over_7.est_net_cair += estNet;
    }

    let chAgg = channelMap.get(ch);
    if (!chAgg) {
      chAgg = {
        channel: ch,
        label: channelDisplayLabel(ch),
        count: 0,
        gross_amount: 0,
        est_net_cair: 0,
        perlu_dikirim_count: 0,
        perlu_dikirim_net: 0,
        dikirim_count: 0,
        dikirim_net: 0,
        menunggu_cair_count: 0,
        menunggu_cair_net: 0,
      };
      channelMap.set(ch, chAgg);
    }
    chAgg.count += 1;
    chAgg.gross_amount += gross;
    chAgg.est_net_cair += estNet;
    if (stage === 'perlu_dikirim') {
      chAgg.perlu_dikirim_count += 1;
      chAgg.perlu_dikirim_net += estNet;
    } else if (stage === 'dikirim') {
      chAgg.dikirim_count += 1;
      chAgg.dikirim_net += estNet;
    } else {
      chAgg.menunggu_cair_count += 1;
      chAgg.menunggu_cair_net += estNet;
    }

    const sKey = `${ch}|${storeName}`;
    let stAgg = storeMap.get(sKey);
    if (!stAgg) {
      stAgg = {
        channel: ch,
        store_name: storeName,
        count: 0,
        gross_amount: 0,
        est_net_cair: 0,
        perlu_dikirim_net: 0,
        dikirim_net: 0,
        menunggu_cair_net: 0,
      };
      storeMap.set(sKey, stAgg);
    }
    stAgg.count += 1;
    stAgg.gross_amount += gross;
    stAgg.est_net_cair += estNet;
    if (stage === 'perlu_dikirim') stAgg.perlu_dikirim_net += estNet;
    else if (stage === 'dikirim') stAgg.dikirim_net += estNet;
    else stAgg.menunggu_cair_net += estNet;

    if (includeOrders && ordersList.length < maxOrdersList) {
      ordersList.push({
        order_no: orderNo,
        tracking_no: ship?.tracking_no ? String(ship.tracking_no) : null,
        channel: ch,
        store_name: storeName,
        order_date: o.order_date,
        stage,
        stage_label: stageDisplayLabel(stage),
        courier: ship?.courier ? String(ship.courier) : 'Belum Pickup',
        is_cod: isCod,
        days_age: ageDays,
        gross_amount: Math.round(gross),
        est_fee: Math.round(estFee),
        est_net_cair: Math.round(estNet),
        customer_name: o.customer_name || null,
      });
    }
  }

  const roundStage = (s: InTransitStageSummary): InTransitStageSummary => ({
    ...s,
    gross_amount: Math.round(s.gross_amount),
    est_net_cair: Math.round(s.est_net_cair),
    cod_net: Math.round(s.cod_net),
    non_cod_net: Math.round(s.non_cod_net),
  });

  const byChannel = Array.from(channelMap.values())
    .map((c) => ({
      ...c,
      gross_amount: Math.round(c.gross_amount),
      est_net_cair: Math.round(c.est_net_cair),
      perlu_dikirim_net: Math.round(c.perlu_dikirim_net),
      dikirim_net: Math.round(c.dikirim_net),
      menunggu_cair_net: Math.round(c.menunggu_cair_net),
    }))
    .sort((a, b) => b.est_net_cair - a.est_net_cair);

  const byStore = Array.from(storeMap.values())
    .map((s) => ({
      ...s,
      gross_amount: Math.round(s.gross_amount),
      est_net_cair: Math.round(s.est_net_cair),
      perlu_dikirim_net: Math.round(s.perlu_dikirim_net),
      dikirim_net: Math.round(s.dikirim_net),
      menunggu_cair_net: Math.round(s.menunggu_cair_net),
    }))
    .sort((a, b) => b.est_net_cair - a.est_net_cair);

  return {
    as_of: new Date().toISOString(),
    window_days: windowDays,
    total_orders: totalOrders,
    total_gross: Math.round(totalGross),
    total_est_fee: Math.round(totalEstFee),
    total_est_net_cair: Math.round(totalEstNet),
    cod_orders: codOrders,
    cod_est_net_cair: Math.round(codNet),
    non_cod_orders: nonCodOrders,
    non_cod_est_net_cair: Math.round(nonCodNet),
    stages: {
      perlu_dikirim: roundStage(stages.perlu_dikirim),
      dikirim: roundStage(stages.dikirim),
      menunggu_cair: roundStage(stages.menunggu_cair),
    },
    aging: {
      d0_3: { count: aging.d0_3.count, est_net_cair: Math.round(aging.d0_3.est_net_cair) },
      d4_7: { count: aging.d4_7.count, est_net_cair: Math.round(aging.d4_7.est_net_cair) },
      over_7: { count: aging.over_7.count, est_net_cair: Math.round(aging.over_7.est_net_cair) },
    },
    by_channel: byChannel,
    by_store: byStore,
    excluded_return_count: excludedReturnCount,
    excluded_return_net: Math.round(excludedReturnNet),
    live_released_filtered_count: liveReleasedFilteredCount,
    ...(includeOrders ? { orders: ordersList } : {}),
  };
}
