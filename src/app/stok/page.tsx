'use client';

import { useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  Plus,
  Search,
  ArrowDownToLine,
  History,
  Boxes,
  CheckCircle2,
  AlertCircle,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Sparkles,
  ClipboardCheck,
  Printer,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import { escapeHtml } from '@/lib/number-parser';
import { getClientCache, setClientCache } from '@/lib/client-cache';
import TablePagination from '@/components/TablePagination';
const SmartRestockTab = dynamic(() => import('@/components/SmartRestockTab'), {
  ssr: false,
  loading: () => <div className="py-10 text-center text-xs text-slate-400">Memuat Smart Restock…</div>,
});
const StockOpnameTab = dynamic(() => import('@/components/StockOpnameTab'), {
  ssr: false,
  loading: () => <div className="py-10 text-center text-xs text-slate-400">Memuat Stock Opname…</div>,
});
const StockPeriodRekapPanel = dynamic(
  () => import('@/components/sheets/StockPeriodRekapPanel'),
  { ssr: false, loading: () => <div className="py-10 text-center text-xs text-slate-400">Memuat Rekap Periode…</div> }
);
const RestockMultiStorPanel = dynamic(
  () => import('@/components/sheets/RestockMultiStorPanel'),
  { ssr: false, loading: () => <div className="py-10 text-center text-xs text-slate-400">Memuat Multi-Stor…</div> }
);
import {
  InventoryMovementRow,
  ProductVariantWithProduct,
  UserRole,
} from '@/lib/types';

type StockSortKey =
  | 'sku'
  | 'product_name'
  | 'color'
  | 'hpp'
  | 'harga_fix'
  | 'harga_reseller'
  | 'stock_qty';

export default function StokPage() {
  const [activeTab, setActiveTab] = useState<'list' | 'restock' | 'opname' | 'rekap_periode' | 'multi_stor'>('list');
  const [variants, setVariants] = useState<ProductVariantWithProduct[]>([]);
  const [movements, setMovements] = useState<InventoryMovementRow[]>([]);
  const [role, setRole] = useState<UserRole>('admin_cs');
  const [canSeeHppFlag, setCanSeeHppFlag] = useState<boolean | null>(null);
  const [canEditStockFlag, setCanEditStockFlag] = useState<boolean | null>(null);
  const [isDemo, setIsDemo] = useState(false);
  const [search, setSearch] = useState('');
  const [sortBy, setSortBy] = useState<StockSortKey>('sku');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [stockPage, setStockPage] = useState(1);
  const [stockPageSize, setStockPageSize] = useState(50);
  const [selectedLabelIds, setSelectedLabelIds] = useState<Set<string>>(new Set());
  const [labelCopies, setLabelCopies] = useState(1);
  const [activeForm, setActiveForm] = useState<'none' | 'add_product' | 'stock_in'>('none');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Form Tambah Produk / Varian
  const [prodName, setProdName] = useState('');
  const [category, setCategory] = useState('Atasan Wanita');
  const [sku, setSku] = useState('');
  const [color, setColor] = useState('');
  const [size, setSize] = useState('All Size');
  const [hpp, setHpp] = useState('50000');
  const [hargaFix, setHargaFix] = useState('119000');
  const [hargaReseller, setHargaReseller] = useState('90000');
  const [initialStock, setInitialStock] = useState('20');
  const [minAlert, setMinAlert] = useState('5');

  // Form Barang Masuk
  const [selectedVariantId, setSelectedVariantId] = useState('');
  const [inQty, setInQty] = useState('10');
  const [inNotes, setInNotes] = useState('');

  async function loadStock(useCache = false) {
    if (useCache) {
      const cached = getClientCache<{
        variants?: ProductVariantWithProduct[];
        movements?: InventoryMovementRow[];
        role?: UserRole;
        can_see_hpp?: boolean;
        can_edit_stock?: boolean;
        is_demo?: boolean;
      }>('stock:list', 90_000);
      if (cached) {
        setVariants(cached.variants ?? []);
        setMovements(cached.movements ?? []);
        setRole(cached.role ?? 'admin_cs');
        if (typeof cached.can_see_hpp === 'boolean') setCanSeeHppFlag(cached.can_see_hpp);
        if (typeof cached.can_edit_stock === 'boolean') setCanEditStockFlag(cached.can_edit_stock);
        setIsDemo(Boolean(cached.is_demo));
        if (!selectedVariantId && cached.variants && cached.variants.length > 0) {
          setSelectedVariantId(cached.variants[0].id);
        }
      }
    }

    try {
      const res = await fetch('/api/stock', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setVariants(json.variants ?? []);
        setMovements(json.movements ?? []);
        setRole(json.role ?? 'admin_cs');
        if (typeof json.can_see_hpp === 'boolean') setCanSeeHppFlag(json.can_see_hpp);
        if (typeof json.can_edit_stock === 'boolean') setCanEditStockFlag(json.can_edit_stock);
        setIsDemo(Boolean(json.is_demo));
        setClientCache('stock:list', json);
        if (!selectedVariantId && json.variants?.length > 0) {
          setSelectedVariantId(json.variants[0].id);
        }
      }
    } catch (err) {
      console.error(err);
    }
  }

  useEffect(() => {
    loadStock(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const [submittingStock, setSubmittingStock] = useState(false);

  async function handleCreateProduct(e: React.FormEvent) {
    e.preventDefault();
    if (submittingStock) return;
    setSubmittingStock(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/stock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_product_variant',
          product_name: prodName,
          category,
          sku,
          color,
          size,
          hpp: isOwner ? Number(hpp) : 0,
          harga_fix: Number(hargaFix),
          harga_reseller: Number(hargaReseller),
          initial_stock: Number(initialStock),
          min_stock_alert: Number(minAlert),
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setProdName('');
        setSku('');
        setColor('');
        setActiveForm('none');
        loadStock();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan produk.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menghubungi server saat menyimpan produk.' });
    } finally {
      setSubmittingStock(false);
    }
  }

  async function handleStockIn(e: React.FormEvent) {
    e.preventDefault();
    if (submittingStock) return;
    setSubmittingStock(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/stock', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'stock_in',
          variant_id: selectedVariantId,
          qty: Number(inQty),
          notes: inNotes,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setInNotes('');
        setActiveForm('none');
        loadStock();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal mencatat barang masuk.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menghubungi server saat mencatat barang masuk.' });
    } finally {
      setSubmittingStock(false);
    }
  }

  function toggleSort(key: StockSortKey) {
    if (sortBy === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir(
        key === 'sku' || key === 'product_name' || key === 'color' || key === 'stock_qty'
          ? 'asc'
          : 'desc'
      );
    }
  }

  function renderSortIcon(key: StockSortKey) {
    if (sortBy !== key) {
      return <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 inline ml-1" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3.5 h-3.5 text-indigo-600 inline ml-1" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-indigo-600 inline ml-1" />
    );
  }

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return variants
      .filter((v) => {
        return (
          !q ||
          v.sku.toLowerCase().includes(q) ||
          v.product_name.toLowerCase().includes(q) ||
          v.color.toLowerCase().includes(q)
        );
      })
      .slice()
      .sort((a, b) => {
        const dir = sortDir === 'asc' ? 1 : -1;
        switch (sortBy) {
          case 'sku':
            return a.sku.localeCompare(b.sku, 'id', { numeric: true }) * dir;
          case 'product_name':
            return (
              a.product_name.localeCompare(b.product_name, 'id', { numeric: true }) *
                dir || a.sku.localeCompare(b.sku, 'id', { numeric: true })
            );
          case 'color':
            return a.color.localeCompare(b.color, 'id', { numeric: true }) * dir;
          case 'hpp':
            return (a.hpp - b.hpp) * dir;
          case 'harga_fix':
            return (a.harga_fix - b.harga_fix) * dir;
          case 'harga_reseller':
            return (a.harga_reseller - b.harga_reseller) * dir;
          case 'stock_qty':
            return (a.stock_qty - b.stock_qty) * dir;
          default:
            return 0;
        }
      });
  }, [variants, search, sortBy, sortDir]);

  const isOwner = canSeeHppFlag ?? role === 'owner';
  const canEditStock =
    canEditStockFlag ?? (role === 'owner' || role === 'admin_gudang');

  function handlePrintSkuLabels(targetVariants: ProductVariantWithProduct[], copies = 1) {
    if (targetVariants.length === 0) return;
    const w = window.open('', '_blank', 'width=820,height=700');
    if (!w) return;
    const safeCopies = Math.min(50, Math.max(1, Math.round(copies)));
    const cards: string[] = [];
    for (const v of targetVariants) {
      for (let i = 0; i < safeCopies; i++) {
        cards.push(`
          <div class="label">
            <div class="brand">SAPAPA • LABEL SKU GUDANG</div>
            <div class="sku">${escapeHtml(v.sku)}</div>
            <div class="prod">${escapeHtml(v.product_name)}</div>
            <div class="meta">
              <span class="chip">${escapeHtml(v.color || '-')}</span>
              <span class="chip sz">${escapeHtml(v.size || 'All Size')}</span>
              ${v.rack_location ? `<span class="chip">RAK ${escapeHtml(v.rack_location)}</span>` : ''}
            </div>
            <div class="bars">||||| || ||| | |||| ||| || | ||||| ||| ||||</div>
          </div>`);
      }
    }
    w.document.write(`<!doctype html><html><head><title>Cetak Label SKU — SAPAPA</title>
      <style>
        @page{margin:8mm}
        body{font-family:system-ui,sans-serif;margin:0;padding:12px;background:#fff;color:#0f172a}
        .grid{display:grid;grid-template-columns:repeat(3,1fr);gap:8px}
        .label{border:1.5px solid #0f172a;border-radius:6px;padding:8px 10px;page-break-inside:avoid;display:flex;flex-direction:column;gap:3px}
        .brand{font-size:8px;font-weight:700;letter-spacing:1px;color:#475569;border-bottom:1px dashed #cbd5e1;padding-bottom:3px}
        .sku{font-family:ui-monospace,monospace;font-size:15px;font-weight:900;letter-spacing:0.3px;margin-top:2px;word-break:break-all}
        .prod{font-size:11px;font-weight:600;color:#1e293b;line-height:1.25}
        .meta{display:flex;gap:6px;margin-top:3px;flex-wrap:wrap}
        .chip{font-size:11px;font-weight:800;padding:2px 7px;border-radius:4px;border:1px solid #0f172a;background:#f8fafc}
        .chip.sz{background:#0f172a;color:#fff}
        .bars{font-family:ui-monospace,monospace;font-size:11px;letter-spacing:1px;color:#0f172a;margin-top:4px;text-align:center;overflow:hidden;white-space:nowrap}
      </style></head><body>
      <div class="grid">${cards.join('')}</div>
      <script>window.print();</script></body></html>`);
    w.document.close();
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Manajemen Stok &amp; Harga Fix
          </h1>
          <p className="text-sm text-slate-500">
            Cek ketersediaan SKU, warna, ukuran, Harga Fix, Harga Reseller
            {isOwner ? ', HPP, dan riwayat mutasi stok' : ''}.
            {isDemo && ' (Mode Demo)'}
          </p>
        </div>

        {canEditStock && activeTab === 'list' && (
          <div className="flex flex-wrap gap-2">
            <button
              onClick={() =>
                setActiveForm(activeForm === 'stock_in' ? 'none' : 'stock_in')
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs"
            >
              <ArrowDownToLine className="w-4 h-4" />
              Catat Barang Masuk
            </button>
            <button
              onClick={() =>
                setActiveForm(activeForm === 'add_product' ? 'none' : 'add_product')
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
            >
              <Plus className="w-4 h-4" />
              Tambah Produk / SKU
            </button>
          </div>
        )}
      </div>

      {/* Tabs Stok: Daftar Stok | Smart Restock PO | Stock Opname */}
      {canEditStock && (
        <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
          <button
            type="button"
            onClick={() => setActiveTab('list')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
              activeTab === 'list'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Boxes className="w-4 h-4" />
            Daftar Stok &amp; Mutasi ({variants.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('restock')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
              activeTab === 'restock'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <Sparkles className="w-4 h-4" />
            Smart Restock &amp; PO Konveksi
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('opname')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
              activeTab === 'opname'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <ClipboardCheck className="w-4 h-4" />
            Stock Opname Gudang
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('rekap_periode')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
              activeTab === 'rekap_periode'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <History className="w-4 h-4" />
            Rekap Mutasi Periode
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('multi_stor')}
            className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
              activeTab === 'multi_stor'
                ? 'bg-indigo-600 text-white shadow-xs'
                : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
            }`}
          >
            <ArrowDownToLine className="w-4 h-4" />
            Barang Masuk (Stor 1–4)
          </button>
        </div>
      )}

      {activeTab === 'restock' && canEditStock ? (
        <SmartRestockTab />
      ) : activeTab === 'opname' && canEditStock ? (
        <StockOpnameTab
          variants={variants}
          isOwner={isOwner}
          onStockUpdated={loadStock}
        />
      ) : activeTab === 'rekap_periode' ? (
        <StockPeriodRekapPanel />
      ) : activeTab === 'multi_stor' && canEditStock ? (
        <RestockMultiStorPanel variants={variants} onSaved={loadStock} />
      ) : (
        <div className="space-y-6">

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center gap-2.5 text-sm ${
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

      {/* Form Tambah Produk / Varian */}
      {activeForm === 'add_product' && (
        <form
          onSubmit={handleCreateProduct}
          className="bg-white rounded-2xl p-5 border border-indigo-200 shadow-xs space-y-4"
        >
          <h2 className="text-base font-bold text-slate-900">
            Tambah Produk & Varian SKU Baru
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nama Produk *
              </label>
              <input
                required
                value={prodName}
                onChange={(e) => setProdName(e.target.value)}
                placeholder="Contoh: Blouse Crinkle Airflow"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Kategori
              </label>
              <input
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Kode SKU *
              </label>
              <input
                required
                value={sku}
                onChange={(e) => setSku(e.target.value.toUpperCase())}
                placeholder="Contoh: BLC-BW-L"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono uppercase"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Warna
              </label>
              <input
                value={color}
                onChange={(e) => setColor(e.target.value)}
                placeholder="Broken White"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Ukuran
              </label>
              <input
                value={size}
                onChange={(e) => setSize(e.target.value)}
                placeholder="M / L / All Size"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            {isOwner && (
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  HPP (Modal)
                </label>
                <input
                  type="number"
                  value={hpp}
                  onChange={(e) => setHpp(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
            )}
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Harga Fix (Jual)
              </label>
              <input
                type="number"
                value={hargaFix}
                onChange={(e) => setHargaFix(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Harga Reseller
              </label>
              <input
                type="number"
                value={hargaReseller}
                onChange={(e) => setHargaReseller(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Stok Awal
                </label>
                <input
                  type="number"
                  value={initialStock}
                  onChange={(e) => setInitialStock(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Min. Alert
                </label>
                <input
                  type="number"
                  value={minAlert}
                  onChange={(e) => setMinAlert(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setActiveForm('none')}
              className="px-4 py-2 rounded-xl text-sm text-slate-600 hover:bg-slate-100"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submittingStock}
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {submittingStock ? 'Menyimpan...' : 'Simpan Produk & SKU'}
            </button>
          </div>
        </form>
      )}

      {/* Form Barang Masuk */}
      {activeForm === 'stock_in' && (
        <form
          onSubmit={handleStockIn}
          className="bg-white rounded-2xl p-5 border border-emerald-200 shadow-xs space-y-4"
        >
          <h2 className="text-base font-bold text-slate-900">
            Catat Barang Masuk (Restock)
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Pilih SKU Varian *
              </label>
              <select
                value={selectedVariantId}
                onChange={(e) => setSelectedVariantId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                {variants.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.sku} — {v.product_name} ({v.color}/{v.size})
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Jumlah Masuk (pcs) *
              </label>
              <input
                type="number"
                min={1}
                required
                value={inQty}
                onChange={(e) => setInQty(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Catatan / Sumber
              </label>
              <input
                value={inNotes}
                onChange={(e) => setInNotes(e.target.value)}
                placeholder="Misal: Restock Konveksi Batch 4"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setActiveForm('none')}
              className="px-4 py-2 rounded-xl text-sm text-slate-600 hover:bg-slate-100"
            >
              Batal
            </button>
            <button
              type="submit"
              disabled={submittingStock}
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              {submittingStock ? 'Menyimpan...' : 'Tambah Stok'}
            </button>
          </div>
        </form>
      )}

      {/* Search & Daftar Stok */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <Boxes className="w-5 h-5 text-indigo-600" />
            Daftar Varian &amp; Harga ({filtered.length})
          </h2>
          <div className="flex flex-wrap items-center gap-2">
            <div className="flex items-center gap-1.5">
              <span className="text-xs font-medium text-slate-500">Urutkan:</span>
              <select
                value={sortBy}
                onChange={(e) => setSortBy(e.target.value as StockSortKey)}
                className="px-2.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700"
              >
                <option value="sku">Kode SKU</option>
                <option value="product_name">Nama Produk</option>
                <option value="color">Warna</option>
                <option value="stock_qty">Stok</option>
                {isOwner && <option value="hpp">HPP</option>}
                <option value="harga_fix">Harga Fix</option>
                <option value="harga_reseller">Harga Reseller</option>
              </select>
              <button
                type="button"
                onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                className="inline-flex items-center gap-1 px-2.5 py-2 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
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
            {selectedLabelIds.size > 0 && (
              <div className="inline-flex items-center gap-1.5 bg-indigo-50 border border-indigo-200 rounded-xl px-2.5 py-1">
                <span className="text-[11px] font-bold text-indigo-900">
                  {selectedLabelIds.size} SKU
                </span>
                <input
                  type="number"
                  min={1}
                  max={50}
                  value={labelCopies}
                  onChange={(e) => setLabelCopies(Math.max(1, Number(e.target.value)))}
                  title="Jumlah lembar per SKU"
                  className="w-11 px-1.5 py-0.5 rounded border border-indigo-300 text-xs font-bold text-center bg-white"
                />
                <span className="text-[10px] text-indigo-700">×</span>
                <button
                  type="button"
                  onClick={() =>
                    handlePrintSkuLabels(
                      variants.filter((v) => selectedLabelIds.has(v.id)),
                      labelCopies
                    )
                  }
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-700"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Cetak Label
                </button>
              </div>
            )}
            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari SKU, nama produk, warna..."
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th className="px-3 py-3 w-9 text-center">
                  <input
                    type="checkbox"
                    checked={
                      filtered.length > 0 &&
                      filtered.every((v) => selectedLabelIds.has(v.id))
                    }
                    onChange={() => {
                      const allSel =
                        filtered.length > 0 &&
                        filtered.every((v) => selectedLabelIds.has(v.id));
                      setSelectedLabelIds((prev) => {
                        const next = new Set(prev);
                        for (const v of filtered) {
                          if (allSel) next.delete(v.id);
                          else next.add(v.id);
                        }
                        return next;
                      });
                    }}
                    title="Pilih SKU untuk cetak label stiker gudang"
                    className="rounded border-slate-300 text-indigo-600 cursor-pointer"
                  />
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('sku')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    SKU{renderSortIcon('sku')}
                  </button>
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('product_name')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Produk{renderSortIcon('product_name')}
                  </button>
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('color')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Warna / Size{renderSortIcon('color')}
                  </button>
                </th>
                <th className="px-3 py-3 font-semibold uppercase">Rak</th>
                {isOwner && (
                  <th className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('hpp')}
                      className="hover:text-indigo-700 font-semibold uppercase"
                    >
                      HPP{renderSortIcon('hpp')}
                    </button>
                  </th>
                )}
                <th className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('harga_fix')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Harga Fix{renderSortIcon('harga_fix')}
                  </button>
                </th>
                <th className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('harga_reseller')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Harga Reseller{renderSortIcon('harga_reseller')}
                  </button>
                </th>
                <th className="px-4 py-3 text-right">
                  <button
                    type="button"
                    onClick={() => toggleSort('stock_qty')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Stok{renderSortIcon('stock_qty')}
                  </button>
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(stockPageSize > 0
                ? filtered.slice(
                    (Math.min(stockPage, Math.max(1, Math.ceil(filtered.length / stockPageSize))) - 1) *
                      stockPageSize,
                    Math.min(stockPage, Math.max(1, Math.ceil(filtered.length / stockPageSize))) *
                      stockPageSize
                  )
                : filtered
              ).map((v) => {
                const isLow = v.stock_qty <= v.min_stock_alert;
                const isChecked = selectedLabelIds.has(v.id);
                return (
                  <tr
                    key={v.id}
                    className={isChecked ? 'bg-indigo-50/50' : 'hover:bg-slate-50'}
                  >
                    <td className="px-3 py-3 text-center">
                      <input
                        type="checkbox"
                        checked={isChecked}
                        onChange={() =>
                          setSelectedLabelIds((prev) => {
                            const next = new Set(prev);
                            if (next.has(v.id)) next.delete(v.id);
                            else next.add(v.id);
                            return next;
                          })
                        }
                        className="rounded border-slate-300 text-indigo-600 cursor-pointer"
                      />
                    </td>
                    <td className="px-4 py-3 font-mono text-xs font-semibold text-slate-800">
                      <div className="flex items-center gap-1.5">
                        <span>{v.sku}</span>
                        <button
                          type="button"
                          onClick={() => handlePrintSkuLabels([v], 1)}
                          title={`Cetak label stiker ${v.sku}`}
                          className="p-1 rounded text-slate-400 hover:text-indigo-700 hover:bg-indigo-50"
                        >
                          <Printer className="w-3 h-3" />
                        </button>
                      </div>
                    </td>
                    <td className="px-4 py-3 font-medium text-slate-900">
                      <div className="flex items-center gap-2.5">
                        {v.image_url && (
                          <img
                            src={v.image_url}
                            alt={v.product_name}
                            loading="lazy"
                            className="w-9 h-9 rounded-lg object-cover border border-slate-200 bg-slate-100 shrink-0"
                          />
                        )}
                        <span>{v.product_name}</span>
                      </div>
                    </td>
                    <td className="px-4 py-3 text-slate-600">
                      {v.color} / {v.size}
                    </td>
                    <td className="px-3 py-3">
                      {canEditStock ? (
                        <input
                          defaultValue={v.rack_location || ''}
                          placeholder="A-01"
                          onBlur={async (e) => {
                            const nextVal = e.target.value.trim().toUpperCase();
                            if (nextVal === (v.rack_location || '')) return;
                            const res = await fetch('/api/stock', {
                              method: 'PATCH',
                              headers: { 'Content-Type': 'application/json' },
                              body: JSON.stringify({
                                variant_id: v.id,
                                rack_location: nextVal || null,
                              }),
                            });
                            const json = await res.json();
                            if (json.ok) {
                              setVariants((prev) =>
                                prev.map((row) =>
                                  row.id === v.id ? { ...row, rack_location: nextVal || null } : row
                                )
                              );
                            } else {
                              setFeedback({
                                type: 'error',
                                text: json.error || 'Gagal menyimpan lokasi rak.',
                              });
                            }
                          }}
                          className="w-16 px-2 py-1 rounded-lg border border-slate-200 font-mono text-xs uppercase bg-slate-50 focus:bg-white focus:border-indigo-500 focus:outline-none"
                        />
                      ) : (
                        <span className="font-mono text-xs text-slate-500">
                          {v.rack_location || '-'}
                        </span>
                      )}
                    </td>
                    {isOwner && (
                      <td className="px-4 py-3 text-right text-slate-500">
                        {formatRupiah(v.hpp)}
                      </td>
                    )}
                    <td className="px-4 py-3 text-right font-semibold text-slate-900">
                      {formatRupiah(v.harga_fix)}
                    </td>
                    <td className="px-4 py-3 text-right font-medium text-indigo-600">
                      {formatRupiah(v.harga_reseller)}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <span
                        className={`inline-flex px-2.5 py-0.5 rounded-full text-xs font-bold ${
                          isLow
                            ? 'bg-rose-100 text-rose-700'
                            : 'bg-emerald-100 text-emerald-700'
                        }`}
                      >
                        {v.stock_qty} pcs
                      </span>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <TablePagination
          totalItems={filtered.length}
          page={stockPage}
          pageSize={stockPageSize}
          onPageChange={setStockPage}
          onPageSizeChange={setStockPageSize}
          itemLabel="SKU"
        />
      </div>

      {/* Riwayat Mutasi Stok */}
      {canEditStock && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <History className="w-5 h-5 text-slate-600" />
          <h2 className="text-base font-bold text-slate-900">
            Riwayat Mutasi Stok Terbaru
          </h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th className="px-4 py-3">SKU</th>
                <th className="px-4 py-3">Tipe</th>
                <th className="px-4 py-3 text-right">Perubahan</th>
                <th className="px-4 py-3">Referensi</th>
                <th className="px-4 py-3">Catatan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {movements.map((m) => (
                <tr key={m.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 font-mono text-xs font-semibold">
                    {m.sku}
                  </td>
                  <td className="px-4 py-2.5 text-xs uppercase font-medium text-slate-600">
                    {m.movement_type}
                  </td>
                  <td
                    className={`px-4 py-2.5 text-right font-bold ${
                      m.qty_change >= 0 ? 'text-emerald-600' : 'text-rose-600'
                    }`}
                  >
                    {m.qty_change >= 0 ? `+${m.qty_change}` : m.qty_change}
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-500">
                    {m.reference_id || m.reference_type || '-'}
                  </td>
                  <td className="px-4 py-2.5 text-slate-600">{m.notes || '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
      )}
        </div>
      )}
    </div>
  );
}
