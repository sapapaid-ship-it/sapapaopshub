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
import { type MarketplaceStoreRecord } from '@/lib/marketplace-connectors';
import { syncShopeeFinanceSettlements } from '@/lib/shopee-order-sync';
import { syncTikTokFinanceSettlements } from '@/lib/tiktok-order-sync';
import { invalidatePersistentPrefix } from '@/lib/persistent-cache';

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

  const startedAt = Date.now();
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

  // Catch-up juga bila ada hari sebelumnya (maks 2 hari ke belakang) yang sempat terlewat
  const caughtUp = await ensureRecentMissingDailyShippedReports(supabase, 2).catch(() => []);

  // Pembersihan otomatis log webhook/stock_push > 7 hari & log sync lama > 30 hari agar DB tetap ramping & cepat
  let prunedSyncLogs = 0;
  try {
    const cutoff7d = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const cutoff30d = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const [r1, r2] = await Promise.all([
      supabase
        .from('marketplace_sync_logs')
        .delete({ count: 'exact' })
        .in('sync_type', ['webhook', 'stock_push'])
        .lt('created_at', cutoff7d),
      supabase
        .from('marketplace_sync_logs')
        .delete({ count: 'exact' })
        .lt('created_at', cutoff30d),
    ]);
    prunedSyncLogs = Number(r1.count || 0) + Number(r2.count || 0);
  } catch {
    // non-fatal
  }

  // Sinkronisasi cepat status cair + rincian biaya AKTUAL (Shopee Escrow & TikTok Finance v202501)
  // agar biaya admin/marketplace, Neraca, & estimasi "Uang di Jalan" SELALU aktual otomatis setiap malam!
  let quickSettledSynced = { shopee: 0, tiktok: 0, shopee_fees_upgraded: 0, tiktok_fees_upgraded: 0 };
  try {
    if (Date.now() - startedAt < 22_000) {
      const { data: connStores } = await supabase
        .from('marketplace_stores')
        .select('*')
        .eq('status', 'connected')
        .in('channel', ['shopee', 'tiktok']);
      for (const rawStore of (connStores ?? []) as MarketplaceStoreRecord[]) {
        if (Date.now() - startedAt > 26_000) break;
        if (rawStore.channel === 'shopee') {
          // syncShopeeFinanceSettlements sekaligus menarik get_escrow_list 14h (mark settled) + upgrade 80 order Escrow aktual
          const shFin = await syncShopeeFinanceSettlements(supabase, rawStore, 80);
          if (shFin.ok) {
            quickSettledSynced.shopee += shFin.orders_settled_updated;
            quickSettledSynced.shopee_fees_upgraded += shFin.orders_settled_updated;
          }
        } else if (rawStore.channel === 'tiktok') {
          // syncTikTokFinanceSettlements menarik 4 statement terakhir -> upgrade biaya aktual + mark settled + sync GMV Max Ads
          const ttFin = await syncTikTokFinanceSettlements(supabase, rawStore, 4);
          if (ttFin.ok) {
            quickSettledSynced.tiktok += ttFin.orders_settled_updated;
            quickSettledSynced.tiktok_fees_upgraded += ttFin.orders_settled_updated;
          }
        }
      }
      if (quickSettledSynced.shopee > 0 || quickSettledSynced.tiktok > 0) {
        await Promise.all([
          invalidatePersistentPrefix(supabase, 'in-transit:'),
          invalidatePersistentPrefix(supabase, 'dashboard:'),
          invalidatePersistentPrefix(supabase, 'biaya:'),
          invalidatePersistentPrefix(supabase, 'keuangan:'),
        ]);
      }
    }
  } catch {
    // non-fatal
  }

  // Jalankan Auto-Backup ke Google Sheets & Google Drive bila diaktifkan Owner di /integrasi,
  // dengan anggaran waktu ketat (aman di bawah 60s Vercel maxDuration agar tidak pernah timeout crash!)
  let googleBackupResult: { ok: boolean; message: string } | null = null;
  try {
    const bkCfg = await loadGoogleBackupConfig(supabase);
    if (bkCfg.auto_cron_enabled && isValidGoogleAppsScriptUrl(bkCfg.apps_script_webhook_url)) {
      const remainingBudgetMs = 49_000 - (Date.now() - startedAt);
      if (remainingBudgetMs >= 15_000) {
        const bkRes = await pushBackupToGoogleAppsScript(supabase, {
          origin: req.nextUrl.origin,
          triggerSource: 'cron_midnight',
          triggeredBy: 'Auto Cron 00:00 WIB',
          maxTotalMs: remainingBudgetMs,
        });
        googleBackupResult = { ok: bkRes.ok, message: bkRes.message };
      } else {
        googleBackupResult = {
          ok: false,
          message: 'Auto-backup dilewati sementara karena sisa waktu eksekusi cron < 15 detik.',
        };
      }
    }
  } catch {
    googleBackupResult = { ok: false, message: 'Auto-backup Google gagal dijalankan.' };
  }

  return NextResponse.json({
    ok: true,
    report_date: snapshot.report_date,
    summary: snapshot.summary,
    caught_up_dates: caughtUp,
    pruned_sync_logs: prunedSyncLogs,
    quick_settled_synced: quickSettledSynced,
    google_backup: googleBackupResult,
    elapsed_ms: Date.now() - startedAt,
    generated_at: snapshot.generated_at,
  });
}
