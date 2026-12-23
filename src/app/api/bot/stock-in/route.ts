import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { triggerAutoStockSyncSafe } from '@/lib/stock-auto-sync';
import { invalidateServerCache } from '@/lib/server-ttl-cache';

export async function POST(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  let body: { sku?: string; qty?: number; notes?: string; created_by?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const sku = (body.sku || '').trim().toUpperCase();
  const qty = Number(body.qty);

  if (!sku || !Number.isInteger(qty) || qty <= 0) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Parameter sku (string) dan qty (integer > 0) wajib diisi.',
      },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Supabase belum dikonfigurasi (.env). Tidak dapat menyimpan mutasi stok.',
      },
      { status: 503 }
    );
  }

  const escapedSku = sku.replace(/[%_\\]/g, '\\$&');
  const { data: variant, error: findErr } = await supabase
    .from('product_variants')
    .select('id, sku, color, size, stock_qty, products(name)')
    .ilike('sku', escapedSku)
    .maybeSingle();

  if (findErr || !variant) {
    return NextResponse.json(
      { ok: false, error: `SKU "${sku}" tidak ditemukan.` },
      { status: 404 }
    );
  }

  const { error: movErr } = await supabase.from('inventory_movements').insert({
    variant_id: variant.id,
    movement_type: 'in',
    qty_change: qty,
    reference_type: 'bot',
    reference_id: `BOT-IN-${Date.now()}`,
    notes: body.notes || 'Barang masuk via perintah Bot WA',
    created_by: body.created_by || 'grok-bot',
  });

  if (movErr) {
    return NextResponse.json(
      { ok: false, error: movErr.message },
      { status: 500 }
    );
  }

  await triggerAutoStockSyncSafe(supabase, {
    variantIds: [String(variant.id)],
    triggerSource: 'bot_stock_in',
  });
  invalidateServerCache('stock:');
  invalidateServerCache('produk:');
  invalidateServerCache('dashboard:');
  invalidateServerCache('dashboard-insights:');
  invalidateServerCache('keuangan:');
  invalidateServerCache('fulfillment:');

  const newStock = Number(variant.stock_qty) + qty;
  const prod = variant.products as unknown as { name: string } | null;

  return NextResponse.json({
    ok: true,
    message: `Stok ${variant.sku} berhasil ditambah +${qty} pcs.`,
    data: {
      sku: variant.sku,
      product_name: prod?.name ?? '-',
      qty_added: qty,
      previous_stock: variant.stock_qty,
      current_stock: newStock,
    },
  });
}
