import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { invalidateServerCache } from '@/lib/server-ttl-cache';
import { triggerAutoStockSyncSafe } from '@/lib/stock-auto-sync';
import { loadCatalogMatcher } from '@/lib/sku-matcher';
import {
  canonicalizeTrackingForCourier,
  expandSicepatTrackingVariants,
} from '@/lib/tracking-utils';
import { Channel } from '@/lib/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

export interface ImportedOrderRow {
  order_no: string;
  channel: Channel;
  order_date: string;
  customer_name?: string;
  status?: string;
  sku: string;
  product_name: string;
  color?: string;
  size?: string;
  variant_id?: string;
  qty: number;
  gross_amount: number;
  admin_fee: number;
  net_amount: number;
  tracking_no?: string;
  courier?: string;
  order_note?: string;
  store_name?: string;
}

function getTrackingVariants(code: string): string[] {
  return expandSicepatTrackingVariants(code);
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

  // Jika jenis data = BARANG MASUK -> cocokkan SKU (exact + fuzzy produk/warna/ukuran) lalu tambah stok
  if (dataType === 'barang_masuk') {
    const { variants, matchItem } = await loadCatalogMatcher(supabase);
    const variantById = new Map(variants.map((v) => [v.id, v]));

    const unmatched = new Set<string>();
    const unmatchedDetailMap = new Map<
      string,
      { sku: string; product_name: string; order_count: number; total_qty: number }
    >();
    const movements: Array<{
      variant_id: string;
      movement_type: 'in';
      qty_change: number;
      reference_type: string;
      reference_id: string;
      notes: string;
      created_by: string;
    }> = [];
    let totalPcsAdded = 0;

    for (const r of rows) {
      const qty = Math.max(1, Math.round(Number(r.qty || 1)));
      let matched = r.variant_id ? variantById.get(String(r.variant_id)) ?? null : null;
      if (!matched) {
        const res = matchItem({
          sku: r.sku,
          product_name: r.product_name,
          color: r.color,
          size: r.size,
        });
        matched = res.matched;
      }

      if (!matched) {
        const label =
          [r.product_name, r.color, r.size].filter(Boolean).join(' / ') ||
          String(r.sku || '').trim();
        if (label) {
          unmatched.add(label);
          const key = label.toUpperCase();
          const cur = unmatchedDetailMap.get(key) ?? {
            sku: String(r.sku || '').trim() || label,
            product_name:
              [r.product_name, r.color, r.size].filter(Boolean).join(' • ') ||
              String(r.sku || 'Produk Belum Terdaftar'),
            order_count: 0,
            total_qty: 0,
          };
          cur.order_count += 1;
          cur.total_qty += qty;
          unmatchedDetailMap.set(key, cur);
        }
        continue;
      }

      totalPcsAdded += qty;
      movements.push({
        variant_id: matched.id,
        movement_type: 'in',
        qty_change: qty,
        reference_type: 'excel_import',
        reference_id: r.order_no || `IN-${Date.now()}`,
        notes: `Barang Masuk Excel (${matched.sku}${r.order_note ? ` — ${r.order_note}` : ''})`,
        created_by: auth.user.full_name || auth.user.username,
      });
    }

    const unmatchedDetailsIn = Array.from(unmatchedDetailMap.values()).sort(
      (a, b) => b.total_qty - a.total_qty
    );

    // TOLAK KETAT jika ada SATU PUN baris barang masuk yang tidak cocok di Master Produk agar stok tidak meleset!
    if (unmatchedDetailsIn.length > 0) {
      return NextResponse.json(
        {
          ok: false,
          requires_correction: true,
          unmatched_count: unmatchedDetailsIn.reduce((s, u) => s + u.order_count, 0),
          error: `DATA DITOLAK: Ditemukan ${unmatchedDetailsIn.length} produk/SKU Barang Masuk belum ada di Master Produk (${Array.from(unmatched).slice(0, 5).join(', ')}). Mohon lakukan pembetulan SKU atau hapus baris tersebut sebelum menyimpan!`,
          unmatched_skus: Array.from(unmatched),
          unmatched_details: unmatchedDetailsIn,
        },
        { status: 400 }
      );
    }

    if (movements.length === 0) {
      return NextResponse.json(
        {
          ok: false,
          requires_correction: true,
          error: `0 dari ${rows.length} baris valid untuk Barang Masuk.`,
          unmatched_skus: Array.from(unmatched),
          unmatched_details: unmatchedDetailsIn,
        },
        { status: 400 }
      );
    }

    for (let i = 0; i < movements.length; i += 200) {
      const chunk = movements.slice(i, i + 200);
      const { error: mvErr } = await supabase.from('inventory_movements').insert(chunk);
      if (mvErr) {
        return NextResponse.json(
          { ok: false, error: `Gagal menyimpan mutasi stok: ${mvErr.message}` },
          { status: 500 }
        );
      }
    }

    await logActivity(auth.user, {
      module: 'upload',
      action: 'import_stock_in',
      target_id: defaultStoreName,
      summary: `Barang Masuk Excel: ${movements.length} SKU (+${totalPcsAdded} pcs)${unmatched.size > 0 ? `, ${unmatched.size} belum cocok` : ''}`,
      metadata: {
        total_rows: rows.length,
        matched_rows: movements.length,
        total_pcs_added: totalPcsAdded,
        unmatched_count: unmatched.size,
      },
    });

    return NextResponse.json({
      ok: true,
      is_demo: false,
      summary: {
        total_rows: rows.length,
        orders_inserted: movements.length,
        orders_skipped_duplicate: unmatched.size,
        stock_deducted_items: totalPcsAdded,
        unmatched_skus: Array.from(unmatched),
        unmatched_details: unmatchedDetailsIn,
      },
      message: `Barang Masuk berhasil! ${movements.length} baris SKU (+${totalPcsAdded} pcs) ditambahkan ke stok gudang${unmatched.size > 0 ? ` • ⚠️ ${unmatched.size} produk belum terdaftar di Master Produk!` : ''}.`,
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
  const existingSet = new Set<string>();
  const orderChunks: string[][] = [];
  for (let i = 0; i < orderNos.length; i += 200) {
    orderChunks.push(orderNos.slice(i, i + 200));
  }
  for (let i = 0; i < orderChunks.length; i += 4) {
    const resList = await Promise.all(
      orderChunks.slice(i, i + 4).map((chunk) =>
        supabase.from('orders').select('order_no').in('order_no', chunk)
      )
    );
    for (const res of resList) {
      for (const o of (res.data ?? []) as Array<{ order_no: string }>) {
        existingSet.add(o.order_no);
      }
    }
  }

  // Ambil shipments yang sudah ada berdasarkan tracking_no + varian leading-zero SiCepat (validasi 2 arah dengan scan gudang)
  const allTrackingNos = Array.from(
    new Set(
      normalizedRows.flatMap((r) =>
        getTrackingVariants(String(r.tracking_no || '').trim().toUpperCase())
      )
    )
  );
  const existingShipmentByTracking = new Map<
    string,
    {
      id: string;
      tracking_no: string;
      order_no: string | null;
      delivery_status: string;
      scanned_by: string | null;
      item_summary: string | null;
      order_note: string | null;
    }
  >();
  for (let i = 0; i < allTrackingNos.length; i += 200) {
    const chunk = allTrackingNos.slice(i, i + 200);
    const { data: shpRows } = await supabase
      .from('shipments')
      .select('id, tracking_no, order_no, delivery_status, scanned_by, item_summary, order_note')
      .in('tracking_no', chunk);
    for (const s of (shpRows ?? []) as Array<Record<string, unknown>>) {
      const tn = String(s.tracking_no || '').trim().toUpperCase();
      if (!tn) continue;
      const entry = {
        id: String(s.id),
        tracking_no: tn,
        order_no: s.order_no ? String(s.order_no) : null,
        delivery_status: String(s.delivery_status || 'shipped'),
        scanned_by: s.scanned_by ? String(s.scanned_by) : null,
        item_summary: s.item_summary ? String(s.item_summary) : null,
        order_note: s.order_note ? String(s.order_note) : null,
      };
      for (const variantKey of getTrackingVariants(tn)) {
        if (!existingShipmentByTracking.has(variantKey)) {
          existingShipmentByTracking.set(variantKey, entry);
        }
      }
    }
  }

  // Ambil seluruh SKU product_variants (SKU-first multi-toko matcher) + pengaturan biaya marketplace
  const [{ variants: catalogVariants, matchItem: matchCatalogItem }, { data: feeRows }] =
    await Promise.all([
      loadCatalogMatcher(supabase),
      supabase.from('marketplace_fee_settings').select('*'),
    ]);
  const catalogById = new Map(catalogVariants.map((v) => [v.id, v]));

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

  // VALIDASI KETAT PRE-INSERT: Tolak seluruh batch jika ada SATU PUN item pesanan yang tidak ada di Master Produk!
  // Ini mencegah salah potong stok / HPP nol masuk ke database sebelum operator melakukan pembetulan SKU.
  const preCheckUnmatchedMap = new Map<
    string,
    { sku: string; product_name: string; order_count: number; total_qty: number }
  >();
  let preCheckUnmatchedRows = 0;

  for (const [orderNo, items] of grouped.entries()) {
    // Jika order sudah ada di DB (duplikat), tidak perlu ditolak karena akan dilewati
    if (existingSet.has(orderNo)) continue;
    for (const item of items) {
      const matched =
        (item.variant_id ? catalogById.get(String(item.variant_id)) : undefined) ??
        matchCatalogItem({
          sku: item.sku,
          product_name: item.product_name,
          color: item.color,
          size: item.size,
        }).matched;
      if (!matched) {
        preCheckUnmatchedRows += 1;
        const skuUpper = String(item.sku || '').trim().toUpperCase();
        const keyLabel =
          skuUpper && skuUpper !== 'UNKNOWN'
            ? skuUpper
            : String(item.product_name || 'UNKNOWN').trim().toUpperCase();
        const qty = Math.max(1, Math.round(Number(item.qty || 1)));
        const cur = preCheckUnmatchedMap.get(keyLabel) ?? {
          sku: skuUpper || 'UNKNOWN',
          product_name: item.product_name || skuUpper || 'Produk Belum Terdaftar',
          order_count: 0,
          total_qty: 0,
        };
        cur.order_count += 1;
        cur.total_qty += qty;
        preCheckUnmatchedMap.set(keyLabel, cur);
      }
    }
  }

  if (preCheckUnmatchedRows > 0) {
    const preUnmatchedDetails = Array.from(preCheckUnmatchedMap.values()).sort(
      (a, b) => b.total_qty - a.total_qty
    );
    return NextResponse.json(
      {
        ok: false,
        requires_correction: true,
        unmatched_count: preCheckUnmatchedRows,
        unmatched_skus: preUnmatchedDetails.map((u) => u.sku),
        unmatched_details: preUnmatchedDetails,
        error: `DATA DITOLAK! ${preCheckUnmatchedRows} baris pesanan (${preUnmatchedDetails.length} produk/SKU) tidak ditemukan di Master Produk. Mohon lakukan pembetulan SKU terlebih dahulu agar tidak salah potong stok!`,
      },
      { status: 400 }
    );
  }

  let ordersInserted = 0;
  let ordersSkippedDuplicate = 0;
  let stockDeductedItems = 0;
  let shipmentsAutoMatched = 0;
  let shipmentsPendingScan = 0;
  const unmatchedSkus = new Set<string>();
  const unmatchedDetailMap = new Map<
    string,
    { sku: string; product_name: string; order_count: number; total_qty: number }
  >();

  // Helper sinkronisasi resi 2 arah:
  // - Jika resi SUDAH discan gudang (shipped/delivered), isi ID Pesanan & Nama Barang TANPA menimpa bukti scan gudang!
  // - Jika resi BELUM discan gudang, simpan dengan status 'pending_scan' (menunggu validasi scan gudang) — BUKAN 'delivered'!
  const syncShipmentFromOrder = async (params: {
    trackingNo: string;
    orderNo: string;
    channel: Channel;
    storeName: string;
    courier: string;
    isCancelled: boolean;
    isReturned: boolean;
    isFromPdfLabel: boolean;
    itemSummary: string | null;
    orderNote: string | null;
  }) => {
    const existingShp = existingShipmentByTracking.get(params.trackingNo);
    const alreadyScannedOrTerminal =
      existingShp &&
      (existingShp.delivery_status === 'shipped' ||
        existingShp.delivery_status === 'delivered' ||
        existingShp.delivery_status === 'cancelled' ||
        existingShp.delivery_status === 'returned');

    if (alreadyScannedOrTerminal) {
      const updatePayload: Record<string, unknown> = {
        order_no: params.orderNo,
        channel: params.channel,
        store_name: params.storeName,
        item_summary: params.itemSummary || existingShp.item_summary,
        order_note: params.orderNote || existingShp.order_note,
      };
      if (params.courier && params.courier !== 'Lainnya') {
        updatePayload.courier = params.courier;
      }
      if (params.isCancelled && existingShp.delivery_status !== 'cancelled') {
        updatePayload.delivery_status = 'cancelled';
        updatePayload.is_pinned = true;
        updatePayload.issue_tag = 'Pesanan Dibatalkan (Upload Pesanan)';
      } else if (
        params.isReturned &&
        existingShp.delivery_status !== 'returned' &&
        existingShp.delivery_status !== 'cancelled'
      ) {
        updatePayload.delivery_status = 'returned';
      }

      await supabase
        .from('shipments')
        .update(updatePayload)
        .eq('id', existingShp.id);
      if (
        existingShp.delivery_status === 'shipped' ||
        existingShp.delivery_status === 'delivered'
      ) {
        shipmentsAutoMatched += 1;
      }
      const nextEntry = {
        ...existingShp,
        order_no: params.orderNo,
        item_summary:
          (updatePayload.item_summary as string | null) ?? existingShp.item_summary,
        order_note:
          (updatePayload.order_note as string | null) ?? existingShp.order_note,
      };
      for (const vk of getTrackingVariants(existingShp.tracking_no)) {
        existingShipmentByTracking.set(vk, nextEntry);
      }
      return;
    }

    const shipmentStatus = params.isCancelled
      ? 'cancelled'
      : params.isReturned
        ? 'returned'
        : 'pending_scan';

    // Jika sudah ada baris pending_scan (termasuk beda awalan "00" SiCepat), update by ID agar tidak bikin baris duplikat!
    const canonicalTracking = canonicalizeTrackingForCourier(params.trackingNo);
    if (existingShp) {
      await supabase
        .from('shipments')
        .update({
          order_no: params.orderNo,
          channel: params.channel,
          store_name: params.storeName,
          courier: params.courier || 'Lainnya',
          delivery_status: shipmentStatus,
          item_summary: params.itemSummary || existingShp.item_summary,
          order_note: params.orderNote || existingShp.order_note,
          ...(params.isCancelled
            ? { is_pinned: true, issue_tag: 'Pesanan Dibatalkan (Upload Pesanan)' }
            : {}),
        })
        .eq('id', existingShp.id);
      const updatedEntry = {
        ...existingShp,
        order_no: params.orderNo,
        delivery_status: shipmentStatus,
        item_summary: params.itemSummary || existingShp.item_summary,
        order_note: params.orderNote || existingShp.order_note,
      };
      for (const vk of getTrackingVariants(existingShp.tracking_no)) {
        existingShipmentByTracking.set(vk, updatedEntry);
      }
      return;
    }

    const { data: upsertedShp } = await supabase
      .from('shipments')
      .upsert(
        {
          tracking_no: canonicalTracking,
          order_no: params.orderNo,
          channel: params.channel,
          store_name: params.storeName,
          courier: params.courier || 'Lainnya',
          scanned_by: params.isFromPdfLabel
            ? 'pdf-upload (menunggu scan)'
            : 'pesanan-upload (menunggu scan)',
          delivery_status: shipmentStatus,
          item_summary: params.itemSummary || null,
          order_note: params.orderNote || null,
          ...(params.isCancelled
            ? { is_pinned: true, issue_tag: 'Pesanan Dibatalkan (Upload Pesanan)' }
            : {}),
        },
        { onConflict: 'tracking_no' }
      )
      .select('id')
      .maybeSingle();

    const newEntry = {
      id: String(upsertedShp?.id || canonicalTracking),
      tracking_no: canonicalTracking,
      order_no: params.orderNo,
      delivery_status: shipmentStatus,
      scanned_by: params.isFromPdfLabel
        ? 'pdf-upload (menunggu scan)'
        : 'pesanan-upload (menunggu scan)',
      item_summary: params.itemSummary || null,
      order_note: params.orderNote || null,
    };
    for (const vk of getTrackingVariants(canonicalTracking)) {
      existingShipmentByTracking.set(vk, newEntry);
    }
    if (shipmentStatus === 'pending_scan') {
      shipmentsPendingScan += 1;
    }
  };

  interface PreparedOrderBatch {
    orderNo: string;
    orderPayload: Record<string, unknown>;
    itemPayloads: Array<{
      variant_id: string | null;
      sku: string;
      product_name: string;
      qty: number;
      unit_price: number;
      unit_hpp: number;
      subtotal: number;
    }>;
    movementPayloads: Array<{
      variant_id: string;
      movement_type: 'out';
      qty_change: number;
      reference_type: 'excel_import';
      reference_id: string;
      notes: string;
      created_by: string;
    }>;
    shipmentSync: {
      trackingNo: string;
      orderNo: string;
      channel: Channel;
      storeName: string;
      courier: string;
      isCancelled: boolean;
      isReturned: boolean;
      isFromPdfLabel: boolean;
      itemSummary: string | null;
      orderNote: string | null;
    } | null;
  }

  const preparedOrders: PreparedOrderBatch[] = [];
  const duplicateShipmentSyncs: Array<NonNullable<PreparedOrderBatch['shipmentSync']>> = [];

  for (const [orderNo, items] of grouped.entries()) {
    const first = items[0];
    const orderStatus = first.status || 'completed';
    const isCancelled = orderStatus === 'cancelled';
    const isReturned = orderStatus === 'returned';
    const combinedOrderNote = Array.from(
      new Set(
        items
          .map((i) => String(i.order_note || '').trim())
          .filter(Boolean)
      )
    ).join(' | ');
    const resolvedStoreName = String(first.store_name || defaultStoreName).trim() || 'SAPAPA';
    const trackingNo = first.tracking_no
      ? String(first.tracking_no).trim().toUpperCase()
      : '';
    const isFromPdfLabel = combinedOrderNote.includes('Label PDF');

    if (existingSet.has(orderNo)) {
      ordersSkippedDuplicate += 1;
      // Tetap sinkronkan resi jika belum terisi ATAU jika pesanan baru berubah status jadi batal/retur!
      if (trackingNo) {
        const fallbackSummary = items
          .map((i) => {
            const skuUpper = String(i.sku || '').trim().toUpperCase();
            const qty = Math.max(1, Math.round(Number(i.qty || 1)));
            return `${i.product_name || skuUpper || 'Produk Marketplace'} [${skuUpper || 'UNKNOWN'}] (x${qty})`;
          })
          .join('; ');
        const ex = existingShipmentByTracking.get(trackingNo);
        const needsStatusUpdate =
          (isCancelled && ex?.delivery_status !== 'cancelled') ||
          (isReturned && ex?.delivery_status !== 'returned' && ex?.delivery_status !== 'cancelled');
        if (!ex || !ex.order_no || !ex.item_summary || needsStatusUpdate) {
          duplicateShipmentSyncs.push({
            trackingNo,
            orderNo,
            channel: first.channel,
            storeName: resolvedStoreName,
            courier: first.courier || 'Lainnya',
            isCancelled,
            isReturned,
            isFromPdfLabel,
            itemSummary: fallbackSummary || null,
            orderNote: combinedOrderNote || null,
          });
        }
      }
      continue;
    }

    const grossAmount = isCancelled
      ? 0
      : items.reduce((s, i) => s + Number(i.gross_amount || 0), 0);
    let adminFee = isCancelled
      ? 0
      : items.reduce((s, i) => s + Number(i.admin_fee || 0), 0);
    let netAmount = isCancelled
      ? 0
      : Math.max(0, items.reduce((s, i) => s + Number(i.net_amount || 0), 0));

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
    const itemPayloads: PreparedOrderBatch['itemPayloads'] = [];
    const movementPayloads: PreparedOrderBatch['movementPayloads'] = [];

    for (const item of items) {
      const skuUpper = String(item.sku || '').trim().toUpperCase();
      const qty = Math.max(1, Math.round(Number(item.qty || 1)));
      const matched =
        (item.variant_id ? catalogById.get(String(item.variant_id)) : undefined) ??
        matchCatalogItem({
          sku: item.sku,
          product_name: item.product_name,
          color: item.color,
          size: item.size,
        }).matched;
      // Simpan HPP murni (tanpa ops_packing_cost) agar tidak double-deduct dengan tarif Rp 1.750/pcs di seluruh laporan laba!
      const unitHpp = matched ? matched.hpp : 0;
      const subtotal = Number(item.gross_amount || 0);
      const unitPrice = qty > 0 ? subtotal / qty : subtotal;

      if (!isCancelled) {
        totalHpp += unitHpp * qty;
      }

      if (!matched) {
        const keyLabel = skuUpper || String(item.product_name || 'UNKNOWN').trim().toUpperCase();
        if (keyLabel) {
          unmatchedSkus.add(keyLabel);
          const cur = unmatchedDetailMap.get(keyLabel) ?? {
            sku: skuUpper || 'UNKNOWN',
            product_name: item.product_name || skuUpper || 'Produk Belum Terdaftar',
            order_count: 0,
            total_qty: 0,
          };
          cur.order_count += 1;
          cur.total_qty += qty;
          unmatchedDetailMap.set(keyLabel, cur);
        }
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

    const itemSummaryText = itemPayloads
      .map((p) => `${p.product_name} [${p.sku}] (x${p.qty})`)
      .join('; ');

    preparedOrders.push({
      orderNo,
      orderPayload: {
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
      },
      itemPayloads,
      movementPayloads,
      shipmentSync: trackingNo
        ? {
            trackingNo,
            orderNo,
            channel: first.channel,
            storeName: resolvedStoreName,
            courier: first.courier || 'Lainnya',
            isCancelled,
            isReturned,
            isFromPdfLabel,
            itemSummary: itemSummaryText || null,
            orderNote: combinedOrderNote || null,
          }
        : null,
    });
  }

  // BATCH INSERT ORDERS -> ORDER_ITEMS -> INVENTORY_MOVEMENTS (jauh lebih cepat & anti timeout Vercel!)
  const insertedOrderIdByNo = new Map<string, string>();
  for (let i = 0; i < preparedOrders.length; i += 150) {
    const chunk = preparedOrders.slice(i, i + 150);
    const { data: insertedRows, error: ordBatchErr } = await supabase
      .from('orders')
      .insert(chunk.map((c) => c.orderPayload))
      .select('id, order_no');
    if (ordBatchErr) {
      return NextResponse.json(
        { ok: false, error: `Gagal menyimpan pesanan ke database: ${ordBatchErr.message}` },
        { status: 500 }
      );
    }
    for (const row of (insertedRows ?? []) as Array<{ id: string; order_no: string }>) {
      insertedOrderIdByNo.set(String(row.order_no), String(row.id));
    }
  }
  ordersInserted = insertedOrderIdByNo.size;

  const allOrderItemRows: Array<Record<string, unknown>> = [];
  const allMovementRows: PreparedOrderBatch['movementPayloads'] = [];
  const allNewShipmentSyncs: Array<NonNullable<PreparedOrderBatch['shipmentSync']>> = [];

  for (const po of preparedOrders) {
    const oid = insertedOrderIdByNo.get(po.orderNo);
    if (!oid) continue;
    for (const ip of po.itemPayloads) {
      allOrderItemRows.push({ ...ip, order_id: oid });
    }
    for (const mp of po.movementPayloads) {
      allMovementRows.push(mp);
    }
    if (po.shipmentSync) {
      allNewShipmentSyncs.push(po.shipmentSync);
    }
  }

  for (let i = 0; i < allOrderItemRows.length; i += 200) {
    const { error: oiErr } = await supabase
      .from('order_items')
      .insert(allOrderItemRows.slice(i, i + 200));
    if (oiErr) {
      return NextResponse.json(
        { ok: false, error: `Gagal menyimpan rincian item pesanan: ${oiErr.message}` },
        { status: 500 }
      );
    }
  }

  for (let i = 0; i < allMovementRows.length; i += 200) {
    const chunk = allMovementRows.slice(i, i + 200);
    const { error: mvErr } = await supabase.from('inventory_movements').insert(chunk);
    if (mvErr) {
      return NextResponse.json(
        { ok: false, error: `Gagal memotong stok gudang: ${mvErr.message}` },
        { status: 500 }
      );
    }
    stockDeductedItems += chunk.length;
  }

  // Sinkronisasi resi: batch-upsert untuk resi baru, paralel terkendali untuk update resi eksisting
  const combinedSyncs = [...allNewShipmentSyncs, ...duplicateShipmentSyncs];
  const freshShipmentsToUpsert: Array<Record<string, unknown>> = [];
  const existingSyncsToRun: Array<NonNullable<PreparedOrderBatch['shipmentSync']>> = [];
  const seenFreshTrackings = new Set<string>();

  for (const s of combinedSyncs) {
    const canon = canonicalizeTrackingForCourier(s.trackingNo);
    const hasExisting = Boolean(existingShipmentByTracking.get(s.trackingNo) || existingShipmentByTracking.get(canon));
    if (hasExisting || seenFreshTrackings.has(canon)) {
      existingSyncsToRun.push(s);
    } else {
      seenFreshTrackings.add(canon);
      const st = s.isCancelled ? 'cancelled' : s.isReturned ? 'returned' : 'pending_scan';
      freshShipmentsToUpsert.push({
        tracking_no: canon,
        order_no: s.orderNo,
        channel: s.channel,
        store_name: s.storeName,
        courier: s.courier || 'Lainnya',
        scanned_by: s.isFromPdfLabel
          ? 'pdf-upload (menunggu scan)'
          : 'pesanan-upload (menunggu scan)',
        delivery_status: st,
        item_summary: s.itemSummary || null,
        order_note: s.orderNote || null,
        ...(s.isCancelled
          ? { is_pinned: true, issue_tag: 'Pesanan Dibatalkan (Upload Pesanan)' }
          : {}),
      });
      if (st === 'pending_scan') shipmentsPendingScan += 1;
    }
  }

  for (let i = 0; i < freshShipmentsToUpsert.length; i += 200) {
    const chunk = freshShipmentsToUpsert.slice(i, i + 200);
    const { error: shpUpErr } = await supabase
      .from('shipments')
      .upsert(chunk, { onConflict: 'tracking_no' });
    if (shpUpErr) {
      return NextResponse.json(
        { ok: false, error: `Pesanan tersimpan, namun sinkronisasi resi gagal: ${shpUpErr.message}` },
        { status: 500 }
      );
    }
  }

  for (let i = 0; i < existingSyncsToRun.length; i += 20) {
    const batch = existingSyncsToRun.slice(i, i + 20);
    await Promise.all(batch.map((s) => syncShipmentFromOrder(s)));
  }

  const affectedVariantIds = Array.from(
    new Set(
      preparedOrders
        .flatMap((p) => p.movementPayloads)
        .map((m) => String(m.variant_id || ''))
        .filter(Boolean)
    )
  );
  if (affectedVariantIds.length > 0) {
    await triggerAutoStockSyncSafe(supabase, {
      variantIds: affectedVariantIds,
      triggerSource: 'excel_import_orders',
    });
  }
  invalidateServerCache();

  await logActivity(auth.user, {
    module: 'upload',
    action: 'import_orders',
    target_id: defaultStoreName,
    summary: `Impor ${ordersInserted} order baru (${ordersSkippedDuplicate} duplikat, ${shipmentsAutoMatched} resi scan gudang otomatis tervalidasi, ${shipmentsPendingScan} menunggu scan)`,
    metadata: {
      total_rows: rows.length,
      orders_inserted: ordersInserted,
      orders_skipped_duplicate: ordersSkippedDuplicate,
      stock_deducted_items: stockDeductedItems,
      shipments_auto_matched: shipmentsAutoMatched,
      shipments_pending_scan: shipmentsPendingScan,
      store_name: defaultStoreName,
    },
  });

  const unmatchedDetails = Array.from(unmatchedDetailMap.values()).sort(
    (a, b) => b.total_qty - a.total_qty
  );

  return NextResponse.json({
    ok: true,
    is_demo: false,
    summary: {
      total_rows: rows.length,
      orders_inserted: ordersInserted,
      orders_skipped_duplicate: ordersSkippedDuplicate,
      stock_deducted_items: stockDeductedItems,
      shipments_auto_matched: shipmentsAutoMatched,
      shipments_pending_scan: shipmentsPendingScan,
      unmatched_skus: Array.from(unmatchedSkus),
      unmatched_details: unmatchedDetails,
    },
    message: `Berhasil impor ${ordersInserted} order baru (${ordersSkippedDuplicate} duplikat dilewati)${shipmentsAutoMatched > 0 ? ` • ${shipmentsAutoMatched} resi scan gudang langsung cocok & tervalidasi` : ''}${shipmentsPendingScan > 0 ? ` • ${shipmentsPendingScan} resi menunggu scan gudang` : ''}${unmatchedDetails.length > 0 ? ` • ⚠️ ${unmatchedDetails.length} produk/SKU belum terdaftar di Master Produk!` : ''}.`,
  });
}
