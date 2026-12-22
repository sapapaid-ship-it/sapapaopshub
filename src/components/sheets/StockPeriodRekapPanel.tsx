'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import TablePagination from '@/components/TablePagination';

interface RekapRow {
  variant_id: string;
  sku: string;
  product_name: string;
  size: string;
  color: string;
  masuk: number;
  keluar_shopee: number;
  keluar_tiktok: number;
  keluar_lazada: number;
  keluar_reseller: number;
  total_keluar: number;
  retur: number;
  selisih: number;
  stok_akhir: number;
  hpp: number;
  nilai_inventaris: number;
}

interface RekapResponse {
  ok: boolean;
  start_date: string;
  end_date: string;
  can_see_hpp: boolean;
  totals: {
    masuk: number;
    keluar_shopee: number;
    keluar_tiktok: number;
    keluar_lazada: number;
    keluar_reseller: number;
    total_keluar: number;
    retur: number;
    selisih: number;
    stok_akhir: number;
    nilai_inventaris: number;
  };
  rows: RekapRow[];
}

export default function StockPeriodRekapPanel() {
  const [month, setMonth] = useState(getTodayDateWIB().slice(0, 7));
  const [search, setSearch] = useState('');
  const [onlyActive, setOnlyActive] = useState(true);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<RekapResponse | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/stock/rekap-periode?month=${encodeURIComponent(month)}`,
        { cache: 'no-store' }
      );
      const json = (await res.json()) as RekapResponse;
      if (json.ok) setData(json);
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.rows ?? []).filter((r) => {
      if (onlyActive && r.masuk === 0 && r.total_keluar === 0 && r.retur === 0) return false;
      if (!q) return true;
      return (
        r.sku.toLowerCase().includes(q) ||
        r.product_name.toLowerCase().includes(q) ||
        r.color.toLowerCase().includes(q)
      );
    });
  }, [data, search, onlyActive]);

  const paged =
    pageSize > 0 ? filtered.slice((page - 1) * pageSize, page * pageSize) : filtered;

  async function handleExport() {
    if (!data) return;
    const XLSX = await import('xlsx');
    const rows = filtered.map((r) => ({
      SKU: r.sku,
      'Nama Barang': r.product_name,
      Ukuran: r.size,
      Warna: r.color,
      Masuk: r.masuk,
      'Keluar Shopee': r.keluar_shopee,
      'Keluar TikTok': r.keluar_tiktok,
      'Keluar Lazada': r.keluar_lazada,
      'Keluar Reseller': r.keluar_reseller,
      'Total Keluar': r.total_keluar,
      Retur: r.retur,
      'Selisih (Masuk-Keluar+Retur)': r.selisih,
      'Stok Akhir': r.stok_akhir,
      ...(data.can_see_hpp ? { HPP: r.hpp, 'Nilai Inventaris': r.nilai_inventaris } : {}),
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), `Rekap ${month}`);
    XLSX.writeFile(wb, `Rekap_Periode_Stok_${month}.xlsx`);
  }

  return (
    <div className="space-y-4">
      <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs font-mono bg-[#FAF9F7]"
          />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Cari SKU / Produk..."
            className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs w-56"
          />
          <label className="inline-flex items-center gap-1.5 text-xs text-[#524F48] cursor-pointer">
            <input
              type="checkbox"
              checked={onlyActive}
              onChange={(e) => setOnlyActive(e.target.checked)}
            />
            Hanya SKU Bermutasi
          </label>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="p-2 rounded-xl border border-[#E6E3DC] hover:bg-[#F4F2ED]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={handleExport}
            disabled={!data}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800"
          >
            <Download className="w-3.5 h-3.5" />
            Export Rekap Periode
          </button>
        </div>
      </div>

      {data && (
        <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
          {[
            { label: 'Total Masuk', val: `+${data.totals.masuk.toLocaleString('id-ID')}`, cls: 'text-emerald-700' },
            { label: 'Total Keluar', val: `-${data.totals.total_keluar.toLocaleString('id-ID')}`, cls: 'text-rose-700' },
            { label: 'Total Retur', val: `+${data.totals.retur.toLocaleString('id-ID')}`, cls: 'text-amber-700' },
            { label: 'Selisih Periode', val: data.totals.selisih.toLocaleString('id-ID'), cls: 'text-[#141413]' },
            { label: 'Total Stok Akhir', val: `${data.totals.stok_akhir.toLocaleString('id-ID')} pcs`, cls: 'text-[#141413]' },
            ...(data.can_see_hpp
              ? [{ label: 'Nilai Inventaris (HPP)', val: formatRupiah(data.totals.nilai_inventaris), cls: 'text-emerald-800' }]
              : []),
          ].map((c) => (
            <div key={c.label} className="bg-white rounded-2xl border border-[#E6E3DC] p-3.5">
              <p className="text-[10px] font-semibold uppercase text-[#6B675E]">{c.label}</p>
              <p className={`text-lg font-bold font-mono tabular-nums mt-1 ${c.cls}`}>{c.val}</p>
            </div>
          ))}
        </div>
      )}

      <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-xs border-collapse">
            <thead>
              <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[10px] font-semibold uppercase text-[#6B675E]">
                <th className="py-2.5 px-3 text-left">SKU</th>
                <th className="py-2.5 px-3 text-left">Produk</th>
                <th className="py-2.5 px-2 text-right text-emerald-700">Masuk</th>
                <th className="py-2.5 px-2 text-right">Shopee</th>
                <th className="py-2.5 px-2 text-right">TikTok</th>
                <th className="py-2.5 px-2 text-right">Lazada</th>
                <th className="py-2.5 px-2 text-right">Reseller</th>
                <th className="py-2.5 px-2 text-right font-bold">Total Keluar</th>
                <th className="py-2.5 px-2 text-right text-amber-700">Retur</th>
                <th className="py-2.5 px-2 text-right">Selisih</th>
                <th className="py-2.5 px-3 text-right font-bold text-[#141413]">Stok Akhir</th>
                {data?.can_see_hpp && <th className="py-2.5 px-3 text-right">Nilai HPP</th>}
              </tr>
            </thead>
            <tbody className="divide-y divide-[#E6E3DC]">
              {paged.map((r) => (
                <tr key={r.variant_id} className="hover:bg-[#FAF9F7]">
                  <td className="py-2 px-3 font-mono font-bold text-[#141413]">{r.sku}</td>
                  <td className="py-2 px-3 text-[#524F48]">
                    {r.product_name} <span className="text-[10px] text-[#6B675E]">({r.size}/{r.color})</span>
                  </td>
                  <td className="py-2 px-2 text-right font-mono tabular-nums text-emerald-700 font-semibold">
                    {r.masuk || '-'}
                  </td>
                  <td className="py-2 px-2 text-right font-mono tabular-nums">{r.keluar_shopee || '-'}</td>
                  <td className="py-2 px-2 text-right font-mono tabular-nums">{r.keluar_tiktok || '-'}</td>
                  <td className="py-2 px-2 text-right font-mono tabular-nums">{r.keluar_lazada || '-'}</td>
                  <td className="py-2 px-2 text-right font-mono tabular-nums">{r.keluar_reseller || '-'}</td>
                  <td className="py-2 px-2 text-right font-mono tabular-nums font-bold text-rose-700">
                    {r.total_keluar || '-'}
                  </td>
                  <td className="py-2 px-2 text-right font-mono tabular-nums text-amber-700">
                    {r.retur || '-'}
                  </td>
                  <td
                    className={`py-2 px-2 text-right font-mono tabular-nums font-semibold ${
                      r.selisih >= 0 ? 'text-emerald-700' : 'text-rose-600'
                    }`}
                  >
                    {r.selisih > 0 ? `+${r.selisih}` : r.selisih}
                  </td>
                  <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-[#141413]">
                    {r.stok_akhir}
                  </td>
                  {data?.can_see_hpp && (
                    <td className="py-2 px-3 text-right font-mono tabular-nums text-[#524F48]">
                      {formatRupiah(r.nilai_inventaris)}
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {filtered.length > 0 && (
          <TablePagination
            page={page}
            pageSize={pageSize}
            totalItems={filtered.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            itemLabel="SKU"
          />
        )}
      </div>
    </div>
  );
}
