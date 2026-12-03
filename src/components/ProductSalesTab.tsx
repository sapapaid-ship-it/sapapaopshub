'use client';

import { Fragment, useEffect, useState } from 'react';
import { getClientCache, setClientCache } from '@/lib/client-cache';
import {
  BarChart3,
  Search,
  Download,
  RefreshCw,
  ChevronDown,
  ChevronRight,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  TrendingUp,
  Package,
  AlertTriangle,
  Award,
  RotateCcw,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import TablePagination from '@/components/TablePagination';
import type { ProductSalesRow } from '@/app/api/produk/penjualan/route';

interface SalesSummary {
  total_products_sold: number;
  total_orders: number;
  total_qty: number;
  total_omzet: number;
  total_admin_fee: number;
  total_dana_bersih: number;
  total_hpp: number;
  total_profit: number;
  avg_margin_pct: number;
  total_return_qty: number;
  top_qty_product: string;
  top_profit_product: string;
}

type SalesSortKey =
  | 'total_qty'
  | 'omzet_kotor'
  | 'estimasi_profit'
  | 'margin_pct'
  | 'total_orders'
  | 'return_qty'
  | 'current_stock'
  | 'product_name';

function getTodayWibStr(): string {
  const now = new Date();
  const wib = new Date(now.getTime() + 7 * 60 * 60 * 1000);
  return wib.toISOString().slice(0, 10);
}

function shiftDate(baseYmd: string, deltaDays: number): string {
  const dt = new Date(`${baseYmd}T00:00:00Z`);
  dt.setUTCDate(dt.getUTCDate() + deltaDays);
  return dt.toISOString().slice(0, 10);
}

export default function ProductSalesTab() {
  const todayStr = getTodayWibStr();
  const [startDate, setStartDate] = useState(() => shiftDate(todayStr, -29));
  const [endDate, setEndDate] = useState(todayStr);
  const [channel, setChannel] = useState('all');
  const [store, setStore] = useState('all');
  const [groupBy, setGroupBy] = useState<'product' | 'sku'>('product');
  const [stores, setStores] = useState<string[]>(['SAPAPA', 'By.Fanna', 'your.outwear']);

  const [rows, setRows] = useState<ProductSalesRow[]>([]);
  const [summary, setSummary] = useState<SalesSummary | null>(null);
  const [isDemo, setIsDemo] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<SalesSortKey>('total_qty');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('desc');
  const [salesPage, setSalesPage] = useState(1);
  const [salesPageSize, setSalesPageSize] = useState(50);
  const [expandedKeys, setExpandedKeys] = useState<Set<string>>(new Set());

  async function loadSales(
    sDate = startDate,
    eDate = endDate,
    ch = channel,
    st = store,
    gb = groupBy
  ) {
    const qs = new URLSearchParams({
      start_date: sDate,
      end_date: eDate,
      channel: ch,
      store: st,
      group_by: gb,
    }).toString();
    const cacheKey = `produk_sales:${qs}`;
    const cached = getClientCache<{
      is_demo?: boolean;
      rows?: ProductSalesRow[];
      summary?: SalesSummary | null;
      stores?: string[];
    }>(cacheKey, 90_000);
    if (cached) {
      setIsDemo(Boolean(cached.is_demo));
      setRows(cached.rows ?? []);
      setSummary(cached.summary ?? null);
      if (Array.isArray(cached.stores) && cached.stores.length > 0) {
        setStores(cached.stores);
      }
      setLoading(false);
    } else {
      setLoading(true);
    }

    setError(null);
    try {
      const res = await fetch(`/api/produk/penjualan?${qs}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || 'Gagal memuat data penjualan produk.');
        return;
      }
      setIsDemo(Boolean(json.is_demo));
      setRows(json.rows ?? []);
      setSummary(json.summary ?? null);
      if (Array.isArray(json.stores) && json.stores.length > 0) {
        setStores(json.stores);
      }
      setClientCache(cacheKey, json);
    } catch {
      setError('Gagal menghubungi server penjualan produk.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadSales(startDate, endDate, channel, store, groupBy);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [startDate, endDate, channel, store, groupBy]);

  function applyPreset(preset: 'today' | '7d' | '30d' | 'this_month' | 'last_month') {
    const t = getTodayWibStr();
    if (preset === 'today') {
      setStartDate(t);
      setEndDate(t);
    } else if (preset === '7d') {
      setStartDate(shiftDate(t, -6));
      setEndDate(t);
    } else if (preset === '30d') {
      setStartDate(shiftDate(t, -29));
      setEndDate(t);
    } else if (preset === 'this_month') {
      setStartDate(`${t.slice(0, 7)}-01`);
      setEndDate(t);
    } else if (preset === 'last_month') {
      const d = new Date(`${t.slice(0, 7)}-01T00:00:00Z`);
      d.setUTCDate(0); // last day of previous month
      const lastDay = d.toISOString().slice(0, 10);
      setStartDate(`${lastDay.slice(0, 7)}-01`);
      setEndDate(lastDay);
    }
  }

  function toggleSort(key: SalesSortKey) {
    if (sortBy === key) {
      setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir(key === 'product_name' || key === 'current_stock' ? 'asc' : 'desc');
    }
  }

  function renderSortIcon(key: SalesSortKey) {
    if (sortBy !== key) {
      return <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 inline ml-1" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3.5 h-3.5 text-indigo-600 inline ml-1" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-indigo-600 inline ml-1" />
    );
  }

  function toggleExpand(key: string) {
    setExpandedKeys((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  }

  const filtered = rows
    .filter((r) => {
      const q = search.trim().toLowerCase();
      if (!q) return true;
      return (
        r.product_name.toLowerCase().includes(q) ||
        r.sku.toLowerCase().includes(q) ||
        r.category.toLowerCase().includes(q) ||
        r.color.toLowerCase().includes(q) ||
        r.variants_breakdown.some(
          (vb) =>
            vb.sku.toLowerCase().includes(q) ||
            vb.color.toLowerCase().includes(q) ||
            vb.size.toLowerCase().includes(q)
        )
      );
    })
    .slice()
    .sort((a, b) => {
      const dir = sortDir === 'asc' ? 1 : -1;
      switch (sortBy) {
        case 'product_name':
          return a.product_name.localeCompare(b.product_name, 'id', { numeric: true }) * dir;
        case 'total_qty':
          return (a.total_qty - b.total_qty) * dir;
        case 'omzet_kotor':
          return (a.omzet_kotor - b.omzet_kotor) * dir;
        case 'estimasi_profit':
          return (a.estimasi_profit - b.estimasi_profit) * dir;
        case 'margin_pct':
          return (a.margin_pct - b.margin_pct) * dir;
        case 'total_orders':
          return (a.total_orders - b.total_orders) * dir;
        case 'return_qty':
          return (a.return_qty - b.return_qty) * dir;
        case 'current_stock':
          return (a.current_stock - b.current_stock) * dir;
        default:
          return 0;
      }
    });

  async function handleExportExcel() {
    const XLSX = await import('xlsx');
    const data = filtered.map((r, idx) => ({
      '#': idx + 1,
      'Nama Produk': r.product_name,
      ...(groupBy === 'sku'
        ? { SKU: r.sku, Warna: r.color, Ukuran: r.size }
        : { 'Jumlah Varian Terjual': r.variant_count }),
      Kategori: r.category,
      'Jumlah Order': r.total_orders,
      'Total Qty (Pcs)': r.total_qty,
      'Qty Shopee': r.qty_shopee,
      'Qty TikTok': r.qty_tiktok,
      'Qty Lazada': r.qty_lazada,
      'Qty Reseller': r.qty_reseller,
      'Harga Rata-Rata': r.avg_price,
      'Omzet Kotor': r.omzet_kotor,
      'Kontribusi Omzet (%)': r.omzet_share_pct,
      'Est. Biaya Admin MP': r.est_admin_fee,
      'Dana Bersih': r.dana_bersih,
      'Total HPP': r.total_hpp,
      'Estimasi Profit': r.estimasi_profit,
      'Margin (%)': r.margin_pct,
      'Qty Retur': r.return_qty,
      'Rate Retur (%)': r.return_rate_pct,
      'Sisa Stok Saat Ini': r.current_stock,
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      ws,
      groupBy === 'sku' ? 'Penjualan per SKU' : 'Penjualan per Produk'
    );
    XLSX.writeFile(
      wb,
      `SAPAPA-Penjualan-${groupBy === 'sku' ? 'SKU' : 'Produk'}-${startDate}_sd_${endDate}.xlsx`
    );
  }

  return (
    <div className="space-y-5">
      {/* Filter Bar Periode, Channel, Toko & Mode Tampilan */}
      <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="text-xs font-bold text-slate-600 mr-1">Periode:</span>
            {[
              { id: 'today', label: 'Hari Ini' },
              { id: '7d', label: '7 Hari' },
              { id: '30d', label: '30 Hari' },
              { id: 'this_month', label: 'Bulan Ini' },
              { id: 'last_month', label: 'Bulan Lalu' },
            ].map((p) => (
              <button
                key={p.id}
                type="button"
                onClick={() =>
                  applyPreset(p.id as 'today' | '7d' | '30d' | 'this_month' | 'last_month')
                }
                className="px-2.5 py-1.5 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-indigo-50 hover:text-indigo-700 transition-colors"
              >
                {p.label}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={startDate}
              onChange={(e) => setStartDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-medium bg-white"
            />
            <span className="text-xs text-slate-400">s/d</span>
            <input
              type="date"
              value={endDate}
              onChange={(e) => setEndDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-medium bg-white"
            />
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold bg-white"
            >
              <option value="all">Semua Channel</option>
              <option value="shopee">Shopee</option>
              <option value="tiktok">TikTok Shop</option>
              <option value="lazada">Lazada</option>
              <option value="reseller">Reseller</option>
            </select>
            <select
              value={store}
              onChange={(e) => setStore(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold bg-white"
            >
              <option value="all">Semua Toko</option>
              {stores.map((st) => (
                <option key={st} value={st}>
                  {st}
                </option>
              ))}
            </select>
            <button
              type="button"
              onClick={() => loadSales(startDate, endDate, channel, store, groupBy)}
              disabled={loading}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={filtered.length === 0}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              Export Excel
            </button>
          </div>
        </div>

        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="inline-flex rounded-xl bg-slate-100 p-1 w-fit">
            <button
              type="button"
              onClick={() => setGroupBy('product')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                groupBy === 'product'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Per Produk Induk (Bisa Expand Varian)
            </button>
            <button
              type="button"
              onClick={() => setGroupBy('sku')}
              className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                groupBy === 'sku'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Rincian Per SKU (Warna &amp; Ukuran)
            </button>
          </div>
          {isDemo && (
            <span className="text-[11px] font-semibold text-amber-700 bg-amber-50 px-2.5 py-1 rounded-lg border border-amber-200">
              Mode Demo — Simulasi Data Penjualan
            </span>
          )}
        </div>
      </div>

      {error && (
        <div className="p-3.5 rounded-xl bg-rose-50 border border-rose-200 text-rose-800 text-sm font-medium">
          {error}
        </div>
      )}

      {/* KPI Ringkasan Penjualan Produk */}
      {summary && (
        <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
            <div className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
              <Package className="w-3.5 h-3.5 text-indigo-600" />
              Total Terjual
            </div>
            <div className="text-2xl font-bold text-slate-900 mt-1">
              {summary.total_qty.toLocaleString('id-ID')}{' '}
              <span className="text-xs font-semibold text-slate-500">pcs</span>
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              {summary.total_products_sold} {groupBy === 'sku' ? 'SKU' : 'produk'} •{' '}
              {summary.total_orders.toLocaleString('id-ID')} order
            </div>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
            <div className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
              <BarChart3 className="w-3.5 h-3.5 text-sky-600" />
              Omzet Kotor
            </div>
            <div className="text-xl font-bold text-slate-900 mt-1">
              {formatRupiah(summary.total_omzet)}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              Dana Bersih: {formatRupiah(summary.total_dana_bersih)}
            </div>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-emerald-200 shadow-xs">
            <div className="text-[11px] font-semibold text-emerald-700 flex items-center gap-1">
              <TrendingUp className="w-3.5 h-3.5" />
              Estimasi Profit
            </div>
            <div className="text-xl font-bold text-emerald-700 mt-1">
              {formatRupiah(summary.total_profit)}
            </div>
            <div className="text-[11px] text-emerald-700/80 mt-0.5">
              Rata-rata Margin: <strong>{summary.avg_margin_pct}%</strong> (HPP{' '}
              {formatRupiah(summary.total_hpp)})
            </div>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-indigo-200 shadow-xs">
            <div className="text-[11px] font-semibold text-indigo-700 flex items-center gap-1">
              <Award className="w-3.5 h-3.5" />
              Produk Terlaris
            </div>
            <div
              className="text-sm font-bold text-slate-900 mt-1 line-clamp-2 leading-snug"
              title={summary.top_qty_product}
            >
              {summary.top_qty_product}
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5 truncate">
              Profit #1: {summary.top_profit_product}
            </div>
          </div>

          <div className="bg-white rounded-2xl p-4 border border-rose-200 shadow-xs">
            <div className="text-[11px] font-semibold text-rose-700 flex items-center gap-1">
              <RotateCcw className="w-3.5 h-3.5" />
              Total Retur Periode
            </div>
            <div className="text-2xl font-bold text-rose-700 mt-1">
              {summary.total_return_qty.toLocaleString('id-ID')}{' '}
              <span className="text-xs font-semibold text-rose-500">pcs</span>
            </div>
            <div className="text-[11px] text-slate-500 mt-0.5">
              Rate:{' '}
              {summary.total_qty > 0
                ? ((summary.total_return_qty / summary.total_qty) * 100).toFixed(1)
                : '0.0'}
              % dari terjual
            </div>
          </div>
        </div>
      )}

      {/* Rasio Ukuran & Warna Terlaris (dinamis mengikuti filter / pencarian produk) */}
      {(() => {
        const sizeMap = new Map<string, number>();
        const colorMap = new Map<string, number>();
        let totalVarQty = 0;
        for (const r of filtered) {
          for (const vb of r.variants_breakdown) {
            const q = vb.qty || 0;
            if (q <= 0) continue;
            totalVarQty += q;
            const sz = (vb.size || '-').trim() || '-';
            const cl = (vb.color || '-').trim() || '-';
            if (sz !== '-') sizeMap.set(sz, (sizeMap.get(sz) || 0) + q);
            if (cl !== '-') colorMap.set(cl, (colorMap.get(cl) || 0) + q);
          }
        }
        const topSizes = Array.from(sizeMap.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 6);
        const topColors = Array.from(colorMap.entries())
          .sort((a, b) => b[1] - a[1])
          .slice(0, 8);
        if (totalVarQty === 0 || (topSizes.length === 0 && topColors.length === 0)) {
          return null;
        }
        const sizeTotal = Array.from(sizeMap.values()).reduce((s, v) => s + v, 0) || 1;
        const colorTotal = Array.from(colorMap.values()).reduce((s, v) => s + v, 0) || 1;

        return (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
            <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800">
                  Proporsi Ukuran Terlaris {search ? `(Filter: "${search}")` : ''}
                </span>
                <span className="text-[11px] text-slate-400">Panduan rasio size PO konveksi</span>
              </div>
              <div className="space-y-1.5">
                {topSizes.map(([sz, q]) => {
                  const pct = Number(((q / sizeTotal) * 100).toFixed(1));
                  return (
                    <div key={sz} className="flex items-center gap-2 text-xs">
                      <span className="w-20 font-semibold text-slate-700 truncate">{sz}</span>
                      <div className="flex-1 h-2 rounded-full bg-slate-100 overflow-hidden">
                        <div
                          className="h-full bg-indigo-500 rounded-full"
                          style={{ width: `${Math.max(3, pct)}%` }}
                        />
                      </div>
                      <span className="w-24 text-right font-semibold text-slate-800 shrink-0">
                        {q} pcs ({pct}%)
                      </span>
                    </div>
                  );
                })}
              </div>
            </div>

            <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="text-xs font-bold text-slate-800">
                  Proporsi Warna Terlaris {search ? `(Filter: "${search}")` : ''}
                </span>
                <span className="text-[11px] text-slate-400">Top 8 warna</span>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {topColors.map(([cl, q]) => {
                  const pct = Number(((q / colorTotal) * 100).toFixed(1));
                  return (
                    <span
                      key={cl}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-slate-50 border border-slate-200 text-xs"
                    >
                      <span className="font-semibold text-slate-800">{cl}</span>
                      <span className="text-indigo-700 font-bold">
                        {q} ({pct}%)
                      </span>
                    </span>
                  );
                })}
              </div>
            </div>
          </div>
        );
      })()}

      {/* Tabel Data Penjualan per Produk */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-base font-bold text-slate-900">
              Peringkat Penjualan Berdasarkan {groupBy === 'sku' ? 'SKU Varian' : 'Produk'} (
              {filtered.length})
            </h2>
            <p className="text-xs text-slate-500">
              {groupBy === 'product'
                ? 'Klik panah di samping nama produk untuk melihat rincian warna & ukuran terlaris.'
                : 'Menampilkan performa penjualan masing-masing SKU warna & ukuran.'}
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-500">Urutkan:</span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as SalesSortKey)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700"
              >
                <option value="total_qty">Terlaris (Qty Pcs)</option>
                <option value="omzet_kotor">Omzet Kotor</option>
                <option value="estimasi_profit">Estimasi Profit</option>
                <option value="margin_pct">Margin (%)</option>
                <option value="total_orders">Jumlah Order</option>
                <option value="return_qty">Qty Retur</option>
                <option value="current_stock">Sisa Stok</option>
                <option value="product_name">Nama Produk</option>
              </select>
              <button
                type="button"
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                {sortDir === 'asc' ? (
                  <>
                    <ArrowUp className="w-3.5 h-3.5 text-indigo-600" />
                    Naik
                  </>
                ) : (
                  <>
                    <ArrowDown className="w-3.5 h-3.5 text-indigo-600" />
                    Turun
                  </>
                )}
              </button>
            </div>
            <div className="relative w-full sm:w-60">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari produk, SKU, warna..."
                className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th className="px-4 py-3 w-10 text-center">#</th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('product_name')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    {groupBy === 'sku' ? 'SKU & Produk' : 'Nama Produk'}
                    {renderSortIcon('product_name')}
                  </button>
                </th>
                <th className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('total_qty')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Terjual
                    {renderSortIcon('total_qty')}
                  </button>
                </th>
                <th className="px-4 py-3">Per Channel</th>
                <th className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('omzet_kotor')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Omzet Kotor
                    {renderSortIcon('omzet_kotor')}
                  </button>
                </th>
                <th className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('estimasi_profit')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Est. Profit &amp; Margin
                    {renderSortIcon('estimasi_profit')}
                  </button>
                </th>
                <th className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('return_qty')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Retur
                    {renderSortIcon('return_qty')}
                  </button>
                </th>
                <th className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('current_stock')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Sisa Stok
                    {renderSortIcon('current_stock')}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center text-xs text-slate-400">
                    Memuat data penjualan berdasarkan produk...
                  </td>
                </tr>
              ) : filtered.length === 0 ? (
                <tr>
                  <td colSpan={8} className="px-4 py-12 text-center text-xs text-slate-400">
                    Belum ada data penjualan produk pada rentang tanggal &amp; filter ini.
                  </td>
                </tr>
              ) : (
                (salesPageSize > 0
                  ? filtered.slice(
                      (Math.min(
                        salesPage,
                        Math.max(1, Math.ceil(filtered.length / salesPageSize))
                      ) -
                        1) *
                        salesPageSize,
                      Math.min(
                        salesPage,
                        Math.max(1, Math.ceil(filtered.length / salesPageSize))
                      ) * salesPageSize
                    )
                  : filtered
                ).map((r, localIdx) => {
                  const idx =
                    salesPageSize > 0
                      ? (Math.min(
                          salesPage,
                          Math.max(1, Math.ceil(filtered.length / salesPageSize))
                        ) -
                          1) *
                          salesPageSize +
                        localIdx
                      : localIdx;
                  const isExpanded = expandedKeys.has(r.key);
                  const canExpand =
                    groupBy === 'product' && r.variants_breakdown.length > 0;
                  const lowStockFastMover = r.current_stock <= 5 && r.total_qty >= 5;
                  const highReturn = r.return_rate_pct >= 10 && r.return_qty >= 2;

                  return (
                    <Fragment key={r.key}>
                      <tr className="hover:bg-slate-50">
                        <td className="px-4 py-3 text-center text-xs font-bold text-slate-400">
                          {idx + 1}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-start gap-2">
                            {canExpand && (
                              <button
                                type="button"
                                onClick={() => toggleExpand(r.key)}
                                className="mt-0.5 p-0.5 rounded hover:bg-indigo-100 text-slate-500 hover:text-indigo-700"
                                title="Lihat rincian per warna & ukuran"
                              >
                                {isExpanded ? (
                                  <ChevronDown className="w-4 h-4" />
                                ) : (
                                  <ChevronRight className="w-4 h-4" />
                                )}
                              </button>
                            )}
                            <div>
                              {groupBy === 'sku' && (
                                <div className="font-mono text-xs font-bold text-indigo-700">
                                  {r.sku}
                                </div>
                              )}
                              <div className="font-semibold text-slate-900">
                                {r.product_name}
                              </div>
                              <div className="text-[11px] text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                                <span className="px-1.5 py-0.5 rounded bg-slate-100 text-slate-600 font-medium">
                                  {r.category}
                                </span>
                                {groupBy === 'sku' ? (
                                  <span>
                                    {r.color} / {r.size}
                                  </span>
                                ) : (
                                  <span>{r.variant_count} varian terjual</span>
                                )}
                                <span>• Rata-rata {formatRupiah(r.avg_price)}/pcs</span>
                              </div>
                            </div>
                          </div>
                        </td>

                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="font-bold text-slate-900">
                            {r.total_qty.toLocaleString('id-ID')} pcs
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {r.total_orders.toLocaleString('id-ID')} order
                          </div>
                        </td>

                        <td className="px-4 py-3">
                          <div className="flex flex-wrap gap-1 text-[10px] font-bold">
                            {r.qty_shopee > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-orange-50 text-orange-700 border border-orange-200">
                                SHP: {r.qty_shopee}
                              </span>
                            )}
                            {r.qty_tiktok > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white">
                                TT: {r.qty_tiktok}
                              </span>
                            )}
                            {r.qty_lazada > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-blue-50 text-blue-700 border border-blue-200">
                                LZD: {r.qty_lazada}
                              </span>
                            )}
                            {r.qty_reseller > 0 && (
                              <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200">
                                RSL: {r.qty_reseller}
                              </span>
                            )}
                          </div>
                        </td>

                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="font-bold text-slate-900">
                            {formatRupiah(r.omzet_kotor)}
                          </div>
                          <div className="flex items-center justify-end gap-1.5 mt-1">
                            <div className="w-16 h-1.5 rounded-full bg-slate-100 overflow-hidden">
                              <div
                                className="h-full bg-indigo-500 rounded-full"
                                style={{
                                  width: `${Math.min(100, Math.max(4, r.omzet_share_pct))}%`,
                                }}
                              />
                            </div>
                            <span className="text-[10px] font-semibold text-slate-500">
                              {r.omzet_share_pct}%
                            </span>
                          </div>
                        </td>

                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div
                            className={`font-bold ${
                              r.estimasi_profit < 0 ? 'text-rose-700' : 'text-emerald-700'
                            }`}
                          >
                            {formatRupiah(r.estimasi_profit)}
                          </div>
                          <span
                            className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              r.margin_pct < 15
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            Margin {r.margin_pct}%
                          </span>
                        </td>

                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          {r.return_qty > 0 ? (
                            <div>
                              <span
                                className={`px-2 py-0.5 rounded-full text-xs font-bold ${
                                  highReturn
                                    ? 'bg-rose-100 text-rose-700'
                                    : 'bg-amber-50 text-amber-800'
                                }`}
                              >
                                {r.return_qty} pcs
                              </span>
                              <div className="text-[10px] text-slate-500 mt-0.5">
                                {r.return_rate_pct}%
                              </div>
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">0</span>
                          )}
                        </td>

                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold ${
                              lowStockFastMover
                                ? 'bg-rose-100 text-rose-700'
                                : r.current_stock <= 10
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {lowStockFastMover && <AlertTriangle className="w-3 h-3" />}
                            {r.current_stock.toLocaleString('id-ID')}
                          </span>
                        </td>
                      </tr>

                      {/* Rincian Varian Warna & Ukuran saat di-expand */}
                      {isExpanded && canExpand && (
                        <tr className="bg-indigo-50/40">
                          <td colSpan={8} className="px-6 py-3">
                            <div className="text-[11px] font-bold text-indigo-900 mb-2">
                              Rincian Penjualan per Varian ({r.variants_breakdown.length} SKU):
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                              {r.variants_breakdown.map((vb) => (
                                <div
                                  key={vb.sku}
                                  className="p-2.5 rounded-xl bg-white border border-indigo-100 flex items-center justify-between gap-2 text-xs"
                                >
                                  <div className="min-w-0">
                                    <div className="font-mono text-[11px] font-bold text-indigo-700 truncate">
                                      {vb.sku}
                                    </div>
                                    <div className="text-[11px] text-slate-600">
                                      {vb.color} / {vb.size} • Stok:{' '}
                                      <strong
                                        className={
                                          vb.current_stock <= 5
                                            ? 'text-rose-600'
                                            : 'text-slate-800'
                                        }
                                      >
                                        {vb.current_stock}
                                      </strong>
                                    </div>
                                  </div>
                                  <div className="text-right shrink-0">
                                    <div className="font-bold text-slate-900">
                                      {vb.qty} pcs
                                    </div>
                                    <div className="text-[11px] text-emerald-700 font-semibold">
                                      {formatRupiah(vb.omzet_kotor)}
                                    </div>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <TablePagination
          totalItems={filtered.length}
          page={salesPage}
          pageSize={salesPageSize}
          onPageChange={setSalesPage}
          onPageSizeChange={setSalesPageSize}
          itemLabel={groupBy === 'sku' ? 'SKU' : 'produk'}
        />
      </div>
    </div>
  );
}
