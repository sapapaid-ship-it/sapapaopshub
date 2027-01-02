import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { getSessionUser } from '@/lib/auth';
import {
  isValidGoogleAppsScriptUrl,
  loadGoogleBackupConfig,
  pushBackupToGoogleAppsScript,
} from '@/lib/google-backup';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

function safeEquals(a: string, b: string): boolean {
  if (!a || !b) return false;
  const bufA = Buffer.from(a, 'utf8');
  const bufB = Buffer.from(b, 'utf8');
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

/**
 * Vercel Cron khusus Auto-Backup Google Sheets (9 Tab) & Arsip Google Drive (.xlsx + .json).
 * Dijadwalkan pukul 01:00 WIB (18:00 UTC) — terpisah dari cron Daily Report & Escrow Sync (00:00 WIB)
 * agar mendapatkan jatah penuh 60 detik tanpa pernah ter-skip, sekaligus menjaga Supabase aktif setiap hari.
 * Wajib Bearer CRON_SECRET (timing-safe) atau sesi Owner terverifikasi.
 */
export async function GET(req: NextRequest) {
  const authHeader = (req.headers.get('authorization') || '').trim();
  const cronSecret = (process.env.CRON_SECRET || process.env.BOT_API_SECRET || '').trim();
  const hasValidBearer = Boolean(cronSecret && safeEquals(authHeader, `Bearer ${cronSecret}`));

  let triggeredBy = 'Auto Cron 01:00 WIB';
  let triggerSource: 'cron_midnight' | 'manual' = 'cron_midnight';

  if (!hasValidBearer) {
    const user = await getSessionUser();
    if (!user || user.role !== 'owner') {
      return NextResponse.json(
        { ok: false, error: 'Unauthorized cron trigger.' },
        { status: 401 }
      );
    }
    triggeredBy = user.full_name || user.username || 'Owner';
    triggerSource = 'manual';
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: 'Database belum terhubung.' },
      { status: 503 }
    );
  }

  const startedAt = Date.now();
  const forceRun = req.nextUrl.searchParams.get('force') === '1';

  // Query config ke Supabase sekaligus berfungsi sebagai keep-alive harian project Supabase
  const bkCfg = await loadGoogleBackupConfig(supabase);

  if (!bkCfg.auto_cron_enabled && !forceRun) {
    return NextResponse.json({
      ok: true,
      db: 'active',
      skipped: true,
      reason: 'Auto-backup Google Sheets & Drive sedang nonaktif di /integrasi.',
      elapsed_ms: Date.now() - startedAt,
      timestamp: new Date().toISOString(),
    });
  }

  if (!isValidGoogleAppsScriptUrl(bkCfg.apps_script_webhook_url)) {
    return NextResponse.json({
      ok: true,
      db: 'active',
      skipped: true,
      reason: 'URL Google Apps Script Web App belum dikonfigurasi.',
      elapsed_ms: Date.now() - startedAt,
      timestamp: new Date().toISOString(),
    });
  }

  const result = await pushBackupToGoogleAppsScript(supabase, {
    origin: req.nextUrl.origin,
    triggerSource,
    triggeredBy,
    maxTotalMs: 52_000,
  });

  return NextResponse.json(
    {
      ok: result.ok,
      db: 'active',
      skipped: false,
      message: result.message,
      drive_file_url: result.drive_file_url ?? null,
      last_backup_at: result.config.last_backup_at,
      elapsed_ms: Date.now() - startedAt,
      timestamp: new Date().toISOString(),
    },
    { status: result.ok ? 200 : 500 }
  );
}
