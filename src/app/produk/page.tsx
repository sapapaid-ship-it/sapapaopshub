'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
import { getClientCache, setClientCache } from '@/lib/client-cache';
import { parseIdNumber } from '@/lib/number-parser';
import TablePagination from '@/components/TablePagination';
import {
  Calculator,
  Search,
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
  Image as ImageIcon,
  Archive,
  ArchiveRestore,
  Radio,
  Store,
  MapPin,
  ArrowLeftRight,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import { TENANT_CONFIG } from '@/lib/tenant-config';
import {
  calculateChannelMargin,
  DEFAULT_MARKETPLACE_FEES,
} from '@/lib/margin';
import type { Channel, MarketplaceFeeSetting } from '@/lib/types';

const SalesMatrixGilfanPanel = dynamic(
  () => import('@/components/sheets/SalesMatrixGilfanPanel'),
  {
    ssr: false,
    loading: () => (
      <div className="py-10 text-center text-xs text-slate-400">
        Memuat Matriks Penjualan…
      </div>
    ),
  }
);
const ProductSalesTab = dynamic(() => import('@/components/ProductSalesTab'), {
  ssr: false,
  loading: () => (
    <div className="py-10 text-center text-xs text-slate-400">
      Memuat Data Penjualan…
    </div>
  ),
});
const SkuProfitAnalyticsPanel = dynamic(
  () => import('@/components/produk/SkuProfitAnalyticsPanel'),
  {
    ssr: false,
    loading: () => (
      <div className="py-10 text-center text-xs text-slate-400">
        Memuat Analisa Profit SKU…
      </div>
    ),
  }
);
const ManualProductMatcherPanel = dynamic(
  () => import('@/components/produk/ManualProductMatcherPanel'),
  {
    ssr: false,
    loading: () => (
      <div className="py-10 text-center text-xs text-slate-400">
        Memuat Studio Pencocokan Produk Manual…
      </div>
    ),
  }
);

interface DirectMpRow {
  id: string;
  channel: 'tiktok' | 'shopee';
  store_id: string;
  store_name: string;
  item_id: string;
  model_id: string;
  product_name: string;
  seller_sku: string;
  variant_name: string;
  color: string;
  size: string;
  category: string;
  marketplace_status: string;
  stock_qty: number;
  price: number;
  original_price: number;
  image_url: string | null;
  full_image_url: string | null;
  synced_at: string;
  hpp: number;
  packing_cost: number;
  min_stock_alert: number;
  rack_location: string;
  manual_archived: boolean;
  is_live_marketplace: boolean;
  archive_reason: 'live' | 'habis' | 'tidak_live' | 'arsip_manual';
}

interface ChannelSummary {
  store_name: string;
  synced_at: string;
  total_products: number;
  total_variants: number;
  live_products: number;
  live_variants: number;
  habis_variants: number;
  archived_variants: number;
}

interface MpCatalogResponse {
  ok: boolean;
  is_demo?: boolean;
  can_see_finance?: boolean;
  items?: DirectMpRow[];
  fee_settings?: MarketplaceFeeSetting[];
  summary?: {
    tiktok: ChannelSummary;
    shopee: ChannelSummary;
  };
}

type ProductSortKey =
  | 'product_name'
  | 'seller_sku'
  | 'stock_qty'
  | 'price'
  | 'hpp_total'
  | 'margin_pct';

interface InlineEditDraft {
  hpp: number;
  packing_cost: number;
  rack_location: string;
  min_stock_alert: number;
}

type BulkAdjustMode = 'set' | 'delta_rp' | 'delta_pct';

function formatSyncTimeWib(iso: string): string {
  if (!iso) return 'Belum pernah ditarik';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return '-';
  const d = new Date(ms + 7 * 3600 * 1000);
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
  const day = d.getUTCDate();
  const mon = months[d.getUTCMonth()];
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mm = String(d.getUTCMinutes()).padStart(2, '0');
  return `${day} ${mon}, ${hh}:${mm} WIB`;
}

export default function ProdukMarginPage() {
  const [activeTab, setActiveTab] = useState<
    'master' | 'manual_match' | 'sku_profit' | 'sales' | 'matrix_gilfan'
  >('master');
  const [mpFilter, setMpFilter] = useState<'all' | 'tiktok' | 'shopee'>('all');
  const [catalogView, setCatalogView] = useState<'live' | 'archived'>('live');
  const [archiveSubFilter, setArchiveSubFilter] = useState<
    'all' | 'habis' | 'tidak_live'
  >('all');
  const [hppFilter, setHppFilter] = useState<'all' | 'missing' | 'filled'>('all');

  const [items, setItems] = useState<DirectMpRow[]>([]);
  const [summary, setSummary] = useState<{
    tiktok: ChannelSummary;
    shopee: ChannelSummary;
  } | null>(null);
  const [feeSettings, setFeeSettings] = useState<
    Record<Channel, MarketplaceFeeSetting>
  >(DEFAULT_MARKETPLACE_FEES);
  const [isDemo, setIsDemo] = useState(false);
  const [canSeeFinance, setCanSeeFinance] = useState(false);
  const [loadingList, setLoadingList] = useState(true);

  const [search, setSearch] = useState('');
  const [filterProduct, setFilterProduct] = useState('all');
  const [sortBy, setSortBy] = useState<ProductSortKey>('product_name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [prodPage, setProdPage] = useState(1);
  const [prodPageSize, setProdPageSize] = useState(50);

  const [showCalc, setShowCalc] = useState(false);
  const [zoomPhoto, setZoomPhoto] = useState<{
    url: string;
    title: string;
    subtitle: string;
    channel: 'tiktok' | 'shopee';
  } | null>(null);

  // Kalkulator Margin (Owner only)
  const [calcHpp, setCalcHpp] = useState('65000');
  const [calcPacking, setCalcPacking] = useState('0');
  const [calcAdsPerPcs, setCalcAdsPerPcs] = useState('5000');
  const [calcTargetMargin, setCalcTargetMargin] = useState('25');
  const [calcPrice, setCalcPrice] = useState('129000');

  const [editingRow, setEditingRow] = useState<DirectMpRow | null>(null);
  const [savingSingle, setSavingSingle] = useState(false);
  const [archivingBusy, setArchivingBusy] = useState(false);
  const [pullingMp, setPullingMp] = useState<null | 'all' | 'tiktok' | 'shopee'>(null);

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
  const [bulkRack, setBulkRack] = useState('');
  const [bulkMinStock, setBulkMinStock] = useState('');
  const [bulkCategory, setBulkCategory] = useState('');
  const [savingBulk, setSavingBulk] = useState(false);

  const [inlineEditMode, setInlineEditMode] = useState(false);
  const [inlineDrafts, setInlineDrafts] = useState<Record<string, InlineEditDraft>>(
    {}
  );
  const [savingInline, setSavingInline] = useState(false);

  async function loadData(useCache = false) {
    if (useCache) {
      const cached = getClientCache<MpCatalogResponse>('produk:mp-catalog:v1', 60_000);
      if (cached && cached.ok) {
        setIsDemo(Boolean(cached.is_demo));
        setCanSeeFinance(Boolean(cached.can_see_finance));
        setItems(cached.items ?? []);
        if (cached.summary) setSummary(cached.summary);
        if (Array.isArray(cached.fee_settings)) {
          const map = { ...DEFAULT_MARKETPLACE_FEES };
          for (const f of cached.fee_settings) map[f.channel] = f;
          setFeeSettings(map);
        }
        setLoadingList(false);
      }
    }

    try {
      const res = await fetch('/api/produk/mp-catalog', { cache: 'no-store' });
      const json = (await res.json()) as MpCatalogResponse;
      if (json.ok) {
        setIsDemo(Boolean(json.is_demo));
        setCanSeeFinance(Boolean(json.can_see_finance));
        setItems(json.items ?? []);
        if (json.summary) setSummary(json.summary);
        if (Array.isArray(json.fee_settings)) {
          const map = { ...DEFAULT_MARKETPLACE_FEES };
          for (const f of json.fee_settings) map[f.channel] = f;
          setFeeSettings(map);
        }
        setClientCache('produk:mp-catalog:v1', json);
      }
    } catch (err) {
      console.error(err);
    } finally {
      setLoadingList(false);
    }
  }

  useEffect(() => {
    loadData(true);
  }, []);

  async function handlePullMarketplace(target: 'all' | 'tiktok' | 'shopee') {
    setPullingMp(target);
    setFeedback(null);
    try {
      if (target === 'all') {
        // Jalankan TikTok & Shopee secara paralel dalam 2 request terpisah agar masing-masing punya kuota waktu penuh!
        const [ttRes, shRes] = await Promise.all([
          fetch('/api/produk/mp-catalog', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'pull', channel: 'tiktok' }),
          }).then((r) => r.json()),
          fetch('/api/produk/mp-catalog', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'pull', channel: 'shopee' }),
          }).then((r) => r.json()),
        ]);
        const okAny = Boolean(ttRes?.ok || shRes?.ok);
        const parts = [ttRes?.message || ttRes?.error, shRes?.message || shRes?.error].filter(Boolean);
        setFeedback({
          type: okAny ? 'success' : 'error',
          text: parts.join(' | ') || 'Tarik katalog marketplace selesai.',
        });
        await loadData(false);
      } else {
        const res = await fetch('/api/produk/mp-catalog', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'pull', channel: target }),
        });
        const json = await res.json();
        setFeedback({
          type: json.ok ? 'success' : 'error',
          text: json.message || json.error || 'Gagal menarik katalog marketplace.',
        });
        if (json.ok) await loadData(false);
      }
    } catch {
      setFeedback({
        type: 'error',
        text: 'Terjadi kesalahan jaringan saat menarik produk langsung dari marketplace.',
      });
    } finally {
      setPullingMp(null);
    }
  }

  // Scoped items by Marketplace filter
  const mpScopedItems = useMemo(() => {
    if (mpFilter === 'all') return items;
    return items.filter((it) => it.channel === mpFilter);
  }, [items, mpFilter]);

  const liveItemsAll = useMemo(
    () => items.filter((it) => it.is_live_marketplace),
    [items]
  );
  const archivedItemsAll = useMemo(
    () => items.filter((it) => !it.is_live_marketplace),
    [items]
  );

  const liveItemsScoped = useMemo(
    () => mpScopedItems.filter((it) => it.is_live_marketplace),
    [mpScopedItems]
  );
  const archivedItemsScoped = useMemo(
    () => mpScopedItems.filter((it) => !it.is_live_marketplace),
    [mpScopedItems]
  );

  const liveProductCountScoped = useMemo(
    () => new Set(liveItemsScoped.map((x) => `${x.channel}:${x.item_id}`)).size,
    [liveItemsScoped]
  );
  const archivedProductCountScoped = useMemo(
    () => new Set(archivedItemsScoped.map((x) => `${x.channel}:${x.item_id}`)).size,
    [archivedItemsScoped]
  );
  const habisCountScoped = useMemo(
    () => archivedItemsScoped.filter((x) => x.archive_reason === 'habis').length,
    [archivedItemsScoped]
  );
  const nonLiveCountScoped = useMemo(
    () => archivedItemsScoped.filter((x) => x.archive_reason !== 'habis').length,
    [archivedItemsScoped]
  );

  const ttStats = useMemo(() => {
    const ttAll = items.filter((x) => x.channel === 'tiktok');
    const ttLive = ttAll.filter((x) => x.is_live_marketplace);
    return {
      storeName: summary?.tiktok.store_name || 'TikTok SAPAPA',
      syncedAt: summary?.tiktok.synced_at || '',
      totalProducts: new Set(ttAll.map((x) => x.item_id)).size,
      totalVariants: ttAll.length,
      liveProducts: new Set(ttLive.map((x) => x.item_id)).size,
      liveVariants: ttLive.length,
      archivedVariants: ttAll.length - ttLive.length,
    };
  }, [items, summary]);

  const shStats = useMemo(() => {
    const shAll = items.filter((x) => x.channel === 'shopee');
    const shLive = shAll.filter((x) => x.is_live_marketplace);
    return {
      storeName: summary?.shopee.store_name || 'SAPAPA GROUP',
      syncedAt: summary?.shopee.synced_at || '',
      totalProducts: new Set(shAll.map((x) => x.item_id)).size,
      totalVariants: shAll.length,
      liveProducts: new Set(shLive.map((x) => x.item_id)).size,
      liveVariants: shLive.length,
      archivedVariants: shAll.length - shLive.length,
    };
  }, [items, summary]);

  const activeViewItems = useMemo(() => {
    let base: DirectMpRow[];
    if (catalogView === 'live') {
      base = liveItemsScoped;
    } else if (archiveSubFilter === 'habis') {
      base = archivedItemsScoped.filter((x) => x.archive_reason === 'habis');
    } else if (archiveSubFilter === 'tidak_live') {
      base = archivedItemsScoped.filter((x) => x.archive_reason !== 'habis');
    } else {
      base = archivedItemsScoped;
    }

    if (canSeeFinance && hppFilter === 'missing') {
      return base.filter((x) => x.hpp <= 0);
    }
    if (canSeeFinance && hppFilter === 'filled') {
      return base.filter((x) => x.hpp > 0);
    }
    return base;
  }, [
    catalogView,
    archiveSubFilter,
    liveItemsScoped,
    archivedItemsScoped,
    canSeeFinance,
    hppFilter,
  ]);

  const productNames = useMemo(
    () =>
      Array.from(
        new Set(activeViewItems.map((v) => v.product_name).filter(Boolean))
      ).sort((a, b) => a.localeCompare(b, 'id')),
    [activeViewItems]
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return activeViewItems
      .filter((v) => {
        if (filterProduct !== 'all' && v.product_name !== filterProduct) {
          return false;
        }
        if (!q) return true;
        return (
          v.product_name.toLowerCase().includes(q) ||
          v.seller_sku.toLowerCase().includes(q) ||
          v.variant_name.toLowerCase().includes(q) ||
          v.color.toLowerCase().includes(q) ||
          v.size.toLowerCase().includes(q) ||
          v.category.toLowerCase().includes(q) ||
          v.rack_location.toLowerCase().includes(q) ||
          v.item_id.toLowerCase().includes(q) ||
          v.model_id.toLowerCase().includes(q)
        );
      })
      .slice()
      .sort((a, b) => {
        const dir = sortDir === 'asc' ? 1 : -1;
        switch (sortBy) {
          case 'seller_sku':
            return (
              (a.seller_sku || a.product_name).localeCompare(
                b.seller_sku || b.product_name,
                'id',
                { numeric: true }
              ) * dir
            );
          case 'product_name':
            return (
              a.product_name.localeCompare(b.product_name, 'id', {
                numeric: true,
              }) *
                dir ||
              a.variant_name.localeCompare(b.variant_name, 'id', {
                numeric: true,
              })
            );
          case 'stock_qty':
            return (a.stock_qty - b.stock_qty) * dir;
          case 'price':
            return (a.price - b.price) * dir;
          case 'hpp_total':
            return (a.hpp + a.packing_cost - (b.hpp + b.packing_cost)) * dir;
          case 'margin_pct': {
            const mA = calculateChannelMargin(
              a.price,
              a.hpp,
              a.packing_cost,
              feeSettings[a.channel]
            ).marginPct;
            const mB = calculateChannelMargin(
              b.price,
              b.hpp,
              b.packing_cost,
              feeSettings[b.channel]
            ).marginPct;
            return (mA - mB) * dir;
          }
          default:
            return 0;
        }
      });
  }, [activeViewItems, filterProduct, search, sortBy, sortDir, feeSettings]);

  function toggleSort(key: ProductSortKey) {
    if (sortBy === key) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(key);
      setSortDir(
        key === 'product_name' || key === 'seller_sku' || key === 'stock_qty'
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

  function selectAllVariantsOfItem(channel: 'tiktok' | 'shopee', itemId: string) {
    const matching = filtered.filter(
      (v) => v.channel === channel && v.item_id === itemId
    );
    setSelectedIds((prev) => {
      const next = new Set(prev);
      for (const v of matching) next.add(v.id);
      return next;
    });
  }

  function applyBulkMath(
    current: number,
    rawInput: string,
    mode: BulkAdjustMode
  ): number {
    const num = Number(rawInput);
    if (!Number.isFinite(num)) return current;
    if (mode === 'set') return Math.max(0, Math.round(num));
    if (mode === 'delta_rp') return Math.max(0, Math.round(current + num));
    const nextRaw = current * (1 + num / 100);
    if (nextRaw >= 10000) return Math.max(0, Math.round(nextRaw / 500) * 500);
    return Math.max(0, Math.round(nextRaw));
  }

  async function handleSaveSingleEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingRow) return;
    setSavingSingle(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/produk/mp-catalog', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_single',
          id: editingRow.id,
          ...(canSeeFinance
            ? {
                hpp: editingRow.hpp,
                packing_cost: editingRow.packing_cost,
              }
            : {}),
          rack_location: editingRow.rack_location,
          min_stock_alert: editingRow.min_stock_alert,
          category: editingRow.category,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setEditingRow(null);
        await loadData(false);
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal menyimpan perubahan.',
        });
      }
    } finally {
      setSavingSingle(false);
    }
  }

  async function handleToggleArchive(ids: string[], isActive: boolean) {
    if (ids.length === 0) return;
    setArchivingBusy(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/produk/mp-catalog', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'set_archive_status',
          ids,
          is_active: isActive,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setSelectedIds(new Set());
        await loadData(false);
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal mengubah status arsip.',
        });
      }
    } finally {
      setArchivingBusy(false);
    }
  }

  async function handleBulkApply(e: React.FormEvent) {
    e.preventDefault();
    if (selectedIds.size === 0) return;
    const hasAnyField = Boolean(
      (canSeeFinance && (bulkHpp.trim() || bulkPacking.trim())) ||
        bulkRack.trim() ||
        bulkMinStock.trim() ||
        bulkCategory.trim()
    );
    if (!hasAnyField) {
      setFeedback({
        type: 'error',
        text: 'Isi minimal satu kolom yang ingin diubah massal.',
      });
      return;
    }

    setSavingBulk(true);
    setFeedback(null);
    const selectedList = items.filter((v) => selectedIds.has(v.id));

    try {
      let res: Response;
      if (bulkMode === 'set') {
        const fields: Record<string, unknown> = {};
        if (canSeeFinance && bulkHpp.trim()) fields.hpp = Number(bulkHpp);
        if (canSeeFinance && bulkPacking.trim())
          fields.packing_cost = Number(bulkPacking);
        if (bulkRack.trim()) fields.rack_location = bulkRack.trim();
        if (bulkMinStock.trim()) fields.min_stock_alert = Number(bulkMinStock);
        if (bulkCategory.trim()) fields.category = bulkCategory.trim();

        res = await fetch('/api/produk/mp-catalog', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'bulk_set',
            ids: selectedList.map((v) => v.id),
            fields,
          }),
        });
      } else {
        const updates = selectedList.map((v) => {
          const row: Record<string, unknown> = { id: v.id };
          if (canSeeFinance && bulkHpp.trim())
            row.hpp = applyBulkMath(v.hpp, bulkHpp, bulkMode);
          if (canSeeFinance && bulkPacking.trim())
            row.packing_cost = applyBulkMath(v.packing_cost, bulkPacking, bulkMode);
          if (bulkRack.trim()) row.rack_location = bulkRack.trim();
          if (bulkMinStock.trim())
            row.min_stock_alert = Math.max(0, Math.round(Number(bulkMinStock)));
          if (bulkCategory.trim()) row.category = bulkCategory.trim();
          return row;
        });

        res = await fetch('/api/produk/mp-catalog', {
          method: 'PATCH',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ action: 'bulk_rows', updates }),
        });
      }

      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setSelectedIds(new Set());
        setBulkHpp('');
        setBulkPacking('');
        setBulkRack('');
        setBulkMinStock('');
        setBulkCategory('');
        await loadData(false);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal edit massal.' });
      }
    } finally {
      setSavingBulk(false);
    }
  }

  function enterInlineEditMode() {
    const drafts: Record<string, InlineEditDraft> = {};
    for (const v of items) {
      drafts[v.id] = {
        hpp: v.hpp,
        packing_cost: v.packing_cost,
        rack_location: v.rack_location || '',
        min_stock_alert: v.min_stock_alert,
      };
    }
    setInlineDrafts(drafts);
    setInlineEditMode(true);
  }

  function updateInlineField<K extends keyof InlineEditDraft>(
    id: string,
    field: K,
    val: InlineEditDraft[K]
  ) {
    setInlineDrafts((prev) => {
      const cur = prev[id];
      if (!cur) return prev;
      return { ...prev, [id]: { ...cur, [field]: val } };
    });
  }

  const modifiedInlineRows = useMemo(() => {
    if (!inlineEditMode) return [];
    return items.filter((v) => {
      const d = inlineDrafts[v.id];
      if (!d) return false;
      return (
        (canSeeFinance && (d.hpp !== v.hpp || d.packing_cost !== v.packing_cost)) ||
        d.rack_location.trim() !== (v.rack_location || '').trim() ||
        d.min_stock_alert !== v.min_stock_alert
      );
    });
  }, [inlineEditMode, items, inlineDrafts, canSeeFinance]);

  async function handleSaveInlineBulk() {
    if (modifiedInlineRows.length === 0) {
      setInlineEditMode(false);
      return;
    }
    setSavingInline(true);
    setFeedback(null);
    try {
      const updates = modifiedInlineRows.map((v) => {
        const d = inlineDrafts[v.id];
        return {
          id: v.id,
          ...(canSeeFinance
            ? { hpp: d.hpp, packing_cost: d.packing_cost }
            : {}),
          rack_location: d.rack_location.trim(),
          min_stock_alert: d.min_stock_alert,
        };
      });
      const res = await fetch('/api/produk/mp-catalog', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'bulk_rows', updates }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setInlineEditMode(false);
        await loadData(false);
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal menyimpan perubahan tabel.',
        });
      }
    } finally {
      setSavingInline(false);
    }
  }

  async function handleExportCatalogExcel() {
    const XLSX = await import('xlsx');
    const rows = filtered.map((v) => ({
      ID: v.id,
      Marketplace: v.channel === 'tiktok' ? 'TikTok Shop' : 'Shopee',
      Toko: v.store_name,
      'Item ID': v.item_id,
      'Model ID': v.model_id,
      'Nama Produk': v.product_name,
      Variasi: v.variant_name || `${v.color} / ${v.size}`,
      'Seller SKU': v.seller_sku || '-',
      Kategori: v.category,
      'Lokasi Rak': v.rack_location || '',
      'Stok Live': v.stock_qty,
      'Min Stok': v.min_stock_alert,
      'Harga Jual MP': v.price,
      ...(canSeeFinance
        ? {
            HPP: v.hpp,
            'Biaya Packing': v.packing_cost,
          }
        : {}),
      Status: v.is_live_marketplace ? 'Live' : v.archive_reason,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Produk Marketplace');
    const suffix = mpFilter === 'all' ? 'SemuaMP' : mpFilter.toUpperCase();
    XLSX.writeFile(
      wb,
      `SAPAPA-Produk-${suffix}-${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  }

  async function handleImportBulkExcel(file: File) {
    setFeedback(null);
    setSavingBulk(true);
    try {
      const [buf, XLSX] = await Promise.all([file.arrayBuffer(), import('xlsx')]);
      const wb = XLSX.read(buf, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rawRows = XLSX.utils.sheet_to_json<Record<string, unknown>>(ws, {
        defval: '',
      });

      const pickNum = (
        row: Record<string, unknown>,
        keys: string[]
      ): number | undefined => {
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
        const id = pickStr(r, ['id']);
        const channel = pickStr(r, ['marketplace', 'channel']);
        const itemId = pickStr(r, ['item id', 'item_id']);
        const modelId = pickStr(r, ['model id', 'model_id']);
        if (!id && !(channel && itemId)) continue;

        const item: Record<string, unknown> = id
          ? { id }
          : { channel, item_id: itemId, model_id: modelId || '0' };

        const hpp = canSeeFinance ? pickNum(r, ['hpp']) : undefined;
        const pack = canSeeFinance ? pickNum(r, ['biaya packing', 'packing']) : undefined;
        const minSt = pickNum(r, ['min stok', 'min_stock']);
        const rack = pickStr(r, ['lokasi rak', 'rak', 'rack']);
        const cat = pickStr(r, ['kategori', 'category']);

        if (hpp !== undefined) item.hpp = hpp;
        if (pack !== undefined) item.packing_cost = pack;
        if (minSt !== undefined) item.min_stock_alert = minSt;
        if (rack) item.rack_location = rack;
        if (cat) item.category = cat;

        if (Object.keys(item).length > (id ? 1 : 3)) updates.push(item);
      }

      if (updates.length === 0) {
        setFeedback({
          type: 'error',
          text: 'Tidak ada baris valid dengan kolom ID (atau Marketplace + Item ID) untuk diperbarui. Export dulu file Excel dari halaman ini lalu edit & upload ulang.',
        });
        return;
      }

      const res = await fetch('/api/produk/mp-catalog', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'bulk_rows', updates }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        await loadData(false);
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal import edit massal Excel.',
        });
      }
    } catch {
      setFeedback({ type: 'error', text: `Gagal membaca file "${file.name}".` });
    } finally {
      setSavingBulk(false);
    }
  }

  function renderPriceAndMargin(row: DirectMpRow) {
    const hasStrike = row.original_price > row.price && row.price > 0;
    if (!canSeeFinance) {
      return (
        <div className="space-y-0.5">
          <div className="font-semibold text-slate-900 tabular-nums">
            {formatRupiah(row.price)}
          </div>
          {hasStrike && (
            <div className="text-[11px] text-slate-400 line-through tabular-nums">
              {formatRupiah(row.original_price)}
            </div>
          )}
        </div>
      );
    }
    if (row.hpp <= 0) {
      return (
        <div className="space-y-0.5">
          <div className="font-semibold text-slate-900 tabular-nums">
            {formatRupiah(row.price)}
          </div>
          <div className="text-[10.5px] text-amber-600 font-medium">
            Isi HPP untuk lihat margin
          </div>
        </div>
      );
    }
    const m = calculateChannelMargin(
      row.price,
      row.hpp,
      row.packing_cost,
      feeSettings[row.channel]
    );
    return (
      <div className="space-y-0.5">
        <div className="font-semibold text-slate-900 tabular-nums">
          {formatRupiah(m.sellingPrice)}
        </div>
        {hasStrike && (
          <div className="text-[10.5px] text-slate-400 line-through tabular-nums">
            {formatRupiah(row.original_price)}
          </div>
        )}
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

  const safePage = Math.min(
    prodPage,
    Math.max(1, Math.ceil(filtered.length / (prodPageSize || 1)))
  );
  const paginatedRows =
    prodPageSize > 0
      ? filtered.slice((safePage - 1) * prodPageSize, safePage * prodPageSize)
      : filtered;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            {canSeeFinance
              ? 'Master Produk Marketplace & Analisa Profit'
              : 'Master Produk Marketplace (Gudang)'}
          </h1>
          <p className="text-sm text-slate-500">
            Seluruh produk ditarik <strong>langsung dari masing-masing marketplace</strong>{' '}
            (TikTok Shop &amp; Shopee terpisah, tanpa penyamaan/sinkronisasi SKU lintas MP).
            {isDemo && ' (Mode Demo)'}
          </p>
        </div>

        {activeTab === 'master' && (
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              disabled={pullingMp !== null}
              onClick={() => handlePullMarketplace('all')}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-[#1C1B19] text-[#FAF9F6] hover:bg-[#312F2B] disabled:opacity-60 shadow-xs transition-colors"
              title="Tarik langsung seluruh produk, variasi, stok, harga & foto terbaru dari TikTok Shop dan Shopee masing-masing"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${pullingMp === 'all' ? 'animate-spin' : ''}`}
              />
              {pullingMp === 'all'
                ? 'Menarik TikTok & Shopee…'
                : 'Tarik Produk Semua MP'}
            </button>
            <button
              type="button"
              disabled={pullingMp !== null}
              onClick={() => handlePullMarketplace('tiktok')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-300 text-slate-800 hover:bg-slate-50 disabled:opacity-60 shadow-xs"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${pullingMp === 'tiktok' ? 'animate-spin' : ''}`}
              />
              {pullingMp === 'tiktok' ? 'Menarik TikTok…' : 'Tarik TikTok'}
            </button>
            <button
              type="button"
              disabled={pullingMp !== null}
              onClick={() => handlePullMarketplace('shopee')}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-semibold bg-orange-50 border border-orange-200 text-orange-800 hover:bg-orange-100 disabled:opacity-60 shadow-xs"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${pullingMp === 'shopee' ? 'animate-spin' : ''}`}
              />
              {pullingMp === 'shopee' ? 'Menarik Shopee…' : 'Tarik Shopee'}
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
          Master Produk Live ({liveItemsAll.length} Varian)
          {archivedItemsAll.length > 0 && (
            <span
              className={`text-[11px] px-1.5 py-0.5 rounded-md font-semibold ${
                activeTab === 'master'
                  ? 'bg-white/20 text-white'
                  : 'bg-slate-100 text-slate-500'
              }`}
            >
              {archivedItemsAll.length} Arsip
            </span>
          )}
        </button>
        <button
          type="button"
          onClick={() => {
            setActiveTab('manual_match');
            setFeedback(null);
          }}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
            activeTab === 'manual_match'
              ? 'bg-[#1C1B19] text-[#FAF9F6] shadow-xs'
              : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <ArrowLeftRight className="w-4 h-4" />
          Cocokkan Produk Manual (TT ↔ Shopee)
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
            {TENANT_CONFIG.enableMatrixGilfan && (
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
            )}
          </>
        )}
      </div>

      {activeTab === 'manual_match' ? (
        <ManualProductMatcherPanel />
      ) : canSeeFinance && activeTab === 'sku_profit' ? (
        <SkuProfitAnalyticsPanel />
      ) : canSeeFinance && activeTab === 'sales' ? (
        <ProductSalesTab />
      ) : TENANT_CONFIG.enableMatrixGilfan && canSeeFinance && activeTab === 'matrix_gilfan' ? (
        <SalesMatrixGilfanPanel />
      ) : (
        <div className="space-y-5">
          {/* Kartu Ringkasan Katalog Masing-Masing Marketplace */}
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            <button
              type="button"
              onClick={() => {
                setMpFilter(mpFilter === 'tiktok' ? 'all' : 'tiktok');
                setFilterProduct('all');
                setSelectedIds(new Set());
                setProdPage(1);
              }}
              className={`text-left p-4 rounded-2xl border transition-all ${
                mpFilter === 'tiktok'
                  ? 'bg-slate-900 text-white border-slate-900 shadow-sm'
                  : 'bg-white text-slate-900 border-slate-200 hover:border-slate-400'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold ${
                      mpFilter === 'tiktok'
                        ? 'bg-white text-slate-900'
                        : 'bg-slate-900 text-white'
                    }`}
                  >
                    <Store className="w-3 h-3" />
                    TIKTOK SHOP
                  </span>
                  <span className="text-xs font-semibold opacity-80">
                    {ttStats.storeName}
                  </span>
                </div>
                <span className="text-[11px] opacity-70">
                  {formatSyncTimeWib(ttStats.syncedAt)}
                </span>
              </div>
              <div className="mt-2.5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <div>
                  <span className="text-xl font-bold tabular-nums">
                    {ttStats.liveProducts}
                  </span>{' '}
                  <span className="text-xs opacity-80">produk live</span>
                </div>
                <div className="text-xs opacity-85">
                  <strong>{ttStats.liveVariants}</strong> varian berstok
                </div>
                <div className="text-xs opacity-70">
                  {ttStats.archivedVariants} habis/arsip (total {ttStats.totalProducts}{' '}
                  produk · {ttStats.totalVariants} varian)
                </div>
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setMpFilter(mpFilter === 'shopee' ? 'all' : 'shopee');
                setFilterProduct('all');
                setSelectedIds(new Set());
                setProdPage(1);
              }}
              className={`text-left p-4 rounded-2xl border transition-all ${
                mpFilter === 'shopee'
                  ? 'bg-orange-600 text-white border-orange-600 shadow-sm'
                  : 'bg-white text-slate-900 border-slate-200 hover:border-orange-300'
              }`}
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] font-bold ${
                      mpFilter === 'shopee'
                        ? 'bg-white text-orange-700'
                        : 'bg-orange-600 text-white'
                    }`}
                  >
                    <Store className="w-3 h-3" />
                    SHOPEE
                  </span>
                  <span className="text-xs font-semibold opacity-80">
                    {shStats.storeName}
                  </span>
                </div>
                <span className="text-[11px] opacity-70">
                  {formatSyncTimeWib(shStats.syncedAt)}
                </span>
              </div>
              <div className="mt-2.5 flex flex-wrap items-baseline gap-x-4 gap-y-1">
                <div>
                  <span className="text-xl font-bold tabular-nums">
                    {shStats.liveProducts}
                  </span>{' '}
                  <span className="text-xs opacity-80">produk live</span>
                </div>
                <div className="text-xs opacity-85">
                  <strong>{shStats.liveVariants}</strong> varian berstok
                </div>
                <div className="text-xs opacity-70">
                  {shStats.archivedVariants} habis/arsip (total {shStats.totalProducts}{' '}
                  produk · {shStats.totalVariants} varian)
                </div>
              </div>
            </button>
          </div>

          {/* Kalkulator Marketplace Standalone (Khusus Owner) */}
          {canSeeFinance && showCalc && (
            <div className="bg-white rounded-2xl p-5 border border-indigo-200 shadow-xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <Calculator className="w-5 h-5 text-indigo-600" />
                  Kalkulator Marketplace (Simulasi Profit &amp; Rekomendasi Harga Jual)
                </h2>
                <span className="text-xs text-slate-500">
                  Otomatis memakai tarif Admin + XTRA + Biaya Proses + Ops/Packing dari
                  Pengaturan Biaya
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
                {(['shopee', 'tiktok', 'lazada', 'reseller'] as Channel[]).map(
                  (ch) => {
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
                    const targetPct = Math.min(
                      80,
                      Math.max(0, Number(calcTargetMargin || 0))
                    );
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
                          <span>
                            Potongan MP ({feePct.toFixed(1)}% +{' '}
                            {formatRupiah(fee?.fixed_fee_per_order || 0)}):
                          </span>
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
                  }
                )}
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

          {/* Panel Edit Satuan */}
          {editingRow && (
            <form
              onSubmit={handleSaveSingleEdit}
              className="bg-white rounded-2xl p-5 border-2 border-amber-300 shadow-xs space-y-4"
            >
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex items-center gap-2">
                    <span
                      className={`px-2 py-0.5 rounded text-[10px] font-bold text-white ${
                        editingRow.channel === 'tiktok'
                          ? 'bg-slate-900'
                          : 'bg-orange-600'
                      }`}
                    >
                      {editingRow.channel === 'tiktok' ? 'TIKTOK' : 'SHOPEE'}
                    </span>
                    <h3 className="text-sm font-bold text-slate-900">
                      {editingRow.product_name}
                    </h3>
                  </div>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Variasi: <strong>{editingRow.variant_name || `${editingRow.color}, ${editingRow.size}`}</strong>
                    {editingRow.seller_sku ? ` · Seller SKU: ${editingRow.seller_sku}` : ''} ·
                    Harga Live MP: <strong>{formatRupiah(editingRow.price)}</strong> · Stok Live:{' '}
                    <strong>{editingRow.stock_qty}</strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setEditingRow(null)}
                  className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>

              <div
                className={`grid grid-cols-2 ${
                  canSeeFinance ? 'sm:grid-cols-5' : 'sm:grid-cols-3'
                } gap-3`}
              >
                {canSeeFinance && (
                  <>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        HPP Produk (Rp)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={editingRow.hpp}
                        onChange={(e) =>
                          setEditingRow({
                            ...editingRow,
                            hpp: Math.max(0, Number(e.target.value)),
                          })
                        }
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm font-semibold"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Biaya Packing Tambahan (Rp)
                      </label>
                      <input
                        type="number"
                        min={0}
                        value={editingRow.packing_cost}
                        onChange={(e) =>
                          setEditingRow({
                            ...editingRow,
                            packing_cost: Math.max(0, Number(e.target.value)),
                          })
                        }
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                  </>
                )}
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Lokasi Rak Gudang
                  </label>
                  <input
                    value={editingRow.rack_location}
                    onChange={(e) =>
                      setEditingRow({
                        ...editingRow,
                        rack_location: e.target.value,
                      })
                    }
                    placeholder="Contoh: A-01"
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Min Stok Alert
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={editingRow.min_stock_alert}
                    onChange={(e) =>
                      setEditingRow({
                        ...editingRow,
                        min_stock_alert: Math.max(0, Number(e.target.value)),
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-slate-700 mb-1">
                    Kategori
                  </label>
                  <input
                    value={editingRow.category}
                    onChange={(e) =>
                      setEditingRow({
                        ...editingRow,
                        category: e.target.value,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setEditingRow(null)}
                  className="px-4 py-2 rounded-xl text-sm text-slate-600 hover:bg-slate-100"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={savingSingle}
                  className="px-4 py-2 rounded-xl text-sm font-semibold bg-amber-600 text-white hover:bg-amber-700 disabled:opacity-50"
                >
                  {savingSingle ? 'Menyimpan…' : 'Simpan Perubahan'}
                </button>
              </div>
            </form>
          )}

          {/* Panel Edit Massal (muncul saat ada varian yang dicentang) */}
          {selectedIds.size > 0 && !inlineEditMode && (
            <form
              onSubmit={handleBulkApply}
              className="bg-indigo-50/90 rounded-2xl p-5 border-2 border-indigo-300 shadow-xs space-y-4"
            >
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-indigo-950 flex items-center gap-2">
                    <Layers className="w-4 h-4 text-indigo-600" />
                    Edit Massal Produk Marketplace ({selectedIds.size} Varian Terpilih)
                  </h3>
                  <p className="text-xs text-indigo-800/80">
                    Isi hanya kolom yang ingin diubah — kolom yang dikosongkan tidak berubah.
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  {canSeeFinance && (
                    <div className="inline-flex rounded-xl bg-white border border-indigo-200 p-0.5 text-xs">
                      {[
                        { id: 'set', label: 'Tetapkan Nilai' },
                        { id: 'delta_rp', label: '+/- Rp' },
                        { id: 'delta_pct', label: '+/- %' },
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
                  )}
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

              <div
                className={`grid grid-cols-2 ${
                  canSeeFinance ? 'sm:grid-cols-5' : 'sm:grid-cols-3'
                } gap-2.5`}
              >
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
                        placeholder={
                          bulkMode === 'set'
                            ? 'Tetap'
                            : bulkMode === 'delta_rp'
                              ? '+/- Rp'
                              : '+/- %'
                        }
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
                        placeholder="Tetap"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-xs"
                      />
                    </div>
                  </>
                )}
                <div>
                  <label className="block text-[11px] font-semibold text-slate-700 mb-1">
                    Lokasi Rak Gudang
                  </label>
                  <input
                    value={bulkRack}
                    onChange={(e) => setBulkRack(e.target.value)}
                    placeholder="Contoh: B-02"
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
                    Kategori
                  </label>
                  <input
                    value={bulkCategory}
                    onChange={(e) => setBulkCategory(e.target.value)}
                    placeholder="Tetap"
                    className="w-full px-2.5 py-1.5 rounded-lg border border-indigo-200 bg-white text-xs"
                  />
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={archivingBusy}
                  onClick={() =>
                    handleToggleArchive(
                      Array.from(selectedIds),
                      catalogView === 'archived'
                    )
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
                    ? 'Menyimpan…'
                    : `Terapkan ke ${selectedIds.size} Varian`}
                </button>
              </div>
            </form>
          )}

          {/* Tabel Utama Katalog Per Marketplace */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            {/* Baris Filter 1: Pilih Marketplace + Live vs Arsip */}
            <div className="px-4 py-3 bg-slate-50/90 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-2">
                {/* Switcher Marketplace */}
                <div className="inline-flex rounded-xl bg-white border border-slate-200 p-0.5 text-xs">
                  {(
                    [
                      {
                        id: 'all',
                        label: `Semua MP (${items.length})`,
                      },
                      {
                        id: 'tiktok',
                        label: `TikTok (${ttStats.liveVariants} live)`,
                      },
                      {
                        id: 'shopee',
                        label: `Shopee (${shStats.liveVariants} live)`,
                      },
                    ] as const
                  ).map((m) => (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setMpFilter(m.id);
                        setFilterProduct('all');
                        setSelectedIds(new Set());
                        setProdPage(1);
                      }}
                      className={`px-3 py-1.5 rounded-lg font-bold transition-all ${
                        mpFilter === m.id
                          ? m.id === 'shopee'
                            ? 'bg-orange-600 text-white'
                            : m.id === 'tiktok'
                              ? 'bg-slate-900 text-white'
                              : 'bg-indigo-600 text-white'
                          : 'text-slate-600 hover:bg-slate-100'
                      }`}
                    >
                      {m.label}
                    </button>
                  ))}
                </div>

                {/* Switcher Live vs Arsip */}
                <button
                  type="button"
                  onClick={() => {
                    setCatalogView('live');
                    setFilterProduct('all');
                    setSelectedIds(new Set());
                    setInlineEditMode(false);
                    setProdPage(1);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                    catalogView === 'live'
                      ? 'bg-emerald-600 text-white shadow-xs'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Radio className="w-3.5 h-3.5" />
                  Live ({liveProductCountScoped} produk · {liveItemsScoped.length})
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
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-bold transition-all ${
                    catalogView === 'archived'
                      ? 'bg-slate-800 text-white shadow-xs'
                      : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                  }`}
                >
                  <Archive className="w-3.5 h-3.5" />
                  Arsip / Habis ({archivedProductCountScoped} produk ·{' '}
                  {archivedItemsScoped.length})
                </button>
              </div>

              {catalogView === 'archived' ? (
                <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                  {[
                    { id: 'all', label: `Semua Arsip (${archivedItemsScoped.length})` },
                    { id: 'habis', label: `Habis / Stok 0 (${habisCountScoped})` },
                    {
                      id: 'tidak_live',
                      label: `Arsip Manual / Tidak Live (${nonLiveCountScoped})`,
                    },
                  ].map((sf) => (
                    <button
                      key={sf.id}
                      type="button"
                      onClick={() => {
                        setArchiveSubFilter(sf.id as 'all' | 'habis' | 'tidak_live');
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
                canSeeFinance && (
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
                    {(
                      [
                        { id: 'all', label: 'Semua HPP' },
                        { id: 'filled', label: 'HPP Terisi' },
                        { id: 'missing', label: 'HPP Belum Diisi' },
                      ] as const
                    ).map((hf) => (
                      <button
                        key={hf.id}
                        type="button"
                        onClick={() => {
                          setHppFilter(hf.id);
                          setProdPage(1);
                        }}
                        className={`px-2.5 py-1 rounded-lg font-semibold transition-colors ${
                          hppFilter === hf.id
                            ? 'bg-indigo-600 text-white'
                            : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-100'
                        }`}
                      >
                        {hf.label}
                      </button>
                    ))}
                  </div>
                )
              )}
            </div>

            {/* Baris Filter 2: Judul + Tombol Bulk/Excel + Search & Sort */}
            <div className="p-4 border-b border-slate-200 space-y-3">
              <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    {catalogView === 'live'
                      ? `Katalog Live ${
                          mpFilter === 'tiktok'
                            ? 'TikTok Shop'
                            : mpFilter === 'shopee'
                              ? 'Shopee'
                              : 'TikTok & Shopee'
                        } (${filtered.length} Varian)`
                      : `Arsip / Habis ${
                          mpFilter === 'tiktok'
                            ? 'TikTok Shop'
                            : mpFilter === 'shopee'
                              ? 'Shopee'
                              : 'Semua MP'
                        } (${filtered.length} Varian)`}
                  </h2>
                  <p className="text-xs text-slate-500">
                    Nama produk, variasi (warna/ukuran), Seller SKU, stok, harga jual &amp; foto
                    mengikuti data asli etalase masing-masing marketplace.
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
                        disabled={savingInline || modifiedInlineRows.length === 0}
                        onClick={handleSaveInlineBulk}
                        className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-xs"
                      >
                        <Save className="w-3.5 h-3.5" />
                        {savingInline
                          ? 'Menyimpan…'
                          : `Simpan Perubahan (${modifiedInlineRows.length})`}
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
                      >
                        <Download className="w-3.5 h-3.5" />
                        Export Excel
                      </button>
                      <button
                        type="button"
                        disabled={savingBulk}
                        onClick={() => excelInputRef.current?.click()}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100 disabled:opacity-50"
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
                    onChange={(e) => {
                      setFilterProduct(e.target.value);
                      setProdPage(1);
                    }}
                    className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700 max-w-[260px]"
                  >
                    <option value="all">
                      Semua Produk ({productNames.length})
                    </option>
                    {productNames.map((pn) => (
                      <option key={pn} value={pn}>
                        {pn}
                      </option>
                    ))}
                  </select>

                  <div className="flex items-center gap-1.5">
                    <span className="text-xs font-medium text-slate-500">
                      Urutkan:
                    </span>
                    <select
                      value={sortBy}
                      onChange={(e) => setSortBy(e.target.value as ProductSortKey)}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-xs font-semibold text-slate-700"
                    >
                      <option value="product_name">Nama Produk</option>
                      <option value="seller_sku">Seller SKU</option>
                      <option value="stock_qty">Stok Live</option>
                      <option value="price">Harga Jual MP</option>
                      {canSeeFinance && <option value="hpp_total">HPP + Packing</option>}
                      {canSeeFinance && <option value="margin_pct">Margin (%)</option>}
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
                </div>

                <div className="relative w-full sm:w-72">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={search}
                    onChange={(e) => {
                      setSearch(e.target.value);
                      setProdPage(1);
                    }}
                    placeholder="Cari nama produk, variasi, SKU, rak, item ID..."
                    className="w-full pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs"
                  />
                </div>
              </div>
            </div>

            {/* Tabel Data */}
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
                          title="Pilih semua varian yang tampil"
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
                        Produk &amp; Variasi Marketplace
                        {renderSortIcon('product_name')}
                      </button>
                    </th>
                    <th className="px-4 py-3 text-right">
                      <button
                        type="button"
                        onClick={() => toggleSort('stock_qty')}
                        className="hover:text-indigo-700 font-semibold uppercase"
                      >
                        Stok Live
                        {renderSortIcon('stock_qty')}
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
                        onClick={() =>
                          toggleSort(canSeeFinance ? 'margin_pct' : 'price')
                        }
                        className="hover:text-indigo-700 font-semibold uppercase"
                      >
                        {canSeeFinance ? 'Harga Jual & Margin' : 'Harga Jual MP'}
                        {renderSortIcon(canSeeFinance ? 'margin_pct' : 'price')}
                      </button>
                    </th>
                    <th className="px-4 py-3">Rak</th>
                    <th className="px-4 py-3 text-right">
                      {inlineEditMode ? 'Min Stok' : 'Aksi'}
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {loadingList && items.length === 0 ? (
                    <tr>
                      <td
                        colSpan={canSeeFinance ? 7 : 6}
                        className="px-4 py-12 text-center text-sm text-slate-400"
                      >
                        Memuat katalog produk marketplace…
                      </td>
                    </tr>
                  ) : paginatedRows.length === 0 ? (
                    <tr>
                      <td
                        colSpan={canSeeFinance ? 7 : 6}
                        className="px-4 py-12 text-center space-y-2"
                      >
                        <p className="text-sm font-medium text-slate-600">
                          {items.length === 0
                            ? 'Belum ada data katalog marketplace. Klik tombol "Tarik Produk Semua MP" di atas.'
                            : 'Tidak ada varian yang cocok dengan filter saat ini.'}
                        </p>
                      </td>
                    </tr>
                  ) : (
                    paginatedRows.map((v) => {
                      const isSelected = selectedIds.has(v.id);
                      const draft = inlineDrafts[v.id];
                      const isRowModified =
                        inlineEditMode &&
                        Boolean(draft) &&
                        ((canSeeFinance &&
                          (draft.hpp !== v.hpp ||
                            draft.packing_cost !== v.packing_cost)) ||
                          draft.rack_location.trim() !==
                            (v.rack_location || '').trim() ||
                          draft.min_stock_alert !== v.min_stock_alert);

                      const opsPacking = Number(
                        feeSettings[v.channel]?.ops_packing_cost || 0
                      );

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
                          <td className="px-4 py-3 max-w-[440px]">
                            <div className="flex items-start gap-3">
                              {v.image_url ? (
                                <button
                                  type="button"
                                  onClick={() =>
                                    setZoomPhoto({
                                      url: v.full_image_url || v.image_url || '',
                                      title: v.product_name,
                                      subtitle: `${v.variant_name || `${v.color} / ${v.size}`}${v.seller_sku ? ` · SKU: ${v.seller_sku}` : ''}`,
                                      channel: v.channel,
                                    })
                                  }
                                  className="w-11 h-11 rounded-xl overflow-hidden border border-slate-200 bg-slate-100 shrink-0 hover:ring-2 hover:ring-indigo-500 transition-all"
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
                                  <span
                                    className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold ${
                                      v.channel === 'tiktok'
                                        ? 'bg-slate-900 text-white'
                                        : 'bg-orange-600 text-white'
                                    }`}
                                  >
                                    {v.channel === 'tiktok' ? 'TIKTOK' : 'SHOPEE'}
                                  </span>
                                  {v.seller_sku && (
                                    <span className="font-mono text-[11px] font-bold text-indigo-700 bg-indigo-50 px-1.5 py-0.5 rounded">
                                      {v.seller_sku}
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
                                <div className="font-semibold text-slate-900 text-[13px] leading-snug mt-0.5 line-clamp-2">
                                  {v.product_name}
                                </div>
                                <div className="text-xs text-slate-500 flex flex-wrap items-center gap-1.5 mt-0.5">
                                  <span className="font-semibold text-slate-700">
                                    {v.variant_name || `${v.color} / ${v.size}`}
                                  </span>
                                  <span className="text-[10px] px-1.5 py-0.2 rounded bg-slate-100 text-slate-600">
                                    {v.category}
                                  </span>
                                  {!inlineEditMode && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        selectAllVariantsOfItem(v.channel, v.item_id)
                                      }
                                      className="text-[10px] text-indigo-600 hover:underline font-semibold"
                                      title="Centang semua variasi dari produk ini"
                                    >
                                      + Pilih semua varian
                                    </button>
                                  )}
                                </div>
                              </div>
                            </div>
                          </td>

                          <td className="px-4 py-3 text-right">
                            <span
                              className={`inline-flex items-center px-2 py-0.5 rounded-lg text-xs font-bold tabular-nums ${
                                v.stock_qty <= 0
                                  ? 'bg-rose-100 text-rose-700'
                                  : v.stock_qty <= v.min_stock_alert
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-emerald-50 text-emerald-700'
                              }`}
                            >
                              {v.stock_qty.toLocaleString('id-ID')}
                            </span>
                          </td>

                          {inlineEditMode && draft ? (
                            <>
                              {canSeeFinance && (
                                <td className="px-3 py-2 text-right">
                                  <div className="space-y-1">
                                    <input
                                      type="number"
                                      min={0}
                                      value={draft.hpp}
                                      onChange={(e) =>
                                        updateInlineField(
                                          v.id,
                                          'hpp',
                                          Math.max(0, Number(e.target.value))
                                        )
                                      }
                                      aria-label="HPP"
                                      className="w-24 px-2 py-1 rounded-lg border border-slate-300 text-xs text-right font-semibold"
                                    />
                                    <input
                                      type="number"
                                      min={0}
                                      value={draft.packing_cost}
                                      onChange={(e) =>
                                        updateInlineField(
                                          v.id,
                                          'packing_cost',
                                          Math.max(0, Number(e.target.value))
                                        )
                                      }
                                      aria-label="Packing"
                                      placeholder="Pack"
                                      className="w-24 px-2 py-1 rounded-lg border border-slate-200 text-[11px] text-right text-slate-600"
                                    />
                                  </div>
                                </td>
                              )}
                              <td className="px-4 py-3">
                                <div className="font-semibold text-slate-900 tabular-nums">
                                  {formatRupiah(v.price)}
                                </div>
                                {canSeeFinance && draft.hpp > 0 && (
                                  <div className="text-[10.5px] text-slate-500 mt-0.5">
                                    Margin:{' '}
                                    {
                                      calculateChannelMargin(
                                        v.price,
                                        draft.hpp,
                                        draft.packing_cost,
                                        feeSettings[v.channel]
                                      ).marginPct
                                    }
                                    %
                                  </div>
                                )}
                              </td>
                              <td className="px-3 py-2">
                                <input
                                  value={draft.rack_location}
                                  onChange={(e) =>
                                    updateInlineField(
                                      v.id,
                                      'rack_location',
                                      e.target.value
                                    )
                                  }
                                  placeholder="A-01"
                                  className="w-20 px-2 py-1 rounded-lg border border-slate-300 text-xs font-mono"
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
                                      Math.max(0, Number(e.target.value))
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
                                  {v.hpp > 0 ? (
                                    <>
                                      <div className="font-semibold text-slate-800 tabular-nums">
                                        {formatRupiah(
                                          v.hpp + v.packing_cost + opsPacking
                                        )}
                                      </div>
                                      <div className="text-[11px] text-slate-500">
                                        HPP {formatRupiah(v.hpp)}
                                        {v.packing_cost > 0
                                          ? ` + Pack ${formatRupiah(v.packing_cost)}`
                                          : ''}
                                        {opsPacking > 0
                                          ? ` + Ops ${formatRupiah(opsPacking)}`
                                          : ''}
                                      </div>
                                    </>
                                  ) : (
                                    <span className="inline-flex px-2 py-0.5 rounded bg-amber-50 text-amber-700 border border-amber-200 text-[11px] font-semibold">
                                      Belum diisi
                                    </span>
                                  )}
                                </td>
                              )}
                              <td className="px-4 py-3">{renderPriceAndMargin(v)}</td>
                              <td className="px-4 py-3">
                                {v.rack_location ? (
                                  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md bg-slate-100 text-slate-800 font-mono text-xs font-bold">
                                    <MapPin className="w-3 h-3 text-slate-500" />
                                    {v.rack_location}
                                  </span>
                                ) : (
                                  <span className="text-xs text-slate-400">-</span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right">
                                <div className="inline-flex items-center gap-1.5">
                                  <button
                                    type="button"
                                    onClick={() => setEditingRow(v)}
                                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                                  >
                                    <Pencil className="w-3.5 h-3.5" />
                                    Edit
                                  </button>
                                  <button
                                    type="button"
                                    disabled={archivingBusy}
                                    onClick={() =>
                                      handleToggleArchive(
                                        [v.id],
                                        catalogView === 'archived'
                                      )
                                    }
                                    title={
                                      catalogView === 'archived'
                                        ? 'Aktifkan kembali varian ini'
                                        : 'Arsipkan varian ini'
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
                    })
                  )}
                </tbody>
              </table>
            </div>

            <TablePagination
              totalItems={filtered.length}
              page={safePage}
              pageSize={prodPageSize}
              onPageChange={setProdPage}
              onPageSizeChange={setProdPageSize}
              itemLabel="Varian"
            />
          </div>
        </div>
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
                <p className="text-sm font-bold text-slate-900 truncate">
                  {zoomPhoto.title}
                </p>
                <p className="text-xs text-slate-500 truncate">
                  {zoomPhoto.subtitle} · {zoomPhoto.channel.toUpperCase()}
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
