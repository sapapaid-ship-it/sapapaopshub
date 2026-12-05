/**
 * Parser angka universal yang aman untuk format Indonesia ("Rp. 1.500.000,50", "50.000", "1.200")
 * maupun format internasional ("1,500,000.50", "150,000", "-12500").
 */
export function parseIdNumber(val: unknown): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? val : 0;
  }
  if (val === null || val === undefined) return 0;

  let s = String(val)
    .replace(/\uFEFF/g, '')
    .trim();
  if (!s || s === '-' || s === 'N/A') return 0;

  // Deteksi tanda negatif baik "-" maupun format akuntansi "(50.000)"
  let isNeg = false;
  if (/^\(.*\)$/.test(s)) {
    isNeg = true;
    s = s.slice(1, -1).trim();
  }

  // Hapus prefix mata uang termasuk titik setelah "Rp." ("Rp. 50.000" -> "50.000")
  s = s.replace(/\b(?:Rp|IDR)\.?\s*/gi, '').trim();
  if (s.startsWith('-')) {
    isNeg = true;
    s = s.slice(1).trim();
  } else if (s.startsWith('+')) {
    s = s.slice(1).trim();
  }

  // Ambil token angka pertama yang valid (mencegah "10 pcs (2 lusin)" menjadi "102")
  const match = s.match(/^\d[\d.,\s]*/);
  if (!match) {
    const anyMatch = s.match(/\d[\d.,]*/);
    if (!anyMatch) return 0;
    s = anyMatch[0];
  } else {
    s = match[0];
  }

  s = s.replace(/\s+/g, '');
  // Hapus pemisah di ujung jika ada (mis. "50.000.")
  s = s.replace(/[.,]+$/, '');
  if (!s) return 0;

  const hasDot = s.includes('.');
  const hasComma = s.includes(',');

  let normalized = s;
  if (hasDot && hasComma) {
    // Pemisah terakhir adalah desimal, sisanya pemisah ribuan
    const lastDot = s.lastIndexOf('.');
    const lastComma = s.lastIndexOf(',');
    if (lastComma > lastDot) {
      // Format ID: "1.250.000,50"
      normalized = s.replace(/\./g, '').replace(',', '.');
    } else {
      // Format EN: "1,250,000.50"
      normalized = s.replace(/,/g, '');
    }
  } else if (hasDot) {
    const parts = s.split('.');
    if (parts.length > 2) {
      // Multiple dots: "1.250.000" -> semua pemisah ribuan
      normalized = parts.join('');
    } else if (
      parts[1].length === 3 &&
      parts[0].length >= 1 &&
      parts[0].length <= 3 &&
      parts[0] !== '0'
    ) {
      // Single dot ribuan format ID: "50.000", "1.200" (bukan "0.500" atau "50000.000")
      normalized = parts.join('');
    } else {
      // Desimal: "0.500", "50000.000", "12.5"
      normalized = s;
    }
  } else if (hasComma) {
    const parts = s.split(',');
    if (parts.length > 2) {
      // Multiple commas: "1,250,000" -> semua pemisah ribuan
      normalized = parts.join('');
    } else if (
      parts[1].length === 3 &&
      parts[0].length >= 1 &&
      parts[0].length <= 3 &&
      parts[0] !== '0'
    ) {
      // Single comma ribuan: "150,000", "1,200" (bukan "0,500")
      normalized = parts.join('');
    } else {
      // Desimal ID: "0,500", "12,5" atau "12,50"
      normalized = parts.join('.');
    }
  }

  const num = Number(normalized);
  if (!Number.isFinite(num)) return 0;
  return isNeg ? -Math.abs(num) : num;
}

/**
 * Nilai nominal uang non-negatif (harga, omzet, biaya admin, HPP).
 */
export function parseIdCurrency(val: unknown): number {
  return Math.abs(parseIdNumber(val));
}

/**
 * Nilai kuantitas bulat non-negatif (mendukung penjumlahan "1 + 1 + 8 + 34" dan ribuan "1.200").
 */
export function parseIdIntQty(val: unknown): number {
  if (typeof val === 'number') {
    return Number.isFinite(val) ? Math.max(0, Math.round(val)) : 0;
  }
  const s = String(val ?? '').trim();
  if (!s) return 0;
  const cleaned = s.replace(/\b(pcs|buah|potong|unit)\b/gi, '').trim();
  if (/^\d+(?:\s*\+\s*\d+)+$/.test(cleaned)) {
    return cleaned
      .split('+')
      .reduce((sum, p) => sum + Math.max(0, parseInt(p.trim(), 10) || 0), 0);
  }
  const num = parseIdNumber(cleaned);
  return Number.isFinite(num) ? Math.max(0, Math.round(num)) : 0;
}

/**
 * Escape karakter HTML untuk mencegah broken layout / DOM XSS di jendela cetak (print popup).
 */
export function escapeHtml(val: unknown): string {
  return String(val ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}
