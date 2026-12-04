import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { logActivity } from '@/lib/activity-logger';
import { UploadDataType } from '@/lib/types';

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang'], 'upload');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    document_id?: number | null;
    upload_type?: UploadDataType;
    notes?: string;
    items?: Array<{
      variant_id?: string | null;
      sku?: string;
      raw_text?: string;
      qty?: number;
    }>;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const uploadType: UploadDataType = body.upload_type || 'barang_masuk';
  const rawItems = Array.isArray(body.items) ? body.items : [];
  const validItems = rawItems
    .map((it) => ({
      variant_id: String(it.variant_id || '').trim(),
      sku: String(it.sku || '').trim(),
      raw_text: String(it.raw_text || '').trim(),
      qty: Math.max(0, Math.round(Number(it.qty || 0))),
    }))
    .filter((it) => it.variant_id && it.qty > 0);

  if (validItems.length === 0) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Pilih minimal 1 baris yang sudah cocok dengan SKU katalog dan memiliki qty > 0.',
      },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: `Mode Demo: ${validItems.length} item diterapkan ke stok.`,
    });
  }

  // Jika terkait document_id, cegah double-apply
  if (body.document_id) {
    const { data: doc } = await supabase
      .from('document_uploads')
      .select('id, ai_status')
      .eq('id', body.document_id)
      .maybeSingle();
    if (doc?.ai_status === 'processed') {
      return NextResponse.json(
        { ok: false, error: `Dokumen foto #${body.document_id} sudah pernah diterapkan ke stok.` },
        { status: 409 }
      );
    }
  }

  const isStockIn = uploadType === 'barang_masuk';
  const actor = auth.user.full_name || auth.user.username;
  const refId = body.document_id ? `PHOTO-${body.document_id}` : `AGENT-${Date.now()}`;
  const noteSuffix = body.notes?.trim() ? ` — ${body.notes.trim()}` : '';

  const movements = validItems.map((it) => ({
    variant_id: it.variant_id,
    movement_type: isStockIn ? 'in' : 'out',
    qty_change: isStockIn ? it.qty : -it.qty,
    reference_type: 'bot',
    reference_id: refId,
    notes: `${isStockIn ? 'Barang Masuk' : 'Barang Keluar'} Agent (${it.sku || it.raw_text})${noteSuffix}`,
    created_by: actor,
  }));

  for (let i = 0; i < movements.length; i += 200) {
    const chunk = movements.slice(i, i + 200);
    const { error: mvErr } = await supabase.from('inventory_movements').insert(chunk);
    if (mvErr) {
      return NextResponse.json(
        { ok: false, error: `Gagal memperbarui stok: ${mvErr.message}` },
        { status: 500 }
      );
    }
  }

  const totalPcs = validItems.reduce((s, it) => s + it.qty, 0);

  if (body.document_id) {
    await supabase
      .from('document_uploads')
      .update({
        ai_status: 'processed',
        ai_extracted_json: {
          applied_at: new Date().toISOString(),
          applied_by: actor,
          total_items: validItems.length,
          total_pcs: totalPcs,
          items: validItems,
        },
      })
      .eq('id', body.document_id);
  }

  await logActivity(auth.user, {
    module: 'upload',
    action: isStockIn ? 'apply_photo_stock_in' : 'apply_photo_stock_out',
    target_id: refId,
    summary: `Agent ${isStockIn ? 'Barang Masuk' : 'Barang Keluar'}: ${validItems.length} SKU (${isStockIn ? '+' : '-'}${totalPcs} pcs)`,
    metadata: {
      document_id: body.document_id ?? null,
      upload_type: uploadType,
      total_items: validItems.length,
      total_pcs: totalPcs,
    },
  });

  return NextResponse.json({
    ok: true,
    applied_items: validItems.length,
    total_pcs: totalPcs,
    message: `Berhasil! ${validItems.length} SKU (${isStockIn ? '+' : '-'}${totalPcs} pcs) langsung diterapkan ke stok gudang.`,
  });
}
