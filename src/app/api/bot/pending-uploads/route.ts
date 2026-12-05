import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSupabaseAdmin } from '@/lib/supabase';

export async function GET(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, is_demo: true, uploads: [] });
  }

  const status = req.nextUrl.searchParams.get('status') || 'pending_agent';
  const includeImage = req.nextUrl.searchParams.get('include_image') !== '0';
  const requestedLimit = Number(req.nextUrl.searchParams.get('limit') || 0);
  // Batasi maksimal 5 baris saat menyertakan base64 file_data_url agar tidak melewati limit 4.5 MB Vercel
  const safeLimit = includeImage
    ? Math.min(5, Math.max(1, requestedLimit || 5))
    : Math.min(50, Math.max(1, requestedLimit || 20));

  const selectCols = includeImage
    ? '*'
    : 'id, doc_type, file_name, notes, ai_status, ai_extracted_json, uploaded_by, created_at';

  const { data, error } = await supabase
    .from('document_uploads')
    .select(selectCols)
    .eq('ai_status', status)
    .order('created_at', { ascending: true })
    .limit(safeLimit);

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    total: (data ?? []).length,
    uploads: data ?? [],
  });
}

export async function POST(req: NextRequest) {
  const authError = verifyBotApiKey(req);
  if (authError) return authError;

  let body: {
    id?: number;
    ai_status?: 'processed' | 'failed';
    ai_extracted_json?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  if (!body.id) {
    return NextResponse.json({ ok: false, error: 'id upload wajib diisi.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, is_demo: true });
  }

  const allowedStatuses = new Set(['processed', 'failed', 'pending_agent']);
  const nextStatus = body.ai_status || 'processed';
  if (!allowedStatuses.has(nextStatus)) {
    return NextResponse.json(
      { ok: false, error: 'ai_status tidak valid (harus processed, failed, atau pending_agent).' },
      { status: 400 }
    );
  }

  const { error } = await supabase
    .from('document_uploads')
    .update({
      ai_status: nextStatus,
      ai_extracted_json: body.ai_extracted_json ?? null,
    })
    .eq('id', body.id);

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({
    ok: true,
    message: `Dokumen foto #${body.id} ditandai ${body.ai_status || 'processed'}.`,
  });
}
