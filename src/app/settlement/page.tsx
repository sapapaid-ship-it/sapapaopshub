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
  Truck,
  Package,
  Hourglass,
  AlertTriangle,
  Wallet,
} from 'lucide-react';
import { formatNumber, formatRupiah } from '@/lib/format';
import { getClientCache, getClientCacheAgeMs, setClientCache } from '@/lib/client-cache';
import type { InTransitFundsResult, InTransitStageKey } from '@/lib/in-transit-funds';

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
  in_transit_funds?: InTransitFundsResult;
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
  const [tab, setTab] = useState<'in_transit' | 'tiktok' | 'shopee'>('in_transit');
  const [inTransitChannel, setInTransitChannel] = useState<string>('all');
  const [inTransitStage, setInTransitStage] = useState<'all' | InTransitStageKey>('all');
  const [inTransitPayment, setInTransitPayment] = useState<'all' | 'cod' | 'non_cod'>('all');
  const [inTransitOver7d, setInTransitOver7d] = useState(false);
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

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    const qTab = sp.get('tab');
    if (qTab === 'tiktok' || qTab === 'shopee' || qTab === 'in_transit') {
      setTab(qTab);
    }
    const qStage = sp.get('stage');
    if (qStage === 'perlu_dikirim' || qStage === 'dikirim' || qStage === 'menunggu_cair') {
      setInTransitStage(qStage);
      setTab('in_transit');
    }
  }, []);

  async function load(d = days, stmtId = selectedStatementId, force = false) {
    const cacheKey = `settlement:live:${d}:${stmtId || 'latest'}`;
    if (!force) {
      const cached = getClientCache<SettlementPayload>(cacheKey, 180_000);
      if (cached && cached.ok) {
        setData(cached);
        if (!stmtId && cached.selected_statement_id) {
          setSelectedStatementId(cached.selected_statement_id);
        }
        setLoading(false);
        if (getClientCacheAgeMs(cacheKey) < 45_000) return;
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }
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
        setClientCache(cacheKey, json);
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
    if (tab === 'in_transit') {
      const header = ['Order No', 'Resi', 'Marketplace', 'Toko', 'Tanggal Order', 'Tahap', 'Kurir', 'Pembayaran', 'Umur (Hari)', 'Omzet Kotor', 'Est. Fee', 'Est. Dana Cair'];
      const rows = filteredInTransit.map((o) => [
        o.order_no,
        o.tracking_no || '-',
        o.channel.toUpperCase(),
        o.store_name,
        o.order_date,
        o.stage_label,
        o.courier,
        o.is_cod ? 'COD' : 'Non-COD',
        o.days_age,
        o.gross_amount,
        o.est_fee,
        o.est_net_cair,
      ]);
      const csv = [header, ...rows].map((r) => r.map(safeCell).join(',')).join('\n');
      const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
      const a = document.createElement('a');
      a.href = URL.createObjectURL(blob);
      a.download = `SAPAPA-Estimasi-Uang-Di-Jalan-${new Date().toISOString().slice(0, 10)}.csv`;
      a.click();
    } else if (tab === 'tiktok') {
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

  const filteredInTransit = useMemo(() => {
    const q = txSearch.trim().toLowerCase();
    return (data?.in_transit_funds?.orders ?? []).filter((o) => {
      if (inTransitChannel !== 'all' && o.channel !== inTransitChannel) return false;
      if (inTransitStage !== 'all' && o.stage !== inTransitStage) return false;
      if (inTransitPayment === 'cod' && !o.is_cod) return false;
      if (inTransitPayment === 'non_cod' && o.is_cod) return false;
      if (inTransitOver7d && o.days_age <= 7) return false;
      if (q) {
        const hay = `${o.order_no} ${o.tracking_no || ''} ${o.store_name} ${o.courier} ${o.customer_name || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [data, txSearch, inTransitChannel, inTransitStage, inTransitPayment, inTransitOver7d]);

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

  const activeListLen =
    tab === 'in_transit'
      ? filteredInTransit.length
      : tab === 'tiktok'
        ? filteredTx.length
        : filteredEscrows.length;
  const totalPages = Math.max(1, Math.ceil(activeListLen / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);

  const itf = data?.in_transit_funds;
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

      {/* Spotlight Banner: Estimasi Semua Uang di Jalan / Belum Cair (Semua Marketplace) */}
      <div className="overflow-hidden rounded-2xl border border-sky-200/90 bg-gradient-to-r from-sky-50/80 via-white to-emerald-50/40 shadow-xs">
        <div className="p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start gap-3.5 min-w-0">
            <div className="w-11 h-11 rounded-2xl bg-sky-600 text-white flex items-center justify-center shrink-0 shadow-xs">
              <Truck className="w-5 h-5" />
            </div>
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <span className="text-[11px] font-bold uppercase tracking-[0.09em] text-sky-700">
                  Estimasi Total Uang di Jalan &amp; Belum Cair · Semua Marketplace
                </span>
                {itf && (
                  <span className="rounded-full bg-white border border-sky-200 px-2 py-0.5 text-[10px] font-semibold text-sky-700">
                    {formatNumber(itf.total_orders)} paket aktif · window {itf.window_days}H
                  </span>
                )}
              </div>
              <div className="mt-1 flex flex-wrap items-baseline gap-x-3 gap-y-1">
                <span className="font-mono text-2xl sm:text-3xl font-extrabold tabular-nums text-slate-900">
                  {loading ? '—' : formatRupiah(itf?.total_est_net_cair ?? 0)}
                </span>
                {!loading && itf && (
                  <span className="text-xs text-slate-500">
                    est. cair bersih · omzet kotor{' '}
                    <strong className="font-mono text-slate-700">{formatRupiah(itf.total_gross)}</strong>{' '}
                    · est. fee{' '}
                    <strong className="font-mono text-rose-700">-{formatRupiah(itf.total_est_fee)}</strong>
                  </span>
                )}
              </div>
            </div>
          </div>

          {!loading && itf && (
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              {itf.by_channel.map((ch) => (
                <button
                  key={ch.channel}
                  type="button"
                  onClick={() => {
                    setTab('in_transit');
                    setInTransitChannel((prev) => (prev === ch.channel ? 'all' : ch.channel));
                    setPage(1);
                  }}
                  className={`rounded-xl border px-3 py-2 text-left transition ${
                    tab === 'in_transit' && inTransitChannel === ch.channel
                      ? 'border-sky-600 bg-sky-600 text-white'
                      : 'border-slate-200/90 bg-white hover:border-sky-300 text-slate-800'
                  }`}
                >
                  <div className="text-[10px] font-semibold uppercase tracking-wider opacity-75">
                    {ch.label} ({formatNumber(ch.count)})
                  </div>
                  <div className="font-mono text-sm font-bold tabular-nums">
                    {formatRupiah(ch.est_net_cair)}
                  </div>
                </button>
              ))}
            </div>
          )}
        </div>
      </div>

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
        <div className="inline-flex flex-wrap rounded-xl border border-[#E5E1D8] bg-white p-1 shadow-xs gap-0.5">
          <button
            onClick={() => {
              setTab('in_transit');
              setPage(1);
            }}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              tab === 'in_transit' ? 'bg-sky-600 text-white shadow-xs' : 'text-[#524F48] hover:text-[#171615]'
            }`}
          >
            <Truck className="h-3.5 w-3.5" />
            Uang di Jalan ({formatNumber(itf?.total_orders ?? 0)})
          </button>
          <button
            onClick={() => {
              setTab('tiktok');
              setPage(1);
            }}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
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
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              tab === 'shopee' ? 'bg-[#1C1B19] text-[#FAF9F6]' : 'text-[#524F48] hover:text-[#171615]'
            }`}
          >
            Shopee Escrow ({data?.shopee_escrows.length ?? 0})
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {tab !== 'in_transit' && (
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
          )}
          <div className="relative w-full sm:w-64">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#918B80]" />
            <input
              value={txSearch}
              onChange={(e) => {
                setTxSearch(e.target.value);
                setPage(1);
              }}
              placeholder={
                tab === 'in_transit'
                  ? 'Cari No. Pesanan, Resi, Kurir...'
                  : tab === 'tiktok'
                    ? 'Filter Order ID TikTok...'
                    : 'Filter Order SN / COD...'
              }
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
      ) : tab === 'in_transit' ? (
        <div className="space-y-4">
          {/* 3-Stage Clickable Pipeline Cards */}
          {itf && (
            <>
              <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                {[
                  {
                    key: 'perlu_dikirim' as const,
                    title: '1. Perlu Dikirim (Di Gudang)',
                    desc: 'Pesanan masuk belum pickup kurir',
                    icon: Package,
                    accent: 'text-amber-700 bg-amber-50 border-amber-200',
                    activeBorder: 'ring-2 ring-amber-500 border-amber-400',
                    row: itf.stages.perlu_dikirim,
                  },
                  {
                    key: 'dikirim' as const,
                    title: '2. Sedang di Jalan (Kurir)',
                    desc: 'Paket dalam perjalanan ke pembeli',
                    icon: Truck,
                    accent: 'text-sky-700 bg-sky-50 border-sky-200',
                    activeBorder: 'ring-2 ring-sky-500 border-sky-400',
                    row: itf.stages.dikirim,
                  },
                  {
                    key: 'menunggu_cair' as const,
                    title: '3. Sampai · Menunggu Cair',
                    desc: 'Terkirim, menunggu rilis escrow/statement',
                    icon: Hourglass,
                    accent: 'text-emerald-700 bg-emerald-50 border-emerald-200',
                    activeBorder: 'ring-2 ring-emerald-500 border-emerald-400',
                    row: itf.stages.menunggu_cair,
                  },
                ].map((card) => {
                  const Icon = card.icon;
                  const active = inTransitStage === card.key;
                  const pct =
                    itf.total_est_net_cair > 0
                      ? Math.round((card.row.est_net_cair / itf.total_est_net_cair) * 100)
                      : 0;
                  return (
                    <button
                      key={card.key}
                      type="button"
                      onClick={() => {
                        setInTransitStage((prev) => (prev === card.key ? 'all' : card.key));
                        setPage(1);
                      }}
                      className={`text-left rounded-2xl border bg-white p-4 shadow-xs transition hover:border-slate-300 ${
                        active ? card.activeBorder : 'border-[#E5E1D8]'
                      }`}
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs font-bold text-slate-800">{card.title}</span>
                        <span className={`inline-flex items-center gap-1 rounded-lg border px-2 py-0.5 text-[10px] font-bold ${card.accent}`}>
                          <Icon className="w-3 h-3" />
                          {pct}%
                        </span>
                      </div>
                      <p className="mt-2 font-mono text-xl font-extrabold tabular-nums text-slate-900">
                        {formatRupiah(card.row.est_net_cair)}
                      </p>
                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-1 text-[11px] text-slate-500">
                        <span>{formatNumber(card.row.count)} paket · {card.desc}</span>
                      </div>
                      <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-[10.5px] text-slate-500 font-mono">
                        <span>COD: {formatRupiah(card.row.cod_net)} ({card.row.cod_count})</span>
                        <span>Non-COD: {formatRupiah(card.row.non_cod_net)} ({card.row.non_cod_count})</span>
                      </div>
                    </button>
                  );
                })}
              </div>

              {/* Per-Store Breakdown + Aging & Payment Health */}
              <div className="grid grid-cols-1 lg:grid-cols-12 gap-4">
                <div className="lg:col-span-7 rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs space-y-3">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#524F48]">
                      Rincian Per Toko &amp; Marketplace
                    </h3>
                    <span className="text-[11px] text-slate-400">
                      Klik toko/channel untuk filter daftar pesanan
                    </span>
                  </div>
                  <div className="space-y-2.5">
                    {itf.by_store.length === 0 ? (
                      <p className="text-xs text-slate-400 py-4 text-center">
                        Tidak ada estimasi uang belum cair dalam {itf.window_days} hari terakhir.
                      </p>
                    ) : (
                      itf.by_store.map((st) => {
                        const share =
                          itf.total_est_net_cair > 0
                            ? Math.max(2, Math.round((st.est_net_cair / itf.total_est_net_cair) * 100))
                            : 0;
                        return (
                          <div
                            key={`${st.channel}-${st.store_name}`}
                            className="rounded-xl border border-slate-200/80 bg-slate-50/50 p-3 space-y-1.5"
                          >
                            <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                                    st.channel === 'shopee'
                                      ? 'bg-orange-100 text-orange-800'
                                      : st.channel === 'tiktok'
                                        ? 'bg-slate-900 text-white'
                                        : 'bg-blue-100 text-blue-800'
                                  }`}
                                >
                                  {st.channel}
                                </span>
                                <span className="font-bold text-slate-900">{st.store_name}</span>
                                <span className="text-[11px] text-slate-500">
                                  ({formatNumber(st.count)} paket)
                                </span>
                              </div>
                              <div className="font-mono font-extrabold text-slate-900 tabular-nums">
                                {formatRupiah(st.est_net_cair)}{' '}
                                <span className="text-[11px] font-semibold text-slate-400">({share}%)</span>
                              </div>
                            </div>
                            <div className="h-1.5 rounded-full bg-slate-200 overflow-hidden flex">
                              <div
                                className="bg-amber-400"
                                style={{
                                  width: `${st.est_net_cair > 0 ? (st.perlu_dikirim_net / st.est_net_cair) * 100 : 0}%`,
                                }}
                                title={`Perlu Dikirim: ${formatRupiah(st.perlu_dikirim_net)}`}
                              />
                              <div
                                className="bg-sky-500"
                                style={{
                                  width: `${st.est_net_cair > 0 ? (st.dikirim_net / st.est_net_cair) * 100 : 0}%`,
                                }}
                                title={`Sedang di Jalan: ${formatRupiah(st.dikirim_net)}`}
                              />
                              <div
                                className="bg-emerald-500"
                                style={{
                                  width: `${st.est_net_cair > 0 ? (st.menunggu_cair_net / st.est_net_cair) * 100 : 0}%`,
                                }}
                                title={`Sampai Menunggu Cair: ${formatRupiah(st.menunggu_cair_net)}`}
                              />
                            </div>
                            <div className="flex flex-wrap gap-x-4 gap-y-0.5 text-[10.5px] text-slate-500 font-mono">
                              <span>Gudang: {formatRupiah(st.perlu_dikirim_net)}</span>
                              <span>Di Jalan: {formatRupiah(st.dikirim_net)}</span>
                              <span>Menunggu Cair: {formatRupiah(st.menunggu_cair_net)}</span>
                            </div>
                          </div>
                        );
                      })
                    )}
                  </div>
                </div>

                <div className="lg:col-span-5 rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs flex flex-col justify-between gap-3">
                  <div className="space-y-3">
                    <h3 className="text-xs font-bold uppercase tracking-wider text-[#524F48] flex items-center gap-1.5">
                      <Wallet className="w-3.5 h-3.5 text-sky-600" />
                      Umur Dana &amp; Komposisi COD
                    </h3>
                    <div className="grid grid-cols-3 gap-2 text-center">
                      <div className="rounded-xl border border-emerald-200/70 bg-emerald-50/40 p-2.5">
                        <div className="text-[10px] font-bold text-emerald-700">0–3 Hari</div>
                        <div className="mt-1 font-mono text-xs font-extrabold text-slate-900">
                          {formatRupiah(itf.aging.d0_3.est_net_cair)}
                        </div>
                        <div className="text-[10px] text-slate-500">{formatNumber(itf.aging.d0_3.count)} pkt</div>
                      </div>
                      <div className="rounded-xl border border-sky-200/70 bg-sky-50/40 p-2.5">
                        <div className="text-[10px] font-bold text-sky-700">4–7 Hari</div>
                        <div className="mt-1 font-mono text-xs font-extrabold text-slate-900">
                          {formatRupiah(itf.aging.d4_7.est_net_cair)}
                        </div>
                        <div className="text-[10px] text-slate-500">{formatNumber(itf.aging.d4_7.count)} pkt</div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setInTransitOver7d((v) => !v);
                          setPage(1);
                        }}
                        className={`rounded-xl border p-2.5 transition ${
                          inTransitOver7d
                            ? 'border-amber-600 bg-amber-600 text-white'
                            : 'border-amber-200/80 bg-amber-50/60 hover:border-amber-400 text-slate-900'
                        }`}
                      >
                        <div className={`text-[10px] font-bold ${inTransitOver7d ? 'text-amber-100' : 'text-amber-800'}`}>
                          &gt; 7 Hari
                        </div>
                        <div className="mt-1 font-mono text-xs font-extrabold">
                          {formatRupiah(itf.aging.over_7.est_net_cair)}
                        </div>
                        <div className={`text-[10px] ${inTransitOver7d ? 'text-amber-100' : 'text-slate-500'}`}>
                          {formatNumber(itf.aging.over_7.count)} pkt
                        </div>
                      </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2 text-xs">
                      <button
                        type="button"
                        onClick={() => {
                          setInTransitPayment((p) => (p === 'cod' ? 'all' : 'cod'));
                          setPage(1);
                        }}
                        className={`rounded-xl border p-2.5 text-left transition ${
                          inTransitPayment === 'cod'
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-slate-50/70 hover:border-slate-300'
                        }`}
                      >
                        <div className="text-[10px] font-semibold uppercase opacity-75">
                          COD ({formatNumber(itf.cod_orders)} pkt)
                        </div>
                        <div className="mt-0.5 font-mono font-bold">
                          {formatRupiah(itf.cod_est_net_cair)}
                        </div>
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setInTransitPayment((p) => (p === 'non_cod' ? 'all' : 'non_cod'));
                          setPage(1);
                        }}
                        className={`rounded-xl border p-2.5 text-left transition ${
                          inTransitPayment === 'non_cod'
                            ? 'border-slate-900 bg-slate-900 text-white'
                            : 'border-slate-200 bg-slate-50/70 hover:border-slate-300'
                        }`}
                      >
                        <div className="text-[10px] font-semibold uppercase opacity-75">
                          Non-COD ({formatNumber(itf.non_cod_orders)} pkt)
                        </div>
                        <div className="mt-0.5 font-mono font-bold">
                          {formatRupiah(itf.non_cod_est_net_cair)}
                        </div>
                      </button>
                    </div>
                  </div>

                  <div className="rounded-xl border border-amber-200/70 bg-amber-50/50 px-3 py-2 text-[11px] text-amber-900 flex items-start gap-2">
                    <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
                    <span>
                      <strong>{formatNumber(itf.excluded_return_count)}</strong> paket retur/gagal kirim (
                      <span className="font-mono">{formatRupiah(itf.excluded_return_net)}</span>) &amp;{' '}
                      <strong>{formatNumber(itf.live_released_filtered_count)}</strong> escrow yang sudah cair otomatis dikeluarkan agar estimasi tetap akurat.
                    </span>
                  </div>
                </div>
              </div>

              {/* Filter Chips + Table Pesanan Belum Cair */}
              <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
                <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[#EFECE6] bg-[#FAF9F6] px-4 py-3">
                  <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61] mr-1">
                      Daftar Pesanan Belum Cair ({formatNumber(filteredInTransit.length)})
                    </span>
                    {inTransitChannel !== 'all' && (
                      <button
                        type="button"
                        onClick={() => setInTransitChannel('all')}
                        className="inline-flex items-center gap-1 rounded-full bg-sky-100 text-sky-800 px-2.5 py-0.5 text-[10.5px] font-bold"
                      >
                        MP: {inTransitChannel.toUpperCase()} <X className="w-3 h-3" />
                      </button>
                    )}
                    {inTransitStage !== 'all' && (
                      <button
                        type="button"
                        onClick={() => setInTransitStage('all')}
                        className="inline-flex items-center gap-1 rounded-full bg-emerald-100 text-emerald-800 px-2.5 py-0.5 text-[10.5px] font-bold"
                      >
                        Tahap: {inTransitStage.replace('_', ' ')} <X className="w-3 h-3" />
                      </button>
                    )}
                    {inTransitPayment !== 'all' && (
                      <button
                        type="button"
                        onClick={() => setInTransitPayment('all')}
                        className="inline-flex items-center gap-1 rounded-full bg-slate-200 text-slate-800 px-2.5 py-0.5 text-[10.5px] font-bold"
                      >
                        {inTransitPayment === 'cod' ? 'COD' : 'Non-COD'} <X className="w-3 h-3" />
                      </button>
                    )}
                    {inTransitOver7d && (
                      <button
                        type="button"
                        onClick={() => setInTransitOver7d(false)}
                        className="inline-flex items-center gap-1 rounded-full bg-amber-100 text-amber-800 px-2.5 py-0.5 text-[10.5px] font-bold"
                      >
                        Umur &gt; 7 Hari <X className="w-3 h-3" />
                      </button>
                    )}
                  </div>
                  <span className="font-mono text-xs font-bold text-sky-700">
                    Subtotal Filter:{' '}
                    {formatRupiah(filteredInTransit.reduce((acc, o) => acc + o.est_net_cair, 0))}
                  </span>
                </div>
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-[#EFECE6] bg-white text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">
                      <tr>
                        <th className="px-4 py-2.5">No. Pesanan &amp; Resi</th>
                        <th className="px-3 py-2.5">Marketplace / Toko</th>
                        <th className="px-3 py-2.5">Tahap</th>
                        <th className="px-3 py-2.5">Kurir &amp; Bayar</th>
                        <th className="px-3 py-2.5 text-center">Umur</th>
                        <th className="px-3 py-2.5 text-right">Omzet</th>
                        <th className="px-3 py-2.5 text-right">Est. Fee</th>
                        <th className="px-4 py-2.5 text-right">Est. Dana Cair</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[#F3F0EA] tabular-nums">
                      {filteredInTransit.length === 0 ? (
                        <tr>
                          <td colSpan={8} className="px-4 py-8 text-center text-slate-400">
                            Tidak ada pesanan belum cair yang cocok dengan filter.
                          </td>
                        </tr>
                      ) : (
                        filteredInTransit
                          .slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE)
                          .map((o) => (
                            <tr key={o.order_no} className="hover:bg-[#FAF9F6]">
                              <td className="px-4 py-2.5">
                                <div className="font-mono text-[11px] font-bold text-[#171615]">
                                  {o.order_no}
                                </div>
                                <div className="text-[10.5px] text-[#706B61] font-mono">
                                  {o.tracking_no || o.order_date}
                                </div>
                              </td>
                              <td className="px-3 py-2.5">
                                <span
                                  className={`inline-block rounded px-1.5 py-0.5 text-[9.5px] font-bold uppercase ${
                                    o.channel === 'shopee'
                                      ? 'bg-orange-100 text-orange-800'
                                      : o.channel === 'tiktok'
                                        ? 'bg-slate-900 text-white'
                                        : 'bg-blue-100 text-blue-800'
                                  }`}
                                >
                                  {o.channel}
                                </span>
                                <span className="ml-1.5 text-[11px] font-medium text-slate-700">
                                  {o.store_name}
                                </span>
                              </td>
                              <td className="px-3 py-2.5">
                                <span
                                  className={`inline-flex items-center rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                    o.stage === 'perlu_dikirim'
                                      ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                      : o.stage === 'dikirim'
                                        ? 'bg-sky-50 text-sky-800 border border-sky-200'
                                        : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                  }`}
                                >
                                  {o.stage_label}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-[11px] text-slate-600">
                                <div>{o.courier}</div>
                                <span
                                  className={`inline-block mt-0.5 rounded px-1.5 py-0.5 text-[9.5px] font-bold ${
                                    o.is_cod
                                      ? 'bg-amber-100/80 text-amber-900'
                                      : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  {o.is_cod ? 'COD' : 'Non-COD'}
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-center font-mono text-[11px]">
                                <span
                                  className={`rounded-full px-2 py-0.5 font-bold ${
                                    o.days_age > 7
                                      ? 'bg-amber-100 text-amber-800'
                                      : 'bg-slate-100 text-slate-600'
                                  }`}
                                >
                                  {o.days_age}H
                                </span>
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-[#171615]">
                                {formatRupiah(o.gross_amount)}
                              </td>
                              <td className="px-3 py-2.5 text-right font-mono text-rose-700">
                                -{formatRupiah(o.est_fee)}
                              </td>
                              <td className="px-4 py-2.5 text-right font-mono font-bold text-sky-700">
                                {formatRupiah(o.est_net_cair)}
                              </td>
                            </tr>
                          ))
                      )}
                    </tbody>
                  </table>
                </div>
                {filteredInTransit.length > PAGE_SIZE && (
                  <div className="flex items-center justify-between border-t border-[#EFECE6] bg-[#FAF9F6] px-4 py-2.5 text-xs text-[#524F48]">
                    <span className="font-mono text-[11px]">
                      Hal {safePage} / {totalPages} ({formatNumber(filteredInTransit.length)} pesanan ditampilkan dari {formatNumber(itf.total_orders)} total)
                    </span>
                    <div className="flex gap-1.5">
                      <button
                        onClick={() => setPage((p) => Math.max(1, p - 1))}
                        disabled={safePage <= 1}
                        className="rounded-lg border border-[#E5E1D8] bg-white p-1.5 disabled:opacity-40"
                      >
                        <ChevronLeft className="h-3.5 w-3.5" />
                      </button>
                      <button
                        onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                        disabled={safePage >= totalPages}
                        className="rounded-lg border border-[#E5E1D8] bg-white p-1.5 disabled:opacity-40"
                      >
                        <ChevronRight className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </>
          )}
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
