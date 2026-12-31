import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';

function maskSecret(val: string): string {
  const s = val.trim();
  if (!s) return '';
  if (s.length <= 8) return '••••••••';
  return `${s.slice(0, 4)}••••••${s.slice(-4)}`;
}

export async function GET() {
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  let binderbyteDb = '';
  let geminiDb = '';

  if (supabase) {
    const { data } = await supabase
      .from('app_settings')
      .select('key, value')
      .in('key', ['BINDERBYTE_API_KEY', 'GEMINI_API_KEY']);

    for (const row of data ?? []) {
      if (row.key === 'BINDERBYTE_API_KEY') binderbyteDb = String(row.value || '');
      if (row.key === 'GEMINI_API_KEY') geminiDb = String(row.value || '');
    }
  }

  const binderbyteEffective = binderbyteDb || process.env.BINDERBYTE_API_KEY || '';
  const geminiEffective = geminiDb || process.env.GEMINI_API_KEY || '';

  return NextResponse.json({
    ok: true,
    binderbyte_configured: Boolean(binderbyteEffective),
    binderbyte_masked: maskSecret(binderbyteEffective),
    gemini_configured: Boolean(geminiEffective),
    gemini_masked: maskSecret(geminiEffective),
  });
}

export async function PUT(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;

  let body: {
    binderbyte_api_key?: string;
    gemini_api_key?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: API Key disimulasikan tersimpan.',
    });
  }

  const upserts: Array<{ key: string; value: string; updated_at: string }> = [];
  const now = new Date().toISOString();

  if (body.binderbyte_api_key !== undefined) {
    upserts.push({
      key: 'BINDERBYTE_API_KEY',
      value: body.binderbyte_api_key.trim(),
      updated_at: now,
    });
  }
  if (body.gemini_api_key !== undefined) {
    upserts.push({
      key: 'GEMINI_API_KEY',
      value: body.gemini_api_key.trim(),
      updated_at: now,
    });
  }

  if (upserts.length === 0) {
    return NextResponse.json(
      { ok: false, error: 'Tidak ada API key yang dikirim.' },
      { status: 400 }
    );
  }

  const { error } = await supabase
    .from('app_settings')
    .upsert(upserts, { onConflict: 'key' });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    message: 'Pengaturan API Key berhasil disimpan & langsung aktif!',
  });
}
