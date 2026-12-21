export type OfflineSaleMode = 'offline' | 'reseller';
export type OfflinePaymentStatus = 'lunas' | 'dp' | 'tempo';

export interface OfflineOrderMeta {
  v: 1;
  mode: OfflineSaleMode;
  sub: number; // subtotal barang sebelum diskon & ongkir
  disc: number; // diskon (Rp)
  ship: number; // ongkir / cargo (Rp)
  pm: string; // metode bayar: Tunai | Transfer Bank | QRIS | Tempo
}

export interface OfflineOrderItem {
  variant_id?: string;
  sku: string;
  product_name: string;
  color: string;
  size: string;
  qty: number;
  unit_price: number;
  unit_hpp?: number;
  subtotal: number;
}

export interface OfflineOrderRecord {
  id?: string;
  order_no: string;
  order_date: string; // YYYY-MM-DD
  sale_mode: OfflineSaleMode;
  customer_name: string;
  customer_phone: string;
  subtotal_items: number;
  discount_amount: number;
  shipping_fee: number;
  total_amount: number;
  total_hpp: number;
  est_profit: number;
  paid_amount: number;
  remaining_amount: number;
  payment_status: OfflinePaymentStatus;
  payment_method: string;
  notes: string;
  items: OfflineOrderItem[];
}

export interface OfflineRecapTotals {
  order_count: number;
  offline_count: number;
  reseller_count: number;
  total_pcs: number;
  subtotal_items: number;
  total_discount: number;
  total_shipping: number;
  total_omzet: number;
  total_hpp: number;
  total_profit: number;
  total_paid: number;
  total_remaining: number;
}

export interface OfflineRecapBucket extends OfflineRecapTotals {
  key: string;
  month: string; // YYYY-MM
  week?: 1 | 2 | 3 | 4;
  label: string;
}

const OFF_MARKER = '||OFF:';

const MONTH_NAMES_ID = [
  'Januari',
  'Februari',
  'Maret',
  'April',
  'Mei',
  'Juni',
  'Juli',
  'Agustus',
  'September',
  'Oktober',
  'November',
  'Desember',
];

/**
 * Harga dasar pembelian offline & reseller:
 * Prioritaskan Master `harga_reseller`, fallback ke `harga_fix` bila harga_reseller = 0.
 */
export function resolveResellerUnitPrice(
  hargaReseller: number | null | undefined,
  hargaFix: number | null | undefined
): number {
  const hr = Number(hargaReseller || 0);
  if (Number.isFinite(hr) && hr > 0) return Math.round(hr);
  const hf = Number(hargaFix || 0);
  if (Number.isFinite(hf) && hf > 0) return Math.round(hf);
  return 0;
}

/**
 * Auto-generate nomor invoice berurutan per hari:
 * - Pembelian Offline  : INV-OFF-YYYYMMDD-001
 * - Order Reseller     : INV-RSL-YYYYMMDD-001
 */
export function formatSequentialInvoiceNo(
  mode: OfflineSaleMode,
  dateStr: string,
  existingOrderNos: string[] = []
): string {
  const compactDate = String(dateStr || '')
    .replace(/[^0-9]/g, '')
    .slice(0, 8);
  const safeDate = compactDate.length === 8 ? compactDate : '20260101';
  const prefix = mode === 'offline' ? `INV-OFF-${safeDate}-` : `INV-RSL-${safeDate}-`;

  let maxSeq = 0;
  for (const no of existingOrderNos) {
    if (!no || !no.startsWith(prefix)) continue;
    const suffix = no.slice(prefix.length);
    const parsed = parseInt(suffix, 10);
    if (Number.isFinite(parsed) && parsed > maxSeq) {
      maxSeq = parsed;
    }
  }
  const nextSeq = String(maxSeq + 1).padStart(3, '0');
  return `${prefix}${nextSeq}`;
}

export function stripOfflineOrderMeta(notes: string | null | undefined): string {
  const raw = String(notes || '');
  const idx = raw.indexOf(OFF_MARKER);
  const cleaned = idx >= 0 ? raw.slice(0, idx) : raw;
  return cleaned
    .replace(/\|\s*Pembayaran:.*$/i, '')
    .replace(/^Pembayaran:.*$/i, '')
    .trim();
}

export function encodeOfflineOrderNotes(
  userNotes: string,
  payLabel: string,
  meta: OfflineOrderMeta
): string {
  const cleanUser = stripOfflineOrderMeta(userNotes);
  const head = [cleanUser, `Pembayaran: ${payLabel}`].filter(Boolean).join(' | ');
  return `${head} ${OFF_MARKER}${JSON.stringify(meta)}`;
}

export function decodeOfflineOrderMeta(
  notes: string | null | undefined,
  storeName: string | null | undefined,
  orderNo: string | null | undefined,
  fallbackSubtotal = 0
): OfflineOrderMeta {
  const raw = String(notes || '');
  const idx = raw.indexOf(OFF_MARKER);
  if (idx >= 0) {
    try {
      const parsed = JSON.parse(raw.slice(idx + OFF_MARKER.length).trim()) as Partial<OfflineOrderMeta>;
      if (parsed && (parsed.mode === 'offline' || parsed.mode === 'reseller')) {
        return {
          v: 1,
          mode: parsed.mode,
          sub: Math.max(0, Math.round(Number(parsed.sub ?? fallbackSubtotal))),
          disc: Math.max(0, Math.round(Number(parsed.disc ?? 0))),
          ship: Math.max(0, Math.round(Number(parsed.ship ?? 0))),
          pm: String(parsed.pm || 'Tunai'),
        };
      }
    } catch {
      // Fallback ke inferensi di bawah
    }
  }

  const noUpper = String(orderNo || '').toUpperCase();
  const storeLower = String(storeName || '').toLowerCase();
  const inferredMode: OfflineSaleMode =
    noUpper.startsWith('INV-OFF-') || storeLower.includes('offline')
      ? 'offline'
      : 'reseller';

  return {
    v: 1,
    mode: inferredMode,
    sub: Math.max(0, Math.round(fallbackSubtotal)),
    disc: 0,
    ship: 0,
    pm: raw.includes('TEMPO') ? 'Tempo' : 'Transfer / Tunai',
  };
}

/**
 * Mengelompokkan tanggal `YYYY-MM-DD` ke Minggu ke-1..4 dalam bulan tersebut:
 * - M1: tanggal 1–7
 * - M2: tanggal 8–14
 * - M3: tanggal 15–21
 * - M4: tanggal 22–31
 */
export function getWeekOfMonthBucket(dateStr: string): 1 | 2 | 3 | 4 {
  const parts = String(dateStr || '').split('-');
  const day = Number(parts[2] || 1);
  if (!Number.isFinite(day) || day <= 7) return 1;
  if (day <= 14) return 2;
  if (day <= 21) return 3;
  return 4;
}

export function getWeekBucketLabel(week: 1 | 2 | 3 | 4): string {
  switch (week) {
    case 1:
      return 'Minggu 1 (Tgl 1–7)';
    case 2:
      return 'Minggu 2 (Tgl 8–14)';
    case 3:
      return 'Minggu 3 (Tgl 15–21)';
    default:
      return 'Minggu 4 (Tgl 22–31)';
  }
}

export function formatMonthLabelID(yyyyMm: string): string {
  const [y, m] = String(yyyyMm || '').split('-');
  const mIdx = Number(m) - 1;
  if (!y || !Number.isFinite(mIdx) || mIdx < 0 || mIdx > 11) return yyyyMm || '-';
  return `${MONTH_NAMES_ID[mIdx]} ${y}`;
}

function createEmptyTotals(): OfflineRecapTotals {
  return {
    order_count: 0,
    offline_count: 0,
    reseller_count: 0,
    total_pcs: 0,
    subtotal_items: 0,
    total_discount: 0,
    total_shipping: 0,
    total_omzet: 0,
    total_hpp: 0,
    total_profit: 0,
    total_paid: 0,
    total_remaining: 0,
  };
}

function accumulateTotals(target: OfflineRecapTotals, ord: OfflineOrderRecord): void {
  const pcs = ord.items.reduce((s, it) => s + Number(it.qty || 0), 0);
  target.order_count += 1;
  if (ord.sale_mode === 'offline') target.offline_count += 1;
  else target.reseller_count += 1;
  target.total_pcs += pcs;
  target.subtotal_items += Number(ord.subtotal_items || 0);
  target.total_discount += Number(ord.discount_amount || 0);
  target.total_shipping += Number(ord.shipping_fee || 0);
  target.total_omzet += Number(ord.total_amount || 0);
  target.total_hpp += Number(ord.total_hpp || 0);
  target.total_profit += Number(ord.est_profit || 0);
  target.total_paid += Number(ord.paid_amount || 0);
  target.total_remaining += Number(ord.remaining_amount || 0);
}

/**
 * Hitung rekap penjualan offline & reseller:
 * - Total keseluruhan
 * - Per Minggu (YYYY-MM + M1..M4)
 * - Per Bulan (YYYY-MM)
 */
export function computeOfflineRecap(orders: OfflineOrderRecord[]): {
  totals: OfflineRecapTotals;
  by_week: OfflineRecapBucket[];
  by_month: OfflineRecapBucket[];
} {
  const totals = createEmptyTotals();
  const weekMap = new Map<string, OfflineRecapBucket>();
  const monthMap = new Map<string, OfflineRecapBucket>();

  for (const ord of orders) {
    accumulateTotals(totals, ord);

    const month = String(ord.order_date || '').slice(0, 7) || 'unknown';
    const week = getWeekOfMonthBucket(ord.order_date);
    const weekKey = `${month}-W${week}`;

    let wBucket = weekMap.get(weekKey);
    if (!wBucket) {
      wBucket = {
        ...createEmptyTotals(),
        key: weekKey,
        month,
        week,
        label: `${formatMonthLabelID(month)} — ${getWeekBucketLabel(week)}`,
      };
      weekMap.set(weekKey, wBucket);
    }
    accumulateTotals(wBucket, ord);

    let mBucket = monthMap.get(month);
    if (!mBucket) {
      mBucket = {
        ...createEmptyTotals(),
        key: month,
        month,
        label: formatMonthLabelID(month),
      };
      monthMap.set(month, mBucket);
    }
    accumulateTotals(mBucket, ord);
  }

  const by_week = Array.from(weekMap.values()).sort((a, b) =>
    b.key.localeCompare(a.key)
  );
  const by_month = Array.from(monthMap.values()).sort((a, b) =>
    b.month.localeCompare(a.month)
  );

  return { totals, by_week, by_month };
}
