export type BuyerRiskLevel = 'blacklisted' | 'high' | 'medium' | 'loyal' | 'normal';

export interface BuyerRiskAssessment {
  total_orders: number;
  completed_orders: number;
  return_count: number;
  cancel_count: number;
  return_cancel_rate_pct: number;
  is_blacklisted: boolean;
  blacklist_reason: string | null;
  risk_level: BuyerRiskLevel;
  label: string;
  recent_return_reasons: string[];
}

export function normalizeBuyerName(name: string | null | undefined): string {
  return String(name || '')
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ');
}

/**
 * Normalisasi nomor HP/WA pembeli (abaikan nomor yang dimasking `***` dari marketplace agar tidak salah cocok).
 */
export function normalizeBuyerPhone(phone: string | null | undefined): string {
  const raw = String(phone || '').trim();
  if (!raw || raw.includes('*')) return '';
  let digits = raw.replace(/[^0-9]/g, '');
  if (digits.startsWith('62')) digits = `0${digits.slice(2)}`;
  return digits.length >= 8 ? digits : '';
}

export function isPlaceholderBuyer(name: string | null | undefined): boolean {
  const n = normalizeBuyerName(name);
  if (!n || n.length < 2) return true;
  if (/^\*+$/.test(n)) return true;
  return (
    n === '-' ||
    n === 'customer' ||
    n === 'customer shopee' ||
    n === 'customer tiktok' ||
    n === 'customer tiktok shop' ||
    n === 'pembeli' ||
    n === 'pembeli offline' ||
    n === 'reseller' ||
    n === 'unknown'
  );
}

/**
 * Buat fingerprint HP termasuk untuk nomor yang dimasking TikTok seperti `(+62)896******56` -> `896*56`
 * sehingga dua pembeli berbeda yang sama-sama bernama pendek `M***` TIDAK pernah tertukar!
 */
export function normalizePhoneFingerprint(phone: string | null | undefined): string {
  const raw = String(phone || '').trim();
  if (!raw) return '';
  if (!raw.includes('*')) {
    return normalizeBuyerPhone(raw);
  }
  const clean = raw.replace(/\(\+62\)|\+62/g, '').replace(/[^0-9*]/g, '');
  const m = clean.match(/^0?(\d{2,4})\*+(\d{2,4})$/);
  if (m) return `${m[1]}*${m[2]}`;
  return clean.length >= 6 ? clean : '';
}

/**
 * Kunci identitas unik pembeli yang aman terhadap masking PII TikTok Shop:
 * - Nama asli (tanpa `*`): pakai nama ternormalisasi (atau gabung via nomor HP penuh).
 * - Nama masked TikTok (mengandung `*`): WAJIB gabungkan dengan fingerprint HP bila ada (`m***|896*56`).
 *   Bila tidak ada HP & huruf terlihat < 4 karakter (`a***`, `r***`), kembalikan `null` agar tidak salah gabung lintas pembeli!
 */
export function buildBuyerIdentityKey(
  name: string | null | undefined,
  phone: string | null | undefined
): string | null {
  if (isPlaceholderBuyer(name)) return null;
  const normName = normalizeBuyerName(name);
  const phoneFp = normalizePhoneFingerprint(phone);
  if (normName.includes('*')) {
    if (phoneFp) return `${normName}|${phoneFp}`;
    const visibleChars = normName.replace(/[\*\s]/g, '').length;
    if (visibleChars < 4) return null;
    return normName;
  }
  return normName;
}

export function classifyBuyerRisk(input: {
  total_orders: number;
  completed_orders: number;
  return_count: number;
  cancel_count: number;
  is_cod_blacklist?: boolean;
  blacklist_reason?: string | null;
  recent_return_reasons?: string[];
}): BuyerRiskAssessment {
  const totalOrders = Math.max(0, Number(input.total_orders || 0));
  const completedOrders = Math.max(0, Number(input.completed_orders || 0));
  const returnCount = Math.max(0, Number(input.return_count || 0));
  const cancelCount = Math.max(0, Number(input.cancel_count || 0));
  const issueCount = returnCount + cancelCount;
  const denom = Math.max(totalOrders, issueCount);
  const ratePct = denom > 0 ? Number(((issueCount / denom) * 100).toFixed(1)) : 0;
  const isBlacklisted = Boolean(input.is_cod_blacklist);
  const reasons = (input.recent_return_reasons ?? []).filter(Boolean).slice(0, 3);

  let riskLevel: BuyerRiskLevel = 'normal';
  let label = 'Pembeli Normal';

  if (isBlacklisted) {
    riskLevel = 'blacklisted';
    label = 'BLACKLIST COD';
  } else if (
    returnCount >= 2 ||
    (returnCount >= 1 && cancelCount >= 1) ||
    (issueCount >= 2 && ratePct >= 40) ||
    cancelCount >= 3
  ) {
    riskLevel = 'high';
    label =
      returnCount >= 2
        ? `Sering Retur (${returnCount}x)`
        : returnCount >= 1
          ? `Retur & Batal (${returnCount}R/${cancelCount}B)`
          : `Sering Batal (${cancelCount}x)`;
  } else if (returnCount === 1 || cancelCount === 2) {
    riskLevel = 'medium';
    label =
      returnCount === 1
        ? 'Pernah Retur (1x)'
        : `Pernah Batal (${cancelCount}x)`;
  } else if (completedOrders >= 2 && returnCount === 0 && cancelCount === 0) {
    riskLevel = 'loyal';
    label = `Repeat Loyal (${completedOrders}x)`;
  }

  return {
    total_orders: totalOrders,
    completed_orders: completedOrders,
    return_count: returnCount,
    cancel_count: cancelCount,
    return_cancel_rate_pct: ratePct,
    is_blacklisted: isBlacklisted,
    blacklist_reason: input.blacklist_reason || null,
    risk_level: riskLevel,
    label,
    recent_return_reasons: reasons,
  };
}
