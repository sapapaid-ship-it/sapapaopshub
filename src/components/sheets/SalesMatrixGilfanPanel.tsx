'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Calculator,
  CalendarRange,
  Download,
  RefreshCw,
  Tag,
} from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import TablePagination from '@/components/TablePagination';

interface MatrixRow {
  sku: string;
  product_name: string;
  size: string;
  color: string;
  hpp: number;
  harga_reseller: number;
  harga_jual_shopee: number;
  harga_jual_tiktok: number;
  harga_jual_lazada: number;
  harga_min_campaign: number;
  harga_live_sapapa: number;
  harga_final_fanna: number;
  stock_qty: number;
  m1: number;
  m2: number;
  m3: number;
  m4: number;
  total_qty: number;
  by_channel: { shopee: number; tiktok: number; lazada: number; reseller: number };
  daily_qty: Record<string, number>;
  actual_omzet: number;
}

interface MatrixResponse {
  ok: boolean;
  month: string;
  channel: string;
  days_in_month: number;
  catalog_health: {
    total_skus: number;
    missing_hpp: number;
    missing_shopee_price: number;
    missing_tiktok_price: number;
  };
  rows: MatrixRow[];
}

export default function SalesMatrixGilfanPanel() {
  const [subMode, setSubMode] = useState<'matrix' | 'harga_fix' | 'gilfan'>('matrix');
  const [month, setMonth] = useState(getTodayDateWIB().slice(0, 7));
  const [channel, setChannel] = useState('all');
  const [weekView, setWeekView] = useState<'bulanan' | '1' | '2' | '3' | '4'>('bulanan');
  const [search, setSearch] = useState('');
  const [onlySold, setOnlySold] = useState(true);
  const [onlyMissingPrice, setOnlyMissingPrice] = useState(false);

  // Pengaturan faktor Harga Fix (sesuai tab Pengaturan SAPAPA)
  const [campaignFactor, setCampaignFactor] = useState(97);
  const [liveFactor, setLiveFactor] = useState(93);
  const [fannaDiscount, setFannaDiscount] = useState(2000);

  // Parameter Simulasi DATA Gilfan (Bardgil)
  const [adminAffPct, setAdminAffPct] = useState(30);
  const [gilfanAdsCost, setGilfanAdsCost] = useState(10_000_000);
  const [gilfanOpsCost, setGilfanOpsCost] = useState(4_000_000);
  const [gilfanWeek, setGilfanWeek] = useState<'all' | 'm1' | 'm2' | 'm3' | 'm4'>('all');

  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<MatrixResponse | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/produk/matrix-gilfan?month=${encodeURIComponent(month)}&channel=${encodeURIComponent(channel)}`,
        { cache: 'no-store' }
      );
      const json = (await res.json()) as MatrixResponse;
      if (json.ok) setData(json);
    } finally {
      setLoading(false);
    }
  }, [month, channel]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const weekDates = useMemo(() => {
    if (!data || weekView === 'bulanan') return [];
    const w = Number(weekView);
    const startD = (w - 1) * 7 + 1;
    const endD = w === 4 ? data.days_in_month : Math.min(w * 7, data.days_in_month);
    const arr: string[] = [];
    for (let d = startD; d <= endD; d++) {
      arr.push(`${data.month}-${String(d).padStart(2, '0')}`);
    }
    return arr;
  }, [data, weekView]);

  const filteredRows = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.rows ?? []).filter((r) => {
      if (subMode === 'matrix' && onlySold && r.total_qty <= 0) return false;
      if (subMode === 'gilfan' && onlySold) {
        const gq = gilfanWeek === 'all' ? r.total_qty : r[gilfanWeek];
        if (gq <= 0) return false;
      }
      if (
        subMode === 'harga_fix' &&
        onlyMissingPrice &&
        r.hpp > 0 &&
        r.harga_jual_shopee > 0 &&
        r.harga_jual_tiktok > 0
      ) {
        return false;
      }
      if (!q) return true;
      return (
        r.sku.toLowerCase().includes(q) ||
        r.product_name.toLowerCase().includes(q) ||
        r.color.toLowerCase().includes(q)
      );
    });
  }, [data, search, subMode, onlySold, onlyMissingPrice, gilfanWeek]);

  const pagedRows =
    pageSize > 0
      ? filteredRows.slice((page - 1) * pageSize, page * pageSize)
      : filteredRows;

  // Ringkasan makro DATA Gilfan (persis rumus Bardgil)
  const gilfanSummary = useMemo(() => {
    let totalQty = 0;
    let totalModal = 0;
    let totalOmzet = 0;
    let totalEstPendapatan = 0;
    const keepRatio = Math.max(0, 100 - adminAffPct) / 100;

    for (const r of filteredRows) {
      const qty = gilfanWeek === 'all' ? r.total_qty : r[gilfanWeek];
      if (qty <= 0) continue;
      const price = r.harga_jual_tiktok || r.harga_jual_shopee || 0;
      const modal = r.hpp * qty;
      const omzet = price > 0 ? price * qty : r.actual_omzet;
      const est = Math.round(omzet * keepRatio - modal);
      totalQty += qty;
      totalModal += modal;
      totalOmzet += omzet;
      totalEstPendapatan += est;
    }

    const biayaAdminAff = Math.round((totalOmzet * adminAffPct) / 100);
    const penghasilanBersih =
      totalOmzet - totalModal - biayaAdminAff - gilfanAdsCost - gilfanOpsCost;

    return {
      totalQty,
      totalModal,
      totalOmzet,
      biayaAdminAff,
      totalEstPendapatan,
      penghasilanBersih,
      avgProfitPerPcs: totalQty > 0 ? Math.round(totalEstPendapatan / totalQty) : 0,
    };
  }, [filteredRows, gilfanWeek, adminAffPct, gilfanAdsCost, gilfanOpsCost]);

  async function handleExportExcel() {
    if (!data) return;
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    if (subMode === 'matrix') {
      const sheetRows = filteredRows.map((r, i) => {
        const obj: Record<string, string | number> = {
          No: i + 1,
          SKU: r.sku,
          'Nama Barang': r.product_name,
          Ukuran: r.size,
          Warna: r.color,
        };
        if (weekView === 'bulanan') {
          obj['Minggu ke 1'] = r.m1;
          obj['Minggu ke 2'] = r.m2;
          obj['Minggu ke 3'] = r.m3;
          obj['Minggu ke 4'] = r.m4;
          obj['Shopee'] = r.by_channel.shopee;
          obj['TikTok'] = r.by_channel.tiktok;
          obj['Lazada'] = r.by_channel.lazada;
          obj['Reseller'] = r.by_channel.reseller;
          obj['Total Bulan'] = r.total_qty;
        } else {
          let wSum = 0;
          for (const dt of weekDates) {
            const v = r.daily_qty[dt] || 0;
            obj[dt] = v;
            wSum += v;
          }
          obj['Jumlah Minggu'] = wSum;
        }
        return obj;
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetRows), 'Barang Keluar');
      XLSX.writeFile(wb, `Barang_Keluar_${channel}_${month}.xlsx`);
    } else if (subMode === 'harga_fix') {
      const sheetRows = filteredRows.map((r) => ({
        'SKU/Barcode': r.sku,
        'Nama Barang': r.product_name,
        Ukuran: r.size,
        Warna: r.color,
        'Harga Reseller': r.harga_reseller,
        HPP: r.hpp,
        'Harga Jual Shopee': r.harga_jual_shopee,
        'Harga Jual Tiktok': r.harga_jual_tiktok,
        [`Harga Min Campaign (${campaignFactor}%)`]: Math.round((r.harga_jual_tiktok * campaignFactor) / 100),
        [`Harga Live Sapapa (${liveFactor}%)`]: Math.round((r.harga_jual_shopee * liveFactor) / 100),
        'Harga Final Fanna': Math.max(0, r.harga_jual_shopee - fannaDiscount),
      }));
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetRows), 'Data Harga');
      XLSX.writeFile(wb, `Harga_Fix_SAPAPA_${month}.xlsx`);
    } else {
      const keepRatio = Math.max(0, 100 - adminAffPct) / 100;
      const sheetRows = filteredRows.map((r) => {
        const qty = gilfanWeek === 'all' ? r.total_qty : r[gilfanWeek];
        const price = r.harga_jual_tiktok || r.harga_jual_shopee || 0;
        const modal = r.hpp * qty;
        const omzet = price * qty;
        const est = Math.round(omzet * keepRatio - modal);
        return {
          SKU: r.sku,
          'Nama Barang': r.product_name,
          Ukuran: r.size,
          Warna: r.color,
          'Nilai (Profit/Pcs)': qty > 0 ? Math.round(est / qty) : 0,
          HPP: r.hpp,
          QTY: qty,
          Modal: modal,
          'Harga Jual': price,
          Omset: omzet,
          'Estimasi Pendapatan': est,
        };
      });
      XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheetRows), 'DATA Gilfan');
      XLSX.writeFile(wb, `DATA_Gilfan_${month}.xlsx`);
    }
  }

  return (
    <div className="space-y-4">
      {/* Alert Kesehatan Katalog (SKU Belum Ada HPP / Harga Jual) */}
      {data &&
        (data.catalog_health.missing_hpp > 0 ||
          data.catalog_health.missing_shopee_price > 0) && (
          <div className="rounded-2xl border border-amber-200 bg-amber-50 p-3.5 flex flex-wrap items-center justify-between gap-2 text-xs text-amber-950">
            <div className="flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0" />
              <span>
                <strong>Audit Katalog Master ({data.catalog_health.total_skus} SKU):</strong>{' '}
                <strong className="text-rose-700">{data.catalog_health.missing_hpp} SKU</strong> belum ada HPP ·{' '}
                <strong>{data.catalog_health.missing_shopee_price} SKU</strong> belum ada Harga Shopee ·{' '}
                <strong>{data.catalog_health.missing_tiktok_price} SKU</strong> belum ada Harga TikTok.
              </span>
            </div>
            <button
              type="button"
              onClick={() => {
                setSubMode('harga_fix');
                setOnlyMissingPrice(true);
                setPage(1);
              }}
              className="px-2.5 py-1 rounded-lg bg-amber-900 text-white text-[11px] font-semibold hover:bg-amber-950"
            >
              Lihat SKU Kosong
            </button>
          </div>
        )}

      {/* Sub-mode switcher + Controls */}
      <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="inline-flex rounded-xl border border-[#E6E3DC] bg-[#FAF9F7] p-1">
            {[
              { key: 'matrix', label: 'Barang Keluar (M1–M4 & Harian)', icon: CalendarRange },
              { key: 'harga_fix', label: 'Harga Fix (6 Tier SAPAPA)', icon: Tag },
              { key: 'gilfan', label: 'Kalkulator DATA Gilfan (Profit/Pcs)', icon: Calculator },
            ].map((item) => {
              const Icon = item.icon;
              return (
                <button
                  key={item.key}
                  type="button"
                  onClick={() => {
                    setSubMode(item.key as typeof subMode);
                    setPage(1);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                    subMode === item.key
                      ? 'bg-[#141413] text-white'
                      : 'text-[#524F48] hover:text-[#141413]'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {item.label}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs font-mono bg-[#FAF9F7]"
            />
            <select
              value={channel}
              onChange={(e) => setChannel(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs bg-white font-semibold"
            >
              <option value="all">Semua Marketplace</option>
              <option value="shopee">Shopee</option>
              <option value="tiktok">TikTok Shop</option>
              <option value="lazada">Lazada</option>
              <option value="reseller">Reseller</option>
            </select>
            <button
              type="button"
              onClick={loadData}
              disabled={loading}
              className="p-2 rounded-xl border border-[#E6E3DC] hover:bg-[#F4F2ED]"
              title="Muat ulang"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800"
            >
              <Download className="w-3.5 h-3.5" />
              Export Excel
            </button>
          </div>
        </div>

        {/* Filter Bar */}
        <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E6E3DC]">
          <div className="flex flex-wrap items-center gap-2">
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari SKU / Nama Barang / Warna..."
              className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs w-60"
            />
            {subMode === 'matrix' && (
              <>
                <select
                  value={weekView}
                  onChange={(e) => setWeekView(e.target.value as typeof weekView)}
                  className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs bg-white font-semibold"
                >
                  <option value="bulanan">Data Bulanan (Minggu 1–4)</option>
                  <option value="1">Minggu ke 1 (Tgl 1–7)</option>
                  <option value="2">Minggu ke 2 (Tgl 8–14)</option>
                  <option value="3">Minggu ke 3 (Tgl 15–21)</option>
                  <option value="4">Minggu ke 4 (Tgl 22–Akhir)</option>
                </select>
                <label className="inline-flex items-center gap-1.5 text-xs text-[#524F48] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={onlySold}
                    onChange={(e) => setOnlySold(e.target.checked)}
                  />
                  Hanya SKU Terjual (&gt;0)
                </label>
              </>
            )}
            {subMode === 'harga_fix' && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="text-[#6B675E]">Campaign %:</span>
                <input
                  type="number"
                  value={campaignFactor}
                  onChange={(e) => setCampaignFactor(Number(e.target.value || 97))}
                  className="w-14 px-2 py-1 rounded-lg border border-[#E6E3DC] font-mono text-center"
                />
                <span className="text-[#6B675E]">Live %:</span>
                <input
                  type="number"
                  value={liveFactor}
                  onChange={(e) => setLiveFactor(Number(e.target.value || 93))}
                  className="w-14 px-2 py-1 rounded-lg border border-[#E6E3DC] font-mono text-center"
                />
                <span className="text-[#6B675E]">Potongan Fanna:</span>
                <input
                  type="number"
                  value={fannaDiscount}
                  onChange={(e) => setFannaDiscount(Number(e.target.value || 2000))}
                  className="w-20 px-2 py-1 rounded-lg border border-[#E6E3DC] font-mono text-center"
                />
                <label className="inline-flex items-center gap-1.5 text-[#524F48] cursor-pointer ml-1">
                  <input
                    type="checkbox"
                    checked={onlyMissingPrice}
                    onChange={(e) => setOnlyMissingPrice(e.target.checked)}
                  />
                  Hanya HPP/Harga Kosong
                </label>
              </div>
            )}
            {subMode === 'gilfan' && (
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <select
                  value={gilfanWeek}
                  onChange={(e) => setGilfanWeek(e.target.value as typeof gilfanWeek)}
                  className="px-2.5 py-1.5 rounded-lg border border-[#E6E3DC] bg-white font-semibold"
                >
                  <option value="all">Total 1 Bulan</option>
                  <option value="m1">Minggu ke 1</option>
                  <option value="m2">Minggu ke 2</option>
                  <option value="m3">Minggu ke 3</option>
                  <option value="m4">Minggu ke 4</option>
                </select>
                <span className="text-[#6B675E]">Admin+Aff %:</span>
                <input
                  type="number"
                  value={adminAffPct}
                  onChange={(e) => setAdminAffPct(Number(e.target.value || 0))}
                  className="w-14 px-2 py-1 rounded-lg border border-[#E6E3DC] font-mono text-center"
                />
                <span className="text-[#6B675E]">Iklan:</span>
                <input
                  type="number"
                  value={gilfanAdsCost}
                  onChange={(e) => setGilfanAdsCost(Number(e.target.value || 0))}
                  className="w-28 px-2 py-1 rounded-lg border border-[#E6E3DC] font-mono"
                />
                <span className="text-[#6B675E]">Karyawan+Ops:</span>
                <input
                  type="number"
                  value={gilfanOpsCost}
                  onChange={(e) => setGilfanOpsCost(Number(e.target.value || 0))}
                  className="w-28 px-2 py-1 rounded-lg border border-[#E6E3DC] font-mono"
                />
              </div>
            )}
          </div>
          <span className="text-xs text-[#6B675E] font-mono">
            {filteredRows.length.toLocaleString('id-ID')} SKU
          </span>
        </div>
      </div>

      {/* KPI Makro DATA Gilfan */}
      {subMode === 'gilfan' && (
        <div className="grid grid-cols-2 lg:grid-cols-6 gap-3">
          {[
            { label: 'Total QTY', val: `${gilfanSummary.totalQty.toLocaleString('id-ID')} pcs`, cls: 'bg-white text-[#141413]' },
            { label: 'Total Omset', val: formatRupiah(gilfanSummary.totalOmzet), cls: 'bg-white text-[#141413]' },
            { label: 'Modal (HPP×QTY)', val: formatRupiah(gilfanSummary.totalModal), cls: 'bg-white text-[#141413]' },
            { label: `Admin & Aff (${adminAffPct}%)`, val: formatRupiah(gilfanSummary.biayaAdminAff), cls: 'bg-amber-50 text-amber-900 border-amber-200' },
            { label: 'Rata² Profit/Pcs (Nilai)', val: `${formatRupiah(gilfanSummary.avgProfitPerPcs)}/pcs`, cls: 'bg-emerald-50 text-emerald-900 border-emerald-200' },
            {
              label: 'Penghasilan Bersih (After Iklan+Ops)',
              val: formatRupiah(gilfanSummary.penghasilanBersih),
              cls:
                gilfanSummary.penghasilanBersih >= 0
                  ? 'bg-[#141413] text-emerald-300 border-[#141413]'
                  : 'bg-rose-700 text-white border-rose-700',
            },
          ].map((c) => (
            <div key={c.label} className={`rounded-2xl border border-[#E6E3DC] p-3.5 ${c.cls}`}>
              <p className="text-[10px] font-semibold uppercase opacity-75">{c.label}</p>
              <p className="text-base font-bold font-mono tabular-nums mt-1">{c.val}</p>
            </div>
          ))}
        </div>
      )}

      {/* TABEL UTAMA */}
      <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
        <div className="overflow-x-auto">
          {subMode === 'matrix' && (
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[10px] font-semibold uppercase text-[#6B675E]">
                  <th className="py-2.5 px-3 text-left">SKU</th>
                  <th className="py-2.5 px-3 text-left">Produk / Varian</th>
                  {weekView === 'bulanan' ? (
                    <>
                      <th className="py-2.5 px-2 text-right">M1</th>
                      <th className="py-2.5 px-2 text-right">M2</th>
                      <th className="py-2.5 px-2 text-right">M3</th>
                      <th className="py-2.5 px-2 text-right">M4</th>
                      <th className="py-2.5 px-2 text-right">Shopee</th>
                      <th className="py-2.5 px-2 text-right">TikTok</th>
                      <th className="py-2.5 px-2 text-right">Lazada</th>
                      <th className="py-2.5 px-3 text-right font-bold text-[#141413]">Total</th>
                    </>
                  ) : (
                    <>
                      {weekDates.map((d) => (
                        <th key={d} className="py-2.5 px-2 text-right font-mono">
                          {d.slice(5)}
                        </th>
                      ))}
                      <th className="py-2.5 px-3 text-right font-bold text-[#141413]">Jumlah</th>
                    </>
                  )}
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E6E3DC]">
                {pagedRows.map((r) => {
                  const weekTotal = weekDates.reduce((s, d) => s + (r.daily_qty[d] || 0), 0);
                  return (
                    <tr key={r.sku} className="hover:bg-[#FAF9F7]">
                      <td className="py-2 px-3 font-mono font-bold text-[#141413]">{r.sku}</td>
                      <td className="py-2 px-3 text-[#524F48]">
                        {r.product_name}{' '}
                        <span className="text-[10px] text-[#6B675E]">
                          ({r.size} / {r.color})
                        </span>
                      </td>
                      {weekView === 'bulanan' ? (
                        <>
                          <td className="py-2 px-2 text-right font-mono tabular-nums">{r.m1 || '-'}</td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums">{r.m2 || '-'}</td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums">{r.m3 || '-'}</td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums">{r.m4 || '-'}</td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums text-orange-700">
                            {r.by_channel.shopee || '-'}
                          </td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums text-[#141413]">
                            {r.by_channel.tiktok || '-'}
                          </td>
                          <td className="py-2 px-2 text-right font-mono tabular-nums text-indigo-700">
                            {r.by_channel.lazada || '-'}
                          </td>
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-emerald-700">
                            {r.total_qty}
                          </td>
                        </>
                      ) : (
                        <>
                          {weekDates.map((d) => (
                            <td key={d} className="py-2 px-2 text-right font-mono tabular-nums">
                              {r.daily_qty[d] || '-'}
                            </td>
                          ))}
                          <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-emerald-700">
                            {weekTotal}
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {subMode === 'harga_fix' && (
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[10px] font-semibold uppercase text-[#6B675E]">
                  <th className="py-2.5 px-3 text-left">SKU</th>
                  <th className="py-2.5 px-3 text-left">Produk</th>
                  <th className="py-2.5 px-2 text-right">HPP</th>
                  <th className="py-2.5 px-2 text-right">Reseller</th>
                  <th className="py-2.5 px-2 text-right">Shopee</th>
                  <th className="py-2.5 px-2 text-right">TikTok</th>
                  <th className="py-2.5 px-2 text-right text-indigo-700">
                    Min Campaign ({campaignFactor}%)
                  </th>
                  <th className="py-2.5 px-2 text-right text-emerald-700">
                    Live Sapapa ({liveFactor}%)
                  </th>
                  <th className="py-2.5 px-3 text-right text-amber-800">
                    Final Fanna (−{fannaDiscount})
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E6E3DC]">
                {pagedRows.map((r) => {
                  const minCamp = Math.round((r.harga_jual_tiktok * campaignFactor) / 100);
                  const liveSapapa = Math.round((r.harga_jual_shopee * liveFactor) / 100);
                  const finalFanna = Math.max(0, r.harga_jual_shopee - fannaDiscount);
                  return (
                    <tr key={r.sku} className="hover:bg-[#FAF9F7]">
                      <td className="py-2 px-3 font-mono font-bold text-[#141413]">{r.sku}</td>
                      <td className="py-2 px-3 text-[#524F48]">{r.product_name}</td>
                      <td
                        className={`py-2 px-2 text-right font-mono tabular-nums ${
                          r.hpp <= 0 ? 'text-rose-600 font-bold' : ''
                        }`}
                      >
                        {r.hpp > 0 ? formatRupiah(r.hpp) : 'KOSONG'}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums">
                        {r.harga_reseller > 0 ? formatRupiah(r.harga_reseller) : '-'}
                      </td>
                      <td
                        className={`py-2 px-2 text-right font-mono tabular-nums ${
                          r.harga_jual_shopee <= 0 ? 'text-rose-600 font-bold' : ''
                        }`}
                      >
                        {r.harga_jual_shopee > 0 ? formatRupiah(r.harga_jual_shopee) : 'KOSONG'}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums">
                        {r.harga_jual_tiktok > 0 ? formatRupiah(r.harga_jual_tiktok) : '-'}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-indigo-700">
                        {minCamp > 0 ? formatRupiah(minCamp) : '-'}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums font-semibold text-emerald-700">
                        {liveSapapa > 0 ? formatRupiah(liveSapapa) : '-'}
                      </td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-semibold text-amber-800">
                        {finalFanna > 0 ? formatRupiah(finalFanna) : '-'}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}

          {subMode === 'gilfan' && (
            <table className="w-full text-xs border-collapse">
              <thead>
                <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[10px] font-semibold uppercase text-[#6B675E]">
                  <th className="py-2.5 px-3 text-left">SKU</th>
                  <th className="py-2.5 px-3 text-left">Produk</th>
                  <th className="py-2.5 px-2 text-right text-emerald-700">Nilai (Profit/Pcs)</th>
                  <th className="py-2.5 px-2 text-right">HPP</th>
                  <th className="py-2.5 px-2 text-right">QTY</th>
                  <th className="py-2.5 px-2 text-right">Modal</th>
                  <th className="py-2.5 px-2 text-right">Harga Jual</th>
                  <th className="py-2.5 px-2 text-right">Omset</th>
                  <th className="py-2.5 px-3 text-right font-bold text-[#141413]">
                    Estimasi Pendapatan
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E6E3DC]">
                {pagedRows.map((r) => {
                  const qty = gilfanWeek === 'all' ? r.total_qty : r[gilfanWeek];
                  const price = r.harga_jual_tiktok || r.harga_jual_shopee || 0;
                  const modal = r.hpp * qty;
                  const omzet = price > 0 ? price * qty : r.actual_omzet;
                  const keepRatio = Math.max(0, 100 - adminAffPct) / 100;
                  const est = Math.round(omzet * keepRatio - modal);
                  const nilaiPerPcs = qty > 0 ? Math.round(est / qty) : 0;
                  return (
                    <tr key={r.sku} className="hover:bg-[#FAF9F7]">
                      <td className="py-2 px-3 font-mono font-bold text-[#141413]">{r.sku}</td>
                      <td className="py-2 px-3 text-[#524F48]">{r.product_name}</td>
                      <td
                        className={`py-2 px-2 text-right font-mono tabular-nums font-bold ${
                          nilaiPerPcs >= 0 ? 'text-emerald-700' : 'text-rose-600'
                        }`}
                      >
                        {qty > 0 ? formatRupiah(nilaiPerPcs) : '-'}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums">
                        {formatRupiah(r.hpp)}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums font-bold">{qty}</td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums">
                        {formatRupiah(modal)}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums">
                        {formatRupiah(price)}
                      </td>
                      <td className="py-2 px-2 text-right font-mono tabular-nums">
                        {formatRupiah(omzet)}
                      </td>
                      <td
                        className={`py-2 px-3 text-right font-mono tabular-nums font-bold ${
                          est >= 0 ? 'text-[#141413]' : 'text-rose-600'
                        }`}
                      >
                        {formatRupiah(est)}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        {filteredRows.length > 0 && (
          <TablePagination
            page={page}
            pageSize={pageSize}
            totalItems={filteredRows.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            itemLabel="SKU"
          />
        )}
      </div>
    </div>
  );
}
