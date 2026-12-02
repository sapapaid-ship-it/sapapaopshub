import { NextResponse } from 'next/server';
import { getSessionUser } from '@/lib/auth';
import { isSupabaseConfigured } from '@/lib/supabase';

export async function GET() {
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json(
      { ok: false, is_demo: !isSupabaseConfigured(), user: null },
      { status: 401 }
    );
  }
  return NextResponse.json({
    ok: true,
    is_demo: !isSupabaseConfigured(),
    user,
  });
}
