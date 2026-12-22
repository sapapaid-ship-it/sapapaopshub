import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getTodayDateWIB } from '@/lib/format';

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

  const { data: shipments, error: shipErr } = await fetchAllRows<ShipmentPickRow>((from, to) => {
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
  });

  if (shipErr) {
    return NextResponse.json({ ok: false, error: shipErr.message }, { status: 500 });
  }

  // Filter options dari hasil mentah
  const storeSet = new Set<string>();
  const courierSet = new Set<string>();
  const orderNos: string[] = [];

  for (const s of shipments) {
    if (s.store_name) storeSet.add(s.store_name);
    if (s.courier) courierSet.add(s.courier);
    if (s.order_no) orderNos.push(s.order_no);
  }

  // Ambil orders & order_items untuk semua order_no terkait (di-chunk per 200)
  const uniqueOrderNos = Array.from(new Set(orderNos));
  const orderIdByNo = new Map<string, string>();
  const orderNoById = new Map<string, string>();
  const customerNameByOrderNo = new Map<string, string>();

  const ordChunks: string[][] = [];
  for (let i = 0; i < uniqueOrderNos.length; i += 200) {
    ordChunks.push(uniqueOrderNos.slice(i, i + 200));
  }
  const ordResList = await Promise.all(
    ordChunks.map((chunk) =>
      supabase
        .from('orders')
        .select('id, order_no, customer_name')
        .in('order_no', chunk)
    )
  );
  for (const res of ordResList) {
    for (const o of (res.data ?? []) as Array<{ id: string; order_no: string; customer_name?: string | null }>) {
      orderIdByNo.set(o.order_no, o.id);
      orderNoById.set(o.id, o.order_no);
      if (o.customer_name) customerNameByOrderNo.set(o.order_no, o.customer_name);
    }
  }

  const orderIds = Array.from(orderNoById.keys());
  const orderItemsByOrderNo = new Map<
    string,
    Array<{ variant_id: string | null; sku: string; product_name: string; qty: number }>
  >();

  const itemChunks: string[][] = [];
  for (let i = 0; i < orderIds.length; i += 200) {
    itemChunks.push(orderIds.slice(i, i + 200));
  }
  const itemResList = await Promise.all(
    itemChunks.map((chunk) =>
      supabase
        .from('order_items')
        .select('order_id, variant_id, sku, product_name, qty')
        .in('order_id', chunk)
    )
  );
  for (const res of itemResList) {
    for (const it of (res.data ?? []) as Array<{
      order_id: string;
      variant_id: string | null;
      sku: string;
      product_name: string;
      qty: number;
    }>) {
      const ordNo = orderNoById.get(it.order_id);
      if (!ordNo) continue;
      const list = orderItemsByOrderNo.get(ordNo) || [];
      list.push({
        variant_id: it.variant_id,
        sku: it.sku,
        product_name: it.product_name,
        qty: Math.max(1, Number(it.qty || 1)),
      });
      orderItemsByOrderNo.set(ordNo, list);
    }
  }

  // Ambil master product_variants (dengan fallback aman jika kolom rack_location belum dimigrasi)
  let variantRows: Array<{
    id: string;
    sku: string;
    color: string;
    size: string;
    stock_qty: number;
    rack_location?: string | null;
    products?: { name?: string } | Array<{ name?: string }> | null;
  }> = [];

  const vRes = await fetchAllRows<(typeof variantRows)[number]>((from, to) =>
    supabase
      .from('product_variants')
      .select('id, sku, color, size, stock_qty, rack_location, products(name)')
      .range(from, to)
  );
  if (vRes.error && vRes.error.message.toLowerCase().includes('rack_location')) {
    const fallbackRes = await fetchAllRows<(typeof variantRows)[number]>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, sku, color, size, stock_qty, products(name)')
        .range(from, to)
    );
    variantRows = fallbackRes.data;
  } else {
    variantRows = vRes.data;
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

  for (const s of shipments) {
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

      const existing = pickMap.get(skuKey);
      if (existing) {
        existing.total_qty += qty;
        existing.order_count += 1;
        existing.shortage = Math.max(0, existing.total_qty - existing.stock_qty);
        if (existing.sample_trackings.length < 8) {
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
          sample_trackings: [s.tracking_no],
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

  return NextResponse.json({
    ok: true,
    picklist,
    sla_alerts: slaAlerts,
    summary: {
      total_orders: shipments.length,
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
  });
}
