'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  CheckCircle2,
  AlertCircle,
  Download,
  Factory,
  RefreshCw,
  Search,
  Sparkles,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import { getClientCache, setClientCache } from '@/lib/client-cache';
import TablePagination from '@/components/TablePagination';
import type { RestockPlanRow } from '@/app/api/stock/restock/route';

export default function SmartRestockTab() {
  const [windowDays, setWindowDays] = useState(14);
  const [coverDays, setCoverDays] = useState(21);
  const [leadDays, setLeadDays] = useState(7);
  const [rows, setRows] = useState<RestockPlanRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [urgencyFilter, setUrgencyFilter] = useState<string>('actionable');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  // Selection & Draft PO Konveksi
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [customQty, setCustomQty] = useState<Record<string, number>>({});
  const [supplierName, setSupplierName] = useState('Konveksi Utama');
  const [dueDate, setDueDate] = useState('');
  const [poNotes, setPoNotes] = useState('');
  const [creatingPo, setCreatingPo] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
    poNumber?: string;
  } | null>(null);

  async function loadRestock(w = windowDays, c = coverDays, l = leadDays) {
    const qs = `window_days=${w}&cover_days=${c}&lead_days=${l}`;
    const cacheKey = `restock:${qs}`;
    const cached = getClientCache<RestockPlanRow[]>(cacheKey, 90_000);
    if (cached) {
      setRows(cached);
      setLoading(false);
    } else {
      setLoading(true);
    }

    try {
      const res = await fetch(`/api/stock/restock?${qs}`, { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setRows(json.rows ?? []);
        setClientCache(cacheKey, json.rows ?? []);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadRestock(windowDays, coverDays, leadDays);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [windowDays, coverDays, leadDays]);

  const kritisCount = rows.filter((r) => r.urgency === 'kritis').length;
  const segeraCount = rows.filter((r) => r.urgency === 'segera').length;
  const deadStockRows = rows.filter(
    (r) => r.stock_qty > 0 && r.sold_in_window === 0
  );
  const deadStockQty = deadStockRows.reduce((s, r) => s + r.stock_qty, 0);
  const deadStockValue = deadStockRows.reduce(
    (s, r) => s + r.stock_qty * r.hpp,
    0
  );
  const totalRecQty = rows.reduce((s, r) => s + r.recommended_po_qty, 0);
  const totalRecCost = rows.reduce((s, r) => s + r.estimated_po_cost, 0);

  const filtered = rows.filter((r) => {
    if (urgencyFilter === 'actionable') {
      if (r.urgency !== 'kritis' && r.urgency !== 'segera' && r.recommended_po_qty <= 0) {
        return false;
      }
    } else if (urgencyFilter === 'dead_stock') {
      if (!(r.stock_qty > 0 && r.sold_in_window === 0)) return false;
    } else if (urgencyFilter !== 'all' && r.urgency !== urgencyFilter) {
      return false;
    }
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      r.sku.toLowerCase().includes(q) ||
      r.product_name.toLowerCase().includes(q) ||
      r.color.toLowerCase().includes(q) ||
      r.category.toLowerCase().includes(q)
    );
  });

  const pagedRows =
    pageSize > 0
      ? filtered.slice(
          (Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize))) - 1) *
            pageSize,
          Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize))) * pageSize
        )
      : filtered;

  function getQtyForRow(r: RestockPlanRow): number {
    return customQty[r.variant_id] !== undefined
      ? customQty[r.variant_id]
      : Math.max(r.recommended_po_qty, 10);
  }

  function selectAllUrgent() {
    const next = new Set<string>();
    for (const r of rows) {
      if ((r.urgency === 'kritis' || r.urgency === 'segera') && r.recommended_po_qty > 0) {
        next.add(r.variant_id);
      }
    }
    setSelectedIds(next);
  }

  const selectedList = rows.filter((r) => selectedIds.has(r.variant_id));
  const selectedTotalQty = selectedList.reduce((s, r) => s + getQtyForRow(r), 0);
  const selectedTotalCost = selectedList.reduce(
    (s, r) => s + getQtyForRow(r) * r.hpp,
    0
  );

  async function handleCreateDraftPo(e: React.FormEvent) {
    e.preventDefault();
    if (selectedList.length === 0) return;
    setCreatingPo(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/stock/restock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          supplier_name: supplierName,
          due_date: dueDate || undefined,
          notes: poNotes || undefined,
          items: selectedList.map((r) => ({
            variant_id: r.variant_id,
            sku: r.sku,
            product_name: r.product_name,
            color: r.color,
            size: r.size,
            qty: getQtyForRow(r),
            unit_cost: r.hpp,
          })),
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({
          type: 'success',
          text: json.message,
          poNumber: json.po_number,
        });
        setSelectedIds(new Set());
        setPoNotes('');
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal membuat Draft PO.' });
      }
    } finally {
      setCreatingPo(false);
    }
  }

  async function handleExportExcel() {
    const XLSX = await import('xlsx');
    const data = filtered.map((r) => ({
      Urgensi: r.urgency.toUpperCase(),
      SKU: r.sku,
      'Nama Produk': r.product_name,
      Warna: r.color,
      Ukuran: r.size,
      'Sisa Stok': r.stock_qty,
      [`Terjual (${windowDays} hr)`]: r.sold_in_window,
      'Jual / Hari': r.daily_velocity,
      'Stok Cukup (Hari)': r.days_of_stock ?? '-',
      'Saran Order PO (Pcs)': getQtyForRow(r),
      HPP: r.hpp,
      'Est. Modal PO': getQtyForRow(r) * r.hpp,
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Rekomendasi Restock');
    XLSX.writeFile(
      wb,
      `SAPAPA-Smart-Restock-${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  }

  return (
    <div className="space-y-5">
      {/* Parameter Hitung Kecepatan Jual */}
      <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
            <Sparkles className="w-4 h-4 text-indigo-600" />
            Smart Restock &amp; Rekomendasi PO Konveksi
          </h2>
          <p className="text-xs text-slate-500">
            Menghitung sisa hari stok (*Days of Stock*) berdasarkan kecepatan penjualan per SKU lalu langsung buat Draft PO ke Konveksi.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 text-xs">
          <label className="flex items-center gap-1.5 font-semibold text-slate-600">
            Basis Jual:
            <select
              value={windowDays}
              onChange={(e) => setWindowDays(Number(e.target.value))}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-800"
            >
              <option value={7}>7 Hari Terakhir</option>
              <option value={14}>14 Hari Terakhir</option>
              <option value={30}>30 Hari Terakhir</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 font-semibold text-slate-600">
            Target Stok Aman:
            <select
              value={coverDays}
              onChange={(e) => setCoverDays(Number(e.target.value))}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-slate-800"
            >
              <option value={14}>14 Hari</option>
              <option value={21}>21 Hari</option>
              <option value={30}>30 Hari</option>
              <option value={45}>45 Hari</option>
            </select>
          </label>
          <label className="flex items-center gap-1.5 font-semibold text-slate-600">
            Lead Time:
            <input
              type="number"
              min={1}
              max={30}
              value={leadDays}
              onChange={(e) => setLeadDays(Math.max(1, Number(e.target.value)))}
              className="w-14 px-2 py-1.5 rounded-xl border border-slate-200 bg-white text-center font-bold"
            />
            <span>hr</span>
          </label>
          <button
            type="button"
            onClick={() => loadRestock(windowDays, coverDays, leadDays)}
            disabled={loading}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-100 text-slate-700 font-semibold hover:bg-slate-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Hitung Ulang
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-emerald-600 text-white font-semibold hover:bg-emerald-700"
          >
            <Download className="w-3.5 h-3.5" />
            Export Excel
          </button>
        </div>
      </div>

      {/* KPI Ringkas + Dead Stock (Stok Mati) */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white rounded-2xl p-4 border border-rose-200 shadow-xs">
          <div className="text-[11px] font-bold text-rose-700">SKU Kritis (≤ {leadDays} Hari)</div>
          <div className="text-2xl font-bold text-rose-700 mt-1">{kritisCount}</div>
          <div className="text-[11px] text-slate-500">Risiko sold out sebelum konveksi jadi</div>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-amber-200 shadow-xs">
          <div className="text-[11px] font-bold text-amber-800">SKU Perlu Segera PO</div>
          <div className="text-2xl font-bold text-amber-700 mt-1">{segeraCount}</div>
          <div className="text-[11px] text-slate-500">Stok di bawah target {coverDays} hari</div>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
          <div className="text-[11px] font-semibold text-slate-500">Total Rekomendasi PO</div>
          <div className="text-2xl font-bold text-slate-900 mt-1">
            {totalRecQty.toLocaleString('id-ID')}{' '}
            <span className="text-xs font-medium text-slate-500">pcs</span>
          </div>
          <div className="text-[11px] text-slate-500">Untuk menjaga stok {coverDays} hari</div>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-indigo-200 shadow-xs">
          <div className="text-[11px] font-semibold text-indigo-700">Estimasi Modal PO (HPP)</div>
          <div className="text-xl font-bold text-indigo-900 mt-1">
            {formatRupiah(totalRecCost)}
          </div>
          <button
            type="button"
            onClick={selectAllUrgent}
            className="text-[11px] font-bold text-indigo-600 hover:underline mt-0.5"
          >
            + Pilih semua Kritis &amp; Segera ({kritisCount + segeraCount})
          </button>
        </div>
        <button
          type="button"
          onClick={() => {
            setUrgencyFilter(urgencyFilter === 'dead_stock' ? 'actionable' : 'dead_stock');
            setPage(1);
          }}
          className={`rounded-2xl p-4 border text-left transition-colors duration-150 tabular-nums ${
            urgencyFilter === 'dead_stock'
              ? 'bg-slate-900 text-white border-slate-900 ring-2 ring-slate-400'
              : 'bg-white border-slate-300 hover:border-slate-500'
          }`}
        >
          <div
            className={`text-[11px] font-bold ${
              urgencyFilter === 'dead_stock' ? 'text-amber-300' : 'text-slate-700'
            }`}
          >
            Dead Stock ({windowDays} hr = 0 Jual)
          </div>
          <div className="text-xl font-bold mt-1">
            {deadStockRows.length} SKU{' '}
            <span className="text-xs font-medium opacity-75">({deadStockQty} pcs)</span>
          </div>
          <div
            className={`text-[11px] font-semibold mt-0.5 ${
              urgencyFilter === 'dead_stock' ? 'text-rose-300' : 'text-rose-700'
            }`}
          >
            Modal macet: {formatRupiah(deadStockValue)}
          </div>
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex flex-wrap items-center justify-between gap-2 text-sm font-medium ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <div className="flex items-center gap-2">
            {feedback.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0" />
            )}
            <span>{feedback.text}</span>
          </div>
          {feedback.poNumber && (
            <Link
              href="/konveksi"
              className="px-3 py-1 rounded-lg bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700"
            >
              Buka di Menu Konveksi →
            </Link>
          )}
        </div>
      )}

      {/* Panel Buat Draft PO Konveksi (muncul saat ada SKU dicentang) */}
      {selectedList.length > 0 && (
        <form
          onSubmit={handleCreateDraftPo}
          className="bg-indigo-50/90 rounded-2xl p-4 border-2 border-indigo-300 space-y-3"
        >
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="text-sm font-bold text-indigo-950 flex items-center gap-2">
              <Factory className="w-4 h-4 text-indigo-600" />
              Buat Draft PO Konveksi ({selectedList.length} SKU • {selectedTotalQty} pcs • Est.{' '}
              {formatRupiah(selectedTotalCost)})
            </div>
            <button
              type="button"
              onClick={() => setSelectedIds(new Set())}
              className="text-xs font-semibold text-indigo-700 hover:underline"
            >
              Batal Pilih
            </button>
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-4 gap-2.5">
            <input
              required
              value={supplierName}
              onChange={(e) => setSupplierName(e.target.value)}
              placeholder="Nama Konveksi / Supplier *"
              className="px-3 py-2 rounded-xl border border-indigo-200 bg-white text-xs font-semibold"
            />
            <input
              type="date"
              value={dueDate}
              onChange={(e) => setDueDate(e.target.value)}
              className="px-3 py-2 rounded-xl border border-indigo-200 bg-white text-xs"
              title="Jatuh Tempo Pembayaran (opsional)"
            />
            <input
              value={poNotes}
              onChange={(e) => setPoNotes(e.target.value)}
              placeholder="Catatan PO (misal: Prioritas warna Navy & Cream)"
              className="px-3 py-2 rounded-xl border border-indigo-200 bg-white text-xs"
            />
            <button
              type="submit"
              disabled={creatingPo}
              className="px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60 shadow-xs"
            >
              {creatingPo ? 'Membuat Draft PO...' : '1-Klik Buat Draft PO Konveksi'}
            </button>
          </div>
        </form>
      )}

      {/* Tabel Restock Planner */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={urgencyFilter}
              onChange={(e) => {
                setUrgencyFilter(e.target.value);
                setPage(1);
              }}
              className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold bg-white"
            >
              <option value="actionable">Perlu Restock (Kritis &amp; Segera)</option>
              <option value="kritis">Hanya Kritis (≤ {leadDays} hr)</option>
              <option value="segera">Hanya Segera</option>
              <option value="dead_stock">Dead Stock / Stok Mati ({deadStockRows.length} SKU)</option>
              <option value="aman">Stok Aman</option>
              <option value="all">Semua SKU ({rows.length})</option>
            </select>
          </div>
          <div className="relative w-full sm:w-64">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari SKU, produk, warna..."
              className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th className="px-3 py-3 w-10 text-center">PO</th>
                <th className="px-4 py-3">SKU &amp; Varian</th>
                <th className="px-4 py-3 text-right">Terjual ({windowDays} hr)</th>
                <th className="px-4 py-3 text-right">Sisa Stok</th>
                <th className="px-4 py-3 text-center">Cukup (Hari)</th>
                <th className="px-4 py-3 text-right">Qty Order PO</th>
                <th className="px-4 py-3 text-right">Est. Modal (HPP)</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-xs text-slate-400">
                    Menghitung kecepatan penjualan &amp; rekomendasi restock...
                  </td>
                </tr>
              ) : pagedRows.length === 0 ? (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-xs text-slate-400">
                    Tidak ada SKU pada filter ini.
                  </td>
                </tr>
              ) : (
                pagedRows.map((r) => {
                  const isChecked = selectedIds.has(r.variant_id);
                  const qtyVal = getQtyForRow(r);
                  return (
                    <tr
                      key={r.variant_id}
                      className={
                        isChecked
                          ? 'bg-indigo-50/70'
                          : r.urgency === 'kritis'
                            ? 'bg-rose-50/40 hover:bg-rose-50/70'
                            : 'hover:bg-slate-50'
                      }
                    >
                      <td className="px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={isChecked}
                          onChange={() =>
                            setSelectedIds((prev) => {
                              const next = new Set(prev);
                              if (next.has(r.variant_id)) next.delete(r.variant_id);
                              else next.add(r.variant_id);
                              return next;
                            })
                          }
                          className="rounded border-slate-300 text-indigo-600 cursor-pointer"
                        />
                      </td>
                      <td className="px-4 py-3">
                        <div className="flex items-center gap-1.5">
                          <span className="font-mono text-xs font-bold text-indigo-700">
                            {r.sku}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                              r.urgency === 'kritis'
                                ? 'bg-rose-100 text-rose-700'
                                : r.urgency === 'segera'
                                  ? 'bg-amber-100 text-amber-800'
                                  : r.urgency === 'aman'
                                    ? 'bg-emerald-100 text-emerald-700'
                                    : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {r.urgency}
                          </span>
                        </div>
                        <div className="font-medium text-slate-900 text-xs mt-0.5">
                          {r.product_name}
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {r.color} / {r.size}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right">
                        <div className="font-bold text-slate-900">
                          {r.sold_in_window} pcs
                        </div>
                        <div className="text-[11px] text-slate-500">
                          {r.daily_velocity} pcs/hr
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-slate-800">
                        {r.stock_qty} pcs
                      </td>
                      <td className="px-4 py-3 text-center">
                        {r.days_of_stock !== null ? (
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-bold ${
                              r.days_of_stock <= leadDays
                                ? 'bg-rose-100 text-rose-700'
                                : r.days_of_stock <= coverDays * 0.7
                                  ? 'bg-amber-100 text-amber-800'
                                  : 'bg-emerald-50 text-emerald-700'
                            }`}
                          >
                            {r.days_of_stock <= leadDays && (
                              <AlertTriangle className="w-3 h-3" />
                            )}
                            {r.days_of_stock} hr
                          </span>
                        ) : (
                          <span className="text-xs text-slate-400">-</span>
                        )}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <input
                          type="number"
                          min={0}
                          value={qtyVal}
                          onChange={(e) => {
                            const val = Math.max(0, Math.round(Number(e.target.value)));
                            setCustomQty((prev) => ({ ...prev, [r.variant_id]: val }));
                          }}
                          className="w-20 px-2 py-1 rounded-lg border border-slate-300 text-xs font-bold text-right bg-white"
                        />
                      </td>
                      <td className="px-4 py-3 text-right text-xs font-semibold text-slate-700 whitespace-nowrap">
                        {formatRupiah(qtyVal * r.hpp)}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
        <TablePagination
          totalItems={filtered.length}
          page={page}
          pageSize={pageSize}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          itemLabel="SKU"
        />
      </div>
    </div>
  );
}
