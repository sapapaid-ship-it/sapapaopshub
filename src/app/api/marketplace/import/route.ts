import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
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
  order_note?: string;
  store_name?: string;
}

function normalizeToken(s: string): string {
  return s
    .toUpperCase()
    .replace(/CROPE/g, 'CROP')
    .replace(/ALL\s*SIZE/g, 'ALLSIZE')
    .replace(/BROKEN\s*WHITE/g, 'BW')
    .replace(/[^A-Z0-9]/g, '');
}

function buildSkuTokenSignature(sku: string): string {
  const tokens = sku
    .toUpperCase()
    .replace(/CROPE/g, 'CROP')
    .replace(/ALL\s*SIZE/g, 'ALLSIZE')
    .replace(/BROKEN\s*WHITE/g, 'BW')
    .split(/[-,\s/]+/)
    .map((t) => t.replace(/[^A-Z0-9]/g, ''))
    .filter(Boolean)
    .sort();
  return tokens.join('|');
}

async function fetchAllVariantsForMatching(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>
) {
  const all: Array<{
    id: string;
    sku: string;
    color: string;
    size: string;
    hpp: number;
    packing_cost: number;
  }> = [];
  for (let from = 0; ; from += 1000) {
    const { data } = await supabase
      .from('product_variants')
      .select('id, sku, color, size, hpp, packing_cost')
      .order('id', { ascending: true })
      .range(from, from + 999);
    if (!data || data.length === 0) break;
    for (const v of data) {
      all.push({
        id: String(v.id),
        sku: String(v.sku),
        color: String(v.color ?? ''),
        size: String(v.size ?? ''),
        hpp: Number(v.hpp || 0),
        packing_cost: Number(v.packing_cost || 0),
      });
    }
    if (data.length < 1000) break;
  }

  const exactMap = new Map<string, { id: string; sku: string; hpp: number }>();
  const compactMap = new Map<string, { id: string; sku: string; hpp: number }>();
  const sigMap = new Map<string, { id: string; sku: string; hpp: number }>();

  for (const v of all) {
    const entry = {
      id: v.id,
      sku: v.sku,
      hpp: v.hpp + v.packing_cost,
    };
    exactMap.set(v.sku.trim().toUpperCase(), entry);
    compactMap.set(normalizeToken(v.sku), entry);
    sigMap.set(buildSkuTokenSignature(v.sku), entry);
  }

  const findMatch = (rawSku: string) => {
    const clean = String(rawSku || '').trim().toUpperCase();
    if (!clean) return undefined;
    return (
      exactMap.get(clean) ??
      compactMap.get(normalizeToken(clean)) ??
      sigMap.get(buildSkuTokenSignature(clean))
    );
  };

  return { findMatch };
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang'], 'upload');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    rows?: ImportedOrderRow[];
    data_type?: 'barang_keluar_marketplace' | 'barang_keluar_reseller' | 'barang_masuk';
    store_name?: string;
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
  const defaultStoreName = String(body.store_name || '').trim() || 'SAPAPA';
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
    const { findMatch } = await fetchAllVariantsForMatching(supabase);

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
      const matched = findMatch(skuUpper);
      const qty = Math.max(1, Math.round(Number(r.qty || 1)));
      if (!matched) {
        if (skuUpper) unmatched.add(skuUpper);
        continue;
      }
      movements.push({
        variant_id: matched.id,
        movement_type: 'in',
        qty_change: qty,
        reference_type: 'excel_import',
        reference_id: r.order_no || `IN-${Date.now()}`,
        notes: `Import Barang Masuk Excel (${r.product_name || matched.sku})`,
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

  // Ambil seluruh SKU product_variants (paginated + smart matcher) + pengaturan biaya marketplace
  const [{ findMatch }, { data: feeRows }] = await Promise.all([
    fetchAllVariantsForMatching(supabase),
    supabase.from('marketplace_fee_settings').select('*'),
  ]);

  const feeMap = new Map<
    string,
    {
      admin_fee_pct: number;
      extra_program_fee_pct: number;
      fixed_fee_per_order: number;
      ops_packing_cost: number;
    }
  >();
  for (const f of feeRows ?? []) {
    feeMap.set(String(f.channel), {
      admin_fee_pct: Number(f.admin_fee_pct || 0),
      extra_program_fee_pct: Number(f.extra_program_fee_pct || 0),
      fixed_fee_per_order: Number(f.fixed_fee_per_order || 0),
      ops_packing_cost: Number(f.ops_packing_cost || 0),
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
    const orderStatus = first.status || 'completed';
    const isCancelled = orderStatus === 'cancelled';
    const isReturned = orderStatus === 'returned';

    const grossAmount = isCancelled
      ? 0
      : items.reduce((s, i) => s + Number(i.gross_amount || 0), 0);
    let adminFee = isCancelled
      ? 0
      : items.reduce((s, i) => s + Number(i.admin_fee || 0), 0);
    let netAmount = isCancelled
      ? 0
      : items.reduce((s, i) => s + Number(i.net_amount || 0), 0);

    // Jika file Excel tidak menyertakan kolom biaya admin (0), hitung otomatis dari marketplace_fee_settings
    if (!isCancelled && adminFee === 0 && grossAmount > 0) {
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

    const opsPackingPerPcs = feeMap.get(first.channel)?.ops_packing_cost ?? 0;

    for (const item of items) {
      const skuUpper = String(item.sku || '').trim().toUpperCase();
      const qty = Math.max(1, Math.round(Number(item.qty || 1)));
      const matched = findMatch(skuUpper);
      const unitHpp = (matched ? matched.hpp : 0) + opsPackingPerPcs;
      const subtotal = Number(item.gross_amount || 0);
      const unitPrice = qty > 0 ? subtotal / qty : subtotal;

      if (!isCancelled) {
        totalHpp += unitHpp * qty;
      }

      if (!matched && skuUpper) {
        unmatchedSkus.add(skuUpper);
      }

      itemPayloads.push({
        variant_id: matched ? matched.id : null,
        sku: matched ? matched.sku : skuUpper || 'UNKNOWN',
        product_name: item.product_name || skuUpper || 'Produk Marketplace',
        qty,
        unit_price: isCancelled ? 0 : unitPrice,
        unit_hpp: isCancelled ? 0 : unitHpp,
        subtotal: isCancelled ? 0 : subtotal,
      });

      if (matched && !isCancelled) {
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

    const combinedOrderNote = Array.from(
      new Set(
        items
          .map((i) => String(i.order_note || '').trim())
          .filter(Boolean)
      )
    ).join(' | ');

    const itemSummaryText = itemPayloads
      .map((p) => `${p.product_name} [${p.sku}] (x${p.qty})`)
      .join('; ');

    const resolvedStoreName = String(first.store_name || defaultStoreName).trim() || 'SAPAPA';

    const { data: insertedOrder, error: orderErr } = await supabase
      .from('orders')
      .insert({
        order_no: orderNo,
        channel: first.channel,
        store_name: resolvedStoreName,
        order_date: first.order_date,
        customer_name: first.customer_name || 'Customer Marketplace',
        status: first.status || 'completed',
        gross_amount: grossAmount,
        admin_fee: adminFee,
        net_amount: netAmount,
        total_hpp: totalHpp,
        notes: combinedOrderNote || `Imported from ${first.channel.toUpperCase()} Excel`,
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

    // Otomatis simpan nomor resi + rincian barang, status & catatan pesanan jika ada di file Excel/PDF
    if (first.tracking_no) {
      const trackingNo = String(first.tracking_no).trim().toUpperCase();
      const isFromPdfLabel = combinedOrderNote.includes('Label PDF');
      const shipmentStatus = isCancelled
        ? 'cancelled'
        : isReturned
          ? 'returned'
          : isFromPdfLabel
            ? 'pending_scan'
            : 'delivered';
      if (trackingNo) {
        await supabase
          .from('shipments')
          .upsert(
            {
              tracking_no: trackingNo,
              order_no: orderNo,
              channel: first.channel,
              store_name: resolvedStoreName,
              courier: first.courier || 'Lainnya',
              scanned_by: isFromPdfLabel ? 'pdf-upload (menunggu scan)' : 'excel-import',
              delivery_status: shipmentStatus,
              item_summary: itemSummaryText || null,
              order_note: combinedOrderNote || null,
            },
            { onConflict: 'tracking_no' }
          );
      }
    }
  }

  await logActivity(auth.user, {
    module: 'upload',
    action: 'import_orders',
    target_id: defaultStoreName,
    summary: `Impor ${ordersInserted} order baru (${ordersSkippedDuplicate} duplikat dilewati, ${stockDeductedItems} item potong stok)`,
    metadata: {
      total_rows: rows.length,
      orders_inserted: ordersInserted,
      orders_skipped_duplicate: ordersSkippedDuplicate,
      stock_deducted_items: stockDeductedItems,
      store_name: defaultStoreName,
    },
  });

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
