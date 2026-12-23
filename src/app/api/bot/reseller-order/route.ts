import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import { triggerAutoStockSyncSafe } from '@/lib/stock-auto-sync';
import { invalidateServerCache } from '@/lib/server-ttl-cache';

interface BotOrderItemInput {
  sku: string;
  qty: number;
  unit_price?: number;
}

export async function POST(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  let body: {
    order_no?: string;
    customer_name?: string;
    customer_phone?: string;
    notes?: string;
    items?: BotOrderItemInput[];
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const items = Array.isArray(body.items) ? body.items : [];
  if (items.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Minimal 1 item (sku, qty) wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Supabase belum dikonfigurasi (.env). Tidak dapat mencatat order reseller.',
      },
      { status: 503 }
    );
  }

  const orderNo =
    (body.order_no || '').trim() ||
    `RSL-${getTodayDateWIB().replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;

  // Cek duplikat order_no
  const { data: existingOrder } = await supabase
    .from('orders')
    .select('id, order_no')
    .eq('order_no', orderNo)
    .maybeSingle();

  if (existingOrder) {
    return NextResponse.json(
      { ok: false, error: `Order ${orderNo} sudah tercatat sebelumnya.` },
      { status: 409 }
    );
  }

  let grossAmount = 0;
  let totalHpp = 0;
  const resolvedItems: Array<{
    variant_id: string;
    sku: string;
    product_name: string;
    qty: number;
    unit_price: number;
    unit_hpp: number;
    subtotal: number;
  }> = [];
  const requestedQtyByVariant = new Map<string, { sku: string; stock_qty: number; total_qty: number }>();

  for (const item of items) {
    const sku = (item.sku || '').trim().toUpperCase();
    const qty = Number(item.qty);

    if (!sku || !Number.isInteger(qty) || qty <= 0) {
      return NextResponse.json(
        { ok: false, error: `Item tidak valid: ${JSON.stringify(item)}` },
        { status: 400 }
      );
    }
    if (
      item.unit_price !== undefined &&
      (!Number.isFinite(Number(item.unit_price)) || Number(item.unit_price) < 0)
    ) {
      return NextResponse.json(
        { ok: false, error: `Harga satuan tidak valid untuk SKU "${sku}".` },
        { status: 400 }
      );
    }

    const escapedSku = sku.replace(/[%_\\]/g, '\\$&');
    const { data: variant, error: varErr } = await supabase
      .from('product_variants')
      .select('id, sku, hpp, harga_reseller, stock_qty, products(name)')
      .ilike('sku', escapedSku)
      .maybeSingle();

    if (varErr || !variant) {
      return NextResponse.json(
        { ok: false, error: `SKU "${sku}" tidak ditemukan.` },
        { status: 404 }
      );
    }

    const agg = requestedQtyByVariant.get(variant.id) ?? {
      sku: variant.sku,
      stock_qty: Number(variant.stock_qty),
      total_qty: 0,
    };
    agg.total_qty += qty;
    requestedQtyByVariant.set(variant.id, agg);

    if (agg.stock_qty < agg.total_qty) {
      return NextResponse.json(
        {
          ok: false,
          error: `Stok ${variant.sku} tidak cukup (tersedia: ${agg.stock_qty}, total diminta: ${agg.total_qty}).`,
        },
        { status: 400 }
      );
    }

    const unitPrice =
      item.unit_price !== undefined
        ? Number(item.unit_price)
        : Number(variant.harga_reseller || 0);
    const unitHpp = Number(variant.hpp || 0);
    const subtotal = unitPrice * qty;
    const prod = variant.products as unknown as { name: string } | null;

    grossAmount += subtotal;
    totalHpp += unitHpp * qty;

    resolvedItems.push({
      variant_id: variant.id,
      sku: variant.sku,
      product_name: prod?.name ?? variant.sku,
      qty,
      unit_price: unitPrice,
      unit_hpp: unitHpp,
      subtotal,
    });
  }

  const { data: order, error: orderErr } = await supabase
    .from('orders')
    .insert({
      order_no: orderNo,
      channel: 'reseller',
      order_date: getTodayDateWIB(),
      customer_name: body.customer_name || 'Reseller WA',
      customer_phone: body.customer_phone || null,
      status: 'completed',
      gross_amount: grossAmount,
      admin_fee: 0,
      net_amount: grossAmount,
      total_hpp: totalHpp,
      notes: body.notes || 'Order reseller via Grok Bot WA',
    })
    .select()
    .single();

  if (orderErr || !order) {
    return NextResponse.json(
      { ok: false, error: orderErr?.message || 'Gagal membuat order.' },
      { status: 500 }
    );
  }

  const orderItemsPayload = resolvedItems.map((ri) => ({
    order_id: order.id,
    variant_id: ri.variant_id,
    sku: ri.sku,
    product_name: ri.product_name,
    qty: ri.qty,
    unit_price: ri.unit_price,
    unit_hpp: ri.unit_hpp,
    subtotal: ri.subtotal,
  }));

  const { error: itemsErr } = await supabase.from('order_items').insert(orderItemsPayload);
  if (itemsErr) {
    await supabase.from('orders').delete().eq('id', order.id);
    return NextResponse.json(
      { ok: false, error: `Gagal menyimpan detail item order: ${itemsErr.message}` },
      { status: 500 }
    );
  }

  // Potong stok otomatis via inventory_movements (trigger update stock_qty)
  const movementsPayload = resolvedItems.map((ri) => ({
    variant_id: ri.variant_id,
    movement_type: 'out',
    qty_change: -ri.qty,
    reference_type: 'bot',
    reference_id: orderNo,
    notes: `Order reseller ${orderNo} via Bot WA`,
    created_by: 'grok-bot',
  }));

  const { error: movErr } = await supabase.from('inventory_movements').insert(movementsPayload);
  if (movErr) {
    await supabase.from('order_items').delete().eq('order_id', order.id);
    await supabase.from('orders').delete().eq('id', order.id);
    return NextResponse.json(
      { ok: false, error: `Gagal memotong stok order: ${movErr.message}` },
      { status: 500 }
    );
  }

  await triggerAutoStockSyncSafe(supabase, {
    variantIds: Array.from(new Set(resolvedItems.map((ri) => String(ri.variant_id)))),
    triggerSource: 'bot_reseller_order',
  });
  invalidateServerCache('stock:');
  invalidateServerCache('produk:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('dashboard-insights:');
  invalidateServerCache('keuangan:');
  invalidateServerCache('operations:');
  invalidateServerCache('fulfillment:');

  return NextResponse.json({
    ok: true,
    message: `Order reseller ${orderNo} berhasil dicatat (${formatRupiah(grossAmount)}). Stok otomatis terpotong.`,
    data: {
      order_no: orderNo,
      gross_amount: grossAmount,
      estimated_profit: grossAmount - totalHpp,
      items: resolvedItems,
    },
  });
}
