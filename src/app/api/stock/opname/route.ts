import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { getTodayDateWIB } from '@/lib/format';
import { logActivity } from '@/lib/activity-logger';
import { triggerAutoStockSyncSafe } from '@/lib/stock-auto-sync';
import { invalidateServerCache } from '@/lib/server-ttl-cache';

export async function GET() {
  const auth = await requirePermission('stok');
  if (auth.errorResponse) return auth.errorResponse;
  if (auth.user.role === 'admin_cs') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Role Admin CS tidak memiliki akses Stock Opname.' },
      { status: 403 }
    );
  }
  const canSeeHpp = auth.user.role === 'owner' || auth.user.role === 'viewer';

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
      id: string | number;
      variant_id: string | null;
      sku: string;
      system_qty: number;
      physical_qty: number;
      diff_qty: number;
      unit_hpp: number;
      reason: string | null;
    }>;

    // Ambil stok & HPP LIVE dari product_variants agar selisih tidak memakai snapshot basi
    const variantIds = Array.from(
      new Set(opItems.map((it) => it.variant_id).filter((id): id is string => Boolean(id)))
    );
    const liveVariantMap = new Map<
      string,
      { stock_qty: number; hpp: number; packing_cost: number }
    >();
    for (let i = 0; i < variantIds.length; i += 200) {
      const chunk = variantIds.slice(i, i + 200);
      const { data: vRows, error: vErr } = await supabase
        .from('product_variants')
        .select('id, stock_qty, hpp, packing_cost')
        .in('id', chunk);
      if (vErr) {
        return NextResponse.json({ ok: false, error: vErr.message }, { status: 500 });
      }
      for (const v of vRows ?? []) {
        liveVariantMap.set(String(v.id), {
          stock_qty: Number(v.stock_qty || 0),
          hpp: Number(v.hpp || 0),
          packing_cost: Number(v.packing_cost || 0),
        });
      }
    }

    const reconciledItems = opItems.map((it) => {
      const live = it.variant_id ? liveVariantMap.get(it.variant_id) : undefined;
      const sys = live ? live.stock_qty : Math.max(0, Math.round(Number(it.system_qty || 0)));
      const phy = Math.max(0, Math.round(Number(it.physical_qty || 0)));
      const diff = phy - sys;
      const unitHpp = live
        ? Math.max(0, live.hpp + live.packing_cost)
        : Math.max(0, Number(it.unit_hpp || 0));
      return {
        ...it,
        system_qty: sys,
        physical_qty: phy,
        diff_qty: diff,
        unit_hpp: unitHpp,
        diff_value: Math.round(diff * unitHpp),
      };
    });

    const liveTotalDiffQty = reconciledItems.reduce((s, it) => s + it.diff_qty, 0);
    const liveTotalDiffValue = reconciledItems.reduce((s, it) => s + it.diff_value, 0);

    const movements = reconciledItems
      .filter((it) => it.variant_id && it.diff_qty !== 0)
      .map((it) => ({
        variant_id: it.variant_id as string,
        movement_type: 'adjustment',
        qty_change: it.diff_qty,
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
        total_diff_qty: liveTotalDiffQty,
        total_diff_value: liveTotalDiffValue,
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
          .update({
            status: 'draft',
            total_diff_qty: op.total_diff_qty,
            total_diff_value: op.total_diff_value,
            applied_by: null,
            applied_at: null,
          })
          .eq('id', op.id);
        return NextResponse.json({ ok: false, error: mvErr.message }, { status: 500 });
      }
    }

    // Sinkronkan angka item opname agar berita acara mencerminkan stok live saat diterapkan
    for (let i = 0; i < reconciledItems.length; i += 20) {
      const batch = reconciledItems.slice(i, i + 20);
      await Promise.all(
        batch.map((it) =>
          supabase
            .from('stock_opname_items')
            .update({
              system_qty: it.system_qty,
              diff_qty: it.diff_qty,
              unit_hpp: it.unit_hpp,
              diff_value: it.diff_value,
            })
            .eq('id', it.id)
        )
      );
    }

    const autoSyncApply =
      movements.length > 0
        ? await triggerAutoStockSyncSafe(supabase, {
            variantIds: movements.map((m) => m.variant_id),
            triggerSource: 'stock_opname',
          })
        : null;

    invalidateServerCache('stock:');
    invalidateServerCache('keuangan:');
    invalidateServerCache('produk:');
    invalidateServerCache('dashboard:');
    invalidateServerCache('dashboard-insights:');

    await logActivity(auth.user, {
      module: 'opname',
      action: 'apply_opname',
      target_id: op.opname_no,
      summary: `Terapkan Stock Opname ${op.opname_no} (${movements.length} SKU disesuaikan, total selisih ${liveTotalDiffQty} pcs)`,
      metadata: {
        opname_no: op.opname_no,
        adjusted_skus: movements.length,
        total_diff_qty: liveTotalDiffQty,
        total_diff_value: liveTotalDiffValue,
        auto_synced_skus: autoSyncApply?.total_processed ?? 0,
      },
    });

    return NextResponse.json({
      ok: true,
      auto_synced_skus: autoSyncApply?.total_processed ?? 0,
      message: `Stock Opname ${op.opname_no} berhasil diterapkan (${movements.length} SKU disesuaikan ke stok gudang).${autoSyncApply && autoSyncApply.total_processed > 0 ? ` Auto-sync ${autoSyncApply.total_processed} SKU ke marketplace.` : ''}`,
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

  // Deduplikasi variant_id jika dikirim ganda (ambil input terakhir)
  const dedupedItems = Array.from(
    rawItems
      .reduce((map, it, idx) => {
        const key = it.variant_id ? `v:${it.variant_id}` : `s:${String(it.sku || idx).toUpperCase()}`;
        map.set(key, it);
        return map;
      }, new Map<string, (typeof rawItems)[number]>())
      .values()
  );

  if (!supabase) {
    const demoItems = dedupedItems.map((it) => {
      const sys = Math.max(0, Math.round(Number(it.system_qty || 0)));
      const phy = Math.max(0, Math.round(Number(it.physical_qty || 0)));
      const diff = phy - sys;
      const hpp = Math.max(0, Number(it.unit_hpp || 0));
      return {
        diff_qty: diff,
        diff_value: Math.round(diff * hpp),
      };
    });
    const demoDiffQty = demoItems.reduce((s, it) => s + it.diff_qty, 0);
    return NextResponse.json({
      ok: true,
      is_demo: true,
      opname_no: opnameNo,
      message: `Mode Demo: Stock Opname ${opnameNo} (${demoItems.length} SKU, selisih ${demoDiffQty} pcs) berhasil disimpan.`,
    });
  }

  // JANGAN percaya unit_hpp atau system_qty dari client (Admin Gudang menerima hpp=0 & snapshot bisa basi!)
  // Ambil stok_qty, hpp, dan packing_cost LIVE dari database.
  const variantIds = Array.from(
    new Set(
      dedupedItems
        .map((it) => it.variant_id)
        .filter((id): id is string => Boolean(id))
    )
  );
  const liveVarMap = new Map<
    string,
    { sku: string; product_name: string; stock_qty: number; hpp: number; packing_cost: number }
  >();
  for (let i = 0; i < variantIds.length; i += 200) {
    const chunk = variantIds.slice(i, i + 200);
    const { data: vRows, error: vErr } = await supabase
      .from('product_variants')
      .select('id, sku, stock_qty, hpp, packing_cost, products(name)')
      .in('id', chunk);
    if (vErr) {
      return NextResponse.json({ ok: false, error: vErr.message }, { status: 500 });
    }
    for (const v of vRows ?? []) {
      const prod = v.products as unknown as { name?: string } | null;
      liveVarMap.set(String(v.id), {
        sku: String(v.sku || ''),
        product_name: prod?.name || String(v.sku || ''),
        stock_qty: Number(v.stock_qty || 0),
        hpp: Number(v.hpp || 0),
        packing_cost: Number(v.packing_cost || 0),
      });
    }
  }

  const computedItems = dedupedItems.map((it) => {
    const live = it.variant_id ? liveVarMap.get(it.variant_id) : undefined;
    const sys = live ? live.stock_qty : Math.max(0, Math.round(Number(it.system_qty || 0)));
    const phy = Math.max(0, Math.round(Number(it.physical_qty || 0)));
    const diff = phy - sys;
    const hpp = live
      ? Math.max(0, live.hpp + live.packing_cost)
      : Math.max(0, Number(it.unit_hpp || 0));
    return {
      variant_id: it.variant_id || null,
      sku: (live?.sku || String(it.sku || '')).toUpperCase(),
      product_name: live?.product_name || String(it.product_name || it.sku),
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

  // Selalu simpan sebagai 'draft' lebih dulu; ubah ke 'applied' HANYA setelah items & mutasi stok sukses!
  const { data: created, error: insErr } = await supabase
    .from('stock_opnames')
    .insert({
      opname_no: opnameNo,
      opname_date: opnameDate,
      status: 'draft',
      total_skus: computedItems.length,
      total_diff_qty: totalDiffQty,
      total_diff_value: totalDiffValue,
      notes: body.notes?.trim() || null,
      created_by: actorName,
      applied_by: null,
      applied_at: null,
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
    await supabase.from('stock_opnames').delete().eq('id', created.id);
    return NextResponse.json({ ok: false, error: itemErr.message }, { status: 500 });
  }

  let adjustedCount = 0;
  let adjustedVariantIds: string[] = [];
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
        return NextResponse.json(
          {
            ok: false,
            error: `Opname tersimpan sebagai Draft (${created.opname_no}), namun mutasi stok gagal: ${mvErr.message}`,
          },
          { status: 500 }
        );
      }
      adjustedCount = movements.length;
      adjustedVariantIds = movements.map((m) => m.variant_id);
    }

    const { error: applyStatusErr } = await supabase
      .from('stock_opnames')
      .update({
        status: 'applied',
        applied_by: actorName,
        applied_at: new Date().toISOString(),
      })
      .eq('id', created.id);
    if (applyStatusErr) {
      return NextResponse.json(
        {
          ok: false,
          error: `Mutasi stok berhasil (${adjustedCount} SKU), namun gagal menandai status Applied: ${applyStatusErr.message}`,
        },
        { status: 500 }
      );
    }
  }

  const autoSyncSave =
    applyNow && adjustedVariantIds.length > 0
      ? await triggerAutoStockSyncSafe(supabase, {
          variantIds: adjustedVariantIds,
          triggerSource: 'stock_opname',
        })
      : null;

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
      auto_synced_skus: autoSyncSave?.total_processed ?? 0,
    },
  });

  if (applyNow) {
    invalidateServerCache('stock:');
    invalidateServerCache('produk:');
    invalidateServerCache('dashboard:');
    invalidateServerCache('dashboard-insights:');
    invalidateServerCache('keuangan:');
    invalidateServerCache('operations:');
    invalidateServerCache('fulfillment:');
  }

  return NextResponse.json({
    ok: true,
    opname_id: created.id,
    opname_no: created.opname_no,
    auto_synced_skus: autoSyncSave?.total_processed ?? 0,
    message: applyNow
      ? `Stock Opname ${created.opname_no} tersimpan & ${adjustedCount} SKU langsung disesuaikan ke stok gudang!${autoSyncSave && autoSyncSave.total_processed > 0 ? ` Auto-sync ${autoSyncSave.total_processed} SKU ke marketplace.` : ''}`
      : `Draft Stock Opname ${created.opname_no} tersimpan (${computedItems.length} SKU).`,
  });
}
