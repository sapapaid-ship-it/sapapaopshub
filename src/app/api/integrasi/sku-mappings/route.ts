import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import {
  computeBundleAvailableStock,
  computeEffectiveStockForStore,
  isMissingTableError,
  MarketplaceStoreRecord,
  OmnichannelChannel,
  SkuMappingComponent,
  SkuMappingRecord,
} from '@/lib/marketplace-connectors';
import {
  buildOmnichannelSkuIndex,
  MasterVariantForResolver,
  resolveMarketplaceLineItem,
} from '@/lib/omnichannel-sku-resolver';

export const maxDuration = 60;
import { loadProductImagesMap } from '@/lib/product-image-store';

const VALID_CHANNELS: OmnichannelChannel[] = ['shopee', 'tiktok', 'lazada', 'tokopedia'];

export async function GET() {
  const { errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      mappings: [],
      variants: [],
      migration_required: false,
    });
  }

  const result = await getOrComputeCached('integrasi:sku-mappings', 45_000, async () => {
    // Ambil varian master, toko, sku_mappings, dan indeks foto produk secara PARALEL PENUH!
    const [variantRes, storeRes, mapRes, imgMap] = await Promise.all([
      fetchAllRows<{
        id: string;
        product_id: string;
        sku: string;
        color: string;
        size: string;
        stock_qty: number;
        min_stock_alert: number;
        rack_location?: string | null;
        products?: { name?: string } | Array<{ name?: string }> | null;
      }>(
        (from, to) =>
          supabase
            .from('product_variants')
            .select('id, product_id, sku, color, size, stock_qty, min_stock_alert, products(name)')
            .order('sku', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 5000, initialParallel: true }
      ),
      supabase
        .from('marketplace_stores')
        .select('id, store_name, channel, safety_stock_buffer, stock_allocation_pct, max_stock_cap, mode, status'),
      fetchAllRows<SkuMappingRecord>(
        (from, to) =>
          supabase
            .from('sku_mappings')
            .select('*')
            .order('updated_at', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000, initialParallel: true }
      ),
      loadProductImagesMap(supabase),
    ]);

    const variantRows = variantRes.data ?? [];
    const variantStockMap = new Map<string, number>();
    const variantInfoMap = new Map<
      string,
      {
        id: string;
        product_id: string;
        sku: string;
        product_name: string;
        color: string;
        size: string;
        stock_qty: number;
        image_url: string | null;
      }
    >();
    const variants = variantRows.map((v) => {
      const prod = Array.isArray(v.products) ? v.products[0] : v.products;
      const media = imgMap.by_variant_id[v.id] || imgMap.by_product_id[v.product_id] || null;
      const item = {
        id: v.id,
        product_id: v.product_id,
        sku: v.sku,
        product_name: prod?.name || v.sku,
        color: v.color || '-',
        size: v.size || '-',
        stock_qty: Number(v.stock_qty || 0),
        image_url: media?.url || null,
      };
      variantStockMap.set(v.id, item.stock_qty);
      variantInfoMap.set(v.id, item);
      return item;
    });

    if (storeRes.error && isMissingTableError(storeRes.error)) {
      return {
        status: 200,
        body: {
          ok: true,
          mappings: [],
          variants,
          migration_required: true,
          migration_file: 'migration_omnichannel_v4.sql',
        },
      };
    }

    const storeMap = new Map<string, Partial<MarketplaceStoreRecord>>();
    for (const st of (storeRes.data ?? []) as Partial<MarketplaceStoreRecord>[]) {
      if (st.id) storeMap.set(st.id, st);
    }

    if (mapRes.error) {
      if (isMissingTableError(mapRes.error)) {
        return {
          status: 200,
          body: {
            ok: true,
            mappings: [],
            variants,
            migration_required: true,
            migration_file: 'migration_omnichannel_v4.sql',
          },
        };
      }
      return { status: 500, body: { ok: false, error: mapRes.error.message } };
    }

    const enriched = (mapRes.data ?? []).map((m) => {
      const comps = Array.isArray(m.components) ? m.components : [];
      const hydratedComponents = comps.map((c) => {
        const v = variantInfoMap.get(c.variant_id);
        return {
          variant_id: c.variant_id,
          sku: v?.sku || c.sku,
          product_name: v?.product_name || c.product_name || c.sku,
          qty: Math.max(1, Number(c.qty || 1)),
          current_stock: v?.stock_qty ?? 0,
          image_url: v?.image_url || null,
        };
      });
      const chLower = String(m.channel || '').toLowerCase();
      const mpMedia =
        (m.marketplace_model_id && imgMap.by_mp_model[`${chLower}:${m.marketplace_model_id}`]) ||
        (m.marketplace_item_id && imgMap.by_mp_item[`${chLower}:${m.marketplace_item_id}`]) ||
        null;
      const rawAvailable = computeBundleAvailableStock(comps, variantStockMap);
      const store = m.store_id ? storeMap.get(m.store_id) : undefined;
      const effectiveSafety =
        m.safety_stock_override !== null && m.safety_stock_override !== undefined
          ? Number(m.safety_stock_override)
          : Number(store?.safety_stock_buffer ?? 2);
      const effectivePct = Number(store?.stock_allocation_pct ?? 100);
      const computedPushStock = computeEffectiveStockForStore({
        warehouseStock: rawAvailable,
        safetyBuffer: effectiveSafety,
        allocationPct: effectivePct,
        maxCap: store?.max_stock_cap ?? null,
      });

      return {
        ...m,
        store_name: store?.store_name || 'Semua Toko di Channel Ini',
        marketplace_image_url: mpMedia?.url || null,
        marketplace_full_image_url: mpMedia?.full_url || mpMedia?.url || null,
        components: hydratedComponents,
        raw_available_stock: rawAvailable,
        computed_push_stock: computedPushStock,
        applied_safety_buffer: effectiveSafety,
        applied_allocation_pct: effectivePct,
      };
    });

    return {
      status: 200,
      body: {
        ok: true,
        mappings: enriched,
        variants,
        migration_required: false,
      },
    };
  });

  return NextResponse.json(result.body, { status: result.status });
}

export async function POST(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;

  // Mode Auto-Map 1:1 untuk semua Master SKU ke channel/toko tertentu
  if (body.action === 'auto_map_catalog') {
    const channel = String(body.channel || 'shopee').toLowerCase() as OmnichannelChannel;
    const storeId = String(body.store_id || '').trim() || null;
    if (!VALID_CHANNELS.includes(channel)) {
      return NextResponse.json({ ok: false, error: 'Channel tidak valid.' }, { status: 400 });
    }

    const { data: variantRows } = await fetchAllRows<{
      id: string;
      sku: string;
      products?: { name?: string } | Array<{ name?: string }> | null;
    }>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, sku, products(name)')
        .range(from, to)
    );

    const { data: existingMaps, error: exErr } = await fetchAllRows<{
      marketplace_sku: string;
      store_id: string | null;
      channel: string;
    }>((from, to) =>
      supabase
        .from('sku_mappings')
        .select('marketplace_sku, store_id, channel')
        .eq('channel', channel)
        .range(from, to)
    );

    if (exErr) {
      if (isMissingTableError(exErr)) {
        return NextResponse.json(
          {
            ok: false,
            migration_required: true,
            error: 'Jalankan migration_omnichannel_v4.sql terlebih dahulu di Supabase.',
          },
          { status: 503 }
        );
      }
      return NextResponse.json({ ok: false, error: exErr.message }, { status: 500 });
    }

    const existingSet = new Set(
      (existingMaps ?? []).map(
        (m: { marketplace_sku: string; store_id: string | null }) =>
          `${m.store_id || 'ALL'}|${m.marketplace_sku.toUpperCase()}`
      )
    );

    const toInsert = variantRows
      .filter((v) => !existingSet.has(`${storeId || 'ALL'}|${v.sku.toUpperCase()}`))
      .map((v) => {
        const prod = Array.isArray(v.products) ? v.products[0] : v.products;
        return {
          store_id: storeId,
          channel,
          marketplace_sku: v.sku.toUpperCase(),
          marketplace_product_name: prod?.name || v.sku,
          mapping_type: 'single',
          components: [
            {
              variant_id: v.id,
              sku: v.sku,
              product_name: prod?.name || v.sku,
              qty: 1,
            },
          ],
          sync_enabled: true,
        };
      });

    let inserted = 0;
    for (let i = 0; i < toInsert.length; i += 200) {
      const chunk = toInsert.slice(i, i + 200);
      const { error: insErr } = await supabase.from('sku_mappings').insert(chunk);
      if (insErr) {
        return NextResponse.json({ ok: false, error: insErr.message }, { status: 500 });
      }
      inserted += chunk.length;
    }

    await logActivity(user, {
      module: 'integrasi',
      action: 'auto_map_sku',
      summary: `Auto-mapping ${inserted} Master SKU ke channel ${channel.toUpperCase()}`,
    });
    invalidateServerCache('integrasi:sku-mappings');
    invalidateServerCache('produk:');

    return NextResponse.json({
      ok: true,
      inserted,
      skipped: variantRows.length - inserted,
      message: `${inserted} SKU berhasil dipetakan otomatis (${variantRows.length - inserted} sudah ada).`,
    });
  }

  // Mode Backfill / Hitung Ulang HPP Order Marketplace yang masih total_hpp = 0 atau variant_id kosong
  if (body.action === 'recalculate_hpp') {
    const channelRaw = String(body.channel || 'all').toLowerCase();
    const channelFilter: 'tiktok' | 'shopee' | 'all' =
      channelRaw === 'tiktok' || channelRaw === 'shopee' ? channelRaw : 'all';

    const [{ data: variantRows }, { data: mapRows }] = await Promise.all([
      fetchAllRows<MasterVariantForResolver>((from, to) =>
        supabase
          .from('product_variants')
          .select('id, sku, color, size, hpp, harga_jual_tiktok, harga_jual_shopee, harga_fix, products(name)')
          .range(from, to)
      ),
      fetchAllRows<SkuMappingRecord>((from, to) =>
        supabase.from('sku_mappings').select('*').range(from, to)
      ),
    ]);

    const tiktokIndex = buildOmnichannelSkuIndex(
      variantRows,
      ((mapRows ?? []) as SkuMappingRecord[]).filter((m) => m.channel === 'tiktok'),
      null
    );
    const shopeeIndex = buildOmnichannelSkuIndex(
      variantRows,
      ((mapRows ?? []) as SkuMappingRecord[]).filter((m) => m.channel === 'shopee'),
      null
    );

    const targetChannels = channelFilter === 'all' ? ['tiktok', 'shopee'] : [channelFilter];
    const { data: zeroOrders } = await fetchAllRows<{
      id: string;
      channel: string;
      total_hpp: number;
    }>((from, to) =>
      supabase
        .from('orders')
        .select('id, channel, total_hpp')
        .in('channel', targetChannels)
        .eq('total_hpp', 0)
        .order('created_at', { ascending: false })
        .range(from, to)
    );

    const ordersToCheck = zeroOrders.slice(0, 1500);
    if (ordersToCheck.length === 0) {
      return NextResponse.json({
        ok: true,
        orders_updated: 0,
        items_updated: 0,
        message: 'Semua order marketplace sudah memiliki HPP terisi.',
      });
    }

    const orderChannelMap = new Map<string, 'tiktok' | 'shopee'>();
    for (const o of ordersToCheck) {
      orderChannelMap.set(o.id, o.channel === 'shopee' ? 'shopee' : 'tiktok');
    }

    const allItems: Array<{
      id: string;
      order_id: string;
      sku: string;
      product_name: string | null;
      qty: number;
      variant_id: string | null;
      unit_hpp: number;
    }> = [];
    const orderIds = ordersToCheck.map((o) => o.id);
    for (let i = 0; i < orderIds.length; i += 100) {
      const { data: itemChunk } = await supabase
        .from('order_items')
        .select('id, order_id, sku, product_name, qty, variant_id, unit_hpp')
        .in('order_id', orderIds.slice(i, i + 100));
      if (itemChunk) allItems.push(...itemChunk);
    }

    const itemUpdates: Array<{ id: string; variant_id: string | null; sku: string; unit_hpp: number }> = [];
    const orderHppAccum = new Map<string, number>();

    for (const it of allItems) {
      const ch = orderChannelMap.get(it.order_id) || 'tiktok';
      const idx = ch === 'shopee' ? shopeeIndex : tiktokIndex;

      let nextVariantId = it.variant_id;
      let nextSku = it.sku;
      let nextHpp = Number(it.unit_hpp || 0);

      if (!nextVariantId || nextHpp <= 0) {
        const tailMatch = String(it.product_name || '').match(/\s-\s([^-]+)$/);
        const skuName = tailMatch ? tailMatch[1].trim() : '';
        const titleHead = tailMatch
          ? String(it.product_name).slice(0, tailMatch.index).trim()
          : String(it.product_name || '');
        const [resolved] = resolveMarketplaceLineItem({
          sellerSku: it.sku,
          skuName,
          productTitle: titleHead,
          channel: ch,
          index: idx,
        });
        if (resolved && resolved.variant_id) {
          nextVariantId = resolved.variant_id;
          nextSku = resolved.sku;
          nextHpp = resolved.unit_hpp;
          itemUpdates.push({
            id: it.id,
            variant_id: nextVariantId,
            sku: nextSku,
            unit_hpp: nextHpp,
          });
        }
      }

      const prevSum = orderHppAccum.get(it.order_id) || 0;
      orderHppAccum.set(it.order_id, prevSum + nextHpp * Math.max(1, Number(it.qty || 1)));
    }

    for (let i = 0; i < itemUpdates.length; i += 25) {
      const batch = itemUpdates.slice(i, i + 25);
      await Promise.all(
        batch.map((u) =>
          supabase
            .from('order_items')
            .update({ variant_id: u.variant_id, sku: u.sku, unit_hpp: u.unit_hpp })
            .eq('id', u.id)
        )
      );
    }

    const orderUpdates = Array.from(orderHppAccum.entries()).filter(([, hpp]) => hpp > 0);
    for (let i = 0; i < orderUpdates.length; i += 25) {
      const batch = orderUpdates.slice(i, i + 25);
      await Promise.all(
        batch.map(([oid, totalHpp]) =>
          supabase.from('orders').update({ total_hpp: totalHpp }).eq('id', oid)
        )
      );
    }

    await logActivity(user, {
      module: 'integrasi',
      action: 'recalculate_hpp',
      summary: `Hitung ulang HPP otomatis: ${orderUpdates.length} order & ${itemUpdates.length} item tertaut ke Master Katalog`,
    });

    return NextResponse.json({
      ok: true,
      orders_updated: orderUpdates.length,
      items_updated: itemUpdates.length,
      message: `HPP otomatis diperbarui untuk ${orderUpdates.length} order (${itemUpdates.length} item SKU tertaut ke Master Katalog).`,
    });
  }

  // Create single / bundle mapping manual
  const channel = String(body.channel || '').trim().toLowerCase() as OmnichannelChannel;
  const marketplaceSku = String(body.marketplace_sku || '').trim().toUpperCase();
  const mappingType = body.mapping_type === 'bundle' ? 'bundle' : 'single';
  const rawComponents = Array.isArray(body.components)
    ? (body.components as SkuMappingComponent[])
    : [];

  if (!VALID_CHANNELS.includes(channel)) {
    return NextResponse.json({ ok: false, error: 'Channel tidak valid.' }, { status: 400 });
  }
  if (!marketplaceSku) {
    return NextResponse.json({ ok: false, error: 'SKU Marketplace wajib diisi.' }, { status: 400 });
  }
  if (rawComponents.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Pilih minimal 1 komponen Master SKU.' },
      { status: 400 }
    );
  }

  const cleanComponents = rawComponents
    .filter((c) => c.variant_id && c.sku)
    .map((c) => ({
      variant_id: String(c.variant_id),
      sku: String(c.sku).trim(),
      product_name: c.product_name ? String(c.product_name) : undefined,
      qty: Math.max(1, Math.floor(Number(c.qty || 1))),
    }));

  if (cleanComponents.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Komponen Master SKU tidak valid.' },
      { status: 400 }
    );
  }

  const safetyOverride =
    body.safety_stock_override !== undefined &&
    body.safety_stock_override !== null &&
    String(body.safety_stock_override).trim() !== ''
      ? Math.max(0, Math.floor(Number(body.safety_stock_override)))
      : null;

  const { data, error } = await supabase
    .from('sku_mappings')
    .insert({
      store_id: String(body.store_id || '').trim() || null,
      channel,
      marketplace_sku: marketplaceSku,
      marketplace_item_id: String(body.marketplace_item_id || '').trim() || null,
      marketplace_model_id: String(body.marketplace_model_id || '').trim() || null,
      marketplace_product_name: String(body.marketplace_product_name || '').trim() || null,
      mapping_type: cleanComponents.length > 1 || cleanComponents[0].qty > 1 ? 'bundle' : mappingType,
      components: cleanComponents,
      safety_stock_override: safetyOverride,
      sync_enabled: body.sync_enabled !== false,
      notes: String(body.notes || '').trim() || null,
      updated_at: new Date().toISOString(),
    })
    .select('*')
    .single();

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(user, {
    module: 'integrasi',
    action: 'create_sku_mapping',
    target_id: data.id,
    summary: `Memetakan ${marketplaceSku} (${channel.toUpperCase()}, ${data.mapping_type}) -> ${cleanComponents.map((c) => `${c.qty}x ${c.sku}`).join(' + ')}`,
  });
  invalidateServerCache('integrasi:sku-mappings');
  invalidateServerCache('produk:');

  return NextResponse.json({ ok: true, mapping: data });
}

export async function PATCH(req: NextRequest) {
  const { errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const id = String(body.id || '').trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: 'ID mapping wajib diisi.' }, { status: 400 });
  }

  const patch: Record<string, unknown> = { updated_at: new Date().toISOString() };
  if (body.sync_enabled !== undefined) patch.sync_enabled = Boolean(body.sync_enabled);
  if (body.marketplace_item_id !== undefined) {
    patch.marketplace_item_id = String(body.marketplace_item_id || '').trim() || null;
  }
  if (body.marketplace_model_id !== undefined) {
    patch.marketplace_model_id = String(body.marketplace_model_id || '').trim() || null;
  }
  if (body.safety_stock_override !== undefined) {
    patch.safety_stock_override =
      body.safety_stock_override === null || String(body.safety_stock_override).trim() === ''
        ? null
        : Math.max(0, Math.floor(Number(body.safety_stock_override) || 0));
  }

  const { data, error } = await supabase
    .from('sku_mappings')
    .update(patch)
    .eq('id', id)
    .select('*')
    .single();

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
  invalidateServerCache('integrasi:sku-mappings');
  invalidateServerCache('produk:');

  return NextResponse.json({ ok: true, mapping: data });
}

export async function DELETE(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('integrasi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const id = req.nextUrl.searchParams.get('id')?.trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: 'Parameter id wajib diisi.' }, { status: 400 });
  }

  const { error } = await supabase.from('sku_mappings').delete().eq('id', id);
  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(user, {
    module: 'integrasi',
    action: 'delete_sku_mapping',
    target_id: id,
    summary: `Menghapus SKU mapping ID ${id}`,
  });
  invalidateServerCache('integrasi:sku-mappings');
  invalidateServerCache('produk:');

  return NextResponse.json({ ok: true });
}
