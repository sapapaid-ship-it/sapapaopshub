import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { mapBinderbyteCourier } from '@/lib/courier-detector';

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
  const auth = await requireRole(['owner', 'admin_gudang', 'admin_cs'], 'resi');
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

  // Ambil resi yang masih aktif (shipped) atau 1 resi tertentu
  let query = supabase
    .from('shipments')
    .select('id, tracking_no, order_no, courier, delivery_status, courier_last_checked_at')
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

    const code = mapBinderbyteCourier(s.courier);
    if (!code) continue;

    try {
      const url = `https://api.binderbyte.com/v1/track?api_key=${encodeURIComponent(
        apiKey
      )}&courier=${encodeURIComponent(code)}&awb=${encodeURIComponent(s.tracking_no)}`;
      const res = await fetch(url, { cache: 'no-store' });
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
          cancelledTrackings.push(String(s.tracking_no));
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
          (nextDeliveryStatus === 'cancelled' || nextDeliveryStatus === 'returned')
        ) {
          await supabase
            .from('orders')
            .update({ status: nextDeliveryStatus })
            .eq('order_no', s.order_no);
        }

        updatedCount += 1;
      }
    } catch {
      // Lanjutkan ke resi berikutnya jika 1 request gagal
    }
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
