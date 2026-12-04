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
  if (rawItems.length === 0) {
    return NextResponse.json(
      { ok: false, requires_correction: true, error: 'Tidak ada item untuk diterapkan.' },
      { status: 400 }
    );
  }

  const invalidRows = rawItems.filter(
    (it) => !String(it.variant_id || '').trim() || Math.round(Number(it.qty || 0)) <= 0
  );
  if (invalidRows.length > 0) {
    return NextResponse.json(
      {
        ok: false,
        requires_correction: true,
        error: `DATA DITOLAK: Masih ada ${invalidRows.length} baris yang belum memilih SKU Master Produk atau Qty <= 0. Mohon betulkan atau hapus baris tersebut dulu.`,
      },
      { status: 400 }
    );
  }

  const validItems = rawItems.map((it) => ({
    variant_id: String(it.variant_id || '').trim(),
    sku: String(it.sku || '').trim(),
    raw_text: String(it.raw_text || '').trim(),
    qty: Math.max(1, Math.round(Number(it.qty || 1))),
  }));

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: `Mode Demo: ${validItems.length} item diterapkan ke stok.`,
    });
  }

  // Verifikasi seluruh variant_id benar-benar ada di Master Produk (product_variants)
  const uniqueVarIds = Array.from(new Set(validItems.map((it) => it.variant_id)));
  const existingVarIds = new Set<string>();
  for (let i = 0; i < uniqueVarIds.length; i += 200) {
    const chunk = uniqueVarIds.slice(i, i + 200);
    const { data: foundVars } = await supabase
      .from('product_variants')
      .select('id')
      .in('id', chunk);
    for (const v of (foundVars ?? []) as Array<{ id: string }>) {
      existingVarIds.add(String(v.id));
    }
  }
  const missingVars = validItems.filter((it) => !existingVarIds.has(it.variant_id));
  if (missingVars.length > 0) {
    return NextResponse.json(
      {
        ok: false,
        requires_correction: true,
        error: `DATA DITOLAK: ${missingVars.length} SKU tidak ditemukan di Master Produk (${missingVars.map((m) => m.sku || m.raw_text).slice(0, 5).join(', ')}).`,
      },
      { status: 400 }
    );
  }

  const isStockIn = uploadType === 'barang_masuk';
  const actor = auth.user.full_name || auth.user.username;
  const refId = body.document_id ? `PHOTO-${body.document_id}` : `AGENT-${Date.now()}`;
  const noteSuffix = body.notes?.trim() ? ` — ${body.notes.trim()}` : '';
  const totalPcs = validItems.reduce((s, it) => s + it.qty, 0);

  // Atomic conditional claim SEBELUM insert mutasi untuk mencegah double-apply (race condition klik ganda!)
  let previousAiStatus = 'pending_agent';
  if (body.document_id) {
    const { data: prevDoc } = await supabase
      .from('document_uploads')
      .select('id, ai_status')
      .eq('id', body.document_id)
      .maybeSingle();
    if (!prevDoc) {
      return NextResponse.json(
        { ok: false, error: `Dokumen foto #${body.document_id} tidak ditemukan.` },
        { status: 404 }
      );
    }
    if (prevDoc.ai_status === 'processed') {
      return NextResponse.json(
        { ok: false, error: `Dokumen foto #${body.document_id} sudah pernah diterapkan ke stok.` },
        { status: 409 }
      );
    }
    previousAiStatus = String(prevDoc.ai_status || 'pending_agent');

    const { data: claimed, error: claimErr } = await supabase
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
      .eq('id', body.document_id)
      .neq('ai_status', 'processed')
      .select('id');

    if (claimErr || !claimed || claimed.length === 0) {
      return NextResponse.json(
        { ok: false, error: `Dokumen foto #${body.document_id} sudah sedang/pernah diterapkan.` },
        { status: 409 }
      );
    }
  }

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
      // Rollback status dokumen jika insert gagal agar bisa dicoba ulang
      if (body.document_id && i === 0) {
        await supabase
          .from('document_uploads')
          .update({ ai_status: previousAiStatus })
          .eq('id', body.document_id);
      }
      return NextResponse.json(
        { ok: false, error: `Gagal memperbarui stok: ${mvErr.message}` },
        { status: 500 }
      );
    }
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
