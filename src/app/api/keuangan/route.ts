import { NextRequest, NextResponse } from 'next/server';
import { requireRole } from '@/lib/auth';
import { logActivity } from '@/lib/activity-logger';
import { getSupabaseAdmin } from '@/lib/supabase';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached, invalidateServerCache } from '@/lib/server-ttl-cache';
import {
  DEMO_BALANCE_SHEET_ITEMS,
  DEMO_INCOME_STATEMENT,
  DEMO_INVENTORY_VALUATION,
} from '@/lib/demo-data';
import { getTodayDateWIB } from '@/lib/format';
import { BalanceSheetGroup, IncomeStatementData } from '@/lib/types';
import { decodeOrderNotesWithFees } from '@/lib/marketplace-fees';
import { DEFAULT_OPS_PACKING_PER_PCS } from '@/lib/margin';
import { applyAdsPpn } from '@/lib/ads-tax';

export const maxDuration = 60;

function getPrevMonthStr(ym: string): string {
  const [y, m] = ym.split('-').map(Number);
  if (!y || !m) return ym;
  const d = new Date(Date.UTC(y, m - 2, 1));
  return `${d.getUTCFullYear()}-${String(d.getUTCMonth() + 1).padStart(2, '0')}`;
}

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;

  const rawMonthParam = req.nextUrl.searchParams.get('month') || '';
  const monthParam = /^\d{4}-\d{2}$/.test(rawMonthParam)
    ? rawMonthParam
    : getTodayDateWIB().slice(0, 7);
  const startParam = req.nextUrl.searchParams.get('start') || '';
  const endParam = req.nextUrl.searchParams.get('end') || '';

  const supabase = getSupabaseAdmin();

  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      income_statement: {
        ...DEMO_INCOME_STATEMENT,
        period_label:
          startParam && endParam ? `${startParam} s/d ${endParam}` : monthParam,
      },
      prev_income_statement: {
        ...DEMO_INCOME_STATEMENT,
        period_label: getPrevMonthStr(monthParam),
        pendapatan_kotor: Math.round(DEMO_INCOME_STATEMENT.pendapatan_kotor * 0.91),
        biaya_ads: Math.round(DEMO_INCOME_STATEMENT.biaya_ads * 0.95),
        total_hpp: Math.round(DEMO_INCOME_STATEMENT.total_hpp * 0.92),
        laba_bersih: Math.round(DEMO_INCOME_STATEMENT.laba_bersih * 0.88),
      },
      inventory_valuation: DEMO_INVENTORY_VALUATION,
      auto_balance: {
        konveksi_debt: 4_500_000,
        konveksi_unpaid_count: 2,
        marketplace_receivable: 12_850_000,
        marketplace_unpaid_orders: 98,
      },
      balance_sheet_items: DEMO_BALANCE_SHEET_ITEMS,
      accumulated_net_profit: DEMO_INCOME_STATEMENT.laba_bersih,
    });
  }

  const { invRes, bsRes, allMonthsRes, konvDebtRes, mpRecRes } = await getOrComputeCached(
    'keuangan:base',
    120_000,
    async () => {
      const [iRes, bRes, mRes, kRes, recRes] = await Promise.all([
        supabase.from('v_inventory_valuation').select('*').maybeSingle(),
        supabase
          .from('balance_sheet_items')
          .select('*')
          .order('group_type', { ascending: true })
          .order('id', { ascending: true }),
        supabase.from('v_monthly_income_statement').select('*'),
        fetchAllRows<{ remaining_amount?: number }>((from, to) =>
          supabase
            .from('konveksi_purchases')
            .select('id, remaining_amount')
            .in('payment_status', ['unpaid', 'partial'])
            .order('id', { ascending: true })
            .range(from, to)
        ),
        (async () => {
          const { data } = await fetchAllRows<{ net_amount?: number }>(
            (from, to) =>
              supabase
                .from('orders')
                .select('id, net_amount')
                .not('status', 'in', '("cancelled","returned")')
                .in('channel', ['shopee', 'tiktok', 'lazada'])
                .eq('settlement_status', 'unpaid')
                .order('id', { ascending: true })
                .range(from, to),
            { pageSize: 1000, maxRows: 50000, initialParallel: true }
          );
          const totalRec = data.reduce((s, r) => s + Number(r.net_amount || 0), 0);
          return { totalRec: Math.round(totalRec), countOrders: data.length };
        })(),
      ]);
      return { invRes: iRes, bsRes: bRes, allMonthsRes: mRes, konvDebtRes: kRes, mpRecRes: recRes };
    }
  );

  const konvRows = (konvDebtRes.error ? [] : konvDebtRes.data ?? []) as Array<{
    remaining_amount?: number;
  }>;
  const autoKonveksiDebt = Math.round(
    konvRows.reduce((s, r) => s + Number(r.remaining_amount || 0), 0)
  );
  const autoBalance = {
    konveksi_debt: autoKonveksiDebt,
    konveksi_unpaid_count: konvRows.length,
    marketplace_receivable: mpRecRes.totalRec,
    marketplace_unpaid_orders: mpRecRes.countOrders,
  };

  let incomeStatement: IncomeStatementData;

  const isCustomRange = Boolean(startParam && endParam);
  const dateRe = /^\d{4}-\d{2}-\d{2}$/;
  if (isCustomRange && (!dateRe.test(startParam) || !dateRe.test(endParam))) {
    return NextResponse.json(
      { ok: false, error: 'Format tanggal start/end harus YYYY-MM-DD.' },
      { status: 400 }
    );
  }

  let effectiveStart = startParam;
  let effectiveEnd = endParam;
  let effectivePeriodLabel = `${startParam} s/d ${endParam}`;
  if (!isCustomRange) {
    const [mY, mM] = monthParam.split('-').map(Number);
    const lastDay = mY && mM ? new Date(Date.UTC(mY, mM, 0)).getUTCDate() : 31;
    effectiveStart = `${monthParam}-01`;
    effectiveEnd = `${monthParam}-${String(lastDay).padStart(2, '0')}`;
    effectivePeriodLabel = monthParam;
  }

  const computePeriodIncomeStatement = async (
    pStart: string,
    pEnd: string,
    pLabel: string
  ): Promise<{ error: string | null; statement: IncomeStatementData | null }> => {
    const calcRes = await getOrComputeCached(
      `keuangan:pnl:${pStart}:${pEnd}`,
      120_000,
      async () => {
        const [ordersRes, negOrdersRes, retRes, adsRes, hostRes, cfRes, compInRes, feeRes] = await Promise.all([
          fetchAllRows<{
            order_no?: string;
            channel: string;
            gross_amount: number;
            admin_fee: number;
            net_amount?: number;
            total_hpp: number;
            notes?: string | null;
            order_items?: Array<{ qty?: number }> | null;
          }>(
            (from, to) =>
              supabase
                .from('orders')
                .select('id, order_no, channel, gross_amount, admin_fee, net_amount, total_hpp, notes, order_items(qty)')
                .not('status', 'in', '("cancelled","returned")')
                .gte('order_date', pStart)
                .lte('order_date', pEnd)
                .order('order_date', { ascending: false })
                .order('id', { ascending: false })
                .range(from, to),
            { pageSize: 1000, maxRows: 50000, initialParallel: true }
          ),
          // Pesanan retur / batal yang tetap memotong saldo toko (pesanan minus: ongkir pengembalian, ongkir kirim awal, fee non-refund)
          fetchAllRows<{
            order_no?: string;
            channel: string;
            net_amount: number;
            admin_fee: number;
            notes?: string | null;
          }>(
            (from, to) =>
              supabase
                .from('orders')
                .select('id, order_no, channel, net_amount, admin_fee, notes')
                .in('status', ['cancelled', 'returned'])
                .lt('net_amount', 0)
                .gte('order_date', pStart)
                .lte('order_date', pEnd)
                .order('id', { ascending: false })
                .range(from, to),
            { pageSize: 1000, maxRows: 10000 }
          ),
          fetchAllRows<{
            order_no?: string | null;
            refund_amount: number;
            compensation_amount?: number | null;
            status?: string;
          }>(
            (from, to) =>
              supabase
                .from('returns')
                .select('id, order_no, refund_amount, compensation_amount, status')
                .in('status', ['valid_restock', 'valid_damaged'])
                .gte('created_at', `${pStart}T00:00:00+07:00`)
                .lte('created_at', `${pEnd}T23:59:59.999+07:00`)
                .order('id', { ascending: true })
                .range(from, to),
            { pageSize: 1000, maxRows: 15000 }
          ),
          fetchAllRows<{ spend_amount: number }>(
            (from, to) =>
              supabase
                .from('ad_spends')
                .select('id, spend_amount')
                .gte('ad_date', pStart)
                .lte('ad_date', pEnd)
                .order('id', { ascending: true })
                .range(from, to),
            { pageSize: 1000, maxRows: 10000 }
          ),
          fetchAllRows<{ base_fee: number; commission_amount: number }>((from, to) =>
            supabase
              .from('hosts_affiliates')
              .select('id, base_fee, commission_amount')
              .gte('session_date', pStart)
              .lte('session_date', pEnd)
              .order('id', { ascending: true })
              .range(from, to)
          ),
          fetchAllRows<{ category?: string | null; description?: string | null; amount: number }>(
            (from, to) =>
              supabase
                .from('cashflow')
                .select('id, category, description, amount')
                .eq('flow_type', 'out')
                .gte('flow_date', pStart)
                .lte('flow_date', pEnd)
                .order('id', { ascending: true })
                .range(from, to)
          ),
          // Kompensasi Kurir & Platform (LOGISTICS_REIMBURSEMENT / PLATFORM_REIMBURSEMENT TikTok & klaim proteksi Shopee)
          fetchAllRows<{ amount: number }>(
            (from, to) =>
              supabase
                .from('cashflow')
                .select('id, amount')
                .eq('flow_type', 'in')
                .eq('category', 'kompensasi_marketplace')
                .gte('flow_date', pStart)
                .lte('flow_date', pEnd)
                .order('id', { ascending: true })
                .range(from, to)
          ),
          supabase.from('marketplace_fee_settings').select('channel, ops_packing_cost'),
        ]);
        return { ordersRes, negOrdersRes, retRes, adsRes, hostRes, cfRes, compInRes, feeRes };
      }
    );

    const { ordersRes, negOrdersRes, retRes, adsRes, hostRes, cfRes, compInRes, feeRes } = calcRes;
    const dbErr =
      ordersRes.error || negOrdersRes.error || retRes.error || adsRes.error || hostRes.error || cfRes.error || compInRes.error;
    if (dbErr) {
      return { error: `Gagal memuat data keuangan: ${dbErr.message}`, statement: null };
    }

    const orders = ordersRes.data;
    const activeOrderNoSet = new Set(
      orders.map((o) => String(o.order_no || '').trim()).filter(Boolean)
    );
    const sumCh = (ch: string) =>
      orders
        .filter((o: { channel: string }) => o.channel === ch)
        .reduce((s: number, o: { gross_amount: number }) => s + Number(o.gross_amount || 0), 0);

    const omzetShopee = sumCh('shopee');
    const omzetTiktok = sumCh('tiktok');
    const omzetLazada = sumCh('lazada');
    const omzetReseller = sumCh('reseller');
    const pendapatanKotor = omzetShopee + omzetTiktok + omzetLazada + omzetReseller;
    const opsPackByCh = new Map<string, number>();
    for (const f of ((feeRes?.data ?? []) as Array<{ channel?: string; ops_packing_cost?: number | null }>)) {
      if (f.channel) opsPackByCh.set(String(f.channel).toLowerCase(), Math.max(0, Number(f.ops_packing_cost ?? 0)));
    }
    const getOpsPack = (ch: string) =>
      opsPackByCh.has(ch) ? opsPackByCh.get(ch)! : DEFAULT_OPS_PACKING_PER_PCS;

    let biayaMarketplace = 0;
    let totalAffiliateFromOrders = 0;
    let biayaOpsPacking = 0;
    let totalPcsSold = 0;
    let activeNegOrderLoss = 0;
    let activeNegOrderShip = 0;
    let activeNegOrderCount = 0;
    for (const o of orders as Array<{
      channel: string;
      gross_amount: number;
      admin_fee: number;
      net_amount?: number;
      notes?: string | null;
      order_items?: Array<{ qty?: number }> | null;
    }>) {
      const ch = String(o.channel || '').toLowerCase();
      const fb = decodeOrderNotesWithFees(o.notes, ch).breakdown;
      const gmvMax = ch === 'tiktok' ? Number(fb?.gmv_max_ads_fee || 0) : 0;
      const aff = Number(fb?.affiliate_commission || 0);
      totalAffiliateFromOrders += aff;
      const grossNum = Number(o.gross_amount || 0);
      const netNum = Number(o.net_amount || 0);
      if (grossNum === 0 && netNum < 0) {
        // Sample gratis kreator / order 0-omzet yang menanggung ongkir: tampilkan transparan di Beban Pesanan Minus (tanpa double-count!)
        const loss = Math.abs(netNum);
        activeNegOrderLoss += loss;
        activeNegOrderShip += Math.min(loss, Number(fb?.shipping_program_fee || loss));
        activeNegOrderCount += 1;
      } else {
        biayaMarketplace += Math.max(0, Number(o.admin_fee || 0) - gmvMax - aff);
      }
      const items = Array.isArray(o.order_items) ? o.order_items : [];
      const orderPcs = Math.max(
        1,
        items.reduce((s, it) => s + Math.max(0, Number(it.qty || 0)), 0)
      );
      totalPcsSold += orderPcs;
      biayaOpsPacking += orderPcs * getOpsPack(ch);
    }
    const totalHpp = orders.reduce(
      (s: number, o: { total_hpp: number }) => s + Number(o.total_hpp || 0),
      0
    );
    // Kurangkan kompensasi kurir/MP & cegah double-deduction jika order induk sudah excluded (cancelled/returned)
    const potonganRetur = (retRes.data ?? []).reduce((s, r) => {
      if (r.order_no && !activeOrderNoSet.has(String(r.order_no).trim())) return s;
      return s + Math.max(0, Number(r.refund_amount || 0) - Number(r.compensation_amount || 0));
    }, 0);
    const biayaAdsSebelumPpn = (adsRes.data ?? []).reduce(
      (s: number, a: { spend_amount: number }) => s + Number(a.spend_amount || 0),
      0
    );
    const biayaAds = (adsRes.data ?? []).reduce(
      (s: number, a: { spend_amount: number }) => s + applyAdsPpn(Number(a.spend_amount || 0)),
      0
    );
    const hostTableTotal = (hostRes.data ?? []).reduce(
      (s: number, h: { base_fee: number; commission_amount: number }) =>
        s + Number(h.base_fee || 0) + Number(h.commission_amount || 0),
      0
    );
    const komisiHost = hostTableTotal + totalAffiliateFromOrders;
    // Kecualikan arus kas non-opex (pembelian konveksi, top-up ads, prive, pindah buku, gaji host jika sudah di hosts_affiliates,
    // serta pembelian perlengkapan packing bila standar biaya Ops & Packing per pcs sudah memotong Laba Rugi agar tidak double-count!)
    const biayaOperasional = (cfRes.data ?? []).reduce((s, c) => {
      const txt = `${c.category || ''} ${c.description || ''}`.toLowerCase();
      if (/konveksi|top.?up.?ads|iklan|prive|pindah.?buku|transfer.?rekening/.test(txt)) {
        return s;
      }
      if (hostTableTotal > 0 && /gaji.?host|komisi.?host|host.?live/.test(txt)) {
        return s;
      }
      if (biayaOpsPacking > 0 && /pack|plastik|lakban|polymailer|label|bubble/.test(txt)) {
        return s;
      }
      return s + Number(c.amount || 0);
    }, 0);

    // Hitung beban pesanan minus (retur/batal yang net_amount < 0: ongkir pengembalian + ongkir kirim + fee non-refund)
    // 100% disjoint dari `potonganRetur` (yang hanya mencakup order aktif), sehingga mustahil double-count!
    let bebanPesananMinus = activeNegOrderLoss;
    let bebanOngkirPengembalian = activeNegOrderShip;
    let pesananMinusCount = activeNegOrderCount;
    for (const no of negOrdersRes.data ?? []) {
      const loss = Math.abs(Math.min(0, Number(no.net_amount || 0)));
      if (loss <= 0) continue;
      pesananMinusCount += 1;
      bebanPesananMinus += loss;
      const fb = decodeOrderNotesWithFees(no.notes, String(no.channel || '')).breakdown;
      const shipPart =
        (fb?.shipping_program_fee || 0) > 0
          ? Math.min(loss, Number(fb?.shipping_program_fee || 0))
          : Math.min(loss, Number(fb?.return_shipping_fee || 0));
      bebanOngkirPengembalian += shipPart;
    }

    const kompensasiRows = compInRes.data ?? [];
    const kompensasiMarketplace = Math.round(
      kompensasiRows.reduce((s, r) => s + Math.max(0, Number(r.amount || 0)), 0)
    );
    const kompensasiMarketplaceCount = kompensasiRows.length;

    const pendapatanBersih =
      pendapatanKotor - potonganRetur - bebanPesananMinus + kompensasiMarketplace - biayaMarketplace;
    const labaKotor = pendapatanBersih - totalHpp;
    const labaBersih = labaKotor - biayaOpsPacking - biayaAds - komisiHost - biayaOperasional;

    return {
      error: null,
      statement: {
        period_label: pLabel,
        omzet_shopee: omzetShopee,
        omzet_tiktok: omzetTiktok,
        omzet_lazada: omzetLazada,
        omzet_reseller: omzetReseller,
        pendapatan_kotor: pendapatanKotor,
        potongan_retur: potonganRetur,
        beban_pesanan_minus: Math.round(bebanPesananMinus),
        beban_ongkir_pengembalian: Math.round(bebanOngkirPengembalian),
        pesanan_minus_count: pesananMinusCount,
        kompensasi_marketplace: kompensasiMarketplace,
        kompensasi_marketplace_count: kompensasiMarketplaceCount,
        biaya_marketplace: biayaMarketplace,
        pendapatan_bersih: pendapatanBersih,
        total_hpp: totalHpp,
        laba_kotor: labaKotor,
        biaya_ops_packing: biayaOpsPacking,
        total_pcs_sold: totalPcsSold,
        biaya_ads: biayaAds,
        biaya_ads_sebelum_ppn: biayaAdsSebelumPpn,
        biaya_ads_ppn: Math.max(0, biayaAds - biayaAdsSebelumPpn),
        komisi_host: komisiHost,
        biaya_operasional: biayaOperasional,
        laba_bersih: labaBersih,
        margin_bersih_pct:
          pendapatanKotor > 0
            ? Number(((labaBersih / pendapatanKotor) * 100).toFixed(2))
            : 0,
      },
    };
  };

  const prevMonthKey = getPrevMonthStr(monthParam);
  const [pY, pM] = prevMonthKey.split('-').map(Number);
  const prevLastDay = pY && pM ? new Date(Date.UTC(pY, pM, 0)).getUTCDate() : 31;
  const prevStart = `${prevMonthKey}-01`;
  const prevEnd = `${prevMonthKey}-${String(prevLastDay).padStart(2, '0')}`;

  const [currPnlRes, prevPnlRes] = await Promise.all([
    computePeriodIncomeStatement(effectiveStart, effectiveEnd, effectivePeriodLabel),
    !isCustomRange
      ? computePeriodIncomeStatement(prevStart, prevEnd, prevMonthKey)
      : Promise.resolve({ error: null, statement: null }),
  ]);

  if (currPnlRes.error || !currPnlRes.statement) {
    return NextResponse.json(
      { ok: false, error: currPnlRes.error || 'Gagal memuat data keuangan.' },
      { status: 500 }
    );
  }
  incomeStatement = currPnlRes.statement;

  const prevIncomeStatement: IncomeStatementData | null =
    prevPnlRes.statement && prevPnlRes.statement.pendapatan_kotor > 0
      ? prevPnlRes.statement
      : null;

  // Sesuaikan akumulasi laba ditahan agar bulan berjalan & bulan lalu memakai angka akurat (bebas double-count GMV Max SQL View!)
  const accumulatedNetProfit = (allMonthsRes.data ?? []).reduce(
    (s: number, m: { report_month: string; laba_bersih: number }) => {
      if (!isCustomRange && m.report_month === monthParam) return s + incomeStatement.laba_bersih;
      if (prevIncomeStatement && m.report_month === prevMonthKey) {
        return s + prevIncomeStatement.laba_bersih;
      }
      return s + Number(m.laba_bersih || 0);
    },
    0
  );

  return NextResponse.json({
    ok: true,
    is_demo: false,
    income_statement: incomeStatement,
    prev_income_statement: prevIncomeStatement,
    inventory_valuation: invRes.data ?? {
      total_inventory_value: 0,
      total_stock_pcs: 0,
      total_skus: 0,
    },
    auto_balance: autoBalance,
    balance_sheet_items: (bsRes.data ?? []).map((b: Record<string, unknown>) => ({
      ...b,
      amount: Number(b.amount),
    })),
    accumulated_net_profit: accumulatedNetProfit,
  });
}

export async function POST(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;
  invalidateServerCache('keuangan:');

  let body: {
    id?: number;
    group_type?: BalanceSheetGroup;
    account_name?: string;
    amount?: number;
    notes?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ ok: false, error: 'Payload tidak valid.' }, { status: 400 });
  }

  if (!body.group_type || !body.account_name) {
    return NextResponse.json(
      { ok: false, error: 'group_type dan account_name wajib diisi.' },
      { status: 400 }
    );
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: `Mode Demo: Pos neraca "${body.account_name}" diperbarui.`,
    });
  }

  if (body.id) {
    const { error } = await supabase
      .from('balance_sheet_items')
      .update({
        group_type: body.group_type,
        account_name: body.account_name.trim(),
        amount: Number(body.amount || 0),
        notes: body.notes || null,
        updated_at: new Date().toISOString(),
      })
      .eq('id', body.id);

    if (error) {
      return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
    }
    return NextResponse.json({ ok: true, message: 'Pos neraca diperbarui.' });
  }

  const { error } = await supabase.from('balance_sheet_items').insert({
    entry_date: getTodayDateWIB(),
    group_type: body.group_type,
    account_name: body.account_name.trim(),
    amount: Number(body.amount || 0),
    notes: body.notes || null,
  });

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  await logActivity(auth.user, {
    module: 'keuangan',
    action: 'add_balance_item',
    target_id: body.group_type,
    summary: `Tambah pos neraca "${body.account_name.trim()}" sebesar Rp ${Number(body.amount || 0).toLocaleString('id-ID')}`,
    metadata: { group_type: body.group_type, amount: Number(body.amount || 0) },
  });

  return NextResponse.json({ ok: true, message: 'Pos neraca ditambahkan.' });
}

export async function DELETE(req: NextRequest) {
  const auth = await requireRole(['owner']);
  if (auth.errorResponse) return auth.errorResponse;
  invalidateServerCache('keuangan:');

  const id = req.nextUrl.searchParams.get('id');
  if (!id) {
    return NextResponse.json({ ok: false, error: 'id wajib diisi.' }, { status: 400 });
  }

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      message: 'Mode Demo: Pos neraca dihapus.',
    });
  }

  const { error } = await supabase
    .from('balance_sheet_items')
    .delete()
    .eq('id', Number(id));

  if (error) {
    return NextResponse.json({ ok: false, error: error.message }, { status: 500 });
  }

  return NextResponse.json({ ok: true, message: 'Pos neraca dihapus.' });
}
