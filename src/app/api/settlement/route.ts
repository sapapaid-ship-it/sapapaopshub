import { after, NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import { invalidatePersistentPrefix } from '@/lib/persistent-cache';
import {
  fetchShopeeEscrowDetail,
  fetchShopeeEscrowList,
  fetchTikTokStatements,
  fetchTikTokStatementTransactions,
  MarketplaceStoreRecord,
} from '@/lib/marketplace-connectors';
import { ensureFreshShopeeStore } from '@/lib/shopee-order-sync';
import { ensureFreshTikTokStore } from '@/lib/tiktok-order-sync';
import {
  parseShopeeEscrowDetail,
  parseTikTokFinanceTransaction,
} from '@/lib/marketplace-fees';
import {
  buildEmptyInTransitFunds,
  computeInTransitFunds,
} from '@/lib/in-transit-funds';

export const maxDuration = 60;
export const dynamic = 'force-dynamic';

function toIso(sec: unknown): string {
  const n = Number(sec || 0);
  if (!Number.isFinite(n) || n <= 0) return new Date().toISOString();
  return new Date(n > 1e12 ? n : n * 1000).toISOString();
}

function num(v: unknown): number {
  const n = Number(v ?? 0);
  return Number.isFinite(n) ? n : 0;
}

export interface TikTokStatementRow {
  id: string;
  payment_id: string;
  statement_time: string;
  payment_time: string | null;
  payment_status: string;
  revenue_amount: number;
  net_sales_amount: number;
  fee_amount: number;
  shipping_cost_amount: number;
  adjustment_amount: number;
  settlement_amount: number;
}

export interface TikTokTxRow {
  id: string;
  order_id: string;
  type: string;
  order_create_time: string | null;
  revenue_amount: number;
  settlement_amount: number;
  fee_tax_amount: number;
  shipping_cost_amount: number;
  return_shipping_fee: number;
  affiliate_commission: number;
  gmv_max_ad_fee: number;
  platform_dynamic_fee: number;
  cashback_xtra_fee: number;
}

export interface ShopeeEscrowRow {
  order_sn: string;
  release_time: string;
  payout_amount: number;
  buyer_total_amount: number | null;
  commission_fee: number | null;
  service_transaction_fee: number | null;
  return_shipping_fee: number | null;
  ams_affiliate_fee: number | null;
  ads_fee: number | null;
  seller_voucher: number | null;
  payment_method: string | null;
  detailed: boolean;
}

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      days: 14,
      tiktok_statements: [],
      tiktok_transactions: [],
      selected_statement_id: null,
      shopee_escrows: [],
      summary: {
        tiktok_settlement_total: 0,
        tiktok_revenue_total: 0,
        tiktok_fee_total: 0,
        tiktok_affiliate_sample: 0,
        tiktok_gmv_ads_sample: 0,
        tiktok_negative_count: 0,
        tiktok_negative_total: 0,
        tiktok_return_shipping_total: 0,
        shopee_payout_total: 0,
        shopee_order_count: 0,
        shopee_negative_count: 0,
        shopee_negative_total: 0,
        shopee_return_shipping_total: 0,
        shopee_ams_affiliate_sample: 0,
        shopee_commission_sample: 0,
      },
      in_transit_funds: buildEmptyInTransitFunds(45),
      diagnostics: [],
    });
  }

  const sp = req.nextUrl.searchParams;
  const rawDays = Number(sp.get('days'));
  const days = Number.isFinite(rawDays) && rawDays >= 1 ? Math.min(30, Math.floor(rawDays)) : 14;
  const requestedStatementId = sp.get('statement_id')?.trim() || '';
  const lookupOrderSn = sp.get('order_sn')?.trim() || '';
  const summaryOnly = sp.get('summary_only') === '1';
  const storeFilter = (sp.get('store') || 'all').trim();
  const force = sp.get('refresh') === '1';

  // Mode super cepat khusus widget Dashboard: hanya hitung ringkasan uang di jalan (tanpa call API eksternal)
  if (summaryOnly) {
    const inTransitFunds = await computeInTransitFunds(supabase, {
      windowDays: 45,
      storeFilter,
      includeOrders: false,
      bypassCache: force,
    });
    return NextResponse.json(
      { ok: true, in_transit_funds: inTransitFunds },
      { headers: { 'Cache-Control': 'private, max-age=30, stale-while-revalidate=90' } }
    );
  }

  // On-demand single Shopee order escrow lookup (cek lintas semua toko Shopee yang terhubung)
  if (lookupOrderSn) {
    const { data: shopeeStores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('status', 'connected')
      .eq('channel', 'shopee');
    const list = (shopeeStores ?? []) as MarketplaceStoreRecord[];
    if (list.length === 0) {
      return NextResponse.json({ ok: false, error: 'Toko Shopee belum terhubung.' }, { status: 404 });
    }
    let lastErr = 'Escrow pesanan tidak ditemukan.';
    for (const raw of list) {
      const fresh = await ensureFreshShopeeStore(supabase, raw);
      if (!fresh.ok || !fresh.store) {
        lastErr = fresh.error || lastErr;
        continue;
      }
      const det = await fetchShopeeEscrowDetail({ store: fresh.store, orderSn: lookupOrderSn });
      if (det.ok && det.order_income) {
        return NextResponse.json({ ok: true, order_sn: lookupOrderSn, store_name: raw.store_name, order_income: det.order_income });
      }
      if (det.error) lastErr = det.error;
    }
    return NextResponse.json({ ok: false, error: lastErr }, { status: 404 });
  }

  if (force) invalidateServerCache('settlement:live:');
  const cacheKey = `settlement:live:${days}:${requestedStatementId || 'latest'}`;

  const data = await getOrComputeCached(cacheKey, 60_000, async () => {
    const { data: rawStores } = await supabase
      .from('marketplace_stores')
      .select('*')
      .eq('status', 'connected')
      .in('channel', ['shopee', 'tiktok']);
    const stores = (rawStores ?? []) as MarketplaceStoreRecord[];
    const nowSec = Math.floor(Date.now() / 1000);
    const cutoffMs = (nowSec - days * 86400) * 1000;
    // Batas anggaran waktu API eksternal (34 detik) agar `/api/settlement` TIDAK PERNAH hit timeout 60 detik Vercel!
    const apiBudgetDeadline = Date.now() + 34_000;

    const tiktokStatements: TikTokStatementRow[] = [];
    const tiktokTransactions: TikTokTxRow[] = [];
    let selectedStatementId: string | null = null;
    const shopeeEscrows: ShopeeEscrowRow[] = [];
    const diagnostics: Array<{ channel: string; store_name: string; ok: boolean; count: number; error?: string }> = [];

    await Promise.all(
      stores.map(async (rawStore) => {
        if (rawStore.channel === 'tiktok') {
          try {
            const fresh = await ensureFreshTikTokStore(supabase, rawStore);
            if (!fresh.ok || !fresh.store) {
              diagnostics.push({ channel: 'tiktok', store_name: rawStore.store_name, ok: false, count: 0, error: fresh.error });
              return;
            }
            const stRes = await fetchTikTokStatements({ store: fresh.store, pageSize: 40 });
            if (!stRes.ok) {
              diagnostics.push({ channel: 'tiktok', store_name: rawStore.store_name, ok: false, count: 0, error: stRes.error });
              return;
            }
            for (const s of stRes.statements) {
              const stIso = toIso(s.statement_time);
              if (Date.parse(stIso) < cutoffMs) continue;
              tiktokStatements.push({
                id: String(s.id || ''),
                payment_id: String(s.payment_id || '-'),
                statement_time: stIso,
                payment_time: s.payment_time ? toIso(s.payment_time) : null,
                payment_status: String(s.payment_status || 'UNKNOWN'),
                revenue_amount: num(s.revenue_amount),
                net_sales_amount: num(s.net_sales_amount),
                fee_amount: num(s.fee_amount),
                shipping_cost_amount: num(s.shipping_cost_amount),
                adjustment_amount: num(s.adjustment_amount),
                settlement_amount: num(s.settlement_amount),
              });
            }

            if (!selectedStatementId) {
              selectedStatementId = requestedStatementId || tiktokStatements[0]?.id || null;
            }
            if (selectedStatementId) {
              let txToken: string | undefined;
              for (let txPage = 0; txPage < 3; txPage += 1) {
                const txRes = await fetchTikTokStatementTransactions({
                  store: fresh.store,
                  statementId: selectedStatementId,
                  pageSize: 100,
                  pageToken: txToken,
                });
                if (!txRes.ok) break;
                for (const t of txRes.transactions) {
                  // Gunakan parser kanonik `parseTikTokFinanceTransaction` agar 100% identik dengan Daftar Pesanan & Laba Rugi!
                  const parsed = parseTikTokFinanceTransaction(t);
                  const aff = parsed?.affiliate_commission ?? 0;
                  const gmvAds = parsed?.gmv_max_ads_fee ?? 0;
                  const dynFee = parsed
                    ? parsed.platform_commission + parsed.dynamic_commission
                    : 0;
                  const cashbackFee = parsed?.program_cashback_fee ?? 0;
                  tiktokTransactions.push({
                    id: String(t.id || t.order_id || Math.random()),
                    order_id: String(t.order_id || '-'),
                    type: String(t.type || 'ORDER'),
                    order_create_time: t.order_create_time ? toIso(t.order_create_time) : null,
                    revenue_amount: parsed?.seller_revenue ?? num(t.revenue_amount),
                    settlement_amount: parsed?.net_settlement ?? num(t.settlement_amount),
                    fee_tax_amount: parsed ? -parsed.total_fees : num(t.fee_tax_amount),
                    shipping_cost_amount: num(t.shipping_cost_amount),
                    return_shipping_fee: parsed?.return_shipping_fee ?? 0,
                    affiliate_commission: aff,
                    gmv_max_ad_fee: gmvAds,
                    platform_dynamic_fee: dynFee,
                    cashback_xtra_fee: cashbackFee,
                  });
                }
                if (!txRes.nextPageToken) break;
                txToken = txRes.nextPageToken;
              }
            }
            diagnostics.push({
              channel: 'tiktok',
              store_name: rawStore.store_name,
              ok: true,
              count: tiktokStatements.length,
            });
          } catch (e) {
            diagnostics.push({
              channel: 'tiktok',
              store_name: rawStore.store_name,
              ok: false,
              count: 0,
              error: e instanceof Error ? e.message : 'TikTok Finance error',
            });
          }
        } else if (rawStore.channel === 'shopee') {
          try {
            const fresh = await ensureFreshShopeeStore(supabase, rawStore);
            if (!fresh.ok || !fresh.store) {
              diagnostics.push({ channel: 'shopee', store_name: rawStore.store_name, ok: false, count: 0, error: fresh.error });
              return;
            }
            const store = fresh.store;
            const seenSn = new Set<string>();
            const rawList: Array<{ order_sn: string; payout_amount: number; escrow_release_time: number }> = [];
            // Shopee get_escrow_list max 15 days per call -> chunk in 14-day windows
            let endSec = nowSec;
            let rem = days;
            let lastErr: string | undefined;
            while (rem > 0 && Date.now() < apiBudgetDeadline) {
              const span = Math.min(14, rem);
              const startSec = endSec - span * 86400;
              for (let pageNo = 1; pageNo <= 25; pageNo += 1) {
                if (Date.now() >= apiBudgetDeadline) break;
                const res = await fetchShopeeEscrowList({
                  store,
                  releaseTimeFrom: startSec,
                  releaseTimeTo: endSec,
                  pageNo,
                  pageSize: 100,
                });
                if (!res.ok) {
                  lastErr = res.error;
                  break;
                }
                for (const item of res.escrow_list) {
                  if (!item.order_sn || seenSn.has(item.order_sn)) continue;
                  seenSn.add(item.order_sn);
                  rawList.push(item);
                }
                if (!res.more) break;
              }
              endSec = startSec;
              rem -= span;
            }

            rawList.sort((a, b) => b.escrow_release_time - a.escrow_release_time);

            // Enrich pesanan minus (payout < 0) + escrow terbaru secara paralel (concurrency 10 + deadline guard anti-timeout 60s!)
            const detailMap = new Map<string, Record<string, unknown>>();
            const negEntries = rawList.filter((e) => Number(e.payout_amount || 0) < 0).slice(0, 16);
            const negSnSet = new Set(negEntries.map((e) => e.order_sn));
            const toDetail = [
              ...negEntries,
              ...rawList.filter((e) => !negSnSet.has(e.order_sn)).slice(0, 14),
            ];
            for (let i = 0; i < toDetail.length; i += 10) {
              if (Date.now() >= apiBudgetDeadline) break;
              const slice = toDetail.slice(i, i + 10);
              await Promise.all(
                slice.map(async (entry) => {
                  const d = await fetchShopeeEscrowDetail({ store, orderSn: entry.order_sn });
                  if (d.ok && d.order_income) {
                    detailMap.set(entry.order_sn, d.order_income);
                  }
                })
              );
            }

            for (const entry of rawList) {
              const inc = detailMap.get(entry.order_sn);
              if (inc) {
                // Gunakan parser kanonik `parseShopeeEscrowDetail` agar 100% identik dengan Daftar Pesanan & Laba Rugi!
                const parsedSh = parseShopeeEscrowDetail(inc);
                const itemsArr = Array.isArray(inc.items) ? (inc.items as Array<Record<string, unknown>>) : [];
                const amsFee = parsedSh
                  ? parsedSh.affiliate_commission
                  : Math.max(
                      num(inc.order_ams_commission_fee),
                      itemsArr.reduce((s, it) => s + num(it.ams_commission_fee), 0)
                    );
                const sellerVoucher =
                  num(inc.voucher_from_seller) ||
                  itemsArr.reduce((s, it) => s + num(it.discount_from_voucher_seller), 0);
                const serviceFee = parsedSh
                  ? parsedSh.program_cashback_fee + parsedSh.fixed_process_fee + parsedSh.other_fee
                  : num(inc.service_fee) +
                    num(inc.seller_transaction_fee) +
                    num(inc.credit_card_transaction_fee) +
                    num(inc.delivery_seller_protection_fee_premium_amount);
                shopeeEscrows.push({
                  order_sn: entry.order_sn,
                  release_time: toIso(entry.escrow_release_time),
                  payout_amount: parsedSh?.net_settlement ?? num(inc.escrow_amount_after_adjustment ?? inc.escrow_amount ?? entry.payout_amount),
                  buyer_total_amount: parsedSh?.buyer_paid ?? num(inc.buyer_total_amount),
                  commission_fee: parsedSh?.platform_commission ?? num(inc.commission_fee),
                  service_transaction_fee: serviceFee,
                  return_shipping_fee: parsedSh?.return_shipping_fee ?? num(inc.reverse_shipping_fee),
                  ams_affiliate_fee: amsFee,
                  ads_fee: parsedSh?.gmv_max_ads_fee ?? num(inc.ads_escrow_top_up_fee_or_technical_support_fee),
                  seller_voucher: sellerVoucher,
                  payment_method: inc.buyer_payment_method ? String(inc.buyer_payment_method) : null,
                  detailed: true,
                });
              } else {
                shopeeEscrows.push({
                  order_sn: entry.order_sn,
                  release_time: toIso(entry.escrow_release_time),
                  payout_amount: entry.payout_amount,
                  buyer_total_amount: null,
                  commission_fee: null,
                  service_transaction_fee: null,
                  return_shipping_fee: null,
                  ams_affiliate_fee: null,
                  ads_fee: null,
                  seller_voucher: null,
                  payment_method: null,
                  detailed: false,
                });
              }
            }
            diagnostics.push({
              channel: 'shopee',
              store_name: rawStore.store_name,
              ok: rawList.length > 0 || !lastErr,
              count: rawList.length,
              error: lastErr,
            });
          } catch (e) {
            diagnostics.push({
              channel: 'shopee',
              store_name: rawStore.store_name,
              ok: false,
              count: 0,
              error: e instanceof Error ? e.message : 'Shopee Escrow error',
            });
          }
        }
      })
    );

    const negTtTxs = tiktokTransactions.filter((t) => t.settlement_amount < 0);
    const negShpEscs = shopeeEscrows.filter((r) => r.payout_amount < 0);
    const summary = {
      tiktok_settlement_total: tiktokStatements.reduce((s, r) => s + r.settlement_amount, 0),
      tiktok_revenue_total: tiktokStatements.reduce((s, r) => s + r.revenue_amount, 0),
      tiktok_fee_total: tiktokStatements.reduce((s, r) => s + Math.abs(r.fee_amount), 0),
      tiktok_affiliate_sample: tiktokTransactions.reduce((s, t) => s + t.affiliate_commission, 0),
      tiktok_gmv_ads_sample: tiktokTransactions.reduce((s, t) => s + t.gmv_max_ad_fee, 0),
      tiktok_negative_count: negTtTxs.length,
      tiktok_negative_total: negTtTxs.reduce((s, t) => s + t.settlement_amount, 0),
      tiktok_return_shipping_total: tiktokTransactions.reduce((s, t) => s + (t.return_shipping_fee || 0), 0),
      shopee_payout_total: shopeeEscrows.reduce((s, r) => s + r.payout_amount, 0),
      shopee_order_count: shopeeEscrows.length,
      shopee_negative_count: negShpEscs.length,
      shopee_negative_total: negShpEscs.reduce((s, r) => s + r.payout_amount, 0),
      shopee_return_shipping_total: shopeeEscrows.reduce((s, r) => s + (r.return_shipping_fee || 0), 0),
      shopee_ams_affiliate_sample: shopeeEscrows.reduce((s, r) => s + (r.ams_affiliate_fee || 0), 0),
      shopee_commission_sample: shopeeEscrows.reduce((s, r) => s + (r.commission_fee || 0), 0),
    };

    const liveReleasedOrderNos = new Set<string>();
    const liveReleasedShopee: string[] = [];
    const liveReleasedTiktok: string[] = [];
    for (const e of shopeeEscrows) {
      if (e.order_sn) {
        const sn = String(e.order_sn).trim();
        liveReleasedOrderNos.add(sn);
        liveReleasedShopee.push(sn);
      }
    }
    for (const t of tiktokTransactions) {
      if (t.order_id && t.order_id !== '-') {
        const oid = String(t.order_id).trim();
        liveReleasedOrderNos.add(oid);
        liveReleasedTiktok.push(oid);
      }
    }

    const inTransitFunds = await computeInTransitFunds(supabase, {
      windowDays: 45,
      includeOrders: true,
      maxOrdersList: 1200,
      liveReleasedOrderNos,
      bypassCache: force,
    });

    // Khusus Owner (BUKAN Viewer agar tetap 100% read-only): sinkronkan status `settled` ke DB secara non-blocking
    // di belakang layar via after() agar Dashboard & Neraca otomatis ikut akurat tanpa memperlambat respons!
    if (
      auth.user.role === 'owner' &&
      (liveReleasedShopee.length > 0 || liveReleasedTiktok.length > 0)
    ) {
      const syncBackTask = async () => {
        try {
          let touched = false;
          for (let i = 0; i < liveReleasedShopee.length; i += 100) {
            const chunk = liveReleasedShopee.slice(i, i + 100);
            const { count } = await supabase
              .from('orders')
              .update({ settlement_status: 'settled' }, { count: 'exact' })
              .eq('channel', 'shopee')
              .neq('settlement_status', 'settled')
              .in('order_no', chunk);
            if ((count ?? 0) > 0) touched = true;
            await supabase
              .from('shipments')
              .update({ settlement_status: 'settled' })
              .eq('channel', 'shopee')
              .neq('settlement_status', 'settled')
              .in('order_no', chunk);
            await supabase
              .from('shipments')
              .update({ delivery_status: 'delivered' })
              .eq('channel', 'shopee')
              .eq('delivery_status', 'shipped')
              .in('order_no', chunk);
          }
          for (let i = 0; i < liveReleasedTiktok.length; i += 100) {
            const chunk = liveReleasedTiktok.slice(i, i + 100);
            const { count } = await supabase
              .from('orders')
              .update({ settlement_status: 'settled' }, { count: 'exact' })
              .eq('channel', 'tiktok')
              .neq('settlement_status', 'settled')
              .in('order_no', chunk);
            if ((count ?? 0) > 0) touched = true;
            await supabase
              .from('shipments')
              .update({ settlement_status: 'settled' })
              .eq('channel', 'tiktok')
              .neq('settlement_status', 'settled')
              .in('order_no', chunk);
            await supabase
              .from('shipments')
              .update({ delivery_status: 'delivered' })
              .eq('channel', 'tiktok')
              .eq('delivery_status', 'shipped')
              .in('order_no', chunk);
          }
          if (touched) {
            invalidateServerCache('in-transit-funds:');
            await invalidatePersistentPrefix(supabase, 'in-transit:');
          }
        } catch {
          // non-fatal
        }
      };
      try {
        after(syncBackTask);
      } catch {
        // ignore outside request context
      }
    }

    return {
      ok: true,
      days,
      selected_statement_id: selectedStatementId,
      tiktok_statements: tiktokStatements,
      tiktok_transactions: tiktokTransactions,
      shopee_escrows: shopeeEscrows,
      summary,
      in_transit_funds: inTransitFunds,
      diagnostics,
    };
  });

  return NextResponse.json(data);
}
