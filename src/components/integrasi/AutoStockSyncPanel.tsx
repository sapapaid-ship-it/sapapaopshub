'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ShieldCheck,
  RefreshCw,
  Lock,
  Unlock,
  Plus,
  Trash2,
  AlertTriangle,
  CheckCircle2,
  SlidersHorizontal,
  Zap,
  Eye,
  Clock,
  Search,
  Layers,
} from 'lucide-react';
import TablePagination from '@/components/TablePagination';

type OmnichannelChannel = 'shopee' | 'tiktok' | 'lazada' | 'tokopedia';
type StockLockChannel = 'tiktok' | 'shopee' | 'lazada' | 'tokopedia' | 'reseller' | 'promo_all';

interface StoreSyncStat {
  store_id: string;
  store_name: string;
  channel: OmnichannelChannel;
  mode: 'manual' | 'sandbox' | 'live';
  status: 'connected' | 'disconnected' | 'token_expired';
  is_live_ready: boolean;
  auto_sync_stock: boolean;
  auto_sync_orders: boolean;
  safety_stock_buffer: number;
  stock_allocation_pct: number;
  max_stock_cap: number | null;
  last_sync_at: string | null;
  last_sync_status: string | null;
  last_sync_note: string | null;
  mapped_count: number;
  delta_count: number;
  oversell_risk_count: number;
  synced_ok_count: number;
}

interface StockLockItem {
  id: string;
  variant_id: string;
  sku: string;
  product_name: string;
  color: string;
  size: string;
  locked_qty: number;
  reserved_channel: StockLockChannel;
  label: string;
  expires_at: string | null;
  is_active: boolean;
  currently_effective: boolean;
  created_at: string;
  created_by: string;
}

interface PlannedStockRow {
  mapping_id: string;
  store_id: string;
  store_name: string;
  channel: OmnichannelChannel;
  marketplace_sku: string;
  marketplace_item_id: string | null;
  marketplace_model_id: string | null;
  mapping_type: 'single' | 'bundle';
  primary_variant_id: string;
  master_sku: string;
  product_name: string;
  color: string;
  size: string;
  warehouse_stock: number;
  locked_other_channels: number;
  available_after_locks: number;
  safety_buffer: number;
  allocation_pct: number;
  max_cap: number | null;
  safe_target_stock: number;
  last_pushed_stock: number | null;
  last_pushed_at: string | null;
  delta: number;
  needs_push: boolean;
  is_oversell_risk: boolean;
  risk_reason: string | null;
}

interface StockSyncLogItem {
  id: number;
  store_id: string | null;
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

interface VariantOption {
  id: string;
  sku: string;
  product_name: string;
  color: string;
  size: string;
  stock_qty: number;
}

interface DryRunStorePreview {
  store_id: string;
  store_name: string;
  channel: OmnichannelChannel;
  mode: string;
  eligible_count: number;
  skipped_unchanged: number;
  processed: number;
  failed: number;
  note: string;
  sample_changes: Array<{
    marketplace_sku: string;
    master_sku: string;
    from: number | null;
    to: number;
    warehouse_stock: number;
    locked_other: number;
    is_oversell_risk: boolean;
  }>;
  sample_errors: string[];
}

interface SummaryData {
  total_stores: number;
  auto_sync_enabled_stores: number;
  live_connected_stores: number;
  total_mapped_skus: number;
  delta_skus: number;
  oversell_risk_skus: number;
  synced_ok_skus: number;
  active_locks_count: number;
  total_locked_units: number;
}

const CHANNEL_LABEL: Record<string, string> = {
  tiktok: 'TikTok Shop',
  shopee: 'Shopee',
  lazada: 'Lazada',
  tokopedia: 'Tokopedia',
  reseller: 'Reseller / Offline',
  promo_all: 'Cadangan Promo Semua Channel',
};

const LOCK_CHANNEL_OPTIONS: Array<{ value: StockLockChannel; label: string }> = [
  { value: 'tiktok', label: 'Khusus TikTok Live / Campaign (kurangi dari Shopee & lain)' },
  { value: 'shopee', label: 'Khusus Shopee Flash Sale (kurangi dari TikTok & lain)' },
  { value: 'reseller', label: 'Khusus Reseller VIP / Offline (kurangi dari semua online)' },
  { value: 'promo_all', label: 'Tahan Cadangan Promo (kurangi dari semua channel online)' },
  { value: 'lazada', label: 'Khusus Lazada' },
  { value: 'tokopedia', label: 'Khusus Tokopedia' },
];

export default function AutoStockSyncPanel({ onMutated }: { onMutated?: () => void }) {
  const [loading, setLoading] = useState(true);
  const [busyAction, setBusyAction] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ type: 'success' | 'info' | 'error'; text: string } | null>(
    null
  );

  const [summary, setSummary] = useState<SummaryData>({
    total_stores: 0,
    auto_sync_enabled_stores: 0,
    live_connected_stores: 0,
    total_mapped_skus: 0,
    delta_skus: 0,
    oversell_risk_skus: 0,
    synced_ok_skus: 0,
    active_locks_count: 0,
    total_locked_units: 0,
  });
  const [stores, setStores] = useState<StoreSyncStat[]>([]);
  const [locks, setLocks] = useState<StockLockItem[]>([]);
  const [items, setItems] = useState<PlannedStockRow[]>([]);
  const [totalItemsMatching, setTotalItemsMatching] = useState(0);
  const [logs, setLogs] = useState<StockSyncLogItem[]>([]);
  const [variants, setVariants] = useState<VariantOption[]>([]);

  // Store inline policy draft edits
  const [policyDrafts, setPolicyDrafts] = useState<
    Record<string, { buffer: string; pct: string; cap: string }>
  >({});

  // Filters for Radar table
  const [storeFilter, setStoreFilter] = useState('');
  const [statusFilter, setStatusFilter] = useState<'all' | 'oversell_risk' | 'delta' | 'locked'>(
    'all'
  );
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  // Stock Lock Form
  const [showLockForm, setShowLockForm] = useState(false);
  const [variantSearch, setVariantSearch] = useState('');
  const [lockForm, setLockForm] = useState<{
    variant_id: string;
    locked_qty: string;
    reserved_channel: StockLockChannel;
    label: string;
    expires_at: string;
    sync_now: boolean;
  }>({
    variant_id: '',
    locked_qty: '10',
    reserved_channel: 'tiktok',
    label: 'Cadangan TikTok Live',
    expires_at: '',
    sync_now: false,
  });

  // Dry-run / Push Preview Result
  const [previewResult, setPreviewResult] = useState<{
    dry_run: boolean;
    mode: string;
    duration_ms: number;
    stores: DryRunStorePreview[];
  } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ limit: '500' });
      const res = await fetch(`/api/integrasi/stock-sync?${qs.toString()}`);
      const json = await res.json();
      if (!json.ok) {
        setNotice({ type: 'error', text: json.error || 'Gagal memuat dashboard auto-sync stok.' });
      } else {
        setSummary(json.summary);
        const storeList: StoreSyncStat[] = json.stores ?? [];
        setStores(storeList);
        setLocks(json.locks ?? []);
        setItems(json.items ?? []);
        setTotalItemsMatching(Number(json.total_items_matching || 0));
        setLogs(json.logs ?? []);
        setVariants(json.variants ?? []);

        const drafts: Record<string, { buffer: string; pct: string; cap: string }> = {};
        for (const st of storeList) {
          drafts[st.store_id] = {
            buffer: String(st.safety_stock_buffer ?? 2),
            pct: String(st.stock_allocation_pct ?? 100),
            cap: st.max_stock_cap != null ? String(st.max_stock_cap) : '',
          };
        }
        setPolicyDrafts(drafts);
      }
    } catch {
      setNotice({ type: 'error', text: 'Gagal terhubung ke API Auto-Sync Stok.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadData();
  }, [loadData]);

  // Client-side filter + search on loaded items (snappy!)
  const filteredItems = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((r) => {
      if (storeFilter && r.store_id !== storeFilter) return false;
      if (statusFilter === 'oversell_risk' && !r.is_oversell_risk) return false;
      if (statusFilter === 'delta' && !r.needs_push) return false;
      if (statusFilter === 'locked' && r.locked_other_channels <= 0) return false;
      if (q) {
        const hay = `${r.master_sku} ${r.marketplace_sku} ${r.product_name} ${r.color} ${r.size} ${r.store_name}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [items, storeFilter, statusFilter, search]);

  const pagedItems = useMemo(() => {
    if (pageSize <= 0) return filteredItems;
    const safePage = Math.min(page, Math.max(1, Math.ceil(filteredItems.length / pageSize)));
    const start = (safePage - 1) * pageSize;
    return filteredItems.slice(start, start + pageSize);
  }, [filteredItems, page, pageSize]);

  const filteredVariantsForSelect = useMemo(() => {
    const q = variantSearch.trim().toLowerCase();
    if (!q) return variants.slice(0, 80);
    return variants
      .filter((v) =>
        `${v.sku} ${v.product_name} ${v.color} ${v.size}`.toLowerCase().includes(q)
      )
      .slice(0, 80);
  }, [variants, variantSearch]);

  async function handleToggleAutoSync(st: StoreSyncStat) {
    const nextVal = !st.auto_sync_stock;
    setBusyAction(`toggle-${st.store_id}`);
    setNotice(null);
    try {
      const res = await fetch('/api/integrasi/stock-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_store_policy',
          store_id: st.store_id,
          auto_sync_stock: nextVal,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setNotice({ type: 'error', text: json.error || 'Gagal mengubah status Auto-Sync.' });
      } else {
        setNotice({
          type: 'success',
          text: `Auto-Sync Real-Time untuk ${st.store_name} sekarang ${nextVal ? 'AKTIF' : 'NONAKTIF'}.`,
        });
        await loadData();
        onMutated?.();
      }
    } catch {
      setNotice({ type: 'error', text: 'Gagal menyimpan status Auto-Sync.' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleSaveStorePolicy(st: StoreSyncStat) {
    const draft = policyDrafts[st.store_id];
    if (!draft) return;
    setBusyAction(`policy-${st.store_id}`);
    setNotice(null);
    try {
      const res = await fetch('/api/integrasi/stock-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'update_store_policy',
          store_id: st.store_id,
          safety_stock_buffer: Math.max(0, Math.floor(Number(draft.buffer || 0))),
          stock_allocation_pct: Math.min(100, Math.max(0, Math.floor(Number(draft.pct || 100)))),
          max_stock_cap: draft.cap.trim() === '' ? null : Math.max(0, Math.floor(Number(draft.cap))),
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setNotice({ type: 'error', text: json.error || 'Gagal memperbarui kebijakan buffer.' });
      } else {
        setNotice({ type: 'success', text: json.message || 'Kebijakan stok diperbarui.' });
        await loadData();
        onMutated?.();
      }
    } catch {
      setNotice({ type: 'error', text: 'Gagal menyimpan kebijakan toko.' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleExecuteSync(opts: {
    action: 'sync_delta' | 'sync_oversell_risk' | 'sync_all';
    dryRun: boolean;
    storeId?: string;
    label: string;
  }) {
    if (!opts.dryRun) {
      const targetName = opts.storeId
        ? stores.find((s) => s.store_id === opts.storeId)?.store_name || 'toko ini'
        : 'semua toko terhubung';
      const ok = window.confirm(
        `Jalankan "${opts.label}" ke ${targetName} sekarang?\n\nStok di etalase marketplace yang aktif OAuth Live akan diperbarui sesuai Stok Gudang - Kunci Promo - Safety Buffer.`
      );
      if (!ok) return;
    }

    const key = `${opts.action}-${opts.dryRun ? 'dry' : 'live'}-${opts.storeId || 'all'}`;
    setBusyAction(key);
    setNotice(null);
    try {
      const res = await fetch('/api/integrasi/stock-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: opts.action,
          dry_run: opts.dryRun,
          store_id: opts.storeId || undefined,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setNotice({ type: 'error', text: json.error || 'Gagal menjalankan sinkronisasi stok.' });
      } else {
        setNotice({
          type: opts.dryRun ? 'info' : 'success',
          text: json.message || 'Sinkronisasi stok selesai.',
        });
        if (json.result) {
          setPreviewResult({
            dry_run: Boolean(json.result.dry_run),
            mode: String(json.result.mode || opts.action),
            duration_ms: Number(json.result.duration_ms || 0),
            stores: json.result.stores ?? [],
          });
        }
        if (!opts.dryRun) {
          await loadData();
          onMutated?.();
        }
      }
    } catch {
      setNotice({ type: 'error', text: 'Terjadi kesalahan jaringan saat sync stok.' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleAddLock(e: React.FormEvent) {
    e.preventDefault();
    if (!lockForm.variant_id) {
      setNotice({ type: 'error', text: 'Pilih varian SKU terlebih dahulu.' });
      return;
    }
    setBusyAction('add-lock');
    setNotice(null);
    try {
      const res = await fetch('/api/integrasi/stock-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'upsert_lock',
          variant_id: lockForm.variant_id,
          locked_qty: Math.max(1, Math.floor(Number(lockForm.locked_qty || 1))),
          reserved_channel: lockForm.reserved_channel,
          label: lockForm.label.trim() || 'Cadangan Promo',
          expires_at: lockForm.expires_at ? new Date(lockForm.expires_at).toISOString() : null,
          sync_now: lockForm.sync_now,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setNotice({ type: 'error', text: json.error || 'Gagal menyimpan kunci stok.' });
      } else {
        setNotice({ type: 'success', text: json.message || 'Kunci stok tersimpan.' });
        setShowLockForm(false);
        setLockForm({
          variant_id: '',
          locked_qty: '10',
          reserved_channel: 'tiktok',
          label: 'Cadangan TikTok Live',
          expires_at: '',
          sync_now: false,
        });
        await loadData();
      }
    } catch {
      setNotice({ type: 'error', text: 'Gagal menyimpan kunci stok.' });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleToggleLock(lock: StockLockItem) {
    setBusyAction(`lock-toggle-${lock.id}`);
    try {
      const res = await fetch('/api/integrasi/stock-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'toggle_lock',
          id: lock.id,
          is_active: !lock.is_active,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setNotice({ type: 'info', text: json.message });
        await loadData();
      }
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDeleteLock(lock: StockLockItem) {
    setBusyAction(`lock-del-${lock.id}`);
    try {
      const res = await fetch('/api/integrasi/stock-sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'delete_lock',
          id: lock.id,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setNotice({ type: 'info', text: json.message });
        await loadData();
      }
    } finally {
      setBusyAction(null);
    }
  }

  if (loading && stores.length === 0) {
    return (
      <div className="bg-white/90 rounded-2xl border border-[#E5E1D8] p-10 text-center text-xs text-[#6B675E]">
        Memuat Radar Anti-Oversell &amp; Auto-Sync Stok Multi-Channel…
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {/* OBSIDIAN VELVET HERO HEADER */}
      <div className="rounded-2xl bg-gradient-to-br from-[#1C1B19] via-[#262421] to-[#181715] text-[#FBF9F5] p-5 sm:p-6 border border-[#2E2B27] shadow-sm">
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="space-y-1.5 max-w-2xl">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/10 text-[10px] font-semibold tracking-wider uppercase text-[#E5DFD3]">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-300" />
              Anti-Oversell Engine · 1 Master Gudang → Multi-Channel
            </div>
            <h2 className="text-lg sm:text-xl font-bold tracking-tight text-[#FBF9F5]">
              Auto-Sync Stok Real-Time (TikTok Shop + Shopee + Offline/Reseller)
            </h2>
            <p className="text-xs text-[#C7C2B8] leading-relaxed">
              Setiap pesanan masuk dari Webhook TikTok/Shopee, transaksi POS Offline/Reseller, barang masuk Konveksi, Stock Opname, dan Retur Auto-Approve Hijau otomatis memotong/menambah stok gudang lalu menyinkronkan angka aman ke seluruh etalase yang aktif.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={busyAction !== null}
              onClick={() =>
                handleExecuteSync({
                  action: 'sync_delta',
                  dryRun: true,
                  label: 'Preview Simulasi (Dry-Run)',
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-white/10 hover:bg-white/15 border border-white/15 text-xs font-semibold text-[#FBF9F5] transition-colors disabled:opacity-50"
            >
              <Eye className="w-3.5 h-3.5" />
              {busyAction?.startsWith('sync_delta-dry') ? 'Menghitung…' : 'Simulasi (Dry-Run)'}
            </button>
            <button
              type="button"
              disabled={busyAction !== null || summary.oversell_risk_skus === 0}
              onClick={() =>
                handleExecuteSync({
                  action: 'sync_oversell_risk',
                  dryRun: false,
                  label: 'Amankan SKU Rawan Oversell',
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#EAE4D7] hover:bg-[#F5F1E8] text-xs font-bold text-[#1C1B19] transition-colors disabled:opacity-40"
            >
              <AlertTriangle className="w-3.5 h-3.5 text-amber-700" />
              Amankan Rawan Oversell ({summary.oversell_risk_skus})
            </button>
            <button
              type="button"
              disabled={busyAction !== null || summary.delta_skus === 0}
              onClick={() =>
                handleExecuteSync({
                  action: 'sync_delta',
                  dryRun: false,
                  label: 'Sync Delta Berubah',
                })
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#FBF9F5] hover:bg-white text-xs font-bold text-[#1C1B19] transition-colors disabled:opacity-40"
            >
              <Zap className="w-3.5 h-3.5" />
              {busyAction === 'sync_delta-live-all'
                ? 'Menyinkronkan…'
                : `Sync Delta (${summary.delta_skus})`}
            </button>
          </div>
        </div>

        {/* 4 Calm KPI Tiles inside Warm Stone Glass Strip */}
        <div className="grid grid-cols-2 lg:grid-cols-4 gap-3 mt-5">
          <div className="rounded-xl bg-white/[0.06] border border-white/10 px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#BDB7AC]">
              SKU Terpetakan Aktif
            </p>
            <p className="mt-1 text-xl font-bold tabular-nums text-[#FBF9F5]">
              {summary.total_mapped_skus.toLocaleString('id-ID')}
            </p>
            <p className="text-[11px] text-[#B0AA9F] mt-0.5">
              {summary.synced_ok_skus.toLocaleString('id-ID')} sudah sinkron persis
            </p>
          </div>

          <div className="rounded-xl bg-white/[0.06] border border-white/10 px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#BDB7AC]">
              Selisih Delta Belum Push
            </p>
            <p className="mt-1 text-xl font-bold tabular-nums text-[#F5D699]">
              {summary.delta_skus.toLocaleString('id-ID')}
            </p>
            <p className="text-[11px] text-[#B0AA9F] mt-0.5">
              Hanya SKU berubah yg dikirim (hemat API)
            </p>
          </div>

          <div className="rounded-xl bg-white/[0.06] border border-white/10 px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#BDB7AC]">
              Radar Rawan Oversell
            </p>
            <p
              className={`mt-1 text-xl font-bold tabular-nums ${
                summary.oversell_risk_skus > 0 ? 'text-rose-300' : 'text-emerald-300'
              }`}
            >
              {summary.oversell_risk_skus.toLocaleString('id-ID')}
            </p>
            <p className="text-[11px] text-[#B0AA9F] mt-0.5">
              Etalase &gt; Target Aman / Stok ≤ Buffer
            </p>
          </div>

          <div className="rounded-xl bg-white/[0.06] border border-white/10 px-4 py-3">
            <p className="text-[10px] font-semibold uppercase tracking-wider text-[#BDB7AC]">
              Stok Terkunci Promo / VIP
            </p>
            <p className="mt-1 text-xl font-bold tabular-nums text-[#FBF9F5]">
              {summary.total_locked_units.toLocaleString('id-ID')} pcs
            </p>
            <p className="text-[11px] text-[#B0AA9F] mt-0.5">
              {summary.active_locks_count} aturan kunci aktif · {summary.auto_sync_enabled_stores}/{summary.total_stores} toko auto ON
            </p>
          </div>
        </div>
      </div>

      {/* Feedback Banner */}
      {notice && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
            notice.type === 'success'
              ? 'bg-emerald-50/80 border-emerald-200 text-emerald-900'
              : notice.type === 'info'
                ? 'bg-[#F4F1EA] border-[#DDD7CB] text-[#2D2A26]'
                : 'bg-rose-50/80 border-rose-200 text-rose-900'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="text-[11px] underline opacity-75 hover:opacity-100 shrink-0"
          >
            Tutup
          </button>
        </div>
      )}

      {/* Dry-Run / Execution Result Preview Card */}
      {previewResult && (
        <div className="bg-gradient-to-b from-[#FAF9F6] to-[#F4F1EA] rounded-2xl border border-[#DDD7CB] p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <CheckCircle2 className="w-4 h-4 text-[#1C1B19]" />
              <h3 className="text-xs font-bold text-[#1C1B19]">
                {previewResult.dry_run
                  ? `Hasil Simulasi Dry-Run (${previewResult.mode}) — ${(previewResult.duration_ms / 1000).toFixed(2)}d`
                  : `Hasil Push Stok (${previewResult.mode}) — ${(previewResult.duration_ms / 1000).toFixed(2)}d`}
              </h3>
            </div>
            <button
              type="button"
              onClick={() => setPreviewResult(null)}
              className="text-[11px] font-semibold text-[#6B675E] hover:text-[#1C1B19]"
            >
              Sembunyikan
            </button>
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {previewResult.stores.map((st) => (
              <div
                key={st.store_id}
                className="bg-white rounded-xl border border-[#E5E1D8] p-3.5 space-y-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[#1C1B19]">
                    {st.store_name}{' '}
                    <span className="font-normal text-[#6B675E]">
                      ({CHANNEL_LABEL[st.channel] || st.channel})
                    </span>
                  </span>
                  <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#F4F1EA] text-[#3F3C37] border border-[#E5E1D8]">
                    {st.processed} diproses · {st.skipped_unchanged} tetap
                    {st.failed > 0 ? ` · ${st.failed} gagal` : ''}
                  </span>
                </div>
                <p className="text-[11px] text-[#524F48]">{st.note}</p>
                {st.sample_changes.length > 0 && (
                  <div className="pt-1 border-t border-[#F0EDE6] space-y-1 max-h-36 overflow-y-auto">
                    {st.sample_changes.slice(0, 8).map((ch, idx) => (
                      <div
                        key={idx}
                        className="flex items-center justify-between text-[11px] font-mono"
                      >
                        <span className="text-[#2D2A26] truncate pr-2">{ch.master_sku}</span>
                        <span className="shrink-0 tabular-nums">
                          <span className="text-[#858076]">{ch.from ?? 'baru'}</span>
                          {' → '}
                          <span
                            className={
                              ch.is_oversell_risk
                                ? 'font-bold text-rose-700'
                                : 'font-bold text-emerald-700'
                            }
                          >
                            {ch.to} pcs
                          </span>
                          {ch.locked_other > 0 && (
                            <span className="text-[10px] text-amber-700 ml-1">
                              (-{ch.locked_other} lock)
                            </span>
                          )}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            ))}
          </div>
        </div>
      )}

      {/* SECTION 1: KONTROL AUTO-SYNC PER TOKO */}
      <div className="space-y-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <SlidersHorizontal className="w-4 h-4 text-[#1C1B19]" />
            <h3 className="text-sm font-bold text-[#1C1B19]">
              Kebijakan Auto-Sync &amp; Safety Buffer per Toko
            </h3>
          </div>
          <button
            type="button"
            disabled={loading}
            onClick={loadData}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-[#E5E1D8] text-xs font-semibold text-[#2D2A26] hover:bg-[#F7F5F0]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Muat Ulang Radar
          </button>
        </div>

        {stores.length === 0 ? (
          <div className="bg-white rounded-2xl border border-[#E5E1D8] p-6 text-center text-xs text-[#6B675E]">
            Belum ada toko terdaftar. Tambahkan toko TikTok / Shopee di tab <strong>Toko &amp; OAuth</strong> terlebih dahulu.
          </div>
        ) : (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {stores.map((st) => {
              const draft = policyDrafts[st.store_id] || {
                buffer: String(st.safety_stock_buffer),
                pct: String(st.stock_allocation_pct),
                cap: st.max_stock_cap != null ? String(st.max_stock_cap) : '',
              };
              const isToggling = busyAction === `toggle-${st.store_id}`;
              const isSavingPolicy = busyAction === `policy-${st.store_id}`;

              return (
                <div
                  key={st.store_id}
                  className="bg-white rounded-2xl border border-[#E5E1D8] p-4 sm:p-5 space-y-4 shadow-[0_1px_2px_rgba(20,20,19,0.03)]"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="px-2 py-0.5 rounded-md text-[10px] font-bold uppercase bg-[#F4F1EA] text-[#2D2A26] border border-[#E5E1D8]">
                          {CHANNEL_LABEL[st.channel] || st.channel}
                        </span>
                        <h4 className="text-sm font-bold text-[#1C1B19] truncate">
                          {st.store_name}
                        </h4>
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-semibold border ${
                            st.is_live_ready
                              ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                              : 'bg-[#F4F1EA] text-[#6B675E] border-[#E5E1D8]'
                          }`}
                        >
                          {st.is_live_ready
                            ? 'OAuth Live Siap Push'
                            : 'Antrean — Aktif Otomatis Saat OAuth Approve'}
                        </span>
                      </div>
                      <p className="text-[11px] text-[#6B675E] mt-1">
                        {st.mapped_count.toLocaleString('id-ID')} SKU terpetakan ·{' '}
                        <span className="font-semibold text-[#1C1B19]">{st.delta_count} delta</span> ·{' '}
                        <span
                          className={
                            st.oversell_risk_count > 0
                              ? 'font-semibold text-rose-700'
                              : 'font-semibold text-emerald-700'
                          }
                        >
                          {st.oversell_risk_count} rawan oversell
                        </span>
                      </p>
                    </div>

                    {/* Real-Time Auto-Sync Switch */}
                    <button
                      type="button"
                      disabled={isToggling}
                      onClick={() => handleToggleAutoSync(st)}
                      className={`shrink-0 inline-flex items-center gap-2 px-3 py-1.5 rounded-full text-[11px] font-bold border transition-colors ${
                        st.auto_sync_stock
                          ? 'bg-[#1C1B19] text-[#FBF9F5] border-[#1C1B19]'
                          : 'bg-[#FAF9F6] text-[#6B675E] border-[#DDD7CB] hover:bg-[#F4F1EA]'
                      }`}
                    >
                      <span
                        className={`w-2 h-2 rounded-full ${
                          st.auto_sync_stock ? 'bg-emerald-400' : 'bg-[#BDB7AC]'
                        }`}
                      />
                      {isToggling
                        ? 'Menyimpan…'
                        : st.auto_sync_stock
                          ? 'Auto-Sync ON'
                          : 'Auto-Sync OFF'}
                    </button>
                  </div>

                  {/* Inline Buffer / Allocation / Max Cap Controls */}
                  <div className="grid grid-cols-3 gap-2.5 bg-[#FAF9F6] rounded-xl border border-[#EFECE4] p-3">
                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-[#6B675E] mb-1">
                        Safety Buffer (pcs)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={999}
                        value={draft.buffer}
                        onChange={(e) =>
                          setPolicyDrafts((prev) => ({
                            ...prev,
                            [st.store_id]: { ...draft, buffer: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-[#DDD7CB] bg-white text-xs font-mono font-semibold text-[#1C1B19]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-[#6B675E] mb-1">
                        Alokasi (%)
                      </label>
                      <input
                        type="number"
                        min={0}
                        max={100}
                        value={draft.pct}
                        onChange={(e) =>
                          setPolicyDrafts((prev) => ({
                            ...prev,
                            [st.store_id]: { ...draft, pct: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-[#DDD7CB] bg-white text-xs font-mono font-semibold text-[#1C1B19]"
                      />
                    </div>
                    <div>
                      <label className="block text-[10px] font-semibold uppercase tracking-wide text-[#6B675E] mb-1">
                        Max Cap (Opsional)
                      </label>
                      <input
                        type="number"
                        min={0}
                        placeholder="Tanpa batas"
                        value={draft.cap}
                        onChange={(e) =>
                          setPolicyDrafts((prev) => ({
                            ...prev,
                            [st.store_id]: { ...draft, cap: e.target.value },
                          }))
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-[#DDD7CB] bg-white text-xs font-mono font-semibold text-[#1C1B19]"
                      />
                    </div>
                  </div>

                  {/* Store Actions Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <span className="text-[11px] text-[#7D786E] truncate max-w-[240px]">
                      {st.last_sync_at
                        ? `Sync terakhir: ${new Date(st.last_sync_at).toLocaleString('id-ID')}`
                        : 'Belum pernah push stok'}
                    </span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <button
                        type="button"
                        disabled={isSavingPolicy}
                        onClick={() => handleSaveStorePolicy(st)}
                        className="px-2.5 py-1.5 rounded-lg border border-[#DDD7CB] bg-white hover:bg-[#F4F1EA] text-[11px] font-semibold text-[#1C1B19]"
                      >
                        {isSavingPolicy ? 'Menyimpan…' : 'Simpan Buffer'}
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() =>
                          handleExecuteSync({
                            action: 'sync_delta',
                            dryRun: true,
                            storeId: st.store_id,
                            label: `Dry-Run ${st.store_name}`,
                          })
                        }
                        className="px-2.5 py-1.5 rounded-lg border border-[#E5E1D8] bg-[#FAF9F6] hover:bg-[#F4F1EA] text-[11px] font-semibold text-[#4A4740]"
                      >
                        Dry-Run
                      </button>
                      <button
                        type="button"
                        disabled={busyAction !== null || st.delta_count === 0}
                        onClick={() =>
                          handleExecuteSync({
                            action: 'sync_delta',
                            dryRun: false,
                            storeId: st.store_id,
                            label: `Push Delta ${st.store_name}`,
                          })
                        }
                        className="px-3 py-1.5 rounded-lg bg-[#1C1B19] hover:bg-[#312F2B] text-[11px] font-semibold text-[#FBF9F5] disabled:opacity-40"
                      >
                        Push Delta ({st.delta_count})
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* SECTION 2: KUNCI STOK PROMO / FLASH SALE / RESELLER VIP */}
      <div className="bg-white rounded-2xl border border-[#E5E1D8] p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2">
              <Lock className="w-4 h-4 text-[#1C1B19]" />
              <h3 className="text-sm font-bold text-[#1C1B19]">
                Kunci Stok Promo / Live / Reseller VIP ({locks.length})
              </h3>
            </div>
            <p className="text-xs text-[#6B675E] mt-0.5">
              Amankan kuota stok khusus untuk TikTok Live, Shopee Flash Sale, atau Reseller VIP agar otomatis dikurangi dari etalase channel lain.
            </p>
          </div>
          <button
            type="button"
            onClick={() => setShowLockForm((v) => !v)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#1C1B19] hover:bg-[#312F2B] text-xs font-semibold text-[#FBF9F5]"
          >
            <Plus className="w-3.5 h-3.5" />
            {showLockForm ? 'Tutup Form' : 'Tambah Kunci Stok'}
          </button>
        </div>

        {showLockForm && (
          <form
            onSubmit={handleAddLock}
            className="bg-[#FAF9F6] rounded-xl border border-[#DDD7CB] p-4 space-y-3"
          >
            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-3">
              <div className="lg:col-span-2">
                <label className="block text-[11px] font-semibold text-[#4A4740] mb-1">
                  Cari &amp; Pilih Varian SKU *
                </label>
                <input
                  value={variantSearch}
                  onChange={(e) => setVariantSearch(e.target.value)}
                  placeholder="Ketik kode SKU / nama baju / warna..."
                  className="w-full px-3 py-1.5 mb-1.5 rounded-lg border border-[#DDD7CB] bg-white text-xs"
                />
                <select
                  required
                  value={lockForm.variant_id}
                  onChange={(e) => setLockForm({ ...lockForm, variant_id: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-[#DDD7CB] bg-white text-xs"
                >
                  <option value="">-- Pilih Varian ({filteredVariantsForSelect.length} hasil) --</option>
                  {filteredVariantsForSelect.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.sku} — {v.product_name} ({v.color}/{v.size}) · Stok: {v.stock_qty}
                    </option>
                  ))}
                </select>
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#4A4740] mb-1">
                  Qty Dikunci (pcs) *
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  value={lockForm.locked_qty}
                  onChange={(e) => setLockForm({ ...lockForm, locked_qty: e.target.value })}
                  className="w-full px-3 py-2 rounded-lg border border-[#DDD7CB] bg-white text-xs font-mono font-semibold"
                />
                <label className="block text-[11px] font-semibold text-[#4A4740] mt-2.5 mb-1">
                  Berlaku Sampai (Opsional)
                </label>
                <input
                  type="datetime-local"
                  value={lockForm.expires_at}
                  onChange={(e) => setLockForm({ ...lockForm, expires_at: e.target.value })}
                  className="w-full px-3 py-1.5 rounded-lg border border-[#DDD7CB] bg-white text-xs"
                />
              </div>

              <div>
                <label className="block text-[11px] font-semibold text-[#4A4740] mb-1">
                  Kuota Diperuntukkan Untuk *
                </label>
                <select
                  value={lockForm.reserved_channel}
                  onChange={(e) =>
                    setLockForm({
                      ...lockForm,
                      reserved_channel: e.target.value as StockLockChannel,
                    })
                  }
                  className="w-full px-3 py-2 rounded-lg border border-[#DDD7CB] bg-white text-xs"
                >
                  {LOCK_CHANNEL_OPTIONS.map((opt) => (
                    <option key={opt.value} value={opt.value}>
                      {opt.label}
                    </option>
                  ))}
                </select>
                <label className="block text-[11px] font-semibold text-[#4A4740] mt-2.5 mb-1">
                  Label / Nama Campaign
                </label>
                <input
                  value={lockForm.label}
                  onChange={(e) => setLockForm({ ...lockForm, label: e.target.value })}
                  placeholder="Mis. Live Payday 25 Des"
                  className="w-full px-3 py-1.5 rounded-lg border border-[#DDD7CB] bg-white text-xs"
                />
              </div>
            </div>

            <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
              <label className="inline-flex items-center gap-2 text-xs text-[#4A4740] cursor-pointer">
                <input
                  type="checkbox"
                  checked={lockForm.sync_now}
                  onChange={(e) => setLockForm({ ...lockForm, sync_now: e.target.checked })}
                  className="rounded border-[#CFC9BC]"
                />
                Langsung push pembaruan stok ke channel lain yang Auto-Sync ON
              </label>
              <button
                type="submit"
                disabled={busyAction === 'add-lock'}
                className="px-4 py-2 rounded-xl bg-[#1C1B19] hover:bg-[#312F2B] text-xs font-semibold text-[#FBF9F5] disabled:opacity-50"
              >
                {busyAction === 'add-lock' ? 'Menyimpan…' : 'Simpan Kunci Stok'}
              </button>
            </div>
          </form>
        )}

        {locks.length === 0 ? (
          <div className="rounded-xl bg-[#FAF9F6] border border-dashed border-[#DDD7CB] p-4 text-center text-xs text-[#7D786E]">
            Belum ada stok yang dikunci. Semua stok gudang dibagi penuh sesuai aturan Safety Buffer &amp; Alokasi % masing-masing toko.
          </div>
        ) : (
          <div className="divide-y divide-[#EFECE4] rounded-xl border border-[#E5E1D8] overflow-hidden">
            {locks.map((l) => (
              <div
                key={l.id}
                className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 bg-white hover:bg-[#FAF9F6]"
              >
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-bold text-[#1C1B19]">{l.sku}</span>
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-bold bg-[#F4F1EA] text-[#2D2A26] border border-[#E5E1D8]">
                      Kunci {l.locked_qty} pcs
                    </span>
                    <span className="px-2 py-0.5 rounded-md text-[10px] font-semibold bg-[#FAF9F6] text-[#524F48] border border-[#E5E1D8]">
                      Khusus: {CHANNEL_LABEL[l.reserved_channel] || l.reserved_channel}
                    </span>
                    {!l.currently_effective && (
                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-neutral-100 text-neutral-500">
                        {l.is_active ? 'Kedaluwarsa' : 'Nonaktif'}
                      </span>
                    )}
                  </div>
                  <p className="text-[11px] text-[#6B675E] mt-0.5">
                    {l.product_name} ({l.color}/{l.size}) · <strong>{l.label}</strong>
                    {l.expires_at
                      ? ` · s/d ${new Date(l.expires_at).toLocaleString('id-ID')}`
                      : ' · Tanpa batas waktu'}
                  </p>
                </div>

                <div className="flex items-center gap-1.5">
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleToggleLock(l)}
                    className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-semibold border ${
                      l.is_active
                        ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                        : 'bg-[#FAF9F6] text-[#6B675E] border-[#DDD7CB]'
                    }`}
                  >
                    {l.is_active ? <Lock className="w-3 h-3" /> : <Unlock className="w-3 h-3" />}
                    {l.is_active ? 'Aktif' : 'Off'}
                  </button>
                  <button
                    type="button"
                    disabled={busyAction !== null}
                    onClick={() => handleDeleteLock(l)}
                    className="p-1.5 rounded-lg border border-[#E5E1D8] text-rose-700 hover:bg-rose-50"
                    title="Hapus Kunci Stok"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      {/* SECTION 3: RADAR DELTA & SKU RAWAN OVERSELL */}
      <div className="bg-white rounded-2xl border border-[#E5E1D8] overflow-hidden">
        <div className="p-4 sm:p-5 border-b border-[#EFECE4] space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div>
              <h3 className="text-sm font-bold text-[#1C1B19]">
                Radar Selisih Stok &amp; Risiko Oversell ({filteredItems.length} dari {totalItemsMatching} SKU)
              </h3>
              <p className="text-xs text-[#6B675E]">
                Menampilkan perbandingan real-time antara Stok Master Gudang, Kunci Promo, Target Aman, dan Stok Etalase Terakhir.
              </p>
            </div>
            <button
              type="button"
              disabled={busyAction !== null || summary.total_mapped_skus === 0}
              onClick={() =>
                handleExecuteSync({
                  action: 'sync_all',
                  dryRun: false,
                  storeId: storeFilter || undefined,
                  label: 'Push Penuh Semua SKU',
                })
              }
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#DDD7CB] bg-[#FAF9F6] hover:bg-[#F4F1EA] text-xs font-semibold text-[#1C1B19] disabled:opacity-40"
            >
              <Layers className="w-3.5 h-3.5" />
              Push Penuh Semua SKU
            </button>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              {[
                { id: 'all', label: `Semua (${items.length})` },
                { id: 'oversell_risk', label: `Rawan Oversell (${summary.oversell_risk_skus})` },
                { id: 'delta', label: `Selisih Delta (${summary.delta_skus})` },
                {
                  id: 'locked',
                  label: `Terkunci Promo (${items.filter((i) => i.locked_other_channels > 0).length})`,
                },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    setStatusFilter(f.id as typeof statusFilter);
                    setPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-lg text-[11px] font-semibold transition-colors ${
                    statusFilter === f.id
                      ? 'bg-[#1C1B19] text-[#FBF9F5]'
                      : 'bg-[#FAF9F6] text-[#524F48] border border-[#E5E1D8] hover:bg-[#F4F1EA]'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={storeFilter}
                onChange={(e) => {
                  setStoreFilter(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-1.5 rounded-xl border border-[#E5E1D8] bg-white text-xs text-[#2D2A26]"
              >
                <option value="">Semua Toko</option>
                {stores.map((s) => (
                  <option key={s.store_id} value={s.store_id}>
                    {s.store_name} ({CHANNEL_LABEL[s.channel]})
                  </option>
                ))}
              </select>

              <div className="relative">
                <Search className="w-3.5 h-3.5 text-[#858076] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => {
                    setSearch(e.target.value);
                    setPage(1);
                  }}
                  placeholder="Cari SKU / produk..."
                  className="pl-8 pr-3 py-1.5 rounded-xl border border-[#E5E1D8] bg-white text-xs w-52"
                />
              </div>
            </div>
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#FAF9F6] border-b border-[#E5E1D8] text-[10px] font-semibold uppercase tracking-wider text-[#6B675E]">
                <th className="py-3 px-4">Master SKU / Produk</th>
                <th className="py-3 px-3">Toko</th>
                <th className="py-3 px-3 text-right">Gudang</th>
                <th className="py-3 px-3 text-right">Lock</th>
                <th className="py-3 px-3 text-right">Target Aman</th>
                <th className="py-3 px-3 text-right">Etalase</th>
                <th className="py-3 px-3 text-right">Delta</th>
                <th className="py-3 px-4">Status Anti-Oversell</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFECE4] text-xs">
              {pagedItems.length === 0 ? (
                <tr>
                  <td colSpan={8} className="py-10 text-center text-[#7D786E]">
                    Tidak ada SKU yang cocok dengan filter ini.
                  </td>
                </tr>
              ) : (
                pagedItems.map((r) => (
                  <tr key={`${r.store_id}-${r.mapping_id}`} className="hover:bg-[#FAF9F6]">
                    <td className="py-2.5 px-4">
                      <div className="font-mono font-bold text-[#1C1B19]">{r.master_sku}</div>
                      <div className="text-[11px] text-[#6B675E] truncate max-w-[260px]">
                        {r.product_name} ({r.color}/{r.size})
                      </div>
                    </td>
                    <td className="py-2.5 px-3 whitespace-nowrap">
                      <div className="text-xs font-semibold text-[#2D2A26]">{r.store_name}</div>
                      <div className="text-[10px] text-[#7D786E]">
                        {CHANNEL_LABEL[r.channel]} · buf -{r.safety_buffer} · {r.allocation_pct}%
                      </div>
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold text-[#1C1B19]">
                      {r.warehouse_stock}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums">
                      {r.locked_other_channels > 0 ? (
                        <span className="text-amber-800 font-semibold">
                          -{r.locked_other_channels}
                        </span>
                      ) : (
                        <span className="text-[#BDB7AC]">0</span>
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-bold text-[#1C1B19]">
                      {r.safe_target_stock}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums text-[#524F48]">
                      {r.last_pushed_stock === null ? (
                        <span className="text-[10px] italic text-[#9C968B]">belum push</span>
                      ) : (
                        r.last_pushed_stock
                      )}
                    </td>
                    <td className="py-2.5 px-3 text-right font-mono tabular-nums font-semibold">
                      {r.delta === 0 && !r.needs_push ? (
                        <span className="text-[#9C968B]">0</span>
                      ) : r.delta < 0 ? (
                        <span className="text-rose-700">{r.delta}</span>
                      ) : (
                        <span className="text-emerald-700">+{r.delta}</span>
                      )}
                    </td>
                    <td className="py-2.5 px-4">
                      {r.is_oversell_risk ? (
                        <div>
                          <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-800 border border-rose-200">
                            <AlertTriangle className="w-3 h-3" />
                            Rawan Oversell
                          </span>
                          {r.risk_reason && (
                            <p className="text-[10px] text-rose-700/90 mt-0.5 max-w-[230px]">
                              {r.risk_reason}
                            </p>
                          )}
                        </div>
                      ) : r.needs_push ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-amber-50 text-amber-900 border border-amber-200">
                          Perlu Sync Delta
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-800 border border-emerald-200">
                          <CheckCircle2 className="w-3 h-3" />
                          Sinkron Aman
                        </span>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>

        {filteredItems.length > 0 && (
          <TablePagination
            page={page}
            pageSize={pageSize}
            totalItems={filteredItems.length}
            onPageChange={setPage}
            onPageSizeChange={setPageSize}
            itemLabel="SKU"
          />
        )}
      </div>

      {/* SECTION 4: RIWAYAT AUTO-SYNC STOK */}
      <div className="bg-white rounded-2xl border border-[#E5E1D8] overflow-hidden">
        <div className="px-4 sm:px-5 py-3.5 border-b border-[#EFECE4] flex items-center gap-2">
          <Clock className="w-4 h-4 text-[#1C1B19]" />
          <h3 className="text-xs font-bold uppercase tracking-wider text-[#1C1B19]">
            Riwayat Auto-Sync Stok Terbaru ({logs.length})
          </h3>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="bg-[#FAF9F6] border-b border-[#E5E1D8] text-[10px] font-semibold uppercase tracking-wider text-[#6B675E]">
                <th className="py-2.5 px-4">Waktu</th>
                <th className="py-2.5 px-3">Toko</th>
                <th className="py-2.5 px-3">Status</th>
                <th className="py-2.5 px-3 text-right">SKU</th>
                <th className="py-2.5 px-4">Keterangan</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#EFECE4] text-xs">
              {logs.length === 0 ? (
                <tr>
                  <td colSpan={5} className="py-6 text-center text-[#7D786E]">
                    Belum ada log push stok outbound.
                  </td>
                </tr>
              ) : (
                logs.map((l) => (
                  <tr key={l.id} className="hover:bg-[#FAF9F6]">
                    <td className="py-2.5 px-4 font-mono text-[11px] text-[#6B675E] whitespace-nowrap">
                      {new Date(l.created_at).toLocaleString('id-ID')}
                    </td>
                    <td className="py-2.5 px-3 font-semibold text-[#1C1B19] whitespace-nowrap">
                      {l.store_name || l.channel.toUpperCase()}
                    </td>
                    <td className="py-2.5 px-3">
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                          l.status === 'success'
                            ? 'bg-emerald-50 text-emerald-800'
                            : l.status === 'failed'
                              ? 'bg-rose-50 text-rose-800'
                              : 'bg-[#F4F1EA] text-[#4A4740]'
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
    </div>
  );
}
