import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { UploadDataType } from '@/lib/types';

export async function GET() {
  const auth = await requireRole(['owner', 'viewer', 'admin_gudang', 'admin_cs'], 'upload');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      uploads: [],
    });
  }

  const [docRes, keyRes] = await Promise.all([
    supabase
      .from('document_uploads')
      .select('*')
      .order('created_at', { ascending: false })
      .limit(40),
    supabase
      .from('app_settings')
      .select('value')
      .eq('key', 'GEMINI_API_KEY')
      .maybeSingle(),
  ]);

  if (docRes.error) {
    return NextResponse.json(
      {
        ok: false,
        error: docRes.error.message.includes('document_uploads')
          ? 'Tabel document_uploads belum dibuat di Supabase. Jalankan migration_ops_v2.sql di SQL Editor.'
          : docRes.error.message,
      },
      { status: 500 }
    );
  }

  const geminiConfigured = Boolean(
    (keyRes.data?.value && String(keyRes.data.value).trim()) ||
      (process.env.GEMINI_API_KEY || '').trim()
  );

  return NextResponse.json({
    ok: true,
    is_demo: false,
    gemini_configured: geminiConfigured,
    is_owner: auth.user.role === 'owner',
    uploads: docRes.data ?? [],
  });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang'], 'upload');
  if (auth.errorResponse) return auth.errorResponse;

  const id = Number(req.nextUrl.searchParams.get('id') || 0);
  if (!id) {
    return NextResponse.json({ ok: false, error: 'id foto wajib diisi.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, is_demo: true, message: 'Mode Demo: Foto dihapus.' });
  }

  const { error } = await supabase.from('document_uploads').delete().eq('id', id);
  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, message: `Foto #${id} berhasil dihapus.` });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs'], 'upload');
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    upload_type?: UploadDataType;
    channel?: string;
    file_name?: string;
    file_data_url?: string;
    notes?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  if (!body.file_data_url || !body.upload_type) {
    return NextResponse.json(
      { ok: false, error: 'Foto dokumen dan jenis data wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Foto dokumen tersimpan di antrean Agent.',
    });
  }

  const { data, error } = await supabase
    .from('document_uploads')
    .insert({
      upload_type: body.upload_type,
      channel: body.channel || 'shopee',
      file_name: body.file_name || `foto-${Date.now()}.jpg`,
      file_data_url: body.file_data_url,
      notes: body.notes || null,
      ai_status: 'pending_agent',
      uploaded_by: auth.user.full_name,
    })
    .select('id')
    .single();

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    id: data?.id,
    message:
      'Foto berhasil diupload & masuk antrean olahan Agent (GET /api/bot/pending-uploads)!',
  });
}
