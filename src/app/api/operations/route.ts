import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import {
  DEMO_CASHFLOW,
  DEMO_HOSTS,
  DEMO_RETURNS,
  DEMO_VARIANTS,
} from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import { ReturnStatus } from '@/lib/types';

export async function GET() {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs'], 'operasional');
  if (auth.errorResponse) return auth.errorResponse;
  const role = auth.user.role;
  const isOwner = role === 'owner';
  const canSeeOpsAll = role !== 'admin_cs' && role !== 'admin_gudang';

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

  const [varRes, retRes, hostRes, cfRes, resOrdersRes] = await Promise.all([
    fetchAllRows<Record<string, unknown>>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, sku, color, size, hpp, harga_fix, harga_reseller, stock_qty, products(name)')
        .order('sku', { ascending: true })
        .order('id', { ascending: true })
        .range(from, to)
    ),
    supabase
      .from('returns')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(40),
    supabase
      .from('hosts_affiliates')
      .select('*')
      .order('session_date', { ascending: false })
      .limit(40),
    supabase
      .from('cashflow')
      .select('*')
      .order('flow_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(50),
    supabase
      .from('orders')
      .select(
        `
        id,
        order_no,
        order_date,
        customer_name,
        customer_phone,
        gross_amount,
        notes,
        created_at,
        order_items (
          sku,
          product_name,
          qty,
          unit_price,
          subtotal,
          product_variants ( color, size )
        )
      `
      )
      .eq('channel', 'reseller')
      .neq('status', 'cancelled')
      .order('order_date', { ascending: false })
      .order('created_at', { ascending: false })
      .limit(60),
  ]);

  const rawResOrders = (resOrdersRes.data ?? []) as Array<Record<string, unknown>>;
  const resOrderNos = rawResOrders
    .map((o) => String(o.order_no || ''))
    .filter(Boolean);

  const paidByOrderNo = new Map<string, number>();
  if (resOrderNos.length > 0) {
    const { data: resCf } = await supabase
      .from('cashflow')
      .select('reference_id, amount')
      .eq('channel', 'reseller')
      .eq('flow_type', 'in')
      .in('reference_id', resOrderNos);
    for (const c of (resCf ?? []) as Array<{ reference_id?: string; amount?: number }>) {
      const ref = String(c.reference_id || '');
      if (!ref) continue;
      paidByOrderNo.set(ref, (paidByOrderNo.get(ref) || 0) + Number(c.amount || 0));
    }
  }

  const resellerOrders = rawResOrders.map((o) => {
    const orderNo = String(o.order_no || '');
    const totalAmount = Number(o.gross_amount || 0);
    const notes = String(o.notes || '');
    const cashPaid = paidByOrderNo.get(orderNo) ?? 0;
    const isMarkedUnpaid =
      notes.includes('TEMPO') || notes.includes('DP Rp') || notes.includes('Belum Bayar');
    const paidAmount =
      cashPaid > 0
        ? Math.min(totalAmount, cashPaid)
        : isMarkedUnpaid
          ? 0
          : totalAmount;
    const remainingAmount = Math.max(0, totalAmount - paidAmount);
    const paymentStatus: 'lunas' | 'dp' | 'tempo' =
      remainingAmount <= 0 ? 'lunas' : paidAmount > 0 ? 'dp' : 'tempo';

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
        subtotal: Number(it.subtotal || 0),
      };
    });

    return {
      id: String(o.id),
      order_no: orderNo,
      order_date: String(o.order_date || ''),
      customer_name: String(o.customer_name || 'Reseller'),
      customer_phone: String(o.customer_phone || ''),
      total_amount: totalAmount,
      paid_amount: paidAmount,
      remaining_amount: remainingAmount,
      payment_status: paymentStatus,
      notes,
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

  return NextResponse.json({
    ok: true,
    is_demo: false,
    role,
    can_manage_all: canSeeOpsAll,
    variants,
    returns: role === 'admin_cs' ? [] : retRes.data ?? [],
    hosts: canSeeOpsAll ? hostRes.data ?? [] : [],
    cashflow: canSeeOpsAll ? cfRes.data ?? [] : [],
    reseller_orders: resellerOrders,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs'], 'operasional');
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

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Data berhasil disimulasikan.',
      invoice:
        type === 'reseller_order'
          ? {
              order_no: `RSL-DEMO-${Date.now().toString().slice(-4)}`,
              order_date: getTodayDateWIB(),
              customer_name: String(body.customer_name || 'Reseller'),
              customer_phone: String(body.customer_phone || ''),
              payment_status: String(body.payment_status || 'lunas'),
              paid_amount: Number(body.paid_amount || 0),
              total_amount: Number(body.paid_amount || 0),
              remaining_amount: 0,
              notes: String(body.notes || ''),
              items: [],
            }
          : undefined,
    });
  }

  // 1. Order Reseller Multi-SKU (kompatibel juga dengan single variant_id lama)
  if (type === 'reseller_order') {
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
            ? Math.max(0, Number(it.unit_price))
            : undefined,
      }))
      .filter((it) => Boolean(it.variant_id));

    if (validItems.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Pilih minimal 1 SKU produk untuk order reseller.' },
        { status: 400 }
      );
    }

    const customerName = String(body.customer_name || 'Reseller').trim();
    const customerPhone = String(body.customer_phone || '').trim();
    const paymentStatus = (['lunas', 'dp', 'tempo'].includes(
      String(body.payment_status || 'lunas')
    )
      ? String(body.payment_status || 'lunas')
      : 'lunas') as 'lunas' | 'dp' | 'tempo';

    // Ambil seluruh varian yang dipesan dalam 1 query
    const uniqVarIds = Array.from(new Set(validItems.map((it) => it.variant_id)));
    const { data: varRows, error: vErr } = await supabase
      .from('product_variants')
      .select('id, sku, color, size, hpp, harga_reseller, stock_qty, products(name)')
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

    const todayStr = getTodayDateWIB();
    const orderNo = `RSL-${todayStr.replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;

    let totalGross = 0;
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
        it.unit_price !== undefined ? it.unit_price : Number(v.harga_reseller || 0);
      const unitHpp = Number(v.hpp || 0);
      const sub = unitPrice * it.qty;
      totalGross += sub;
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

    const paidAmount =
      paymentStatus === 'lunas'
        ? totalGross
        : paymentStatus === 'tempo'
          ? 0
          : Math.min(totalGross, Math.max(0, Number(body.paid_amount || 0)));
    const remainingAmount = Math.max(0, totalGross - paidAmount);
    const payLabel =
      paymentStatus === 'lunas'
        ? 'LUNAS'
        : paymentStatus === 'dp'
          ? `DP Rp${paidAmount.toLocaleString('id-ID')} (Sisa Rp${remainingAmount.toLocaleString('id-ID')})`
          : `TEMPO (Belum Bayar Rp${remainingAmount.toLocaleString('id-ID')})`;
    const cleanNotes = [String(body.notes || '').trim(), `Pembayaran: ${payLabel}`]
      .filter(Boolean)
      .join(' | ');

    const { data: order, error: oErr } = await supabase
      .from('orders')
      .insert({
        order_no: orderNo,
        channel: 'reseller',
        order_date: todayStr,
        customer_name: customerName,
        customer_phone: customerPhone || null,
        status: 'completed',
        gross_amount: totalGross,
        admin_fee: 0,
        net_amount: totalGross,
        total_hpp: totalHpp,
        notes: cleanNotes,
      })
      .select('id')
      .single();

    if (oErr || !order) {
      return NextResponse.json(
        { ok: false, error: oErr?.message || 'Gagal simpan order.' },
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
          notes: `Order reseller ${orderNo} (${customerName})`,
          created_by: auth.user.full_name || auth.user.username,
        }))
      ),
      paidAmount > 0
        ? supabase.from('cashflow').insert({
            flow_date: todayStr,
            flow_type: 'in',
            category: 'Penjualan Reseller',
            channel: 'reseller',
            amount: paidAmount,
            description: `${paymentStatus === 'lunas' ? 'Pelunasan' : 'DP'} Order Reseller ${orderNo} (${customerName}, ${totalPcs} pcs)`,
            reference_id: orderNo,
          })
        : Promise.resolve({ error: null }),
    ]);

    const writeErr = itemsRes.error || mvRes.error || cfRes.error;
    if (writeErr) {
      return NextResponse.json(
        { ok: false, error: `Sebagian data order reseller gagal tersimpan: ${writeErr.message}` },
        { status: 500 }
      );
    }

    await logActivity(auth.user, {
      module: 'produk',
      action: 'reseller_order',
      target_id: orderNo,
      summary: `Order Reseller ${orderNo} (${customerName}) — ${invoiceItems.length} SKU, ${totalPcs} pcs, total Rp ${totalGross.toLocaleString('id-ID')} (${paymentStatus.toUpperCase()})`,
      metadata: { order_no: orderNo, total_pcs: totalPcs, total_gross: totalGross, payment_status: paymentStatus },
    });

    return NextResponse.json({
      ok: true,
      message: `Order reseller ${orderNo} (${invoiceItems.length} SKU, ${totalPcs} pcs) tersimpan & stok terpotong.`,
      invoice: {
        order_no: orderNo,
        order_date: todayStr,
        customer_name: customerName,
        customer_phone: customerPhone,
        payment_status: paymentStatus,
        paid_amount: paidAmount,
        total_amount: totalGross,
        remaining_amount: remainingAmount,
        notes: String(body.notes || ''),
        items: invoiceItems,
      },
    });
  }

  // 1b. Pelunasan / Cicilan Piutang Order Reseller (DP / Tempo)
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
      .select('id, order_no, customer_name, gross_amount, notes')
      .eq('id', orderId)
      .eq('channel', 'reseller')
      .single();

    if (ordErr || !ord) {
      return NextResponse.json(
        { ok: false, error: 'Order reseller tidak ditemukan.' },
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
    const totalGross = Number(ord.gross_amount || 0);
    const currentRemaining = Math.max(0, totalGross - alreadyPaid);
    if (currentRemaining <= 0) {
      return NextResponse.json(
        { ok: false, error: `Nota ${ord.order_no} sudah lunas.` },
        { status: 400 }
      );
    }

    const appliedPay = Math.min(payNow, currentRemaining);
    const newPaid = alreadyPaid + appliedPay;
    const newRemaining = Math.max(0, totalGross - newPaid);
    const todayStr = getTodayDateWIB();

    const { error: cfErr } = await supabase.from('cashflow').insert({
      flow_date: todayStr,
      flow_type: 'in',
      category: 'Penjualan Reseller',
      channel: 'reseller',
      amount: appliedPay,
      description: `${newRemaining === 0 ? 'Pelunasan' : 'Cicilan'} Order Reseller ${ord.order_no} (${ord.customer_name})${payNote ? ` — ${payNote}` : ''}`,
      reference_id: ord.order_no,
    });

    if (cfErr) {
      return NextResponse.json({ ok: false, error: cfErr.message }, { status: 500 });
    }

    const baseNote = String(ord.notes || '')
      .replace(/\|\s*Pembayaran:.*$/i, '')
      .replace(/^Pembayaran:.*$/i, '')
      .trim();
    const newStatusLabel =
      newRemaining === 0
        ? `LUNAS (${todayStr})`
        : `DP Rp${newPaid.toLocaleString('id-ID')} (Sisa Rp${newRemaining.toLocaleString('id-ID')})`;
    const updatedNotes = [baseNote, `Pembayaran: ${newStatusLabel}`]
      .filter(Boolean)
      .join(' | ');

    await supabase
      .from('orders')
      .update({ notes: updatedNotes })
      .eq('id', ord.id);

    await logActivity(auth.user, {
      module: 'keuangan',
      action: 'settle_reseller_payment',
      target_id: ord.order_no,
      summary: `${newRemaining === 0 ? 'Pelunasan' : 'Cicilan'} Reseller ${ord.order_no} (${ord.customer_name}) Rp ${appliedPay.toLocaleString('id-ID')} — Sisa Rp ${newRemaining.toLocaleString('id-ID')}`,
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
    return NextResponse.json({ ok: true, message: 'Sesi host/affiliate berhasil dicatat.' });
  }

  // 4. Catat Kas Masuk / Keluar
  if (type === 'create_cashflow') {
    const { error } = await supabase.from('cashflow').insert({
      flow_date: String(body.flow_date || getTodayDateWIB()),
      flow_type: String(body.flow_type || 'in'),
      category: String(body.category || 'Operasional'),
      channel: String(body.channel || 'general'),
      amount: Number(body.amount || 0),
      description: String(body.description || ''),
    });

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
    await logActivity(auth.user, {
      module: 'keuangan',
      action: 'create_cashflow',
      target_id: String(body.category || 'Operasional'),
      summary: `Catat kas ${body.flow_type === 'out' ? 'KELUAR' : 'MASUK'} Rp ${Number(body.amount || 0).toLocaleString('id-ID')} (${body.category || 'Operasional'})`,
      metadata: { flow_type: body.flow_type, amount: Number(body.amount || 0) },
    });
    return NextResponse.json({ ok: true, message: 'Transaksi kas berhasil dicatat.' });
  }

  return NextResponse.json({ ok: false, error: 'Tipe aksi tidak dikenali.' }, { status: 400 });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang'], 'operasional');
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

  // Atomic guard: cegah klik ganda menggandakan restock return_restock!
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

  // Jika transisi berhasil menjadi valid_restock -> kembalikan stok otomatis tepat 1 kali!
  if (
    existing.status !== 'valid_restock' &&
    body.status === 'valid_restock' &&
    existing.variant_id
  ) {
    const { error: mvErr } = await supabase.from('inventory_movements').insert({
      variant_id: existing.variant_id,
      movement_type: 'return_restock',
      qty_change: Number(existing.qty),
      reference_type: 'return',
      reference_id: existing.return_no,
      notes: `Restock otomatis retur valid ${existing.return_no}`,
      created_by: body.validated_by || auth.user.full_name || 'Admin Ops',
    });
    if (mvErr) {
      return NextResponse.json(
        { ok: false, error: `Status diperbarui tapi gagal tambah stok: ${mvErr.message}` },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({
    ok: true,
    message:
      body.status === 'valid_restock'
        ? 'Retur divalidasi & stok otomatis dikembalikan ke gudang!'
        : `Status retur diubah menjadi ${body.status}.`,
  });
}
