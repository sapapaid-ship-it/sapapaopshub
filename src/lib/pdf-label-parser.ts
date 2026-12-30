import { detectCourier } from './courier-detector';
import { getTodayDateWIB } from './format';
import { ParsedMarketplaceRow } from './marketplace-parser';
import { extractTrailingColor, normalizeSizeToken } from './sku-matcher';
import { canonicalizeTrackingForCourier } from './tracking-utils';
import { Channel } from './types';

export interface SkippedPdfPage {
  page: number;
  reason: string;
  preview: string;
}

export interface PdfLabelParseOutput {
  rows: ParsedMarketplaceRow[];
  detectedChannel: Channel | 'unknown';
  totalPages: number;
  parsedPages: number;
  skippedPages: SkippedPdfPage[];
  uniqueTrackingCount: number;
  uniqueOrderCount: number;
}

function normalizePdfText(raw: string): string {
  return String(raw || '')
    .replace(/\r\n?/g, '\n')
    .replace(/[\u200B-\u200D\uFEFF]/g, '')
    .replace(/\u00A0/g, ' ');
}

function parseShipDate(pageText: string): string {
  const m =
    pageText.match(
      /(?:Ship|Shipping Date|Download|Batas\s*Kirim)\s*[:：]?\s*(?:\d{2}:\d{2}\s*(?:AM|PM)?\s*)?(\d{2})[-/](\d{2})[-/](202\d)/i
    ) || pageText.match(/\b(\d{2})[-/](0[1-9]|1[0-2])[-/](202\d)\b/);
  if (m) {
    const dd = Number(m[1]);
    const mm = Number(m[2]);
    if (mm >= 1 && mm <= 12 && dd >= 1 && dd <= 31) {
      return `${m[3]}-${m[2]}-${m[1]}`;
    }
  }
  return getTodayDateWIB();
}

function cleanGluedTracking(raw: string): string {
  let s = raw
    .replace(/[\s-]+/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '');
  // Buang kata layanan yang menempel tanpa spasi di ujung hasil ekstraksi teks PDF
  // (untuk prefix numerik seperti JY/GTL/00/CM boleh buang COD/EZ/REG/STD; untuk SPXID/SHPE jaga agar kode valid tidak terpotong)
  if (/^(?:JY|JP|JX|JT|JD|JO|JS|JB|JZ|GTL|TG|TKP|CM|JN|TL|TJ|NJ|00|1000)/.test(s)) {
    s = s.replace(
      /(?:NONCOD|COD|CASHLESS|REGULER|STANDARD|STD|HEMAT|KARGO|SICEPAT|SHOPEE|TIKTOK|EXPRESS|EZ)$/i,
      ''
    );
  } else {
    s = s.replace(
      /(?:NONCOD|CASHLESS|REGULER|STANDARD|HEMAT|KARGO|SICEPAT|SHOPEE|TIKTOK|EXPRESS)$/i,
      ''
    );
    if (s.length > 16 && s.endsWith('COD')) {
      s = s.slice(0, -3);
    }
  }
  return s;
}

function isLikelyFalsePositiveTracking(code: string): boolean {
  if (!code || code.length < 8 || code.length > 26) return true;
  if (!/\d/.test(code)) return true;
  // Bukan Order ID TikTok 17-20 digit (56/57/58/59... atau ID58...)
  if (/^(?:ID)?5[6789]\d{14,18}$/.test(code)) return true;
  // Bukan label kata umum dengan prefix ID (mis. IDPESANAN..., IDORDER...)
  if (/^ID(?:ORDER|PESANAN|TIKTOK|SHOPEE|LAZADA|TRACK)/i.test(code)) return true;
  // Bukan nomor HP Indonesia
  if (/^(?:628|08)\d{8,12}$/.test(code)) return true;
  // Bukan tanggal DDMMYYYY atau YYYYMMDD
  if (/^(?:\d{2}(?:0[1-9]|1[0-2])202\d|202\d(?:0[1-9]|1[0-2])\d{2})$/.test(code)) return true;
  // Bukan kode order Shopee 14 karakter (23-29 + YYMM + 8 alnum)
  if (
    /^2[3-9]\d{4}[A-Z0-9]{8}$/.test(code) &&
    !/^(?:SPX|SHP|ID2|GTL|JY|JP|JX|JT|JD|JO|JS|JB|JZ|CM|JN|TL|TJ|NL|NV|NJ|LX|LZ|1000|00)/.test(code)
  ) {
    return true;
  }
  return false;
}

interface PositionedToken {
  value: string;
  index: number;
}

/**
 * Ekstrak SEMUA nomor resi valid dari teks halaman PDF (mendukung teks menempel tanpa spasi
 * seperti "JY2455355729COD", resi berspasi "0069 2861 9929", maupun SiCepat 10-digit tanpa "00").
 */
export function extractAllTrackingsWithPos(rawText: string): PositionedToken[] {
  const flat = normalizePdfText(rawText);
  const found: PositionedToken[] = [];
  const seen = new Set<string>();

  const pushHit = (rawCandidate: string, index: number) => {
    const cleaned = cleanGluedTracking(rawCandidate);
    if (isLikelyFalsePositiveTracking(cleaned)) return;
    const canonical = canonicalizeTrackingForCourier(cleaned);
    if (seen.has(canonical)) return;
    seen.add(canonical);
    found.push({ value: canonical, index });
  };

  // 1) Explicit label: "No. Resi: ...", "Tracking ID: ...", "AWB: ..."
  // Hanya gabungkan token berikutnya jika berupa potongan angka barcode (mis. "0069 2861 9929"),
  // JANGAN gabungkan kata alfabetik seperti "Penerima" / "COD" / "Standard".
  const explicitRe =
    /(?:No\.?\s*Resi|Nomor\s*Resi|Tracking\s*(?:ID|No\.?|Number)?|AWB(?:\s*No\.?)?|Waybill)\s*[:：#]\s*([A-Z0-9][A-Z0-9 \-]{7,28})/gi;
  let m: RegExpExecArray | null;
  while ((m = explicitRe.exec(flat)) !== null) {
    const firstSegment = (m[1].split(/\s{2,}|\n/)[0] || m[1]).trim();
    const tokens = firstSegment.split(/\s+/).filter(Boolean);
    if (tokens.length === 0) continue;
    let candidate = tokens[0];
    if (candidate.length < 10 || !/\d/.test(candidate)) {
      for (let ti = 1; ti < Math.min(tokens.length, 5); ti++) {
        if (/^\d{1,6}$/.test(tokens[ti])) {
          candidate += tokens[ti];
        } else {
          break;
        }
      }
    }
    pushHit(candidate, m.index);
  }

  // 2) Pola kurir presisi tinggi (tanpa \b akhir yang rapuh bila menempel huruf "COD"/"EZ"/"REG")
  const courierPatterns: RegExp[] = [
    // Instant & Same Day (Gojek GK-..., Grab IN-..., Paxel TSPX-..., Shopee/SPX Instant 18-20 digit 33..39...)
    /(?<![A-Z0-9])(GK-\d{1,4}-\d{6,14})(?![A-Z0-9])/gi,
    /(?<![A-Z0-9])(IN-\d{1,4}-[A-Z0-9]{8,28})(?![A-Z0-9])/gi,
    /(?<![A-Z0-9])(TSPX-\d{6,16})(?![A-Z0-9])/gi,
    /(?<!\d)(3[3-9]\d{15,18})(?!\d)/g,
    // SPX Express (SPXID... atau Shopee return ID26...A)
    /(?<![A-Z0-9])(SPXID[A-Z0-9]{8,20}?)(?=(?:(?:NONCOD|COD|CASHLESS|REGULER|STANDARD|STD|HEMAT|KARGO|EXPRESS)(?![A-Z0-9])|[^A-Z0-9]|$))/gi,
    /(?<![A-Z0-9])(SPX[0-9][A-Z0-9]{7,18}?)(?=(?:(?:NONCOD|COD|CASHLESS|REGULER|STANDARD|STD|HEMAT|KARGO|EXPRESS)(?![A-Z0-9])|[^A-Z0-9]|$))/gi,
    /(?<![A-Z0-9])(ID2\d{10,16}[A-Z]?)(?![A-Z0-9])/gi,
    // Pos Indonesia (Shopee Cashless SHPE...)
    /(?<![A-Z0-9])(SHPE[A-Z0-9]{8,20}?)(?=(?:(?:NONCOD|COD|CASHLESS|REGULER|STANDARD|STD|HEMAT|KARGO|EXPRESS)(?![A-Z0-9])|[^A-Z0-9]|$))/gi,
    // GTL / GoTo Logistics / Tokopedia
    /(?<![A-Z0-9])(GTL\s*[-]?\s*\d(?:\s*[-]?\s*\d){7,13})(?!\d)/gi,
    /(?<![A-Z0-9])((?:TG|TKP)\s*[-]?\s*\d(?:\s*[-]?\s*\d){7,13})(?!\d)/gi,
    // J&T Express (JY, JP, JX, JT, JD, JO, JS, JB, JZ — termasuk bila berspasi/strip atau menempel huruf COD/EZ)
    /(?<![A-Z0-9])((?:JY|JP|JX|JT|JD|JO|JS|JB|JZ)\s*[-]?\s*\d(?:\s*[-]?\s*\d){7,13})(?!\d)/gi,
    // J&T Cargo (200... 12 digit)
    /(?<!\d)(200\d{9,11})(?!\d)/g,
    // JNE (CM, JN, TL, TJ)
    /(?<![A-Z0-9])((?:CM|JN|TL|TJ)\s*[-]?\s*\d(?:\s*[-]?\s*\d){7,13})(?!\d)/gi,
    // Ninja Xpress (NLID, NVID, NV, NJVTT)
    /(?<![A-Z0-9])((?:NLID|NVID|NJVTT|NV|NJ)\s*[-]?\s*[A-Z0-9]{8,16})(?![A-Z0-9])/gi,
    // Lazada LEX
    /(?<![A-Z0-9])((?:LXAD|LZD|LEX)\s*[-]?\s*[A-Z0-9]{8,16})(?![A-Z0-9])/gi,
    // AnterAja (1000...)
    /(?<!\d)(1000\d{10,14})(?!\d)/g,
    // Lion Parcel (11LP / 99LP) & SAP Express
    /(?<![A-Z0-9])((?:11LP|99LP|SAP)[A-Z0-9]{6,18})(?![A-Z0-9])/gi,
    // SiCepat 12-13 digit berawalan 00 (mendukung spasi/dash seperti "0069 2861 9929")
    /(?<!\d)(00(?:\s*[-]?\s*\d){10,11})(?!\d)/g,
    // JNE numerik 13-16 digit (01/02/03/88...)
    /(?<!\d)((?:01|02|03|88)\d{11,14})(?!\d)/g,
    // ID Express (ID + alnum, bukan ID58... TikTok order)
    /(?<![A-Z0-9])(ID[A-Z0-9]{10,18})(?![A-Z0-9])/gi,
  ];

  for (const re of courierPatterns) {
    re.lastIndex = 0;
    while ((m = re.exec(flat)) !== null) {
      pushHit(m[1], m.index);
    }
  }

  // 3) Fallback khusus SiCepat 10-digit tanpa "00" (misal "6928619929" atau "6928 6199 29") bila halaman menyebut SiCepat
  if (/sicepat|siunt|halu|gokil|best\b/i.test(flat)) {
    const sc10Re = /(?<!\d)(?:0?\s*)?([1-9]\d{3}\s*[-]?\s*\d{3}\s*[-]?\s*\d{3}|[1-9]\d{9})(?!\d)/g;
    while ((m = sc10Re.exec(flat)) !== null) {
      const rawAllDigits = m[0].replace(/\D/g, '');
      if (rawAllDigits.startsWith('08') || rawAllDigits.startsWith('62') || rawAllDigits.startsWith('02')) {
        continue;
      }
      const before = flat.slice(Math.max(0, m.index - 14), m.index);
      if (/\+62|\(62|telp|tlp|hp|wa\b|phone|kontak/i.test(before)) continue;
      const digits = m[1].replace(/\D/g, '');
      if (digits.length === 10 && !digits.startsWith('62') && !digits.startsWith('08')) {
        pushHit(digits, m.index);
      }
    }
  }

  return found.sort((a, b) => a.index - b.index);
}

export function extractAllTikTokOrderIdsWithPos(rawText: string): PositionedToken[] {
  const flat = normalizePdfText(rawText);
  const found: PositionedToken[] = [];
  const seen = new Set<string>();

  const pushHit = (val: string, index: number) => {
    const clean = val.replace(/\s+/g, '');
    if (clean.length < 14 || clean.length > 22) return;
    if (seen.has(clean)) return;
    seen.add(clean);
    found.push({ value: clean, index });
  };

  const labeledRe = /(?:Order\s*ID|TT\s*Order\s*ID|No\.?\s*Order)\s*[:：#]?\s*(\d[\d ]{13,24})/gi;
  let m: RegExpExecArray | null;
  while ((m = labeledRe.exec(flat)) !== null) {
    const digits = m[1].replace(/\s+/g, '');
    if (/^\d{14,22}$/.test(digits)) {
      pushHit(digits, m.index);
    }
  }

  const rawIdRe = /(?<!\d)(5[6789]\d{15,18})(?!\d)/g;
  while ((m = rawIdRe.exec(flat)) !== null) {
    pushHit(m[1], m.index);
  }

  return found.sort((a, b) => a.index - b.index);
}

export function extractAllShopeeOrderIdsWithPos(rawText: string): PositionedToken[] {
  const flat = normalizePdfText(rawText);
  const found: PositionedToken[] = [];
  const seen = new Set<string>();

  const pushHit = (val: string, index: number) => {
    const clean = val.trim().toUpperCase();
    if (!clean || clean.length < 12 || clean.length > 18) return;
    // Pastikan bukan resi kurir
    if (/^(?:SPX|SHPE|GTL|JY|JP|JX|JT|JD|JZ|CM|JN|TL|NLID|NVID|NJVTT|LXAD|00\d{10}|1000\d{10})/.test(clean)) {
      return;
    }
    if (seen.has(clean)) return;
    seen.add(clean);
    found.push({ value: clean, index });
  };

  const labeledRe = /(?:No\.?\s*Pesanan|Order\s*SN)\s*[:：#]?\s*([A-Z0-9]{12,18})/gi;
  let m: RegExpExecArray | null;
  while ((m = labeledRe.exec(flat)) !== null) {
    pushHit(m[1], m.index);
  }

  // Pola No Pesanan Shopee: 14 char diawali 23-29 + 4 digit + 8 alfanumerik (case-insensitive!)
  const rawOrderRe = /(?<![A-Z0-9])(2[3-9]\d{4}[A-Z0-9]{8})(?![A-Z0-9])/gi;
  while ((m = rawOrderRe.exec(flat)) !== null) {
    // Hindari angka murni tanggal/timestamp atau resi numerik
    if (/^\d{14}$/.test(m[1])) continue;
    pushHit(m[1], m.index);
  }

  return found.sort((a, b) => a.index - b.index);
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
      const isASize = /^(S|M|L|XL|XXL|XXXL|S\/M|L\/XL|M\/L|XL\/XXL|ALL\s*SIZE|ALLSIZE)$/i.test(a);
      const rawSize = isASize ? a : b;
      const rawColor = isASize ? b : a;
      const cleanSize = normalizeSizeToken(rawSize).replace(/^ALLSIZE$/, 'All Size');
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
  const flat = normalizePdfText(pageText);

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

  const userMatch = flat.match(/\bUsername\s*[:：][ \t]*([^\n]{2,40})/i);
  if (userMatch) {
    const c = cleanCandidate(userMatch[1]);
    if (c) return c;
  }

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

  if (/\byour\.outwear\b/i.test(flat)) return 'your.outwear';
  if (/\bBy\.Fanna\b/i.test(flat)) return 'By.Fanna';
  if (/\bSAPAPA\b/i.test(flat)) return 'SAPAPA';

  return fallback;
}

function extractBuyerName(pageText: string, fallback: string): string {
  const flat = normalizePdfText(pageText);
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

function sliceBlocksByAnchors(text: string, anchors: PositionedToken[]): string[] {
  if (anchors.length <= 1) return [text];
  const blocks: string[] = [];
  for (let i = 0; i < anchors.length; i++) {
    const curPos = anchors[i].index;
    const prevPos = i > 0 ? anchors[i - 1].index : 0;
    const nextPos = i + 1 < anchors.length ? anchors[i + 1].index : text.length;
    // Ambil separuh jarak mundur dari anchor sebelumnya & maju ke anchor berikutnya (atau batas newline terdekat)
    const start = i === 0 ? 0 : Math.floor((prevPos + curPos) / 2);
    const end = i + 1 === anchors.length ? text.length : Math.floor((curPos + nextPos) / 2);
    blocks.push(text.slice(start, end));
  }
  return blocks;
}

function extractTikTokItemsFromBlock(flat: string, qtyTotal: number) {
  const prodIdx = flat.search(/Product\s*Name/i);
  const totalIdx = flat.search(/Qty\s*Total/i);
  let productBlock = '';
  if (prodIdx >= 0 && totalIdx > prodIdx) {
    productBlock = flat
      .slice(prodIdx, totalIdx)
      .replace(/Product\s*Name\s*SKU\s*Seller\s*SKU\s*Qty/i, '')
      .trim();
  } else if (prodIdx >= 0) {
    productBlock = flat
      .slice(prodIdx)
      .replace(/Product\s*Name\s*SKU\s*Seller\s*SKU\s*Qty/i, '')
      .trim();
  }

  const jumlahMatch = flat.match(/Jumlah\s*[:：]\s*(\d+)\s*pcs\s*,\s*Barang\s*[:：]\s*([^\n]+)/i);
  const fallbackVar = jumlahMatch ? jumlahMatch[2].replace(/\bCOD\b/gi, '').trim() : '';

  const items: Array<{
    product_name: string;
    variation: string;
    color: string;
    size: string;
    seller_sku: string;
    qty: number;
  }> = [];

  if (productBlock) {
    // Pola utama TikTok: "<judul/warna>, <SIZE>" + Seller SKU + Qty
    const itemRegex =
      /([^\n,]+,\s*(?:S\/M|L\/XL|M\/L|XL\/XXL|XXXL|XXL|XL|L|M|S|Allsize|All\s*Size|Free\s*Size|M\s*\([^)]+\)))\s+([A-Za-z0-9][A-Za-z0-9 \-_\/]{0,40}?)\s+(\d{1,3})(?=[ \t]*(?:\n|$))/gi;
    let m: RegExpExecArray | null;
    while ((m = itemRegex.exec(productBlock)) !== null) {
      const rawVariation = m[1].replace(/\s+/g, ' ').trim();
      let sellerSku = m[2].replace(/\s+/g, ' ').trim();
      let qty = Math.max(1, Number(m[3] || 1));
      if (sellerSku.toLowerCase() === 'qty') continue;

      const commaIdx = rawVariation.lastIndexOf(',');
      const rawColorPart = commaIdx >= 0 ? rawVariation.slice(0, commaIdx) : rawVariation;
      const rawSizePart = commaIdx >= 0 ? rawVariation.slice(commaIdx + 1).trim() : '';
      const cleanColor = extractTrailingColor(rawColorPart);
      const cleanSize = normalizeSizeToken(rawSizePart).replace(/^ALLSIZE$/, 'All Size');
      const cleanVar = [cleanColor, cleanSize].filter(Boolean).join(', ');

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

    // Pola sekunder TikTok: baris SKU berformat "Model- Size -Color" + Qty tanpa koma variasi
    if (items.length === 0) {
      const skuLineRe =
        /([A-Za-z0-9][A-Za-z0-9\s]*-\s*(?:S\/M|L\/XL|M\/L|XL\/XXL|All\s*Size|Allsize|XXXL|XXL|XL|L|M|S)\s*-\s*[A-Za-z0-9\s]+?)\s+(\d{1,3})(?=[ \t]*(?:\n|$))/gi;
      while ((m = skuLineRe.exec(productBlock)) !== null) {
        const skuToken = m[1].replace(/\s+/g, ' ').trim();
        const qty = Math.max(1, Number(m[2] || 1));
        items.push({
          product_name: skuToken,
          variation: '',
          color: '',
          size: '',
          seller_sku: skuToken,
          qty,
        });
      }
    }
  }

  if (items.length === 1 && qtyTotal > 0 && items[0].qty > qtyTotal) {
    items[0].qty = qtyTotal;
  }

  return { items, productBlock, fallbackVar };
}

function parseSingleTikTokLabelBlock(
  blockText: string,
  preset?: { trackingNo?: string; orderNo?: string; storeName?: string; buyerName?: string; orderDate?: string }
): ParsedMarketplaceRow[] {
  const flat = normalizePdfText(blockText);
  const storeName = extractStoreName(flat, preset?.storeName || 'SAPAPA');
  const buyerName = extractBuyerName(flat, preset?.buyerName || 'Customer TikTok Shop');

  const trackings = extractAllTrackingsWithPos(flat);
  const orderIds = extractAllTikTokOrderIdsWithPos(flat);

  const trackingNo = preset?.trackingNo || trackings[0]?.value || '';
  const orderNo = preset?.orderNo || orderIds[0]?.value || '';
  if (!trackingNo && !orderNo) return [];

  const courier = trackingNo ? detectCourier(trackingNo) : 'Lainnya';
  const isCod = /\bCOD\b/i.test(flat) && !/\bNon[\s-]*COD\b/i.test(flat);
  const orderDate = preset?.orderDate || parseShipDate(flat);

  const qtyTotalMatch = flat.match(/Qty\s*Total\s*[:：]?\s*(\d+)/i);
  const qtyTotal = qtyTotalMatch ? Math.max(1, Number(qtyTotalMatch[1])) : 1;

  const { items, productBlock, fallbackVar } = extractTikTokItemsFromBlock(flat, qtyTotal);

  if (items.length === 0) {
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

function parseTikTokLabelPage(pageText: string): ParsedMarketplaceRow[] {
  const flat = normalizePdfText(pageText);
  const orderIds = extractAllTikTokOrderIdsWithPos(flat);
  const trackings = extractAllTrackingsWithPos(flat);

  // Dukungan A4 multi-label (2-up / 4-up per halaman PDF)
  const isMultiLabel =
    orderIds.length > 1 || (orderIds.length === 0 && trackings.length > 1);
  if (isMultiLabel) {
    // Jika format thermal (tracking di atas Order ID dan jumlahnya sama), potong di batas baris tiap tracking
    const useTrackingStarts =
      orderIds.length > 1 &&
      trackings.length === orderIds.length &&
      trackings[0].index < orderIds[0].index;

    let blocks: string[];
    if (useTrackingStarts) {
      blocks = trackings.map((t, idx) => {
        const lineStart = idx === 0 ? 0 : Math.max(0, flat.lastIndexOf('\n', t.index));
        const nextIdx = idx + 1 < trackings.length ? trackings[idx + 1].index : flat.length;
        const lineEnd =
          idx + 1 < trackings.length
            ? Math.max(lineStart, flat.lastIndexOf('\n', nextIdx))
            : flat.length;
        return flat.slice(lineStart, lineEnd);
      });
    } else {
      const anchors = orderIds.length >= trackings.length ? orderIds : trackings;
      blocks = sliceBlocksByAnchors(flat, anchors);
    }

    const out: ParsedMarketplaceRow[] = [];
    for (let i = 0; i < blocks.length; i++) {
      const subRows = parseSingleTikTokLabelBlock(blocks[i], {
        orderNo: orderIds[i]?.value,
        trackingNo: trackings[i]?.value,
      });
      out.push(...subRows);
    }
    if (out.length > 0) return out;
  }

  return parseSingleTikTokLabelBlock(flat);
}

function extractShopeeItemsFromBlock(blockText: string) {
  const results: Array<{ sku: string; varName: string; qty: number }> = [];

  // 1) Cari semua kode SKU/variasi valid (bukan tanggal DD-MM-YYYY)
  const codeMatches = Array.from(
    blockText.matchAll(/\b([A-Za-z0-9]+-[A-Za-z0-9\s]+-[A-Za-z0-9/]+)\b/g)
  ).filter((m) => {
    const c = m[1].trim();
    return (
      !/^\d{1,2}-\d{1,2}-\d{4}$/.test(c) &&
      !/^\d{4}-\d{1,2}-\d{1,2}$/.test(c) &&
      !/^\d+-\d+-\d+$/.test(c) &&
      /[A-Za-z]/.test(c)
    );
  });

  const varMatches = Array.from(
    blockText.matchAll(
      /\b([A-Za-z\s]{2,40},\s*(?:Allsize|All\s*Size|Free\s*Size|S\/M|L\/XL|M\/L|XL\/XXL|XXXL|XXL|XL|L|M|S))\b/gi
    )
  );

  const findQtyNear = (anchorIdx: number): number => {
    if (anchorIdx < 0) {
      const qm = blockText.match(/(?:Qty|Jumlah)\s*[:：]?\s*(\d{1,3})\b/i);
      return qm ? Math.max(1, Number(qm[1])) : 1;
    }
    const scope = blockText.slice(anchorIdx, anchorIdx + 160);
    const qm =
      scope.match(
        /(?:^|[\s,])(?:Allsize|All\s*Size|Free\s*Size|S\/M|L\/XL|M\/L|XL\/XXL|XXXL|XXL|XL|L|M|S)\s+(\d{1,2})(?!\s*[-/]\d)\b/i
      ) ||
      scope.match(/(?:Qty|Jumlah|x)\s*[:：]?\s*(\d{1,3})\b/i);
    return qm ? Math.max(1, Number(qm[1])) : 1;
  };

  if (codeMatches.length > 0) {
    for (let i = 0; i < codeMatches.length; i++) {
      const cm = codeMatches[i];
      const sku = cm[1].replace(/\uFFFD/g, '-').trim().toUpperCase();
      const nearestVar = varMatches[i]?.[1]?.trim() || '';
      results.push({
        sku,
        varName: nearestVar,
        qty: findQtyNear(cm.index ?? -1),
      });
    }
    return results;
  }

  if (varMatches.length > 0) {
    for (const vm of varMatches) {
      const varName = vm[1].replace(/\s+/g, ' ').trim();
      results.push({
        sku: varName.toUpperCase(),
        varName,
        qty: findQtyNear(vm.index ?? -1),
      });
    }
    return results;
  }

  const fallbackQty = findQtyNear(-1);
  return [{ sku: 'UNKNOWN', varName: '', qty: fallbackQty }];
}

function parseShopeePickingPage(pageText: string): ParsedMarketplaceRow[] {
  const flat = normalizePdfText(pageText);
  const storeName = extractStoreName(flat, 'By.Fanna');
  const buyerName = extractBuyerName(flat, 'Customer Shopee');
  const orderDate = parseShipDate(flat);
  const rows: ParsedMarketplaceRow[] = [];

  const trackings = extractAllTrackingsWithPos(flat);
  const orderMatches = extractAllShopeeOrderIdsWithPos(flat);

  if (orderMatches.length === 0 && trackings.length === 0) return [];

  const commentMatch = flat.match(/Komentar\s*Pembeli\s*[:：]\s*([^\n]+)/i);
  const buyerNote =
    commentMatch && !commentMatch[1].includes('No. Pesanan')
      ? commentMatch[1].trim()
      : '';
  const isCod = /\bCOD\b/i.test(flat) && !/\bNon[\s-]*COD\b/i.test(flat);

  // Kasus A: Multi-label Shopee pada 1 halaman (misal A4 2-up / 4-up) di mana resi berada SEBELUM No. Pesanan
  if (orderMatches.length > 1) {
    const thermalLayout =
      trackings.length > 0 &&
      trackings[0].index < orderMatches[0].index;

    for (let i = 0; i < orderMatches.length; i++) {
      const ord = orderMatches[i];
      let blockText: string;
      if (thermalLayout && trackings.length === orderMatches.length) {
        // Resi muncul di atas No. Pesanan & 1:1 dengan order -> potong tepat sebelum baris tiap resi
        const start =
          i === 0 ? 0 : Math.max(0, flat.lastIndexOf('\n', trackings[i].index));
        const end =
          i + 1 < trackings.length
            ? Math.max(start, flat.lastIndexOf('\n', trackings[i + 1].index))
            : flat.length;
        blockText = flat.slice(start, end);
      } else if (thermalLayout) {
        const start = i === 0 ? 0 : orderMatches[i - 1].index + orderMatches[i - 1].value.length;
        const end =
          i + 1 < orderMatches.length
            ? Math.min(
                trackings[i + 1]?.index ?? flat.length,
                orderMatches[i + 1].index
              )
            : flat.length;
        blockText = flat.slice(start, Math.max(start, end));
      } else {
        // Picking List: No. Pesanan muncul di awal blok
        const start = ord.index;
        const end = i + 1 < orderMatches.length ? orderMatches[i + 1].index : flat.length;
        blockText = flat.slice(start, end);
      }

      const bTrackings = extractAllTrackingsWithPos(blockText);
      const bTracking = bTrackings[0]?.value || trackings[i]?.value || '';
      const bCourier = bTracking ? detectCourier(bTracking) : undefined;
      const bStore = extractStoreName(blockText, storeName);
      const bBuyer = extractBuyerName(blockText, buyerName);
      const bIsCod = /\bCOD\b/i.test(blockText) && !/\bNon[\s-]*COD\b/i.test(blockText);
      const blockItems = extractShopeeItemsFromBlock(blockText);
      const defaultNote = bTracking
        ? `${bIsCod ? 'COD' : 'Non-COD'} (Label PDF Shopee)`
        : 'Daftar Pesanan PDF Shopee';

      for (const it of blockItems) {
        rows.push({
          order_no: ord.value,
          channel: 'shopee',
          order_date: orderDate,
          customer_name: bBuyer,
          status: 'completed',
          sku: it.sku,
          product_name: it.varName ? `${it.sku} (${it.varName})` : it.sku,
          qty: it.qty,
          gross_amount: 0,
          admin_fee: 0,
          net_amount: 0,
          tracking_no: bTracking || undefined,
          courier: bCourier,
          store_name: bStore,
          order_note: buyerNote ? `${buyerNote} | ${defaultNote}` : defaultNote,
        });
      }
    }
    return rows;
  }

  // Kasus B: 0 order ID tapi ada >= 1 tracking number (misal resi thermal yang order ID-nya terpotong/gambar)
  if (orderMatches.length === 0 && trackings.length > 0) {
    const blocks = sliceBlocksByAnchors(flat, trackings);
    for (let i = 0; i < trackings.length; i++) {
      const tr = trackings[i].value;
      const blockText = blocks[i] || flat;
      const blockItems = extractShopeeItemsFromBlock(blockText);
      const defaultNote = `${isCod ? 'COD' : 'Non-COD'} (Label PDF Shopee)`;
      for (const it of blockItems) {
        rows.push({
          order_no: `SHP-${tr}`,
          channel: 'shopee',
          order_date: orderDate,
          customer_name: buyerName,
          status: 'completed',
          sku: it.sku,
          product_name: it.varName ? `${it.sku} (${it.varName})` : it.sku,
          qty: it.qty,
          gross_amount: 0,
          admin_fee: 0,
          net_amount: 0,
          tracking_no: tr,
          courier: detectCourier(tr),
          store_name: storeName,
          order_note: buyerNote ? `${buyerNote} | ${defaultNote}` : defaultNote,
        });
      }
    }
    return rows;
  }

  // Kasus C: 1 order ID standar pada 1 halaman label Shopee
  const ordNo = orderMatches[0].value;
  const trackingNo = trackings[0]?.value || '';
  const courier = trackingNo ? detectCourier(trackingNo) : undefined;
  const blockItems = extractShopeeItemsFromBlock(flat);
  const defaultNote = trackingNo
    ? `${isCod ? 'COD' : 'Non-COD'} (Label PDF Shopee)`
    : 'Daftar Pesanan PDF Shopee';

  for (const it of blockItems) {
    rows.push({
      order_no: ordNo,
      channel: 'shopee',
      order_date: orderDate,
      customer_name: buyerName,
      status: 'completed',
      sku: it.sku,
      product_name: it.varName ? `${it.sku} (${it.varName})` : it.sku,
      qty: it.qty,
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

/**
 * Parser utama seluruh halaman PDF Label Resi (Shopee, TikTok Shop, Lazada, multi-label A4,
 * halaman sambungan/continuation, dan pelaporan halaman yang gagal dibaca).
 */
export function parsePdfLabelPages(
  pageList: string[],
  overrideChannel?: Channel
): PdfLabelParseOutput {
  const parsed: ParsedMarketplaceRow[] = [];
  const skippedPages: SkippedPdfPage[] = [];
  let detectedChannel: Channel | 'unknown' = overrideChannel ?? 'unknown';
  let parsedPages = 0;
  let lastValidRow: ParsedMarketplaceRow | null = null;

  // Deduplikasi per (order_no + tracking_no + sku + product_name) HANYA jika duplikat antar halaman identik
  // (bukan membuang item berbeda di order yang sama atau resi berbeda!)
  const seenExactRowKeys = new Set<string>();

  for (let pageIdx = 0; pageIdx < pageList.length; pageIdx++) {
    const rawPage = pageList[pageIdx] || '';
    const pageText = normalizePdfText(rawPage);
    const trimmed = pageText.trim();

    if (!trimmed) {
      skippedPages.push({
        page: pageIdx + 1,
        reason: 'Halaman kosong atau berupa gambar scan tanpa teks (tidak bisa dibaca tanpa OCR).',
        preview: '',
      });
      continue;
    }

    const shopeeOrders = extractAllShopeeOrderIdsWithPos(pageText);
    const tiktokOrders = extractAllTikTokOrderIdsWithPos(pageText);
    const allTrackings = extractAllTrackingsWithPos(pageText);

    const hasShopeeOrderNo = shopeeOrders.length > 0;
    const hasSpxOrShopeeTrack = allTrackings.some((t) =>
      /^(?:SPXID|SPX\d|ID2\d{10,}|SHPE)/.test(t.value)
    );
    const isShopee =
      /Daftar\s+Pesanan\s+Per\s+Produk/i.test(pageText) ||
      /DAFTAR\s+PRODUK/i.test(pageText) ||
      /\bShopee\b/i.test(pageText) ||
      /\bSPX\b/i.test(pageText) ||
      /No\.?\s*Pesanan\s*[:：]/i.test(pageText) ||
      /Batas\s*Kirim/i.test(pageText) ||
      /Komentar\s*Pembeli/i.test(pageText) ||
      /\bCashless\b/i.test(pageText) ||
      hasShopeeOrderNo ||
      hasSpxOrShopeeTrack;

    const hasTikTokOrderNo = tiktokOrders.length > 0;
    const hasGtlTrack = allTrackings.some((t) => /^(?:GTL|TG|TKP)\d/.test(t.value));
    const isTikTok =
      /tokopedia/i.test(pageText) ||
      /TikTok/i.test(pageText) ||
      /TT\s*Order\s*ID/i.test(pageText) ||
      /Qty\s*Total/i.test(pageText) ||
      hasGtlTrack ||
      hasTikTokOrderNo;

    // Cek apakah halaman sambungan (continuation) dari label sebelumnya yang item-nya meluber ke halaman berikutnya
    if (allTrackings.length === 0 && !hasShopeeOrderNo && !hasTikTokOrderNo) {
      if (lastValidRow && (/Qty\s*Total/i.test(pageText) || /Product\s*Name/i.test(pageText))) {
        const contItems = extractTikTokItemsFromBlock(pageText, 1).items;
        if (contItems.length > 0) {
          parsedPages += 1;
          for (const it of contItems) {
            const built = buildCatalogSku(it.seller_sku, it.variation);
            const contRow: ParsedMarketplaceRow = {
              ...lastValidRow,
              sku: built.sku.toUpperCase(),
              product_name: it.product_name,
              color: it.color || built.color || undefined,
              size: it.size || built.size || undefined,
              qty: it.qty,
            };
            const rowKey = `${contRow.order_no}|${contRow.tracking_no || ''}|${contRow.sku}|${contRow.product_name}`;
            if (!seenExactRowKeys.has(rowKey)) {
              seenExactRowKeys.add(rowKey);
              parsed.push(contRow);
            }
          }
          continue;
        }
      }

      skippedPages.push({
        page: pageIdx + 1,
        reason:
          trimmed.length < 25
            ? 'Teks terlalu sedikit (kemungkinan label berupa gambar scan/raster).'
            : 'Tidak ditemukan nomor resi maupun ID pesanan yang dikenali pada halaman ini.',
        preview: trimmed.replace(/\s+/g, ' ').slice(0, 140),
      });
      continue;
    }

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
    } else if (hasGtlTrack || hasTikTokOrderNo) {
      extracted = parseTikTokLabelPage(pageText);
    } else if (detectedChannel === 'shopee') {
      extracted = parseShopeePickingPage(pageText);
    } else {
      extracted = parseTikTokLabelPage(pageText);
    }

    // Fallback silang: jika parser pilihan mengembalikan 0 padahal resi/order ada, coba parser satunya!
    if (extracted.length === 0) {
      extracted =
        overrideChannel === 'shopee' || isShopee
          ? parseTikTokLabelPage(pageText)
          : parseShopeePickingPage(pageText);
    }

    // Fallback absolut: jika masih 0 namun nomor resi sudah terekstrak, JANGAN pernah hilangkan resinya!
    if (extracted.length === 0 && allTrackings.length > 0) {
      const fbChannel: Channel =
        overrideChannel ??
        (hasSpxOrShopeeTrack
          ? 'shopee'
          : hasGtlTrack
            ? 'tiktok'
            : detectedChannel !== 'unknown'
              ? detectedChannel
              : 'tiktok');
      extracted = allTrackings.map((t) => ({
        order_no: `${fbChannel === 'shopee' ? 'SHP' : 'TT'}-${t.value}`,
        channel: fbChannel,
        order_date: parseShipDate(pageText),
        customer_name: extractBuyerName(pageText, `Customer ${fbChannel.toUpperCase()}`),
        status: 'completed',
        sku: 'UNKNOWN',
        product_name: trimmed.replace(/\s+/g, ' ').slice(0, 80),
        qty: 1,
        gross_amount: 0,
        admin_fee: 0,
        net_amount: 0,
        tracking_no: t.value,
        courier: detectCourier(t.value),
        store_name: extractStoreName(pageText, 'SAPAPA'),
        order_note: `Label PDF ${fbChannel === 'shopee' ? 'Shopee' : 'TikTok Shop'} (Fallback)`,
      }));
    }

    if (extracted.length === 0) {
      skippedPages.push({
        page: pageIdx + 1,
        reason: 'Halaman tidak menghasilkan baris pesanan valid.',
        preview: trimmed.replace(/\s+/g, ' ').slice(0, 140),
      });
      continue;
    }

    parsedPages += 1;
    if (detectedChannel === 'unknown') {
      detectedChannel = extracted[0].channel;
    }

    for (const row of extracted) {
      const finalChannel = overrideChannel ?? row.channel;
      const canonicalTrack = row.tracking_no
        ? canonicalizeTrackingForCourier(row.tracking_no)
        : undefined;
      const normalizedRow: ParsedMarketplaceRow = {
        ...row,
        channel: finalChannel,
        tracking_no: canonicalTrack,
        courier: canonicalTrack ? detectCourier(canonicalTrack) : row.courier,
        order_note:
          overrideChannel === 'shopee' && row.order_note?.includes('TikTok Shop')
            ? row.order_note.replace(/TikTok Shop/g, 'Shopee')
            : overrideChannel === 'tiktok' && row.order_note?.includes('Shopee')
              ? row.order_note.replace(/Shopee/g, 'TikTok Shop')
              : row.order_note,
      };
      const rowKey = `${normalizedRow.order_no}|${normalizedRow.tracking_no || ''}|${normalizedRow.sku}|${normalizedRow.product_name}`;
      if (seenExactRowKeys.has(rowKey)) continue;
      seenExactRowKeys.add(rowKey);
      parsed.push(normalizedRow);
      lastValidRow = normalizedRow;
    }
  }

  const uniqueTrackings = new Set(parsed.map((r) => r.tracking_no).filter(Boolean));
  const uniqueOrders = new Set(parsed.map((r) => r.order_no).filter(Boolean));

  return {
    rows: parsed,
    detectedChannel: overrideChannel ?? detectedChannel,
    totalPages: pageList.length,
    parsedPages,
    skippedPages,
    uniqueTrackingCount: uniqueTrackings.size,
    uniqueOrderCount: uniqueOrders.size,
  };
}
