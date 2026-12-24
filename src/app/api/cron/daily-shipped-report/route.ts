import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { getTodayDateWIB } from '@/lib/format';
import {
  generateAndSaveDailyShippedReport,
  isValidYmd,
  shiftWibDateYmd,
} from '@/lib/daily-shipped-report';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

/**
 * Vercel Cron — dijadwalkan otomatis setiap pukul 00:00 WIB (17:00 UTC) di vercel.json.
 * Menghasilkan & menyimpan permanen Daily Report untuk hari WIB yang baru saja berakhir (H-1).
 */
export async function GET(req: NextRequest) {
  const isVercelCron = req.headers.get('x-vercel-cron') === '1';
  const authHeader = req.headers.get('authorization') || '';
  const cronSecret = (process.env.CRON_SECRET || process.env.BOT_API_SECRET || '').trim();
  const hasValidBearer = Boolean(cronSecret && authHeader === `Bearer ${cronSecret}`);

  if (!isVercelCron && !hasValidBearer) {
    return NextResponse.json(
      { ok: false, error: 'Unauthorized cron trigger.' },
      { status: 401 }
    );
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

  return NextResponse.json({
    ok: true,
    report_date: snapshot.report_date,
    summary: snapshot.summary,
    generated_at: snapshot.generated_at,
  });
}
