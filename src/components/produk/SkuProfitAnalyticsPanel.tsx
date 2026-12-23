'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowUpDown,
  Download,
  Factory,
  Flame,
  Package,
  RefreshCw,
  RotateCcw,
  Search,
  Sparkles,
  TrendingDown,
  TrendingUp,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import TablePagination from '@/components/TablePagination';

type SkuHealthTag =
  | 'star'
  | 'high_return'
  | 'thin_margin'
  | 'urgent_po'
  | 'missing_hpp'
  | 'slow_moving';

interface SkuAnalyticsItem {
  key: string;
  variant_id: string | null;
  product_id: string | null;
  sku: string;
  product_name: string;
  category: string;
  color: string;
  size: string;
  stock_qty: number;
  hpp_unit: number;
  live_price: number;
  qty_sold: number;
  order_count: number;
  omzet: number;
  marketplace_fees: number;
  total_hpp: number;
  ads_cost: number;
  net_settlement: number;
  net_profit_after_ads: number;
  net_margin_pct: number;
  profit_per_pcs: number;
  return_count: number;
  return_qty: number;
  return_value: number;
  return_rate_pct: number;
  net_profit_after_returns: number;
  avg_daily_qty: number;
  days_of_stock: number;
  suggested_po_qty: number;
  tags: SkuHealthTag[];
}

interface SkuAnalyticsResponse {
  ok: boolean;
  summary: {
    period_label: string;
    active_trading_days: number;
    total_skus_catalog: number;
    total_skus_sold: number;
    total_qty_sold: number;
    total_omzet: number;
    total_marketplace_fees: number;
    total_hpp: number;
    total_ads: number;
    total_return_value: number;
    total_net_profit_after_ads: number;
    avg_margin_pct: number;
    star_skus_count: number;
    high_return_skus_count: number;
    thin_margin_skus_count: number;
    urgent_po_skus_count: number;
    missing_hpp_sold_count: number;
  };
  top_profit_skus: SkuAnalyticsItem[];
  top_return_risk_skus: SkuAnalyticsItem[];
  urgent_restock_skus: SkuAnalyticsItem[];
  items: SkuAnalyticsItem[];
}

export default function SkuProfitAnalyticsPanel() {
  const [days, setDays] = useState<'7' | '14' | '30' | 'all'>('30');
  const [channel, setChannel] = useState<'all' | 'tiktok' | 'shopee' | 'reseller'>('all');
  const [filterTag, setFilterTag] = useState<
    'all' | 'sold' | 'star' | 'high_return' | 'thin_margin' | 'urgent_po' | 'missing_hpp' | 'slow_moving'
  >('sold');
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<
    'profit' | 'omzet' | 'qty' | 'return_rate' | 'days_of_stock' | 'margin'
  >('profit');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [data, setData] = useState<SkuAnalyticsResponse | null>(null);
  const [loading, setLoading] = useState(true);

  const loadAnalytics = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ days, channel });
      const res = await fetch(`/api/produk/sku-analytics?${qs.toString()}`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as SkuAnalyticsResponse;
      if (json.ok) {
        setData(json);
      }
    } catch {
      // Abaikan error sementara
    } finally {
      setLoading(false);
    }
  }, [days, channel]);

  useEffect(() => {
    loadAnalytics();
  }, [loadAnalytics]);

  const filteredItems = useMemo(() => {
    const base = data?.items ?? [];
    const q = search.trim().toLowerCase();
    const out = base.filter((it) => {
      if (filterTag === 'sold' && it.qty_sold <= 0) return false;
      if (
        filterTag !== 'all' &&
        filterTag !== 'sold' &&
        !it.tags.includes(filterTag)
      ) {
        return false;
      }
      if (q) {
        const hay = `${it.sku} ${it.product_name} ${it.color} ${it.size} ${it.category}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });

    out.sort((a, b) => {
      if (sortBy === 'omzet') return b.omzet - a.omzet;
      if (sortBy === 'qty') return b.qty_sold - a.qty_sold;
      if (sortBy === 'return_rate')
        return b.return_rate_pct - a.return_rate_pct || b.return_count - a.return_count;
      if (sortBy === 'days_of_stock')
        return a.days_of_stock - b.days_of_stock || b.avg_daily_qty - a.avg_daily_qty;
      if (sortBy === 'margin') return b.net_margin_pct - a.net_margin_pct;
      return b.net_profit_after_ads - a.net_profit_after_ads;
    });

    return out;
  }, [data, filterTag, search, sortBy]);

  useEffect(() => {
    setPage(1);
  }, [days, channel, filterTag, search]);

  const pagedItems = useMemo(() => {
    if (pageSize <= 0) return filteredItems;
    const safePage = Math.min(page, Math.max(1, Math.ceil(filteredItems.length / pageSize)));
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, page, pageSize]);

  function handleExportCsv() {
    if (filteredItems.length === 0) return;
    const headers = [
      'SKU',
      'Nama Produk',
      'Warna',
      'Ukuran',
      'Terjual (Pcs)',
      'Jual/Hari',
      'Stok Saat Ini',
      'Sisa Hari Stok',
      'Saran PO Konveksi',
      'Omzet (Rp)',
      'Potongan MP (Rp)',
      'HPP Total (Rp)',
      'Alokasi Ads (Rp)',
      'Laba Bersih Setelah Ads (Rp)',
      'Margin (%)',
      'Laba/Pcs (Rp)',
      'Retur (Pcs)',
      'Rasio Retur (%)',
    ];
    const rows = filteredItems.map((i) => [
      i.sku,
      i.product_name,
      i.color,
      i.size,
      i.qty_sold,
      i.avg_daily_qty,
      i.stock_qty,
      i.days_of_stock >= 999 ? 'Aman' : i.days_of_stock,
      i.suggested_po_qty,
      i.omzet,
      i.marketplace_fees,
      i.total_hpp,
      i.ads_cost,
      i.net_profit_after_ads,
      i.net_margin_pct,
      i.profit_per_pcs,
      i.return_qty,
      i.return_rate_pct,
    ]);
    const csv =
      '\uFEFF' +
      [headers, ...rows]
        .map((r) => r.map((v) => `"${String(v ?? '').replace(/"/g, '""')}"`).join(','))
        .join('\n');
    const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SAPAPA_Analisa_Profit_SKU_${days}d.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const sm = data?.summary;

  return (
    <div className="space-y-5">
      {/* Header & Filter Bar */}
      <div className="bg-white rounded-2xl border border-slate-200 p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-3 shadow-xs">
        <div>
          <div className="flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-indigo-600" />
            <h2 className="text-base font-bold text-slate-900">
              Analisa Profit Bersih per SKU &amp; Prediksi PO Konveksi
            </h2>
          </div>
          <p className="text-xs text-slate-500 mt-0.5">
            Peringkat SKU paling cuan, tingkat retur per SKU, kecepatan jual/hari (basis{' '}
            <strong>{sm?.active_trading_days ?? 0} hari jualan penuh</strong>), serta estimasi hari
            habis stok &amp; saran PO Konveksi otomatis.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-slate-200 bg-slate-50 p-0.5 text-xs font-semibold">
            {(
              [
                { k: '7', l: '7 Hari' },
                { k: '14', l: '14 Hari' },
                { k: '30', l: '30 Hari' },
                { k: 'all', l: 'Semua' },
              ] as const
            ).map((opt) => (
              <button
                key={opt.k}
                type="button"
                onClick={() => {
                  setDays(opt.k);
                  setPage(1);
                }}
                className={`px-2.5 py-1 rounded-lg transition-colors ${
                  days === opt.k
                    ? 'bg-indigo-600 text-white shadow-2xs'
                    : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                {opt.l}
              </button>
            ))}
          </div>

          <select
            value={channel}
            onChange={(e) => {
              setChannel(e.target.value as typeof channel);
              setPage(1);
            }}
            className="px-3 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700"
          >
            <option value="all">Semua Channel</option>
            <option value="tiktok">TikTok Shop</option>
            <option value="shopee">Shopee</option>
            <option value="reseller">Offline / Reseller</option>
          </select>

          <button
            type="button"
            onClick={handleExportCsv}
            disabled={filteredItems.length === 0}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-xs font-semibold text-slate-700 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Export CSV
          </button>

          <button
            type="button"
            onClick={loadAnalytics}
            disabled={loading}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold disabled:opacity-50"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
        </div>
      </div>

      {/* 5 Executive KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-emerald-50/70 border border-emerald-200 rounded-2xl p-4">
          <div className="text-[11px] font-bold uppercase text-emerald-800 flex items-center gap-1">
            <TrendingUp className="w-3.5 h-3.5" />
            Total Laba Bersih SKU
          </div>
          <div className="text-xl font-black text-emerald-800 mt-1 tabular-nums">
            {formatRupiah(sm?.total_net_profit_after_ads ?? 0)}
          </div>
          <div className="text-[11px] text-emerald-700 mt-0.5">
            Margin rata-rata <strong>{sm?.avg_margin_pct ?? 0}%</strong> ·{' '}
            {(sm?.total_qty_sold ?? 0).toLocaleString('id-ID')} pcs
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setFilterTag('star');
            setSortBy('profit');
            setPage(1);
          }}
          className="text-left bg-white border border-slate-200 hover:border-indigo-300 rounded-2xl p-4 transition-colors"
        >
          <div className="text-[11px] font-bold uppercase text-indigo-700 flex items-center gap-1">
            <Flame className="w-3.5 h-3.5" />
            SKU Mesin Uang (Star)
          </div>
          <div className="text-xl font-black text-slate-900 mt-1 tabular-nums">
            {sm?.star_skus_count ?? 0} SKU
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Margin ≥15% &amp; laba tinggi
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setFilterTag('high_return');
            setSortBy('return_rate');
            setPage(1);
          }}
          className="text-left bg-white border border-slate-200 hover:border-orange-300 rounded-2xl p-4 transition-colors"
        >
          <div className="text-[11px] font-bold uppercase text-orange-700 flex items-center gap-1">
            <RotateCcw className="w-3.5 h-3.5" />
            SKU Rawan Retur (&ge;8%)
          </div>
          <div className="text-xl font-black text-orange-700 mt-1 tabular-nums">
            {sm?.high_return_skus_count ?? 0} SKU
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Nilai retur: {formatRupiah(sm?.total_return_value ?? 0)}
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setFilterTag('urgent_po');
            setSortBy('days_of_stock');
            setPage(1);
          }}
          className="text-left bg-amber-50/70 border border-amber-200 hover:border-amber-400 rounded-2xl p-4 transition-colors"
        >
          <div className="text-[11px] font-bold uppercase text-amber-800 flex items-center gap-1">
            <Factory className="w-3.5 h-3.5" />
            Urgent PO Konveksi (&le;14 Hr)
          </div>
          <div className="text-xl font-black text-amber-900 mt-1 tabular-nums">
            {sm?.urgent_po_skus_count ?? 0} SKU
          </div>
          <div className="text-[11px] text-amber-800 mt-0.5">
            Klik untuk daftar wajib produksi
          </div>
        </button>

        <button
          type="button"
          onClick={() => {
            setFilterTag(sm?.missing_hpp_sold_count ? 'missing_hpp' : 'thin_margin');
            setSortBy('margin');
            setPage(1);
          }}
          className="text-left bg-white border border-slate-200 hover:border-rose-300 rounded-2xl p-4 transition-colors"
        >
          <div className="text-[11px] font-bold uppercase text-rose-700 flex items-center gap-1">
            <TrendingDown className="w-3.5 h-3.5" />
            Margin Tipis / HPP Rp 0
          </div>
          <div className="text-xl font-black text-rose-700 mt-1 tabular-nums">
            {sm?.thin_margin_skus_count ?? 0} tipis · {sm?.missing_hpp_sold_count ?? 0} HPP 0
          </div>
          <div className="text-[11px] text-slate-500 mt-0.5">
            Perlu evaluasi harga / isi HPP
          </div>
        </button>
      </div>

      {/* Top 5 Mesin Uang vs Top 5 Rawan Retur / Tipis */}
      {data && (data.top_profit_skus.length > 0 || data.top_return_risk_skus.length > 0) && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
          <div className="bg-white rounded-2xl border border-emerald-200/80 p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-extrabold uppercase tracking-wide text-emerald-800 flex items-center gap-1.5">
                <Flame className="w-4 h-4 text-emerald-600" />
                Top 5 SKU Mesin Uang (Laba Bersih Tertinggi)
              </h3>
              <span className="text-[11px] text-slate-400">Setelah MP Fee, HPP &amp; Ads</span>
            </div>
            <div className="divide-y divide-slate-100">
              {data.top_profit_skus.map((it, idx) => (
                <div key={it.key} className="py-2 flex items-center justify-between gap-2 text-xs">
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="w-5 h-5 rounded-md bg-emerald-100 text-emerald-800 font-black text-[10px] inline-flex items-center justify-center shrink-0">
                        #{idx + 1}
                      </span>
                      <span className="font-mono font-bold text-slate-900 truncate">{it.sku}</span>
                    </div>
                    <p className="text-[11px] text-slate-500 truncate pl-6">
                      {it.qty_sold} pcs ({it.avg_daily_qty}/hr) · Stok {it.stock_qty} pcs (
                      {it.days_of_stock >= 999 ? 'Aman' : `${it.days_of_stock} hr`})
                    </p>
                  </div>
                  <div className="text-right shrink-0 tabular-nums">
                    <div className="font-black text-emerald-700">
                      +{formatRupiah(it.net_profit_after_ads)}
                    </div>
                    <div className="text-[10.5px] text-slate-500">
                      Margin {it.net_margin_pct}% · +{formatRupiah(it.profit_per_pcs)}/pcs
                    </div>
                  </div>
                </div>
              ))}
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-orange-200/80 p-4 space-y-2.5">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-extrabold uppercase tracking-wide text-orange-800 flex items-center gap-1.5">
                <AlertTriangle className="w-4 h-4 text-orange-600" />
                Top 5 SKU Perlu Evaluasi (Retur Tinggi / Margin Tipis)
              </h3>
              <span className="text-[11px] text-slate-400">Cek kualitas, size chart &amp; harga</span>
            </div>
            <div className="divide-y divide-slate-100">
              {data.top_return_risk_skus.length === 0 ? (
                <p className="py-6 text-center text-xs text-slate-400">
                  Belum ada SKU berisiko retur tinggi pada periode ini.
                </p>
              ) : (
                data.top_return_risk_skus.map((it) => (
                  <div key={it.key} className="py-2 flex items-center justify-between gap-2 text-xs">
                    <div className="min-w-0">
                      <span className="font-mono font-bold text-slate-900 block truncate">
                        {it.sku}
                      </span>
                      <p className="text-[11px] text-slate-500 truncate">
                        Terjual {it.qty_sold} pcs · Omzet {formatRupiah(it.omzet)}
                      </p>
                    </div>
                    <div className="text-right shrink-0 tabular-nums">
                      <div className="font-bold text-orange-700">
                        Retur {it.return_qty} pcs ({it.return_rate_pct}%)
                      </div>
                      <div
                        className={`text-[10.5px] font-semibold ${
                          it.net_margin_pct < 8 ? 'text-rose-600' : 'text-slate-500'
                        }`}
                      >
                        Margin {it.net_margin_pct}% · {formatRupiah(it.net_profit_after_ads)}
                      </div>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* Main SKU Profitability & Forecast Table */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5 text-xs">
            {(
              [
                { k: 'sold', l: `Terjual (${sm?.total_skus_sold ?? 0})` },
                { k: 'star', l: `🔥 Mesin Uang (${sm?.star_skus_count ?? 0})` },
                { k: 'high_return', l: `⚠️ Rawan Retur (${sm?.high_return_skus_count ?? 0})` },
                { k: 'urgent_po', l: `📦 Urgent PO (${sm?.urgent_po_skus_count ?? 0})` },
                { k: 'thin_margin', l: `📉 Margin Tipis (${sm?.thin_margin_skus_count ?? 0})` },
                { k: 'missing_hpp', l: `❗ HPP Rp 0 (${sm?.missing_hpp_sold_count ?? 0})` },
                { k: 'slow_moving', l: '🐌 Slow Moving' },
                { k: 'all', l: 'Semua' },
              ] as const
            ).map((chip) => (
              <button
                key={chip.k}
                type="button"
                onClick={() => {
                  setFilterTag(chip.k);
                  setPage(1);
                }}
                className={`px-2.5 py-1 rounded-lg border font-semibold transition-colors ${
                  filterTag === chip.k
                    ? 'bg-slate-900 text-white border-slate-900'
                    : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                }`}
              >
                {chip.l}
              </button>
            ))}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <div className="relative">
              <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                type="text"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setPage(1);
                }}
                placeholder="Cari SKU / nama produk / warna..."
                className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs w-56"
              />
            </div>

            <div className="inline-flex items-center gap-1 text-xs">
              <ArrowUpDown className="w-3.5 h-3.5 text-slate-400" />
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as typeof sortBy)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700"
              >
                <option value="profit">Urut: Laba Bersih Tertinggi</option>
                <option value="omzet">Urut: Omzet Tertinggi</option>
                <option value="qty">Urut: Terlaris (Pcs)</option>
                <option value="days_of_stock">Urut: Paling Cepat Habis</option>
                <option value="return_rate">Urut: Retur Tertinggi</option>
                <option value="margin">Urut: Margin % Tertinggi</option>
              </select>
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-xs text-left tabular-nums">
            <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
              <tr>
                <th className="px-3.5 py-2.5">SKU &amp; Produk</th>
                <th className="px-3 py-2.5 text-right">Terjual / Kec.</th>
                <th className="px-3 py-2.5 text-right">Omzet</th>
                <th className="px-3 py-2.5 text-right">Potongan + Ads</th>
                <th className="px-3 py-2.5 text-right">HPP</th>
                <th className="px-3 py-2.5 text-right">Laba Bersih &amp; Margin</th>
                <th className="px-3 py-2.5 text-right">Retur</th>
                <th className="px-3 py-2.5 text-right">Stok &amp; Prediksi Habis</th>
                <th className="px-3 py-2.5 text-right">Aksi PO</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading && !data ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400">
                    Menghitung profitabilitas &amp; prediksi stok per SKU...
                  </td>
                </tr>
              ) : pagedItems.length === 0 ? (
                <tr>
                  <td colSpan={9} className="py-12 text-center text-slate-400">
                    <Package className="w-8 h-8 mx-auto mb-2 opacity-40" />
                    Tidak ada SKU pada filter ini.
                  </td>
                </tr>
              ) : (
                pagedItems.map((it) => (
                  <tr key={it.key} className="hover:bg-slate-50/70">
                    <td className="px-3.5 py-2.5 max-w-[230px]">
                      <div className="font-mono font-bold text-slate-900 truncate">{it.sku}</div>
                      <div className="text-[11px] text-slate-500 truncate">{it.product_name}</div>
                      <div className="flex flex-wrap gap-1 mt-1">
                        {it.tags.includes('star') && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9.5px] font-bold">
                            🔥 Star
                          </span>
                        )}
                        {it.tags.includes('high_return') && (
                          <span className="px-1.5 py-0.5 rounded bg-orange-50 text-orange-800 border border-orange-200 text-[9.5px] font-bold">
                            ⚠️ Retur Tinggi
                          </span>
                        )}
                        {it.tags.includes('urgent_po') && (
                          <span className="px-1.5 py-0.5 rounded bg-amber-100 text-amber-900 border border-amber-300 text-[9.5px] font-bold">
                            📦 Urgent PO
                          </span>
                        )}
                        {it.tags.includes('missing_hpp') && (
                          <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[9.5px] font-bold">
                            ❗ HPP Rp 0
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="font-bold text-slate-900">{it.qty_sold} pcs</div>
                      <div className="text-[10.5px] text-slate-400">{it.avg_daily_qty}/hari</div>
                    </td>
                    <td className="px-3 py-2.5 text-right font-semibold text-slate-900">
                      {formatRupiah(it.omzet)}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="text-amber-700 font-semibold">
                        -{formatRupiah(it.marketplace_fees)}
                      </div>
                      <div className="text-[10.5px] text-fuchsia-700">
                        Ads -{formatRupiah(it.ads_cost)}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right text-slate-600">
                      <div>{formatRupiah(it.total_hpp)}</div>
                      <div className="text-[10px] text-slate-400">
                        @{formatRupiah(it.hpp_unit)}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <span
                        className={`inline-block px-2 py-0.5 rounded-lg font-extrabold ${
                          it.net_profit_after_ads >= 0
                            ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                            : 'bg-rose-50 text-rose-700 border border-rose-200'
                        }`}
                      >
                        {it.net_profit_after_ads >= 0 ? '+' : ''}
                        {formatRupiah(it.net_profit_after_ads)} ({it.net_margin_pct}%)
                      </span>
                      <div className="text-[10px] text-slate-400 mt-0.5">
                        {it.profit_per_pcs >= 0 ? '+' : ''}
                        {formatRupiah(it.profit_per_pcs)}/pcs
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      {it.return_qty > 0 ? (
                        <>
                          <div className="font-bold text-orange-700">
                            {it.return_qty} pcs ({it.return_rate_pct}%)
                          </div>
                          <div className="text-[10px] text-slate-400">
                            {formatRupiah(it.return_value)}
                          </div>
                        </>
                      ) : (
                        <span className="text-slate-300">0%</span>
                      )}
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <div className="font-bold text-slate-900">
                        {it.stock_qty.toLocaleString('id-ID')} pcs
                      </div>
                      <div
                        className={`text-[10.5px] font-bold ${
                          it.days_of_stock <= 7
                            ? 'text-rose-600'
                            : it.days_of_stock <= 14
                              ? 'text-amber-700'
                              : 'text-emerald-700'
                        }`}
                      >
                        {it.days_of_stock >= 999
                          ? 'Stok Aman'
                          : it.days_of_stock === 0
                            ? 'Habis!'
                            : `~${it.days_of_stock} hari lagi`}
                      </div>
                    </td>
                    <td className="px-3 py-2.5 text-right">
                      <Link
                        href={`/konveksi?po_sku=${encodeURIComponent(it.sku)}&po_qty=${it.suggested_po_qty || Math.max(24, Math.ceil(it.avg_daily_qty * 14 / 12) * 12)}`}
                        className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-bold transition-colors ${
                          it.suggested_po_qty > 0
                            ? 'bg-amber-600 hover:bg-amber-700 text-white shadow-2xs'
                            : 'bg-slate-100 hover:bg-slate-200 text-slate-700'
                        }`}
                        title="Buat PO Konveksi langsung terisi SKU & rekomendasi qty"
                      >
                        <Factory className="w-3 h-3" />
                        {it.suggested_po_qty > 0 ? `PO ${it.suggested_po_qty} pcs` : 'Buat PO'}
                      </Link>
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {filteredItems.length > 0 && (
          <div className="px-4 py-3 border-t border-slate-100">
            <TablePagination
              page={page}
              pageSize={pageSize}
              totalItems={filteredItems.length}
              onPageChange={setPage}
              onPageSizeChange={(n) => {
                setPageSize(n);
                setPage(1);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
