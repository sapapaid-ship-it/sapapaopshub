import { getSupabaseAdmin } from './supabase';
import { fetchAllRows } from './supabase-paginate';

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
  abu: ['abu', 'abu muda', 'abu misty', 'abu tua', 'abumuda', 'abumisty', 'grey', 'gray', 'misty'],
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
  dusty: ['dusty', 'dusty pink', 'pink dusty'],
  mint: ['mint', 'hijau mint', 'sage'],
  beige: ['beige', 'bege', 'krem'],
  nila: ['nila', 'lilac', 'ungu'],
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

export function normalizeCatalogText(s: string): string {
  return String(s || '')
    .toUpperCase()
    .replace(/WODERFUL/g, 'WONDERFUL')
    .replace(/WONDERFULL/g, 'WONDERFUL')
    .replace(/CROPE/g, 'CROP')
    .replace(/PIKSEL/g, 'PIXEL')
    .replace(/ALL\s*SIZE/g, 'ALLSIZE')
    .replace(/BROKEN\s*WHITE/g, 'BW')
    .replace(/MARUN/g, 'MAROON')
    .replace(/KREM/g, 'CREAM')
    .replace(/MOCCA|MOCHA/g, 'MOKA')
    .replace(/ONESET/g, 'ONE SET')
    .replace(/[^A-Z0-9\s/]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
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
    .replace(/ALLSIZE|ALL|FREE|FREESIZE|ONESIZE/g, 'ALLSIZE')
    .replace(/S-M|S\\M/g, 'S/M')
    .replace(/L-XL|L\\XL|L1XL|LIXL/g, 'L/XL')
    .replace(/M-L/g, 'M/L')
    .replace(/XL-XXL/g, 'XL/XXL')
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
  const { data } = await fetchAllRows<Record<string, unknown>>((from, to) =>
    supabase
      .from('product_variants')
      .select('id, product_id, sku, color, size, hpp, packing_cost, stock_qty, products(name)')
      .order('id', { ascending: true })
      .range(from, to)
  );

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

  function matchItem(input: {
    sku?: string;
    product_name?: string;
    color?: string;
    size?: string;
    raw_text?: string;
  }): SkuMatchResult {
    const skuRaw = String(input.sku || '').trim();
    if (skuRaw) {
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

    // Gabungkan query dari product_name + color + size (atau raw_text / sku)
    const qProd = normalizeCatalogText(input.product_name || '');
    const qColor = normalizeCatalogText(input.color || '');
    const qSize = normalizeSizeToken(input.size || '');
    const combinedQuery = normalizeCatalogText(
      [input.product_name, input.color, input.size, input.sku, input.raw_text]
        .filter(Boolean)
        .join(' ')
    );

    if (combinedQuery) {
      const hitBySig =
        compactSkuMap.get(compactCatalogToken(combinedQuery)) ??
        sigSkuMap.get(buildSkuSignature(combinedQuery));
      if (hitBySig) {
        return {
          matched: hitBySig,
          confidence: 'exact',
          candidates: [
            {
              variant_id: hitBySig.id,
              sku: hitBySig.sku,
              product_name: hitBySig.product_name,
              color: hitBySig.color,
              size: hitBySig.size,
              stock_qty: hitBySig.stock_qty,
              score: 98,
            },
          ],
        };
      }
    }

    const qProdTokens = qProd
      .split(/\s+/)
      .filter((t) => t.length >= 1);
    const allQueryTokens = combinedQuery
      .split(/\s+/)
      .filter((t) => t.length >= 1);

    const scored: Array<{ v: CatalogVariantEntry; score: number }> = [];

    for (const v of variants) {
      const vProd = normalizeCatalogText(v.product_name);
      const vProdTokens = vProd.split(/\s+/).filter(Boolean);
      const vSkuNorm = normalizeCatalogText(v.sku);

      // 1. Skor nama produk (bobot 55)
      let prodScore = 0;
      if (qProd && vProd) {
        if (qProd === vProd) {
          prodScore = 1.0;
        } else {
          // Token-level best match
          let sum = 0;
          for (const qt of qProdTokens) {
            let best = 0;
            for (const vt of vProdTokens) {
              best = Math.max(best, tokenSimilarity(qt, vt));
            }
            sum += best;
          }
          const avgQ = qProdTokens.length > 0 ? sum / qProdTokens.length : 0;
          const wholeSim = tokenSimilarity(
            qProd.replace(/\s+/g, ''),
            vProd.replace(/\s+/g, '')
          );
          prodScore = Math.max(avgQ, wholeSim);
          // Bonus sedikit jika query adalah prefix nama produk (mis. "1987" -> "1987 One Set", "Wonderful" -> "Wonderfull 81")
          if (vProd.startsWith(qProd) && qProd.length >= 2) {
            prodScore = Math.max(prodScore, 0.88);
          }
        }
      } else if (allQueryTokens.length > 0) {
        let hits = 0;
        for (const qt of allQueryTokens) {
          if (vSkuNorm.includes(qt)) hits += 1;
        }
        prodScore = hits / Math.max(1, allQueryTokens.length);
      }

      if (prodScore < 0.45) continue;

      // 2. Skor warna (bobot 28)
      const cScore = qColor ? colorMatchScore(qColor, v.color) : 0;
      if (qColor && cScore < 0.5) {
        // Penalti kuat bila user menyebut warna tapi warna varian sama sekali berbeda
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
        total += sScore > 0 ? sScore * 17 : -12;
      } else {
        total += 8;
      }

      scored.push({ v, score: Math.round(total) });
    }

    scored.sort((a, b) => b.score - a.score || b.v.stock_qty - a.v.stock_qty);

    const topCandidates: SkuMatchCandidate[] = scored.slice(0, 6).map((x) => ({
      variant_id: x.v.id,
      sku: x.v.sku,
      product_name: x.v.product_name,
      color: x.v.color,
      size: x.v.size,
      stock_qty: x.v.stock_qty,
      score: x.score,
    }));

    if (scored.length === 0 || scored[0].score < 58) {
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
  // Cek pola penjumlahan seperti "1+1+8+34" atau "11 + 47 + 120"
  if (/^\d+(?:\s*\+\s*\d+)+$/.test(str)) {
    return str
      .split('+')
      .reduce((sum, part) => sum + Math.max(0, parseInt(part.trim(), 10) || 0), 0);
  }
  const cleaned = str.replace(/pcs|buah|potong|lusin/gi, '').trim();
  if (/^\d+(?:\s*\+\s*\d+)+$/.test(cleaned)) {
    return cleaned
      .split('+')
      .reduce((sum, part) => sum + Math.max(0, parseInt(part.trim(), 10) || 0), 0);
  }
  const num = parseFloat(cleaned.replace(/[^0-9.]/g, ''));
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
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

    // Ambil angka / penjumlahan qty di akhir baris: "... 1 + 1 + 8 + 34" atau "... 16" atau "... x20"
    const qtyMatch = rawLine.match(/(?:[x×=:]\s*)?(\d+(?:\s*\+\s*\d+)*)\s*(?:pcs)?\s*$/i);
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
