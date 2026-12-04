import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { loadCatalogMatcher } from '@/lib/sku-matcher';

interface CheckSkuInputRow {
  sku?: string;
  product_name?: string;
  color?: string;
  size?: string;
  variant_id?: string;
  qty?: number;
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
      })),
      unmatched_details: [],
    });
  }

  const { variants, matchItem } = await loadCatalogMatcher(supabase);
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
      return {
        index,
        matched: true,
        variant_id: byExplicit.id,
        matched_sku: byExplicit.sku,
        matched_product_name: byExplicit.product_name,
        confidence: 'exact' as const,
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
      return {
        index,
        matched: true,
        variant_id: res.matched.id,
        matched_sku: res.matched.sku,
        matched_product_name: res.matched.product_name,
        confidence: res.confidence,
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
    };
  });

  const unmatchedDetails = Array.from(unmatchedMap.values()).sort(
    (a, b) => b.total_qty - a.total_qty
  );

  return NextResponse.json({
    ok: true,
    matched_count: matchedCount,
    unmatched_count: unmatchedCount,
    results,
    unmatched_details: unmatchedDetails,
  });
}
