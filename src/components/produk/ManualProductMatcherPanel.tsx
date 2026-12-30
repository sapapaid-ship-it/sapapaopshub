'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Search,
  Link2,
  Unlink,
  CheckCircle2,
  AlertCircle,
  Plus,
  RefreshCw,
  Layers,
  X,
  Check,
  Package,
  ArrowLeftRight,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import { getClientCache, setClientCache } from '@/lib/client-cache';

interface MasterLinkInfo {
  mapping_id: string;
  marketplace_sku: string;
  marketplace_product_name: string | null;
  marketplace_item_id: string | null;
  marketplace_model_id: string | null;
  qty: number;
  notes: string | null;
  match_source?: 'manual' | 'auto';
}

interface MasterVariantItem {
  id: string;
  product_id: string;
  sku: string;
  product_name: string;
  category: string;
  color: string;
  size: string;
  stock_qty: number;
  image_url: string | null;
  tiktok_links: MasterLinkInfo[];
  shopee_links: MasterLinkInfo[];
}

interface MpCatalogCandidate {
  id: string;
  channel: 'tiktok' | 'shopee';
  store_id: string;
  store_name: string;
  item_id: string;
  model_id: string;
  product_name: string;
  variant_name: string;
  seller_sku: string;
  color: string;
  size: string;
  stock_qty: number;
  price: number;
  image_url: string | null;
  is_live_marketplace: boolean;
  mapped: boolean;
  mapping_id: string | null;
  match_source?: 'manual' | 'auto' | null;
  mapping_notes?: string | null;
  mapped_to: Array<{
    variant_id: string;
    sku: string;
    product_name: string;
    qty: number;
  }>;
}

interface MappingRow {
  id: string;
  channel: string;
  marketplace_sku: string;
  marketplace_product_name: string | null;
  mapping_type: string;
  sync_enabled: boolean;
  notes: string | null;
  match_source?: 'manual' | 'auto';
  last_pushed_at?: string | null;
  updated_at: string;
  components: Array<{
    variant_id: string;
    sku: string;
    product_name: string;
    color: string;
    size: string;
    qty: number;
  }>;
}

interface MatchSummary {
  master_total: number;
  master_matched_both: number;
  master_matched_tt: number;
  master_matched_shp: number;
  master_unmatched: number;
  tiktok_total: number;
  tiktok_mapped: number;
  tiktok_unmapped: number;
  shopee_total: number;
  shopee_mapped: number;
  shopee_unmapped: number;
  total_mappings: number;
  manual_mappings_count?: number;
  auto_mappings_count?: number;
}

function isRowManual(m: { match_source?: 'manual' | 'auto' | null; notes?: string | null }): boolean {
  if (m.match_source === 'manual') return true;
  if (m.match_source === 'auto') return false;
  return String(m.notes || '').toLowerCase().includes('cocok manual');
}

function formatWibDateTime(iso?: string | null): string {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return '—';
  return new Intl.DateTimeFormat('id-ID', {
    timeZone: 'Asia/Jakarta',
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(d);
}

export default function ManualProductMatcherPanel() {
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [canWrite, setCanWrite] = useState(true);
  const [viewMode, setViewMode] = useState<'studio' | 'list'>('studio');

  const [masters, setMasters] = useState<MasterVariantItem[]>([]);
  const [ttItems, setTtItems] = useState<MpCatalogCandidate[]>([]);
  const [shpItems, setShpItems] = useState<MpCatalogCandidate[]>([]);
  const [mappings, setMappings] = useState<MappingRow[]>([]);
  const [summary, setSummary] = useState<MatchSummary | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Studio 3-Kolom selections & filters
  const [selectedMasterId, setSelectedMasterId] = useState<string>('');
  const [selectedTtIds, setSelectedTtIds] = useState<Set<string>>(new Set());
  const [selectedShpIds, setSelectedShpIds] = useState<Set<string>>(new Set());
  const [qtyMultiplier, setQtyMultiplier] = useState<number>(1);

  const [masterSearch, setMasterSearch] = useState('');
  const [masterFilter, setMasterFilter] = useState<'all' | 'incomplete' | 'both'>('all');
  const [ttSearch, setTtSearch] = useState('');
  const [ttFilter, setTtFilter] = useState<'unmapped' | 'all' | 'mapped'>('unmapped');
  const [shpSearch, setShpSearch] = useState('');
  const [shpFilter, setShpFilter] = useState<'unmapped' | 'all' | 'mapped'>('unmapped');

  // List view filters (default tampilkan pencocokan manual admin agar tidak tercampur auto-sync sistem!)
  const [listSearch, setListSearch] = useState('');
  const [listChannel, setListChannel] = useState<'all' | 'tiktok' | 'shopee'>('all');
  const [listSource, setListSource] = useState<'manual' | 'auto' | 'all'>('manual');

  // Create new master modal
  const [showCreateMaster, setShowCreateMaster] = useState(false);
  const [newMasterName, setNewMasterName] = useState('');
  const [newMasterSku, setNewMasterSku] = useState('');
  const [newMasterColor, setNewMasterColor] = useState('');
  const [newMasterSize, setNewMasterSize] = useState('ALL SIZE');
  const [newMasterStock, setNewMasterStock] = useState('0');

  const loadData = useCallback(async (useCache = false) => {
    if (useCache) {
      const cached = getClientCache<{
        ok?: boolean;
        can_write?: boolean;
        master_variants?: MasterVariantItem[];
        tiktok_items?: MpCatalogCandidate[];
        shopee_items?: MpCatalogCandidate[];
        mappings?: MappingRow[];
        summary?: MatchSummary;
      }>('produk:manual-match:v1', 60_000);
      if (cached && cached.ok) {
        setCanWrite(Boolean(cached.can_write));
        setMasters(cached.master_variants ?? []);
        setTtItems(cached.tiktok_items ?? []);
        setShpItems(cached.shopee_items ?? []);
        setMappings(cached.mappings ?? []);
        setSummary(cached.summary ?? null);
        setLoading(false);
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }
    try {
      const res = await fetch('/api/produk/manual-match', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setCanWrite(Boolean(json.can_write));
        setMasters(json.master_variants ?? []);
        setTtItems(json.tiktok_items ?? []);
        setShpItems(json.shopee_items ?? []);
        setMappings(json.mappings ?? []);
        setSummary(json.summary ?? null);
        setClientCache('produk:manual-match:v1', json);
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal memuat data pencocokan produk.' });
      }
    } catch {
      setToast({ type: 'error', text: 'Gagal terhubung ke server.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadData(true);
  }, [loadData]);

  const selectedMaster = useMemo(
    () => masters.find((m) => m.id === selectedMasterId) ?? null,
    [masters, selectedMasterId]
  );

  const filteredMasters = useMemo(() => {
    const q = masterSearch.trim().toLowerCase();
    return masters.filter((m) => {
      if (masterFilter === 'both' && !(m.tiktok_links.length > 0 && m.shopee_links.length > 0)) {
        return false;
      }
      if (masterFilter === 'incomplete' && m.tiktok_links.length > 0 && m.shopee_links.length > 0) {
        return false;
      }
      if (!q) return true;
      return (
        m.sku.toLowerCase().includes(q) ||
        m.product_name.toLowerCase().includes(q) ||
        m.color.toLowerCase().includes(q) ||
        m.size.toLowerCase().includes(q)
      );
    });
  }, [masters, masterSearch, masterFilter]);

  const filteredTt = useMemo(() => {
    const q = ttSearch.trim().toLowerCase();
    return ttItems.filter((it) => {
      if (ttFilter === 'unmapped' && it.mapped) return false;
      if (ttFilter === 'mapped' && !it.mapped) return false;
      if (!q) return true;
      return (
        it.product_name.toLowerCase().includes(q) ||
        it.variant_name.toLowerCase().includes(q) ||
        it.seller_sku.toLowerCase().includes(q)
      );
    });
  }, [ttItems, ttSearch, ttFilter]);

  const filteredShp = useMemo(() => {
    const q = shpSearch.trim().toLowerCase();
    return shpItems.filter((it) => {
      if (shpFilter === 'unmapped' && it.mapped) return false;
      if (shpFilter === 'mapped' && !it.mapped) return false;
      if (!q) return true;
      return (
        it.product_name.toLowerCase().includes(q) ||
        it.variant_name.toLowerCase().includes(q) ||
        it.seller_sku.toLowerCase().includes(q)
      );
    });
  }, [shpItems, shpSearch, shpFilter]);

  const manualCount = useMemo(
    () => summary?.manual_mappings_count ?? mappings.filter((m) => isRowManual(m)).length,
    [summary, mappings]
  );
  const autoCount = useMemo(
    () => summary?.auto_mappings_count ?? Math.max(0, mappings.length - manualCount),
    [summary, mappings.length, manualCount]
  );

  const filteredMappings = useMemo(() => {
    const q = listSearch.trim().toLowerCase();
    return mappings.filter((m) => {
      const manual = isRowManual(m);
      if (listSource === 'manual' && !manual) return false;
      if (listSource === 'auto' && manual) return false;
      if (listChannel !== 'all' && m.channel !== listChannel) return false;
      if (!q) return true;
      return (
        m.marketplace_sku.toLowerCase().includes(q) ||
        (m.marketplace_product_name || '').toLowerCase().includes(q) ||
        (m.notes || '').toLowerCase().includes(q) ||
        m.components.some(
          (c) =>
            c.sku.toLowerCase().includes(q) || c.product_name.toLowerCase().includes(q)
        )
      );
    });
  }, [mappings, listSearch, listChannel, listSource]);

  function toggleSet(setter: React.Dispatch<React.SetStateAction<Set<string>>>, id: string) {
    setter((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function buildSelectedLinksPayload() {
    const ttChosen = ttItems.filter((it) => selectedTtIds.has(it.id));
    const shpChosen = shpItems.filter((it) => selectedShpIds.has(it.id));
    return [...ttChosen, ...shpChosen].map((it) => ({
      channel: it.channel,
      store_id: it.store_id,
      item_id: it.item_id,
      model_id: it.model_id,
      seller_sku: it.seller_sku,
      product_name: it.product_name,
      variant_name: it.variant_name,
      qty: Math.max(1, qtyMultiplier),
    }));
  }

  async function handleSaveTripleMatch() {
    if (!selectedMaster) {
      setToast({ type: 'error', text: 'Pilih 1 Varian Master di kolom kiri terlebih dahulu.' });
      return;
    }
    const links = buildSelectedLinksPayload();
    if (links.length === 0) {
      setToast({
        type: 'error',
        text: 'Centang minimal 1 produk TikTok Shop atau Shopee untuk dicocokkan ke Master ini.',
      });
      return;
    }
    setSaving(true);
    setToast(null);
    try {
      const res = await fetch('/api/produk/manual-match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'link_triple',
          master_variant_id: selectedMaster.id,
          links,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({ type: 'success', text: json.message });
        setSelectedTtIds(new Set());
        setSelectedShpIds(new Set());
        setQtyMultiplier(1);
        await loadData();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal menyimpan pencocokan.' });
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleCreateMasterAndLink(e: React.FormEvent) {
    e.preventDefault();
    if (!newMasterName.trim() || !newMasterSku.trim()) return;
    setSaving(true);
    setToast(null);
    try {
      const links = buildSelectedLinksPayload();
      const res = await fetch('/api/produk/manual-match', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_master_and_link',
          product_name: newMasterName.trim(),
          sku: newMasterSku.trim().toUpperCase(),
          color: newMasterColor.trim() || '-',
          size: newMasterSize.trim() || 'ALL SIZE',
          stock_qty: Number(newMasterStock || 0),
          links,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({ type: 'success', text: json.message });
        setShowCreateMaster(false);
        setNewMasterName('');
        setNewMasterSku('');
        setNewMasterColor('');
        setNewMasterSize('ALL SIZE');
        setNewMasterStock('0');
        setSelectedTtIds(new Set());
        setSelectedShpIds(new Set());
        if (json.master_variant_id) setSelectedMasterId(json.master_variant_id);
        await loadData();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal membuat master baru.' });
      }
    } finally {
      setSaving(false);
    }
  }

  async function handleUnlink(mappingId: string, label: string) {
    if (!canWrite) return;
    setSaving(true);
    setToast(null);
    try {
      const res = await fetch(`/api/produk/manual-match?id=${encodeURIComponent(mappingId)}`, {
        method: 'DELETE',
      });
      const json = await res.json();
      if (json.ok) {
        setToast({ type: 'success', text: `Tautan ${label} dilepas.` });
        await loadData();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal melepas tautan.' });
      }
    } finally {
      setSaving(false);
    }
  }

  function prefillMasterFromSelectedMp() {
    const firstTt = ttItems.find((it) => selectedTtIds.has(it.id));
    const firstShp = shpItems.find((it) => selectedShpIds.has(it.id));
    const ref = firstTt || firstShp;
    if (ref) {
      setNewMasterName(ref.product_name.slice(0, 80));
      setNewMasterSku(ref.seller_sku.toUpperCase().slice(0, 50));
      setNewMasterColor(ref.color !== '-' ? ref.color : '');
      setNewMasterSize(ref.size !== '-' ? ref.size : 'ALL SIZE');
      setNewMasterStock(String(ref.stock_qty || 0));
    }
    setShowCreateMaster(true);
  }

  return (
    <div className="space-y-4">
      {/* Header Strip */}
      <div className="rounded-2xl border border-[#E5E1D8] bg-gradient-to-br from-white via-[#FAF9F6] to-[#F3F0EA] p-4 sm:p-5">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div>
            <div className="inline-flex items-center gap-1.5 rounded-full border border-[#DFDAD0] bg-white px-2.5 py-0.5 text-[11px] font-semibold text-[#524F48]">
              <ArrowLeftRight className="h-3 w-3 text-[#1C1B19]" />
              Pencocokan Produk Manual Admin · 3 Arah (Master ↔ TikTok ↔ Shopee)
            </div>
            <h2 className="mt-1.5 text-lg font-bold tracking-tight text-[#171615]">
              Cocokkan Produk A di TikTok, Produk A di Shopee &amp; Master Gudang
            </h2>
            <p className="mt-0.5 text-xs text-[#6B665C]">
              Pilih 1 varian <strong>Master</strong> di kolom kiri, lalu centang varian <strong>TikTok Shop</strong> (tengah) dan/atau <strong>Shopee</strong> (kanan) yang sama, lalu klik <strong>Simpan Pencocokan</strong>. Otomatis terpakai oleh Order Sync, HPP, dan Auto-Sync Stok!
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <div className="inline-flex rounded-xl border border-[#E5E1D8] bg-white p-0.5">
              <button
                type="button"
                onClick={() => setViewMode('studio')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  viewMode === 'studio'
                    ? 'bg-[#1C1B19] text-[#FAF9F6]'
                    : 'text-[#524F48] hover:text-[#171615]'
                }`}
              >
                Studio 3-Kolom
              </button>
              <button
                type="button"
                onClick={() => setViewMode('list')}
                className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                  viewMode === 'list'
                    ? 'bg-[#1C1B19] text-[#FAF9F6]'
                    : 'text-[#524F48] hover:text-[#171615]'
                }`}
              >
                Riwayat Pencocokan ({manualCount} Manual)
              </button>
            </div>
            <button
              type="button"
              onClick={() => void loadData()}
              disabled={loading}
              className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3 py-2 text-xs font-semibold text-[#171615] hover:bg-[#FAF9F6] disabled:opacity-50"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
              Muat Ulang
            </button>
          </div>
        </div>

        {/* KPI Coverage Strip */}
        <div className="mt-4 grid grid-cols-2 gap-2.5 lg:grid-cols-4">
          <div className="rounded-xl border border-[#E5E1D8] bg-white p-3">
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#706B61]">
              Master Lengkap (TT + Shopee)
            </div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-emerald-700">
              {summary?.master_matched_both ?? 0}{' '}
              <span className="text-xs font-normal text-[#706B61]">
                / {summary?.master_total ?? 0} varian
              </span>
            </div>
          </div>
          <div className="rounded-xl border border-[#E5E1D8] bg-white p-3">
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#706B61]">
              TikTok Belum Cocok
            </div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[#171615]">
              {summary?.tiktok_unmapped ?? 0}{' '}
              <span className="text-xs font-normal text-emerald-700">
                ({summary?.tiktok_mapped ?? 0} cocok)
              </span>
            </div>
          </div>
          <div className="rounded-xl border border-[#E5E1D8] bg-white p-3">
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#706B61]">
              Shopee Belum Cocok
            </div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-orange-700">
              {summary?.shopee_unmapped ?? 0}{' '}
              <span className="text-xs font-normal text-emerald-700">
                ({summary?.shopee_mapped ?? 0} cocok)
              </span>
            </div>
          </div>
          <div className="rounded-xl border border-[#E5E1D8] bg-white p-3">
            <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[#706B61]">
              Tautan Manual / Auto-Sync
            </div>
            <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[#171615]">
              {manualCount}{' '}
              <span className="text-xs font-normal text-[#706B61]">
                manual · {autoCount} auto
              </span>
            </div>
          </div>
        </div>
      </div>

      {toast && (
        <div
          className={`flex items-center justify-between gap-2 rounded-xl border px-4 py-3 text-xs font-semibold ${
            toast.type === 'success'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
              : 'border-rose-200 bg-rose-50 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
            ) : (
              <AlertCircle className="h-4 w-4 text-rose-600 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
          <button type="button" onClick={() => setToast(null)} className="p-0.5 hover:opacity-70">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}

      {loading ? (
        <div className="rounded-2xl border border-[#E5E1D8] bg-white p-10 text-center text-xs text-[#706B61]">
          Memuat katalog Master, TikTok Shop, dan Shopee…
        </div>
      ) : viewMode === 'studio' ? (
        <div className="space-y-4">
          {/* 3-COLUMN MATCHING STUDIO */}
          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* COLUMN 1: MASTER PRODUK OPS HUB */}
            <div className="flex flex-col overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
              <div className="border-b border-[#EFECE6] bg-[#FAF9F6] p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="flex items-center gap-1.5 text-xs font-bold text-[#171615]">
                    <Package className="h-4 w-4 text-[#1C1B19]" />
                    1. Pilih Master Ops Hub ({filteredMasters.length})
                  </div>
                  {canWrite && (
                    <button
                      type="button"
                      onClick={prefillMasterFromSelectedMp}
                      className="inline-flex items-center gap-1 rounded-lg bg-[#1C1B19] px-2.5 py-1 text-[11px] font-semibold text-[#FAF9F6] hover:bg-[#312F2B]"
                    >
                      <Plus className="h-3 w-3" />
                      Master Baru
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#918B80]" />
                  <input
                    value={masterSearch}
                    onChange={(e) => setMasterSearch(e.target.value)}
                    placeholder="Cari nama produk / SKU / warna…"
                    className="w-full rounded-xl border border-[#E5E1D8] bg-white py-1.5 pl-8 pr-3 text-xs text-[#171615] focus:border-[#1C1B19] focus:outline-none"
                  />
                </div>
                <div className="flex gap-1">
                  {[
                    { k: 'all' as const, l: 'Semua' },
                    { k: 'incomplete' as const, l: 'Belum Lengkap' },
                    { k: 'both' as const, l: 'Lengkap TT+SHP' },
                  ].map((f) => (
                    <button
                      key={f.k}
                      type="button"
                      onClick={() => setMasterFilter(f.k)}
                      className={`rounded-lg px-2 py-1 text-[10.5px] font-semibold ${
                        masterFilter === f.k
                          ? 'bg-[#1C1B19] text-[#FAF9F6]'
                          : 'bg-[#EFECE6] text-[#524F48] hover:bg-[#E5E1D8]'
                      }`}
                    >
                      {f.l}
                    </button>
                  ))}
                </div>
              </div>

              <div className="max-h-[470px] divide-y divide-[#F3F0EA] overflow-y-auto">
                {filteredMasters.slice(0, 150).map((m) => {
                  const active = m.id === selectedMasterId;
                  return (
                    <button
                      key={m.id}
                      type="button"
                      onClick={() => {
                        setSelectedMasterId(m.id);
                        // Bantu admin langsung cari nama produk serupa di kolom TT & Shopee bila kolom search masih kosong
                        if (!ttSearch && !shpSearch && m.product_name) {
                          const keyword = m.product_name.split(/\s+/).slice(0, 2).join(' ');
                          if (keyword.length >= 3) {
                            setTtSearch(keyword);
                            setShpSearch(keyword);
                          }
                        }
                      }}
                      className={`flex w-full items-start gap-2.5 p-3 text-left transition ${
                        active
                          ? 'bg-[#F3F0EA] ring-2 ring-inset ring-[#1C1B19]'
                          : 'hover:bg-[#FAF9F6]'
                      }`}
                    >
                      {m.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={m.image_url}
                          alt={m.sku}
                          className="h-10 w-10 rounded-lg border border-[#E5E1D8] object-cover shrink-0"
                        />
                      ) : (
                        <div className="flex h-10 w-10 items-center justify-center rounded-lg border border-[#E5E1D8] bg-[#FAF9F6] text-[10px] font-bold text-[#918B80] shrink-0">
                          SKU
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-[#171615]">
                          {m.product_name}
                        </div>
                        <div className="truncate font-mono text-[10.5px] text-[#524F48]">
                          {m.sku} · {m.color} / {m.size}
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1">
                          <span className="rounded bg-[#EFECE6] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[#171615]">
                            Stok: {m.stock_qty}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              m.tiktok_links.length > 0
                                ? 'bg-slate-900 text-white'
                                : 'bg-slate-100 text-slate-400'
                            }`}
                          >
                            TT: {m.tiktok_links.length}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-bold ${
                              m.shopee_links.length > 0
                                ? 'bg-orange-500 text-white'
                                : 'bg-orange-50 text-orange-300'
                            }`}
                          >
                            SHP: {m.shopee_links.length}
                          </span>
                        </div>
                      </div>
                    </button>
                  );
                })}
                {filteredMasters.length === 0 && (
                  <div className="p-8 text-center text-xs text-[#706B61]">
                    Tidak ada Master yang cocok. Klik <strong>+ Master Baru</strong> untuk membuatnya.
                  </div>
                )}
              </div>
            </div>

            {/* COLUMN 2: PRODUK TIKTOK SHOP */}
            <div className="flex flex-col overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
              <div className="border-b border-[#EFECE6] bg-slate-900 text-white p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-bold">
                    2. Produk TikTok Shop ({filteredTt.length})
                  </div>
                  {selectedTtIds.size > 0 && (
                    <span className="rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-bold text-white">
                      {selectedTtIds.size} dipilih
                    </span>
                  )}
                </div>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
                  <input
                    value={ttSearch}
                    onChange={(e) => setTtSearch(e.target.value)}
                    placeholder="Cari nama produk / variasi / SKU TikTok…"
                    className="w-full rounded-xl border border-slate-700 bg-slate-800 py-1.5 pl-8 pr-7 text-xs text-white placeholder:text-slate-400 focus:border-white focus:outline-none"
                  />
                  {ttSearch && (
                    <button
                      type="button"
                      onClick={() => setTtSearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="flex gap-1">
                  {[
                    { k: 'unmapped' as const, l: `Belum Cocok (${summary?.tiktok_unmapped ?? 0})` },
                    { k: 'all' as const, l: 'Semua' },
                    { k: 'mapped' as const, l: 'Sudah Cocok' },
                  ].map((f) => (
                    <button
                      key={f.k}
                      type="button"
                      onClick={() => setTtFilter(f.k)}
                      className={`rounded-lg px-2 py-1 text-[10.5px] font-semibold ${
                        ttFilter === f.k
                          ? 'bg-white text-slate-900'
                          : 'bg-slate-800 text-slate-300 hover:bg-slate-700'
                      }`}
                    >
                      {f.l}
                    </button>
                  ))}
                </div>
              </div>

              <div className="max-h-[470px] divide-y divide-[#F3F0EA] overflow-y-auto">
                {filteredTt.slice(0, 150).map((it) => {
                  const checked = selectedTtIds.has(it.id);
                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => toggleSet(setSelectedTtIds, it.id)}
                      className={`flex w-full items-start gap-2.5 p-3 text-left transition ${
                        checked
                          ? 'bg-emerald-50/80 ring-2 ring-inset ring-emerald-600'
                          : 'hover:bg-[#FAF9F6]'
                      }`}
                    >
                      <div
                        className={`mt-1 flex h-4 w-4 items-center justify-center rounded border shrink-0 ${
                          checked
                            ? 'border-emerald-600 bg-emerald-600 text-white'
                            : 'border-slate-300 bg-white'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3" />}
                      </div>
                      {it.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={it.image_url}
                          alt={it.seller_sku}
                          className="h-10 w-10 rounded-lg border border-[#E5E1D8] object-cover shrink-0"
                        />
                      ) : (
                        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-slate-100 text-[10px] font-bold text-slate-400 shrink-0">
                          TT
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-[#171615]">
                          {it.product_name}
                        </div>
                        <div className="truncate text-[11px] font-medium text-[#524F48]">
                          {it.variant_name} · <span className="font-mono">{it.seller_sku}</span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="font-mono text-[#524F48]">
                            Stok {it.stock_qty} · {formatRupiah(it.price)}
                          </span>
                          {it.mapped ? (
                            <span
                              className={`rounded px-1.5 py-0.5 font-semibold ${
                                it.match_source === 'manual'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-sky-100 text-sky-800'
                              }`}
                            >
                              {it.match_source === 'manual' ? 'Manual' : 'Auto'} →{' '}
                              {it.mapped_to.map((x) => x.sku).join(', ')}
                            </span>
                          ) : (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800">
                              Belum Cocok
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
                {filteredTt.length === 0 && (
                  <div className="p-8 text-center text-xs text-[#706B61]">
                    Tidak ada produk TikTok di filter ini.
                  </div>
                )}
              </div>
            </div>

            {/* COLUMN 3: PRODUK SHOPEE */}
            <div className="flex flex-col overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
              <div className="border-b border-orange-200 bg-orange-600 text-white p-3.5 space-y-2.5">
                <div className="flex items-center justify-between gap-2">
                  <div className="text-xs font-bold">
                    3. Produk Shopee ({filteredShp.length})
                  </div>
                  {selectedShpIds.size > 0 && (
                    <span className="rounded-full bg-white px-2 py-0.5 text-[10px] font-bold text-orange-700">
                      {selectedShpIds.size} dipilih
                    </span>
                  )}
                </div>
                <div className="relative">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-orange-200" />
                  <input
                    value={shpSearch}
                    onChange={(e) => setShpSearch(e.target.value)}
                    placeholder="Cari nama produk / variasi / SKU Shopee…"
                    className="w-full rounded-xl border border-orange-400 bg-orange-700/60 py-1.5 pl-8 pr-7 text-xs text-white placeholder:text-orange-200 focus:border-white focus:outline-none"
                  />
                  {shpSearch && (
                    <button
                      type="button"
                      onClick={() => setShpSearch('')}
                      className="absolute right-2 top-1/2 -translate-y-1/2 text-orange-200 hover:text-white"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </div>
                <div className="flex gap-1">
                  {[
                    { k: 'unmapped' as const, l: `Belum Cocok (${summary?.shopee_unmapped ?? 0})` },
                    { k: 'all' as const, l: 'Semua' },
                    { k: 'mapped' as const, l: 'Sudah Cocok' },
                  ].map((f) => (
                    <button
                      key={f.k}
                      type="button"
                      onClick={() => setShpFilter(f.k)}
                      className={`rounded-lg px-2 py-1 text-[10.5px] font-semibold ${
                        shpFilter === f.k
                          ? 'bg-white text-orange-800'
                          : 'bg-orange-700/70 text-orange-100 hover:bg-orange-700'
                      }`}
                    >
                      {f.l}
                    </button>
                  ))}
                </div>
              </div>

              <div className="max-h-[470px] divide-y divide-[#F3F0EA] overflow-y-auto">
                {filteredShp.slice(0, 150).map((it) => {
                  const checked = selectedShpIds.has(it.id);
                  return (
                    <button
                      key={it.id}
                      type="button"
                      onClick={() => toggleSet(setSelectedShpIds, it.id)}
                      className={`flex w-full items-start gap-2.5 p-3 text-left transition ${
                        checked
                          ? 'bg-orange-50/90 ring-2 ring-inset ring-orange-600'
                          : 'hover:bg-[#FAF9F6]'
                      }`}
                    >
                      <div
                        className={`mt-1 flex h-4 w-4 items-center justify-center rounded border shrink-0 ${
                          checked
                            ? 'border-orange-600 bg-orange-600 text-white'
                            : 'border-slate-300 bg-white'
                        }`}
                      >
                        {checked && <Check className="h-3 w-3" />}
                      </div>
                      {it.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={it.image_url}
                          alt={it.seller_sku}
                          className="h-10 w-10 rounded-lg border border-[#E5E1D8] object-cover shrink-0"
                        />
                      ) : (
                        <div className="flex h-10 w-10 items-center justify-center rounded-lg bg-orange-50 text-[10px] font-bold text-orange-400 shrink-0">
                          SHP
                        </div>
                      )}
                      <div className="min-w-0 flex-1">
                        <div className="truncate text-xs font-bold text-[#171615]">
                          {it.product_name}
                        </div>
                        <div className="truncate text-[11px] font-medium text-[#524F48]">
                          {it.variant_name} · <span className="font-mono">{it.seller_sku}</span>
                        </div>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px]">
                          <span className="font-mono text-[#524F48]">
                            Stok {it.stock_qty} · {formatRupiah(it.price)}
                          </span>
                          {it.mapped ? (
                            <span
                              className={`rounded px-1.5 py-0.5 font-semibold ${
                                it.match_source === 'manual'
                                  ? 'bg-emerald-100 text-emerald-800'
                                  : 'bg-sky-100 text-sky-800'
                              }`}
                            >
                              {it.match_source === 'manual' ? 'Manual' : 'Auto'} →{' '}
                              {it.mapped_to.map((x) => x.sku).join(', ')}
                            </span>
                          ) : (
                            <span className="rounded bg-amber-100 px-1.5 py-0.5 font-semibold text-amber-800">
                              Belum Cocok
                            </span>
                          )}
                        </div>
                      </div>
                    </button>
                  );
                })}
                {filteredShp.length === 0 && (
                  <div className="p-8 text-center text-xs text-[#706B61]">
                    Tidak ada produk Shopee di filter ini.
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* STICKY MATCH ACTION BAR + CURRENT MASTER LINKS */}
          <div className="rounded-2xl border-2 border-[#1C1B19] bg-white p-4 shadow-sm space-y-3">
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
              <div className="space-y-1">
                <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
                  Ringkasan Pencocokan Terpilih
                </div>
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="rounded-lg bg-[#1C1B19] px-2.5 py-1 font-bold text-[#FAF9F6]">
                    Master: {selectedMaster ? `${selectedMaster.sku} (${selectedMaster.product_name})` : 'Belum dipilih'}
                  </span>
                  <ArrowLeftRight className="h-3.5 w-3.5 text-[#706B61]" />
                  <span className="rounded-lg bg-slate-100 px-2.5 py-1 font-bold text-slate-900">
                    TikTok: {selectedTtIds.size} dipilih
                  </span>
                  <span className="rounded-lg bg-orange-100 px-2.5 py-1 font-bold text-orange-900">
                    Shopee: {selectedShpIds.size} dipilih
                  </span>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2.5">
                <label className="flex items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-2.5 py-1.5 text-xs font-semibold text-[#524F48]">
                  <span>Qty/Paket:</span>
                  <input
                    type="number"
                    min={1}
                    max={20}
                    value={qtyMultiplier}
                    onChange={(e) => setQtyMultiplier(Math.max(1, Number(e.target.value) || 1))}
                    className="w-12 rounded-lg border border-[#DFDAD0] bg-white px-1.5 py-0.5 text-center font-mono text-xs font-bold text-[#171615]"
                  />
                </label>

                <button
                  type="button"
                  disabled={!canWrite || saving || !selectedMaster || (selectedTtIds.size === 0 && selectedShpIds.size === 0)}
                  onClick={() => void handleSaveTripleMatch()}
                  className="inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 px-5 py-2.5 text-xs font-bold text-white shadow-xs hover:bg-emerald-700 disabled:opacity-40"
                >
                  <Link2 className="h-4 w-4" />
                  {saving ? 'Menyimpan…' : 'Simpan Pencocokan'}
                </button>
              </div>
            </div>

            {/* Daftar tautan aktif milik Master terpilih */}
            {selectedMaster && (selectedMaster.tiktok_links.length > 0 || selectedMaster.shopee_links.length > 0) && (
              <div className="border-t border-[#EFECE6] pt-3">
                <div className="mb-2 text-[11px] font-semibold text-[#706B61]">
                  Sudah Terhubung ke Master <strong>{selectedMaster.sku}</strong>:
                </div>
                <div className="flex flex-wrap gap-2">
                  {selectedMaster.tiktok_links.map((lk) => (
                    <span
                      key={lk.mapping_id}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-semibold text-slate-900"
                    >
                      <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[9.5px] font-bold text-white">
                        TIKTOK
                      </span>
                      <span className="font-mono">{lk.marketplace_sku}</span>
                      <span
                        className={`rounded px-1 py-0.5 text-[9px] font-bold ${
                          isRowManual(lk)
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {isRowManual(lk) ? 'Manual' : 'Auto'}
                      </span>
                      {lk.qty > 1 && <span className="text-indigo-700">({lk.qty}x)</span>}
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => void handleUnlink(lk.mapping_id, `TikTok ${lk.marketplace_sku}`)}
                          className="ml-0.5 rounded p-0.5 text-rose-600 hover:bg-rose-100"
                          title="Lepas tautan"
                        >
                          <Unlink className="h-3 w-3" />
                        </button>
                      )}
                    </span>
                  ))}
                  {selectedMaster.shopee_links.map((lk) => (
                    <span
                      key={lk.mapping_id}
                      className="inline-flex items-center gap-1.5 rounded-xl border border-orange-200 bg-orange-50 px-2.5 py-1 text-[11px] font-semibold text-orange-950"
                    >
                      <span className="rounded bg-orange-600 px-1.5 py-0.5 text-[9.5px] font-bold text-white">
                        SHOPEE
                      </span>
                      <span className="font-mono">{lk.marketplace_sku}</span>
                      <span
                        className={`rounded px-1 py-0.5 text-[9px] font-bold ${
                          isRowManual(lk)
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-slate-200 text-slate-600'
                        }`}
                      >
                        {isRowManual(lk) ? 'Manual' : 'Auto'}
                      </span>
                      {lk.qty > 1 && <span className="text-indigo-700">({lk.qty}x)</span>}
                      {canWrite && (
                        <button
                          type="button"
                          onClick={() => void handleUnlink(lk.mapping_id, `Shopee ${lk.marketplace_sku}`)}
                          className="ml-0.5 rounded p-0.5 text-rose-600 hover:bg-rose-100"
                          title="Lepas tautan"
                        >
                          <Unlink className="h-3 w-3" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      ) : (
        /* TABEL RIWAYAT PENCOCOKAN & DAFTAR TAUTAN */
        <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
          <div className="flex flex-col gap-2.5 border-b border-[#EFECE6] bg-[#FAF9F6] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  { k: 'manual' as const, l: `Cocok Manual Saya (${manualCount})` },
                  { k: 'auto' as const, l: `Auto-Sync Sistem (${autoCount})` },
                  { k: 'all' as const, l: `Semua (${mappings.length})` },
                ].map((src) => (
                  <button
                    key={src.k}
                    type="button"
                    onClick={() => setListSource(src.k)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                      listSource === src.k
                        ? src.k === 'manual'
                          ? 'bg-emerald-700 text-white'
                          : 'bg-[#1C1B19] text-[#FAF9F6]'
                        : 'bg-white border border-[#E5E1D8] text-[#524F48] hover:bg-[#F3F0EA]'
                    }`}
                  >
                    {src.l}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <div className="flex gap-1">
                  {(['all', 'tiktok', 'shopee'] as const).map((ch) => (
                    <button
                      key={ch}
                      type="button"
                      onClick={() => setListChannel(ch)}
                      className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold ${
                        listChannel === ch
                          ? 'bg-[#1C1B19] text-[#FAF9F6]'
                          : 'bg-white border border-[#E5E1D8] text-[#524F48]'
                      }`}
                    >
                      {ch === 'all' ? 'Semua Channel' : ch === 'tiktok' ? 'TikTok' : 'Shopee'}
                    </button>
                  ))}
                </div>
                <div className="relative w-full sm:w-64">
                  <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#918B80]" />
                  <input
                    value={listSearch}
                    onChange={(e) => setListSearch(e.target.value)}
                    placeholder="Cari SKU Marketplace / Master…"
                    className="w-full rounded-xl border border-[#E5E1D8] bg-white py-1.5 pl-8 pr-3 text-xs"
                  />
                </div>
              </div>
            </div>
            <div className="text-[11px] text-[#6B665C]">
              {listSource === 'manual'
                ? 'Menampilkan khusus produk yang Anda cocokkan secara manual (per variasi warna & ukuran). Sinkronisasi stok otomatis tidak lagi mengubah daftar ini.'
                : listSource === 'auto'
                  ? 'Menampilkan tautan bawaan hasil Auto-Map / sinkronisasi katalog sistem. Anda dapat melepas atau menimpanya kapan saja lewat Studio 3-Kolom.'
                  : 'Menampilkan gabungan tautan Manual Admin dan Auto-Sync Sistem.'}
            </div>
          </div>

          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-[#EFECE6] bg-white text-[10.5px] font-semibold uppercase tracking-wider text-[#706B61]">
                <tr>
                  <th className="px-4 py-2.5">Channel &amp; Sumber</th>
                  <th className="px-3 py-2.5">SKU &amp; Nama Marketplace</th>
                  <th className="px-3 py-2.5">Cocok ke Master Ops Hub</th>
                  <th className="px-3 py-2.5">Waktu &amp; Catatan</th>
                  <th className="px-4 py-2.5 text-right">Aksi</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#F3F0EA]">
                {filteredMappings.slice(0, 200).map((m) => {
                  const manual = isRowManual(m);
                  return (
                    <tr key={m.id} className="hover:bg-[#FAF9F6]">
                      <td className="px-4 py-2.5">
                        <div className="flex flex-wrap items-center gap-1">
                          <span
                            className={`rounded px-2 py-0.5 text-[10px] font-bold uppercase text-white ${
                              m.channel === 'shopee' ? 'bg-orange-600' : 'bg-slate-900'
                            }`}
                          >
                            {m.channel}
                          </span>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                              manual
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-slate-100 text-slate-600'
                            }`}
                          >
                            {manual ? 'Manual' : 'Auto-Sistem'}
                          </span>
                        </div>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-mono font-bold text-[#171615]">{m.marketplace_sku}</div>
                        {m.marketplace_product_name && (
                          <div className="max-w-xs truncate text-[11px] text-[#706B61]">
                            {m.marketplace_product_name}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-2.5">
                        {m.components.map((c, idx) => (
                          <div key={`${c.variant_id}-${idx}`} className="flex items-center gap-1.5">
                            <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-emerald-800">
                              {c.qty}x {c.sku}
                            </span>
                            <span className="truncate text-[11px] text-[#524F48]">{c.product_name}</span>
                          </div>
                        ))}
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="font-mono text-[10.5px] font-semibold text-[#171615]">
                          {formatWibDateTime(m.updated_at)} WIB
                        </div>
                        <div className="text-[11px] text-[#706B61]">{m.notes || '—'}</div>
                      </td>
                      <td className="px-4 py-2.5 text-right">
                        {canWrite && (
                          <button
                            type="button"
                            onClick={() => void handleUnlink(m.id, `${m.channel.toUpperCase()} ${m.marketplace_sku}`)}
                            className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-100"
                          >
                            <Unlink className="h-3 w-3" />
                            Lepas
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
                {filteredMappings.length === 0 && (
                  <tr>
                    <td colSpan={5} className="px-4 py-10 text-center text-xs text-[#706B61]">
                      Belum ada data tautan pada filter ini.
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </div>
      )}

      {/* MODAL BUAT MASTER BARU + COCOKKAN */}
      {showCreateMaster && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/45 p-4">
          <div className="w-full max-w-md rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xl">
            <div className="flex items-center justify-between border-b border-[#EFECE6] pb-3">
              <div className="flex items-center gap-2 text-sm font-bold text-[#171615]">
                <Layers className="h-4 w-4 text-[#1C1B19]" />
                Buat Varian Master Baru &amp; Cocokkan
              </div>
              <button
                type="button"
                onClick={() => setShowCreateMaster(false)}
                className="rounded-lg p-1 text-[#706B61] hover:bg-[#F3F0EA]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <form onSubmit={handleCreateMasterAndLink} className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-[#524F48]">Nama Produk Master *</label>
                <input
                  required
                  value={newMasterName}
                  onChange={(e) => setNewMasterName(e.target.value)}
                  placeholder="Contoh: BARTON ZIPPER HOODIE"
                  className="w-full rounded-xl border border-[#E5E1D8] px-3 py-2 text-xs"
                />
              </div>
              <div>
                <label className="mb-1 block font-semibold text-[#524F48]">Kode SKU Master *</label>
                <input
                  required
                  value={newMasterSku}
                  onChange={(e) => setNewMasterSku(e.target.value.toUpperCase())}
                  placeholder="Contoh: BARTON-L/XL-CREAM"
                  className="w-full rounded-xl border border-[#E5E1D8] px-3 py-2 font-mono text-xs uppercase"
                />
              </div>
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block font-semibold text-[#524F48]">Warna</label>
                  <input
                    value={newMasterColor}
                    onChange={(e) => setNewMasterColor(e.target.value)}
                    placeholder="CREAM"
                    className="w-full rounded-xl border border-[#E5E1D8] px-2.5 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[#524F48]">Ukuran</label>
                  <input
                    value={newMasterSize}
                    onChange={(e) => setNewMasterSize(e.target.value)}
                    placeholder="L/XL"
                    className="w-full rounded-xl border border-[#E5E1D8] px-2.5 py-2 text-xs"
                  />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[#524F48]">Stok Awal</label>
                  <input
                    type="number"
                    min={0}
                    value={newMasterStock}
                    onChange={(e) => setNewMasterStock(e.target.value)}
                    className="w-full rounded-xl border border-[#E5E1D8] px-2.5 py-2 font-mono text-xs"
                  />
                </div>
              </div>
              {(selectedTtIds.size > 0 || selectedShpIds.size > 0) && (
                <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-2.5 text-[11px] text-emerald-900">
                  Akan langsung menautkan <strong>{selectedTtIds.size} TikTok</strong> &amp;{' '}
                  <strong>{selectedShpIds.size} Shopee</strong> yang sedang dicentang ke Master baru ini!
                </div>
              )}
              <div className="flex justify-end gap-2 pt-2">
                <button
                  type="button"
                  onClick={() => setShowCreateMaster(false)}
                  className="rounded-xl border border-[#E5E1D8] px-4 py-2 text-xs font-semibold text-[#524F48]"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving}
                  className="rounded-xl bg-[#1C1B19] px-4 py-2 text-xs font-bold text-[#FAF9F6] hover:bg-[#312F2B] disabled:opacity-50"
                >
                  {saving ? 'Menyimpan…' : 'Buat & Cocokkan'}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </div>
  );
}
