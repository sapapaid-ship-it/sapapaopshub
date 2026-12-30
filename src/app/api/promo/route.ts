import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission, requireRole } from '@/lib/auth';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import {
  createShopeeVoucher,
  endShopeeDiscount,
  endShopeeVoucher,
  fetchShopeeDiscounts,
  fetchShopeeVouchers,
  fetchTikTokPromotions,
  MarketplaceStoreRecord,
} from '@/lib/marketplace-connectors';
import { ensureFreshShopeeStore } from '@/lib/shopee-order-sync';
import { ensureFreshTikTokStore } from '@/lib/tiktok-order-sync';
import { logActivity } from '@/lib/activity-logger';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

function toIso(sec: unknown): string {
  const n = Number(sec || 0);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString();
  return new Date(n > 1e12 ? n : n * 1000).toISOString();
}

export async function GET(req: NextRequest) {
  const auth = await requirePermission('produk');
  if (auth.errorResponse) return auth.errorResponse;

  const canActPromo = auth.user.role !== 'viewer';
  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      can_act: canActPromo,
      shopee_store_id: null,
      vouchers: [],
      discounts: [],
      tiktok_activities: [],
      tiktok_scope_missing: false,
      diagnostics: [],
    });
  }

  const force = req.nextUrl.searchParams.get('refresh') === '1';
  if (force) invalidateServerCache('promo:live:');

  const data = await getOrComputeCached('promo:live:all', 45_000, async () => {
    const { data: rawStores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('status', 'connected')
      .in('channel', ['shopee', 'tiktok']);
    const stores = (rawStores ?? []) as MarketplaceStoreRecord[];
    const nowSec = Math.floor(Date.now() / 1000);

    let shopeeStoreId: string | null = null;
    const vouchers: Array<{
      voucher_id: number;
      store_id: string;
      store_name: string;
      voucher_name: string;
      voucher_code: string;
      reward_type: number;
      percentage: number | null;
      discount_amount: number | null;
      max_price: number | null;
      min_basket_price: number;
      usage_quantity: number;
      current_usage: number;
      start_time: string;
      end_time: string;
      status: 'ongoing' | 'upcoming' | 'expired';
    }> = [];

    const discounts: Array<{
      discount_id: number;
      store_id: string;
      store_name: string;
      discount_name: string;
      start_time: string;
      end_time: string;
      status: string;
    }> = [];

    const tiktokActivities: Array<{
      id: string;
      title: string;
      activity_type: string;
      status: string;
      begin_time: string;
      end_time: string;
    }> = [];
    let tiktokScopeMissing = false;
    const diagnostics: Array<{ channel: string; store_name: string; ok: boolean; note: string }> = [];

    await Promise.all(
      stores.map(async (rawStore) => {
        try {
          if (rawStore.channel === 'shopee') {
            const fresh = await ensureFreshShopeeStore(supabase, rawStore);
            if (!fresh.ok || !fresh.store) {
              diagnostics.push({ channel: 'shopee', store_name: rawStore.store_name, ok: false, note: fresh.error || 'Token gagal refresh' });
              return;
            }
            const store = fresh.store;
            if (!shopeeStoreId) shopeeStoreId = store.id;
            const [vRes, dRes] = await Promise.all([
              fetchShopeeVouchers({ store, status: 'all', pageSize: 100 }),
              fetchShopeeDiscounts({ store, status: 'all', pageSize: 100 }),
            ]);
            for (const v of vRes.vouchers) {
              const st = Number(v.start_time || 0);
              const en = Number(v.end_time || 0);
              const derivedStatus: 'ongoing' | 'upcoming' | 'expired' =
                en < nowSec ? 'expired' : st > nowSec ? 'upcoming' : 'ongoing';
              vouchers.push({
                voucher_id: Number(v.voucher_id || 0),
                store_id: store.id,
                store_name: store.store_name,
                voucher_name: String(v.voucher_name || '-'),
                voucher_code: String(v.voucher_code || '-'),
                reward_type: Number(v.reward_type || 1),
                percentage: v.percentage != null ? Number(v.percentage) : null,
                discount_amount: v.discount_amount != null ? Number(v.discount_amount) : null,
                max_price: v.max_price != null ? Number(v.max_price) : null,
                min_basket_price: Number(v.min_basket_price || 0),
                usage_quantity: Number(v.usage_quantity || 0),
                current_usage: Number(v.current_usage || 0),
                start_time: toIso(st),
                end_time: toIso(en),
                status: derivedStatus,
              });
            }
            for (const d of dRes.discounts) {
              discounts.push({
                discount_id: Number(d.discount_id || 0),
                store_id: store.id,
                store_name: store.store_name,
                discount_name: String(d.discount_name || '-'),
                start_time: toIso(d.start_time),
                end_time: toIso(d.end_time),
                status: String(d.status || 'ongoing').toLowerCase(),
              });
            }
            diagnostics.push({
              channel: 'shopee',
              store_name: store.store_name,
              ok: vRes.ok || dRes.ok,
              note: `${vRes.vouchers.length} voucher · ${dRes.discounts.length} promo diskon`,
            });
          } else if (rawStore.channel === 'tiktok') {
            const fresh = await ensureFreshTikTokStore(supabase, rawStore);
            if (!fresh.ok || !fresh.store) {
              diagnostics.push({ channel: 'tiktok', store_name: rawStore.store_name, ok: false, note: fresh.error || 'Token gagal refresh' });
              return;
            }
            const ttRes = await fetchTikTokPromotions({ store: fresh.store, pageSize: 50 });
            if (ttRes.scope_missing) {
              tiktokScopeMissing = true;
              diagnostics.push({
                channel: 'tiktok',
                store_name: rawStore.store_name,
                ok: false,
                note: 'Scope Promotion TikTok belum diaktifkan di Partner Center (siap otomatis aktif begitu scope ditambahkan)',
              });
            } else if (ttRes.ok) {
              for (const a of ttRes.activities) {
                tiktokActivities.push({
                  id: String(a.id || ''),
                  title: String(a.title || '-'),
                  activity_type: String(a.activity_type || 'PROMO'),
                  status: String(a.status || 'ONGOING'),
                  begin_time: toIso(a.begin_time),
                  end_time: toIso(a.end_time),
                });
              }
              diagnostics.push({
                channel: 'tiktok',
                store_name: rawStore.store_name,
                ok: true,
                note: `${ttRes.activities.length} aktivitas promo`,
              });
            } else {
              diagnostics.push({ channel: 'tiktok', store_name: rawStore.store_name, ok: false, note: ttRes.error || 'Gagal tarik promo TikTok' });
            }
          }
        } catch (e) {
          diagnostics.push({
            channel: rawStore.channel,
            store_name: rawStore.store_name,
            ok: false,
            note: e instanceof Error ? e.message : 'Promo sync error',
          });
        }
      })
    );

    return {
      ok: true,
      shopee_store_id: shopeeStoreId,
      vouchers,
      discounts,
      tiktok_activities: tiktokActivities,
      tiktok_scope_missing: tiktokScopeMissing,
      diagnostics,
    };
  });

  return NextResponse.json({
    ...data,
    can_act: canActPromo,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner', 'admin_toko', 'admin_gudang'], 'produk');
  if (auth.errorResponse) return auth.errorResponse;
  if (auth.user.role === 'viewer') {
    return NextResponse.json({ ok: false, error: 'Forbidden: Akun Viewer hanya baca-saja.' }, { status: 403 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });

  const body = (await req.json().catch(() => ({}))) as {
    action?: 'create_shopee_voucher' | 'end_shopee_voucher' | 'end_shopee_discount';
    store_id?: string;
    voucher_id?: number;
    discount_id?: number;
    voucher_name?: string;
    voucher_code?: string;
    reward_type?: 1 | 2;
    discount_amount?: number;
    percentage?: number;
    max_price?: number;
    min_basket_price?: number;
    usage_quantity?: number;
    duration_days?: number;
  };

  if (!body.action || !body.store_id) {
    return NextResponse.json({ ok: false, error: 'Parameter action dan store_id wajib diisi.' }, { status: 400 });
  }

  const { data: rawStore } = await supabase
    .from('marketplace_stores')
    .select('*')
    .eq('id', body.store_id)
    .eq('channel', 'shopee')
    .maybeSingle();
  if (!rawStore) return NextResponse.json({ ok: false, error: 'Toko Shopee tidak ditemukan.' }, { status: 404 });

  const fresh = await ensureFreshShopeeStore(supabase, rawStore as MarketplaceStoreRecord);
  if (!fresh.ok || !fresh.store) {
    return NextResponse.json({ ok: false, error: fresh.error || 'Token Shopee gagal di-refresh.' }, { status: 400 });
  }

  if (body.action === 'create_shopee_voucher') {
    const nowSec = Math.floor(Date.now() / 1000);
    const startSec = nowSec + 180; // Shopee requires start_time slightly in the future
    const endSec = startSec + Math.max(1, Math.min(90, Number(body.duration_days || 7))) * 86400;
    const res = await createShopeeVoucher({
      store: fresh.store,
      voucherName: String(body.voucher_name || 'Voucher Sapapa').trim(),
      voucherCode: String(body.voucher_code || 'SP01').trim(),
      startTime: startSec,
      endTime: endSec,
      rewardType: body.reward_type === 2 ? 2 : 1,
      discountAmount: body.discount_amount != null && Number.isFinite(Number(body.discount_amount)) ? Number(body.discount_amount) : 5000,
      percentage: body.percentage != null && Number.isFinite(Number(body.percentage)) ? Number(body.percentage) : 10,
      maxPrice: body.max_price != null && Number.isFinite(Number(body.max_price)) ? Number(body.max_price) : 0,
      minBasketPrice: body.min_basket_price != null && Number.isFinite(Number(body.min_basket_price)) ? Number(body.min_basket_price) : 0,
      usageQuantity: body.usage_quantity != null && Number.isFinite(Number(body.usage_quantity)) ? Number(body.usage_quantity) : 200,
    });
    if (!res.ok) return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
    invalidateServerCache('promo:live:');
    await logActivity(auth.user, {
      module: 'produk',
      action: 'CREATE_SHOPEE_VOUCHER',
      target_id: String(res.voucher_id || ''),
      summary: `Buat voucher Shopee "${body.voucher_name}" (${body.voucher_code})`,
    });
    return NextResponse.json({ ok: true, voucher_id: res.voucher_id, message: 'Voucher Shopee berhasil dibuat & aktif!' });
  }

  if (body.action === 'end_shopee_voucher' && body.voucher_id) {
    const res = await endShopeeVoucher({ store: fresh.store, voucherId: Number(body.voucher_id) });
    if (!res.ok) return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
    invalidateServerCache('promo:live:');
    await logActivity(auth.user, {
      module: 'produk',
      action: 'END_SHOPEE_VOUCHER',
      target_id: String(body.voucher_id),
      summary: `Akhiri voucher Shopee #${body.voucher_id}`,
    });
    return NextResponse.json({ ok: true, message: `Voucher #${body.voucher_id} berhasil diakhiri.` });
  }

  if (body.action === 'end_shopee_discount' && body.discount_id) {
    const res = await endShopeeDiscount({ store: fresh.store, discountId: Number(body.discount_id) });
    if (!res.ok) return NextResponse.json({ ok: false, error: res.error }, { status: 400 });
    invalidateServerCache('promo:live:');
    await logActivity(auth.user, {
      module: 'produk',
      action: 'END_SHOPEE_DISCOUNT',
      target_id: String(body.discount_id),
      summary: `Akhiri promo diskon Shopee #${body.discount_id}`,
    });
    return NextResponse.json({ ok: true, message: `Promo diskon #${body.discount_id} berhasil diakhiri.` });
  }

  return NextResponse.json({ ok: false, error: 'Aksi promo tidak valid.' }, { status: 400 });
}
