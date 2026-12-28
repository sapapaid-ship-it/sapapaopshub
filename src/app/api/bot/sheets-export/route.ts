import { NextRequest, NextResponse } from 'next/server';
import { verifyBotApiKey } from '@/lib/bot-auth';
import { getSessionUser } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { buildFullBackupPayload } from '@/lib/google-backup';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  // Izinkan akses via Owner session (dari Dashboard) ATAU x-api-key (dari Google Apps Script / Bot)
  const sessionUser = await getSessionUser();
  const isOwnerSession = sessionUser?.role === 'owner';

  if (!isOwnerSession) {
    const authError = verifyBotApiKey(req);
    if (authError) return authError;
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: 'Supabase belum dikonfigurasi.' },
      { status: 503 }
    );
  }

  const built = await buildFullBackupPayload(supabase, req.nextUrl.origin);
  if (!built.ok) {
    return NextResponse.json({ ok: false, error: built.error }, { status: 500 });
  }

  return NextResponse.json(built.payload, {
    headers: { 'Cache-Control': 'private, no-store' },
  });
}
