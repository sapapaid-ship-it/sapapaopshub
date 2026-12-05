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
  const escapedProductName = productName.replace(/[%_\\]/g, '\\$&');
  const { data: existingProd } = await supabase
    .from('products')
    .select('id')
    .ilike('name', escapedProductName)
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

  const safeNum = (val: unknown, fallback = 0) => {
    const n = Number(val);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
  };
  const hargaFix = safeNum(body.harga_fix, safeNum(body.harga_jual_shopee, 0));
  const hppVal = safeNum(body.hpp, 0);

  const { data: newVar, error: varErr } = await supabase
    .from('product_variants')
    .insert({
      product_id: productId,
      sku,
      color: body.color || '-',
      size: body.size || 'All Size',
      hpp: hppVal,
      packing_cost: safeNum(body.packing_cost, 0),
      harga_jual_shopee: safeNum(body.harga_jual_shopee, hargaFix),
      harga_jual_tiktok: safeNum(body.harga_jual_tiktok, hargaFix),
      harga_jual_lazada: safeNum(body.harga_jual_lazada, hargaFix),
      harga_fix: hargaFix,
      harga_reseller: safeNum(body.harga_reseller, 0),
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

  const rawInitStock = Number(body.initial_stock || 0);
  const initStock = Number.isFinite(rawInitStock)
    ? Math.max(0, Math.round(rawInitStock))
    : 0;
  if (initStock > 0) {
    const { error: mvErr } = await supabase.from('inventory_movements').insert({
      variant_id: newVar.id,
      movement_type: 'in',
      qty_change: initStock,
      reference_type: 'bot',
      reference_id: `BOT-PROD-${Date.now()}`,
      notes: 'Stok awal tambah produk via Bot WA',
      created_by: 'grok-bot',
    });
    if (mvErr) {
      return NextResponse.json(
        { ok: false, error: `SKU ${sku} dibuat, namun gagal mencatat stok awal: ${mvErr.message}` },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({
    ok: true,
    message: `Produk "${productName}" (${sku}) berhasil ditambahkan. HPP: ${formatRupiah(hppVal)}, Harga Fix: ${formatRupiah(hargaFix)}.`,
  });
}
