import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { invalidateServerCache } from '@/lib/server-ttl-cache';
import { stripFeeMarkerFromNotes } from '@/lib/marketplace-fees';
import { expandSicepatTrackingVariants } from '@/lib/tracking-utils';
import { isMissingTableError } from '@/lib/marketplace-connectors';
import { isPlaceholderBuyer, normalizeBuyerName } from '@/lib/buyer-risk';

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('fulfillment');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: true, logs: [], shipment: null });
  }

  const trackingParam = req.nextUrl.searchParams.get('tracking_no')?.trim().toUpperCase();

  // Mode 1: Ambil riwayat log packing terbaru
  if (!trackingParam) {
    const { data, error } = await supabase
      .from('packing_logs')
      .select('*')
      .order('packed_at', { ascending: false })
      .limit(100);

    if (error) {
      if (isMissingTableError(error)) {
        return NextResponse.json({
          ok: true,
          logs: [],
          migration_required: true,
          migration_file: 'migration_omnichannel_v4.sql',
        });
      }
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true, logs: data ?? [], migration_required: false });
  }

  // Mode 2: Lookup 1 resi untuk Scan-to-Pack (support varian SiCepat 10/12 digit)
  const variants = expandSicepatTrackingVariants(trackingParam);
  const { data: shipRows } = await supabase
    .from('shipments')
    .select('*')
    .in('tracking_no', variants)
    .limit(1);

  const shipment = shipRows?.[0] ?? null;
  if (!shipment) {
    return NextResponse.json(
      {
        ok: false,
        error: `Nomor resi "${trackingParam}" belum ditemukan di data pesanan. Upload PDF label atau pastikan resi sudah terdaftar.`,
      },
      { status: 404 }
    );
  }

  // Ambil item pesanan + lokasi rak
  let items: Array<{
    sku: string;
    product_name: string;
    qty: number;
    color: string;
    size: string;
    rack_location: string | null;
  }> = [];

  let customerName = String(shipment.customer_name || '').trim();
  let orderNote = String(shipment.order_note || '').trim();

  if (shipment.order_no) {
    const { data: ord } = await supabase
      .from('orders')
      .select('id, status, customer_name, notes')
      .eq('order_no', shipment.order_no)
      .maybeSingle();

    if (
      shipment.delivery_status === 'cancelled' ||
      shipment.delivery_status === 'returned' ||
      ord?.status === 'cancelled' ||
      ord?.status === 'returned'
    ) {
      return NextResponse.json(
        {
          ok: false,
          is_cancelled: true,
          error: `STOP! Resi "${trackingParam}" (Order #${shipment.order_no}) berstatus BATAL / RETUR — JANGAN DIPACKING!`,
        },
        { status: 409 }
      );
    }

    if (ord) {
      if (!customerName && ord.customer_name) customerName = ord.customer_name;
      const cleanOrdNote = ord.notes ? stripFeeMarkerFromNotes(ord.notes) : '';
      if (!orderNote && cleanOrdNote) orderNote = cleanOrdNote;

      const { data: oiRows } = await supabase
        .from('order_items')
        .select('variant_id, sku, product_name, qty')
        .eq('order_id', ord.id);

      const vIds = (oiRows ?? [])
        .map((x: { variant_id: string | null }) => x.variant_id)
        .filter(Boolean) as string[];

      const vMap = new Map<string, { color: string; size: string; rack_location?: string | null }>();
      if (vIds.length > 0) {
        const vRes = await supabase
          .from('product_variants')
          .select('id, color, size, rack_location')
          .in('id', vIds);
        if (vRes.error && vRes.error.message.toLowerCase().includes('rack_location')) {
          const fb = await supabase
            .from('product_variants')
            .select('id, color, size')
            .in('id', vIds);
          for (const v of (fb.data ?? []) as Array<{ id: string; color: string; size: string }>) {
            vMap.set(v.id, v);
          }
        } else {
          for (const v of (vRes.data ?? []) as Array<{
            id: string;
            color: string;
            size: string;
            rack_location?: string | null;
          }>) {
            vMap.set(v.id, v);
          }
        }
      }

      items = (oiRows ?? []).map((it: { variant_id: string | null; sku: string; product_name: string; qty: number }) => {
        const v = it.variant_id ? vMap.get(it.variant_id) : undefined;
        return {
          sku: it.sku,
          product_name: it.product_name,
          qty: Math.max(1, Number(it.qty || 1)),
          color: v?.color || '-',
          size: v?.size || '-',
          rack_location: v?.rack_location || null,
        };
      });
    }
  }

  // Cek risiko pembeli (COD Blacklist di customer_profiles + riwayat retur)
  let riskAlert: {
    is_cod_blacklist: boolean;
    is_vip: boolean;
    reason: string | null;
    past_returns: number;
  } = {
    is_cod_blacklist: false,
    is_vip: false,
    reason: null,
    past_returns: 0,
  };

  if (customerName && !isPlaceholderBuyer(customerName)) {
    const key = normalizeBuyerName(customerName);
    const { data: profile } = await supabase
      .from('customer_profiles')
      .select('is_cod_blacklist, is_vip, blacklist_reason')
      .eq('customer_key', key)
      .maybeSingle();

    if (profile) {
      riskAlert = {
        is_cod_blacklist: Boolean(profile.is_cod_blacklist),
        is_vip: Boolean(profile.is_vip),
        reason: profile.blacklist_reason || null,
        past_returns: 0,
      };
    }

    const { count: retCount } = await supabase
      .from('returns')
      .select('id', { count: 'exact', head: true })
      .ilike('buyer_username', customerName);
    if (retCount && retCount > 0) {
      riskAlert.past_returns = retCount;
    }
  }

  // Cek apakah sudah pernah di-pack sebelumnya (anti double-pack!)
  const { data: prevPack } = await supabase
    .from('packing_logs')
    .select('id, packer_name, packed_at, video_filename')
    .in('tracking_no', variants)
    .order('packed_at', { ascending: false })
    .limit(1);

  return NextResponse.json({
    ok: true,
    shipment: {
      id: shipment.id,
      tracking_no: shipment.tracking_no,
      order_no: shipment.order_no,
      channel: shipment.channel,
      courier: shipment.courier,
      store_name: shipment.store_name || null,
      delivery_status: shipment.delivery_status,
      customer_name: customerName || 'Customer',
      order_note: orderNote || null,
      item_summary: shipment.item_summary || null,
    },
    items,
    risk_alert: riskAlert,
    already_packed: prevPack?.[0] ?? null,
  });
}

export async function POST(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('fulfillment');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    tracking_no?: string;
    order_no?: string | null;
    channel?: string | null;
    store_name?: string | null;
    courier?: string | null;
    items_verified?: Array<{ sku: string; product_name: string; qty: number }>;
    video_recorded?: boolean;
    video_filename?: string | null;
    duration_sec?: number;
    mark_shipped?: boolean;
    notes?: string | null;
  };

  const trackingNo = String(body.tracking_no || '').trim().toUpperCase();
  if (!trackingNo) {
    return NextResponse.json({ ok: false, error: 'Nomor resi wajib diisi.' }, { status: 400 });
  }

  // Guard anti-packing paket BATAL / RETUR!
  const checkVariants = expandSicepatTrackingVariants(trackingNo);
  const { data: checkShips } = await supabase
    .from('shipments')
    .select('id, order_no, delivery_status')
    .in('tracking_no', checkVariants)
    .limit(2);
  const matchedShip = checkShips?.[0] ?? null;
  const linkedOrderNo = String(body.order_no || matchedShip?.order_no || '').trim();
  if (
    matchedShip?.delivery_status === 'cancelled' ||
    matchedShip?.delivery_status === 'returned'
  ) {
    return NextResponse.json(
      {
        ok: false,
        error: `STOP! Resi ${trackingNo} berstatus BATAL/RETUR — tidak boleh dipacking atau ditandai dikirim!`,
      },
      { status: 409 }
    );
  }
  if (linkedOrderNo) {
    const [{ data: ordCheck }, { data: retCheck }] = await Promise.all([
      supabase.from('orders').select('status').eq('order_no', linkedOrderNo).maybeSingle(),
      supabase.from('returns').select('id').eq('order_no', linkedOrderNo).limit(1),
    ]);
    if (
      ordCheck?.status === 'cancelled' ||
      ordCheck?.status === 'returned' ||
      (retCheck && retCheck.length > 0)
    ) {
      return NextResponse.json(
        {
          ok: false,
          error: `STOP! Pesanan #${linkedOrderNo} berstatus BATAL/RETUR — dilarang dipacking!`,
        },
        { status: 409 }
      );
    }
  }

  const itemsVerified = Array.isArray(body.items_verified) ? body.items_verified : [];
  const totalPcs = itemsVerified.reduce((acc, it) => acc + Math.max(1, Number(it.qty || 1)), 0);

  let logSaved = true;
  let migrationRequired = false;

  const { error: logErr } = await supabase.from('packing_logs').insert({
    tracking_no: trackingNo,
    order_no: body.order_no || null,
    channel: body.channel || null,
    store_name: body.store_name || null,
    courier: body.courier || null,
    packer_name: user.full_name || user.username,
    items_verified: itemsVerified,
    total_pcs: totalPcs,
    video_recorded: Boolean(body.video_recorded),
    video_filename: body.video_filename || null,
    duration_sec: Math.max(0, Math.round(Number(body.duration_sec || 0))),
    notes: body.notes || null,
  });

  if (logErr) {
    if (isMissingTableError(logErr)) {
      logSaved = false;
      migrationRequired = true;
    } else {
      return NextResponse.json({ ok: false, error: logErr.message }, { status: 500 });
    }
  }

  // Jika packer centang "Sekalian Tandai Terkirim (Shipped)" dan resi masih pending_scan
  let markedShipped = false;
  if (body.mark_shipped) {
    const variants = expandSicepatTrackingVariants(trackingNo);
    const { data: updated } = await supabase
      .from('shipments')
      .update({
        delivery_status: 'shipped',
        shipped_at: new Date().toISOString(),
        scanned_by: user.full_name || user.username,
      })
      .in('tracking_no', variants)
      .eq('delivery_status', 'pending_scan')
      .select('id');
    markedShipped = Boolean(updated && updated.length > 0);
    if (markedShipped) {
      invalidateServerCache('seller-center:');
      invalidateServerCache('dashboard:');
      invalidateServerCache('resi:');
      invalidateServerCache('paket-rekap:');
    }
  }

  await logActivity(user, {
    module: 'fulfillment',
    action: 'pack_verify',
    target_id: trackingNo,
    summary: `Verifikasi packing ${trackingNo} (${totalPcs} pcs${body.video_recorded ? ', +Video Bukti' : ''}${markedShipped ? ', -> Shipped' : ''})`,
  });

  return NextResponse.json({
    ok: true,
    log_saved: logSaved,
    migration_required: migrationRequired,
    marked_shipped: markedShipped,
    message: `Packing resi ${trackingNo} terverifikasi${markedShipped ? ' & status resi diubah ke Terkirim (Shipped)' : ''}.`,
  });
}
