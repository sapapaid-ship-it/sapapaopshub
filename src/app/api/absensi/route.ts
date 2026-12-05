import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { getTodayDateWIB } from '@/lib/format';

export async function GET() {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs', 'admin_keuangan'], 'absensi');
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

  if (auth.user.role !== 'owner') {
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
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs', 'admin_keuangan'], 'absensi');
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

  if (!body.selfie_data_url) {
    return NextResponse.json(
      { ok: false, error: 'Foto selfie wajib diambil / diupload untuk absensi.' },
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

  const { error } = await supabase.from('attendances').insert({
    user_id: auth.user.id,
    employee_name: employeeName,
    role: auth.user.role,
    attendance_date: getTodayDateWIB(),
    check_in_at: new Date().toISOString(),
    shift_status: body.shift_status || 'hadir',
    selfie_data_url: body.selfie_data_url,
    location_note: body.location_note || null,
    notes: body.notes || null,
  });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    message: `Absensi masuk ${employeeName} dengan foto selfie berhasil disimpan!`,
  });
}

export async function PATCH(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs', 'admin_keuangan'], 'absensi');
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

  // Cegah IDOR: karyawan non-owner hanya boleh check-out absensinya sendiri
  let updQuery = supabase
    .from('attendances')
    .update({ check_out_at: new Date().toISOString() })
    .eq('id', body.id);
  if (auth.user.role !== 'owner') {
    updQuery = updQuery.eq('employee_name', auth.user.full_name);
  }

  const { data: updatedRows, error } = await updQuery.select('id');

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }
  if (!updatedRows || updatedRows.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Data absensi tidak ditemukan atau bukan milik akun Anda.' },
      { status: 403 }
    );
  }

  return NextResponse.json({
    ok: true,
    message: 'Absensi pulang (Check-Out) berhasil dicatat.',
  });
}
