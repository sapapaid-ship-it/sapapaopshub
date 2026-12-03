import * as XLSX from 'xlsx';
import { Channel } from './types';
import { getTodayDateWIB } from './format';

export interface ParsedMarketplaceRow {
  order_no: string;
  channel: Channel;
  order_date: string;
  customer_name: string;
  status: string;
  sku: string;
  product_name: string;
  qty: number;
  gross_amount: number;
  admin_fee: number;
  net_amount: number;
  tracking_no?: string;
  courier?: string;
  order_note?: string;
  store_name?: string;
}

function normalizeCourier(raw: unknown): string {
  const s = String(raw ?? '').toUpperCase();
  if (!s) return 'Lainnya';
  if (s.includes('SPX') || s.includes('SHOPEE')) return 'SPX';
  if (s.includes('J&T') || s.includes('JNT')) return 'J&T';
  if (s.includes('JNE')) return 'JNE';
  if (s.includes('SICEPAT')) return 'SiCepat';
  if (s.includes('NINJA')) return 'Ninja';
  if (s.includes('ANTERAJA')) return 'AnterAja';
  return 'Lainnya';
}

export interface ParseResult {
  detectedChannel: Channel | 'unknown';
  headers: string[];
  rows: ParsedMarketplaceRow[];
}

function parseCurrency(val: unknown): number {
  if (typeof val === 'number') return Number.isFinite(val) ? val : 0;
  if (!val) return 0;
  const str = String(val)
    .replace(/Rp/gi, '')
    .replace(/\s+/g, '')
    .replace(/\.(?=\d{3}(\D|$))/g, '') // hapus pemisah ribuan titik (format ID)
    .replace(/,/g, '.');
  const num = parseFloat(str.replace(/[^0-9.-]/g, ''));
  return Number.isFinite(num) ? Math.abs(num) : 0;
}

function parseDate(val: unknown): string {
  if (!val) return getTodayDateWIB();
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    return val.toISOString().slice(0, 10);
  }
  const str = String(val).trim();
  // Coba ambil YYYY-MM-DD
  const isoMatch = str.match(/(\d{4})[-/](\d{2})[-/](\d{2})/);
  if (isoMatch) {
    return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;
  }
  // Coba format DD-MM-YYYY atau DD/MM/YYYY
  const idMatch = str.match(/(\d{2})[-/](\d{2})[-/](\d{4})/);
  if (idMatch) {
    return `${idMatch[3]}-${idMatch[2]}-${idMatch[1]}`;
  }
  return getTodayDateWIB();
}

function pickCol(row: Record<string, unknown>, candidates: string[]): unknown {
  const keys = Object.keys(row);
  for (const cand of candidates) {
    const exact = keys.find((k) => k.trim().toLowerCase() === cand.toLowerCase());
    if (exact && row[exact] !== undefined && row[exact] !== '') {
      return row[exact];
    }
  }
  for (const cand of candidates) {
    const partial = keys.find((k) =>
      k.trim().toLowerCase().includes(cand.toLowerCase())
    );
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
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const firstSheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
  });

  if (rawRows.length === 0) {
    return { detectedChannel: 'unknown', headers: [], rows: [] };
  }

  const headers = Object.keys(rawRows[0]);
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
      const kodeProduk = String(raw['Kode Produk'] ?? '').trim();
      // Hentikan jika bertemu section header kedua (CSV gabungan multi-tab)
      if (!kodeProduk || kodeProduk === 'Kode Produk') {
        if (validRows.length > 0 && kodeProduk === 'Kode Produk') break;
        continue;
      }
      validRows.push(raw);

      const namaVar = String(raw['Nama Variasi'] ?? '').trim();
      const qtyReady = parseCurrency(raw['Produk (Pesanan Siap Dikirim)']);
      const qtyCreated = parseCurrency(raw['Produk (Pesanan Dibuat)']);
      const qty = qtyReady > 0 ? qtyReady : qtyCreated;
      if (namaVar && namaVar !== '-' && qty > 0) {
        productsWithVariationSales.add(kodeProduk);
      }
    }

    for (const raw of validRows) {
      const kodeProduk = String(raw['Kode Produk'] ?? '').trim();
      const produkName = String(raw['Produk'] ?? 'Produk Marketplace').trim();
      const namaVar = String(raw['Nama Variasi'] ?? '').trim();
      const isParentRow = !namaVar || namaVar === '-';

      // Jika produk ini sudah ada rincian variasi yang terjual, lewati baris induknya
      if (isParentRow && productsWithVariationSales.has(kodeProduk)) {
        continue;
      }

      const qtyReady = Math.round(parseCurrency(raw['Produk (Pesanan Siap Dikirim)']));
      const qtyCreated = Math.round(parseCurrency(raw['Produk (Pesanan Dibuat)']));
      const qty = qtyReady > 0 ? qtyReady : qtyCreated;

      const salesReady = parseCurrency(raw['Penjualan (Pesanan Siap Dikirim) (IDR)']);
      const salesCreated = parseCurrency(raw['Total Penjualan (Pesanan Dibuat) (IDR)']);
      const grossAmount = salesReady > 0 ? salesReady : salesCreated;

      if (qty <= 0 && grossAmount <= 0) continue;

      const skuInduk = String(raw['SKU Induk'] ?? '').trim();
      // XLSX menamai kolom duplikat "Kode Variasi" kedua sebagai "Kode Variasi_1"
      const kodeVarId = String(raw['Kode Variasi'] ?? '').trim();
      const kodeVarSku = String(raw['Kode Variasi_1'] ?? '').trim();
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

  for (const raw of rawRows) {
    const orderNoRaw = pickCol(raw, [
      'No. Pesanan',
      'Order ID',
      'orderNumber',
      'Order Number',
      'No Order',
    ]);
    const orderNo = String(orderNoRaw ?? '').trim();
    if (!orderNo) continue;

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
      'Recipient',
      'customerName',
      'Customer',
    ]);
    const grossRaw = pickCol(raw, [
      'Total Pembayaran',
      'Total Harga Produk',
      'Order Amount',
      'SKU Subtotal After Discount',
      'paidPrice',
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

    const qty = Math.max(1, Math.round(parseCurrency(qtyRaw) || 1));
    const grossAmount = normalizedStatus === 'cancelled' ? 0 : parseCurrency(grossRaw);
    const adminFee = normalizedStatus === 'cancelled' ? 0 : parseCurrency(adminRaw);
    const netAmount =
      normalizedStatus === 'cancelled'
        ? 0
        : netRaw !== undefined && netRaw !== ''
          ? parseCurrency(netRaw)
          : Math.max(0, grossAmount - adminFee);

    parsedRows.push({
      order_no: orderNo,
      channel,
      order_date: parseDate(dateRaw),
      customer_name: String(customerRaw ?? 'Customer Marketplace').trim(),
      status: normalizedStatus,
      sku: String(skuRaw ?? 'UNKNOWN').trim().toUpperCase(),
      product_name: String(productRaw ?? 'Produk Fashion').trim(),
      qty,
      gross_amount: grossAmount,
      admin_fee: adminFee,
      net_amount: netAmount,
      tracking_no: String(trackingRaw ?? '').trim() || undefined,
      courier: trackingRaw ? normalizeCourier(courierRaw) : undefined,
      order_note: String(noteRaw ?? '').trim() || undefined,
    });
  }

  return {
    detectedChannel: detected,
    headers,
    rows: parsedRows,
  };
}

export interface ParsedReturnRow {
  return_tracking_no: string;
  original_tracking_no?: string;
  order_no: string;
  channel: Channel;
  courier?: string;
  sku: string;
  qty: number;
  reason?: string;
  refund_amount: number;
}

export interface ParseReturnResult {
  detectedChannel: Channel | 'unknown';
  rows: ParsedReturnRow[];
}

export function parseMarketplaceReturnsFile(
  buffer: ArrayBuffer,
  overrideChannel?: Channel
): ParseReturnResult {
  const workbook = XLSX.read(buffer, { type: 'array', cellDates: true });
  const firstSheetName = workbook.SheetNames[0];
  const sheet = workbook.Sheets[firstSheetName];
  const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(sheet, {
    defval: '',
  });

  if (rawRows.length === 0) {
    return { detectedChannel: 'unknown', rows: [] };
  }

  const headers = Object.keys(rawRows[0]);
  const detected = detectMarketplaceChannel(headers);
  const channel: Channel =
    overrideChannel ?? (detected === 'unknown' ? 'shopee' : detected);

  const parsed: ParsedReturnRow[] = [];
  const seen = new Set<string>();

  for (const raw of rawRows) {
    const retTrackRaw = pickCol(raw, [
      'No. Resi Pengembalian',
      'Nomor Resi Pengembalian',
      'Return Tracking Number',
      'Return Tracking ID',
      'Resi Retur',
      'No. Resi Retur',
      'Tracking Number',
      'No. Resi',
      'Nomor Resi',
      'AWB',
    ]);
    const origTrackRaw = pickCol(raw, [
      'No. Resi Pengiriman',
      'No. Resi Awal',
      'Original Tracking Number',
      'Resi Awal',
      'Forward Tracking Number',
    ]);
    const orderNoRaw = pickCol(raw, [
      'No. Pesanan',
      'Order ID',
      'orderNumber',
      'ID Pesanan',
      'No Order',
      'No. Pengembalian',
      'Return ID',
    ]);

    const retTrack = String(retTrackRaw ?? '').trim().toUpperCase();
    const origTrack = String(origTrackRaw ?? '').trim().toUpperCase();
    const orderNo = String(orderNoRaw ?? '').trim();

    if (!retTrack && !origTrack && !orderNo) continue;

    const dedupKey = retTrack || origTrack || orderNo;
    if (seen.has(dedupKey)) continue;
    seen.add(dedupKey);

    const skuRaw = pickCol(raw, [
      'Nomor Referensi SKU',
      'Seller SKU',
      'sellerSku',
      'SKU Induk',
      'SKU',
      'Nama Produk',
      'Product Name',
      'Produk',
    ]);
    const qtyRaw = pickCol(raw, [
      'Jumlah Dikembalikan',
      'Return Quantity',
      'Jumlah',
      'Quantity',
      'Qty',
    ]);
    const reasonRaw = pickCol(raw, [
      'Alasan Pengembalian',
      'Return Reason',
      'Alasan',
      'Reason',
      'Catatan',
      'Keterangan',
    ]);
    const courierRaw = pickCol(raw, [
      'Ekspedisi Pengembalian',
      'Return Logistics',
      'Jasa Kirim',
      'Opsi Pengiriman',
      'Shipping Provider',
      'Kurir',
      'Ekspedisi',
    ]);
    const refundRaw = pickCol(raw, [
      'Jumlah Pengembalian Dana',
      'Refund Amount',
      'Total Pengembalian',
      'Total Pembayaran',
    ]);

    parsed.push({
      return_tracking_no: retTrack,
      original_tracking_no: origTrack || undefined,
      order_no: orderNo || `ORD-${retTrack.slice(-8) || Date.now()}`,
      channel,
      courier: courierRaw ? normalizeCourier(courierRaw) : undefined,
      sku: String(skuRaw ?? 'UNKNOWN').trim().toUpperCase() || 'UNKNOWN',
      qty: Math.max(1, Math.round(parseCurrency(qtyRaw) || 1)),
      reason: String(reasonRaw ?? '').trim() || undefined,
      refund_amount: parseCurrency(refundRaw),
    });
  }

  return {
    detectedChannel: detected,
    rows: parsed,
  };
}
