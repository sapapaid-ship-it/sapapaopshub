import { NextRequest, NextResponse } from 'next/server';
import { extractText } from 'unpdf';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getTodayDateWIB } from '@/lib/format';
import { TENANT_CONFIG } from '@/lib/tenant-config';

export const runtime = 'nodejs';
export const maxDuration = 60;

interface ParsedKonveksiItem {
  variant_id: string | null;
  sku: string;
  item_name: string;
  color: string;
  size: string;
  qty: number;
  unit_cost: number;
  subtotal: number;
  unit_note?: string;
}

const ID_MONTHS: Record<string, string> = {
  jan: '01',
  januari: '01',
  feb: '02',
  februari: '02',
  mar: '03',
  maret: '03',
  apr: '04',
  april: '04',
  mei: '05',
  may: '05',
  jun: '06',
  juni: '06',
  jul: '07',
  juli: '07',
  agu: '08',
  ags: '08',
  agustus: '08',
  aug: '08',
  sep: '09',
  sept: '09',
  september: '09',
  okt: '10',
  oktober: '10',
  oct: '10',
  nov: '11',
  november: '11',
  des: '12',
  desember: '12',
  dec: '12',
};

function parseRupiahNumber(raw: string): number {
  const s = raw.trim().replace(/^Rp\.?\s*/i, '').replace(/,-$/, '');
  if (!s) return 0;
  // Format Indonesia: 1.250.000 atau 1.250.000,00 atau 1,250,000
  if (/^\d{1,3}(\.\d{3})+(,\d{1,2})?$/.test(s)) {
    return Math.round(Number(s.replace(/\./g, '').replace(',', '.')));
  }
  if (/^\d{1,3}(,\d{3})+(\.\d{1,2})?$/.test(s)) {
    return Math.round(Number(s.replace(/,/g, '')));
  }
  const digits = s.replace(/[^0-9]/g, '');
  return digits ? Number(digits) : 0;
}

function parseDateFromText(text: string): string {
  // YYYY-MM-DD
  const iso = text.match(/\b(202\d)[/-](0[1-9]|1[0-2])[/-](0[1-9]|[12]\d|3[01])\b/);
  if (iso) return `${iso[1]}-${iso[2]}-${iso[3]}`;

  // DD/MM/YYYY or DD-MM-YYYY
  const dmy = text.match(/\b(0?[1-9]|[12]\d|3[01])[/-](0?[1-9]|1[0-2])[/-](202\d)\b/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }

  // DD Bulan YYYY (e.g. 03 Des 2026 / 3 Desember 2026)
  const wordDate = text.match(
    /\b(0?[1-9]|[12]\d|3[01])\s+([A-Za-z]{3,10})\s+(202\d)\b/i
  );
  if (wordDate) {
    const mon = ID_MONTHS[wordDate[2].toLowerCase()];
    if (mon) {
      return `${wordDate[3]}-${mon}-${wordDate[1].padStart(2, '0')}`;
    }
  }

  return getTodayDateWIB();
}

function extractInvoiceNumber(text: string): string {
  const patterns = [
    /(?:No\.?\s*(?:Nota|Invoice|Inv|Faktur|PO|Order)|Invoice\s*#|Nota\s*#)\s*[:：#]?\s*([A-Z0-9][A-Z0-9/_-]{2,28})/i,
    /\b((?:INV|PO|NT|KNV|FK)[/-][A-Z0-9/_-]{3,24})\b/i,
  ];
  for (const p of patterns) {
    const m = text.match(p);
    if (m && m[1] && !/^(?:TANGGAL|DATE|KEPADA|TO)$/i.test(m[1])) {
      return m[1].trim().toUpperCase();
    }
  }
  const todayCompact = getTodayDateWIB().replace(/-/g, '');
  const rand = Math.floor(100 + Math.random() * 900);
  return `KNV-${todayCompact}-${rand}`;
}

function extractSupplierName(lines: string[], fileName: string): string {
  const full = lines.join('\n');
  const explicit = full.match(
    /(?:Konveksi|Supplier|Vendor|Dari|Pengirim|Nama\s*Toko|Workshop)\s*[:：]\s*([A-Za-z0-9.&,\-\s]{3,50})/i
  );
  if (explicit && explicit[1]) {
    const clean = explicit[1].split(/\n|Telp|WA|HP|Alamat|Tanggal/i)[0].trim();
    if (clean.length >= 3) return clean;
  }

  // Cari baris atas yang mengandung kata Konveksi / Garment / CV / UD / PT / Collection / Textile
  for (const line of lines.slice(0, 12)) {
    const t = line.trim();
    if (
      t.length >= 4 &&
      t.length <= 60 &&
      /(?:konveksi|garment|garmen|textile|tekstil|collection|fashion|tailor|jahit|\bCV\.?|\bUD\.?|\bPT\.?)/i.test(
        t
      ) &&
      !/sapapa/i.test(t)
    ) {
      return t.replace(/^(?:nota|invoice|faktur)\s*/i, '').trim();
    }
  }

  // Baris pertama non-generic
  for (const line of lines.slice(0, 6)) {
    const t = line.trim();
    if (
      t.length >= 3 &&
      t.length <= 45 &&
      !/^(?:invoice|nota|faktur|kwitansi|tanda terima|tanggal|no\.|kepada|yth|sapapa)/i.test(
        t
      ) &&
      !/^\d+/.test(t)
    ) {
      return t;
    }
  }

  return fileName.replace(/\.pdf$/i, '').replace(/[_-]+/g, ' ').trim() || 'Konveksi';
}

function extractLabeledAmount(text: string, regexes: RegExp[]): number {
  for (const rx of regexes) {
    const m = text.match(rx);
    if (m && m[1]) {
      const val = parseRupiahNumber(m[1]);
      if (val > 0) return val;
    }
  }
  return 0;
}

function normalizeMatch(s: string): string {
  return s.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

export async function POST(req: NextRequest) {
  if (!TENANT_CONFIG.enableKonveksi) {
    return NextResponse.json(
      { ok: false, error: 'Modul Pembelian Konveksi tidak aktif pada workspace ini.' },
      { status: 403 }
    );
  }
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_keuangan'], 'konveksi');
  if (auth.errorResponse) return auth.errorResponse;

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Gagal membaca form upload PDF.' },
      { status: 400 }
    );
  }

  const file = formData.get('file');
  if (!(file instanceof File)) {
    return NextResponse.json(
      { ok: false, error: 'File PDF nota konveksi wajib dipilih.' },
      { status: 400 }
    );
  }

  const ab = await file.arrayBuffer();
  const buffer = Buffer.from(ab);

  // Simpan data URL untuk lampiran jika ukuran <= 3.5 MB
  const pdfDataUrl =
    buffer.byteLength <= 3.5 * 1024 * 1024
      ? `data:application/pdf;base64,${buffer.toString('base64')}`
      : null;

  let rawText = '';
  let totalPages = 1;
  try {
    const extracted = await extractText(new Uint8Array(ab), {
      mergePages: false,
    });
    const pages = Array.isArray(extracted.text)
      ? extracted.text
      : [String(extracted.text ?? '')];
    totalPages = pages.length;
    rawText = pages.join('\n');
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? `Gagal mengekstrak teks PDF: ${err.message}`
            : 'Gagal membaca isi file PDF.',
      },
      { status: 400 }
    );
  }

  const lines = rawText
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, ' ').trim())
    .filter(Boolean);

  const isScannedImage = rawText.replace(/\s+/g, '').length < 25;

  const poNumber = extractInvoiceNumber(rawText);
  const purchaseDate = parseDateFromText(rawText);
  const supplierName = extractSupplierName(lines, file.name);
  const phoneMatch = rawText.match(/(?:08\d{8,12}|\+62\s?8\d{8,12}|628\d{8,12})/);
  const supplierPhone = phoneMatch ? phoneMatch[0].replace(/\s+/g, '') : '';

  const shippingCost = extractLabeledAmount(rawText, [
    /(?:Ongkir|Ongkos\s*Kirim|Biaya\s*Kirim|Ekspedisi|Kargo)\s*[:：]?\s*(?:Rp\.?\s*)?([\d.,]{3,15})/i,
  ]);
  const paidAmount = extractLabeledAmount(rawText, [
    /(?:DP|Uang\s*Muka|Sudah\s*Dibayar|Terbayar|Bayar)\s*[:：]?\s*(?:Rp\.?\s*)?([\d.,]{4,15})/i,
  ]);
  const grandTotalDetected = extractLabeledAmount(rawText, [
    /(?:Grand\s*Total|Total\s*(?:Tagihan|Bayar|Pembayaran|Akhir|Keseluruhan|Harga)|Jumlah\s*Total)\s*[:：]?\s*(?:Rp\.?\s*)?([\d.,]{4,15})/i,
    /^Total\s*[:：]?\s*(?:Rp\.?\s*)?([\d.,]{4,15})/im,
  ]);

  // Ekstrak baris item dari teks nota konveksi
  const skipLineRx =
    /^(?:no\.?\s*nama|nama\s*barang|deskripsi|uraian|item|qty|jumlah|harga|subtotal|total|grand\s*total|ongkir|ongkos|dp\b|uang\s*muka|sisa|diskon|ppn|terbilang|catatan|note|rekening|bca|bri|mandiri|bni|transfer|hormat|penerima|pengirim|tanggal|invoice|nota|faktur|alamat|telp|hp|wa\b)/i;

  const rawItems: ParsedKonveksiItem[] = [];

  for (const line of lines) {
    if (skipLineRx.test(line)) continue;
    if (line.length < 6) continue;

    // Pola 1: [No] Nama Barang  <qty> [pcs|lsn|lusin|kodi|ptg]  [x|@]  <harga>  [=]  <subtotal>
    const m1 = line.match(
      /^(?:\d{1,2}[.)]\s+)?(.+?)\s+(\d{1,5})\s*(pcs|pc|ptg|potong|biji|buah|lsn|lusin|kodi|dz)?\s*(?:x|@|\*)?\s*(?:Rp\.?\s*)?(\d{1,3}(?:[.,]\d{3})+|\d{4,8})\s*(?:=)?\s*(?:Rp\.?\s*)?(\d{1,3}(?:[.,]\d{3})+|\d{4,10})?$/i
    );
    if (m1) {
      const nameRaw = m1[1].trim();
      if (skipLineRx.test(nameRaw) || nameRaw.length < 2) continue;
      let qty = Number(m1[2]);
      const unit = (m1[3] || 'pcs').toLowerCase();
      const numA = parseRupiahNumber(m1[4]);
      const numB = m1[5] ? parseRupiahNumber(m1[5]) : 0;

      if (qty <= 0 || qty > 50000 || numA < 1000) continue;

      let unitNote: string | undefined;
      let unitCost = numA;
      let subtotal = numB > 0 ? numB : qty * numA;

      // Jika numB ada dan numA * qty tidak sama dengan numB, cek konversi satuan
      if (unit === 'kodi') {
        unitNote = `${qty} kodi → ${qty * 20} pcs`;
        qty = qty * 20;
        unitCost = subtotal > 0 ? Math.round(subtotal / qty) : Math.round(numA / 20);
      } else if (unit === 'lsn' || unit === 'lusin' || unit === 'dz') {
        unitNote = `${qty} lusin → ${qty * 12} pcs`;
        qty = qty * 12;
        unitCost = subtotal > 0 ? Math.round(subtotal / qty) : Math.round(numA / 12);
      } else if (numB === 0 && qty > 1 && numA > 300000) {
        // Kadang baris hanya punya Qty + Subtotal (tanpa kolom harga satuan)
        subtotal = numA;
        unitCost = Math.round(numA / qty);
      } else if (numB > 0 && Math.abs(qty * numA - numB) > Math.max(1000, numB * 0.05)) {
        subtotal = qty * numA;
      }

      rawItems.push({
        variant_id: null,
        sku: '',
        item_name: nameRaw,
        color: '-',
        size: 'All Size',
        qty,
        unit_cost: unitCost,
        subtotal,
        unit_note: unitNote,
      });
    }
  }

  // Auto-match dengan katalog product_variants di Supabase (paginasi penuh >1000 varian)
  const supabase = getSupabaseAdmin();
  if (supabase && rawItems.length > 0) {
    const { data: variants } = await fetchAllRows<Record<string, unknown>>((from, to) =>
      supabase
        .from('product_variants')
        .select('id, sku, color, size, hpp, products(name)')
        .order('id', { ascending: true })
        .range(from, to)
    );

    if (variants && variants.length > 0) {
      const catalog = variants.map((v) => {
        const prod = v.products as { name?: string } | null;
        return {
          id: String(v.id),
          sku: String(v.sku || ''),
          color: String(v.color || '-'),
          size: String(v.size || 'All Size'),
          name: String(prod?.name || ''),
          normSku: normalizeMatch(String(v.sku || '')),
          normFull: normalizeMatch(`${prod?.name || ''} ${v.color || ''}`),
        };
      });

      for (const item of rawItems) {
        const normItem = normalizeMatch(item.item_name);
        if (!normItem) continue;
        const found =
          catalog.find((c) => c.normSku && normItem.includes(c.normSku)) ||
          catalog.find((c) => c.normFull && normItem.includes(c.normFull));
        if (found) {
          item.variant_id = found.id;
          item.sku = found.sku;
          item.color = found.color;
          item.size = found.size;
        }
      }
    }
  }

  return NextResponse.json({
    ok: true,
    total_pages: totalPages,
    is_scanned_image: isScannedImage,
    pdf_file_name: file.name,
    pdf_data_url: pdfDataUrl,
    parsed: {
      po_number: poNumber,
      purchase_date: purchaseDate,
      supplier_name: supplierName,
      supplier_phone: supplierPhone,
      shipping_cost: shippingCost,
      paid_amount: paidAmount,
      grand_total_detected: grandTotalDetected,
      items: rawItems,
    },
    raw_text: rawText.slice(0, 8000),
  });
}
