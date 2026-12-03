'use client';

import { useEffect, useState } from 'react';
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
}

function shiftDateWIB(baseDate: string, diffDays: number): string {
  const dt = new Date(`${baseDate}T00:00:00+07:00`);
  dt.setDate(dt.getDate() + diffDays);
  const y = dt.getFullYear();
  const m = String(dt.getMonth() + 1).padStart(2, '0');
  const d = String(dt.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

const CHANNEL_META: Record<
  Channel,
  { label: string; badge: string; accent: string }
> = {
  shopee: {
    label: 'Shopee',
    badge: 'bg-orange-100 text-orange-700',
    accent: 'border-l-orange-500',
  },
  tiktok: {
    label: 'TikTok Shop',
    badge: 'bg-slate-900 text-white',
    accent: 'border-l-slate-900',
  },
  lazada: {
    label: 'Lazada',
    badge: 'bg-blue-100 text-blue-700',
    accent: 'border-l-blue-600',
  },
  reseller: {
    label: 'Reseller',
    badge: 'bg-emerald-100 text-emerald-700',
    accent: 'border-l-emerald-500',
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

  async function loadDashboard(
    sDate = startDate,
    eDate = endDate,
    store = selectedStore
  ) {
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
      const res = await fetch(`/api/dashboard?${qs}`, { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setData(json);
        setClientCache(cacheKey, json);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoading(false);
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
  const isOwner = data?.role === 'owner';
  const isCs = data?.role === 'admin_cs';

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
            onClick={() => loadDashboard(startDate, endDate, selectedStore)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-xs"
          >
            <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          {isOwner && (
            <>
              <a
                href="https://docs.google.com/spreadsheets/d/13NubTIRRRnQT1GC4HxYTPB6O77ELD0xRFu-a5GLuLkY/edit"
                target="_blank"
                rel="noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium bg-emerald-50 border border-emerald-200 text-emerald-700 hover:bg-emerald-100 shadow-xs"
              >
                <ExternalLink className="w-4 h-4" />
                Google Sheets
              </a>
              <button
                onClick={handleDownloadAllSheets}
                disabled={exportingSheets}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-xs disabled:opacity-60"
              >
                <Download className="w-4 h-4" />
                {exportingSheets ? 'Menyiapkan...' : 'Backup Excel'}
              </button>
            </>
          )}
          {!isCs && (
            <Link
              href="/upload"
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
            >
              <FileSpreadsheet className="w-4 h-4" />
              Upload Excel
            </Link>
          )}
        </div>
      </div>

      {/* Filter Tanggal Seller Center */}
      <div className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-500 mr-1">
            <Calendar className="w-3.5 h-3.5" />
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
              className={`px-3 py-1.5 rounded-xl text-xs font-semibold transition-colors ${
                activePreset === p.id
                  ? 'bg-indigo-600 text-white shadow-2xs'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl border border-slate-200 bg-slate-50">
            <Store className="w-3.5 h-3.5 text-slate-500" />
            <select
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
            value={startDate}
            onChange={(e) => {
              const val = e.target.value;
              setActivePreset('custom');
              setStartDate(val);
              const nextEnd = val > endDate ? val : endDate;
              setEndDate(nextEnd);
              if (val) loadDashboard(val, nextEnd, selectedStore);
            }}
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-medium bg-white"
          />
          <span className="text-xs text-slate-400">s/d</span>
          <input
            type="date"
            value={endDate}
            onChange={(e) => {
              const val = e.target.value;
              setActivePreset('custom');
              setEndDate(val);
              const nextStart = val < startDate ? val : startDate;
              setStartDate(nextStart);
              if (val) loadDashboard(nextStart, val, selectedStore);
            }}
            className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-medium bg-white"
          />
        </div>
      </div>

      {/* Action Center (Radar Masalah) + Grafik Tren Harian & True ROAS */}
      <DashboardInsightsPanel
        startDate={startDate}
        endDate={endDate}
        store={selectedStore}
      />

      {/* KPI Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {isOwner && (
          <>
            <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Omzet Bersih Hari Ini
                </span>
                <div className="w-9 h-9 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
                  <Wallet className="w-5 h-5" />
                </div>
              </div>
              <p className="mt-3 text-2xl font-bold text-slate-900">
                {formatRupiah(totals.net)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Setelah potongan admin marketplace
              </p>
            </div>

            <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                  Estimasi Profit Bersih
                </span>
                <div className="w-9 h-9 rounded-xl bg-emerald-50 text-emerald-600 flex items-center justify-center">
                  <TrendingUp className="w-5 h-5" />
                </div>
              </div>
              <p className="mt-3 text-2xl font-bold text-emerald-600">
                {formatRupiah(totals.profit)}
              </p>
              <p className="mt-1 text-xs text-slate-500">
                Dana bersih dikurangi total HPP
              </p>
            </div>
          </>
        )}

        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Jumlah Paket
            </span>
            <div className="w-9 h-9 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center">
              <Package className="w-5 h-5" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold text-slate-900">
            {formatNumber(isOwner ? totals.orders : data?.today_packages_count ?? 0)}{' '}
            <span className="text-sm font-medium text-slate-500">paket</span>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {isOwner
              ? `Total ${formatNumber(totals.pcs)} pcs terjual hari ini`
              : 'Total paket diproses hari ini'}
          </p>
        </div>

        <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
              Stok Menipis &amp; Retur
            </span>
            <div className="w-9 h-9 rounded-xl bg-rose-50 text-rose-600 flex items-center justify-center">
              <AlertTriangle className="w-5 h-5" />
            </div>
          </div>
          <p className="mt-3 text-2xl font-bold text-rose-600">
            {lowStock.length}{' '}
            <span className="text-sm font-medium text-slate-500">SKU</span>
          </p>
          <p className="mt-1 text-xs text-slate-500">
            {data?.pending_returns_count ?? 0} retur menunggu validasi
          </p>
        </div>
      </div>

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
            { title: 'Hari Ini', p: data?.profit_today },
            { title: 'Bulan Ini (Akumulasi)', p: data?.profit_month },
          ].map(({ title, p }) => (
            <div
              key={title}
              className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-3"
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
                </div>
                <div>
                  <span className="text-slate-500 block">Total HPP (+Pack)</span>
                  <span className="font-semibold text-rose-600 text-sm">
                    -{formatRupiah(p?.total_hpp ?? 0)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Biaya Ads</span>
                  <span className="font-semibold text-rose-600 text-sm">
                    -{formatRupiah(p?.total_ads ?? 0)}
                  </span>
                </div>
                <div>
                  <span className="text-slate-500 block">Biaya Host/Live</span>
                  <span className="font-semibold text-rose-600 text-sm">
                    -{formatRupiah(p?.biaya_host ?? 0)}
                  </span>
                </div>
                <div className="bg-emerald-50 rounded-xl p-2 border border-emerald-200">
                  <span className="text-emerald-800 font-semibold block">
                    Profit Bersih Real
                  </span>
                  <span className="font-bold text-emerald-700 text-sm">
                    {formatRupiah(p?.profit_bersih_real ?? 0)}
                  </span>
                </div>
              </div>
            </div>
          ))}
        </div>
      </section>

      {/* Omzet Per Channel */}
      <section className="space-y-3">
        <div className="flex items-center justify-between">
          <h2 className="text-lg font-bold text-slate-900 flex items-center gap-2">
            <ShoppingBag className="w-5 h-5 text-indigo-600" />
            Performa Per Channel Hari Ini
          </h2>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
          {allChannelKeys.map((chKey) => {
            const meta = CHANNEL_META[chKey];
            const row = channels.find((c) => c.channel === chKey);
            return (
              <div
                key={chKey}
                className={`bg-white rounded-2xl p-4 border border-slate-200 border-l-4 ${meta.accent} shadow-xs`}
              >
                <div className="flex items-center justify-between">
                  <span
                    className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${meta.badge}`}
                  >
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
                  <span className="font-semibold text-emerald-600">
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
          <Link
            href="/resi"
            className="inline-flex items-center gap-1 text-xs font-semibold text-indigo-600 hover:text-indigo-700"
          >
            Buka Halaman Resi &amp; Retur
            <ArrowRight className="w-3.5 h-3.5" />
          </Link>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Resi Terkirim Hari Ini
              </span>
              <Truck className="w-5 h-5 text-indigo-600" />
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

          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Retur Belum Datang
              </span>
              <AlertTriangle className="w-5 h-5 text-amber-500" />
            </div>
            <p className="mt-2 text-2xl font-bold text-amber-600">
              {formatNumber(data?.resi_summary?.retur_belum_datang ?? 0)}{' '}
              <span className="text-sm font-medium text-slate-500">paket</span>
            </p>
            <p className="mt-1 text-xs text-rose-600 font-medium">
              {(data?.resi_summary?.retur_overdue_7d ?? 0) > 0
                ? `${data?.resi_summary?.retur_overdue_7d} paket lewat 7 hari (siap klaim!)`
                : 'Tidak ada retur overdue > 7 hari'}
            </p>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-xs font-semibold uppercase tracking-wider text-slate-500">
                Retur Sudah Datang (Butuh Cek)
              </span>
              <PackageCheck className="w-5 h-5 text-emerald-600" />
            </div>
            <p className="mt-2 text-2xl font-bold text-emerald-600">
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
      <section className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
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
                      {formatRupiah(item.harga_fix)}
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
