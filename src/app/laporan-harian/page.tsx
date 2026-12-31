'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  Calendar,
  Clock,
  Download,
  FileSpreadsheet,
  History,
  Package,
  Printer,
  RefreshCw,
  Search,
  CheckCircle2,
  AlertCircle,
  Copy,
  Check,
  Truck,
} from 'lucide-react';
import TablePagination from '@/components/TablePagination';
import type {
  DailyShippedHistoryEntry,
  DailyShippedReportSnapshot,
} from '@/lib/daily-shipped-report';
import { getClientCache, getClientCacheAgeMs, setClientCache } from '@/lib/client-cache';
import { TENANT_CONFIG } from '@/lib/tenant-config';

function formatDateId(ymd: string): string {
  if (!ymd || !/^\d{4}-\d{2}-\d{2}$/.test(ymd)) return ymd || '-';
  const [y, m, d] = ymd.split('-').map(Number);
  const months = [
    'Jan',
    'Feb',
    'Mar',
    'Apr',
    'Mei',
    'Jun',
    'Jul',
    'Agu',
    'Sep',
    'Okt',
    'Nov',
    'Des',
  ];
  return `${d} ${months[(m || 1) - 1]} ${y}`;
}

function formatTimeWib(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '-';
  const d = new Date(ms + 7 * 3600 * 1000);
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${hh}:${mm} WIB`;
}

function formatDateTimeWib(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '-';
  const d = new Date(ms + 7 * 3600 * 1000);
  const ymd = d.toISOString().slice(0, 10);
  return `${formatDateId(ymd)}, ${formatTimeWib(iso)}`;
}

export default function LaporanHarianPage() {
  const [today, setToday] = useState('');
  const [selectedDate, setSelectedDate] = useState('');
  const [history, setHistory] = useState<DailyShippedHistoryEntry[]>([]);
  const [report, setReport] = useState<DailyShippedReportSnapshot | null>(null);
  const [loading, setLoading] = useState(true);
  const [generating, setGenerating] = useState(false);
  const [viewMode, setViewMode] = useState<'items' | 'packages'>('items');
  const [search, setSearch] = useState('');
  const [courierFilter, setCourierFilter] = useState('all');
  const [channelFilter, setChannelFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [expandedItems, setExpandedItems] = useState<Set<number>>(new Set());
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  async function loadReport(date?: string, force = false) {
    const cacheKey = `laporan-harian:${date || 'latest'}`;
    if (!force) {
      const cached = getClientCache<Record<string, unknown>>(cacheKey, 180_000);
      if (cached && cached.ok) {
        setToday(String(cached.today || ''));
        setSelectedDate(String(cached.selected_date || date || cached.today || ''));
        setHistory((cached.history as DailyShippedHistoryEntry[]) || []);
        setReport((cached.report as DailyShippedReportSnapshot | null) || null);
        setLoading(false);
        if (getClientCacheAgeMs(cacheKey) < 60_000) return;
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }
    try {
      const qs = date ? `?date=${encodeURIComponent(date)}` : '';
      const res = await fetch(`/api/reports/daily-shipped${qs}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (json.ok) {
        setClientCache(cacheKey, json);
        setToday(json.today || '');
        setSelectedDate(json.selected_date || date || json.today || '');
        setHistory(json.history || []);
        setReport(json.report || null);
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal memuat Daily Report.',
        });
      }
    } catch {
      setFeedback({
        type: 'error',
        text: 'Terjadi kesalahan jaringan saat memuat Daily Report.',
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadReport();
  }, []);

  async function handleGenerate(targetDate?: string) {
    const dt = targetDate || selectedDate || today;
    if (!dt) return;
    setGenerating(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/reports/daily-shipped', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ date: dt }),
      });
      const json = await res.json();
      if (json.ok) {
        setReport(json.report);
        setHistory(json.history || []);
        setSelectedDate(dt);
        setFeedback({ type: 'success', text: json.message });
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal membuat laporan harian.',
        });
      }
    } catch {
      setFeedback({
        type: 'error',
        text: 'Gagal terhubung ke server saat membuat laporan.',
      });
    } finally {
      setGenerating(false);
    }
  }

  async function handleExportExcel() {
    if (!report) return;
    const XLSX = await import('xlsx');

    const itemSheetRows = report.item_rows.map((r, idx) => ({
      No: idx + 1,
      'Nama Barang': r.product_name,
      Variasi: r.variant_name,
      SKU: r.sku,
      'Jumlah Qty': r.total_qty,
      'Jumlah Paket': r.package_count,
      'Nomor Resi': r.tracking_nos.join(', '),
    }));

    const pkgSheetRows: Array<Record<string, unknown>> = [];
    let pNo = 0;
    for (const pkg of report.package_rows) {
      for (const it of pkg.items) {
        pNo += 1;
        pkgSheetRows.push({
          No: pNo,
          'Nomor Resi': pkg.tracking_no,
          'No Pesanan': pkg.order_no,
          Marketplace: pkg.channel.toUpperCase(),
          Toko: pkg.store_name,
          Kurir: pkg.courier,
          'Nama Barang': it.product_name,
          Variasi: it.variant_name,
          SKU: it.sku,
          'Jumlah Qty': it.qty,
          'Jam Kirim WIB': formatTimeWib(pkg.shipped_at),
        });
      }
    }

    const wb = XLSX.utils.book_new();
    const wsItems = XLSX.utils.json_to_sheet(itemSheetRows);
    const wsPkgs = XLSX.utils.json_to_sheet(pkgSheetRows);
    XLSX.utils.book_append_sheet(wb, wsItems, 'Rekap Barang & Variasi');
    XLSX.utils.book_append_sheet(wb, wsPkgs, 'Detail per Nomor Resi');
    XLSX.writeFile(wb, `${TENANT_CONFIG.filePrefix}-Daily-Report-Pengiriman-${report.report_date}.xlsx`);
  }

  function handleCopyText(key: string, text: string) {
    navigator.clipboard?.writeText(text).catch(() => {});
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1500);
  }

  const couriersList = useMemo(() => {
    if (!report) return [];
    return Object.keys(report.summary.by_courier || {}).sort();
  }, [report]);

  const filteredItems = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    if (!q) return report.item_rows;
    return report.item_rows.filter(
      (r) =>
        r.product_name.toLowerCase().includes(q) ||
        r.variant_name.toLowerCase().includes(q) ||
        r.sku.toLowerCase().includes(q) ||
        r.tracking_nos.some((tn) => tn.toLowerCase().includes(q))
    );
  }, [report, search]);

  const filteredPackages = useMemo(() => {
    if (!report) return [];
    const q = search.trim().toLowerCase();
    return report.package_rows.filter((p) => {
      if (channelFilter !== 'all' && p.channel !== channelFilter) return false;
      if (courierFilter !== 'all' && p.courier !== courierFilter) return false;
      if (!q) return true;
      return (
        p.tracking_no.toLowerCase().includes(q) ||
        p.order_no.toLowerCase().includes(q) ||
        p.courier.toLowerCase().includes(q) ||
        p.items.some(
          (it) =>
            it.product_name.toLowerCase().includes(q) ||
            it.variant_name.toLowerCase().includes(q) ||
            it.sku.toLowerCase().includes(q)
        )
      );
    });
  }, [report, search, channelFilter, courierFilter]);

  const activeListLen =
    viewMode === 'items' ? filteredItems.length : filteredPackages.length;
  const safePage = Math.min(
    page,
    Math.max(1, Math.ceil(activeListLen / (pageSize || 1)))
  );
  const paginatedItems =
    pageSize > 0
      ? filteredItems.slice((safePage - 1) * pageSize, safePage * pageSize)
      : filteredItems;
  const paginatedPackages =
    pageSize > 0
      ? filteredPackages.slice((safePage - 1) * pageSize, safePage * pageSize)
      : filteredPackages;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-2xl font-bold text-slate-900">
              Daily Report Pengiriman Harian
            </h1>
            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[11px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
              <Clock className="w-3 h-3" />
              Auto-Generate Setiap 00:00 WIB
            </span>
          </div>
          <p className="text-sm text-slate-500 mt-0.5">
            Rekap <strong>Nama Barang</strong>, <strong>Variasi</strong>,{' '}
            <strong>Jumlah Qty</strong>, dan <strong>Nomor Resi</strong> berdasarkan paket
            yang dikirim pada hari tersebut. Seluruh riwayat tersimpan permanen.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex items-center gap-1.5 bg-white border border-slate-200 rounded-xl px-2.5 py-1.5">
            <Calendar className="w-3.5 h-3.5 text-slate-500" />
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => {
                const v = e.target.value;
                setSelectedDate(v);
                setPage(1);
                if (v) loadReport(v);
              }}
              className="text-xs font-semibold text-slate-800 outline-none bg-transparent"
            />
          </div>

          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate(selectedDate || today)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#1C1B19] text-[#FAF9F6] hover:bg-[#312F2B] disabled:opacity-60 shadow-xs"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
            {generating ? 'Menyusun Laporan…' : 'Generate / Perbarui'}
          </button>

          {report && (
            <>
              <button
                type="button"
                onClick={handleExportExcel}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs"
              >
                <Download className="w-3.5 h-3.5" />
                Export Excel
              </button>
              <button
                type="button"
                onClick={() => window.print()}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-xs"
              >
                <Printer className="w-3.5 h-3.5" />
                Cetak / PDF
              </button>
            </>
          )}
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

      {/* Riwayat Laporan Tersimpan (History Strip) */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs space-y-3">
        <div className="flex items-center justify-between gap-2">
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <History className="w-4 h-4 text-indigo-600" />
            Riwayat Daily Report Tersimpan ({history.length} Hari)
          </h2>
          <span className="text-[11px] text-slate-500">
            Klik tanggal untuk membuka arsip laporan hari tersebut
          </span>
        </div>

        {history.length === 0 ? (
          <p className="text-xs text-slate-500">
            Belum ada arsip laporan tersimpan. Klik <strong>Generate / Perbarui</strong> di
            atas untuk membuat laporan hari ini, atau tunggu otomatis pukul 00:00 WIB.
          </p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {history.slice(0, 31).map((h) => {
              const active = h.report_date === selectedDate;
              return (
                <button
                  key={h.report_date}
                  type="button"
                  onClick={() => {
                    setSelectedDate(h.report_date);
                    setPage(1);
                    loadReport(h.report_date);
                  }}
                  className={`text-left px-3 py-2 rounded-xl border transition-all text-xs ${
                    active
                      ? 'bg-indigo-600 text-white border-indigo-600 shadow-xs'
                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-white hover:border-indigo-300'
                  }`}
                >
                  <div className="font-bold flex items-center gap-1.5">
                    <span>{formatDateId(h.report_date)}</span>
                    <span
                      className={`text-[9.5px] px-1.5 py-0.2 rounded font-semibold ${
                        active
                          ? 'bg-white/20 text-white'
                          : h.trigger_source === 'cron_midnight'
                            ? 'bg-emerald-100 text-emerald-700'
                            : 'bg-slate-200 text-slate-600'
                      }`}
                    >
                      {h.trigger_source === 'cron_midnight' ? '00:00 WIB' : 'Manual'}
                    </span>
                  </div>
                  <div className={`text-[11px] mt-0.5 ${active ? 'text-indigo-100' : 'text-slate-500'}`}>
                    {h.total_packages} paket · {h.total_pcs} pcs
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Konten Laporan */}
      {loading ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-12 text-center text-sm text-slate-400">
          Memuat Daily Report…
        </div>
      ) : !report ? (
        <div className="bg-white rounded-2xl border border-slate-200 p-10 text-center space-y-3">
          <FileSpreadsheet className="w-10 h-10 text-slate-300 mx-auto" />
          <p className="text-sm font-semibold text-slate-700">
            Laporan untuk tanggal {formatDateId(selectedDate)} belum dibuat.
          </p>
          <button
            type="button"
            disabled={generating}
            onClick={() => handleGenerate(selectedDate)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-700"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${generating ? 'animate-spin' : ''}`} />
            Buat Laporan Tanggal {formatDateId(selectedDate)} Sekarang
          </button>
        </div>
      ) : (
        <div className="space-y-4">
          {/* KPI Ringkas */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <div className="text-xs font-semibold text-slate-500">
                Total Paket Dikirim
              </div>
              <div className="text-2xl font-bold text-slate-900 mt-1 tabular-nums">
                {report.summary.total_packages.toLocaleString('id-ID')}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                TikTok: {report.summary.tiktok_packages} · Shopee:{' '}
                {report.summary.shopee_packages}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <div className="text-xs font-semibold text-slate-500">
                Total Qty Barang (Pcs)
              </div>
              <div className="text-2xl font-bold text-indigo-700 mt-1 tabular-nums">
                {report.summary.total_pcs.toLocaleString('id-ID')}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                {report.summary.total_unique_items} jenis barang/variasi unik
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <div className="text-xs font-semibold text-slate-500">
                Tanggal Laporan
              </div>
              <div className="text-lg font-bold text-slate-900 mt-1">
                {formatDateId(report.report_date)}
              </div>
              <div className="text-[11px] text-slate-500 mt-0.5">
                Disusun: {formatDateTimeWib(report.generated_at)}
              </div>
            </div>

            <div className="bg-white rounded-2xl border border-slate-200 p-4">
              <div className="text-xs font-semibold text-slate-500">
                Ekspedisi Terbanyak
              </div>
              <div className="mt-1.5 flex flex-wrap gap-1">
                {Object.entries(report.summary.by_courier || {})
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 4)
                  .map(([c, cnt]) => (
                    <span
                      key={c}
                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 text-[11px] font-semibold"
                    >
                      {c}: {cnt}
                    </span>
                  ))}
              </div>
            </div>
          </div>

          {/* Tabel Laporan */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('items');
                    setPage(1);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors ${
                    viewMode === 'items'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <Package className="w-3.5 h-3.5" />
                  Rekap Barang &amp; Variasi ({filteredItems.length})
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setViewMode('packages');
                    setPage(1);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold transition-colors ${
                    viewMode === 'packages'
                      ? 'bg-indigo-600 text-white shadow-xs'
                      : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                  }`}
                >
                  <Truck className="w-3.5 h-3.5" />
                  Detail per Nomor Resi ({filteredPackages.length})
                </button>

                {viewMode === 'packages' && (
                  <>
                    <select
                      value={channelFilter}
                      onChange={(e) => {
                        setChannelFilter(e.target.value);
                        setPage(1);
                      }}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 bg-white"
                    >
                      <option value="all">Semua MP</option>
                      <option value="tiktok">TikTok Shop</option>
                      <option value="shopee">Shopee</option>
                    </select>
                    <select
                      value={courierFilter}
                      onChange={(e) => {
                        setCourierFilter(e.target.value);
                        setPage(1);
                      }}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold text-slate-700 bg-white"
                    >
                      <option value="all">Semua Kurir</option>
                      {couriersList.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </>
                )}
              </div>

              <div className="relative w-full sm:w-72">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Cari nama barang, variasi, nomor resi..."
                  className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs"
                />
              </div>
            </div>

            <div className="overflow-x-auto">
              {viewMode === 'items' ? (
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                    <tr>
                      <th className="px-4 py-3 w-12">No</th>
                      <th className="px-4 py-3">Nama Barang</th>
                      <th className="px-4 py-3">Variasi</th>
                      <th className="px-4 py-3 text-right">Jumlah Qty</th>
                      <th className="px-4 py-3 text-right">Paket</th>
                      <th className="px-4 py-3">Nomor Resi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paginatedItems.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-4 py-10 text-center text-sm text-slate-400"
                        >
                          Tidak ada paket dikirim pada tanggal ini.
                        </td>
                      </tr>
                    ) : (
                      paginatedItems.map((row, idx) => {
                        const globalNo = (safePage - 1) * (pageSize || 1) + idx + 1;
                        const isExp = expandedItems.has(globalNo);
                        const shownTrackings = isExp
                          ? row.tracking_nos
                          : row.tracking_nos.slice(0, 4);
                        const hiddenCount =
                          row.tracking_nos.length - shownTrackings.length;
                        const copyId = `item-${globalNo}`;

                        return (
                          <tr key={`${row.product_name}-${row.variant_name}-${idx}`} className="hover:bg-slate-50">
                            <td className="px-4 py-3 text-xs text-slate-500 tabular-nums">
                              {globalNo}
                            </td>
                            <td className="px-4 py-3">
                              <div className="font-semibold text-slate-900">
                                {row.product_name}
                              </div>
                              {row.sku && row.sku !== '-' && row.sku !== row.product_name && (
                                <div className="text-[11px] font-mono text-slate-400">
                                  {row.sku}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 font-medium text-slate-700">
                              {row.variant_name}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <span className="inline-flex px-2.5 py-0.5 rounded-lg bg-indigo-50 text-indigo-700 font-bold tabular-nums">
                                {row.total_qty} pcs
                              </span>
                            </td>
                            <td className="px-4 py-3 text-right text-xs font-semibold text-slate-600 tabular-nums">
                              {row.package_count} pkt
                            </td>
                            <td className="px-4 py-3 max-w-[360px]">
                              <div className="flex flex-wrap items-center gap-1">
                                {shownTrackings.map((tn) => (
                                  <span
                                    key={tn}
                                    className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-700 font-mono text-[11px]"
                                  >
                                    {tn}
                                  </span>
                                ))}
                                {hiddenCount > 0 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedItems((prev) => {
                                        const next = new Set(prev);
                                        next.add(globalNo);
                                        return next;
                                      })
                                    }
                                    className="text-[11px] font-semibold text-indigo-600 hover:underline px-1"
                                  >
                                    +{hiddenCount} resi lainnya
                                  </button>
                                )}
                                {isExp && row.tracking_nos.length > 4 && (
                                  <button
                                    type="button"
                                    onClick={() =>
                                      setExpandedItems((prev) => {
                                        const next = new Set(prev);
                                        next.delete(globalNo);
                                        return next;
                                      })
                                    }
                                    className="text-[11px] font-semibold text-slate-500 hover:underline px-1"
                                  >
                                    Tutup
                                  </button>
                                )}
                                <button
                                  type="button"
                                  onClick={() =>
                                    handleCopyText(copyId, row.tracking_nos.join('\n'))
                                  }
                                  title="Salin semua nomor resi"
                                  className="p-1 rounded hover:bg-slate-200 text-slate-400 hover:text-slate-700"
                                >
                                  {copiedKey === copyId ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              </div>
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              ) : (
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                    <tr>
                      <th className="px-4 py-3 w-12">No</th>
                      <th className="px-4 py-3">Nomor Resi</th>
                      <th className="px-4 py-3">MP &amp; Kurir</th>
                      <th className="px-4 py-3">Nama Barang &amp; Variasi</th>
                      <th className="px-4 py-3 text-right">Qty</th>
                      <th className="px-4 py-3 text-right">Jam Kirim</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {paginatedPackages.length === 0 ? (
                      <tr>
                        <td
                          colSpan={6}
                          className="px-4 py-10 text-center text-sm text-slate-400"
                        >
                          Tidak ada paket dikirim yang cocok dengan filter.
                        </td>
                      </tr>
                    ) : (
                      paginatedPackages.map((pkg, idx) => {
                        const globalNo = (safePage - 1) * (pageSize || 1) + idx + 1;
                        return (
                          <tr key={pkg.tracking_no} className="hover:bg-slate-50">
                            <td className="px-4 py-3 text-xs text-slate-500 tabular-nums">
                              {globalNo}
                            </td>
                            <td className="px-4 py-3">
                              <div className="font-mono text-xs font-bold text-slate-900">
                                {pkg.tracking_no}
                              </div>
                              {pkg.order_no !== '-' && (
                                <div className="text-[11px] font-mono text-slate-400">
                                  {pkg.order_no}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3">
                              <div className="flex items-center gap-1.5">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase text-white ${
                                    pkg.channel === 'tiktok'
                                      ? 'bg-slate-900'
                                      : pkg.channel === 'shopee'
                                        ? 'bg-orange-600'
                                        : 'bg-slate-500'
                                  }`}
                                >
                                  {pkg.channel}
                                </span>
                                <span className="text-xs font-semibold text-slate-700">
                                  {pkg.courier}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-3">
                              <div className="space-y-1">
                                {pkg.items.map((it, i) => (
                                  <div key={i} className="text-xs">
                                    <span className="font-semibold text-slate-900">
                                      {it.qty}x {it.product_name}
                                    </span>{' '}
                                    {it.variant_name !== '-' && (
                                      <span className="text-slate-600">
                                        ({it.variant_name})
                                      </span>
                                    )}
                                  </div>
                                ))}
                              </div>
                            </td>
                            <td className="px-4 py-3 text-right font-bold text-indigo-700 tabular-nums">
                              {pkg.total_qty} pcs
                            </td>
                            <td className="px-4 py-3 text-right text-xs text-slate-500 tabular-nums">
                              {formatTimeWib(pkg.shipped_at)}
                            </td>
                          </tr>
                        );
                      })
                    )}
                  </tbody>
                </table>
              )}
            </div>

            <TablePagination
              totalItems={activeListLen}
              page={safePage}
              pageSize={pageSize}
              onPageChange={setPage}
              onPageSizeChange={setPageSize}
              itemLabel={viewMode === 'items' ? 'Barang' : 'Paket'}
            />
          </div>
        </div>
      )}
    </div>
  );
}
