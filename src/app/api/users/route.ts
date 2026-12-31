import { NextRequest, NextResponse } from 'next/server';
import { hashPassword, requireRole } from '@/lib/auth';
import { invalidateServerCache } from '@/lib/server-ttl-cache';
import { logActivity } from '@/lib/activity-logger';
import { getAllRoles } from '@/lib/permissions';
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
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;

  const roles = await getAllRoles();
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      users: DEMO_USER_LIST,
      roles,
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
    roles,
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
    return NextResponse.json(
      { ok: false, error: 'Payload tidak valid.' },
      { status: 400 }
    );
  }

  const username = (body.username || '').trim().toLowerCase();
  const fullName = (body.full_name || '').trim();
  const password = body.password || '';
  const role = String(body.role || '').trim().toLowerCase();

  if (!username || !fullName || password.length < 8 || !role) {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Username, nama lengkap, role, dan password (min 8 karakter) wajib diisi.',
      },
      { status: 400 }
    );
  }

  if (role === 'owner' && auth.user.role !== 'owner') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Hanya Owner yang dapat membuat akun Owner.' },
      { status: 403 }
    );
  }

  const roles = await getAllRoles();
  if (!roles.some((r) => r.slug === role)) {
    return NextResponse.json(
      { ok: false, error: `Role "${role}" tidak ditemukan.` },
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

  await logActivity(auth.user, {
    module: 'users',
    action: 'create_user',
    target_id: username,
    summary: `Tambah anggota tim "${fullName}" (@${username}) dengan role ${role}`,
    metadata: { username, role },
  });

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
    full_name?: string;
    role?: UserRole;
    is_active?: boolean;
    new_password?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload tidak valid.' },
      { status: 400 }
    );
  }

  if (!body.id) {
    return NextResponse.json(
      { ok: false, error: 'id user wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Data user diperbarui.',
    });
  }

  const { data: targetUser, error: findErr } = await supabase
    .from('app_users')
    .select('id, username, role, is_active')
    .eq('id', body.id)
    .maybeSingle();

  if (findErr) {
    return NextResponse.json({ ok: false, error: findErr.message }, { status: 500 });
  }
  if (!targetUser) {
    return NextResponse.json({ ok: false, error: 'Akun user tidak ditemukan.' }, { status: 404 });
  }

  if (targetUser.role === 'owner' && auth.user.role !== 'owner') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Hanya Owner yang dapat mengubah akun Owner.' },
      { status: 403 }
    );
  }

  const updates: Record<string, unknown> = {};
  if (body.full_name && body.full_name.trim()) {
    updates.full_name = body.full_name.trim();
  }
  if (body.role) {
    const cleanRole = String(body.role).trim().toLowerCase();
    if (cleanRole === 'owner' && auth.user.role !== 'owner') {
      return NextResponse.json(
        { ok: false, error: 'Forbidden: Hanya Owner yang dapat menetapkan role Owner.' },
        { status: 403 }
      );
    }
    if (Number(body.id) === auth.user.id && cleanRole !== targetUser.role) {
      return NextResponse.json(
        { ok: false, error: 'Tidak dapat mengubah role akun Anda sendiri.' },
        { status: 400 }
      );
    }
    const roles = await getAllRoles();
    if (!roles.some((r) => r.slug === cleanRole)) {
      return NextResponse.json(
        { ok: false, error: `Role "${cleanRole}" tidak valid.` },
        { status: 400 }
      );
    }
    updates.role = cleanRole;
  }
  if (body.is_active !== undefined) {
    if (Number(body.id) === auth.user.id && body.is_active === false) {
      return NextResponse.json(
        { ok: false, error: 'Tidak dapat menonaktifkan akun yang sedang login.' },
        { status: 400 }
      );
    }
    updates.is_active = body.is_active;
  }
  if (body.new_password !== undefined && body.new_password !== '') {
    if (body.new_password.length < 8) {
      return NextResponse.json(
        { ok: false, error: 'Password baru minimal 8 karakter.' },
        { status: 400 }
      );
    }
    updates.password_hash = hashPassword(body.new_password);
  }

  if (Object.keys(updates).length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Tidak ada perubahan data yang dikirim.' },
      { status: 400 }
    );
  }

  // Cegah menonaktifkan atau menurunkan role Owner aktif terakhir
  const losingOwnerRole =
    targetUser.role === 'owner' &&
    targetUser.is_active &&
    ((updates.role && updates.role !== 'owner') || updates.is_active === false);
  if (losingOwnerRole) {
    const { count: activeOwnerCount } = await supabase
      .from('app_users')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'owner')
      .eq('is_active', true);
    if ((activeOwnerCount ?? 0) <= 1) {
      return NextResponse.json(
        {
          ok: false,
          error: 'Tidak dapat mengubah/menonaktifkan Owner aktif terakhir di sistem.',
        },
        { status: 400 }
      );
    }
  }

  const { error } = await supabase
    .from('app_users')
    .update(updates)
    .eq('id', body.id);

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
  invalidateServerCache(`auth:user:${body.id}`);

  await logActivity(auth.user, {
    module: 'users',
    action: 'update_user',
    target_id: String(body.id),
    summary: `Perbarui akun user #${body.id} (${Object.keys(updates).filter((k) => k !== 'password_hash').join(', ') || 'reset password'})`,
    metadata: { user_id: body.id, role: updates.role, is_active: updates.is_active },
  });

  return NextResponse.json({
    ok: true,
    message: 'Akun user berhasil diperbarui.',
  });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  const idParam = req.nextUrl.searchParams.get('id');
  const id = Number(idParam);
  if (!id) {
    return NextResponse.json(
      { ok: false, error: 'Parameter id user wajib diisi.' },
      { status: 400 }
    );
  }
  if (id === auth.user.id) {
    return NextResponse.json(
      { ok: false, error: 'Tidak dapat menghapus akun yang sedang login.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: true, is_demo: true });

  const { data: targetUser, error: findErr } = await supabase
    .from('app_users')
    .select('id, username, role, is_active')
    .eq('id', id)
    .maybeSingle();

  if (findErr) {
    return NextResponse.json({ ok: false, error: findErr.message }, { status: 500 });
  }
  if (!targetUser) {
    return NextResponse.json({ ok: false, error: 'Akun user tidak ditemukan.' }, { status: 404 });
  }
  if (targetUser.role === 'owner' && auth.user.role !== 'owner') {
    return NextResponse.json(
      { ok: false, error: 'Forbidden: Hanya Owner yang dapat menghapus akun Owner.' },
      { status: 403 }
    );
  }
  if (targetUser.role === 'owner' && targetUser.is_active) {
    const { count: activeOwnerCount } = await supabase
      .from('app_users')
      .select('id', { count: 'exact', head: true })
      .eq('role', 'owner')
      .eq('is_active', true);
    if ((activeOwnerCount ?? 0) <= 1) {
      return NextResponse.json(
        { ok: false, error: 'Tidak dapat menghapus Owner aktif terakhir di sistem.' },
        { status: 400 }
      );
    }
  }

  const { error } = await supabase.from('app_users').delete().eq('id', id);
  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
  invalidateServerCache(`auth:user:${id}`);

  return NextResponse.json({
    ok: true,
    message: 'Akun tim berhasil dihapus.',
  });
}
