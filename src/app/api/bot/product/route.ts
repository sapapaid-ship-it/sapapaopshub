import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { formatRupiah } from '@/lib/format';

export async function POST(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  let body: {
    product_name?: string;
    category?: string;
    sku?: string;
    color?: string;
    size?: string;
    hpp?: number;
    packing_cost?: number;
    harga_jual_shopee?: number;
    harga_jual_tiktok?: number;
    harga_jual_lazada?: number;
    harga_fix?: number;
    harga_reseller?: number;
    initial_stock?: number;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload JSON tidak valid.' }, { status: 400 });
  }

  const productName = (body.product_name || '').trim();
  const sku = (body.sku || '').trim().toUpperCase();
  if (!productName || !sku) {
    return NextResponse.json(
      { ok: false, error: 'product_name dan sku wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Supabase belum dikonfigurasi (.env). Tidak dapat menambah produk.',
      },
      { status: 503 }
    );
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
      .insert({ name: productName, category: body.category || 'Fashion' })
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

  const hargaFix = Number(body.harga_fix || body.harga_jual_shopee || 0);

  const { data: newVar, error: varErr } = await supabase
    .from('product_variants')
    .insert({
      product_id: productId,
      sku,
      color: body.color || '-',
      size: body.size || 'All Size',
      hpp: Number(body.hpp || 0),
      packing_cost: Number(body.packing_cost || 0),
      harga_jual_shopee: Number(body.harga_jual_shopee || hargaFix),
      harga_jual_tiktok: Number(body.harga_jual_tiktok || hargaFix),
      harga_jual_lazada: Number(body.harga_jual_lazada || hargaFix),
      harga_fix: hargaFix,
      harga_reseller: Number(body.harga_reseller || 0),
      stock_qty: 0,
    })
    .select('id')
    .single();

  if (varErr || !newVar) {
    return NextResponse.json(
      { ok: false, error: varErr?.message || 'Gagal membuat varian.' },
      { status: 400 }
    );
  }

  const initStock = Math.max(0, Number(body.initial_stock || 0));
  if (initStock > 0) {
    await supabase.from('inventory_movements').insert({
      variant_id: newVar.id,
      movement_type: 'in',
      qty_change: initStock,
      reference_type: 'bot',
      reference_id: `BOT-PROD-${Date.now()}`,
      notes: 'Stok awal tambah produk via Bot WA',
      created_by: 'grok-bot',
    });
  }

  return NextResponse.json({
    ok: true,
    message: `Produk "${productName}" (${sku}) berhasil ditambahkan. HPP: ${formatRupiah(body.hpp || 0)}, Harga Fix: ${formatRupiah(hargaFix)}.`,
  });
}
