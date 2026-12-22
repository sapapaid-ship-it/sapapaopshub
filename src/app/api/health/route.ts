import { NextRequest, NextResponse } from 'next/server';
import crypto from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabase';

function safeBearerEquals(headerValue: string, expectedSecret: string): boolean {
  const token = headerValue.startsWith('Bearer ') ? headerValue.slice(7).trim() : '';
  if (!token || !expectedSecret) return false;
  const a = Buffer.from(token);
  const b = Buffer.from(expectedSecret);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

/**
 * Lightweight health-check & Supabase keep-alive endpoint (dipanggil harian oleh Vercel Cron
 * agar project Supabase Free Tier tidak otomatis pause / hibernasi Error 526).
 * Jika dipanggil dengan `?cron=1` dan `CRON_SECRET` terkonfigurasi, wajib menyertakan header
 * `Authorization: Bearer <CRON_SECRET>`.
 */
export async function GET(req: NextRequest) {
  const isCronCall = req.nextUrl.searchParams.get('cron') === '1';
  const cronSecret = process.env.CRON_SECRET || '';
  if (isCronCall && cronSecret) {
    const authHeader = req.headers.get('authorization') || '';
    if (!safeBearerEquals(authHeader, cronSecret)) {
      return NextResponse.json(
        { ok: false, error: 'Unauthorized cron request.' },
        { status: 401 }
      );
    }
  }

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
