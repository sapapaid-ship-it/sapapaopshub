import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import {
  buildMultiChannelStockPlan,
  getStockLocks,
  isStockLockCurrentlyActive,
  saveStockLocks,
  StockLockChannel,
  StockLockRecord,
  syncVariantStockAcrossChannels,
  triggerAutoStockSyncSafe,
} from '@/lib/stock-auto-sync';

export const maxDuration = 60;

const VALID_LOCK_CHANNELS: StockLockChannel[] = [
  'tiktok',
  'shopee',
  'lazada',
  'tokopedia',
  'reseller',
  'promo_all',
];

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      summary: {
        total_stores: 0,
        auto_sync_enabled_stores: 0,
        live_connected_stores: 0,
        total_mapped_skus: 0,
        delta_skus: 0,
        oversell_risk_skus: 0,
        synced_ok_skus: 0,
        active_locks_count: 0,
        total_locked_units: 0,
      },
      stores: [],
      locks: [],
      items: [],
      total_items_matching: 0,
      logs: [],
      variants: [],
    });
  }

  const sp = req.nextUrl.searchParams;
  const storeIdFilter = (sp.get('store_id') || '').trim();
  const filterMode = (sp.get('filter') || 'all').trim(); // all | oversell_risk | delta | locked
  const q = (sp.get('q') || '').trim().toLowerCase();
  const limit = Math.min(500, Math.max(20, Number(sp.get('limit') || 200)));

  try {
    const { plan, logsRes, variantsRes } = await getOrComputeCached(
      'integrasi:stock-sync:base',
      25_000,
      async () => {
        const [p, l, v] = await Promise.all([
          buildMultiChannelStockPlan(supabase),
          supabase
            .from('marketplace_sync_logs')
            .select('id, store_id, store_name, channel, sync_type, direction, status, items_processed, items_failed, message, created_at')
            .eq('sync_type', 'stock_push')
            .order('created_at', { ascending: false })
            .limit(30),
          fetchAllRows<Record<string, unknown>>((from, to) =>
            supabase
              .from('product_variants')
              .select('id, sku, color, size, stock_qty, products(name)')
              .order('sku', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to)
          ),
        ]);
        return { plan: p, logsRes: l, variantsRes: v };
      }
    );

    const nowMs = Date.now();
    const locksWithState = plan.locks.map((l) => ({
      ...l,
      currently_effective: isStockLockCurrentlyActive(l, nowMs),
    }));

    const filteredItems = plan.plannedRows.filter((r) => {
      if (storeIdFilter && r.store_id !== storeIdFilter) return false;
      if (filterMode === 'oversell_risk' && !r.is_oversell_risk) return false;
      if (filterMode === 'delta' && !r.needs_push) return false;
      if (filterMode === 'locked' && r.locked_other_channels <= 0) return false;
      if (q) {
        const hay = `${r.master_sku} ${r.marketplace_sku} ${r.product_name} ${r.color} ${r.size} ${r.store_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    // Urutkan prioritas tertinggi: Rawan Oversell dulu -> Selisih Delta terbesar -> SKU A-Z
    filteredItems.sort((a, b) => {
      if (a.is_oversell_risk !== b.is_oversell_risk) {
        return a.is_oversell_risk ? -1 : 1;
      }
      if (a.needs_push !== b.needs_push) {
        return a.needs_push ? -1 : 1;
      }
      const absDiff = Math.abs(b.delta) - Math.abs(a.delta);
      if (absDiff !== 0) return absDiff;
      return a.master_sku.localeCompare(b.master_sku);
    });

    const summary = {
      total_stores: plan.storeStats.length,
      auto_sync_enabled_stores: plan.storeStats.filter((s) => s.auto_sync_stock).length,
      live_connected_stores: plan.storeStats.filter((s) => s.is_live_ready).length,
      total_mapped_skus: plan.plannedRows.length,
      delta_skus: plan.plannedRows.filter((r) => r.needs_push).length,
      oversell_risk_skus: plan.plannedRows.filter((r) => r.is_oversell_risk).length,
      synced_ok_skus: plan.plannedRows.filter((r) => !r.needs_push).length,
      active_locks_count: plan.activeLocksCount,
      total_locked_units: plan.totalLockedUnits,
    };

    const variants = (variantsRes.data ?? []).map((v) => {
      const prod = v.products as { name?: string } | null;
      return {
        id: String(v.id),
        sku: String(v.sku || '').toUpperCase(),
        product_name: String(prod?.name || '-'),
        color: String(v.color || '-'),
        size: String(v.size || '-'),
        stock_qty: Math.max(0, Math.floor(Number(v.stock_qty || 0))),
      };
    });

    return NextResponse.json(
      {
        ok: true,
        is_demo: false,
        summary,
        stores: plan.storeStats,
        locks: locksWithState,
        items: filteredItems.slice(0, limit),
        total_items_matching: filteredItems.length,
        logs: logsRes.data ?? [],
        variants,
      },
      { headers: { 'Cache-Control': 'private, max-age=5, stale-while-revalidate=15' } }
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal memuat data Auto-Sync Stok.',
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  let body: Record<string, unknown>;
  try {
    body = (await req.json()) as Record<string, unknown>;
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload JSON tidak valid.' }, { status: 400 });
  }

  const action = String(body.action || '').trim();
  invalidateServerCache('integrasi:stock-sync:');

  // 1. Update kebijakan auto-sync & buffer per toko secara cepat
  if (action === 'update_store_policy') {
    const storeId = String(body.store_id || '').trim();
    if (!storeId) {
      return NextResponse.json({ ok: false, error: 'store_id wajib diisi.' }, { status: 400 });
    }

    const patch: Record<string, unknown> = {
      updated_at: new Date().toISOString(),
    };
    if (body.auto_sync_stock !== undefined) {
      patch.auto_sync_stock = Boolean(body.auto_sync_stock);
    }
    if (body.safety_stock_buffer !== undefined) {
      patch.safety_stock_buffer = Math.max(0, Math.floor(Number(body.safety_stock_buffer) || 0));
    }
    if (body.stock_allocation_pct !== undefined) {
      patch.stock_allocation_pct = Math.min(
        100,
        Math.max(0, Math.floor(Number(body.stock_allocation_pct) || 0))
      );
    }
    if (body.max_stock_cap !== undefined) {
      patch.max_stock_cap =
        body.max_stock_cap === null || String(body.max_stock_cap).trim() === ''
          ? null
          : Math.max(0, Math.floor(Number(body.max_stock_cap) || 0));
    }

    const { data: updated, error } = await supabase
      .from('marketplace_stores')
      .update(patch)
      .eq('id', storeId)
      .select('id, store_name, channel, auto_sync_stock, safety_stock_buffer, stock_allocation_pct, max_stock_cap')
      .single();

    if (error || !updated) {
      return NextResponse.json(
        { ok: false, error: error?.message || 'Toko tidak ditemukan.' },
        { status: 500 }
      );
    }

    await logActivity(user, {
      module: 'integrasi',
      action: 'update_stock_sync_policy',
      target_id: storeId,
      summary: `Ubah kebijakan Auto-Sync Stok "${updated.store_name}": auto=${updated.auto_sync_stock ? 'ON' : 'OFF'}, buffer=${updated.safety_stock_buffer}, alokasi=${updated.stock_allocation_pct}%, cap=${updated.max_stock_cap ?? 'tanpa batas'}`,
    });

    return NextResponse.json({
      ok: true,
      store: updated,
      message: `Kebijakan Auto-Sync "${updated.store_name}" diperbarui.`,
    });
  }

  // 2. Tambah / ubah Kunci Stok Promo / Flash Sale / Reseller VIP
  if (action === 'upsert_lock') {
    const variantId = String(body.variant_id || '').trim();
    const lockedQty = Math.floor(Number(body.locked_qty || 0));
    const reservedChannel = String(body.reserved_channel || 'promo_all').trim().toLowerCase() as StockLockChannel;
    const label = String(body.label || '').trim() || 'Cadangan Promo / Flash Sale';
    const expiresAtRaw = String(body.expires_at || '').trim();
    let expiresAt: string | null = null;
    if (expiresAtRaw) {
      // Input datetime-local tanpa timezone offset selalu dianggap WIB (+07:00) agar konsisten di server UTC Vercel!
      const normalized = /[zZ]|[+-]\d{2}:\d{2}$/.test(expiresAtRaw)
        ? expiresAtRaw
        : `${expiresAtRaw.length === 16 ? `${expiresAtRaw}:00` : expiresAtRaw}+07:00`;
      const parsedDt = new Date(normalized);
      if (Number.isNaN(parsedDt.getTime())) {
        return NextResponse.json(
          { ok: false, error: 'Format tanggal berakhir kunci stok tidak valid.' },
          { status: 400 }
        );
      }
      expiresAt = parsedDt.toISOString();
    }
    const isActive = body.is_active !== false;
    const lockId = String(body.id || '').trim() || `LOCK-${Date.now()}-${Math.floor(100 + Math.random() * 900)}`;

    if (!variantId) {
      return NextResponse.json({ ok: false, error: 'Pilih SKU / Varian terlebih dahulu.' }, { status: 400 });
    }
    if (!Number.isFinite(lockedQty) || lockedQty <= 0) {
      return NextResponse.json({ ok: false, error: 'Jumlah stok terkunci harus lebih dari 0.' }, { status: 400 });
    }
    if (!VALID_LOCK_CHANNELS.includes(reservedChannel)) {
      return NextResponse.json({ ok: false, error: 'Target channel kunci stok tidak valid.' }, { status: 400 });
    }

    const { data: vRow, error: vErr } = await supabase
      .from('product_variants')
      .select('id, sku, color, size, stock_qty, products(name)')
      .eq('id', variantId)
      .single();
    if (vErr || !vRow) {
      return NextResponse.json({ ok: false, error: 'Varian produk tidak ditemukan.' }, { status: 404 });
    }

    const prod = vRow.products as unknown as { name?: string } | null;
    const existingLocks = await getStockLocks(supabase);
    const nextRecord: StockLockRecord = {
      id: lockId,
      variant_id: String(vRow.id),
      sku: String(vRow.sku || '').toUpperCase(),
      product_name: String(prod?.name || vRow.sku || '-'),
      color: String(vRow.color || '-'),
      size: String(vRow.size || '-'),
      locked_qty: lockedQty,
      reserved_channel: reservedChannel,
      label: label.slice(0, 120),
      expires_at: expiresAt,
      is_active: isActive,
      created_at: new Date().toISOString(),
      created_by: user.full_name || user.username,
    };

    const idx = existingLocks.findIndex((l) => l.id === lockId);
    const updatedLocks =
      idx >= 0
        ? existingLocks.map((l, i) => (i === idx ? nextRecord : l))
        : [nextRecord, ...existingLocks];

    await saveStockLocks(supabase, updatedLocks);

    let autoSynced = 0;
    if (body.sync_now === true) {
      const sRes = await triggerAutoStockSyncSafe(supabase, {
        variantIds: [variantId],
        triggerSource: 'stock_lock_upsert',
      });
      autoSynced = sRes?.total_processed ?? 0;
    }

    await logActivity(user, {
      module: 'integrasi',
      action: 'upsert_stock_lock',
      target_id: lockId,
      summary: `Kunci stok ${nextRecord.sku} sebanyak ${lockedQty} pcs khusus ${reservedChannel.toUpperCase()} (${nextRecord.label})`,
    });

    return NextResponse.json({
      ok: true,
      lock: nextRecord,
      auto_synced_skus: autoSynced,
      message: `Kunci stok ${nextRecord.sku} (${lockedQty} pcs untuk ${reservedChannel.toUpperCase()}) tersimpan.${autoSynced > 0 ? ` ${autoSynced} SKU otomatis di-push ke channel lain.` : ''}`,
    });
  }

  // 3. Aktif/Nonaktifkan Kunci Stok
  if (action === 'toggle_lock') {
    const lockId = String(body.id || '').trim();
    if (!lockId) {
      return NextResponse.json({ ok: false, error: 'ID kunci stok wajib diisi.' }, { status: 400 });
    }
    const existingLocks = await getStockLocks(supabase);
    const target = existingLocks.find((l) => l.id === lockId);
    if (!target) {
      return NextResponse.json({ ok: false, error: 'Kunci stok tidak ditemukan.' }, { status: 404 });
    }
    const nextActive = body.is_active !== undefined ? Boolean(body.is_active) : !target.is_active;
    const updatedLocks = existingLocks.map((l) =>
      l.id === lockId ? { ...l, is_active: nextActive } : l
    );
    await saveStockLocks(supabase, updatedLocks);

    let autoSynced = 0;
    if (body.sync_now === true) {
      const sRes = await triggerAutoStockSyncSafe(supabase, {
        variantIds: [target.variant_id],
        triggerSource: 'stock_lock_toggle',
      });
      autoSynced = sRes?.total_processed ?? 0;
    }

    return NextResponse.json({
      ok: true,
      id: lockId,
      is_active: nextActive,
      auto_synced_skus: autoSynced,
      message: `Kunci stok ${target.sku} sekarang ${nextActive ? 'AKTIF' : 'NONAKTIF'}.`,
    });
  }

  // 4. Hapus Kunci Stok
  if (action === 'delete_lock') {
    const lockId = String(body.id || '').trim();
    if (!lockId) {
      return NextResponse.json({ ok: false, error: 'ID kunci stok wajib diisi.' }, { status: 400 });
    }
    const existingLocks = await getStockLocks(supabase);
    const target = existingLocks.find((l) => l.id === lockId);
    if (!target) {
      return NextResponse.json({ ok: false, error: 'Kunci stok tidak ditemukan.' }, { status: 404 });
    }
    const updatedLocks = existingLocks.filter((l) => l.id !== lockId);
    await saveStockLocks(supabase, updatedLocks);

    let autoSynced = 0;
    if (body.sync_now === true) {
      const sRes = await triggerAutoStockSyncSafe(supabase, {
        variantIds: [target.variant_id],
        triggerSource: 'stock_lock_delete',
      });
      autoSynced = sRes?.total_processed ?? 0;
    }

    await logActivity(user, {
      module: 'integrasi',
      action: 'delete_stock_lock',
      target_id: lockId,
      summary: `Hapus kunci stok ${target.sku} (${target.locked_qty} pcs)`,
    });

    return NextResponse.json({
      ok: true,
      deleted_id: lockId,
      auto_synced_skus: autoSynced,
      message: `Kunci stok ${target.sku} dihapus.`,
    });
  }

  // 5. Eksekusi Sync Stok Multi-Channel (Dry-Run / Delta / Oversell Risk / Full All)
  if (['sync_delta', 'sync_oversell_risk', 'sync_all'].includes(action)) {
    const mode =
      action === 'sync_all'
        ? 'all'
        : action === 'sync_oversell_risk'
          ? 'oversell_risk'
          : 'delta';
    const dryRun = Boolean(body.dry_run);
    const storeId = body.store_id ? String(body.store_id).trim() : '';
    const storeIds = storeId ? [storeId] : undefined;

    const result = await syncVariantStockAcrossChannels(supabase, {
      storeIds,
      triggerSource: dryRun ? `dry_run_${mode}` : `manual_${mode}`,
      mode,
      dryRun,
      onlyAutoSyncStores: false,
      concurrency: 6,
    });

    if (!dryRun) {
      await logActivity(user, {
        module: 'integrasi',
        action: `stock_${action}`,
        summary: `Push stok multi-channel (${mode}): ${result.total_processed} SKU diproses, ${result.total_skipped_unchanged} tetap, ${result.total_failed} gagal (${result.duration_ms}ms)`,
        metadata: {
          mode,
          total_processed: result.total_processed,
          total_failed: result.total_failed,
          total_skipped_unchanged: result.total_skipped_unchanged,
        },
      });
    }

    return NextResponse.json({
      ok: true,
      result,
      message: dryRun
        ? `Simulasi (Dry-Run) selesai dalam ${result.duration_ms}ms: ${result.total_eligible} SKU akan di-push (${result.total_skipped_unchanged} sudah sinkron). Tidak ada perubahan dikirim ke marketplace.`
        : `Sync stok (${mode}) selesai dalam ${(result.duration_ms / 1000).toFixed(1)}d: ${result.total_processed} SKU berhasil${result.total_skipped_unchanged > 0 ? `, ${result.total_skipped_unchanged} dilewati (tidak berubah)` : ''}${result.total_failed > 0 ? `, ${result.total_failed} gagal` : ''}.`,
    });
  }

  return NextResponse.json(
    { ok: false, error: `Action '${action}' tidak dikenali.` },
    { status: 400 }
  );
}
