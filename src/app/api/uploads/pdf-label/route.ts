import { NextRequest, NextResponse } from 'next/server';
import { extractText } from 'unpdf';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { detectCourier } from '@/lib/courier-detector';
import { getTodayDateWIB } from '@/lib/format';
import { ParsedMarketplaceRow } from '@/lib/marketplace-parser';
import { Channel } from '@/lib/types';

function normalizeToken(s: string): string {
  return s
    .toUpperCase()
    .replace(/CROPE/g, 'CROP')
    .replace(/PIKSEL/g, 'PIXEL')
    .replace(/ALL\s*SIZE/g, 'ALLSIZE')
    .replace(/BROKEN\s*WHITE/g, 'BW')
    .replace(/[^A-Z0-9]/g, '');
}

function buildSkuTokenSignature(sku: string): string {
  return sku
    .toUpperCase()
    .replace(/CROPE/g, 'CROP')
    .replace(/PIKSEL/g, 'PIXEL')
    .replace(/ALL\s*SIZE/g, 'ALLSIZE')
    .replace(/BROKEN\s*WHITE/g, 'BW')
    .split(/[-,\s/]+/)
    .map((t) => t.replace(/[^A-Z0-9]/g, ''))
    .filter(Boolean)
    .sort()
    .join('|');
}

function parseShipDate(pageText: string): string {
  const m =
    pageText.match(/(?:Ship|Shipping Date|Download)\s*[:：]?\s*(?:\d{2}:\d{2}\s*(?:AM|PM)?\s*)?(\d{2})[-/](\d{2})[-/](\d{4})/i) ||
    pageText.match(/\b(\d{2})-(\d{2})-(202\d)\b/);
  if (m) {
    return `${m[3]}-${m[2]}-${m[1]}`;
  }
  return getTodayDateWIB();
}

function buildCatalogSku(sellerSku: string, variation: string): string {
  const cleanSeller = sellerSku.trim();
  const cleanVar = variation.trim();
  if (cleanSeller && cleanVar) {
    const parts = cleanVar.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      const a = parts[0];
      const b = parts.slice(1).join(' ');
      // Deteksi apakah bagian pertama adalah ukuran (S/M, L/XL, L, XL, XXL, Allsize)
      const isASize = /^(S|M|L|XL|XXL|XXXL|S\/M|L\/XL|ALL\s*SIZE|ALLSIZE)$/i.test(a);
      const size = isASize ? a : b;
      const color = isASize ? b : a;
      return `${cleanSeller}- ${size} -${color}`;
    }
    return `${cleanSeller}- All Size -${cleanVar}`;
  }
  return cleanSeller || cleanVar || 'UNKNOWN';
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

  // Tracking number (JY..., GTL..., 0069..., SPXID..., JP..., JX..., NLID...)
  const trackMatch =
    flat.match(/\b(JY\d{8,14})\b/) ||
    flat.match(/\b(GTL\d{8,14})\b/) ||
    flat.match(/\b(SPXID[A-Z0-9]{8,20})\b/) ||
    flat.match(/\b(00\d{10})\b/) ||
    flat.match(/\b((?:JP|JX|JT|JD)\d{8,14})\b/) ||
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

  // Coba parse item dari productBlock (bisa 1 item atau multi-item seperti halaman 19 & 44)
  const items: Array<{ product_name: string; variation: string; seller_sku: string; qty: number }> = [];

  if (productBlock) {
    // Cari pola variasi "Warna, Ukuran" diikuti Seller SKU dan angka Qty di akhir baris
    const itemRegex =
      /([A-Za-z0-9\s/]+,\s*(?:S\/M|L\/XL|XXXL|XXL|XL|L|M|S|Allsize|All Size|M\s*\([^)]+\)|[A-Za-z\s]+?))\s+([A-Za-z0-9][A-Za-z0-9\s\-]{0,30}?)\s+(\d{1,3})(?=\s|$|\n)/gi;
    let m: RegExpExecArray | null;
    while ((m = itemRegex.exec(productBlock)) !== null) {
      const variation = m[1].replace(/\s+/g, ' ').trim();
      const sellerSku = m[2].replace(/\s+/g, ' ').trim();
      const qty = Math.max(1, Number(m[3] || 1));
      if (sellerSku.toLowerCase() === 'qty') continue;
      items.push({
        product_name: `${sellerSku} (${variation})`,
        variation,
        seller_sku: sellerSku,
        qty,
      });
    }
  }

  if (items.length === 0) {
    // Fallback 1 item dari blok produk
    const cleanBlock = productBlock.replace(/\s+/g, ' ').trim();
    const shortName = cleanBlock
      ? cleanBlock.slice(0, 80)
      : fallbackVar
        ? `Produk (${fallbackVar})`
        : 'Produk TikTok Shop';
    items.push({
      product_name: shortName,
      variation: fallbackVar,
      seller_sku: '',
      qty: qtyTotal,
    });
  }

  return items.map((it) => ({
    order_no: orderNo || `TT-${trackingNo}`,
    channel: 'tiktok' as Channel,
    order_date: orderDate,
    customer_name: buyerName,
    status: 'completed',
    sku: buildCatalogSku(it.seller_sku, it.variation).toUpperCase(),
    product_name: it.product_name,
    qty: it.qty,
    gross_amount: 0,
    admin_fee: 0,
    net_amount: 0,
    tracking_no: trackingNo || undefined,
    courier,
    store_name: storeName,
    order_note: isCod ? 'COD (Label PDF TikTok Shop)' : 'Non-COD (Label PDF TikTok Shop)',
  }));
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

  // Tracking number Shopee (SPXID..., ID26...A, SHPE..., CM..., JP/JX/JY/JT/JD..., 00..., NLID...)
  const trackMatch =
    flat.match(/(?:No\.?\s*Resi|Resi)\s*[:：]\s*([A-Z0-9]{8,24})/i) ||
    flat.match(/\b(SPXID[A-Z0-9]{8,20})\b/) ||
    flat.match(/\b(ID2\d{10,16}[A-Z]?)\b/) ||
    flat.match(/\b(SHPE[A-Z0-9]{8,20})\b/) ||
    flat.match(/\b((?:JY|JP|JX|JT|JD)\d{8,14})\b/) ||
    flat.match(/\b(CM\d{8,14})\b/) ||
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

  // Cari variasi "Warna,Ukuran" & kode variasi "Nama-Warna-Ukuran"
  const varCodeMatch = flat.match(/\b([A-Za-z0-9]+-[A-Za-z0-9\s]+-[A-Za-z0-9/]+)\b/);
  const varNameMatch = flat.match(/\b([A-Za-z\s]+,(?:Allsize|All Size|S\/M|L\/XL|XXXL|XXL|XL|L|M|S))\b/i);
  const qtyMatch = flat.match(/(?:Allsize|All Size|S\/M|L\/XL|XXL|XL|L|M|S)\s+(\d{1,3})\b/i);

  const sku = (varCodeMatch?.[1] || varNameMatch?.[1] || 'UNKNOWN')
    .replace(/\uFFFD/g, '-')
    .trim()
    .toUpperCase();
  const qty = qtyMatch ? Math.max(1, Number(qtyMatch[1])) : 1;
  const orderList = uniqueOrders.length > 0 ? uniqueOrders : [`SHP-${trackingNo}`];

  const defaultNote = trackingNo
    ? `${isCod ? 'COD' : 'Non-COD'} (Label PDF Shopee)`
    : 'Daftar Pesanan PDF Shopee';

  for (const ordNo of orderList) {
    rows.push({
      order_no: ordNo,
      channel: 'shopee',
      order_date: orderDate,
      customer_name: buyerName,
      status: 'completed',
      sku,
      product_name: varNameMatch ? `${sku} (${varNameMatch[1]})` : sku,
      qty,
      gross_amount: 0,
      admin_fee: 0,
      net_amount: 0,
      tracking_no: trackingNo || undefined,
      courier,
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
  const { text: pages } = await extractText(new Uint8Array(arrayBuffer), {
    mergePages: false,
  });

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

  // Enrich harga jual & SKU resmi dari master katalog Supabase (karena label PDF tidak mencetak harga)
  const supabase = getSupabaseAdmin();
  if (supabase && parsed.length > 0) {
    const allVars: Array<{
      sku: string;
      harga_jual_shopee: number;
      harga_jual_tiktok: number;
      harga_fix: number;
    }> = [];
    for (let from = 0; ; from += 1000) {
      const { data } = await supabase
        .from('product_variants')
        .select('sku, harga_jual_shopee, harga_jual_tiktok, harga_fix')
        .order('id', { ascending: true })
        .range(from, from + 999);
      if (!data || data.length === 0) break;
      for (const v of data) {
        allVars.push({
          sku: String(v.sku),
          harga_jual_shopee: Number(v.harga_jual_shopee || 0),
          harga_jual_tiktok: Number(v.harga_jual_tiktok || 0),
          harga_fix: Number(v.harga_fix || 0),
        });
      }
      if (data.length < 1000) break;
    }

    const exactMap = new Map<string, (typeof allVars)[number]>();
    const compactMap = new Map<string, (typeof allVars)[number]>();
    const sigMap = new Map<string, (typeof allVars)[number]>();
    for (const v of allVars) {
      exactMap.set(v.sku.trim().toUpperCase(), v);
      compactMap.set(normalizeToken(v.sku), v);
      sigMap.set(buildSkuTokenSignature(v.sku), v);
    }

    for (const row of parsed) {
      const m =
        exactMap.get(row.sku) ??
        compactMap.get(normalizeToken(row.sku)) ??
        sigMap.get(buildSkuTokenSignature(row.sku));
      if (m) {
        row.sku = m.sku;
        const unitPrice =
          row.channel === 'tiktok'
            ? m.harga_jual_tiktok || m.harga_fix
            : m.harga_jual_shopee || m.harga_fix;
        row.gross_amount = unitPrice * row.qty;
        row.net_amount = row.gross_amount;
      }
    }
  }

  return NextResponse.json({
    ok: true,
    total_pages: pageList.length,
    detectedChannel: overrideChannel ?? detectedChannel,
    rows: parsed,
  });
}
