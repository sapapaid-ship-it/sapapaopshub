import { NextRequest, NextResponse } from 'next/server';
import { timingSafeEqual } from 'crypto';
import { getSupabaseAdmin } from '@/lib/supabase';
import { getSessionUser } from '@/lib/auth';
import { getTodayDateWIB } from '@/lib/format';
import {
  ensureRecentMissingDailyShippedReports,
  generateAndSaveDailyShippedReport,
  isValidYmd,
  shiftWibDateYmd,
} from '@/lib/daily-shipped-report';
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
 * Vercel Cron — dijadwalkan otomatis setiap pukul 00:00 WIB (17:00 UTC) di vercel.json.
 * Menghasilkan & menyimpan permanen Daily Report untuk hari WIB yang baru saja berakhir (H-1).
 * Wajib Bearer CRON_SECRET (timing-safe) atau sesi Owner terverifikasi.
 */
export async function GET(req: NextRequest) {
  const authHeader = (req.headers.get('authorization') || '').trim();
  const cronSecret = (process.env.CRON_SECRET || process.env.BOT_API_SECRET || '').trim();
  const hasValidBearer = Boolean(cronSecret && safeEquals(authHeader, `Bearer ${cronSecret}`));

  if (!hasValidBearer) {
    const user = await getSessionUser();
    if (!user || user.role !== 'owner') {
      return NextResponse.json(
        { ok: false, error: 'Unauthorized cron trigger.' },
        { status: 401 }
      );
    }
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: 'Database belum terhubung.' },
      { status: 503 }
    );
  }

  const explicitDate = (req.nextUrl.searchParams.get('date') || '').trim();
  const todayWib = getTodayDateWIB();
  // Saat cron jalan tepat pukul 00:00 WIB (hari baru), hari yang baru selesai adalah kemarin WIB (H-1)
  const targetDate = isValidYmd(explicitDate)
    ? explicitDate
    : shiftWibDateYmd(todayWib, -1);

  const snapshot = await generateAndSaveDailyShippedReport(supabase, {
    reportDate: targetDate,
    generatedBy: 'Auto Cron 00:00 WIB',
    triggerSource: 'cron_midnight',
  });

  // Catch-up juga bila ada hari sebelumnya (maks 3 hari ke belakang) yang sempat terlewat
  const caughtUp = await ensureRecentMissingDailyShippedReports(supabase, 3).catch(() => []);

  // Jalankan Auto-Backup ke Google Sheets & Google Drive bila diaktifkan Owner di /integrasi
  let googleBackupResult: { ok: boolean; message: string } | null = null;
  try {
    const bkCfg = await loadGoogleBackupConfig(supabase);
    if (bkCfg.auto_cron_enabled && isValidGoogleAppsScriptUrl(bkCfg.apps_script_webhook_url)) {
      const bkRes = await pushBackupToGoogleAppsScript(supabase, {
        origin: req.nextUrl.origin,
        triggerSource: 'cron_midnight',
        triggeredBy: 'Auto Cron 00:00 WIB',
      });
      googleBackupResult = { ok: bkRes.ok, message: bkRes.message };
    }
  } catch {
    googleBackupResult = { ok: false, message: 'Auto-backup Google gagal dijalankan.' };
  }

  return NextResponse.json({
    ok: true,
    report_date: snapshot.report_date,
    summary: snapshot.summary,
    caught_up_dates: caughtUp,
    google_backup: googleBackupResult,
    generated_at: snapshot.generated_at,
  });
}
