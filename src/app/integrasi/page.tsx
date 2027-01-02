'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  Plug,
  RefreshCw,
  Plus,
  Trash2,
  Copy,
  Check,
  ExternalLink,
  Layers,
  ShieldCheck,
  Activity,
  Link2,
  Package,
  AlertTriangle,
  Sparkles,
  Edit3,
  Power,
  Zap,
  Camera,
  HardDrive,
} from 'lucide-react';
import TablePagination from '@/components/TablePagination';
import {
  fetchSessionMe,
  getClientCache,
  getClientCacheAgeMs,
  setClientCache,
} from '@/lib/client-cache';
const CatalogFuzzyAuditPanel = dynamic(
  () => import('@/components/sheets/CatalogFuzzyAuditPanel'),
  { ssr: false, loading: () => <div className="py-10 text-center text-xs text-slate-400">Memuat Audit Katalog…</div> }
);
const TikTokMarketingAdsCard = dynamic(
  () => import('@/components/integrasi/TikTokMarketingAdsCard'),
  { ssr: false }
);
const AutoStockSyncPanel = dynamic(
  () => import('@/components/integrasi/AutoStockSyncPanel'),
  { ssr: false, loading: () => <div className="py-10 text-center text-xs text-[#6B675E]">Memuat Control Center Auto-Sync Stok…</div> }
);
const VisualPhotoMatcherModal = dynamic(
  () => import('@/components/integrasi/VisualPhotoMatcherModal'),
  { ssr: false }
);
const GoogleBackupPanel = dynamic(
  () => import('@/components/integrasi/GoogleBackupPanel'),
  { ssr: false, loading: () => <div className="py-10 text-center text-xs text-[#6B675E]">Memuat Backup Google Sheets &amp; Drive…</div> }
);

interface StoreItem {
  id: string;
  store_name: string;
  channel: 'shopee' | 'tiktok' | 'lazada' | 'tokopedia';
  shop_id: string | null;
  owner_entity_name: string | null;
  nib_number: string | null;
  mode: 'manual' | 'sandbox' | 'live';
  status: 'connected' | 'disconnected' | 'token_expired';
  partner_id: string | null;
  app_key: string | null;
  has_secret: boolean;
  has_access_token: boolean;
  token_expires_at: string | null;
  auto_sync_orders: boolean;
  auto_sync_stock: boolean;
  safety_stock_buffer: number;
  stock_allocation_pct: number;
  max_stock_cap: number | null;
  last_sync_at: string | null;
  last_sync_status: string | null;
  last_sync_note: string | null;
}

interface DetectedStore {
  store_name: string;
  channel: string;
  order_count: number;
}

interface VariantOption {
  id: string;
  sku: string;
  product_name: string;
  color: string;
  size: string;
  stock_qty: number;
}

interface MappingComponent {
  variant_id: string;
  sku: string;
  product_name?: string;
  qty: number;
  current_stock?: number;
  image_url?: string | null;
}

interface SkuMappingItem {
  id: string;
  store_id: string | null;
  store_name: string;
  channel: 'shopee' | 'tiktok' | 'lazada' | 'tokopedia';
  marketplace_sku: string;
  marketplace_item_id: string | null;
  marketplace_model_id: string | null;
  marketplace_product_name: string | null;
  marketplace_image_url?: string | null;
  marketplace_full_image_url?: string | null;
  mapping_type: 'single' | 'bundle';
  components: MappingComponent[];
  safety_stock_override: number | null;
  sync_enabled: boolean;
  raw_available_stock: number;
  computed_push_stock: number;
  applied_safety_buffer: number;
  applied_allocation_pct: number;
  last_pushed_stock: number | null;
  last_pushed_at: string | null;
}

interface SyncLogItem {
  id: number;
  store_name: string | null;
  channel: string;
  sync_type: string;
  direction: string;
  status: string;
  items_processed: number;
  items_failed: number;
  message: string | null;
  created_at: string;
}

const CHANNEL_BADGE: Record<string, string> = {
  shopee: 'bg-orange-50 text-orange-700 border-orange-200',
  tiktok: 'bg-neutral-900 text-white border-neutral-800',
  lazada: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  tokopedia: 'bg-emerald-50 text-emerald-700 border-emerald-200',
};

const CHANNEL_LABEL: Record<string, string> = {
  shopee: 'Shopee',
  tiktok: 'TikTok Shop',
  lazada: 'Lazada',
  tokopedia: 'Tokopedia',
};

export default function IntegrasiPage() {
  const [tab, setTab] = useState<'stores' | 'autosync' | 'mappings' | 'matrix' | 'logs' | 'audit' | 'backup'>('stores');
  const [loading, setLoading] = useState(true);
  const [syncing, setSyncing] = useState(false);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [origin, setOrigin] = useState('https://sapapaopshub.vercel.app');
  const [isOwner, setIsOwner] = useState(false);

  const [stores, setStores] = useState<StoreItem[]>([]);
  const [detectedStores, setDetectedStores] = useState<DetectedStore[]>([]);
  const [mappings, setMappings] = useState<SkuMappingItem[]>([]);
  const [variants, setVariants] = useState<VariantOption[]>([]);
  const [logs, setLogs] = useState<SyncLogItem[]>([]);

  // Form Toko
  const [showStoreForm, setShowStoreForm] = useState(false);
  const [editingStoreId, setEditingStoreId] = useState<string | null>(null);
  const [storeForm, setStoreForm] = useState({
    store_name: '',
    channel: 'shopee' as 'shopee' | 'tiktok' | 'lazada' | 'tokopedia',
    shop_id: '',
    owner_entity_name: '',
    nib_number: '',
    mode: 'manual' as 'manual' | 'sandbox' | 'live',
    partner_id: '',
    app_key: '',
    app_secret: '',
    auto_sync_orders: true,
    auto_sync_stock: true,
    safety_stock_buffer: 2,
    stock_allocation_pct: 100,
    max_stock_cap: '',
  });
  const [savingStore, setSavingStore] = useState(false);

  // Form SKU Mapping / Bundling
  const [showMapForm, setShowMapForm] = useState(false);
  const [mapForm, setMapForm] = useState({
    store_id: '',
    channel: 'shopee' as 'shopee' | 'tiktok' | 'lazada' | 'tokopedia',
    marketplace_sku: '',
    marketplace_item_id: '',
    marketplace_model_id: '',
    marketplace_product_name: '',
    mapping_type: 'single' as 'single' | 'bundle',
    safety_stock_override: '',
    components: [{ variant_id: '', sku: '', product_name: '', qty: 1 }] as MappingComponent[],
  });
  const [savingMap, setSavingMap] = useState(false);
  const [showPhotoMatcher, setShowPhotoMatcher] = useState(false);
  const [mapSearch, setMapSearch] = useState('');
  const [mapChannelFilter, setMapChannelFilter] = useState('all');
  const [mapPage, setMapPage] = useState(1);
  const [mapPageSize, setMapPageSize] = useState(50);
  const [matrixSearch, setMatrixSearch] = useState('');
  const [matrixPage, setMatrixPage] = useState(1);
  const [matrixPageSize, setMatrixPageSize] = useState(50);

  const [mapsLoaded, setMapsLoaded] = useState(false);
  const [logsLoaded, setLogsLoaded] = useState(false);

  const loadStoresOnly = useCallback(async (forceFresh = false) => {
    const cacheKey = 'integrasi:stores';
    if (!forceFresh) {
      const cached = getClientCache<{
        ok?: boolean;
        migration_required?: boolean;
        stores?: StoreItem[];
        detected_stores?: DetectedStore[];
      }>(cacheKey, 120_000);
      if (cached && cached.ok) {
        setMigrationRequired(Boolean(cached.migration_required));
        setStores(cached.stores ?? []);
        setDetectedStores(cached.detected_stores ?? []);
        setLoading(false);
        if (getClientCacheAgeMs(cacheKey) < 30_000) return;
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }
    try {
      const storesRes = await fetch('/api/integrasi/stores', { cache: 'no-store' }).then((r) =>
        r.json()
      );
      setMigrationRequired(Boolean(storesRes.migration_required));
      if (storesRes.ok) {
        setClientCache(cacheKey, storesRes);
        setStores(storesRes.stores ?? []);
        setDetectedStores(storesRes.detected_stores ?? []);
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal memuat data toko omnichannel.' });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadMappings = useCallback(async () => {
    try {
      const mapsRes = await fetch('/api/integrasi/sku-mappings').then((r) => r.json());
      if (mapsRes.migration_required) setMigrationRequired(true);
      if (mapsRes.ok) {
        setMappings(mapsRes.mappings ?? []);
        setVariants(mapsRes.variants ?? []);
        setMapsLoaded(true);
      }
    } catch {
      // Abaikan
    }
  }, []);

  const loadLogs = useCallback(async () => {
    try {
      const logsRes = await fetch('/api/integrasi/sync?limit=80').then((r) => r.json());
      if (logsRes.migration_required) setMigrationRequired(true);
      if (logsRes.ok) {
        setLogs(logsRes.logs ?? []);
        setLogsLoaded(true);
      }
    } catch {
      // Abaikan
    }
  }, []);

  const loadAll = useCallback(async () => {
    await loadStoresOnly(true);
    const tasks: Promise<void>[] = [];
    if (mapsLoaded) tasks.push(loadMappings());
    if (logsLoaded) tasks.push(loadLogs());
    if (tasks.length > 0) await Promise.all(tasks);
  }, [loadStoresOnly, loadMappings, loadLogs, mapsLoaded, logsLoaded]);

  useEffect(() => {
    if ((tab === 'mappings' || tab === 'matrix') && !mapsLoaded) {
      loadMappings();
    }
    if (tab === 'logs' && !logsLoaded) {
      loadLogs();
    }
  }, [tab, mapsLoaded, logsLoaded, loadMappings, loadLogs]);

  useEffect(() => {
    let forceOnOauth = false;
    let requestedTab = '';
    if (typeof window !== 'undefined') {
      setOrigin(window.location.origin);
      const sp = new URLSearchParams(window.location.search);
      requestedTab = (sp.get('tab') || '').trim().toLowerCase();
      if (['stores', 'autosync', 'mappings', 'matrix', 'logs', 'audit'].includes(requestedTab)) {
        setTab(requestedTab as 'stores' | 'autosync' | 'mappings' | 'matrix' | 'logs' | 'audit');
      }
      const oauth = sp.get('oauth');
      const ch = sp.get('channel');
      if (oauth === 'success') {
        forceOnOauth = true;
        setFeedback({
          type: 'success',
          text: `OAuth ${String(ch || '').toUpperCase()} berhasil terhubung untuk toko "${sp.get('store') || ''}"!`,
        });
      } else if (oauth === 'error') {
        setFeedback({
          type: 'error',
          text: `Gagal menghubungkan OAuth ${String(ch || '').toUpperCase()}: ${sp.get('reason') || 'Error tidak diketahui'}`,
        });
      }
    }
    loadStoresOnly(forceOnOauth);
    fetchSessionMe().then((u) => {
      const owner = u?.role === 'owner';
      setIsOwner(owner);
      if (owner && requestedTab === 'backup') {
        setTab('backup');
      }
    });
  }, [loadStoresOnly]);

  function copyText(key: string, value: string) {
    navigator.clipboard.writeText(value);
    setCopiedKey(key);
    setTimeout(() => setCopiedKey(null), 1800);
  }

  function openNewStoreForm(preset?: { store_name?: string; channel?: string }) {
    setEditingStoreId(null);
    setStoreForm({
      store_name: preset?.store_name || '',
      channel: (['shopee', 'tiktok', 'lazada', 'tokopedia'].includes(preset?.channel || '')
        ? preset?.channel
        : 'shopee') as 'shopee' | 'tiktok' | 'lazada' | 'tokopedia',
      shop_id: '',
      owner_entity_name: '',
      nib_number: '',
      mode: 'manual',
      partner_id: '',
      app_key: '',
      app_secret: '',
      auto_sync_orders: true,
      auto_sync_stock: true,
      safety_stock_buffer: 2,
      stock_allocation_pct: 100,
      max_stock_cap: '',
    });
    setShowStoreForm(true);
  }

  function openEditStoreForm(st: StoreItem) {
    setEditingStoreId(st.id);
    setStoreForm({
      store_name: st.store_name,
      channel: st.channel,
      shop_id: st.shop_id || '',
      owner_entity_name: st.owner_entity_name || '',
      nib_number: st.nib_number || '',
      mode: st.mode,
      partner_id: st.partner_id || '',
      app_key: st.app_key || '',
      app_secret: '',
      auto_sync_orders: st.auto_sync_orders,
      auto_sync_stock: st.auto_sync_stock,
      safety_stock_buffer: st.safety_stock_buffer,
      stock_allocation_pct: st.stock_allocation_pct,
      max_stock_cap: st.max_stock_cap != null ? String(st.max_stock_cap) : '',
    });
    setShowStoreForm(true);
  }

  async function handleSaveStore(e: React.FormEvent) {
    e.preventDefault();
    setSavingStore(true);
    setFeedback(null);
    try {
      const method = editingStoreId ? 'PATCH' : 'POST';
      const payload = editingStoreId ? { id: editingStoreId, ...storeForm } : storeForm;
      const res = await fetch('/api/integrasi/stores', {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan toko.' });
      } else {
        setFeedback({
          type: 'success',
          text: editingStoreId
            ? `Konfigurasi toko "${storeForm.store_name}" diperbarui.`
            : `Toko "${storeForm.store_name}" berhasil ditambahkan ke Omnichannel Hub!`,
        });
        setShowStoreForm(false);
        await loadAll();
      }
    } catch {
      setFeedback({ type: 'error', text: 'Terjadi kesalahan jaringan saat menyimpan toko.' });
    } finally {
      setSavingStore(false);
    }
  }

  async function handleDeleteStore(st: StoreItem) {
    if (!confirm(`Hapus toko "${st.store_name}" (${CHANNEL_LABEL[st.channel]}) beserta SKU mapping terkait?`)) {
      return;
    }
    const res = await fetch(`/api/integrasi/stores?id=${encodeURIComponent(st.id)}`, {
      method: 'DELETE',
    });
    const json = await res.json();
    if (!json.ok) {
      setFeedback({ type: 'error', text: json.error || 'Gagal menghapus toko.' });
    } else {
      setFeedback({ type: 'success', text: `Toko "${st.store_name}" dihapus.` });
      await loadAll();
    }
  }

  async function handleConnectOAuth(st: StoreItem) {
    setFeedback(null);
    if (st.channel !== 'shopee' && st.channel !== 'tiktok') {
      setFeedback({
        type: 'info',
        text: `OAuth otomatis saat ini siap untuk Shopee & TikTok Shop. Untuk ${CHANNEL_LABEL[st.channel]} gunakan mode manual/upload.`,
      });
      return;
    }
    try {
      const res = await fetch(
        `/api/integrations/${st.channel}/auth?store_id=${encodeURIComponent(st.id)}`
      );
      const json = await res.json();
      if (!json.ok || !json.auth_url) {
        setFeedback({
          type: 'error',
          text: json.error || 'Isi Partner ID / App Key & Secret terlebih dahulu pada menu Edit Toko.',
        });
        return;
      }
      window.open(json.auth_url, '_blank', 'noopener,noreferrer');
    } catch {
      setFeedback({ type: 'error', text: 'Gagal memulai OAuth marketplace.' });
    }
  }

  async function handleTriggerSync(
    action: 'push_stock' | 'sync_orders' | 'pull_stock' | 'sync_finance' | 'sync_returns',
    storeId?: string
  ) {
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/integrasi/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, store_id: storeId }),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Sync gagal dijalankan.' });
      } else {
        setFeedback({ type: 'success', text: json.message || 'Sinkronisasi selesai!' });
        await loadAll();
      }
    } catch {
      setFeedback({ type: 'error', text: 'Koneksi ke endpoint sync bermasalah.' });
    } finally {
      setSyncing(false);
    }
  }

  async function handleAutoMap(channel: 'shopee' | 'tiktok', storeId?: string) {
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/integrasi/sku-mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'auto_map_catalog',
          channel,
          store_id: storeId || null,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Auto-mapping gagal.' });
      } else {
        setFeedback({ type: 'success', text: json.message });
        await loadAll();
      }
    } finally {
      setSyncing(false);
    }
  }

  async function handleRecalculateHpp() {
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/integrasi/sku-mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'recalculate_hpp', channel: 'all' }),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Hitung ulang HPP gagal.' });
      } else {
        setFeedback({ type: 'success', text: json.message });
        await loadAll();
      }
    } finally {
      setSyncing(false);
    }
  }

  async function handleSaveMapping(e: React.FormEvent) {
    e.preventDefault();
    setSavingMap(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/integrasi/sku-mappings', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ...mapForm,
          store_id: mapForm.store_id || null,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan SKU mapping.' });
      } else {
        setFeedback({
          type: 'success',
          text: `SKU Mapping "${mapForm.marketplace_sku}" berhasil disimpan.`,
        });
        setShowMapForm(false);
        setMapForm({
          store_id: '',
          channel: 'shopee',
          marketplace_sku: '',
          marketplace_item_id: '',
          marketplace_model_id: '',
          marketplace_product_name: '',
          mapping_type: 'single',
          safety_stock_override: '',
          components: [{ variant_id: '', sku: '', product_name: '', qty: 1 }],
        });
        await loadAll();
      }
    } finally {
      setSavingMap(false);
    }
  }

  async function handleToggleMapping(item: SkuMappingItem) {
    const res = await fetch('/api/integrasi/sku-mappings', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id: item.id, sync_enabled: !item.sync_enabled }),
    });
    const json = await res.json();
    if (json.ok) {
      setMappings((prev) =>
        prev.map((m) => (m.id === item.id ? { ...m, sync_enabled: !m.sync_enabled } : m))
      );
    }
  }

  async function handleDeleteMapping(id: string) {
    const res = await fetch(`/api/integrasi/sku-mappings?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    const json = await res.json();
    if (json.ok) {
      setMappings((prev) => prev.filter((m) => m.id !== id));
    }
  }

  const filteredMappings = useMemo(() => {
    const q = mapSearch.trim().toLowerCase();
    return mappings.filter((m) => {
      if (mapChannelFilter !== 'all' && m.channel !== mapChannelFilter) return false;
      if (!q) return true;
      return (
        m.marketplace_sku.toLowerCase().includes(q) ||
        (m.marketplace_product_name || '').toLowerCase().includes(q) ||
        m.components.some((c) => c.sku.toLowerCase().includes(q))
      );
    });
  }, [mappings, mapSearch, mapChannelFilter]);

  const pagedMappings =
    mapPageSize > 0
      ? filteredMappings.slice((mapPage - 1) * mapPageSize, mapPage * mapPageSize)
      : filteredMappings;

  const filteredMatrixVariants = useMemo(() => {
    const q = matrixSearch.trim().toLowerCase();
    return variants.filter((v) => {
      if (!q) return true;
      return (
        v.sku.toLowerCase().includes(q) ||
        v.product_name.toLowerCase().includes(q) ||
        v.color.toLowerCase().includes(q)
      );
    });
  }, [variants, matrixSearch]);

  const pagedMatrixVariants =
    matrixPageSize > 0
      ? filteredMatrixVariants.slice(
          (matrixPage - 1) * matrixPageSize,
          matrixPage * matrixPageSize
        )
      : filteredMatrixVariants;

  const connectedCount = stores.filter((s) => s.status === 'connected').length;
  const bundleCount = mappings.filter((m) => m.mapping_type === 'bundle').length;
  const activeSyncCount = mappings.filter((m) => m.sync_enabled).length;

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#141413]">
            Omnichannel &amp; Sinkronisasi Marketplace
          </h1>
          <p className="text-sm text-[#6B675E] mt-1">
            Pusat koneksi multi-toko Shopee &amp; TikTok Shop, SKU Mapping, Paket Bundling, dan alokasi stok anti-oversell.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            disabled={syncing || stores.length === 0}
            onClick={() => handleTriggerSync('sync_orders')}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED] disabled:opacity-50 transition-colors"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${syncing ? 'animate-spin' : ''}`} />
            Cek Sync Order
          </button>
          <button
            type="button"
            disabled={syncing || stores.length === 0}
            onClick={() => handleTriggerSync('push_stock')}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800 disabled:opacity-50 transition-colors"
          >
            <Layers className="w-3.5 h-3.5" />
            Push / Hitung Stok Massal
          </button>
        </div>
      </div>

      {/* Migration Notice */}
      {migrationRequired && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex flex-wrap items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <AlertTriangle className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
            <div className="text-xs text-amber-900 space-y-1">
              <p className="font-bold">Tabel Database Omnichannel v4 Belum Aktif di Supabase</p>
              <p>
                Jalankan file <code className="font-mono bg-amber-100 px-1.5 py-0.5 rounded">migration_omnichannel_v4.sql</code> di Supabase SQL Editor untuk mengaktifkan penyimpanan toko, SKU mapping, bundling, video packing, dan CRM secara permanen.
              </p>
            </div>
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : feedback.type === 'info'
                ? 'bg-blue-50 border-blue-200 text-blue-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button
            type="button"
            onClick={() => setFeedback(null)}
            className="text-xs underline opacity-75 hover:opacity-100"
          >
            Tutup
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6B675E]">
            Toko Terdaftar
          </p>
          <p className="mt-1.5 text-2xl font-bold tabular-nums text-[#141413]">
            {stores.length}
          </p>
          <p className="text-[11px] text-[#6B675E] mt-1">
            {connectedCount} terhubung OAuth live
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6B675E]">
            SKU Mapping Aktif
          </p>
          <p className="mt-1.5 text-2xl font-bold tabular-nums text-[#141413]">
            {activeSyncCount}
          </p>
          <p className="text-[11px] text-[#6B675E] mt-1">
            dari {mappings.length} total tautan SKU
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6B675E]">
            Paket Bundling / Combo
          </p>
          <p className="mt-1.5 text-2xl font-bold tabular-nums text-[#141413]">
            {bundleCount}
          </p>
          <p className="text-[11px] text-[#6B675E] mt-1">
            Hitung stok komponen otomatis
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4">
          <p className="text-[11px] font-semibold uppercase tracking-wider text-[#6B675E]">
            Master Katalog Gudang
          </p>
          <p className="mt-1.5 text-2xl font-bold tabular-nums text-[#141413]">
            {variants.length}
          </p>
          <p className="text-[11px] text-[#6B675E] mt-1">
            Varian siap disinkronkan
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E6E3DC] pb-3">
        {[
          { id: 'stores', label: `Toko & OAuth (${stores.length})`, icon: Plug },
          { id: 'autosync', label: 'Anti-Oversell & Auto-Sync', icon: Zap },
          { id: 'mappings', label: `SKU Mapping & Bundling (${mappings.length})`, icon: Link2 },
          { id: 'matrix', label: 'Matrix Alokasi Stok', icon: ShieldCheck },
          { id: 'audit', label: 'Audit Katalog & Lengkapi SKU', icon: Sparkles },
          { id: 'logs', label: `Log Sync & Webhook (${logs.length})`, icon: Activity },
          ...(isOwner ? [{ id: 'backup', label: 'Backup Sheets & Drive', icon: HardDrive }] : []),
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
                active
                  ? 'bg-[#141413] text-white'
                  : 'bg-white border border-[#E6E3DC] text-[#524F48] hover:bg-[#F4F2ED]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: STORES & OAUTH */}
      {tab === 'stores' && (
        <div className="space-y-5">
          {/* TikTok Marketing API — Biaya Ads Real-Time (Khusus Owner) */}
          {isOwner && <TikTokMarketingAdsCard onSynced={loadAll} />}

          {/* Detected stores shortcut */}
          {detectedStores.length > 0 && (
            <div className="bg-[#F4F2ED] border border-[#E6E3DC] rounded-2xl p-4">
              <div className="flex flex-wrap items-center justify-between gap-2 mb-2.5">
                <div className="flex items-center gap-2">
                  <Sparkles className="w-4 h-4 text-[#141413]" />
                  <h2 className="text-xs font-bold text-[#141413]">
                    Toko Terdeteksi Otomatis dari Riwayat Pesanan Kamu
                  </h2>
                </div>
                <span className="text-[11px] text-[#6B675E]">
                  Klik untuk langsung daftarkan ke Omnichannel Hub
                </span>
              </div>
              <div className="flex flex-wrap gap-2">
                {detectedStores.map((ds) => (
                  <button
                    key={`${ds.channel}-${ds.store_name}`}
                    type="button"
                    onClick={() => openNewStoreForm(ds)}
                    className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white border border-[#E6E3DC] hover:border-[#141413] text-xs font-semibold text-[#141413] transition-colors"
                  >
                    <span
                      className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                        CHANNEL_BADGE[ds.channel] || 'bg-neutral-100 text-neutral-700'
                      }`}
                    >
                      {CHANNEL_LABEL[ds.channel] || ds.channel}
                    </span>
                    <span>{ds.store_name}</span>
                    <span className="text-[10px] text-[#6B675E] tabular-nums">
                      ({ds.order_count} order)
                    </span>
                    <Plus className="w-3 h-3" />
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Action bar */}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h2 className="text-sm font-bold text-[#141413]">Daftar Koneksi Toko Marketplace</h2>
            <button
              type="button"
              onClick={() => openNewStoreForm()}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800 transition-colors"
            >
              <Plus className="w-3.5 h-3.5" />
              Tambah Toko Baru
            </button>
          </div>

          {/* Add / Edit Store Form */}
          {showStoreForm && (
            <form
              onSubmit={handleSaveStore}
              className="bg-white border border-[#141413] rounded-2xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#141413]">
                  {editingStoreId ? 'Edit Konfigurasi Toko & API' : 'Tambah Toko Marketplace Baru'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowStoreForm(false)}
                  className="text-xs text-[#6B675E] hover:text-[#141413]"
                >
                  Batal
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3.5">
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Nama Toko *
                  </label>
                  <input
                    required
                    value={storeForm.store_name}
                    onChange={(e) => setStoreForm({ ...storeForm, store_name: e.target.value })}
                    placeholder="Contoh: By.Fanna / your.outwear / SAPAPA"
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Channel Marketplace *
                  </label>
                  <select
                    value={storeForm.channel}
                    onChange={(e) =>
                      setStoreForm({
                        ...storeForm,
                        channel: e.target.value as typeof storeForm.channel,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
                  >
                    <option value="shopee">Shopee</option>
                    <option value="tiktok">TikTok Shop / Tokopedia</option>
                    <option value="lazada">Lazada</option>
                    <option value="tokopedia">Tokopedia (Legacy)</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Mode Operasional
                  </label>
                  <select
                    value={storeForm.mode}
                    onChange={(e) =>
                      setStoreForm({
                        ...storeForm,
                        mode: e.target.value as typeof storeForm.mode,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
                  >
                    <option value="manual">Manual / Belum OAuth</option>
                    <option value="sandbox">Sandbox / Testing API</option>
                    <option value="live">Live Production API</option>
                  </select>
                </div>

                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Pemilik KTP / Entitas Toko
                  </label>
                  <input
                    value={storeForm.owner_entity_name}
                    onChange={(e) =>
                      setStoreForm({ ...storeForm, owner_entity_name: e.target.value })
                    }
                    placeholder="Nama KTP / PT pemilik toko"
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Nomor NIB (Opsional)
                  </label>
                  <input
                    value={storeForm.nib_number}
                    onChange={(e) => setStoreForm({ ...storeForm, nib_number: e.target.value })}
                    placeholder="13 digit NIB OSS RBA"
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Shop ID / Shop Cipher (Bila Ada)
                  </label>
                  <input
                    value={storeForm.shop_id}
                    onChange={(e) => setStoreForm({ ...storeForm, shop_id: e.target.value })}
                    placeholder="Otomatis terisi saat OAuth"
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                  />
                </div>

                {storeForm.channel === 'tiktok' && (
                  <div>
                    <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                      TikTok Service ID (Untuk Link OAuth)
                    </label>
                    <input
                      value={storeForm.partner_id}
                      onChange={(e) => setStoreForm({ ...storeForm, partner_id: e.target.value })}
                      placeholder="Contoh: 7721148743085655860"
                      className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                    />
                  </div>
                )}

                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    {storeForm.channel === 'shopee' ? 'Shopee Partner ID' : 'App Key / Client ID'}
                  </label>
                  <input
                    value={storeForm.channel === 'shopee' ? storeForm.partner_id : storeForm.app_key}
                    onChange={(e) =>
                      storeForm.channel === 'shopee'
                        ? setStoreForm({ ...storeForm, partner_id: e.target.value })
                        : setStoreForm({ ...storeForm, app_key: e.target.value })
                    }
                    placeholder={
                      storeForm.channel === 'tiktok'
                        ? 'Contoh: 6m9j0ki0l4bv2'
                        : 'Isi setelah approval developer portal'
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    {storeForm.channel === 'shopee' ? 'Shopee Partner Key' : 'App Secret'}
                  </label>
                  <input
                    type="password"
                    value={storeForm.app_secret}
                    onChange={(e) => setStoreForm({ ...storeForm, app_secret: e.target.value })}
                    placeholder={
                      editingStoreId
                        ? 'Biarkan kosong jika tidak mengubah secret'
                        : 'Disimpan aman di server'
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                  />
                </div>
                <div className="grid grid-cols-3 gap-2">
                  <div>
                    <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                      Safety Buffer
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={storeForm.safety_stock_buffer}
                      onChange={(e) =>
                        setStoreForm({
                          ...storeForm,
                          safety_stock_buffer: Math.max(0, Number(e.target.value || 0)),
                        })
                      }
                      className="w-full px-2.5 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                      Alokasi %
                    </label>
                    <input
                      type="number"
                      min={0}
                      max={100}
                      value={storeForm.stock_allocation_pct}
                      onChange={(e) =>
                        setStoreForm({
                          ...storeForm,
                          stock_allocation_pct: Math.min(100, Math.max(0, Number(e.target.value || 0))),
                        })
                      }
                      className="w-full px-2.5 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                    />
                  </div>
                  <div>
                    <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                      Max Cap
                    </label>
                    <input
                      type="number"
                      min={0}
                      placeholder="∞"
                      value={storeForm.max_stock_cap}
                      onChange={(e) => setStoreForm({ ...storeForm, max_stock_cap: e.target.value })}
                      className="w-full px-2.5 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                    />
                  </div>
                </div>
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 pt-2 border-t border-[#E6E3DC]">
                <div className="flex flex-wrap items-center gap-4 text-xs text-[#524F48]">
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={storeForm.auto_sync_orders}
                      onChange={(e) =>
                        setStoreForm({ ...storeForm, auto_sync_orders: e.target.checked })
                      }
                    />
                    Auto-Sync Pesanan &amp; Resi
                  </label>
                  <label className="inline-flex items-center gap-2 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={storeForm.auto_sync_stock}
                      onChange={(e) =>
                        setStoreForm({ ...storeForm, auto_sync_stock: e.target.checked })
                      }
                    />
                    Auto-Push Stok (Anti-Oversell)
                  </label>
                </div>
                <button
                  type="submit"
                  disabled={savingStore}
                  className="px-4 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800 disabled:opacity-50"
                >
                  {savingStore ? 'Menyimpan...' : editingStoreId ? 'Simpan Perubahan' : 'Simpan Toko'}
                </button>
              </div>
            </form>
          )}

          {/* Store Cards */}
          {loading ? (
            <div className="bg-white rounded-2xl border border-[#E6E3DC] p-8 text-center text-xs text-[#6B675E]">
              Memuat daftar toko...
            </div>
          ) : stores.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#E6E3DC] p-8 text-center space-y-2">
              <Plug className="w-8 h-8 text-[#6B675E] mx-auto" />
              <p className="text-sm font-semibold text-[#141413]">Belum Ada Toko Terdaftar</p>
              <p className="text-xs text-[#6B675E]">
                Klik toko yang terdeteksi otomatis di atas atau tombol <strong>Tambah Toko Baru</strong> untuk mengatur safety stock &amp; koneksi API.
              </p>
            </div>
          ) : (
            <div className={`grid grid-cols-1 gap-4 ${stores.length > 1 ? 'lg:grid-cols-2' : ''}`}>
              {stores.map((st) => (
                <div
                  key={st.id}
                  className="bg-white rounded-2xl border border-[#E6E3DC] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-2">
                        <span
                          className={`px-2 py-0.5 rounded-md text-[10px] font-bold border ${
                            CHANNEL_BADGE[st.channel] || 'bg-neutral-100'
                          }`}
                        >
                          {CHANNEL_LABEL[st.channel] || st.channel}
                        </span>
                        <h3 className="text-sm font-bold text-[#141413]">{st.store_name}</h3>
                      </div>
                      <p className="text-[11px] text-[#6B675E] mt-1">
                        Pemilik/Entitas: <strong className="text-[#141413]">{st.owner_entity_name || '-'}</strong>
                        {st.nib_number ? ` · NIB ${st.nib_number}` : ''}
                      </p>
                    </div>
                    <span
                      className={`px-2.5 py-1 rounded-full text-[10px] font-bold uppercase ${
                        st.status === 'connected'
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                          : 'bg-[#F4F2ED] text-[#524F48] border border-[#E6E3DC]'
                      }`}
                    >
                      {st.status === 'connected' ? 'OAuth Live' : `Mode ${st.mode}`}
                    </span>
                  </div>

                  <div className="grid grid-cols-3 gap-2 text-center bg-[#FAF9F7] rounded-xl p-2.5 border border-[#E6E3DC]">
                    <div>
                      <p className="text-[10px] text-[#6B675E]">Safety Buffer</p>
                      <p className="text-xs font-bold font-mono text-[#141413]">
                        -{st.safety_stock_buffer} pcs
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] text-[#6B675E]">Alokasi Stok</p>
                      <p className="text-xs font-bold font-mono text-[#141413]">
                        {st.stock_allocation_pct}%
                      </p>
                    </div>
                    <div>
                      <p className="text-[10px] text-[#6B675E]">Max Etalase</p>
                      <p className="text-xs font-bold font-mono text-[#141413]">
                        {st.max_stock_cap != null ? `${st.max_stock_cap} pcs` : 'Tanpa Batas'}
                      </p>
                    </div>
                  </div>

                  {st.last_sync_note && (
                    <p className="text-[11px] text-[#524F48] bg-[#F4F2ED] rounded-lg px-2.5 py-1.5">
                      {st.last_sync_note}
                    </p>
                  )}

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-[#E6E3DC]">
                    <div className="flex flex-wrap items-center gap-1.5">
                      {(st.channel === 'shopee' || st.channel === 'tiktok') && (
                        <button
                          type="button"
                          onClick={() => handleConnectOAuth(st)}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#141413] text-white text-[11px] font-semibold hover:bg-neutral-800"
                        >
                          <ExternalLink className="w-3 h-3" />
                          {st.status === 'connected' ? 'Perbarui OAuth' : 'Hubungkan OAuth'}
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => handleTriggerSync('sync_orders', st.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-emerald-200 bg-emerald-50 text-[11px] font-semibold text-emerald-800 hover:bg-emerald-100"
                      >
                        <Activity className="w-3 h-3" />
                        Tarik Order
                      </button>
                      {(st.channel === 'tiktok' || st.channel === 'shopee') && (
                        <>
                          <button
                            type="button"
                            disabled={syncing}
                            onClick={() => handleTriggerSync('pull_stock', st.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-sky-200 bg-sky-50 text-[11px] font-semibold text-sky-800 hover:bg-sky-100"
                          >
                            <Package className="w-3 h-3" />
                            {st.channel === 'shopee' ? 'Katalog & Harga Live' : 'Stok & Harga Live'}
                          </button>
                          {isOwner && (
                            <button
                              type="button"
                              disabled={syncing}
                              onClick={() => handleTriggerSync('sync_finance', st.id)}
                              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-stone-200 bg-stone-50 text-[11px] font-semibold text-stone-800 hover:bg-stone-100"
                            >
                              <Sparkles className="w-3 h-3" />
                              {st.channel === 'shopee' ? 'Escrow, Biaya & Ads Live' : 'Biaya & Ads Live'}
                            </button>
                          )}
                          <button
                            type="button"
                            disabled={syncing}
                            onClick={() => handleTriggerSync('sync_returns', st.id)}
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-orange-200 bg-orange-50 text-[11px] font-semibold text-orange-800 hover:bg-orange-100"
                          >
                            <AlertTriangle className="w-3 h-3" />
                            Retur &amp; Gagal
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        disabled={syncing}
                        onClick={() => handleTriggerSync('push_stock', st.id)}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#E6E3DC] bg-white text-[11px] font-semibold text-[#141413] hover:bg-[#F4F2ED]"
                      >
                        <RefreshCw className="w-3 h-3" />
                        Push Stok
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => openEditStoreForm(st)}
                        className="p-1.5 rounded-lg border border-[#E6E3DC] text-[#524F48] hover:text-[#141413] hover:bg-[#F4F2ED]"
                        title="Edit Toko & Kredensial API"
                      >
                        <Edit3 className="w-3.5 h-3.5" />
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDeleteStore(st)}
                        className="p-1.5 rounded-lg border border-[#E6E3DC] text-rose-600 hover:bg-rose-50"
                        title="Hapus Toko"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))}
            </div>
          )}

          {/* Ready-to-copy Developer Portal URLs */}
          <div className="bg-white rounded-2xl border border-[#E6E3DC] p-5 space-y-3">
            <h3 className="text-xs font-bold uppercase tracking-wider text-[#141413]">
              URL Callback &amp; Webhook Siap Salin (Untuk Portal Shopee &amp; TikTok Shop)
            </h3>
            <p className="text-xs text-[#6B675E]">
              Tempel URL berikut saat mengisi form App di <strong>open.shopee.com</strong> &amp; <strong>partner.tiktokshop.com</strong>. Verifikasi tanda tangan HMAC-SHA256 sudah aktif otomatis di server.
            </p>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
              {[
                { key: 'sh-cb', label: 'Shopee Redirect / Callback URL', url: `${origin}/api/integrations/shopee/callback` },
                { key: 'sh-wh', label: 'Shopee Push / Webhook URL', url: `${origin}/api/webhooks/shopee` },
                { key: 'tt-cb', label: 'TikTok Shop Redirect / Callback URL', url: `${origin}/api/integrations/tiktok/callback` },
                { key: 'tt-wh', label: 'TikTok Shop Webhook URL', url: `${origin}/api/webhooks/tiktok` },
              ].map((u) => (
                <div
                  key={u.key}
                  className="flex items-center justify-between gap-2 px-3 py-2.5 rounded-xl bg-[#FAF9F7] border border-[#E6E3DC]"
                >
                  <div className="min-w-0">
                    <p className="text-[10px] font-semibold text-[#6B675E]">{u.label}</p>
                    <p className="text-[11px] font-mono text-[#141413] truncate">{u.url}</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => copyText(u.key, u.url)}
                    className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-white border border-[#E6E3DC] text-[11px] font-semibold text-[#141413] hover:bg-[#F4F2ED]"
                  >
                    {copiedKey === u.key ? (
                      <>
                        <Check className="w-3 h-3 text-emerald-600" /> Disalin
                      </>
                    ) : (
                      <>
                        <Copy className="w-3 h-3" /> Salin
                      </>
                    )}
                  </button>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* TAB 1.5: ANTI-OVERSELL & AUTO-SYNC STOK MULTI-CHANNEL */}
      {tab === 'autosync' && <AutoStockSyncPanel onMutated={loadAll} />}

      {/* TAB 2: SKU MAPPING & BUNDLING */}
      {tab === 'mappings' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={mapSearch}
                onChange={(e) => {
                  setMapSearch(e.target.value);
                  setMapPage(1);
                }}
                placeholder="Cari SKU marketplace / Master SKU..."
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs w-64"
              />
              <select
                value={mapChannelFilter}
                onChange={(e) => {
                  setMapChannelFilter(e.target.value);
                  setMapPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs"
              >
                <option value="all">Semua Channel</option>
                <option value="shopee">Shopee</option>
                <option value="tiktok">TikTok Shop</option>
                <option value="lazada">Lazada</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowPhotoMatcher(true)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-emerald-600 text-white text-xs font-bold hover:bg-emerald-700 shadow-xs"
                title="Cocokkan produk Shopee & TikTok yang belum terpetakan berdasarkan kemiripan foto + ukuran"
              >
                <Camera className="w-3.5 h-3.5" />
                Cocokkan via Foto (Shopee ↔ TikTok)
              </button>
              <button
                type="button"
                disabled={syncing}
                onClick={() => handleAutoMap('shopee')}
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
              >
                Auto-Map Katalog → Shopee
              </button>
              <button
                type="button"
                disabled={syncing}
                onClick={() => handleAutoMap('tiktok')}
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
              >
                Auto-Map Katalog → TikTok
              </button>
              <button
                type="button"
                disabled={syncing}
                onClick={handleRecalculateHpp}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-200 bg-emerald-50 text-xs font-semibold text-emerald-800 hover:bg-emerald-100"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Hitung Ulang HPP Order
              </button>
              <button
                type="button"
                onClick={() => setShowMapForm(!showMapForm)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800"
              >
                <Plus className="w-3.5 h-3.5" />
                Tambah Mapping / Bundling
              </button>
            </div>
          </div>

          {showMapForm && (
            <form
              onSubmit={handleSaveMapping}
              className="bg-white border border-[#141413] rounded-2xl p-5 space-y-4"
            >
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-[#141413]">
                  Buat Tautan SKU Marketplace / Paket Bundling (Combo)
                </h3>
                <button
                  type="button"
                  onClick={() => setShowMapForm(false)}
                  className="text-xs text-[#6B675E]"
                >
                  Tutup
                </button>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Channel *
                  </label>
                  <select
                    value={mapForm.channel}
                    onChange={(e) =>
                      setMapForm({
                        ...mapForm,
                        channel: e.target.value as typeof mapForm.channel,
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
                  >
                    <option value="shopee">Shopee</option>
                    <option value="tiktok">TikTok Shop</option>
                    <option value="lazada">Lazada</option>
                    <option value="tokopedia">Tokopedia</option>
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Toko Spesifik (Opsional)
                  </label>
                  <select
                    value={mapForm.store_id}
                    onChange={(e) => setMapForm({ ...mapForm, store_id: e.target.value })}
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
                  >
                    <option value="">Semua Toko di Channel Ini</option>
                    {stores
                      .filter((s) => s.channel === mapForm.channel)
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.store_name}
                        </option>
                      ))}
                  </select>
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    SKU di Marketplace *
                  </label>
                  <input
                    required
                    value={mapForm.marketplace_sku}
                    onChange={(e) =>
                      setMapForm({ ...mapForm, marketplace_sku: e.target.value.toUpperCase() })
                    }
                    placeholder="Mis: BUNDLE-GAMIS-2PCS"
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Tipe Tautan
                  </label>
                  <select
                    value={mapForm.mapping_type}
                    onChange={(e) =>
                      setMapForm({
                        ...mapForm,
                        mapping_type: e.target.value as 'single' | 'bundle',
                      })
                    }
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
                  >
                    <option value="single">Single SKU (1-ke-1)</option>
                    <option value="bundle">Paket Bundling / Combo</option>
                  </select>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Item / Product ID Marketplace (Untuk Push API)
                  </label>
                  <input
                    value={mapForm.marketplace_item_id}
                    onChange={(e) =>
                      setMapForm({ ...mapForm, marketplace_item_id: e.target.value })
                    }
                    placeholder="Opsional (diisi saat API aktif)"
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Model / SKU ID Marketplace
                  </label>
                  <input
                    value={mapForm.marketplace_model_id}
                    onChange={(e) =>
                      setMapForm({ ...mapForm, marketplace_model_id: e.target.value })
                    }
                    placeholder="Opsional"
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                  />
                </div>
                <div>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    Override Safety Buffer (Kosong = Ikut Toko)
                  </label>
                  <input
                    type="number"
                    min={0}
                    value={mapForm.safety_stock_override}
                    onChange={(e) =>
                      setMapForm({ ...mapForm, safety_stock_override: e.target.value })
                    }
                    placeholder="Default toko"
                    className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                  />
                </div>
              </div>

              {/* Komponen Master SKU */}
              <div className="space-y-2 bg-[#FAF9F7] border border-[#E6E3DC] rounded-xl p-3.5">
                <div className="flex items-center justify-between">
                  <span className="text-xs font-bold text-[#141413]">
                    Komponen Master SKU Gudang (Bisa &gt;1 untuk Bundling/Combo)
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setMapForm({
                        ...mapForm,
                        mapping_type: 'bundle',
                        components: [
                          ...mapForm.components,
                          { variant_id: '', sku: '', product_name: '', qty: 1 },
                        ],
                      })
                    }
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#141413] underline"
                  >
                    <Plus className="w-3 h-3" /> Tambah Komponen Bundling
                  </button>
                </div>

                {mapForm.components.map((comp, idx) => (
                  <div key={idx} className="flex flex-wrap items-center gap-2">
                    <select
                      required
                      value={comp.variant_id}
                      onChange={(e) => {
                        const chosen = variants.find((v) => v.id === e.target.value);
                        setMapForm((prev) => ({
                          ...prev,
                          components: prev.components.map((c, i) =>
                            i === idx
                              ? {
                                  ...c,
                                  variant_id: e.target.value,
                                  sku: chosen?.sku || '',
                                  product_name: chosen?.product_name || '',
                                }
                              : c
                          ),
                        }));
                      }}
                      className="flex-1 min-w-[220px] px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs"
                    >
                      <option value="">-- Pilih Master SKU Katalog --</option>
                      {variants.map((v) => (
                        <option key={v.id} value={v.id}>
                          {v.sku} — {v.product_name} (Stok: {v.stock_qty})
                        </option>
                      ))}
                    </select>
                    <div className="flex items-center gap-1.5">
                      <span className="text-[11px] text-[#6B675E]">Qty/Paket:</span>
                      <input
                        type="number"
                        min={1}
                        value={comp.qty}
                        onChange={(e) =>
                          setMapForm((prev) => ({
                            ...prev,
                            components: prev.components.map((c, i) =>
                              i === idx ? { ...c, qty: Math.max(1, Number(e.target.value || 1)) } : c
                            ),
                          }))
                        }
                        className="w-16 px-2.5 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-mono text-center"
                      />
                    </div>
                    {mapForm.components.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setMapForm((prev) => ({
                            ...prev,
                            components: prev.components.filter((_, i) => i !== idx),
                          }))
                        }
                        className="p-2 rounded-lg text-rose-600 hover:bg-rose-50"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                ))}
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={savingMap}
                  className="px-4 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800 disabled:opacity-50"
                >
                  {savingMap ? 'Menyimpan...' : 'Simpan SKU Mapping'}
                </button>
              </div>
            </form>
          )}

          {/* Mappings Table */}
          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[11px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-3 px-4">Channel &amp; SKU Marketplace</th>
                    <th className="py-3 px-3">Tipe</th>
                    <th className="py-3 px-3">Komponen Master SKU</th>
                    <th className="py-3 px-3 text-right">Stok Tersedia</th>
                    <th className="py-3 px-3 text-right">Stok Push (Net)</th>
                    <th className="py-3 px-3 text-center">Sync</th>
                    <th className="py-3 px-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC] text-xs">
                  {pagedMappings.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-[#6B675E]">
                        Belum ada SKU Mapping. Klik <strong>Auto-Map Katalog</strong> atau <strong>Tambah Mapping / Bundling</strong>.
                      </td>
                    </tr>
                  ) : (
                    pagedMappings.map((m) => (
                      <tr key={m.id} className="hover:bg-[#FAF9F7]">
                        <td className="py-3 px-4">
                          <div className="flex items-center gap-2.5">
                            {m.marketplace_image_url && (
                              <img
                                src={m.marketplace_image_url}
                                alt={m.marketplace_sku}
                                loading="lazy"
                                className="w-10 h-10 rounded-xl object-cover border border-[#E6E3DC] bg-slate-100 shrink-0"
                              />
                            )}
                            <div className="min-w-0">
                              <div className="flex items-center gap-2">
                                <span
                                  className={`px-1.5 py-0.5 rounded text-[10px] font-bold border ${
                                    CHANNEL_BADGE[m.channel] || 'bg-neutral-100'
                                  }`}
                                >
                                  {CHANNEL_LABEL[m.channel]}
                                </span>
                                <span className="font-mono font-bold text-[#141413]">
                                  {m.marketplace_sku}
                                </span>
                              </div>
                              <p className="text-[11px] text-[#6B675E] mt-0.5 truncate">
                                {m.store_name}
                                {m.marketplace_item_id ? ` · ID ${m.marketplace_item_id}` : ''}
                              </p>
                            </div>
                          </div>
                        </td>
                        <td className="py-3 px-3">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              m.mapping_type === 'bundle'
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : 'bg-[#F4F2ED] text-[#524F48]'
                            }`}
                          >
                            <Package className="w-3 h-3" />
                            {m.mapping_type === 'bundle' ? 'Bundling' : 'Single'}
                          </span>
                        </td>
                        <td className="py-3 px-3">
                          <div className="space-y-1">
                            {m.components.map((c, ci) => (
                              <div key={ci} className="flex items-center gap-2 text-[11px]">
                                {c.image_url && (
                                  <img
                                    src={c.image_url}
                                    alt={c.sku}
                                    loading="lazy"
                                    className="w-8 h-8 rounded-lg object-cover border border-emerald-200 bg-slate-100 shrink-0"
                                  />
                                )}
                                <div>
                                  <span className="font-mono font-semibold text-[#141413]">
                                    {c.qty}× {c.sku}
                                  </span>{' '}
                                  <span className="text-[#6B675E]">(stok {c.current_stock ?? 0})</span>
                                </div>
                              </div>
                            ))}
                          </div>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold">
                          {m.raw_available_stock}
                        </td>
                        <td className="py-3 px-3 text-right">
                          <span className="font-mono tabular-nums font-bold text-emerald-700">
                            {m.computed_push_stock}
                          </span>
                          <p className="text-[10px] text-[#6B675E]">
                            buf -{m.applied_safety_buffer} · {m.applied_allocation_pct}%
                          </p>
                        </td>
                        <td className="py-3 px-3 text-center">
                          <button
                            type="button"
                            onClick={() => handleToggleMapping(m)}
                            className={`inline-flex items-center gap-1 px-2 py-1 rounded-full text-[10px] font-bold border ${
                              m.sync_enabled
                                ? 'bg-emerald-50 text-emerald-700 border-emerald-200'
                                : 'bg-neutral-100 text-neutral-500 border-neutral-200'
                            }`}
                          >
                            <Power className="w-3 h-3" />
                            {m.sync_enabled ? 'ON' : 'OFF'}
                          </button>
                        </td>
                        <td className="py-3 px-3 text-right">
                          <button
                            type="button"
                            onClick={() => handleDeleteMapping(m.id)}
                            className="p-1.5 rounded-lg text-rose-600 hover:bg-rose-50"
                            title="Hapus Mapping"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {filteredMappings.length > 0 && (
              <TablePagination
                page={mapPage}
                pageSize={mapPageSize}
                totalItems={filteredMappings.length}
                onPageChange={setMapPage}
                onPageSizeChange={setMapPageSize}
                itemLabel="SKU mapping"
              />
            )}
          </div>
        </div>
      )}

      {/* TAB 3: ANTI-OVERSELL STOCK ALLOCATION MATRIX */}
      {tab === 'matrix' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="text-sm font-bold text-[#141413]">
                Matrix Proyeksi Alokasi Stok Multi-Toko (Anti-Oversell)
              </h2>
              <p className="text-xs text-[#6B675E]">
                Simulasi live jumlah stok yang aman dipublikasikan ke tiap toko berdasarkan Safety Buffer, % Alokasi, dan Max Cap.
              </p>
            </div>
            <input
              value={matrixSearch}
              onChange={(e) => {
                setMatrixSearch(e.target.value);
                setMatrixPage(1);
              }}
              placeholder="Cari SKU / nama produk..."
              className="px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs w-64"
            />
          </div>

          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[11px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-3 px-4">Master SKU</th>
                    <th className="py-3 px-3">Produk / Varian</th>
                    <th className="py-3 px-3 text-right">Stok Fisik Gudang</th>
                    {stores.map((st) => (
                      <th key={st.id} className="py-3 px-3 text-right">
                        <div>{st.store_name}</div>
                        <div className="text-[9px] font-normal normal-case text-[#6B675E]">
                          {CHANNEL_LABEL[st.channel]} · buf -{st.safety_stock_buffer} · {st.stock_allocation_pct}%
                        </div>
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC] text-xs">
                  {pagedMatrixVariants.map((v) => (
                    <tr key={v.id} className="hover:bg-[#FAF9F7]">
                      <td className="py-2.5 px-4 font-mono font-bold text-[#141413]">{v.sku}</td>
                      <td className="py-2.5 px-3 text-[#524F48]">
                        {v.product_name}{' '}
                        <span className="text-[11px] text-[#6B675E]">
                          ({v.color} / {v.size})
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-[#141413]">
                        {v.stock_qty}
                      </td>
                      {stores.map((st) => {
                        const afterBuf = Math.max(0, v.stock_qty - st.safety_stock_buffer);
                        let pub = Math.floor((afterBuf * st.stock_allocation_pct) / 100);
                        if (st.max_stock_cap != null) pub = Math.min(pub, st.max_stock_cap);
                        return (
                          <td
                            key={st.id}
                            className={`py-2.5 px-3 text-right font-mono tabular-nums font-semibold ${
                              pub === 0 ? 'text-rose-600' : 'text-emerald-700'
                            }`}
                          >
                            {pub}
                          </td>
                        );
                      })}
                    </tr>
                  ))}
                  {pagedMatrixVariants.length === 0 && (
                    <tr>
                      <td colSpan={3 + stores.length} className="py-8 text-center text-[#6B675E]">
                        Tidak ada produk ditemukan.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
            {filteredMatrixVariants.length > 0 && (
              <TablePagination
                page={matrixPage}
                pageSize={matrixPageSize}
                totalItems={filteredMatrixVariants.length}
                onPageChange={setMatrixPage}
                onPageSizeChange={setMatrixPageSize}
                itemLabel="varian"
              />
            )}
          </div>
        </div>
      )}

      {/* TAB 4.5: AUDIT STOK & HARGA MARKETPLACE + WIZARD FUZZY LENGKAPI SKU */}
      {tab === 'audit' && (
        <CatalogFuzzyAuditPanel variants={variants} onMappingSaved={loadAll} />
      )}

      {/* TAB 4: SYNC & WEBHOOK LOGS */}
      {tab === 'logs' && (
        <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse">
              <thead>
                <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[11px] font-semibold uppercase text-[#6B675E]">
                  <th className="py-3 px-4">Waktu</th>
                  <th className="py-3 px-3">Toko / Channel</th>
                  <th className="py-3 px-3">Jenis</th>
                  <th className="py-3 px-3">Status</th>
                  <th className="py-3 px-3 text-right">Diproses</th>
                  <th className="py-3 px-4">Keterangan</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#E6E3DC] text-xs">
                {logs.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-8 text-center text-[#6B675E]">
                      Belum ada riwayat sinkronisasi atau webhook masuk.
                    </td>
                  </tr>
                ) : (
                  logs.map((l) => (
                    <tr key={l.id} className="hover:bg-[#FAF9F7]">
                      <td className="py-2.5 px-4 font-mono text-[11px] text-[#6B675E] whitespace-nowrap">
                        {new Date(l.created_at).toLocaleString('id-ID')}
                      </td>
                      <td className="py-2.5 px-3 font-semibold text-[#141413]">
                        {l.store_name || l.channel.toUpperCase()}
                      </td>
                      <td className="py-2.5 px-3 font-mono text-[11px] uppercase text-[#524F48]">
                        {l.sync_type} ({l.direction})
                      </td>
                      <td className="py-2.5 px-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                            l.status === 'success'
                              ? 'bg-emerald-50 text-emerald-700'
                              : l.status === 'failed'
                                ? 'bg-rose-50 text-rose-700'
                                : 'bg-amber-50 text-amber-800'
                          }`}
                        >
                          {l.status}
                        </span>
                      </td>
                      <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                        {l.items_processed}
                        {l.items_failed > 0 ? ` (${l.items_failed} gagal)` : ''}
                      </td>
                      <td className="py-2.5 px-4 text-[#524F48]">{l.message || '-'}</td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {tab === 'backup' && isOwner && <GoogleBackupPanel />}

      {showPhotoMatcher && (
        <VisualPhotoMatcherModal
          onClose={() => setShowPhotoMatcher(false)}
          onApplied={() => loadAll()}
        />
      )}
    </div>
  );
}
