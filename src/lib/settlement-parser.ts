import * as XLSX from 'xlsx';
import { getTodayDateWIB } from './format';
import { parseIdNumber } from './number-parser';
import { Channel } from './types';

export type SettlementCategory =
  | 'settled_paid'
  | 'cancelled_zero'
  | 'negative_alert'
  | 'negative_refund'
  | 'adjustment'
  | 'ads_payment'
  | 'withdrawal';

export interface ParsedSettlementItem {
  order_no: string | null;
  transaction_date: string | null; // YYYY-MM-DD
  transaction_type: string;
  category: SettlementCategory;
  settlement_amount: number;
  revenue_amount: number;
  refund_amount: number;
  fee_amount: number;
  ads_fee_amount: number;
  description: string;
  reason_detail: string;
  needs_action: boolean;
}

export interface ParsedSettlementBatch {
  channel: Channel;
  store_name: string;
  period_start: string; // YYYY-MM-DD
  period_end: string; // YYYY-MM-DD
  batch_key: string;
  file_name: string;
  total_rows: number;
  orders_settled_count: number;
  orders_cancelled_count: number;
  orders_negative_alert_count: number;
  orders_negative_refund_count: number;
  adjustments_count: number;
  total_settled_amount: number;
  total_revenue_amount: number;
  total_fee_amount: number;
  total_adjustment_amount: number;
  total_ads_amount: number;
  ads_breakdown: Record<string, number>;
  items: ParsedSettlementItem[];
}

/**
 * Repair broken !ref range in Excel worksheets (common in TikTok Shop exports
 * where !ref says A1:X19 despite containing thousands of rows & 78 columns).
 */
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

function toNumber(val: unknown): number {
  return parseIdNumber(val);
}

function normalizeDateStr(val: unknown): string | null {
  if (val == null || val === '') return null;
  if (val instanceof Date && !Number.isNaN(val.getTime())) {
    const wib = new Date(val.getTime() + 7 * 60 * 60 * 1000);
    return wib.toISOString().slice(0, 10);
  }
  if (typeof val === 'number' && val > 30000 && val < 70000) {
    // Excel serial date
    const d = new Date(Math.round((val - 25569) * 86400 * 1000));
    if (!Number.isNaN(d.getTime())) return d.toISOString().slice(0, 10);
  }
  const s = String(val).trim();
  const iso = s.match(/(\d{4})[/-](\d{1,2})[/-](\d{1,2})/);
  if (iso) {
    return `${iso[1]}-${iso[2].padStart(2, '0')}-${iso[3].padStart(2, '0')}`;
  }
  const dmy = s.match(/(\d{1,2})[/-](\d{1,2})[/-](\d{4})/);
  if (dmy) {
    return `${dmy[3]}-${dmy[2].padStart(2, '0')}-${dmy[1].padStart(2, '0')}`;
  }
  return null;
}

function cleanOrderId(val: unknown): string | null {
  const s = String(val ?? '')
    .replace(/[\t\r\n]/g, '')
    .trim();
  if (!s || s === '-' || s === '/' || s === 'N/A') return null;
  return s;
}

function extractShopeeOrderIdFromDesc(desc: string): string | null {
  // Shopee order IDs look like 261118JD11NVHJ (14 alphanumeric chars starting with 2 digits of year)
  const m = desc.match(/\b(2\d{5}[A-Z0-9]{8})\b/i);
  return m ? m[1].toUpperCase() : null;
}

function formatIdrShort(n: number): string {
  const sign = n < 0 ? '-' : '';
  return `${sign}Rp${Math.abs(Math.round(n)).toLocaleString('id-ID')}`;
}

function parseShopeeTransactionReport(
  wb: XLSX.WorkBook,
  fileName: string,
  overrideStoreName?: string
): ParsedSettlementBatch {
  const sheetName =
    wb.SheetNames.find((n) => /transaction\s*report/i.test(n)) ||
    wb.SheetNames[0];
  const ws = wb.Sheets[sheetName];
  repairWorksheetRef(ws);
  const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
    header: 1,
    defval: '',
  });

  let detectedStore = '';
  let periodStart = '';
  let periodEnd = '';

  for (let i = 0; i < Math.min(20, rows.length); i++) {
    const r = rows[i];
    const c0 = String(r[0] ?? '').trim().toLowerCase();
    const c1 = String(r[1] ?? '').trim();
    if (c0.includes('username') && c1) detectedStore = c1;
    if (c0 === 'dari' && c1) periodStart = normalizeDateStr(c1) || periodStart;
    if (c0 === 'ke' && c1) periodEnd = normalizeDateStr(c1) || periodEnd;
  }

  const headerIdx = rows.findIndex(
    (r) =>
      r.some((c) => /tanggal\s*transaksi/i.test(String(c))) &&
      r.some((c) => /tipe\s*transaksi/i.test(String(c)))
  );
  if (headerIdx < 0) {
    throw new Error(
      'Header "Tanggal Transaksi" / "Tipe Transaksi" tidak ditemukan di laporan Shopee.'
    );
  }

  const headers = rows[headerIdx].map((c) => String(c ?? '').trim().toLowerCase());
  const colDate = headers.findIndex((h) => h.includes('tanggal'));
  const colTipe = headers.findIndex((h) => h.includes('tipe transaksi'));
  const colDesc = headers.findIndex((h) => h.includes('deskripsi'));
  const colOrder = headers.findIndex((h) => h.includes('no. pesanan') || h.includes('pesanan'));
  const colAmount = headers.findIndex((h) => h === 'jumlah' || h.includes('jumlah'));

  const items: ParsedSettlementItem[] = [];
  let ordersSettledCount = 0;
  let ordersCancelledCount = 0;
  let ordersNegativeAlertCount = 0;
  let ordersNegativeRefundCount = 0;
  let adjustmentsCount = 0;
  let totalSettledAmount = 0;
  let totalRevenueAmount = 0;
  let totalAdjustmentAmount = 0;
  let shopeeAdsTopup = 0;
  let minDate = periodStart;
  let maxDate = periodEnd;

  for (let i = headerIdx + 1; i < rows.length; i++) {
    const r = rows[i];
    const tipe = String(r[colTipe] ?? '').trim();
    const desc = String(r[colDesc] ?? '').trim();
    if (!tipe && !desc) continue;

    const txDate = normalizeDateStr(r[colDate]);
    if (txDate) {
      if (!minDate || txDate < minDate) minDate = txDate;
      if (!maxDate || txDate > maxDate) maxDate = txDate;
    }

    const amount = toNumber(r[colAmount]);
    let orderNo = cleanOrderId(r[colOrder]);
    if (!orderNo && desc) {
      orderNo = extractShopeeOrderIdFromDesc(desc);
    }

    const isAds =
      /iklan|ads/i.test(desc) ||
      (/pembayaran dengan saldo penjual/i.test(tipe) && /iklan|koin|ads/i.test(desc));

    if (isAds) {
      const adsAmt = Math.abs(amount);
      shopeeAdsTopup += adsAmt;
      items.push({
        order_no: orderNo,
        transaction_date: txDate,
        transaction_type: tipe,
        category: 'ads_payment',
        settlement_amount: amount,
        revenue_amount: 0,
        refund_amount: 0,
        fee_amount: 0,
        ads_fee_amount: adsAmt,
        description: desc,
        reason_detail: 'Isi ulang / pembayaran saldo iklan Shopee (Mingguan)',
        needs_action: false,
      });
      continue;
    }

    if (/penarikan\s*dana/i.test(tipe)) {
      items.push({
        order_no: null,
        transaction_date: txDate,
        transaction_type: tipe,
        category: 'withdrawal',
        settlement_amount: amount,
        revenue_amount: 0,
        refund_amount: 0,
        fee_amount: 0,
        ads_fee_amount: 0,
        description: desc,
        reason_detail: 'Penarikan dana ke rekening bank',
        needs_action: false,
      });
      continue;
    }

    if (/penyesuaian/i.test(tipe)) {
      adjustmentsCount += 1;
      totalAdjustmentAmount += amount;
      totalSettledAmount += amount;
      items.push({
        order_no: orderNo,
        transaction_date: txDate,
        transaction_type: tipe,
        category: 'adjustment',
        settlement_amount: amount,
        revenue_amount: 0,
        refund_amount: 0,
        fee_amount: 0,
        ads_fee_amount: 0,
        description: desc,
        reason_detail: desc || 'Penyesuaian Saldo Shopee',
        needs_action: false,
      });
      continue;
    }

    if (/penghasilan\s*dari\s*pesanan/i.test(tipe)) {
      totalSettledAmount += amount;
      if (amount > 0) {
        ordersSettledCount += 1;
        totalRevenueAmount += amount;
        items.push({
          order_no: orderNo,
          transaction_date: txDate,
          transaction_type: tipe,
          category: 'settled_paid',
          settlement_amount: amount,
          revenue_amount: amount,
          refund_amount: 0,
          fee_amount: 0,
          ads_fee_amount: 0,
          description: desc,
          reason_detail: 'Pesanan selesai & dibayarkan ke saldo penjual',
          needs_action: false,
        });
      } else if (amount === 0) {
        ordersCancelledCount += 1;
        items.push({
          order_no: orderNo,
          transaction_date: txDate,
          transaction_type: tipe,
          category: 'cancelled_zero',
          settlement_amount: 0,
          revenue_amount: 0,
          refund_amount: 0,
          fee_amount: 0,
          ads_fee_amount: 0,
          description: desc,
          reason_detail: 'Penghasilan Rp 0 (Pesanan Batal / Refund Penuh)',
          needs_action: false,
        });
      } else {
        // Negative Penghasilan dari Pesanan without adjustment explanation -> NEEDS TAKE ACTION!
        ordersNegativeAlertCount += 1;
        items.push({
          order_no: orderNo,
          transaction_date: txDate,
          transaction_type: tipe,
          category: 'negative_alert',
          settlement_amount: amount,
          revenue_amount: 0,
          refund_amount: 0,
          fee_amount: amount,
          ads_fee_amount: 0,
          description: desc,
          reason_detail: `Minus ${formatIdrShort(amount)} tanpa rincian potongan di laporan saldo Shopee (Deskripsi hanya "${desc}"). Wajib cek menu Penghasilan Saya > Rincian Pesanan #${orderNo || '-'} di Shopee Seller Center (indikasi selisih ongkir / retur / potongan).`,
          needs_action: true,
        });
      }
      continue;
    }

    // Fallback other transaction types
    adjustmentsCount += 1;
    totalAdjustmentAmount += amount;
    totalSettledAmount += amount;
    items.push({
      order_no: orderNo,
      transaction_date: txDate,
      transaction_type: tipe || 'Lainnya',
      category: 'adjustment',
      settlement_amount: amount,
      revenue_amount: 0,
      refund_amount: 0,
      fee_amount: 0,
      ads_fee_amount: 0,
      description: desc,
      reason_detail: desc || tipe,
      needs_action: false,
    });
  }

  const finalStore =
    (overrideStoreName || '').trim() || detectedStore || 'SAPAPA';
  const finalStart = periodStart || minDate || getTodayDateWIB();
  const finalEnd = periodEnd || maxDate || finalStart;

  return {
    channel: 'shopee',
    store_name: finalStore,
    period_start: finalStart,
    period_end: finalEnd,
    batch_key: `shopee|${finalStore.toLowerCase()}|${finalStart}|${finalEnd}`,
    file_name: fileName,
    total_rows: items.length,
    orders_settled_count: ordersSettledCount,
    orders_cancelled_count: ordersCancelledCount,
    orders_negative_alert_count: ordersNegativeAlertCount,
    orders_negative_refund_count: ordersNegativeRefundCount,
    adjustments_count: adjustmentsCount,
    total_settled_amount: Math.round(totalSettledAmount),
    total_revenue_amount: Math.round(totalRevenueAmount),
    total_fee_amount: 0,
    total_adjustment_amount: Math.round(totalAdjustmentAmount),
    total_ads_amount: Math.round(shopeeAdsTopup),
    ads_breakdown: {
      shopee_ads_topup: Math.round(shopeeAdsTopup),
    },
    items,
  };
}

function parseTikTokIncomeReport(
  wb: XLSX.WorkBook,
  fileName: string,
  overrideStoreName?: string
): ParsedSettlementBatch {
  const detailSheetName = wb.SheetNames.find((n) =>
    /detail\s*pesanan|order\s*details/i.test(n)
  );
  if (!detailSheetName) {
    throw new Error('Sheet "Detail pesanan" tidak ditemukan di laporan TikTok.');
  }

  const wsDetail = wb.Sheets[detailSheetName];
  repairWorksheetRef(wsDetail);

  // Extract period from Laporan sheet if present
  let periodStart = '';
  let periodEnd = '';
  const laporanSheetName = wb.SheetNames.find((n) => /^laporan$/i.test(n.trim()));
  if (laporanSheetName) {
    const wsL = wb.Sheets[laporanSheetName];
    repairWorksheetRef(wsL);
    const lRows = XLSX.utils.sheet_to_json<unknown[]>(wsL, {
      header: 1,
      defval: '',
    });
    for (let i = 0; i < Math.min(10, lRows.length); i++) {
      const joined = lRows[i].map((c) => String(c ?? '')).join(' ');
      const pm = joined.match(/(\d{4}[/-]\d{2}[/-]\d{2})\s*[-–]\s*(\d{4}[/-]\d{2}[/-]\d{2})/);
      if (pm) {
        periodStart = normalizeDateStr(pm[1]) || '';
        periodEnd = normalizeDateStr(pm[2]) || '';
        break;
      }
    }
  }

  const rows = XLSX.utils.sheet_to_json<unknown[]>(wsDetail, {
    header: 1,
    defval: '',
  });
  if (rows.length < 2) {
    throw new Error('Sheet "Detail pesanan" TikTok kosong.');
  }

  const headers = rows[0].map((c) => String(c ?? '').trim().toLowerCase());
  const findCol = (patterns: RegExp[]): number => {
    for (const p of patterns) {
      const idx = headers.findIndex((h) => p.test(h));
      if (idx >= 0) return idx;
    }
    return -1;
  };

  const colId = findCol([/id\s*pesanan\/penyesuaian/, /^id\s*pesanan/]);
  const colType = findCol([/jenis\s*transaksi/]);
  const colOrderDate = findCol([/waktu\s*pemesanan/]);
  const colPayDate = findCol([/waktu\s*pembayaran/]);
  const colSettle = findCol([/jumlah\s*penyelesaian\s*pembayaran/]);
  const colRevenue = findCol([/^total\s*pendapatan$/]);
  const colSubAfter = findCol([/subtotal\s*setelah\s*diskon\s*penjual/]);
  const colRefund = findCol([/total\s*pengembalian\s*dana\s*setelah\s*diskon/]);
  const colTotalFee = findCol([/^total\s*biaya$/]);
  const colOngkir = findCol([/^ongkir$/]);
  const colGmvMax = findCol([/biaya\s*iklan\s*gmv\s*max/]);
  const colAffAds = findCol([/komisi\s*iklan\s*toko\s*afiliasi/]);
  const colRelatedOrder = findCol([/id\s*pesanan\s*terkait/]);
  const colBuyerRefund = findCol([/pengembalian\s*dana\s*pembeli/]);
  const colEstWeight = findCol([/perkiraan\s*berat\s*paket/]);
  const colBillWeight = findCol([/berat\s*paket\s*yang\s*bisa\s*dikenai\s*biaya/]);

  // Identify exact leaf fee columns (between Total Biaya+1 and Jumlah penyesuaian, excluding parent "Ongkir")
  const rawHeaders = rows[0].map((c) => String(c ?? '').trim());
  const colAdjAmount = findCol([/jumlah\s*penyesuaian/]);
  const feeStartCol = colTotalFee >= 0 ? colTotalFee + 1 : 15;
  const feeEndCol = colAdjAmount >= 0 ? colAdjAmount : Math.min(63, rawHeaders.length - 1);
  const leafFeeCols: Array<{ idx: number; label: string }> = [];
  for (let c = feeStartCol; c <= feeEndCol; c++) {
    if (c === colOngkir) continue; // skip parent summary Ongkir to avoid double-counting
    const label = rawHeaders[c];
    if (!label) continue;
    leafFeeCols.push({ idx: c, label });
  }

  const buildTikTokCauseBreakdown = (r: unknown[], settleAmt: number): string => {
    const parts: string[] = [];
    const subAfter = toNumber(colSubAfter >= 0 ? r[colSubAfter] : 0);
    const refundVal = toNumber(colRefund >= 0 ? r[colRefund] : 0);
    if (subAfter !== 0) parts.push(`Penjualan ${formatIdrShort(subAfter)}`);
    if (refundVal !== 0) parts.push(`Refund ${formatIdrShort(refundVal)}`);

    for (const fc of leafFeeCols) {
      const val = toNumber(r[fc.idx]);
      if (val !== 0) {
        parts.push(`${fc.label} ${formatIdrShort(val)}`);
      }
    }

    let weightNote = '';
    const estW = toNumber(colEstWeight >= 0 ? r[colEstWeight] : 0);
    const billW = toNumber(colBillWeight >= 0 ? r[colBillWeight] : 0);
    if (estW > 0 && billW > estW) {
      weightNote = ` | ⚠ Selisih berat: ${estW}g → ${billW}g (+${billW - estW}g)`;
    }

    if (parts.length === 0) {
      return `Minus ${formatIdrShort(settleAmt)} tanpa komponen biaya yang tercatat${weightNote}`;
    }
    return `Rincian (${formatIdrShort(settleAmt)}): ${parts.join(' + ')}${weightNote}`;
  };

  const items: ParsedSettlementItem[] = [];
  let ordersSettledCount = 0;
  let ordersCancelledCount = 0;
  let ordersNegativeAlertCount = 0;
  let ordersNegativeRefundCount = 0;
  let adjustmentsCount = 0;
  let totalSettledAmount = 0;
  let totalRevenueAmount = 0;
  let totalFeeAmount = 0;
  let totalAdjustmentAmount = 0;

  let tiktokGmvAdsPayment = 0;
  let tiktokGmvMaxFee = 0;
  let tiktokAffiliateAdsFee = 0;

  let minDate = periodStart;
  let maxDate = periodEnd;

  for (let i = 1; i < rows.length; i++) {
    const r = rows[i];
    const rawId = cleanOrderId(colId >= 0 ? r[colId] : r[0]);
    const jenis = String(colType >= 0 ? r[colType] : r[1] ?? '').trim();
    if (!rawId && !jenis) continue;

    const relatedOrder = cleanOrderId(colRelatedOrder >= 0 ? r[colRelatedOrder] : null);
    const orderNo = relatedOrder || rawId;
    const payDate =
      normalizeDateStr(colPayDate >= 0 ? r[colPayDate] : null) ||
      normalizeDateStr(colOrderDate >= 0 ? r[colOrderDate] : null);

    if (payDate) {
      if (!minDate || payDate < minDate) minDate = payDate;
      if (!maxDate || payDate > maxDate) maxDate = payDate;
    }

    const settle = toNumber(colSettle >= 0 ? r[colSettle] : 0);
    const rev = toNumber(colRevenue >= 0 ? r[colRevenue] : 0);
    const refund = toNumber(colRefund >= 0 ? r[colRefund] : 0);
    const buyerRefund = toNumber(colBuyerRefund >= 0 ? r[colBuyerRefund] : 0);
    const fee = toNumber(colTotalFee >= 0 ? r[colTotalFee] : 0);
    const gmvMax = Math.abs(toNumber(colGmvMax >= 0 ? r[colGmvMax] : 0));
    const affAds = Math.abs(toNumber(colAffAds >= 0 ? r[colAffAds] : 0));

    tiktokGmvMaxFee += gmvMax;
    tiktokAffiliateAdsFee += affAds;
    totalSettledAmount += settle;
    totalFeeAmount += fee;

    // 1. Pembayaran GMV untuk Iklan TikTok (Weekly Ads Payment)
    if (/iklan\s*tiktok|gmv\s*untuk\s*iklan|promosi\s*iklan/i.test(jenis)) {
      const adsAmt = Math.abs(settle);
      tiktokGmvAdsPayment += adsAmt;
      items.push({
        order_no: null,
        transaction_date: payDate,
        transaction_type: jenis,
        category: 'ads_payment',
        settlement_amount: settle,
        revenue_amount: 0,
        refund_amount: 0,
        fee_amount: 0,
        ads_fee_amount: adsAmt,
        description: `${jenis} (#${rawId || '-'})`,
        reason_detail: 'Potongan Pembayaran GMV untuk Iklan TikTok (Mingguan)',
        needs_action: false,
      });
      continue;
    }

    // 2. Pesanan biasa
    if (/^pesanan$/i.test(jenis)) {
      const orderAdsFee = gmvMax + affAds;
      if (settle > 0) {
        ordersSettledCount += 1;
        totalRevenueAmount += rev;
        items.push({
          order_no: orderNo,
          transaction_date: payDate,
          transaction_type: jenis,
          category: 'settled_paid',
          settlement_amount: settle,
          revenue_amount: rev,
          refund_amount: refund,
          fee_amount: fee,
          ads_fee_amount: orderAdsFee,
          description: `Pesanan #${orderNo || rawId}`,
          reason_detail: 'Pesanan selesai & dibayarkan ke penjual',
          needs_action: false,
        });
      } else if (settle === 0) {
        ordersCancelledCount += 1;
        items.push({
          order_no: orderNo,
          transaction_date: payDate,
          transaction_type: jenis,
          category: 'cancelled_zero',
          settlement_amount: 0,
          revenue_amount: rev,
          refund_amount: refund,
          fee_amount: fee,
          ads_fee_amount: orderAdsFee,
          description: `Pesanan #${orderNo || rawId} (Batal / Rp 0)`,
          reason_detail:
            refund < 0
              ? `Batal / Pengembalian dana penuh (${formatIdrShort(refund)})`
              : 'Pesanan batal (Penyelesaian Rp 0)',
          needs_action: false,
        });
      } else {
        // settle < 0 -> Distinguish between clear Refund/Retur vs Unexplained Negative!
        const hasClearRefund = refund < 0 || buyerRefund < 0;
        const breakdownText = buildTikTokCauseBreakdown(r, settle);
        if (hasClearRefund) {
          ordersNegativeRefundCount += 1;
          items.push({
            order_no: orderNo,
            transaction_date: payDate,
            transaction_type: jenis,
            category: 'negative_refund',
            settlement_amount: settle,
            revenue_amount: rev,
            refund_amount: refund,
            fee_amount: fee,
            ads_fee_amount: orderAdsFee,
            description: `Pesanan Retur/Refund #${orderNo || rawId}`,
            reason_detail: `Retur/Refund pembeli — ${breakdownText}`,
            needs_action: false,
          });
        } else {
          // Minus WITHOUT refund/sales -> NEEDS TAKE ACTION!
          ordersNegativeAlertCount += 1;
          items.push({
            order_no: orderNo,
            transaction_date: payDate,
            transaction_type: jenis,
            category: 'negative_alert',
            settlement_amount: settle,
            revenue_amount: rev,
            refund_amount: 0,
            fee_amount: fee,
            ads_fee_amount: orderAdsFee,
            description: `Pesanan Minus #${orderNo || rawId}`,
            reason_detail: `${breakdownText} — Tanpa penjualan/refund (wajib cek gagal kirim / klaim ongkir!).`,
            needs_action: true,
          });
        }
      }
      continue;
    }

    // 3. Penyesuaian / Kompensasi (Penggantian dana oleh platform, Penggantian Biaya Logistik, dll.)
    adjustmentsCount += 1;
    totalAdjustmentAmount += settle;
    items.push({
      order_no: orderNo,
      transaction_date: payDate,
      transaction_type: jenis || 'Penyesuaian',
      category: 'adjustment',
      settlement_amount: settle,
      revenue_amount: rev,
      refund_amount: refund,
      fee_amount: fee,
      ads_fee_amount: 0,
      description: `${jenis}${orderNo ? ` (#${orderNo})` : ''}`,
      reason_detail: jenis || 'Penyesuaian TikTok Shop',
      needs_action: false,
    });
  }

  const totalAds = tiktokGmvAdsPayment + tiktokGmvMaxFee + tiktokAffiliateAdsFee;
  const finalStore = (overrideStoreName || '').trim() || 'SAPAPA';
  const finalStart = periodStart || minDate || getTodayDateWIB();
  const finalEnd = periodEnd || maxDate || finalStart;

  return {
    channel: 'tiktok',
    store_name: finalStore,
    period_start: finalStart,
    period_end: finalEnd,
    batch_key: `tiktok|${finalStore.toLowerCase()}|${finalStart}|${finalEnd}`,
    file_name: fileName,
    total_rows: items.length,
    orders_settled_count: ordersSettledCount,
    orders_cancelled_count: ordersCancelledCount,
    orders_negative_alert_count: ordersNegativeAlertCount,
    orders_negative_refund_count: ordersNegativeRefundCount,
    adjustments_count: adjustmentsCount,
    total_settled_amount: Math.round(totalSettledAmount),
    total_revenue_amount: Math.round(totalRevenueAmount),
    total_fee_amount: Math.round(totalFeeAmount),
    total_adjustment_amount: Math.round(totalAdjustmentAmount),
    total_ads_amount: Math.round(totalAds),
    ads_breakdown: {
      tiktok_gmv_ads_payment: Math.round(tiktokGmvAdsPayment),
      tiktok_gmv_max_fee: Math.round(tiktokGmvMaxFee),
      tiktok_affiliate_ads_fee: Math.round(tiktokAffiliateAdsFee),
    },
    items,
  };
}

export function parseWeeklySettlementBuffer(
  buffer: Buffer | ArrayBuffer,
  fileName: string,
  overrideStoreName?: string
): ParsedSettlementBatch {
  const wb = XLSX.read(buffer, { type: 'buffer' });
  const sheetNamesLower = wb.SheetNames.map((s) => s.toLowerCase().trim());

  // Auto-detect TikTok Income Report
  if (
    sheetNamesLower.some((s) => s.includes('detail pesanan')) ||
    sheetNamesLower.some((s) => s.includes('order details'))
  ) {
    return parseTikTokIncomeReport(wb, fileName, overrideStoreName);
  }

  // Auto-detect Shopee Transaction Report
  if (
    sheetNamesLower.some((s) => s.includes('transaction report')) ||
    sheetNamesLower.some((s) => s.includes('laporan transaksi'))
  ) {
    return parseShopeeTransactionReport(wb, fileName, overrideStoreName);
  }

  // Fallback inspect first sheet content
  const firstWs = wb.Sheets[wb.SheetNames[0]];
  repairWorksheetRef(firstWs);
  const preview = XLSX.utils
    .sheet_to_json<unknown[]>(firstWs, { header: 1, defval: '' })
    .slice(0, 20)
    .flat()
    .map((c) => String(c ?? '').toLowerCase())
    .join(' ');

  if (preview.includes('tanggal transaksi') && preview.includes('tipe transaksi')) {
    return parseShopeeTransactionReport(wb, fileName, overrideStoreName);
  }
  if (preview.includes('jumlah penyelesaian pembayaran') || preview.includes('id pesanan/penyesuaian')) {
    return parseTikTokIncomeReport(wb, fileName, overrideStoreName);
  }

  throw new Error(
    `Format Excel "${fileName}" tidak dikenali sebagai Laporan Penghasilan Mingguan Shopee (Transaction Report) atau TikTok Shop (Detail pesanan).`
  );
}
