import crypto from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getSessionUser } from '@/lib/auth';
import { getRoleInfo } from '@/lib/permissions';
import { logActivity } from '@/lib/activity-logger';
import { invalidateServerCache } from '@/lib/server-ttl-cache';
import {
  loadMarketplacePhotoCatalog,
  loadProductImagesMap,
  saveMarketplacePhotoCatalog,
  saveProductImagesMap,
  uploadProductThumb,
  type MarketplaceCatalogMediaItem,
  type ProductMediaRef,
} from '@/lib/product-image-store';
import {
  buildMasterProductsFromImages,
  computeImageFingerprint,
  findVisualPhotoMatches,
} from '@/lib/product-image-matcher';
import { ensureFreshTikTokStore } from '@/lib/tiktok-order-sync';
import { ensureFreshShopeeStore } from '@/lib/shopee-order-sync';
import type { MarketplaceStoreRecord } from '@/lib/marketplace-connectors';

export const maxDuration = 60;

function isSafeExternalImageUrl(rawUrl: string): boolean {
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== 'https:') return false;
    const host = u.hostname.toLowerCase();
    if (
      !host ||
      host === 'localhost' ||
      host.endsWith('.local') ||
      host.endsWith('.internal') ||
      host === '0.0.0.0' ||
      host === '::1' ||
      host.startsWith('[') ||
      /^127\./.test(host) ||
      /^10\./.test(host) ||
      /^192\.168\./.test(host) ||
      /^169\.254\./.test(host) ||
      /^172\.(1[6-9]|2\d|3[0-1])\./.test(host) ||
      /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(host)
    ) {
      return false;
    }
    return true;
  } catch {
    return false;
  }
}

async function fetchAndFingerprintToStorage(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>,
  rawUrl: string,
  prefix: string
): Promise<ProductMediaRef | null> {
  if (!rawUrl || !isSafeExternalImageUrl(rawUrl)) return null;
  try {
    let currentUrl = rawUrl;
    let res: Response | null = null;
    for (let hop = 0; hop < 4; hop += 1) {
      if (!isSafeExternalImageUrl(currentUrl)) return null;
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), 10_000);
      res = await fetch(currentUrl, { signal: ctrl.signal, redirect: 'manual' });
      clearTimeout(timer);
      if (res.status >= 300 && res.status < 400) {
        const loc = res.headers.get('location');
        if (!loc) return null;
        currentUrl = new URL(loc, currentUrl).toString();
        continue;
      }
      break;
    }
    if (!res || !res.ok) return null;
    if (res.url && !isSafeExternalImageUrl(res.url)) return null;
    const cType = String(res.headers.get('content-type') || '').toLowerCase();
    if (cType && !cType.startsWith('image/') && !cType.includes('octet-stream')) return null;
    const contentLen = Number(res.headers.get('content-length') || 0);
    if (contentLen > 6 * 1024 * 1024) return null;
    const rawBuf = Buffer.from(await res.arrayBuffer());
    if (rawBuf.length === 0 || rawBuf.length > 6 * 1024 * 1024) return null;
    const fp = await computeImageFingerprint(rawBuf);
    if (!fp) {
      return {
        url: rawUrl,
        full_url: rawUrl,
        source: prefix.startsWith('sh') ? 'shopee' : prefix.startsWith('tt') ? 'tiktok' : 'manual',
        updated_at: new Date().toISOString(),
      };
    }
    const hashKey = crypto.createHash('md5').update(rawUrl).digest('hex').slice(0, 14);
    const pubUrl = await uploadProductThumb(
      supabase,
      `thumbs/${prefix}-${hashKey}.webp`,
      fp.webpBuffer,
      'image/webp'
    );
    return {
      url: pubUrl || rawUrl,
      full_url: rawUrl,
      source: prefix.startsWith('sh') ? 'shopee' : prefix.startsWith('tt') ? 'tiktok' : 'manual',
      dhash: fp.dhash,
      color_sig: fp.color_sig,
      updated_at: new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

function splitModelColorSize(modelName: string, sku: string): { color: string; size: string } {
  const raw = String(modelName || '').trim();
  const parts = raw
    .split(',')
    .map((x) => x.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    const a = parts[0];
    const b = parts.slice(1).join(' ');
    const isSize = (s: string) =>
      /^(XXS|XS|S|M|L|XL|XXL|2XL|3XL|S\/M|M\/L|L\/XL|XL\/XXL|ALL\s*SIZE)$/i.test(s.trim());
    if (isSize(a) && !isSize(b)) return { color: b, size: a };
    return { color: a, size: b };
  }
  return { color: parts[0] || '', size: sku || '' };
}

export async function GET(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: 'Unauthorized: Silakan login terlebih dahulu.' }, { status: 401 });
  }
  const roleInfo = await getRoleInfo(user.role);
  if (
    user.role !== 'owner' &&
    !roleInfo.permissions.includes('integrasi') &&
    !roleInfo.permissions.includes('produk')
  ) {
    return NextResponse.json({ ok: false, error: 'Forbidden: Tidak memiliki akses foto produk.' }, { status: 403 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, stats: null, suggestions: [], unmapped_counts: { shopee: 0, tiktok: 0 } });
  }

  const sp = req.nextUrl.searchParams;
  const minScore = Math.min(98, Math.max(55, Number(sp.get('min_score') || 72)));
  const channelFilter = (sp.get('channel') || 'all').toLowerCase();

  const [imgMap, catalog, variantsRes, mapsRes] = await Promise.all([
    loadProductImagesMap(supabase),
    loadMarketplacePhotoCatalog(supabase),
    fetchAllRows<{
      id: string;
      product_id: string;
      sku: string;
      color: string | null;
      size: string | null;
      stock_qty: number | null;
      products?: { name?: string } | Array<{ name?: string }> | null;
    }>(
      (from, to) =>
        supabase
          .from('product_variants')
          .select('id, product_id, sku, color, size, stock_qty, products!inner(name, is_active)')
          .eq('products.is_active', true)
          .order('sku', { ascending: true })
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 5000, concurrency: 3 }
    ),
    fetchAllRows<{
      channel: string;
      marketplace_item_id: string | null;
      components: Array<{ variant_id?: string }> | null;
    }>(
      (from, to) =>
        supabase
          .from('sku_mappings')
          .select('channel, marketplace_item_id, components')
          .order('id', { ascending: true })
          .range(from, to),
      { pageSize: 1000, maxRows: 10000, concurrency: 3 }
    ),
  ]);

  const mappedItemKeys = new Set<string>();
  for (const m of mapsRes.data ?? []) {
    const hasComp = Array.isArray(m.components) && m.components.length > 0;
    if (hasComp && m.marketplace_item_id) {
      mappedItemKeys.add(`${String(m.channel).toLowerCase()}:${String(m.marketplace_item_id).trim()}`);
    }
  }

  const normalizedVars = (variantsRes.data ?? []).map((v) => {
    const prod = Array.isArray(v.products) ? v.products[0] : v.products;
    return {
      id: v.id,
      product_id: v.product_id,
      sku: v.sku,
      color: v.color || '-',
      size: v.size || '-',
      stock_qty: Number(v.stock_qty || 0),
      product_name: prod?.name || v.sku,
    };
  });

  const masterProducts = buildMasterProductsFromImages(normalizedVars, imgMap);
  const filteredCatalog =
    channelFilter === 'shopee' || channelFilter === 'tiktok'
      ? catalog.items.filter((x) => x.channel === channelFilter)
      : catalog.items;

  let unmappedShopee = 0;
  let unmappedTiktok = 0;
  for (const item of catalog.items) {
    if (!mappedItemKeys.has(`${item.channel}:${item.item_id}`)) {
      if (item.channel === 'shopee') unmappedShopee += 1;
      else if (item.channel === 'tiktok') unmappedTiktok += 1;
    }
  }

  const suggestions = findVisualPhotoMatches({
    catalogItems: filteredCatalog,
    masterProducts,
    mappedItemKeys,
    minScore,
  });

  return NextResponse.json({
    ok: true,
    updated_at: imgMap.updated_at || catalog.updated_at || null,
    stats: imgMap.stats,
    catalog_total: catalog.items.length,
    unmapped_counts: {
      shopee: unmappedShopee,
      tiktok: unmappedTiktok,
    },
    master_products_with_hash: masterProducts.filter((p) => Boolean(p.dhash)).length,
    suggestions,
  });
}

export async function POST(req: NextRequest) {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: 'Unauthorized: Silakan login terlebih dahulu.' }, { status: 401 });
  }
  const roleInfo = await getRoleInfo(user.role);
  if (
    user.role !== 'owner' &&
    !roleInfo.permissions.includes('integrasi') &&
    !roleInfo.permissions.includes('produk')
  ) {
    return NextResponse.json({ ok: false, error: 'Forbidden: Tidak memiliki akses foto produk.' }, { status: 403 });
  }
  const auth = { user };

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as Record<string, unknown>;
  const action = String(body.action || '');

  // =========================================================================
  // ACTION 1: APPLY VISUAL PHOTO MATCHES -> SIMPAN KE sku_mappings + MASTER FOTO
  // =========================================================================
  if (action === 'apply_visual_match') {
    interface MatchInput {
      channel: 'shopee' | 'tiktok';
      marketplace_item_id: string;
      marketplace_title: string;
      marketplace_image_url?: string;
      marketplace_full_url?: string;
      master_product_id: string;
      visual_score?: number;
      variant_pairs: Array<{
        marketplace_model_id: string;
        marketplace_sku: string;
        marketplace_model_name?: string;
        marketplace_image_url?: string;
        master_variant_id: string;
        master_sku: string;
      }>;
    }
    const matches = Array.isArray(body.matches) ? (body.matches as MatchInput[]) : [];
    if (matches.length === 0) {
      return NextResponse.json({ ok: false, error: 'Pilih minimal 1 pasangan produk foto.' }, { status: 400 });
    }

    const [{ data: stores }, imgMap, catalog] = await Promise.all([
      supabase.from('marketplace_stores').select('id, channel, store_name, status').eq('status', 'connected'),
      loadProductImagesMap(supabase),
      loadMarketplacePhotoCatalog(supabase),
    ]);

    const storeByChannel = new Map<string, { id: string; store_name: string }>();
    for (const s of (stores ?? []) as Array<{ id: string; channel: string; store_name: string }>) {
      if (!storeByChannel.has(s.channel)) storeByChannel.set(s.channel, s);
    }

    const catalogByKey = new Map<string, MarketplaceCatalogMediaItem>();
    for (const c of catalog.items) {
      catalogByKey.set(`${c.channel}:${c.item_id}`, c);
    }

    let savedPairs = 0;
    let savedProducts = 0;
    const nowIso = new Date().toISOString();

    for (const m of matches) {
      const ch = m.channel === 'tiktok' ? 'tiktok' : 'shopee';
      const st = storeByChannel.get(ch);
      const catItem = catalogByKey.get(`${ch}:${m.marketplace_item_id}`);
      const pairs = Array.isArray(m.variant_pairs) ? m.variant_pairs : [];
      if (pairs.length === 0) continue;

      const upsertRows: Array<Record<string, unknown>> = [];
      for (const p of pairs) {
        if (!p.master_variant_id) continue;
        const mpSku =
          String(p.marketplace_sku || '').trim() ||
          `${ch.toUpperCase()}-${m.marketplace_item_id}-${p.marketplace_model_id || '0'}`;
        upsertRows.push({
          store_id: st?.id || null,
          channel: ch,
          marketplace_sku: mpSku,
          marketplace_item_id: String(m.marketplace_item_id),
          marketplace_model_id: p.marketplace_model_id ? String(p.marketplace_model_id) : null,
          marketplace_product_name: String(m.marketplace_title || '').slice(0, 180),
          mapping_type: 'single',
          components: [
            {
              variant_id: p.master_variant_id,
              sku: p.master_sku,
              qty: 1,
            },
          ],
          sync_enabled: true,
          notes: `Visual Photo Match (${m.visual_score ?? 90}% kemiripan foto)`,
          updated_at: nowIso,
        });

        // Lengkapi foto Master Variant jika belum ada
        const modMatch = catItem?.models.find((cm) => cm.model_id === p.marketplace_model_id);
        const photoUrl = p.marketplace_image_url || modMatch?.image_url || m.marketplace_image_url;
        if (photoUrl && !imgMap.by_variant_id[p.master_variant_id]) {
          imgMap.by_variant_id[p.master_variant_id] = {
            url: photoUrl,
            full_url: modMatch?.full_url || m.marketplace_full_url || photoUrl,
            source: ch,
            dhash: modMatch?.dhash || catItem?.dhash,
            color_sig: modMatch?.color_sig || catItem?.color_sig,
            updated_at: nowIso,
          };
        }
      }

      if (m.master_product_id && m.marketplace_image_url && !imgMap.by_product_id[m.master_product_id]) {
        imgMap.by_product_id[m.master_product_id] = {
          url: m.marketplace_image_url,
          full_url: m.marketplace_full_url || m.marketplace_image_url,
          source: ch,
          dhash: catItem?.dhash,
          color_sig: catItem?.color_sig,
          updated_at: nowIso,
        };
      }

      if (upsertRows.length > 0) {
        // Cek duplikat berdasarkan channel + marketplace_item_id + marketplace_model_id / marketplace_sku
        for (const row of upsertRows) {
          const { data: existing } = await supabase
            .from('sku_mappings')
            .select('id')
            .eq('channel', ch)
            .eq('marketplace_sku', String(row.marketplace_sku))
            .maybeSingle();
          if (existing?.id) {
            await supabase.from('sku_mappings').update(row).eq('id', existing.id);
          } else {
            await supabase.from('sku_mappings').insert(row);
          }
          savedPairs += 1;
        }
        savedProducts += 1;
      }
    }

    imgMap.updated_at = nowIso;
    imgMap.stats = {
      ...imgMap.stats,
      products_with_photo: Object.keys(imgMap.by_product_id).length,
      variants_with_photo: Object.keys(imgMap.by_variant_id).length,
    };
    await saveProductImagesMap(supabase, imgMap);
    invalidateServerCache('integrasi:');
    invalidateServerCache('produk:');
    invalidateServerCache('stock:');

    await logActivity(auth.user, {
      module: 'integrasi',
      action: 'visual_photo_match_apply',
      summary: `Visual Photo Match: ${savedProducts} produk marketplace (${savedPairs} varian SKU) berhasil dipetakan berdasarkan kemiripan foto.`,
      metadata: { savedProducts, savedPairs },
    });

    return NextResponse.json({
      ok: true,
      saved_products: savedProducts,
      saved_pairs: savedPairs,
      message: `Berhasil memetakan ${savedProducts} produk (${savedPairs} varian SKU) berdasarkan kecocokan foto & ukuran!`,
    });
  }

  // =========================================================================
  // ACTION 2: SET MANUAL PHOTO URL UNTUK PRODUK / VARIAN MASTER
  // =========================================================================
  if (action === 'set_manual_photo') {
    const productId = String(body.product_id || '').trim();
    const variantId = String(body.variant_id || '').trim();
    const imageUrl = String(body.image_url || '').trim();
    const safeIdRe = /^[a-zA-Z0-9_-]{1,64}$/;
    if (!imageUrl || (!productId && !variantId)) {
      return NextResponse.json(
        { ok: false, error: 'URL foto dan product_id/variant_id wajib diisi.' },
        { status: 400 }
      );
    }
    if ((productId && !safeIdRe.test(productId)) || (variantId && !safeIdRe.test(variantId))) {
      return NextResponse.json(
        { ok: false, error: 'Format product_id/variant_id tidak valid.' },
        { status: 400 }
      );
    }
    if (!isSafeExternalImageUrl(imageUrl)) {
      return NextResponse.json(
        { ok: false, error: 'URL foto harus menggunakan HTTPS publik yang valid.' },
        { status: 400 }
      );
    }
    const fp = await fetchAndFingerprintToStorage(
      supabase,
      imageUrl,
      `manual-${variantId || productId}`
    );
    if (!fp) {
      return NextResponse.json(
        { ok: false, error: 'Gagal memuat gambar dari URL tersebut.' },
        { status: 400 }
      );
    }
    const imgMap = await loadProductImagesMap(supabase);
    if (variantId) imgMap.by_variant_id[variantId] = { ...fp, source: 'manual' };
    if (productId) imgMap.by_product_id[productId] = { ...fp, source: 'manual' };
    imgMap.updated_at = new Date().toISOString();
    imgMap.stats.products_with_photo = Object.keys(imgMap.by_product_id).length;
    imgMap.stats.variants_with_photo = Object.keys(imgMap.by_variant_id).length;
    await saveProductImagesMap(supabase, imgMap);
    return NextResponse.json({ ok: true, media: fp, message: 'Foto produk berhasil disimpan.' });
  }

  // =========================================================================
  // ACTION 3: INCREMENTAL LIVE PHOTO SYNC DARI TIKTOK & SHOPEE (CEPAT, ANTI-TIMEOUT)
  // =========================================================================
  if (action === 'sync_images') {
    const targetChannel = String(body.channel || 'all').toLowerCase();
    const maxNewPhotos = Math.min(120, Math.max(10, Number(body.max_new_photos || 60)));

    const [{ data: stores }, existingMap, existingCatalog] = await Promise.all([
      supabase.from('marketplace_stores').select('*').eq('status', 'connected'),
      loadProductImagesMap(supabase),
      loadMarketplacePhotoCatalog(supabase),
    ]);

    const catalogByKey = new Map<string, MarketplaceCatalogMediaItem>();
    for (const c of existingCatalog.items) catalogByKey.set(`${c.channel}:${c.item_id}`, c);

    const storeRows = (stores ?? []) as MarketplaceStoreRecord[];
    const ttRaw = storeRows.find((s) => s.channel === 'tiktok' && s.mode !== 'manual' && s.access_token);
    const shRaw = storeRows.find((s) => s.channel === 'shopee' && s.mode !== 'manual' && s.access_token);

    let newlyProcessed = 0;

    // Sync Shopee items that are not yet in catalog (incremental up to maxNewPhotos)
    if ((targetChannel === 'all' || targetChannel === 'shopee') && shRaw) {
      const fresh = await ensureFreshShopeeStore(supabase, shRaw);
      if (fresh.ok) {
        const sh = fresh.store;
        const host = sh.mode === 'sandbox' ? 'https://partner.test-stable.shopeemobile.com' : 'https://partner.shopeemobile.com';
        const callSh = async (apiPath: string, extra: Record<string, string> = {}) => {
          const ts = Math.floor(Date.now() / 1000);
          const sign = crypto
            .createHmac('sha256', sh.app_secret!)
            .update(`${sh.partner_id}${apiPath}${ts}${sh.access_token}${sh.shop_id}`)
            .digest('hex');
          const qs = new URLSearchParams({
            partner_id: String(sh.partner_id),
            timestamp: String(ts),
            access_token: sh.access_token!,
            shop_id: String(sh.shop_id),
            sign,
            ...extra,
          });
          return fetch(`${host}${apiPath}?${qs}`).then((r) => r.json());
        };

        const itemIds: string[] = [];
        let offset = 0;
        while (offset < 1200) {
          const r = await callSh('/api/v2/product/get_item_list', {
            offset: String(offset),
            page_size: '100',
            item_status: 'NORMAL',
          });
          const list = (r.response?.item ?? []) as Array<{ item_id: number }>;
          for (const it of list) itemIds.push(String(it.item_id));
          if (!r.response?.has_next_page || list.length === 0) break;
          offset = Number(r.response.next_offset || offset + 100);
        }

        const missingIds = itemIds.filter((id) => !catalogByKey.has(`shopee:${id}`)).slice(0, maxNewPhotos);
        for (let i = 0; i < missingIds.length; i += 50) {
          const info = await callSh('/api/v2/product/get_item_base_info', {
            item_id_list: missingIds.slice(i, i + 50).join(','),
          });
          const list = (info.response?.item_list ?? []) as Array<Record<string, unknown>>;
          await Promise.all(
            list.map(async (it) => {
              const id = String(it.item_id || '');
              const imgObj = it.image as { image_url_list?: string[] } | undefined;
              const mainImg = imgObj?.image_url_list?.[0] || '';
              if (!id || !mainImg) return;
              const fp = await fetchAndFingerprintToStorage(supabase, mainImg, `sh-${id}`);
              if (!fp) return;
              newlyProcessed += 1;
              existingMap.by_mp_item[`shopee:${id}`] = { url: fp.url, full_url: fp.full_url };
              const cs = splitModelColorSize('', String(it.item_sku || ''));
              catalogByKey.set(`shopee:${id}`, {
                channel: 'shopee',
                item_id: id,
                title: String(it.item_name || ''),
                image_url: fp.url,
                full_url: fp.full_url,
                dhash: fp.dhash || '',
                color_sig: fp.color_sig || [],
                models: [
                  {
                    model_id: '',
                    sku: String(it.item_sku || ''),
                    model_name: String(it.item_name || ''),
                    color: cs.color,
                    size: cs.size,
                    image_url: fp.url,
                    full_url: fp.full_url,
                    dhash: fp.dhash,
                    color_sig: fp.color_sig,
                  },
                ],
              });
            })
          );
        }
      }
    }

    // Sync TikTok items not yet in catalog (incremental)
    if ((targetChannel === 'all' || targetChannel === 'tiktok') && ttRaw && newlyProcessed < maxNewPhotos) {
      const fresh = await ensureFreshTikTokStore(supabase, ttRaw);
      if (fresh.ok) {
        const tt = fresh.store;
        const host = 'https://open-api.tiktokglobalshop.com';
        const signTt = (apiPath: string, qsObj: Record<string, string>, bodyStr = '') => {
          const sorted = Object.keys(qsObj)
            .sort()
            .map((k) => `${k}${qsObj[k]}`)
            .join('');
          return crypto
            .createHmac('sha256', tt.app_secret!)
            .update(`${tt.app_secret}${apiPath}${sorted}${bodyStr}${tt.app_secret}`)
            .digest('hex');
        };
        const apiPath = '/product/202502/products/search';
        const ts = Math.floor(Date.now() / 1000);
        const qsObj: Record<string, string> = {
          app_key: tt.app_key!,
          page_size: '100',
          shop_cipher: tt.shop_id!,
          timestamp: String(ts),
        };
        const bodyStr = JSON.stringify({ status: 'ACTIVATE' });
        const sign = signTt(apiPath, qsObj, bodyStr);
        const r = await fetch(`${host}${apiPath}?${new URLSearchParams({ ...qsObj, sign })}`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', 'x-tts-access-token': tt.access_token! },
          body: bodyStr,
        }).then((x) => x.json());
        const prodIds = ((r.data?.products ?? []) as Array<{ id: string }>)
          .map((x) => String(x.id))
          .filter((id) => !catalogByKey.has(`tiktok:${id}`))
          .slice(0, Math.max(10, maxNewPhotos - newlyProcessed));

        for (let i = 0; i < prodIds.length; i += 8) {
          await Promise.all(
            prodIds.slice(i, i + 8).map(async (pid) => {
              const p2 = `/product/202309/products/${pid}`;
              const ts2 = Math.floor(Date.now() / 1000);
              const q2: Record<string, string> = {
                app_key: tt.app_key!,
                shop_cipher: tt.shop_id!,
                timestamp: String(ts2),
              };
              const sg2 = signTt(p2, q2);
              const dRes = await fetch(`${host}${p2}?${new URLSearchParams({ ...q2, sign: sg2 })}`, {
                headers: { 'x-tts-access-token': tt.access_token! },
              }).then((x) => x.json());
              const d = dRes.data;
              const mainImg = d?.main_images?.[0]?.urls?.[0] || d?.main_images?.[0]?.thumb_urls?.[0] || '';
              if (!mainImg) return;
              const fp = await fetchAndFingerprintToStorage(supabase, mainImg, `tt-${pid}`);
              if (!fp) return;
              newlyProcessed += 1;
              existingMap.by_mp_item[`tiktok:${pid}`] = { url: fp.url, full_url: fp.full_url };
              catalogByKey.set(`tiktok:${pid}`, {
                channel: 'tiktok',
                item_id: pid,
                title: String(d.title || ''),
                image_url: fp.url,
                full_url: fp.full_url,
                dhash: fp.dhash || '',
                color_sig: fp.color_sig || [],
                models: [],
              });
            })
          );
        }
      }
    }

    // Re-link any mapped master variants/products that don't have a photo yet
    const [mapsRes, varsRes] = await Promise.all([
      fetchAllRows<{
        channel: string;
        marketplace_item_id: string | null;
        marketplace_model_id: string | null;
        components: Array<{ variant_id?: string }> | null;
      }>(
        (from, to) =>
          supabase
            .from('sku_mappings')
            .select('channel, marketplace_item_id, marketplace_model_id, components')
            .range(from, to),
        { pageSize: 1000, maxRows: 10000, concurrency: 3 }
      ),
      fetchAllRows<{ id: string; product_id: string }>(
        (from, to) => supabase.from('product_variants').select('id, product_id').range(from, to),
        { pageSize: 1000, maxRows: 5000, concurrency: 3 }
      ),
    ]);
    const varToProd = new Map((varsRes.data ?? []).map((v) => [v.id, v.product_id]));
    const nowIso = new Date().toISOString();

    for (const m of mapsRes.data ?? []) {
      const ch = String(m.channel || '').toLowerCase() as 'tiktok' | 'shopee';
      const catItem = m.marketplace_item_id ? catalogByKey.get(`${ch}:${m.marketplace_item_id}`) : undefined;
      if (!catItem) continue;
      const modItem = m.marketplace_model_id
        ? catItem.models.find((cm) => cm.model_id === m.marketplace_model_id)
        : undefined;
      for (const c of m.components ?? []) {
        const vid = c?.variant_id;
        if (!vid) continue;
        const pid = varToProd.get(vid);
        if (!existingMap.by_variant_id[vid] && (modItem?.image_url || catItem.image_url)) {
          existingMap.by_variant_id[vid] = {
            url: modItem?.image_url || catItem.image_url,
            full_url: modItem?.full_url || catItem.full_url,
            source: ch,
            dhash: modItem?.dhash || catItem.dhash,
            color_sig: modItem?.color_sig || catItem.color_sig,
            updated_at: nowIso,
          };
        }
        if (pid && !existingMap.by_product_id[pid] && catItem.image_url) {
          existingMap.by_product_id[pid] = {
            url: catItem.image_url,
            full_url: catItem.full_url,
            source: ch,
            dhash: catItem.dhash,
            color_sig: catItem.color_sig,
            updated_at: nowIso,
          };
        }
      }
    }

    const updatedItems = Array.from(catalogByKey.values());
    existingMap.updated_at = nowIso;
    existingMap.stats = {
      products_with_photo: Object.keys(existingMap.by_product_id).length,
      variants_with_photo: Object.keys(existingMap.by_variant_id).length,
      tiktok_items: updatedItems.filter((x) => x.channel === 'tiktok').length,
      shopee_items: updatedItems.filter((x) => x.channel === 'shopee').length,
    };

    await Promise.all([
      saveProductImagesMap(supabase, existingMap),
      saveMarketplacePhotoCatalog(supabase, { items: updatedItems, updated_at: nowIso }),
    ]);

    return NextResponse.json({
      ok: true,
      newly_processed: newlyProcessed,
      stats: existingMap.stats,
      message:
        newlyProcessed > 0
          ? `Sinkronisasi foto selesai! +${newlyProcessed} produk baru ditarik (Total: ${existingMap.stats.products_with_photo} produk & ${existingMap.stats.variants_with_photo} varian berfoto).`
          : `Semua foto katalog sudah up-to-date (${existingMap.stats.products_with_photo} produk & ${existingMap.stats.variants_with_photo} varian berfoto).`,
    });
  }

  return NextResponse.json({ ok: false, error: `Action tidak dikenal: ${action}` }, { status: 400 });
}
