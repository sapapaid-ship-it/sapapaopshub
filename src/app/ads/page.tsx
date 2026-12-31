'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  Megaphone,
  TrendingUp,
  RefreshCw,
  Download,
  Calendar,
  CheckCircle2,
  AlertCircle,
  ExternalLink,
  BarChart3,
  Percent,
  ShoppingBag,
  Sparkles,
} from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import { getClientCache, getClientCacheAgeMs, setClientCache } from '@/lib/client-cache';

interface PlatformStat {
  key: string;
  label: string;
  connection_status: string;
  spend_raw: number;
  spend_ppn: number;
  ppn_amount: number;
  gmv_max_raw?: number;
  daily_extra_raw?: number;
  realtime_api_raw?: number;
  omzet: number;
  orders: number;
  roas: number;
  acos_pct: number;
}

interface DailyRow {
  date: string;
  shopee_raw: number;
  shopee_ppn: number;
  tiktok_gmv_raw: number;
  tiktok_extra_raw: number;
  tiktok_rt_raw: number;
  tiktok_ppn: number;
  other_raw: number;
  other_ppn: number;
  total_raw: number;
  total_ppn: number;
  ppn_amount: number;
  omzet_shopee: number;
  omzet_tiktok: number;
  omzet_total: number;
  orders_total: number;
  roas: number;
  acos_pct: number;
}

interface AdsDashboardPayload {
  ok: boolean;
  is_owner?: boolean;
  today?: string;
  start_date: string;
  end_date: string;
  tiktok_api_connected?: boolean;
  summary: {
    total_ads_raw: number;
    total_ads_ppn: number;
    ppn_amount: number;
    ppn_pct?: number;
    omzet_kotor: number;
    order_count: number;
    roas: number;
    acos_pct: number;
    ads_per_order: number;
  };
  platforms: PlatformStat[];
  daily: DailyRow[];
}

function shiftYmd(ymd: string, delta: number): string {
  const dt = new Date(`${ymd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + delta);
  return dt.toISOString().slice(0, 10);
}

function formatShortDate(ymd: string): string {
  if (!ymd || ymd.length < 10) return ymd;
  const [, m, d] = ymd.split('-').map(Number);
  const mons = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  return `${d} ${mons[(m || 1) - 1]}`;
}

export default function DashboardAdsPage() {
  const todayDefault = useMemo(() => getTodayDateWIB(), []);
  const [startDate, setStartDate] = useState(`${todayDefault.slice(0, 7)}-01`);
  const [endDate, setEndDate] = useState(todayDefault);
  const [preset, setPreset] = useState<'today' | '7d' | '30d' | 'month' | 'custom'>('month');
  const [data, setData] = useState<AdsDashboardPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  async function loadDashboard(s = startDate, e = endDate, force = false) {
    const cacheKey = `ads:dashboard:${s}:${e}`;
    if (!force) {
      const cached = getClientCache<AdsDashboardPayload>(cacheKey, 180_000);
      if (cached && cached.ok) {
        setData(cached);
        setLoading(false);
        if (getClientCacheAgeMs(cacheKey) < 60_000) return;
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }
    try {
      const res = await fetch(
        `/api/ads/dashboard?start=${encodeURIComponent(s)}&end=${encodeURIComponent(e)}`,
        { cache: 'no-store' }
      );
      const json = (await res.json()) as AdsDashboardPayload;
      if (json.ok) {
        setClientCache(cacheKey, json);
        setData(json);
      } else {
        setFeedback({ type: 'error', text: 'Gagal memuat Dashboard Ads.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Terjadi kesalahan jaringan saat memuat Dashboard Ads.' });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadDashboard(startDate, endDate);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate]);

  function applyPreset(p: 'today' | '7d' | '30d' | 'month') {
    const t = data?.today || todayDefault;
    setPreset(p);
    if (p === 'today') {
      setStartDate(t);
      setEndDate(t);
    } else if (p === '7d') {
      setStartDate(shiftYmd(t, -6));
      setEndDate(t);
    } else if (p === '30d') {
      setStartDate(shiftYmd(t, -29));
      setEndDate(t);
    } else {
      setStartDate(`${t.slice(0, 7)}-01`);
      setEndDate(t);
    }
  }

  async function handleSyncAdsLive() {
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/integrasi/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_finance' }),
      });
      const json = await res.json();
      setFeedback({
        type: json.ok ? 'success' : 'error',
        text: json.message || json.error || 'Sync Ads selesai.',
      });
      if (json.ok) await loadDashboard(startDate, endDate);
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menjalankan Sync Ads Live.' });
    } finally {
      setSyncing(false);
    }
  }

  async function handleExportExcel() {
    if (!data) return;
    const XLSX = await import('xlsx');
    const rows = data.daily
      .slice()
      .reverse()
      .map((d) => ({
        Tanggal: d.date,
        'Shopee Ads (Sebelum PPN)': d.shopee_raw,
        'TikTok GMV Max (Sebelum PPN)': d.tiktok_gmv_raw,
        'TikTok Top-Up / RT (Sebelum PPN)': d.tiktok_extra_raw + d.tiktok_rt_raw,
        'Total Ads (Sebelum PPN)': d.total_raw,
        'PPN 11%': d.ppn_amount,
        'Total Ads (+PPN 11%)': d.total_ppn,
        'Omzet Kotor': d.omzet_total,
        'Total Order': d.orders_total,
        'ROAS (x)': d.roas,
        'ACOS (%)': d.acos_pct,
      }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Dashboard Ads Harian');
    XLSX.writeFile(wb, `SAPAPA-Dashboard-Ads-${startDate}_sd_${endDate}.xlsx`);
  }

  const maxDailyAds = useMemo(() => {
    if (!data?.daily?.length) return 1;
    return Math.max(1, ...data.daily.map((d) => d.total_ppn));
  }, [data]);

  const s = data?.summary;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-900 flex items-center gap-2">
              <Megaphone className="w-6 h-6 text-indigo-600" />
              Dashboard Ads &amp; ROAS
            </h1>
            <span className="px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-indigo-50 text-indigo-700 border border-indigo-200">
              Include PPN Top-Up 11%
            </span>
          </div>
          <p className="text-sm text-slate-500 mt-0.5">
            Monitoring belanja iklan Shopee Ads &amp; TikTok Ads, ROAS, ACOS, serta tren harian.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {data?.is_owner && (
            <button
              type="button"
              disabled={syncing}
              onClick={handleSyncAdsLive}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#1C1B19] text-[#FAF9F6] hover:bg-[#312F2B] disabled:opacity-60 shadow-xs"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
              {syncing ? 'Menarik Ads Live…' : 'Sync Ads Live'}
            </button>
          )}
          <button
            type="button"
            disabled={!data}
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-xs"
          >
            <Download className="w-3.5 h-3.5" />
            Export Excel
          </button>
          <Link
            href="/biaya"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
          >
            <ExternalLink className="w-3.5 h-3.5" />
            Atur Target / Input Ads
          </Link>
        </div>
      </div>

      {/* Filter Periode */}
      <div className="bg-white rounded-2xl border border-slate-200 p-3.5 flex flex-wrap items-center justify-between gap-3 shadow-xs">
        <div className="flex flex-wrap items-center gap-1.5">
          {(
            [
              { id: 'today', label: 'Hari Ini' },
              { id: '7d', label: '7 Hari' },
              { id: '30d', label: '30 Hari' },
              { id: 'month', label: 'Bulan Ini' },
            ] as const
          ).map((p) => (
            <button
              key={p.id}
              type="button"
              onClick={() => applyPreset(p.id)}
              className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                preset === p.id
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              {p.label}
            </button>
          ))}
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <Calendar className="w-4 h-4 text-slate-400" />
          <input
            type="date"
            value={startDate}
            onChange={(e) => {
              setPreset('custom');
              setStartDate(e.target.value);
            }}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 font-semibold text-slate-700"
          />
          <span className="text-slate-400">s/d</span>
          <input
            type="date"
            value={endDate}
            onChange={(e) => {
              setPreset('custom');
              setEndDate(e.target.value);
            }}
            className="px-2.5 py-1.5 rounded-lg border border-slate-200 font-semibold text-slate-700"
          />
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center gap-2.5 text-sm font-medium ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {loading && !data ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-sm text-slate-400">
          Memuat data Dashboard Ads…
        </div>
      ) : data && s ? (
        <>
          {/* 5 KPI Cards */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div className="bg-gradient-to-br from-[#23211E] to-[#11100F] text-white rounded-2xl p-4 shadow-sm">
              <div className="text-[11px] font-semibold text-stone-300 flex items-center justify-between">
                <span>Total Belanja Ads (+PPN 11%)</span>
                <Megaphone className="w-4 h-4 text-amber-300" />
              </div>
              <div className="text-xl font-bold mt-1.5 tabular-nums">
                {formatRupiah(s.total_ads_ppn)}
              </div>
              <div className="text-[11px] text-stone-300 mt-0.5">
                Aktual: {formatRupiah(s.total_ads_raw)} + PPN {formatRupiah(s.ppn_amount)}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="text-[11px] font-semibold text-slate-500 flex items-center justify-between">
                <span>Omzet Periode Ini</span>
                <ShoppingBag className="w-4 h-4 text-indigo-600" />
              </div>
              <div className="text-xl font-bold text-slate-900 mt-1.5 tabular-nums">
                {formatRupiah(s.omzet_kotor)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {s.order_count.toLocaleString('id-ID')} pesanan aktif (non-batal)
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="text-[11px] font-semibold text-slate-500 flex items-center justify-between">
                <span>ROAS Gabungan</span>
                <TrendingUp className="w-4 h-4 text-emerald-600" />
              </div>
              <div className="text-2xl font-bold text-emerald-700 mt-1 tabular-nums">
                {s.roas}x
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Omzet ÷ Total Ads (+PPN)
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="text-[11px] font-semibold text-slate-500 flex items-center justify-between">
                <span>ACOS Gabungan</span>
                <Percent className="w-4 h-4 text-amber-600" />
              </div>
              <div
                className={`text-2xl font-bold mt-1 tabular-nums ${
                  s.acos_pct > 15 ? 'text-rose-600' : 'text-slate-900'
                }`}
              >
                {s.acos_pct}%
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Rasio biaya iklan terhadap omzet
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
              <div className="text-[11px] font-semibold text-slate-500 flex items-center justify-between">
                <span>Biaya Ads / Order</span>
                <Sparkles className="w-4 h-4 text-violet-600" />
              </div>
              <div className="text-xl font-bold text-slate-900 mt-1.5 tabular-nums">
                {formatRupiah(s.ads_per_order)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Rata-rata beban iklan per pesanan
              </div>
            </div>
          </div>

          {/* Perbandingan Platform (TikTok Ads vs Shopee Ads) */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {data.platforms.map((p) => {
              const isSh = p.key === 'shopee';
              const isTt = p.key === 'tiktok';
              return (
                <div
                  key={p.key}
                  className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-3"
                >
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2.5 py-1 rounded-lg text-xs font-bold text-white ${
                          isSh ? 'bg-orange-600' : isTt ? 'bg-slate-900' : 'bg-indigo-600'
                        }`}
                      >
                        {p.label}
                      </span>
                      <span className="text-[11px] font-semibold px-2 py-0.5 rounded-md bg-slate-100 text-slate-600">
                        {p.connection_status}
                      </span>
                    </div>
                    <div className="text-right">
                      <span className="text-sm font-bold text-emerald-700">
                        ROAS {p.roas}x
                      </span>
                      <span className="text-xs text-slate-400 mx-1.5">·</span>
                      <span className="text-xs font-semibold text-slate-600">
                        ACOS {p.acos_pct}%
                      </span>
                    </div>
                  </div>

                  <div className="grid grid-cols-3 gap-3 pt-1">
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                      <div className="text-[11px] text-slate-500">Belanja (+PPN 11%)</div>
                      <div className="text-sm font-bold text-slate-900 mt-0.5 tabular-nums">
                        {formatRupiah(p.spend_ppn)}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        Raw: {formatRupiah(p.spend_raw)}
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                      <div className="text-[11px] text-slate-500">Omzet Channel</div>
                      <div className="text-sm font-bold text-slate-900 mt-0.5 tabular-nums">
                        {formatRupiah(p.omzet)}
                      </div>
                      <div className="text-[10px] text-slate-400">
                        {p.orders.toLocaleString('id-ID')} order
                      </div>
                    </div>
                    <div className="p-3 rounded-xl bg-slate-50 border border-slate-100">
                      <div className="text-[11px] text-slate-500">PPN 11%</div>
                      <div className="text-sm font-bold text-amber-700 mt-0.5 tabular-nums">
                        {formatRupiah(p.ppn_amount)}
                      </div>
                      <div className="text-[10px] text-slate-400">Pajak top-up iklan</div>
                    </div>
                  </div>

                  {isTt && (
                    <div className="text-[11px] text-slate-500 flex flex-wrap gap-x-4 gap-y-1 pt-1 border-t border-slate-100">
                      <span>
                        GMV Max Settlement:{' '}
                        <strong className="text-slate-700">
                          {formatRupiah(p.gmv_max_raw || 0)}
                        </strong>
                      </span>
                      <span>
                        Pelengkap / Top-Up Harian:{' '}
                        <strong className="text-slate-700">
                          {formatRupiah(p.daily_extra_raw || 0)}
                        </strong>
                      </span>
                      {(p.realtime_api_raw || 0) > 0 && (
                        <span>
                          Marketing API RT:{' '}
                          <strong className="text-emerald-700">
                            {formatRupiah(p.realtime_api_raw || 0)}
                          </strong>
                        </span>
                      )}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          {/* Grafik Tren Belanja Ads Harian */}
          <div className="bg-white rounded-2xl border border-slate-200 p-5 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <BarChart3 className="w-4 h-4 text-indigo-600" />
                Tren Belanja Iklan Harian (+PPN 11%)
              </h2>
              <div className="flex items-center gap-3 text-xs">
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded bg-slate-900 inline-block" />
                  TikTok Ads
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3 h-3 rounded bg-orange-500 inline-block" />
                  Shopee Ads
                </span>
              </div>
            </div>

            {data.daily.length === 0 ? (
              <p className="text-xs text-slate-400 py-6 text-center">
                Belum ada data iklan pada rentang tanggal ini.
              </p>
            ) : (
              <div className="overflow-x-auto pb-2">
                <div className="flex items-end gap-2 min-w-[520px] h-48 pt-6 px-1">
                  {data.daily.map((d) => {
                    const ttH = Math.round((d.tiktok_ppn / maxDailyAds) * 140);
                    const shH = Math.round((d.shopee_ppn / maxDailyAds) * 140);
                    return (
                      <div
                        key={d.date}
                        className="flex-1 min-w-[26px] flex flex-col items-center gap-1 group"
                        title={`${d.date}\nTotal Ads: ${formatRupiah(d.total_ppn)}\nTikTok: ${formatRupiah(d.tiktok_ppn)}\nShopee: ${formatRupiah(d.shopee_ppn)}\nOmzet: ${formatRupiah(d.omzet_total)}\nROAS: ${d.roas}x | ACOS: ${d.acos_pct}%`}
                      >
                        <div className="text-[9.5px] font-bold text-emerald-700 opacity-80 group-hover:opacity-100">
                          {d.roas > 0 ? `${d.roas}x` : ''}
                        </div>
                        <div className="w-full max-w-[28px] flex flex-col justify-end rounded-t-md overflow-hidden bg-slate-100">
                          {shH > 0 && (
                            <div
                              style={{ height: `${shH}px` }}
                              className="w-full bg-orange-500 transition-all"
                            />
                          )}
                          {ttH > 0 && (
                            <div
                              style={{ height: `${ttH}px` }}
                              className="w-full bg-slate-900 transition-all"
                            />
                          )}
                        </div>
                        <div className="text-[10px] text-slate-500 font-medium whitespace-nowrap">
                          {formatShortDate(d.date)}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}
          </div>

          {/* Tabel Rincian Harian */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-3.5 border-b border-slate-200 flex items-center justify-between">
              <h2 className="text-sm font-bold text-slate-900">
                Rincian Belanja Iklan &amp; ROAS Harian ({data.daily.length} Hari)
              </h2>
              <span className="text-xs text-slate-500">
                Urutan terbaru di atas
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">Tanggal</th>
                    <th className="px-4 py-3 text-right">Shopee Ads</th>
                    <th className="px-4 py-3 text-right">TikTok Ads</th>
                    <th className="px-4 py-3 text-right">PPN 11%</th>
                    <th className="px-4 py-3 text-right">Total Ads (+PPN)</th>
                    <th className="px-4 py-3 text-right">Omzet</th>
                    <th className="px-4 py-3 text-right">ROAS</th>
                    <th className="px-4 py-3 text-right">ACOS</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {data.daily
                    .slice()
                    .reverse()
                    .map((d) => (
                      <tr key={d.date} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-semibold text-slate-900 whitespace-nowrap">
                          {formatShortDate(d.date)}
                          <span className="text-[11px] text-slate-400 font-normal ml-1.5">
                            ({d.orders_total} ord)
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-orange-700 font-medium">
                          {formatRupiah(d.shopee_raw)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-slate-800 font-medium">
                          {formatRupiah(d.tiktok_gmv_raw + d.tiktok_extra_raw + d.tiktok_rt_raw)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-amber-700 text-xs">
                          +{formatRupiah(d.ppn_amount)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums font-bold text-slate-900">
                          {formatRupiah(d.total_ppn)}
                        </td>
                        <td className="px-4 py-2.5 text-right tabular-nums text-slate-700">
                          {formatRupiah(d.omzet_total)}
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <span className="px-2 py-0.5 rounded-md bg-emerald-50 text-emerald-700 font-bold text-xs tabular-nums">
                            {d.roas}x
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <span
                            className={`px-2 py-0.5 rounded-md font-bold text-xs tabular-nums ${
                              d.acos_pct > 15
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {d.acos_pct}%
                          </span>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}
    </div>
  );
}
