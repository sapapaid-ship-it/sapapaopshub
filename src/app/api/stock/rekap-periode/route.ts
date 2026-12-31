import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { getTodayDateWIB } from '@/lib/format';

export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const auth = await requirePermission('stok');
  if (auth.errorResponse) return auth.errorResponse;

  const today = getTodayDateWIB();
  const sp = req.nextUrl.searchParams;
  const startParam = sp.get('start_date');
  const endParam = sp.get('end_date');
  const monthParam = /^\d{4}-\d{2}$/.test(sp.get('month') || '')
    ? (sp.get('month') as string)
    : today.slice(0, 7);

  const [y, m] = monthParam.split('-').map(Number);
  const daysInMonth = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const startDate =
    startParam && /^\d{4}-\d{2}-\d{2}$/.test(startParam) ? startParam : `${monthParam}-01`;
  const endDate =
    endParam && /^\d{4}-\d{2}-\d{2}$/.test(endParam)
      ? endParam
      : `${monthParam}-${String(daysInMonth).padStart(2, '0')}`;

  const canSeeHpp = auth.user.role === 'owner' || auth.user.role === 'viewer';

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      start_date: startDate,
      end_date: endDate,
      can_see_hpp: canSeeHpp,
      totals: {
        masuk: 0,
        keluar_shopee: 0,
        keluar_tiktok: 0,
        keluar_lazada: 0,
        keluar_reseller: 0,
        total_keluar: 0,
        retur: 0,
        selisih: 0,
        stok_akhir: 0,
        nilai_inventaris: 0,
      },
      rows: [],
    });
  }

  const payload = await getOrComputeCached(
    `stock:rekap:${canSeeHpp ? 1 : 0}:${startDate}:${endDate}`,
    45_000,
    async () => {
      const [variantsRes, movRes, ordersRes, retRes] = await Promise.all([
        fetchAllRows<{
          id: string;
          sku: string;
          color: string;
          size: string;
          hpp: number;
          stock_qty: number;
          products?: { name?: string } | Array<{ name?: string }> | null;
        }>(
          (from, to) =>
            supabase
              .from('product_variants')
              .select('id, sku, color, size, hpp, stock_qty, products(name)')
              .order('sku', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to),
          { pageSize: 1000, maxRows: 5000, initialParallel: true }
        ),
        fetchAllRows<{
          variant_id: string;
          movement_type: string;
          reference_type?: string | null;
          qty_change: number;
          created_at: string;
        }>(
          (from, to) =>
            supabase
              .from('inventory_movements')
              .select('id, variant_id, movement_type, reference_type, qty_change, created_at')
              .gte('created_at', `${startDate}T00:00:00+07:00`)
              .lte('created_at', `${endDate}T23:59:59.999+07:00`)
              .order('id', { ascending: true })
              .range(from, to),
          { pageSize: 1000, maxRows: 25000, initialParallel: true }
        ),
        fetchAllRows<{
          channel: string;
          status: string;
          order_items?: Array<{ variant_id: string | null; sku: string; qty: number }> | null;
        }>(
          (from, to) =>
            supabase
              .from('orders')
              .select('id, channel, status, order_items(variant_id, sku, qty)')
              .gte('order_date', startDate)
              .lte('order_date', endDate)
              .not('status', 'in', '("cancelled","returned")')
              .order('id', { ascending: true })
              .range(from, to),
          { pageSize: 1000, maxRows: 25000, initialParallel: true }
        ),
        fetchAllRows<{
          variant_id: string | null;
          sku: string;
          qty: number;
          status: string;
        }>(
          (from, to) =>
            supabase
              .from('returns')
              .select('id, variant_id, sku, qty, status')
              .gte('created_at', `${startDate}T00:00:00+07:00`)
              .lte('created_at', `${endDate}T23:59:59.999+07:00`)
              .eq('status', 'valid_restock')
              .order('id', { ascending: true })
              .range(from, to),
          { pageSize: 1000, maxRows: 10000, initialParallel: true }
        ),
      ]);

  interface RekapRow {
    variant_id: string;
    sku: string;
    product_name: string;
    size: string;
    color: string;
    masuk: number;
    keluar_shopee: number;
    keluar_tiktok: number;
    keluar_lazada: number;
    keluar_reseller: number;
    total_keluar: number;
    retur: number;
    selisih: number;
    stok_akhir: number;
    hpp: number;
    nilai_inventaris: number;
  }

  const byId = new Map<string, RekapRow>();
  const bySku = new Map<string, RekapRow>();

  for (const v of variantsRes.data ?? []) {
    const prodObj = v.products
      ? Array.isArray(v.products)
        ? v.products[0]
        : v.products
      : null;
    const hpp = canSeeHpp ? Number(v.hpp || 0) : 0;
    const stock = Number(v.stock_qty || 0);
    const row: RekapRow = {
      variant_id: v.id,
      sku: v.sku,
      product_name: prodObj?.name || v.sku,
      size: v.size || '-',
      color: v.color || '-',
      masuk: 0,
      keluar_shopee: 0,
      keluar_tiktok: 0,
      keluar_lazada: 0,
      keluar_reseller: 0,
      total_keluar: 0,
      retur: 0,
      selisih: 0,
      stok_akhir: stock,
      hpp,
      nilai_inventaris: Math.max(0, stock) * hpp,
    };
    byId.set(v.id, row);
    bySku.set(v.sku.trim().toUpperCase(), row);
  }

  for (const mv of movRes.data ?? []) {
    const row = byId.get(mv.variant_id);
    if (!row) continue;
    const q = Number(mv.qty_change || 0);
    const refType = String(mv.reference_type || '');
    if (refType === 'webhook_cancel_auto' || mv.movement_type === 'return_restock') {
      if (q > 0) row.retur += q;
    } else if (mv.movement_type === 'in' && q > 0) {
      row.masuk += q;
    } else if (mv.movement_type === 'adjustment') {
      if (q > 0 && refType !== 'tiktok_pull_stock') row.masuk += q;
      else if (q < 0 && refType !== 'tiktok_pull_stock') row.total_keluar += Math.abs(q);
    }
  }

  for (const ord of ordersRes.data ?? []) {
    const ch = String(ord.channel || '').toLowerCase();
    for (const it of ord.order_items ?? []) {
      const row =
        (it.variant_id ? byId.get(it.variant_id) : undefined) ||
        bySku.get(String(it.sku || '').trim().toUpperCase());
      if (!row) continue;
      const qty = Math.max(0, Number(it.qty || 0));
      if (ch === 'shopee') row.keluar_shopee += qty;
      else if (ch === 'tiktok') row.keluar_tiktok += qty;
      else if (ch === 'lazada') row.keluar_lazada += qty;
      else row.keluar_reseller += qty;
      row.total_keluar += qty;
    }
  }

  // Fallback retur bila belum masuk inventory_movements (return_restock)
  const retCounted = new Map<string, number>();
  for (const r of retRes.data ?? []) {
    const row =
      (r.variant_id ? byId.get(r.variant_id) : undefined) ||
      bySku.get(String(r.sku || '').trim().toUpperCase());
    if (!row) continue;
    const k = row.variant_id;
    retCounted.set(k, (retCounted.get(k) || 0) + Math.max(1, Number(r.qty || 1)));
  }

  const totals = {
    masuk: 0,
    keluar_shopee: 0,
    keluar_tiktok: 0,
    keluar_lazada: 0,
    keluar_reseller: 0,
    total_keluar: 0,
    retur: 0,
    selisih: 0,
    stok_akhir: 0,
    nilai_inventaris: 0,
  };

  const rows = Array.from(byId.values()).map((row) => {
    const fallbackRet = retCounted.get(row.variant_id) || 0;
    row.retur = Math.max(row.retur, fallbackRet);
    row.selisih = row.masuk - row.total_keluar + row.retur;

    totals.masuk += row.masuk;
    totals.keluar_shopee += row.keluar_shopee;
    totals.keluar_tiktok += row.keluar_tiktok;
    totals.keluar_lazada += row.keluar_lazada;
    totals.keluar_reseller += row.keluar_reseller;
    totals.total_keluar += row.total_keluar;
    totals.retur += row.retur;
    totals.selisih += row.selisih;
    totals.stok_akhir += row.stok_akhir;
    totals.nilai_inventaris += row.nilai_inventaris;
    return row;
  });

  rows.sort(
    (a, b) =>
      b.total_keluar + b.masuk - (a.total_keluar + a.masuk) || a.sku.localeCompare(b.sku)
  );

      return {
        ok: true,
        is_demo: false,
        start_date: startDate,
        end_date: endDate,
        can_see_hpp: canSeeHpp,
        totals,
        rows,
      };
    }
  );

  return NextResponse.json(payload);
}
