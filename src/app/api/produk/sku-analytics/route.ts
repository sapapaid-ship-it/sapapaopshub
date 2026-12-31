import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { getOrComputePersistentCache } from '@/lib/persistent-cache';
import { getTodayDateWIB } from '@/lib/format';
import {
  buildEstimatedOrderFeeBreakdown,
  ChannelFeeSettingRow,
  decodeOrderNotesWithFees,
} from '@/lib/marketplace-fees';
import { DEFAULT_OPS_PACKING_PER_PCS } from '@/lib/margin';
import { allocateOrderAdsCost } from '@/lib/daily-extra-ads';
import { applyAdsPpn } from '@/lib/ads-tax';

export const maxDuration = 60;

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

interface OrderRow {
  id: string;
  order_no: string;
  channel: string;
  order_date: string;
  status: string;
  gross_amount: number;
  admin_fee: number;
  net_amount: number;
  total_hpp: number;
  notes: string | null;
}

interface OrderItemRow {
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

interface VariantRow {
  id: string;
  product_id: string;
  sku: string;
  color: string | null;
  size: string | null;
  hpp: number;
  harga_jual_tiktok: number | null;
  harga_fix: number | null;
  stock_qty: number;
  products:
    | { name?: string; category?: string; is_active?: boolean | null }
    | Array<{ name?: string; category?: string; is_active?: boolean | null }>
    | null;
}

interface ReturnRow {
  id: string;
  order_no: string | null;
  channel: string;
  sku: string;
  qty: number;
  refund_amount: number | null;
  status: string;
  return_kind: string | null;
  created_at: string;
}

export type SkuHealthTag =
  | 'star'
  | 'high_return'
  | 'thin_margin'
  | 'urgent_po'
  | 'missing_hpp'
  | 'slow_moving';

export interface SkuAnalyticsItem {
  key: string;
  variant_id: string | null;
  product_id: string | null;
  sku: string;
  product_name: string;
  category: string;
  color: string;
  size: string;
  stock_qty: number;
  hpp_unit: number;
  live_price: number;
  qty_sold: number;
  order_count: number;
  omzet: number;
  marketplace_fees: number;
  total_hpp: number;
  ops_packing_cost: number;
  ads_cost: number;
  net_settlement: number;
  net_profit_after_ads: number;
  net_margin_pct: number;
  profit_per_pcs: number;
  return_count: number;
  return_qty: number;
  return_value: number;
  return_rate_pct: number;
  net_profit_after_returns: number;
  avg_daily_qty: number;
  days_of_stock: number;
  suggested_po_qty: number;
  tags: SkuHealthTag[];
}

export async function GET(req: NextRequest) {
  const { errorResponse } = await requireRole(['owner', 'viewer']);
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      summary: {
        period_label: '30 Hari',
        active_trading_days: 0,
        total_skus_catalog: 0,
        total_skus_sold: 0,
        total_qty_sold: 0,
        total_omzet: 0,
        total_marketplace_fees: 0,
        total_hpp: 0,
        total_ads: 0,
        total_return_value: 0,
        total_net_profit_after_ads: 0,
        avg_margin_pct: 0,
        star_skus_count: 0,
        high_return_skus_count: 0,
        thin_margin_skus_count: 0,
        urgent_po_skus_count: 0,
        missing_hpp_sold_count: 0,
      },
      top_profit_skus: [],
      top_return_risk_skus: [],
      urgent_restock_skus: [],
      items: [],
    });
  }

  const sp = req.nextUrl.searchParams;
  const daysParam = (sp.get('days') || '30').toLowerCase();
  const channelFilter = (sp.get('channel') || 'all').toLowerCase();
  const todayWib = getTodayDateWIB();
  const daysNum =
    daysParam === 'all' ? 0 : Math.min(180, Math.max(1, Number(daysParam) || 30));
  const startDate = daysNum > 0 ? shiftDateYmd(todayWib, -(daysNum - 1)) : '';

  const payload = await getOrComputePersistentCache(
    supabase,
    `produk:sku-analytics:${daysParam}:${channelFilter}`,
    async () => {
      const [ordersRes, variantsRes, returnsRes, feeRes, adsRes] = await Promise.all([
        fetchAllRows<OrderRow & { order_items?: OrderItemRow[] | null }>(
          (from, to) => {
            let q = supabase
              .from('orders')
              .select(
                'id, order_no, channel, order_date, status, gross_amount, admin_fee, net_amount, total_hpp, notes, order_items(id, order_id, variant_id, sku, product_name, qty, unit_price, unit_hpp, subtotal)'
              )
              .not('status', 'in', '("cancelled","returned")')
              .order('order_date', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to);
            if (startDate) q = q.gte('order_date', startDate);
            if (channelFilter !== 'all') q = q.eq('channel', channelFilter);
            return q;
          },
          { pageSize: 1000, maxRows: 50000, concurrency: 4 }
        ),
        fetchAllRows<VariantRow & { harga_jual_shopee?: number | null }>(
          (from, to) =>
            supabase
              .from('product_variants')
              .select('id, product_id, sku, color, size, hpp, harga_jual_tiktok, harga_jual_shopee, harga_fix, stock_qty, products(name, category, is_active)')
              .order('id', { ascending: true })
              .range(from, to),
          { pageSize: 1000, maxRows: 5000, initialParallel: true }
        ),
        fetchAllRows<ReturnRow>(
          (from, to) => {
            let q = supabase
              .from('returns')
              .select('id, order_no, channel, sku, qty, refund_amount, status, return_kind, created_at')
              .neq('status', 'rejected')
              .order('id', { ascending: false })
              .range(from, to);
            if (startDate) q = q.gte('created_at', `${startDate}T00:00:00+07:00`);
            if (channelFilter !== 'all') q = q.eq('channel', channelFilter);
            return q;
          },
          { pageSize: 1000, maxRows: 15000, initialParallel: true }
        ),
        supabase.from('marketplace_fee_settings').select('*'),
        fetchAllRows<{
          ad_date?: string;
          platform?: string;
          spend_amount?: number;
          settlement_batch_key?: string | null;
        }>(
          (from, to) => {
            let q = supabase
              .from('ad_spends')
              .select('id, ad_date, platform, spend_amount, settlement_batch_key')
              .order('ad_date', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to);
            if (startDate) q = q.gte('ad_date', shiftDateYmd(startDate, -7));
            return q;
          },
          { pageSize: 1000, maxRows: 5000, concurrency: 3 }
        ),
      ]);

      const orders = ordersRes.data ?? [];
      const variants = variantsRes.data ?? [];
      const returns = returnsRes.data ?? [];

      const orderItems: OrderItemRow[] = [];
      for (const o of orders) {
        if (Array.isArray(o.order_items) && o.order_items.length > 0) {
          for (const it of o.order_items) {
            orderItems.push({ ...it, order_id: it.order_id || o.id });
          }
        }
      }

  const feeSettingByChannel = new Map<string, ChannelFeeSettingRow>();
  for (const fs of (feeRes.data ?? []) as ChannelFeeSettingRow[]) {
    feeSettingByChannel.set(String(fs.channel).toLowerCase(), fs);
  }

  // Bangun rasio Ads harian & rolling channel (anti double-count GMV Max + guard omzet pagi hari)
  const adsTotalByChanDate = new Map<string, number>();
  const adsExtraByChanDate = new Map<string, number>();
  const adsTotalByChannel = new Map<string, number>();
  const adsExtraByChannel = new Map<string, number>();
  const datesWithAdsByChan = new Map<string, Set<string>>();

  for (const a of (adsRes.data ?? []) as Array<{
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
    const isGmv = String(a.settlement_batch_key || '').startsWith('tiktok_gmv_max_');
    adsTotalByChannel.set(ch, (adsTotalByChannel.get(ch) || 0) + amt);
    if (!isGmv) adsExtraByChannel.set(ch, (adsExtraByChannel.get(ch) || 0) + amt);
    if (dt) {
      const k = `${ch}|${dt}`;
      adsTotalByChanDate.set(k, (adsTotalByChanDate.get(k) || 0) + amt);
      if (!isGmv) adsExtraByChanDate.set(k, (adsExtraByChanDate.get(k) || 0) + amt);
      if (!datesWithAdsByChan.has(ch)) datesWithAdsByChan.set(ch, new Set());
      datesWithAdsByChan.get(ch)!.add(dt);
    }
  }

  const omzetByChanDate = new Map<string, number>();
  const omzetByChannel = new Map<string, number>();
  const orderCountByDate = new Map<string, number>();
  for (const o of orders) {
    const ch = String(o.channel || 'tiktok').toLowerCase();
    const g = Number(o.gross_amount || 0);
    if (o.order_date) {
      omzetByChanDate.set(`${ch}|${o.order_date}`, (omzetByChanDate.get(`${ch}|${o.order_date}`) || 0) + g);
      orderCountByDate.set(o.order_date, (orderCountByDate.get(o.order_date) || 0) + 1);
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
      omzetByChannel.set(ch, sumFullOmz);
      adsTotalByChannel.set(ch, sumFullAds);
      adsExtraByChannel.set(ch, sumFullExtra);
    } else {
      let fallbackOmz = 0;
      for (const dt of dtSet) fallbackOmz += omzetByChanDate.get(`${ch}|${dt}`) || 0;
      omzetByChannel.set(ch, fallbackOmz);
    }
  }

  // Hitung hari jualan aktif yang benar-benar penuh (>= 50 order, atau minimal 1 hari jika masih awal)
  // agar kecepatan jual/hari (`avg_daily_qty`) & prediksi habis stok (`days_of_stock`) akurat secara operasional!
  const fullVolumeDays = Array.from(orderCountByDate.values()).filter((cnt) => cnt >= 50).length;
  const activeTradingDays = Math.max(
    1,
    fullVolumeDays > 0 ? fullVolumeDays : orderCountByDate.size
  );

  // Indeks master varian
  const varById = new Map<string, VariantRow>();
  const varBySkuUpper = new Map<string, VariantRow>();
  const getProdMeta = (v: VariantRow) => {
    const p = Array.isArray(v.products) ? v.products[0] : v.products;
    return {
      name: String(p?.name || v.sku),
      category: String(p?.category || 'Fashion'),
      isActive: p?.is_active !== false,
    };
  };

  interface SkuBucket {
    key: string;
    variant_id: string | null;
    product_id: string | null;
    is_active: boolean;
    sku: string;
    product_name: string;
    category: string;
    color: string;
    size: string;
    stock_qty: number;
    hpp_unit: number;
    live_price: number;
    qty_sold: number;
    order_ids: Set<string>;
    omzet: number;
    marketplace_fees: number;
    total_hpp: number;
    ops_packing_cost: number;
    ads_cost: number;
    extra_ads_deducted: number;
    net_settlement: number;
    return_count: number;
    return_qty: number;
    return_value: number;
  }

  const buckets = new Map<string, SkuBucket>();
  for (const v of variants) {
    varById.set(v.id, v);
    varBySkuUpper.set(String(v.sku || '').trim().toUpperCase(), v);
    const meta = getProdMeta(v);
    buckets.set(`v:${v.id}`, {
      key: `v:${v.id}`,
      variant_id: v.id,
      product_id: v.product_id,
      is_active: meta.isActive,
      sku: v.sku,
      product_name: meta.name,
      category: meta.category,
      color: v.color || '-',
      size: v.size || '-',
      stock_qty: Number(v.stock_qty || 0),
      hpp_unit: Number(v.hpp || 0),
      live_price:
        channelFilter === 'shopee'
          ? Number(v.harga_jual_shopee || v.harga_fix || v.harga_jual_tiktok || 0)
          : Number(v.harga_jual_tiktok || v.harga_jual_shopee || v.harga_fix || 0),
      qty_sold: 0,
      order_ids: new Set(),
      omzet: 0,
      marketplace_fees: 0,
      total_hpp: 0,
      ops_packing_cost: 0,
      ads_cost: 0,
      extra_ads_deducted: 0,
      net_settlement: 0,
      return_count: 0,
      return_qty: 0,
      return_value: 0,
    });
  }

  const ensureFallbackBucket = (skuRaw: string, prodName: string | null, unitHpp: number) => {
    const cleanSku = String(skuRaw || 'UNKNOWN').trim();
    const k = `s:${cleanSku.toUpperCase()}`;
    let b = buckets.get(k);
    if (!b) {
      b = {
        key: k,
        variant_id: null,
        product_id: null,
        is_active: true,
        sku: cleanSku,
        product_name: prodName || cleanSku,
        category: 'Lainnya',
        color: '-',
        size: '-',
        stock_qty: 0,
        hpp_unit: unitHpp,
        live_price: 0,
        qty_sold: 0,
        order_ids: new Set(),
        omzet: 0,
        marketplace_fees: 0,
        total_hpp: 0,
        ops_packing_cost: 0,
        ads_cost: 0,
        extra_ads_deducted: 0,
        net_settlement: 0,
        return_count: 0,
        return_qty: 0,
        return_value: 0,
      };
      buckets.set(k, b);
    }
    return b;
  };

  // Kelompokkan order_items berdasarkan order_id
  const itemsByOrderId = new Map<string, OrderItemRow[]>();
  for (const it of orderItems) {
    if (!itemsByOrderId.has(it.order_id)) itemsByOrderId.set(it.order_id, []);
    itemsByOrderId.get(it.order_id)!.push(it);
  }

  const orderByNo = new Map<string, OrderRow>();
  for (const o of orders) {
    orderByNo.set(o.order_no.trim(), o);
    const oItems = itemsByOrderId.get(o.id) ?? [];
    if (oItems.length === 0) continue;

    const ch = String(o.channel || 'tiktok').toLowerCase();
    const gross = Number(o.gross_amount || 0);
    const dec = decodeOrderNotesWithFees(o.notes, ch);
    const fb =
      dec.breakdown ||
      buildEstimatedOrderFeeBreakdown({
        channel: ch,
        sellerRevenue: gross,
        feeSetting: feeSettingByChannel.get(ch) ?? null,
      });

    const adsAlloc = allocateOrderAdsCost({
      channel: ch,
      orderDate: o.order_date,
      grossAmount: gross,
      isDeadOrder: false,
      actualGmvMaxAds: ch === 'tiktok' ? Number(fb.gmv_max_ads_fee || 0) : 0,
      dayTotalAds: adsTotalByChanDate.get(`${ch}|${o.order_date}`) || 0,
      dayExtraAds: adsExtraByChanDate.get(`${ch}|${o.order_date}`) || 0,
      dayOmzet: omzetByChanDate.get(`${ch}|${o.order_date}`) || 0,
      rollingChannelAds: adsTotalByChannel.get(ch) || 0,
      rollingChannelExtraAds: adsExtraByChannel.get(ch) || 0,
      rollingChannelOmzet: omzetByChannel.get(ch) || 0,
    });

    const sumItemWeights = oItems.reduce((s, it) => {
      const w = Number(it.subtotal || 0) || Number(it.unit_price || 0) * Math.max(1, Number(it.qty || 1));
      return s + Math.max(1, w);
    }, 0);

    for (const it of oItems) {
      const qty = Math.max(1, Number(it.qty || 1));
      const rawWeight =
        Number(it.subtotal || 0) || Number(it.unit_price || 0) * qty;
      const share = sumItemWeights > 0 ? Math.max(1, rawWeight) / sumItemWeights : 1 / oItems.length;

      let bucket: SkuBucket | undefined;
      if (it.variant_id && buckets.has(`v:${it.variant_id}`)) {
        bucket = buckets.get(`v:${it.variant_id}`);
      } else {
        const hitVar = varBySkuUpper.get(String(it.sku || '').trim().toUpperCase());
        if (hitVar && buckets.has(`v:${hitVar.id}`)) {
          bucket = buckets.get(`v:${hitVar.id}`);
        } else {
          bucket = ensureFallbackBucket(it.sku, it.product_name, Number(it.unit_hpp || 0));
        }
      }
      if (!bucket) continue;

      const itemOmzet = gross * share;
      const itemFees = fb.total_fees * share;
      const itemNetSettlement = fb.net_settlement * share;
      const itemAdsCost = adsAlloc.ads_cost * share;
      const itemExtraAds = adsAlloc.extra_ads_deduct_from_net * share;
      const itemHpp =
        Number(it.unit_hpp || 0) > 0
          ? Number(it.unit_hpp) * qty
          : bucket.hpp_unit * qty;
      const feeRowForCh = feeSettingByChannel.get(ch);
      const opsPackUnit = feeRowForCh
        ? Math.max(0, Number(feeRowForCh.ops_packing_cost ?? 0))
        : DEFAULT_OPS_PACKING_PER_PCS;
      const itemOpsPacking = qty * opsPackUnit;

      bucket.qty_sold += qty;
      bucket.order_ids.add(o.id);
      bucket.omzet += itemOmzet;
      bucket.marketplace_fees += itemFees;
      bucket.net_settlement += itemNetSettlement;
      bucket.ads_cost += itemAdsCost;
      bucket.extra_ads_deducted += itemExtraAds;
      bucket.total_hpp += itemHpp;
      bucket.ops_packing_cost += itemOpsPacking;
    }
  }

  // Petakan retur & RTS ke bucket SKU yang tepat (pakai order_items asli jika retur hanya punya order_no, atau sku langsung)
  for (const r of returns) {
    const qty = Math.max(1, Number(r.qty || 1));
    const val = Number(r.refund_amount || 0);
    let bucket: SkuBucket | undefined;

    const hitVar = varBySkuUpper.get(String(r.sku || '').trim().toUpperCase());
    if (hitVar && buckets.has(`v:${hitVar.id}`)) {
      bucket = buckets.get(`v:${hitVar.id}`);
    } else if (r.order_no) {
      const ord = orderByNo.get(r.order_no.trim());
      const ordItems = ord ? itemsByOrderId.get(ord.id) ?? [] : [];
      if (ordItems.length > 0) {
        const firstIt = ordItems[0];
        if (firstIt.variant_id && buckets.has(`v:${firstIt.variant_id}`)) {
          bucket = buckets.get(`v:${firstIt.variant_id}`);
        } else {
          const fv = varBySkuUpper.get(String(firstIt.sku || '').trim().toUpperCase());
          if (fv) bucket = buckets.get(`v:${fv.id}`);
        }
      }
    }

    if (bucket) {
      bucket.return_count += 1;
      bucket.return_qty += qty;
      bucket.return_value += val;
    }
  }

  // Hitung metrik akhir + klasifikasi kesehatan SKU + prediksi PO Konveksi
  const items: SkuAnalyticsItem[] = [];
  let totalQtySold = 0;
  let totalOmzet = 0;
  let totalFees = 0;
  let totalHpp = 0;
  let totalOpsPacking = 0;
  let totalAds = 0;
  let totalReturnValue = 0;
  let totalNetProfitAfterAds = 0;
  let starCount = 0;
  let highReturnCount = 0;
  let thinMarginCount = 0;
  let urgentPoCount = 0;
  let missingHppSoldCount = 0;

  for (const b of buckets.values()) {
    const omzet = Math.round(b.omzet);
    const fees = Math.round(b.marketplace_fees);
    const netSett = Math.round(b.net_settlement);
    const hpp = Math.round(b.total_hpp);
    const opsPacking = Math.round(b.ops_packing_cost);
    const ads = Math.round(b.ads_cost);
    const extraAds = Math.round(b.extra_ads_deducted);
    const netProfitAfterAds = netSett - hpp - opsPacking - extraAds;
    const netMarginPct = omzet > 0 ? Number(((netProfitAfterAds / omzet) * 100).toFixed(1)) : 0;
    const profitPerPcs = b.qty_sold > 0 ? Math.round(netProfitAfterAds / b.qty_sold) : 0;
    const returnRatePct =
      b.qty_sold > 0 ? Number(((b.return_qty / b.qty_sold) * 100).toFixed(1)) : 0;
    const netProfitAfterReturns = netProfitAfterAds - Math.round(b.return_value);

    const avgDailyQty =
      b.qty_sold > 0 ? Number((b.qty_sold / activeTradingDays).toFixed(2)) : 0;
    const daysOfStock =
      avgDailyQty > 0 ? Math.floor(b.stock_qty / avgDailyQty) : b.stock_qty > 0 ? 999 : 0;

    // Saran PO Konveksi: HANYA untuk produk aktif/live (produk arsip tidak disarankan PO!)
    let suggestedPoQty = 0;
    if (b.is_active && avgDailyQty >= 0.4 && daysOfStock <= 14) {
      const rawNeed = Math.max(0, Math.ceil(avgDailyQty * 21) - b.stock_qty);
      suggestedPoQty = rawNeed > 0 ? Math.max(12, Math.ceil(rawNeed / 12) * 12) : 0;
    }

    const tags: SkuHealthTag[] = [];
    if (b.qty_sold >= 5 && netProfitAfterAds >= 200_000 && netMarginPct >= 15) {
      tags.push('star');
      starCount += 1;
    }
    if (b.return_count >= 2 && returnRatePct >= 8) {
      tags.push('high_return');
      highReturnCount += 1;
    }
    if (b.qty_sold >= 3 && netMarginPct < 8) {
      tags.push('thin_margin');
      thinMarginCount += 1;
    }
    if (b.is_active && avgDailyQty >= 0.4 && daysOfStock <= 14) {
      tags.push('urgent_po');
      urgentPoCount += 1;
    }
    if (b.qty_sold > 0 && b.hpp_unit <= 0) {
      tags.push('missing_hpp');
      missingHppSoldCount += 1;
    }
    if (b.is_active && b.qty_sold === 0 && b.stock_qty >= 100) {
      tags.push('slow_moving');
    }

    // Hanya tampilkan SKU yang punya penjualan, retur, atau produk live berstok signifikan
    if (b.qty_sold === 0 && b.return_count === 0 && (!b.is_active || b.stock_qty < 50)) continue;

    if (b.qty_sold > 0) {
      totalQtySold += b.qty_sold;
      totalOmzet += omzet;
      totalFees += fees;
      totalHpp += hpp;
      totalOpsPacking += opsPacking;
      totalAds += ads;
      totalNetProfitAfterAds += netProfitAfterAds;
    }
    totalReturnValue += Math.round(b.return_value);

    items.push({
      key: b.key,
      variant_id: b.variant_id,
      product_id: b.product_id,
      sku: b.sku,
      product_name: b.product_name,
      category: b.category,
      color: b.color,
      size: b.size,
      stock_qty: b.stock_qty,
      hpp_unit: b.hpp_unit,
      live_price: b.live_price,
      qty_sold: b.qty_sold,
      order_count: b.order_ids.size,
      omzet,
      marketplace_fees: fees,
      total_hpp: hpp,
      ops_packing_cost: opsPacking,
      ads_cost: ads,
      net_settlement: netSett,
      net_profit_after_ads: netProfitAfterAds,
      net_margin_pct: netMarginPct,
      profit_per_pcs: profitPerPcs,
      return_count: b.return_count,
      return_qty: b.return_qty,
      return_value: Math.round(b.return_value),
      return_rate_pct: returnRatePct,
      net_profit_after_returns: netProfitAfterReturns,
      avg_daily_qty: avgDailyQty,
      days_of_stock: daysOfStock,
      suggested_po_qty: suggestedPoQty,
      tags,
    });
  }

  items.sort((a, b) => b.net_profit_after_ads - a.net_profit_after_ads || b.qty_sold - a.qty_sold);

  const soldItems = items.filter((i) => i.qty_sold > 0);
  const topProfitSkus = [...soldItems]
    .sort((a, b) => b.net_profit_after_ads - a.net_profit_after_ads)
    .slice(0, 5);
  const topReturnRiskSkus = [...soldItems]
    .filter((i) => i.return_count > 0 || i.net_margin_pct < 10)
    .sort(
      (a, b) =>
        b.return_count - a.return_count ||
        b.return_rate_pct - a.return_rate_pct ||
        a.net_margin_pct - b.net_margin_pct
    )
    .slice(0, 5);
  const urgentRestockSkus = [...soldItems]
    .filter((i) => i.tags.includes('urgent_po') || i.suggested_po_qty > 0)
    .sort((a, b) => a.days_of_stock - b.days_of_stock || b.avg_daily_qty - a.avg_daily_qty)
    .slice(0, 10);

  const activeCatalogCount = variants.filter((v) => getProdMeta(v).isActive).length;

      return {
        ok: true,
        summary: {
          period_label: daysNum > 0 ? `${daysNum} Hari Terakhir` : 'Semua Periode',
          active_trading_days: activeTradingDays,
          total_skus_catalog: activeCatalogCount,
          total_skus_sold: soldItems.length,
          total_qty_sold: totalQtySold,
          total_omzet: totalOmzet,
          total_marketplace_fees: totalFees,
          total_hpp: totalHpp,
          total_ops_packing: totalOpsPacking,
          total_ads: totalAds,
          total_return_value: totalReturnValue,
          total_net_profit_after_ads: totalNetProfitAfterAds,
          avg_margin_pct:
            totalOmzet > 0
              ? Number(((totalNetProfitAfterAds / totalOmzet) * 100).toFixed(1))
              : 0,
          star_skus_count: starCount,
          high_return_skus_count: highReturnCount,
          thin_margin_skus_count: thinMarginCount,
          urgent_po_skus_count: urgentPoCount,
          missing_hpp_sold_count: missingHppSoldCount,
        },
        top_profit_skus: topProfitSkus,
        top_return_risk_skus: topReturnRiskSkus,
        urgent_restock_skus: urgentRestockSkus,
        items,
      };
    }
  );

  return NextResponse.json(payload, {
    headers: { 'Cache-Control': 'private, max-age=30, stale-while-revalidate=120' },
  });
}
