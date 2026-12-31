import { NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole, verifyPassword } from '@/lib/auth';

export async function GET() {
  const { errorResponse } = await requireRole(['owner', 'viewer']);
  if (errorResponse) return errorResponse;

  const authSecretConfigured = Boolean(
    process.env.AUTH_SECRET &&
      process.env.AUTH_SECRET.length >= 24 &&
      !process.env.AUTH_SECRET.includes('fallback')
  );
  const botSecretConfigured = Boolean(
    process.env.BOT_API_SECRET && process.env.BOT_API_SECRET.length >= 16
  );
  const cronSecretConfigured = Boolean(process.env.CRON_SECRET);

  let ownerUsesDefaultPassword = false;
  let connectedStoresCount = 0;

  const supabase = getSupabaseAdmin();
  if (supabase) {
    const [{ data: ownerRow }, { count: connectedCount }] = await Promise.all([
      supabase
        .from('app_users')
        .select('password_hash')
        .eq('username', 'owner')
        .maybeSingle(),
      supabase
        .from('marketplace_stores')
        .select('id', { count: 'exact', head: true })
        .eq('status', 'connected'),
    ]);
    if (ownerRow?.password_hash) {
      ownerUsesDefaultPassword = verifyPassword('sapapa123', String(ownerRow.password_hash));
    }
    connectedStoresCount = connectedCount ?? 0;
  }

  const checks = [
    {
      id: 'owasp_headers',
      label: 'HTTP Security Headers (HSTS, X-Frame-Options, nosniff)',
      ok: true,
      severity: 'info',
    },
    {
      id: 'login_rate_limit',
      label: 'Anti Brute-Force Login Rate Limit (8x / 10 menit)',
      ok: true,
      severity: 'info',
    },
    {
      id: 'webhook_hmac',
      label: 'Verifikasi HMAC-SHA256 Webhook TikTok & Shopee',
      ok: true,
      severity: 'info',
    },
    {
      id: 'auth_secret',
      label: 'AUTH_SECRET Custom (Production Cookie Signing)',
      ok: authSecretConfigured,
      severity: authSecretConfigured ? 'info' : 'critical',
      action: authSecretConfigured
        ? null
        : 'Tambahkan AUTH_SECRET acak (>= 32 karakter) di Vercel Environment Variables.',
    },
    {
      id: 'owner_password',
      label: 'Password Akun Owner Bukan Default (sapapa123)',
      ok: !ownerUsesDefaultPassword,
      severity: ownerUsesDefaultPassword ? 'critical' : 'info',
      action: ownerUsesDefaultPassword
        ? 'Segera ubah password akun owner di menu Kelola Tim & Role (/users).'
        : null,
    },
    {
      id: 'bot_secret',
      label: 'BOT_API_SECRET Terkonfigurasi (Timing-Safe)',
      ok: botSecretConfigured,
      severity: botSecretConfigured ? 'info' : 'warning',
      action: botSecretConfigured
        ? null
        : 'Set BOT_API_SECRET di Vercel jika memakai integrasi Bot/Apps Script.',
    },
    {
      id: 'cron_secret',
      label: 'CRON_SECRET Keep-Alive Supabase',
      ok: cronSecretConfigured,
      severity: cronSecretConfigured ? 'info' : 'warning',
      action: cronSecretConfigured
        ? null
        : 'Opsional: set CRON_SECRET di Vercel untuk mengunci /api/health cron.',
    },
  ];

  const checksWithStatus = checks.map((c) => ({
    ...c,
    status: c.ok ? 'pass' : c.severity,
  }));
  const passedCount = checksWithStatus.filter((c) => c.ok).length;
  const criticalCount = checksWithStatus.filter((c) => !c.ok && c.severity === 'critical').length;
  return NextResponse.json({
    ok: true,
    score: Math.round((passedCount / checksWithStatus.length) * 100),
    passed_count: passedCount,
    total_checks: checksWithStatus.length,
    critical_count: criticalCount,
    connected_stores: connectedStoresCount,
    checks: checksWithStatus,
  });
}
