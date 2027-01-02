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
import { type MarketplaceStoreRecord } from '@/lib/marketplace-connectors';
import {
  syncShopeeAdsPerformance,
  syncShopeeFinanceSettlements,
} from '@/lib/shopee-order-sync';
import { syncTikTokFinanceSettlements } from '@/lib/tiktok-order-sync';
import { syncDailyExtraAdsSpend } from '@/lib/daily-extra-ads';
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

  // Pembersihan otomatis log webhook/stock_push > 3 hari & log sync lama > 30 hari agar DB tetap ramping & cepat
  let prunedSyncLogs = 0;
  try {
    const cutoff3d = new Date(Date.now() - 3 * 86_400_000).toISOString();
    const cutoff30d = new Date(Date.now() - 30 * 86_400_000).toISOString();
    const [r1, r2] = await Promise.all([
      supabase
        .from('marketplace_sync_logs')
        .delete({ count: 'exact' })
        .in('sync_type', ['webhook', 'stock_push'])
        .lt('created_at', cutoff3d),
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
  // + Shopee Ads API v2 Real-Time + Pelengkap Ads Harian TikTok SECARA PARALEL
  // agar biaya admin, Biaya Ads (+PPN 11%), Neraca, & Uang di Jalan SELALU aktual otomatis setiap malam tanpa timeout!
  const quickSettledSynced = {
    shopee: 0,
    tiktok: 0,
    shopee_fees_upgraded: 0,
    tiktok_fees_upgraded: 0,
    shopee_ads_rows: 0,
    tiktok_ads_rows: 0,
  };
  try {
    if (Date.now() - startedAt < 28_000) {
      const { data: connStores } = await supabase
        .from('marketplace_stores')
        .select('*')
        .eq('status', 'connected')
        .in('channel', ['shopee', 'tiktok']);
      const storesArr = (connStores ?? []) as MarketplaceStoreRecord[];
      const shopeeStores = storesArr.filter((s) => s.channel === 'shopee');
      const tiktokStores = storesArr.filter((s) => s.channel === 'tiktok');

      await Promise.allSettled([
        ...shopeeStores.map(async (rawStore) => {
          const [adsRes, shFin] = await Promise.all([
            syncShopeeAdsPerformance(supabase, rawStore, 7).catch(() => null),
            syncShopeeFinanceSettlements(supabase, rawStore, 45).catch(() => null),
          ]);
          if (adsRes?.ok) {
            quickSettledSynced.shopee_ads_rows += adsRes.rows_upserted;
          }
          if (shFin?.ok) {
            quickSettledSynced.shopee += shFin.orders_settled_updated;
            quickSettledSynced.shopee_fees_upgraded += shFin.orders_settled_updated;
          }
        }),
        ...tiktokStores.map(async (rawStore) => {
          const ttFin = await syncTikTokFinanceSettlements(supabase, rawStore, 3).catch(() => null);
          if (ttFin?.ok) {
            quickSettledSynced.tiktok += ttFin.orders_settled_updated;
            quickSettledSynced.tiktok_fees_upgraded += ttFin.orders_settled_updated;
            quickSettledSynced.tiktok_ads_rows += ttFin.ad_spend_rows_upserted;
          }
        }),
      ]);

      // Pastikan pelengkap Ads Harian TikTok (Target Harian - GMV Max) selalu ter-rekonsiliasi pasca sync statement
      const extraAdsRes = await syncDailyExtraAdsSpend(supabase, {
        storeName: tiktokStores[0]?.store_name || 'TikTok SAPAPA',
      }).catch(() => null);
      if (extraAdsRes?.ok) {
        quickSettledSynced.tiktok_ads_rows += extraAdsRes.upserted;
      }

      if (
        quickSettledSynced.shopee > 0 ||
        quickSettledSynced.tiktok > 0 ||
        quickSettledSynced.shopee_ads_rows > 0 ||
        quickSettledSynced.tiktok_ads_rows > 0
      ) {
        await Promise.all([
          invalidatePersistentPrefix(supabase, 'in-transit:'),
          invalidatePersistentPrefix(supabase, 'dashboard:'),
          invalidatePersistentPrefix(supabase, 'ads:'),
          invalidatePersistentPrefix(supabase, 'biaya:'),
          invalidatePersistentPrefix(supabase, 'keuangan:'),
        ]);
      }
    }
  } catch {
    // non-fatal
  }

  // Auto-Backup Google Sheets & Drive kini berjalan di cron khusus /api/cron/google-backup (01:00 WIB)
  // agar mendapat jatah penuh 60 detik dan tidak pernah ter-skip oleh proses Daily Report + Escrow Sync.
  return NextResponse.json({
    ok: true,
    report_date: snapshot.report_date,
    summary: snapshot.summary,
    caught_up_dates: caughtUp,
    pruned_sync_logs: prunedSyncLogs,
    quick_settled_synced: quickSettledSynced,
    elapsed_ms: Date.now() - startedAt,
    generated_at: snapshot.generated_at,
  });
}
