import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { logActivity } from '@/lib/activity-logger';
import { invalidateServerCache } from '@/lib/server-ttl-cache';
import {
  ParsedSettlementItem,
  parseWeeklySettlementBuffer,
  SettlementCategory,
} from '@/lib/settlement-parser';

export const runtime = 'nodejs';
export const maxDuration = 60;

function chunkArray<T>(arr: T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < arr.length; i += size) {
    out.push(arr.slice(i, i + size));
  }
  return out;
}

const PRIORITY: Record<SettlementCategory, number> = {
  negative_alert: 5,
  negative_refund: 4,
  settled_paid: 3,
  cancelled_zero: 2,
  adjustment: 1,
  ads_payment: 0,
  withdrawal: 0,
};

function mapCategoryToSettlementStatus(cat: SettlementCategory): string {
  switch (cat) {
    case 'settled_paid':
      return 'settled';
    case 'cancelled_zero':
      return 'cancelled_zero';
    case 'negative_alert':
      return 'negative_alert';
    case 'negative_refund':
      return 'negative_refund';
    case 'adjustment':
      return 'adjustment';
    default:
      return 'unpaid';
  }
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_keuangan'], 'rekonsiliasi');
  if (auth.errorResponse) return auth.errorResponse;

  let formData: FormData;
  try {
    formData = await req.formData();
  } catch {
    return NextResponse.json(
      { ok: false, error: 'Gagal membaca form upload file.' },
      { status: 400 }
    );
  }

  const file = formData.get('file');
  const overrideStore = String(formData.get('store_name') ?? '').trim();
  const dryRun = String(formData.get('dry_run') ?? '') === '1';

  if (!(file instanceof File)) {
    return NextResponse.json(
      { ok: false, error: 'File Excel (.xlsx) wajib dilampirkan.' },
      { status: 400 }
    );
  }

  let parsed;
  try {
    const ab = await file.arrayBuffer();
    parsed = parseWeeklySettlementBuffer(
      Buffer.from(ab),
      file.name,
      overrideStore || undefined
    );
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Gagal mem-parsing file Excel penghasilan.',
      },
      { status: 400 }
    );
  }

  // Mode preview (dry_run=1)
  if (dryRun) {
    const alertItems = parsed.items.filter((it) => it.needs_action);
    const totalNegativeAlertAmount = alertItems.reduce(
      (s, it) => s + Number(it.settlement_amount || 0),
      0
    );
    return NextResponse.json({
      ok: true,
      dry_run: true,
      summary: {
        channel: parsed.channel,
        store_name: parsed.store_name,
        period_start: parsed.period_start,
        period_end: parsed.period_end,
        batch_key: parsed.batch_key,
        file_name: parsed.file_name,
        total_rows: parsed.total_rows,
        orders_settled_count: parsed.orders_settled_count,
        orders_cancelled_count: parsed.orders_cancelled_count,
        orders_negative_alert_count: parsed.orders_negative_alert_count,
        orders_negative_refund_count: parsed.orders_negative_refund_count,
        adjustments_count: parsed.adjustments_count,
        total_settled_amount: parsed.total_settled_amount,
        total_revenue_amount: parsed.total_revenue_amount,
        total_fee_amount: parsed.total_fee_amount,
        total_adjustment_amount: parsed.total_adjustment_amount,
        total_ads_amount: parsed.total_ads_amount,
        total_negative_alert_amount: Math.round(totalNegativeAlertAmount),
        ads_breakdown: parsed.ads_breakdown,
      },
      sample_alerts: alertItems.slice(0, 10),
    });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      summary: {
        channel: parsed.channel,
        store_name: parsed.store_name,
        period_start: parsed.period_start,
        period_end: parsed.period_end,
        total_rows: parsed.total_rows,
        orders_settled_count: parsed.orders_settled_count,
        orders_cancelled_count: parsed.orders_cancelled_count,
        orders_negative_alert_count: parsed.orders_negative_alert_count,
        orders_negative_refund_count: parsed.orders_negative_refund_count,
        adjustments_count: parsed.adjustments_count,
        total_settled_amount: parsed.total_settled_amount,
        total_ads_amount: parsed.total_ads_amount,
        ads_breakdown: parsed.ads_breakdown,
        orders_synced: 0,
        shipments_synced: 0,
      },
      message: 'Mode Demo: file berhasil dibaca.',
    });
  }

  try {
    // 1. Upsert batch header (anti-duplikat per channel + store + periode)
    const { data: batchRow, error: batchErr } = await supabase
      .from('settlement_batches')
      .upsert(
        {
          batch_key: parsed.batch_key,
          channel: parsed.channel,
          store_name: parsed.store_name,
          period_start: parsed.period_start,
          period_end: parsed.period_end,
          file_name: parsed.file_name,
          total_rows: parsed.total_rows,
          orders_settled_count: parsed.orders_settled_count,
          orders_cancelled_count: parsed.orders_cancelled_count,
          orders_negative_alert_count: parsed.orders_negative_alert_count,
          orders_negative_refund_count: parsed.orders_negative_refund_count,
          adjustments_count: parsed.adjustments_count,
          total_settled_amount: parsed.total_settled_amount,
          total_revenue_amount: parsed.total_revenue_amount,
          total_fee_amount: parsed.total_fee_amount,
          total_adjustment_amount: parsed.total_adjustment_amount,
          total_ads_amount: parsed.total_ads_amount,
          ads_breakdown: parsed.ads_breakdown,
          uploaded_by: auth.user.full_name,
          updated_at: new Date().toISOString(),
        },
        { onConflict: 'batch_key' }
      )
      .select('id')
      .single();

    if (batchErr || !batchRow) {
      throw new Error(
        batchErr?.message ||
          'Gagal menyimpan batch rekonsiliasi. Pastikan migration_weekly_settlement.sql sudah dijalankan di Supabase.'
      );
    }

    const batchId = String(batchRow.id);

    // Simpan status tindak lanjut (action_status / action_note) yang sudah dikerjakan tim agar TIDAK hilang saat re-upload batch minggu yang sama!
    const preservedActions = new Map<
      string,
      { action_status: string; action_note: string | null }
    >();
    const { data: oldItems } = await supabase
      .from('settlement_items')
      .select('order_no, category, action_status, action_note')
      .eq('batch_id', batchId)
      .neq('action_status', 'none')
      .neq('action_status', 'open');
    for (const oi of (oldItems ?? []) as Array<{
      order_no: string | null;
      category: string | null;
      action_status: string | null;
      action_note: string | null;
    }>) {
      if (oi.order_no && oi.action_status) {
        preservedActions.set(`${oi.order_no}|${oi.category || ''}`, {
          action_status: oi.action_status,
          action_note: oi.action_note ?? null,
        });
      }
    }

    // Hapus item lama jika re-upload batch minggu yang sama
    await supabase.from('settlement_items').delete().eq('batch_id', batchId);

    // 2. Kumpulkan semua order_no unik untuk dicocokkan dengan orders & shipments
    const uniqueOrderNos = Array.from(
      new Set(
        parsed.items
          .map((it) => it.order_no)
          .filter((x): x is string => Boolean(x))
      )
    );

    const existingOrderSet = new Set<string>();
    const existingShipmentSet = new Set<string>();

    for (const chunk of chunkArray(uniqueOrderNos, 400)) {
      const [ordRes, shpRes] = await Promise.all([
        supabase.from('orders').select('order_no').in('order_no', chunk),
        supabase.from('shipments').select('order_no').in('order_no', chunk),
      ]);
      for (const o of ordRes.data ?? []) {
        if (o.order_no) existingOrderSet.add(String(o.order_no));
      }
      for (const s of shpRes.data ?? []) {
        if (s.order_no) existingShipmentSet.add(String(s.order_no));
      }
    }

    // 3. Simpan semua settlement_items secara batch (chunk 400) sambil memulihkan action_status/action_note sebelumnya
    const itemPayloads = parsed.items.map((it: ParsedSettlementItem) => {
      const prevAct = it.order_no
        ? preservedActions.get(`${it.order_no}|${it.category}`)
        : undefined;
      return {
        batch_id: batchId,
        channel: parsed.channel,
        store_name: parsed.store_name,
        order_no: it.order_no,
        transaction_date: it.transaction_date,
        transaction_type: it.transaction_type,
        category: it.category,
        settlement_amount: it.settlement_amount,
        revenue_amount: it.revenue_amount,
        refund_amount: it.refund_amount,
        fee_amount: it.fee_amount,
        ads_fee_amount: it.ads_fee_amount,
        description: it.description,
        reason_detail: it.reason_detail,
        needs_action: it.needs_action,
        action_status: prevAct
          ? prevAct.action_status
          : it.needs_action
            ? 'open'
            : 'none',
        ...(prevAct?.action_note ? { action_note: prevAct.action_note } : {}),
        is_matched_order: Boolean(it.order_no && existingOrderSet.has(it.order_no)),
        is_matched_shipment: Boolean(
          it.order_no && existingShipmentSet.has(it.order_no)
        ),
      };
    });

    for (const chunk of chunkArray(itemPayloads, 400)) {
      const { error: insErr } = await supabase
        .from('settlement_items')
        .insert(chunk);
      if (insErr) throw new Error(`Gagal insert detail rekonsiliasi: ${insErr.message}`);
    }

    // 4. Agregasi per order_no untuk sinkronisasi ke tabel orders & shipments
    const orderAgg = new Map<
      string,
      {
        category: SettlementCategory;
        amount: number;
        date: string | null;
        note: string;
      }
    >();

    for (const it of parsed.items) {
      if (!it.order_no) continue;
      if (it.category === 'ads_payment' || it.category === 'withdrawal') continue;
      const prev = orderAgg.get(it.order_no);
      if (!prev) {
        orderAgg.set(it.order_no, {
          category: it.category,
          amount: it.settlement_amount,
          date: it.transaction_date,
          note: it.reason_detail,
        });
      } else {
        const nextCat =
          PRIORITY[it.category] > PRIORITY[prev.category]
            ? it.category
            : prev.category;
        const nextNote =
          PRIORITY[it.category] > PRIORITY[prev.category]
            ? it.reason_detail
            : prev.note;
        orderAgg.set(it.order_no, {
          category: nextCat,
          amount: prev.amount + it.settlement_amount,
          date: it.transaction_date || prev.date,
          note: nextNote,
        });
      }
    }

    // Sinkronkan ke tabel orders & shipments (hanya yang cocok agar cepat)
    let ordersSynced = 0;
    let shipmentsSynced = 0;

    const matchedOrderUpdates: Array<{
      order_no: string;
      status?: string;
      settlement_status: string;
      settled_amount: number;
      settled_at: string | null;
      settlement_note: string;
    }> = [];
    const matchedShipmentUpdates: Array<{
      order_no: string;
      delivery_status?: 'delivered' | 'cancelled' | 'returned';
      is_pinned?: boolean;
      issue_tag?: string | null;
      settlement_status: string;
      settled_amount: number;
      settled_at: string | null;
      settlement_note: string;
    }> = [];

    for (const [orderNo, agg] of orderAgg.entries()) {
      const settlementStatus = mapCategoryToSettlementStatus(agg.category);
      const orderStatus =
        agg.category === 'cancelled_zero'
          ? 'cancelled'
          : agg.category === 'negative_refund'
            ? 'returned'
            : agg.category === 'settled_paid'
              ? 'completed'
              : undefined;

      // Status paket 'delivered' (Selesai) HANYA diberikan jika uang benar-benar masuk (settled_paid)
      const shipmentDeliveryStatus: 'delivered' | 'cancelled' | 'returned' | undefined =
        agg.category === 'settled_paid'
          ? 'delivered'
          : agg.category === 'cancelled_zero'
            ? 'cancelled'
            : agg.category === 'negative_refund'
              ? 'returned'
              : undefined;

      if (existingOrderSet.has(orderNo)) {
        matchedOrderUpdates.push({
          order_no: orderNo,
          status: orderStatus,
          settlement_status: settlementStatus,
          settled_amount: Math.round(agg.amount),
          settled_at: agg.date,
          settlement_note: agg.note,
        });
      }
      if (existingShipmentSet.has(orderNo)) {
        matchedShipmentUpdates.push({
          order_no: orderNo,
          delivery_status: shipmentDeliveryStatus,
          is_pinned:
            agg.category === 'negative_alert' || agg.category === 'cancelled_zero'
              ? true
              : agg.category === 'settled_paid'
                ? false
                : undefined,
          issue_tag:
            agg.category === 'negative_alert'
              ? 'Pesanan Minus (Take Action)'
              : agg.category === 'cancelled_zero'
                ? 'Batal (Laporan Mingguan)'
                : agg.category === 'settled_paid'
                  ? null
                  : undefined,
          settlement_status: settlementStatus,
          settled_amount: Math.round(agg.amount),
          settled_at: agg.date,
          settlement_note: agg.note,
        });
      }
    }

    // Jalankan update secara paralel per batch 25
    for (const batch of chunkArray(matchedOrderUpdates, 25)) {
      await Promise.all(
        batch.map(async (u) => {
          const patch: Record<string, unknown> = {
            settlement_status: u.settlement_status,
            settled_amount: u.settled_amount,
            settled_at: u.settled_at,
            settlement_note: u.settlement_note,
            settlement_batch_id: batchId,
          };
          if (u.status) patch.status = u.status;
          const { error } = await supabase
            .from('orders')
            .update(patch)
            .eq('order_no', u.order_no);
          if (!error) ordersSynced += 1;
        })
      );
    }

    for (const batch of chunkArray(matchedShipmentUpdates, 25)) {
      await Promise.all(
        batch.map(async (u) => {
          const shpPatch: Record<string, unknown> = {
            settlement_status: u.settlement_status,
            settled_amount: u.settled_amount,
            settled_at: u.settled_at,
            settlement_note: u.settlement_note,
          };
          if (u.delivery_status) shpPatch.delivery_status = u.delivery_status;
          if (u.is_pinned !== undefined) shpPatch.is_pinned = u.is_pinned;
          if (u.issue_tag !== undefined) shpPatch.issue_tag = u.issue_tag;
          const { error } = await supabase
            .from('shipments')
            .update(shpPatch)
            .eq('order_no', u.order_no);
          if (!error) shipmentsSynced += 1;
        })
      );
    }

    // 5. Push Pembayaran Ads Mingguan ke ad_spends (Idempotent per batch_key)
    await supabase
      .from('ad_spends')
      .delete()
      .eq('settlement_batch_key', parsed.batch_key);

    const adsInserts: Array<{
      ad_date: string;
      platform: 'shopee_ads' | 'tiktok_ads';
      campaign_name: string;
      spend_amount: number;
      store_name: string;
      notes: string;
      settlement_batch_key: string;
    }> = [];

    const periodLabel = `${parsed.period_start} s/d ${parsed.period_end}`;

    // Cek apakah API Ads harian (Shopee Ads API / TikTok GMV Max / TikTok Marketing API / Daily Extra)
    // sudah aktif di rentang tanggal yang sama — hindari double/triple-count iklan dari Excel mingguan!
    const targetPlatform = parsed.channel === 'shopee' ? 'shopee_ads' : 'tiktok_ads';
    const { data: existingApiAds } = await supabase
      .from('ad_spends')
      .select('id, settlement_batch_key')
      .eq('platform', targetPlatform)
      .gte('ad_date', parsed.period_start)
      .lte('ad_date', parsed.period_end)
      .limit(50);
    const hasDailyApiAds = (existingApiAds ?? []).some((row) => {
      const k = String(row.settlement_batch_key || '');
      return (
        k.startsWith('shopee_ads_daily_') ||
        k.startsWith('tiktok_gmv_max_') ||
        k.startsWith('tiktok_marketing_api_') ||
        k.startsWith('daily_extra_ads_tiktok_')
      );
    });

    if (parsed.channel === 'shopee') {
      const topup = Number(parsed.ads_breakdown.shopee_ads_topup || 0);
      if (topup > 0 && !hasDailyApiAds) {
        adsInserts.push({
          ad_date: parsed.period_end,
          platform: 'shopee_ads',
          campaign_name: `Saldo Iklan Shopee Mingguan (${periodLabel})`,
          spend_amount: topup,
          store_name: parsed.store_name,
          notes: `Auto-push dari Laporan Penghasilan Mingguan Shopee (${parsed.file_name})`,
          settlement_batch_key: parsed.batch_key,
        });
      }
    } else if (parsed.channel === 'tiktok') {
      const gmvPay = Number(parsed.ads_breakdown.tiktok_gmv_ads_payment || 0);
      const gmvMax = Number(parsed.ads_breakdown.tiktok_gmv_max_fee || 0);
      // Catatan: tiktok_affiliate_ads_fee TIDAK lagi dimasukkan ke ad_spends karena sudah terhitung
      // dalam komponen affiliate_commission di orders.admin_fee (mencegah double-count laba!).

      if (gmvPay > 0 && !hasDailyApiAds) {
        adsInserts.push({
          ad_date: parsed.period_end,
          platform: 'tiktok_ads',
          campaign_name: `Pembayaran GMV Iklan TikTok (${periodLabel})`,
          spend_amount: gmvPay,
          store_name: parsed.store_name,
          notes: `Auto-push mingguan dari Detail Pesanan TikTok (${parsed.file_name})`,
          settlement_batch_key: parsed.batch_key,
        });
      }
      if (gmvMax > 0 && !hasDailyApiAds) {
        adsInserts.push({
          ad_date: parsed.period_end,
          platform: 'tiktok_ads',
          campaign_name: `Biaya Iklan GMV Max TikTok (${periodLabel})`,
          spend_amount: gmvMax,
          store_name: parsed.store_name,
          notes: `Auto-push mingguan potongan GMV Max per pesanan (${parsed.file_name})`,
          settlement_batch_key: parsed.batch_key,
        });
      }
    }

    if (adsInserts.length > 0) {
      const { error: adsErr } = await supabase.from('ad_spends').insert(adsInserts);
      if (adsErr) {
        console.error('Failed to push weekly ads:', adsErr.message);
      }
    }

    invalidateServerCache('rekonsiliasi:');
    invalidateServerCache('keuangan:');
    invalidateServerCache('dashboard:');
    invalidateServerCache('dashboard-insights:');
    invalidateServerCache('biaya:');
    invalidateServerCache('seller-center:');

    await logActivity(auth.user, {
      module: 'rekonsiliasi',
      action: 'upload_settlement',
      target_id: parsed.batch_key,
      summary: `Upload rekonsiliasi ${parsed.channel.toUpperCase()} (${parsed.store_name}, ${periodLabel}): ${parsed.orders_settled_count} cair, ${parsed.orders_negative_alert_count} minus`,
      metadata: {
        batch_id: batchId,
        channel: parsed.channel,
        store_name: parsed.store_name,
        total_settled_amount: parsed.total_settled_amount,
        total_ads_amount: parsed.total_ads_amount,
      },
    });

    return NextResponse.json({
      ok: true,
      batch_id: batchId,
      summary: {
        channel: parsed.channel,
        store_name: parsed.store_name,
        period_start: parsed.period_start,
        period_end: parsed.period_end,
        batch_key: parsed.batch_key,
        file_name: parsed.file_name,
        total_rows: parsed.total_rows,
        orders_settled_count: parsed.orders_settled_count,
        orders_cancelled_count: parsed.orders_cancelled_count,
        orders_negative_alert_count: parsed.orders_negative_alert_count,
        orders_negative_refund_count: parsed.orders_negative_refund_count,
        adjustments_count: parsed.adjustments_count,
        total_settled_amount: parsed.total_settled_amount,
        total_ads_amount: parsed.total_ads_amount,
        ads_breakdown: parsed.ads_breakdown,
        orders_synced: ordersSynced,
        shipments_synced: shipmentsSynced,
        ads_rows_pushed: adsInserts.length,
      },
      message: `Rekonsiliasi ${parsed.channel.toUpperCase()} (${parsed.store_name}, ${periodLabel}) selesai! ${parsed.orders_settled_count} pesanan cair, ${parsed.orders_cancelled_count} batal, ${parsed.orders_negative_alert_count} minus perlu take action, Ads Rp${parsed.total_ads_amount.toLocaleString('id-ID')} di-push ke Biaya Ads.`,
    });
  } catch (err) {
    return NextResponse.json(
      {
        ok: false,
        error:
          err instanceof Error
            ? err.message
            : 'Terjadi kesalahan saat menyimpan data rekonsiliasi.',
      },
      { status: 500 }
    );
  }
}
