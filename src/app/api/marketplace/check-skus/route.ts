import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { requireRole } from '@/lib/auth';
import { loadCatalogMatcher } from '@/lib/sku-matcher';
import { getOrComputeCached } from '@/lib/server-ttl-cache';

export const runtime = 'nodejs';
export const maxDuration = 60;

interface CheckSkuInputRow {
  sku?: string;
  product_name?: string;
  color?: string;
  size?: string;
  variant_id?: string;
  qty?: number;
}

async function loadPriceMap(
  supabase: NonNullable<ReturnType<typeof getSupabaseAdmin>>
) {
  const { data: priceRows, error } = await fetchAllRows<Record<string, unknown>>(
    (from, to) =>
      supabase
        .from('product_variants')
        .select(
          'id, harga_jual_shopee, harga_jual_tiktok, harga_jual_lazada, harga_reseller, harga_fix'
        )
        .order('id', { ascending: true })
        .range(from, to)
  );
  if (error) {
    throw new Error(`Gagal memuat harga katalog: ${error.message}`);
  }
  const map = new Map<
    string,
    { shopee: number; tiktok: number; lazada: number; reseller: number; fix: number }
  >();
  for (const p of priceRows) {
    map.set(String(p.id), {
      shopee: Number(p.harga_jual_shopee || 0),
      tiktok: Number(p.harga_jual_tiktok || 0),
      lazada: Number(p.harga_jual_lazada || 0),
      reseller: Number(p.harga_reseller || 0),
      fix: Number(p.harga_fix || 0),
    });
  }
  return map;
}

export async function GET() {
  const auth = await requireRole(['owner', 'viewer', 'admin_gudang'], 'upload');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, is_demo: true, catalog_options: [] });
  }

  try {
    const catalogOptions = await getOrComputeCached('marketplace:check-skus:catalog', 45_000, async () => {
      const [{ variants }, priceMap] = await Promise.all([
        loadCatalogMatcher(supabase),
        loadPriceMap(supabase),
      ]);

      return variants.map((v) => {
        const p = priceMap.get(v.id);
        return {
          id: v.id,
          sku: v.sku,
          label: `${v.sku} — ${v.product_name} (${v.color} / ${v.size}) [Stok: ${v.stock_qty}]`,
          product_name: v.product_name,
          color: v.color,
          size: v.size,
          stock_qty: v.stock_qty,
          shopee_price: p?.shopee || p?.fix || 0,
          tiktok_price: p?.tiktok || p?.fix || 0,
          lazada_price: p?.lazada || p?.fix || 0,
          reseller_price: p?.reseller || p?.fix || 0,
          fix_price: p?.fix || 0,
        };
      });
    });

    return NextResponse.json({ ok: true, catalog_options: catalogOptions });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal memuat katalog Master Produk.',
      },
      { status: 500 }
    );
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang'], 'upload');
  if (auth.errorResponse) return auth.errorResponse;

  let body: { rows?: CheckSkuInputRow[] };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (rows.length === 0) {
    return NextResponse.json({
      ok: true,
      matched_count: 0,
      unmatched_count: 0,
      results: [],
      unmatched_details: [],
      catalog_options: [],
    });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      matched_count: rows.length,
      unmatched_count: 0,
      results: rows.map((_, index) => ({
        index,
        matched: true,
        variant_id: null,
        matched_sku: null,
        matched_product_name: null,
        confidence: 'exact',
        candidates: [],
      })),
      unmatched_details: [],
      catalog_options: [],
    });
  }

  try {
    const [{ variants, matchItem }, priceMap] = await Promise.all([
      loadCatalogMatcher(supabase),
      loadPriceMap(supabase),
    ]);
    const byId = new Map(variants.map((v) => [v.id, v]));

    let matchedCount = 0;
    let unmatchedCount = 0;
    const unmatchedMap = new Map<
      string,
      { sku: string; product_name: string; count: number; total_qty: number }
    >();

    const results = rows.map((row, index) => {
      const qty = Math.max(1, Math.round(Number(row.qty || 1)));
      const byExplicit = row.variant_id ? byId.get(String(row.variant_id)) : undefined;
      if (byExplicit) {
        matchedCount += 1;
        const p = priceMap.get(byExplicit.id);
        return {
          index,
          matched: true,
          variant_id: byExplicit.id,
          matched_sku: byExplicit.sku,
          matched_product_name: byExplicit.product_name,
          confidence: 'exact' as const,
          shopee_price: p?.shopee || p?.fix || 0,
          tiktok_price: p?.tiktok || p?.fix || 0,
          lazada_price: p?.lazada || p?.fix || 0,
          reseller_price: p?.reseller || p?.fix || 0,
          candidates: [],
        };
      }

      const res = matchItem({
        sku: row.sku,
        product_name: row.product_name,
        color: row.color,
        size: row.size,
      });

      if (res.matched) {
        matchedCount += 1;
        const p = priceMap.get(res.matched.id);
        return {
          index,
          matched: true,
          variant_id: res.matched.id,
          matched_sku: res.matched.sku,
          matched_product_name: res.matched.product_name,
          confidence: res.confidence,
          shopee_price: p?.shopee || p?.fix || 0,
          tiktok_price: p?.tiktok || p?.fix || 0,
          lazada_price: p?.lazada || p?.fix || 0,
          reseller_price: p?.reseller || p?.fix || 0,
          candidates: res.candidates.slice(0, 5),
        };
      }

      unmatchedCount += 1;
      const skuLabel = String(row.sku || '').trim() || 'UNKNOWN';
      const prodLabel =
        String(row.product_name || '').trim() ||
        [row.color, row.size].filter(Boolean).join(' / ') ||
        skuLabel;
      const key = (skuLabel !== 'UNKNOWN' ? skuLabel : prodLabel).toUpperCase();
      const cur = unmatchedMap.get(key) ?? {
        sku: skuLabel,
        product_name: prodLabel,
        count: 0,
        total_qty: 0,
      };
      cur.count += 1;
      cur.total_qty += qty;
      unmatchedMap.set(key, cur);

      return {
        index,
        matched: false,
        variant_id: null,
        matched_sku: null,
        matched_product_name: null,
        confidence: 'unmatched' as const,
        shopee_price: 0,
        tiktok_price: 0,
        lazada_price: 0,
        reseller_price: 0,
        candidates: res.candidates.slice(0, 5),
      };
    });

    const unmatchedDetails = Array.from(unmatchedMap.values()).sort(
      (a, b) => b.total_qty - a.total_qty
    );

    const catalogOptions =
      unmatchedCount > 0
        ? variants.map((v) => {
            const p = priceMap.get(v.id);
            return {
              id: v.id,
              sku: v.sku,
              label: `${v.sku} — ${v.product_name} (${v.color} / ${v.size}) [Stok: ${v.stock_qty}]`,
              product_name: v.product_name,
              color: v.color,
              size: v.size,
              stock_qty: v.stock_qty,
              shopee_price: p?.shopee || p?.fix || 0,
              tiktok_price: p?.tiktok || p?.fix || 0,
              lazada_price: p?.lazada || p?.fix || 0,
              reseller_price: p?.reseller || p?.fix || 0,
              fix_price: p?.fix || 0,
            };
          })
        : [];

    return NextResponse.json({
      ok: true,
      matched_count: matchedCount,
      unmatched_count: unmatchedCount,
      results,
      unmatched_details: unmatchedDetails,
      catalog_options: catalogOptions,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: err instanceof Error ? err.message : 'Gagal memeriksa katalog SKU.',
      },
      { status: 500 }
    );
  }
}
