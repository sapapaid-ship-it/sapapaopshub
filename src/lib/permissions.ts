import { getSupabaseAdmin } from './supabase';
import {
  ALL_PERMISSIONS,
  getPermissionKeyForPath,
  PERMISSION_CATALOG,
  PermissionDefinition,
  PermissionKey,
  RoleDefinition,
} from './permissions-catalog';

export {
  ALL_PERMISSIONS,
  getPermissionKeyForPath,
  PERMISSION_CATALOG,
};
export type { PermissionDefinition, PermissionKey, RoleDefinition };

export const DEFAULT_ROLES: RoleDefinition[] = [
  {
    slug: 'owner',
    label: 'Owner',
    description:
      'Akses penuh ke seluruh fitur, laporan keuangan, dan manajemen tim.',
    permissions: [...ALL_PERMISSIONS],
    is_system: true,
  },
  {
    slug: 'admin_gudang',
    label: 'Admin Gudang',
    description:
      'Operasional gudang, scan resi, upload label/pesanan, stok, pembelian konveksi & absensi.',
    permissions: [
      'dashboard',
      'resi',
      'fulfillment',
      'upload',
      'integrasi',
      'stok',
      'konveksi',
      'absensi',
      'rekonsiliasi',
    ],
    is_system: true,
  },
  {
    slug: 'admin_cs',
    label: 'Admin CS',
    description:
      'Customer service, cek resi/pesanan, stok & order reseller, absensi.',
    permissions: ['dashboard', 'resi', 'stok', 'operasional', 'crm', 'absensi'],
    is_system: true,
  },
  {
    slug: 'admin_keuangan',
    label: 'Admin Keuangan',
    description:
      'Rekonsiliasi penghasilan mingguan, pembelian konveksi, biaya ads & laporan keuangan.',
    permissions: [
      'dashboard',
      'rekonsiliasi',
      'konveksi',
      'biaya',
      'keuangan',
      'absensi',
    ],
    is_system: false,
  },
];

const DEFAULT_ROLE_MAP = new Map<string, RoleDefinition>(
  DEFAULT_ROLES.map((r) => [r.slug, r])
);

let cachedRoles: { roles: RoleDefinition[]; expiresAt: number } | null = null;

export function invalidateRolesCache() {
  cachedRoles = null;
}

export function sanitizePermissions(raw: unknown): PermissionKey[] {
  if (!Array.isArray(raw)) return [];
  const validSet = new Set<string>(ALL_PERMISSIONS);
  return Array.from(
    new Set(
      raw
        .map((x) => String(x || '').trim())
        .filter((x): x is PermissionKey => validSet.has(x))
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
        r.slug === 'owner'
          ? [...ALL_PERMISSIONS]
          : sanitizePermissions(r.permissions),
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
  if (found) return found;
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
