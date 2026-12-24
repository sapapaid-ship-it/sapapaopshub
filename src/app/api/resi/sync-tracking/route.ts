import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { invalidateServerCache } from '@/lib/server-ttl-cache';
import { triggerAutoStockSyncSafe } from '@/lib/stock-auto-sync';
import { detectCourier, mapBinderbyteCourier } from '@/lib/courier-detector';
import { canonicalizeTrackingForCourier } from '@/lib/tracking-utils';

export const maxDuration = 60;

async function resolveBinderbyteKey(
  supabase: ReturnType<typeof getSupabaseAdmin>
): Promise<string> {
  if (supabase) {
    const { data } = await supabase
      .from('app_settings')
      .select('value')
      .eq('key', 'BINDERBYTE_API_KEY')
      .maybeSingle();
    if (data?.value && String(data.value).trim()) {
      return String(data.value).trim();
    }
  }
  return (process.env.BINDERBYTE_API_KEY || '').trim();
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs', 'staff_packing', 'admin_toko'], 'resi');
  if (auth.errorResponse) return auth.errorResponse;

  let isAuto = false;
  let singleShipmentId: string | null = null;
  try {
    const body = await req.json();
    isAuto = Boolean(body?.auto);
    singleShipmentId = body?.shipment_id ? String(body.shipment_id) : null;
  } catch {
    // Body opsional
  }

  const supabase = getSupabaseAdmin();
  const apiKey = await resolveBinderbyteKey(supabase);

  if (!apiKey) {
    return NextResponse.json({
      ok: true,
      configured: false,
      updated_count: 0,
      message:
        'API Key BinderByte belum diisi. Owner bisa langsung input API Key di menu Biaya & Iklan Ads → Pengaturan Biaya & API.',
    });
  }

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      configured: true,
      is_demo: true,
      updated_count: 0,
      message: 'Mode Demo: Sync status kurir disimulasikan.',
    });
  }

  // Ambil resi yang masih aktif (shipped) urut paling lama belum dicek (NULLS FIRST) agar tidak ada resi yang terlewat
  let query = supabase
    .from('shipments')
    .select('id, tracking_no, order_no, courier, delivery_status, courier_last_checked_at')
    .order('courier_last_checked_at', { ascending: true, nullsFirst: true })
    .order('shipped_at', { ascending: false });

  if (singleShipmentId) {
    query = query.eq('id', singleShipmentId).limit(1);
  } else {
    query = query.eq('delivery_status', 'shipped').limit(isAuto ? 15 : 30);
  }

  const { data: pendingShipments, error } = await query;

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  const actorName = auth.user.full_name || auth.user.username || 'sync-tracking';
  const nowMs = Date.now();
  const COOLDOWN_MS = 30 * 60 * 1000; // 30 menit cooldown untuk auto-sync agar hemat kuota API
  let updatedCount = 0;
  const cancelledTrackings: string[] = [];

  for (const s of pendingShipments ?? []) {
    if (isAuto && !singleShipmentId && s.courier_last_checked_at) {
      const lastMs = new Date(s.courier_last_checked_at).getTime();
      if (!Number.isNaN(lastMs) && nowMs - lastMs < COOLDOWN_MS) {
        continue;
      }
    }

    const rawTracking = String(s.tracking_no || '').trim();
    const canonicalAwb = canonicalizeTrackingForCourier(rawTracking);
    const effectiveCourier =
      s.courier && s.courier !== 'Lainnya' ? String(s.courier) : detectCourier(canonicalAwb);
    const code = mapBinderbyteCourier(effectiveCourier);
    if (!code) continue;

    try {
      const url = `https://api.binderbyte.com/v1/track?api_key=${encodeURIComponent(
        apiKey
      )}&courier=${encodeURIComponent(code)}&awb=${encodeURIComponent(canonicalAwb)}`;
      const res = await fetch(url, {
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
      });
      const json = await res.json();
      if (json.status === 200 && json.data?.summary) {
        const summaryStatus = String(json.data.summary.status || '');
        const lastHistory = Array.isArray(json.data.history)
          ? json.data.history[0]
          : null;
        const lastDesc = String(lastHistory?.desc || summaryStatus);
        const lastLoc = String(lastHistory?.location || '');

        let nextDeliveryStatus = s.delivery_status;
        let displayLastDesc = lastDesc;
        const combinedUpper = `${summaryStatus} ${lastDesc}`.toUpperCase();
        if (
          combinedUpper.includes('CANCEL') ||
          combinedUpper.includes('BATAL') ||
          combinedUpper.includes('VOID')
        ) {
          nextDeliveryStatus = 'cancelled';
          cancelledTrackings.push(canonicalAwb);
        } else if (
          combinedUpper.includes('RETURN') ||
          combinedUpper.includes('RTS') ||
          combinedUpper.includes('DIKEMBALIKAN')
        ) {
          nextDeliveryStatus = 'returned';
        } else if (combinedUpper.includes('DELIVERED')) {
          // PENTING: Status "Selesai" (delivered) HANYA diberikan jika uang sudah masuk
          // berdasarkan laporan penghasilan mingguan (/rekonsiliasi). Tracking kurir hanya mencatat
          // bahwa fisik paket sudah diterima pembeli dan masih menunggu uang cair.
          if (!displayLastDesc.includes('Menunggu Uang Cair')) {
            displayLastDesc = `[Sampai Pembeli — Menunggu Uang Cair] ${displayLastDesc}`;
          }
        }

        const updatePayload: Record<string, unknown> = {
          delivery_status: nextDeliveryStatus,
          courier_last_status: displayLastDesc,
          courier_last_location: lastLoc || null,
          courier_last_checked_at: new Date().toISOString(),
        };
        if (nextDeliveryStatus === 'cancelled') {
          updatePayload.is_pinned = true;
          updatePayload.issue_tag = 'Pesanan Dibatalkan';
        } else if (nextDeliveryStatus === 'returned') {
          updatePayload.is_pinned = true;
          updatePayload.issue_tag = 'Retur / RTS Kurir';
        }

        await supabase
          .from('shipments')
          .update(updatePayload)
          .eq('id', s.id);

        if (
          s.order_no &&
          nextDeliveryStatus !== s.delivery_status &&
          nextDeliveryStatus === 'cancelled'
        ) {
          // Transisi atomik ke cancelled + nolkan omzet/HPP + kembalikan stok agar tidak pernah hilang permanen
          const { data: ord } = await supabase
            .from('orders')
            .select('id, status, order_items(variant_id, qty, sku)')
            .eq('order_no', s.order_no)
            .maybeSingle();

          if (ord && ord.status !== 'cancelled') {
            const { data: cancelledRow } = await supabase
              .from('orders')
              .update({
                status: 'cancelled',
                gross_amount: 0,
                admin_fee: 0,
                net_amount: 0,
                total_hpp: 0,
              })
              .eq('id', ord.id)
              .neq('status', 'cancelled')
              .select('id')
              .maybeSingle();

            if (cancelledRow) {
              const items = Array.isArray(ord.order_items)
                ? (ord.order_items as Array<{
                    variant_id: string | null;
                    qty: number;
                    sku: string;
                  }>)
                : [];
              const restockPayloads = items
                .filter((it) => it.variant_id && Number(it.qty) > 0)
                .map((it) => ({
                  variant_id: it.variant_id as string,
                  movement_type: 'return_restock',
                  qty_change: Math.abs(Number(it.qty)),
                  reference_type: 'cancel_scan',
                  reference_id: canonicalAwb,
                  notes: `Stok dikembalikan otomatis (Sync Kurir: resi ${canonicalAwb} dibatalkan)`,
                  created_by: actorName,
                }));
              if (restockPayloads.length > 0) {
                const { error: mvErr } = await supabase.from('inventory_movements').insert(restockPayloads);
                if (!mvErr) {
                  await triggerAutoStockSyncSafe(supabase, {
                    variantIds: Array.from(new Set(restockPayloads.map((p) => p.variant_id))),
                    triggerSource: 'sync_tracking_cancel_restock',
                  });
                }
              }
            }
          }
        } else if (
          s.order_no &&
          nextDeliveryStatus !== s.delivery_status &&
          nextDeliveryStatus === 'returned'
        ) {
          await supabase
            .from('orders')
            .update({ status: 'returned' })
            .eq('order_no', s.order_no);
        }

        updatedCount += 1;
      } else {
        // Tetap catat waktu cek agar AWB yang belum terdata di kurir bergilir ke belakang antrean
        await supabase
          .from('shipments')
          .update({ courier_last_checked_at: new Date().toISOString() })
          .eq('id', s.id);
      }
    } catch {
      // Lanjutkan ke resi berikutnya jika 1 request gagal / timeout
    }
  }

  if (updatedCount > 0) {
    invalidateServerCache('resi:');
    invalidateServerCache('seller-center:');
    invalidateServerCache('paket-rekap:');
    invalidateServerCache('stock:');
  }

  return NextResponse.json({
    ok: true,
    configured: true,
    updated_count: updatedCount,
    cancelled_trackings: cancelledTrackings,
    message:
      cancelledTrackings.length > 0
        ? `PERHATIAN! Ditemukan ${cancelledTrackings.length} resi DIBATALKAN (${cancelledTrackings.join(', ')})!`
        : updatedCount > 0
          ? `Posisi ${updatedCount} paket berhasil diperbarui otomatis dari kurir!`
          : 'Semua posisi paket aktif sudah up-to-date.',
  });
}
