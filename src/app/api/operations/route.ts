import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { requirePermission, requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import {
  DEMO_CASHFLOW,
  DEMO_HOSTS,
  DEMO_RETURNS,
  DEMO_VARIANTS,
} from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import { ReturnStatus } from '@/lib/types';
import {
  decodeOfflineOrderMeta,
  encodeOfflineOrderNotes,
  formatSequentialInvoiceNo,
  OfflineOrderMeta,
  OfflineSaleMode,
  resolveResellerUnitPrice,
  stripOfflineOrderMeta,
} from '@/lib/offline-invoice';
import { triggerAutoStockSyncSafe } from '@/lib/stock-auto-sync';

export const maxDuration = 60;

export async function GET() {
  const auth = await requireRole(
    ['owner', 'viewer', 'admin_gudang', 'admin_cs', 'admin_keuangan'],
    'operasional'
  );
  if (auth.errorResponse) return auth.errorResponse;
  const role = auth.user.role;
  const isOwner = role === 'owner' || role === 'viewer';
  const canSeeOpsAll = role === 'owner' || role === 'viewer' || role === 'admin_keuangan';

  const supabase = getSupabaseAdmin();

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      role,
      can_manage_all: canSeeOpsAll,
      variants: DEMO_VARIANTS.map((v) =>
        isOwner ? v : { ...v, hpp: 0, packing_cost: 0 }
      ),
      returns: role === 'admin_cs' ? [] : DEMO_RETURNS,
      hosts: canSeeOpsAll ? DEMO_HOSTS : [],
      cashflow: canSeeOpsAll ? DEMO_CASHFLOW : [],
      reseller_orders: [],
    });
  }

  const payload = await getOrComputeCached(
    `operations:${isOwner ? 1 : 0}:${canSeeOpsAll ? 1 : 0}:${role === 'admin_cs' ? 1 : 0}`,
    30_000,
    async () => {
      const [varRes, retRes, hostRes, cfRes, resOrdersRes] = await Promise.all([
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('product_variants')
          .select('id, sku, color, size, hpp, harga_fix, harga_reseller, stock_qty, products(name)')
          .order('sku', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 5000, initialParallel: true }
    ),
    role === 'admin_cs'
      ? Promise.resolve({ data: [] as Record<string, unknown>[], error: null })
      : supabase
          .from('returns')
          .select('*')
          .order('created_at', { ascending: false })
          .limit(40),
    canSeeOpsAll
      ? supabase
          .from('hosts_affiliates')
          .select('*')
          .order('session_date', { ascending: false })
          .limit(100)
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
    canSeeOpsAll
      ? fetchAllRows<Record<string, unknown>>(
          (from, to) =>
            supabase
              .from('cashflow')
              .select('id, flow_date, flow_type, category, channel, amount, description, reference_id, created_at')
              .order('flow_date', { ascending: false })
              .order('created_at', { ascending: false })
              .order('id', { ascending: false })
              .range(from, to),
          { pageSize: 1000, maxRows: 5000, initialParallel: true }
        )
      : Promise.resolve({ data: [] as Record<string, unknown>[], error: null }),
    fetchAllRows<Record<string, unknown>>(
      (from, to) =>
        supabase
          .from('orders')
          .select(
            `
        id,
        order_no,
        order_date,
        store_name,
        customer_name,
        customer_phone,
        gross_amount,
        total_hpp,
        notes,
        created_at,
        order_items (
          sku,
          product_name,
          qty,
          unit_price,
          unit_hpp,
          subtotal,
          product_variants ( color, size )
        )
      `
          )
          .eq('channel', 'reseller')
          .neq('status', 'cancelled')
          .order('order_date', { ascending: false })
          .order('created_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 5000, initialParallel: true }
    ),
  ]);

  const rawResOrders = (resOrdersRes.data ?? []) as Array<Record<string, unknown>>;
  const resOrderNos = rawResOrders
    .map((o) => String(o.order_no || ''))
    .filter(Boolean);

  const paidByOrderNo = new Map<string, number>();
  if (resOrderNos.length > 0) {
    // Paralelkan query cashflow per chunk 150 agar jauh lebih cepat
    const chunks: string[][] = [];
    for (let i = 0; i < resOrderNos.length; i += 150) {
      chunks.push(resOrderNos.slice(i, i + 150));
    }
    const resCfList = await Promise.all(
      chunks.map((slice) =>
        supabase
          .from('cashflow')
          .select('reference_id, amount')
          .eq('channel', 'reseller')
          .eq('flow_type', 'in')
          .in('reference_id', slice)
      )
    );
    for (const { data: resCf } of resCfList) {
      for (const c of (resCf ?? []) as Array<{ reference_id?: string; amount?: number }>) {
        const ref = String(c.reference_id || '');
        if (!ref) continue;
        paidByOrderNo.set(ref, (paidByOrderNo.get(ref) || 0) + Number(c.amount || 0));
      }
    }
  }

  const resellerOrders = rawResOrders.map((o) => {
    const orderNo = String(o.order_no || '');
    const rawGross = Number(o.gross_amount || 0);
    const rawNotes = String(o.notes || '');
    const storeName = String(o.store_name || '');

    const rawItems = Array.isArray(o.order_items)
      ? (o.order_items as Array<Record<string, unknown>>)
      : [];
    const items = rawItems.map((it) => {
      const pv = it.product_variants as { color?: string; size?: string } | null;
      return {
        sku: String(it.sku || '-'),
        product_name: String(it.product_name || '-'),
        color: String(pv?.color || '-'),
        size: String(pv?.size || 'All Size'),
        qty: Number(it.qty || 0),
        unit_price: Number(it.unit_price || 0),
        unit_hpp: isOwner ? Number(it.unit_hpp || 0) : 0,
        subtotal: Number(it.subtotal || 0),
      };
    });

    const itemsSubFallback = items.reduce((s, it) => s + it.subtotal, 0) || rawGross;
    const meta = decodeOfflineOrderMeta(rawNotes, storeName, orderNo, itemsSubFallback);
    const totalAmount =
      meta.sub > 0 ? Math.max(0, meta.sub - meta.disc + meta.ship) : rawGross;

    const cashPaid = paidByOrderNo.get(orderNo) ?? 0;
    const isMarkedUnpaid =
      rawNotes.includes('TEMPO') || rawNotes.includes('DP Rp') || rawNotes.includes('Belum Bayar');
    const paidAmount =
      cashPaid > 0
        ? Math.min(totalAmount, cashPaid)
        : isMarkedUnpaid
          ? 0
          : totalAmount;
    const remainingAmount = Math.max(0, totalAmount - paidAmount);
    const paymentStatus: 'lunas' | 'dp' | 'tempo' =
      remainingAmount <= 0 ? 'lunas' : paidAmount > 0 ? 'dp' : 'tempo';

    const totalHppVal = isOwner ? Number(o.total_hpp || 0) : 0;
    // gross_amount pada POST sudah = itemsNetRevenue (tanpa ongkir) -> jangan potong ongkir dua kali!
    const revenueExShip =
      meta.sub > 0 ? Math.max(0, meta.sub - meta.disc) : rawGross;
    const estProfit = isOwner ? revenueExShip - totalHppVal : 0;

    return {
      id: String(o.id),
      order_no: orderNo,
      order_date: String(o.order_date || ''),
      sale_mode: meta.mode,
      customer_name: String(o.customer_name || (meta.mode === 'offline' ? 'Pembeli Offline' : 'Reseller')),
      customer_phone: String(o.customer_phone || ''),
      subtotal_items: meta.sub || itemsSubFallback,
      discount_amount: meta.disc,
      shipping_fee: meta.ship,
      total_amount: totalAmount,
      total_hpp: totalHppVal,
      est_profit: estProfit,
      paid_amount: paidAmount,
      remaining_amount: remainingAmount,
      payment_status: paymentStatus,
      payment_method: meta.pm,
      notes: stripOfflineOrderMeta(rawNotes),
      items,
    };
  });

  const variants = (varRes.data ?? []).map((v: Record<string, unknown>) => {
    const prod = v.products as { name?: string } | null;
    return {
      id: v.id,
      sku: v.sku,
      color: v.color,
      size: v.size,
      hpp: isOwner ? Number(v.hpp) : 0,
      harga_fix: Number(v.harga_fix),
      harga_reseller: Number(v.harga_reseller),
      stock_qty: Number(v.stock_qty),
      product_name: prod?.name ?? '-',
    };
  });

      return {
        ok: true,
        is_demo: false,
        role,
        can_manage_all: canSeeOpsAll,
        variants,
        returns:
          role === 'admin_cs'
            ? []
            : ((retRes.data ?? []) as Array<Record<string, unknown>>).map((r) =>
                isOwner ? r : { ...r, refund_amount: 0 }
              ),
        hosts: canSeeOpsAll ? hostRes.data ?? [] : [],
        cashflow: canSeeOpsAll ? cfRes.data ?? [] : [],
        reseller_orders: resellerOrders,
      };
    }
  );

  return NextResponse.json(payload, {
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(
    ['owner', 'admin_gudang', 'admin_cs', 'admin_keuangan'],
    'operasional'
  );
  if (auth.errorResponse) return auth.errorResponse;
  const role = auth.user.role;

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const type = body.type as string;
  const canManageOpsAll = role === 'owner' || role === 'admin_keuangan';
  if (
    role === 'admin_cs' &&
    type !== 'reseller_order' &&
    type !== 'settle_reseller_payment'
  ) {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Admin CS hanya dapat input order & pelunasan reseller.' },
      { status: 403 }
    );
  }
  if ((type === 'create_cashflow' || type === 'create_host') && !canManageOpsAll) {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Hanya Owner & Admin Keuangan yang dapat mencatat Kas/Host.' },
      { status: 403 }
    );
  }
  invalidateServerCache('operations:');
  invalidateServerCache('stock:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('dashboard-insights:');
  invalidateServerCache('keuangan:');
  invalidateServerCache('seller-center:');
  invalidateServerCache('produk:');

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Data berhasil disimulasikan.',
      invoice:
        type === 'reseller_order'
          ? {
              order_no: `${String(body.sale_mode || '') === 'offline' ? 'INV-OFF' : 'INV-RSL'}-${getTodayDateWIB().replace(/-/g, '')}-001`,
              order_date: getTodayDateWIB(),
              sale_mode: String(body.sale_mode || '') === 'offline' ? 'offline' : 'reseller',
              customer_name: String(body.customer_name || 'Pembeli Offline'),
              customer_phone: String(body.customer_phone || ''),
              subtotal_items: Number(body.paid_amount || 0),
              discount_amount: Number(body.discount_amount || 0),
              shipping_fee: Number(body.shipping_fee || 0),
              payment_status: String(body.payment_status || 'lunas'),
              payment_method: String(body.payment_method || 'Tunai'),
              paid_amount: Number(body.paid_amount || 0),
              total_amount: Number(body.paid_amount || 0),
              total_hpp: 0,
              est_profit: 0,
              remaining_amount: 0,
              notes: String(body.notes || ''),
              items: [],
            }
          : undefined,
    });
  }

  // 1. Pembelian Offline & Order Reseller Multi-SKU (Auto Harga Reseller + Auto Invoice)
  if (type === 'reseller_order') {
    const saleMode: OfflineSaleMode =
      String(body.sale_mode || 'reseller').toLowerCase() === 'offline'
        ? 'offline'
        : 'reseller';
    const rawItems = Array.isArray(body.items)
      ? (body.items as Array<{
          variant_id?: string;
          qty?: number;
          unit_price?: number;
        }>)
      : body.variant_id
        ? [
            {
              variant_id: String(body.variant_id),
              qty: Number(body.qty || 1),
              unit_price:
                body.unit_price !== undefined ? Number(body.unit_price) : undefined,
            },
          ]
        : [];

    const validItems = rawItems
      .map((it) => ({
        variant_id: String(it.variant_id || '').trim(),
        qty: Math.max(1, Math.round(Number(it.qty || 1))),
        unit_price:
          it.unit_price !== undefined && Number.isFinite(Number(it.unit_price))
            ? Math.max(0, Math.round(Number(it.unit_price)))
            : undefined,
      }))
      .filter((it) => Boolean(it.variant_id));

    if (validItems.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Pilih minimal 1 SKU produk untuk transaksi.' },
        { status: 400 }
      );
    }

    const customerName = String(
      body.customer_name || (saleMode === 'offline' ? 'Pembeli Offline' : 'Reseller')
    ).trim();
    const customerPhone = String(body.customer_phone || '').trim();
    const paymentStatus = (['lunas', 'dp', 'tempo'].includes(
      String(body.payment_status || 'lunas')
    )
      ? String(body.payment_status || 'lunas')
      : 'lunas') as 'lunas' | 'dp' | 'tempo';
    const paymentMethod = String(
      body.payment_method || (paymentStatus === 'tempo' ? 'Tempo' : 'Tunai')
    ).trim();
    const requestedDate = String(body.order_date || '').trim();
    const orderDate = /^\d{4}-\d{2}-\d{2}$/.test(requestedDate)
      ? requestedDate
      : getTodayDateWIB();

    // Ambil seluruh varian yang dipesan dalam 1 query (termasuk harga_fix sebagai fallback harga_reseller)
    const uniqVarIds = Array.from(new Set(validItems.map((it) => it.variant_id)));
    const { data: varRows, error: vErr } = await supabase
      .from('product_variants')
      .select('id, sku, color, size, hpp, harga_fix, harga_reseller, stock_qty, products(name)')
      .in('id', uniqVarIds);

    if (vErr || !varRows || varRows.length === 0) {
      return NextResponse.json({ ok: false, error: 'SKU tidak ditemukan.' }, { status: 404 });
    }

    const varMap = new Map(varRows.map((v) => [String(v.id), v]));

    // Validasi kecukupan stok (termasuk jika SKU yang sama muncul lebih dari 1x)
    const reqQtyByVar = new Map<string, number>();
    for (const it of validItems) {
      reqQtyByVar.set(it.variant_id, (reqQtyByVar.get(it.variant_id) || 0) + it.qty);
    }
    for (const [vid, needQty] of reqQtyByVar.entries()) {
      const v = varMap.get(vid);
      if (!v) {
        return NextResponse.json({ ok: false, error: 'SKU tidak ditemukan.' }, { status: 404 });
      }
      if (Number(v.stock_qty) < needQty) {
        return NextResponse.json(
          {
            ok: false,
            error: `Stok ${v.sku} tidak cukup (butuh ${needQty}, sisa ${v.stock_qty}).`,
          },
          { status: 400 }
        );
      }
    }

    // Auto-generate nomor invoice berurutan per hari: INV-OFF-YYYYMMDD-001 / INV-RSL-YYYYMMDD-001
    const dateCompact = orderDate.replace(/-/g, '');
    const invPrefix =
      saleMode === 'offline' ? `INV-OFF-${dateCompact}-` : `INV-RSL-${dateCompact}-`;
    const { data: existingTodayOrders } = await supabase
      .from('orders')
      .select('order_no')
      .like('order_no', `${invPrefix}%`);
    const existingNos = ((existingTodayOrders ?? []) as Array<{ order_no?: string }>)
      .map((r) => String(r.order_no || ''))
      .filter(Boolean);
    const orderNo = formatSequentialInvoiceNo(saleMode, orderDate, existingNos);

    let itemsSubtotal = 0;
    let totalHpp = 0;
    let totalPcs = 0;
    const invoiceItems: Array<{
      variant_id: string;
      sku: string;
      product_name: string;
      color: string;
      size: string;
      qty: number;
      unit_price: number;
      unit_hpp: number;
      subtotal: number;
    }> = [];

    for (const it of validItems) {
      const v = varMap.get(it.variant_id)!;
      const prod = v.products as unknown as { name?: string } | null;
      const unitPrice =
        it.unit_price !== undefined
          ? it.unit_price
          : resolveResellerUnitPrice(Number(v.harga_reseller || 0), Number(v.harga_fix || 0));
      const unitHpp = Number(v.hpp || 0);
      const sub = unitPrice * it.qty;
      itemsSubtotal += sub;
      totalHpp += unitHpp * it.qty;
      totalPcs += it.qty;
      invoiceItems.push({
        variant_id: String(v.id),
        sku: String(v.sku),
        product_name: prod?.name ?? String(v.sku),
        color: String(v.color || '-'),
        size: String(v.size || 'All Size'),
        qty: it.qty,
        unit_price: unitPrice,
        unit_hpp: unitHpp,
        subtotal: sub,
      });
    }

    const discountAmount = Math.min(
      itemsSubtotal,
      Math.max(0, Math.round(Number(body.discount_amount || 0)))
    );
    const shippingFee = Math.max(0, Math.round(Number(body.shipping_fee || 0)));
    // Omzet produk murni tidak memasukkan ongkir pass-through agar laba Dashboard/Keuangan tidak menggelembung!
    const itemsNetRevenue = Math.max(0, itemsSubtotal - discountAmount);
    const totalGross = itemsNetRevenue + shippingFee;

    const paidAmount =
      paymentStatus === 'lunas'
        ? totalGross
        : paymentStatus === 'tempo'
          ? 0
          : Math.min(totalGross, Math.max(0, Math.round(Number(body.paid_amount || 0))));
    const remainingAmount = Math.max(0, totalGross - paidAmount);
    const payLabel =
      paymentStatus === 'lunas'
        ? `LUNAS (${paymentMethod})`
        : paymentStatus === 'dp'
          ? `DP Rp${paidAmount.toLocaleString('id-ID')} via ${paymentMethod} (Sisa Rp${remainingAmount.toLocaleString('id-ID')})`
          : `TEMPO (Belum Bayar Rp${remainingAmount.toLocaleString('id-ID')})`;

    const meta: OfflineOrderMeta = {
      v: 1,
      mode: saleMode,
      sub: itemsSubtotal,
      disc: discountAmount,
      ship: shippingFee,
      pm: paymentMethod,
    };
    const userNoteRaw = String(body.notes || '').trim();
    const encodedNotes = encodeOfflineOrderNotes(userNoteRaw, payLabel, meta);
    const storeLabel = saleMode === 'offline' ? 'Pembelian Offline' : 'Reseller SAPAPA';
    const cfCategory = saleMode === 'offline' ? 'Penjualan Offline' : 'Penjualan Reseller';

    const { data: order, error: oErr } = await supabase
      .from('orders')
      .insert({
        order_no: orderNo,
        channel: 'reseller',
        store_name: storeLabel,
        order_date: orderDate,
        customer_name: customerName,
        customer_phone: customerPhone || null,
        status: 'completed',
        gross_amount: itemsNetRevenue,
        admin_fee: 0,
        net_amount: itemsNetRevenue,
        total_hpp: totalHpp,
        notes: encodedNotes,
      })
      .select('id')
      .single();

    if (oErr || !order) {
      return NextResponse.json(
        { ok: false, error: oErr?.message || 'Gagal simpan transaksi.' },
        { status: 500 }
      );
    }

    const [itemsRes, mvRes, cfRes] = await Promise.all([
      supabase.from('order_items').insert(
        invoiceItems.map((it) => ({
          order_id: order.id,
          variant_id: it.variant_id,
          sku: it.sku,
          product_name: it.product_name,
          qty: it.qty,
          unit_price: it.unit_price,
          unit_hpp: it.unit_hpp,
          subtotal: it.subtotal,
        }))
      ),
      supabase.from('inventory_movements').insert(
        invoiceItems.map((it) => ({
          variant_id: it.variant_id,
          movement_type: 'out',
          qty_change: -it.qty,
          reference_type: 'order',
          reference_id: orderNo,
          notes: `${storeLabel} ${orderNo} (${customerName})`,
          created_by: auth.user.full_name || auth.user.username,
        }))
      ),
      paidAmount > 0
        ? supabase.from('cashflow').insert({
            flow_date: orderDate,
            flow_type: 'in',
            category: cfCategory,
            channel: 'reseller',
            amount: paidAmount,
            description: `${paymentStatus === 'lunas' ? 'Pelunasan' : 'DP'} ${storeLabel} ${orderNo} (${customerName}, ${totalPcs} pcs — ${paymentMethod})`,
            reference_id: orderNo,
          })
        : Promise.resolve({ error: null }),
    ]);

    const writeErr = itemsRes.error || mvRes.error || cfRes.error;
    if (writeErr) {
      return NextResponse.json(
        { ok: false, error: `Sebagian data transaksi gagal tersimpan: ${writeErr.message}` },
        { status: 500 }
      );
    }

    const autoSyncPos = await triggerAutoStockSyncSafe(supabase, {
      variantIds: uniqVarIds,
      triggerSource: saleMode === 'offline' ? 'offline_pos' : 'reseller_pos',
    });

    await logActivity(auth.user, {
      module: 'produk',
      action: saleMode === 'offline' ? 'offline_order' : 'reseller_order',
      target_id: orderNo,
      summary: `${storeLabel} ${orderNo} (${customerName}) — ${invoiceItems.length} SKU, ${totalPcs} pcs, total Rp ${totalGross.toLocaleString('id-ID')} (${paymentStatus.toUpperCase()})`,
      metadata: {
        order_no: orderNo,
        sale_mode: saleMode,
        total_pcs: totalPcs,
        total_gross: totalGross,
        discount_amount: discountAmount,
        shipping_fee: shippingFee,
        payment_status: paymentStatus,
        payment_method: paymentMethod,
        auto_synced_skus: autoSyncPos?.total_processed ?? 0,
      },
    });

    const isOwner = role === 'owner';
    const estProfit = isOwner ? Math.max(0, totalGross - shippingFee) - totalHpp : 0;

    return NextResponse.json({
      ok: true,
      auto_synced_skus: autoSyncPos?.total_processed ?? 0,
      message: `${storeLabel} ${orderNo} (${invoiceItems.length} SKU, ${totalPcs} pcs) tersimpan & stok terpotong.${autoSyncPos && autoSyncPos.total_processed > 0 ? ` Auto-sync ${autoSyncPos.total_processed} SKU ke marketplace.` : ''}`,
      invoice: {
        id: String(order.id),
        order_no: orderNo,
        order_date: orderDate,
        sale_mode: saleMode,
        customer_name: customerName,
        customer_phone: customerPhone,
        subtotal_items: itemsSubtotal,
        discount_amount: discountAmount,
        shipping_fee: shippingFee,
        total_amount: totalGross,
        total_hpp: isOwner ? totalHpp : 0,
        est_profit: estProfit,
        payment_status: paymentStatus,
        payment_method: paymentMethod,
        paid_amount: paidAmount,
        remaining_amount: remainingAmount,
        notes: userNoteRaw,
        items: invoiceItems.map((it) => ({
          ...it,
          unit_hpp: isOwner ? it.unit_hpp : 0,
        })),
      },
    });
  }

  // 1b. Pelunasan / Cicilan Piutang Order Offline / Reseller (DP / Tempo)
  if (type === 'settle_reseller_payment') {
    const orderId = String(body.order_id || '').trim();
    const payNow = Math.round(Number(body.amount || 0));
    const payNote = String(body.notes || '').trim();
    if (!orderId || payNow <= 0) {
      return NextResponse.json(
        { ok: false, error: 'order_id dan nominal pembayaran (> 0) wajib diisi.' },
        { status: 400 }
      );
    }

    const { data: ord, error: ordErr } = await supabase
      .from('orders')
      .select('id, order_no, store_name, customer_name, gross_amount, notes')
      .eq('id', orderId)
      .eq('channel', 'reseller')
      .single();

    if (ordErr || !ord) {
      return NextResponse.json(
        { ok: false, error: 'Order offline/reseller tidak ditemukan.' },
        { status: 404 }
      );
    }

    const { data: prevCf } = await supabase
      .from('cashflow')
      .select('amount')
      .eq('channel', 'reseller')
      .eq('flow_type', 'in')
      .eq('reference_id', ord.order_no);

    const alreadyPaid = ((prevCf ?? []) as Array<{ amount?: number }>).reduce(
      (s, r) => s + Number(r.amount || 0),
      0
    );
    const existingMeta = decodeOfflineOrderMeta(
      ord.notes,
      ord.store_name,
      ord.order_no,
      Number(ord.gross_amount || 0)
    );
    const invoiceTotal =
      existingMeta.sub > 0
        ? Math.max(0, existingMeta.sub - existingMeta.disc + existingMeta.ship)
        : Number(ord.gross_amount || 0);
    const currentRemaining = Math.max(0, invoiceTotal - alreadyPaid);
    if (currentRemaining <= 0) {
      return NextResponse.json(
        { ok: false, error: `Nota ${ord.order_no} sudah lunas.` },
        { status: 400 }
      );
    }

    const appliedPay = Math.min(payNow, currentRemaining);
    const newPaid = alreadyPaid + appliedPay;
    const newRemaining = Math.max(0, invoiceTotal - newPaid);
    const todayStr = getTodayDateWIB();
    const cfCategory =
      existingMeta.mode === 'offline' ? 'Penjualan Offline' : 'Penjualan Reseller';
    const labelMode =
      existingMeta.mode === 'offline' ? 'Pembelian Offline' : 'Order Reseller';

    const cleanUserNote = stripOfflineOrderMeta(ord.notes);
    const newStatusLabel =
      newRemaining === 0
        ? `LUNAS (${todayStr})`
        : `DP Rp${newPaid.toLocaleString('id-ID')} (Sisa Rp${newRemaining.toLocaleString('id-ID')})`;
    const updatedNotes = encodeOfflineOrderNotes(cleanUserNote, newStatusLabel, existingMeta);

    // Optimistic lock pada notes agar double-click "Lunasi" tidak meng-insert 2 baris cashflow
    const { data: lockedOrd, error: lockErr } = await supabase
      .from('orders')
      .update({ notes: updatedNotes })
      .eq('id', ord.id)
      .eq('notes', ord.notes)
      .select('id');
    if (lockErr || !lockedOrd || lockedOrd.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Pelunasan nota ini sedang diproses di permintaan lain. Refresh halaman.' },
        { status: 409 }
      );
    }

    const { error: cfErr } = await supabase.from('cashflow').insert({
      flow_date: todayStr,
      flow_type: 'in',
      category: cfCategory,
      channel: 'reseller',
      amount: appliedPay,
      description: `${newRemaining === 0 ? 'Pelunasan' : 'Cicilan'} ${labelMode} ${ord.order_no} (${ord.customer_name})${payNote ? ` — ${payNote}` : ''}`,
      reference_id: ord.order_no,
    });

    if (cfErr) {
      await supabase.from('orders').update({ notes: ord.notes }).eq('id', ord.id);
      return NextResponse.json({ ok: false, error: cfErr.message }, { status: 500 });
    }
    invalidateServerCache('dashboard:');
    invalidateServerCache('keuangan:');
    invalidateServerCache('seller-center:');

    await logActivity(auth.user, {
      module: 'keuangan',
      action: 'settle_reseller_payment',
      target_id: ord.order_no,
      summary: `${newRemaining === 0 ? 'Pelunasan' : 'Cicilan'} ${labelMode} ${ord.order_no} (${ord.customer_name}) Rp ${appliedPay.toLocaleString('id-ID')} — Sisa Rp ${newRemaining.toLocaleString('id-ID')}`,
      metadata: { order_no: ord.order_no, paid_now: appliedPay, remaining: newRemaining },
    });

    return NextResponse.json({
      ok: true,
      message:
        newRemaining === 0
          ? `Nota ${ord.order_no} (${ord.customer_name}) LUNAS! Kas masuk Rp ${appliedPay.toLocaleString('id-ID')}.`
          : `Pembayaran Rp ${appliedPay.toLocaleString('id-ID')} dicatat. Sisa tagihan Rp ${newRemaining.toLocaleString('id-ID')}.`,
    });
  }

  // 2. Tambah Data Retur Baru
  if (type === 'create_return') {
    const sku = String(body.sku || '').trim().toUpperCase();
    const orderNo = String(body.order_no || '').trim();
    const qty = Math.max(1, Number(body.qty || 1));

    const { data: variant } = await supabase
      .from('product_variants')
      .select('id, sku')
      .ilike('sku', sku)
      .maybeSingle();

    const returnNo = `RET-${getTodayDateWIB().replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;

    const { error } = await supabase.from('returns').insert({
      return_no: returnNo,
      order_no: orderNo || returnNo,
      channel: String(body.channel || 'shopee'),
      variant_id: variant?.id ?? null,
      sku: variant?.sku ?? sku,
      qty,
      reason: String(body.reason || ''),
      status: 'pending',
      refund_amount: Number(body.refund_amount || 0),
      notes: String(body.notes || ''),
    });

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true, message: `Retur ${returnNo} dicatat.` });
  }

  // 3. Catat Sesi & Komisi Host
  if (type === 'create_host') {
    const sales = Number(body.sales_generated || 0);
    const rate = Number(body.commission_rate || 0);
    const baseFee = Number(body.base_fee || 0);
    const commissionAmount = Math.round((sales * rate) / 100);

    const { error } = await supabase.from('hosts_affiliates').insert({
      name: String(body.name || ''),
      handle: String(body.handle || ''),
      role: String(body.role || 'host_live'),
      session_date: String(body.session_date || getTodayDateWIB()),
      session_hours: Number(body.session_hours || 0),
      content_uploaded_count: Number(body.content_uploaded_count || 0),
      base_fee: baseFee,
      sales_generated: sales,
      commission_rate: rate,
      commission_amount: commissionAmount,
      status: 'unpaid',
      notes: String(body.notes || ''),
    });

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
    invalidateServerCache('dashboard:');
    invalidateServerCache('dashboard-insights:');
    invalidateServerCache('keuangan:');
    invalidateServerCache('payroll:');
    return NextResponse.json({ ok: true, message: 'Sesi host/affiliate berhasil dicatat.' });
  }

  // 4. Catat Kas Masuk / Keluar (Validasi ketat nominal > 0)
  if (type === 'create_cashflow') {
    const cfAmount = Math.round(Number(body.amount || 0));
    if (!Number.isFinite(cfAmount) || cfAmount <= 0) {
      return NextResponse.json(
        { ok: false, error: 'Nominal transaksi kas harus lebih besar dari Rp 0.' },
        { status: 400 }
      );
    }
    const flowType = body.flow_type === 'out' ? 'out' : 'in';
    const { error } = await supabase.from('cashflow').insert({
      flow_date: String(body.flow_date || getTodayDateWIB()),
      flow_type: flowType,
      category: String(body.category || 'Operasional'),
      channel: String(body.channel || 'general'),
      amount: cfAmount,
      description: String(body.description || ''),
    });

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
    await logActivity(auth.user, {
      module: 'keuangan',
      action: 'create_cashflow',
      target_id: String(body.category || 'Operasional'),
      summary: `Catat kas ${flowType === 'out' ? 'KELUAR' : 'MASUK'} Rp ${cfAmount.toLocaleString('id-ID')} (${body.category || 'Operasional'})`,
      metadata: { flow_type: flowType, amount: cfAmount },
    });
    invalidateServerCache('dashboard:');
    invalidateServerCache('dashboard-insights:');
    invalidateServerCache('keuangan:');
    return NextResponse.json({ ok: true, message: 'Transaksi kas berhasil dicatat.' });
  }

  return NextResponse.json({ ok: false, error: 'Tipe aksi tidak dikenali.' }, { status: 400 });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'staff_packing'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;

  let body: { return_id?: string; status?: ReturnStatus; validated_by?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Status retur diperbarui.',
    });
  }

  if (!body.return_id || !body.status) {
    return NextResponse.json({ ok: false, error: 'return_id dan status wajib diisi.' }, { status: 400 });
  }

  const { data: existing, error: findErr } = await supabase
    .from('returns')
    .select('*')
    .eq('id', body.return_id)
    .single();

  if (findErr || !existing) {
    return NextResponse.json({ ok: false, error: 'Data retur tidak ditemukan.' }, { status: 404 });
  }

  // Kunci proteksi anti-double-restock: retur yang SUDAH valid_restock tidak boleh dibalikkan statusnya!
  if (existing.status === 'valid_restock') {
    return NextResponse.json(
      { ok: false, error: 'Retur ini sudah pernah di-restock ke gudang dan terkunci permanen untuk mencegah double-restock.' },
      { status: 409 }
    );
  }

  // Wajib scan barcode fisik di kantor sebelum boleh Valid Restock (sama seperti PATCH /api/resi)
  if (
    body.status === 'valid_restock' &&
    (!existing.office_scanned || existing.arrival_status !== 'sudah_datang')
  ) {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Paket retur belum di-scan fisik di kantor! Scan resi retur di menu Resi & Retur terlebih dahulu sebelum mengembalikan stok.',
      },
      { status: 400 }
    );
  }

  let updQuery = supabase
    .from('returns')
    .update({
      status: body.status,
      validated_by: body.validated_by || auth.user.full_name || 'Admin Ops',
      validated_at: new Date().toISOString(),
    })
    .eq('id', body.return_id);

  if (body.status === 'valid_restock') {
    updQuery = updQuery.neq('status', 'valid_restock');
  }

  const { data: updatedRows, error: updErr } = await updQuery.select('id');

  if (updErr) {
    return NextResponse.json({ ok: false, error: updErr.message }, { status: 500 });
  }
  if (body.status === 'valid_restock' && (!updatedRows || updatedRows.length === 0)) {
    return NextResponse.json(
      { ok: false, error: 'Retur ini sudah pernah di-restock ke gudang.' },
      { status: 409 }
    );
  }

  // Jika transisi berhasil menjadi valid_restock -> cek idempotency lintas jalur & restock per order_items (multi-SKU aman!)
  if (existing.status !== 'valid_restock' && body.status === 'valid_restock') {
    const refIds = Array.from(
      new Set(
        [String(existing.return_no || ''), String(existing.order_no || ''), String(existing.original_tracking_no || '')].filter(
          (x) => x && !x.startsWith('SCAN-')
        )
      )
    );
    let alreadyRestocked = false;
    if (refIds.length > 0) {
      const { data: prevMvs } = await supabase
        .from('inventory_movements')
        .select('id')
        .in('reference_id', refIds)
        .in('reference_type', ['return', 'cancel_scan', 'webhook_cancel_auto'])
        .gt('qty_change', 0)
        .limit(1);
      alreadyRestocked = Boolean(prevMvs && prevMvs.length > 0);
    }

    if (!alreadyRestocked) {
      let restockItems: Array<{ variant_id: string; sku: string; qty: number }> = [];
      if (existing.order_no && !String(existing.order_no).startsWith('SCAN-')) {
        const { data: ordRow } = await supabase
          .from('orders')
          .select('id')
          .eq('order_no', String(existing.order_no))
          .maybeSingle();
        if (ordRow?.id) {
          const { data: oiRows } = await supabase
            .from('order_items')
            .select('variant_id, sku, qty')
            .eq('order_id', ordRow.id);
          restockItems = (oiRows ?? [])
            .filter((it) => Boolean(it.variant_id))
            .map((it) => ({
              variant_id: String(it.variant_id),
              sku: String(it.sku || 'UNKNOWN'),
              qty: Math.max(1, Number(it.qty || 1)),
            }));
        }
      }
      if (restockItems.length === 0 && existing.variant_id) {
        restockItems = [
          {
            variant_id: String(existing.variant_id),
            sku: String(existing.sku || 'UNKNOWN'),
            qty: Math.max(1, Number(existing.qty || 1)),
          },
        ];
      }
      if (restockItems.length > 0) {
        const movRows = restockItems.map((it) => ({
          variant_id: it.variant_id,
          movement_type: 'return_restock',
          qty_change: it.qty,
          reference_type: 'return',
          reference_id: existing.return_no,
          notes: `Restock otomatis retur valid ${existing.return_no} (${it.sku})`,
          created_by: body.validated_by || auth.user.full_name || 'Admin Ops',
        }));
        const { error: mvErr } = await supabase.from('inventory_movements').insert(movRows);
        if (mvErr) {
          return NextResponse.json(
            { ok: false, error: `Status diperbarui tapi gagal tambah stok: ${mvErr.message}` },
            { status: 500 }
          );
        }
        await triggerAutoStockSyncSafe(supabase, {
          variantIds: Array.from(new Set(restockItems.map((it) => it.variant_id))),
          triggerSource: 'operations_return_restock',
        });
      }
    }
  }

  invalidateServerCache('operations:');
  invalidateServerCache('stock:');
  invalidateServerCache('resi:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('dashboard-insights:');
  invalidateServerCache('keuangan:');
  invalidateServerCache('seller-center:');
  invalidateServerCache('produk:');
  invalidateServerCache('fulfillment:');

  return NextResponse.json({
    ok: true,
    message:
      body.status === 'valid_restock'
        ? 'Retur divalidasi & stok otomatis dikembalikan ke gudang!'
        : `Status retur diubah menjadi ${body.status}.`,
  });
}
