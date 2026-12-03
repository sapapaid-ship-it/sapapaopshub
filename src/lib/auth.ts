import { randomBytes, scryptSync, timingSafeEqual } from 'crypto';
import { cookies } from 'next/headers';
import { NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, verifySessionToken } from './session-edge';
import { getRoleInfo, PermissionKey } from './permissions';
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
  return verifySessionToken(token);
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
  if (user.role === 'owner' || roleInfo.permissions.includes(permission)) {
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

/**
 * Backward-compatible role check that ALSO honors dynamic permissions from `app_roles`
 * whenever `permission` is provided.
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
