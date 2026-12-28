'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
import { getClientCache, setClientCache } from '@/lib/client-cache';
import DashboardInsightsPanel from '@/components/DashboardInsightsPanel';
import {
  AlertTriangle,
  ArrowRight,
  Package,
  RefreshCw,
  ShoppingBag,
  TrendingUp,
  Wallet,
  FileSpreadsheet,
  Boxes,
  ScanBarcode,
  Truck,
  PackageCheck,
  Megaphone,
  ExternalLink,
  Download,
  Calendar,
  Store,
  Target,
  Pencil,
} from 'lucide-react';
import { formatNumber, formatRupiah, getTodayDateWIB } from '@/lib/format';
import {
  Channel,
  DailyProfitSummary,
  DailyReportRow,
  LowStockAlertRow,
  ResiSummary,
  UserRole,
} from '@/lib/types';

interface DashboardResponse {
  ok: boolean;
  is_demo: boolean;
  role?: UserRole;
  can_see_finance?: boolean;
  can_upload?: boolean;
  date: string;
  start_date?: string;
  end_date?: string;
  store?: string;
  stores?: string[];
  today_packages_count?: number;
  channels: DailyReportRow[];
  low_stock: LowStockAlertRow[];
  pending_returns_count: number;
  resi_summary?: ResiSummary;
  profit_today?: DailyProfitSummary;
  profit_month?: DailyProfitSummary;
  monthly_target_omzet?: number;
}

function shiftDateWIB(baseDate: string, diffDays: number): string {
  const dt = new Date(`${baseDate}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + diffDays);
  return dt.toISOString().slice(0, 10);
}

const CHANNEL_META: Record<
  Channel,
  { label: string; badge: string; dot: string }
> = {
  shopee: {
    label: 'Shopee',
    badge: 'bg-orange-50 text-orange-800 border border-orange-200/80',
    dot: 'bg-orange-500',
  },
  tiktok: {
    label: 'TikTok Shop',
    badge: 'bg-[#141413] text-white border border-[#141413]',
    dot: 'bg-[#141413]',
  },
  lazada: {
    label: 'Lazada',
    badge: 'bg-blue-50 text-blue-800 border border-blue-200/80',
    dot: 'bg-blue-600',
  },
  reseller: {
    label: 'Reseller',
    badge: 'bg-emerald-50 text-emerald-800 border border-emerald-200/80',
    dot: 'bg-emerald-600',
  },
};

export default function DashboardPage() {
  const todayWib = getTodayDateWIB();
  const [startDate, setStartDate] = useState(todayWib);
  const [endDate, setEndDate] = useState(todayWib);
  const [selectedStore, setSelectedStore] = useState('all');
  const [activePreset, setActivePreset] = useState<
    'today' | 'yesterday' | '7d' | 'month' | 'custom'
  >('today');
  const [data, setData] = useState<DashboardResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [exportingSheets, setExportingSheets] = useState(false);
  const [editingTarget, setEditingTarget] = useState(false);
  const [targetInput, setTargetInput] = useState('');
  const [savingTarget, setSavingTarget] = useState(false);

  async function handleDownloadAllSheets() {
    setExportingSheets(true);
    try {
      const [res, XLSX] = await Promise.all([
        fetch('/api/bot/sheets-export', { cache: 'no-store' }),
        import('xlsx'),
      ]);
      const json = await res.json();
      if (json.ok && json.sheets) {
        const wb = XLSX.utils.book_new();
        for (const [sheetName, rows] of Object.entries(json.sheets)) {
          const ws = XLSX.utils.aoa_to_sheet(rows as unknown[][]);
          XLSX.utils.book_append_sheet(wb, ws, sheetName.slice(0, 31));
        }
        XLSX.writeFile(wb, `SAPAPA-Database-Backup-${data?.date || 'all'}.xlsx`);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setExportingSheets(false);
    }
  }

  const dashAbortRef = useRef<AbortController | null>(null);

  async function loadDashboard(
    sDate = startDate,
    eDate = endDate,
    store = selectedStore
  ) {
    dashAbortRef.current?.abort();
    const ctrl = new AbortController();
    dashAbortRef.current = ctrl;
    const qs = new URLSearchParams({
      start_date: sDate,
      end_date: eDate,
      store,
    }).toString();
    const cacheKey = `dashboard:${qs}`;
    const cached = getClientCache<DashboardResponse>(cacheKey, 90_000);
    if (cached) {
      setData(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }

    try {
      const res = await fetch(`/api/dashboard?${qs}`, {
        cache: 'no-store',
        signal: ctrl.signal,
      });
      const json = await res.json();
      if (json.ok) {
        setData(json);
        setClientCache(cacheKey, json);
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
      console.error(err);
    } finally {
      if (dashAbortRef.current === ctrl) setLoading(false);
    }
  }

  function applyPreset(preset: 'today' | 'yesterday' | '7d' | 'month') {
    const t = getTodayDateWIB();
    let s = t;
    let e = t;
    if (preset === 'yesterday') {
      s = shiftDateWIB(t, -1);
      e = s;
    } else if (preset === '7d') {
      s = shiftDateWIB(t, -6);
      e = t;
    } else if (preset === 'month') {
      s = `${t.slice(0, 7)}-01`;
      e = t;
    }
    setActivePreset(preset);
    setStartDate(s);
    setEndDate(e);
    loadDashboard(s, e, selectedStore);
  }

  useEffect(() => {
    loadDashboard(todayWib, todayWib, 'all');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const channels = data?.channels ?? [];
  const lowStock = data?.low_stock ?? [];
  const isOwner = data?.can_see_finance ?? data?.role === 'owner';
  const isCs =
    data?.can_upload !== undefined ? !data.can_upload : data?.role === 'admin_cs';

  const totals = channels.reduce(
    (acc, c) => {
      acc.orders += Number(c.total_order || 0);
      acc.pcs += Number(c.total_pcs || 0);
      acc.net += Number(c.dana_bersih || 0);
      acc.profit += Number(c.estimasi_profit || 0);
      return acc;
    },
    { orders: 0, pcs: 0, net: 0, profit: 0 }
  );

  const allChannelKeys: Channel[] = ['shopee', 'tiktok', 'lazada', 'reseller'];

  return (
    <div className="space-y-6">
      {/* Top Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Dashboard Operasional
          </h1>
          <p className="text-sm text-slate-500">
            Ringkasan performa harian • Tanggal {data?.date ?? '-'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data?.is_demo && (
            <span className="inline-flex items-center px-3 py-1 rounded-full text-xs font-medium bg-amber-100 text-amber-800 border border-amber-200">
              Mode Demo (Supabase belum terhubung)
            </span>
          )}
          <button
            type="button"
            onClick={() => loadDashboard(startDate, endDate, selectedStore)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 transition-colors duration-150"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            Refresh
          </button>
          {isOwner && (
            <>
              <a
                href="https://docs.google.com/spreadsheets/d/13NubTIRRRnQT1GC4HxYTPB6O77ELD0xRFu-a5GLuLkY/edit"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium bg-emerald-50 border border-emerald-200 text-emerald-800 hover:bg-emerald-100 transition-colors duration-150"
              >
                <ExternalLink className="w-4 h-4" aria-hidden="true" />
                Google Sheets
              </a>
              <button
                type="button"
                onClick={handleDownloadAllSheets}
                disabled={exportingSheets}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 disabled:opacity-60 transition-colors duration-150"
              >
                <Download className="w-4 h-4" aria-hidden="true" />
                {exportingSheets ? 'Menyiapkan…' : 'Backup Excel'}
              </button>
            </>
          )}
          {!isCs && (
            <Link
              href="/upload"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 transition-colors duration-150"
            >
              <FileSpreadsheet className="w-4 h-4" aria-hidden="true" />
              Upload Excel
            </Link>
          )}
        </div>
      </div>

      {/* Filter Tanggal Seller Center */}
      <div className="bg-white rounded-2xl p-3.5 border border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 mr-1">
            <Calendar className="w-3.5 h-3.5" aria-hidden="true" />
            Periode:
          </span>
          {(
            [
              { id: 'today', label: 'Hari Ini' },
              { id: 'yesterday', label: 'Kemarin' },
              { id: '7d', label: '7 Hari' },
              { id: 'month', label: 'Bulan Ini' },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              aria-pressed={activePreset === p.id}
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors duration-150 ${
                activePreset === p.id
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-slate-50 focus-within:ring-2 focus-within:ring-[#141413]/25">
            <Store className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
            <select
              aria-label="Filter toko"
              value={selectedStore}
              onChange={(e) => {
                const st = e.target.value;
                setSelectedStore(st);
                loadDashboard(startDate, endDate, st);
              }}
              className="text-xs font-semibold bg-transparent text-slate-800 focus:outline-none"
            >
              <option value="all">Semua Toko</option>
              {(data?.stores ?? ['SAPAPA', 'By.Fanna', 'your.outwear']).map(
                (st) => (
                  <option key={st} value={st}>
                    Toko: {st}
                  </option>
                )
              )}
            </select>
          </div>
          <input
            type="date"
            aria-label="Tanggal mulai"
            value={startDate}
            onChange={(e) => {
              const val = e.target.value;
              setActivePreset('custom');
              setStartDate(val);
              const nextEnd = val > endDate ? val : endDate;
              setEndDate(nextEnd);
              if (val) loadDashboard(val, nextEnd, selectedStore);
            }}
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-medium bg-white tabular-nums"
          />
          <span className="text-xs text-slate-400">s/d</span>
          <input
            type="date"
            aria-label="Tanggal akhir"
            value={endDate}
            onChange={(e) => {
              const val = e.target.value;
              setActivePreset('custom');
              setEndDate(val);
              const nextStart = val < startDate ? val : startDate;
              setStartDate(nextStart);
              if (val) loadDashboard(nextStart, val, selectedStore);
            }}
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-medium bg-white tabular-nums"
          />
        </div>
      </div>

      {/* Action Center (Radar Masalah) + Grafik Tren Harian & True ROAS */}
      <DashboardInsightsPanel
        startDate={startDate}
        endDate={endDate}
        store={selectedStore}
      />

      {/* KPI Cards (dengan Skeleton saat muat awal agar tidak berkedip Rp 0) */}
      {loading && !data ? (
        <div
          aria-busy="true"
          aria-label="Memuat metrik utama"
          className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4"
        >
          {[0, 1, 2, 3].map((k) => (
            <div
              key={k}
              className="bg-white rounded-2xl p-5 border border-slate-200 space-y-3 animate-pulse motion-reduce:animate-none"
            >
              <div className="flex items-center justify-between">
                <div className="h-3 w-28 rounded bg-slate-200" />
                <div className="w-9 h-9 rounded-xl bg-slate-100" />
              </div>
              <div className="h-7 w-36 rounded bg-slate-200" />
              <div className="h-3 w-40 rounded bg-slate-100" />
            </div>
          ))}
        </div>
      ) : (
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 tabular-nums">
        {isOwner && (
          <>
            <div className="bg-white rounded-2xl p-5 border border-slate-200">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                  Omzet Bersih ({activePreset === 'today' ? 'Hari Ini' : activePreset === 'yesterday' ? 'Kemarin' : activePreset === '7d' ? '7 Hari' : activePreset === 'month' ? 'Bulan Ini' : 'Periode'})
                </span>
                <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <Wallet className="w-5 h-5" aria-hidden="true" />
                </div>
              </div>
              <p className="mt-3 text-2xl font-bold text-slate-900 tracking-tight">
                {formatRupiah(totals.net)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Setelah potongan admin marketplace
              </p>
            </div>

            <div className="bg-white rounded-2xl p-5 border border-slate-200">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                  Estimasi Profit Bersih
                </span>
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-700 flex items-center justify-center">
                  <TrendingUp className="w-5 h-5" aria-hidden="true" />
                </div>
              </div>
              <p className="mt-3 text-2xl font-bold text-emerald-700 tracking-tight">
                {formatRupiah(totals.profit)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Dana bersih dikurangi total HPP
              </p>
            </div>
          </>
        )}

        <div className="bg-white rounded-2xl p-5 border border-slate-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
              Jumlah Paket
            </span>
            <div className="w-9 h-9 rounded-xl bg-sky-50 text-sky-700 flex items-center justify-center">
              <Package className="w-5 h-5" aria-hidden="true" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold text-slate-900 tracking-tight">
            {formatNumber(isOwner ? totals.orders : data?.today_packages_count ?? 0)}{' '}
            <span className="text-sm font-medium text-slate-500">paket</span>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {isOwner
              ? `Total ${formatNumber(totals.pcs)} pcs terjual hari ini`
              : 'Total paket diproses hari ini'}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-slate-200">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
              Stok Menipis &amp; Retur
            </span>
            <div className="w-9 h-9 rounded-xl bg-rose-50 text-rose-700 flex items-center justify-center">
              <AlertTriangle className="w-5 h-5" aria-hidden="true" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold text-rose-700 tracking-tight">
            {lowStock.length}{' '}
            <span className="text-sm font-medium text-slate-500">SKU</span>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {data?.pending_returns_count ?? 0} retur menunggu validasi
          </p>
        </div>
      </div>
      )}

      {isOwner && (
        <>

      {/* Profit Bersih Real & ROAS (Hari Ini vs Bulan Ini) */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <Megaphone className="w-5 h-5 text-indigo-600" />
            Rincian Profit Bersih Real &amp; ROAS
          </h2>
          <Link
            href="/biaya"
            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700"
          >
            Kelola Biaya Ads &amp; Fee Marketplace
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          {[
            {
              title:
                startDate === endDate
                  ? startDate === getTodayDateWIB()
                    ? 'Hari Ini'
                    : `Tanggal ${startDate}`
                  : `Periode ${startDate} s/d ${endDate}`,
              p: data?.profit_today,
            },
            { title: 'Bulan Ini (Akumulasi)', p: data?.profit_month },
          ].map(({ title, p }) => {
            const isLoss = (p?.profit_bersih_real ?? 0) < 0;
            return (
            <div
              key={title}
              className="bg-white rounded-2xl p-5 border border-slate-200 space-y-3 tabular-nums"
            >
              <div className="flex items-center justify-between">
                <span className="text-sm font-bold text-slate-900">{title}</span>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-bold bg-indigo-50 text-indigo-700">
                  ROAS: {p?.roas ?? 0}x
                </span>
              </div>

              <div className="grid grid-cols-2 sm:grid-cols-3 gap-3 text-xs">
                <div>
                  <span className="text-slate-500 block">Omzet Kotor</span>
                  <span className="font-bold text-slate-900 text-sm">
                    {formatRupiah(p?.omzet_kotor ?? 0)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Biaya Marketplace</span>
                  <span className="font-semibold text-rose-600 text-sm">
                    -{formatRupiah(p?.biaya_marketplace ?? 0)}
                  </span>
                  {(p?.beban_pesanan_minus ?? 0) > 0 && (
                    <span className="text-[10px] text-rose-700 font-medium block">
                      + Minus/Ongkir Retur -{formatRupiah(p?.beban_pesanan_minus ?? 0)} ({p?.pesanan_minus_count ?? 0})
                    </span>
                  )}
                  {(p?.kompensasi_marketplace ?? 0) > 0 && (
                    <span className="text-[10px] text-emerald-700 font-medium block">
                      Kompensasi Kurir/MP +{formatRupiah(p?.kompensasi_marketplace ?? 0)}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block">Komisi Afiliasi</span>
                  <span className="font-semibold text-violet-700 text-sm">
                    -{formatRupiah(p?.biaya_afiliasi ?? 0)}
                  </span>
                  {(p?.omzet_kotor ?? 0) > 0 && (p?.biaya_afiliasi ?? 0) > 0 && (
                    <span className="text-[10px] text-slate-400 block">
                      {(((p?.biaya_afiliasi ?? 0) / (p?.omzet_kotor ?? 1)) * 100).toFixed(1)}% dari omzet
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block">Total HPP &amp; Ops/Pack</span>
                  <span className="font-semibold text-rose-600 text-sm">
                    -{formatRupiah((p?.total_hpp ?? 0) + (p?.biaya_ops_packing ?? 0))}
                  </span>
                  {(p?.biaya_ops_packing ?? 0) > 0 && (
                    <span className="text-[10px] text-slate-400 block">
                      HPP {formatRupiah(p?.total_hpp ?? 0)} + Ops/Pack {formatRupiah(p?.biaya_ops_packing ?? 0)}
                      {(p?.total_pcs ?? 0) > 0 ? ` (${(p?.total_pcs ?? 0).toLocaleString('id-ID')} pcs)` : ''}
                    </span>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block">Biaya Ads (+PPN 11%)</span>
                  <span className="font-semibold text-fuchsia-700 text-sm">
                    -{formatRupiah(p?.total_ads ?? 0)}
                  </span>
                  {(p?.ads_ppn_amount ?? 0) > 0 && (
                    <span className="text-[10px] text-slate-400 block">
                      Dasar {formatRupiah(p?.total_ads_before_ppn ?? 0)} + PPN {formatRupiah(p?.ads_ppn_amount ?? 0)}
                    </span>
                  )}
                  {(p?.biaya_host ?? 0) > 0 && (
                    <span className="text-[10px] text-slate-400 block">
                      + Host Live -{formatRupiah(p?.biaya_host ?? 0)}
                    </span>
                  )}
                </div>
                <div
                  className={`rounded-xl p-2 border ${
                    isLoss
                      ? 'bg-rose-50 border-rose-200'
                      : 'bg-emerald-50 border-emerald-200'
                  }`}
                >
                  <span
                    className={`font-semibold block ${
                      isLoss ? 'text-rose-800' : 'text-emerald-800'
                    }`}
                  >
                    {isLoss ? 'Rugi Bersih Real' : 'Profit Bersih Real'}
                  </span>
                  <span
                    className={`font-bold text-sm ${
                      isLoss ? 'text-rose-700' : 'text-emerald-700'
                    }`}
                  >
                    {formatRupiah(p?.profit_bersih_real ?? 0)}
                  </span>
                </div>
              </div>
            </div>
            );
          })}
        </div>

        {/* Target Omzet Bulanan & Pace Harian */}
        {(() => {
          const monthKey = (data?.profit_month?.report_date || endDate.slice(0, 7)).slice(0, 7);
          const actualMonthOmzet = Number(data?.profit_month?.omzet_kotor || 0);
          const targetOmzet = Number(data?.monthly_target_omzet || 0);
          const [yNum, mNum] = monthKey.split('-').map(Number);
          const daysInMonth =
            yNum && mNum ? new Date(Date.UTC(yNum, mNum, 0)).getUTCDate() : 30;
          const todayYmd = getTodayDateWIB();
          const isCurrentMonth = todayYmd.slice(0, 7) === monthKey;
          const daysElapsed = isCurrentMonth
            ? Math.max(1, Math.min(daysInMonth, Number(todayYmd.slice(8, 10))))
            : todayYmd.slice(0, 7) > monthKey
              ? daysInMonth
              : 1;
          const daysRemaining = Math.max(0, daysInMonth - daysElapsed);
          const pct = targetOmzet > 0 ? Math.min(999, (actualMonthOmzet / targetOmzet) * 100) : 0;
          const expectedPct = (daysElapsed / daysInMonth) * 100;
          const remainingTarget = Math.max(0, targetOmzet - actualMonthOmzet);
          const currentDailyAvg = actualMonthOmzet / Math.max(1, daysElapsed);
          const neededDailyPace =
            daysRemaining > 0 ? remainingTarget / daysRemaining : remainingTarget;
          const isAhead = targetOmzet > 0 && pct >= expectedPct;

          async function handleSaveMonthlyTarget(e: React.FormEvent) {
            e.preventDefault();
            setSavingTarget(true);
            try {
              const res = await fetch('/api/dashboard/target', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  month: monthKey,
                  target_omzet: Number(targetInput || 0),
                  set_as_default: true,
                }),
              });
              const json = await res.json();
              if (json.ok) {
                setEditingTarget(false);
                loadDashboard(startDate, endDate, selectedStore);
              }
            } finally {
              setSavingTarget(false);
            }
          }

          return (
            <div className="bg-white rounded-2xl p-5 border border-slate-200 space-y-3 tabular-nums">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <div className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                    <Target className="w-4 h-4" />
                  </div>
                  <div>
                    <h3 className="text-sm font-bold text-slate-900">
                      Target Omzet Bulanan ({monthKey})
                    </h3>
                    <p className="text-[11px] text-slate-500">
                      Hari ke-{daysElapsed} dari {daysInMonth} • Sisa {daysRemaining} hari lagi
                    </p>
                  </div>
                </div>

                {!editingTarget ? (
                  <button
                    type="button"
                    onClick={() => {
                      setTargetInput(String(targetOmzet || 150000000));
                      setEditingTarget(true);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 hover:bg-slate-200 text-slate-700"
                  >
                    <Pencil className="w-3.5 h-3.5" />
                    {targetOmzet > 0 ? 'Ubah Target' : 'Pasang Target Bulan Ini'}
                  </button>
                ) : (
                  <form
                    onSubmit={handleSaveMonthlyTarget}
                    className="flex flex-wrap items-center gap-2"
                  >
                    <input
                      type="number"
                      min={0}
                      step={1000000}
                      value={targetInput}
                      onChange={(e) => setTargetInput(e.target.value)}
                      placeholder="Contoh: 150000000"
                      className="w-44 px-3 py-1.5 rounded-xl border border-indigo-300 text-xs font-bold"
                    />
                    <button
                      type="submit"
                      disabled={savingTarget}
                      className="px-3 py-1.5 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-60"
                    >
                      {savingTarget ? 'Menyimpan…' : 'Simpan'}
                    </button>
                    <button
                      type="button"
                      onClick={() => setEditingTarget(false)}
                      className="px-2.5 py-1.5 rounded-xl bg-slate-100 text-slate-600 text-xs font-semibold"
                    >
                      Batal
                    </button>
                  </form>
                )}
              </div>

              {targetOmzet > 0 ? (
                <>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-700">
                        Tercapai:{' '}
                        <strong className="text-slate-900">
                          {formatRupiah(actualMonthOmzet)}
                        </strong>{' '}
                        / {formatRupiah(targetOmzet)}
                      </span>
                      <span
                        className={`font-bold px-2 py-0.5 rounded-full text-[11px] ${
                          pct >= 100
                            ? 'bg-emerald-100 text-emerald-700'
                            : isAhead
                              ? 'bg-indigo-100 text-indigo-700'
                              : 'bg-amber-100 text-amber-800'
                        }`}
                      >
                        {pct.toFixed(1)}% {pct >= 100 ? '• Target Tercapai!' : isAhead ? '• On Track' : '• Perlu Ngegas'}
                      </span>
                    </div>
                    <div className="relative w-full h-3 rounded-full bg-slate-100 overflow-hidden">
                      <div
                        className={`h-full rounded-full transition-[width] duration-300 ${
                          pct >= 100
                            ? 'bg-emerald-500'
                            : isAhead
                              ? 'bg-indigo-600'
                              : 'bg-amber-500'
                        }`}
                        style={{ width: `${Math.min(100, pct)}%` }}
                      />
                      {/* Garis penanda pace ideal hari berjalan */}
                      <div
                        title={`Pace ideal hari ke-${daysElapsed}: ${expectedPct.toFixed(0)}%`}
                        className="absolute top-0 bottom-0 w-0.5 bg-slate-900/50"
                        style={{ left: `${Math.min(100, expectedPct)}%` }}
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-1 text-xs">
                    <div className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2">
                      <span className="text-slate-500 block">Rata-Rata Harian Saat Ini</span>
                      <span className="font-bold text-slate-900 text-sm">
                        {formatRupiah(Math.round(currentDailyAvg))}/hari
                      </span>
                    </div>
                    <div className="rounded-xl bg-slate-50 border border-slate-100 px-3 py-2">
                      <span className="text-slate-500 block">
                        {remainingTarget > 0 ? 'Sisa Menuju Target' : 'Surplus Di Atas Target'}
                      </span>
                      <span
                        className={`font-bold text-sm ${
                          remainingTarget > 0 ? 'text-amber-700' : 'text-emerald-700'
                        }`}
                      >
                        {remainingTarget > 0
                          ? formatRupiah(remainingTarget)
                          : `+${formatRupiah(actualMonthOmzet - targetOmzet)}`}
                      </span>
                    </div>
                    <div className="rounded-xl bg-indigo-50/70 border border-indigo-100 px-3 py-2">
                      <span className="text-indigo-700 block">
                        Kebutuhan Pace ({daysRemaining > 0 ? `Sisa ${daysRemaining} Hari` : 'Hari Terakhir'})
                      </span>
                      <span className="font-bold text-indigo-900 text-sm">
                        {remainingTarget > 0
                          ? `${formatRupiah(Math.ceil(neededDailyPace))}/hari`
                          : 'Target Lunas!'}
                      </span>
                    </div>
                  </div>
                </>
              ) : (
                <p className="text-xs text-slate-500">
                  Belum ada target omzet untuk bulan <strong>{monthKey}</strong>. Klik{' '}
                  <strong>&ldquo;Pasang Target Bulan Ini&rdquo;</strong> untuk memantau progress &amp; pace omzet harian otomatis.
                </p>
              )}
            </div>
          );
        })()}
      </section>

      {/* Omzet Per Channel */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <ShoppingBag className="w-5 h-5 text-indigo-600" />
            Performa Per Channel ({activePreset === 'today' ? 'Hari Ini' : activePreset === 'yesterday' ? 'Kemarin' : activePreset === '7d' ? '7 Hari Terakhir' : activePreset === 'month' ? 'Bulan Ini' : 'Periode Terpilih'})
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4 tabular-nums">
          {allChannelKeys.map((chKey) => {
            const meta = CHANNEL_META[chKey];
            const row = channels.find((c) => c.channel === chKey);
            return (
              <div
                key={chKey}
                className="bg-white rounded-2xl p-4 border border-slate-200 hover:border-slate-300 transition-colors duration-150"
              >
                <div className="flex items-center justify-between gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full text-xs font-semibold ${meta.badge}`}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${chKey === 'tiktok' ? 'bg-white' : meta.dot}`} aria-hidden="true" />
                    {meta.label}
                  </span>
                  <span className="text-xs font-medium text-slate-500">
                    {formatNumber(row?.total_order ?? 0)} paket
                  </span>
                </div>
                <div className="mt-3">
                  <p className="text-xs text-slate-500">Dana Bersih</p>
                  <p className="text-lg font-bold text-slate-900">
                    {formatRupiah(row?.dana_bersih ?? 0)}
                  </p>
                </div>
                <div className="mt-2 pt-2 border-t border-slate-100 flex items-center justify-between text-xs">
                  <span className="text-slate-500">Est. Profit</span>
                  <span className="font-semibold text-emerald-700">
                    {formatRupiah(row?.estimasi_profit ?? 0)}
                  </span>
                </div>
              </div>
            );
          })}
        </div>
      </section>
        </>
      )}

      {/* Resi & Tracking Retur Summary */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <ScanBarcode className="w-5 h-5 text-indigo-600" />
            Monitoring Resi &amp; Kedatangan Retur
          </h2>
          <div className="flex items-center gap-3">
            <Link
              href="/pesanan"
              className="inline-flex items-center gap-1 text-xs font-semibold text-slate-600 hover:text-indigo-700"
            >
              Daftar Pesanan
            </Link>
            <Link
              href="/resi"
              className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700"
            >
              Buka Scanner Resi &amp; Retur
              <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 tabular-nums">
          <div className="bg-white rounded-2xl p-4 border border-slate-200">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                Resi Terkirim Hari Ini
              </span>
              <Truck className="w-5 h-5 text-indigo-600" aria-hidden="true" />
            </div>
            <p className="mt-2 text-2xl font-bold text-slate-900">
              {formatNumber(data?.resi_summary?.total_resi_hari_ini ?? 0)}{' '}
              <span className="text-sm font-medium text-slate-500">resi</span>
            </p>
            <p className="mt-1 text-xs text-slate-500 truncate">
              {Object.entries(data?.resi_summary?.resi_per_kurir ?? {}).length > 0
                ? Object.entries(data?.resi_summary?.resi_per_kurir ?? {})
                    .map(([k, v]) => `${k}: ${v}`)
                    .join(' • ')
                : 'Belum ada resi di-scan hari ini'}
            </p>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-slate-200">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                Retur Belum Datang
              </span>
              <AlertTriangle className="w-5 h-5 text-amber-600" aria-hidden="true" />
            </div>
            <p className="mt-2 text-2xl font-bold text-amber-700">
              {formatNumber(data?.resi_summary?.retur_belum_datang ?? 0)}{' '}
              <span className="text-sm font-medium text-slate-500">paket</span>
            </p>
            <p className="mt-1 text-xs text-rose-700 font-medium">
              {(data?.resi_summary?.retur_overdue_7d ?? 0) > 0
                ? `${data?.resi_summary?.retur_overdue_7d} paket lewat 7 hari (siap klaim!)`
                : 'Tidak ada retur overdue > 7 hari'}
            </p>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-slate-200">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-[0.06em] text-slate-500">
                Retur Sudah Datang (Butuh Cek)
              </span>
              <PackageCheck className="w-5 h-5 text-emerald-700" aria-hidden="true" />
            </div>
            <p className="mt-2 text-2xl font-bold text-emerald-700">
              {formatNumber(data?.resi_summary?.retur_sudah_datang_pending ?? 0)}{' '}
              <span className="text-sm font-medium text-slate-500">paket</span>
            </p>
            <p className="mt-1 text-xs text-slate-500">
              Sudah sampai gudang, menunggu validasi restock/rusak
            </p>
          </div>
        </div>
      </section>

      {/* Low Stock Alerts Table */}
      <section className="bg-white rounded-2xl border border-slate-200 overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Boxes className="w-5 h-5 text-rose-600" />
              Daftar Stok Menipis
            </h2>
            <p className="text-xs text-slate-500">
              SKU dengan stok di bawah atau sama dengan batas minimum alert
            </p>
          </div>
          <Link
            href="/stok"
            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700"
          >
            Kelola Stok & Barang Masuk
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th className="px-5 py-3 font-semibold">SKU</th>
                <th className="px-5 py-3 font-semibold">Produk</th>
                <th className="px-5 py-3 font-semibold">Varian</th>
                <th className="px-5 py-3 font-semibold text-right">Sisa Stok</th>
                <th className="px-5 py-3 font-semibold text-right">Min. Alert</th>
                <th className="px-5 py-3 font-semibold text-right">Harga Fix</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {lowStock.length === 0 ? (
                <tr>
                  <td
                    colSpan={6}
                    className="px-5 py-8 text-center text-slate-500"
                  >
                    Semua stok varian dalam kondisi aman.
                  </td>
                </tr>
              ) : (
                lowStock.map((item) => (
                  <tr key={item.variant_id} className="hover:bg-slate-50">
                    <td className="px-5 py-3 font-mono text-xs font-semibold text-slate-800">
                      {item.sku}
                    </td>
                    <td className="px-5 py-3 font-medium text-slate-900">
                      {item.product_name}
                    </td>
                    <td className="px-5 py-3 text-slate-600">
                      {item.color} / {item.size}
                    </td>
                    <td className="px-5 py-3 text-right">
                      <span className="inline-flex items-center px-2.5 py-0.5 rounded-full text-xs font-bold bg-rose-100 text-rose-700">
                        {item.stock_qty} pcs
                      </span>
                    </td>
                    <td className="px-5 py-3 text-right text-slate-500">
                      {item.min_stock_alert} pcs
                    </td>
                    <td className="px-5 py-3 text-right font-medium text-slate-800">
                      {Number(item.harga_fix || 0) > 0 ? (
                        formatRupiah(item.harga_fix)
                      ) : (
                        <span className="text-xs text-slate-400">Belum diset</span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
