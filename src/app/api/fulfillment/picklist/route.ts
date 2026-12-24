import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { getTodayDateWIB } from '@/lib/format';

export const maxDuration = 60;

interface ShipmentPickRow {
  id: string;
  tracking_no: string;
  order_no: string | null;
  channel: string;
  courier: string;
  delivery_status: string;
  shipped_at: string;
  created_at: string;
  store_name?: string | null;
  customer_name?: string | null;
  item_summary?: string | null;
  order_note?: string | null;
}

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('fulfillment');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      picklist: [],
      sla_alerts: [],
      summary: { total_orders: 0, total_skus: 0, total_pcs: 0, shortage_skus: 0, sla_overdue: 0 },
      filters: { stores: [], couriers: [] },
    });
  }

  const sp = req.nextUrl.searchParams;
  const statusFilter = sp.get('status') || 'pending_scan'; // 'pending_scan' | 'shipped_today' | 'all_today'
  const channelFilter = sp.get('channel') || 'all';
  const courierFilter = sp.get('courier') || 'all';
  const storeFilter = sp.get('store') || 'all';
  const dateFilter = sp.get('date') || getTodayDateWIB();

  const startIso = `${dateFilter}T00:00:00+07:00`;
  const endIso = `${dateFilter}T23:59:59+07:00`;

  const cacheKey = `fulfillment:picklist:${statusFilter}:${channelFilter}:${courierFilter}:${storeFilter}:${dateFilter}`;
  const computed = await getOrComputeCached(cacheKey, 20_000, async () => {
    // Tarik shipments + product_variants SECARA PARALEL PENUH (hemat 2 roundtrip berurutan!)
    const [shipRes, vRes] = await Promise.all([
      fetchAllRows<ShipmentPickRow>(
        (from, to) => {
          let q = supabase
            .from('shipments')
            .select(
              'id, tracking_no, order_no, channel, courier, delivery_status, shipped_at, created_at, store_name, item_summary, order_note'
            )
            .order('created_at', { ascending: true })
            .range(from, to);

          if (statusFilter === 'pending_scan') {
            q = q.eq('delivery_status', 'pending_scan');
          } else if (statusFilter === 'shipped_today') {
            q = q.eq('delivery_status', 'shipped').gte('shipped_at', startIso).lte('shipped_at', endIso);
          } else {
            q = q
              .in('delivery_status', ['pending_scan', 'shipped'])
              .gte('created_at', startIso)
              .lte('created_at', endIso);
          }

          if (channelFilter !== 'all') q = q.eq('channel', channelFilter);
          if (courierFilter !== 'all') q = q.eq('courier', courierFilter);
          if (storeFilter !== 'all') q = q.eq('store_name', storeFilter);

          return q;
        },
        { pageSize: 1000, maxRows: 10000, initialParallel: true }
      ),
      fetchAllRows<{
        id: string;
        sku: string;
        color: string;
        size: string;
        stock_qty: number;
        rack_location?: string | null;
        products?: { name?: string } | Array<{ name?: string }> | null;
      }>(
        (from, to) =>
          supabase
            .from('product_variants')
            .select('id, sku, color, size, stock_qty, rack_location, products(name)')
            .range(from, to),
        { pageSize: 1000, maxRows: 5000, initialParallel: true }
      ),
    ]);

    const { data: shipments, error: shipErr } = shipRes;
    if (shipErr) {
      return { ok: false as const, error: shipErr.message };
    }

    const storeSet = new Set<string>();
    const courierSet = new Set<string>();
    const orderNos: string[] = [];

    for (const s of shipments) {
      if (s.store_name) storeSet.add(s.store_name);
      if (s.courier) courierSet.add(s.courier);
      if (s.order_no) orderNos.push(s.order_no);
    }

    // Ambil orders + embedded order_items dalam 1 gelombang paralel (hilangkan roundtrip kedua!)
    const uniqueOrderNos = Array.from(new Set(orderNos));
    const customerNameByOrderNo = new Map<string, string>();
    const deadOrderNoSet = new Set<string>();
    const orderItemsByOrderNo = new Map<
      string,
      Array<{ variant_id: string | null; sku: string; product_name: string; qty: number }>
    >();

    const ordChunks: string[][] = [];
    for (let i = 0; i < uniqueOrderNos.length; i += 200) {
      ordChunks.push(uniqueOrderNos.slice(i, i + 200));
    }
    const [ordResList, retResList] = await Promise.all([
      Promise.all(
        ordChunks.map((chunk) =>
          supabase
            .from('orders')
            .select('id, order_no, status, customer_name, order_items(variant_id, sku, product_name, qty)')
            .in('order_no', chunk)
        )
      ),
      Promise.all(
        ordChunks.map((chunk) =>
          supabase.from('returns').select('order_no').in('order_no', chunk)
        )
      ),
    ]);
    for (const res of retResList) {
      for (const r of (res.data ?? []) as Array<{ order_no?: string | null }>) {
        if (r.order_no) deadOrderNoSet.add(String(r.order_no).trim());
      }
    }
    for (const res of ordResList) {
      for (const o of (res.data ?? []) as Array<{
        id: string;
        order_no: string;
        status?: string | null;
        customer_name?: string | null;
        order_items?: Array<{
          variant_id: string | null;
          sku: string;
          product_name: string;
          qty: number;
        }> | null;
      }>) {
        const st = String(o.status || '').toLowerCase();
        if (st === 'cancelled' || st === 'returned') {
          deadOrderNoSet.add(o.order_no);
          continue;
        }
        if (o.customer_name) customerNameByOrderNo.set(o.order_no, o.customer_name);
        if (Array.isArray(o.order_items) && o.order_items.length > 0) {
          orderItemsByOrderNo.set(
            o.order_no,
            o.order_items.map((it) => ({
              variant_id: it.variant_id,
              sku: it.sku,
              product_name: it.product_name,
              qty: Math.max(1, Number(it.qty || 1)),
            }))
          );
        }
      }
    }

    let variantRows = vRes.data;
    if (vRes.error && vRes.error.message.toLowerCase().includes('rack_location')) {
      const fallbackRes = await fetchAllRows<(typeof variantRows)[number]>(
        (from, to) =>
          supabase
            .from('product_variants')
            .select('id, sku, color, size, stock_qty, products(name)')
            .range(from, to),
        { pageSize: 1000, maxRows: 5000, initialParallel: true }
      );
      variantRows = fallbackRes.data;
    }

  const variantById = new Map<string, (typeof variantRows)[number]>();
  const variantBySku = new Map<string, (typeof variantRows)[number]>();
  for (const v of variantRows) {
    variantById.set(v.id, v);
    variantBySku.set(v.sku.trim().toUpperCase(), v);
  }

  // Agregasi Picklist per SKU
  interface PickAgg {
    sku: string;
    product_name: string;
    color: string;
    size: string;
    rack_location: string;
    total_qty: number;
    stock_qty: number;
    order_count: number;
    shortage: number;
    sample_trackings: string[];
    couriers: Record<string, number>;
  }

  const pickMap = new Map<string, PickAgg>();
  const slaAlerts: Array<{
    tracking_no: string;
    order_no: string | null;
    channel: string;
    store_name: string | null;
    courier: string;
    customer_name: string | null;
    item_summary: string | null;
    age_hours: number;
    severity: 'warning' | 'critical';
    created_at: string;
  }> = [];

  const nowMs = Date.now();
  let totalPcs = 0;
  let activeOrdersCount = 0;

  for (const s of shipments) {
    if (s.order_no && deadOrderNoSet.has(s.order_no)) continue;
    activeOrdersCount += 1;
    // Cek SLA untuk pesanan pending_scan
    if (s.delivery_status === 'pending_scan') {
      const createdMs = new Date(s.created_at).getTime();
      const ageHours = Number.isFinite(createdMs)
        ? Math.max(0, Math.round(((nowMs - createdMs) / 3600000) * 10) / 10)
        : 0;
      if (ageHours >= 12) {
        slaAlerts.push({
          tracking_no: s.tracking_no,
          order_no: s.order_no,
          channel: s.channel,
          store_name: s.store_name || null,
          courier: s.courier,
          customer_name: (s.order_no ? customerNameByOrderNo.get(s.order_no) : null) || s.customer_name || null,
          item_summary: s.item_summary || null,
          age_hours: ageHours,
          severity: ageHours >= 24 ? 'critical' : 'warning',
          created_at: s.created_at,
        });
      }
    }

    const items = s.order_no ? orderItemsByOrderNo.get(s.order_no) : undefined;
    const effectiveItems =
      items && items.length > 0
        ? items
        : [
            {
              variant_id: null,
              sku: 'UNLINKED',
              product_name: s.item_summary || `Resi ${s.tracking_no} (Item belum terpetakan)`,
              qty: 1,
            },
          ];

    for (const it of effectiveItems) {
      const skuKey = (it.sku || 'UNLINKED').trim().toUpperCase();
      const v =
        (it.variant_id ? variantById.get(it.variant_id) : undefined) || variantBySku.get(skuKey);
      const prodObj = v?.products
        ? Array.isArray(v.products)
          ? v.products[0]
          : v.products
        : null;
      const qty = Math.max(1, Number(it.qty || 1));
      totalPcs += qty;

      const isRealTrk =
        Boolean(s.tracking_no) &&
        !s.tracking_no.startsWith('SHP-') &&
        !s.tracking_no.startsWith('TT-') &&
        !s.tracking_no.startsWith('ORD-');
      const existing = pickMap.get(skuKey);
      if (existing) {
        existing.total_qty += qty;
        existing.order_count += 1;
        existing.shortage = Math.max(0, existing.total_qty - existing.stock_qty);
        if (isRealTrk && existing.sample_trackings.length < 8) {
          existing.sample_trackings.push(s.tracking_no);
        }
        existing.couriers[s.courier] = (existing.couriers[s.courier] || 0) + qty;
      } else {
        const stockQty = v ? Number(v.stock_qty || 0) : 0;
        pickMap.set(skuKey, {
          sku: skuKey,
          product_name: prodObj?.name || it.product_name || skuKey,
          color: v?.color || '-',
          size: v?.size || '-',
          rack_location: v?.rack_location?.trim() || 'ZZZ-BELUM-DIATUR',
          total_qty: qty,
          stock_qty: stockQty,
          order_count: 1,
          shortage: Math.max(0, qty - stockQty),
          sample_trackings: isRealTrk ? [s.tracking_no] : [],
          couriers: { [s.courier]: qty },
        });
      }
    }
  }

  // Urutkan berdasarkan Lokasi Rak (A-01, A-02, B-01...) agar rute ambil barang picker paling efisien!
  const picklist = Array.from(pickMap.values())
    .sort((a, b) => {
      const rackCmp = a.rack_location.localeCompare(b.rack_location, 'id', { numeric: true });
      if (rackCmp !== 0) return rackCmp;
      return b.total_qty - a.total_qty;
    })
    .map((p) => ({
      ...p,
      rack_location: p.rack_location === 'ZZZ-BELUM-DIATUR' ? 'Belum Diatur' : p.rack_location,
    }));

  slaAlerts.sort((a, b) => b.age_hours - a.age_hours);

    return {
      ok: true as const,
      picklist,
      sla_alerts: slaAlerts,
      summary: {
        total_orders: activeOrdersCount,
        total_skus: picklist.length,
        total_pcs: totalPcs,
        shortage_skus: picklist.filter((p) => p.shortage > 0 && p.sku !== 'UNLINKED').length,
        sla_overdue: slaAlerts.filter((a) => a.severity === 'critical').length,
        sla_warning: slaAlerts.filter((a) => a.severity === 'warning').length,
      },
      filters: {
        stores: Array.from(storeSet).sort(),
        couriers: Array.from(courierSet).sort(),
      },
    };
  });

  if (!computed.ok) {
    return NextResponse.json({ ok: false, error: computed.error }, { status: 500 });
  }
  return NextResponse.json(computed);
}
