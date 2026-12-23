/**
 * Pajak Pertambahan Nilai (PPN) 11% atas Biaya Iklan Marketplace (Shopee Ads, TikTok Ads / GMV Max, Meta Ads).
 * Nilai yang dilaporkan API iklan marketplace adalah belanja iklan SEBELUM PPN, sedangkan
 * biaya aktual top-up / kas yang keluar mencakup PPN 11%.
 */
export const ADS_PPN_RATE = 0.11;
export const ADS_PPN_MULTIPLIER = 1 + ADS_PPN_RATE;

/** Hitung biaya iklan aktual termasuk PPN 11% (dibulatkan ke Rupiah terdekat). */
export function applyAdsPpn(rawSpend: number): number {
  const base = Math.max(0, Number(rawSpend || 0));
  if (base === 0) return 0;
  return Math.round(base * ADS_PPN_MULTIPLIER);
}

/** Hitung porsi PPN 11% saja dari nominal belanja iklan sebelum pajak. */
export function calcAdsPpnTax(rawSpend: number): number {
  const base = Math.round(Math.max(0, Number(rawSpend || 0)));
  return Math.max(0, applyAdsPpn(base) - base);
}
