'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  RefreshCw,
  Download,
  Search,
  CheckCircle2,
  Clock,
  ChevronLeft,
  ChevronRight,
  X,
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
  return_shipping_fee?: number;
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
  return_shipping_fee?: number | null;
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
    tiktok_negative_count?: number;
    tiktok_negative_total?: number;
    tiktok_return_shipping_total?: number;
    shopee_payout_total: number;
    shopee_order_count: number;
    shopee_negative_count?: number;
    shopee_negative_total?: number;
    shopee_return_shipping_total?: number;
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

const PAGE_SIZE = 30;

export default function SettlementPage() {
  const [days, setDays] = useState(14);
  const [tab, setTab] = useState<'tiktok' | 'shopee'>('tiktok');
  const [selectedStatementId, setSelectedStatementId] = useState<string>('');
  const [txSearch, setTxSearch] = useState('');
  const [onlyNegative, setOnlyNegative] = useState(false);
  const [page, setPage] = useState(1);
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
    setPage(1);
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
        t.order_id, t.type, t.revenue_amount, t.fee_tax_amount, t.affiliate_commission, t.gmv_max_ad_fee, t.platform_dynamic_fee, t.cashback_xtra_fee, t.settlement_amount,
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
        e.order_sn, fmtDate(e.release_time), e.buyer_total_amount ?? '', e.commission_fee ?? '', e.service_transaction_fee ?? '', e.ams_affiliate_fee ?? '', e.seller_voucher ?? '', e.payout_amount,
      ]);
      const csv = [header, ...rows].map((r) => r.map(safeCell).join(',')).join('\n');
      const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `SAPAPA-Shopee-Escrow-${days}Hari.csv`;
      a.click();
    }
  }

  const filteredTx = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return (data?.tiktok_transactions ?? []).filter(
      (t) =>
        (!onlyNegative || t.settlement_amount < 0) &&
        (!q || t.order_id.toLowerCase().includes(q) || t.type.toLowerCase().includes(q))
    );
  }, [data, txSearch, onlyNegative]);

  const filteredEscrows = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return (data?.shopee_escrows ?? []).filter(
      (e) =>
        (!onlyNegative || e.payout_amount < 0) &&
        (!q || e.order_sn.toLowerCase().includes(q) || (e.payment_method || '').toLowerCase().includes(q))
    );
  }, [data, txSearch, onlyNegative]);

  const activeListLen = tab === 'tiktok' ? filteredTx.length : filteredEscrows.length;
  const totalPages = Math.max(1, Math.ceil(activeListLen / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);

  const s = data?.summary;
  const ttTakeHomePct =
    s && s.tiktok_revenue_total > 0
      ? Math.max(0, Math.min(100, Math.round((s.tiktok_settlement_total / s.tiktok_revenue_total) * 100)))
      : 0;
  const ttFeePct =
    s && s.tiktok_revenue_total > 0
      ? Math.max(0, Math.min(100, Math.round((s.tiktok_fee_total / s.tiktok_revenue_total) * 100)))
      : 0;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#706B61]">
            Buku Besar Pencairan Live
          </p>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-[#171615]">
            Auto-Settlement, Escrow &amp; Komisi Affiliate
          </h1>
          <p className="mt-1 text-sm text-[#706B61]">
            Rekonsiliasi dana cair langsung dari API Finance TikTok Shop &amp; Escrow Shopee — tanpa perlu upload CSV manual.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-[#E5E1D8] bg-[#F3F0EA] p-0.5">
            {[7, 14, 30].map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={`rounded-[10px] px-3 py-1.5 text-xs font-semibold transition ${
                  days === d ? 'bg-[#1C1B19] text-[#FAF9F6] shadow-xs' : 'text-[#524F48] hover:text-[#171615]'
                }`}
              >
                {d}H
              </button>
            ))}
          </div>
          <button
            onClick={() => load(days, selectedStatementId, true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 py-2 text-xs font-semibold text-[#171615] hover:bg-[#F8F6F2] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Tarik Live
          </button>
          <button
            onClick={exportCsv}
            disabled={!data}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1B19] px-3.5 py-2 text-xs font-semibold text-[#FAF9F6] hover:bg-[#2F2D29] disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-xs font-medium text-rose-900">
          {error}
        </div>
      )}

      {/* Executive Cashflow Ledger Strip */}
      <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
        <div className="grid grid-cols-2 divide-y divide-[#EAE6DD] lg:grid-cols-4 lg:divide-x lg:divide-y-0">
          <div className="p-4 sm:p-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
              Dana Cair TikTok ({days}H)
            </div>
            <div className="mt-1.5 font-mono text-xl font-bold tabular-nums text-emerald-700 sm:text-2xl">
              {loading ? '—' : formatRupiah(s?.tiktok_settlement_total ?? 0)}
            </div>
            <div className="mt-1 text-xs text-[#706B61]">
              Dari omzet <span className="font-mono text-[#171615]">{formatRupiah(s?.tiktok_revenue_total ?? 0)}</span>
            </div>
          </div>

          <div className="p-4 sm:p-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
              Escrow Cair Shopee ({days}H)
            </div>
            <div className="mt-1.5 font-mono text-xl font-bold tabular-nums text-[#171615] sm:text-2xl">
              {loading ? '—' : formatRupiah(s?.shopee_payout_total ?? 0)}
            </div>
            <div className="mt-1 text-xs text-[#706B61]">
              <span className="font-mono font-semibold text-[#171615]">{(s?.shopee_order_count ?? 0).toLocaleString('id-ID')}</span> pesanan dirilis
            </div>
          </div>

          <div className="p-4 sm:p-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
              Potongan Fee TikTok
            </div>
            <div className="mt-1.5 font-mono text-xl font-bold tabular-nums text-rose-700 sm:text-2xl">
              {loading ? '—' : `-${formatRupiah(s?.tiktok_fee_total ?? 0)}`}
            </div>
            <div className="mt-1 text-xs text-[#706B61]">
              Rasio potongan <span className="font-mono font-semibold text-[#171615]">{ttFeePct}%</span> dari revenue
            </div>
          </div>

          <div className="p-4 sm:p-5">
            <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
              Pesanan Minus &amp; Ongkir Retur
            </div>
            <div className="mt-1.5 font-mono text-xl font-bold tabular-nums text-rose-700 sm:text-2xl">
              {loading
                ? '—'
                : formatRupiah((s?.tiktok_negative_total ?? 0) + (s?.shopee_negative_total ?? 0))}
            </div>
            <div className="mt-1 text-xs text-[#706B61]">
              <span className="font-mono font-semibold text-rose-700">
                {(s?.tiktok_negative_count ?? 0) + (s?.shopee_negative_count ?? 0)}
              </span>{' '}
              transaksi minus · Ongkir Retur{' '}
              <span className="font-mono text-[#171615]">
                {formatRupiah((s?.tiktok_return_shipping_total ?? 0) + (s?.shopee_return_shipping_total ?? 0))}
              </span>
            </div>
          </div>
        </div>

        {/* Take-home ratio architectural bar */}
        {!loading && s && s.tiktok_revenue_total > 0 && (
          <div className="border-t border-[#EFECE6] bg-[#FAF9F6] px-5 py-3">
            <div className="flex items-center justify-between text-[11px] text-[#524F48]">
              <span>
                Komposisi Pencairan TikTok: <strong className="font-mono text-emerald-700">{ttTakeHomePct}% Dana Bersih</strong> vs{' '}
                <strong className="font-mono text-rose-700">{ttFeePct}% Potongan Platform &amp; Ads</strong>
              </span>
              <span className="font-mono text-[#706B61]">
                Net Take-Home {formatRupiah(s.tiktok_settlement_total)}
              </span>
            </div>
            <div className="mt-1.5 flex h-1.5 overflow-hidden rounded-full bg-[#E5E1D8]">
              <div className="bg-emerald-600 transition-all" style={{ width: `${ttTakeHomePct}%` }} />
              <div className="bg-rose-500/80 transition-all" style={{ width: `${ttFeePct}%` }} />
            </div>
          </div>
        )}
      </div>

      {/* Tabs + Search Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex rounded-xl border border-[#E5E1D8] bg-white p-1 shadow-xs">
          <button
            onClick={() => {
              setTab('tiktok');
              setPage(1);
            }}
            className={`rounded-lg px-4 py-1.5 text-xs font-semibold transition ${
              tab === 'tiktok' ? 'bg-[#1C1B19] text-[#FAF9F6]' : 'text-[#524F48] hover:text-[#171615]'
            }`}
          >
            TikTok Statements ({data?.tiktok_statements.length ?? 0})
          </button>
          <button
            onClick={() => {
              setTab('shopee');
              setPage(1);
            }}
            className={`rounded-lg px-4 py-1.5 text-xs font-semibold transition ${
              tab === 'shopee' ? 'bg-[#1C1B19] text-[#FAF9F6]' : 'text-[#524F48] hover:text-[#171615]'
            }`}
          >
            Shopee Escrow ({data?.shopee_escrows.length ?? 0})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => {
              setOnlyNegative((v) => !v);
              setPage(1);
            }}
            className={`rounded-xl border px-3 py-2 text-xs font-semibold transition ${
              onlyNegative
                ? 'border-rose-700 bg-rose-700 text-white'
                : 'border-rose-200 bg-rose-50/70 text-rose-800 hover:bg-rose-100/70'
            }`}
          >
            Pesanan Minus Saja (
            {tab === 'tiktok'
              ? s?.tiktok_negative_count ?? 0
              : s?.shopee_negative_count ?? 0}
            )
          </button>
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#918B80]" />
            <input
              value={txSearch}
              onChange={(e) => {
                setTxSearch(e.target.value);
                setPage(1);
              }}
              placeholder={tab === 'tiktok' ? 'Filter Order ID TikTok...' : 'Filter Order SN / COD...'}
              className="w-full rounded-xl border border-[#E5E1D8] bg-white py-2 pl-9 pr-3 text-xs text-[#171615] placeholder:text-[#918B80] focus:border-[#1C1B19] focus:outline-none"
            />
          </div>
        </div>
      </div>

      {loading ? (
        <div className="animate-pulse rounded-2xl border border-[#E5E1D8] bg-white p-6">
          <div className="h-4 w-48 rounded bg-[#F1EEE8]" />
          <div className="mt-4 space-y-2.5">
            {Array.from({ length: 6 }).map((_, i) => (
              <div key={i} className="h-9 rounded-lg bg-[#F8F6F2]" />
            ))}
          </div>
        </div>
      ) : tab === 'tiktok' ? (
        <div className="grid gap-4 lg:grid-cols-12">
          {/* Statement Rail */}
          <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs lg:col-span-4">
            <div className="border-b border-[#EFECE6] bg-[#FAF9F6] px-4 py-3 text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
              Daftar Statement ({data?.tiktok_statements.length ?? 0})
            </div>
            <div className="max-h-[560px] divide-y divide-[#EFECE6] overflow-y-auto">
              {(data?.tiktok_statements ?? []).map((st) => {
                const active = st.id === (data?.selected_statement_id || selectedStatementId);
                return (
                  <button
                    key={st.id}
                    onClick={() => {
                      setSelectedStatementId(st.id);
                      setPage(1);
                      void load(days, st.id, false);
                    }}
                    className={`w-full px-4 py-3.5 text-left transition ${
                      active ? 'bg-[#F3F0EA] border-l-[3px] border-l-[#1C1B19]' : 'hover:bg-[#FAF9F6]'
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs font-bold text-[#171615]">{fmtDate(st.statement_time)}</span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                          st.payment_status === 'PAID'
                            ? 'bg-emerald-50 text-emerald-700'
                            : 'bg-amber-50 text-amber-800'
                        }`}
                      >
                        {st.payment_status === 'PAID' ? <CheckCircle2 className="h-2.5 w-2.5" /> : <Clock className="h-2.5 w-2.5" />}
                        {st.payment_status}
                      </span>
                    </div>
                    <div className="mt-1.5 flex items-baseline justify-between">
                      <span className="font-mono text-[10px] text-[#706B61]">#{st.id.slice(-8)}</span>
                      <span className="font-mono text-sm font-bold tabular-nums text-emerald-700">
                        {formatRupiah(st.settlement_amount)}
                      </span>
                    </div>
                    <div className="mt-1 flex justify-between text-[11px] text-[#706B61]">
                      <span>Rev {formatRupiah(st.revenue_amount)}</span>
                      <span className="text-rose-700">Fee {formatRupiah(st.fee_amount)}</span>
                    </div>
                  </button>
                );
              })}
            </div>
          </div>

          {/* Transaction Ledger */}
          <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs lg:col-span-8">
            <div className="flex items-center justify-between border-b border-[#EFECE6] bg-[#FAF9F6] px-4 py-3">
              <span className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
                Rincian Transaksi · #{(data?.selected_statement_id || '-').slice(-10)}
              </span>
              <span className="font-mono text-[11px] text-[#524F48]">{filteredTx.length} order</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#EFECE6] bg-white text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">
                  <tr>
                    <th className="px-4 py-2.5">Order ID</th>
                    <th className="px-3 py-2.5 text-right">Revenue</th>
                    <th className="px-3 py-2.5 text-right">Platform</th>
                    <th className="px-3 py-2.5 text-right">Affiliate</th>
                    <th className="px-3 py-2.5 text-right">GMV Ads</th>
                    <th className="px-3 py-2.5 text-right">Ongkir / Retur</th>
                    <th className="px-3 py-2.5 text-right">Total Fee</th>
                    <th className="px-4 py-2.5 text-right">Dana Cair</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3F0EA] font-mono tabular-nums">
                  {filteredTx.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE).map((tx) => {
                    const isNeg = tx.settlement_amount < 0;
                    return (
                    <tr key={tx.id} className={isNeg ? 'bg-rose-50/60 hover:bg-rose-50' : 'hover:bg-[#FAF9F6]'}>
                      <td className="px-4 py-2.5 text-[11px] font-semibold text-[#171615]">
                        <span>{tx.order_id}</span>
                        {isNeg && (
                          <span className="ml-1.5 rounded bg-rose-100 px-1.5 py-0.5 font-sans text-[9.5px] font-bold text-rose-800">
                            MINUS
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 text-right text-[#171615]">{formatRupiah(tx.revenue_amount)}</td>
                      <td className="px-3 py-2.5 text-right text-[#706B61]">
                        {tx.platform_dynamic_fee > 0 ? `-${formatRupiah(tx.platform_dynamic_fee)}` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right text-[#524F48]">
                        {tx.affiliate_commission > 0 ? `-${formatRupiah(tx.affiliate_commission)}` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right text-amber-700">
                        {tx.gmv_max_ad_fee > 0 ? `-${formatRupiah(tx.gmv_max_ad_fee)}` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right text-rose-700">
                        {tx.shipping_cost_amount < 0 ? formatRupiah(tx.shipping_cost_amount) : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right text-rose-700">{formatRupiah(tx.fee_tax_amount)}</td>
                      <td className={`px-4 py-2.5 text-right font-bold ${isNeg ? 'text-rose-700' : 'text-emerald-700'}`}>
                        {formatRupiah(tx.settlement_amount)}
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {filteredTx.length > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-[#EFECE6] bg-[#FAF9F6] px-4 py-2.5 text-xs text-[#524F48]">
                <span className="font-mono text-[11px]">Hal {safePage} / {totalPages}</span>
                <div className="flex gap-1.5">
                  <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={safePage <= 1} className="rounded-lg border border-[#E5E1D8] bg-white p-1.5 disabled:opacity-40"><ChevronLeft className="h-3.5 w-3.5" /></button>
                  <button onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={safePage >= totalPages} className="rounded-lg border border-[#E5E1D8] bg-white p-1.5 disabled:opacity-40"><ChevronRight className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        <div className="space-y-4">
          {/* Structured Single Order Escrow Inspector */}
          <div className="rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs">
            <div className="flex flex-col gap-2 sm:flex-row">
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#918B80]" />
                <input
                  value={lookupSn}
                  onChange={(e) => setLookupSn(e.target.value)}
                  onKeyDown={(e) => e.key === 'Enter' && void lookupShopeeOrder()}
                  placeholder="Inspeksi Escrow Live per 1 Order SN Shopee (contoh: 261224PGF0RWQR)..."
                  className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] py-2 pl-9 pr-3 text-xs text-[#171615] focus:border-[#1C1B19] focus:bg-white focus:outline-none"
                />
              </div>
              <button
                onClick={lookupShopeeOrder}
                disabled={lookupBusy || !lookupSn.trim()}
                className="rounded-xl bg-[#1C1B19] px-4 py-2 text-xs font-semibold text-[#FAF9F6] hover:bg-[#312F2B] disabled:opacity-40"
              >
                {lookupBusy ? 'Mengecek...' : 'Cek Escrow Order'}
              </button>
            </div>
            {lookupErr && <div className="mt-2 text-xs text-rose-700">{lookupErr}</div>}
            {lookupResult && (
              <div className="mt-3 flex flex-wrap items-center justify-between gap-4 rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] p-3.5 text-xs">
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-[#706B61]">Order SN</div>
                  <div className="font-mono font-bold text-[#171615]">{lookupResult.order_sn}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-[#706B61]">Total Pembeli</div>
                  <div className="font-mono font-bold">{formatRupiah(Number(lookupResult.order_income.buyer_total_amount || 0))}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-[#706B61]">Komisi Admin</div>
                  <div className="font-mono font-bold text-rose-700">-{formatRupiah(Number(lookupResult.order_income.commission_fee || 0))}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-[#706B61]">Pembayaran</div>
                  <div className="font-semibold text-[#171615]">{String(lookupResult.order_income.buyer_payment_method || '-')}</div>
                </div>
                <div>
                  <div className="text-[10px] uppercase tracking-wider text-[#706B61]">Dana Cair Bersih</div>
                  <div className="font-mono text-sm font-bold text-emerald-700">
                    {formatRupiah(Number(lookupResult.order_income.escrow_amount_after_adjustment || lookupResult.order_income.escrow_amount || 0))}
                  </div>
                </div>
                <button onClick={() => setLookupResult(null)} className="text-[#918B80] hover:text-[#171615]">
                  <X className="h-4 w-4" />
                </button>
              </div>
            )}
          </div>

          <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
            <div className="overflow-x-auto">
              <table className="w-full text-left text-xs">
                <thead className="border-b border-[#EFECE6] bg-[#FAF9F6] text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">
                  <tr>
                    <th className="px-4 py-3">Order SN</th>
                    <th className="px-3 py-3">Waktu Cair</th>
                    <th className="px-3 py-3">Metode</th>
                    <th className="px-3 py-3 text-right">Pembeli</th>
                    <th className="px-3 py-3 text-right">Komisi</th>
                    <th className="px-3 py-3 text-right">Layanan</th>
                    <th className="px-3 py-3 text-right">Ongkir Retur</th>
                    <th className="px-3 py-3 text-right">AMS</th>
                    <th className="px-4 py-3 text-right">Dana Cair</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#F3F0EA] font-mono tabular-nums">
                  {filteredEscrows.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE).map((e) => {
                    const isNeg = e.payout_amount < 0;
                    return (
                    <tr key={e.order_sn} className={isNeg ? 'bg-rose-50/60 hover:bg-rose-50' : 'hover:bg-[#FAF9F6]'}>
                      <td className="px-4 py-2.5 text-[11px] font-semibold text-[#171615]">
                        <span>{e.order_sn}</span>
                        {isNeg && (
                          <span className="ml-1.5 rounded bg-rose-100 px-1.5 py-0.5 font-sans text-[9.5px] font-bold text-rose-800">
                            MINUS
                          </span>
                        )}
                      </td>
                      <td className="px-3 py-2.5 font-sans text-[#706B61]">{fmtDate(e.release_time)}</td>
                      <td className="px-3 py-2.5 font-sans text-[#524F48]">{e.payment_method || '—'}</td>
                      <td className="px-3 py-2.5 text-right">{e.buyer_total_amount !== null ? formatRupiah(e.buyer_total_amount) : '—'}</td>
                      <td className="px-3 py-2.5 text-right text-rose-700">{e.commission_fee !== null ? `-${formatRupiah(e.commission_fee)}` : '—'}</td>
                      <td className="px-3 py-2.5 text-right text-[#706B61]">{e.service_transaction_fee !== null ? `-${formatRupiah(e.service_transaction_fee)}` : '—'}</td>
                      <td className="px-3 py-2.5 text-right text-rose-700">
                        {e.return_shipping_fee && e.return_shipping_fee > 0 ? `-${formatRupiah(e.return_shipping_fee)}` : '—'}
                      </td>
                      <td className="px-3 py-2.5 text-right text-[#524F48]">{e.ams_affiliate_fee && e.ams_affiliate_fee > 0 ? `-${formatRupiah(e.ams_affiliate_fee)}` : '—'}</td>
                      <td className={`px-4 py-2.5 text-right font-bold ${isNeg ? 'text-rose-700' : 'text-emerald-700'}`}>{formatRupiah(e.payout_amount)}</td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {filteredEscrows.length > PAGE_SIZE && (
              <div className="flex items-center justify-between border-t border-[#EFECE6] bg-[#FAF9F6] px-4 py-2.5 text-xs text-[#524F48]">
                <span className="font-mono text-[11px]">Hal {safePage} / {totalPages} ({filteredEscrows.length} pesanan)</span>
                <div className="flex gap-1.5">
                  <button onClick={() => setPage((p) => Math.max(1, p - 1))} disabled={safePage <= 1} className="rounded-lg border border-[#E5E1D8] bg-white p-1.5 disabled:opacity-40"><ChevronLeft className="h-3.5 w-3.5" /></button>
                  <button onClick={() => setPage((p) => Math.min(totalPages, p + 1))} disabled={safePage >= totalPages} className="rounded-lg border border-[#E5E1D8] bg-white p-1.5 disabled:opacity-40"><ChevronRight className="h-3.5 w-3.5" /></button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
