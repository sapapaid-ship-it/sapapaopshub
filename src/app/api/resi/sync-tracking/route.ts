import { NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { getSupabaseAdmin } from '@/lib/supabase';
import { mapBinderbyteCourier } from '@/lib/courier-detector';

export async function POST() {
  const auth = await requireRole(['owner', 'admin_gudang']);
  if (auth.errorResponse) return auth.errorResponse;

  const apiKey = process.env.BINDERBYTE_API_KEY;
  if (!apiKey) {
    return NextResponse.json({
      ok: true,
      configured: false,
      updated_count: 0,
      message:
        'Mode lacak otomatis siap diaktifkan kapan saja — cukup isi BINDERBYTE_API_KEY di Environment Variables (.env / Vercel). Sementara itu, gunakan tombol "Lacak" di tiap baris untuk cek gratis ke web resmi kurir.',
    });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      configured: true,
      is_demo: true,
      updated_count: 0,
      message: 'Mode Demo: Sync status kurir disimulasikan.',
    });
  }

  // Ambil maksimal 20 resi yang belum delivered
  const { data: pendingShipments, error } = await supabase
    .from('shipments')
    .select('id, tracking_no, courier, delivery_status')
    .neq('delivery_status', 'delivered')
    .order('shipped_at', { ascending: false })
    .limit(20);

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  let updatedCount = 0;

  for (const s of pendingShipments ?? []) {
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
        if (summaryStatus.toUpperCase().includes('DELIVERED')) {
          nextDeliveryStatus = 'delivered';
        } else if (summaryStatus.toUpperCase().includes('RETURN')) {
          nextDeliveryStatus = 'returned';
        }

        await supabase
          .from('shipments')
          .update({
            delivery_status: nextDeliveryStatus,
            courier_last_status: lastDesc,
            courier_last_location: lastLoc || null,
            courier_last_checked_at: new Date().toISOString(),
          })
          .eq('id', s.id);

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
    message: `Berhasil sinkronisasi status ${updatedCount} resi dari jasa kirim.`,
  });
}
