import type {
  MarketplaceCatalogMediaItem,
  MarketplaceCatalogModelPhoto,
  ProductImagesMap,
} from './product-image-store';

export interface ImageFingerprintResult {
  dhash: string;
  color_sig: number[];
  webpBuffer: Buffer;
}

/**
 * Hitung 64-bit Perceptual Difference Hash (dHash) + 3-zona RGB Color Signature (center-cropped 60% agar tahan frame/watermark promo!)
 * sekaligus hasilkan thumbnail 200x200 WebP super ringan (~4-8 KB) untuk tampilan cepat di HP & Desktop.
 */
export async function computeImageFingerprint(
  rawBuffer: Buffer | Uint8Array
): Promise<ImageFingerprintResult | null> {
  try {
    const sharpMod = await import('sharp');
    const sharpFn = sharpMod.default || (sharpMod as unknown as typeof sharpMod.default);
    const input = Buffer.isBuffer(rawBuffer) ? rawBuffer : Buffer.from(rawBuffer);

    const img = sharpFn(input, { failOn: 'none' }).rotate();
    const meta = await img.metadata();
    const w = meta.width || 0;
    const h = meta.height || 0;
    if (w < 16 || h < 16) return null;

    // 1. 64-bit dHash (resize 9x8 grayscale -> bandingkan pixel kiri vs kanan -> 64 bit -> 16 hex chars)
    const dhashRaw = await sharpFn(input, { failOn: 'none' })
      .rotate()
      .resize(9, 8, { fit: 'fill' })
      .grayscale()
      .raw()
      .toBuffer();

    let bits = '';
    for (let y = 0; y < 8; y++) {
      for (let x = 0; x < 8; x++) {
        const left = dhashRaw[y * 9 + x];
        const right = dhashRaw[y * 9 + x + 1];
        bits += left > right ? '1' : '0';
      }
    }
    let hex = '';
    for (let i = 0; i < 64; i += 4) {
      hex += parseInt(bits.slice(i, i + 4), 2).toString(16);
    }

    // 2. Center-cropped 60% RGB signature (3 zona vertikal = 9 angka 0-255) untuk bedakan warna kain secara akurat!
    const cropW = Math.max(8, Math.round(w * 0.6));
    const cropH = Math.max(8, Math.round(h * 0.6));
    const cropLeft = Math.max(0, Math.round((w - cropW) / 2));
    const cropTop = Math.max(0, Math.round((h - cropH) / 2));
    const colorRaw = await sharpFn(input, { failOn: 'none' })
      .rotate()
      .extract({ left: cropLeft, top: cropTop, width: cropW, height: cropH })
      .resize(1, 3, { fit: 'fill' })
      .removeAlpha()
      .raw()
      .toBuffer();
    const colorSig: number[] = [];
    for (let i = 0; i < Math.min(9, colorRaw.length); i++) {
      colorSig.push(colorRaw[i]);
    }

    // 3. Thumbnail 200x200 WebP bersih
    const webpBuffer = await sharpFn(input, { failOn: 'none' })
      .rotate()
      .resize(200, 200, { fit: 'cover', position: 'centre' })
      .webp({ quality: 78 })
      .toBuffer();

    return {
      dhash: hex,
      color_sig: colorSig,
      webpBuffer,
    };
  } catch {
    return null;
  }
}

export function hammingDistanceHex64(a: string, b: string): number {
  if (!a || !b || a.length !== 16 || b.length !== 16) return 64;
  let dist = 0;
  for (let i = 0; i < 16; i++) {
    let x = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    while (x > 0) {
      dist += x & 1;
      x >>= 1;
    }
  }
  return dist;
}

export function computeVisualPhotoSimilarity(
  a: { dhash?: string; color_sig?: number[] },
  b: { dhash?: string; color_sig?: number[] }
): { total: number; dhashScore: number; colorScore: number } {
  if (!a.dhash || !b.dhash || a.dhash.length !== 16 || b.dhash.length !== 16) {
    return { total: 0, dhashScore: 0, colorScore: 0 };
  }
  const hamming = hammingDistanceHex64(a.dhash, b.dhash);
  const dhashScore = Math.max(0, Math.round(((64 - hamming) / 64) * 100));

  let colorScore = dhashScore;
  if (
    Array.isArray(a.color_sig) &&
    Array.isArray(b.color_sig) &&
    a.color_sig.length >= 9 &&
    b.color_sig.length >= 9
  ) {
    let distSum = 0;
    for (let z = 0; z < 3; z++) {
      const dr = a.color_sig[z * 3] - b.color_sig[z * 3];
      const dg = a.color_sig[z * 3 + 1] - b.color_sig[z * 3 + 1];
      const db = a.color_sig[z * 3 + 2] - b.color_sig[z * 3 + 2];
      distSum += Math.sqrt(dr * dr + dg * dg + db * db);
    }
    const avgDist = distSum / 3;
    // Max Euclidean RGB distance = sqrt(255^2 * 3) ~= 441.67
    colorScore = Math.max(0, Math.round((1 - avgDist / 441.67) * 100));
  }

  const total = Math.round(dhashScore * 0.62 + colorScore * 0.38);
  return { total, dhashScore, colorScore };
}

export function normalizeSizeToken(raw: string | null | undefined): string {
  const s = String(raw || '')
    .toUpperCase()
    .replace(/[^A-Z0-9/\s-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!s || s === '-') return 'ALLSIZE';
  if (/ALL\s*SIZE|FREE\s*SIZE|FIT\s*TO/.test(s)) return 'ALLSIZE';
  const combo = s.match(/\b(S\/M|M\/L|L\/XL|XL\/XXL|2XL\/3XL)\b/);
  if (combo) return combo[1];
  const single = s.match(/\b(XXS|XS|S|M|L|XL|XXL|2XL|3XL|4XL|5XL)\b/);
  if (single) {
    return single[1] === '2XL' ? 'XXL' : single[1];
  }
  return s;
}

const COLOR_ALIAS_MAP: Record<string, string> = {
  black: 'hitam',
  htam: 'hitam',
  white: 'putih',
  bw: 'brokenwhite',
  'broken white': 'brokenwhite',
  'off white': 'brokenwhite',
  cream: 'cream',
  krem: 'cream',
  ivory: 'cream',
  beige: 'beige',
  mocca: 'moka',
  mocha: 'moka',
  moka: 'moka',
  coksu: 'coklatsusu',
  'coklat susu': 'coklatsusu',
  brown: 'coklat',
  coffee: 'kopi',
  espresso: 'kopi',
  mahogany: 'mahogany',
  maroon: 'maroon',
  marun: 'maroon',
  burgundy: 'maroon',
  navy: 'navy',
  dongker: 'navy',
  grey: 'abu',
  gray: 'abu',
  misty: 'abumisty',
  'abu misty': 'abumisty',
  'abu tua': 'abutua',
  'dark grey': 'abutua',
  'abu muda': 'abumuda',
  'light grey': 'abumuda',
  pink: 'pink',
  dusty: 'dustypink',
  'dusty pink': 'dustypink',
  sage: 'sage',
  mint: 'mint',
  army: 'army',
  olive: 'army',
  denim: 'denim',
  blue: 'biru',
  choco: 'coklat',
  oat: 'oat',
  oatmeal: 'oat',
  khaki: 'khaki',
  taupe: 'taupe',
  charcoal: 'charcoal',
};

export function normalizeColorToken(raw: string | null | undefined): string {
  const clean = String(raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  if (COLOR_ALIAS_MAP[clean]) return COLOR_ALIAS_MAP[clean];
  for (const [k, v] of Object.entries(COLOR_ALIAS_MAP)) {
    if (clean.includes(k)) return v;
  }
  return clean.replace(/\s+/g, '');
}

export interface MasterProductCandidate {
  product_id: string;
  product_name: string;
  image_url: string;
  full_url?: string;
  dhash: string;
  color_sig: number[];
  variants: Array<{
    variant_id: string;
    sku: string;
    color: string;
    size: string;
    stock_qty: number;
    image_url?: string;
    dhash?: string;
    color_sig?: number[];
  }>;
}

export interface VisualVariantPairSuggestion {
  marketplace_model_id: string;
  marketplace_sku: string;
  marketplace_model_name: string;
  marketplace_color: string;
  marketplace_size: string;
  marketplace_image_url?: string;
  master_variant_id: string;
  master_sku: string;
  master_color: string;
  master_size: string;
  master_image_url?: string;
  match_basis: 'photo+size' | 'color+size' | 'size_only' | 'fallback';
  pair_score: number;
}

export interface VisualProductMatchSuggestion {
  channel: 'tiktok' | 'shopee';
  marketplace_item_id: string;
  marketplace_title: string;
  marketplace_image_url: string;
  marketplace_full_url?: string;
  marketplace_models_count: number;
  master_product_id: string;
  master_product_name: string;
  master_image_url: string;
  master_full_url?: string;
  visual_score: number;
  dhash_score: number;
  color_score: number;
  title_overlap_pct: number;
  confidence: 'very_high' | 'high' | 'medium';
  variant_pairs: VisualVariantPairSuggestion[];
}

function extractGarmentCategory(
  title: string
): 'pants' | 'dress' | 'vest' | 'tshirt' | 'top' | 'accessory' | 'unknown' {
  const s = title.toLowerCase();
  if (/\b(celana|pant|pants|kulot|baggy|jogger|rok|skirt|cargo|jeans|chinos)\b/.test(s)) {
    return 'pants';
  }
  if (/\b(dress|gamis|maxy|maxi|midi|syari|abaya|kaftan|tunik)\b/.test(s)) {
    return 'dress';
  }
  if (/\b(vest|rompi)\b/.test(s)) {
    return 'vest';
  }
  if (/\b(earmuff|topi|beanie|tas|bag|sandal|sepatu|kaos kaki)\b/.test(s)) {
    return 'accessory';
  }
  if (/\b(t-shirt|tshirt|kaos|tee)\b/.test(s) && !/\b(sweater|hoodie|jaket|jacket)\b/.test(s)) {
    return 'tshirt';
  }
  if (
    /\b(sweater|swater|hoodie|crewneck|jaket|jacket|zipper|halfzip|cardigan|cardy|knit|rajut|blouse|kemeja|sherpa|coat|parka|cagoule|oneset|set)\b/.test(
      s
    )
  ) {
    return 'top';
  }
  return 'unknown';
}

function titleTokenOverlap(a: string, b: string): number {
  const tok = (s: string) =>
    new Set(
      s
        .toLowerCase()
        .replace(/[^a-z0-9\s]/g, ' ')
        .split(/\s+/)
        .filter((w) => w.length >= 3)
    );
  const ta = tok(a);
  const tb = tok(b);
  if (ta.size === 0 || tb.size === 0) return 0;
  let inter = 0;
  for (const w of ta) if (tb.has(w)) inter += 1;
  return Math.round((inter / Math.min(ta.size, tb.size)) * 100);
}

function pairModelsToMasterVariants(
  models: MarketplaceCatalogModelPhoto[],
  masterVariants: MasterProductCandidate['variants']
): VisualVariantPairSuggestion[] {
  const pairs: VisualVariantPairSuggestion[] = [];
  if (masterVariants.length === 0) return pairs;

  const list =
    models.length > 0
      ? models
      : [
          {
            model_id: '',
            sku: '',
            model_name: 'Default',
            color: '',
            size: 'ALLSIZE',
          },
        ];

  for (const m of list) {
    const mSize = normalizeSizeToken(m.size || m.model_name || m.sku);
    const mColor = normalizeColorToken(m.color || m.model_name || m.sku);

    let bestVar = masterVariants[0];
    let bestScore = -1;
    let bestBasis: VisualVariantPairSuggestion['match_basis'] = 'fallback';

    for (const v of masterVariants) {
      const vSize = normalizeSizeToken(v.size || v.sku);
      const vColor = normalizeColorToken(v.color || v.sku);
      const sizeExact =
        mSize === vSize ||
        (mSize === 'ALLSIZE' && masterVariants.length === 1) ||
        (vSize === 'ALLSIZE' && list.length === 1);
      const colorExact = Boolean(
        mColor && vColor && (mColor === vColor || mColor.includes(vColor) || vColor.includes(mColor))
      );

      let photoScore = 0;
      if (m.dhash && v.dhash) {
        photoScore = computeVisualPhotoSimilarity(m, v).total;
      }

      let score = 0;
      let basis: VisualVariantPairSuggestion['match_basis'] = 'fallback';
      if (photoScore >= 82 && sizeExact) {
        score = 100 + photoScore + (colorExact ? 30 : 0);
        basis = 'photo+size';
      } else if (colorExact && sizeExact) {
        score = 160 + Math.round(photoScore * 0.3);
        basis = 'color+size';
      } else if (photoScore >= 86) {
        score = 120 + photoScore;
        basis = 'photo+size';
      } else if (sizeExact) {
        score = 80 + Math.round(photoScore * 0.4);
        basis = 'size_only';
      } else if (colorExact) {
        score = 65 + Math.round(photoScore * 0.4);
        basis = 'color+size';
      } else {
        score = Math.round(photoScore * 0.5);
        basis = 'fallback';
      }

      if (score > bestScore) {
        bestScore = score;
        bestVar = v;
        bestBasis = basis;
      }
    }

    pairs.push({
      marketplace_model_id: m.model_id,
      marketplace_sku: m.sku || m.model_id,
      marketplace_model_name: m.model_name || `${m.color} ${m.size}`.trim(),
      marketplace_color: m.color || '-',
      marketplace_size: m.size || '-',
      marketplace_image_url: m.image_url,
      master_variant_id: bestVar.variant_id,
      master_sku: bestVar.sku,
      master_color: bestVar.color,
      master_size: bestVar.size,
      master_image_url: bestVar.image_url,
      match_basis: bestBasis,
      pair_score: Math.min(100, Math.round(bestScore / 2)),
    });
  }

  return pairs;
}

/**
 * Cari pasangan Visual Photo Matching antara produk Marketplace yang BELUM terpetakan
 * melawan seluruh Master Produk (menggunakan dHash + Color Palette + kecocokan Size/Warna).
 */
export function findVisualPhotoMatches(params: {
  catalogItems: MarketplaceCatalogMediaItem[];
  masterProducts: MasterProductCandidate[];
  mappedItemKeys: Set<string>; // format: "shopee:<item_id>" atau "tiktok:<item_id>"
  minScore?: number;
}): VisualProductMatchSuggestion[] {
  const { catalogItems, masterProducts, mappedItemKeys, minScore = 72 } = params;
  const masterWithHash = masterProducts.filter((p) => p.dhash && p.dhash.length === 16);
  if (masterWithHash.length === 0) return [];

  const suggestions: VisualProductMatchSuggestion[] = [];

  for (const mp of catalogItems) {
    const key = `${mp.channel}:${mp.item_id}`;
    if (mappedItemKeys.has(key)) continue;
    if (!mp.dhash || mp.dhash.length !== 16) continue;

    let bestMaster: MasterProductCandidate | null = null;
    let bestSim = { total: 0, dhashScore: 0, colorScore: 0 };
    let bestTitleOverlap = 0;

    for (const mProd of masterWithHash) {
      // Bandingkan foto utama produk DAN juga cek apakah foto utama cocok dengan salah satu foto varian warna master
      let sim = computeVisualPhotoSimilarity(mp, mProd);
      for (const mv of mProd.variants) {
        if (mv.dhash && mv.dhash !== mProd.dhash) {
          const vSim = computeVisualPhotoSimilarity(mp, mv);
          if (vSim.total > sim.total) sim = vSim;
        }
      }
      // Juga cek jika salah satu foto varian marketplace cocok kuat dengan foto master
      for (const mm of mp.models) {
        if (mm.dhash && mm.dhash !== mp.dhash) {
          const mSim = computeVisualPhotoSimilarity(mm, mProd);
          if (mSim.total > sim.total + 4) {
            sim = {
              total: Math.round(mSim.total * 0.96),
              dhashScore: mSim.dhashScore,
              colorScore: mSim.colorScore,
            };
          }
        }
      }

      const tOverlap = titleTokenOverlap(mp.title, mProd.product_name);
      const mpCat = extractGarmentCategory(mp.title);
      const masterCat = extractGarmentCategory(mProd.product_name);
      const categoryConflict =
        mpCat !== 'unknown' && masterCat !== 'unknown' && mpCat !== masterCat;
      const penalizedTotal = categoryConflict ? Math.max(0, sim.total - 24) : sim.total;
      const effectiveRank = penalizedTotal + Math.round(tOverlap * 0.08);
      const bestRank = bestSim.total + Math.round(bestTitleOverlap * 0.08);
      if (effectiveRank > bestRank) {
        bestMaster = mProd;
        bestSim = { ...sim, total: penalizedTotal };
        bestTitleOverlap = tOverlap;
      }
    }

    if (!bestMaster || bestSim.total < minScore) continue;

    const confidence: VisualProductMatchSuggestion['confidence'] =
      bestSim.total >= 94 && bestSim.dhashScore >= 92 && bestSim.colorScore >= 92
        ? 'very_high'
        : bestSim.total >= 86
          ? 'high'
          : 'medium';

    const variantPairs = pairModelsToMasterVariants(mp.models, bestMaster.variants);

    suggestions.push({
      channel: mp.channel,
      marketplace_item_id: mp.item_id,
      marketplace_title: mp.title,
      marketplace_image_url: mp.image_url,
      marketplace_full_url: mp.full_url,
      marketplace_models_count: mp.models.length || 1,
      master_product_id: bestMaster.product_id,
      master_product_name: bestMaster.product_name,
      master_image_url: bestMaster.image_url,
      master_full_url: bestMaster.full_url,
      visual_score: bestSim.total,
      dhash_score: bestSim.dhashScore,
      color_score: bestSim.colorScore,
      title_overlap_pct: bestTitleOverlap,
      confidence,
      variant_pairs: variantPairs,
    });
  }

  suggestions.sort((a, b) => {
    if (b.visual_score !== a.visual_score) return b.visual_score - a.visual_score;
    return b.title_overlap_pct - a.title_overlap_pct;
  });

  return suggestions;
}

export function buildMasterProductsFromImages(
  variants: Array<{
    id: string;
    product_id: string;
    sku: string;
    color: string;
    size: string;
    stock_qty: number;
    product_name: string;
  }>,
  imgMap: ProductImagesMap
): MasterProductCandidate[] {
  const byProd = new Map<string, MasterProductCandidate>();
  for (const v of variants) {
    const pMedia = imgMap.by_product_id[v.product_id];
    const vMedia = imgMap.by_variant_id[v.id];
    const primary = pMedia || vMedia;
    let entry = byProd.get(v.product_id);
    if (!entry) {
      entry = {
        product_id: v.product_id,
        product_name: v.product_name,
        image_url: primary?.url || '',
        full_url: primary?.full_url || primary?.url,
        dhash: primary?.dhash || '',
        color_sig: primary?.color_sig || [],
        variants: [],
      };
      byProd.set(v.product_id, entry);
    } else if (!entry.dhash && primary?.dhash) {
      entry.image_url = primary.url;
      entry.full_url = primary.full_url || primary.url;
      entry.dhash = primary.dhash;
      entry.color_sig = primary.color_sig || [];
    }
    entry.variants.push({
      variant_id: v.id,
      sku: v.sku,
      color: v.color,
      size: v.size,
      stock_qty: v.stock_qty,
      image_url: vMedia?.url || pMedia?.url,
      dhash: vMedia?.dhash || pMedia?.dhash,
      color_sig: vMedia?.color_sig || pMedia?.color_sig,
    });
  }
  return Array.from(byProd.values());
}
