import { getSupabaseAdmin } from './supabase';
import {
  ALL_PERMISSIONS,
  getPermissionKeyForPath,
  OWNER_ONLY_PERMISSIONS,
  OWNER_ONLY_PERMISSION_SET,
  PERMISSION_CATALOG,
  PermissionDefinition,
  PermissionKey,
  RoleDefinition,
} from './permissions-catalog';

export {
  ALL_PERMISSIONS,
  getPermissionKeyForPath,
  OWNER_ONLY_PERMISSIONS,
  OWNER_ONLY_PERMISSION_SET,
  PERMISSION_CATALOG,
};
export type { PermissionDefinition, PermissionKey, RoleDefinition };

export const DEFAULT_ROLES: RoleDefinition[] = [
  {
    slug: 'owner',
    label: 'Owner',
    description:
      'Akses penuh ke seluruh fitur, Laba Rugi, Margin, HPP, Biaya Ads, dan manajemen tim.',
    permissions: [...ALL_PERMISSIONS],
    is_system: true,
  },
  {
    slug: 'admin_gudang',
    label: 'Admin Gudang',
    description:
      'Fokus operasional gudang & etalase: pesanan/resi, scanner keluar/retur, WMS packing, omnichannel & auto-sync stok, master produk & pencocokan SKU, bulk push & promo, stok/opname, POS & reseller, chat pembeli & absensi (tanpa laba/HPP/Ads).',
    permissions: [
      'dashboard',
      'resi',
      'fulfillment',
      'upload',
      'integrasi',
      'produk',
      'stok',
      'operasional',
      'crm',
      'absensi',
    ],
    is_system: true,
  },
  {
    slug: 'admin_cs',
    label: 'Admin CS & Reseller',
    description:
      'Fokus layanan pembeli & penjualan offline: cek pesanan/resi, CRM & komplain CS, POS kasir/reseller, cek stok baca-saja & absensi (tanpa laba/HPP).',
    permissions: ['dashboard', 'resi', 'crm', 'operasional', 'stok', 'absensi'],
    is_system: true,
  },
  {
    slug: 'admin_keuangan',
    label: 'Admin Keuangan & Nota',
    description:
      'Administrasi rekonsiliasi mingguan, nota & hutang konveksi, arus kas & piutang reseller (tanpa Laba Rugi / Margin / HPP rahasia Owner).',
    permissions: [
      'dashboard',
      'rekonsiliasi',
      'konveksi',
      'operasional',
      'absensi',
    ],
    is_system: false,
  },
  {
    slug: 'staff_packing',
    label: 'Staff Packing & Scanner',
    description:
      'Tim lapangan packing: scan resi keluar, validasi fisik retur, berita acara serah terima kurir, picklist rak WMS & absensi.',
    permissions: ['resi', 'fulfillment', 'absensi'],
    is_system: false,
  },
  {
    slug: 'admin_toko',
    label: 'Admin Marketplace & Stok',
    description:
      'PIC etalase marketplace: kelola pesanan & cetak resi, koneksi toko & auto-sync stok anti-oversell, stok gudang, upload data & absensi (tanpa laba/HPP).',
    permissions: [
      'dashboard',
      'resi',
      'integrasi',
      'stok',
      'upload',
      'absensi',
    ],
    is_system: false,
  },
  {
    slug: 'viewer',
    label: 'Viewer (Hanya Lihat)',
    description:
      'Akses lihat penuh (Read-Only) ke seluruh menu, laporan keuangan, produk, pesanan, omnichannel, dan tim — terkunci penuh dari segala aksi edit, tambah, hapus, cetak/kirim, atau sinkronisasi.',
    permissions: [...ALL_PERMISSIONS],
    is_system: true,
  },
];

const DEFAULT_ROLE_MAP = new Map<string, RoleDefinition>(
  DEFAULT_ROLES.map((r) => [r.slug, r])
);

let cachedRoles: { roles: RoleDefinition[]; expiresAt: number } | null = null;

export function invalidateRolesCache() {
  cachedRoles = null;
}

export function sanitizePermissions(
  raw: unknown,
  allowOwnerOnly = false,
  allowViewerAll = false
): PermissionKey[] {
  if (!Array.isArray(raw)) return [];
  const validSet = new Set<string>(ALL_PERMISSIONS);
  return Array.from(
    new Set(
      raw
        .map((x) => String(x || '').trim())
        .filter((x): x is PermissionKey => {
          if (!validSet.has(x)) return false;
          if (allowOwnerOnly || allowViewerAll) return true;
          if (x === 'users') return false;
          if (OWNER_ONLY_PERMISSION_SET.has(x as PermissionKey)) {
            return false;
          }
          return true;
        })
    )
  );
}

export async function getAllRoles(): Promise<RoleDefinition[]> {
  if (cachedRoles && cachedRoles.expiresAt > Date.now()) {
    return cachedRoles.roles;
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return DEFAULT_ROLES;
  }

  try {
    const { data, error } = await supabase
      .from('app_roles')
      .select('slug, label, description, permissions, is_system')
      .order('is_system', { ascending: false })
      .order('created_at', { ascending: true });

    if (error || !data || data.length === 0) {
      return DEFAULT_ROLES;
    }

    const roles: RoleDefinition[] = data.map((r) => ({
      slug: String(r.slug),
      label: String(r.label || r.slug),
      description: String(r.description || ''),
      permissions:
        r.slug === 'owner' || r.slug === 'viewer'
          ? [...ALL_PERMISSIONS]
          : sanitizePermissions(r.permissions, false, false),
      is_system: Boolean(r.is_system),
    }));

    cachedRoles = { roles, expiresAt: Date.now() + 120_000 };
    return roles;
  } catch {
    return DEFAULT_ROLES;
  }
}

export async function getRoleInfo(roleSlug: string): Promise<RoleDefinition> {
  const slug = String(roleSlug || '').trim().toLowerCase();
  if (slug === 'owner') {
    return DEFAULT_ROLE_MAP.get('owner')!;
  }
  const roles = await getAllRoles();
  const found = roles.find((r) => r.slug === slug);
  if (found) {
    if (slug === 'viewer') {
      return { ...found, permissions: [...ALL_PERMISSIONS] };
    }
    return found;
  }
  return (
    DEFAULT_ROLE_MAP.get(slug) ?? {
      slug,
      label: slug.replace(/_/g, ' '),
      description: '',
      permissions: ['dashboard', 'absensi'],
      is_system: false,
    }
  );
}
