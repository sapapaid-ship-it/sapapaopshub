import type { SkuMappingRecord } from './marketplace-connectors';

export interface MasterVariantForResolver {
  id: string;
  sku: string;
  color?: string | null;
  size?: string | null;
  hpp: number;
  harga_fix: number;
  harga_jual_tiktok?: number | null;
  harga_jual_shopee?: number | null;
  products?: { name?: string } | Array<{ name?: string }> | null;
}

export interface ResolvedVariantComponent {
  variant_id: string | null;
  sku: string;
  product_name: string;
  qty_multiplier: number;
  unit_hpp: number;
  fallback_price: number;
  match_source: 'mapping_bundle' | 'mapping_exact' | 'sku_exact' | 'smart_model_variant' | 'unmatched';
}

interface ProductGroupEntry {
  productName: string;
  tokens: string[];
  tight: string;
  variants: Array<MasterVariantForResolver & { prodName: string }>;
  maxHpp: number;
}

export interface OmnichannelSkuIndex {
  variantById: Map<string, MasterVariantForResolver & { prodName: string }>;
  variantBySku: Map<string, MasterVariantForResolver & { prodName: string }>;
  mappingBySku: Map<string, SkuMappingRecord>;
  mappingByItemModel: Map<string, SkuMappingRecord>;
  productGroups: ProductGroupEntry[];
  productByTightName: Map<string, ProductGroupEntry>;
}

const GENERIC_STYLE_WORDS = new Set([
  'ONE',
  'SET',
  'ONESET',
  'CROP',
  'ZIP',
  'ZIPPER',
  'HALFZIP',
  'DOUBLE',
  'HOODIE',
  'PANT',
  'JAKET',
  'JACKET',
  'SHERPA',
  'KIDS',
  'ANAK',
  'TOP',
  'OVERSIZE',
  'FIT',
  'KERAH',
  'KNIT',
  'SERUT',
  'T',
]);

const TITLE_STOP_WORDS = new Set([
  'SWEATER',
  'WANITA',
  'ATASAN',
  'KOREAN',
  'STYLE',
  'FLEECE',
  'CASUAL',
  'TEBAL',
  'BASIC',
  'BAHAN',
  'WARNA',
  'UKURAN',
  'ALL',
  'SIZE',
  'TO',
  'BAJU',
  'REMAJA',
  'DEWASA',
  'SIMPLE',
  'WINTER',
  'BULU',
  'DOMBA',
  'OUTER',
  'PANJANG',
  'CREWNECK',
  'OBLONG',
  'SWEATSHIRT',
  'HITAM',
  'MAROON',
  'ABU',
  'PUTIH',
  'CREAM',
  'NAVY',
  'DENIM',
  'MOKA',
  'DUSTY',
  'BEIGE',
  'BW',
  'M',
  'L',
  'XL',
  'XXL',
  'S',
  'ALLSIZE',
  'LXL',
  'SM',
  'LAST',
  'STOCK',
  'ORIGINAL',
  'UNISEX',
  'MUSIM',
  'DINGIN',
  'NYAMAN',
  'TALI',
  'CELANA',
  'KOMBINASI',
]);

const COLOR_ALIASES: Record<string, string[]> = {
  BW: ['BW', 'BROKENWHITE', 'PUTIHTULANG', 'CREAM', 'PUTIH'],
  BROKENWHITE: ['BW', 'BROKENWHITE', 'PUTIHTULANG'],
  ABU: ['ABU', 'ABUMISTY', 'ABUMUDA', 'ABUTUA', 'GREY', 'GRAY'],
  ABUMISTY: ['ABUMISTY', 'ABU', 'ABUMUDA', 'MISTY'],
  ABUMUDA: ['ABUMUDA', 'ABU', 'ABUMISTY'],
  ABUTUA: ['ABUTUA', 'ABU', 'DARKGREY'],
  MAROON: ['MAROON', 'MARUN', 'BURGUNDY', 'BURGUNDRI'],
  BURGUNDRI: ['BURGUNDRI', 'BURGUNDY', 'MAROON'],
  BURGUNDY: ['BURGUNDY', 'BURGUNDRI', 'MAROON'],
  HITAM: ['HITAM', 'BLACK', 'ONESETHITAM'],
  ONESETHITAM: ['HITAM', 'BLACK'],
  CREAM: ['CREAM', 'KREM', 'BEIGE'],
  BEIGE: ['BEIGE', 'CREAM', 'KREM'],
  DUSTY: ['DUSTY', 'DUSTYPINK', 'PINK'],
  NAVY: ['NAVY', 'DONGKER', 'BIRUDONGKER'],
  PUTIH: ['PUTIH', 'WHITE', 'BW'],
  COKLAT: ['COKLAT', 'COKSU', 'MOCCA', 'MOKA', 'BROWN', 'MAHOGANY', 'KOPI'],
  MOCA: ['MOCA', 'MOKA', 'MOCCA', 'COKSU'],
  MOKA: ['MOKA', 'MOCA', 'MOCCA', 'COKSU'],
  DENIM: ['DENIM', 'BIRU', 'BLUE'],
  SKYBLUE: ['SKYBLUE', 'BIRU', 'DENIM'],
};

function normalizeToken(word: string): string {
  const w = word.toUpperCase().trim();
  if (!w) return '';
  if (w === 'CROPE') return 'CROP';
  if (w === 'PIKSEL') return 'PIXEL';
  if (w === 'SAYLOR' || w === 'SAYLORR') return 'SAILOR';
  if (w === 'SCOBY') return 'SCOOBY';
  if (w === 'DO') return 'DOO';
  if (w === 'FORMIDEBEL') return 'FORMIDABLE';
  if (w === 'WONDERFULL') return 'WONDERFUL';
  if (w === 'ASRTDOME') return 'ASRODOME';
  if (w === 'TIMES') return 'TIME';
  if (w === 'PANTS') return 'PANT';
  if (w === 'ZIP') return 'ZIPPER';
  if (w === 'ZIPHOOD') return 'ZIPPER';
  if (w === 'DOUBLEZIP') return 'DOUBLE';
  if (w === 'JAKET') return 'JACKET';
  if (w === 'ONESET') return 'ONESET';
  return w;
}

export function tokenizeModelName(raw: string): string[] {
  const expanded = String(raw || '')
    .toUpperCase()
    .replace(/\bONE\s+SET\b/g, 'ONESET')
    .replace(/\bALL\s+SIZE\b/g, 'ALLSIZE')
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
  if (!expanded) return [];
  return expanded.split(/\s+/).map(normalizeToken).filter(Boolean);
}

function normTight(raw: string): string {
  return String(raw || '').toUpperCase().replace(/[^A-Z0-9]+/g, '');
}

export function normalizeSizeToken(raw: string): string {
  const cleaned = String(raw || '')
    .toUpperCase()
    // "M (3-4 Tahun)" / "L (5-6th)" -> "M" / "L"
    .replace(/\([^)]*\)/g, '')
    .trim();
  const t = normTight(cleaned);
  if (!t) return '';
  if (t === 'ALLSIZE' || t === 'FREESIZE' || t === 'ONESIZE') return 'ALLSIZE';
  if (t === 'OVERSIZE' || t === 'OVERSIZED') return 'OVERSIZE';
  return t;
}

export function parseColorAndSizeFromSkuName(skuName: string, productTitle?: string): {
  color: string;
  size: string;
} {
  let tail = String(skuName || '').trim();
  if (!tail && productTitle) {
    const m = String(productTitle).match(/\s-\s([^-]+)$/);
    if (m) tail = m[1].trim();
  }
  if (!tail) return { color: '', size: '' };

  const parts = tail
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length >= 2) {
    return { color: parts[0], size: parts.slice(1).join(' ') };
  }
  // Jika cuma 1 segmen, cek apakah ukuran atau warna
  const only = parts[0] || '';
  if (/^(XS|S|M|L|XL|XXL|XXXL|S\/M|L\/XL|ALL\s*SIZE|ALLSIZE|OVERSIZE)\b/i.test(only)) {
    return { color: '', size: only };
  }
  return { color: only, size: '' };
}

function getProdName(v: MasterVariantForResolver): string {
  const p = v.products
    ? Array.isArray(v.products)
      ? v.products[0]
      : v.products
    : null;
  if (p?.name && p.name.trim()) return p.name.trim();
  return v.sku.split('-')[0]?.trim() || v.sku;
}

export function buildOmnichannelSkuIndex(
  variants: MasterVariantForResolver[],
  mappings: SkuMappingRecord[],
  storeId?: string | null
): OmnichannelSkuIndex {
  const variantById = new Map<string, MasterVariantForResolver & { prodName: string }>();
  const variantBySku = new Map<string, MasterVariantForResolver & { prodName: string }>();
  const groupMap = new Map<string, Array<MasterVariantForResolver & { prodName: string }>>();

  for (const raw of variants) {
    const prodName = getProdName(raw);
    const enriched = { ...raw, prodName };
    variantById.set(raw.id, enriched);
    variantBySku.set(raw.sku.trim().toUpperCase(), enriched);
    const gKey = prodName;
    if (!groupMap.has(gKey)) groupMap.set(gKey, []);
    groupMap.get(gKey)!.push(enriched);
  }

  const productGroups: ProductGroupEntry[] = [];
  const productByTightName = new Map<string, ProductGroupEntry>();

  for (const [productName, vars] of groupMap.entries()) {
    const tokens = tokenizeModelName(productName);
    const tight = tokens.join('');
    const maxHpp = vars.reduce((mx, v) => Math.max(mx, Number(v.hpp || 0)), 0);
    const entry: ProductGroupEntry = {
      productName,
      tokens,
      tight,
      variants: vars,
      maxHpp,
    };
    productGroups.push(entry);
    if (tight && !productByTightName.has(tight)) {
      productByTightName.set(tight, entry);
    }
  }

  const mappingBySku = new Map<string, SkuMappingRecord>();
  const mappingByItemModel = new Map<string, SkuMappingRecord>();
  const skuDistinctModels = new Map<string, Set<string>>();

  // Masukkan mapping global & auto dulu, lalu timpa dengan mapping spesifik `storeId` dan `Cocok Manual` bila ada
  const isManualNote = (notes?: string | null) =>
    String(notes || '').toLowerCase().includes('cocok manual');
  const sortedMappings = [...mappings].sort((a, b) => {
    const aSpec = storeId && a.store_id === storeId ? 1 : 0;
    const bSpec = storeId && b.store_id === storeId ? 1 : 0;
    if (aSpec !== bSpec) return aSpec - bSpec;
    const aMan = isManualNote(a.notes) ? 1 : 0;
    const bMan = isManualNote(b.notes) ? 1 : 0;
    return aMan - bMan;
  });
  for (const m of sortedMappings) {
    if (!m.store_id || !storeId || m.store_id === storeId) {
      const skuKey = m.marketplace_sku.trim().toUpperCase();
      const itemId = String(m.marketplace_item_id || '').trim();
      const modelId = String(m.marketplace_model_id || '').trim();
      if (itemId && modelId) {
        mappingByItemModel.set(`${itemId}:${modelId}`, m);
        const modSet = skuDistinctModels.get(skuKey) ?? new Set<string>();
        modSet.add(`${itemId}:${modelId}`);
        skuDistinctModels.set(skuKey, modSet);
      }
      mappingBySku.set(skuKey, m);
    }
  }
  // Jika satu string `marketplace_sku` polos (tanpa pembeda varian) dipakai oleh >1 model berbeda,
  // jangan biarkan lookup string polos memaksa semua warna lain ke 1 varian saja.
  for (const [skuKey, modSet] of skuDistinctModels.entries()) {
    if (modSet.size > 1) {
      mappingBySku.delete(skuKey);
    }
  }

  return {
    variantById,
    variantBySku,
    mappingBySku,
    mappingByItemModel,
    productGroups,
    productByTightName,
  };
}

function pickBestVariantInGroup(
  group: ProductGroupEntry,
  rawColor: string,
  rawSize: string,
  strictVariantMatch = false
): (MasterVariantForResolver & { prodName: string }) | null {
  const targetSize = normalizeSizeToken(rawSize);
  const targetColor = normTight(rawColor);
  const aliases = COLOR_ALIASES[targetColor] || (targetColor ? [targetColor] : []);

  let best: (MasterVariantForResolver & { prodName: string }) | null = null;
  let bestScore = -1;
  let bestColorMatched = false;
  let bestSizeMatched = false;

  for (const v of group.variants) {
    let score = 0;
    let colorMatched = !targetColor;
    let sizeMatched = !targetSize;
    const vSize = normalizeSizeToken(v.size || '');
    const vColor = normTight(v.color || '');

    if (targetSize) {
      if (vSize === targetSize) {
        score += 16;
        sizeMatched = true;
      } else if (vSize && (vSize.includes(targetSize) || targetSize.includes(vSize))) {
        score += 7;
        sizeMatched = true;
      }
    }
    if (targetColor) {
      if (vColor === targetColor) {
        score += 12;
        colorMatched = true;
      } else if (
        aliases.some((a) => vColor === a || (a.length >= 3 && (vColor.includes(a) || a.includes(vColor))))
      ) {
        score += 7;
        colorMatched = true;
      }
    }
    if (Number(v.hpp || 0) > 0) score += 3;

    if (score > bestScore) {
      bestScore = score;
      best = v;
      bestColorMatched = colorMatched;
      bestSizeMatched = sizeMatched;
    }
  }

  // Pada smart-matching otomatis, JANGAN petakan warna/ukuran baru yang tidak ada di katalog ke varian #1!
  if (strictVariantMatch) {
    if (targetColor && !bestColorMatched) return null;
    if (targetSize && !bestSizeMatched) return null;
  }

  return best ?? group.variants[0] ?? null;
}

function tokenWeight(tok: string): number {
  return GENERIC_STYLE_WORDS.has(tok) ? 0.35 : 1.0;
}

function findBestProductGroup(
  sellerSku: string,
  productTitle: string,
  rawSize: string,
  index: OmnichannelSkuIndex
): { group: ProductGroupEntry; score: number } | null {
  const skuTokens = tokenizeModelName(sellerSku);
  const skuTight = skuTokens.join('');

  const titleHead = String(productTitle || '').split(/\s-\s/)[0] || productTitle || '';
  const titleTokensArr = tokenizeModelName(titleHead).filter((t) => !TITLE_STOP_WORDS.has(t));
  const titleTokensSet = new Set(titleTokensArr);
  const targetSize = normalizeSizeToken(rawSize);

  // 1. Exact normalized product name match
  const exact = index.productByTightName.get(skuTight);
  if (exact) {
    return { group: exact, score: 120 };
  }

  // 2. Weighted token similarity across seller_sku + product title + size availability
  const skuSet = new Set(skuTokens);
  const skuTotalWeight = Array.from(skuSet).reduce((s, t) => s + tokenWeight(t), 0);

  let best: ProductGroupEntry | null = null;
  let bestScore = -1;

  for (const p of index.productGroups) {
    if (p.tokens.length === 0) continue;
    const pSet = new Set(p.tokens);
    const pTotalWeight = Array.from(pSet).reduce((s, t) => s + tokenWeight(t), 0);

    let skuOverlapWeight = 0;
    let distinctiveSkuOverlap = 0;
    for (const t of skuSet) {
      if (pSet.has(t)) {
        const w = tokenWeight(t);
        skuOverlapWeight += w;
        if (w >= 1) distinctiveSkuOverlap += 1;
      }
    }

    let titleProdOverlapWeight = 0;
    let distinctiveTitleOverlap = 0;
    for (const t of pSet) {
      if (titleTokensSet.has(t) || skuSet.has(t)) {
        const w = tokenWeight(t);
        titleProdOverlapWeight += w;
        if (w >= 1) distinctiveTitleOverlap += 1;
      }
    }

    let score = 0;
    if (skuOverlapWeight > 0) {
      const skuRecall = skuTotalWeight > 0 ? skuOverlapWeight / skuTotalWeight : 0;
      const prodPrec = pTotalWeight > 0 ? skuOverlapWeight / pTotalWeight : 0;
      const prodInTitle = pTotalWeight > 0 ? titleProdOverlapWeight / pTotalWeight : 0;

      // Wajib ada overlap kata pembeda (distinctive) ATAU kecocokan kuat dengan judul penuh
      if (distinctiveSkuOverlap > 0) {
        score = skuRecall * 48 + prodPrec * 24 + prodInTitle * 28;
      } else if (prodInTitle >= 0.9 && distinctiveTitleOverlap > 0) {
        // Contoh: SKU = "ZIP KIDS" (generik), judul penuh = "Sweater Zipper Kids Sherpa Anak"
        score = skuRecall * 25 + prodInTitle * 55;
      } else if (prodInTitle >= 0.85 && skuRecall >= 0.5) {
        score = skuRecall * 30 + prodInTitle * 45;
      }
    } else if (
      pTotalWeight > 0 &&
      titleProdOverlapWeight / pTotalWeight >= 0.99 &&
      distinctiveTitleOverlap > 0 &&
      p.tokens.length >= 2
    ) {
      // Fallback bila seller_sku salah isi warna/ukuran (contoh: "BURGUNDRI, XXL" pada produk "Deer Path")
      score = 68 + Math.min(12, p.tokens.length * 3);
    }

    if (score <= 0) continue;

    // Bonus bila ukuran order tersedia persis pada produk kandidat (mis. Cute Zipper punya L/XL vs Cute Sherpa hanya XL)
    if (targetSize) {
      const hasSize = p.variants.some((v) => normalizeSizeToken(v.size || '') === targetSize);
      if (hasSize) score += 8;
    }

    // Bonus spesifisitas: jika kandidat lebih spesifik dan SEMUA token kandidat hadir di judul produk
    // (mis. "Butterfly 3 in 1" vs "Butterfly", atau "Button Sherpa" vs "Button" saat judul menyebut "Sherpa")
    if (p.tokens.length >= 2 && pTotalWeight > 0 && titleProdOverlapWeight / pTotalWeight >= 0.99) {
      score += Math.min(18, (p.tokens.length - 1) * 7);
    }

    // Bonus kecil bila produk punya HPP terisi
    if (p.maxHpp > 0) score += 2;

    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }

  if (best && bestScore >= 55) {
    return { group: best, score: bestScore };
  }
  return null;
}

/**
 * Resolver terpadu untuk 1 baris item pesanan marketplace (TikTok Shop / Shopee):
 * Urutan prioritas:
 * 1. `sku_mappings` (single / bundle — bila single model-alias, otomatis pilih varian warna+ukuran persis!)
 * 2. Exact `product_variants.sku`
 * 3. Smart Model + Color + Size matcher (menangani format SAPAPA: seller_sku = nama model, sku_name = "Warna, Ukuran")
 */
export function resolveMarketplaceLineItem(params: {
  sellerSku: string;
  skuName?: string | null;
  productTitle?: string | null;
  itemId?: string | number | null;
  modelId?: string | number | null;
  channel: 'tiktok' | 'shopee';
  index: OmnichannelSkuIndex;
}): ResolvedVariantComponent[] {
  const cleanSku = String(params.sellerSku || '').trim().toUpperCase();
  const cleanSkuName = String(params.skuName || '').trim();
  const cleanTitle = String(params.productTitle || '').trim();
  const cleanItemId = params.itemId !== undefined && params.itemId !== null ? String(params.itemId).trim() : '';
  const cleanModelId = params.modelId !== undefined && params.modelId !== null ? String(params.modelId).trim() : '';
  const { color, size } = parseColorAndSizeFromSkuName(cleanSkuName, cleanTitle);

  const pickPrice = (v: MasterVariantForResolver | undefined): number => {
    if (!v) return 0;
    if (params.channel === 'tiktok') {
      return Number(v.harga_jual_tiktok || v.harga_fix || 0);
    }
    return Number(v.harga_jual_shopee || v.harga_fix || 0);
  };

  // 0. Prioritas tertinggi: exact `marketplace_item_id + marketplace_model_id` (mis. hasil Cocok Manual per varian)
  const exactModelMapped =
    cleanItemId && cleanModelId
      ? params.index.mappingByItemModel.get(`${cleanItemId}:${cleanModelId}`)
      : undefined;

  // 1. Cek `sku_mappings` (exact item+model dulu, lalu composite `SKU|SKUNAME` / `SKU (SKUNAME)`, lalu `SKU`)
  const skuNameUp = cleanSkuName.toUpperCase();
  const compositePipeKey = cleanSkuName ? `${cleanSku}|${skuNameUp}` : '';
  const compositeParenKey = cleanSkuName ? `${cleanSku} (${skuNameUp})` : '';
  const mapped =
    exactModelMapped ||
    (compositePipeKey ? params.index.mappingBySku.get(compositePipeKey) : undefined) ||
    (compositeParenKey ? params.index.mappingBySku.get(compositeParenKey) : undefined) ||
    (cleanSku ? params.index.mappingBySku.get(cleanSku) : undefined);

  if (mapped && Array.isArray(mapped.components) && mapped.components.length > 0) {
    const isBundle =
      mapped.mapping_type === 'bundle' ||
      mapped.components.length > 1 ||
      Number(mapped.components[0]?.qty || 1) > 1;

    if (isBundle) {
      return mapped.components.map((comp) => {
        const v =
          params.index.variantById.get(comp.variant_id) ||
          params.index.variantBySku.get(comp.sku.trim().toUpperCase());
        return {
          variant_id: v?.id ?? comp.variant_id ?? null,
          sku: (v?.sku || comp.sku).toUpperCase(),
          product_name: v?.prodName || comp.product_name || cleanTitle || comp.sku,
          qty_multiplier: Math.max(1, Number(comp.qty || 1)),
          unit_hpp: Number(v?.hpp || 0),
          fallback_price: pickPrice(v),
          match_source: 'mapping_bundle',
        };
      });
    }

    // Single mapping: jika cocok langsung via exact item_id+model_id, pakai persis varian yang ditunjuk mapping!
    // Hanya jalankan alias level model untuk baris legacy tanpa model_id (mis. "COAT SAKU ZIPPER").
    const comp = mapped.components[0];
    const baseVar =
      params.index.variantById.get(comp.variant_id) ||
      params.index.variantBySku.get(comp.sku.trim().toUpperCase());

    if (baseVar) {
      let chosen = baseVar;
      const isExactVariantMapping =
        Boolean(exactModelMapped) ||
        Boolean(mapped.marketplace_item_id && mapped.marketplace_model_id);
      const isModelAlias =
        !isExactVariantMapping && baseVar.sku.trim().toUpperCase() !== cleanSku && (color || size);
      if (isModelAlias) {
        const group = params.index.productByTightName.get(
          tokenizeModelName(baseVar.prodName).join('')
        );
        if (group && group.variants.length > 1) {
          chosen = pickBestVariantInGroup(group, color, size, false) ?? baseVar;
        }
      }
      return [
        {
          variant_id: chosen.id,
          sku: chosen.sku.toUpperCase(),
          product_name: chosen.prodName || cleanTitle || chosen.sku,
          qty_multiplier: 1,
          unit_hpp: Number(chosen.hpp || 0),
          fallback_price: pickPrice(chosen),
          match_source: 'mapping_exact',
        },
      ];
    }
  }

  // 2. Cek exact `product_variants.sku`
  const exactVar = cleanSku ? params.index.variantBySku.get(cleanSku) : undefined;
  if (exactVar) {
    return [
      {
        variant_id: exactVar.id,
        sku: exactVar.sku.toUpperCase(),
        product_name: exactVar.prodName || cleanTitle || exactVar.sku,
        qty_multiplier: 1,
        unit_hpp: Number(exactVar.hpp || 0),
        fallback_price: pickPrice(exactVar),
        match_source: 'sku_exact',
      },
    ];
  }

  // 3. Smart Model + Color + Size resolver (ketat pada warna & ukuran agar varian baru tidak memotong stok warna salah!)
  const smartHit = findBestProductGroup(cleanSku, cleanTitle, size, params.index);
  if (smartHit) {
    const chosen = pickBestVariantInGroup(smartHit.group, color, size, true);
    if (chosen) {
      return [
        {
          variant_id: chosen.id,
          sku: chosen.sku.toUpperCase(),
          product_name: chosen.prodName || cleanTitle || chosen.sku,
          qty_multiplier: 1,
          unit_hpp: Number(chosen.hpp || 0),
          fallback_price: pickPrice(chosen),
          match_source: 'smart_model_variant',
        },
      ];
    }
  }

  // 4. Unmatched fallback
  const fallbackSku = cleanSku || cleanSkuName.toUpperCase() || 'UNKNOWN';
  return [
    {
      variant_id: null,
      sku: fallbackSku,
      product_name: [cleanTitle, cleanSkuName].filter(Boolean).join(' - ') || fallbackSku,
      qty_multiplier: 1,
      unit_hpp: 0,
      fallback_price: 0,
      match_source: 'unmatched',
    },
  ];
}
