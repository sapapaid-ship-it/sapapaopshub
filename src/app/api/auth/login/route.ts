import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { hashPassword, verifyPassword } from '@/lib/auth';
import { SESSION_COOKIE_NAME, signSessionToken } from '@/lib/session-edge';
import { UserRole } from '@/lib/types';
import { TENANT_CONFIG } from '@/lib/tenant-config';

// Anti brute-force sliding window per IP + username (maks 8 gagal / 10 menit)
const LOGIN_WINDOW_MS = 10 * 60 * 1000;
const MAX_LOGIN_ATTEMPTS = 8;
const loginAttempts = new Map<string, { count: number; resetAt: number }>();

function getLoginRateKey(req: NextRequest, username: string): string {
  const ip =
    req.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    req.headers.get('x-real-ip') ||
    'unknown';
  return `${ip}|${username.toLowerCase()}`;
}

function checkLoginRateLimit(key: string): { blocked: boolean; retryMin: number } {
  const now = Date.now();
  const cur = loginAttempts.get(key);
  if (!cur) return { blocked: false, retryMin: 0 };
  if (now > cur.resetAt) {
    loginAttempts.delete(key);
    return { blocked: false, retryMin: 0 };
  }
  if (cur.count >= MAX_LOGIN_ATTEMPTS) {
    return {
      blocked: true,
      retryMin: Math.max(1, Math.ceil((cur.resetAt - now) / 60000)),
    };
  }
  return { blocked: false, retryMin: 0 };
}

function recordFailedLogin(key: string) {
  const now = Date.now();
  const cur = loginAttempts.get(key);
  if (!cur || now > cur.resetAt) {
    loginAttempts.set(key, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
  } else {
    cur.count += 1;
  }
  if (loginAttempts.size > 500) {
    for (const [k, v] of loginAttempts.entries()) {
      if (now > v.resetAt) loginAttempts.delete(k);
    }
  }
}

const DEMO_USERS: Record<
  string,
  { id: number; username: string; full_name: string; role: UserRole }
> = {
  owner: {
    id: 1,
    username: 'owner',
    full_name: 'Owner Sapapa',
    role: 'owner',
  },
  gudang: {
    id: 2,
    username: 'gudang',
    full_name: 'Admin Gudang',
    role: 'admin_gudang',
  },
  cs: {
    id: 3,
    username: 'cs',
    full_name: 'Admin CS',
    role: 'admin_cs',
  },
};

export async function POST(req: NextRequest) {
  let body: { username?: string; password?: string; demo_role?: UserRole };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();

  // Mode Demo (Supabase belum dikonfigurasi — hanya diizinkan di non-production!)
  if (!supabase) {
    if (process.env.NODE_ENV === 'production') {
      return NextResponse.json(
        { ok: false, error: 'Database belum terkonfigurasi. Hubungi administrator.' },
        { status: 503 }
      );
    }
    let matchedUser: {
      id: number;
      username: string;
      full_name: string;
      role: UserRole;
    } | null = null;

    if (body.demo_role) {
      matchedUser =
        Object.values(DEMO_USERS).find((u) => u.role === body.demo_role) ?? null;
    } else {
      const uname = (body.username || '').trim().toLowerCase();
      const pwd = body.password || '';
      const candidate = DEMO_USERS[uname];
      if (candidate && (pwd === 'sapapa123' || pwd === 'demo')) {
        matchedUser = candidate;
      }
    }

    if (!matchedUser) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Mode Demo: Gunakan username owner/gudang/cs dengan password "sapapa123" atau klik tombol Login Demo.',
        },
        { status: 401 }
      );
    }

    const token = await signSessionToken(matchedUser);
    const res = NextResponse.json({
      ok: true,
      is_demo: true,
      user: matchedUser,
    });
    res.cookies.set(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      sameSite: 'lax',
      path: '/',
      maxAge: 7 * 24 * 60 * 60,
      secure: false,
    });
    return res;
  }

  // Supabase Mode
  const username = (body.username || '').trim().toLowerCase();
  const password = body.password || '';
  if (!username || !password) {
    return NextResponse.json(
      { ok: false, error: 'Username dan password wajib diisi.' },
      { status: 400 }
    );
  }

  const rateKey = getLoginRateKey(req, username);
  const rateCheck = checkLoginRateLimit(rateKey);
  if (rateCheck.blocked) {
    return NextResponse.json(
      {
        ok: false,
        error: `Terlalu banyak percobaan login gagal. Coba lagi dalam ${rateCheck.retryMin} menit.`,
      },
      { status: 429 }
    );
  }

  // Auto-bootstrap 1 akun Owner jika tabel app_users masih kosong
  const { count } = await supabase
    .from('app_users')
    .select('id', { count: 'exact', head: true });

  if (count === 0) {
    const initPwd = (process.env.INITIAL_OWNER_PASSWORD || '').trim();
    if (!initPwd && process.env.NODE_ENV === 'production') {
      return NextResponse.json(
        { ok: false, error: 'Setup awal diperlukan: INITIAL_OWNER_PASSWORD belum diatur.' },
        { status: 503 }
      );
    }
    await supabase.from('app_users').insert({
      username: 'owner',
      full_name: TENANT_CONFIG.ownerDisplayName,
      password_hash: hashPassword(initPwd || 'sapapa123'),
      role: 'owner',
      is_active: true,
    });
  }

  const { data: user, error } = await supabase
    .from('app_users')
    .select('id, username, full_name, password_hash, role, is_active')
    .eq('username', username)
    .maybeSingle();

  if (error) {
    const rawMsg = String(error.message || '');
    const isHibernating =
      rawMsg.includes('526') ||
      rawMsg.includes('hibernation-pool') ||
      rawMsg.includes('<!DOCTYPE html>');
    return NextResponse.json(
      {
        ok: false,
        error: isHibernating
          ? 'Database Supabase sedang mode pause/hibernasi (Error 526). Buka Supabase Dashboard lalu klik "Restore project" (±1 menit), kemudian login kembali.'
          : `Koneksi Supabase bermasalah: ${rawMsg.slice(0, 200)}`,
      },
      { status: 503 }
    );
  }

  if (!user) {
    recordFailedLogin(rateKey);
    return NextResponse.json(
      { ok: false, error: 'Username atau password salah.' },
      { status: 401 }
    );
  }

  if (!verifyPassword(password, user.password_hash)) {
    recordFailedLogin(rateKey);
    return NextResponse.json(
      { ok: false, error: 'Username atau password salah.' },
      { status: 401 }
    );
  }

  if (!user.is_active) {
    recordFailedLogin(rateKey);
    return NextResponse.json(
      { ok: false, error: 'Akun Anda dinonaktifkan. Hubungi Owner.' },
      { status: 403, headers: { 'Cache-Control': 'no-store' } }
    );
  }

  loginAttempts.delete(rateKey);

  const sessionUser = {
    id: Number(user.id),
    username: user.username as string,
    full_name: user.full_name as string,
    role: user.role as UserRole,
  };

  const token = await signSessionToken(sessionUser);
  const res = NextResponse.json(
    {
      ok: true,
      is_demo: false,
      user: sessionUser,
    },
    { headers: { 'Cache-Control': 'no-store' } }
  );
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60,
    secure: process.env.NODE_ENV === 'production',
  });
  return res;
}
