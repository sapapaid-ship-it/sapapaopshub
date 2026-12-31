import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { getTodayDateWIB } from '@/lib/format';
import { invalidateServerCache } from '@/lib/server-ttl-cache';

export async function GET() {
  const auth = await requireRole(['owner', 'viewer', 'admin_gudang', 'admin_cs', 'admin_keuangan', 'staff_packing', 'admin_toko'], 'absensi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      role: auth.user.role,
      user: auth.user,
      attendances: [],
    });
  }

  let query = supabase
    .from('attendances')
    .select('*')
    .order('attendance_date', { ascending: false })
    .order('check_in_at', { ascending: false })
    .limit(100);

  if (auth.user.role !== 'owner' && auth.user.role !== 'viewer') {
    query = query.eq('employee_name', auth.user.full_name);
  }

  const { data, error } = await query;
  if (error) {
    return NextResponse.json(
      {
        ok: false,
        error: error.message.includes('attendances')
          ? 'Tabel attendances belum dibuat di Supabase. Jalankan migration_ops_v2.sql di SQL Editor.'
          : error.message,
      },
      { status: 500 }
    );
  }

  return NextResponse.json({
    ok: true,
    is_demo: false,
    role: auth.user.role,
    user: auth.user,
    attendances: data ?? [],
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs', 'admin_keuangan', 'staff_packing', 'admin_toko'], 'absensi');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    employee_name?: string;
    shift_status?: string;
    selfie_data_url?: string;
    location_note?: string;
    notes?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const rawSelfie = String(body.selfie_data_url || '').trim();
  if (!/^data:image\/(jpeg|jpg|png|webp);base64,/i.test(rawSelfie) || rawSelfie.length > 1_500_000) {
    return NextResponse.json(
      { ok: false, error: 'Foto selfie wajib berupa gambar JPEG/PNG/WEBP valid (maks 1,5 MB).' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  const employeeName =
    auth.user.role === 'owner' && body.employee_name?.trim()
      ? body.employee_name.trim()
      : auth.user.full_name;

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: `Mode Demo: Absensi masuk ${employeeName} berhasil dicatat.`,
    });
  }

  const validStatuses = new Set(['hadir', 'terlambat', 'izin', 'sakit']);
  const shiftStatus = validStatuses.has(String(body.shift_status || 'hadir'))
    ? String(body.shift_status || 'hadir')
    : 'hadir';
  const todayWib = getTodayDateWIB();

  // Cegah double check-in pada tanggal WIB yang sama (agar payroll tidak menghitung 2 hari kerja!)
  const { data: existingToday } = await supabase
    .from('attendances')
    .select('id')
    .eq('employee_name', employeeName)
    .eq('attendance_date', todayWib)
    .limit(1);
  if (existingToday && existingToday.length > 0) {
    return NextResponse.json(
      { ok: false, error: `${employeeName} sudah tercatat absen masuk hari ini (${todayWib}).` },
      { status: 409 }
    );
  }

  // Jika Owner menginput atas nama karyawan lain, cocokkan user_id & role asli karyawan tersebut
  let targetUserId = auth.user.id;
  let targetRole: string = auth.user.role;
  if (auth.user.role === 'owner' && employeeName !== auth.user.full_name) {
    const { data: empUser } = await supabase
      .from('app_users')
      .select('id, role')
      .ilike('full_name', employeeName)
      .limit(1)
      .maybeSingle();
    if (empUser) {
      targetUserId = Number(empUser.id);
      targetRole = String(empUser.role || 'staff');
    }
  }

  const { error } = await supabase.from('attendances').insert({
    user_id: targetUserId,
    employee_name: employeeName,
    role: targetRole,
    attendance_date: todayWib,
    check_in_at: new Date().toISOString(),
    shift_status: shiftStatus,
    selfie_data_url: body.selfie_data_url,
    location_note: body.location_note || null,
    notes: body.notes || null,
  });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
  invalidateServerCache('payroll:');

  return NextResponse.json({
    ok: true,
    message: `Absensi masuk ${employeeName} dengan foto selfie berhasil disimpan!`,
  });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs', 'admin_keuangan', 'staff_packing', 'admin_toko'], 'absensi');
  if (auth.errorResponse) return auth.errorResponse;

  let body: { id?: number };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  if (!body.id) {
    return NextResponse.json({ ok: false, error: 'id absensi wajib diisi.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Absensi pulang dicatat.',
    });
  }

  // Cegah IDOR & cegah overwrite check_out_at yang sudah tercatat sebelumnya!
  let updQuery = supabase
    .from('attendances')
    .update({ check_out_at: new Date().toISOString() })
    .eq('id', body.id)
    .is('check_out_at', null);
  if (auth.user.role !== 'owner') {
    updQuery = updQuery.eq('employee_name', auth.user.full_name);
  }

  const { data: updatedRows, error } = await updQuery.select('id');

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
  if (!updatedRows || updatedRows.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Data absensi tidak ditemukan, sudah absen pulang, atau bukan milik akun Anda.' },
      { status: 409 }
    );
  }
  invalidateServerCache('payroll:');

  return NextResponse.json({
    ok: true,
    message: 'Absensi pulang (Check-Out) berhasil dicatat.',
  });
}
