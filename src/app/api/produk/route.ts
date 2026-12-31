import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { DEMO_FEE_SETTINGS, DEMO_VARIANTS } from '@/lib/demo-data';
import { loadProductImagesMap } from '@/lib/product-image-store';
import {
  classifyVariantLiveStatus,
  loadLiveCatalogSnapshot,
  setManualProductArchiveStatus,
} from '@/lib/product-live-archive';

export const maxDuration = 60;

export async function GET() {
  const auth = await requirePermission('produk');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner' || auth.user.role === 'viewer';

  const supabase = getSupabaseAdmin();

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      can_see_finance: isOwner,
      variants: isOwner
        ? DEMO_VARIANTS
        : DEMO_VARIANTS.map((v) => ({ ...v, hpp: 0, packing_cost: 0 })),
      fee_settings: isOwner ? DEMO_FEE_SETTINGS : [],
    });
  }

  const computed = await getOrComputeCached('produk:catalog:all', 30_000, async () => {
    const variantSelectCols = `
        id,
        product_id,
        sku,
        color,
        size,
        hpp,
        packing_cost,
        harga_jual_shopee,
        harga_jual_tiktok,
        harga_jual_lazada,
        harga_fix,
        harga_reseller,
        stock_qty,
        min_stock_alert,
        created_at,
        products!inner (
          name,
          category,
          is_active
        )
      `;

    const [variantsRes, feeRes, mapsRes, imgMap, liveSnap] = await Promise.all([
      fetchAllRows<Record<string, unknown>>(
        (from, to) =>
          supabase
            .from('product_variants')
            .select(variantSelectCols)
            .order('sku', { ascending: true })
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 5000, initialParallel: true }
      ),
      supabase
        .from('marketplace_fee_settings')
        .select('*')
        .order('channel', { ascending: true }),
      fetchAllRows<{ channel: string; components: Array<{ variant_id?: string }> | null }>(
        (from, to) =>
          supabase
            .from('sku_mappings')
            .select('id, channel, components')
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000, concurrency: 2 }
      ),
      loadProductImagesMap(supabase),
      loadLiveCatalogSnapshot(supabase),
    ]);

    if (variantsRes.error) {
      return { ok: false as const, error: variantsRes.error.message };
    }

    const tiktokLinksByVar = new Map<string, number>();
    const shopeeLinksByVar = new Map<string, number>();
    for (const m of mapsRes.data ?? []) {
      const ch = String(m.channel || '').toLowerCase();
      const comps = Array.isArray(m.components) ? m.components : [];
      for (const c of comps) {
        const vid = c?.variant_id ? String(c.variant_id) : '';
        if (!vid) continue;
        if (ch === 'tiktok') tiktokLinksByVar.set(vid, (tiktokLinksByVar.get(vid) || 0) + 1);
        else if (ch === 'shopee') shopeeLinksByVar.set(vid, (shopeeLinksByVar.get(vid) || 0) + 1);
      }
    }

    const liveProductIds = new Set<string>();
    const archivedProductIds = new Set<string>();
    let liveVariantCount = 0;
    let archivedVariantCount = 0;
    let habisVariantCount = 0;
    let tidakLiveVariantCount = 0;

    const variants = (variantsRes.data ?? []).map((v: Record<string, unknown>) => {
      const prod = v.products as { name: string; category: string; is_active?: boolean | null } | null;
      const vid = String(v.id);
      const pid = String(v.product_id);
      const ttCount = tiktokLinksByVar.get(vid) || 0;
      const shCount = shopeeLinksByVar.get(vid) || 0;
      const media = imgMap.by_variant_id[vid] || imgMap.by_product_id[pid] || null;
      const stockQty = Number(v.stock_qty);
      const liveInfo = classifyVariantLiveStatus({
        variantId: vid,
        productId: pid,
        stockQty,
        productIsActive: prod?.is_active !== false,
        createdAt: v.created_at ? String(v.created_at) : null,
        snapshot: liveSnap,
      });

      if (liveInfo.is_live_marketplace) {
        liveProductIds.add(pid);
        liveVariantCount += 1;
      } else {
        archivedVariantCount += 1;
        if (liveInfo.archive_reason === 'habis') habisVariantCount += 1;
        else tidakLiveVariantCount += 1;
      }
      if (!liveInfo.is_active) archivedProductIds.add(pid);

      return {
        id: v.id,
        product_id: v.product_id,
        sku: v.sku,
        color: v.color,
        size: v.size,
        hpp: Number(v.hpp),
        packing_cost: Number(v.packing_cost ?? 0),
        harga_jual_shopee: Number(v.harga_jual_shopee ?? v.harga_fix ?? 0),
        harga_jual_tiktok: Number(v.harga_jual_tiktok ?? v.harga_fix ?? 0),
        harga_jual_lazada: Number(v.harga_jual_lazada ?? v.harga_fix ?? 0),
        harga_fix: Number(v.harga_fix),
        harga_reseller: Number(v.harga_reseller),
        stock_qty: stockQty,
        min_stock_alert: Number(v.min_stock_alert),
        product_name: prod?.name ?? '-',
        category: prod?.category ?? 'Fashion',
        tiktok_links: ttCount,
        shopee_links: shCount,
        is_active: liveInfo.is_active,
        is_live_marketplace: liveInfo.is_live_marketplace,
        archive_reason: liveInfo.archive_reason,
        tiktok_live_stock: liveInfo.tiktok_live_stock,
        shopee_live_stock: liveInfo.shopee_live_stock,
        image_url: media?.url || null,
        full_image_url: media?.full_url || media?.url || null,
        image_source: media?.source || null,
      };
    });

    return {
      ok: true as const,
      is_demo: false,
      variants,
      fee_settings: feeRes.data?.length ? feeRes.data : DEMO_FEE_SETTINGS,
      photo_stats: imgMap.stats,
      catalog_summary: {
        live_products: liveProductIds.size,
        live_variants: liveVariantCount,
        archived_products: archivedProductIds.size,
        archived_variants: archivedVariantCount,
        habis_variants: habisVariantCount,
        tidak_live_variants: tidakLiveVariantCount,
        last_reconciled_at: liveSnap.updated_at || null,
      },
    };
  });

  if (!computed.ok) {
    return NextResponse.json({ ok: false, error: computed.error }, { status: 500 });
  }
  if (!isOwner) {
    return NextResponse.json({
      ...computed,
      can_see_finance: false,
      variants: computed.variants.map((v) => ({
        ...v,
        hpp: 0,
        packing_cost: 0,
      })),
      fee_settings: [],
    });
  }
  return NextResponse.json({ ...computed, can_see_finance: true });
}

interface VariantInput {
  id?: string;
  sku: string;
  color: string;
  size: string;
  hpp: number;
  packing_cost: number;
  harga_jual_shopee: number;
  harga_jual_tiktok: number;
  harga_jual_lazada: number;
  harga_fix: number;
  harga_reseller: number;
  initial_stock?: number;
  min_stock_alert?: number;
}

export async function POST(req: NextRequest) {
  const auth = await requirePermission('produk');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner';
  invalidateServerCache('produk:');
  invalidateServerCache('stock:');
  invalidateServerCache('operations:');

  let body: {
    product_name?: string;
    category?: string;
    variants?: VariantInput[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload JSON tidak valid.' }, { status: 400 });
  }

  const productName = (body.product_name || '').trim();
  const variantsInput = Array.isArray(body.variants) ? body.variants : [];
  if (!productName || variantsInput.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Nama produk dan minimal 1 varian wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: `Mode Demo: Produk "${productName}" (${variantsInput.length} varian) berhasil disimulasikan.`,
    });
  }

  let productId: string | null = null;
  const escapedProductName = productName.replace(/[%_\\]/g, '\\$&');
  const { data: existingProd } = await supabase
    .from('products')
    .select('id, is_active')
    .ilike('name', escapedProductName)
    .maybeSingle();

  if (existingProd) {
    productId = existingProd.id;
    if (existingProd.is_active === false) {
      await setManualProductArchiveStatus(supabase, [String(existingProd.id)], true);
    }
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

  let createdCount = 0;
  for (const v of variantsInput) {
    const sku = (v.sku || '').trim().toUpperCase();
    if (!sku) continue;

    const { data: newVar, error: varErr } = await supabase
      .from('product_variants')
      .insert({
        product_id: productId,
        sku,
        color: v.color || '-',
        size: v.size || 'All Size',
        hpp: isOwner ? Number(v.hpp || 0) : 0,
        packing_cost: isOwner ? Number(v.packing_cost || 0) : 0,
        harga_jual_shopee: Number(v.harga_jual_shopee || v.harga_fix || 0),
        harga_jual_tiktok: Number(v.harga_jual_tiktok || v.harga_fix || 0),
        harga_jual_lazada: Number(v.harga_jual_lazada || v.harga_fix || 0),
        harga_fix: Number(v.harga_fix || v.harga_jual_shopee || 0),
        harga_reseller: Number(v.harga_reseller || 0),
        stock_qty: 0,
        min_stock_alert: Number(v.min_stock_alert || 5),
      })
      .select('id')
      .single();

    if (varErr || !newVar) {
      return NextResponse.json(
        { ok: false, error: `SKU ${sku}: ${varErr?.message || 'Gagal simpan'}` },
        { status: 400 }
      );
    }

    createdCount += 1;
    const rawInitStock = Number(v.initial_stock || 0);
    const initStock = Number.isFinite(rawInitStock)
      ? Math.max(0, Math.round(rawInitStock))
      : 0;
    if (initStock > 0) {
      const { error: mvErr } = await supabase.from('inventory_movements').insert({
        variant_id: newVar.id,
        movement_type: 'in',
        qty_change: initStock,
        reference_type: 'manual',
        reference_id: 'INITIAL-STOCK',
        notes: 'Stok awal dari Master Produk',
        created_by: auth.user.full_name || auth.user.username || 'dashboard',
      });
      if (mvErr) {
        return NextResponse.json(
          { ok: false, error: `SKU ${sku} tersimpan, namun gagal catat stok awal: ${mvErr.message}` },
          { status: 500 }
        );
      }
    }
  }

  return NextResponse.json({
    ok: true,
    message: `Berhasil menambahkan ${createdCount} varian untuk "${productName}".`,
  });
}

interface BulkRowUpdate {
  variant_id?: string;
  sku?: string;
  hpp?: number;
  packing_cost?: number;
  harga_jual_shopee?: number;
  harga_jual_tiktok?: number;
  harga_jual_lazada?: number;
  harga_fix?: number;
  harga_reseller?: number;
  min_stock_alert?: number;
  category?: string;
}

export async function PATCH(req: NextRequest) {
  const auth = await requirePermission('produk');
  if (auth.errorResponse) return auth.errorResponse;
  const isOwner = auth.user.role === 'owner';
  invalidateServerCache('produk:');
  invalidateServerCache('stock:');
  invalidateServerCache('operations:');

  let body: Partial<VariantInput> & {
    variant_id?: string;
    action?: 'bulk_set' | 'bulk_rows' | 'set_archive_status';
    variant_ids?: string[];
    product_ids?: string[];
    is_active?: boolean;
    fields?: {
      hpp?: number;
      packing_cost?: number;
      harga_jual_shopee?: number;
      harga_jual_tiktok?: number;
      harga_jual_lazada?: number;
      harga_fix?: number;
      harga_reseller?: number;
      min_stock_alert?: number;
    };
    category?: string;
    updates?: BulkRowUpdate[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();

  // MODE 0: Arsipkan / Aktifkan Kembali produk secara manual dari Master Produk
  if (body.action === 'set_archive_status') {
    const targetActive = Boolean(body.is_active);
    let targetProductIds = Array.isArray(body.product_ids)
      ? Array.from(new Set(body.product_ids.filter(Boolean)))
      : [];

    if (!supabase) {
      return NextResponse.json({
        ok: true,
        is_demo: true,
        updated_products: targetProductIds.length || (body.variant_ids?.length ?? 0),
        message: `Mode Demo: Status produk berhasil diubah menjadi ${targetActive ? 'Live' : 'Arsip'}.`,
      });
    }

    if (targetProductIds.length === 0 && Array.isArray(body.variant_ids) && body.variant_ids.length > 0) {
      const vidList = Array.from(new Set(body.variant_ids.filter(Boolean)));
      const foundPids = new Set<string>();
      for (let i = 0; i < vidList.length; i += 200) {
        const { data: rows } = await supabase
          .from('product_variants')
          .select('product_id')
          .in('id', vidList.slice(i, i + 200));
        for (const r of rows ?? []) {
          if (r.product_id) foundPids.add(String(r.product_id));
        }
      }
      targetProductIds = Array.from(foundPids);
    }

    if (targetProductIds.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Pilih minimal 1 produk untuk diarsipkan atau diaktifkan.' },
        { status: 400 }
      );
    }

    const updated = await setManualProductArchiveStatus(supabase, targetProductIds, targetActive);
    await logActivity(auth.user, {
      module: 'produk',
      action: targetActive ? 'unarchive_products' : 'archive_products',
      target_id: `${updated} produk`,
      summary: `${targetActive ? 'Mengaktifkan kembali' : 'Mengarsipkan'} ${updated} produk di Master Produk`,
      metadata: { product_ids: targetProductIds, is_active: targetActive },
    });

    return NextResponse.json({
      ok: true,
      updated_products: updated,
      message: targetActive
        ? `${updated} produk berhasil diaktifkan kembali ke Master Produk Live.`
        : `${updated} produk berhasil dipindahkan ke Arsip OpsHub.`,
    });
  }

  // MODE 1: Edit Massal Seragam (set nilai yang sama ke banyak variant_ids sekaligus)
  if (body.action === 'bulk_set') {
    const ids = Array.isArray(body.variant_ids)
      ? Array.from(new Set(body.variant_ids.filter(Boolean)))
      : [];
    if (ids.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Pilih minimal 1 varian produk untuk diedit massal.' },
        { status: 400 }
      );
    }

    const fields = body.fields ?? {};
    const updatePayload: Record<string, unknown> = {};
    if (isOwner && fields.hpp !== undefined && Number.isFinite(Number(fields.hpp))) {
      updatePayload.hpp = Math.max(0, Number(fields.hpp));
    }
    if (isOwner && fields.packing_cost !== undefined && Number.isFinite(Number(fields.packing_cost))) {
      updatePayload.packing_cost = Math.max(0, Number(fields.packing_cost));
    }
    if (
      fields.harga_jual_shopee !== undefined &&
      Number.isFinite(Number(fields.harga_jual_shopee))
    ) {
      updatePayload.harga_jual_shopee = Math.max(0, Number(fields.harga_jual_shopee));
      if (fields.harga_fix === undefined) {
        updatePayload.harga_fix = Math.max(0, Number(fields.harga_jual_shopee));
      }
    }
    if (
      fields.harga_jual_tiktok !== undefined &&
      Number.isFinite(Number(fields.harga_jual_tiktok))
    ) {
      updatePayload.harga_jual_tiktok = Math.max(0, Number(fields.harga_jual_tiktok));
    }
    if (
      fields.harga_jual_lazada !== undefined &&
      Number.isFinite(Number(fields.harga_jual_lazada))
    ) {
      updatePayload.harga_jual_lazada = Math.max(0, Number(fields.harga_jual_lazada));
    }
    if (fields.harga_fix !== undefined && Number.isFinite(Number(fields.harga_fix))) {
      updatePayload.harga_fix = Math.max(0, Number(fields.harga_fix));
    }
    if (fields.harga_reseller !== undefined && Number.isFinite(Number(fields.harga_reseller))) {
      updatePayload.harga_reseller = Math.max(0, Number(fields.harga_reseller));
    }
    if (
      fields.min_stock_alert !== undefined &&
      Number.isFinite(Number(fields.min_stock_alert))
    ) {
      updatePayload.min_stock_alert = Math.max(0, Math.round(Number(fields.min_stock_alert)));
    }

    const cleanCategory = body.category ? String(body.category).trim() : '';
    if (Object.keys(updatePayload).length === 0 && !cleanCategory) {
      return NextResponse.json(
        { ok: false, error: 'Isi minimal satu kolom yang ingin diubah.' },
        { status: 400 }
      );
    }

    if (!supabase) {
      return NextResponse.json({
        ok: true,
        is_demo: true,
        updated_count: ids.length,
        message: `Mode Demo: ${ids.length} varian berhasil diperbarui massal.`,
      });
    }

    if (Object.keys(updatePayload).length > 0) {
      updatePayload.updated_at = new Date().toISOString();
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const { error } = await supabase
          .from('product_variants')
          .update(updatePayload)
          .in('id', chunk);
        if (error) {
          return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
        }
      }
    }

    if (cleanCategory) {
      const productIds = new Set<string>();
      for (let i = 0; i < ids.length; i += 200) {
        const chunk = ids.slice(i, i + 200);
        const { data: vRows } = await supabase
          .from('product_variants')
          .select('product_id')
          .in('id', chunk);
        for (const r of vRows ?? []) {
          if (r.product_id) productIds.add(String(r.product_id));
        }
      }
      const prodIdList = Array.from(productIds);
      for (let i = 0; i < prodIdList.length; i += 200) {
        const chunk = prodIdList.slice(i, i + 200);
        await supabase
          .from('products')
          .update({ category: cleanCategory })
          .in('id', chunk);
      }
    }

    await logActivity(auth.user, {
      module: 'produk',
      action: 'bulk_set',
      target_id: `${ids.length} SKU`,
      summary: `Edit massal seragam pada ${ids.length} SKU (${[...Object.keys(updatePayload).filter((k) => k !== 'updated_at'), ...(cleanCategory ? ['category'] : [])].join(', ')})`,
      metadata: { count: ids.length, fields: updatePayload, category: cleanCategory || null },
    });

    return NextResponse.json({
      ok: true,
      updated_count: ids.length,
      message: `Edit massal berhasil! ${ids.length} SKU diperbarui.`,
    });
  }

  // MODE 2: Edit Massal Per Baris (dipakai Mode Tabel Inline, Naik/Turun % atau Nominal, & Import Excel Edit Massal)
  if (body.action === 'bulk_rows') {
    const rows = Array.isArray(body.updates) ? body.updates : [];
    if (rows.length === 0) {
      return NextResponse.json(
        { ok: false, error: 'Tidak ada baris perubahan untuk disimpan.' },
        { status: 400 }
      );
    }

    if (!supabase) {
      return NextResponse.json({
        ok: true,
        is_demo: true,
        updated_count: rows.length,
        not_found_skus: [],
        message: `Mode Demo: ${rows.length} SKU berhasil diperbarui.`,
      });
    }

    // Jika ada baris yang hanya mengirim SKU (misal dari import Excel), resolve SKU -> variant_id + product_id secara case-insensitive
    const hasSkusToResolve = rows.some((r) => !r.variant_id && r.sku);
    const skuMap = new Map<string, { id: string; product_id: string }>();
    if (hasSkusToResolve) {
      const allVarsRes = await fetchAllRows<{
        id: string;
        sku: string;
        product_id: string;
      }>((from, to) =>
        supabase
          .from('product_variants')
          .select('id, sku, product_id')
          .order('id', { ascending: true })
          .range(from, to)
      );
      if (allVarsRes.error) {
        return NextResponse.json(
          { ok: false, error: allVarsRes.error.message },
          { status: 500 }
        );
      }
      for (const f of allVarsRes.data) {
        skuMap.set(String(f.sku).trim().toUpperCase(), {
          id: String(f.id),
          product_id: String(f.product_id),
        });
      }
    }

    const nowIso = new Date().toISOString();
    const tasks: Array<{ id: string; payload: Record<string, unknown> }> = [];
    const categoryByProdId = new Map<string, string>();
    const notFoundSkus: string[] = [];

    for (const r of rows) {
      let targetId = r.variant_id || '';
      if (!targetId && r.sku) {
        const hit = skuMap.get(String(r.sku).trim().toUpperCase());
        if (hit) {
          targetId = hit.id;
          if (r.category && r.category.trim()) {
            categoryByProdId.set(hit.product_id, r.category.trim());
          }
        } else {
          notFoundSkus.push(String(r.sku).trim().toUpperCase());
          continue;
        }
      }
      if (!targetId) continue;

      const payload: Record<string, unknown> = { updated_at: nowIso };
      if (isOwner && r.hpp !== undefined && Number.isFinite(Number(r.hpp))) {
        payload.hpp = Math.max(0, Number(r.hpp));
      }
      if (isOwner && r.packing_cost !== undefined && Number.isFinite(Number(r.packing_cost))) {
        payload.packing_cost = Math.max(0, Number(r.packing_cost));
      }
      if (
        r.harga_jual_shopee !== undefined &&
        Number.isFinite(Number(r.harga_jual_shopee))
      ) {
        payload.harga_jual_shopee = Math.max(0, Number(r.harga_jual_shopee));
        if (r.harga_fix === undefined) {
          payload.harga_fix = Math.max(0, Number(r.harga_jual_shopee));
        }
      }
      if (
        r.harga_jual_tiktok !== undefined &&
        Number.isFinite(Number(r.harga_jual_tiktok))
      ) {
        payload.harga_jual_tiktok = Math.max(0, Number(r.harga_jual_tiktok));
      }
      if (
        r.harga_jual_lazada !== undefined &&
        Number.isFinite(Number(r.harga_jual_lazada))
      ) {
        payload.harga_jual_lazada = Math.max(0, Number(r.harga_jual_lazada));
      }
      if (r.harga_fix !== undefined && Number.isFinite(Number(r.harga_fix))) {
        payload.harga_fix = Math.max(0, Number(r.harga_fix));
      }
      if (r.harga_reseller !== undefined && Number.isFinite(Number(r.harga_reseller))) {
        payload.harga_reseller = Math.max(0, Number(r.harga_reseller));
      }
      if (
        r.min_stock_alert !== undefined &&
        Number.isFinite(Number(r.min_stock_alert))
      ) {
        payload.min_stock_alert = Math.max(0, Math.round(Number(r.min_stock_alert)));
      }

      if (Object.keys(payload).length > 1) {
        tasks.push({ id: targetId, payload });
      }
    }

    let updatedCount = 0;
    let failedCount = 0;
    for (let i = 0; i < tasks.length; i += 15) {
      const batch = tasks.slice(i, i + 15);
      const resList = await Promise.all(
        batch.map((t) =>
          supabase.from('product_variants').update(t.payload).eq('id', t.id)
        )
      );
      for (const res of resList) {
        if (res.error) failedCount += 1;
        else updatedCount += 1;
      }
    }

    // Update kategori produk jika ada
    if (categoryByProdId.size > 0) {
      const entries = Array.from(categoryByProdId.entries());
      for (let i = 0; i < entries.length; i += 15) {
        const batch = entries.slice(i, i + 15);
        await Promise.all(
          batch.map(([pid, cat]) =>
            supabase.from('products').update({ category: cat }).eq('id', pid)
          )
        );
      }
    }

    await logActivity(auth.user, {
      module: 'produk',
      action: 'bulk_rows',
      target_id: `${updatedCount} SKU`,
      summary: `Edit massal per-baris / Excel pada ${updatedCount} SKU`,
      metadata: { updated_count: updatedCount, not_found_count: notFoundSkus.length },
    });

    return NextResponse.json({
      ok: true,
      updated_count: updatedCount,
      failed_count: failedCount,
      not_found_skus: notFoundSkus.slice(0, 30),
      message: `Edit massal selesai: ${updatedCount} SKU diperbarui${notFoundSkus.length > 0 ? ` (${notFoundSkus.length} SKU tidak ditemukan di katalog)` : ''}${failedCount > 0 ? ` (${failedCount} gagal)` : ''}.`,
    });
  }

  // MODE 3: Edit 1 varian (kompatibilitas lama)
  if (!body.variant_id) {
    return NextResponse.json({ ok: false, error: 'variant_id wajib diisi.' }, { status: 400 });
  }

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Harga & HPP varian diperbarui.',
    });
  }

  const singlePayload: Record<string, unknown> = {
    harga_jual_shopee: Number(body.harga_jual_shopee || 0),
    harga_jual_tiktok: Number(body.harga_jual_tiktok || 0),
    harga_jual_lazada: Number(body.harga_jual_lazada || 0),
    harga_fix: Number(body.harga_fix || body.harga_jual_shopee || 0),
    harga_reseller: Number(body.harga_reseller || 0),
    updated_at: new Date().toISOString(),
  };
  if (isOwner) {
    singlePayload.hpp = Number(body.hpp || 0);
    singlePayload.packing_cost = Number(body.packing_cost || 0);
  }
  if (body.min_stock_alert !== undefined) {
    singlePayload.min_stock_alert = Math.max(0, Math.round(Number(body.min_stock_alert)));
  }

  const { error } = await supabase
    .from('product_variants')
    .update(singlePayload)
    .eq('id', body.variant_id);

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    message: isOwner
      ? 'Data harga & HPP varian berhasil diperbarui.'
      : 'Data harga varian berhasil diperbarui.',
  });
}
