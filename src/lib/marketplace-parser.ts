import * as XLSX from 'xlsx';
import { Channel, ReturnKind, ReturnSourceFormat } from './types';
import { getTodayDateWIB } from './format';
import { detectCourier } from './courier-detector';
import { parseIdCurrency, parseIdIntQty } from './number-parser';

export interface ParsedMarketplaceRow {
  order_no: string;
  channel: Channel;
  order_date: string;
  customer_name: string;
  status: string;
  sku: string;
  product_name: string;
  color?: string;
  size?: string;
  variant_id?: string;
  qty: number;
  gross_amount: number;
  admin_fee: number;
  net_amount: number;
  tracking_no?: string;
  courier?: string;
  order_note?: string;
  store_name?: string;
}

function normalizeCourier(raw: unknown, trackingNo?: string): string {
  const s = String(raw ?? '').toUpperCase();
  if (s) {
    if (s.includes('SPX') || s.includes('SHOPEE')) return 'SPX Express';
    if (s.includes('GTL') || s.includes('GOTO')) return 'GTL (GoTo Logistics)';
    if (s.includes('J&T') || s.includes('JNT')) return 'J&T Express';
    if (s.includes('JNE')) return 'JNE';
    if (s.includes('SICEPAT')) return 'SiCepat';
    if (s.includes('POS')) return 'Pos Indonesia';
    if (s.includes('NINJA')) return 'Ninja Xpress';
    if (s.includes('ANTERAJA')) return 'AnterAja';
    if (s.includes('ID EXPRESS')) return 'ID Express';
    if (s.includes('LAZADA') || s.includes('LEX')) return 'Lazada Logistics (LEX)';
  }
  if (trackingNo) {
    const det = detectCourier(trackingNo);
    if (det && det !== 'Lainnya') return det;
  }
  return 'Lainnya';
}

export interface ParseResult {
  detectedChannel: Channel | 'unknown';
  headers: string[];
  rows: ParsedMarketplaceRow[];
}

function repairWorksheetRef(ws: XLSX.WorkSheet): void {
  let maxR = 0;
  let maxC = 0;
  for (const key of Object.keys(ws)) {
    if (key.startsWith('!')) continue;
    const cell = XLSX.utils.decode_cell(key);
    if (cell.r > maxR) maxR = cell.r;
    if (cell.c > maxC) maxC = cell.c;
  }
  if (maxR > 0 || maxC > 0) {
    ws['!ref'] = XLSX.utils.encode_range({
      s: { r: 0, c: 0 },
      e: { r: maxR, c: maxC },
    });
  }
}

function parseCurrency(val: unknown): number {
  return parseIdCurrency(val);
}

function parseDate(val: unknown): string {
  if (!val) return getTodayDateWIB();
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    // Tambahkan +12 jam atau konversi WIB (+7h) agar Date midnight dari SheetJS tidak mundur 1 hari
    const wib = new Date(val.getTime() + 7 * 60 * 60 * 1000);
    return wib.toISOString().slice(0, 10);
  }
  if (typeof val === 'number' && val > 30000 && val < 70000) {
    const d = new Date(Math.round((val - 25569) * 86400 * 1000));
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const str = String(val).trim();
  const validYmd = (y: number, m: number, d: number): string | null => {
    if (y < 2000 || y > 2100 || m < 1 || m > 12 || d < 1 || d > 31) return null;
    const maxDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
    if (d > maxDay) return null;
    return `${y}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
  };
  // Coba ambil YYYY-MM-DD atau YYYY/M/D
  const isoMatch = str.match(/(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (isoMatch) {
    const res = validYmd(Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3]));
    if (res) return res;
  }
  // Coba format DD-MM-YYYY, D/M/YYYY, atau MM/DD/YYYY (disambiguasi bila bagian ke-2 > 12)
  const dmyMatch = str.match(/(\d{1,2})[-/](\d{1,2})[-/](\d{4})/);
  if (dmyMatch) {
    const a = Number(dmyMatch[1]);
    const b = Number(dmyMatch[2]);
    const y = Number(dmyMatch[3]);
    const res = b > 12 ? validYmd(y, a, b) : validYmd(y, b, a) || validYmd(y, a, b);
    if (res) return res;
  }
  // Format Excel short date M/D/YY atau D/M/YY (ketika sheet dibaca dengan raw: false)
  const shortMatch = str.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2})(?:\s|$)/);
  if (shortMatch) {
    const a = Number(shortMatch[1]);
    const b = Number(shortMatch[2]);
    const y = 2000 + Number(shortMatch[3]);
    const res = b > 12 ? validYmd(y, a, b) : validYmd(y, b, a) || validYmd(y, a, b);
    if (res) return res;
  }
  return getTodayDateWIB();
}

function cleanHeaderKey(k: string): string {
  return k.replace(/\uFEFF/g, '').trim().toLowerCase();
}

function pickCol(row: Record<string, unknown>, candidates: string[]): unknown {
  const keys = Object.keys(row);
  for (const cand of candidates) {
    const target = cand.toLowerCase();
    const exact = keys.find((k) => cleanHeaderKey(k) === target);
    if (exact && row[exact] !== undefined && row[exact] !== '') {
      return row[exact];
    }
  }
  for (const cand of candidates) {
    const target = cand.toLowerCase();
    const partial = keys.find((k) => cleanHeaderKey(k).includes(target));
    if (partial && row[partial] !== undefined && row[partial] !== '') {
      return row[partial];
    }
  }
  return undefined;
}

export function detectMarketplaceChannel(headers: string[]): Channel | 'unknown' {
  const joined = headers.map((h) => h.toLowerCase()).join(' | ');

  if (
    joined.includes('no. pesanan') ||
    joined.includes('nomor referensi sku') ||
    joined.includes('waktu pesanan dibuat') ||
    joined.includes('total pembayaran')
  ) {
    return 'shopee';
  }

  if (
    joined.includes('order id') ||
    joined.includes('seller sku') ||
    joined.includes('sku subtotal') ||
    joined.includes('tiktok')
  ) {
    return 'tiktok';
  }

  if (
    joined.includes('ordernumber') ||
    joined.includes('order item id') ||
    joined.includes('sellersku') ||
    joined.includes('paidprice') ||
    joined.includes('lazada')
  ) {
    return 'lazada';
  }

  // Format Laporan Performa Produk (Shopee Seller Centre)
  if (
    joined.includes('kode produk') &&
    joined.includes('nama variasi') &&
    (joined.includes('penjualan (pesanan siap dikirim)') ||
      joined.includes('total penjualan (pesanan dibuat)'))
  ) {
    return 'shopee';
  }

  return 'unknown';
}

function isProductPerformanceReport(headers: string[]): boolean {
  const joined = headers.map((h) => h.toLowerCase()).join(' | ');
  return (
    joined.includes('kode produk') &&
    joined.includes('nama variasi') &&
    (joined.includes('produk (pesanan siap dikirim)') ||
      joined.includes('produk (pesanan dibuat)') ||
      joined.includes('penjualan (pesanan siap dikirim)'))
  );
}

function buildSkuFromVariation(skuInduk: string, kodeVariasiText: string, namaVariasi: string): string {
  const cleanInduk = skuInduk && skuInduk !== '-' ? skuInduk.trim() : '';
  const cleanKodeVar = kodeVariasiText && kodeVariasiText !== '-' ? kodeVariasiText.trim() : '';
  const cleanNamaVar = namaVariasi && namaVariasi !== '-' ? namaVariasi.trim() : '';

  // Jika kolom Kode Variasi sudah berformat "Nama-Warna-Size" atau "Nama-Size-Warna"
  if (cleanKodeVar && cleanKodeVar.includes('-')) {
    return cleanKodeVar;
  }

  const baseName = cleanInduk || cleanKodeVar;
  if (baseName && cleanNamaVar) {
    const parts = cleanNamaVar.split(',').map((p) => p.trim()).filter(Boolean);
    if (parts.length >= 2) {
      // Biasanya "Warna,Ukuran" -> format katalog SAPAPA: "Nama- Ukuran -Warna"
      const color = parts[0];
      const size = parts.slice(1).join(' ');
      return `${baseName}- ${size} -${color}`;
    }
    return `${baseName}- All Size -${cleanNamaVar}`;
  }

  return baseName || cleanNamaVar || 'UNKNOWN';
}

export function parseMarketplaceFile(
  buffer: ArrayBuffer,
  overrideChannel?: Channel
): ParseResult {
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: false });
  const firstSheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[firstSheetName];
  if (sheet) {
    repairWorksheetRef(sheet);
    // Konversi sel tanggal numerik Excel langsung ke YYYY-MM-DD sebelum sheet_to_json({ raw: false })
    // agar tanggal 1–12 tidak pernah tertukar antara M/D/YY (US) dan D/M/YY (ID)!
    for (const addr of Object.keys(sheet)) {
      if (addr.startsWith('!')) continue;
      const cell = sheet[addr] as XLSX.CellObject | undefined;
      if (
        cell &&
        cell.t === 'n' &&
        typeof cell.v === 'number' &&
        cell.v > 35000 &&
        cell.v < 60000 &&
        typeof cell.w === 'string' &&
        /[/-]/.test(cell.w)
      ) {
        const parsed = XLSX.SSF.parse_date_code(cell.v);
        if (parsed && parsed.y >= 2000 && parsed.m >= 1 && parsed.m <= 12 && parsed.d >= 1 && parsed.d <= 31) {
          cell.w = `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
        }
      }
    }
  }
  // Gunakan raw: false agar ID pesanan/resi 18 digit TikTok tidak rusak presisinya jadi float
  const rawRows = sheet
    ? XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: '',
        raw: false,
      })
    : [];

  if (rawRows.length === 0) {
    return { detectedChannel: 'unknown', headers: [], rows: [] };
  }

  const headers = Object.keys(rawRows[0]).map((h) => h.replace(/\uFEFF/g, '').trim());
  const detected = detectMarketplaceChannel(headers);
  const channel: Channel =
    overrideChannel ?? (detected === 'unknown' ? 'shopee' : detected);

  // MODE A: Laporan Performa Produk (Per Produk & Variasi)
  if (isProductPerformanceReport(headers)) {
    const todayStr = getTodayDateWIB();
    const dateCompact = todayStr.replace(/-/g, '');
    const parsedPerf: ParsedMarketplaceRow[] = [];

    // Kumpulkan produk yang punya baris variasi terjual agar baris induk tidak dobel hitung
    const productsWithVariationSales = new Set<string>();
    const validRows: Record<string, unknown>[] = [];

    for (const raw of rawRows) {
      const kodeProduk = String(pickCol(raw, ['Kode Produk']) ?? '').trim();
      // Hentikan jika bertemu section header kedua (CSV gabungan multi-tab)
      if (!kodeProduk || kodeProduk === 'Kode Produk') {
        if (validRows.length > 0 && kodeProduk === 'Kode Produk') break;
        continue;
      }
      validRows.push(raw);

      const namaVar = String(pickCol(raw, ['Nama Variasi']) ?? '').trim();
      const qtyReady = parseCurrency(pickCol(raw, ['Produk (Pesanan Siap Dikirim)']));
      const qtyCreated = parseCurrency(pickCol(raw, ['Produk (Pesanan Dibuat)']));
      const qty = qtyReady > 0 ? qtyReady : qtyCreated;
      if (namaVar && namaVar !== '-' && qty > 0) {
        productsWithVariationSales.add(kodeProduk);
      }
    }

    for (const raw of validRows) {
      const kodeProduk = String(pickCol(raw, ['Kode Produk']) ?? '').trim();
      const produkName = String(pickCol(raw, ['Produk']) ?? 'Produk Marketplace').trim();
      const namaVar = String(pickCol(raw, ['Nama Variasi']) ?? '').trim();
      const isParentRow = !namaVar || namaVar === '-';

      // Jika produk ini sudah ada rincian variasi yang terjual, lewati baris induknya
      if (isParentRow && productsWithVariationSales.has(kodeProduk)) {
        continue;
      }

      const qtyReady = Math.round(parseCurrency(pickCol(raw, ['Produk (Pesanan Siap Dikirim)'])));
      const qtyCreated = Math.round(parseCurrency(pickCol(raw, ['Produk (Pesanan Dibuat)'])));
      const qty = qtyReady > 0 ? qtyReady : qtyCreated;

      const salesReady = parseCurrency(pickCol(raw, ['Penjualan (Pesanan Siap Dikirim) (IDR)']));
      const salesCreated = parseCurrency(pickCol(raw, ['Total Penjualan (Pesanan Dibuat) (IDR)']));
      const grossAmount = salesReady > 0 ? salesReady : salesCreated;

      if (qty <= 0 && grossAmount <= 0) continue;

      const skuInduk = String(pickCol(raw, ['SKU Induk']) ?? '').trim();
      // XLSX menamai kolom duplikat "Kode Variasi" kedua sebagai "Kode Variasi_1"
      const kodeVarId = String(pickCol(raw, ['Kode Variasi']) ?? '').trim();
      const kodeVarSku = String(pickCol(raw, ['Kode Variasi_1']) ?? '').trim();
      const sku = buildSkuFromVariation(skuInduk, kodeVarSku, namaVar);
      const uniqueVarKey = kodeVarId && kodeVarId !== '-' ? kodeVarId : kodeProduk;

      parsedPerf.push({
        order_no: `REKAP-${channel.toUpperCase()}-${dateCompact}-${uniqueVarKey}`,
        channel,
        order_date: todayStr,
        customer_name: `Rekap Performa ${channel.toUpperCase()}`,
        status: 'completed',
        sku: sku.toUpperCase(),
        product_name: isParentRow ? produkName : `${produkName} (${namaVar})`,
        qty: Math.max(1, qty),
        gross_amount: grossAmount,
        admin_fee: 0,
        net_amount: grossAmount,
      });
    }

    return {
      detectedChannel: detected,
      headers,
      rows: parsedPerf,
    };
  }

  const parsedRows: ParsedMarketplaceRow[] = [];
  const seenOrderLevelTotals = new Set<string>();

  for (const raw of rawRows) {
    const orderNoRaw = pickCol(raw, [
      'No. Pesanan',
      'Order ID',
      'orderNumber',
      'Order Number',
      'No Order',
    ]);
    const orderNo = String(orderNoRaw ?? '').replace(/\uFEFF/g, '').trim();
    if (!orderNo) continue;
    // Lewati baris sub-header deskripsi bawaan export TikTok ("Platform unique order ID.")
    if (
      /platform\s+unique\s+order|order\s+id|no\.\s*pesanan/i.test(orderNo)
    ) {
      continue;
    }

    const skuRaw = pickCol(raw, [
      'Nomor Referensi SKU',
      'Seller SKU',
      'sellerSku',
      'SKU Induk',
      'SKU',
    ]);
    const productRaw = pickCol(raw, [
      'Nama Produk',
      'Product Name',
      'itemName',
      'Produk',
    ]);
    const variationRaw = pickCol(raw, [
      'Nama Variasi',
      'Variation',
      'Variasi',
      'SKU Name',
    ]);
    const qtyRaw = pickCol(raw, ['Jumlah', 'Quantity', 'Qty', 'quantity']);
    const dateRaw = pickCol(raw, [
      'Waktu Pesanan Dibuat',
      'Created Time',
      'createTime',
      'Order Date',
      'Tanggal',
    ]);
    const customerRaw = pickCol(raw, [
      'Nama Penerima',
      'Username (Pembeli)',
      'Buyer Username',
      'Recipient',
      'customerName',
      'Customer',
    ]);
    // PRIORITASKAN kolom nominal PER ITEM (agar pesanan multi-item tidak dobel/N× lipat omzet!)
    const lineGrossRaw = pickCol(raw, [
      'Total Harga Produk',
      'SKU Subtotal After Discount',
      'SKU Subtotal Before Discount',
      'Subtotal Produk',
      'paidPrice',
      'Harga Setelah Diskon',
    ]);
    const orderGrossRaw = pickCol(raw, [
      'Total Pembayaran',
      'Order Amount',
      'Omzet',
    ]);
    const adminRaw = pickCol(raw, [
      'Biaya Administrasi',
      'Biaya Layanan',
      'Platform Commission',
      'Transaction Fee',
      'Admin Fee',
    ]);
    const netRaw = pickCol(raw, [
      'Total Penghasilan',
      'Settlement Amount',
      'Net Amount',
      'Dana Bersih',
    ]);
    const statusRaw = pickCol(raw, [
      'Status Pesanan',
      'Order Status',
      'status',
      'Status',
    ]);
    const trackingRaw = pickCol(raw, [
      'No. Resi',
      'Nomor Resi',
      'Tracking ID',
      'Tracking Number',
      'trackingCode',
      'AWB',
    ]);
    const courierRaw = pickCol(raw, [
      'Opsi Pengiriman',
      'Jasa Kirim',
      'Shipping Provider Name',
      'Shipping Provider',
      'shippingProvider',
      'Kurir',
      'Ekspedisi',
    ]);
    const noteRaw = pickCol(raw, [
      'Catatan dari Pembeli',
      'Catatan Pembeli',
      'Pesan dari Pembeli',
      'Buyer Message',
      'Buyer Note',
      'Seller Note',
      'Order Note',
      'Catatan Pesanan',
      'Catatan',
      'Note',
    ]);

    const statusStr = String(statusRaw ?? 'completed').toLowerCase();
    let normalizedStatus: 'completed' | 'cancelled' | 'returned' = 'completed';
    if (statusStr.includes('batal') || statusStr.includes('cancel')) {
      normalizedStatus = 'cancelled';
    } else if (
      statusStr.includes('retur') ||
      statusStr.includes('kembali') ||
      statusStr.includes('return') ||
      statusStr.includes('refund') ||
      statusStr.includes('gagal kirim')
    ) {
      normalizedStatus = 'returned';
    }

    const qty = Math.max(1, parseIdIntQty(qtyRaw) || 1);
    const isDuplicateOrderRow = seenOrderLevelTotals.has(orderNo);
    seenOrderLevelTotals.add(orderNo);

    // Jika hanya ada kolom level-order (Total Pembayaran / Order Amount), jangan ulangi pada item ke-2 dst di order yang sama
    const grossAmount =
      normalizedStatus === 'cancelled'
        ? 0
        : lineGrossRaw !== undefined && lineGrossRaw !== ''
          ? parseCurrency(lineGrossRaw)
          : isDuplicateOrderRow
            ? 0
            : parseCurrency(orderGrossRaw);
    const adminFee =
      normalizedStatus === 'cancelled' || isDuplicateOrderRow
        ? 0
        : parseCurrency(adminRaw);
    const netAmount =
      normalizedStatus === 'cancelled'
        ? 0
        : netRaw !== undefined && netRaw !== ''
          ? isDuplicateOrderRow
            ? 0
            : parseCurrency(netRaw)
          : grossAmount - adminFee;

    const rawSkuText = String(skuRaw ?? '').trim();
    const rawVarText = String(variationRaw ?? '').trim();
    const resolvedSku =
      rawSkuText && rawSkuText !== '-'
        ? rawSkuText.includes('-') || !rawVarText
          ? rawSkuText
          : buildSkuFromVariation(rawSkuText, '', rawVarText)
        : rawVarText || 'UNKNOWN';
    const cleanTracking = String(trackingRaw ?? '').trim() || undefined;

    parsedRows.push({
      order_no: orderNo,
      channel,
      order_date: parseDate(dateRaw),
      customer_name: String(customerRaw ?? 'Customer Marketplace').trim(),
      status: normalizedStatus,
      sku: resolvedSku.toUpperCase(),
      product_name: String(productRaw ?? 'Produk Fashion').trim(),
      qty,
      gross_amount: grossAmount,
      admin_fee: adminFee,
      net_amount: netAmount,
      tracking_no: cleanTracking,
      courier: cleanTracking ? normalizeCourier(courierRaw, cleanTracking) : undefined,
      order_note: String(noteRaw ?? '').trim() || undefined,
    });
  }

  return {
    detectedChannel: detected,
    headers,
    rows: parsedRows,
  };
}

function cleanCellString(val: unknown): string {
  if (val === null || val === undefined) return '';
  return String(val)
    .replace(/\uFEFF/g, '')
    .replace(/[\t\r\n]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function cleanTrackingOrId(val: unknown): string {
  return cleanCellString(val).replace(/\s+/g, '');
}

function parseReturnCurrency(val: unknown): number {
  return parseIdCurrency(val);
}

function normalizeReturnCourier(raw: unknown, trackingNo: string): string {
  const s = cleanCellString(raw).toUpperCase();
  if (s) {
    if (s.includes('SPX') || s.includes('SHOPEE')) return 'SPX Express';
    if (s.includes('GTL') || s.includes('GOTO')) return 'GTL (GoTo Logistics)';
    if (s.includes('J&T') || s.includes('JNT')) return 'J&T Express';
    if (s.includes('JNE')) return 'JNE';
    if (s.includes('SICEPAT')) return 'SiCepat';
    if (s.includes('POS')) return 'Pos Indonesia';
    if (s.includes('NINJA')) return 'Ninja Xpress';
    if (s.includes('ANTERAJA')) return 'AnterAja';
    if (s.includes('ID EXPRESS')) return 'ID Express';
    if (s.includes('LAZADA') || s.includes('LEX')) return 'Lazada Logistics (LEX)';
  }
  const detected = detectCourier(trackingNo);
  return detected;
}

export interface ParsedReturnRow {
  return_tracking_no: string;
  original_tracking_no?: string;
  marketplace_return_no?: string;
  order_no: string;
  channel: Channel;
  return_kind: ReturnKind;
  source_format: ReturnSourceFormat;
  courier?: string;
  sku: string;
  item_summary?: string;
  qty: number;
  reason?: string;
  refund_amount: number;
  compensation_amount?: number;
  marketplace_status?: string;
  marketplace_sub_status?: string;
  buyer_username?: string;
}

export interface ParseReturnResult {
  detectedChannel: Channel | 'unknown';
  detectedFormat: ReturnSourceFormat | 'unknown';
  formatLabel: string;
  totalRawRows: number;
  groupedParcels: number;
  skippedNonPhysical: number;
  skippedNoTracking: number;
  rows: ParsedReturnRow[];
}

function detectReturnFormat(headers: string[]): {
  format: ReturnSourceFormat | 'unknown';
  channel: Channel | 'unknown';
  label: string;
} {
  const lowerSet = new Set(
    headers.map((h) => cleanCellString(h).toLowerCase())
  );
  const joined = Array.from(lowerSet).join(' | ');

  // 1. Shopee Pengiriman Gagal (Failed Delivery / RTS)
  if (
    lowerSet.has('status pengiriman gagal') ||
    (joined.includes('status pengiriman gagal') && joined.includes('no. pesanan'))
  ) {
    return {
      format: 'shopee_failed',
      channel: 'shopee',
      label: 'Shopee Pengiriman Gagal (Failed Delivery / RTS)',
    };
  }

  // 2. Shopee Pengembalian Barang/Dana
  if (
    lowerSet.has('no. pengembalian') ||
    joined.includes('no. resi pengembalian barang') ||
    joined.includes('solusi pengembalian barang/dana')
  ) {
    return {
      format: 'shopee_return',
      channel: 'shopee',
      label: 'Shopee Pengembalian Barang/Dana',
    };
  }

  // 3. TikTok Shop Pengembalian Barang/Dana
  if (
    lowerSet.has('return order id') ||
    joined.includes('return logistics tracking id') ||
    (joined.includes('return status') && joined.includes('return type'))
  ) {
    return {
      format: 'tiktok_return',
      channel: 'tiktok',
      label: 'TikTok Shop Pengembalian Barang/Dana',
    };
  }

  // 4. TikTok Shop Pengiriman Gagal (Failed Delivery / Cancel)
  if (
    lowerSet.has('cancelation/return type') ||
    (joined.includes('cancel reason') &&
      joined.includes('tracking id') &&
      joined.includes('order id'))
  ) {
    return {
      format: 'tiktok_failed',
      channel: 'tiktok',
      label: 'TikTok Shop Pengiriman Gagal (Failed Delivery / RTS)',
    };
  }

  return {
    format: 'unknown',
    channel: detectMarketplaceChannel(headers),
    label: 'Format Retur Umum / Custom',
  };
}

export function parseMarketplaceReturnsFile(
  buffer: ArrayBuffer,
  overrideChannel?: Channel
): ParseReturnResult {
  // PENTING: raw: true agar ID 18-19 digit TikTok (Order ID / Return Order ID) TIDAK rusak jadi float!
  const workbook = XLSX.read(buffer, { type: 'array', raw: true });
  const firstSheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[firstSheetName];
  if (sheet) {
    repairWorksheetRef(sheet);
    // Konversi sel tanggal numerik Excel langsung ke YYYY-MM-DD sebelum sheet_to_json({ raw: false })
    // agar tanggal 1–12 tidak pernah tertukar antara M/D/YY (US) dan D/M/YY (ID)!
    for (const addr of Object.keys(sheet)) {
      if (addr.startsWith('!')) continue;
      const cell = sheet[addr] as XLSX.CellObject | undefined;
      if (
        cell &&
        cell.t === 'n' &&
        typeof cell.v === 'number' &&
        cell.v > 35000 &&
        cell.v < 60000 &&
        typeof cell.w === 'string' &&
        /[/-]/.test(cell.w)
      ) {
        const parsed = XLSX.SSF.parse_date_code(cell.v);
        if (parsed && parsed.y >= 2000 && parsed.m >= 1 && parsed.m <= 12 && parsed.d >= 1 && parsed.d <= 31) {
          cell.w = `${parsed.y}-${String(parsed.m).padStart(2, '0')}-${String(parsed.d).padStart(2, '0')}`;
        }
      }
    }
  }
  const rawRowsRaw = sheet
    ? XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
        defval: '',
        raw: true,
      })
    : [];

  if (rawRowsRaw.length === 0) {
    return {
      detectedChannel: 'unknown',
      detectedFormat: 'unknown',
      formatLabel: 'File Kosong',
      totalRawRows: 0,
      groupedParcels: 0,
      skippedNonPhysical: 0,
      skippedNoTracking: 0,
      rows: [],
    };
  }

  // Normalisasi nama header (hapus BOM \uFEFF & spasi berlebih)
  const rawRows = rawRowsRaw.map((r) => {
    const cleanObj: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) {
      const ck = cleanCellString(k);
      if (!(ck in cleanObj)) {
        cleanObj[ck] = v;
      }
    }
    return cleanObj;
  });

  const headers = Object.keys(rawRows[0]);
  const formatInfo = detectReturnFormat(headers);
  const channel: Channel =
    formatInfo.channel !== 'unknown'
      ? formatInfo.channel
      : overrideChannel ?? 'shopee';

  const byParcel = new Map<
    string,
    ParsedReturnRow & { _orderSet: Set<string>; _itemParts: string[] }
  >();
  let skippedNonPhysical = 0;
  let skippedNoTracking = 0;

  const upsertParcel = (
    key: string,
    row: ParsedReturnRow,
    itemPart: string,
    orderLevelRefund: boolean
  ) => {
    const existing = byParcel.get(key);
    if (!existing) {
      byParcel.set(key, {
        ...row,
        _orderSet: new Set(row.order_no ? [row.order_no] : []),
        _itemParts: itemPart ? [itemPart] : [],
      });
      return;
    }
    existing.qty += row.qty;
    if (itemPart) existing._itemParts.push(itemPart);
    if (row.order_no && !existing._orderSet.has(row.order_no)) {
      existing._orderSet.add(row.order_no);
      existing.refund_amount += row.refund_amount;
    } else if (!orderLevelRefund) {
      existing.refund_amount += row.refund_amount;
    } else {
      existing.refund_amount = Math.max(existing.refund_amount, row.refund_amount);
    }
    if (row.compensation_amount) {
      existing.compensation_amount = Math.max(
        existing.compensation_amount || 0,
        row.compensation_amount
      );
    }
    if (!existing.original_tracking_no && row.original_tracking_no) {
      existing.original_tracking_no = row.original_tracking_no;
    }
    if (!existing.marketplace_return_no && row.marketplace_return_no) {
      existing.marketplace_return_no = row.marketplace_return_no;
    }
  };

  for (const raw of rawRows) {
    if (formatInfo.format === 'shopee_failed') {
      const retTrack = cleanTrackingOrId(pickCol(raw, ['No. Resi'])).toUpperCase();
      const orderNo = cleanTrackingOrId(pickCol(raw, ['No. Pesanan']));
      if (!orderNo && !retTrack) continue;
      if (!retTrack) {
        skippedNoTracking += 1;
        continue;
      }

      const failStatus = cleanCellString(pickCol(raw, ['Status pengiriman gagal']));
      const orderStatus = cleanCellString(pickCol(raw, ['Status Pesanan']));
      const skuInduk = cleanCellString(pickCol(raw, ['SKU Induk']));
      const refSku = cleanCellString(pickCol(raw, ['Nomor Referensi SKU']));
      const variasi = cleanCellString(pickCol(raw, ['Nama Variasi']));
      const prodName = cleanCellString(pickCol(raw, ['Nama Produk']));
      const sku = buildSkuFromVariation(skuInduk || prodName, refSku, variasi).toUpperCase();
      const qty = Math.max(1, parseIdIntQty(pickCol(raw, ['Jumlah'])) || 1);
      const itemPart = `${skuInduk || refSku || prodName}${variasi ? ` (${variasi})` : ''} x${qty}`;
      const refundAmount =
        parseReturnCurrency(pickCol(raw, ['Subtotal Pesanan'])) ||
        parseReturnCurrency(pickCol(raw, ['Total Pembayaran'])) ||
        parseReturnCurrency(pickCol(raw, ['Harga Setelah Diskon'])) * qty;
      const buyer = cleanCellString(pickCol(raw, ['Username (Pembeli)']));
      const courier = normalizeReturnCourier(pickCol(raw, ['Opsi Pengiriman']), retTrack);

      upsertParcel(
        retTrack,
        {
          return_tracking_no: retTrack,
          original_tracking_no: retTrack,
          order_no: orderNo || `SHP-FAIL-${retTrack.slice(-8)}`,
          channel: 'shopee',
          return_kind: 'failed_delivery',
          source_format: 'shopee_failed',
          courier,
          sku,
          qty,
          reason: failStatus
            ? `Pengiriman Gagal (RTS) — ${failStatus}`
            : 'Pengiriman Gagal (RTS Shopee)',
          refund_amount: refundAmount,
          marketplace_status: failStatus || 'Pengiriman Gagal',
          marketplace_sub_status: orderStatus || undefined,
          buyer_username: buyer || undefined,
        },
        itemPart,
        true
      );
      continue;
    }

    if (formatInfo.format === 'shopee_return') {
      const orderNo = cleanTrackingOrId(pickCol(raw, ['No. Pesanan']));
      const retNo = cleanTrackingOrId(pickCol(raw, ['No. Pengembalian']));
      if (!orderNo && !retNo) continue;

      const solusi = cleanCellString(pickCol(raw, ['Solusi Pengembalian Barang/Dana']));
      const statusPembatalan = cleanCellString(pickCol(raw, ['Status Pembatalan/ Pengembalian']));
      const statusPengembalian = cleanCellString(pickCol(raw, ['Status Pengembalian Barang']));
      const retTrack = cleanTrackingOrId(pickCol(raw, ['No. Resi Pengembalian Barang'])).toUpperCase();
      const origTrack = cleanTrackingOrId(pickCol(raw, ['No. Resi Pengiriman Terusan'])).toUpperCase();

      // Lewati permintaan yang dibatalkan tanpa pengiriman balik; TETAP simpan "Dana Saja" (Refund Only) agar banding & kompensasi terpantau!
      const isRefundOnly = solusi.toLowerCase().includes('dana saja');
      const isCancelled = statusPembatalan.toLowerCase().includes('dibatalkan');
      if (isCancelled && !statusPengembalian && !retTrack) {
        skippedNonPhysical += 1;
        continue;
      }
      const effectiveRetTrack =
        retTrack || (isRefundOnly ? `REFUND-ONLY-${retNo || orderNo}` : '');
      if (!effectiveRetTrack) {
        skippedNoTracking += 1;
        continue;
      }

      const skuInduk = cleanCellString(pickCol(raw, ['SKU Induk']));
      const kodeVar = cleanCellString(pickCol(raw, ['Kode Variasi']));
      const variasi = cleanCellString(pickCol(raw, ['Variasi']));
      const prodName = cleanCellString(pickCol(raw, ['Nama Produk']));
      const sku = buildSkuFromVariation(skuInduk || prodName, kodeVar, variasi).toUpperCase();
      const qty = Math.max(
        1,
        parseIdIntQty(pickCol(raw, ['Jumlah Produk Dikembalikan'])) || 1
      );
      const itemPart = `${skuInduk || kodeVar || prodName}${variasi ? ` (${variasi})` : ''} x${qty}`;
      const refundAmount =
        parseReturnCurrency(pickCol(raw, ['Total Pengembalian Dana'])) ||
        parseReturnCurrency(pickCol(raw, ['Harga Satuan'])) * qty;
      const compAmount = parseReturnCurrency(pickCol(raw, ['Jumlah Kompensasi']));
      const alasan = cleanCellString(pickCol(raw, ['Alasan Pengembalian']));
      const catatan = cleanCellString(pickCol(raw, ['Catatan Pengembalian Barang']));
      const reason =
        [isRefundOnly ? '[Dana Saja]' : '', alasan, catatan].filter(Boolean).join(' — ') ||
        (isRefundOnly ? 'Pengembalian Dana Saja Shopee' : 'Pengembalian Pembeli Shopee');
      const buyer = cleanCellString(pickCol(raw, ['Username (Pembeli)']));
      const courier = isRefundOnly
        ? 'Lainnya'
        : normalizeReturnCourier(
            pickCol(raw, ['Pilihan Jasa Kirim Pengembalian Barang']),
            effectiveRetTrack
          );

      upsertParcel(
        effectiveRetTrack,
        {
          return_tracking_no: effectiveRetTrack,
          original_tracking_no: origTrack || undefined,
          marketplace_return_no: retNo || undefined,
          order_no: orderNo || retNo,
          channel: 'shopee',
          return_kind: isRefundOnly ? 'refund_only' : 'customer_return',
          source_format: 'shopee_return',
          courier,
          sku,
          qty,
          reason,
          refund_amount: refundAmount,
          compensation_amount: compAmount || undefined,
          marketplace_status: statusPengembalian || statusPembatalan || (isRefundOnly ? 'Dana Saja' : 'Pengembalian Shopee'),
          marketplace_sub_status: statusPembatalan || undefined,
          buyer_username: buyer || undefined,
        },
        itemPart,
        true
      );
      continue;
    }

    if (formatInfo.format === 'tiktok_return') {
      const retOrderId = cleanTrackingOrId(pickCol(raw, ['Return Order ID']));
      const orderNo = cleanTrackingOrId(pickCol(raw, ['Order ID']));
      if (!retOrderId && !orderNo) continue;

      const returnType = cleanCellString(pickCol(raw, ['Return Type']));
      const returnStatus = cleanCellString(pickCol(raw, ['Return Status']));
      const returnSubStatus = cleanCellString(pickCol(raw, ['Return Sub Status']));
      const retTrack = cleanTrackingOrId(pickCol(raw, ['Return Logistics Tracking ID'])).toUpperCase();

      const isRefundOnly = returnType.toLowerCase().includes('refund only') || returnType.toLowerCase().includes('dana saja');
      const isCanceled = returnSubStatus.toLowerCase().includes('canceled') ||
        returnSubStatus.toLowerCase().includes('cancelled');
      if (isCanceled && !retTrack) {
        skippedNonPhysical += 1;
        continue;
      }
      const effectiveRetTrack =
        retTrack || (isRefundOnly ? `REFUND-ONLY-${retOrderId || orderNo}` : '');
      if (!effectiveRetTrack) {
        skippedNoTracking += 1;
        continue;
      }

      const sellerSku = cleanCellString(pickCol(raw, ['Seller SKU']));
      const skuName = cleanCellString(pickCol(raw, ['SKU Name']));
      const prodName = cleanCellString(pickCol(raw, ['Product Name']));
      const sku = buildSkuFromVariation(sellerSku || prodName, '', skuName).toUpperCase();
      const qty = Math.max(
        1,
        parseIdIntQty(pickCol(raw, ['Return Quantity'])) || 1
      );
      const itemPart = `${sellerSku || prodName}${skuName ? ` (${skuName})` : ''} x${qty}`;
      const unitPrice = parseReturnCurrency(pickCol(raw, ['Return unit price']));
      const refundAmount =
        unitPrice > 0
          ? unitPrice * qty
          : parseReturnCurrency(pickCol(raw, ['Order Amount']));
      const compAmount = parseReturnCurrency(pickCol(raw, ['Compensation Amount']));
      const appealStatus = cleanCellString(pickCol(raw, ['Appeal Status']));
      const compStatus = cleanCellString(pickCol(raw, ['Compensation Status']));
      const disputeStatus = cleanCellString(pickCol(raw, ['Dispute Status']));
      const subParts = [returnSubStatus, disputeStatus, appealStatus, compStatus].filter(Boolean);
      const reason =
        [
          isRefundOnly ? '[Dana Saja]' : '',
          cleanCellString(pickCol(raw, ['Return Reason'])),
          cleanCellString(pickCol(raw, ['Buyer Note'])),
        ]
          .filter(Boolean)
          .join(' — ') || (isRefundOnly ? 'Dana Saja TikTok' : 'Pengembalian Pembeli TikTok');
      const buyer = cleanCellString(pickCol(raw, ['Buyer Username']));
      const courier = isRefundOnly ? 'Lainnya' : detectCourier(effectiveRetTrack);

      upsertParcel(
        effectiveRetTrack,
        {
          return_tracking_no: effectiveRetTrack,
          marketplace_return_no: retOrderId || undefined,
          order_no: orderNo || retOrderId,
          channel: 'tiktok',
          return_kind: isRefundOnly ? 'refund_only' : 'customer_return',
          source_format: 'tiktok_return',
          courier,
          sku,
          qty,
          reason,
          refund_amount: refundAmount,
          compensation_amount: compAmount || undefined,
          marketplace_status: returnStatus || (isRefundOnly ? 'Dana Saja' : 'Return TikTok'),
          marketplace_sub_status: subParts.join(' | ') || undefined,
          buyer_username: buyer || undefined,
        },
        itemPart,
        false
      );
      continue;
    }

    if (formatInfo.format === 'tiktok_failed') {
      const orderNo = cleanTrackingOrId(pickCol(raw, ['Order ID']));
      const trackId = cleanTrackingOrId(pickCol(raw, ['Tracking ID'])).toUpperCase();
      if (!orderNo && !trackId) continue;

      const cancelReason = cleanCellString(pickCol(raw, ['Cancel Reason']));
      const shippedTime = cleanCellString(pickCol(raw, ['Shipped Time']));
      const orderStatus = cleanCellString(pickCol(raw, ['Order Status']));
      const cancelBy = cleanCellString(pickCol(raw, ['Cancel By']));

      const isFailedOrShipped =
        Boolean(shippedTime) ||
        /gagal|failed|return|rts|tidak terkirim/i.test(cancelReason);
      if (!isFailedOrShipped) {
        skippedNonPhysical += 1;
        continue;
      }
      if (!trackId) {
        skippedNoTracking += 1;
        continue;
      }

      const sellerSku = cleanCellString(pickCol(raw, ['Seller SKU']));
      const variation = cleanCellString(pickCol(raw, ['Variation']));
      const prodName = cleanCellString(pickCol(raw, ['Product Name']));
      const sku = buildSkuFromVariation(sellerSku || prodName, '', variation).toUpperCase();
      const qty = Math.max(
        1,
        parseIdIntQty(pickCol(raw, ['Sku Quantity of return'])) ||
          parseIdIntQty(pickCol(raw, ['Quantity'])) ||
          1
      );
      const itemPart = `${sellerSku || prodName}${variation ? ` (${variation})` : ''} x${qty}`;
      const refundAmount =
        parseReturnCurrency(pickCol(raw, ['Order Refund Amount'])) ||
        parseReturnCurrency(pickCol(raw, ['SKU Subtotal After Discount']));
      const buyer = cleanCellString(pickCol(raw, ['Buyer Username']));
      const courier = normalizeReturnCourier(pickCol(raw, ['Shipping Provider Name']), trackId);

      upsertParcel(
        trackId,
        {
          return_tracking_no: trackId,
          original_tracking_no: trackId,
          order_no: orderNo || `TT-FAIL-${trackId.slice(-8)}`,
          channel: 'tiktok',
          return_kind: 'failed_delivery',
          source_format: 'tiktok_failed',
          courier,
          sku,
          qty,
          reason: cancelReason || 'Pengiriman paket gagal (TikTok)',
          refund_amount: refundAmount,
          marketplace_status: cancelReason || orderStatus || 'Pengiriman paket gagal',
          marketplace_sub_status: [orderStatus, cancelBy].filter(Boolean).join(' | ') || undefined,
          buyer_username: buyer || undefined,
        },
        itemPart,
        true
      );
      continue;
    }

    // Fallback: format retur custom / umum
    const retTrack = cleanTrackingOrId(
      pickCol(raw, [
        'No. Resi Pengembalian Barang',
        'No. Resi Pengembalian',
        'Nomor Resi Pengembalian',
        'Return Logistics Tracking ID',
        'Return Tracking Number',
        'Return Tracking ID',
        'Resi Retur',
        'No. Resi Retur',
        'Tracking ID',
        'Tracking Number',
        'No. Resi',
        'Nomor Resi',
        'AWB',
      ])
    ).toUpperCase();
    const origTrack = cleanTrackingOrId(
      pickCol(raw, [
        'No. Resi Pengiriman Terusan',
        'No. Resi Pengiriman',
        'No. Resi Awal',
        'Original Tracking Number',
        'Resi Awal',
        'Forward Tracking Number',
      ])
    ).toUpperCase();
    const orderNo = cleanTrackingOrId(
      pickCol(raw, [
        'No. Pesanan',
        'Order ID',
        'orderNumber',
        'ID Pesanan',
        'No Order',
        'No. Pengembalian',
        'Return Order ID',
        'Return ID',
      ])
    );

    if (!retTrack && !origTrack && !orderNo) continue;
    const parcelKey = retTrack || origTrack || orderNo;

    const skuRaw = cleanCellString(
      pickCol(raw, [
        'Nomor Referensi SKU',
        'Seller SKU',
        'sellerSku',
        'SKU Induk',
        'SKU',
        'Nama Produk',
        'Product Name',
        'Produk',
      ])
    );
    const qty = Math.max(
      1,
      Math.round(
        parseReturnCurrency(
          pickCol(raw, [
            'Jumlah Produk Dikembalikan',
            'Jumlah Dikembalikan',
            'Return Quantity',
            'Jumlah',
            'Quantity',
            'Qty',
          ])
        ) || 1
      )
    );
    const reason = cleanCellString(
      pickCol(raw, [
        'Alasan Pengembalian',
        'Return Reason',
        'Cancel Reason',
        'Alasan',
        'Reason',
        'Catatan',
        'Keterangan',
      ])
    );
    const courierRaw = pickCol(raw, [
      'Pilihan Jasa Kirim Pengembalian Barang',
      'Ekspedisi Pengembalian',
      'Return Logistics',
      'Shipping Provider Name',
      'Jasa Kirim',
      'Opsi Pengiriman',
      'Shipping Provider',
      'Kurir',
      'Ekspedisi',
    ]);
    const refundAmount = parseReturnCurrency(
      pickCol(raw, [
        'Total Pengembalian Dana',
        'Jumlah Pengembalian Dana',
        'Order Refund Amount',
        'Refund Amount',
        'Total Pengembalian',
        'Total Pembayaran',
      ])
    );

    upsertParcel(
      parcelKey,
      {
        return_tracking_no: retTrack || origTrack,
        original_tracking_no: origTrack || undefined,
        order_no: orderNo || `ORD-${parcelKey.slice(-8)}`,
        channel,
        return_kind: 'customer_return',
        source_format: 'manual',
        courier: normalizeReturnCourier(courierRaw, retTrack || origTrack),
        sku: (skuRaw || 'UNKNOWN').toUpperCase(),
        qty,
        reason: reason || undefined,
        refund_amount: refundAmount,
      },
      skuRaw ? `${skuRaw} x${qty}` : '',
      true
    );
  }

  const parsed: ParsedReturnRow[] = [];
  for (const item of byParcel.values()) {
    const { _orderSet, _itemParts, ...cleanRow } = item;
    const extraOrders = Array.from(_orderSet).slice(1);
    const summaryText = _itemParts.join('; ');
    cleanRow.item_summary =
      extraOrders.length > 0
        ? `${summaryText} (+${extraOrders.length} order lain: ${extraOrders.join(', ')})`
        : summaryText || undefined;
    parsed.push(cleanRow);
  }

  return {
    detectedChannel: formatInfo.channel,
    detectedFormat: formatInfo.format,
    formatLabel: formatInfo.label,
    totalRawRows: rawRows.length,
    groupedParcels: parsed.length,
    skippedNonPhysical,
    skippedNoTracking,
    rows: parsed,
  };
}

// ============================================================================
// PARSER KHUSUS BARANG MASUK / RESTOCK / KONVEKSI (Excel / CSV / Sheet)
// Mendukung: Tabel Standar, Matrix Ukuran (S/M/L/XL/XXL/S-M/L-XL/All Size),
// Multi-baris header/judul, sel merge nama produk, dan penjumlahan "1+8+34"
// ============================================================================

export interface StockInParseResult {
  sheetName: string;
  detectedFormat: 'standard_table' | 'size_matrix' | 'free_text' | 'empty';
  headers: string[];
  rows: ParsedMarketplaceRow[];
}

function evalStockQty(raw: unknown): number {
  return parseIdIntQty(raw);
}

const SIZE_COL_REGEX =
  /^(s|m|l|xl|xxl|xxxl|2xl|3xl|4xl|s\s*[/\-]\s*m|m\s*[/\-]\s*l|l\s*[/\-]\s*xl|xl\s*[/\-]\s*xxl|all\s*size|allsize|free\s*size|one\s*size)$/i;

export function parseStockInFile(buffer: ArrayBuffer): StockInParseResult {
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const todayStr = getTodayDateWIB();
  const dateCompact = todayStr.replace(/-/g, '');

  // Pilih sheet terbaik yang berisi baris non-kosong terbanyak (bukan total baris kosong berformat)
  let bestSheetName = workbook.SheetNames[0] || 'Sheet1';
  let bestGrid: unknown[][] = [];
  let bestNonEmptyCount = 0;

  for (const name of workbook.SheetNames) {
    const ws = workbook.Sheets[name];
    if (!ws) continue;
    repairWorksheetRef(ws);
    const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, {
      header: 1,
      defval: '',
    });
    const nonEmptyCount = grid.filter((r) =>
      Array.isArray(r) && r.some((c) => String(c ?? '').trim() !== '')
    ).length;
    if (nonEmptyCount > bestNonEmptyCount) {
      bestSheetName = name;
      bestGrid = grid;
      bestNonEmptyCount = nonEmptyCount;
    }
  }

  if (bestGrid.length === 0) {
    return {
      sheetName: bestSheetName,
      detectedFormat: 'empty',
      headers: [],
      rows: [],
    };
  }

  // Cari baris header (cek hingga 15 baris pertama untuk lewati judul/tanggal di atas sheet)
  let headerRowIdx = -1;
  let headerCells: string[] = [];

  for (let i = 0; i < Math.min(15, bestGrid.length); i++) {
    const row = bestGrid[i] || [];
    const normalized = row.map((c) => String(c ?? '').trim().toLowerCase());
    const joined = normalized.join(' | ');
    const hasProductOrSku =
      /\b(sku|kode\s*(sku|barang|produk|variasi)|nama\s*(produk|barang|item)|produk|barang|artikel|model|item)\b/i.test(
        joined
      );
    const hasQtyOrSize =
      /\b(qty|jumlah|masuk|stok\s*masuk|barang\s*masuk|pcs|total|banyaknya|unit)\b/i.test(
        joined
      ) || normalized.some((c) => SIZE_COL_REGEX.test(c));

    if (hasProductOrSku && hasQtyOrSize) {
      headerRowIdx = i;
      headerCells = row.map((c) => String(c ?? '').trim());
      break;
    }
  }

  // Jika tidak ada header baku, cek apakah baris 0 punya >=2 kolom header non-angka
  if (headerRowIdx === -1) {
    for (let i = 0; i < Math.min(8, bestGrid.length); i++) {
      const row = (bestGrid[i] || []).map((c) => String(c ?? '').trim());
      const nonEmpty = row.filter(Boolean);
      if (nonEmpty.length >= 2 && nonEmpty.every((v) => !/^\d+$/.test(v))) {
        const joined = nonEmpty.join(' ').toLowerCase();
        if (
          /sku|produk|barang|warna|size|ukuran|qty|jumlah|masuk|nama/.test(joined)
        ) {
          headerRowIdx = i;
          headerCells = row;
          break;
        }
      }
    }
  }

  // MODE 1 & 2: Ada Header Tabel
  if (headerRowIdx >= 0) {
    const lowerHeaders = headerCells.map((h) => h.toLowerCase().trim());
    const findCol = (patterns: RegExp[]) => {
      for (const re of patterns) {
        const idx = lowerHeaders.findIndex((h) => re.test(h));
        if (idx >= 0) return idx;
      }
      return -1;
    };

    const skuCol = findCol([
      /^sku$/,
      /nomor referensi sku|seller\s*sku|kode\s*sku|kode\s*variasi/,
      /\bsku\b/,
      /kode\s*barang/,
    ]);
    const prodCol = findCol([
      /^nama\s*produk$|^nama\s*barang$|^produk$|^barang$|^artikel$|^model$/,
      /nama\s*(produk|barang|item)|produk|artikel|model|deskripsi|item/,
    ]);
    const colorCol = findCol([/^warna$|^color$|^colour$/, /warna|color|varian|variasi/]);
    const sizeCol = findCol([/^ukuran$|^size$/, /ukuran|size/]);
    const qtyCol = findCol([
      /^qty$|^jumlah$|^masuk$|^stok\s*masuk$|^barang\s*masuk$|^pcs$/,
      /qty|jumlah|masuk|pcs|quantity|banyaknya/,
    ]);
    const dateCol = findCol([/^tanggal$|^date$|^tgl$/, /tanggal|date|tgl/]);
    const refCol = findCol([/no\.?\s*(nota|po|ref|surat|pesanan)|referensi|order\s*id/]);
    const noteCol = findCol([/catatan|keterangan|note|supplier|konveksi/]);
    const priceCol = findCol([/hpp|harga\s*beli|harga\s*modal|harga|biaya/]);

    // Deteksi apakah ada kolom matrix ukuran (mis. kolom S, M, L, XL, XXL, S/M, L/XL, All Size)
    const sizeMatrixCols: Array<{ idx: number; sizeLabel: string }> = [];
    lowerHeaders.forEach((h, idx) => {
      if (idx === skuCol || idx === prodCol || idx === colorCol || idx === sizeCol) return;
      if (SIZE_COL_REGEX.test(h)) {
        sizeMatrixCols.push({ idx, sizeLabel: headerCells[idx].trim().toUpperCase() });
      }
    });

    const parsedRows: ParsedMarketplaceRow[] = [];
    let lastProdName = '';
    let lastRefNo = '';
    let lastDate = todayStr;
    let seq = 0;

    for (let rIdx = headerRowIdx + 1; rIdx < bestGrid.length; rIdx++) {
      const row = bestGrid[rIdx] || [];
      const rowValues = row.map((c) => String(c ?? '').trim());
      if (rowValues.every((v) => !v)) continue;

      const joinedLower = rowValues.join(' ').toLowerCase();
      if (/^(total|grand\s*total|jumlah\s*total|subtotal)\b/.test(joinedLower.trim())) {
        continue;
      }

      const rawSku = skuCol >= 0 ? rowValues[skuCol] || '' : '';
      let rawProd = prodCol >= 0 ? rowValues[prodCol] || '' : '';
      let rawColor = colorCol >= 0 ? rowValues[colorCol] || '' : '';
      let rawSize = sizeCol >= 0 ? rowValues[sizeCol] || '' : '';
      const rawDate = dateCol >= 0 && row[dateCol] ? parseDate(row[dateCol]) : lastDate;
      const rawRef = refCol >= 0 ? rowValues[refCol] || '' : '';
      const rawNote = noteCol >= 0 ? rowValues[noteCol] || '' : '';
      const rawPrice = priceCol >= 0 ? parseCurrency(row[priceCol]) : 0;

      if (rawDate) lastDate = rawDate;
      if (rawRef) lastRefNo = rawRef;

      // Carry forward nama produk jika sel di-merge / dikosongkan di baris variasi berikutnya
      if (!rawProd && !rawSku && (rawColor || rawSize)) {
        rawProd = lastProdName;
      } else if (rawProd) {
        lastProdName = rawProd;
      }

      // Jika kolom varian berisi "Warna, Ukuran" atau "Warna / Ukuran"
      if (rawColor && !rawSize && (rawColor.includes(',') || rawColor.includes('/'))) {
        const parts = rawColor.split(/[,/]/).map((p) => p.trim()).filter(Boolean);
        if (parts.length === 2 && SIZE_COL_REGEX.test(parts[1])) {
          rawColor = parts[0];
          rawSize = parts[1].toUpperCase();
        } else if (parts.length === 2 && SIZE_COL_REGEX.test(parts[0])) {
          rawSize = parts[0].toUpperCase();
          rawColor = parts[1];
        }
      }

      // MODE MATRIX UKURAN (mis. kolom S | M | L | XL | S/M | L/XL)
      if (sizeMatrixCols.length >= 2 && (rawProd || rawSku)) {
        for (const sc of sizeMatrixCols) {
          const q = evalStockQty(row[sc.idx]);
          if (q <= 0) continue;
          seq += 1;
          // Di mode matrix, SELALU sertakan ukuran kolom & warna agar tidak runtuh ke SKU Induk yang sama
          const baseModel = rawSku || rawProd;
          const composedSku = `${baseModel}- ${sc.sizeLabel}${rawColor ? ` -${rawColor}` : ''}`.trim();
          parsedRows.push({
            order_no: lastRefNo || `IN-${dateCompact}-${String(seq).padStart(3, '0')}`,
            channel: 'reseller',
            order_date: rawDate,
            customer_name: rawNote || 'Barang Masuk Konveksi',
            status: 'completed',
            sku: composedSku.toUpperCase(),
            product_name: rawProd || rawSku,
            color: rawColor || undefined,
            size: sc.sizeLabel,
            qty: q,
            gross_amount: rawPrice * q,
            admin_fee: 0,
            net_amount: rawPrice * q,
            order_note: rawNote || undefined,
          });
        }
        continue;
      }

      // MODE TABEL STANDAR
      let qty = qtyCol >= 0 ? evalStockQty(row[qtyCol]) : 0;
      // Fallback: jika tidak ketemu kolom Qty bernama standar, ambil kolom angka positif terakhir di baris
      if (qtyCol === -1) {
        for (let c = row.length - 1; c >= 0; c--) {
          if (c === skuCol || c === prodCol || c === colorCol || c === sizeCol || c === dateCol) {
            continue;
          }
          const cand = evalStockQty(row[c]);
          if (cand > 0 && cand < 100000) {
            qty = cand;
            break;
          }
        }
      }

      if (qty <= 0 || (!rawSku && !rawProd)) continue;
      seq += 1;

      const composedSku =
        rawSku ||
        (rawSize || rawColor
          ? `${rawProd}${rawSize ? `- ${rawSize}` : ''}${rawColor ? ` -${rawColor}` : ''}`
          : rawProd);

      parsedRows.push({
        order_no: lastRefNo || `IN-${dateCompact}-${String(seq).padStart(3, '0')}`,
        channel: 'reseller',
        order_date: rawDate,
        customer_name: rawNote || 'Barang Masuk Konveksi',
        status: 'completed',
        sku: composedSku.toUpperCase(),
        product_name: rawProd || rawSku,
        color: rawColor || undefined,
        size: rawSize || undefined,
        qty,
        gross_amount: rawPrice * qty,
        admin_fee: 0,
        net_amount: rawPrice * qty,
        order_note: rawNote || undefined,
      });
    }

    if (parsedRows.length > 0) {
      return {
        sheetName: bestSheetName,
        detectedFormat: sizeMatrixCols.length >= 2 ? 'size_matrix' : 'standard_table',
        headers: headerCells.filter(Boolean),
        rows: parsedRows,
      };
    }
  }

  // MODE 3: Fallback Free-Text / Tanpa Header (mis. kolom A berisi "Barton cream L/XL 44" atau kolom A=SKU, kolom B=Qty)
  const fallbackRows: ParsedMarketplaceRow[] = [];
  let seq = 0;
  let lastProd = '';

  for (const row of bestGrid) {
    const vals = (row || []).map((c) => String(c ?? '').trim()).filter(Boolean);
    if (vals.length === 0) continue;

    // Kasus A: 2+ kolom tanpa header (kolom 0 = nama/SKU, kolom terakhir = qty)
    if (vals.length >= 2) {
      const q = evalStockQty(vals[vals.length - 1]);
      if (q > 0 && q < 100000 && !/^(total|grand\s*total|jumlah)/i.test(vals[0])) {
        seq += 1;
        const label = vals.slice(0, -1).join(' ');
        const prod = vals[0];
        const color = vals.length >= 3 ? vals[1] : undefined;
        const size = vals.length >= 4 ? vals[2] : undefined;
        lastProd = prod;
        fallbackRows.push({
          order_no: `IN-${dateCompact}-${String(seq).padStart(3, '0')}`,
          channel: 'reseller',
          order_date: todayStr,
          customer_name: 'Barang Masuk Sheet',
          status: 'completed',
          sku: label.toUpperCase(),
          product_name: prod,
          color,
          size,
          qty: q,
          gross_amount: 0,
          admin_fee: 0,
          net_amount: 0,
        });
        continue;
      }
    }

    // Kasus B: 1 kolom teks catatan ("Barton cream L/XL 1 + 1 + 8 + 34")
    const line = vals.join(' ');
    const qtyMatch = line.match(/(?:[x×=:]\s*)?(\d+(?:\s*\+\s*\d+)*)\s*(?:pcs)?\s*$/i);
    if (!qtyMatch) continue;
    const q = evalStockQty(qtyMatch[1]);
    if (q <= 0 || q >= 100000) continue;
    const desc = line.slice(0, qtyMatch.index).trim();
    if (!desc || /^(total|grand|jumlah|senin|selasa|rabu|kamis|jumat|sabtu|minggu)/i.test(desc)) {
      continue;
    }
    seq += 1;
    const prod = desc || lastProd;
    lastProd = prod;
    fallbackRows.push({
      order_no: `IN-${dateCompact}-${String(seq).padStart(3, '0')}`,
      channel: 'reseller',
      order_date: todayStr,
      customer_name: 'Barang Masuk Sheet',
      status: 'completed',
      sku: desc.toUpperCase(),
      product_name: prod,
      qty: q,
      gross_amount: 0,
      admin_fee: 0,
      net_amount: 0,
    });
  }

  return {
    sheetName: bestSheetName,
    detectedFormat: fallbackRows.length > 0 ? 'free_text' : 'empty',
    headers: headerCells.filter(Boolean),
    rows: fallbackRows,
  };
}
