import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { getSessionUser } from '@/lib/auth';
import { getRoleInfo } from '@/lib/permissions';
import { logActivity } from '@/lib/activity-logger';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { loadCombinedDirectMpCatalog } from '@/lib/marketplace-direct-catalog';
import { loadProductImagesMap } from '@/lib/product-image-store';
import type { SkuMappingComponent, SkuMappingRecord } from '@/lib/marketplace-connectors';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

async function requireMatcherAccess(write: boolean) {
  const user = await getSessionUser();
  if (!user) {
    return {
      user: null,
      canWrite: false,
      errorResponse: NextResponse.json(
        { ok: false, error: 'Unauthorized: Silakan login terlebih dahulu.' },
        { status: 401 }
      ),
    };
  }
  if (user.role === 'owner') {
    return { user, canWrite: true, errorResponse: null };
  }
  const roleInfo = await getRoleInfo(user.role);
  const hasReadAccess =
    roleInfo.permissions.includes('produk') || roleInfo.permissions.includes('integrasi');
  if (!hasReadAccess) {
    return {
      user: null,
      canWrite: false,
      errorResponse: NextResponse.json(
        { ok: false, error: 'Forbidden: Role Anda tidak memiliki izin pencocokan produk.' },
        { status: 403 }
      ),
    };
  }
  const canWrite = user.role !== 'viewer';
  if (write && !canWrite) {
    return {
      user: null,
      canWrite: false,
      errorResponse: NextResponse.json(
        { ok: false, error: 'Forbidden: Akun Viewer hanya memiliki akses baca-saja.' },
        { status: 403 }
      ),
    };
  }
  return { user, canWrite, errorResponse: null };
}

interface MpLinkPayload {
  channel: 'tiktok' | 'shopee';
  store_id?: string | null;
  item_id?: string | null;
  model_id?: string | null;
  seller_sku: string;
  product_name?: string | null;
  variant_name?: string | null;
  qty?: number;
}

function isManualMappingNote(notes?: string | null): boolean {
  return String(notes || '').toLowerCase().includes('cocok manual');
}

function buildDistinctMarketplaceSku(params: {
  channel: 'tiktok' | 'shopee';
  sellerSku?: string | null;
  variantName?: string | null;
  itemId?: string | null;
  modelId?: string | null;
}): string {
  const base = String(params.sellerSku || '').trim().toUpperCase();
  const rawVar = String(params.variantName || '').trim();
  const cleanVar = rawVar && rawVar !== '-' && rawVar.toLowerCase() !== 'standard' ? rawVar : '';
  if (base) {
    if (cleanVar && !base.includes(cleanVar.toUpperCase())) {
      return `${base} (${cleanVar})`.slice(0, 120);
    }
    return base.slice(0, 120);
  }
  return `${params.channel.toUpperCase()}-${params.itemId || ''}-${params.modelId || ''}`
    .replace(/-+$/, '')
    .slice(0, 120);
}

export async function GET() {
  const auth = await requireMatcherAccess(false);
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      can_write: auth.canWrite,
      master_variants: [],
      tiktok_items: [],
      shopee_items: [],
      mappings: [],
      stores: [],
      summary: {
        master_total: 0,
        master_matched_both: 0,
        master_matched_tt: 0,
        master_matched_shp: 0,
        master_unmatched: 0,
        tiktok_total: 0,
        tiktok_mapped: 0,
        tiktok_unmapped: 0,
        shopee_total: 0,
        shopee_mapped: 0,
        shopee_unmapped: 0,
        total_mappings: 0,
        manual_mappings_count: 0,
        auto_mappings_count: 0,
      },
    });
  }

  const cachedPayload = await getOrComputeCached('produk:manual-match:v1', 45_000, async () => {
    const [variantRes, mapRes, mpCatalog, storeRes, imgMap] = await Promise.all([
    fetchAllRows<{
      id: string;
      product_id: string;
      sku: string;
      color: string | null;
      size: string | null;
      stock_qty: number | null;
      rack_location?: string | null;
      products?: { name?: string; category?: string } | Array<{ name?: string; category?: string }> | null;
    }>(
      (from, to) =>
        supabase
          .from('product_variants')
          .select('id, product_id, sku, color, size, stock_qty, products(name, category)')
          .order('sku', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 5000, initialParallel: true }
    ),
    fetchAllRows<SkuMappingRecord>(
      (from, to) =>
        supabase
          .from('sku_mappings')
          .select('*')
          .in('channel', ['tiktok', 'shopee'])
          .order('updated_at', { ascending: false })
          .order('id', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000, initialParallel: true }
    ),
    loadCombinedDirectMpCatalog(supabase),
    supabase
      .from('marketplace_stores')
      .select('id, store_name, channel, status')
      .in('channel', ['tiktok', 'shopee']),
    loadProductImagesMap(supabase),
  ]);

  const mappings = (mapRes.data ?? []) as SkuMappingRecord[];
  const variantInfoMap = new Map<
    string,
    {
      id: string;
      product_id: string;
      sku: string;
      product_name: string;
      category: string;
      color: string;
      size: string;
      stock_qty: number;
      image_url: string | null;
    }
  >();

  for (const v of variantRes.data ?? []) {
    const prod = Array.isArray(v.products) ? v.products[0] : v.products;
    const media = imgMap.by_variant_id[v.id] || imgMap.by_product_id[v.product_id] || null;
    variantInfoMap.set(v.id, {
      id: v.id,
      product_id: v.product_id,
      sku: String(v.sku || ''),
      product_name: String(prod?.name || v.sku || ''),
      category: String(prod?.category || 'Umum'),
      color: String(v.color || '-'),
      size: String(v.size || '-'),
      stock_qty: Number(v.stock_qty || 0),
      image_url: media?.url || null,
    });
  }

  // Hitung frekuensi seller_sku per channel di katalog langsung marketplace.
  // Banyak produk memakai seller_sku induk yang sama untuk banyak warna/ukuran (mis. "PITA", "COLUNA", "CHINNES JAKET CROP").
  // Karena itu, pencocokan per varian WAJIB ketat memakai `(channel, item_id, model_id)` dan TIDAK BOLEH bocor ke varian lain!
  const catalogSkuFreq = new Map<string, number>();
  for (const it of mpCatalog.items) {
    const skuUp = String(it.seller_sku || '').trim().toUpperCase();
    if (!skuUp) continue;
    const key = `${it.channel}:${skuUp}`;
    catalogSkuFreq.set(key, (catalogSkuFreq.get(key) ?? 0) + 1);
  }

  // Indeks sku_mappings untuk pencocokan ketat ke katalog TikTok/Shopee & ke Master Varian
  const mapByChannelModel = new Map<string, SkuMappingRecord>();
  const mapByChannelLegacySku = new Map<string, SkuMappingRecord>();
  const linksByVariantId = new Map<
    string,
    {
      tiktok: Array<{
        mapping_id: string;
        marketplace_sku: string;
        marketplace_product_name: string | null;
        marketplace_item_id: string | null;
        marketplace_model_id: string | null;
        qty: number;
        notes: string | null;
        match_source: 'manual' | 'auto';
      }>;
      shopee: Array<{
        mapping_id: string;
        marketplace_sku: string;
        marketplace_product_name: string | null;
        marketplace_item_id: string | null;
        marketplace_model_id: string | null;
        qty: number;
        notes: string | null;
        match_source: 'manual' | 'auto';
      }>;
    }
  >();

  const enrichedMappings = mappings.map((m) => {
    const ch = String(m.channel || '').toLowerCase();
    const itemId = String(m.marketplace_item_id || '').trim();
    const modelId = String(m.marketplace_model_id || '').trim();
    const skuUp = String(m.marketplace_sku || '').trim().toUpperCase();
    const matchSource: 'manual' | 'auto' = isManualMappingNote(m.notes) ? 'manual' : 'auto';
    const isSmartAlias = String(m.notes || '').toLowerCase().includes('smart alias');

    if (itemId && modelId) {
      const modelKey = `${ch}:${itemId}:${modelId}`;
      const prev = mapByChannelModel.get(modelKey);
      // Prioritaskan hasil Cocok Manual Admin bila ada lebih dari satu baris untuk item+model yang sama
      if (!prev || (matchSource === 'manual' && !isManualMappingNote(prev.notes))) {
        mapByChannelModel.set(modelKey, m);
      }
    } else if (skuUp && !isSmartAlias && !mapByChannelLegacySku.has(`${ch}:${skuUp}`)) {
      // Hanya simpan mapping legacy tanpa model_id (dan bukan Smart Alias generik)
      mapByChannelLegacySku.set(`${ch}:${skuUp}`, m);
    }

    const comps = Array.isArray(m.components) ? m.components : [];
    const hydratedComps = comps.map((c) => {
      const vi = variantInfoMap.get(c.variant_id);
      if (ch === 'tiktok' || ch === 'shopee') {
        const bucket = linksByVariantId.get(c.variant_id) ?? { tiktok: [], shopee: [] };
        bucket[ch].push({
          mapping_id: m.id,
          marketplace_sku: m.marketplace_sku,
          marketplace_product_name: m.marketplace_product_name || null,
          marketplace_item_id: m.marketplace_item_id || null,
          marketplace_model_id: m.marketplace_model_id || null,
          qty: Math.max(1, Number(c.qty || 1)),
          notes: m.notes || null,
          match_source: matchSource,
        });
        linksByVariantId.set(c.variant_id, bucket);
      }
      return {
        variant_id: c.variant_id,
        sku: vi?.sku || c.sku,
        product_name: vi?.product_name || c.product_name || c.sku,
        color: vi?.color || '-',
        size: vi?.size || '-',
        qty: Math.max(1, Number(c.qty || 1)),
      };
    });

    return {
      id: m.id,
      channel: ch,
      store_id: m.store_id,
      marketplace_sku: m.marketplace_sku,
      marketplace_item_id: m.marketplace_item_id,
      marketplace_model_id: m.marketplace_model_id,
      marketplace_product_name: m.marketplace_product_name,
      mapping_type: m.mapping_type,
      sync_enabled: m.sync_enabled,
      notes: m.notes,
      match_source: matchSource,
      last_pushed_at: m.last_pushed_at || null,
      updated_at: m.updated_at,
      components: hydratedComps,
    };
  });

  const enrichMpItem = (it: (typeof mpCatalog.items)[number]) => {
    const ch = it.channel;
    const itemId = String(it.item_id || '').trim();
    const modelId = String(it.model_id || '').trim();
    const skuUp = String(it.seller_sku || '').trim().toUpperCase();
    const skuFreq = skuUp ? (catalogSkuFreq.get(`${ch}:${skuUp}`) ?? 0) : 0;
    // Ketat: cocokkan berdasarkan exact (channel, item_id, model_id).
    // Fallback legacy SKU hanya diizinkan bila seller_sku 100% unik (hanya 1 varian di seluruh katalog channel tersebut)
    // dan baris mapping tidak memiliki model_id milik varian lain!
    const matched =
      (itemId && modelId ? mapByChannelModel.get(`${ch}:${itemId}:${modelId}`) : undefined) ||
      (skuUp && skuFreq === 1 ? mapByChannelLegacySku.get(`${ch}:${skuUp}`) : undefined) ||
      null;
    const comps = matched && Array.isArray(matched.components) ? matched.components : [];
    const matchSource: 'manual' | 'auto' | null = matched
      ? isManualMappingNote(matched.notes)
        ? 'manual'
        : 'auto'
      : null;
    return {
      id: it.id,
      channel: ch,
      store_id: it.store_id,
      store_name: it.store_name,
      item_id: itemId,
      model_id: modelId,
      product_name: it.product_name,
      variant_name: it.variant_name,
      seller_sku: it.seller_sku || `${it.product_name} - ${it.variant_name}`.slice(0, 60),
      color: it.color,
      size: it.size,
      stock_qty: Number(it.stock_qty || 0),
      price: Number(it.price || 0),
      image_url: it.image_url,
      is_live_marketplace: Boolean(it.is_live_marketplace),
      mapped: Boolean(matched),
      mapping_id: matched?.id || null,
      match_source: matchSource,
      mapping_notes: matched?.notes || null,
      mapped_to: comps.map((c) => {
        const vi = variantInfoMap.get(c.variant_id);
        return {
          variant_id: c.variant_id,
          sku: vi?.sku || c.sku,
          product_name: vi?.product_name || c.product_name || c.sku,
          qty: Math.max(1, Number(c.qty || 1)),
        };
      }),
    };
  };

  const tiktokItems = mpCatalog.items.filter((x) => x.channel === 'tiktok').map(enrichMpItem);
  const shopeeItems = mpCatalog.items.filter((x) => x.channel === 'shopee').map(enrichMpItem);

  const masterVariants = Array.from(variantInfoMap.values()).map((v) => {
    const links = linksByVariantId.get(v.id) ?? { tiktok: [], shopee: [] };
    return {
      ...v,
      tiktok_links: links.tiktok,
      shopee_links: links.shopee,
    };
  });

  const masterMatchedTt = masterVariants.filter((m) => m.tiktok_links.length > 0).length;
  const masterMatchedShp = masterVariants.filter((m) => m.shopee_links.length > 0).length;
  const masterMatchedBoth = masterVariants.filter(
    (m) => m.tiktok_links.length > 0 && m.shopee_links.length > 0
  ).length;
  const masterUnmatched = masterVariants.filter(
    (m) => m.tiktok_links.length === 0 && m.shopee_links.length === 0
  ).length;

    const ttMapped = tiktokItems.filter((x) => x.mapped).length;
    const shpMapped = shopeeItems.filter((x) => x.mapped).length;
    const manualMappingsCount = enrichedMappings.filter((m) => m.match_source === 'manual').length;
    const autoMappingsCount = enrichedMappings.length - manualMappingsCount;

    return {
      master_variants: masterVariants,
      tiktok_items: tiktokItems,
      shopee_items: shopeeItems,
      mappings: enrichedMappings,
      stores: storeRes.data ?? [],
      summary: {
        master_total: masterVariants.length,
        master_matched_both: masterMatchedBoth,
        master_matched_tt: masterMatchedTt,
        master_matched_shp: masterMatchedShp,
        master_unmatched: masterUnmatched,
        tiktok_total: tiktokItems.length,
        tiktok_mapped: ttMapped,
        tiktok_unmapped: tiktokItems.length - ttMapped,
        shopee_total: shopeeItems.length,
        shopee_mapped: shpMapped,
        shopee_unmapped: shopeeItems.length - shpMapped,
        total_mappings: enrichedMappings.length,
        manual_mappings_count: manualMappingsCount,
        auto_mappings_count: autoMappingsCount,
      },
    };
  });

  return NextResponse.json(
    {
      ok: true,
      can_write: auth.canWrite,
      ...cachedPayload,
    },
    { headers: { 'Cache-Control': 'private, max-age=10, stale-while-revalidate=30', Vary: 'Cookie' } }
  );
}

export async function POST(req: NextRequest) {
  const auth = await requireMatcherAccess(true);
  if (auth.errorResponse) return auth.errorResponse;
  const user = auth.user!;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || 'link_triple');

  let targetVariantId = String(body.master_variant_id || '').trim();
  let targetVariantSku = '';
  let targetProductName = '';

  // Opsi 1: Buat Master Produk + Varian baru sekaligus cocokkan ke TikTok & Shopee
  if (action === 'create_master_and_link') {
    const newName = String(body.product_name || '').trim();
    const newSku = String(body.sku || '').trim().toUpperCase();
    const newColor = String(body.color || '-').trim() || '-';
    const newSize = String(body.size || 'ALL SIZE').trim() || 'ALL SIZE';
    const newStock = Math.max(0, Math.floor(Number(body.stock_qty || 0)));
    const newCategory = String(body.category || 'Umum').trim() || 'Umum';

    if (!newName || !newSku) {
      return NextResponse.json(
        { ok: false, error: 'Nama produk dan SKU Master baru wajib diisi.' },
        { status: 400 }
      );
    }

    // Cek apakah SKU sudah ada
    const { data: exVar } = await supabase
      .from('product_variants')
      .select('id, sku, products(name)')
      .ilike('sku', newSku)
      .limit(1)
      .maybeSingle();

    if (exVar) {
      targetVariantId = String(exVar.id);
      targetVariantSku = String(exVar.sku);
      const pObj = Array.isArray(exVar.products) ? exVar.products[0] : exVar.products;
      targetProductName = String((pObj as { name?: string } | null)?.name || newName);
    } else {
      // Cari atau buat parent `products`
      const { data: exProd } = await supabase
        .from('products')
        .select('id, name')
        .ilike('name', newName)
        .limit(1)
        .maybeSingle();

      let productId = exProd?.id ? String(exProd.id) : '';
      if (!productId) {
        const { data: insProd, error: pErr } = await supabase
          .from('products')
          .insert({ name: newName, category: newCategory })
          .select('id, name')
          .single();
        if (pErr || !insProd) {
          return NextResponse.json(
            { ok: false, error: pErr?.message || 'Gagal membuat master produk baru.' },
            { status: 500 }
          );
        }
        productId = String(insProd.id);
      }

      const { data: insVar, error: vErr } = await supabase
        .from('product_variants')
        .insert({
          product_id: productId,
          sku: newSku,
          color: newColor,
          size: newSize,
          stock_qty: newStock,
          min_stock_alert: 5,
          hpp: 0,
          harga_fix: 0,
          harga_reseller: 0,
        })
        .select('id, sku')
        .single();
      if (vErr || !insVar) {
        return NextResponse.json(
          { ok: false, error: vErr?.message || 'Gagal membuat varian master baru.' },
          { status: 500 }
        );
      }
      targetVariantId = String(insVar.id);
      targetVariantSku = String(insVar.sku);
      targetProductName = newName;
    }
  } else {
    if (!targetVariantId) {
      return NextResponse.json(
        { ok: false, error: 'Pilih 1 Varian Master terlebih dahulu.' },
        { status: 400 }
      );
    }
    const { data: vRow, error: vErr } = await supabase
      .from('product_variants')
      .select('id, sku, products(name)')
      .eq('id', targetVariantId)
      .maybeSingle();
    if (vErr || !vRow) {
      return NextResponse.json(
        { ok: false, error: 'Varian Master tidak ditemukan di database.' },
        { status: 404 }
      );
    }
    targetVariantSku = String(vRow.sku);
    const pObj = Array.isArray(vRow.products) ? vRow.products[0] : vRow.products;
    targetProductName = String((pObj as { name?: string } | null)?.name || targetVariantSku);
  }

  const rawLinks = Array.isArray(body.links) ? (body.links as MpLinkPayload[]) : [];
  if (rawLinks.length === 0 && action !== 'create_master_and_link') {
    return NextResponse.json(
      { ok: false, error: 'Pilih minimal 1 produk TikTok Shop atau Shopee untuk dicocokkan.' },
      { status: 400 }
    );
  }

  const { data: existingMaps } = await fetchAllRows<SkuMappingRecord>(
    (from, to) =>
      supabase
        .from('sku_mappings')
        .select('*')
        .in('channel', ['tiktok', 'shopee'])
        .range(from, to),
    { pageSize: 1000, maxRows: 10000 }
  );

  const nowIso = new Date().toISOString();
  let linkedCount = 0;
  let updatedCount = 0;
  const savedSummaries: string[] = [];
  const workingMaps: SkuMappingRecord[] = [...(existingMaps ?? [])];

  for (const item of rawLinks) {
    const ch = String(item.channel || '').toLowerCase();
    if (ch !== 'tiktok' && ch !== 'shopee') continue;
    const itemId = String(item.item_id || '').trim() || null;
    const modelId = String(item.model_id || '').trim() || null;
    // Buat marketplace_sku spesifik per varian (menyertakan warna/ukuran) agar tidak pernah bentrok antar warna!
    const mpSku = buildDistinctMarketplaceSku({
      channel: ch,
      sellerSku: item.seller_sku,
      variantName: item.variant_name,
      itemId,
      modelId,
    });
    const qty = Math.max(1, Math.floor(Number(item.qty || 1)));
    const mpProdLabel = [item.product_name, item.variant_name].filter(Boolean).join(' — ').slice(0, 220) || null;

    const components: SkuMappingComponent[] = [
      {
        variant_id: targetVariantId,
        sku: targetVariantSku,
        product_name: targetProductName,
        qty,
      },
    ];

    // Cari apakah produk MP ini sudah punya baris sku_mappings secara KETAT:
    // Jika itemId + modelId tersedia, WAJIB cocokkan exact (channel, item_id, model_id) saja!
    // DILARANG mencocokkan baris milik model_id berbeda hanya karena seller_sku induknya sama (mencegah timpa warna lain!).
    const existing = workingMaps.find((m) => {
      if (String(m.channel).toLowerCase() !== ch) return false;
      if (itemId && modelId) {
        return (
          String(m.marketplace_item_id || '').trim() === itemId &&
          String(m.marketplace_model_id || '').trim() === modelId
        );
      }
      return (
        !m.marketplace_model_id &&
        Boolean(mpSku) &&
        String(m.marketplace_sku || '').trim().toUpperCase() === mpSku.toUpperCase()
      );
    });

    if (existing) {
      const updatePayload = {
        store_id: item.store_id || existing.store_id || null,
        marketplace_sku: mpSku,
        marketplace_item_id: itemId || existing.marketplace_item_id,
        marketplace_model_id: modelId || existing.marketplace_model_id,
        marketplace_product_name: mpProdLabel || existing.marketplace_product_name,
        mapping_type: qty > 1 ? ('bundle' as const) : ('single' as const),
        components,
        sync_enabled: true,
        notes: `Cocok Manual oleh ${user.full_name || user.username}`,
        updated_at: nowIso,
      };
      const { error: uErr } = await supabase
        .from('sku_mappings')
        .update(updatePayload)
        .eq('id', existing.id);
      if (!uErr) {
        Object.assign(existing, updatePayload);
        updatedCount += 1;
        savedSummaries.push(`${ch.toUpperCase()}:${mpSku}`);
      }
    } else {
      const insertPayload = {
        store_id: item.store_id || null,
        channel: ch,
        marketplace_sku: mpSku,
        marketplace_item_id: itemId,
        marketplace_model_id: modelId,
        marketplace_product_name: mpProdLabel,
        mapping_type: qty > 1 ? ('bundle' as const) : ('single' as const),
        components,
        sync_enabled: true,
        notes: `Cocok Manual oleh ${user.full_name || user.username}`,
        updated_at: nowIso,
      };
      const { data: inserted, error: iErr } = await supabase
        .from('sku_mappings')
        .insert(insertPayload)
        .select('*')
        .single();
      if (!iErr) {
        if (inserted) workingMaps.push(inserted as SkuMappingRecord);
        linkedCount += 1;
        savedSummaries.push(`${ch.toUpperCase()}:${mpSku}`);
      }
    }
  }

  invalidateServerCache('integrasi:sku-mappings');
  invalidateServerCache('produk:');
  invalidateServerCache('sync:catalog:');

  await logActivity(user, {
    module: 'produk',
    action: action === 'create_master_and_link' ? 'create_master_and_match' : 'manual_product_match',
    target_id: targetVariantId,
    summary: `Pencocokan Manual -> Master ${targetVariantSku} (${targetProductName}): ${savedSummaries.join(', ') || 'Master baru dibuat'}`,
    metadata: { targetVariantId, targetVariantSku, linkedCount, updatedCount },
  });

  return NextResponse.json({
    ok: true,
    master_variant_id: targetVariantId,
    master_sku: targetVariantSku,
    linked_count: linkedCount,
    updated_count: updatedCount,
    message:
      savedSummaries.length > 0
        ? `Berhasil mencocokkan ${savedSummaries.length} produk marketplace (${savedSummaries.join(', ')}) ke Master ${targetVariantSku}.`
        : `Master baru ${targetVariantSku} (${targetProductName}) berhasil dibuat.`,
  });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireMatcherAccess(true);
  if (auth.errorResponse) return auth.errorResponse;
  const user = auth.user!;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const id = req.nextUrl.searchParams.get('id')?.trim();
  if (!id) {
    return NextResponse.json({ ok: false, error: 'Parameter id wajib diisi.' }, { status: 400 });
  }

  const { data: prev } = await supabase
    .from('sku_mappings')
    .select('id, channel, marketplace_sku')
    .eq('id', id)
    .maybeSingle();

  const { error } = await supabase.from('sku_mappings').delete().eq('id', id);
  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  invalidateServerCache('integrasi:sku-mappings');
  invalidateServerCache('produk:');
  invalidateServerCache('sync:catalog:');

  await logActivity(user, {
    module: 'produk',
    action: 'unlink_manual_product_match',
    target_id: id,
    summary: `Melepas tautan produk manual ${prev?.channel?.toUpperCase() || ''} ${prev?.marketplace_sku || id}`,
  });

  return NextResponse.json({ ok: true, message: 'Tautan produk berhasil dilepas.' });
}
