import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import {
  fetchShopeeShippingParameter,
  fetchTikTokOrderDetail,
  fetchTikTokPackageHandoverSlots,
  MarketplaceStoreRecord,
} from '@/lib/marketplace-connectors';
import { ensureFreshShopeeStore } from '@/lib/shopee-order-sync';
import { ensureFreshTikTokStore } from '@/lib/tiktok-order-sync';

export const maxDuration = 45;
export const dynamic = 'force-dynamic';

export async function GET(req: NextRequest) {
  const auth = await requirePermission('resi');
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });

  const sp = req.nextUrl.searchParams;
  const channel = (sp.get('channel') || '').toLowerCase();
  const orderNo = (sp.get('order_no') || '').trim();

  if (!orderNo || (channel !== 'shopee' && channel !== 'tiktok')) {
    return NextResponse.json({ ok: false, error: 'Parameter channel (shopee/tiktok) dan order_no wajib diisi.' }, { status: 400 });
  }

  const { data: rawStores } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('status', 'connected')
    .eq('channel', channel)
    .limit(1);
  const raw = (rawStores ?? [])[0] as MarketplaceStoreRecord | undefined;
  if (!raw) return NextResponse.json({ ok: false, error: `Toko ${channel.toUpperCase()} belum terhubung.` }, { status: 404 });

  if (channel === 'shopee') {
    const fresh = await ensureFreshShopeeStore(supabase, raw);
    if (!fresh.ok || !fresh.store) {
      return NextResponse.json({ ok: false, error: fresh.error || 'Token Shopee gagal refresh.' }, { status: 400 });
    }
    const paramRes = await fetchShopeeShippingParameter({ store: fresh.store, orderSn: orderNo });
    if (!paramRes.ok) {
      return NextResponse.json({ ok: false, error: paramRes.error || 'Gagal cek slot pickup Shopee.' }, { status: 400 });
    }
    return NextResponse.json({
      ok: true,
      channel: 'shopee',
      order_no: orderNo,
      supports_pickup: paramRes.can_pickup,
      supports_dropoff: paramRes.can_dropoff,
      pickup_address_id: paramRes.pickup_address_id ?? null,
      pickup_time_id: paramRes.pickup_time_id ?? null,
      dropoff_branch_id: paramRes.dropoff_branch_id ?? null,
    });
  }

  const fresh = await ensureFreshTikTokStore(supabase, raw);
  if (!fresh.ok || !fresh.store) {
    return NextResponse.json({ ok: false, error: fresh.error || 'Token TikTok gagal refresh.' }, { status: 400 });
  }
  const detail = await fetchTikTokOrderDetail({ store: fresh.store, orderIds: [orderNo] });
  const ord = detail.orders?.[0] as { packages?: Array<{ id?: string }> } | undefined;
  const pkgId = ord?.packages?.[0]?.id;
  if (!pkgId) {
    return NextResponse.json({ ok: false, error: 'Package ID TikTok tidak ditemukan untuk pesanan ini.' }, { status: 404 });
  }
  const slotRes = await fetchTikTokPackageHandoverSlots({ store: fresh.store, packageId: pkgId });
  if (!slotRes.ok) {
    return NextResponse.json({ ok: false, error: slotRes.error || 'Gagal cek slot pickup TikTok.' }, { status: 400 });
  }
  return NextResponse.json({
    ok: true,
    channel: 'tiktok',
    order_no: orderNo,
    package_id: pkgId,
    can_pickup: slotRes.can_pickup,
    can_drop_off: slotRes.can_drop_off,
    pickup_slots: slotRes.pickup_slots,
  });
}
