'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { getClientCache, setClientCache } from '@/lib/client-cache';
import { parseIdNumber } from '@/lib/number-parser';
import TablePagination from '@/components/TablePagination';
const SalesMatrixGilfanPanel = dynamic(
  () => import('@/components/sheets/SalesMatrixGilfanPanel'),
  { ssr: false, loading: () => <div className="py-10 text-center text-xs text-slate-400">Memuat Matriks Penjualan…</div> }
);
import {
  Calculator,
  Plus,
  Search,
  Trash2,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Pencil,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Layers,
  Table2,
  Save,
  X,
  Download,
  UploadCloud,
  BarChart3,
  Package,
  TrendingUp,
  RefreshCw,
  Camera,
  Image as ImageIcon,
  Archive,
  ArchiveRestore,
  Radio,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import {
  calculateChannelMargin,
  DEFAULT_MARKETPLACE_FEES,
} from '@/lib/margin';
import {
  Channel,
  MarketplaceFeeSetting,
  ProductVariantWithProduct,
} from '@/lib/types';
const ProductSalesTab = dynamic(() => import('@/components/ProductSalesTab'), {
  ssr: false,
  loading: () => <div className="py-10 text-center text-xs text-slate-400">Memuat Data Penjualan…</div>,
});
const SkuProfitAnalyticsPanel = dynamic(
  () => import('@/components/produk/SkuProfitAnalyticsPanel'),
  { ssr: false, loading: () => <div className="py-10 text-center text-xs text-slate-400">Memuat Analisa Profit SKU…</div> }
);
const VisualPhotoMatcherModal = dynamic(
  () => import('@/components/integrasi/VisualPhotoMatcherModal'),
  { ssr: false }
);

interface DraftVariant {
  sku: string;
  color: string;
  size: string;
  hpp: string;
  packing_cost: string;
  harga_jual_shopee: string;
  harga_jual_tiktok: string;
  harga_jual_lazada: string;
  harga_reseller: string;
  initial_stock: string;
}

const EMPTY_VARIANT: DraftVariant = {
  sku: '',
  color: '',
  size: 'All Size',
  hpp: '60000',
  packing_cost: '0',
  harga_jual_shopee: '129000',
  harga_jual_tiktok: '125000',
  harga_jual_lazada: '129000',
  harga_reseller: '95000',
  initial_stock: '20',
};

type ProductSortKey =
  | 'sku'
  | 'product_name'
  | 'stock_qty'
  | 'hpp_total'
  | 'shopee_price'
  | 'shopee_margin'
  | 'tiktok_price'
  | 'tiktok_margin'
  | 'lazada_price'
  | 'reseller_price';

interface InlineEditDraft {
  hpp: number;
  packing_cost: number;
  harga_jual_shopee: number;
  harga_jual_tiktok: number;
  harga_jual_lazada: number;
  harga_reseller: number;
  min_stock_alert: number;
}

type BulkAdjustMode = 'set' | 'delta_rp' | 'delta_pct';

export default function ProdukMarginPage() {
  const [activeTab, setActiveTab] = useState<'master' | 'sku_profit' | 'sales' | 'matrix_gilfan'>('master');
  const [catalogView, setCatalogView] = useState<'live' | 'archived'>('live');
  const [archiveSubFilter, setArchiveSubFilter] = useState<'all' | 'habis' | 'tidak_live'>('all');
  const [archivingBusy, setArchivingBusy] = useState(false);
  const [variants, setVariants] = useState<ProductVariantWithProduct[]>([]);
  const [feeSettings, setFeeSettings] = useState<Record<Channel, MarketplaceFeeSetting>>(
    DEFAULT_MARKETPLACE_FEES
  );
  const [isDemo, setIsDemo] = useState(false);
  const [canSeeFinance, setCanSeeFinance] = useState(false);
  const [search, setSearch] = useState('');
  const [filterProduct, setFilterProduct] = useState('all');
  const [sortBy, setSortBy] = useState<ProductSortKey>('product_name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [prodPage, setProdPage] = useState(1);
  const [prodPageSize, setProdPageSize] = useState(50);
  const [showForm, setShowForm] = useState(false);
  const [showCalc, setShowCalc] = useState(false);
  const [showPhotoMatcher, setShowPhotoMatcher] = useState(false);
  const [zoomPhoto, setZoomPhoto] = useState<{
    url: string;
    title: string;
    subtitle: string;
    source?: string | null;
  } | null>(null);
  const [calcHpp, setCalcHpp] = useState('65000');
  const [calcPacking, setCalcPacking] = useState('0');
  const [calcAdsPerPcs, setCalcAdsPerPcs] = useState('5000');
  const [calcTargetMargin, setCalcTargetMargin] = useState('25');
  const [calcPrice, setCalcPrice] = useState('129000');
  const [editingVariant, setEditingVariant] =
    useState<ProductVariantWithProduct | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Edit Massal: Checklist + Panel Massal + Mode Tabel Inline + Import Excel
  const excelInputRef = useRef<HTMLInputElement>(null);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [bulkMode, setBulkMode] = useState<BulkAdjustMode>('set');
  const [bulkHpp, setBulkHpp] = useState('');
  const [bulkPacking, setBulkPacking] = useState('');
  const [bulkShopee, setBulkShopee] = useState('');
  const [bulkTiktok, setBulkTiktok] = useState('');
  const [bulkLazada, setBulkLazada] = useState('');
  const [bulkReseller, setBulkReseller] = useState('');
  const [bulkMinStock, setBulkMinStock] = useState('');
  const [bulkCategory, setBulkCategory] = useState('');
  const [savingBulk, setSavingBulk] = useState(false);

  const [inlineEditMode, setInlineEditMode] = useState(false);
  const [inlineDrafts, setInlineDrafts] = useState<Record<string, InlineEditDraft>>({});
  const [savingInline, setSavingInline] = useState(false);
  const [syncingCatalog, setSyncingCatalog] = useState(false);

  // Add Product Multi-Variant Form
  const [productName, setProductName] = useState('');
  const [category, setCategory] = useState('Atasan Wanita');
  const [draftVariants, setDraftVariants] = useState<DraftVariant[]>([
    { ...EMPTY_VARIANT },
  ]);

  async function loadData(useCache = false) {
    if (useCache) {
      const cached = getClientCache<{
        is_demo?: boolean;
        can_see_finance?: boolean;
        variants?: ProductVariantWithProduct[];
        fee_settings?: MarketplaceFeeSetting[];
      }>('produk:list', 90_000);
      if (cached) {
        setIsDemo(Boolean(cached.is_demo));
        setCanSeeFinance(Boolean(cached.can_see_finance));
        setVariants(cached.variants ?? []);
        if (Array.isArray(cached.fee_settings)) {
          const map = { ...DEFAULT_MARKETPLACE_FEES };
          for (const f of cached.fee_settings) {
            map[f.channel] = f;
          }
          setFeeSettings(map);
        }
      }
    }

    try {
      const res = await fetch('/api/produk', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setIsDemo(Boolean(json.is_demo));
        setCanSeeFinance(Boolean(json.can_see_finance));
        setVariants(json.variants ?? []);
        if (Array.isArray(json.fee_settings)) {
          const map = { ...DEFAULT_MARKETPLACE_FEES };
          for (const f of json.fee_settings as MarketplaceFeeSetting[]) {
            map[f.channel] = f;
          }
          setFeeSettings(map);
        }
        setClientCache('produk:list', json);
      }
    } catch (err) {
      console.error(err);
    }
  }

  useEffect(() => {
    loadData(true);
  }, []);

  function updateDraft(idx: number, field: keyof DraftVariant, val: string) {
    setDraftVariants((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, [field]: val } : item))
    );
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);

    if (isDemo) {
      const added: ProductVariantWithProduct[] = draftVariants.map((d, i) => ({
        id: `var-demo-${Date.now()}-${i}`,
        product_id: `prod-demo-${Date.now()}`,
        product_name: productName,
        category,
        sku: d.sku.toUpperCase(),
        color: d.color || '-',
        size: d.size || 'All Size',
        hpp: Number(d.hpp || 0),
        packing_cost: Number(d.packing_cost || 0),
        harga_jual_shopee: Number(d.harga_jual_shopee || 0),
        harga_jual_tiktok: Number(d.harga_jual_tiktok || 0),
        harga_jual_lazada: Number(d.harga_jual_lazada || 0),
        harga_fix: Number(d.harga_jual_shopee || 0),
        harga_reseller: Number(d.harga_reseller || 0),
        stock_qty: Number(d.initial_stock || 0),
        min_stock_alert: 5,
      }));
      setVariants((prev) => [...added, ...prev]);
      setFeedback({
        type: 'success',
        text: `Mode Demo: Produk "${productName}" (${added.length} varian) ditambahkan.`,
      });
      setProductName('');
      setDraftVariants([{ ...EMPTY_VARIANT }]);
      setShowForm(false);
      return;
    }

    const res = await fetch('/api/produk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        product_name: productName,
        category,
        variants: draftVariants.map((d) => ({
          sku: d.sku,
          color: d.color,
          size: d.size,
          hpp: Number(d.hpp || 0),
          packing_cost: Number(d.packing_cost || 0),
          harga_jual_shopee: Number(d.harga_jual_shopee || 0),
          harga_jual_tiktok: Number(d.harga_jual_tiktok || 0),
          harga_jual_lazada: Number(d.harga_jual_lazada || 0),
          harga_fix: Number(d.harga_jual_shopee || 0),
          harga_reseller: Number(d.harga_reseller || 0),
          initial_stock: Number(d.initial_stock || 0),
        })),
      }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      setProductName('');
      setDraftVariants([{ ...EMPTY_VARIANT }]);
      setShowForm(false);
      loadData();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan produk.' });
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingVariant) return;
    setFeedback(null);

    if (isDemo) {
      setVariants((prev) =>
        prev.map((v) => (v.id === editingVariant.id ? editingVariant : v))
      );
      setFeedback({
        type: 'success',
        text: `Mode Demo: Harga & HPP ${editingVariant.sku} diperbarui.`,
      });
      setEditingVariant(null);
      return;
    }

    const res = await fetch('/api/produk', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        variant_id: editingVariant.id,
        ...(canSeeFinance
          ? {
              hpp: editingVariant.hpp,
              packing_cost: editingVariant.packing_cost ?? 0,
            }
          : {}),
        harga_jual_shopee: editingVariant.harga_jual_shopee ?? editingVariant.harga_fix,
        harga_jual_tiktok: editingVariant.harga_jual_tiktok ?? editingVariant.harga_fix,
        harga_jual_lazada: editingVariant.harga_jual_lazada ?? editingVariant.harga_fix,
        harga_fix: editingVariant.harga_jual_shopee ?? editingVariant.harga_fix,
        harga_reseller: editingVariant.harga_reseller,
      }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      setEditingVariant(null);
      loadData();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal memperbarui varian.' });
    }
  }

  function toggleSort(key: ProductSortKey) {
    if (sortBy === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir(
        key === 'sku' || key === 'product_name' || key === 'stock_qty'
          ? 'asc'
          : 'desc'
      );
    }
  }

  function renderSortIcon(key: ProductSortKey) {
    if (sortBy !== key) {
      return <ArrowUpDown className="w-3.5 h-3.5 text-slate-400 inline ml-1" />;
    }
    return sortDir === 'asc' ? (
      <ArrowUp className="w-3.5 h-3.5 text-indigo-600 inline ml-1" />
    ) : (
      <ArrowDown className="w-3.5 h-3.5 text-indigo-600 inline ml-1" />
    );
  }

  const liveVariants = useMemo(
    () => variants.filter((v) => v.is_live_marketplace !== false),
    [variants]
  );

  const archivedVariants = useMemo(
    () => variants.filter((v) => v.is_live_marketplace === false),
    [variants]
  );

  const liveProductCount = useMemo(
    () => new Set(liveVariants.map((v) => v.product_id)).size,
    [liveVariants]
  );

  const archivedProductCount = useMemo(
    () => new Set(archivedVariants.map((v) => v.product_id)).size,
    [archivedVariants]
  );

  const habisArchiveCount = useMemo(
    () => archivedVariants.filter((v) => v.archive_reason === 'habis').length,
    [archivedVariants]
  );

  const tidakLiveArchiveCount = useMemo(
    () => archivedVariants.filter((v) => v.archive_reason !== 'habis').length,
    [archivedVariants]
  );

  const activeViewVariants = useMemo(() => {
    if (catalogView === 'live') return liveVariants;
    if (archiveSubFilter === 'habis') {
      return archivedVariants.filter((v) => v.archive_reason === 'habis');
    }
    if (archiveSubFilter === 'tidak_live') {
      return archivedVariants.filter((v) => v.archive_reason !== 'habis');
    }
    return archivedVariants;
  }, [catalogView, archiveSubFilter, liveVariants, archivedVariants]);

  const productNames = useMemo(
    () =>
      Array.from(
        new Set(activeViewVariants.map((v) => v.product_name).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b, 'id')),
    [activeViewVariants]
  );

  const filtered = useMemo(() => {
    const q = search.toLowerCase();
    return activeViewVariants
      .filter((v) => {
        if (filterProduct !== 'all' && v.product_name !== filterProduct) {
          return false;
        }
        return (
          !q ||
          v.sku.toLowerCase().includes(q) ||
          v.product_name.toLowerCase().includes(q) ||
          v.color.toLowerCase().includes(q) ||
          v.category.toLowerCase().includes(q)
        );
      })
      .slice()
      .sort((a, b) => {
        const dir = sortDir === 'asc' ? 1 : -1;
        const packA = a.packing_cost ?? 0;
        const packB = b.packing_cost ?? 0;
        const shA = a.harga_jual_shopee ?? a.harga_fix;
        const shB = b.harga_jual_shopee ?? b.harga_fix;
        const ttA = a.harga_jual_tiktok ?? a.harga_fix;
        const ttB = b.harga_jual_tiktok ?? b.harga_fix;
        const lzA = a.harga_jual_lazada ?? a.harga_fix;
        const lzB = b.harga_jual_lazada ?? b.harga_fix;

        switch (sortBy) {
          case 'sku':
            return a.sku.localeCompare(b.sku, 'id', { numeric: true }) * dir;
          case 'product_name':
            return (
              a.product_name.localeCompare(b.product_name, 'id', { numeric: true }) *
                dir || a.sku.localeCompare(b.sku, 'id', { numeric: true })
            );
          case 'stock_qty':
            return (a.stock_qty - b.stock_qty) * dir;
          case 'hpp_total':
            return (a.hpp + packA - (b.hpp + packB)) * dir;
          case 'shopee_price':
            return (shA - shB) * dir;
          case 'shopee_margin': {
            const mA = calculateChannelMargin(shA, a.hpp, packA, feeSettings.shopee).marginPct;
            const mB = calculateChannelMargin(shB, b.hpp, packB, feeSettings.shopee).marginPct;
            return (mA - mB) * dir;
          }
          case 'tiktok_price':
            return (ttA - ttB) * dir;
          case 'tiktok_margin': {
            const mA = calculateChannelMargin(ttA, a.hpp, packA, feeSettings.tiktok).marginPct;
            const mB = calculateChannelMargin(ttB, b.hpp, packB, feeSettings.tiktok).marginPct;
            return (mA - mB) * dir;
          }
          case 'lazada_price':
            return (lzA - lzB) * dir;
          case 'reseller_price':
            return (a.harga_reseller - b.harga_reseller) * dir;
          default:
            return 0;
        }
      });
  }, [activeViewVariants, filterProduct, search, sortBy, sortDir, feeSettings]);

  async function handleToggleArchiveProducts(params: {
    productIds?: string[];
    variantIds?: string[];
    isActive: boolean;
  }) {
    setArchivingBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/produk', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_archive_status',
          product_ids: params.productIds,
          variant_ids: params.variantIds,
          is_active: params.isActive,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setSelectedIds(new Set());
        await loadData(false);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal mengubah status arsip.' });
      }
    } finally {
      setArchivingBusy(false);
    }
  }

  function toggleSelect(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const allFilteredSelected =
    filtered.length > 0 && filtered.every((v) => selectedIds.has(v.id));

  function toggleSelectAllFiltered() {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (allFilteredSelected) {
        for (const v of filtered) next.delete(v.id);
      } else {
        for (const v of filtered) next.add(v.id);
      }
      return next;
    });
  }

  function selectAllVariantsOfProduct(prodName: string) {
    const matching = filtered.filter((v) => v.product_name === prodName);
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const v of matching) next.add(v.id);
      return next;
    });
  }

  function applyBulkMath(current: number, rawInput: string, mode: BulkAdjustMode): number {
    const num = Number(rawInput);
    if (!Number.isFinite(num)) return current;
    if (mode === 'set') return Math.max(0, Math.round(num));
    if (mode === 'delta_rp') return Math.max(0, Math.round(current + num));
    // delta_pct: bulatkan rapi ke kelipatan 500 terdekat jika harga >= 10000
    const nextRaw = current * (1 + num / 100);
    if (nextRaw >= 10000) return Math.max(0, Math.round(nextRaw / 500) * 500);
    return Math.max(0, Math.round(nextRaw));
  }

  async function handleBulkApply(e: React.FormEvent) {
    e.preventDefault();
    if (selectedIds.size === 0) return;

    const hasAnyField = Boolean(
      bulkHpp.trim() ||
        bulkPacking.trim() ||
        bulkShopee.trim() ||
        bulkTiktok.trim() ||
        bulkLazada.trim() ||
        bulkReseller.trim() ||
        bulkMinStock.trim() ||
        bulkCategory.trim()
    );
    if (!hasAnyField) {
      setFeedback({
        type: 'error',
        text: 'Isi minimal satu kolom (HPP, Packing, Harga Channel, Min Stok, atau Kategori) untuk diedit massal.',
      });
      return;
    }

    setSavingBulk(true);
    setFeedback(null);
    const selectedList = variants.filter((v) => selectedIds.has(v.id));

    try {
      if (isDemo) {
        setVariants((prev) =>
          prev.map((v) => {
            if (!selectedIds.has(v.id)) return v;
            const nextShopee = bulkShopee.trim()
              ? applyBulkMath(v.harga_jual_shopee ?? v.harga_fix, bulkShopee, bulkMode)
              : v.harga_jual_shopee ?? v.harga_fix;
            return {
              ...v,
              category: bulkCategory.trim() || v.category,
              hpp: bulkHpp.trim() ? applyBulkMath(v.hpp, bulkHpp, bulkMode) : v.hpp,
              packing_cost: bulkPacking.trim()
                ? applyBulkMath(v.packing_cost ?? 0, bulkPacking, bulkMode)
                : v.packing_cost ?? 0,
              harga_jual_shopee: nextShopee,
              harga_fix: bulkShopee.trim() ? nextShopee : v.harga_fix,
              harga_jual_tiktok: bulkTiktok.trim()
                ? applyBulkMath(v.harga_jual_tiktok ?? v.harga_fix, bulkTiktok, bulkMode)
                : v.harga_jual_tiktok ?? v.harga_fix,
              harga_jual_lazada: bulkLazada.trim()
                ? applyBulkMath(v.harga_jual_lazada ?? v.harga_fix, bulkLazada, bulkMode)
                : v.harga_jual_lazada ?? v.harga_fix,
              harga_reseller: bulkReseller.trim()
                ? applyBulkMath(v.harga_reseller, bulkReseller, bulkMode)
                : v.harga_reseller,
              min_stock_alert: bulkMinStock.trim()
                ? Math.max(0, Math.round(Number(bulkMinStock)))
                : v.min_stock_alert,
            };
          })
        );
        setFeedback({
          type: 'success',
          text: `Mode Demo: ${selectedList.length} SKU berhasil diperbarui massal!`,
        });
        setSelectedIds(new Set());
        setBulkHpp('');
        setBulkPacking('');
        setBulkShopee('');
        setBulkTiktok('');
        setBulkLazada('');
        setBulkReseller('');
        setBulkMinStock('');
        setBulkCategory('');
        return;
      }

      let res: Response;
      if (bulkMode === 'set') {
        const fields: Record<string, number> = {};
        if (bulkHpp.trim()) fields.hpp = Number(bulkHpp);
        if (bulkPacking.trim()) fields.packing_cost = Number(bulkPacking);
        if (bulkShopee.trim()) {
          fields.harga_jual_shopee = Number(bulkShopee);
          fields.harga_fix = Number(bulkShopee);
        }
        if (bulkTiktok.trim()) fields.harga_jual_tiktok = Number(bulkTiktok);
        if (bulkLazada.trim()) fields.harga_jual_lazada = Number(bulkLazada);
        if (bulkReseller.trim()) fields.harga_reseller = Number(bulkReseller);
        if (bulkMinStock.trim()) fields.min_stock_alert = Number(bulkMinStock);

        res = await fetch('/api/produk', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'bulk_set',
            variant_ids: selectedList.map((v) => v.id),
            fields,
            category: bulkCategory.trim() || undefined,
          }),
        });
      } else {
        const updates = selectedList.map((v) => {
          const row: Record<string, unknown> = { variant_id: v.id };
          if (bulkHpp.trim()) row.hpp = applyBulkMath(v.hpp, bulkHpp, bulkMode);
          if (bulkPacking.trim()) {
            row.packing_cost = applyBulkMath(v.packing_cost ?? 0, bulkPacking, bulkMode);
          }
          if (bulkShopee.trim()) {
            const val = applyBulkMath(
              v.harga_jual_shopee ?? v.harga_fix,
              bulkShopee,
              bulkMode
            );
            row.harga_jual_shopee = val;
            row.harga_fix = val;
          }
          if (bulkTiktok.trim()) {
            row.harga_jual_tiktok = applyBulkMath(
              v.harga_jual_tiktok ?? v.harga_fix,
              bulkTiktok,
              bulkMode
            );
          }
          if (bulkLazada.trim()) {
            row.harga_jual_lazada = applyBulkMath(
              v.harga_jual_lazada ?? v.harga_fix,
              bulkLazada,
              bulkMode
            );
          }
          if (bulkReseller.trim()) {
            row.harga_reseller = applyBulkMath(v.harga_reseller, bulkReseller, bulkMode);
          }
          if (bulkMinStock.trim()) {
            row.min_stock_alert = Math.max(0, Math.round(Number(bulkMinStock)));
          }
          return row;
        });

        const hasRowPriceUpdates = updates.some((u) => Object.keys(u).length > 1);

        // Jika kategori diubah (baik sendiri maupun bersama harga), kirim lewat bulk_set kategori
        let catRes: Response | null = null;
        if (bulkCategory.trim()) {
          catRes = await fetch('/api/produk', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'bulk_set',
              variant_ids: selectedList.map((v) => v.id),
              fields: {},
              category: bulkCategory.trim(),
            }),
          });
        }

        if (hasRowPriceUpdates) {
          res = await fetch('/api/produk', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'bulk_rows', updates }),
          });
        } else if (catRes) {
          res = catRes;
        } else {
          res = await fetch('/api/produk', {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'bulk_rows', updates }),
          });
        }
      }

      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setSelectedIds(new Set());
        setBulkHpp('');
        setBulkPacking('');
        setBulkShopee('');
        setBulkTiktok('');
        setBulkLazada('');
        setBulkReseller('');
        setBulkMinStock('');
        setBulkCategory('');
        loadData();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal edit massal.' });
      }
    } finally {
      setSavingBulk(false);
    }
  }

  function enterInlineEditMode() {
    const drafts: Record<string, InlineEditDraft> = {};
    for (const v of variants) {
      drafts[v.id] = {
        hpp: v.hpp,
        packing_cost: v.packing_cost ?? 0,
        harga_jual_shopee: v.harga_jual_shopee ?? v.harga_fix,
        harga_jual_tiktok: v.harga_jual_tiktok ?? v.harga_fix,
        harga_jual_lazada: v.harga_jual_lazada ?? v.harga_fix,
        harga_reseller: v.harga_reseller,
        min_stock_alert: v.min_stock_alert,
      };
    }
    setInlineDrafts(drafts);
    setInlineEditMode(true);
  }

  function updateInlineField(id: string, field: keyof InlineEditDraft, val: number) {
    setInlineDrafts((prev) => {
      const cur = prev[id];
      if (!cur) return prev;
      return {
        ...prev,
        [id]: { ...cur, [field]: Number.isFinite(val) ? val : 0 },
      };
    });
  }

  const modifiedInlineVariants = inlineEditMode
    ? variants.filter((v) => {
        const d = inlineDrafts[v.id];
        if (!d) return false;
        return (
          d.hpp !== v.hpp ||
          d.packing_cost !== (v.packing_cost ?? 0) ||
          d.harga_jual_shopee !== (v.harga_jual_shopee ?? v.harga_fix) ||
          d.harga_jual_tiktok !== (v.harga_jual_tiktok ?? v.harga_fix) ||
          d.harga_jual_lazada !== (v.harga_jual_lazada ?? v.harga_fix) ||
          d.harga_reseller !== v.harga_reseller ||
          d.min_stock_alert !== v.min_stock_alert
        );
      })
    : [];

  async function handleSaveInlineBulk() {
    if (modifiedInlineVariants.length === 0) {
      setInlineEditMode(false);
      return;
    }
    setSavingInline(true);
    setFeedback(null);
    try {
      const updates = modifiedInlineVariants.map((v) => {
        const d = inlineDrafts[v.id];
        return {
          variant_id: v.id,
          ...(canSeeFinance ? { hpp: d.hpp, packing_cost: d.packing_cost } : {}),
          harga_jual_shopee: d.harga_jual_shopee,
          harga_fix: d.harga_jual_shopee,
          harga_jual_tiktok: d.harga_jual_tiktok,
          harga_jual_lazada: d.harga_jual_lazada,
          harga_reseller: d.harga_reseller,
          min_stock_alert: d.min_stock_alert,
        };
      });

      if (isDemo) {
        const modMap = new Map(updates.map((u) => [u.variant_id, u]));
        setVariants((prev) =>
          prev.map((v) => {
            const u = modMap.get(v.id);
            return u ? { ...v, ...u } : v;
          })
        );
        setFeedback({
          type: 'success',
          text: `Mode Demo: ${updates.length} SKU yang diubah berhasil disimpan!`,
        });
        setInlineEditMode(false);
        return;
      }

      const res = await fetch('/api/produk', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'bulk_rows', updates }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setInlineEditMode(false);
        loadData();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal simpan perubahan tabel.' });
      }
    } finally {
      setSavingInline(false);
    }
  }

  async function handleSyncCatalogMarketplace() {
    setSyncingCatalog(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/integrasi/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'pull_stock' }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({
          type: 'success',
          text:
            json.message ||
            'Sinkronisasi katalog TikTok & Shopee ke Master SKU berhasil.',
        });
        await loadData(false);
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal menyinkronkan katalog marketplace.',
        });
      }
    } catch {
      setFeedback({
        type: 'error',
        text: 'Terjadi kesalahan jaringan saat sinkronisasi katalog marketplace.',
      });
    } finally {
      setSyncingCatalog(false);
    }
  }

  async function handleExportCatalogExcel() {
    const XLSX = await import('xlsx');
    const rows = filtered.map((v) => ({
      SKU: v.sku,
      'Nama Produk': v.product_name,
      Kategori: v.category,
      Warna: v.color,
      Ukuran: v.size,
      Stok: v.stock_qty,
      'Min Stok': v.min_stock_alert,
      ...(canSeeFinance
        ? {
            HPP: v.hpp,
            'Biaya Packing': v.packing_cost ?? 0,
          }
        : {}),
      'Harga Shopee': v.harga_jual_shopee ?? v.harga_fix,
      'Harga TikTok': v.harga_jual_tiktok ?? v.harga_fix,
      'Harga Lazada': v.harga_jual_lazada ?? v.harga_fix,
      'Harga Reseller': v.harga_reseller,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Master Produk');
    XLSX.writeFile(wb, `SAPAPA-Master-Produk-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  async function handleImportBulkExcel(file: File) {
    setFeedback(null);
    setSavingBulk(true);
    try {
      const [buf, XLSX] = await Promise.all([file.arrayBuffer(), import('xlsx')]);
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, { defval: '' });

      const pickNum = (row: Record<string, unknown>, keys: string[]): number | undefined => {
        for (const k of Object.keys(row)) {
          const kl = k.trim().toLowerCase();
          if (keys.some((cand) => kl === cand || kl.includes(cand))) {
            const raw = row[k];
            if (raw === '' || raw === null || raw === undefined) continue;
            const n = parseIdNumber(raw);
            if (Number.isFinite(n)) return n;
          }
        }
        return undefined;
      };
      const pickStr = (row: Record<string, unknown>, keys: string[]): string => {
        for (const k of Object.keys(row)) {
          const kl = k.trim().toLowerCase();
          if (keys.some((cand) => kl === cand || kl.includes(cand))) {
            const val = String(row[k] ?? '').trim();
            if (val) return val;
          }
        }
        return '';
      };

      const updates: Array<Record<string, unknown>> = [];
      for (const r of rawRows) {
        const sku = pickStr(r, ['sku', 'kode sku']).toUpperCase();
        if (!sku) continue;
        const item: Record<string, unknown> = { sku };
        const hpp = pickNum(r, ['hpp']);
        const pack = pickNum(r, ['packing', 'biaya packing']);
        const sh = pickNum(r, ['harga shopee', 'shopee']);
        const tt = pickNum(r, ['harga tiktok', 'tiktok']);
        const lz = pickNum(r, ['harga lazada', 'lazada']);
        const rsl = pickNum(r, ['harga reseller', 'reseller']);
        const minSt = pickNum(r, ['min stok', 'min_stock']);
        const cat = pickStr(r, ['kategori', 'category']);

        if (hpp !== undefined) item.hpp = hpp;
        if (pack !== undefined) item.packing_cost = pack;
        if (sh !== undefined) {
          item.harga_jual_shopee = sh;
          item.harga_fix = sh;
        }
        if (tt !== undefined) item.harga_jual_tiktok = tt;
        if (lz !== undefined) item.harga_jual_lazada = lz;
        if (rsl !== undefined) item.harga_reseller = rsl;
        if (minSt !== undefined) item.min_stock_alert = minSt;
        if (cat) item.category = cat;

        if (Object.keys(item).length > 1) updates.push(item);
      }

      if (updates.length === 0) {
        setFeedback({
          type: 'error',
          text: 'Tidak ada baris valid dengan kolom SKU + harga/HPP pada file Excel tersebut. Export dulu katalog lalu edit dan upload ulang.',
        });
        return;
      }

      if (isDemo) {
        setFeedback({
          type: 'success',
          text: `Mode Demo: ${updates.length} baris SKU siap diperbarui dari "${file.name}".`,
        });
        return;
      }

      const res = await fetch('/api/produk', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'bulk_rows', updates }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        loadData();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal import edit massal Excel.' });
      }
    } catch {
      setFeedback({ type: 'error', text: `Gagal membaca file "${file.name}".` });
    } finally {
      setSavingBulk(false);
    }
  }

  function renderMarginBadge(
    sellingPrice: number,
    hpp: number,
    packing: number,
    channel: Channel
  ) {
    if (!canSeeFinance) {
      return (
        <div className="font-semibold text-slate-900 tabular-nums">
          {formatRupiah(sellingPrice)}
        </div>
      );
    }
    const m = calculateChannelMargin(
      sellingPrice,
      hpp,
      packing,
      feeSettings[channel]
    );
    return (
      <div className="space-y-0.5">
        <div className="font-semibold text-slate-900">
          {formatRupiah(m.sellingPrice)}
        </div>
        <div
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-bold ${
            m.isLowMargin
              ? 'bg-rose-100 text-rose-700'
              : 'bg-emerald-50 text-emerald-700'
          }`}
        >
          {m.isLowMargin && <AlertTriangle className="w-3 h-3" />}
          {formatRupiah(m.netProfit)} ({m.marginPct}%)
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            {canSeeFinance
              ? 'Master Produk, Edit Massal & Penjualan Produk'
              : 'Master Produk & Katalog Gudang'}
          </h1>
          <p className="text-sm text-slate-500">
            {canSeeFinance
              ? 'Atur HPP & harga channel secara massal, kalkulasi margin bersih, dan pantau performa penjualan berdasarkan produk.'
              : 'Kelola katalog produk live & arsip, foto produk, SKU/varian, serta harga jual per channel.'}
            {isDemo && ' (Mode Demo)'}
          </p>
        </div>

        {activeTab === 'master' && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={syncingCatalog}
              onClick={handleSyncCatalogMarketplace}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#1C1B19] text-[#FAF9F6] hover:bg-[#312F2B] disabled:opacity-60 shadow-xs transition-colors"
              title="Cocokkan & tautkan produk TikTok + Shopee ke 1 Master SKU dan perbarui harga katalog per channel (harga & potongan tiap pesanan tetap mengikuti data aktual order)"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingCatalog ? 'animate-spin' : ''}`} />
              {syncingCatalog ? 'Menyinkronkan Katalog…' : 'Sync Produk TikTok & Shopee'}
            </button>
            <button
              type="button"
              onClick={() => setShowPhotoMatcher(true)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs transition-colors"
              title="Tarik foto produk TikTok & Shopee dan cocokkan produk antar marketplace berdasarkan kemiripan foto"
            >
              <Camera className="w-3.5 h-3.5" />
              Cocokkan via Foto
            </button>
            {canSeeFinance && (
              <button
                type="button"
                onClick={() => setShowCalc(!showCalc)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-xs"
              >
                <Calculator className="w-4 h-4 text-indigo-600" />
                {showCalc ? 'Tutup Kalkulator' : 'Kalkulator Margin'}
              </button>
            )}
            <button
              type="button"
              onClick={() => setShowForm(!showForm)}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
            >
              <Plus className="w-4 h-4" />
              {showForm ? 'Tutup Form' : 'Tambah Produk'}
            </button>
          </div>
        )}
      </div>

      {/* Tabs Utama */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <button
          type="button"
          onClick={() => {
            setActiveTab('master');
            setFeedback(null);
          }}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
            activeTab === 'master'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Package className="w-4 h-4" />
          Master Produk Live ({liveVariants.length} SKU)
          {archivedVariants.length > 0 && (
            <span
              className={`text-[11px] px-1.5 py-0.5 rounded-md font-semibold ${
                activeTab === 'master'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 text-slate-500'
              }`}
            >
              {archivedVariants.length} Arsip
            </span>
          )}
        </button>
        {canSeeFinance && (
          <>
            <button
              type="button"
              onClick={() => {
                setActiveTab('sku_profit');
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
                activeTab === 'sku_profit'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-white text-emerald-700 border border-emerald-200 hover:bg-emerald-50'
              }`}
            >
              <TrendingUp className="w-4 h-4" />
              Analisa Profit SKU &amp; Forecast PO
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('sales');
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
                activeTab === 'sales'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
              }`}
            >
              <BarChart3 className="w-4 h-4" />
              Data Penjualan Berdasarkan Produk
            </button>
            <button
              type="button"
              onClick={() => {
                setActiveTab('matrix_gilfan');
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
                activeTab === 'matrix_gilfan'
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Table2 className="w-4 h-4" />
              Matriks M1–M4, Harga Fix &amp; DATA Gilfan
            </button>
          </>
        )}
      </div>

      {canSeeFinance && activeTab === 'sku_profit' ? (
        <SkuProfitAnalyticsPanel />
      ) : canSeeFinance && activeTab === 'sales' ? (
        <ProductSalesTab />
      ) : canSeeFinance && activeTab === 'matrix_gilfan' ? (
        <SalesMatrixGilfanPanel />
      ) : (
        <div className="space-y-6">

      {/* Kalkulator Marketplace Standalone */}
      {canSeeFinance && showCalc && (
        <div className="bg-white rounded-2xl p-5 border border-indigo-200 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Calculator className="w-5 h-5 text-indigo-600" />
              Kalkulator Marketplace (Simulasi Profit &amp; Rekomendasi Harga Jual)
            </h2>
            <span className="text-xs text-slate-500">
              Otomatis memakai tarif Admin + XTRA + Biaya Proses + Ops/Packing dari Pengaturan Biaya
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                HPP Produk (Rp)
              </label>
              <input
                type="number"
                value={calcHpp}
                onChange={(e) => setCalcHpp(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Biaya Packing (Rp)
              </label>
              <input
                type="number"
                value={calcPacking}
                onChange={(e) => setCalcPacking(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Est. Ads / Pcs (Rp)
              </label>
              <input
                type="number"
                value={calcAdsPerPcs}
                onChange={(e) => setCalcAdsPerPcs(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-indigo-700 mb-1">
                Simulasi Harga Jual (Rp)
              </label>
              <input
                type="number"
                value={calcPrice}
                onChange={(e) => setCalcPrice(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-indigo-300 text-sm font-semibold"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-emerald-700 mb-1">
                Target Margin (%)
              </label>
              <input
                type="number"
                value={calcTargetMargin}
                onChange={(e) => setCalcTargetMargin(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-emerald-300 text-sm font-semibold"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {(['shopee', 'tiktok', 'lazada', 'reseller'] as Channel[]).map((ch) => {
              const fee = feeSettings[ch];
              const opsPackingChannel = Number(fee?.ops_packing_cost || 0);
              const modalTotal =
                Number(calcHpp || 0) +
                Number(calcPacking || 0) +
                Number(calcAdsPerPcs || 0) +
                opsPackingChannel;
              const sim = calculateChannelMargin(
                Number(calcPrice || 0),
                Number(calcHpp || 0),
                Number(calcPacking || 0) + Number(calcAdsPerPcs || 0),
                fee
              );
              const feePct =
                Number(fee?.admin_fee_pct || 0) +
                Number(fee?.extra_program_fee_pct || 0);
              const targetPct = Math.min(80, Math.max(0, Number(calcTargetMargin || 0)));
              const denom = 1 - (feePct + targetPct) / 100;
              const recPrice =
                denom > 0
                  ? Math.ceil(
                      (modalTotal + Number(fee?.fixed_fee_per_order || 0)) /
                        denom /
                        500
                    ) * 500
                  : 0;

              return (
                <div
                  key={ch}
                  className={`p-3.5 rounded-xl border space-y-1.5 text-xs ${
                    sim.isLowMargin
                      ? 'bg-rose-50 border-rose-200'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold uppercase text-slate-900">
                      {ch}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-bold ${
                        sim.isLowMargin
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-emerald-100 text-emerald-700'
                      }`}
                    >
                      Margin {sim.marginPct}%
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Potongan MP ({feePct.toFixed(1)}% + {formatRupiah(fee?.fixed_fee_per_order || 0)}):</span>
                    <span className="font-semibold text-rose-600">
                      -{formatRupiah(sim.marketplaceFee)}
                    </span>
                  </div>
                  {opsPackingChannel > 0 && (
                    <div className="flex justify-between text-slate-600">
                      <span>Biaya Ops + Packing:</span>
                      <span className="font-semibold text-amber-700">
                        -{formatRupiah(opsPackingChannel)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-700">
                    <span>Profit Bersih / pcs:</span>
                    <span className="font-bold text-slate-900">
                      {formatRupiah(sim.netProfit)}
                    </span>
                  </div>
                  <div className="pt-1.5 border-t border-slate-200 flex justify-between text-indigo-700 font-semibold">
                    <span>Saran Harga ({targetPct}%):</span>
                    <span>{formatRupiah(recPrice)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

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

      {/* Form Tambah Produk Multi-Varian + Live Kalkulator Margin */}
      {showForm && (
        <form
          onSubmit={handleSaveProduct}
          className="bg-white rounded-2xl p-6 border-2 border-indigo-200 shadow-xs space-y-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Package className="w-5 h-5 text-indigo-600" />
              {canSeeFinance ? 'Tambah Produk Baru + Kalkulator Margin Live' : 'Tambah Produk & Varian Baru'}
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nama Produk *
              </label>
              <input
                required
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                placeholder="Contoh: Gamis Crinkle Airflow Premium"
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
          </div>

          <div className="space-y-4">
            {draftVariants.map((dv, idx) => {
              const hpp = Number(dv.hpp || 0);
              const pack = Number(dv.packing_cost || 0);
              const mShopee = calculateChannelMargin(
                Number(dv.harga_jual_shopee || 0),
                hpp,
                pack,
                feeSettings.shopee
              );
              const mTiktok = calculateChannelMargin(
                Number(dv.harga_jual_tiktok || 0),
                hpp,
                pack,
                feeSettings.tiktok
              );
              const mLazada = calculateChannelMargin(
                Number(dv.harga_jual_lazada || 0),
                hpp,
                pack,
                feeSettings.lazada
              );
              const mReseller = calculateChannelMargin(
                Number(dv.harga_reseller || 0),
                hpp,
                pack,
                feeSettings.reseller
              );

              return (
                <div
                  key={idx}
                  className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase text-indigo-600">
                      Varian #{idx + 1}
                    </span>
                    {draftVariants.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setDraftVariants((prev) =>
                            prev.filter((_, i) => i !== idx)
                          )
                        }
                        className="text-xs text-rose-600 hover:underline inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Hapus Varian
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        SKU *
                      </label>
                      <input
                        required
                        value={dv.sku}
                        onChange={(e) =>
                          updateDraft(idx, 'sku', e.target.value.toUpperCase())
                        }
                        placeholder="GMS-BW-L"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm font-mono uppercase"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Warna
                      </label>
                      <input
                        value={dv.color}
                        onChange={(e) => updateDraft(idx, 'color', e.target.value)}
                        placeholder="Broken White"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Ukuran
                      </label>
                      <input
                        value={dv.size}
                        onChange={(e) => updateDraft(idx, 'size', e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    {canSeeFinance && (
                      <>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            HPP Produk (Rp)
                          </label>
                          <input
                            type="number"
                            value={dv.hpp}
                            onChange={(e) => updateDraft(idx, 'hpp', e.target.value)}
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                          />
                        </div>
                        <div>
                          <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                            Biaya Packing (Rp)
                          </label>
                          <input
                            type="number"
                            value={dv.packing_cost}
                            onChange={(e) =>
                              updateDraft(idx, 'packing_cost', e.target.value)
                            }
                            className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                          />
                        </div>
                      </>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-orange-700 mb-1">
                        Harga Shopee
                      </label>
                      <input
                        type="number"
                        value={dv.harga_jual_shopee}
                        onChange={(e) =>
                          updateDraft(idx, 'harga_jual_shopee', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-800 mb-1">
                        Harga TikTok
                      </label>
                      <input
                        type="number"
                        value={dv.harga_jual_tiktok}
                        onChange={(e) =>
                          updateDraft(idx, 'harga_jual_tiktok', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-blue-700 mb-1">
                        Harga Lazada
                      </label>
                      <input
                        type="number"
                        value={dv.harga_jual_lazada}
                        onChange={(e) =>
                          updateDraft(idx, 'harga_jual_lazada', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-emerald-700 mb-1">
                        Harga Reseller
                      </label>
                      <input
                        type="number"
                        value={dv.harga_reseller}
                        onChange={(e) =>
                          updateDraft(idx, 'harga_reseller', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Stok Awal
                      </label>
                      <input
                        type="number"
                        value={dv.initial_stock}
                        onChange={(e) =>
                          updateDraft(idx, 'initial_stock', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                  </div>

                  {/* Live Margin Preview (Khusus Owner) */}
                  {canSeeFinance && (
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-200">
                      {[
                        { label: 'Shopee', m: mShopee },
                        { label: 'TikTok', m: mTiktok },
                        { label: 'Lazada', m: mLazada },
                        { label: 'Reseller', m: mReseller },
                      ].map(({ label, m }) => (
                        <div
                          key={label}
                          className={`p-2 rounded-lg border text-xs ${
                            m.isLowMargin
                              ? 'bg-rose-50 border-rose-300 text-rose-800'
                              : 'bg-white border-slate-200 text-slate-700'
                          }`}
                        >
                          <div className="font-bold flex items-center justify-between">
                            <span>{label}</span>
                            <span
                              className={
                                m.isLowMargin ? 'text-rose-600' : 'text-emerald-600'
                              }
                            >
                              {m.marginPct}%
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-500 mt-0.5">
                            Pot. MP: -{formatRupiah(m.marketplaceFee)}
                          </div>
                          <div className="font-semibold mt-0.5">
                            Net: {formatRupiah(m.netProfit)}/pcs
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() =>
                setDraftVariants((prev) => [...prev, { ...EMPTY_VARIANT }])
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium bg-slate-100 text-slate-700 hover:bg-slate-200"
            >
              <Plus className="w-4 h-4" />
              Tambah Varian Warna/Ukuran Lain
            </button>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-4 py-2 rounded-xl text-sm text-slate-600 hover:bg-slate-100"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
              >
                Simpan Produk &amp; Varian
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Modal Edit Varian */}
      {editingVariant && (
        <form
          onSubmit={handleSaveEdit}
          className="bg-white rounded-2xl p-5 border-2 border-amber-300 shadow-xs space-y-4"
        >
          <h3 className="text-base font-bold text-slate-900">
            {canSeeFinance ? 'Edit HPP & Harga Channel' : 'Edit Harga Channel'}: {editingVariant.sku} (
            {editingVariant.product_name})
          </h3>
          <div className={`grid grid-cols-2 ${canSeeFinance ? 'sm:grid-cols-6' : 'sm:grid-cols-4'} gap-3`}>
            {canSeeFinance && (
              <>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    HPP
                  </label>
                  <input
                    type="number"
                    value={editingVariant.hpp}
                    onChange={(e) =>
                      setEditingVariant({ ...editingVariant, hpp: Number(e.target.value) })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-600 mb-1">
                    Packing
                  </label>
                  <input
                    type="number"
                    value={editingVariant.packing_cost ?? 0}
                    onChange={(e) =>
                      setEditingVariant({
                        ...editingVariant,
                        packing_cost: Number(e.target.value),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
              </>
            )}
            <div>
              <label className="block text-xs font-semibold text-orange-700 mb-1">
                Shopee
              </label>
              <input
                type="number"
                value={editingVariant.harga_jual_shopee ?? editingVariant.harga_fix}
                onChange={(e) =>
                  setEditingVariant({
                    ...editingVariant,
                    harga_jual_shopee: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1">
                TikTok
              </label>
              <input
                type="number"
                value={editingVariant.harga_jual_tiktok ?? editingVariant.harga_fix}
                onChange={(e) =>
                  setEditingVariant({
                    ...editingVariant,
                    harga_jual_tiktok: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-blue-700 mb-1">
                Lazada
              </label>
              <input
                type="number"
                value={editingVariant.harga_jual_lazada ?? editingVariant.harga_fix}
                onChange={(e) =>
                  setEditingVariant({
                    ...editingVariant,
                    harga_jual_lazada: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-emerald-700 mb-1">
                Reseller
              </label>
              <input
                type="number"
                value={editingVariant.harga_reseller}
                onChange={(e) =>
                  setEditingVariant({
                    ...editingVariant,
                    harga_reseller: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingVariant(null)}
              className="px-4 py-2 rounded-xl text-sm text-slate-600 hover:bg-slate-100"
            >
              Batal
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-amber-600 text-white hover:bg-amber-700"
            >
              Simpan Perubahan
            </button>
          </div>
        </form>
      )}

      {/* Panel Edit Massal (muncul otomatis saat ada SKU yang dicentang) */}
      {selectedIds.size > 0 && !inlineEditMode && (
        <form
          onSubmit={handleBulkApply}
          className="bg-indigo-50/90 rounded-2xl p-5 border-2 border-indigo-300 shadow-xs space-y-4"
        >
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-bold text-indigo-950 flex items-center gap-2">
                <Layers className="w-4 h-4 text-indigo-600" />
                Edit Massal Produk ({selectedIds.size} SKU Terpilih)
              </h3>
              <p className="text-xs text-indigo-800/80">
                Isi hanya kolom yang ingin diubah — kolom yang dikosongkan tidak akan berubah.
              </p>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-xl bg-white border border-indigo-200 p-0.5 text-xs">
                {[
                  { id: 'set', label: 'Tetapkan Nilai (Rp)' },
                  { id: 'delta_rp', label: '+/- Nominal (Rp)' },
                  { id: 'delta_pct', label: '+/- Persen (%)' },
                ].map((m) => (
                  <button
                    key={m.id}
                    type="button"
                    onClick={() => setBulkMode(m.id as BulkAdjustMode)}
                    className={`px-2.5 py-1 rounded-lg font-semibold transition-colors ${
                      bulkMode === m.id
                        ? 'bg-indigo-600 text-white'
                        : 'text-slate-600 hover:text-indigo-700'
                    }`}
                  >
                    {m.label}
                  </button>
                ))}
              </div>
              <button
                type="button"
                onClick={() => setSelectedIds(new Set())}
                className="p-1.5 rounded-lg text-indigo-700 hover:bg-indigo-100"
                title="Batal pilih semua"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
          </div>

          <div className={`grid grid-cols-2 sm:grid-cols-3 ${canSeeFinance ? 'lg:grid-cols-8' : 'lg:grid-cols-6'} gap-2.5`}>
            {canSeeFinance && (
              <>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    HPP {bulkMode === 'delta_pct' ? '(%)' : '(Rp)'}
                  </label>
                  <input
                    type="number"
                    value={bulkHpp}
                    onChange={(e) => setBulkHpp(e.target.value)}
                    placeholder={bulkMode === 'set' ? 'Tetap' : bulkMode === 'delta_rp' ? '+/- Rp' : '+/- %'}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Packing {bulkMode === 'delta_pct' ? '(%)' : '(Rp)'}
                  </label>
                  <input
                    type="number"
                    value={bulkPacking}
                    onChange={(e) => setBulkPacking(e.target.value)}
                    placeholder={bulkMode === 'set' ? 'Tetap' : bulkMode === 'delta_rp' ? '+/- Rp' : '+/- %'}
                    className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-xs"
                  />
                </div>
              </>
            )}
            <div>
              <label className="block text-[11px] font-semibold text-orange-700 mb-1">
                Shopee {bulkMode === 'delta_pct' ? '(%)' : '(Rp)'}
              </label>
              <input
                type="number"
                value={bulkShopee}
                onChange={(e) => setBulkShopee(e.target.value)}
                placeholder={bulkMode === 'set' ? 'Tetap' : bulkMode === 'delta_rp' ? '+/- Rp' : '+/- %'}
                className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-800 mb-1">
                TikTok {bulkMode === 'delta_pct' ? '(%)' : '(Rp)'}
              </label>
              <input
                type="number"
                value={bulkTiktok}
                onChange={(e) => setBulkTiktok(e.target.value)}
                placeholder={bulkMode === 'set' ? 'Tetap' : bulkMode === 'delta_rp' ? '+/- Rp' : '+/- %'}
                className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-blue-700 mb-1">
                Lazada {bulkMode === 'delta_pct' ? '(%)' : '(Rp)'}
              </label>
              <input
                type="number"
                value={bulkLazada}
                onChange={(e) => setBulkLazada(e.target.value)}
                placeholder={bulkMode === 'set' ? 'Tetap' : bulkMode === 'delta_rp' ? '+/- Rp' : '+/- %'}
                className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-emerald-700 mb-1">
                Reseller {bulkMode === 'delta_pct' ? '(%)' : '(Rp)'}
              </label>
              <input
                type="number"
                value={bulkReseller}
                onChange={(e) => setBulkReseller(e.target.value)}
                placeholder={bulkMode === 'set' ? 'Tetap' : bulkMode === 'delta_rp' ? '+/- Rp' : '+/- %'}
                className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Min Stok Alert
              </label>
              <input
                type="number"
                min={0}
                value={bulkMinStock}
                onChange={(e) => setBulkMinStock(e.target.value)}
                placeholder="Tetap"
                className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-xs"
              />
            </div>
            <div>
              <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                Kategori Produk
              </label>
              <input
                value={bulkCategory}
                onChange={(e) => setBulkCategory(e.target.value)}
                placeholder="Tetap"
                className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-xs"
              />
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
            <span className="text-[11px] text-indigo-800">
              {bulkMode === 'delta_pct'
                ? 'Contoh: ketik 10 untuk naik +10% atau -5 untuk turun -5% (dibulatkan rapi ke kelipatan Rp 500).'
                : bulkMode === 'delta_rp'
                  ? 'Contoh: ketik 5000 untuk naik +Rp 5.000 atau -3000 untuk turun -Rp 3.000.'
                  : 'Nilai yang diisi akan diterapkan ke seluruh SKU terpilih.'}
            </span>
            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={archivingBusy}
                onClick={() =>
                  handleToggleArchiveProducts({
                    variantIds: Array.from(selectedIds),
                    isActive: catalogView === 'archived',
                  })
                }
                className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border shadow-xs disabled:opacity-50 ${
                  catalogView === 'archived'
                    ? 'bg-emerald-50 text-emerald-700 border-emerald-300 hover:bg-emerald-100'
                    : 'bg-amber-50 text-amber-800 border-amber-300 hover:bg-amber-100'
                }`}
              >
                {catalogView === 'archived' ? (
                  <>
                    <ArchiveRestore className="w-3.5 h-3.5" />
                    Aktifkan Terpilih
                  </>
                ) : (
                  <>
                    <Archive className="w-3.5 h-3.5" />
                    Arsipkan Terpilih
                  </>
                )}
              </button>
              <button
                type="submit"
                disabled={savingBulk}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60 shadow-xs"
              >
                <Save className="w-3.5 h-3.5" />
                {savingBulk
                  ? 'Menyimpan...'
                  : `Terapkan ke ${selectedIds.size} SKU Terpilih`}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Tabel Master Produk & Margin */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        {/* Filter Live Marketplace vs Arsip OpsHub */}
        <div className="px-4 py-3 bg-slate-50/90 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              onClick={() => {
                setCatalogView('live');
                setFilterProduct('all');
                setSelectedIds(new Set());
                setInlineEditMode(false);
                setProdPage(1);
              }}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
                catalogView === 'live'
                  ? 'bg-emerald-600 text-white shadow-xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
              }`}
            >
              <Radio className="w-3.5 h-3.5" />
              Live di Marketplace
              <span
                className={`px-1.5 py-0.5 rounded-md text-[11px] font-bold ${
                  catalogView === 'live'
                    ? 'bg-white/20 text-white'
                    : 'bg-emerald-50 text-emerald-700'
                }`}
              >
                {liveProductCount} produk · {liveVariants.length} SKU
              </span>
            </button>

            <button
              type="button"
              onClick={() => {
                setCatalogView('archived');
                setFilterProduct('all');
                setSelectedIds(new Set());
                setInlineEditMode(false);
                setProdPage(1);
              }}
              className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-xl text-xs font-bold transition-all ${
                catalogView === 'archived'
                  ? 'bg-slate-800 text-white shadow-xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
              }`}
            >
              <Archive className="w-3.5 h-3.5" />
              Arsip OpsHub (Habis / Tidak Live)
              <span
                className={`px-1.5 py-0.5 rounded-md text-[11px] font-bold ${
                  catalogView === 'archived'
                    ? 'bg-white/20 text-white'
                    : 'bg-slate-100 text-slate-600'
                }`}
              >
                {archivedProductCount} produk · {archivedVariants.length} SKU
              </span>
            </button>
          </div>

          {catalogView === 'archived' ? (
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              {[
                { id: 'all', label: `Semua Arsip (${archivedVariants.length})` },
                { id: 'habis', label: `Habis / Stok 0 (${habisArchiveCount})` },
                { id: 'tidak_live', label: `Tidak Live (${tidakLiveArchiveCount})` },
              ].map((sf) => (
                <button
                  key={sf.id}
                  type="button"
                  onClick={() => {
                    setArchiveSubFilter(sf.id as 'all' | 'habis' | 'tidak_live');
                    setFilterProduct('all');
                    setSelectedIds(new Set());
                    setProdPage(1);
                  }}
                  className={`px-2.5 py-1 rounded-lg font-semibold transition-colors ${
                    archiveSubFilter === sf.id
                      ? 'bg-amber-600 text-white'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  {sf.label}
                </button>
              ))}
            </div>
          ) : (
            <span className="text-[11px] text-slate-500">
              Hanya menampilkan produk yang <strong>LIVE &amp; berstok aktif</strong> di TikTok Shop / Shopee. Produk habis &amp; non-aktif otomatis diarsipkan tanpa menghapus riwayat order.
            </span>
          )}
        </div>

        <div className="p-4 border-b border-slate-200 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                {catalogView === 'live'
                  ? `Master Produk Live Marketplace (${filtered.length} SKU)`
                  : `Arsip Produk OpsHub (${filtered.length} SKU)`}
              </h2>
              <p className="text-xs text-slate-500">
                {catalogView === 'live'
                  ? 'Produk TikTok & Shopee disamakan otomatis ke 1 Master SKU (stok terpusat); harga katalog di bawah adalah acuan — setiap pesanan tetap mencatat harga jual & potongan admin aktual masing-masing order.'
                  : 'Produk habis (stok 0) atau sudah tidak tampil di etalase TikTok/Shopee disimpan aman di sini agar riwayat order, retur & laporan HPP tetap utuh. Klik Aktifkan bila ingin dimunculkan kembali.'}
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              {inlineEditMode ? (
                <>
                  <button
                    type="button"
                    onClick={() => setInlineEditMode(false)}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                  >
                    <X className="w-3.5 h-3.5" />
                    Batal Mode Tabel
                  </button>
                  <button
                    type="button"
                    disabled={savingInline || modifiedInlineVariants.length === 0}
                    onClick={handleSaveInlineBulk}
                    className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-xs"
                  >
                    <Save className="w-3.5 h-3.5" />
                    {savingInline
                      ? 'Menyimpan...'
                      : `Simpan Semua Perubahan (${modifiedInlineVariants.length} SKU)`}
                  </button>
                </>
              ) : (
                <>
                  <button
                    type="button"
                    onClick={enterInlineEditMode}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200 hover:bg-indigo-100"
                  >
                    <Table2 className="w-3.5 h-3.5" />
                    Edit Massal (Mode Tabel)
                  </button>
                  <button
                    type="button"
                    onClick={handleExportCatalogExcel}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50"
                    title="Export katalog ke Excel untuk diedit massal"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Export Excel
                  </button>
                  <button
                    type="button"
                    disabled={savingBulk}
                    onClick={() => excelInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-50"
                    title="Upload file Excel (kolom SKU + HPP/Harga) untuk update massal"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    Import Edit Excel
                  </button>
                  <input
                    ref={excelInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleImportBulkExcel(f);
                      e.target.value = '';
                    }}
                  />
                </>
              )}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={filterProduct}
                onChange={(e) => setFilterProduct(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 max-w-[220px]"
              >
                <option value="all">Semua Produk Induk ({productNames.length})</option>
                {productNames.map((pn) => (
                  <option key={pn} value={pn}>
                    {pn}
                  </option>
                ))}
              </select>

              <div className="flex items-center gap-1.5">
                <span className="text-xs font-medium text-slate-500">Urutkan:</span>
                <select
                  value={sortBy}
                  onChange={(e) => setSortBy(e.target.value as ProductSortKey)}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700"
                >
                  <option value="product_name">Nama Produk</option>
                  <option value="sku">Kode SKU</option>
                  <option value="stock_qty">Stok</option>
                  {canSeeFinance && <option value="hpp_total">HPP + Packing</option>}
                  <option value="shopee_price">Harga Shopee</option>
                  {canSeeFinance && <option value="shopee_margin">Margin Shopee (%)</option>}
                  <option value="tiktok_price">Harga TikTok</option>
                  {canSeeFinance && <option value="tiktok_margin">Margin TikTok (%)</option>}
                  <option value="lazada_price">Harga Lazada</option>
                  <option value="reseller_price">Harga Reseller</option>
                </select>
                <button
                  type="button"
                  onClick={() => setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'))}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 hover:bg-slate-50"
                  title={sortDir === 'asc' ? 'Urutan Naik (A-Z / Terendah)' : 'Urutan Turun (Z-A / Tertinggi)'}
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
            </div>

            <div className="relative w-full sm:w-64">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari SKU, produk, warna, kategori..."
                className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs"
              />
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                {!inlineEditMode && (
                  <th className="px-3 py-3 w-10 text-center">
                    <input
                      type="checkbox"
                      checked={allFilteredSelected}
                      onChange={toggleSelectAllFiltered}
                      title="Pilih semua SKU yang tampil"
                      className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                    />
                  </th>
                )}
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('product_name')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    SKU &amp; Produk
                    {renderSortIcon('product_name')}
                  </button>
                  <button
                    type="button"
                    onClick={() => toggleSort('stock_qty')}
                    className="ml-2 text-[10px] px-1.5 py-0.5 rounded bg-slate-200/70 text-slate-700 hover:bg-indigo-100 hover:text-indigo-700 normal-case font-semibold"
                  >
                    Stok {sortBy === 'stock_qty' ? (sortDir === 'asc' ? '↑' : '↓') : '↕'}
                  </button>
                </th>
                {canSeeFinance && (
                  <th className="px-4 py-3 text-right">
                    <button
                      type="button"
                      onClick={() => toggleSort('hpp_total')}
                      className="hover:text-indigo-700 font-semibold uppercase"
                    >
                      HPP + Pack
                      {renderSortIcon('hpp_total')}
                    </button>
                  </th>
                )}
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort(canSeeFinance ? 'shopee_margin' : 'shopee_price')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    {canSeeFinance ? 'Shopee (Margin)' : 'Harga Shopee'}
                    {renderSortIcon(canSeeFinance ? 'shopee_margin' : 'shopee_price')}
                  </button>
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort(canSeeFinance ? 'tiktok_margin' : 'tiktok_price')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    {canSeeFinance ? 'TikTok (Margin)' : 'Harga TikTok'}
                    {renderSortIcon(canSeeFinance ? 'tiktok_margin' : 'tiktok_price')}
                  </button>
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('lazada_price')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Lazada
                    {renderSortIcon('lazada_price')}
                  </button>
                </th>
                <th className="px-4 py-3">
                  <button
                    type="button"
                    onClick={() => toggleSort('reseller_price')}
                    className="hover:text-indigo-700 font-semibold uppercase"
                  >
                    Reseller
                    {renderSortIcon('reseller_price')}
                  </button>
                </th>
                <th className="px-4 py-3 text-right">
                  {inlineEditMode ? 'Min Stok' : 'Aksi'}
                </th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {(prodPageSize > 0
                ? filtered.slice(
                    (Math.min(prodPage, Math.max(1, Math.ceil(filtered.length / prodPageSize))) - 1) *
                      prodPageSize,
                    Math.min(prodPage, Math.max(1, Math.ceil(filtered.length / prodPageSize))) *
                      prodPageSize
                  )
                : filtered
              ).map((v) => {
                const pack = v.packing_cost ?? 0;
                const isSelected = selectedIds.has(v.id);
                const draft = inlineDrafts[v.id];
                const isRowModified =
                  inlineEditMode &&
                  Boolean(draft) &&
                  (draft.hpp !== v.hpp ||
                    draft.packing_cost !== pack ||
                    draft.harga_jual_shopee !== (v.harga_jual_shopee ?? v.harga_fix) ||
                    draft.harga_jual_tiktok !== (v.harga_jual_tiktok ?? v.harga_fix) ||
                    draft.harga_jual_lazada !== (v.harga_jual_lazada ?? v.harga_fix) ||
                    draft.harga_reseller !== v.harga_reseller ||
                    draft.min_stock_alert !== v.min_stock_alert);

                return (
                  <tr
                    key={v.id}
                    className={
                      isRowModified
                        ? 'bg-amber-50/70'
                        : isSelected
                          ? 'bg-indigo-50/60'
                          : 'hover:bg-slate-50'
                    }
                  >
                    {!inlineEditMode && (
                      <td className="px-3 py-3 text-center">
                        <input
                          type="checkbox"
                          checked={isSelected}
                          onChange={() => toggleSelect(v.id)}
                          className="rounded border-slate-300 text-indigo-600 focus:ring-indigo-500 cursor-pointer"
                        />
                      </td>
                    )}
                    <td className="px-4 py-3">
                      <div className="flex items-start gap-3">
                        {v.image_url ? (
                          <button
                            type="button"
                            onClick={() =>
                              setZoomPhoto({
                                url: v.full_image_url || v.image_url || '',
                                title: v.product_name,
                                subtitle: `${v.sku} · ${v.color} / ${v.size}`,
                                source: v.image_source,
                              })
                            }
                            className="w-11 h-11 rounded-xl overflow-hidden border border-slate-200 bg-slate-100 shrink-0 hover:ring-2 hover:ring-emerald-500 transition-all"
                            title="Klik untuk perbesar foto produk"
                          >
                            <img
                              src={v.image_url}
                              alt={v.product_name}
                              loading="lazy"
                              className="w-full h-full object-cover"
                            />
                          </button>
                        ) : (
                          <div className="w-11 h-11 rounded-xl border border-dashed border-slate-200 bg-slate-50 flex items-center justify-center shrink-0 text-slate-300">
                            <ImageIcon className="w-4 h-4" />
                          </div>
                        )}
                        <div className="min-w-0 flex-1">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="font-mono text-xs font-bold text-indigo-700">
                              {v.sku}
                            </span>
                            {(v.tiktok_links ?? 0) > 0 && (
                              <span
                                className="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[9.5px] font-bold"
                                title={`Tertaut dengan ${v.tiktok_links} listing/variasi TikTok Shop`}
                              >
                                TT
                              </span>
                            )}
                            {(v.shopee_links ?? 0) > 0 && (
                              <span
                                className="px-1.5 py-0.5 rounded bg-orange-100 text-orange-800 border border-orange-200 text-[9.5px] font-bold"
                                title={`Tertaut dengan ${v.shopee_links} listing/variasi Shopee`}
                              >
                                SHP{v.shopee_links && v.shopee_links > 1 ? ` ×${v.shopee_links}` : ''}
                              </span>
                            )}
                            {catalogView === 'archived' && (
                              <span
                                className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold ${
                                  v.archive_reason === 'habis'
                                    ? 'bg-amber-100 text-amber-800 border border-amber-200'
                                    : v.archive_reason === 'arsip_manual'
                                      ? 'bg-rose-100 text-rose-700 border border-rose-200'
                                      : 'bg-slate-200 text-slate-700'
                                }`}
                              >
                                {v.archive_reason === 'habis'
                                  ? 'Habis (Stok 0)'
                                  : v.archive_reason === 'arsip_manual'
                                    ? 'Arsip Manual'
                                    : 'Tidak Live'}
                              </span>
                            )}
                            {isRowModified && (
                              <span className="px-1.5 py-0.5 rounded bg-amber-200 text-amber-900 text-[10px] font-bold">
                                Diubah
                              </span>
                            )}
                          </div>
                          <div className="font-medium text-slate-900">
                            {v.product_name}
                          </div>
                          <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5">
                            <span>
                              {v.color} / {v.size} • Stok: {v.stock_qty}
                            </span>
                            <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-100 text-slate-600">
                              {v.category}
                            </span>
                            {!inlineEditMode && (
                              <button
                                type="button"
                                onClick={() => selectAllVariantsOfProduct(v.product_name)}
                                className="text-[10px] text-indigo-600 hover:underline font-semibold"
                                title={`Centang semua varian warna/ukuran dari ${v.product_name}`}
                              >
                                + Pilih semua varian
                              </button>
                            )}
                          </div>
                        </div>
                      </div>
                    </td>

                    {inlineEditMode && draft ? (
                      <>
                        {canSeeFinance && (
                          <td className="px-3 py-2 text-right">
                            <div className="space-y-1">
                              <input
                                type="number"
                                value={draft.hpp}
                                onChange={(e) =>
                                  updateInlineField(v.id, 'hpp', Number(e.target.value))
                                }
                                aria-label="HPP"
                                className="w-24 px-2 py-1 rounded-lg border border-slate-300 text-xs text-right font-semibold"
                              />
                              <input
                                type="number"
                                value={draft.packing_cost}
                                onChange={(e) =>
                                  updateInlineField(
                                    v.id,
                                    'packing_cost',
                                    Number(e.target.value)
                                  )
                                }
                                aria-label="Packing"
                                placeholder="Pack"
                                className="w-24 px-2 py-1 rounded-lg border border-slate-200 text-[11px] text-right text-slate-600"
                              />
                            </div>
                          </td>
                        )}
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            value={draft.harga_jual_shopee}
                            onChange={(e) =>
                              updateInlineField(
                                v.id,
                                'harga_jual_shopee',
                                Number(e.target.value)
                              )
                            }
                            className="w-24 px-2 py-1 rounded-lg border border-orange-300 text-xs font-semibold"
                          />
                          {canSeeFinance && (
                            <div className="text-[10px] text-slate-500 mt-0.5">
                              Margin:{' '}
                              {
                                calculateChannelMargin(
                                  draft.harga_jual_shopee,
                                  draft.hpp,
                                  draft.packing_cost,
                                  feeSettings.shopee
                                ).marginPct
                              }
                              %
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            value={draft.harga_jual_tiktok}
                            onChange={(e) =>
                              updateInlineField(
                                v.id,
                                'harga_jual_tiktok',
                                Number(e.target.value)
                              )
                            }
                            className="w-24 px-2 py-1 rounded-lg border border-slate-300 text-xs font-semibold"
                          />
                          {canSeeFinance && (
                            <div className="text-[10px] text-slate-500 mt-0.5">
                              Margin:{' '}
                              {
                                calculateChannelMargin(
                                  draft.harga_jual_tiktok,
                                  draft.hpp,
                                  draft.packing_cost,
                                  feeSettings.tiktok
                                ).marginPct
                              }
                              %
                            </div>
                          )}
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            value={draft.harga_jual_lazada}
                            onChange={(e) =>
                              updateInlineField(
                                v.id,
                                'harga_jual_lazada',
                                Number(e.target.value)
                              )
                            }
                            className="w-24 px-2 py-1 rounded-lg border border-blue-300 text-xs font-semibold"
                          />
                        </td>
                        <td className="px-3 py-2">
                          <input
                            type="number"
                            value={draft.harga_reseller}
                            onChange={(e) =>
                              updateInlineField(
                                v.id,
                                'harga_reseller',
                                Number(e.target.value)
                              )
                            }
                            className="w-24 px-2 py-1 rounded-lg border border-emerald-300 text-xs font-semibold"
                          />
                        </td>
                        <td className="px-3 py-2 text-right">
                          <input
                            type="number"
                            min={0}
                            value={draft.min_stock_alert}
                            onChange={(e) =>
                              updateInlineField(
                                v.id,
                                'min_stock_alert',
                                Number(e.target.value)
                              )
                            }
                            className="w-16 px-2 py-1 rounded-lg border border-slate-200 text-xs text-right"
                          />
                        </td>
                      </>
                    ) : (
                      <>
                        {canSeeFinance && (
                          <td className="px-4 py-3 text-right">
                            <div className="font-semibold text-slate-800">
                              {formatRupiah(
                                v.hpp + pack + Number(feeSettings.shopee?.ops_packing_cost || 0)
                              )}
                            </div>
                            <div className="text-[11px] text-slate-500">
                              HPP {formatRupiah(v.hpp)}
                              {pack > 0 ? ` + Pack ${formatRupiah(pack)}` : ''}
                              {Number(feeSettings.shopee?.ops_packing_cost || 0) > 0
                                ? ` + Ops/Pack ${formatRupiah(Number(feeSettings.shopee?.ops_packing_cost || 0))}`
                                : ''}
                            </div>
                          </td>
                        )}
                        <td className="px-4 py-3">
                          {renderMarginBadge(
                            v.harga_jual_shopee ?? v.harga_fix,
                            v.hpp,
                            pack,
                            'shopee'
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {renderMarginBadge(
                            v.harga_jual_tiktok ?? v.harga_fix,
                            v.hpp,
                            pack,
                            'tiktok'
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {renderMarginBadge(
                            v.harga_jual_lazada ?? v.harga_fix,
                            v.hpp,
                            pack,
                            'lazada'
                          )}
                        </td>
                        <td className="px-4 py-3">
                          {renderMarginBadge(v.harga_reseller, v.hpp, pack, 'reseller')}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => setEditingVariant(v)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={archivingBusy}
                              onClick={() =>
                                handleToggleArchiveProducts({
                                  productIds: [v.product_id],
                                  isActive: catalogView === 'archived',
                                })
                              }
                              title={
                                catalogView === 'archived'
                                  ? `Aktifkan kembali "${v.product_name}" ke Master Produk Live`
                                  : `Arsipkan "${v.product_name}" ke Arsip OpsHub`
                              }
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold disabled:opacity-50 ${
                                catalogView === 'archived'
                                  ? 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100 border border-emerald-200'
                                  : 'bg-slate-50 text-slate-500 hover:bg-amber-50 hover:text-amber-700 border border-slate-200'
                              }`}
                            >
                              {catalogView === 'archived' ? (
                                <>
                                  <ArchiveRestore className="w-3.5 h-3.5" />
                                  Aktifkan
                                </>
                              ) : (
                                <Archive className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                        </td>
                      </>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
        <TablePagination
          totalItems={filtered.length}
          page={prodPage}
          pageSize={prodPageSize}
          onPageChange={setProdPage}
          onPageSizeChange={setProdPageSize}
          itemLabel="SKU"
        />
      </div>
        </div>
      )}

      {/* Modal Visual Photo Matcher */}
      {showPhotoMatcher && (
        <VisualPhotoMatcherModal
          onClose={() => setShowPhotoMatcher(false)}
          onApplied={() => loadData(false)}
        />
      )}

      {/* Lightbox Zoom Foto Produk */}
      {zoomPhoto && (
        <div
          className="fixed inset-0 z-50 bg-black/75 backdrop-blur-xs flex items-center justify-center p-4"
          onClick={() => setZoomPhoto(null)}
        >
          <div
            className="max-w-md w-full bg-white rounded-3xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold text-slate-900 truncate">{zoomPhoto.title}</p>
                <p className="text-xs text-slate-500 truncate">
                  {zoomPhoto.subtitle}
                  {zoomPhoto.source ? ` · Foto ${zoomPhoto.source.toUpperCase()}` : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setZoomPhoto(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100 shrink-0"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img
              src={zoomPhoto.url}
              alt={zoomPhoto.title}
              className="w-full max-h-[70vh] object-contain bg-slate-50"
            />
          </div>
        </div>
      )}
    </div>
  );
}
