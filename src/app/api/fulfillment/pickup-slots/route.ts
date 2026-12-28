import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { getSessionUser } from '@/lib/auth';
import { getRoleInfo } from '@/lib/permissions';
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
  const user = await getSessionUser();
  if (!user) {
    return NextResponse.json({ ok: false, error: 'Unauthorized: Silakan login terlebih dahulu.' }, { status: 401 });
  }
  const roleInfo = await getRoleInfo(user.role);
  if (
    user.role !== 'owner' &&
    !roleInfo.permissions.includes('resi') &&
    !roleInfo.permissions.includes('produk')
  ) {
    return NextResponse.json({ ok: false, error: 'Forbidden: Tidak memiliki izin cek slot pickup.' }, { status: 403 });
  }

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
    .eq('channel', channel);
  const storeList = (rawStores ?? []) as MarketplaceStoreRecord[];
  if (storeList.length === 0) {
    return NextResponse.json({ ok: false, error: `Toko ${channel.toUpperCase()} belum terhubung.` }, { status: 404 });
  }

  let lastErr = `Gagal cek slot pickup ${channel.toUpperCase()}.`;

  if (channel === 'shopee') {
    for (const raw of storeList) {
      const fresh = await ensureFreshShopeeStore(supabase, raw);
      if (!fresh.ok || !fresh.store) {
        lastErr = fresh.error || lastErr;
        continue;
      }
      const paramRes = await fetchShopeeShippingParameter({ store: fresh.store, orderSn: orderNo });
      if (paramRes.ok) {
        return NextResponse.json({
          ok: true,
          channel: 'shopee',
          store_name: raw.store_name,
          order_no: orderNo,
          supports_pickup: paramRes.can_pickup,
          supports_dropoff: paramRes.can_dropoff,
          pickup_address_id: paramRes.pickup_address_id ?? null,
          pickup_time_id: paramRes.pickup_time_id ?? null,
          dropoff_branch_id: paramRes.dropoff_branch_id ?? null,
        });
      }
      if (paramRes.error) lastErr = paramRes.error;
    }
    return NextResponse.json({ ok: false, error: lastErr }, { status: 400 });
  }

  for (const raw of storeList) {
    const fresh = await ensureFreshTikTokStore(supabase, raw);
    if (!fresh.ok || !fresh.store) {
      lastErr = fresh.error || lastErr;
      continue;
    }
    const detail = await fetchTikTokOrderDetail({ store: fresh.store, orderIds: [orderNo] });
    if (!detail.ok) {
      lastErr = detail.error || lastErr;
      continue;
    }
    const ord = detail.orders?.[0] as { packages?: Array<{ id?: string }> } | undefined;
    const pkgId = ord?.packages?.[0]?.id;
    if (!pkgId) {
      lastErr = 'Package ID TikTok tidak ditemukan untuk pesanan ini (mungkin sudah dikirim atau belum dibayar).';
      continue;
    }
    const slotRes = await fetchTikTokPackageHandoverSlots({ store: fresh.store, packageId: pkgId });
    if (slotRes.ok) {
      return NextResponse.json({
        ok: true,
        channel: 'tiktok',
        store_name: raw.store_name,
        order_no: orderNo,
        package_id: pkgId,
        can_pickup: slotRes.can_pickup,
        can_drop_off: slotRes.can_drop_off,
        pickup_slots: slotRes.pickup_slots,
      });
    }
    if (slotRes.error) lastErr = slotRes.error;
  }

  return NextResponse.json({ ok: false, error: lastErr }, { status: 400 });
}
