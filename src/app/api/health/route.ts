import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';

/**
 * Lightweight health-check & Supabase keep-alive endpoint (dipanggil harian oleh Vercel Cron
 * agar project Supabase Free Tier tidak otomatis pause / hibernasi Error 526).
 */
export async function GET() {
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      db: 'demo',
      timestamp: new Date().toISOString(),
    });
  }

  const startedAt = Date.now();
  const { error } = await supabase.from('app_users').select('id').limit(1);
  const latencyMs = Date.now() - startedAt;

  if (error) {
    const rawMsg = String(error.message || '');
    const isHibernating =
      rawMsg.includes('526') ||
      rawMsg.includes('hibernation-pool') ||
      rawMsg.includes('<!DOCTYPE html>');
    return NextResponse.json(
      {
        ok: false,
        db: isHibernating ? 'hibernating' : 'error',
        latency_ms: latencyMs,
        error: isHibernating
          ? 'Project Supabase sedang mode pause/hibernasi. Buka Supabase Dashboard dan klik Restore project.'
          : rawMsg.slice(0, 200),
        timestamp: new Date().toISOString(),
      },
      { status: 503 }
    );
  }

  return NextResponse.json({
    ok: true,
    db: 'active',
    latency_ms: latencyMs,
    timestamp: new Date().toISOString(),
  });
}
