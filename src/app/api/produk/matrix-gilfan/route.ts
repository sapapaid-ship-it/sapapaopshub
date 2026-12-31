import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { getTodayDateWIB } from '@/lib/format';
import { TENANT_CONFIG } from '@/lib/tenant-config';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  if (!TENANT_CONFIG.enableMatrixGilfan) {
    return NextResponse.json(
      { ok: false, error: 'Modul Matrix Gilfan tidak aktif pada workspace ini.' },
      { status: 403 }
    );
  }
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;

  const today = getTodayDateWIB();
  const sp = req.nextUrl.searchParams;
  const month = /^\d{4}-\d{2}$/.test(sp.get('month') || '')
    ? (sp.get('month') as string)
    : today.slice(0, 7);
  const channel = (sp.get('channel') || 'all').trim().toLowerCase();

  const [y, m] = month.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const monthStart = `${month}-01`;
  const monthEnd = `${month}-${String(daysInMonth).padStart(2, '0')}`;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      month,
      channel,
      days_in_month: daysInMonth,
      catalog_health: {
        total_skus: 0,
        missing_hpp: 0,
        missing_shopee_price: 0,
        missing_tiktok_price: 0,
      },
      rows: [],
    });
  }

  const payload = await getOrComputeCached(
    `produk:matrix-gilfan:${month}:${channel}`,
    45_000,
    async () => {
      const [variantsRes, ordersRes] = await Promise.all([
        fetchAllRows<{
          id: string;
          sku: string;
          color: string;
          size: string;
          hpp: number;
          harga_jual_shopee: number;
          harga_jual_tiktok: number;
          harga_jual_lazada: number;
          harga_fix: number;
          harga_reseller: number;
          stock_qty: number;
          products?: { name?: string } | Array<{ name?: string }> | null;
        }>(
          (from, to) =>
            supabase
              .from('product_variants')
              .select(
                'id, sku, color, size, hpp, harga_jual_shopee, harga_jual_tiktok, harga_jual_lazada, harga_fix, harga_reseller, stock_qty, products(name)'
              )
              .order('sku', { ascending: true })
              .range(from, to),
          { pageSize: 1000, maxRows: 5000, initialParallel: true }
        ),
        fetchAllRows<{
          id: string;
          order_date: string;
          channel: string;
          status: string;
          order_items?: Array<{
            sku: string;
            product_name: string;
            qty: number;
            unit_price: number;
            unit_hpp: number;
          }> | null;
        }>(
          (from, to) => {
            let q = supabase
              .from('orders')
              .select('id, order_date, channel, status, order_items(sku, product_name, qty, unit_price, unit_hpp)')
              .gte('order_date', monthStart)
              .lte('order_date', monthEnd)
              .not('status', 'in', '("cancelled","returned")')
              .order('order_date', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to);
            if (channel !== 'all') q = q.eq('channel', channel);
            return q;
          },
          { pageSize: 1000, maxRows: 25000, initialParallel: true }
        ),
      ]);

  const variants = variantsRes.data ?? [];
  const orders = ordersRes.data ?? [];

  let missingHpp = 0;
  let missingShopee = 0;
  let missingTiktok = 0;

  interface MatrixRow {
    sku: string;
    product_name: string;
    size: string;
    color: string;
    hpp: number;
    harga_reseller: number;
    harga_jual_shopee: number;
    harga_jual_tiktok: number;
    harga_jual_lazada: number;
    harga_min_campaign: number;
    harga_live_sapapa: number;
    harga_final_fanna: number;
    stock_qty: number;
    m1: number;
    m2: number;
    m3: number;
    m4: number;
    total_qty: number;
    by_channel: { shopee: number; tiktok: number; lazada: number; reseller: number };
    daily_qty: Record<string, number>;
    actual_omzet: number;
  }

  const rowMap = new Map<string, MatrixRow>();

  for (const v of variants) {
    const skuKey = String(v.sku || '').trim().toUpperCase();
    if (!skuKey) continue;
    const hpp = Number(v.hpp || 0);
    const pShopee = Number(v.harga_jual_shopee || v.harga_fix || 0);
    const pTiktok = Number(v.harga_jual_tiktok || v.harga_fix || 0);
    const pLazada = Number(v.harga_jual_lazada || v.harga_fix || 0);
    if (hpp <= 0) missingHpp += 1;
    if (pShopee <= 0) missingShopee += 1;
    if (pTiktok <= 0) missingTiktok += 1;

    const prodObj = v.products
      ? Array.isArray(v.products)
        ? v.products[0]
        : v.products
      : null;

    rowMap.set(skuKey, {
      sku: v.sku,
      product_name: prodObj?.name || v.sku,
      size: v.size || '-',
      color: v.color || '-',
      hpp,
      harga_reseller: Number(v.harga_reseller || 0),
      harga_jual_shopee: pShopee,
      harga_jual_tiktok: pTiktok,
      harga_jual_lazada: pLazada,
      harga_min_campaign: Math.round(pTiktok * 0.97),
      harga_live_sapapa: Math.round(pShopee * 0.93),
      harga_final_fanna: pShopee > 2000 ? pShopee - 2000 : pShopee,
      stock_qty: Number(v.stock_qty || 0),
      m1: 0,
      m2: 0,
      m3: 0,
      m4: 0,
      total_qty: 0,
      by_channel: { shopee: 0, tiktok: 0, lazada: 0, reseller: 0 },
      daily_qty: {},
      actual_omzet: 0,
    });
  }

  for (const ord of orders) {
    const dt = String(ord.order_date || '').slice(0, 10);
    const dayNum = Number(dt.slice(8, 10)) || 1;
    const weekKey = dayNum <= 7 ? 'm1' : dayNum <= 14 ? 'm2' : dayNum <= 21 ? 'm3' : 'm4';
    const ch = String(ord.channel || 'shopee').toLowerCase();

    for (const it of ord.order_items ?? []) {
      const skuKey = String(it.sku || 'UNKNOWN').trim().toUpperCase();
      const qty = Math.max(0, Number(it.qty || 0));
      if (qty <= 0) continue;

      let row = rowMap.get(skuKey);
      if (!row) {
        const unitPrice = Number(it.unit_price || 0);
        const unitHpp = Number(it.unit_hpp || 0);
        row = {
          sku: it.sku || skuKey,
          product_name: it.product_name || skuKey,
          size: '-',
          color: '-',
          hpp: unitHpp,
          harga_reseller: 0,
          harga_jual_shopee: unitPrice,
          harga_jual_tiktok: unitPrice,
          harga_jual_lazada: unitPrice,
          harga_min_campaign: Math.round(unitPrice * 0.97),
          harga_live_sapapa: Math.round(unitPrice * 0.93),
          harga_final_fanna: unitPrice > 2000 ? unitPrice - 2000 : unitPrice,
          stock_qty: 0,
          m1: 0,
          m2: 0,
          m3: 0,
          m4: 0,
          total_qty: 0,
          by_channel: { shopee: 0, tiktok: 0, lazada: 0, reseller: 0 },
          daily_qty: {},
          actual_omzet: 0,
        };
        rowMap.set(skuKey, row);
      }

      row[weekKey] += qty;
      row.total_qty += qty;
      row.daily_qty[dt] = (row.daily_qty[dt] || 0) + qty;
      row.actual_omzet += qty * Number(it.unit_price || row.harga_jual_tiktok || row.harga_jual_shopee || 0);
      if (ch === 'shopee' || ch === 'tiktok' || ch === 'lazada' || ch === 'reseller') {
        row.by_channel[ch] += qty;
      }
    }
  }

  const rows = Array.from(rowMap.values()).sort(
    (a, b) => b.total_qty - a.total_qty || a.sku.localeCompare(b.sku)
  );

      return {
        ok: true,
        is_demo: false,
        month,
        channel,
        days_in_month: daysInMonth,
        catalog_health: {
          total_skus: variants.length,
          missing_hpp: missingHpp,
          missing_shopee_price: missingShopee,
          missing_tiktok_price: missingTiktok,
        },
        rows,
      };
    }
  );

  return NextResponse.json(payload);
}
