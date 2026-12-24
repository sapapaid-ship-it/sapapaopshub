import { NextRequest, NextResponse } from 'next/server';
import { getSupabaseAdmin } from '@/lib/supabase';
import { requireRole } from '@/lib/auth';
import { fetchAllRows } from '@/lib/supabase-paginate';
import { getOrComputeCached } from '@/lib/server-ttl-cache';
import { getTodayDateWIB } from '@/lib/format';
import { decodeOrderNotesWithFees } from '@/lib/marketplace-fees';
import { DEFAULT_OPS_PACKING_PER_PCS } from '@/lib/margin';
import { applyAdsPpn } from '@/lib/ads-tax';

export const maxDuration = 60;

const CANONICAL_STORES: Array<{ key: string; label: string; channel: string }> = [
  { key: 'shopee|sapapa.id', label: 'Shopee SAPAPA GROUP', channel: 'shopee' },
  { key: 'shopee|by.fanna', label: 'Shopee By.Fanna', channel: 'shopee' },
  { key: 'shopee|fanna.official', label: 'Shopee Fanna.Official', channel: 'shopee' },
  { key: 'tiktok|sapapa', label: 'TikTok SAPAPA', channel: 'tiktok' },
  { key: 'lazada|fanna', label: 'Lazada Fanna', channel: 'lazada' },
];

function normalizeStoreKey(channel: string, storeName: string | null | undefined): {
  key: string;
  label: string;
  channel: string;
} {
  const ch = String(channel || 'shopee').trim().toLowerCase();
  const raw = String(storeName || '').trim();
  const low = raw.toLowerCase();

  if (ch === 'shopee') {
    if (low.includes('by.fanna') || low.includes('by fanna')) {
      return CANONICAL_STORES[1];
    }
    if (low.includes('fanna.official') || low.includes('fanna official')) {
      return CANONICAL_STORES[2];
    }
    if (!low || low.includes('sapapa')) {
      return CANONICAL_STORES[0];
    }
    return { key: `shopee|${low}`, label: `Shopee ${raw}`, channel: 'shopee' };
  }
  if (ch === 'tiktok') {
    if (!low || low.includes('sapapa')) return CANONICAL_STORES[3];
    return { key: `tiktok|${low}`, label: `TikTok ${raw}`, channel: 'tiktok' };
  }
  if (ch === 'lazada') {
    if (!low || low.includes('fanna') || low.includes('sapapa')) return CANONICAL_STORES[4];
    return { key: `lazada|${low}`, label: `Lazada ${raw}`, channel: 'lazada' };
  }
  return { key: `${ch}|${low || 'reseller'}`, label: raw || 'Reseller / Lainnya', channel: ch };
}

export async function GET(req: NextRequest) {
  const auth = await requireRole(['owner', 'viewer']);
  if (auth.errorResponse) return auth.errorResponse;

  const today = getTodayDateWIB();
  const sp = req.nextUrl.searchParams;
  const month = /^\d{4}-\d{2}$/.test(sp.get('month') || '')
    ? (sp.get('month') as string)
    : today.slice(0, 7);
  const [y, m] = month.split('-').map(Number);
  const lastDay = new Date(Date.UTC(y, m, 0)).getUTCDate();
  const startDate = `${month}-01`;
  const endDate = `${month}-${String(lastDay).padStart(2, '0')}`;

  const supabase = getSupabaseAdmin();
  if (!supabase) {
    return NextResponse.json({
      ok: true,
      is_demo: true,
      month,
      stores: [],
      opex: { gaji: 0, host_live: 0, packaging: 0, sewa: 0, lain_lain: 0, total: 0 },
      summary: {
        omzet_kotor: 0,
        potongan_marketplace: 0,
        refund_retur: 0,
        hpp: 0,
        biaya_iklan: 0,
        laba_bersih_marketplace: 0,
        net_margin_pct: 0,
        paket_batal: 0,
        nilai_paket_batal: 0,
        laba_bersih_setelah_opex: 0,
        net_margin_akhir_pct: 0,
      },
    });
  }

  const payload = await getOrComputeCached(`keuangan:net-margin:${month}`, 120_000, async () => {
    const [ordersRes, retRes, adsRes, hostRes, cfRes, feeRes] = await Promise.all([
      fetchAllRows<{
        order_no?: string;
        channel: string;
        store_name: string | null;
        status: string;
        gross_amount: number;
        admin_fee: number;
        net_amount: number;
        total_hpp: number;
        notes?: string | null;
        order_items?: Array<{ qty?: number }> | null;
      }>(
        (from, to) =>
          supabase
            .from('orders')
            .select('id, order_no, channel, store_name, status, gross_amount, admin_fee, net_amount, total_hpp, notes, order_items(qty)')
            .gte('order_date', startDate)
            .lte('order_date', endDate)
            .order('order_date', { ascending: false })
            .order('id', { ascending: false })
            .range(from, to),
        { pageSize: 1000, maxRows: 50000, concurrency: 4 }
      ),
      fetchAllRows<{
        order_no?: string | null;
        channel: string;
        refund_amount: number;
        compensation_amount?: number | null;
        status: string;
      }>(
        (from, to) =>
          supabase
            .from('returns')
            .select('id, order_no, channel, refund_amount, compensation_amount, status')
            .gte('created_at', `${startDate}T00:00:00+07:00`)
            .lte('created_at', `${endDate}T23:59:59.999+07:00`)
            .in('status', ['valid_restock', 'valid_damaged'])
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 20000, initialParallel: true }
      ),
      fetchAllRows<{
        platform: string;
        store_name?: string | null;
        spend_amount: number;
      }>(
        (from, to) =>
          supabase
            .from('ad_spends')
            .select('id, platform, store_name, spend_amount')
            .gte('ad_date', startDate)
            .lte('ad_date', endDate)
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000 }
      ),
      fetchAllRows<{
        base_fee: number;
        commission_amount: number;
      }>(
        (from, to) =>
          supabase
            .from('hosts_affiliates')
            .select('id, base_fee, commission_amount')
            .gte('session_date', startDate)
            .lte('session_date', endDate)
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 5000 }
      ),
      fetchAllRows<{
        category: string;
        description: string | null;
        amount: number;
      }>(
        (from, to) =>
          supabase
            .from('cashflow')
            .select('id, category, description, amount')
            .eq('flow_type', 'out')
            .gte('flow_date', startDate)
            .lte('flow_date', endDate)
            .order('id', { ascending: true })
            .range(from, to),
        { pageSize: 1000, maxRows: 10000 }
      ),
      supabase.from('marketplace_fee_settings').select('channel, ops_packing_cost'),
    ]);

  const opsPackByCh = new Map<string, number>();
  for (const f of ((feeRes?.data ?? []) as Array<{ channel?: string; ops_packing_cost?: number | null }>)) {
    if (f.channel) opsPackByCh.set(String(f.channel).toLowerCase(), Math.max(0, Number(f.ops_packing_cost ?? 0)));
  }
  const getOpsPack = (ch: string) => {
    const key = String(ch || 'shopee').toLowerCase();
    return opsPackByCh.has(key) ? opsPackByCh.get(key)! : DEFAULT_OPS_PACKING_PER_PCS;
  };

  interface StoreMarginRow {
    key: string;
    store_label: string;
    channel: string;
    order_count: number;
    pcs_sold: number;
    cancelled_count: number;
    cancelled_value: number;
    cancel_rate_pct: number;
    omzet_kotor: number;
    potongan_marketplace: number;
    refund_retur: number;
    pendapatan_bersih: number;
    hpp: number;
    biaya_ops_packing: number;
    laba_kotor: number;
    biaya_iklan: number;
    biaya_iklan_sebelum_ppn: number;
    acos_pct: number;
    roas: number;
    laba_bersih: number;
    net_margin_pct: number;
  }

  const map = new Map<string, StoreMarginRow>();
  for (const s of CANONICAL_STORES) {
    map.set(s.key, {
      key: s.key,
      store_label: s.label,
      channel: s.channel,
      order_count: 0,
      pcs_sold: 0,
      cancelled_count: 0,
      cancelled_value: 0,
      cancel_rate_pct: 0,
      omzet_kotor: 0,
      potongan_marketplace: 0,
      refund_retur: 0,
      pendapatan_bersih: 0,
      hpp: 0,
      biaya_ops_packing: 0,
      laba_kotor: 0,
      biaya_iklan: 0,
      biaya_iklan_sebelum_ppn: 0,
      acos_pct: 0,
      roas: 0,
      laba_bersih: 0,
      net_margin_pct: 0,
    });
  }

  const ensureRow = (channel: string, storeName: string | null | undefined) => {
    const norm = normalizeStoreKey(channel, storeName);
    let r = map.get(norm.key);
    if (!r) {
      r = {
        key: norm.key,
        store_label: norm.label,
        channel: norm.channel,
        order_count: 0,
        pcs_sold: 0,
        cancelled_count: 0,
        cancelled_value: 0,
        cancel_rate_pct: 0,
        omzet_kotor: 0,
        potongan_marketplace: 0,
        refund_retur: 0,
        pendapatan_bersih: 0,
        hpp: 0,
        biaya_ops_packing: 0,
        laba_kotor: 0,
        biaya_iklan: 0,
        biaya_iklan_sebelum_ppn: 0,
        acos_pct: 0,
        roas: 0,
        laba_bersih: 0,
        net_margin_pct: 0,
      };
      map.set(norm.key, r);
    }
    return r;
  };

  const orderStoreAndStatusMap = new Map<string, { store_name: string | null; status: string }>();
  for (const o of ordersRes.data ?? []) {
    const st = String(o.status || '').toLowerCase();
    if (o.order_no) {
      orderStoreAndStatusMap.set(String(o.order_no).trim(), { store_name: o.store_name, status: st });
    }
    const row = ensureRow(o.channel, o.store_name);
    const gross = Number(o.gross_amount || 0);
    if (st === 'cancelled' || st === 'returned') {
      row.cancelled_count += 1;
      row.cancelled_value += gross;
      continue;
    }
    row.order_count += 1;
    row.omzet_kotor += gross;
    // Pisahkan GMV Max Ads khusus TikTok yang sudah tercatat di `ad_spends` agar tidak double-count.
    // Untuk Shopee, biaya teknis/escrow adalah bagian potongan marketplace (terpisah dari Shopee CPC Ads di `ad_spends`).
    const isTiktokOrder = String(o.channel || '').toLowerCase() === 'tiktok';
    const gmvMaxInOrder = isTiktokOrder
      ? Number(decodeOrderNotesWithFees(o.notes, o.channel).breakdown?.gmv_max_ads_fee || 0)
      : 0;
    row.potongan_marketplace += Math.max(0, Number(o.admin_fee || 0) - gmvMaxInOrder);
    row.hpp += Number(o.total_hpp || 0);
    const oItems = Array.isArray(o.order_items) ? o.order_items : [];
    const orderPcs = Math.max(
      1,
      oItems.reduce((s, it) => s + Math.max(0, Number(it.qty || 0)), 0)
    );
    row.pcs_sold += orderPcs;
    row.biaya_ops_packing += orderPcs * getOpsPack(o.channel);
  }

  // Hanya potong retur tervalidasi yang order induknya belum di-exclude sebagai cancelled/returned (cegah double-deduction RTS!)
  // serta petakan ke store_name aktual milik order agar retur By.Fanna / Fanna.Official tidak menumpuk di SAPAPA GROUP!
  for (const r of retRes.data ?? []) {
    const ordInfo = r.order_no ? orderStoreAndStatusMap.get(String(r.order_no).trim()) : undefined;
    if (ordInfo && (ordInfo.status === 'cancelled' || ordInfo.status === 'returned')) {
      continue;
    }
    const ch = String(r.channel || 'shopee').toLowerCase();
    const row = ensureRow(ch, ordInfo?.store_name || '');
    const netRefund = Math.max(0, Number(r.refund_amount || 0) - Number(r.compensation_amount || 0));
    row.refund_retur += netRefund;
  }

    for (const a of adsRes.data ?? []) {
      const plat = String(a.platform || '').toLowerCase();
      const ch = plat.includes('tiktok')
        ? 'tiktok'
        : plat.includes('lazada')
          ? 'lazada'
          : plat.includes('shopee')
            ? 'shopee'
            : 'other';
      const row = ensureRow(ch, a.store_name);
      const rawSpend = Number(a.spend_amount || 0);
      row.biaya_iklan_sebelum_ppn += rawSpend;
      row.biaya_iklan += applyAdsPpn(rawSpend);
    }

  const stores = Array.from(map.values()).map((r) => {
    const totalAttempt = r.order_count + r.cancelled_count;
    r.cancel_rate_pct = totalAttempt > 0 ? Number(((r.cancelled_count / totalAttempt) * 100).toFixed(1)) : 0;
    r.pendapatan_bersih = r.omzet_kotor - r.potongan_marketplace - r.refund_retur;
    r.laba_kotor = r.pendapatan_bersih - r.hpp;
    r.laba_bersih = r.laba_kotor - r.biaya_ops_packing - r.biaya_iklan;
    r.net_margin_pct = r.omzet_kotor > 0 ? Number(((r.laba_bersih / r.omzet_kotor) * 100).toFixed(1)) : 0;
    r.acos_pct = r.omzet_kotor > 0 ? Number(((r.biaya_iklan / r.omzet_kotor) * 100).toFixed(1)) : 0;
    r.roas = r.biaya_iklan > 0 ? Number((r.omzet_kotor / r.biaya_iklan).toFixed(2)) : 0;
    return r;
  });

  // Breakdown Opex di Luar Marketplace (Gaji, Host Live, Packaging, Sewa, Lain-lain)
  const opex = { gaji: 0, host_live: 0, packaging: 0, sewa: 0, lain_lain: 0, total: 0 };
  for (const h of hostRes.data ?? []) {
    opex.host_live += Number(h.base_fee || 0) + Number(h.commission_amount || 0);
  }
  const hasHostTableEntries = opex.host_live > 0;
  for (const c of cfRes.data ?? []) {
    const text = `${c.category || ''} ${c.description || ''}`.toLowerCase();
    const amt = Number(c.amount || 0);
    // Kecualikan pengeluaran non-opex agar tidak double-count dengan HPP / Ads / Prive
    if (/konveksi|top.?up.?ads|iklan|prive|pindah.?buku|transfer.?rekening/.test(text)) {
      continue;
    }
    if (/gaji|payroll|bonus|karyawan|kasbon/.test(text)) opex.gaji += amt;
    else if (/host|live|affiliate/.test(text)) {
      if (!hasHostTableEntries) opex.host_live += amt;
    } else if (/pack|plastik|lakban|polymailer|label|bubble/.test(text)) {
      if (stores.reduce((s, r) => s + r.biaya_ops_packing, 0) === 0) opex.packaging += amt;
    } else if (/sewa|listrik|wifi|internet|gudang|kantor/.test(text)) opex.sewa += amt;
    else opex.lain_lain += amt;
  }
  opex.total = opex.gaji + opex.host_live + opex.packaging + opex.sewa + opex.lain_lain;

  const omzetKotor = stores.reduce((s, r) => s + r.omzet_kotor, 0);
  const potonganMarketplace = stores.reduce((s, r) => s + r.potongan_marketplace, 0);
  const refundRetur = stores.reduce((s, r) => s + r.refund_retur, 0);
  const hppTotal = stores.reduce((s, r) => s + r.hpp, 0);
  const opsPackingTotal = stores.reduce((s, r) => s + r.biaya_ops_packing, 0);
  const pcsTotal = stores.reduce((s, r) => s + r.pcs_sold, 0);
  const biayaIklan = stores.reduce((s, r) => s + r.biaya_iklan, 0);
  const biayaIklanSebelumPpn = stores.reduce((s, r) => s + r.biaya_iklan_sebelum_ppn, 0);
  const labaBersihMarketplace = stores.reduce((s, r) => s + r.laba_bersih, 0);
  const paketBatal = stores.reduce((s, r) => s + r.cancelled_count, 0);
  const nilaiPaketBatal = stores.reduce((s, r) => s + r.cancelled_value, 0);
  const labaSetelahOpex = labaBersihMarketplace - opex.total;

    return {
      ok: true,
      is_demo: false,
      month,
      stores,
      opex,
      summary: {
        omzet_kotor: omzetKotor,
        potongan_marketplace: potonganMarketplace,
        refund_retur: refundRetur,
        hpp: hppTotal,
        biaya_ops_packing: opsPackingTotal,
        pcs_sold: pcsTotal,
        biaya_iklan: biayaIklan,
        biaya_iklan_sebelum_ppn: biayaIklanSebelumPpn,
        laba_bersih_marketplace: labaBersihMarketplace,
        net_margin_pct: omzetKotor > 0 ? Number(((labaBersihMarketplace / omzetKotor) * 100).toFixed(1)) : 0,
        paket_batal: paketBatal,
        nilai_paket_batal: nilaiPaketBatal,
        laba_bersih_setelah_opex: labaSetelahOpex,
        net_margin_akhir_pct: omzetKotor > 0 ? Number(((labaSetelahOpex / omzetKotor) * 100).toFixed(1)) : 0,
      },
    };
  });

  return NextResponse.json(payload);
}
