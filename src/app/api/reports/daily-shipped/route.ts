import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { getTodayDateWIB } from '@/lib/format';
import {
  ensureRecentMissingDailyShippedReports,
  generateAndSaveDailyShippedReport,
  isValidYmd,
  loadDailyShippedReportByDate,
  loadDailyShippedReportIndex,
} from '@/lib/daily-shipped-report';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requirePermission('resi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      today: getTodayDateWIB(),
      history: [],
      report: null,
    });
  }

  const today = getTodayDateWIB();
  const requestedDate = (req.nextUrl.searchParams.get('date') || '').trim();
  // Auto-catchup hari kemarin (maks 7 hari ke belakang) bila cron 00:00 WIB sempat terlewat (skip untuk viewer read-only)
  if (auth.user.role !== 'viewer') {
    await ensureRecentMissingDailyShippedReports(supabase, 7).catch(() => {});
  }
  const history = await loadDailyShippedReportIndex(supabase);

  const targetDate = isValidYmd(requestedDate)
    ? requestedDate
    : history[0]?.report_date || today;

  const report = await loadDailyShippedReportByDate(supabase, targetDate);

  return NextResponse.json(
    {
      ok: true,
      is_demo: false,
      today,
      selected_date: targetDate,
      history,
      report,
    },
    { headers: { 'Cache-Control': 'private, no-store', Vary: 'Cookie' } }
  );
}

export async function POST(req: NextRequest) {
  const auth = await requirePermission('resi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json(
      { ok: false, error: 'Database belum terhubung.' },
      { status: 503 }
    );
  }

  const body = (await req.json().catch(() => ({}))) as { date?: string };
  const targetDate = isValidYmd(body.date) ? body.date.trim() : getTodayDateWIB();

  const snapshot = await generateAndSaveDailyShippedReport(supabase, {
    reportDate: targetDate,
    generatedBy: auth.user.full_name || auth.user.username || 'Tim Operasional',
    triggerSource: 'manual',
  });

  await logActivity(auth.user, {
    module: 'resi',
    action: 'generate_daily_shipped_report',
    target_id: targetDate,
    summary: `Generate Daily Report Pengiriman (${targetDate}): ${snapshot.summary.total_packages} paket / ${snapshot.summary.total_pcs} pcs (${snapshot.summary.total_unique_items} item variasi)`,
  });

  const history = await loadDailyShippedReportIndex(supabase);

  return NextResponse.json({
    ok: true,
    message: `Daily Report tanggal ${targetDate} berhasil dibuat & disimpan ke riwayat (${snapshot.summary.total_packages} paket · ${snapshot.summary.total_pcs} pcs).`,
    report: snapshot,
    history,
  });
}
