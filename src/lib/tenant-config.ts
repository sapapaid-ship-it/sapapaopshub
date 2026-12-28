export type TenantMode = 'internal' | 'commercial';

function parseBoolEnv(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw === null || raw.trim() === '') return fallback;
  const low = raw.trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(low)) return true;
  if (['0', 'false', 'no', 'off'].includes(low)) return false;
  return fallback;
}

const tenantMode: TenantMode =
  (process.env.NEXT_PUBLIC_TENANT_MODE || 'internal').trim().toLowerCase() === 'commercial'
    ? 'commercial'
    : 'internal';

const isCommercial = tenantMode === 'commercial';
const appName = (process.env.NEXT_PUBLIC_APP_NAME || 'SAPAOPSHUB').trim();
const tenantName = (
  process.env.NEXT_PUBLIC_TENANT_NAME || (isCommercial ? 'Toko Anda' : 'SAPAPA.ID')
).trim();
const filePrefix = (
  process.env.NEXT_PUBLIC_EXPORT_PREFIX ||
  (isCommercial ? appName.replace(/[^A-Za-z0-9_-]/g, '') || 'SAPAOPSHUB' : 'SAPAPA')
).trim();

/**
 * Konfigurasi White-Label & Feature Flags berbasis Environment Variable.
 * - Default (`NEXT_PUBLIC_TENANT_MODE` tidak diset = `internal`): perilaku 100% identik untuk `ops.sapapa.id`.
 * - Mode komersial (`NEXT_PUBLIC_TENANT_MODE=commercial`): menyembunyikan modul internal (Konveksi,
 *   Matrix Gilfan, landing company SAPAPA.ID) secara default dan memakai nama toko/brand seller.
 */
export const TENANT_CONFIG = {
  mode: tenantMode,
  isCommercial,
  appName,
  brandPrefix: (process.env.NEXT_PUBLIC_APP_BRAND_PREFIX || 'SAPA').trim(),
  brandSuffix: (process.env.NEXT_PUBLIC_APP_BRAND_SUFFIX || 'OPSHUB').trim(),
  tenantName,
  ownerDisplayName: (
    process.env.NEXT_PUBLIC_OWNER_DISPLAY_NAME ||
    (isCommercial ? `Owner ${tenantName}` : 'Owner Sapapa')
  ).trim(),
  filePrefix,
  supportWhatsapp: (process.env.NEXT_PUBLIC_SUPPORT_WA || '').replace(/[^\d]/g, ''),
  supportEmail: (process.env.NEXT_PUBLIC_SUPPORT_EMAIL || 'admin@sapapa.id').trim(),
  enableKonveksi: parseBoolEnv(process.env.NEXT_PUBLIC_ENABLE_KONVEKSI, !isCommercial),
  enableMatrixGilfan: parseBoolEnv(
    process.env.NEXT_PUBLIC_ENABLE_MATRIX_GILFAN,
    !isCommercial
  ),
  showCompanyLanding: parseBoolEnv(
    process.env.NEXT_PUBLIC_SHOW_COMPANY_LANDING,
    !isCommercial
  ),
} as const;

export interface SubscriptionStatusInfo {
  enforced: boolean;
  status: 'active' | 'expiring_soon' | 'grace_period' | 'expired';
  expires_at: string | null;
  days_left: number | null;
  grace_days: number;
  plan_name: string | null;
  is_write_locked: boolean;
}

/**
 * Evaluasi status masa aktif langganan (server-side & middleware).
 * Jika `SUBSCRIPTION_EXPIRES_AT` (YYYY-MM-DD) tidak diisi, tidak ada pembatasan apa pun.
 */
export function getSubscriptionStatus(nowMs = Date.now()): SubscriptionStatusInfo {
  const rawExp = (process.env.SUBSCRIPTION_EXPIRES_AT || '').trim();
  const planName = (process.env.SUBSCRIPTION_PLAN_NAME || '').trim() || null;
  const graceDaysRaw = Number(process.env.SUBSCRIPTION_GRACE_DAYS ?? 3);
  const graceDays = Number.isFinite(graceDaysRaw) && graceDaysRaw >= 0 ? Math.floor(graceDaysRaw) : 3;

  if (!rawExp || !/^\d{4}-\d{2}-\d{2}$/.test(rawExp)) {
    return {
      enforced: false,
      status: 'active',
      expires_at: null,
      days_left: null,
      grace_days: graceDays,
      plan_name: planName,
      is_write_locked: false,
    };
  }

  // Bandingkan berdasarkan tanggal WIB (UTC+7)
  const todayWibYmd = new Date(nowMs + 7 * 3600 * 1000).toISOString().slice(0, 10);
  const todayUtc = Date.parse(`${todayWibYmd}T00:00:00Z`);
  const expUtc = Date.parse(`${rawExp}T00:00:00Z`);
  const daysLeft = Math.floor((expUtc - todayUtc) / 86_400_000);

  if (daysLeft > 7) {
    return {
      enforced: true,
      status: 'active',
      expires_at: rawExp,
      days_left: daysLeft,
      grace_days: graceDays,
      plan_name: planName,
      is_write_locked: false,
    };
  }
  if (daysLeft >= 0) {
    return {
      enforced: true,
      status: 'expiring_soon',
      expires_at: rawExp,
      days_left: daysLeft,
      grace_days: graceDays,
      plan_name: planName,
      is_write_locked: false,
    };
  }
  if (daysLeft >= -graceDays) {
    return {
      enforced: true,
      status: 'grace_period',
      expires_at: rawExp,
      days_left: daysLeft,
      grace_days: graceDays,
      plan_name: planName,
      is_write_locked: false,
    };
  }
  return {
    enforced: true,
    status: 'expired',
    expires_at: rawExp,
    days_left: daysLeft,
    grace_days: graceDays,
    plan_name: planName,
    is_write_locked: true,
  };
}
