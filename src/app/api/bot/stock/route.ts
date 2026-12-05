import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { DEMO_VARIANTS } from '@/lib/demo-data';
import { formatRupiah } from '@/lib/format';

export async function GET(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  const q = (req.nextUrl.searchParams.get('q') || '').trim();
  const supabase = getSupabaseAdmin();

  if (!supabase) {
    const keyword = q.toLowerCase();
    const matched = DEMO_VARIANTS.filter(
      (v) =>
        !keyword ||
        v.sku.toLowerCase().includes(keyword) ||
        v.product_name.toLowerCase().includes(keyword) ||
        v.color.toLowerCase().includes(keyword)
    );

    return NextResponse.json({
      ok: true,
      is_demo: true,
      query: q,
      total: matched.length,
      items: matched,
      whatsapp_text:
        matched.length > 0
          ? matched
              .map(
                (i) =>
                  `• *${i.product_name}* (\`${i.sku}\`)\n  Warna: ${i.color} | Size: ${i.size} | Stok: *${i.stock_qty}*\n  Fix: ${formatRupiah(i.harga_fix)} | Reseller: ${formatRupiah(i.harga_reseller)}`
              )
              .join('\n\n')
          : `Stok dengan kata kunci "${q}" tidak ditemukan.`,
    });
  }

  let query = supabase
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
    .eq('products.is_active', true)
    .limit(25);

  const safeQ = q.replace(/[%_,()\\]/g, '').trim();
  if (safeQ) {
    // Filter by SKU, color, or size directly; product name filtered via fallback query if needed
    query = query.or(
      `sku.ilike.%${safeQ}%,color.ilike.%${safeQ}%,size.ilike.%${safeQ}%`
    );
  }

  const { data, error } = await query;

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  // Also search by product name if q is provided and SKU/color search returned few results
  let rows = (data ?? []).map((row: Record<string, unknown>) => {
    const prod = row.products as { name: string; category: string } | null;
    return {
      id: row.id as string,
      product_id: row.product_id as string,
      sku: row.sku as string,
      color: row.color as string,
      size: row.size as string,
      hpp: Number(row.hpp),
      harga_fix: Number(row.harga_fix),
      harga_reseller: Number(row.harga_reseller),
      stock_qty: Number(row.stock_qty),
      min_stock_alert: Number(row.min_stock_alert),
      product_name: prod?.name ?? '-',
      category: prod?.category ?? 'Fashion',
    };
  });

  if (safeQ && rows.length === 0) {
    const byProductRes = await supabase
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
      .ilike('products.name', `%${safeQ}%`)
      .eq('products.is_active', true)
      .limit(25);

    if (byProductRes.error) {
      return NextResponse.json(
        { ok: false, error: byProductRes.error.message },
        { status: 500 }
      );
    }
    if (byProductRes.data) {
      rows = byProductRes.data.map((row: Record<string, unknown>) => {
        const prod = row.products as { name: string; category: string } | null;
        return {
          id: row.id as string,
          product_id: row.product_id as string,
          sku: row.sku as string,
          color: row.color as string,
          size: row.size as string,
          hpp: Number(row.hpp),
          harga_fix: Number(row.harga_fix),
          harga_reseller: Number(row.harga_reseller),
          stock_qty: Number(row.stock_qty),
          min_stock_alert: Number(row.min_stock_alert),
          product_name: prod?.name ?? '-',
          category: prod?.category ?? 'Fashion',
        };
      });
    }
  }

  const whatsappText =
    rows.length > 0
      ? rows
          .map(
            (i) =>
              `• *${i.product_name}* (\`${i.sku}\`)\n  Warna: ${i.color} | Size: ${i.size} | Stok: *${i.stock_qty}*\n  Fix: ${formatRupiah(i.harga_fix)} | Reseller: ${formatRupiah(i.harga_reseller)}`
          )
          .join('\n\n')
      : `Stok dengan kata kunci "${q}" tidak ditemukan.`;

  return NextResponse.json({
    ok: true,
    is_demo: false,
    query: q,
    total: rows.length,
    items: rows,
    whatsapp_text: whatsappText,
  });
}
