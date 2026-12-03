import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { getTodayDateWIB } from '@/lib/format';
import { logActivity } from '@/lib/activity-logger';

export async function GET() {
  const auth = await requirePermission('stok');
  if (auth.errorResponse) return auth.errorResponse;
  if (auth.user.role === 'admin_cs') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Role Admin CS tidak memiliki akses Stock Opname.' },
      { status: 403 }
    );
  }
  const canSeeHpp =
    auth.user.role === 'owner' || auth.permissions.includes('keuangan');

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      opnames: [],
    });
  }

  const { data, error } = await supabase
    .from('stock_opnames')
    .select('*, stock_opname_items(*)')
    .order('created_at', { ascending: false })
    .limit(30);

  if (error) {
    if (error.message.includes('stock_opnames')) {
      return NextResponse.json({
        ok: true,
        is_demo: false,
        table_missing: true,
        opnames: [],
      });
    }
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  const sanitized = (data ?? []).map((op: Record<string, unknown>) =>
    canSeeHpp
      ? op
      : {
          ...op,
          total_diff_value: 0,
          stock_opname_items: Array.isArray(op.stock_opname_items)
            ? (op.stock_opname_items as Array<Record<string, unknown>>).map((it) => ({
                ...it,
                unit_hpp: 0,
                diff_value: 0,
              }))
            : [],
        }
  );

  return NextResponse.json({
    ok: true,
    is_demo: false,
    opnames: sanitized,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requirePermission('stok');
  if (auth.errorResponse) return auth.errorResponse;
  if (auth.user.role === 'admin_cs') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Role Admin CS tidak dapat mengubah stok via Opname.' },
      { status: 403 }
    );
  }

  let body: {
    action?: 'save_opname' | 'apply_opname';
    opname_id?: string;
    opname_date?: string;
    notes?: string;
    apply_now?: boolean;
    items?: Array<{
      variant_id: string;
      sku: string;
      product_name: string;
      system_qty: number;
      physical_qty: number;
      unit_hpp: number;
      reason?: string;
    }>;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  const actorName = auth.user.full_name || auth.user.username;

  // Terapkan draft opname yang sudah tersimpan
  if (body.action === 'apply_opname') {
    if (!body.opname_id) {
      return NextResponse.json({ ok: false, error: 'opname_id wajib diisi.' }, { status: 400 });
    }
    if (!supabase) {
      return NextResponse.json({
        ok: true,
        is_demo: true,
        message: 'Mode Demo: Penyesuaian Stock Opname diterapkan.',
      });
    }

    const { data: op, error: findErr } = await supabase
      .from('stock_opnames')
      .select('*, stock_opname_items(*)')
      .eq('id', body.opname_id)
      .single();

    if (findErr || !op) {
      return NextResponse.json({ ok: false, error: 'Data opname tidak ditemukan.' }, { status: 404 });
    }
    if (op.status === 'applied') {
      return NextResponse.json(
        { ok: false, error: 'Stock opname ini sudah pernah diterapkan ke stok.' },
        { status: 409 }
      );
    }

    const opItems = (op.stock_opname_items ?? []) as Array<{
      variant_id: string | null;
      sku: string;
      diff_qty: number;
      reason: string | null;
    }>;

    const movements = opItems
      .filter((it) => it.variant_id && Number(it.diff_qty) !== 0)
      .map((it) => ({
        variant_id: it.variant_id as string,
        movement_type: 'adjustment',
        qty_change: Number(it.diff_qty),
        reference_type: 'stock_opname',
        reference_id: op.opname_no,
        notes: `Stock Opname ${op.opname_no}${it.reason ? `: ${it.reason}` : ''}`,
        created_by: actorName,
      }));

    // Kunci status secara atomik ('draft' -> 'applied') SEBELUM insert mutasi agar double-click tidak menerapkan 2x
    const { data: locked, error: lockErr } = await supabase
      .from('stock_opnames')
      .update({
        status: 'applied',
        applied_by: actorName,
        applied_at: new Date().toISOString(),
      })
      .eq('id', op.id)
      .eq('status', 'draft')
      .select('id')
      .maybeSingle();

    if (lockErr || !locked) {
      return NextResponse.json(
        { ok: false, error: 'Stock opname ini sudah pernah diterapkan ke stok.' },
        { status: 409 }
      );
    }

    if (movements.length > 0) {
      const { error: mvErr } = await supabase.from('inventory_movements').insert(movements);
      if (mvErr) {
        // Rollback status ke draft jika mutasi stok gagal
        await supabase
          .from('stock_opnames')
          .update({ status: 'draft', applied_by: null, applied_at: null })
          .eq('id', op.id);
        return NextResponse.json({ ok: false, error: mvErr.message }, { status: 500 });
      }
    }

    await logActivity(auth.user, {
      module: 'opname',
      action: 'apply_opname',
      target_id: op.opname_no,
      summary: `Terapkan Stock Opname ${op.opname_no} (${movements.length} SKU disesuaikan, total selisih ${op.total_diff_qty} pcs)`,
      metadata: {
        opname_no: op.opname_no,
        adjusted_skus: movements.length,
        total_diff_qty: op.total_diff_qty,
        total_diff_value: op.total_diff_value,
      },
    });

    return NextResponse.json({
      ok: true,
      message: `Stock Opname ${op.opname_no} berhasil diterapkan (${movements.length} SKU disesuaikan ke stok gudang).`,
    });
  }

  // Simpan berita acara Stock Opname baru (draft atau langsung terapkan)
  const rawItems = Array.isArray(body.items) ? body.items : [];
  if (rawItems.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Masukkan minimal 1 SKU yang dihitung fisiknya.' },
      { status: 400 }
    );
  }

  const today = getTodayDateWIB();
  const opnameDate = body.opname_date || today;
  const opnameNo = `OPN-${today.replace(/-/g, '')}-${Math.floor(100 + Math.random() * 900)}`;
  const applyNow = Boolean(body.apply_now);

  const computedItems = rawItems.map((it) => {
    const sys = Math.max(0, Math.round(Number(it.system_qty || 0)));
    const phy = Math.max(0, Math.round(Number(it.physical_qty || 0)));
    const diff = phy - sys;
    const hpp = Math.max(0, Number(it.unit_hpp || 0));
    return {
      variant_id: it.variant_id || null,
      sku: String(it.sku || '').toUpperCase(),
      product_name: String(it.product_name || it.sku),
      system_qty: sys,
      physical_qty: phy,
      diff_qty: diff,
      unit_hpp: hpp,
      diff_value: Math.round(diff * hpp),
      reason: it.reason?.trim() || null,
    };
  });

  const totalDiffQty = computedItems.reduce((s, it) => s + it.diff_qty, 0);
  const totalDiffValue = computedItems.reduce((s, it) => s + it.diff_value, 0);

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      opname_no: opnameNo,
      message: `Mode Demo: Stock Opname ${opnameNo} (${computedItems.length} SKU, selisih ${totalDiffQty} pcs) berhasil disimpan.`,
    });
  }

  const { data: created, error: insErr } = await supabase
    .from('stock_opnames')
    .insert({
      opname_no: opnameNo,
      opname_date: opnameDate,
      status: applyNow ? 'applied' : 'draft',
      total_skus: computedItems.length,
      total_diff_qty: totalDiffQty,
      total_diff_value: totalDiffValue,
      notes: body.notes?.trim() || null,
      created_by: actorName,
      applied_by: applyNow ? actorName : null,
      applied_at: applyNow ? new Date().toISOString() : null,
    })
    .select('id, opname_no')
    .single();

  if (insErr || !created) {
    return NextResponse.json(
      { ok: false, error: insErr?.message || 'Gagal menyimpan Stock Opname.' },
      { status: 500 }
    );
  }

  const { error: itemErr } = await supabase
    .from('stock_opname_items')
    .insert(computedItems.map((it) => ({ ...it, opname_id: created.id })));
  if (itemErr) {
    return NextResponse.json({ ok: false, error: itemErr.message }, { status: 500 });
  }

  let adjustedCount = 0;
  if (applyNow) {
    const movements = computedItems
      .filter((it) => it.variant_id && it.diff_qty !== 0)
      .map((it) => ({
        variant_id: it.variant_id as string,
        movement_type: 'adjustment',
        qty_change: it.diff_qty,
        reference_type: 'stock_opname',
        reference_id: created.opname_no,
        notes: `Stock Opname ${created.opname_no}${it.reason ? `: ${it.reason}` : ''}`,
        created_by: actorName,
      }));
    if (movements.length > 0) {
      const { error: mvErr } = await supabase.from('inventory_movements').insert(movements);
      if (mvErr) {
        return NextResponse.json({ ok: false, error: mvErr.message }, { status: 500 });
      }
      adjustedCount = movements.length;
    }
  }

  await logActivity(auth.user, {
    module: 'opname',
    action: applyNow ? 'save_and_apply_opname' : 'save_draft_opname',
    target_id: created.opname_no,
    summary: `${applyNow ? 'Simpan & terapkan' : 'Simpan draft'} Stock Opname ${created.opname_no} (${computedItems.length} SKU, selisih ${totalDiffQty} pcs)`,
    metadata: {
      opname_no: created.opname_no,
      total_skus: computedItems.length,
      adjusted_skus: adjustedCount,
      total_diff_qty: totalDiffQty,
      total_diff_value: totalDiffValue,
    },
  });

  return NextResponse.json({
    ok: true,
    opname_id: created.id,
    opname_no: created.opname_no,
    message: applyNow
      ? `Stock Opname ${created.opname_no} tersimpan & ${adjustedCount} SKU langsung disesuaikan ke stok gudang!`
      : `Draft Stock Opname ${created.opname_no} tersimpan (${computedItems.length} SKU).`,
  });
}
