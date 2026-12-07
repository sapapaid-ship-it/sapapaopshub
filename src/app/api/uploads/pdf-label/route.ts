import { NextRequest, NextResponse } from 'next/server';
import { extractText } from 'unpdf';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { parsePdfLabelPages } from '@/lib/pdf-label-parser';
import { loadCatalogMatcher } from '@/lib/sku-matcher';
import { Channel } from '@/lib/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang'], 'upload');
  if (auth.errorResponse) return auth.errorResponse;

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Gagal membaca file PDF.' },
      { status: 400 }
    );
  }

  const file = formData.get('file');
  if (!file || !(file instanceof Blob)) {
    return NextResponse.json(
      { ok: false, error: 'File PDF wajib diupload.' },
      { status: 400 }
    );
  }

  const overrideChannelRaw = String(formData.get('channel') || 'auto');
  const overrideChannel: Channel | undefined =
    overrideChannelRaw !== 'auto'
      ? (overrideChannelRaw as Channel)
      : undefined;
  const skipCatalogOptions = String(formData.get('skip_catalog_options') || '') === '1';

  const arrayBuffer = await file.arrayBuffer();
  let pages: string | string[];
  try {
    const extracted = await extractText(new Uint8Array(arrayBuffer), {
      mergePages: false,
    });
    pages = extracted.text;
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error: `File PDF tidak dapat dibaca (rusak, terenkripsi, atau bukan PDF valid): ${
          err instanceof Error ? err.message : 'PDF error'
        }`,
      },
      { status: 400 }
    );
  }

  const pageList = Array.isArray(pages) ? pages : [String(pages || '')];
  const parseOut = parsePdfLabelPages(pageList, overrideChannel);
  const parsed = parseOut.rows;

  // Enrich harga jual & SKU resmi dari master katalog Supabase menggunakan Multi-Store SKU-First Matcher
  const supabase = getSupabaseAdmin();
  let unmatchedCount = 0;
  const unmatchedDetailMap = new Map<
    string,
    { sku: string; product_name: string; count: number; total_qty: number }
  >();
  let catalogOptions: Array<{
    id: string;
    sku: string;
    label: string;
    product_name: string;
    color: string;
    size: string;
    stock_qty: number;
    shopee_price: number;
    tiktok_price: number;
    lazada_price: number;
    reseller_price: number;
    fix_price: number;
  }> = [];
  const rowCandidates: Array<
    Array<{
      variant_id: string;
      sku: string;
      product_name: string;
      color: string;
      size: string;
      stock_qty: number;
      score: number;
    }>
  > = [];

  if (supabase && parsed.length > 0) {
    try {
      const [{ variants, matchItem }, priceRes] = await Promise.all([
        loadCatalogMatcher(supabase),
        fetchAllRows<Record<string, unknown>>((from, to) =>
          supabase
            .from('product_variants')
            .select(
              'id, harga_jual_shopee, harga_jual_tiktok, harga_jual_lazada, harga_reseller, harga_fix'
            )
            .order('id', { ascending: true })
            .range(from, to)
        ),
      ]);

      const priceById = new Map<
        string,
        { shopee: number; tiktok: number; lazada: number; reseller: number; fix: number }
      >();
      for (const p of priceRes.data ?? []) {
        priceById.set(String(p.id), {
          shopee: Number(p.harga_jual_shopee || 0),
          tiktok: Number(p.harga_jual_tiktok || 0),
          lazada: Number(p.harga_jual_lazada || 0),
          reseller: Number(p.harga_reseller || 0),
          fix: Number(p.harga_fix || 0),
        });
      }

      for (const row of parsed) {
        const res = matchItem({
          sku: row.sku,
          product_name: row.product_name,
          color: row.color,
          size: row.size,
        });
        rowCandidates.push(res.candidates.slice(0, 5));
        if (res.matched) {
          row.variant_id = res.matched.id;
          row.sku = res.matched.sku;
          const p = priceById.get(res.matched.id);
          const unitPrice = p
            ? row.channel === 'tiktok'
              ? p.tiktok || p.fix
              : row.channel === 'lazada'
                ? p.lazada || p.fix
                : row.channel === 'reseller'
                  ? p.reseller || p.fix
                  : p.shopee || p.fix
            : 0;
          row.gross_amount = unitPrice * row.qty;
          row.net_amount = row.gross_amount;
        } else {
          unmatchedCount += 1;
          const key = (row.sku || row.product_name || 'UNKNOWN').trim().toUpperCase();
          const cur = unmatchedDetailMap.get(key) ?? {
            sku: row.sku || 'UNKNOWN',
            product_name: row.product_name || row.sku || 'Produk Belum Terdaftar',
            count: 0,
            total_qty: 0,
          };
          cur.count += 1;
          cur.total_qty += row.qty;
          unmatchedDetailMap.set(key, cur);
        }
      }

      if (unmatchedCount > 0 && !skipCatalogOptions) {
        catalogOptions = variants.map((v) => {
          const p = priceById.get(v.id);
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
      }
    } catch (err) {
      return NextResponse.json(
        {
          ok: false,
          error:
            err instanceof Error
              ? err.message
              : 'Gagal mencocokkan hasil PDF dengan katalog Master Produk.',
        },
        { status: 500 }
      );
    }
  }

  return NextResponse.json({
    ok: true,
    total_pages: parseOut.totalPages,
    parsed_pages: parseOut.parsedPages,
    skipped_pages: parseOut.skippedPages,
    unique_tracking_count: parseOut.uniqueTrackingCount,
    unique_order_count: parseOut.uniqueOrderCount,
    detectedChannel: parseOut.detectedChannel,
    unmatched_count: unmatchedCount,
    unmatched_details: Array.from(unmatchedDetailMap.values()).sort(
      (a, b) => b.total_qty - a.total_qty
    ),
    row_candidates: rowCandidates,
    catalog_options: catalogOptions,
    rows: parsed,
  });
}
