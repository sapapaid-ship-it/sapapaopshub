import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, verifySessionToken } from './session-edge';
import {
  getRoleInfo,
  OWNER_ONLY_PERMISSION_SET,
  PermissionKey,
} from './permissions';
import { getSupabaseAdmin } from './supabase';
import { getOrComputeCached } from './server-ttl-cache';
import { SessionUser, UserRole } from './types';

export function hashPassword(password: string): string {
  const salt = randomBytes(16).toString('hex');
  const derived = scryptSync(password, salt, 64).toString('hex');
  return `${salt}:${derived}`;
}

export function verifyPassword(password: string, storedHash: string): boolean {
  if (!storedHash || !storedHash.includes(':')) return false;
  const [salt, keyHex] = storedHash.split(':');
  if (!salt || !keyHex) return false;
  const keyBuf = Buffer.from(keyHex, 'hex');
  const derivedBuf = scryptSync(password, salt, 64);
  if (keyBuf.length !== derivedBuf.length) return false;
  return timingSafeEqual(keyBuf, derivedBuf);
}

export async function getSessionUser(): Promise<SessionUser | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE_NAME)?.value;
  const session = await verifySessionToken(token);
  if (!session) return null;

  // Verifikasi ringan (cache 30 dtk, langsung di-invalidate saat edit/hapus user)
  // agar akun yang dinonaktifkan atau diubah role-nya langsung tercabut tanpa menunggu 7 hari!
  const supabase = getSupabaseAdmin();
  if (supabase) {
    if (!Number.isInteger(session.id) || session.id <= 0) {
      return null;
    }
    try {
      const liveUser = await getOrComputeCached(
        `auth:user:${session.id}`,
        30_000,
        async () => {
          const { data, error } = await supabase
            .from('app_users')
            .select('id, username, full_name, role, is_active')
            .eq('id', session.id)
            .maybeSingle();
          if (error) return { skipped: true as const, user: null };
          return { skipped: false as const, user: data };
        }
      );
      if (!liveUser.skipped) {
        if (!liveUser.user || liveUser.user.is_active === false) {
          return null;
        }
        return {
          ...session,
          role: liveUser.user.role as UserRole,
          full_name: String(liveUser.user.full_name || session.full_name),
          username: String(liveUser.user.username || session.username),
        };
      }
    } catch {
      // Fallback ke cookie terverifikasi HMAC bila DB sementara tidak terjangkau
    }
  }
  return session;
}

/**
 * Dynamic RBAC check: verifies if the user is owner OR their role in `app_roles`
 * grants the required permission key.
 */
export async function requirePermission(
  permission: PermissionKey
): Promise<
  | { user: SessionUser; permissions: PermissionKey[]; errorResponse: null }
  | { user: null; permissions: PermissionKey[]; errorResponse: NextResponse }
> {
  const user = await getSessionUser();
  if (!user) {
    return {
      user: null,
      permissions: [],
      errorResponse: NextResponse.json(
        { ok: false, error: 'Unauthorized: Silakan login terlebih dahulu.' },
        { status: 401 }
      ),
    };
  }

  const roleInfo = await getRoleInfo(user.role);
  if (user.role === 'owner') {
    return { user, permissions: roleInfo.permissions, errorResponse: null };
  }
  if (OWNER_ONLY_PERMISSION_SET.has(permission)) {
    if (user.role === 'viewer' && permission !== 'users' && roleInfo.permissions.includes(permission)) {
      return { user, permissions: roleInfo.permissions, errorResponse: null };
    }
    return {
      user: null,
      permissions: roleInfo.permissions,
      errorResponse: NextResponse.json(
        {
          ok: false,
          error: 'Forbidden: Fitur Laba, HPP, Biaya, dan Manajemen Tim khusus untuk Owner.',
        },
        { status: 403 }
      ),
    };
  }
  if (roleInfo.permissions.includes(permission)) {
    return { user, permissions: roleInfo.permissions, errorResponse: null };
  }

  return {
    user: null,
    permissions: roleInfo.permissions,
    errorResponse: NextResponse.json(
      {
        ok: false,
        error: `Forbidden: Role "${roleInfo.label}" tidak memiliki izin akses "${permission}".`,
      },
      { status: 403 }
    ),
  };
}

const BUILTIN_NON_OWNER_ROLES = new Set<string>([
  'admin_gudang',
  'admin_cs',
  'admin_keuangan',
  'staff_packing',
  'admin_toko',
  'viewer',
]);

/**
 * Role + dynamic permission guard.
 * - `owner` selalu diizinkan.
 * - Endpoint khusus owner (`allowedRoles = ['owner']`) TIDAK PERNAH bisa dibypass lewat `permission`.
 * - Role bawaan (`admin_gudang`, `admin_cs`, `admin_keuangan`) wajib masuk `allowedRoles`
 *   DAN (jika `permission` diisi) tetap memiliki permission tersebut di `app_roles`.
 * - Role custom buatan Owner diizinkan bila memiliki `permission` terkait.
 */
export async function requireRole(
  allowedRoles: UserRole[],
  permission?: PermissionKey
): Promise<
  { user: SessionUser; errorResponse: null } | { user: null; errorResponse: NextResponse }
> {
  const user = await getSessionUser();
  if (!user) {
    return {
      user: null,
      errorResponse: NextResponse.json(
        { ok: false, error: 'Unauthorized: Silakan login terlebih dahulu.' },
        { status: 401 }
      ),
    };
  }

  if (user.role === 'owner') {
    return { user, errorResponse: null };
  }

  // Endpoint khusus Owner saja tidak boleh dibypass oleh role/permission mana pun
  const isOwnerOnly =
    (allowedRoles.length > 0 && allowedRoles.every((r) => r === 'owner')) ||
    Boolean(permission && OWNER_ONLY_PERMISSION_SET.has(permission));
  if (isOwnerOnly) {
    return {
      user: null,
      errorResponse: NextResponse.json(
        {
          ok: false,
          error: 'Forbidden: Aksi ini khusus untuk Owner.',
        },
        { status: 403 }
      ),
    };
  }

  // Untuk role bawaan, enforce allowedRoles secara ketat (mencegah admin_cs melakukan write gudang!)
  if (BUILTIN_NON_OWNER_ROLES.has(user.role) && !allowedRoles.includes(user.role)) {
    return {
      user: null,
      errorResponse: NextResponse.json(
        {
          ok: false,
          error: `Forbidden: Role "${user.role}" tidak memiliki izin untuk aksi ini.`,
        },
        { status: 403 }
      ),
    };
  }

  if (permission) {
    const roleInfo = await getRoleInfo(user.role);
    if (roleInfo.permissions.includes(permission)) {
      return { user, errorResponse: null };
    }
    return {
      user: null,
      errorResponse: NextResponse.json(
        {
          ok: false,
          error: `Forbidden: Role "${roleInfo.label}" tidak memiliki izin untuk fitur ini.`,
        },
        { status: 403 }
      ),
    };
  }

  if (!allowedRoles.includes(user.role)) {
    return {
      user: null,
      errorResponse: NextResponse.json(
        {
          ok: false,
          error: `Forbidden: Role "${user.role}" tidak memiliki izin untuk aksi ini.`,
        },
        { status: 403 }
      ),
    };
  }
  return { user, errorResponse: null };
}
