import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requirePermission } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { fetchAllRows } from '@/lib/supabase-paginate';
import {
  buildEstimatedOrderFeeBreakdown,
  ChannelFeeSettingRow,
  decodeOrderNotesWithFees,
  OrderFeeBreakdown,
} from '@/lib/marketplace-fees';

export type SellerCenterStage =
  | 'semua'
  | 'perlu_dikirim'
  | 'dikirim'
  | 'selesai'
  | 'retur'
  | 'dibatalkan';

interface OrderDbRow {
  id: string;
  order_no: string;
  channel: string;
  store_name: string | null;
  order_date: string;
  customer_name: string | null;
  customer_phone: string | null;
  status: string;
  gross_amount: number;
  admin_fee: number;
  net_amount: number;
  total_hpp: number;
  notes: string | null;
  created_at: string;
}

interface OrderItemDbRow {
  id: string;
  order_id: string;
  variant_id: string | null;
  sku: string;
  product_name: string | null;
  qty: number;
  unit_price: number;
  unit_hpp: number;
  subtotal: number;
}

interface ShipmentDbRow {
  id: string;
  tracking_no: string;
  order_no: string | null;
  channel: string;
  courier: string | null;
  delivery_status: string;
  shipped_at: string | null;
  scanned_by: string | null;
  courier_last_status: string | null;
  item_summary: string | null;
  order_note: string | null;
}

interface ReturnDbRow {
  id: string;
  order_no: string | null;
  tracking_no: string | null;
  reason: string | null;
  return_status: string | null;
  arrival_status: string | null;
}

function resolveStage(
  order: OrderDbRow,
  ship: ShipmentDbRow | undefined,
  ret: ReturnDbRow | undefined
): Exclude<SellerCenterStage, 'semua'> {
  const ordStatus = String(order.status || '').toLowerCase();
  const shipStatus = String(ship?.delivery_status || '').toLowerCase();
  const noteStr = `${order.notes || ''} ${ship?.order_note || ''}`.toUpperCase();

  if (
    shipStatus === 'returned' ||
    Boolean(ret) ||
    noteStr.includes('[TO_RETURN') ||
    ordStatus === 'returned'
  ) {
    return 'retur';
  }
  if (ordStatus === 'cancelled' || shipStatus === 'cancelled') {
    return 'dibatalkan';
  }
  if (shipStatus === 'delivered') {
    return 'selesai';
  }
  if (shipStatus === 'shipped') {
    return 'dikirim';
  }
  return 'perlu_dikirim';
}

export async function GET(req: NextRequest) {
  const { errorResponse } = await requirePermission('resi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      orders: [],
      counts: { semua: 0, perlu_dikirim: 0, dikirim: 0, selesai: 0, retur: 0, dibatalkan: 0 },
      summary: {
        total_omzet: 0,
        total_admin_fee: 0,
        avg_fee_pct: 0,
        total_net_settlement: 0,
        total_hpp: 0,
        total_ads: 0,
        acos_pct: 0,
        roas: 0,
        est_profit: 0,
        net_profit_after_ads: 0,
        total_orders: 0,
      },
      couriers: [],
      stores: [],
      total: 0,
      page: 1,
      limit: 30,
    });
  }

  const sp = req.nextUrl.searchParams;
  const stage = (sp.get('stage') || 'semua').toLowerCase() as SellerCenterStage;
  const channel = (sp.get('channel') || 'all').toLowerCase();
  const courierFilter = (sp.get('courier') || 'all').trim();
  const paymentFilter = (sp.get('payment') || 'all').toLowerCase();
  const dateFrom = (sp.get('date_from') || '').trim();
  const dateTo = (sp.get('date_to') || '').trim();
  const q = (sp.get('q') || '').trim().toLowerCase();
  const page = Math.max(1, Number(sp.get('page') || 1));
  const limit = Math.min(100, Math.max(10, Number(sp.get('limit') || 30)));

  const [
    { data: orders },
    { data: shipments },
    { data: returns },
    { data: feeSettingsRaw },
    { data: adsRows },
  ] = await Promise.all([
    fetchAllRows<OrderDbRow>(
      (from, to) =>
        supabase
          .from('orders')
          .select(
            'id, order_no, channel, store_name, order_date, customer_name, customer_phone, status, gross_amount, admin_fee, net_amount, total_hpp, notes, created_at'
          )
          .order('created_at', { ascending: false })
          .range(from, to),
      { pageSize: 1000, maxRows: 5000 }
    ),
    fetchAllRows<ShipmentDbRow>(
      (from, to) =>
        supabase
          .from('shipments')
          .select(
            'id, tracking_no, order_no, channel, courier, delivery_status, shipped_at, scanned_by, courier_last_status, item_summary, order_note'
          )
          .not('order_no', 'is', null)
          .range(from, to),
      { pageSize: 1000, maxRows: 6000 }
    ),
    fetchAllRows<ReturnDbRow>(
      (from, to) =>
        supabase
          .from('returns')
          .select('id, order_no, tracking_no, reason, return_status, arrival_status')
          .range(from, to),
      { pageSize: 1000, maxRows: 3000 }
    ),
    supabase.from('marketplace_fee_settings').select('*'),
    supabase
      .from('ad_spends')
      .select('ad_date, platform, spend_amount')
      .order('ad_date', { ascending: false })
      .limit(200),
  ]);

  const feeSettingByChannel = new Map<string, ChannelFeeSettingRow>();
  for (const fs of (feeSettingsRaw ?? []) as ChannelFeeSettingRow[]) {
    feeSettingByChannel.set(String(fs.channel).toLowerCase(), fs);
  }

  const shipByOrderNo = new Map<string, ShipmentDbRow>();
  for (const s of shipments) {
    if (s.order_no) shipByOrderNo.set(s.order_no.trim(), s);
  }
  const retByOrderNo = new Map<string, ReturnDbRow>();
  const retByTracking = new Map<string, ReturnDbRow>();
  for (const r of returns) {
    if (r.order_no) retByOrderNo.set(r.order_no.trim(), r);
    if (r.tracking_no) retByTracking.set(r.tracking_no.trim().toUpperCase(), r);
  }

  const couriersSet = new Set<string>();
  const storesSet = new Set<string>();

  const baseRows = orders
    .map((o) => {
      const ship = shipByOrderNo.get(o.order_no.trim());
      const ret =
        retByOrderNo.get(o.order_no.trim()) ||
        (ship?.tracking_no ? retByTracking.get(ship.tracking_no.trim().toUpperCase()) : undefined);
      const computedStage = resolveStage(o, ship, ret);
      const decoded = decodeOrderNotesWithFees(o.notes);
      const cleanNote = decoded.cleanNote;
      const isCod =
        cleanNote.toUpperCase().includes('COD') &&
        !cleanNote.toUpperCase().includes('NON-COD');
      const courier = ship?.courier || 'Belum Ada Resi';
      if (ship?.courier) couriersSet.add(ship.courier);
      if (o.store_name) storesSet.add(o.store_name);

      const gross = Number(o.gross_amount || 0);
      const feeBreakdown: OrderFeeBreakdown =
        decoded.breakdown ||
        buildEstimatedOrderFeeBreakdown({
          channel: o.channel,
          sellerRevenue: gross,
          feeSetting: feeSettingByChannel.get(o.channel.toLowerCase()) ?? null,
        });

      const effectiveFees = computedStage === 'dibatalkan' ? 0 : feeBreakdown.total_fees;
      const effectiveNet = computedStage === 'dibatalkan' ? 0 : feeBreakdown.net_settlement;

      return {
        order: o,
        cleanNote,
        feeBreakdown,
        effectiveFees,
        effectiveNet,
        ship,
        ret,
        stage: computedStage,
        isCod,
        courier,
      };
    })
    .filter((row) => {
      if (channel !== 'all' && row.order.channel.toLowerCase() !== channel) return false;
      if (courierFilter !== 'all' && row.courier !== courierFilter) return false;
      if (paymentFilter === 'cod' && !row.isCod) return false;
      if (paymentFilter === 'non_cod' && row.isCod) return false;
      if (dateFrom && row.order.order_date < dateFrom) return false;
      if (dateTo && row.order.order_date > dateTo) return false;
      if (q) {
        const hay = [
          row.order.order_no,
          row.order.customer_name || '',
          row.order.store_name || '',
          row.ship?.tracking_no || '',
          row.ship?.item_summary || '',
          row.cleanNote,
        ]
          .join(' ')
          .toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

  const counts = {
    semua: baseRows.length,
    perlu_dikirim: 0,
    dikirim: 0,
    selesai: 0,
    retur: 0,
    dibatalkan: 0,
  };
  for (const r of baseRows) {
    counts[r.stage] += 1;
  }

  const stageFiltered =
    stage === 'semua' ? baseRows : baseRows.filter((r) => r.stage === stage);

  let totalOmzet = 0;
  let totalAdminFee = 0;
  let totalNetSettlement = 0;
  let totalHpp = 0;
  let totalOrderGmvMaxAds = 0;
  let minOrderDate = '';
  let maxOrderDate = '';

  for (const r of stageFiltered) {
    if (r.order.order_date) {
      if (!minOrderDate || r.order.order_date < minOrderDate) minOrderDate = r.order.order_date;
      if (!maxOrderDate || r.order.order_date > maxOrderDate) maxOrderDate = r.order.order_date;
    }
    if (r.stage !== 'dibatalkan') {
      totalOmzet += Number(r.order.gross_amount || 0);
      totalAdminFee += r.effectiveFees;
      totalNetSettlement += r.effectiveNet;
      totalHpp += Number(r.order.total_hpp || 0);
      totalOrderGmvMaxAds += Number(r.feeBreakdown.gmv_max_ads_fee || 0);
    }
  }

  // Hitung Biaya Ads yang relevan dengan rentang tanggal & channel aktif
  const effectiveFrom = dateFrom || minOrderDate;
  const effectiveTo = dateTo || maxOrderDate;
  let totalAdsFromTable = 0;
  for (const a of (adsRows ?? []) as Array<{
    ad_date?: string;
    platform?: string;
    spend_amount?: number;
  }>) {
    const dt = String(a.ad_date || '');
    const plat = String(a.platform || '').toLowerCase();
    if (effectiveFrom && dt < effectiveFrom) continue;
    if (effectiveTo && dt > effectiveTo) continue;
    if (channel === 'tiktok' && !plat.includes('tiktok')) continue;
    if (channel === 'shopee' && !plat.includes('shopee')) continue;
    if (channel === 'lazada' && !plat.includes('lazada')) continue;
    if (channel === 'reseller') continue;
    totalAdsFromTable += Number(a.spend_amount || 0);
  }

  // Anti double-counting: GMV Max Ads yang sudah dipotong di settlement order tidak boleh dipotong 2x
  const totalAds = Math.max(totalAdsFromTable, totalOrderGmvMaxAds);
  const extraAdsNotInOrderFees = Math.max(0, totalAds - totalOrderGmvMaxAds);
  const avgFeePct =
    totalOmzet > 0 ? Number(((totalAdminFee / totalOmzet) * 100).toFixed(2)) : 0;
  const acosPct = totalOmzet > 0 ? Number(((totalAds / totalOmzet) * 100).toFixed(2)) : 0;
  const roas = totalAds > 0 ? Number((totalOmzet / totalAds).toFixed(2)) : 0;
  const estProfit = totalNetSettlement - totalHpp;
  const netProfitAfterAds = estProfit - extraAdsNotInOrderFees;

  const startIdx = (page - 1) * limit;
  const pageSlice = stageFiltered.slice(startIdx, startIdx + limit);

  const pageOrderIds = pageSlice.map((r) => r.order.id);
  const itemsByOrderId = new Map<string, OrderItemDbRow[]>();
  if (pageOrderIds.length > 0) {
    const { data: itemRows } = await supabase
      .from('order_items')
      .select('id, order_id, variant_id, sku, product_name, qty, unit_price, unit_hpp, subtotal')
      .in('order_id', pageOrderIds);
    for (const it of (itemRows ?? []) as OrderItemDbRow[]) {
      if (!itemsByOrderId.has(it.order_id)) itemsByOrderId.set(it.order_id, []);
      itemsByOrderId.get(it.order_id)!.push(it);
    }
  }

  const enriched = pageSlice.map((r) => {
    const items = itemsByOrderId.get(r.order.id) ?? [];
    const totalQty = items.reduce((s, it) => s + Math.max(1, Number(it.qty || 1)), 0);
    const gross = Number(r.order.gross_amount || 0);
    const hpp = Number(r.order.total_hpp || 0);
    return {
      id: r.order.id,
      order_no: r.order.order_no,
      channel: r.order.channel,
      store_name: r.order.store_name || '-',
      order_date: r.order.order_date,
      created_at: r.order.created_at,
      customer_name: r.order.customer_name || 'Customer',
      customer_phone: r.order.customer_phone,
      order_status: r.order.status,
      stage: r.stage,
      is_cod: r.isCod,
      gross_amount: gross,
      admin_fee: r.effectiveFees,
      admin_fee_pct: r.stage === 'dibatalkan' ? 0 : r.feeBreakdown.total_fees_pct,
      net_amount: r.effectiveNet,
      total_hpp: hpp,
      est_profit: r.stage === 'dibatalkan' ? 0 : r.effectiveNet - hpp,
      fee_breakdown: r.feeBreakdown,
      notes: r.cleanNote,
      total_qty: totalQty || 1,
      items,
      shipment: r.ship
        ? {
            id: r.ship.id,
            tracking_no: r.ship.tracking_no,
            courier: r.ship.courier || 'Lainnya',
            delivery_status: r.ship.delivery_status,
            shipped_at: r.ship.shipped_at,
            scanned_by: r.ship.scanned_by,
            courier_last_status: r.ship.courier_last_status,
          }
        : null,
      return_info: r.ret
        ? {
            id: r.ret.id,
            reason: r.ret.reason,
            return_status: r.ret.return_status,
            arrival_status: r.ret.arrival_status,
          }
        : null,
    };
  });

  return NextResponse.json({
    ok: true,
    orders: enriched,
    counts,
    summary: {
      total_omzet: totalOmzet,
      total_admin_fee: totalAdminFee,
      avg_fee_pct: avgFeePct,
      total_net_settlement: totalNetSettlement,
      total_hpp: totalHpp,
      total_ads: totalAds,
      acos_pct: acosPct,
      roas,
      est_profit: estProfit,
      net_profit_after_ads: netProfitAfterAds,
      total_orders: stageFiltered.length,
    },
    couriers: Array.from(couriersSet).sort(),
    stores: Array.from(storesSet).sort(),
    total: stageFiltered.length,
    page,
    limit,
  });
}

export async function PATCH(req: NextRequest) {
  const { user, errorResponse } = await requirePermission('resi');
  if (errorResponse) return errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({ ok: false, error: 'Database belum terhubung.' }, { status: 503 });
  }

  const body = (await req.json().catch(() => ({}))) as {
    order_no?: string;
    target_stage?: 'perlu_dikirim' | 'dikirim' | 'selesai' | 'retur' | 'dibatalkan';
  };
  const orderNo = String(body.order_no || '').trim();
  const target = body.target_stage;
  if (!orderNo || !target) {
    return NextResponse.json(
      { ok: false, error: 'order_no dan target_stage wajib diisi.' },
      { status: 400 }
    );
  }

  const deliveryMap: Record<
    NonNullable<typeof target>,
    'pending_scan' | 'shipped' | 'delivered' | 'returned' | 'cancelled'
  > = {
    perlu_dikirim: 'pending_scan',
    dikirim: 'shipped',
    selesai: 'delivered',
    retur: 'returned',
    dibatalkan: 'cancelled',
  };
  const nextDeliveryStatus = deliveryMap[target];

  const { data: ord } = await supabase
    .from('orders')
    .select('id, channel, store_name, status')
    .eq('order_no', orderNo)
    .maybeSingle();

  if (!ord) {
    return NextResponse.json({ ok: false, error: 'Pesanan tidak ditemukan.' }, { status: 404 });
  }

  const nextOrderStatus = target === 'dibatalkan' ? 'cancelled' : 'completed';
  await supabase.from('orders').update({ status: nextOrderStatus }).eq('id', ord.id);

  const { data: existingShip } = await supabase
    .from('shipments')
    .select('id')
    .eq('order_no', orderNo)
    .maybeSingle();

  if (existingShip) {
    await supabase
      .from('shipments')
      .update({
        delivery_status: nextDeliveryStatus,
        scanned_by: user.full_name || user.username,
      })
      .eq('id', existingShip.id);
  } else {
    await supabase.from('shipments').insert({
      tracking_no: `ORD-${orderNo}`,
      order_no: orderNo,
      channel: ord.channel || 'tiktok',
      courier: 'Manual',
      delivery_status: nextDeliveryStatus,
      shipped_at: new Date().toISOString(),
      scanned_by: user.full_name || user.username,
      store_name: ord.store_name,
    });
  }

  await logActivity(user, {
    module: 'resi',
    action: 'update_order_stage',
    target_id: orderNo,
    summary: `Mengubah status pesanan ${orderNo} -> ${target.replace('_', ' ')}`,
  });

  return NextResponse.json({ ok: true, order_no: orderNo, stage: target });
}
