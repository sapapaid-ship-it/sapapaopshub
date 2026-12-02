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

  const { data, error } = await supabase
    .from('document_uploads')
    .select('*')
    .eq('ai_status', status)
    .order('created_at', { ascending: true })
    .limit(20);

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

  const { error } = await supabase
    .from('document_uploads')
    .update({
      ai_status: body.ai_status || 'processed',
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
