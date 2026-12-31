import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import {
  ALL_PERMISSIONS,
  DEFAULT_ROLES,
  getAllRoles,
  invalidateRolesCache,
  PERMISSION_CATALOG,
  sanitizePermissions,
} from '@/lib/permissions';
import { getSupabaseAdmin } from '@/lib/supabase';

function slugifyRole(name: string): string {
  return name
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 32);
}

export async function GET() {
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;

  const roles = await getAllRoles();
  return NextResponse.json({
    ok: true,
    roles,
    catalog: PERMISSION_CATALOG,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    action?: string;
    label?: string;
    slug?: string;
    description?: string;
    permissions?: string[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  // Aksi 1-klik: Terapkan pembagian tugas standar sesuai kapasitas & kunci Laba/HPP khusus Owner
  if (body.action === 'apply_recommended_defaults') {
    const supabase = getSupabaseAdmin();
    if (!supabase) {
      return NextResponse.json({
        ok: true,
        is_demo: true,
        message: 'Mode Demo: Pembagian tugas standar sesuai kapasitas diterapkan.',
      });
    }
    const nowIso = new Date().toISOString();
    const rowsToUpsert = DEFAULT_ROLES.map((r) => ({
      slug: r.slug,
      label: r.label,
      description: r.description,
      permissions:
        r.slug === 'owner' || r.slug === 'viewer'
          ? [...ALL_PERMISSIONS]
          : sanitizePermissions(r.permissions, false),
      is_system: r.is_system,
      updated_at: nowIso,
    }));
    const { error } = await supabase
      .from('app_roles')
      .upsert(rowsToUpsert, { onConflict: 'slug' });
    if (error) {
      return NextResponse.json(
        { ok: false, error: error.message },
        { status: 500 }
      );
    }
    invalidateRolesCache();
    await logActivity(auth.user, {
      module: 'roles',
      action: 'apply_recommended_defaults',
      target_id: 'all_roles',
      summary: `Terapkan pembagian tugas standar sesuai kapasitas (${rowsToUpsert.length} role, Laba/HPP terkunci khusus Owner)`,
      metadata: { roles: rowsToUpsert.map((r) => r.slug) },
    });
    return NextResponse.json({
      ok: true,
      updated_count: rowsToUpsert.length,
      message: `Pembagian tugas standar (${rowsToUpsert.length} role sesuai kapasitas) berhasil diterapkan. Semua fitur Laba/HPP/Biaya terkunci khusus Owner.`,
    });
  }

  const label = String(body.label || '').trim();
  const slug = slugifyRole(body.slug || label);
  const description = String(body.description || '').trim();
  const permissions = sanitizePermissions(body.permissions);

  if (!label || !slug) {
    return NextResponse.json(
      { ok: false, error: 'Nama role wajib diisi.' },
      { status: 400 }
    );
  }
  if (slug === 'owner') {
    return NextResponse.json(
      { ok: false, error: 'Slug "owner" sudah digunakan oleh sistem.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: `Mode Demo: Role "${label}" dibuat.`,
    });
  }

  const { error } = await supabase.from('app_roles').insert({
    slug,
    label,
    description: description || null,
    permissions,
    is_system: false,
  });

  if (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error.message.includes('duplicate')
          ? `Role dengan kode "${slug}" sudah ada.`
          : error.message,
      },
      { status: 400 }
    );
  }

  invalidateRolesCache();
  await logActivity(auth.user, {
    module: 'roles',
    action: 'create_role',
    target_id: slug,
    summary: `Buat role baru "${label}" (${permissions.length} hak akses)`,
    metadata: { slug, permissions },
  });

  return NextResponse.json({
    ok: true,
    slug,
    message: `Role baru "${label}" (${permissions.length} hak akses) berhasil dibuat!`,
  });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    slug?: string;
    label?: string;
    description?: string;
    permissions?: string[];
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Payload JSON tidak valid.' },
      { status: 400 }
    );
  }

  const slug = String(body.slug || '').trim().toLowerCase();
  if (!slug) {
    return NextResponse.json(
      { ok: false, error: 'slug role wajib diisi.' },
      { status: 400 }
    );
  }

  if (slug === 'owner') {
    return NextResponse.json(
      {
        ok: false,
        error: 'Hak akses Owner selalu penuh dan tidak dapat dibatasi.',
      },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Hak akses role diperbarui.',
    });
  }

  const updates: Record<string, unknown> = {
    updated_at: new Date().toISOString(),
  };
  if (body.label !== undefined && String(body.label).trim()) {
    updates.label = String(body.label).trim();
  }
  if (body.description !== undefined) {
    updates.description = String(body.description).trim();
  }
  if (body.permissions !== undefined) {
    updates.permissions = sanitizePermissions(body.permissions, false, slug === 'viewer');
  }

  const { error } = await supabase
    .from('app_roles')
    .update(updates)
    .eq('slug', slug);

  if (error) {
    return NextResponse.json(
      { ok: false, error: error.message },
      { status: 500 }
    );
  }

  invalidateRolesCache();
  await logActivity(auth.user, {
    module: 'roles',
    action: 'update_role',
    target_id: slug,
    summary: `Ubah hak akses role "${updates.label || slug}"`,
    metadata: { slug, permissions: updates.permissions },
  });
  return NextResponse.json({
    ok: true,
    message: `Hak akses role "${updates.label || slug}" berhasil disimpan!`,
    all_permissions_count: ALL_PERMISSIONS.length,
  });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  const slug = (req.nextUrl.searchParams.get('slug') || '').trim().toLowerCase();
  if (!slug) {
    return NextResponse.json(
      { ok: false, error: 'Parameter slug wajib diisi.' },
      { status: 400 }
    );
  }
  if (slug === 'owner' || slug === 'admin_gudang' || slug === 'admin_cs' || slug === 'viewer') {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Role bawaan sistem tidak dapat dihapus (namun hak aksesnya bebas diubah).',
      },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, is_demo: true });
  }

  // Pastikan tidak ada user aktif yang memakai role ini
  const { data: assignedUsers } = await supabase
    .from('app_users')
    .select('id')
    .eq('role', slug)
    .limit(1);

  if (assignedUsers && assignedUsers.length > 0) {
    return NextResponse.json(
      {
        ok: false,
        error:
          'Role ini masih dipakai oleh anggota tim. Pindahkan role user tersebut terlebih dahulu sebelum menghapus.',
      },
      { status: 400 }
    );
  }

  const { error } = await supabase.from('app_roles').delete().eq('slug', slug);
  if (error) {
    return NextResponse.json(
      { ok: false, error: error.message },
      { status: 500 }
    );
  }

  invalidateRolesCache();
  return NextResponse.json({
    ok: true,
    message: `Role "${slug}" berhasil dihapus.`,
  });
}
