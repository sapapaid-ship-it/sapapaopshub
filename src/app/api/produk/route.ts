import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { DEMO_FEE_SETTINGS, DEMO_VARIANTS } from '@/lib/demo-data';

export async function GET() {
  const auth = await requireRole(['owner'], 'produk');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      variants: DEMO_VARIANTS,
      fee_settings: DEMO_FEE_SETTINGS,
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
        packing_cost,
        harga_jual_shopee,
        harga_jual_tiktok,
        harga_jual_lazada,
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
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
    if (!data || data.length === 0) break;
    allVariantsData.push(...(data as Record<string, unknown>[]));
    if (data.length < 1000) break;
  }

  const feeRes = await supabase
    .from('marketplace_fee_settings')
    .select('*')
    .order('channel', { ascending: true });

  const variants = allVariantsData.map((v: Record<string, unknown>) => {
    const prod = v.products as { name: string; category: string } | null;
    return {
      id: v.id,
      product_id: v.product_id,
      sku: v.sku,
      color: v.color,
      size: v.size,
      hpp: Number(v.hpp),
      packing_cost: Number(v.packing_cost ?? 0),
      harga_jual_shopee: Number(v.harga_jual_shopee ?? v.harga_fix ?? 0),
      harga_jual_tiktok: Number(v.harga_jual_tiktok ?? v.harga_fix ?? 0),
      harga_jual_lazada: Number(v.harga_jual_lazada ?? v.harga_fix ?? 0),
      harga_fix: Number(v.harga_fix),
      harga_reseller: Number(v.harga_reseller),
      stock_qty: Number(v.stock_qty),
      min_stock_alert: Number(v.min_stock_alert),
      product_name: prod?.name ?? '-',
      category: prod?.category ?? 'Fashion',
    };
  });

  return NextResponse.json({
    ok: true,
    is_demo: false,
    variants,
    fee_settings: feeRes.data?.length ? feeRes.data : DEMO_FEE_SETTINGS,
  });
}

interface VariantInput {
  id?: string;
  sku: string;
  color: string;
  size: string;
  hpp: number;
  packing_cost: number;
  harga_jual_shopee: number;
  harga_jual_tiktok: number;
  harga_jual_lazada: number;
  harga_fix: number;
  harga_reseller: number;
  initial_stock?: number;
  min_stock_alert?: number;
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner'], 'produk');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    product_name?: string;
    category?: string;
    variants?: VariantInput[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload JSON tidak valid.' }, { status: 400 });
  }

  const productName = (body.product_name || '').trim();
  const variantsInput = Array.isArray(body.variants) ? body.variants : [];
  if (!productName || variantsInput.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Nama produk dan minimal 1 varian wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: `Mode Demo: Produk "${productName}" (${variantsInput.length} varian) berhasil disimulasikan.`,
    });
  }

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

  let createdCount = 0;
  for (const v of variantsInput) {
    const sku = (v.sku || '').trim().toUpperCase();
    if (!sku) continue;

    const { data: newVar, error: varErr } = await supabase
      .from('product_variants')
      .insert({
        product_id: productId,
        sku,
        color: v.color || '-',
        size: v.size || 'All Size',
        hpp: Number(v.hpp || 0),
        packing_cost: Number(v.packing_cost || 0),
        harga_jual_shopee: Number(v.harga_jual_shopee || v.harga_fix || 0),
        harga_jual_tiktok: Number(v.harga_jual_tiktok || v.harga_fix || 0),
        harga_jual_lazada: Number(v.harga_jual_lazada || v.harga_fix || 0),
        harga_fix: Number(v.harga_fix || v.harga_jual_shopee || 0),
        harga_reseller: Number(v.harga_reseller || 0),
        stock_qty: 0,
        min_stock_alert: Number(v.min_stock_alert || 5),
      })
      .select('id')
      .single();

    if (varErr || !newVar) {
      return NextResponse.json(
        { ok: false, error: `SKU ${sku}: ${varErr?.message || 'Gagal simpan'}` },
        { status: 400 }
      );
    }

    createdCount += 1;
    const initStock = Math.max(0, Number(v.initial_stock || 0));
    if (initStock > 0) {
      await supabase.from('inventory_movements').insert({
        variant_id: newVar.id,
        movement_type: 'in',
        qty_change: initStock,
        reference_type: 'manual',
        reference_id: 'INITIAL-STOCK',
        notes: 'Stok awal dari Master Produk',
        created_by: 'dashboard',
      });
    }
  }

  return NextResponse.json({
    ok: true,
    message: `Berhasil menambahkan ${createdCount} varian untuk "${productName}".`,
  });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireRole(['owner'], 'produk');
  if (auth.errorResponse) return auth.errorResponse;

  let body: Partial<VariantInput> & { variant_id?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  if (!body.variant_id) {
    return NextResponse.json({ ok: false, error: 'variant_id wajib diisi.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Harga & HPP varian diperbarui.',
    });
  }

  const { error } = await supabase
    .from('product_variants')
    .update({
      hpp: Number(body.hpp || 0),
      packing_cost: Number(body.packing_cost || 0),
      harga_jual_shopee: Number(body.harga_jual_shopee || 0),
      harga_jual_tiktok: Number(body.harga_jual_tiktok || 0),
      harga_jual_lazada: Number(body.harga_jual_lazada || 0),
      harga_fix: Number(body.harga_fix || body.harga_jual_shopee || 0),
      harga_reseller: Number(body.harga_reseller || 0),
      updated_at: new Date().toISOString(),
    })
    .eq('id', body.variant_id);

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    message: 'Data harga & HPP varian berhasil diperbarui.',
  });
}
