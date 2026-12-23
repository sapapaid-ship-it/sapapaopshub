'use client';

import { Fragment, useCallback, useEffect, useState, DragEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Download,
  Factory,
  FileText,
  Loader2,
  PackagePlus,
  Plus,
  RefreshCw,
  Search,
  Trash2,
  UploadCloud,
  Wallet,
  XCircle,
} from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import {
  getClientCache,
  getClientCacheAgeMs,
  invalidateClientCache,
  setClientCache,
} from '@/lib/client-cache';

interface VariantOption {
  id: string;
  sku: string;
  color: string;
  size: string;
  hpp: number;
  stock_qty: number;
  product_name: string;
}

interface PurchaseItemRow {
  id?: string;
  variant_id: string | null;
  sku: string;
  item_name: string;
  color: string;
  size: string;
  qty: number;
  unit_cost: number;
  subtotal?: number;
  unit_note?: string;
}

interface PaymentRow {
  id: string;
  payment_date: string;
  amount: number;
  payment_method: string;
  notes: string | null;
  created_by: string;
}

interface PurchaseRow {
  id: string;
  po_number: string;
  purchase_date: string;
  supplier_name: string;
  supplier_phone: string | null;
  payment_status: 'unpaid' | 'partial' | 'paid';
  total_qty: number;
  subtotal_amount: number;
  shipping_cost: number;
  other_cost: number;
  total_amount: number;
  paid_amount: number;
  remaining_amount: number;
  due_date: string | null;
  stock_synced: boolean;
  pdf_file_name: string | null;
  has_pdf?: boolean;
  pdf_data_url: string | null;
  notes: string | null;
  created_by: string;
  konveksi_purchase_items: PurchaseItemRow[];
  konveksi_payments: PaymentRow[];
}

interface KpiData {
  total_purchases: number;
  total_qty: number;
  total_amount: number;
  total_paid: number;
  total_remaining: number;
  unpaid_count: number;
}

const STATUS_BADGE: Record<string, { label: string; cls: string }> = {
  paid: {
    label: 'Lunas',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  partial: {
    label: 'DP / Cicilan',
    cls: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  unpaid: {
    label: 'Belum Lunas (Tempo)',
    cls: 'bg-red-50 text-red-700 border-red-200',
  },
};

function emptyItem(): PurchaseItemRow {
  return {
    variant_id: null,
    sku: '',
    item_name: '',
    color: '-',
    size: 'All Size',
    qty: 1,
    unit_cost: 0,
  };
}

export default function KonveksiPage() {
  const [loading, setLoading] = useState(true);
  const [needsMigration, setNeedsMigration] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [kpi, setKpi] = useState<KpiData>({
    total_purchases: 0,
    total_qty: 0,
    total_amount: 0,
    total_paid: 0,
    total_remaining: 0,
    unpaid_count: 0,
  });
  const [suppliers, setSuppliers] = useState<string[]>([]);
  const [variants, setVariants] = useState<VariantOption[]>([]);
  const [purchases, setPurchases] = useState<PurchaseRow[]>([]);

  // Filters
  const [supplierFilter, setSupplierFilter] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [search, setSearch] = useState('');

  // Form state (PDF + Manual)
  const [showForm, setShowForm] = useState(true);
  const [isDragging, setIsDragging] = useState(false);
  const [parsingPdf, setParsingPdf] = useState(false);
  const [pdfFileName, setPdfFileName] = useState<string | null>(null);
  const [pdfDataUrl, setPdfDataUrl] = useState<string | null>(null);
  const [pdfRawText, setPdfRawText] = useState<string>('');
  const [showRawText, setShowRawText] = useState(false);
  const [pdfNotice, setPdfNotice] = useState<string | null>(null);

  const [poNumber, setPoNumber] = useState('');
  const [purchaseDate, setPurchaseDate] = useState(getTodayDateWIB());
  const [supplierName, setSupplierName] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [dueDate, setDueDate] = useState('');
  const [shippingCost, setShippingCost] = useState('0');
  const [otherCost, setOtherCost] = useState('0');
  const [paidAmount, setPaidAmount] = useState('0');
  const [paymentMethod, setPaymentMethod] = useState('Transfer Bank');
  const [syncStockNow, setSyncStockNow] = useState(true);
  const [updateHpp, setUpdateHpp] = useState(false);
  const [notes, setNotes] = useState('');
  const [items, setItems] = useState<PurchaseItemRow[]>([emptyItem()]);

  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Expanded row & Payment modal
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const [payTarget, setPayTarget] = useState<PurchaseRow | null>(null);
  const [payAmountInput, setPayAmountInput] = useState('');
  const [payDateInput, setPayDateInput] = useState(getTodayDateWIB());
  const [payMethodInput, setPayMethodInput] = useState('Transfer Bank');
  const [payNoteInput, setPayNoteInput] = useState('');
  const [savingPayment, setSavingPayment] = useState(false);
  const [debouncedSearch, setDebouncedSearch] = useState('');

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 200);
    return () => clearTimeout(t);
  }, [search]);

  const fetchData = useCallback(async (forceFresh = false) => {
    const params = new URLSearchParams();
    if (supplierFilter !== 'all') params.set('supplier', supplierFilter);
    if (statusFilter !== 'all') params.set('payment_status', statusFilter);
    if (debouncedSearch) params.set('search', debouncedSearch);
    const cacheKey = `konveksi:${params.toString() || 'all'}`;

    if (!forceFresh) {
      const cached = getClientCache<{
        ok?: boolean;
        kpi?: KpiData;
        suppliers?: string[];
        variants?: VariantOption[];
        purchases?: PurchaseRow[];
      }>(cacheKey, 120_000);
      if (cached && cached.ok) {
        if (cached.kpi) setKpi(cached.kpi);
        setSuppliers(cached.suppliers ?? []);
        setVariants(cached.variants ?? []);
        setPurchases(cached.purchases ?? []);
        setLoading(false);
        if (getClientCacheAgeMs(cacheKey) < 30_000) return;
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }

    setLoadError(null);
    try {
      const res = await fetch(`/api/konveksi?${params.toString()}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (!json.ok) {
        if (json.needs_migration) setNeedsMigration(true);
        setLoadError(json.error || 'Gagal memuat data pembelian konveksi.');
      } else {
        setClientCache(cacheKey, json);
        setNeedsMigration(false);
        setKpi(json.kpi);
        setSuppliers(json.suppliers ?? []);
        setVariants(json.variants ?? []);
        setPurchases(json.purchases ?? []);
      }
    } catch {
      setLoadError('Terjadi kesalahan jaringan saat memuat data.');
    } finally {
      setLoading(false);
    }
  }, [supplierFilter, statusFilter, debouncedSearch]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Auto-prefill item PO jika dibuka dari tombol "Buat PO Konveksi" di Analisa Profit SKU (/produk)
  const [prefilledFromUrl, setPrefilledFromUrl] = useState(false);
  useEffect(() => {
    if (prefilledFromUrl || variants.length === 0 || typeof window === 'undefined') return;
    const sp = new URLSearchParams(window.location.search);
    const poSku = (sp.get('po_sku') || '').trim();
    const poQty = Math.max(1, Math.floor(Number(sp.get('po_qty') || 24)));
    if (!poSku) return;
    const matched = variants.find(
      (v) => v.sku.trim().toLowerCase() === poSku.toLowerCase()
    );
    setShowForm(true);
    setItems([
      {
        variant_id: matched?.id ?? null,
        sku: matched?.sku || poSku,
        item_name: matched?.product_name || poSku,
        color: matched?.color || '-',
        size: matched?.size || 'All Size',
        qty: poQty,
        unit_cost: Number(matched?.hpp || 0),
      },
    ]);
    setNotes(`Restock dari Analisa Profit SKU (${poSku}, saran ${poQty} pcs)`);
    setPrefilledFromUrl(true);
  }, [variants, prefilledFromUrl]);

  // Kalkulasi form otomatis
  const totalQtyForm = items.reduce((s, i) => s + Math.max(0, Number(i.qty || 0)), 0);
  const subtotalForm = items.reduce(
    (s, i) => s + Math.max(0, Number(i.qty || 0)) * Math.max(0, Number(i.unit_cost || 0)),
    0
  );
  const grandTotalForm =
    subtotalForm +
    Math.max(0, Number(shippingCost || 0)) +
    Math.max(0, Number(otherCost || 0));
  const remainingForm = Math.max(
    0,
    grandTotalForm - Math.max(0, Number(paidAmount || 0))
  );

  async function handlePdfUpload(file: File) {
    setParsingPdf(true);
    setFeedback(null);
    setPdfNotice(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const res = await fetch('/api/konveksi/parse-pdf', {
        method: 'POST',
        body: fd,
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal membaca file PDF nota konveksi.',
        });
      } else {
        setPdfFileName(json.pdf_file_name || file.name);
        setPdfDataUrl(json.pdf_data_url || null);
        setPdfRawText(json.raw_text || '');

        const p = json.parsed;
        if (p) {
          setPoNumber(p.po_number || '');
          if (p.purchase_date) setPurchaseDate(p.purchase_date);
          if (p.supplier_name) setSupplierName(p.supplier_name);
          if (p.supplier_phone) setSupplierPhone(p.supplier_phone);
          if (p.shipping_cost) setShippingCost(String(p.shipping_cost));
          if (p.paid_amount) setPaidAmount(String(p.paid_amount));
          if (Array.isArray(p.items) && p.items.length > 0) {
            setItems(p.items);
          } else if (p.grand_total_detected > 0) {
            setItems([
              {
                variant_id: null,
                sku: '',
                item_name: `Pembelian Nota ${p.po_number || file.name}`,
                color: '-',
                size: 'All Size',
                qty: 1,
                unit_cost: p.grand_total_detected,
              },
            ]);
          }
        }

        if (json.is_scanned_image) {
          setPdfNotice(
            `PDF "${file.name}" berupa gambar scan (tanpa teks tertanam). File PDF tetap tersimpan sebagai lampiran — silakan isi detail barang & nominalnya di form di bawah.`
          );
        } else {
          const itemCount = json.parsed?.items?.length || 0;
          setPdfNotice(
            `PDF "${file.name}" (${json.total_pages} halaman) berhasil dibaca! Ditemukan ${itemCount} baris barang${
              json.parsed?.grand_total_detected
                ? ` · Total terdeteksi: ${formatRupiah(json.parsed.grand_total_detected)}`
                : ''
            }. Silakan periksa & lengkapi sebelum klik Simpan.`
          );
        }
      }
    } catch {
      setFeedback({
        type: 'error',
        text: 'Terjadi kesalahan saat mengupload file PDF.',
      });
    } finally {
      setParsingPdf(false);
    }
  }

  function handleDropPdf(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) handlePdfUpload(f);
  }

  function handleVariantChange(idx: number, variantId: string) {
    const found = variants.find((v) => v.id === variantId);
    setItems((prev) =>
      prev.map((row, i) => {
        if (i !== idx) return row;
        if (!found) return { ...row, variant_id: null, sku: '' };
        return {
          ...row,
          variant_id: found.id,
          sku: found.sku,
          item_name: row.item_name || found.product_name,
          color: found.color || '-',
          size: found.size || 'All Size',
          unit_cost: row.unit_cost > 0 ? row.unit_cost : found.hpp,
        };
      })
    );
  }

  function updateItem(idx: number, patch: Partial<PurchaseItemRow>) {
    setItems((prev) =>
      prev.map((row, i) => (i === idx ? { ...row, ...patch } : row))
    );
  }

  function resetForm() {
    setPoNumber('');
    setPurchaseDate(getTodayDateWIB());
    setSupplierName('');
    setSupplierPhone('');
    setDueDate('');
    setShippingCost('0');
    setOtherCost('0');
    setPaidAmount('0');
    setNotes('');
    setItems([emptyItem()]);
    setPdfFileName(null);
    setPdfDataUrl(null);
    setPdfRawText('');
    setPdfNotice(null);
    setShowRawText(false);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSubmitting(true);
    try {
      const res = await fetch('/api/konveksi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          po_number: poNumber.trim() || undefined,
          purchase_date: purchaseDate,
          supplier_name: supplierName.trim(),
          supplier_phone: supplierPhone.trim(),
          due_date: dueDate || null,
          shipping_cost: Number(shippingCost || 0),
          other_cost: Number(otherCost || 0),
          paid_amount: Number(paidAmount || 0),
          payment_method: paymentMethod,
          sync_stock_now: syncStockNow,
          update_variant_hpp: updateHpp,
          pdf_file_name: pdfFileName,
          pdf_data_url: pdfDataUrl,
          notes: notes.trim(),
          items,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal menyimpan nota pembelian konveksi.',
        });
      } else {
        setFeedback({
          type: 'success',
          text: json.message || 'Nota pembelian konveksi berhasil disimpan!',
        });
        resetForm();
        invalidateClientCache('konveksi:');
        await fetchData(true);
      }
    } catch {
      setFeedback({
        type: 'error',
        text: 'Terjadi kesalahan jaringan saat menyimpan.',
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleAddPayment(e: React.FormEvent) {
    e.preventDefault();
    if (!payTarget) return;
    setSavingPayment(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/konveksi', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'add_payment',
          purchase_id: payTarget.id,
          amount: Number(payAmountInput || 0),
          payment_date: payDateInput,
          payment_method: payMethodInput,
          notes: payNoteInput,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Gagal mencatat pembayaran.' });
      } else {
        setFeedback({ type: 'success', text: json.message });
        setPayTarget(null);
        invalidateClientCache('konveksi:');
        await fetchData(true);
      }
    } finally {
      setSavingPayment(false);
    }
  }

  const [syncingPurchaseId, setSyncingPurchaseId] = useState<string | null>(null);

  async function handleSyncStock(purchaseId: string) {
    if (syncingPurchaseId === purchaseId) return;
    setSyncingPurchaseId(purchaseId);
    setFeedback(null);
    try {
      const res = await fetch('/api/konveksi', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_stock', purchase_id: purchaseId }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        invalidateClientCache('konveksi:');
        await fetchData(true);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal sinkron stok.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menghubungi server saat sinkron stok.' });
    } finally {
      setSyncingPurchaseId(null);
    }
  }

  async function handleDelete(id: string, po: string) {
    if (!confirm(`Hapus nota pembelian konveksi ${po}?`)) return;
    try {
      const res = await fetch(`/api/konveksi?id=${encodeURIComponent(id)}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: `Nota ${po} berhasil dihapus.` });
        invalidateClientCache('konveksi:');
        await fetchData(true);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menghapus nota.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menghubungi server saat menghapus nota.' });
    }
  }

  function openPdfAttachment(dataUrl: string, fileName: string) {
    const byteString = atob(dataUrl.split(',')[1] || '');
    const arr = new Uint8Array(byteString.length);
    for (let i = 0; i < byteString.length; i++) {
      arr[i] = byteString.charCodeAt(i);
    }
    const blob = new Blob([arr], { type: 'application/pdf' });
    const url = URL.createObjectURL(blob);
    const win = window.open(url, '_blank', 'noopener,noreferrer');
    if (!win) {
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName || 'nota-konveksi.pdf';
      a.click();
    }
  }

  async function exportExcel() {
    if (purchases.length === 0) return;
    const XLSX = await import('xlsx');
    const rows = purchases.map((p) => ({
      'No. Nota / PO': p.po_number,
      Tanggal: p.purchase_date,
      'Nama Konveksi': p.supplier_name,
      'Total Pcs': p.total_qty,
      'Subtotal Barang': Number(p.subtotal_amount || 0),
      Ongkir: Number(p.shipping_cost || 0),
      'Biaya Lain': Number(p.other_cost || 0),
      'Total Tagihan': Number(p.total_amount || 0),
      'Sudah Dibayar': Number(p.paid_amount || 0),
      'Sisa Hutang': Number(p.remaining_amount || 0),
      'Status Bayar': STATUS_BADGE[p.payment_status]?.label || p.payment_status,
      'Jatuh Tempo': p.due_date || '-',
      'Stok Masuk': p.stock_synced ? 'Sudah' : 'Belum',
      'File PDF': p.pdf_file_name || '-',
      Catatan: p.notes || '',
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Pembelian Konveksi');
    XLSX.writeFile(
      wb,
      `SAPAPA_Pembelian_Konveksi_${getTodayDateWIB()}.xlsx`
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 flex items-center gap-2">
            <Factory className="h-6 w-6 text-indigo-600" />
            Pembelian dari Konveksi
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Upload nota PDF dari konveksi (otomatis terbaca &amp; tersimpan), tambah stok gudang, dan pantau pembayaran DP / hutang konveksi.
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => setShowForm((s) => !s)}
            className="inline-flex items-center gap-2 rounded-lg bg-indigo-600 px-3.5 py-2 text-sm font-semibold text-white hover:bg-indigo-700 transition"
          >
            <Plus className="h-4 w-4" />
            {showForm ? 'Sembunyikan Form' : 'Tambah Pembelian'}
          </button>
          <button
            onClick={() => fetchData(true)}
            disabled={loading}
            className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
          >
            <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          </button>
        </div>
      </div>

      {needsMigration && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Migrasi Database Belum Dijalankan</p>
            <p className="mt-1">{loadError}</p>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`rounded-xl border p-3.5 text-sm flex items-start gap-2.5 ${
            feedback.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-red-200 bg-red-50 text-red-900'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
          ) : (
            <XCircle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Total Pembelian Konveksi
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900">
            {formatRupiah(kpi.total_amount)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            <strong>{kpi.total_qty.toLocaleString('id-ID')} pcs</strong> dari {kpi.total_purchases} nota
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Sudah Dibayar
          </div>
          <div className="mt-2 text-2xl font-bold text-emerald-700">
            {formatRupiah(kpi.total_paid)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Termasuk DP, cicilan &amp; pelunasan
          </div>
        </div>

        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-amber-800">
            Sisa Hutang Konveksi
          </div>
          <div className="mt-2 text-2xl font-bold text-red-700">
            {formatRupiah(kpi.total_remaining)}
          </div>
          <div className="mt-1 text-xs text-amber-800">
            <strong>{kpi.unpaid_count} nota</strong> belum lunas
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="text-xs font-semibold uppercase tracking-wide text-slate-500">
            Supplier / Konveksi Aktif
          </div>
          <div className="mt-2 text-2xl font-bold text-indigo-700">
            {suppliers.length} konveksi
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Tersinkron ke stok gudang (anti double-count Laba Rugi)
          </div>
        </div>
      </div>

      {/* Form Upload PDF & Input Pembelian */}
      {showForm && (
        <form
          onSubmit={handleSubmit}
          className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-5"
        >
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
                <FileText className="h-5 w-5 text-indigo-600" />
                Input Pembelian Konveksi (Upload Nota PDF atau Manual)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Upload file <strong>PDF nota dari konveksi</strong> — sistem otomatis membaca No. Nota, Nama Konveksi, daftar barang (termasuk konversi lusin/kodi ke pcs), &amp; nominalnya, lalu menyimpan file PDF sebagai arsip.
              </p>
            </div>
            {pdfFileName && (
              <button
                type="button"
                onClick={resetForm}
                className="text-xs text-slate-500 hover:text-red-600 underline"
              >
                Reset Form
              </button>
            )}
          </div>

          {/* Drag & Drop PDF Zone */}
          <div
            onDragOver={(e) => {
              e.preventDefault();
              setIsDragging(true);
            }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleDropPdf}
            className={`rounded-xl border-2 border-dashed p-5 text-center transition ${
              isDragging
                ? 'border-indigo-500 bg-indigo-50/70'
                : 'border-slate-300 bg-slate-50/60 hover:border-indigo-400'
            }`}
          >
            <UploadCloud className="h-7 w-7 text-indigo-500 mx-auto mb-1.5" />
            <p className="text-sm font-medium text-slate-700">
              {pdfFileName
                ? `Lampiran PDF aktif: ${pdfFileName}`
                : 'Tarik & lepas file PDF Nota Konveksi ke sini'}
            </p>
            <p className="text-xs text-slate-500 mt-0.5">
              Otomatis ekstrak isi nota &amp; simpan PDF (maks. 3,5 MB untuk arsip preview)
            </p>
            <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-indigo-700 transition">
                {parsingPdf ? (
                  <>
                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    Membaca PDF Nota...
                  </>
                ) : (
                  <>Pilih File PDF Nota Konveksi</>
                )}
                <input
                  type="file"
                  accept="application/pdf,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handlePdfUpload(f);
                    e.target.value = '';
                  }}
                />
              </label>
              {pdfRawText && (
                <button
                  type="button"
                  onClick={() => setShowRawText((s) => !s)}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  {showRawText ? 'Sembunyikan Teks PDF' : 'Lihat Teks Hasil Baca PDF'}
                </button>
              )}
            </div>
          </div>

          {pdfNotice && (
            <div className="rounded-lg border border-indigo-200 bg-indigo-50/60 px-3.5 py-2.5 text-xs text-indigo-900">
              {pdfNotice}
            </div>
          )}

          {showRawText && pdfRawText && (
            <pre className="max-h-48 overflow-auto rounded-lg border border-slate-200 bg-slate-900 p-3 text-[11px] text-slate-100 whitespace-pre-wrap">
              {pdfRawText}
            </pre>
          )}

          {/* Header Metadata Nota */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                No. Nota / PO (Otomatis jika kosong)
              </label>
              <input
                type="text"
                value={poNumber}
                onChange={(e) => setPoNumber(e.target.value)}
                placeholder="INV-20261203-001"
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413]/25"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Tanggal Pembelian *
              </label>
              <input
                type="date"
                required
                value={purchaseDate}
                onChange={(e) => setPurchaseDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413]/25"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Nama Konveksi / Supplier *
              </label>
              <input
                type="text"
                required
                list="konveksi-suppliers-list"
                value={supplierName}
                onChange={(e) => setSupplierName(e.target.value)}
                placeholder="Contoh: Konveksi Berkah Bandung"
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413]/25"
              />
              <datalist id="konveksi-suppliers-list">
                {suppliers.map((s) => (
                  <option key={s} value={s} />
                ))}
              </datalist>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                No. WA Konveksi (Opsional)
              </label>
              <input
                type="text"
                value={supplierPhone}
                onChange={(e) => setSupplierPhone(e.target.value)}
                placeholder="0812xxxxxxxx"
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413]/25"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">
                Jatuh Tempo (Jika Tempo/DP)
              </label>
              <input
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413]/25"
              />
            </div>
          </div>

          {/* Detail Barang Multi-Item */}
          <div className="space-y-2">
            <div className="flex items-center justify-between">
              <label className="text-xs font-semibold text-slate-800">
                Rincian Barang yang Dibeli ({items.length} baris · {totalQtyForm} pcs)
              </label>
              <button
                type="button"
                onClick={() => setItems((prev) => [...prev, emptyItem()])}
                className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100"
              >
                <Plus className="h-3.5 w-3.5" /> Tambah Baris Barang
              </button>
            </div>

            <div className="overflow-x-auto rounded-xl border border-slate-200">
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-2.5 py-2 font-semibold">Hubungkan SKU Katalog (Opsional)</th>
                    <th className="px-2.5 py-2 font-semibold">Nama Barang *</th>
                    <th className="px-2.5 py-2 font-semibold w-24">Warna</th>
                    <th className="px-2.5 py-2 font-semibold w-20">Qty (pcs)</th>
                    <th className="px-2.5 py-2 font-semibold w-32">Harga Beli/pcs</th>
                    <th className="px-2.5 py-2 font-semibold text-right w-28">Subtotal</th>
                    <th className="px-2 py-2 w-8"></th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {items.map((row, idx) => {
                    const rowSub =
                      Math.max(0, Number(row.qty || 0)) *
                      Math.max(0, Number(row.unit_cost || 0));
                    return (
                      <tr key={idx}>
                        <td className="px-2 py-2 min-w-[200px]">
                          <select
                            value={row.variant_id || ''}
                            onChange={(e) => handleVariantChange(idx, e.target.value)}
                            className="w-full rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                          >
                            <option value="">-- Tidak terhubung SKU (Manual) --</option>
                            {variants.map((v) => (
                              <option key={v.id} value={v.id}>
                                {v.sku} — {v.product_name} ({v.color})
                              </option>
                            ))}
                          </select>
                        </td>
                        <td className="px-2 py-2 min-w-[180px]">
                          <input
                            type="text"
                            required
                            value={row.item_name}
                            onChange={(e) =>
                              updateItem(idx, { item_name: e.target.value })
                            }
                            placeholder="Nama baju / model"
                            className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                          />
                          {row.unit_note && (
                            <div className="text-[10px] text-indigo-600 mt-0.5">
                              Konversi PDF: {row.unit_note}
                            </div>
                          )}
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="text"
                            value={row.color}
                            onChange={(e) => updateItem(idx, { color: e.target.value })}
                            className="w-full rounded border border-slate-300 px-2 py-1 text-xs"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min={1}
                            required
                            value={row.qty}
                            onChange={(e) =>
                              updateItem(idx, { qty: Number(e.target.value || 1) })
                            }
                            className="w-full rounded border border-slate-300 px-2 py-1 text-xs text-right"
                          />
                        </td>
                        <td className="px-2 py-2">
                          <input
                            type="number"
                            min={0}
                            required
                            value={row.unit_cost}
                            onChange={(e) =>
                              updateItem(idx, {
                                unit_cost: Number(e.target.value || 0),
                              })
                            }
                            className="w-full rounded border border-slate-300 px-2 py-1 text-xs text-right"
                          />
                        </td>
                        <td className="px-2.5 py-2 text-right font-semibold text-slate-800 whitespace-nowrap">
                          {formatRupiah(rowSub)}
                        </td>
                        <td className="px-1.5 py-2 text-center">
                          {items.length > 1 && (
                            <button
                              type="button"
                              onClick={() =>
                                setItems((prev) => prev.filter((_, i) => i !== idx))
                              }
                              className="text-slate-400 hover:text-red-600"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>

          {/* Biaya Tambahan, Pembayaran & Opsi Stok */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4 pt-1">
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Ongkir / Kargo Konveksi (Rp)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={shippingCost}
                    onChange={(e) => setShippingCost(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Biaya Lain (Plastik/Tag, Rp)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={otherCost}
                    onChange={(e) => setOtherCost(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Catatan Nota (Batch, Resi Kargo, Bahan, dll.)
                </label>
                <input
                  type="text"
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Contoh: Batch produksi minggu 1, kirim via Indah Cargo"
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
              <div className="space-y-1.5 pt-1">
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={syncStockNow}
                    onChange={(e) => setSyncStockNow(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span>
                    <strong>Langsung tambah stok gudang</strong> (untuk barang yang terhubung SKU katalog)
                  </span>
                </label>
                <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={updateHpp}
                    onChange={(e) => setUpdateHpp(e.target.checked)}
                    className="rounded border-slate-300 text-indigo-600"
                  />
                  <span>
                    Perbarui HPP master produk mengikuti harga beli konveksi ini
                  </span>
                </label>
              </div>
            </div>

            <div className="rounded-xl border border-slate-200 bg-slate-50 p-4 space-y-3">
              <div className="flex items-center justify-between text-xs text-slate-600">
                <span>Subtotal Barang ({totalQtyForm} pcs)</span>
                <span className="font-semibold text-slate-900">
                  {formatRupiah(subtotalForm)}
                </span>
              </div>
              <div className="flex items-center justify-between text-sm font-bold text-slate-900 border-t border-slate-200 pt-2">
                <span>Total Tagihan Konveksi</span>
                <span className="text-indigo-700">{formatRupiah(grandTotalForm)}</span>
              </div>
              <div className="grid grid-cols-2 gap-2.5 pt-1">
                <div>
                  <div className="flex items-center justify-between mb-1">
                    <label className="text-xs font-medium text-slate-700">
                      Sudah Dibayar / DP (Rp)
                    </label>
                    <button
                      type="button"
                      onClick={() => setPaidAmount(String(grandTotalForm))}
                      className="text-[11px] font-semibold text-emerald-700 hover:underline"
                    >
                      Bayar Lunas
                    </button>
                  </div>
                  <input
                    type="number"
                    min={0}
                    value={paidAmount}
                    onChange={(e) => setPaidAmount(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Metode Bayar
                  </label>
                  <select
                    value={paymentMethod}
                    onChange={(e) => setPaymentMethod(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
                  >
                    <option>Transfer Bank</option>
                    <option>BCA</option>
                    <option>Mandiri</option>
                    <option>BRI</option>
                    <option>Tunai / Cash</option>
                  </select>
                </div>
              </div>
              <div className="flex items-center justify-between text-xs pt-1">
                <span className="text-slate-600">Sisa Hutang Konveksi:</span>
                <span
                  className={`font-bold ${
                    remainingForm > 0 ? 'text-red-600' : 'text-emerald-700'
                  }`}
                >
                  {remainingForm > 0 ? formatRupiah(remainingForm) : 'LUNAS (Rp 0)'}
                </span>
              </div>
              <button
                type="submit"
                disabled={submitting}
                className="w-full inline-flex items-center justify-center gap-2 rounded-lg bg-emerald-600 px-4 py-2.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60 transition"
              >
                {submitting ? (
                  <>
                    <Loader2 className="h-4 w-4 animate-spin" />
                    Menyimpan Nota Konveksi...
                  </>
                ) : (
                  <>
                    <CheckCircle2 className="h-4 w-4" />
                    Simpan Pembelian Konveksi
                  </>
                )}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Riwayat Pembelian Konveksi */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="border-b border-slate-200 p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          <h2 className="text-sm font-bold text-slate-900">
            Daftar Nota Pembelian Konveksi ({purchases.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={supplierFilter}
              onChange={(e) => setSupplierFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="all">Semua Konveksi</option>
              {suppliers.map((s) => (
                <option key={s} value={s}>
                  {s}
                </option>
              ))}
            </select>
            <select
              value={statusFilter}
              onChange={(e) => setStatusFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="all">Semua Status Bayar</option>
              <option value="unpaid">Belum Lunas (Tempo)</option>
              <option value="partial">DP / Cicilan</option>
              <option value="paid">Lunas</option>
            </select>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari Nota / Konveksi / Barang…"
                className="rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs w-52 focus:border-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413]/25"
              />
            </div>
            <button
              onClick={exportExcel}
              disabled={purchases.length === 0}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
            >
              <Download className="h-3.5 w-3.5" />
              Export Excel
            </button>
          </div>
        </div>

        <div className="overflow-x-auto">
          {purchases.length === 0 ? (
            <div className="p-10 text-center text-sm text-slate-500">
              Belum ada data pembelian dari konveksi. Upload PDF nota konveksi di atas untuk mulai mencatat.
            </div>
          ) : (
            <table className="w-full text-left text-xs">
              <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                <tr>
                  <th className="px-4 py-3 font-semibold">No. Nota &amp; Tanggal</th>
                  <th className="px-4 py-3 font-semibold">Konveksi / Supplier</th>
                  <th className="px-4 py-3 font-semibold text-right">Qty</th>
                  <th className="px-4 py-3 font-semibold text-right">Total Tagihan</th>
                  <th className="px-4 py-3 font-semibold text-right">Dibayar / Sisa</th>
                  <th className="px-4 py-3 font-semibold">Status &amp; Stok</th>
                  <th className="px-4 py-3 font-semibold text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {purchases.map((p) => {
                  const badge =
                    STATUS_BADGE[p.payment_status] || STATUS_BADGE.unpaid;
                  const isOpen = expandedId === p.id;
                  return (
                    <Fragment key={p.id}>
                      <tr className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <button
                            onClick={() =>
                              setExpandedId(isOpen ? null : p.id)
                            }
                            className="flex items-center gap-1.5 font-mono font-bold text-slate-900 hover:text-indigo-600"
                          >
                            {isOpen ? (
                              <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                              <ChevronDown className="h-3.5 w-3.5" />
                            )}
                            {p.po_number}
                          </button>
                          <div className="text-[11px] text-slate-500 pl-5">
                            {p.purchase_date}
                            {p.due_date && p.remaining_amount > 0
                              ? ` · Tempo: ${p.due_date}`
                              : ''}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-900">
                            {p.supplier_name}
                          </div>
                          {p.pdf_file_name && (
                            <div className="text-[11px] text-indigo-600 truncate max-w-[200px]">
                              PDF: {p.pdf_file_name}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-slate-800">
                          {p.total_qty} pcs
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-slate-900">
                          {formatRupiah(p.total_amount)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="text-emerald-700 font-medium">
                            {formatRupiah(p.paid_amount)}
                          </div>
                          {Number(p.remaining_amount) > 0 && (
                            <div className="text-[11px] font-bold text-red-600">
                              Sisa: {formatRupiah(p.remaining_amount)}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 space-y-1">
                          <span
                            className={`inline-flex rounded-full border px-2 py-0.5 text-[11px] font-medium ${badge.cls}`}
                          >
                            {badge.label}
                          </span>
                          <div>
                            {p.stock_synced ? (
                              <span className="text-[11px] text-emerald-600 font-medium">
                                ✓ Stok Masuk
                              </span>
                            ) : (
                              <button
                                disabled={syncingPurchaseId === p.id}
                                onClick={() => handleSyncStock(p.id)}
                                className="inline-flex items-center gap-1 text-[11px] text-amber-700 font-semibold hover:underline disabled:opacity-50"
                              >
                                <PackagePlus className="h-3 w-3" />{' '}
                                {syncingPurchaseId === p.id
                                  ? 'Memproses...'
                                  : 'Terima ke Stok'}
                              </button>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-1.5">
                          {(p.pdf_data_url || p.has_pdf || p.pdf_file_name) && (
                            <button
                              onClick={async () => {
                                if (p.pdf_data_url) {
                                  openPdfAttachment(
                                    p.pdf_data_url,
                                    p.pdf_file_name || `${p.po_number}.pdf`
                                  );
                                  return;
                                }
                                try {
                                  const r = await fetch(
                                    `/api/konveksi?pdf_id=${encodeURIComponent(p.id)}`,
                                    { cache: 'no-store' }
                                  );
                                  const j = await r.json();
                                  if (j.ok && j.pdf_data_url) {
                                    openPdfAttachment(
                                      j.pdf_data_url,
                                      j.pdf_file_name || `${p.po_number}.pdf`
                                    );
                                  }
                                } catch {
                                  // ignore
                                }
                              }}
                              className="inline-flex items-center gap-1 rounded-lg border border-indigo-200 bg-indigo-50 px-2.5 py-1 text-[11px] font-semibold text-indigo-700 hover:bg-indigo-100"
                            >
                              <FileText className="h-3 w-3" /> PDF
                            </button>
                          )}
                          {Number(p.remaining_amount) > 0 && (
                            <button
                              onClick={() => {
                                setPayTarget(p);
                                setPayAmountInput(String(p.remaining_amount));
                                setPayDateInput(getTodayDateWIB());
                                setPayNoteInput('');
                              }}
                              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-2.5 py-1 text-[11px] font-semibold text-white hover:bg-emerald-700"
                            >
                              <Wallet className="h-3 w-3" /> Bayar
                            </button>
                          )}
                          <button
                            onClick={() => handleDelete(p.id, p.po_number)}
                            className="inline-flex items-center rounded-lg border border-slate-200 p-1 text-slate-400 hover:text-red-600 hover:border-red-200"
                            title="Hapus Nota"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </td>
                      </tr>
                      {isOpen && (
                        <tr key={`${p.id}-detail`} className="bg-slate-50/80">
                          <td colSpan={7} className="px-6 py-4 space-y-3">
                            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                              <div>
                                <div className="text-xs font-bold text-slate-700 mb-1.5">
                                  Rincian Barang ({p.konveksi_purchase_items?.length || 0} item)
                                </div>
                                <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
                                  {(p.konveksi_purchase_items || []).map((it, idx) => (
                                    <div
                                      key={it.id || idx}
                                      className="px-3 py-2 flex items-center justify-between text-xs"
                                    >
                                      <div>
                                        <span className="font-semibold text-slate-800">
                                          {it.item_name}
                                        </span>
                                        {it.sku && (
                                          <span className="ml-1.5 rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[10px] text-slate-600">
                                            {it.sku}
                                          </span>
                                        )}
                                        <span className="ml-1.5 text-slate-500">
                                          ({it.color} / {it.size})
                                        </span>
                                      </div>
                                      <div className="text-right whitespace-nowrap">
                                        {it.qty} pcs × {formatRupiah(it.unit_cost)} ={' '}
                                        <strong>
                                          {formatRupiah(
                                            it.subtotal ?? it.qty * it.unit_cost
                                          )}
                                        </strong>
                                      </div>
                                    </div>
                                  ))}
                                </div>
                              </div>

                              <div>
                                <div className="text-xs font-bold text-slate-700 mb-1.5">
                                  Riwayat Pembayaran ({p.konveksi_payments?.length || 0})
                                </div>
                                <div className="rounded-lg border border-slate-200 bg-white divide-y divide-slate-100">
                                  {(p.konveksi_payments || []).length === 0 ? (
                                    <div className="px-3 py-2 text-xs text-slate-400">
                                      Belum ada pembayaran dicatat.
                                    </div>
                                  ) : (
                                    p.konveksi_payments.map((pay) => (
                                      <div
                                        key={pay.id}
                                        className="px-3 py-2 flex items-center justify-between text-xs"
                                      >
                                        <div>
                                          <span className="font-medium text-slate-800">
                                            {pay.payment_date}
                                          </span>{' '}
                                          · {pay.payment_method}
                                          {pay.notes && (
                                            <div className="text-[11px] text-slate-500">
                                              {pay.notes}
                                            </div>
                                          )}
                                        </div>
                                        <span className="font-bold text-emerald-700">
                                          {formatRupiah(pay.amount)}
                                        </span>
                                      </div>
                                    ))
                                  )}
                                </div>
                                {p.notes && (
                                  <div className="mt-2 text-[11px] text-slate-600">
                                    <strong>Catatan:</strong> {p.notes}
                                  </div>
                                )}
                              </div>
                            </div>
                          </td>
                        </tr>
                      )}
                    </Fragment>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>
      </div>

      {/* Modal Catat Pembayaran / Pelunasan */}
      {payTarget && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
          <form
            onSubmit={handleAddPayment}
            className="w-full max-w-md rounded-2xl bg-white p-5 shadow-xl space-y-4"
          >
            <div>
              <h3 className="text-base font-bold text-slate-900">
                Catat Pembayaran / Pelunasan Konveksi
              </h3>
              <p className="text-xs text-slate-500 mt-0.5">
                {payTarget.po_number} · {payTarget.supplier_name} · Sisa:{' '}
                <strong className="text-red-600">
                  {formatRupiah(payTarget.remaining_amount)}
                </strong>
              </p>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Nominal Pembayaran (Rp) *
                </label>
                <input
                  type="number"
                  min={1}
                  max={payTarget.remaining_amount}
                  required
                  value={payAmountInput}
                  onChange={(e) => setPayAmountInput(e.target.value)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-bold"
                />
              </div>
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Tanggal Bayar
                  </label>
                  <input
                    type="date"
                    required
                    value={payDateInput}
                    onChange={(e) => setPayDateInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                  />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">
                    Metode Bayar
                  </label>
                  <select
                    value={payMethodInput}
                    onChange={(e) => setPayMethodInput(e.target.value)}
                    className="w-full rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs"
                  >
                    <option>Transfer Bank</option>
                    <option>BCA</option>
                    <option>Mandiri</option>
                    <option>BRI</option>
                    <option>Tunai / Cash</option>
                  </select>
                </div>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">
                  Catatan (No. Bukti Transfer, dll.)
                </label>
                <input
                  type="text"
                  value={payNoteInput}
                  onChange={(e) => setPayNoteInput(e.target.value)}
                  placeholder="Contoh: Pelunasan via m-Banking BCA"
                  className="w-full rounded-lg border border-slate-300 px-3 py-1.5 text-xs"
                />
              </div>
            </div>
            <div className="flex items-center justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setPayTarget(null)}
                className="rounded-lg border border-slate-300 px-3.5 py-2 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={savingPayment}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-60"
              >
                {savingPayment && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                Simpan Pembayaran
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
