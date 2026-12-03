'use client';

import { useEffect, useRef, useState } from 'react';
import {
  ClipboardCheck,
  CheckCircle2,
  AlertCircle,
  Download,
  UploadCloud,
  Search,
  Save,
  Check,
  ChevronDown,
  ChevronRight,
} from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import TablePagination from '@/components/TablePagination';
import type { ProductVariantWithProduct } from '@/lib/types';

interface OpnameHistoryItem {
  id: string;
  sku: string;
  product_name: string;
  system_qty: number;
  physical_qty: number;
  diff_qty: number;
  unit_hpp: number;
  diff_value: number;
  reason: string | null;
}

interface OpnameHistoryRow {
  id: string;
  opname_no: string;
  opname_date: string;
  status: 'draft' | 'applied';
  total_skus: number;
  total_diff_qty: number;
  total_diff_value: number;
  notes: string | null;
  created_by: string | null;
  applied_by: string | null;
  applied_at: string | null;
  stock_opname_items?: OpnameHistoryItem[];
}

interface Props {
  variants: ProductVariantWithProduct[];
  isOwner: boolean;
  onStockUpdated: () => void;
}

export default function StockOpnameTab({
  variants,
  isOwner,
  onStockUpdated,
}: Props) {
  const excelInputRef = useRef<HTMLInputElement>(null);
  const [opnameDate, setOpnameDate] = useState(getTodayDateWIB());
  const [opnameNotes, setOpnameNotes] = useState('');
  const [search, setSearch] = useState('');
  const [filterProduct, setFilterProduct] = useState('all');
  const [onlyDiff, setOnlyDiff] = useState(false);
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  // Map variant_id -> physical_qty yang diinput user (kosong = belum dihitung)
  const [physicalMap, setPhysicalMap] = useState<Record<string, string>>({});
  const [reasonMap, setReasonMap] = useState<Record<string, string>>({});
  const [saving, setSaving] = useState(false);
  const [history, setHistory] = useState<OpnameHistoryRow[]>([]);
  const [expandedOpId, setExpandedOpId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  async function loadHistory() {
    try {
      const res = await fetch('/api/stock/opname', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) setHistory(json.opnames ?? []);
    } catch {
      // Abaikan
    }
  }

  useEffect(() => {
    loadHistory();
  }, []);

  const productNames = Array.from(
    new Set(variants.map((v) => v.product_name).filter(Boolean))
  ).sort((a, b) => a.localeCompare(b, 'id'));

  const countedVariants = variants.filter((v) => {
    const raw = physicalMap[v.id];
    return raw !== undefined && raw.trim() !== '' && Number.isFinite(Number(raw));
  });

  const diffSummary = countedVariants.reduce(
    (acc, v) => {
      const phy = Math.max(0, Math.round(Number(physicalMap[v.id])));
      const diff = phy - v.stock_qty;
      acc.counted += 1;
      if (diff !== 0) acc.withDiff += 1;
      acc.totalDiffQty += diff;
      acc.totalDiffVal += diff * v.hpp;
      return acc;
    },
    { counted: 0, withDiff: 0, totalDiffQty: 0, totalDiffVal: 0 }
  );

  const filtered = variants.filter((v) => {
    if (filterProduct !== 'all' && v.product_name !== filterProduct) return false;
    if (onlyDiff) {
      const raw = physicalMap[v.id];
      if (raw === undefined || raw.trim() === '') return false;
      if (Math.round(Number(raw)) === v.stock_qty) return false;
    }
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      v.sku.toLowerCase().includes(q) ||
      v.product_name.toLowerCase().includes(q) ||
      v.color.toLowerCase().includes(q)
    );
  });

  const paged =
    pageSize > 0
      ? filtered.slice(
          (Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize))) - 1) *
            pageSize,
          Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize))) * pageSize
        )
      : filtered;

  async function handleDownloadTemplate() {
    const XLSX = await import('xlsx');
    const data = filtered.map((v) => ({
      SKU: v.sku,
      'Nama Produk': v.product_name,
      Warna: v.color,
      Ukuran: v.size,
      'Stok Sistem': v.stock_qty,
      'Stok Fisik': physicalMap[v.id] ?? v.stock_qty,
      Catatan: reasonMap[v.id] ?? '',
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Template Opname');
    XLSX.writeFile(wb, `SAPAPA-Template-Opname-${opnameDate}.xlsx`);
  }

  async function handleImportExcel(file: File) {
    setFeedback(null);
    try {
      const [buf, XLSX] = await Promise.all([file.arrayBuffer(), import('xlsx')]);
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });

      const bySku = new Map(variants.map((v) => [v.sku.toUpperCase(), v]));
      const nextPhy = { ...physicalMap };
      const nextReason = { ...reasonMap };
      let matched = 0;

      for (const r of rows) {
        const skuKey = Object.keys(r).find((k) => k.toLowerCase().includes('sku'));
        const phyKey = Object.keys(r).find(
          (k) =>
            k.toLowerCase().includes('fisik') || k.toLowerCase().includes('physical')
        );
        const noteKey = Object.keys(r).find(
          (k) => k.toLowerCase().includes('catatan') || k.toLowerCase().includes('alasan')
        );
        if (!skuKey || !phyKey) continue;
        const skuVal = String(r[skuKey] ?? '').trim().toUpperCase();
        const phyRaw = String(r[phyKey] ?? '').trim();
        if (!skuVal || phyRaw === '') continue;
        const v = bySku.get(skuVal);
        if (!v) continue;
        nextPhy[v.id] = String(Math.max(0, Math.round(Number(phyRaw) || 0)));
        if (noteKey && String(r[noteKey] ?? '').trim()) {
          nextReason[v.id] = String(r[noteKey]).trim();
        }
        matched += 1;
      }

      setPhysicalMap(nextPhy);
      setReasonMap(nextReason);
      setFeedback({
        type: matched > 0 ? 'success' : 'error',
        text:
          matched > 0
            ? `Berhasil memuat hasil hitung fisik ${matched} SKU dari "${file.name}". Cek selisih lalu simpan/terapkan.`
            : 'Tidak ditemukan kolom SKU & Stok Fisik yang cocok di file tersebut.',
      });
    } catch {
      setFeedback({ type: 'error', text: `Gagal membaca file "${file.name}".` });
    }
  }

  async function handleSaveOpname(applyNow: boolean) {
    if (countedVariants.length === 0) {
      setFeedback({
        type: 'error',
        text: 'Isi kolom "Stok Fisik" pada minimal 1 SKU terlebih dahulu.',
      });
      return;
    }
    setSaving(true);
    setFeedback(null);
    try {
      const items = countedVariants.map((v) => ({
        variant_id: v.id,
        sku: v.sku,
        product_name: v.product_name,
        system_qty: v.stock_qty,
        physical_qty: Math.max(0, Math.round(Number(physicalMap[v.id]))),
        unit_hpp: v.hpp,
        reason: reasonMap[v.id] || '',
      }));

      const res = await fetch('/api/stock/opname', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_opname',
          opname_date: opnameDate,
          notes: opnameNotes,
          apply_now: applyNow,
          items,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setPhysicalMap({});
        setReasonMap({});
        setOpnameNotes('');
        loadHistory();
        if (applyNow) onStockUpdated();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan opname.' });
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleApplyDraft(opnameId: string) {
    setSaving(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/stock/opname', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply_opname', opname_id: opnameId }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        loadHistory();
        onStockUpdated();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menerapkan opname.' });
      }
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Header & Ringkasan Selisih Opname */}
      <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div>
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <ClipboardCheck className="w-4 h-4 text-emerald-600" />
              Stock Opname Gudang (Audit Stok Sistem vs Fisik)
            </h2>
            <p className="text-xs text-slate-500">
              Input hasil hitung fisik per SKU (atau import dari Excel), lihat selisih pcs &amp; nilai HPP, lalu terapkan ke stok dalam 1 klik.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={handleDownloadTemplate}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
            >
              <Download className="w-3.5 h-3.5" />
              Download Form Excel
            </button>
            <button
              type="button"
              onClick={() => excelInputRef.current?.click()}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
            >
              <UploadCloud className="w-3.5 h-3.5" />
              Import Hasil Hitung Excel
            </button>
            <input
              ref={excelInputRef}
              type="file"
              accept=".xlsx,.xls,.csv"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleImportExcel(f);
                e.target.value = '';
              }}
            />
          </div>
        </div>

        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 pt-2 border-t border-slate-100">
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-[11px] text-slate-500">SKU Dihitung</div>
            <div className="text-lg font-bold text-slate-900">{diffSummary.counted} SKU</div>
          </div>
          <div className="p-2.5 rounded-xl bg-amber-50 border border-amber-200">
            <div className="text-[11px] text-amber-800">SKU Ada Selisih</div>
            <div className="text-lg font-bold text-amber-800">{diffSummary.withDiff} SKU</div>
          </div>
          <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
            <div className="text-[11px] text-slate-500">Total Selisih Qty</div>
            <div
              className={`text-lg font-bold ${
                diffSummary.totalDiffQty < 0
                  ? 'text-rose-700'
                  : diffSummary.totalDiffQty > 0
                    ? 'text-emerald-700'
                    : 'text-slate-900'
              }`}
            >
              {diffSummary.totalDiffQty > 0
                ? `+${diffSummary.totalDiffQty}`
                : diffSummary.totalDiffQty}{' '}
              pcs
            </div>
          </div>
          {isOwner && (
            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200">
              <div className="text-[11px] text-slate-500">Nilai Selisih (HPP)</div>
              <div
                className={`text-lg font-bold ${
                  diffSummary.totalDiffVal < 0
                    ? 'text-rose-700'
                    : diffSummary.totalDiffVal > 0
                      ? 'text-emerald-700'
                      : 'text-slate-900'
                }`}
              >
                {formatRupiah(diffSummary.totalDiffVal)}
              </div>
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="date"
              value={opnameDate}
              onChange={(e) => setOpnameDate(e.target.value)}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold"
            />
            <input
              value={opnameNotes}
              onChange={(e) => setOpnameNotes(e.target.value)}
              placeholder="Catatan berita acara opname (misal: Opname Mingguan Rak A)"
              className="w-64 sm:w-80 px-3 py-1.5 rounded-xl border border-slate-200 text-xs"
            />
          </div>
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={saving || diffSummary.counted === 0}
              onClick={() => handleSaveOpname(false)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 disabled:opacity-50"
            >
              <Save className="w-3.5 h-3.5" />
              Simpan Draft
            </button>
            <button
              type="button"
              disabled={saving || diffSummary.counted === 0}
              onClick={() => handleSaveOpname(true)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-xs"
            >
              <Check className="w-3.5 h-3.5" />
              {saving ? 'Memproses...' : `Simpan & Sesuaikan Stok (${diffSummary.counted} SKU)`}
            </button>
          </div>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center gap-2 text-sm font-medium ${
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

      {/* Tabel Input Hitung Fisik */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={filterProduct}
              onChange={(e) => {
                setFilterProduct(e.target.value);
                setPage(1);
              }}
              className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold bg-white max-w-[220px]"
            >
              <option value="all">Semua Produk Induk ({productNames.length})</option>
              {productNames.map((p) => (
                <option key={p} value={p}>
                  {p}
                </option>
              ))}
            </select>
            <label className="inline-flex items-center gap-1.5 text-xs font-semibold text-slate-600 cursor-pointer">
              <input
                type="checkbox"
                checked={onlyDiff}
                onChange={(e) => setOnlyDiff(e.target.checked)}
                className="rounded border-slate-300"
              />
              Hanya yang Ada Selisih
            </label>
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
                <th className="px-4 py-3">SKU &amp; Produk</th>
                <th className="px-4 py-3 text-right">Stok Sistem</th>
                <th className="px-4 py-3 text-right">Stok Fisik (Input)</th>
                <th className="px-4 py-3 text-right">Selisih</th>
                <th className="px-4 py-3">Alasan Selisih</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {paged.map((v) => {
                const rawPhy = physicalMap[v.id] ?? '';
                const hasVal = rawPhy.trim() !== '' && Number.isFinite(Number(rawPhy));
                const diff = hasVal ? Math.round(Number(rawPhy)) - v.stock_qty : null;
                return (
                  <tr
                    key={v.id}
                    className={
                      diff !== null && diff !== 0
                        ? diff < 0
                          ? 'bg-rose-50/50'
                          : 'bg-emerald-50/50'
                        : 'hover:bg-slate-50'
                    }
                  >
                    <td className="px-4 py-2.5">
                      <div className="font-mono text-xs font-bold text-indigo-700">
                        {v.sku}
                      </div>
                      <div className="text-xs font-medium text-slate-900">
                        {v.product_name} ({v.color}/{v.size})
                      </div>
                    </td>
                    <td className="px-4 py-2.5 text-right font-semibold text-slate-700">
                      {v.stock_qty} pcs
                    </td>
                    <td className="px-4 py-2.5 text-right">
                      <input
                        type="number"
                        min={0}
                        value={rawPhy}
                        onChange={(e) =>
                          setPhysicalMap((prev) => ({ ...prev, [v.id]: e.target.value }))
                        }
                        placeholder={String(v.stock_qty)}
                        className="w-24 px-2.5 py-1 rounded-lg border border-slate-300 text-xs font-bold text-right bg-white"
                      />
                    </td>
                    <td className="px-4 py-2.5 text-right whitespace-nowrap">
                      {diff === null ? (
                        <span className="text-xs text-slate-400">-</span>
                      ) : diff === 0 ? (
                        <span className="px-2 py-0.5 rounded-full text-[11px] font-bold bg-slate-100 text-slate-600">
                          Cocok (0)
                        </span>
                      ) : (
                        <div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-bold ${
                              diff < 0
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-emerald-100 text-emerald-700'
                            }`}
                          >
                            {diff > 0 ? `+${diff}` : diff} pcs
                          </span>
                          {isOwner && (
                            <div className="text-[10px] text-slate-500 mt-0.5">
                              {formatRupiah(diff * v.hpp)}
                            </div>
                          )}
                        </div>
                      )}
                    </td>
                    <td className="px-4 py-2.5">
                      <input
                        value={reasonMap[v.id] ?? ''}
                        onChange={(e) =>
                          setReasonMap((prev) => ({ ...prev, [v.id]: e.target.value }))
                        }
                        placeholder="Misal: retur belum restock / salah hitung"
                        className="w-full min-w-[180px] px-2.5 py-1 rounded-lg border border-slate-200 text-xs bg-white"
                      />
                    </td>
                  </tr>
                );
              })}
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

      {/* Riwayat Berita Acara Stock Opname */}
      {history.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
            Riwayat Berita Acara Stock Opname ({history.length})
          </div>
          <div className="divide-y divide-slate-100">
            {history.map((op) => {
              const isOpen = expandedOpId === op.id;
              return (
                <div key={op.id} className="p-4 space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setExpandedOpId(isOpen ? null : op.id)}
                        className="p-1 rounded hover:bg-slate-100 text-slate-500"
                      >
                        {isOpen ? (
                          <ChevronDown className="w-4 h-4" />
                        ) : (
                          <ChevronRight className="w-4 h-4" />
                        )}
                      </button>
                      <div>
                        <div className="flex items-center gap-2">
                          <span className="font-mono text-xs font-bold text-indigo-700">
                            {op.opname_no}
                          </span>
                          <span className="text-xs text-slate-500">{op.opname_date}</span>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                              op.status === 'applied'
                                ? 'bg-emerald-100 text-emerald-700'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {op.status === 'applied' ? 'Sudah Diterapkan' : 'Draft'}
                          </span>
                        </div>
                        <div className="text-xs text-slate-600 mt-0.5">
                          {op.total_skus} SKU • Selisih:{' '}
                          <strong
                            className={
                              op.total_diff_qty < 0 ? 'text-rose-700' : 'text-emerald-700'
                            }
                          >
                            {op.total_diff_qty > 0
                              ? `+${op.total_diff_qty}`
                              : op.total_diff_qty}{' '}
                            pcs
                          </strong>
                          {isOwner && ` (${formatRupiah(Number(op.total_diff_value || 0))})`}
                          {op.notes ? ` • ${op.notes}` : ''}
                        </div>
                      </div>
                    </div>

                    {op.status === 'draft' && (
                      <button
                        type="button"
                        disabled={saving}
                        onClick={() => handleApplyDraft(op.id)}
                        className="px-3 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700"
                      >
                        Terapkan ke Stok
                      </button>
                    )}
                  </div>

                  {isOpen && op.stock_opname_items && op.stock_opname_items.length > 0 && (
                    <div className="ml-7 mt-2 p-3 rounded-xl bg-slate-50 border border-slate-200 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2 text-xs">
                      {op.stock_opname_items.map((it) => (
                        <div
                          key={it.id}
                          className="p-2 rounded-lg bg-white border border-slate-200 flex items-center justify-between gap-2"
                        >
                          <div className="min-w-0">
                            <div className="font-mono text-[11px] font-bold text-indigo-700 truncate">
                              {it.sku}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              Sistem {it.system_qty} → Fisik {it.physical_qty}
                            </div>
                          </div>
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-bold shrink-0 ${
                              it.diff_qty < 0
                                ? 'bg-rose-100 text-rose-700'
                                : it.diff_qty > 0
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {it.diff_qty > 0 ? `+${it.diff_qty}` : it.diff_qty}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}
