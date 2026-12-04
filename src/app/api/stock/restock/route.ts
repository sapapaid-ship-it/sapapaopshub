import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission, requireRole } from '@/lib/auth';
import { DEMO_VARIANTS } from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import { logActivity } from '@/lib/activity-logger';

function shiftDateYmd(ymd: string, deltaDays: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export interface RestockPlanRow {
  variant_id: string;
  sku: string;
  product_name: string;
  category: string;
  color: string;
  size: string;
  hpp: number;
  stock_qty: number;
  min_stock_alert: number;
  sold_in_window: number;
  daily_velocity: number;
  days_of_stock: number | null;
  recommended_po_qty: number;
  estimated_po_cost: number;
  urgency: 'kritis' | 'segera' | 'aman' | 'belum_terjual';
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission('stok');
  if (auth.errorResponse) return auth.errorResponse;
  if (auth.user.role === 'admin_cs') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Role Admin CS tidak memiliki akses Smart Restock.' },
      { status: 403 }
    );
  }
  const canSeeHpp =
    auth.user.role === 'owner' || auth.permissions.includes('keuangan');

  const { searchParams } = new URL(req.url);
  const parseClampedInt = (val: string | null, def: number, min: number, max: number) => {
    const n = Number(val ?? def);
    return Number.isFinite(n) ? Math.min(max, Math.max(min, Math.round(n))) : def;
  };
  const windowDays = parseClampedInt(searchParams.get('window_days'), 14, 7, 90);
  const targetCoverDays = parseClampedInt(searchParams.get('cover_days'), 21, 7, 90);
  const leadTimeDays = parseClampedInt(searchParams.get('lead_days'), 7, 1, 30);

  const today = getTodayDateWIB();
  const startDate = shiftDateYmd(today, -(windowDays - 1));

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    const rows: RestockPlanRow[] = DEMO_VARIANTS.map((v, idx) => {
      const sold = Math.max(0, 28 - idx * 5);
      const velocity = Number((sold / windowDays).toFixed(2));
      const daysLeft = velocity > 0 ? Number((v.stock_qty / velocity).toFixed(1)) : null;
      const targetQty = Math.ceil(velocity * targetCoverDays);
      const recQty = Math.max(0, targetQty - v.stock_qty);
      const urgency: RestockPlanRow['urgency'] =
        velocity === 0
          ? v.stock_qty <= v.min_stock_alert
            ? 'segera'
            : 'belum_terjual'
          : (daysLeft ?? 999) <= leadTimeDays
            ? 'kritis'
            : (daysLeft ?? 999) <= Math.round(targetCoverDays * 0.65)
              ? 'segera'
              : 'aman';
      return {
        variant_id: v.id,
        sku: v.sku,
        product_name: v.product_name,
        category: v.category,
        color: v.color,
        size: v.size,
        hpp: canSeeHpp ? v.hpp : 0,
        stock_qty: v.stock_qty,
        min_stock_alert: v.min_stock_alert,
        sold_in_window: sold,
        daily_velocity: velocity,
        days_of_stock: daysLeft,
        recommended_po_qty: recQty,
        estimated_po_cost: canSeeHpp ? recQty * v.hpp : 0,
        urgency,
      };
    });
    return NextResponse.json({
      ok: true,
      is_demo: true,
      window_days: windowDays,
      cover_days: targetCoverDays,
      lead_days: leadTimeDays,
      rows,
    });
  }

  // 1. Ambil seluruh varian & seluruh order non-cancel di periode windowDays secara paralel
  const [variantsAll, ordersAll] = await Promise.all([
    (async () => {
      const acc: Array<Record<string, unknown>> = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from('product_variants')
          .select('id, sku, color, size, hpp, stock_qty, min_stock_alert, products!inner(name, category)')
          .order('sku', { ascending: true })
          .range(from, from + 999);
        if (error) throw error;
        if (!data || data.length === 0) break;
        acc.push(...(data as Array<Record<string, unknown>>));
        if (data.length < 1000) break;
      }
      return acc;
    })(),
    (async () => {
      const acc: string[] = [];
      for (let from = 0; ; from += 1000) {
        const { data, error } = await supabase
          .from('orders')
          .select('id')
          .neq('status', 'cancelled')
          .gte('order_date', startDate)
          .lte('order_date', today)
          .order('id', { ascending: true })
          .range(from, from + 999);
        if (error) throw error;
        if (!data || data.length === 0) break;
        for (const o of data) acc.push(String(o.id));
        if (data.length < 1000) break;
      }
      return acc;
    })(),
  ]).catch((err) => {
    return [null, err] as const;
  });

  if (variantsAll === null) {
    return NextResponse.json(
      { ok: false, error: (ordersAll as Error)?.message || 'Gagal memuat data restock.' },
      { status: 500 }
    );
  }

  const orderIds = ordersAll as string[];
  const soldByVariantId = new Map<string, number>();
  const soldByUnmatchedSku = new Map<string, number>();

  const chunks: string[][] = [];
  for (let i = 0; i < orderIds.length; i += 100) {
    chunks.push(orderIds.slice(i, i + 100));
  }
  for (let i = 0; i < chunks.length; i += 5) {
    const wave = chunks.slice(i, i + 5);
    const resList = await Promise.all(
      wave.map((chunk) =>
        supabase
          .from('order_items')
          .select('variant_id, sku, qty')
          .in('order_id', chunk)
          .limit(1000)
      )
    );
    for (const res of resList) {
      for (const it of (res.data ?? []) as Array<Record<string, unknown>>) {
        const qty = Math.max(0, Number(it.qty || 0));
        if (it.variant_id) {
          const vid = String(it.variant_id);
          soldByVariantId.set(vid, (soldByVariantId.get(vid) || 0) + qty);
        } else {
          const sku = String(it.sku || '').trim().toUpperCase();
          if (sku) {
            soldByUnmatchedSku.set(sku, (soldByUnmatchedSku.get(sku) || 0) + qty);
          }
        }
      }
    }
  }

  const rows: RestockPlanRow[] = variantsAll.map((v) => {
    const prod = v.products as { name?: string; category?: string } | null;
    const vid = String(v.id);
    const sku = String(v.sku || '').trim().toUpperCase();
    const hpp = canSeeHpp ? Number(v.hpp || 0) : 0;
    const stockQty = Number(v.stock_qty || 0);
    const minAlert = Number(v.min_stock_alert || 5);
    const sold = (soldByVariantId.get(vid) || 0) + (soldByUnmatchedSku.get(sku) || 0);
    const velocity = Number((sold / windowDays).toFixed(2));
    const daysOfStock = velocity > 0 ? Number((stockQty / velocity).toFixed(1)) : null;

    // Target stok = kebutuhan selama targetCoverDays (atau minimal 2x min_stock_alert jika stok <= minAlert)
    const demandTarget =
      velocity > 0
        ? Math.ceil(velocity * targetCoverDays)
        : stockQty <= minAlert
          ? Math.max(minAlert * 2, 10)
          : 0;
    const recQty = Math.max(0, demandTarget - stockQty);

    let urgency: RestockPlanRow['urgency'] = 'belum_terjual';
    if (velocity > 0) {
      if ((daysOfStock ?? 999) <= leadTimeDays || stockQty <= minAlert) {
        urgency = 'kritis';
      } else if ((daysOfStock ?? 999) <= Math.max(leadTimeDays + 5, Math.round(targetCoverDays * 0.65))) {
        urgency = 'segera';
      } else {
        urgency = 'aman';
      }
    } else if (stockQty <= minAlert) {
      urgency = 'segera';
    }

    return {
      variant_id: vid,
      sku,
      product_name: String(prod?.name || '-'),
      category: String(prod?.category || 'Fashion'),
      color: String(v.color || '-'),
      size: String(v.size || '-'),
      hpp,
      stock_qty: stockQty,
      min_stock_alert: minAlert,
      sold_in_window: sold,
      daily_velocity: velocity,
      days_of_stock: daysOfStock,
      recommended_po_qty: recQty,
      estimated_po_cost: Math.round(recQty * hpp),
      urgency,
    };
  });

  const urgencyOrder: Record<RestockPlanRow['urgency'], number> = {
    kritis: 0,
    segera: 1,
    aman: 2,
    belum_terjual: 3,
  };
  rows.sort(
    (a, b) =>
      urgencyOrder[a.urgency] - urgencyOrder[b.urgency] ||
      b.sold_in_window - a.sold_in_window ||
      a.stock_qty - b.stock_qty
  );

  return NextResponse.json({
    ok: true,
    is_demo: false,
    window_days: windowDays,
    cover_days: targetCoverDays,
    lead_days: leadTimeDays,
    rows,
  });
}

// 1-Klik Buat Draft PO Konveksi dari Rekomendasi Smart Restock
export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang'], 'konveksi');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    supplier_name?: string;
    due_date?: string;
    notes?: string;
    items?: Array<{
      variant_id?: string;
      sku: string;
      product_name: string;
      color?: string;
      size?: string;
      qty: number;
      unit_cost: number;
    }>;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const supplierName = String(body.supplier_name || 'Konveksi Utama').trim();
  const items = Array.isArray(body.items)
    ? body.items.filter((it) => Number(it.qty || 0) > 0)
    : [];
  if (items.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Pilih minimal 1 SKU dengan qty > 0 untuk dibuat PO Konveksi.' },
      { status: 400 }
    );
  }

  const today = getTodayDateWIB();
  const poNumber = `PO-RST-${today.replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    const totalQtyDemo = items.reduce((s, it) => s + Math.round(Number(it.qty)), 0);
    return NextResponse.json({
      ok: true,
      is_demo: true,
      po_number: poNumber,
      message: `Mode Demo: Draft PO ${poNumber} (${items.length} SKU, ${totalQtyDemo} pcs) berhasil dibuat!`,
    });
  }

  // Auto-isi HPP asli dari DB jika role non-keuangan mengirim unit_cost=0
  const variantIdsNeedCost = items
    .filter((it) => it.variant_id && Number(it.unit_cost || 0) <= 0)
    .map((it) => it.variant_id as string);
  const dbHppMap = new Map<string, number>();
  if (variantIdsNeedCost.length > 0) {
    const { data: vCosts } = await supabase
      .from('product_variants')
      .select('id, hpp')
      .in('id', variantIdsNeedCost);
    for (const vc of (vCosts ?? []) as Array<{ id: string; hpp: number }>) {
      dbHppMap.set(String(vc.id), Number(vc.hpp || 0));
    }
  }

  const resolvedItems = items.map((it) => {
    const qty = Math.max(1, Math.round(Number(it.qty)));
    const passedCost = Math.max(0, Number(it.unit_cost || 0));
    const cost =
      passedCost > 0
        ? passedCost
        : it.variant_id
          ? dbHppMap.get(it.variant_id) ?? 0
          : 0;
    return { ...it, qty, unit_cost: cost };
  });

  const totalQty = resolvedItems.reduce((s, it) => s + it.qty, 0);
  const subtotal = resolvedItems.reduce((s, it) => s + it.qty * it.unit_cost, 0);

  const { data: po, error: poErr } = await supabase
    .from('konveksi_purchases')
    .insert({
      po_number: poNumber,
      purchase_date: today,
      supplier_name: supplierName,
      payment_status: 'unpaid',
      total_qty: totalQty,
      subtotal_amount: subtotal,
      shipping_cost: 0,
      other_cost: 0,
      total_amount: subtotal,
      paid_amount: 0,
      remaining_amount: subtotal,
      due_date: body.due_date || shiftDateYmd(today, 14),
      stock_synced: false,
      notes:
        body.notes?.trim() ||
        'Draft PO otomatis dari Smart Restock Planner (belum masuk stok sampai barang datang)',
      created_by: auth.user.full_name || auth.user.username,
    })
    .select('id, po_number')
    .single();

  if (poErr || !po) {
    return NextResponse.json(
      { ok: false, error: poErr?.message || 'Gagal membuat Draft PO Konveksi.' },
      { status: 500 }
    );
  }

  const itemPayloads = resolvedItems.map((it) => ({
    purchase_id: po.id,
    variant_id: it.variant_id || null,
    sku: String(it.sku || '').toUpperCase() || null,
    item_name: it.product_name || it.sku,
    color: it.color || '-',
    size: it.size || 'All Size',
    qty: it.qty,
    unit_cost: it.unit_cost,
    subtotal: it.qty * it.unit_cost,
  }));

  const { error: itemErr } = await supabase
    .from('konveksi_purchase_items')
    .insert(itemPayloads);
  if (itemErr) {
    return NextResponse.json({ ok: false, error: itemErr.message }, { status: 500 });
  }

  await logActivity(auth.user, {
    module: 'restock',
    action: 'create_draft_po',
    target_id: po.po_number,
    summary: `Buat Draft PO Konveksi ${po.po_number} ke ${supplierName} (${items.length} SKU, ${totalQty} pcs)`,
    metadata: { po_number: po.po_number, supplier_name: supplierName, total_qty: totalQty, subtotal },
  });

  return NextResponse.json({
    ok: true,
    po_id: po.id,
    po_number: po.po_number,
    message: `Draft PO ${po.po_number} (${items.length} SKU, ${totalQty} pcs) berhasil masuk ke menu Pembelian Konveksi!`,
  });
}
