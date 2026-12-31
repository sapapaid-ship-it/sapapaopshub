import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { requirePermission } from '@/lib/auth';
import { DEMO_MOVEMENTS, DEMO_VARIANTS } from '@/lib/demo-data';
import { logActivity } from '@/lib/activity-logger';
import { triggerAutoStockSyncSafe } from '@/lib/stock-auto-sync';
import { loadProductImagesMap } from '@/lib/product-image-store';

export async function GET() {
  const auth = await requirePermission('stok');
  if (auth.errorResponse) return auth.errorResponse;
  const role = auth.user.role;
  const isOwner = role === 'owner';
  const canSeeHpp = isOwner || role === 'viewer';
  const canSeeMovements = isOwner || role === 'viewer' || role === 'admin_gudang' || (role !== 'admin_cs' && auth.permissions.includes('stok'));
  const canEditStock =
    isOwner ||
    role === 'admin_gudang' ||
    (role !== 'admin_cs' && role !== 'viewer' && auth.permissions.includes('stok'));

  const supabase = getSupabaseAdmin();

  if (!supabase) {
    const variants = DEMO_VARIANTS.map((v) =>
      canSeeHpp ? v : { ...v, hpp: 0, packing_cost: 0 }
    );
    return NextResponse.json({
      ok: true,
      is_demo: true,
      role,
      can_see_hpp: canSeeHpp,
      can_edit_stock: canEditStock,
      variants,
      movements: canSeeMovements ? DEMO_MOVEMENTS : [],
    });
  }

  const computed = await getOrComputeCached(
    `stock:list:${canSeeHpp ? 1 : 0}:${canSeeMovements ? 1 : 0}`,
    30_000,
    async () => {
      const [variantsInitialRes, movRes, imgMap] = await Promise.all([
        fetchAllRows<Record<string, unknown>>(
          (from, to) =>
            supabase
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
          rack_location,
          products!inner (
            name,
            category,
            is_active
          )
        `
              )
              .order('sku', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to),
          { pageSize: 1000, maxRows: 5000, initialParallel: true }
        ),
        canSeeMovements
          ? supabase
              .from('inventory_movements')
              .select(
                `
            id,
            variant_id,
            movement_type,
            qty_change,
            reference_type,
            reference_id,
            notes,
            created_by,
            created_at,
            product_variants (
              sku,
              color,
              size,
              products ( name )
            )
          `
              )
              .order('created_at', { ascending: false })
              .limit(40)
          : Promise.resolve({ data: [], error: null }),
        loadProductImagesMap(supabase),
      ]);

      let variantsRes = variantsInitialRes;

      if (variantsRes.error && variantsRes.error.message.toLowerCase().includes('rack_location')) {
        variantsRes = await fetchAllRows<Record<string, unknown>>(
          (from, to) =>
            supabase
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
              .order('sku', { ascending: true })
              .order('id', { ascending: true })
              .range(from, to),
          { pageSize: 1000, maxRows: 5000, initialParallel: true }
        );
      }

      if (variantsRes.error) {
        return { ok: false as const, error: variantsRes.error.message };
      }

      const variants = variantsRes.data.map((v: Record<string, unknown>) => {
        const prod = v.products as { name: string; category: string } | null;
        const vid = String(v.id);
        const pid = String(v.product_id);
        const media = imgMap.by_variant_id[vid] || imgMap.by_product_id[pid] || null;
        return {
          id: v.id,
          product_id: v.product_id,
          sku: v.sku,
          color: v.color,
          size: v.size,
          hpp: canSeeHpp ? Number(v.hpp) : 0,
          harga_fix: Number(v.harga_fix),
          harga_reseller: Number(v.harga_reseller),
          stock_qty: Number(v.stock_qty),
          min_stock_alert: Number(v.min_stock_alert),
          rack_location: v.rack_location ? String(v.rack_location) : null,
          product_name: prod?.name ?? '-',
          category: prod?.category ?? 'Fashion',
          image_url: media?.url || null,
          full_image_url: media?.full_url || media?.url || null,
          image_source: media?.source || null,
        };
      });

      const movements = (movRes.data ?? []).map((m: Record<string, unknown>) => {
        const pv = m.product_variants as {
          sku?: string;
          color?: string;
          size?: string;
          products?: { name?: string };
        } | null;
        return {
          id: m.id,
          variant_id: m.variant_id,
          sku: pv?.sku ?? '-',
          product_name: pv?.products?.name
            ? `${pv.products.name} (${pv.color}/${pv.size})`
            : '-',
          movement_type: m.movement_type,
          qty_change: Number(m.qty_change),
          reference_type: m.reference_type,
          reference_id: m.reference_id,
          notes: m.notes,
          created_by: m.created_by,
          created_at: m.created_at,
        };
      });

      return {
        ok: true as const,
        is_demo: false,
        role,
        can_see_hpp: canSeeHpp,
        can_edit_stock: canEditStock,
        variants,
        movements: canEditStock ? movements : [],
      };
    }
  );

  if (!computed.ok) {
    return NextResponse.json({ ok: false, error: computed.error }, { status: 500 });
  }
  return NextResponse.json(computed, {
    headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' },
  });
}

export async function POST(req: NextRequest) {
  const auth = await requirePermission('stok');
  if (auth.errorResponse) return auth.errorResponse;
  const role = auth.user.role;
  const isOwner = role === 'owner';
  const canEditStock =
    isOwner ||
    role === 'admin_gudang' ||
    (role !== 'admin_cs' && role !== 'viewer' && auth.permissions.includes('stok'));
  if (!canEditStock) {
    return NextResponse.json(
      { ok: false, error: 'Role ini hanya memiliki izin baca stok (tidak bisa ubah/tambah stok).' },
      { status: 403 }
    );
  }
  invalidateServerCache('stock:');
  invalidateServerCache('produk:');
  invalidateServerCache('operations:');
  invalidateServerCache('dashboard:');
  let body: {
    action?: 'create_product_variant' | 'stock_in';
    product_name?: string;
    category?: string;
    sku?: string;
    color?: string;
    size?: string;
    hpp?: number;
    harga_fix?: number;
    harga_reseller?: number;
    initial_stock?: number;
    min_stock_alert?: number;
    variant_id?: string;
    qty?: number;
    notes?: string;
  };

  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Perubahan disimulasikan di browser (Supabase belum terhubung).',
    });
  }

  if (body.action === 'stock_in') {
    const qty = Number(body.qty);
    if (!body.variant_id || !Number.isInteger(qty) || qty <= 0) {
      return NextResponse.json(
        { ok: false, error: 'Varian dan qty (> 0) wajib diisi.' },
        { status: 400 }
      );
    }

    const actor = auth.user.full_name || auth.user.username;
    const { error } = await supabase.from('inventory_movements').insert({
      variant_id: body.variant_id,
      movement_type: 'in',
      qty_change: qty,
      reference_type: 'manual',
      reference_id: `IN-${Date.now()}`,
      notes: body.notes || 'Barang masuk manual dari dashboard',
      created_by: actor,
    });

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }

    const autoSyncRes = await triggerAutoStockSyncSafe(supabase, {
      variantIds: [body.variant_id],
      triggerSource: 'manual_stock_in',
    });

    await logActivity(auth.user, {
      module: 'stok',
      action: 'stock_in',
      target_id: body.variant_id,
      summary: `Catat barang masuk +${qty} pcs (${body.notes || 'manual'})`,
      metadata: {
        variant_id: body.variant_id,
        qty,
        auto_synced_skus: autoSyncRes?.total_processed ?? 0,
      },
    });

    return NextResponse.json({
      ok: true,
      auto_synced_skus: autoSyncRes?.total_processed ?? 0,
      message: `Stok berhasil ditambah +${qty} pcs.${autoSyncRes && autoSyncRes.total_processed > 0 ? ` Auto-sync ${autoSyncRes.total_processed} SKU ke marketplace.` : ''}`,
    });
  }

  // Default: create_product_variant
  const productName = (body.product_name || '').trim();
  const sku = (body.sku || '').trim().toUpperCase();
  if (!productName || !sku) {
    return NextResponse.json(
      { ok: false, error: 'Nama produk dan SKU wajib diisi.' },
      { status: 400 }
    );
  }

  // Cek apakah produk dengan nama yang sama sudah ada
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

  const rawInitialStock = Number(body.initial_stock || 0);
  const initialStock = Number.isFinite(rawInitialStock)
    ? Math.max(0, Math.round(rawInitialStock))
    : 0;
  const hargaFix = Number.isFinite(Number(body.harga_fix))
    ? Math.max(0, Number(body.harga_fix))
    : 0;
  const hppVal = isOwner && Number.isFinite(Number(body.hpp)) ? Math.max(0, Number(body.hpp)) : 0;
  const hargaReseller = Number.isFinite(Number(body.harga_reseller))
    ? Math.max(0, Number(body.harga_reseller))
    : 0;
  const minAlert = Number.isFinite(Number(body.min_stock_alert))
    ? Math.max(0, Math.round(Number(body.min_stock_alert)))
    : 5;

  const { data: newVar, error: varErr } = await supabase
    .from('product_variants')
    .insert({
      product_id: productId,
      sku,
      color: body.color || '-',
      size: body.size || 'All Size',
      hpp: hppVal,
      harga_jual_shopee: hargaFix,
      harga_jual_tiktok: hargaFix,
      harga_jual_lazada: hargaFix,
      harga_fix: hargaFix,
      harga_reseller: hargaReseller,
      stock_qty: 0, // Diisi via trigger inventory_movements jika initialStock > 0
      min_stock_alert: minAlert,
    })
    .select('id')
    .single();

  if (varErr || !newVar) {
    return NextResponse.json(
      { ok: false, error: varErr?.message || 'Gagal membuat varian SKU.' },
      { status: 500 }
    );
  }

  if (initialStock > 0) {
    const { error: mvErr } = await supabase.from('inventory_movements').insert({
      variant_id: newVar.id,
      movement_type: 'in',
      qty_change: initialStock,
      reference_type: 'manual',
      reference_id: 'INITIAL-STOCK',
      notes: 'Stok awal saat tambah produk/varian',
      created_by: auth.user.full_name || auth.user.username,
    });
    if (mvErr) {
      return NextResponse.json(
        { ok: false, error: `SKU ${sku} dibuat, namun gagal mencatat stok awal: ${mvErr.message}` },
        { status: 500 }
      );
    }
  }

  await logActivity(auth.user, {
    module: 'stok',
    action: 'create_product_variant',
    target_id: sku,
    summary: `Tambah produk/SKU ${sku} (${productName}) stok awal ${initialStock}`,
    metadata: { sku, product_name: productName, initial_stock: initialStock },
  });

  return NextResponse.json({
    ok: true,
    message: `Produk & SKU ${sku} berhasil ditambahkan.`,
  });
}

export async function PATCH(req: NextRequest) {
  const auth = await requirePermission('stok');
  if (auth.errorResponse) return auth.errorResponse;
  invalidateServerCache('stock:');
  invalidateServerCache('produk:');
  invalidateServerCache('operations:');
  const role = auth.user.role;
  const isOwner = role === 'owner';
  const canEditStock =
    isOwner ||
    role === 'admin_gudang' ||
    (role !== 'admin_cs' && role !== 'viewer' && auth.permissions.includes('stok'));
  if (!canEditStock) {
    return NextResponse.json(
      { ok: false, error: 'Role ini tidak memiliki izin mengubah lokasi rak.' },
      { status: 403 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    variant_id?: string;
    rack_location?: string | null;
  };
  const variantId = String(body.variant_id || '').trim();
  if (!variantId) {
    return NextResponse.json({ ok: false, error: 'variant_id wajib diisi.' }, { status: 400 });
  }

  const rack = String(body.rack_location || '').trim().toUpperCase() || null;
  const { data, error } = await supabase
    .from('product_variants')
    .update({ rack_location: rack, updated_at: new Date().toISOString() })
    .eq('id', variantId)
    .select('id, sku, rack_location')
    .single();

  if (error) {
    if (error.message.toLowerCase().includes('rack_location')) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Kolom rack_location belum ada. Jalankan migration_omnichannel_v4.sql di Supabase.',
        },
        { status: 503 }
      );
    }
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(auth.user, {
    module: 'stok',
    action: 'update_rack_location',
    target_id: data.sku,
    summary: `Mengatur lokasi rak ${data.sku} -> ${rack || '(kosong)'}`,
  });

  return NextResponse.json({ ok: true, variant: data });
}
