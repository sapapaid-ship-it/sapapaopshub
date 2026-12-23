import * as XLSX from 'xlsx';
import {
  detectCourier,
  mapCourierToTotalPaketBucket,
  TotalPaketCourierKey,
} from './courier-detector';
import { canonicalizeTrackingForCourier } from './tracking-utils';
import { Channel } from './types';

function cleanStr(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return '';
    return Number.isInteger(v) ? String(v) : String(v);
  }
  return String(v).replace(/^\uFEFF/, '').trim();
}

const ID_MONTHS: Record<string, number> = {
  januari: 1,
  jan: 1,
  februari: 2,
  feb: 2,
  maret: 3,
  mar: 3,
  april: 4,
  apr: 4,
  mei: 5,
  may: 5,
  juni: 6,
  jun: 6,
  juli: 7,
  jul: 7,
  agustus: 8,
  agu: 8,
  agt: 8,
  aug: 8,
  september: 9,
  sep: 9,
  sept: 9,
  oktober: 10,
  okt: 10,
  oct: 10,
  november: 11,
  nov: 11,
  desember: 12,
  des: 12,
  dec: 12,
};

export function parseIndonesianOrExcelDate(raw: unknown): string | null {
  if (raw === null || raw === undefined || raw === '') return null;
  if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
    const wib = new Date(raw.getTime() + 7 * 3600 * 1000);
    return wib.toISOString().slice(0, 10);
  }
  if (typeof raw === 'number' && raw > 35000 && raw < 65000) {
    // Integer part of Excel serial date represents local calendar day; floor avoids shifting afternoon times to next day!
    const daySerial = Math.floor(raw);
    const dt = new Date((daySerial - 25569) * 86400 * 1000);
    if (!Number.isNaN(dt.getTime())) return dt.toISOString().slice(0, 10);
  }
  const s = cleanStr(raw);
  if (!s) return null;

  // YYYY-MM-DD
  const iso = s.match(/^(\d{4})[-/](\d{1,2})[-/](\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }

  // DD/MM/YYYY atau D/M/YYYY
  const dmy = s.match(/^(\d{1,2})[-/](\d{1,2})[-/](\d{2,4})/);
  if (dmy) {
    const dd = dmy[1].padStart(2, '0');
    const mm = dmy[2].padStart(2, '0');
    const yy = dmy[3].length === 2 ? `20${dmy[3]}` : dmy[3];
    if (Number(mm) >= 1 && Number(mm) <= 12 && Number(dd) >= 1 && Number(dd) <= 31) {
      return `${yy}-${mm}-${dd}`;
    }
  }

  // "02 Januari 2026", "14 Desember 2026"
  const idMatch = s.toLowerCase().match(/^(\d{1,2})\s+([a-z]+)\s+(\d{4})/);
  if (idMatch) {
    const mm = ID_MONTHS[idMatch[2]];
    if (mm) {
      return `${idMatch[3]}-${String(mm).padStart(2, '0')}-${idMatch[1].padStart(2, '0')}`;
    }
  }

  return null;
}

function guessChannelFromCourierOrTracking(courier: string, trackingNo: string): Channel {
  const tn = trackingNo.toUpperCase();
  const c = courier.toLowerCase();
  if (tn.startsWith('SPX') || tn.startsWith('SHPE') || c.includes('shopee')) return 'shopee';
  if (tn.startsWith('LXAD') || tn.startsWith('LZD') || c.includes('lazada')) return 'lazada';
  if (tn.startsWith('GTL') || tn.startsWith('TG') || tn.startsWith('NJVTT') || c.includes('gtl')) {
    return 'tiktok';
  }
  return 'tiktok';
}

// ============================================================================
// 1. PARSER SHEET SCAN RESI MINGGUAN HORIZONTAL
//    Format nyata SAPAPA: `Tanggal | JNT | Shopee Express | JNE/Pos Aja | Sicepat | Lazada | GTL`
//    yang berulang ke kanan untuk Senin s/d Sabtu dalam 1 sheet.
// ============================================================================

export interface ParsedWeeklyResiRow {
  shipped_date: string;
  tracking_no: string;
  courier: string;
  channel: Channel;
  source_column: string;
}

export interface ParseWeeklyResiSheetResult {
  sheetName: string;
  datesDetected: string[];
  totalRows: number;
  byCourier: Record<string, number>;
  rows: ParsedWeeklyResiRow[];
}

export function parseHorizontalWeeklyResiSheet(
  buffer: ArrayBuffer
): ParseWeeklyResiSheetResult {
  const wb = XLSX.read(buffer, { type: 'array', raw: true });
  const sheetName = wb.SheetNames[0] || 'Sheet1';
  const ws = wb.Sheets[sheetName];
  if (!ws) {
    return { sheetName, datesDetected: [], totalRows: 0, byCourier: {}, rows: [] };
  }
  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
  if (grid.length < 2) {
    return { sheetName, datesDetected: [], totalRows: 0, byCourier: {}, rows: [] };
  }

  // Cari baris header yang punya kolom "Tanggal" (minimal 1x) + kolom ekspedisi
  let headerIdx = 0;
  for (let i = 0; i < Math.min(6, grid.length); i++) {
    const rowLower = (grid[i] || []).map((c) => cleanStr(c).toLowerCase());
    if (
      rowLower.some((c) => c === 'tanggal' || c.startsWith('tgl')) &&
      rowLower.some((c) => /jnt|shopee|jne|sicepat|lazada|gtl|ninja/.test(c))
    ) {
      headerIdx = i;
      break;
    }
  }

  const headerRow = (grid[headerIdx] || []).map((c) => cleanStr(c));
  // Identifikasi blok-blok tanggal horizontal (setiap kolom "Tanggal" memulai blok baru)
  interface DayBlock {
    dateCol: number;
    courierCols: Array<{ colIdx: number; label: string }>;
  }
  const blocks: DayBlock[] = [];
  let activeBlock: DayBlock | null = null;

  for (let col = 0; col < headerRow.length; col++) {
    const h = headerRow[col];
    const hl = h.toLowerCase();
    if (hl === 'tanggal' || hl === 'tgl' || hl === 'date') {
      activeBlock = { dateCol: col, courierCols: [] };
      blocks.push(activeBlock);
    } else if (activeBlock && h) {
      activeBlock.courierCols.push({ colIdx: col, label: h });
    }
  }

  // Fallback jika file cuma 1 blok tanpa label "Tanggal"
  if (blocks.length === 0) {
    return { sheetName, datesDetected: [], totalRows: 0, byCourier: {}, rows: [] };
  }

  const seen = new Set<string>();
  const rows: ParsedWeeklyResiRow[] = [];
  const datesSet = new Set<string>();
  const byCourier: Record<string, number> = {};

  for (const blk of blocks) {
    let currentDate: string | null = null;
    for (let r = headerIdx + 1; r < grid.length; r++) {
      const row = grid[r] || [];
      const maybeDate = parseIndonesianOrExcelDate(row[blk.dateCol]);
      if (maybeDate) {
        currentDate = maybeDate;
      }
      if (!currentDate) continue;

      for (const cc of blk.courierCols) {
        const rawCode = cleanStr(row[cc.colIdx]).toUpperCase().replace(/\s+/g, '');
        if (!rawCode || rawCode.length < 6 || !/\d/.test(rawCode)) continue;
        // Abaikan label total / header ulangan
        if (/^(TOTAL|JUMLAH|SUBTOTAL|TANGGAL|RESI)/i.test(rawCode)) continue;

        const canonical = canonicalizeTrackingForCourier(rawCode);
        if (seen.has(canonical)) continue;
        seen.add(canonical);

        const detected = detectCourier(canonical);
        let courier = detected;
        if (courier === 'Lainnya') {
          const cl = cc.label.toLowerCase();
          if (cl.includes('jnt')) courier = 'J&T Express';
          else if (cl.includes('shopee')) courier = 'SPX Express';
          else if (cl.includes('sicepat')) courier = 'SiCepat';
          else if (cl.includes('lazada')) courier = 'Lazada Logistics (LEX)';
          else if (cl.includes('gtl')) courier = 'GTL (GoTo Logistics)';
          else if (cl.includes('jne')) courier = 'JNE';
          else if (cl.includes('pos')) courier = 'Pos Indonesia';
          else if (cl.includes('ninja')) courier = 'Ninja Xpress';
        }

        datesSet.add(currentDate);
        byCourier[courier] = (byCourier[courier] || 0) + 1;
        rows.push({
          shipped_date: currentDate,
          tracking_no: canonical,
          courier,
          channel: guessChannelFromCourierOrTracking(courier, canonical),
          source_column: cc.label,
        });
      }
    }
  }

  return {
    sheetName,
    datesDetected: Array.from(datesSet).sort(),
    totalRows: rows.length,
    byCourier,
    rows,
  };
}

// ============================================================================
// 2. PARSER SHEET "DATA TOTAL PAKET" / "PAKET HARIAN"
//    Mendukung layout grid 2-kolom bulan bersebelahan (Jan | Feb, Mar | Apr, ..., Nov | Des)
//    maupun tabel vertikal tunggal (`Tanggal | SPX | JNT | ... | Total`).
// ============================================================================

export interface ParsedDailyPaketRow {
  recap_date: string;
  counts: Record<TotalPaketCourierKey, number>;
  total_paket: number;
}

export function parseDataTotalPaketSheet(buffer: ArrayBuffer): {
  sheetName: string;
  rows: ParsedDailyPaketRow[];
} {
  const wb = XLSX.read(buffer, { type: 'array', raw: true });
  const sheetName =
    wb.SheetNames.find((n) => /paket|sheet1/i.test(n)) || wb.SheetNames[0] || 'Sheet1';
  const ws = wb.Sheets[sheetName];
  if (!ws) return { sheetName, rows: [] };

  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
  const byDate = new Map<string, ParsedDailyPaketRow>();

  // Scan setiap baris mencari sub-header ekspedisi (karena 1 sheet punya 6 blok vertikal × 2 blok horizontal!)
  interface ActiveCourierHeader {
    dateCol: number;
    cols: Array<{ colIdx: number; bucket: TotalPaketCourierKey }>;
  }
  let activeHeaders: ActiveCourierHeader[] = [];

  for (let r = 0; r < grid.length; r++) {
    const row = grid[r] || [];
    const strs = row.map((c) => cleanStr(c));
    const lower = strs.map((s) => s.toLowerCase());

    // Deteksi baris header ekspedisi (mengandung Shopee Express & JNT)
    const spxCols: number[] = [];
    lower.forEach((cell, idx) => {
      if (cell.includes('shopee express') || cell === 'spx') spxCols.push(idx);
    });

    if (spxCols.length > 0 && lower.some((c) => c === 'jnt' || c.includes('j&t'))) {
      activeHeaders = spxCols.map((spxIdx, bIdx) => {
        const nextLimit = bIdx + 1 < spxCols.length ? spxCols[bIdx + 1] - 1 : strs.length;
        const dateCol = Math.max(0, spxIdx - 1);
        const cols: Array<{ colIdx: number; bucket: TotalPaketCourierKey }> = [];
        for (let c = spxIdx; c < nextLimit; c++) {
          const lbl = lower[c];
          if (!lbl || lbl === 'total' || lbl === 'total paket' || lbl === 'tanggal' || lbl === 'keterangan') {
            break;
          }
          cols.push({ colIdx: c, bucket: mapCourierToTotalPaketBucket(lbl) });
        }
        return { dateCol, cols };
      });
      continue;
    }

    if (activeHeaders.length === 0) continue;

    for (const hdr of activeHeaders) {
      const dt = parseIndonesianOrExcelDate(row[hdr.dateCol]);
      if (!dt) continue;

      const counts: Record<TotalPaketCourierKey, number> = {
        spx: 0,
        jnt: 0,
        ninja: 0,
        jne: 0,
        pos: 0,
        lazada: 0,
        cargo: 0,
        wahana: 0,
        gtl: 0,
        sicepat_anteraja: 0,
        instant: 0,
        lainnya: 0,
      };
      let total = 0;
      for (const col of hdr.cols) {
        const val = Math.max(0, Math.round(Number(row[col.colIdx]) || 0));
        counts[col.bucket] += val;
        total += val;
      }
      if (total > 0) {
        byDate.set(dt, { recap_date: dt, counts, total_paket: total });
      }
    }
  }

  return {
    sheetName,
    rows: Array.from(byDate.values()).sort((a, b) => a.recap_date.localeCompare(b.recap_date)),
  };
}

// ============================================================================
// 3. PARSER SHEET "RETURAN VALID" (Cross-Match 3 Zona per Ekspedisi)
// ============================================================================

export interface ParsedReturanValidEntry {
  tracking_no: string;
  courier: string;
  channel: Channel;
  section: 'pengajuan_gagal' | 'scan_gudang' | 'pengembalian_pembeli';
  arrived_date?: string | null;
}

export function parseReturanValidSheet(
  buffer: ArrayBuffer,
  targetSheetName?: string
): {
  sheetNames: string[];
  sheetName: string;
  pengajuan: ParsedReturanValidEntry[];
  scanned: ParsedReturanValidEntry[];
  pengembalian: ParsedReturanValidEntry[];
} {
  const wb = XLSX.read(buffer, { type: 'array', raw: true });
  const sheetNames = wb.SheetNames;
  const sheetName =
    (targetSheetName && wb.Sheets[targetSheetName] ? targetSheetName : null) ||
    sheetNames.find((n) => /desember|november|oktober|202\d/i.test(n)) ||
    sheetNames[0] ||
    'Sheet1';
  const ws = wb.Sheets[sheetName];
  if (!ws) {
    return { sheetNames, sheetName, pengajuan: [], scanned: [], pengembalian: [] };
  }

  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
  // Cari baris header kolom: Shopee | Status | JNT | Status | ... | Shopee (Scan) | Waktu Kedatangan ...
  let hdrRowIdx = 1;
  for (let i = 0; i < Math.min(5, grid.length); i++) {
    const joined = (grid[i] || []).map((c) => cleanStr(c).toLowerCase()).join('|');
    if (joined.includes('shopee (scan)') || (joined.includes('shopee') && joined.includes('jnt'))) {
      hdrRowIdx = i;
      break;
    }
  }

  const topRow = (grid[Math.max(0, hdrRowIdx - 1)] || []).map((c) => cleanStr(c).toLowerCase());
  const hdrRow = (grid[hdrRowIdx] || []).map((c) => cleanStr(c).toLowerCase());

  const pengajuanCols: Array<{ col: number; label: string }> = [];
  const scanCols: Array<{ col: number; dateCol: number; label: string }> = [];
  const pengembalianCols: Array<{ col: number; label: string }> = [];

  for (let c = 0; c < hdrRow.length; c++) {
    const h = hdrRow[c];
    const t = topRow[c] || '';
    if (!h || h === 'status' || h.includes('waktu')) continue;
    if (h.includes('(scan)')) {
      scanCols.push({ col: c, dateCol: c + 1, label: h });
    } else if (t.includes('pengembalian') || c >= 16) {
      pengembalianCols.push({ col: c, label: h });
    } else {
      pengajuanCols.push({ col: c, label: h });
    }
  }

  const toEntry = (
    rawCode: unknown,
    label: string,
    section: ParsedReturanValidEntry['section'],
    arrivedRaw?: unknown
  ): ParsedReturanValidEntry | null => {
    const code = cleanStr(rawCode).toUpperCase().replace(/\s+/g, '');
    if (!code || code.length < 6 || !/\d/.test(code) || /^(TRUE|FALSE)$/i.test(code)) return null;
    const canonical = canonicalizeTrackingForCourier(code);
    let courier = detectCourier(canonical);
    if (courier === 'Lainnya') {
      if (label.includes('shopee')) courier = 'SPX Express';
      else if (label.includes('jnt')) courier = 'J&T Express';
      else if (label.includes('ninja')) courier = 'Ninja Xpress';
    }
    const channel: Channel =
      label.includes('shopee') || canonical.startsWith('SPX') || canonical.startsWith('SHPE')
        ? 'shopee'
        : 'tiktok';
    return {
      tracking_no: canonical,
      courier,
      channel,
      section,
      arrived_date: arrivedRaw !== undefined ? parseIndonesianOrExcelDate(arrivedRaw) : null,
    };
  };

  const pengajuan: ParsedReturanValidEntry[] = [];
  const scanned: ParsedReturanValidEntry[] = [];
  const pengembalian: ParsedReturanValidEntry[] = [];

  for (let r = hdrRowIdx + 1; r < grid.length; r++) {
    const row = grid[r] || [];
    for (const pc of pengajuanCols) {
      const e = toEntry(row[pc.col], pc.label, 'pengajuan_gagal');
      if (e) pengajuan.push(e);
    }
    for (const sc of scanCols) {
      const e = toEntry(row[sc.col], sc.label, 'scan_gudang', row[sc.dateCol]);
      if (e) scanned.push(e);
    }
    for (const rc of pengembalianCols) {
      const e = toEntry(row[rc.col], rc.label, 'pengembalian_pembeli');
      if (e) pengembalian.push(e);
    }
  }

  return { sheetNames, sheetName, pengajuan, scanned, pengembalian };
}

// ============================================================================
// 4. PARSER SHEET "BARANG MASUK" (Multi-Kloter Stor 1-4 per Tanggal) &
//    SHEET "BARANG KELUAR" MINGGUAN (SKU × Tanggal Senin-Sabtu)
// ============================================================================

export interface ParsedMultiStorStockInRow {
  entry_date: string;
  sku: string;
  stor_1: number;
  stor_2: number;
  stor_3: number;
  stor_4: number;
  total_qty: number;
}

export function parseBarangMasukMultiStorSheet(buffer: ArrayBuffer): {
  sheetName: string;
  dates: string[];
  rows: ParsedMultiStorStockInRow[];
} {
  const wb = XLSX.read(buffer, { type: 'array', raw: true });
  const sheetName =
    wb.SheetNames.find((n) => /minggu/i.test(n)) || wb.SheetNames[0] || 'Sheet1';
  const ws = wb.Sheets[sheetName];
  if (!ws) return { sheetName, dates: [], rows: [] };

  const grid = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
  // Cari baris tanggal (baris yang memuat kolom "SKU" + beberapa tanggal YYYY-MM-DD / serial Excel)
  let dateRowIdx = -1;
  let skuCol = 1;
  const dateBlocks: Array<{ date: string; startCol: number; isMultiStor: boolean }> = [];

  for (let r = 0; r < Math.min(6, grid.length); r++) {
    const row = grid[r] || [];
    const foundSku = row.findIndex((c) => /^sku$/i.test(cleanStr(c)));
    if (foundSku >= 0) {
      skuCol = foundSku;
      for (let c = foundSku + 1; c < row.length; c++) {
        const dt = parseIndonesianOrExcelDate(row[c]);
        if (dt) {
          const nextRowCell = cleanStr((grid[r + 1] || [])[c]).toLowerCase();
          dateBlocks.push({
            date: dt,
            startCol: c,
            isMultiStor: nextRowCell.includes('stor'),
          });
        }
      }
      if (dateBlocks.length > 0) {
        dateRowIdx = r;
        break;
      }
    }
  }

  if (dateRowIdx < 0 || dateBlocks.length === 0) {
    return { sheetName, dates: [], rows: [] };
  }

  const dataStart = dateBlocks[0].isMultiStor ? dateRowIdx + 3 : dateRowIdx + 2;
  const rows: ParsedMultiStorStockInRow[] = [];

  for (let r = dataStart; r < grid.length; r++) {
    const row = grid[r] || [];
    const sku = cleanStr(row[skuCol]);
    if (!sku || /^(total|jumlah)/i.test(sku)) continue;

    for (const blk of dateBlocks) {
      if (blk.isMultiStor) {
        const s1 = Math.max(0, Math.round(Number(row[blk.startCol]) || 0));
        const s2 = Math.max(0, Math.round(Number(row[blk.startCol + 1]) || 0));
        const s3 = Math.max(0, Math.round(Number(row[blk.startCol + 2]) || 0));
        const s4 = Math.max(0, Math.round(Number(row[blk.startCol + 3]) || 0));
        const total = s1 + s2 + s3 + s4;
        if (total > 0) {
          rows.push({
            entry_date: blk.date,
            sku,
            stor_1: s1,
            stor_2: s2,
            stor_3: s3,
            stor_4: s4,
            total_qty: total,
          });
        }
      } else {
        const qty = Math.max(0, Math.round(Number(row[blk.startCol]) || 0));
        if (qty > 0) {
          rows.push({
            entry_date: blk.date,
            sku,
            stor_1: qty,
            stor_2: 0,
            stor_3: 0,
            stor_4: 0,
            total_qty: qty,
          });
        }
      }
    }
  }

  return {
    sheetName,
    dates: dateBlocks.map((b) => b.date),
    rows,
  };
}
