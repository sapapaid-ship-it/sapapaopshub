import { getSupabaseAdmin } from './supabase';
import { fetchAllRows } from './supabase-paginate';
import { parseIdIntQty } from './number-parser';

export interface CatalogVariantEntry {
  id: string;
  product_id: string;
  product_name: string;
  sku: string;
  color: string;
  size: string;
  hpp: number;
  packing_cost: number;
  stock_qty: number;
}

export interface SkuMatchCandidate {
  variant_id: string;
  sku: string;
  product_name: string;
  color: string;
  size: string;
  stock_qty: number;
  score: number;
}

export interface SkuMatchResult {
  matched: CatalogVariantEntry | null;
  confidence: 'exact' | 'fuzzy' | 'ambiguous' | 'unmatched';
  candidates: SkuMatchCandidate[];
}

export interface ParsedStockLine {
  raw_text: string;
  product_name: string;
  color: string;
  size: string;
  qty: number;
  sku_hint?: string;
}

const COLOR_SYNONYMS: Record<string, string[]> = {
  bw: ['bw', 'brokenwhite', 'broken white', 'putih tulang'],
  brokenwhite: ['bw', 'brokenwhite', 'broken white'],
  abu: ['abu', 'abu muda', 'abu misty', 'abu tua', 'abumuda', 'abumisty', 'grey', 'gray', 'misty', 'abu - abu'],
  muda: ['abu muda', 'abumuda', 'muda'],
  abumuda: ['abu muda', 'abumuda', 'muda', 'abu'],
  abumisty: ['abu misty', 'abumisty', 'misty', 'abu'],
  misty: ['abu misty', 'abumisty', 'misty', 'abu'],
  hitam: ['hitam', 'black', 'htm'],
  black: ['hitam', 'black'],
  putih: ['putih', 'white', 'pth'],
  white: ['putih', 'white'],
  maroon: ['maroon', 'marun', 'merah marun'],
  marun: ['maroon', 'marun'],
  cream: ['cream', 'krem', 'crem'],
  krem: ['cream', 'krem'],
  kopi: ['kopi', 'coffee', 'coklat tua', 'dark brown'],
  moka: ['moka', 'mocca', 'mocha'],
  mocca: ['moka', 'mocca', 'mocha'],
  navy: ['navy', 'dongker', 'biru dongker'],
  denim: ['denim', 'biru denim'],
  dusty: ['dusty', 'dusty pink', 'pink dusty', 'fairy rose', 'fairyrose'],
  fairyrose: ['fairy rose', 'fairyrose', 'dusty', 'dusty pink', 'pink dusty'],
  pink: ['pink', 'pink baby', 'pink dusty', 'dusty pink', 'c pink'],
  mint: ['mint', 'hijau mint', 'sage', 'sage green'],
  beige: ['beige', 'bege', 'beigi', 'krem'],
  nila: ['nila', 'lilac', 'ungu'],
  moodindigo: ['mood indigo', 'moodindigo', 'indigo', 'biru'],
};

const KNOWN_COLOR_WORDS = new Set<string>([
  'hitam',
  'black',
  'putih',
  'white',
  'bw',
  'broken',
  'maroon',
  'marun',
  'cream',
  'krem',
  'crem',
  'kopi',
  'coffee',
  'moka',
  'mocca',
  'mocha',
  'navy',
  'dongker',
  'denim',
  'dusty',
  'pink',
  'mint',
  'sage',
  'beige',
  'nila',
  'abu',
  'misty',
  'muda',
  'tua',
  'coklat',
  'coksu',
  'hijau',
  'biru',
  'merah',
  'kuning',
  'ungu',
  'lilac',
  'army',
  'olive',
  'caramel',
  'terracotta',
  'bata',
  'emerald',
  'botol',
  'ivory',
  'oat',
  'khaki',
  'grey',
  'gray',
  'brown',
]);

const MARKETING_STOP_WORDS = new Set<string>([
  'SWEATER',
  'JAKET',
  'JACKET',
  'HOODIE',
  'CARDIGAN',
  'OUTER',
  'ATASAN',
  'BAWAHAN',
  'BAJU',
  'CELANA',
  'WANITA',
  'PRIA',
  'CEWEK',
  'COWOK',
  'UNISEX',
  'REMAJA',
  'DEWASA',
  'OVERSIZE',
  'OVERSIZED',
  'KOREAN',
  'STYLE',
  'CASUAL',
  'BASIC',
  'SIMPLE',
  'TEBAL',
  'WINTER',
  'FLEECE',
  'BULU',
  'DOMBA',
  'KERAH',
  'PANJANG',
  'PENDEK',
  'PREMIUM',
  'ORIGINAL',
  'TERBARU',
  'MURAH',
  'PROMO',
  'COD',
  'FASHION',
  'OUTFIT',
  'ALL',
  'SIZE',
  'ALLSIZE',
  'FIT',
  'TO',
  'LD',
  'CM',
  'BY',
  'SAPAPA',
]);

const MULTI_WORD_COLORS = [
  'abu muda',
  'abu misty',
  'abu tua',
  'abu - abu',
  'broken white',
  'cream tua',
  'cream muda',
  'dusty pink',
  'pink dusty',
  'pink baby',
  'pink fanta',
  'fairy rose',
  'mood indigo',
  'ice blue',
  'hijau mint',
  'hijau botol',
  'biru dongker',
  'biru denim',
  'coklat tua',
  'coklat muda',
  'merah marun',
  'dark grey',
  'light grey',
  'soft pink',
  'baby pink',
  'sage green',
  'army green',
  'steel blue',
  'sky blue',
  'off white',
];

/**
 * Ekstrak warna bersih dari ujung teks variasi/judul marketplace.
 * Contoh: "Sweater Halfzip Kerah Wanita Barton Korean Style Fit Fleece Atasan Wanita Basic Cream" -> "Cream"
 * Contoh: "Sweater Wanita Good Time One Set ... Oversize Abu Muda" -> "Abu Muda"
 */
export function extractTrailingColor(raw: string): string {
  const clean = String(raw || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';

  const lower = clean.toLowerCase();
  for (const mwc of MULTI_WORD_COLORS) {
    if (lower.endsWith(mwc)) {
      return clean.slice(clean.length - mwc.length).trim();
    }
  }

  const words = clean.split(/\s+/).filter(Boolean);
  if (words.length === 1) return clean;
  if (words.length === 2) {
    const firstClean = words[0].toLowerCase().replace(/[^a-z]/g, '');
    const secondClean = words[1].toLowerCase().replace(/[^a-z]/g, '');
    // Jika pola "<Model> <Warna>" (mis. "Barton Dusty", "1986 Marun", "Fun Hitam"), ambil HANYA kata warna di ujung!
    if (KNOWN_COLOR_WORDS.has(secondClean) && !KNOWN_COLOR_WORDS.has(firstClean)) {
      return words[1];
    }
    return clean;
  }

  // Cek 2 kata terakhir jika sama-sama kata warna (mis. "Hitam Bw" -> ambil warna terakhir "Bw", kecuali multi-word color)
  const lastWord = words[words.length - 1];
  const lastClean = lastWord.toLowerCase().replace(/[^a-z]/g, '');
  if (KNOWN_COLOR_WORDS.has(lastClean)) {
    return lastWord;
  }

  // Cek mundur 1 kata jika kata terakhir bukan warna
  const prevWord = words[words.length - 2];
  const prevClean = prevWord.toLowerCase().replace(/[^a-z]/g, '');
  if (KNOWN_COLOR_WORDS.has(prevClean)) {
    return prevWord;
  }

  return words.slice(-2).join(' ');
}

export function normalizeCatalogText(s: string): string {
  return String(s || '')
    .toUpperCase()
    .replace(/WODERFUL/g, 'WONDERFUL')
    .replace(/WONDERFULL/g, 'WONDERFUL')
    .replace(/CROPE/g, 'CROP')
    .replace(/PIKSEL/g, 'PIXEL')
    .replace(/ABU\s*MISRTY/g, 'ABU MISTY')
    .replace(/ABU\s*-\s*ABU/g, 'ABU')
    .replace(/BEIGI/g, 'BEIGE')
    .replace(/BURGUNDRI/g, 'BURGUNDY')
    .replace(/CAPPURCINO/g, 'CAPPUCINO')
    .replace(/PUITH/g, 'PUTIH')
    .replace(/ALL\s*SIZE/g, 'ALLSIZE')
    .replace(/BROKEN\s*WHITE/g, 'BW')
    .replace(/MARUN/g, 'MAROON')
    .replace(/KREM/g, 'CREAM')
    .replace(/MOCCA|MOCHA/g, 'MOKA')
    .replace(/ONE\s*SET/g, 'ONESET')
    .replace(/[^A-Z0-9\s/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function stripMarketingNoise(normText: string): string {
  const toks = normText.split(/\s+/).filter(Boolean);
  const kept = toks.filter((t) => !MARKETING_STOP_WORDS.has(t));
  return kept.length > 0 ? kept.join(' ') : normText;
}

export function compactCatalogToken(s: string): string {
  return normalizeCatalogText(s).replace(/[^A-Z0-9]/g, '');
}

export function buildSkuSignature(s: string): string {
  return normalizeCatalogText(s)
    .split(/[\s/\-]+/)
    .map((t) => t.replace(/[^A-Z0-9]/g, ''))
    .filter(Boolean)
    .sort()
    .join('|');
}

export function normalizeSizeToken(s: string): string {
  const clean = String(s || '')
    .toUpperCase()
    .replace(/\s+/g, '')
    .replace(/^(ALLSIZE|ALL|FREESIZE|FREE|ONESIZE)$/, 'ALLSIZE')
    .replace(/^S[-\\]M$/, 'S/M')
    .replace(/^(L[-\\]XL|L1XL|LIXL)$/, 'L/XL')
    .replace(/^M[-\\]L$/, 'M/L')
    .replace(/^XL[-\\]XXL$/, 'XL/XXL')
    .trim();
  return clean;
}

function levenshtein(a: string, b: string): number {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  const curr = new Array<number>(b.length + 1);
  for (let i = 1; i <= a.length; i++) {
    curr[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function tokenSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  if (a.includes(b) || b.includes(a)) {
    const ratio = Math.min(a.length, b.length) / Math.max(a.length, b.length);
    return 0.72 + ratio * 0.25;
  }
  const maxLen = Math.max(a.length, b.length);
  const dist = levenshtein(a, b);
  const sim = 1 - dist / maxLen;
  return sim >= 0.65 ? sim : 0;
}

function colorMatchScore(queryColor: string, variantColor: string): number {
  const q = normalizeCatalogText(queryColor).toLowerCase();
  const v = normalizeCatalogText(variantColor).toLowerCase();
  if (!q) return 0;
  if (!v || v === '-') return 0;
  const qc = q.replace(/\s+/g, '');
  const vc = v.replace(/\s+/g, '');
  if (q === v || qc === vc) return 1.0;

  const qSyns = COLOR_SYNONYMS[q] ?? COLOR_SYNONYMS[qc] ?? [q];
  const vSyns = COLOR_SYNONYMS[v] ?? COLOR_SYNONYMS[vc] ?? [v];
  for (const s of qSyns) {
    if (s === v || s.replace(/\s+/g, '') === vc) return 0.92;
  }
  for (const s of vSyns) {
    if (s === q || s.replace(/\s+/g, '') === qc) return 0.92;
  }
  if (v.includes(q) || q.includes(v)) return 0.8;
  return tokenSimilarity(qc, vc) * 0.85;
}

function sizeMatchScore(querySize: string, variantSize: string): number {
  const q = normalizeSizeToken(querySize);
  const v = normalizeSizeToken(variantSize);
  if (!q) return 0;
  if (q === v) return 1.0;
  if (q === 'ALLSIZE' && (v === 'ALLSIZE' || v === '-')) return 1.0;
  if (v.includes('/') && v.split('/').includes(q)) return 0.72;
  return 0;
}

export async function loadCatalogMatcher(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>
) {
  const { data, error } = await fetchAllRows<Record<string, unknown>>((from, to) =>
    supabase
      .from('product_variants')
      .select('id, product_id, sku, color, size, hpp, packing_cost, stock_qty, products(name)')
      .order('id', { ascending: true })
      .range(from, to)
  );
  if (error) {
    throw new Error(`Gagal memuat katalog Master Produk dari database: ${error.message}`);
  }

  const variants: CatalogVariantEntry[] = data.map((v) => {
    const prod = v.products as { name?: string } | null;
    return {
      id: String(v.id),
      product_id: String(v.product_id),
      product_name: String(prod?.name || '').trim(),
      sku: String(v.sku || '').trim(),
      color: String(v.color || '-').trim(),
      size: String(v.size || 'All Size').trim(),
      hpp: Number(v.hpp || 0),
      packing_cost: Number(v.packing_cost || 0),
      stock_qty: Number(v.stock_qty || 0),
    };
  });

  const exactSkuMap = new Map<string, CatalogVariantEntry>();
  const compactSkuMap = new Map<string, CatalogVariantEntry>();
  const sigSkuMap = new Map<string, CatalogVariantEntry>();

  for (const v of variants) {
    exactSkuMap.set(v.sku.toUpperCase(), v);
    const comp = compactCatalogToken(v.sku);
    if (comp && !compactSkuMap.has(comp)) compactSkuMap.set(comp, v);
    const sig = buildSkuSignature(v.sku);
    if (sig && !sigSkuMap.has(sig)) sigSkuMap.set(sig, v);
  }

  function parseStructuredFromSku(skuStr: string): {
    model: string;
    size: string;
    color: string;
  } {
    const clean = String(skuStr || '').trim();
    if (!clean) return { model: '', size: '', color: '' };

    // Pola umum katalog / marketplace multi-toko: "MODEL - SIZE - COLOR" atau "MODEL - COLOR - SIZE"
    const dashParts = clean
      .split(/\s*[-_|]\s*/)
      .map((p) => p.trim())
      .filter(Boolean);

    if (dashParts.length >= 3) {
      const sizeRe =
        /^(S|M|L|XL|XXL|XXXL|2XL|3XL|S\/M|L\/XL|M\/L|XL\/XXL|SM|LXL|ALL\s*SIZE|ALLSIZE|FREE\s*SIZE)$/i;
      const normSz = (s: string) =>
        normalizeSizeToken(s.replace(/^SM$/i, 'S/M').replace(/^LXL$/i, 'L/XL'));

      // Cari token ukuran di posisi mana saja setelah indeks 0 (mendukung "MODEL-SIZE-COLOR", "PREFIX-MODEL-SIZE-COLOR", maupun "MODEL-COLOR-SIZE")
      const sizeIdx = dashParts.findIndex((p, idx) => idx >= 1 && sizeRe.test(p));
      if (sizeIdx >= 1) {
        if (sizeIdx < dashParts.length - 1) {
          return {
            model: dashParts.slice(0, sizeIdx).join(' '),
            size: normSz(dashParts[sizeIdx]),
            color: extractTrailingColor(dashParts.slice(sizeIdx + 1).join(' ')),
          };
        }
        return {
          model: dashParts[0],
          color: extractTrailingColor(dashParts.slice(1, sizeIdx).join(' ')),
          size: normSz(dashParts[sizeIdx]),
        };
      }
    }

    // Pola tanpa dash: cari ukuran & warna dari teks SKU
    let body = clean;
    let size = '';
    const sizeMatch = body.match(
      /(?:^|[\s\-_,])(S\s*[/\\\-]\s*M|L\s*[/\\\-]\s*XL|M\s*[/\\\-]\s*L|XL\s*[/\\\-]\s*XXL|ALL\s*SIZE|ALLSIZE|XXXL|XXL|XL|S|M|L)(?=$|[\s\-_,])/i
    );
    if (sizeMatch) {
      size = normalizeSizeToken(sizeMatch[1]);
      body = (
        body.slice(0, sizeMatch.index) +
        ' ' +
        body.slice((sizeMatch.index ?? 0) + sizeMatch[0].length)
      )
        .replace(/\s+/g, ' ')
        .trim();
    }
    const color = extractTrailingColor(body);
    const model =
      color && body.toLowerCase().endsWith(color.toLowerCase())
        ? body.slice(0, body.length - color.length).replace(/[-_,]+$/g, '').trim()
        : body;
    return { model, size, color: model ? color : '' };
  }

  function matchItem(input: {
    sku?: string;
    product_name?: string;
    color?: string;
    size?: string;
    raw_text?: string;
  }): SkuMatchResult {
    const skuRaw = String(input.sku || '').trim();
    if (skuRaw && skuRaw.toUpperCase() !== 'UNKNOWN') {
      const hitExact =
        exactSkuMap.get(skuRaw.toUpperCase()) ??
        compactSkuMap.get(compactCatalogToken(skuRaw)) ??
        sigSkuMap.get(buildSkuSignature(skuRaw));
      if (hitExact) {
        return {
          matched: hitExact,
          confidence: 'exact',
          candidates: [
            {
              variant_id: hitExact.id,
              sku: hitExact.sku,
              product_name: hitExact.product_name,
              color: hitExact.color,
              size: hitExact.size,
              stock_qty: hitExact.stock_qty,
              score: 100,
            },
          ],
        };
      }
    }

    // PRIORITAS #1 MULTI-TOKO: Dekomposisi dari SKU terlebih dahulu (karena tiap toko sering beda judul produk tapi SKU hampir sama!)
    const skuParsed =
      skuRaw && skuRaw.toUpperCase() !== 'UNKNOWN'
        ? parseStructuredFromSku(skuRaw)
        : { model: '', size: '', color: '' };

    const rawProdClean = String(input.product_name || '')
      .replace(/\([^)]*\)/g, ' ')
      .replace(/,/g, ' ')
      .replace(/\s+/g, ' ')
      .trim();

    // Abaikan SKU yang murni angka panjang (>=6 digit, biasanya ID internal TikTok/Shopee, bukan kode model seperti "33" atau "1986")
    const isNumericMarketplaceId = /^\d{6,}$/.test(skuParsed.model.replace(/\s+/g, ''));
    const skuModelClean = isNumericMarketplaceId ? '' : skuParsed.model;

    // Jika SKU kosong/UNKNOWN atau tidak mengandung warna/ukuran, bantu ekstrak dari nama produk
    const prodParsed =
      (!skuModelClean || !skuParsed.color || !skuParsed.size) && rawProdClean
        ? parseStructuredFromSku(rawProdClean)
        : { model: '', size: '', color: '' };

    // Pilih nama model inti dari SKU jika tersedia; fallback ke product_name (bersih dari kata marketing)
    const qProdRaw = skuModelClean || prodParsed.model || rawProdClean;
    const qProd = stripMarketingNoise(normalizeCatalogText(qProdRaw));
    const qColor = normalizeCatalogText(
      input.color
        ? extractTrailingColor(input.color)
        : skuParsed.color || prodParsed.color
    );
    const qSize = normalizeSizeToken(input.size || skuParsed.size || prodParsed.size);

    // Jika tidak ada nama model sama sekali (mis. cuma "Produk (Hitam, L)" atau "Produk TikTok Shop"), jangan asal cocokkan!
    const nonGenericModel = qProd
      .replace(/\b(PRODUK|TIKTOK|SHOP|SHOPEE|LAZADA|ITEM|BARANG)\b/g, '')
      .trim();
    if (!nonGenericModel) {
      return { matched: null, confidence: 'unmatched', candidates: [] };
    }

    const cleanComposed = [qProd, qSize, qColor].filter(Boolean).join(' ');
    if (cleanComposed) {
      const hitByClean =
        compactSkuMap.get(compactCatalogToken(cleanComposed)) ??
        sigSkuMap.get(buildSkuSignature(cleanComposed));
      if (hitByClean) {
        return {
          matched: hitByClean,
          confidence: 'exact',
          candidates: [
            {
              variant_id: hitByClean.id,
              sku: hitByClean.sku,
              product_name: hitByClean.product_name,
              color: hitByClean.color,
              size: hitByClean.size,
              stock_qty: hitByClean.stock_qty,
              score: 98,
            },
          ],
        };
      }
    }

    const scoreAgainstQuery = (
      queryProdText: string,
      minThreshold: number
    ): { scored: Array<{ v: CatalogVariantEntry; score: number }>; topCandidates: SkuMatchCandidate[] } => {
      const qTokens = queryProdText.split(/\s+/).filter((t) => t.length >= 1);
      const combinedQuery = stripMarketingNoise(
        normalizeCatalogText(
          [queryProdText, rawProdClean, qColor, qSize, input.raw_text]
            .filter(Boolean)
            .join(' ')
        )
      );
      const allQueryTokens = combinedQuery
        .split(/\s+/)
        .filter((t) => t.length >= 1);

      const list: Array<{ v: CatalogVariantEntry; score: number }> = [];

      for (const v of variants) {
        const vProd = normalizeCatalogText(v.product_name);
        const vProdCore = stripMarketingNoise(vProd);
        const vProdTokens = vProd.split(/\s+/).filter(Boolean);
        const vCoreTokens = vProdCore.split(/\s+/).filter(Boolean);
        const vSkuNorm = normalizeCatalogText(v.sku);

        // 1. Skor nama produk / model SKU inti (bobot 55)
        let prodScore = 0;
        if (queryProdText && vProd) {
          if (queryProdText === vProd || queryProdText === vProdCore) {
            prodScore = 1.0;
          } else {
            let sum = 0;
            const targetTokens = vCoreTokens.length > 0 ? vCoreTokens : vProdTokens;
            for (const qt of qTokens) {
              let best = 0;
              for (const vt of targetTokens) {
                best = Math.max(best, tokenSimilarity(qt, vt));
              }
              for (const vt of vProdTokens) {
                best = Math.max(best, tokenSimilarity(qt, vt));
              }
              sum += best;
            }
            const avgQ = qTokens.length > 0 ? sum / qTokens.length : 0;
            const wholeSim = Math.max(
              tokenSimilarity(queryProdText.replace(/\s+/g, ''), vProd.replace(/\s+/g, '')),
              tokenSimilarity(queryProdText.replace(/\s+/g, ''), vProdCore.replace(/\s+/g, ''))
            );
            prodScore = Math.max(avgQ, wholeSim);
            if (
              (vProd.startsWith(`${queryProdText} `) ||
                vProdCore.startsWith(`${queryProdText} `) ||
                queryProdText.startsWith(`${vProd} `) ||
                queryProdText.startsWith(`${vProdCore} `)) &&
              queryProdText.length >= 2
            ) {
              prodScore = Math.max(prodScore, 0.92);
            }
          }
        } else if (allQueryTokens.length > 0) {
          let hits = 0;
          for (const qt of allQueryTokens) {
            if (vSkuNorm.includes(qt)) hits += 1;
          }
          prodScore = hits / Math.max(1, allQueryTokens.length);
        }

        if (prodScore < minThreshold) continue;

        // 2. Skor warna (bobot 28)
        const cScore = qColor ? colorMatchScore(qColor, v.color) : 0;
        if (qColor && cScore < 0.5) {
          continue;
        }

        // 3. Skor ukuran (bobot 17)
        const sScore = qSize ? sizeMatchScore(qSize, v.size) : 0;

        let total = prodScore * 55;
        if (qColor) {
          total += cScore * 28;
        } else {
          total += 12;
        }
        if (qSize) {
          total += sScore > 0 ? sScore * 17 : -14;
        } else {
          total += 8;
        }

        list.push({ v, score: Math.round(total) });
      }

      list.sort((a, b) => b.score - a.score || b.v.stock_qty - a.v.stock_qty);
      const cands: SkuMatchCandidate[] = list.slice(0, 6).map((x) => ({
        variant_id: x.v.id,
        sku: x.v.sku,
        product_name: x.v.product_name,
        color: x.v.color,
        size: x.v.size,
        stock_qty: x.v.stock_qty,
        score: x.score,
      }));
      return { scored: list, topCandidates: cands };
    };

    let { scored, topCandidates } = scoreAgainstQuery(qProd, 0.52);

    // Fallback aman: jika kode SKU toko memakai kode acak/berbeda namun nama produk sebenarnya mengandung nama model katalog
    if ((scored.length === 0 || scored[0].score < 64) && skuModelClean && rawProdClean) {
      const titleProd = stripMarketingNoise(normalizeCatalogText(rawProdClean));
      if (titleProd && titleProd !== qProd) {
        const fb = scoreAgainstQuery(titleProd, 0.6);
        if (fb.scored.length > 0 && fb.scored[0].score >= 68) {
          scored = fb.scored;
          topCandidates = fb.topCandidates;
        }
      }
    }

    if (scored.length === 0 || scored[0].score < 64) {
      return { matched: null, confidence: 'unmatched', candidates: topCandidates };
    }

    const best = scored[0];
    const second = scored[1];
    const isExact = best.score >= 88 && (!second || best.score - second.score >= 4);
    const isAmbiguous =
      Boolean(second) && best.score - second.score <= 2 && best.score < 92;

    return {
      matched: best.v,
      confidence: isExact ? 'exact' : isAmbiguous ? 'ambiguous' : 'fuzzy',
      candidates: topCandidates,
    };
  }

  return { variants, matchItem };
}

/**
 * Evaluasi angka atau penjumlahan sederhana seperti "1 + 1 + 8 + 34" -> 44
 */
export function evaluateQtyExpression(raw: unknown): number {
  if (typeof raw === 'number') {
    return Number.isFinite(raw) ? Math.max(0, Math.round(raw)) : 0;
  }
  const str = String(raw ?? '').trim();
  if (!str) return 0;
  // Tangani satuan lusin ("2 lusin" / "1,5 lsn" -> 24 / 18 pcs) dan kodi ("1 kodi" -> 20 pcs)
  const lusinMatch = str.match(/^(\d+(?:[.,]\d+)?)\s*(?:lusin|lsn)\b/i);
  if (lusinMatch) {
    const val = Number(lusinMatch[1].replace(',', '.'));
    return Number.isFinite(val) ? Math.max(0, Math.round(val * 12)) : 0;
  }
  const kodiMatch = str.match(/^(\d+(?:[.,]\d+)?)\s*kodi\b/i);
  if (kodiMatch) {
    const val = Number(kodiMatch[1].replace(',', '.'));
    return Number.isFinite(val) ? Math.max(0, Math.round(val * 20)) : 0;
  }
  return parseIdIntQty(str);
}

/**
 * Parser catatan teks / tulisan tangan Barang Masuk, contoh:
 *   "Barton cream L/XL 1 + 1 + 8 + 34"
 *   "Fun cream L/XL 18"
 *   "hitam S/M 1" (mewarisi nama produk "Fun" dari baris sebelumnya)
 *   "33 maroon 11 + 47 + 120"
 */
export function parseFreeTextStockLines(text: string): ParsedStockLine[] {
  const lines = String(text || '')
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);

  const out: ParsedStockLine[] = [];
  let lastProductName = '';

  for (const rawLine of lines) {
    // Lewati baris header tanggal seperti "Kamis, 3 Des"
    if (/^(senin|selasa|rabu|kamis|jumat|sabtu|minggu)\b/i.test(rawLine) && !/\d+\s*$/.test(rawLine)) {
      continue;
    }

    // Jika berformat tabel tab / pipe: SKU/Produk | Warna | Ukuran | Qty
    if (rawLine.includes('\t') || rawLine.includes('|')) {
      const cols = rawLine.split(/\t|\|/).map((c) => c.trim());
      if (cols.length >= 2) {
        const lastQty = evaluateQtyExpression(cols[cols.length - 1]);
        if (lastQty > 0) {
          const prod = cols[0] || lastProductName;
          const color = cols.length >= 3 ? cols[1] : '';
          const size = cols.length >= 4 ? cols[2] : '';
          if (prod) lastProductName = prod;
          out.push({
            raw_text: rawLine,
            product_name: prod,
            color,
            size,
            qty: lastQty,
            sku_hint: cols.length === 2 ? cols[0] : undefined,
          });
          continue;
        }
      }
    }

    // Ambil angka / penjumlahan qty / satuan lusin/kodi di akhir baris: "... 1 + 1 + 8 + 34", "... 16 pcs", "... 2 lusin"
    const qtyMatch = rawLine.match(
      /(?:[x×=:]\s*)?(\d+(?:[.,]\d+)?(?:\s*\+\s*\d+)*\s*(?:lusin|lsn|kodi|pcs|buah|potong)?)\s*$/i
    );
    if (!qtyMatch) continue;
    const qty = evaluateQtyExpression(qtyMatch[1]);
    if (qty <= 0) continue;

    let body = rawLine.slice(0, qtyMatch.index).trim();
    if (!body) continue;

    // Ekstrak ukuran jika ada (S/M, L/XL, M/L, XL/XXL, All Size, XXXL, XXL, XL, S, M, L)
    let size = '';
    const sizeMatch = body.match(
      /(?:^|[\s\-])(S\s*[/\\\-]\s*M|L\s*[/\\\-]\s*XL|M\s*[/\\\-]\s*L|XL\s*[/\\\-]\s*XXL|ALL\s*SIZE|ALLSIZE|XXXL|XXL|XL|S|M|L)(?=$|[\s\-])/i
    );
    if (sizeMatch) {
      size = normalizeSizeToken(sizeMatch[1]);
      body = (
        body.slice(0, sizeMatch.index) +
        ' ' +
        body.slice((sizeMatch.index ?? 0) + sizeMatch[0].length)
      )
        .replace(/\s+/g, ' ')
        .trim();
    }

    // Pisahkan nama produk & warna (cari kata warna dari belakang)
    const tokens = body.split(/\s+/).filter(Boolean);
    let colorTokens: string[] = [];
    let prodTokens: string[] = [...tokens];

    // Cek 2 kata terakhir (mis. "abu muda", "abu misty", "broken white", "dusty pink")
    if (tokens.length >= 2) {
      const lastTwo = `${tokens[tokens.length - 2]} ${tokens[tokens.length - 1]}`.toLowerCase();
      if (
        ['abu muda', 'abu misty', 'abu tua', 'broken white', 'dusty pink', 'hijau mint', 'hijau botol', 'biru dongker'].includes(
          lastTwo
        )
      ) {
        colorTokens = tokens.slice(-2);
        prodTokens = tokens.slice(0, -2);
      }
    }
    if (colorTokens.length === 0 && tokens.length >= 1) {
      const lastWord = tokens[tokens.length - 1].toLowerCase().replace(/[^a-z]/g, '');
      if (KNOWN_COLOR_WORDS.has(lastWord)) {
        colorTokens = [tokens[tokens.length - 1]];
        prodTokens = tokens.slice(0, -1);
      }
    }

    let productName = prodTokens.join(' ').trim();
    const color = colorTokens.join(' ').trim();

    // Jika baris hanya berisi warna + size + qty (seperti "hitam S/M 1" setelah "Fun cream L/XL 18"), warisi nama produk baris sebelumnya
    if (!productName && color && lastProductName) {
      productName = lastProductName;
    } else if (productName) {
      lastProductName = productName;
    }

    if (!productName && !color) continue;

    out.push({
      raw_text: rawLine,
      product_name: productName,
      color,
      size,
      qty,
    });
  }

  return out;
}
