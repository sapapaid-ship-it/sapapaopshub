import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { Channel } from '@/lib/types';

export interface ImportedOrderRow {
  order_no: string;
  channel: Channel;
  order_date: string;
  customer_name?: string;
  status?: string;
  sku: string;
  product_name: string;
  qty: number;
  gross_amount: number;
  admin_fee: number;
  net_amount: number;
  tracking_no?: string;
  courier?: string;
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang']);
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    rows?: ImportedOrderRow[];
    data_type?: 'barang_keluar_marketplace' | 'barang_keluar_reseller' | 'barang_masuk';
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const dataType = body.data_type || 'barang_keluar_marketplace';
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Tidak ada baris data untuk diimpor.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    const uniqueOrders = new Set(rows.map((r) => r.order_no));
    return NextResponse.json({
      ok: true,
      is_demo: true,
      summary: {
        total_rows: rows.length,
        orders_inserted: uniqueOrders.size,
        orders_skipped_duplicate: 0,
        stock_deducted_items: rows.length,
        unmatched_skus: [],
      },
      message: `Mode Demo (${dataType}): ${rows.length} baris berhasil disimulasikan.`,
    });
  }

  // Jika jenis data = BARANG MASUK -> langsung tambah stok via inventory_movements ('in')
  if (dataType === 'barang_masuk') {
    const allSkus = Array.from(
      new Set(rows.map((r) => String(r.sku || '').trim().toUpperCase()).filter(Boolean))
    );
    const { data: variants } = await supabase
      .from('product_variants')
      .select('id, sku')
      .in('sku', allSkus);

    const varMap = new Map<string, string>();
    for (const v of variants ?? []) {
      varMap.set(String(v.sku).toUpperCase(), v.id);
    }

    const unmatched = new Set<string>();
    const movements: Array<{
      variant_id: string;
      movement_type: 'in';
      qty_change: number;
      reference_type: string;
      reference_id: string;
      notes: string;
      created_by: string;
    }> = [];

    for (const r of rows) {
      const skuUpper = String(r.sku || '').trim().toUpperCase();
      const variantId = varMap.get(skuUpper);
      const qty = Math.max(1, Math.round(Number(r.qty || 1)));
      if (!variantId) {
        if (skuUpper) unmatched.add(skuUpper);
        continue;
      }
      movements.push({
        variant_id: variantId,
        movement_type: 'in',
        qty_change: qty,
        reference_type: 'excel_import',
        reference_id: r.order_no || `IN-${Date.now()}`,
        notes: `Import Barang Masuk Excel (${r.product_name || skuUpper})`,
        created_by: auth.user.full_name,
      });
    }

    if (movements.length > 0) {
      await supabase.from('inventory_movements').insert(movements);
    }

    return NextResponse.json({
      ok: true,
      is_demo: false,
      summary: {
        total_rows: rows.length,
        orders_inserted: movements.length,
        orders_skipped_duplicate: 0,
        stock_deducted_items: movements.length,
        unmatched_skus: Array.from(unmatched),
      },
      message: `Barang Masuk: ${movements.length} baris stok berhasil ditambahkan!`,
    });
  }

  // Jika barang_keluar_reseller, paksa channel = 'reseller' & admin_fee = 0
  const normalizedRows =
    dataType === 'barang_keluar_reseller'
      ? rows.map((r) => ({
          ...r,
          channel: 'reseller' as Channel,
          admin_fee: 0,
          net_amount: r.gross_amount,
        }))
      : rows;

  // Group rows by order_no (karena 1 order bisa punya beberapa item/SKU)
  const grouped = new Map<string, ImportedOrderRow[]>();
  for (const r of normalizedRows) {
    const orderNo = String(r.order_no || '').trim();
    if (!orderNo) continue;
    const list = grouped.get(orderNo) ?? [];
    list.push(r);
    grouped.set(orderNo, list);
  }

  const orderNos = Array.from(grouped.keys());
  const { data: existingOrders } = await supabase
    .from('orders')
    .select('order_no')
    .in('order_no', orderNos);

  const existingSet = new Set(
    (existingOrders ?? []).map((o: { order_no: string }) => o.order_no)
  );

  // Ambil daftar SKU yang ada di product_variants + pengaturan biaya marketplace
  const allSkus = Array.from(
    new Set(rows.map((r) => String(r.sku || '').trim().toUpperCase()).filter(Boolean))
  );
  const [{ data: variants }, { data: feeRows }] = await Promise.all([
    supabase
      .from('product_variants')
      .select('id, sku, hpp, packing_cost')
      .in('sku', allSkus),
    supabase.from('marketplace_fee_settings').select('*'),
  ]);

  const variantMap = new Map<string, { id: string; sku: string; hpp: number }>();
  for (const v of variants ?? []) {
    variantMap.set(String(v.sku).toUpperCase(), {
      id: v.id,
      sku: v.sku,
      hpp: Number(v.hpp) + Number(v.packing_cost ?? 0),
    });
  }

  const feeMap = new Map<
    string,
    { admin_fee_pct: number; extra_program_fee_pct: number; fixed_fee_per_order: number }
  >();
  for (const f of feeRows ?? []) {
    feeMap.set(String(f.channel), {
      admin_fee_pct: Number(f.admin_fee_pct || 0),
      extra_program_fee_pct: Number(f.extra_program_fee_pct || 0),
      fixed_fee_per_order: Number(f.fixed_fee_per_order || 0),
    });
  }

  let ordersInserted = 0;
  let ordersSkippedDuplicate = 0;
  let stockDeductedItems = 0;
  const unmatchedSkus = new Set<string>();

  for (const [orderNo, items] of grouped.entries()) {
    if (existingSet.has(orderNo)) {
      ordersSkippedDuplicate += 1;
      continue;
    }

    const first = items[0];
    const grossAmount = items.reduce((s, i) => s + Number(i.gross_amount || 0), 0);
    let adminFee = items.reduce((s, i) => s + Number(i.admin_fee || 0), 0);
    let netAmount = items.reduce((s, i) => s + Number(i.net_amount || 0), 0);

    // Jika file Excel tidak menyertakan kolom biaya admin (0), hitung otomatis dari marketplace_fee_settings
    if (adminFee === 0 && grossAmount > 0) {
      const feeCfg = feeMap.get(first.channel);
      if (feeCfg) {
        const pct = feeCfg.admin_fee_pct + feeCfg.extra_program_fee_pct;
        adminFee = Math.round((grossAmount * pct) / 100 + feeCfg.fixed_fee_per_order);
        netAmount = Math.max(0, grossAmount - adminFee);
      }
    }

    let totalHpp = 0;
    const itemPayloads: Array<{
      variant_id: string | null;
      sku: string;
      product_name: string;
      qty: number;
      unit_price: number;
      unit_hpp: number;
      subtotal: number;
    }> = [];

    const movementPayloads: Array<{
      variant_id: string;
      movement_type: 'out';
      qty_change: number;
      reference_type: 'excel_import';
      reference_id: string;
      notes: string;
      created_by: string;
    }> = [];

    for (const item of items) {
      const skuUpper = String(item.sku || '').trim().toUpperCase();
      const qty = Math.max(1, Math.round(Number(item.qty || 1)));
      const matched = variantMap.get(skuUpper);
      const unitHpp = matched ? matched.hpp : 0;
      const subtotal = Number(item.gross_amount || 0);
      const unitPrice = qty > 0 ? subtotal / qty : subtotal;

      totalHpp += unitHpp * qty;

      if (!matched && skuUpper) {
        unmatchedSkus.add(skuUpper);
      }

      itemPayloads.push({
        variant_id: matched ? matched.id : null,
        sku: skuUpper || 'UNKNOWN',
        product_name: item.product_name || skuUpper || 'Produk Marketplace',
        qty,
        unit_price: unitPrice,
        unit_hpp: unitHpp,
        subtotal,
      });

      if (matched) {
        movementPayloads.push({
          variant_id: matched.id,
          movement_type: 'out',
          qty_change: -qty,
          reference_type: 'excel_import',
          reference_id: orderNo,
          notes: `Import ${first.channel.toUpperCase()} - ${orderNo}`,
          created_by: 'excel-import',
        });
      }
    }

    const { data: insertedOrder, error: orderErr } = await supabase
      .from('orders')
      .insert({
        order_no: orderNo,
        channel: first.channel,
        order_date: first.order_date,
        customer_name: first.customer_name || 'Customer Marketplace',
        status: first.status || 'completed',
        gross_amount: grossAmount,
        admin_fee: adminFee,
        net_amount: netAmount,
        total_hpp: totalHpp,
        notes: `Imported from ${first.channel.toUpperCase()} Excel`,
      })
      .select('id')
      .single();

    if (orderErr || !insertedOrder) {
      continue;
    }

    ordersInserted += 1;

    await supabase.from('order_items').insert(
      itemPayloads.map((p) => ({
        ...p,
        order_id: insertedOrder.id,
      }))
    );

    if (movementPayloads.length > 0) {
      await supabase.from('inventory_movements').insert(movementPayloads);
      stockDeductedItems += movementPayloads.length;
    }

    // Otomatis simpan nomor resi terkirim jika ada di file Excel
    if (first.tracking_no) {
      const trackingNo = String(first.tracking_no).trim().toUpperCase();
      if (trackingNo) {
        await supabase
          .from('shipments')
          .upsert(
            {
              tracking_no: trackingNo,
              order_no: orderNo,
              channel: first.channel,
              courier: first.courier || 'Lainnya',
              scanned_by: 'excel-import',
              delivery_status: 'shipped',
            },
            { onConflict: 'tracking_no', ignoreDuplicates: true }
          );
      }
    }
  }

  return NextResponse.json({
    ok: true,
    is_demo: false,
    summary: {
      total_rows: rows.length,
      orders_inserted: ordersInserted,
      orders_skipped_duplicate: ordersSkippedDuplicate,
      stock_deducted_items: stockDeductedItems,
      unmatched_skus: Array.from(unmatchedSkus),
    },
    message: `Berhasil impor ${ordersInserted} order baru (${ordersSkippedDuplicate} duplikat dilewati).`,
  });
}
