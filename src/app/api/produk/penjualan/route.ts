import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { getOrComputePersistentCache } from '@/lib/persistent-cache';
import { requireRole } from '@/lib/auth';
import { DEMO_VARIANTS } from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import { Channel } from '@/lib/types';
import { DEFAULT_OPS_PACKING_PER_PCS } from '@/lib/margin';
import { decodeOrderNotesWithFees } from '@/lib/marketplace-fees';

export const maxDuration = 60;

function isValidDateStr(v: string | null): v is string {
  return Boolean(v && /^\d{4}-\d{2}-\d{2}$/.test(v));
}

function getDaysAgoWIB(todayStr: string, days: number): string {
  const dt = new Date(`${todayStr}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() - days);
  return dt.toISOString().slice(0, 10);
}

const DEFAULT_STORES = ['SAPAPA GROUP', 'TikTok SAPAPA', 'SAPAPA.ID', 'By.Fanna', 'Fanna.Official', 'Lazada Fanna'];

export interface ProductSalesVariantRow {
  sku: string;
  color: string;
  size: string;
  qty: number;
  omzet_kotor: number;
  estimasi_profit: number;
  current_stock: number;
  return_qty: number;
}

export interface ProductSalesRow {
  key: string;
  product_name: string;
  sku: string;
  category: string;
  color: string;
  size: string;
  variant_count: number;
  total_orders: number;
  total_qty: number;
  omzet_kotor: number;
  est_admin_fee: number;
  dana_bersih: number;
  total_hpp: number;
  estimasi_profit: number;
  margin_pct: number;
  avg_price: number;
  qty_shopee: number;
  qty_tiktok: number;
  qty_lazada: number;
  qty_reseller: number;
  omzet_shopee: number;
  omzet_tiktok: number;
  omzet_lazada: number;
  omzet_reseller: number;
  return_qty: number;
  return_rate_pct: number;
  current_stock: number;
  omzet_share_pct: number;
  variants_breakdown: ProductSalesVariantRow[];
}

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;

  const today = getTodayDateWIB();
  const { searchParams } = new URL(req.url);
  const startParam = searchParams.get('start_date');
  const endParam = searchParams.get('end_date');
  const channelFilter = (searchParams.get('channel') || 'all').trim().toLowerCase();
  const storeFilter = (searchParams.get('store') || 'all').trim();
  const groupBy = (searchParams.get('group_by') || 'product').trim().toLowerCase() === 'sku'
    ? 'sku'
    : 'product';

  let startDate = isValidDateStr(startParam) ? startParam : getDaysAgoWIB(today, 29);
  let endDate = isValidDateStr(endParam) ? endParam : today;
  if (startDate > endDate) {
    const tmp = startDate;
    startDate = endDate;
    endDate = tmp;
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    // Mode Demo: simulasi data penjualan dari katalog DEMO_VARIANTS
    const demoRows: ProductSalesRow[] = DEMO_VARIANTS.map((v, idx) => {
      const qtyShopee = 18 - idx * 2 > 0 ? 18 - idx * 2 : 4;
      const qtyTiktok = 14 - idx > 0 ? 14 - idx : 3;
      const qtyLazada = idx % 2 === 0 ? 3 : 1;
      const qtyReseller = idx % 3 === 0 ? 5 : 0;
      const totalQty = qtyShopee + qtyTiktok + qtyLazada + qtyReseller;
      const price = v.harga_jual_shopee ?? v.harga_fix;
      const omzet = totalQty * price;
      const adminFee = Math.round(omzet * 0.12);
      const danaBersih = omzet - adminFee;
      const totalHpp = totalQty * (v.hpp + (v.packing_cost ?? 0));
      const profit = danaBersih - totalHpp;
      const retQty = idx === 0 ? 2 : idx % 3 === 0 ? 1 : 0;
      return {
        key: groupBy === 'sku' ? v.sku : v.product_name,
        product_name: v.product_name,
        sku: v.sku,
        category: v.category,
        color: v.color,
        size: v.size,
        variant_count: 1,
        total_orders: Math.max(1, Math.round(totalQty * 0.85)),
        total_qty: totalQty,
        omzet_kotor: omzet,
        est_admin_fee: adminFee,
        dana_bersih: danaBersih,
        total_hpp: totalHpp,
        estimasi_profit: profit,
        margin_pct: omzet > 0 ? Number(((profit / omzet) * 100).toFixed(1)) : 0,
        avg_price: totalQty > 0 ? Math.round(omzet / totalQty) : 0,
        qty_shopee: qtyShopee,
        qty_tiktok: qtyTiktok,
        qty_lazada: qtyLazada,
        qty_reseller: qtyReseller,
        omzet_shopee: qtyShopee * price,
        omzet_tiktok: qtyTiktok * (v.harga_jual_tiktok ?? price),
        omzet_lazada: qtyLazada * (v.harga_jual_lazada ?? price),
        omzet_reseller: qtyReseller * v.harga_reseller,
        return_qty: retQty,
        return_rate_pct: totalQty > 0 ? Number(((retQty / totalQty) * 100).toFixed(1)) : 0,
        current_stock: v.stock_qty,
        omzet_share_pct: 0,
        variants_breakdown: [
          {
            sku: v.sku,
            color: v.color,
            size: v.size,
            qty: totalQty,
            omzet_kotor: omzet,
            estimasi_profit: profit,
            current_stock: v.stock_qty,
            return_qty: retQty,
          },
        ],
      };
    });

    const totalOmzet = demoRows.reduce((s, r) => s + r.omzet_kotor, 0);
    const totalQty = demoRows.reduce((s, r) => s + r.total_qty, 0);
    const totalProfit = demoRows.reduce((s, r) => s + r.estimasi_profit, 0);
    const totalHpp = demoRows.reduce((s, r) => s + r.total_hpp, 0);
    const totalAdmin = demoRows.reduce((s, r) => s + r.est_admin_fee, 0);
    const totalRet = demoRows.reduce((s, r) => s + r.return_qty, 0);
    for (const r of demoRows) {
      r.omzet_share_pct = totalOmzet > 0 ? Number(((r.omzet_kotor / totalOmzet) * 100).toFixed(1)) : 0;
    }
    demoRows.sort((a, b) => b.total_qty - a.total_qty);

    return NextResponse.json({
      ok: true,
      is_demo: true,
      start_date: startDate,
      end_date: endDate,
      channel: channelFilter,
      store: storeFilter,
      group_by: groupBy,
      stores: DEFAULT_STORES,
      summary: {
        total_products_sold: demoRows.length,
        total_orders: demoRows.reduce((s, r) => s + r.total_orders, 0),
        total_qty: totalQty,
        total_omzet: totalOmzet,
        total_admin_fee: totalAdmin,
        total_dana_bersih: totalOmzet - totalAdmin,
        total_hpp: totalHpp,
        total_profit: totalProfit,
        avg_margin_pct: totalOmzet > 0 ? Number(((totalProfit / totalOmzet) * 100).toFixed(1)) : 0,
        total_return_qty: totalRet,
        top_qty_product: demoRows[0]?.product_name ?? '-',
        top_profit_product:
          [...demoRows].sort((a, b) => b.estimasi_profit - a.estimasi_profit)[0]?.product_name ?? '-',
      },
      rows: demoRows,
    });
  }

  const cacheKey = `produk:penjualan:${startDate}:${endDate}:${channelFilter}:${storeFilter}:${groupBy}`;
  const computed = await getOrComputePersistentCache(supabase, cacheKey, async () => {
    // 1. Ambil seluruh product_variants, orders + embedded order_items, dan returns SECARA PARALEL PENUH (zero 260-chunk waterfall!)
    interface VariantLookup {
      id: string;
      product_id: string;
      sku: string;
      product_name: string;
      category: string;
      color: string;
      size: string;
      hpp: number;
      packing_cost: number;
      stock_qty: number;
    }

    interface RawOrderItem {
      order_id: string;
      variant_id: string | null;
      sku: string;
      product_name: string;
      qty: number;
      unit_price: number;
      unit_hpp: number;
      subtotal: number;
    }

    interface OrderMeta {
      id: string;
      order_no: string;
      channel: Channel;
      store_name: string | null;
      gross_amount: number;
      admin_fee: number;
      net_amount: number;
      total_hpp: number;
      notes?: string | null;
    }

    const [variantsRes, ordersRes, returnsRes, feeRes] = await Promise.all([
      fetchAllRows<Record<string, unknown>>(
        (from, to) =>
          supabase
            .from('product_variants')
            .select(
              'id, product_id, sku, color, size, hpp, packing_cost, stock_qty, products!inner(name, category)'
            )
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 5000, initialParallel: true }
      ),
      fetchAllRows<Record<string, unknown>>(
        (from, to) => {
          let q = supabase
            .from('orders')
            .select(
              'id, order_no, channel, store_name, gross_amount, admin_fee, net_amount, total_hpp, notes, order_items(variant_id, sku, product_name, qty, unit_price, unit_hpp, subtotal)'
            )
            .not('status', 'in', '("cancelled","returned")')
            .gte('order_date', startDate)
            .lte('order_date', endDate)
            .order('id', { ascending: true })
            .range(from, to);

          if (
            channelFilter !== 'all' &&
            ['shopee', 'tiktok', 'lazada', 'reseller'].includes(channelFilter)
          ) {
            q = q.eq('channel', channelFilter);
          }
          if (storeFilter !== '' && storeFilter !== 'all') {
            q = q.eq('store_name', storeFilter);
          }
          return q;
        },
        { pageSize: 1000, maxRows: 50000, initialParallel: true }
      ),
      fetchAllRows<Record<string, unknown>>(
        (from, to) => {
          let q = supabase
            .from('returns')
            .select('order_no, sku, variant_id, qty')
            .neq('status', 'rejected')
            .gte('created_at', `${startDate}T00:00:00+07:00`)
            .lte('created_at', `${endDate}T23:59:59.999+07:00`)
            .order('id', { ascending: true })
            .range(from, to);
          if (
            channelFilter !== 'all' &&
            ['shopee', 'tiktok', 'lazada', 'reseller'].includes(channelFilter)
          ) {
            q = q.eq('channel', channelFilter);
          }
          return q;
        },
        { pageSize: 1000, maxRows: 10000, initialParallel: true }
      ),
      supabase.from('marketplace_fee_settings').select('channel, ops_packing_cost'),
    ]);

    const opsPackByCh = new Map<string, number>();
    for (const f of ((feeRes?.data ?? []) as Array<{ channel?: string; ops_packing_cost?: number | null }>)) {
      if (f.channel) opsPackByCh.set(String(f.channel).toLowerCase(), Math.max(0, Number(f.ops_packing_cost ?? 0)));
    }

    if (variantsRes.error) {
      return { ok: false as const, error: variantsRes.error.message };
    }
    if (ordersRes.error) {
      return { ok: false as const, error: ordersRes.error.message };
    }

    const variantById = new Map<string, VariantLookup>();
    const variantBySku = new Map<string, VariantLookup>();
    const stockByProductName = new Map<string, number>();

    for (const raw of variantsRes.data ?? []) {
      const prod = raw.products as { name?: string; category?: string } | null;
      const pname = String(prod?.name || '-').trim();
      const lookup: VariantLookup = {
        id: String(raw.id),
        product_id: String(raw.product_id),
        sku: String(raw.sku || '').trim().toUpperCase(),
        product_name: pname,
        category: String(prod?.category || 'Fashion'),
        color: String(raw.color || '-'),
        size: String(raw.size || '-'),
        hpp: Number(raw.hpp || 0),
        packing_cost: Number(raw.packing_cost || 0),
        stock_qty: Number(raw.stock_qty || 0),
      };
      variantById.set(lookup.id, lookup);
      if (lookup.sku) variantBySku.set(lookup.sku, lookup);
      stockByProductName.set(
        pname.toLowerCase(),
        (stockByProductName.get(pname.toLowerCase()) || 0) + lookup.stock_qty
      );
    }

    const ordersList: OrderMeta[] = [];
    const storeSet = new Set<string>(DEFAULT_STORES);
    const itemsByOrderId = new Map<string, RawOrderItem[]>();
    const orderNoSet = new Set<string>();

    for (const o of ordersRes.data ?? []) {
      const oid = String(o.id);
      const ono = String(o.order_no || '');
      const sn = o.store_name ? String(o.store_name).trim() : null;
      if (sn) storeSet.add(sn);
      if (ono) orderNoSet.add(ono);
      ordersList.push({
        id: oid,
        order_no: ono,
        channel: String(o.channel || 'shopee') as Channel,
        store_name: sn,
        gross_amount: Number(o.gross_amount || 0),
        admin_fee: Number(o.admin_fee || 0),
        net_amount: Number(o.net_amount || 0),
        total_hpp: Number(o.total_hpp || 0),
        notes: typeof o.notes === 'string' ? o.notes : null,
      });

      const rawItems = Array.isArray(o.order_items)
        ? (o.order_items as Array<Record<string, unknown>>)
        : [];
      if (rawItems.length > 0) {
        const mappedItems: RawOrderItem[] = rawItems.map((raw) => ({
          order_id: oid,
          variant_id: raw.variant_id ? String(raw.variant_id) : null,
          sku: String(raw.sku || 'UNKNOWN').trim().toUpperCase(),
          product_name: String(raw.product_name || 'Produk Tanpa Nama').trim(),
          qty: Math.max(1, Number(raw.qty || 1)),
          unit_price: Number(raw.unit_price || 0),
          unit_hpp: Number(raw.unit_hpp || 0),
          subtotal: Number(raw.subtotal || 0),
        }));
        itemsByOrderId.set(oid, mappedItems);
      }
    }

    const returnQtyBySku = new Map<string, number>();
    const returnQtyByProduct = new Map<string, number>();
    for (const r of returnsRes.data ?? []) {
      const rOrdNo = String(r.order_no || '').trim();
      if (orderNoSet.size > 0 && rOrdNo && !orderNoSet.has(rOrdNo)) continue;
      const rSku = String(r.sku || '').trim().toUpperCase();
      const rQty = Math.max(1, Number(r.qty || 1));
      const matchedVar =
        (r.variant_id ? variantById.get(String(r.variant_id)) : undefined) ||
        (rSku ? variantBySku.get(rSku) : undefined);
      const canonSku = matchedVar?.sku || rSku;
      if (canonSku) {
        returnQtyBySku.set(canonSku, (returnQtyBySku.get(canonSku) || 0) + rQty);
      }
      if (matchedVar?.product_name) {
        const pk = matchedVar.product_name.toLowerCase();
        returnQtyByProduct.set(pk, (returnQtyByProduct.get(pk) || 0) + rQty);
      }
    }

    // 5. Agregasi penjualan per produk induk atau per SKU
  interface AggBucket {
    key: string;
    product_name: string;
    sku: string;
    category: string;
    color: string;
    size: string;
    orderSet: Set<string>;
    variantMap: Map<string, ProductSalesVariantRow>;
    total_qty: number;
    omzet_kotor: number;
    est_admin_fee: number;
    dana_bersih: number;
    total_hpp: number;
    estimasi_profit: number;
    qty_shopee: number;
    qty_tiktok: number;
    qty_lazada: number;
    qty_reseller: number;
    omzet_shopee: number;
    omzet_tiktok: number;
    omzet_lazada: number;
    omzet_reseller: number;
    current_stock: number;
  }

  const buckets = new Map<string, AggBucket>();

  for (const ord of ordersList) {
    const items = itemsByOrderId.get(ord.id) ?? [];
    if (items.length === 0) continue;

    // Hitung total subtotal item untuk alokasi proporsional biaya admin & net_amount order
    const rawSubtotals = items.map((it) =>
      it.subtotal > 0 ? it.subtotal : it.unit_price * it.qty
    );
    const sumRawSubtotal = rawSubtotals.reduce((s, v) => s + v, 0);
    const totalOrderQty = items.reduce((s, it) => s + it.qty, 0);

    for (let i = 0; i < items.length; i++) {
      const it = items[i];
      const matchedVar =
        (it.variant_id ? variantById.get(it.variant_id) : undefined) ||
        variantBySku.get(it.sku);

      const canonProductName = matchedVar?.product_name || it.product_name || it.sku;
      const canonSku = matchedVar?.sku || it.sku;
      const category = matchedVar?.category || 'Fashion';
      const color = matchedVar?.color || '-';
      const size = matchedVar?.size || '-';

      const weight =
        sumRawSubtotal > 0
          ? rawSubtotals[i] / sumRawSubtotal
          : totalOrderQty > 0
            ? it.qty / totalOrderQty
            : 1 / items.length;

      const chLower = String(ord.channel || '').toLowerCase();
      const gmvMaxOrder =
        chLower === 'tiktok'
          ? Number(decodeOrderNotesWithFees(ord.notes, chLower).breakdown?.gmv_max_ads_fee || 0)
          : 0;
      const ordAdminExGmv = Math.max(0, ord.admin_fee - gmvMaxOrder);
      const ordNetExGmv = ord.net_amount + gmvMaxOrder;
      const itemGross =
        ord.gross_amount > 0 ? ord.gross_amount * weight : rawSubtotals[i];
      const itemAdmin = ordAdminExGmv * weight;
      const itemNet =
        ord.net_amount > 0 ? ordNetExGmv * weight : itemGross - itemAdmin;

      const effectiveUnitHpp =
        it.unit_hpp > 0
          ? it.unit_hpp
          : matchedVar
            ? matchedVar.hpp
            : 0;
      const itemHpp =
        effectiveUnitHpp > 0
          ? effectiveUnitHpp * it.qty
          : ord.total_hpp * weight;
      const opsPackUnit = opsPackByCh.has(chLower)
        ? opsPackByCh.get(chLower)!
        : DEFAULT_OPS_PACKING_PER_PCS;
      const itemOpsPacking = opsPackUnit * it.qty;
      const itemProfit = itemNet - itemHpp - itemOpsPacking;

      const bucketKey =
        groupBy === 'sku'
          ? canonSku
          : canonProductName.toLowerCase();

      let b = buckets.get(bucketKey);
      if (!b) {
        b = {
          key: bucketKey,
          product_name: canonProductName,
          sku: canonSku,
          category,
          color: groupBy === 'sku' ? color : '-',
          size: groupBy === 'sku' ? size : '-',
          orderSet: new Set<string>(),
          variantMap: new Map<string, ProductSalesVariantRow>(),
          total_qty: 0,
          omzet_kotor: 0,
          est_admin_fee: 0,
          dana_bersih: 0,
          total_hpp: 0,
          estimasi_profit: 0,
          qty_shopee: 0,
          qty_tiktok: 0,
          qty_lazada: 0,
          qty_reseller: 0,
          omzet_shopee: 0,
          omzet_tiktok: 0,
          omzet_lazada: 0,
          omzet_reseller: 0,
          current_stock:
            groupBy === 'sku'
              ? matchedVar?.stock_qty ?? 0
              : stockByProductName.get(canonProductName.toLowerCase()) ??
                matchedVar?.stock_qty ??
                0,
        };
        buckets.set(bucketKey, b);
      }

      b.orderSet.add(ord.id);
      b.total_qty += it.qty;
      b.omzet_kotor += itemGross;
      b.est_admin_fee += itemAdmin;
      b.dana_bersih += itemNet;
      b.total_hpp += itemHpp;
      b.estimasi_profit += itemProfit;

      if (ord.channel === 'shopee') {
        b.qty_shopee += it.qty;
        b.omzet_shopee += itemGross;
      } else if (ord.channel === 'tiktok') {
        b.qty_tiktok += it.qty;
        b.omzet_tiktok += itemGross;
      } else if (ord.channel === 'lazada') {
        b.qty_lazada += it.qty;
        b.omzet_lazada += itemGross;
      } else {
        b.qty_reseller += it.qty;
        b.omzet_reseller += itemGross;
      }

      // Catat rincian varian (warna/ukuran) di dalam produk induk
      const vRow = b.variantMap.get(canonSku) ?? {
        sku: canonSku,
        color,
        size,
        qty: 0,
        omzet_kotor: 0,
        estimasi_profit: 0,
        current_stock: matchedVar?.stock_qty ?? 0,
        return_qty: returnQtyBySku.get(canonSku) || 0,
      };
      vRow.qty += it.qty;
      vRow.omzet_kotor += itemGross;
      vRow.estimasi_profit += itemProfit;
      b.variantMap.set(canonSku, vRow);
    }
  }

  const grandOmzet = Array.from(buckets.values()).reduce(
    (s, b) => s + b.omzet_kotor,
    0
  );

  const rows: ProductSalesRow[] = Array.from(buckets.values()).map((b) => {
    const variantsBreakdown = Array.from(b.variantMap.values())
      .map((vr) => ({
        ...vr,
        omzet_kotor: Math.round(vr.omzet_kotor),
        estimasi_profit: Math.round(vr.estimasi_profit),
      }))
      .sort((x, y) => y.qty - x.qty);

    const retQty =
      groupBy === 'sku'
        ? returnQtyBySku.get(b.sku) || 0
        : returnQtyByProduct.get(b.product_name.toLowerCase()) ||
          variantsBreakdown.reduce((s, vr) => s + vr.return_qty, 0);

    const omzet = Math.round(b.omzet_kotor);
    const admin = Math.round(b.est_admin_fee);
    const net = Math.round(b.dana_bersih);
    const hpp = Math.round(b.total_hpp);
    const profit = Math.round(b.estimasi_profit);

    return {
      key: b.key,
      product_name: b.product_name,
      sku: b.sku,
      category: b.category,
      color: b.color,
      size: b.size,
      variant_count: variantsBreakdown.length,
      total_orders: b.orderSet.size,
      total_qty: b.total_qty,
      omzet_kotor: omzet,
      est_admin_fee: admin,
      dana_bersih: net,
      total_hpp: hpp,
      estimasi_profit: profit,
      margin_pct: omzet > 0 ? Number(((profit / omzet) * 100).toFixed(1)) : 0,
      avg_price: b.total_qty > 0 ? Math.round(omzet / b.total_qty) : 0,
      qty_shopee: b.qty_shopee,
      qty_tiktok: b.qty_tiktok,
      qty_lazada: b.qty_lazada,
      qty_reseller: b.qty_reseller,
      omzet_shopee: Math.round(b.omzet_shopee),
      omzet_tiktok: Math.round(b.omzet_tiktok),
      omzet_lazada: Math.round(b.omzet_lazada),
      omzet_reseller: Math.round(b.omzet_reseller),
      return_qty: retQty,
      return_rate_pct:
        b.total_qty > 0 ? Number(((retQty / b.total_qty) * 100).toFixed(1)) : 0,
      current_stock: b.current_stock,
      omzet_share_pct:
        grandOmzet > 0 ? Number(((b.omzet_kotor / grandOmzet) * 100).toFixed(1)) : 0,
      variants_breakdown: variantsBreakdown,
    };
  });

  rows.sort((a, b) => b.total_qty - a.total_qty || b.omzet_kotor - a.omzet_kotor);

  const totalQty = rows.reduce((s, r) => s + r.total_qty, 0);
  const totalOmzet = rows.reduce((s, r) => s + r.omzet_kotor, 0);
  const totalAdminFee = rows.reduce((s, r) => s + r.est_admin_fee, 0);
  const totalDanaBersih = rows.reduce((s, r) => s + r.dana_bersih, 0);
  const totalHpp = rows.reduce((s, r) => s + r.total_hpp, 0);
  const totalProfit = rows.reduce((s, r) => s + r.estimasi_profit, 0);
  const totalReturnQty = rows.reduce((s, r) => s + r.return_qty, 0);
  const topByProfit = [...rows].sort((a, b) => b.estimasi_profit - a.estimasi_profit)[0];

    return {
      ok: true as const,
      is_demo: false,
      start_date: startDate,
      end_date: endDate,
      channel: channelFilter,
      store: storeFilter,
      group_by: groupBy,
      stores: Array.from(storeSet).sort(),
      summary: {
        total_products_sold: rows.length,
        total_orders: ordersList.length,
        total_qty: totalQty,
        total_omzet: totalOmzet,
        total_admin_fee: totalAdminFee,
        total_dana_bersih: totalDanaBersih,
        total_hpp: totalHpp,
        total_profit: totalProfit,
        avg_margin_pct:
          totalOmzet > 0 ? Number(((totalProfit / totalOmzet) * 100).toFixed(1)) : 0,
        total_return_qty: totalReturnQty,
        top_qty_product: rows[0]?.product_name ?? '-',
        top_profit_product: topByProfit?.product_name ?? '-',
      },
      rows,
    };
  });

  if (!computed.ok) {
    return NextResponse.json({ ok: false, error: computed.error }, { status: 500 });
  }
  return NextResponse.json(computed);
}
