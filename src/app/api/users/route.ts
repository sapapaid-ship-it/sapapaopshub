import { NextRequest, NextResponse } from 'next/server';
import { hashPassword, requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { AppUserRow, UserRole } from '@/lib/types';

const DEMO_USER_LIST: AppUserRow[] = [
  {
    id: 1,
    username: 'owner',
    full_name: 'Owner Sapapa',
    role: 'owner',
    is_active: true,
    created_at: new Date().toISOString(),
  },
  {
    id: 2,
    username: 'gudang',
    full_name: 'Admin Gudang',
    role: 'admin_gudang',
    is_active: true,
    created_at: new Date().toISOString(),
  },
  {
    id: 3,
    username: 'cs',
    full_name: 'Admin CS',
    role: 'admin_cs',
    is_active: true,
    created_at: new Date().toISOString(),
  },
];

export async function GET() {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      users: DEMO_USER_LIST,
    });
  }

  const { data, error } = await supabase
    .from('app_users')
    .select('id, username, full_name, role, is_active, created_at')
    .order('id', { ascending: true });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    is_demo: false,
    users: data ?? [],
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    username?: string;
    full_name?: string;
    password?: string;
    role?: UserRole;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const username = (body.username || '').trim().toLowerCase();
  const fullName = (body.full_name || '').trim();
  const password = body.password || '';
  const role = body.role;

  if (!username || !fullName || password.length < 4 || !role) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Username, nama lengkap, role, dan password (min 4 karakter) wajib diisi.',
      },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: `Mode Demo: Akun "${username}" (${role}) disimulasikan.`,
    });
  }

  const { error } = await supabase.from('app_users').insert({
    username,
    full_name: fullName,
    password_hash: hashPassword(password),
    role,
    is_active: true,
  });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 400 });
  }

  return NextResponse.json({
    ok: true,
    message: `Akun "${username}" berhasil dibuat.`,
  });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    id?: number;
    role?: UserRole;
    is_active?: boolean;
    new_password?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  if (!body.id) {
    return NextResponse.json({ ok: false, error: 'id user wajib diisi.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Data user diperbarui.',
    });
  }

  const updates: Record<string, unknown> = {};
  if (body.role) updates.role = body.role;
  if (body.is_active !== undefined) updates.is_active = body.is_active;
  if (body.new_password && body.new_password.length >= 4) {
    updates.password_hash = hashPassword(body.new_password);
  }

  const { error } = await supabase
    .from('app_users')
    .update(updates)
    .eq('id', body.id);

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    message: 'Akun user berhasil diperbarui.',
  });
}
