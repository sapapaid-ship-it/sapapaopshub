import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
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

  const supabase = getSupabaseAdmin();

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      role,
      variants:
        role === 'admin_gudang'
          ? []
          : DEMO_VARIANTS.map((v) =>
              isOwner ? v : { ...v, hpp: 0, packing_cost: 0 }
            ),
      returns: role === 'admin_cs' ? [] : DEMO_RETURNS,
      hosts: isOwner ? DEMO_HOSTS : [],
      cashflow: isOwner ? DEMO_CASHFLOW : [],
    });
  }

  const [varRes, retRes, hostRes, cfRes] = await Promise.all([
    supabase
      .from('product_variants')
      .select('id, sku, color, size, hpp, harga_fix, harga_reseller, stock_qty, products(name)')
      .order('sku', { ascending: true }),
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
  ]);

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
    variants: role === 'admin_gudang' ? [] : variants,
    returns: role === 'admin_cs' ? [] : retRes.data ?? [],
    hosts: isOwner ? hostRes.data ?? [] : [],
    cashflow: isOwner ? cfRes.data ?? [] : [],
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
  if (role === 'admin_cs' && type !== 'reseller_order') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Admin CS hanya dapat input order reseller.' },
      { status: 403 }
    );
  }
  if (role === 'admin_gudang' && type !== 'create_return') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Admin Gudang tidak diizinkan untuk aksi ini.' },
      { status: 403 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Data berhasil disimulasikan.',
    });
  }

  // 1. Order Reseller Cepat
  if (type === 'reseller_order') {
    const variantId = String(body.variant_id || '');
    const qty = Number(body.qty || 1);
    const customerName = String(body.customer_name || 'Reseller');
    const customerPhone = String(body.customer_phone || '');

    const { data: variant, error: vErr } = await supabase
      .from('product_variants')
      .select('id, sku, hpp, harga_reseller, stock_qty, products(name)')
      .eq('id', variantId)
      .single();

    if (vErr || !variant) {
      return NextResponse.json({ ok: false, error: 'SKU tidak ditemukan.' }, { status: 404 });
    }
    if (Number(variant.stock_qty) < qty) {
      return NextResponse.json(
        { ok: false, error: `Stok ${variant.sku} tidak cukup (sisa ${variant.stock_qty}).` },
        { status: 400 }
      );
    }

    const unitPrice =
      body.unit_price !== undefined
        ? Number(body.unit_price)
        : Number(variant.harga_reseller);
    const gross = unitPrice * qty;
    const totalHpp = Number(variant.hpp) * qty;
    const orderNo = `RSL-${getTodayDateWIB().replace(/-/g, '')}-${Math.floor(1000 + Math.random() * 9000)}`;
    const prod = variant.products as unknown as { name: string } | null;

    const { data: order, error: oErr } = await supabase
      .from('orders')
      .insert({
        order_no: orderNo,
        channel: 'reseller',
        order_date: getTodayDateWIB(),
        customer_name: customerName,
        customer_phone: customerPhone || null,
        status: 'completed',
        gross_amount: gross,
        admin_fee: 0,
        net_amount: gross,
        total_hpp: totalHpp,
        notes: String(body.notes || 'Input cepat reseller dashboard'),
      })
      .select('id')
      .single();

    if (oErr || !order) {
      return NextResponse.json(
        { ok: false, error: oErr?.message || 'Gagal simpan order.' },
        { status: 500 }
      );
    }

    await supabase.from('order_items').insert({
      order_id: order.id,
      variant_id: variant.id,
      sku: variant.sku,
      product_name: prod?.name ?? variant.sku,
      qty,
      unit_price: unitPrice,
      unit_hpp: Number(variant.hpp),
      subtotal: gross,
    });

    await supabase.from('inventory_movements').insert({
      variant_id: variant.id,
      movement_type: 'out',
      qty_change: -qty,
      reference_type: 'order',
      reference_id: orderNo,
      notes: `Order reseller ${orderNo}`,
      created_by: 'dashboard',
    });

    return NextResponse.json({
      ok: true,
      message: `Order reseller ${orderNo} tersimpan & stok terpotong.`,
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

  const { error: updErr } = await supabase
    .from('returns')
    .update({
      status: body.status,
      validated_by: body.validated_by || 'Admin Ops',
      validated_at: new Date().toISOString(),
    })
    .eq('id', body.return_id);

  if (updErr) {
    return NextResponse.json({ ok: false, error: updErr.message }, { status: 500 });
  }

  // Jika sebelumnya bukan valid_restock dan sekarang menjadi valid_restock -> kembalikan stok otomatis!
  if (
    existing.status !== 'valid_restock' &&
    body.status === 'valid_restock' &&
    existing.variant_id
  ) {
    await supabase.from('inventory_movements').insert({
      variant_id: existing.variant_id,
      movement_type: 'return_restock',
      qty_change: Number(existing.qty),
      reference_type: 'return',
      reference_id: existing.return_no,
      notes: `Restock otomatis retur valid ${existing.return_no}`,
      created_by: body.validated_by || 'Admin Ops',
    });
  }

  return NextResponse.json({
    ok: true,
    message:
      body.status === 'valid_restock'
        ? 'Retur divalidasi & stok otomatis dikembalikan ke gudang!'
        : `Status retur diubah menjadi ${body.status}.`,
  });
}
