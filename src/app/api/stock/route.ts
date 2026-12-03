import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { DEMO_MOVEMENTS, DEMO_VARIANTS } from '@/lib/demo-data';

export async function GET() {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs'], 'stok');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner';

  const supabase = getSupabaseAdmin();

  if (!supabase) {
    const variants = DEMO_VARIANTS.map((v) =>
      isOwner ? v : { ...v, hpp: 0, packing_cost: 0 }
    );
    return NextResponse.json({
      ok: true,
      is_demo: true,
      role: auth.user.role,
      variants,
      movements: auth.user.role === 'admin_cs' ? [] : DEMO_MOVEMENTS,
    });
  }

  const allVariantsData: Record<string, unknown>[] = [];
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase
      .from('product_variants')
      .select(
        `
        id,
        product_id,
        sku,
        color,
        size,
        hpp,
        harga_fix,
        harga_reseller,
        stock_qty,
        min_stock_alert,
        products!inner (
          name,
          category,
          is_active
        )
      `
      )
      .order('sku', { ascending: true })
      .range(from, from + 999);

    if (error) {
      return NextResponse.json(
        { ok: false, error: error.message },
        { status: 500 }
      );
    }
    if (!data || data.length === 0) break;
    allVariantsData.push(...(data as Record<string, unknown>[]));
    if (data.length < 1000) break;
  }

  const movRes = await supabase
    .from('inventory_movements')
    .select(
      `
      id,
      variant_id,
      movement_type,
      qty_change,
      reference_type,
      reference_id,
      notes,
      created_by,
      created_at,
      product_variants (
        sku,
        color,
        size,
        products ( name )
      )
    `
    )
    .order('created_at', { ascending: false })
    .limit(40);

  const variants = allVariantsData.map((v: Record<string, unknown>) => {
    const prod = v.products as { name: string; category: string } | null;
    return {
      id: v.id,
      product_id: v.product_id,
      sku: v.sku,
      color: v.color,
      size: v.size,
      hpp: isOwner ? Number(v.hpp) : 0,
      harga_fix: Number(v.harga_fix),
      harga_reseller: Number(v.harga_reseller),
      stock_qty: Number(v.stock_qty),
      min_stock_alert: Number(v.min_stock_alert),
      product_name: prod?.name ?? '-',
      category: prod?.category ?? 'Fashion',
    };
  });

  const movements = (movRes.data ?? []).map((m: Record<string, unknown>) => {
    const pv = m.product_variants as {
      sku?: string;
      color?: string;
      size?: string;
      products?: { name?: string };
    } | null;
    return {
      id: m.id,
      variant_id: m.variant_id,
      sku: pv?.sku ?? '-',
      product_name: pv?.products?.name
        ? `${pv.products.name} (${pv.color}/${pv.size})`
        : '-',
      movement_type: m.movement_type,
      qty_change: Number(m.qty_change),
      reference_type: m.reference_type,
      reference_id: m.reference_id,
      notes: m.notes,
      created_by: m.created_by,
      created_at: m.created_at,
    };
  });

  return NextResponse.json({
    ok: true,
    is_demo: false,
    role: auth.user.role,
    variants,
    movements: auth.user.role === 'admin_cs' ? [] : movements,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang'], 'stok');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner';
  let body: {
    action?: 'create_product_variant' | 'stock_in';
    product_name?: string;
    category?: string;
    sku?: string;
    color?: string;
    size?: string;
    hpp?: number;
    harga_fix?: number;
    harga_reseller?: number;
    initial_stock?: number;
    min_stock_alert?: number;
    variant_id?: string;
    qty?: number;
    notes?: string;
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Perubahan disimulasikan di browser (Supabase belum terhubung).',
    });
  }

  if (body.action === 'stock_in') {
    const qty = Number(body.qty);
    if (!body.variant_id || !Number.isInteger(qty) || qty <= 0) {
      return NextResponse.json(
        { ok: false, error: 'Varian dan qty (> 0) wajib diisi.' },
        { status: 400 }
      );
    }

    const { error } = await supabase.from('inventory_movements').insert({
      variant_id: body.variant_id,
      movement_type: 'in',
      qty_change: qty,
      reference_type: 'manual',
      reference_id: `IN-${Date.now()}`,
      notes: body.notes || 'Barang masuk manual dari dashboard',
      created_by: 'dashboard',
    });

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    return NextResponse.json({
      ok: true,
      message: `Stok berhasil ditambah +${qty} pcs.`,
    });
  }

  // Default: create_product_variant
  const productName = (body.product_name || '').trim();
  const sku = (body.sku || '').trim().toUpperCase();
  if (!productName || !sku) {
    return NextResponse.json(
      { ok: false, error: 'Nama produk dan SKU wajib diisi.' },
      { status: 400 }
    );
  }

  // Cek apakah produk dengan nama yang sama sudah ada
  let productId: string | null = null;
  const { data: existingProd } = await supabase
    .from('products')
    .select('id')
    .ilike('name', productName)
    .maybeSingle();

  if (existingProd) {
    productId = existingProd.id;
  } else {
    const { data: newProd, error: prodErr } = await supabase
      .from('products')
      .insert({
        name: productName,
        category: body.category || 'Fashion',
      })
      .select('id')
      .single();

    if (prodErr || !newProd) {
      return NextResponse.json(
        { ok: false, error: prodErr?.message || 'Gagal membuat produk.' },
        { status: 500 }
      );
    }
    productId = newProd.id;
  }

  const initialStock = Math.max(0, Number(body.initial_stock || 0));

  const { data: newVar, error: varErr } = await supabase
    .from('product_variants')
    .insert({
      product_id: productId,
      sku,
      color: body.color || '-',
      size: body.size || 'All Size',
      hpp: Number(body.hpp || 0),
      harga_fix: Number(body.harga_fix || 0),
      harga_reseller: Number(body.harga_reseller || 0),
      stock_qty: 0, // Diisi via trigger inventory_movements jika initialStock > 0
      min_stock_alert: Number(body.min_stock_alert || 5),
    })
    .select('id')
    .single();

  if (varErr || !newVar) {
    return NextResponse.json(
      { ok: false, error: varErr?.message || 'Gagal membuat varian SKU.' },
      { status: 500 }
    );
  }

  if (initialStock > 0) {
    await supabase.from('inventory_movements').insert({
      variant_id: newVar.id,
      movement_type: 'in',
      qty_change: initialStock,
      reference_type: 'manual',
      reference_id: 'INITIAL-STOCK',
      notes: 'Stok awal saat tambah produk/varian',
      created_by: 'dashboard',
    });
  }

  return NextResponse.json({
    ok: true,
    message: `Produk & SKU ${sku} berhasil ditambahkan.`,
  });
}
