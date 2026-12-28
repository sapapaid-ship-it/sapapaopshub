'use client';

import { useEffect, useState } from 'react';
import {
  Wallet,
  RefreshCw,
  Download,
  Search,
  CheckCircle2,
  Clock,
  Receipt,
  Users,
  TrendingDown,
  ArrowUpRight,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';

interface TikTokStatementRow {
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

interface TikTokTxRow {
  id: string;
  order_id: string;
  type: string;
  order_create_time: string | null;
  revenue_amount: number;
  settlement_amount: number;
  fee_tax_amount: number;
  shipping_cost_amount: number;
  affiliate_commission: number;
  gmv_max_ad_fee: number;
  platform_dynamic_fee: number;
  cashback_xtra_fee: number;
}

interface ShopeeEscrowRow {
  order_sn: string;
  release_time: string;
  payout_amount: number;
  buyer_total_amount: number | null;
  commission_fee: number | null;
  service_transaction_fee: number | null;
  ams_affiliate_fee: number | null;
  ads_fee: number | null;
  seller_voucher: number | null;
  payment_method: string | null;
  detailed: boolean;
}

interface SettlementPayload {
  ok: boolean;
  days: number;
  selected_statement_id: string | null;
  tiktok_statements: TikTokStatementRow[];
  tiktok_transactions: TikTokTxRow[];
  shopee_escrows: ShopeeEscrowRow[];
  summary: {
    tiktok_settlement_total: number;
    tiktok_revenue_total: number;
    tiktok_fee_total: number;
    tiktok_affiliate_sample: number;
    tiktok_gmv_ads_sample: number;
    shopee_payout_total: number;
    shopee_order_count: number;
    shopee_ams_affiliate_sample: number;
    shopee_commission_sample: number;
  };
  diagnostics: Array<{ channel: string; store_name: string; ok: boolean; count: number; error?: string }>;
  error?: string;
}

function fmtDate(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  });
}

export default function SettlementPage() {
  const [days, setDays] = useState(14);
  const [tab, setTab] = useState<'tiktok' | 'shopee'>('tiktok');
  const [selectedStatementId, setSelectedStatementId] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<SettlementPayload | null>(null);
  const [error, setError] = useState<string | null>(null);

  const [lookupSn, setLookupSn] = useState('');
  const [lookupBusy, setLookupBusy] = useState(false);
  const [lookupResult, setLookupResult] = useState<{ order_sn: string; order_income: Record<string, unknown> } | null>(null);
  const [lookupErr, setLookupErr] = useState<string | null>(null);

  async function load(d = days, stmtId = selectedStatementId, force = false) {
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams({ days: String(d) });
      if (stmtId) qs.set('statement_id', stmtId);
      if (force) qs.set('refresh', '1');
      const res = await fetch(`/api/settlement?${qs.toString()}`, { cache: 'no-store' });
      const json = (await res.json()) as SettlementPayload;
      if (!res.ok || !json.ok) {
        setError(json.error || 'Gagal menarik data settlement live.');
      } else {
        setData(json);
        if (!stmtId && json.selected_statement_id) {
          setSelectedStatementId(json.selected_statement_id);
        }
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Koneksi gagal.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(days, '', false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);

  async function lookupShopeeOrder() {
    const sn = lookupSn.trim();
    if (!sn) return;
    setLookupBusy(true);
    setLookupErr(null);
    setLookupResult(null);
    try {
      const res = await fetch(`/api/settlement?order_sn=${encodeURIComponent(sn)}`, { cache: 'no-store' });
      const json = (await res.json()) as { ok: boolean; order_sn?: string; order_income?: Record<string, unknown>; error?: string };
      if (!res.ok || !json.ok || !json.order_income) {
        setLookupErr(json.error || 'Order tidak ditemukan.');
      } else {
        setLookupResult({ order_sn: json.order_sn || sn, order_income: json.order_income });
      }
    } catch (e) {
      setLookupErr(e instanceof Error ? e.message : 'Gagal cek order.');
    } finally {
      setLookupBusy(false);
    }
  }

  function exportCsv() {
    if (!data) return;
    const safeCell = (v: unknown) => {
      let s = String(v ?? '');
      if (/^[\s]*[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    if (tab === 'tiktok') {
      const header = ['Order ID', 'Tipe', 'Revenue', 'Fee & Pajak', 'Komisi Affiliate', 'GMV Max Ads', 'Fee Platform', 'Cashback/Xtra', 'Dana Cair'];
      const rows = data.tiktok_transactions.map((t) => [
        t.order_id,
        t.type,
        t.revenue_amount,
        t.fee_tax_amount,
        t.affiliate_commission,
        t.gmv_max_ad_fee,
        t.platform_dynamic_fee,
        t.cashback_xtra_fee,
        t.settlement_amount,
      ]);
      const csv = [header, ...rows].map((r) => r.map(safeCell).join(',')).join('\n');
      const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `SAPAPA-TikTok-Settlement-${data.selected_statement_id || days}.csv`;
      a.click();
    } else {
      const header = ['Order SN', 'Waktu Cair', 'Total Pembeli', 'Komisi Admin', 'Biaya Layanan', 'Afiliasi AMS', 'Voucher Toko', 'Dana Cair'];
      const rows = data.shopee_escrows.map((e) => [
        e.order_sn,
        fmtDate(e.release_time),
        e.buyer_total_amount ?? '',
        e.commission_fee ?? '',
        e.service_transaction_fee ?? '',
        e.ams_affiliate_fee ?? '',
        e.seller_voucher ?? '',
        e.payout_amount,
      ]);
      const csv = [header, ...rows].map((r) => r.map(safeCell).join(',')).join('\n');
      const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `SAPAPA-Shopee-Escrow-${days}Hari.csv`;
      a.click();
    }
  }

  const s = data?.summary;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600">
              <Wallet className="h-5 w-5" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Auto-Settlement, Escrow &amp; Komisi Affiliate
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Tarikan langsung API Finance TikTok Shop &amp; Escrow Shopee — rincian dana cair, potongan admin, GMV Max Ads, &amp; komisi kreator/AMS tanpa upload CSV manual.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
            {[7, 14, 30].map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  days === d ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {d} Hari
              </button>
            ))}
          </div>
          <button
            onClick={() => load(days, selectedStatementId, true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Tarik Live
          </button>
          <button
            onClick={exportCsv}
            disabled={!data}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/50 p-4 dark:border-emerald-900/40 dark:bg-emerald-950/20">
          <div className="flex items-center justify-between text-xs font-medium text-emerald-700 dark:text-emerald-400">
            <span>Settlement TikTok ({days}H)</span>
            <Wallet className="h-4 w-4" />
          </div>
          <div className="mt-2 text-xl font-bold text-emerald-800 dark:text-emerald-300">
            {formatRupiah(s?.tiktok_settlement_total ?? 0)}
          </div>
          <div className="mt-1 text-xs text-emerald-700/80 dark:text-emerald-400/80">
            Revenue: {formatRupiah(s?.tiktok_revenue_total ?? 0)}
          </div>
        </div>

        <div className="rounded-2xl border border-orange-200 bg-orange-50/50 p-4 dark:border-orange-900/40 dark:bg-orange-950/20">
          <div className="flex items-center justify-between text-xs font-medium text-orange-700 dark:text-orange-400">
            <span>Escrow Cair Shopee ({days}H)</span>
            <ArrowUpRight className="h-4 w-4" />
          </div>
          <div className="mt-2 text-xl font-bold text-orange-800 dark:text-orange-300">
            {formatRupiah(s?.shopee_payout_total ?? 0)}
          </div>
          <div className="mt-1 text-xs text-orange-700/80 dark:text-orange-400/80">
            {s?.shopee_order_count ?? 0} pesanan dirilis
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Total Potongan Fee TikTok</span>
            <TrendingDown className="h-4 w-4 text-rose-500" />
          </div>
          <div className="mt-2 text-xl font-bold text-rose-600 dark:text-rose-400">
            -{formatRupiah(s?.tiktok_fee_total ?? 0)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Termasuk komisi, layanan, GMV Max &amp; affiliate
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Komisi Affiliate (Sample Live)</span>
            <Users className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-2 text-xl font-bold text-indigo-600 dark:text-indigo-400">
            {formatRupiah((s?.tiktok_affiliate_sample ?? 0) + (s?.shopee_ams_affiliate_sample ?? 0))}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            TikTok {formatRupiah(s?.tiktok_affiliate_sample ?? 0)} · Shopee AMS {formatRupiah(s?.shopee_ams_affiliate_sample ?? 0)}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
        <button
          onClick={() => setTab('tiktok')}
          className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
            tab === 'tiktok'
              ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
              : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          TikTok Statements &amp; Rincian Order ({data?.tiktok_statements.length ?? 0})
        </button>
        <button
          onClick={() => setTab('shopee')}
          className={`rounded-lg px-4 py-2 text-xs font-bold transition ${
            tab === 'shopee'
              ? 'bg-orange-500 text-white'
              : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          Shopee Escrow &amp; Rincian Order ({data?.shopee_escrows.length ?? 0})
        </button>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          Menarik data Settlement &amp; Escrow live dari TikTok Shop &amp; Shopee...
        </div>
      ) : tab === 'tiktok' ? (
        <div className="space-y-6">
          {/* Statements Table */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="border-b border-slate-100 px-4 py-3 text-xs font-bold text-slate-700 dark:border-slate-800 dark:text-slate-200">
              Daftar Statement Pencairan TikTok Shop (Klik baris untuk lihat rincian order &amp; komisi affiliate)
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5">Tanggal Statement</th>
                    <th className="px-4 py-2.5">ID Statement</th>
                    <th className="px-4 py-2.5">Status</th>
                    <th className="px-4 py-2.5 text-right">Revenue</th>
                    <th className="px-4 py-2.5 text-right">Potongan Fee</th>
                    <th className="px-4 py-2.5 text-right">Ongkir</th>
                    <th className="px-4 py-2.5 text-right">Dana Cair</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(data?.tiktok_statements ?? []).map((st) => {
                    const active = st.id === (data?.selected_statement_id || selectedStatementId);
                    return (
                      <tr
                        key={st.id}
                        onClick={() => {
                          setSelectedStatementId(st.id);
                          void load(days, st.id, false);
                        }}
                        className={`cursor-pointer transition ${
                          active
                            ? 'bg-indigo-50/70 dark:bg-indigo-950/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <td className="px-4 py-2.5 font-medium text-slate-800 dark:text-slate-200">
                          {fmtDate(st.statement_time)}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">{st.id}</td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold ${
                              st.payment_status === 'PAID'
                                ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                                : 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                            }`}
                          >
                            {st.payment_status === 'PAID' ? <CheckCircle2 className="h-3 w-3" /> : <Clock className="h-3 w-3" />}
                            {st.payment_status}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium">{formatRupiah(st.revenue_amount)}</td>
                        <td className="px-4 py-2.5 text-right font-medium text-rose-600">{formatRupiah(st.fee_amount)}</td>
                        <td className="px-4 py-2.5 text-right text-slate-500">{formatRupiah(st.shipping_cost_amount)}</td>
                        <td className="px-4 py-2.5 text-right font-bold text-emerald-600 dark:text-emerald-400">
                          {formatRupiah(st.settlement_amount)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Statement Transactions Breakdown */}
          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between border-b border-slate-100 px-4 py-3 dark:border-slate-800">
              <div className="flex items-center gap-2 text-xs font-bold text-slate-700 dark:text-slate-200">
                <Receipt className="h-4 w-4 text-indigo-500" />
                Rincian Per Pesanan · Statement #{data?.selected_statement_id || '-'} ({data?.tiktok_transactions.length ?? 0} transaksi)
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5">No Pesanan</th>
                    <th className="px-4 py-2.5 text-right">Revenue</th>
                    <th className="px-4 py-2.5 text-right">Fee Platform</th>
                    <th className="px-4 py-2.5 text-right">Cashback/Xtra</th>
                    <th className="px-4 py-2.5 text-right">Komisi Affiliate</th>
                    <th className="px-4 py-2.5 text-right">GMV Max Ads</th>
                    <th className="px-4 py-2.5 text-right">Total Fee</th>
                    <th className="px-4 py-2.5 text-right">Dana Cair</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(data?.tiktok_transactions ?? []).map((tx) => (
                    <tr key={tx.id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2 font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                        {tx.order_id}
                      </td>
                      <td className="px-4 py-2 text-right">{formatRupiah(tx.revenue_amount)}</td>
                      <td className="px-4 py-2 text-right text-slate-600 dark:text-slate-300">
                        -{formatRupiah(tx.platform_dynamic_fee)}
                      </td>
                      <td className="px-4 py-2 text-right text-slate-600 dark:text-slate-300">
                        -{formatRupiah(tx.cashback_xtra_fee)}
                      </td>
                      <td className="px-4 py-2 text-right font-semibold text-indigo-600 dark:text-indigo-400">
                        {tx.affiliate_commission > 0 ? `-${formatRupiah(tx.affiliate_commission)}` : '-'}
                      </td>
                      <td className="px-4 py-2 text-right font-semibold text-amber-600 dark:text-amber-400">
                        {tx.gmv_max_ad_fee > 0 ? `-${formatRupiah(tx.gmv_max_ad_fee)}` : '-'}
                      </td>
                      <td className="px-4 py-2 text-right text-rose-600">{formatRupiah(tx.fee_tax_amount)}</td>
                      <td className="px-4 py-2 text-right font-bold text-emerald-600 dark:text-emerald-400">
                        {formatRupiah(tx.settlement_amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Instant single order escrow lookup */}
          <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  value={lookupSn}
                  onChange={(e) => setLookupSn(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void lookupShopeeOrder()}
                  placeholder="Cek detail Escrow Live 1 nomor pesanan Shopee (mis. 261224PGF0RWQR)..."
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs focus:border-orange-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
              <button
                onClick={lookupShopeeOrder}
                disabled={lookupBusy || !lookupSn.trim()}
                className="rounded-lg bg-orange-500 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-600 disabled:opacity-50"
              >
                {lookupBusy ? 'Mengecek...' : 'Cek Escrow Order'}
              </button>
            </div>
            {lookupErr && <div className="mt-2 text-xs text-rose-600">{lookupErr}</div>}
            {lookupResult && (
              <div className="mt-3 grid grid-cols-2 gap-2 rounded-xl bg-orange-50/60 p-3 text-xs dark:bg-orange-950/30 sm:grid-cols-5">
                <div>
                  <div className="text-[11px] text-slate-500">Order SN</div>
                  <div className="font-mono font-bold">{lookupResult.order_sn}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Bayar Pembeli</div>
                  <div className="font-bold">{formatRupiah(Number(lookupResult.order_income.buyer_total_amount || 0))}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Komisi Admin</div>
                  <div className="font-bold text-rose-600">-{formatRupiah(Number(lookupResult.order_income.commission_fee || 0))}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Metode Bayar</div>
                  <div className="font-semibold">{String(lookupResult.order_income.buyer_payment_method || '-')}</div>
                </div>
                <div>
                  <div className="text-[11px] text-slate-500">Dana Cair Bersih</div>
                  <div className="font-bold text-emerald-600">
                    {formatRupiah(Number(lookupResult.order_income.escrow_amount_after_adjustment || lookupResult.order_income.escrow_amount || 0))}
                  </div>
                </div>
              </div>
            )}
          </div>

          <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                  <tr>
                    <th className="px-4 py-2.5">Order SN</th>
                    <th className="px-4 py-2.5">Waktu Cair</th>
                    <th className="px-4 py-2.5">Pembayaran</th>
                    <th className="px-4 py-2.5 text-right">Total Pembeli</th>
                    <th className="px-4 py-2.5 text-right">Komisi Admin</th>
                    <th className="px-4 py-2.5 text-right">Layanan / Trx</th>
                    <th className="px-4 py-2.5 text-right">Afiliasi AMS</th>
                    <th className="px-4 py-2.5 text-right">Dana Cair</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {(data?.shopee_escrows ?? []).map((e) => (
                    <tr key={e.order_sn} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                      <td className="px-4 py-2 font-mono text-[11px] font-semibold text-slate-700 dark:text-slate-200">
                        {e.order_sn}
                      </td>
                      <td className="px-4 py-2 text-slate-500">{fmtDate(e.release_time)}</td>
                      <td className="px-4 py-2 text-slate-600 dark:text-slate-300">{e.payment_method || '-'}</td>
                      <td className="px-4 py-2 text-right">
                        {e.buyer_total_amount !== null ? formatRupiah(e.buyer_total_amount) : '-'}
                      </td>
                      <td className="px-4 py-2 text-right text-rose-600">
                        {e.commission_fee !== null ? `-${formatRupiah(e.commission_fee)}` : '-'}
                      </td>
                      <td className="px-4 py-2 text-right text-slate-600 dark:text-slate-300">
                        {e.service_transaction_fee !== null ? `-${formatRupiah(e.service_transaction_fee)}` : '-'}
                      </td>
                      <td className="px-4 py-2 text-right font-semibold text-indigo-600 dark:text-indigo-400">
                        {e.ams_affiliate_fee && e.ams_affiliate_fee > 0 ? `-${formatRupiah(e.ams_affiliate_fee)}` : '-'}
                      </td>
                      <td className="px-4 py-2 text-right font-bold text-emerald-600 dark:text-emerald-400">
                        {formatRupiah(e.payout_amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
