import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { hashPassword, verifyPassword } from '@/lib/auth';
import { SESSION_COOKIE_NAME, signSessionToken } from '@/lib/session-edge';
import { UserRole } from '@/lib/types';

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

  // Mode Demo (Supabase belum dikonfigurasi)
  if (!supabase) {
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
      secure: process.env.NODE_ENV === 'production',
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

  // Auto-bootstrap 1 akun Owner jika tabel app_users masih kosong
  const { count } = await supabase
    .from('app_users')
    .select('id', { count: 'exact', head: true });

  if (count === 0) {
    const initPwd = process.env.INITIAL_OWNER_PASSWORD || 'sapapa123';
    await supabase.from('app_users').insert({
      username: 'owner',
      full_name: 'Owner Sapapa',
      password_hash: hashPassword(initPwd),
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
    return NextResponse.json(
      { ok: false, error: 'Username atau password salah.' },
      { status: 401 }
    );
  }

  if (!user.is_active) {
    return NextResponse.json(
      { ok: false, error: 'Akun Anda dinonaktifkan. Hubungi Owner.' },
      { status: 403 }
    );
  }

  if (!verifyPassword(password, user.password_hash)) {
    return NextResponse.json(
      { ok: false, error: 'Username atau password salah.' },
      { status: 401 }
    );
  }

  const sessionUser = {
    id: Number(user.id),
    username: user.username as string,
    full_name: user.full_name as string,
    role: user.role as UserRole,
  };

  const token = await signSessionToken(sessionUser);
  const res = NextResponse.json({
    ok: true,
    is_demo: false,
    user: sessionUser,
  });
  res.cookies.set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    path: '/',
    maxAge: 7 * 24 * 60 * 60,
    secure: process.env.NODE_ENV === 'production',
  });
  return res;
}
