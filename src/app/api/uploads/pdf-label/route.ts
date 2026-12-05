import { NextRequest, NextResponse } from 'next/server';
import { extractText } from 'unpdf';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { detectCourier } from '@/lib/courier-detector';
import { getTodayDateWIB } from '@/lib/format';
import { ParsedMarketplaceRow } from '@/lib/marketplace-parser';
import {
  extractTrailingColor,
  loadCatalogMatcher,
  normalizeSizeToken,
} from '@/lib/sku-matcher';
import { Channel } from '@/lib/types';

export const runtime = 'nodejs';
export const maxDuration = 60;

function parseShipDate(pageText: string): string {
  const m =
    pageText.match(/(?:Ship|Shipping Date|Download)\s*[:：]?\s*(?:\d{2}:\d{2}\s*(?:AM|PM)?\s*)?(\d{2})[-/](\d{2})[-/](\d{4})/i) ||
    pageText.match(/\b(\d{2})-(\d{2})-(202\d)\b/);
  if (m) {
    return `${m[3]}-${m[2]}-${m[1]}`;
  }
  return getTodayDateWIB();
}

function buildCatalogSku(sellerSku: string, variation: string): {
  sku: string;
  color: string;
  size: string;
} {
  const cleanSeller = sellerSku.trim();
  const cleanVar = variation.trim();
  if (cleanSeller && cleanVar) {
    const parts = cleanVar.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const a = parts[0];
      const b = parts.slice(1).join(' ');
      const isASize = /^(S|M|L|XL|XXL|XXXL|S\/M|L\/XL|ALL\s*SIZE|ALLSIZE)$/i.test(a);
      const rawSize = isASize ? a : b;
      const rawColor = isASize ? b : a;
      const cleanSize = normalizeSizeToken(rawSize).replace(/^ALLSIZE$/, 'All Size');
      // PENTING: Ambil hanya warna di ujung (buang judul panjang marketing toko!)
      const cleanColor = extractTrailingColor(rawColor);
      return {
        sku: `${cleanSeller}- ${cleanSize} -${cleanColor}`,
        color: cleanColor,
        size: cleanSize,
      };
    }
    const cleanColor = extractTrailingColor(cleanVar);
    return {
      sku: `${cleanSeller}- All Size -${cleanColor}`,
      color: cleanColor,
      size: 'All Size',
    };
  }
  return {
    sku: cleanSeller || cleanVar || 'UNKNOWN',
    color: '',
    size: '',
  };
}

function extractStoreName(pageText: string, fallback = 'SAPAPA'): string {
  const flat = pageText.replace(/\r/g, '\n');

  const cleanCandidate = (raw: string): string => {
    const firstLine = raw.split('\n')[0] || '';
    const cleaned = firstLine
      .replace(/\(\+62\).*$/i, '')
      .replace(/\b(?:Penerima|Receiver|Pengirim|Sender|Alamat|Telp|HP)\b.*$/i, '')
      .replace(/\b(?:JAWA|DKI|BANTEN|KAB\.|KOTA|BANDUNG|JAKARTA)\b.*$/i, '')
      .replace(/\s+/g, ' ')
      .trim();
    if (
      !cleaned ||
      cleaned.length < 2 ||
      /^62\d+/.test(cleaned) ||
      /^\d+$/.test(cleaned) ||
      /^(an\s+kilat|kilat|reguler|hemat|kargo|cargo|sameday|instant)/i.test(cleaned)
    ) {
      return '';
    }
    return cleaned.slice(0, 35);
  };

  // Shopee Picking List: "Username: your.outwear"
  const userMatch = flat.match(/\bUsername\s*[:：][ \t]*([^\n]{2,40})/i);
  if (userMatch) {
    const c = cleanCandidate(userMatch[1]);
    if (c) return c;
  }

  // Label TikTok / Shopee: "Pengirim: SAPAPA" atau "Pengirim :\nSAPAPA" (word boundary wajib agar tidak cocok "Pengiriman Kilat"!)
  const senderSameLine = flat.match(/\b(?:Pengirim|Sender)\b[ \t]*[:：][ \t]*([^\n]{2,45})/i);
  if (senderSameLine) {
    const c = cleanCandidate(senderSameLine[1]);
    if (c) return c;
  }

  const senderNextLine = flat.match(/\b(?:Pengirim|Sender)\b[ \t]*[:：]?[ \t]*\n[ \t]*([^\n]{2,45})/i);
  if (senderNextLine) {
    const c = cleanCandidate(senderNextLine[1]);
    if (c) return c;
  }

  // Fallback deteksi nama toko SAPAPA yang dikenal
  if (/\byour\.outwear\b/i.test(flat)) return 'your.outwear';
  if (/\bBy\.Fanna\b/i.test(flat)) return 'By.Fanna';
  if (/\bSAPAPA\b/i.test(flat)) return 'SAPAPA';

  return fallback;
}

function extractBuyerName(pageText: string, fallback: string): string {
  const flat = pageText.replace(/\r/g, '\n');
  const m =
    flat.match(/(?:Penerima|Receiver)\s*[:：]\s*([^\n(+]{2,40})/i) ||
    flat.match(/(?:Penerima|Receiver)\s*[:：]?\s*\n\s*(?:\d+\s*\n\s*)?([A-Za-z*][A-Za-z*\s.]{1,35})/i);
  if (m) {
    const cleaned = m[1]
      .replace(/\(\+62\).*$/i, '')
      .replace(/\b(?:DKI|JAWA|BANTEN|SULAWESI|SUMATERA|KALIMANTAN)\b.*$/i, '')
      .trim();
    if (cleaned && cleaned.length >= 2 && !/^\d+$/.test(cleaned)) {
      return cleaned;
    }
  }
  return fallback;
}

function parseTikTokLabelPage(pageText: string): ParsedMarketplaceRow[] {
  const flat = pageText.replace(/\r/g, '\n');
  const storeName = extractStoreName(flat, 'SAPAPA');
  const buyerName = extractBuyerName(flat, 'Customer TikTok Shop');

  // Tracking number (JY..., GTL..., 0069..., SPXID..., JP..., JX..., CM..., JN/TL..., 1000..., NLID...)
  const trackMatch =
    flat.match(/\b(JY\d{8,14})\b/) ||
    flat.match(/\b(GTL\d{8,14})\b/) ||
    flat.match(/\b(SPXID[A-Z0-9]{8,20})\b/) ||
    flat.match(/\b(00\d{10})\b/) ||
    flat.match(/\b((?:JP|JX|JT|JD)\d{8,14})\b/) ||
    flat.match(/\b((?:CM|JN|TL)\d{8,14})\b/) ||
    flat.match(/\b(1000\d{10,12})\b/) ||
    flat.match(/\b(NLID[A-Z0-9]{8,16})\b/);

  const orderMatch =
    flat.match(/(?:Order\s*ID|Order\s*Id|TT\s*Order\s*ID)\s*[:：]?\s*(\d{14,22})/i) ||
    flat.match(/\b(58\d{16})\b/);

  const trackingNo = trackMatch ? trackMatch[1].trim().toUpperCase() : '';
  const orderNo = orderMatch ? orderMatch[1].trim() : '';
  if (!trackingNo && !orderNo) return [];

  const courier = trackingNo ? detectCourier(trackingNo) : 'Lainnya';
  const isCod = /\bCOD\b/.test(flat);
  const orderDate = parseShipDate(flat);

  const qtyTotalMatch = flat.match(/Qty\s*Total\s*[:：]?\s*(\d+)/i);
  const qtyTotal = qtyTotalMatch ? Math.max(1, Number(qtyTotalMatch[1])) : 1;

  // Ekstrak blok tabel produk: antara "Product Name ... Qty" dan "Qty Total"
  const prodIdx = flat.search(/Product\s*Name/i);
  const totalIdx = flat.search(/Qty\s*Total/i);
  let productBlock = '';
  if (prodIdx >= 0 && totalIdx > prodIdx) {
    productBlock = flat
      .slice(prodIdx, totalIdx)
      .replace(/Product\s*Name\s*SKU\s*Seller\s*SKU\s*Qty/i, '')
      .trim();
  }

  // Fallback barang dari baris "Jumlah : 1pcs, Barang : Maroon, L"
  const jumlahMatch = flat.match(/Jumlah\s*:\s*(\d+)\s*pcs\s*,\s*Barang\s*:\s*([^\n]+)/i);
  const fallbackVar = jumlahMatch ? jumlahMatch[2].replace(/\bCOD\b/g, '').trim() : '';

  // Coba parse item dari productBlock (bisa 1 item atau multi-item)
  const items: Array<{
    product_name: string;
    variation: string;
    color: string;
    size: string;
    seller_sku: string;
    qty: number;
  }> = [];

  if (productBlock) {
    // Pola variasi: "<judul/warna>, <SIZE>" diikuti Seller SKU (termasuk angka seperti "Wonderfull 81" / "1987" / "33") lalu angka Qty di akhir baris
    const itemRegex =
      /([^\n,]+,\s*(?:S\/M|L\/XL|M\/L|XL\/XXL|XXXL|XXL|XL|L|M|S|Allsize|All Size|M\s*\([^)]+\)))\s+([A-Za-z0-9][A-Za-z0-9 \-_\/]{0,36}?)\s+(\d{1,3})(?=[ \t]*(?:\n|$))/gi;
    let m: RegExpExecArray | null;
    while ((m = itemRegex.exec(productBlock)) !== null) {
      const rawVariation = m[1].replace(/\s+/g, ' ').trim();
      let sellerSku = m[2].replace(/\s+/g, ' ').trim();
      let qty = Math.max(1, Number(m[3] || 1));
      if (sellerSku.toLowerCase() === 'qty') continue;

      // Bersihkan warna dari judul panjang marketing di depan variasi (mis. "Sweater Halfzip ... Basic Cream, L/XL" -> "Cream, L/XL")
      const commaIdx = rawVariation.lastIndexOf(',');
      const rawColorPart = commaIdx >= 0 ? rawVariation.slice(0, commaIdx) : rawVariation;
      const rawSizePart = commaIdx >= 0 ? rawVariation.slice(commaIdx + 1).trim() : '';
      const cleanColor = extractTrailingColor(rawColorPart);
      const cleanSize = normalizeSizeToken(rawSizePart).replace(/^ALLSIZE$/, 'All Size');
      const cleanVar = [cleanColor, cleanSize].filter(Boolean).join(', ');

      // Proteksi anti-bug angka model di Seller SKU (contoh "Wonderfull 81" dengan Qty Total: 1 jangan terbaca qty=81!)
      if (qty >= 10 && qtyTotal > 0 && qty > qtyTotal) {
        sellerSku = `${sellerSku} ${qty}`.trim();
        qty = qtyTotal;
      }

      items.push({
        product_name: cleanVar ? `${sellerSku} (${cleanVar})` : sellerSku,
        variation: cleanVar,
        color: cleanColor,
        size: cleanSize,
        seller_sku: sellerSku,
        qty,
      });
    }
  }

  // Rekonsiliasi tambahan: bila 1 item terbaca tetapi qty !== qtyTotal (dan qty > qtyTotal), gunakan qtyTotal
  if (items.length === 1 && qtyTotal > 0 && items[0].qty > qtyTotal) {
    items[0].qty = qtyTotal;
  }

  if (items.length === 0) {
    // Fallback 1 item dari blok produk
    const cleanBlock = productBlock.replace(/\s+/g, ' ').trim();
    const shortName = cleanBlock
      ? cleanBlock.slice(0, 80)
      : fallbackVar
        ? `Produk (${fallbackVar})`
        : 'Produk TikTok Shop';
    const built = buildCatalogSku('', fallbackVar);
    items.push({
      product_name: shortName,
      variation: fallbackVar,
      color: built.color,
      size: built.size,
      seller_sku: '',
      qty: qtyTotal,
    });
  }

  return items.map((it) => {
    const built = buildCatalogSku(it.seller_sku, it.variation);
    return {
      order_no: orderNo || `TT-${trackingNo}`,
      channel: 'tiktok' as Channel,
      order_date: orderDate,
      customer_name: buyerName,
      status: 'completed',
      sku: built.sku.toUpperCase(),
      product_name: it.product_name,
      color: it.color || built.color || undefined,
      size: it.size || built.size || undefined,
      qty: it.qty,
      gross_amount: 0,
      admin_fee: 0,
      net_amount: 0,
      tracking_no: trackingNo || undefined,
      courier,
      store_name: storeName,
      order_note: isCod ? 'COD (Label PDF TikTok Shop)' : 'Non-COD (Label PDF TikTok Shop)',
    };
  });
}

function parseShopeePickingPage(pageText: string): ParsedMarketplaceRow[] {
  const flat = pageText.replace(/\r/g, '\n');
  const storeName = extractStoreName(flat, 'By.Fanna');
  const buyerName = extractBuyerName(flat, 'Customer Shopee');
  const batasMatch = flat.match(/Batas\s*Kirim\s*[:：]?\s*(\d{2})[-/](\d{2})[-/](\d{4})/i);
  const orderDate = batasMatch
    ? `${batasMatch[3]}-${batasMatch[2]}-${batasMatch[1]}`
    : parseShipDate(flat);
  const rows: ParsedMarketplaceRow[] = [];

  // Tracking number Shopee (SPXID..., ID26...A, SHPE..., CM/JN/TL..., JP/JX/JY/JT/JD..., 1000..., 00..., NLID...)
  const trackMatch =
    flat.match(/(?:No\.?\s*Resi|Resi)\s*[:：]\s*([A-Z0-9]{8,24})/i) ||
    flat.match(/\b(SPXID[A-Z0-9]{8,20})\b/) ||
    flat.match(/\b(ID2\d{10,16}[A-Z]?)\b/) ||
    flat.match(/\b(SHPE[A-Z0-9]{8,20})\b/) ||
    flat.match(/\b((?:JY|JP|JX|JT|JD)\d{8,14})\b/) ||
    flat.match(/\b((?:CM|JN|TL)\d{8,14})\b/) ||
    flat.match(/\b(1000\d{10,12})\b/) ||
    flat.match(/\b(NLID[A-Z0-9]{8,16})\b/) ||
    flat.match(/\b(00\d{10})\b/);
  const trackingNo = trackMatch ? trackMatch[1].trim().toUpperCase() : '';
  const courier = trackingNo ? detectCourier(trackingNo) : undefined;
  const isCod = /\bCOD\b/i.test(flat);

  // Pola No Pesanan Shopee: 14 karakter alfanumerik diawali 24-29 (misal 261203UV2V19VS)
  const orderMatches = Array.from(flat.matchAll(/\b(2[4-9]\d{4}[A-Z0-9]{8})\b/g));
  const uniqueOrders = Array.from(new Set(orderMatches.map((m) => m[1])));
  if (uniqueOrders.length === 0 && !trackingNo) return [];

  const commentMatch = flat.match(/Komentar\s*Pembeli\s*:\s*([^\n]+)/i);
  const buyerNote =
    commentMatch && !commentMatch[1].includes('No. Pesanan')
      ? commentMatch[1].trim()
      : '';

  const orderList = uniqueOrders.length > 0 ? uniqueOrders : [`SHP-${trackingNo}`];

  const extractShopeeBlockInfo = (blockText: string, fallbackTrack: string) => {
    const bTrackMatch =
      blockText.match(/\b(SPXID[A-Z0-9]{8,20})\b/) ||
      blockText.match(/\b(ID2\d{10,16}[A-Z]?)\b/) ||
      blockText.match(/\b(SHPE[A-Z0-9]{8,20})\b/) ||
      blockText.match(/\b((?:JY|JP|JX|JT|JD)\d{8,14})\b/) ||
      blockText.match(/\b((?:CM|JN|TL)\d{8,14})\b/) ||
      blockText.match(/\b(1000\d{10,12})\b/) ||
      blockText.match(/\b(NLID[A-Z0-9]{8,16})\b/) ||
      blockText.match(/\b(00\d{10})\b/);
    const bTracking = bTrackMatch ? bTrackMatch[1].trim().toUpperCase() : fallbackTrack;

    // Tolak format tanggal (mis. "03-12-2026" dari "Batas Kirim: 03-12-2026") agar tidak pernah terbaca sebagai SKU!
    const codeCandidates = Array.from(
      blockText.matchAll(/\b([A-Za-z0-9]+-[A-Za-z0-9\s]+-[A-Za-z0-9/]+)\b/g)
    ).map((m) => m[1].trim());
    const validVarCode = codeCandidates.find(
      (c) =>
        !/^\d{1,2}-\d{1,2}-\d{4}$/.test(c) &&
        !/^\d{4}-\d{1,2}-\d{1,2}$/.test(c) &&
        !/^\d+-\d+-\d+$/.test(c) &&
        /[A-Za-z]/.test(c)
    );

    const bVarNameMatch = blockText.match(
      /\b([A-Za-z\s]+,(?:Allsize|All Size|S\/M|L\/XL|XXXL|XXL|XL|L|M|S))\b/i
    );
    // Wajib word boundary & hanya cari Qty di teks variasi/tabel produk (cegah "Batas Kirim 05-12-2026" terbaca "m 05" -> qty=5!)
    const itemAnchor = bVarNameMatch?.[0] || validVarCode || '';
    const anchorPos = itemAnchor ? blockText.indexOf(itemAnchor) : -1;
    const qtySearchScope = anchorPos >= 0 ? blockText.slice(anchorPos, anchorPos + 160) : '';
    const bQtyMatch =
      qtySearchScope.match(
        /(?:^|[\s,])(?:Allsize|All Size|S\/M|L\/XL|XXXL|XXL|XL|L|M|S)\s+(\d{1,2})(?!\s*[-/]\d)\b/i
      ) ||
      blockText.match(/(?:Qty|Jumlah)\s*[:：]?\s*(\d{1,2})\b/i);
    const bSku = (validVarCode || bVarNameMatch?.[1] || 'UNKNOWN')
      .replace(/\uFFFD/g, '-')
      .trim()
      .toUpperCase();
    const bQty = bQtyMatch ? Math.max(1, Number(bQtyMatch[1])) : 1;
    const bCourier = bTracking ? detectCourier(bTracking) : courier;

    return {
      tracking: bTracking,
      courier: bCourier,
      sku: bSku,
      varName: bVarNameMatch?.[1] || '',
      qty: bQty,
    };
  };

  for (let i = 0; i < orderList.length; i++) {
    const ordNo = orderList[i];
    // Untuk halaman multi-order (Picking List Shopee), potong teks per blok order agar tidak menduplikasi item/resi order pertama
    let blockText = flat;
    if (orderList.length > 1) {
      const startPos = flat.indexOf(ordNo);
      const nextPos = i + 1 < orderList.length ? flat.indexOf(orderList[i + 1], startPos + ordNo.length) : -1;
      if (startPos >= 0) {
        blockText = flat.slice(startPos, nextPos > startPos ? nextPos : undefined);
      }
    }
    const info = extractShopeeBlockInfo(blockText, orderList.length === 1 ? trackingNo : '');
    const defaultNote = info.tracking
      ? `${isCod ? 'COD' : 'Non-COD'} (Label PDF Shopee)`
      : 'Daftar Pesanan PDF Shopee';

    rows.push({
      order_no: ordNo,
      channel: 'shopee',
      order_date: orderDate,
      customer_name: buyerName,
      status: 'completed',
      sku: info.sku,
      product_name: info.varName ? `${info.sku} (${info.varName})` : info.sku,
      qty: info.qty,
      gross_amount: 0,
      admin_fee: 0,
      net_amount: 0,
      tracking_no: info.tracking || undefined,
      courier: info.courier,
      store_name: storeName,
      order_note: buyerNote ? `${buyerNote} | ${defaultNote}` : defaultNote,
    });
  }

  return rows;
}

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
  const parsed: ParsedMarketplaceRow[] = [];
  const seenKeys = new Set<string>();
  let detectedChannel: Channel | 'unknown' = 'unknown';

  for (const pageText of pageList) {
    // Sinyal kuat Shopee (mencakup Resi Thermal Shopee yg logonya gambar + Picking List + No. Pesanan 14 char + SPX/ID26/SHPE)
    const hasShopeeOrderNo = /\b2[4-9]\d{4}[A-Z0-9]{8}\b/.test(pageText);
    const hasSpxOrShopeeTrack = /\b(SPXID[A-Z0-9]{8,20}|ID2\d{10,16}[A-Z]?|SHPE[A-Z0-9]{8,20})\b/.test(
      pageText
    );
    const isShopee =
      /Daftar\s+Pesanan\s+Per\s+Produk/i.test(pageText) ||
      /DAFTAR\s+PRODUK/i.test(pageText) ||
      /Shopee/i.test(pageText) ||
      /\bSPX\b/i.test(pageText) ||
      /No\.?\s*Pesanan\s*[:：]/i.test(pageText) ||
      /Batas\s*Kirim/i.test(pageText) ||
      /Komentar\s*Pembeli/i.test(pageText) ||
      /\bCashless\b/i.test(pageText) ||
      hasShopeeOrderNo ||
      hasSpxOrShopeeTrack;

    // Sinyal khusus TikTok Shop / Tokopedia (JY/00 dipakai kedua platform jadi TIDAK boleh jadi penentu TikTok!)
    const hasTikTokOrderNo = /\b5[789]\d{15,17}\b/.test(pageText);
    const isTikTok =
      /tokopedia/i.test(pageText) ||
      /TikTok/i.test(pageText) ||
      /TT\s*Order\s*ID/i.test(pageText) ||
      /Qty\s*Total/i.test(pageText) ||
      /\bGTL\d{8,14}\b/.test(pageText) ||
      hasTikTokOrderNo;

    let extracted: ParsedMarketplaceRow[];
    if (overrideChannel === 'shopee') {
      extracted = parseShopeePickingPage(pageText);
    } else if (overrideChannel === 'tiktok') {
      extracted = parseTikTokLabelPage(pageText);
    } else if (isShopee && !isTikTok) {
      extracted = parseShopeePickingPage(pageText);
    } else if (isTikTok && !isShopee) {
      extracted = parseTikTokLabelPage(pageText);
    } else if (hasSpxOrShopeeTrack || hasShopeeOrderNo) {
      extracted = parseShopeePickingPage(pageText);
    } else {
      extracted = parseTikTokLabelPage(pageText);
    }

    if (detectedChannel === 'unknown' && extracted.length > 0) {
      detectedChannel = extracted[0].channel;
    }

    for (const row of extracted) {
      const finalChannel = overrideChannel ?? row.channel;
      const key = `${row.order_no}|${row.sku}|${row.tracking_no || ''}`;
      if (seenKeys.has(key)) continue;
      seenKeys.add(key);
      parsed.push({
        ...row,
        channel: finalChannel,
        order_note:
          overrideChannel === 'shopee' && row.order_note?.includes('TikTok Shop')
            ? row.order_note.replace(/TikTok Shop/g, 'Shopee')
            : overrideChannel === 'tiktok' && row.order_note?.includes('Shopee')
              ? row.order_note.replace(/Shopee/g, 'TikTok Shop')
              : row.order_note,
      });
    }
  }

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
    const [{ variants, matchItem }, { data: priceRows }] = await Promise.all([
      loadCatalogMatcher(supabase),
      fetchAllRows<Record<string, unknown>>((from, to) =>
        supabase
          .from('product_variants')
          .select('id, harga_jual_shopee, harga_jual_tiktok, harga_fix')
          .order('id', { ascending: true })
          .range(from, to)
      ),
    ]);

    const priceById = new Map<
      string,
      { shopee: number; tiktok: number; fix: number }
    >();
    for (const p of priceRows) {
      priceById.set(String(p.id), {
        shopee: Number(p.harga_jual_shopee || 0),
        tiktok: Number(p.harga_jual_tiktok || 0),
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

    if (unmatchedCount > 0) {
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
          fix_price: p?.fix || 0,
        };
      });
    }
  }

  return NextResponse.json({
    ok: true,
    total_pages: pageList.length,
    detectedChannel: overrideChannel ?? detectedChannel,
    unmatched_count: unmatchedCount,
    unmatched_details: Array.from(unmatchedDetailMap.values()).sort(
      (a, b) => b.total_qty - a.total_qty
    ),
    row_candidates: rowCandidates,
    catalog_options: catalogOptions,
    rows: parsed,
  });
}
