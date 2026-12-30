'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  RefreshCw,
  Search,
  Send,
  Power,
  PowerOff,
  Clock,
  CheckSquare,
  Square,
  Truck,
  ChevronLeft,
  ChevronRight,
  CheckCircle2,
  AlertCircle,
  X,
  ArrowRight,
  Package,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import { fetchSessionMe, getClientCache, setClientCache } from '@/lib/client-cache';

interface MpItem {
  id: string;
  channel: 'tiktok' | 'shopee';
  store_id: string;
  store_name: string;
  item_id: string;
  model_id: string;
  product_name: string;
  seller_sku: string;
  variant_name: string;
  marketplace_status: string;
  stock_qty: number;
  price: number;
  image_url: string | null;
}

interface PickupSlotResult {
  ok: boolean;
  channel: 'shopee' | 'tiktok';
  store_name?: string;
  order_no: string;
  package_id?: string;
  supports_pickup?: boolean;
  supports_dropoff?: boolean;
  can_pickup?: boolean;
  can_drop_off?: boolean;
  pickup_address_id?: number | null;
  pickup_time_id?: string | null;
  dropoff_branch_id?: number | null;
  pickup_slots?: Array<{ start_time?: number; end_time?: number; avaliable?: boolean; available?: boolean }>;
  error?: string;
}

const PAGE_SIZE = 50;

function fmtSlotWindow(startSec?: number, endSec?: number): string {
  if (!startSec) return '-';
  const s = new Date(startSec * 1000).toLocaleString('id-ID', { day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' });
  const e = endSec
    ? new Date(endSec * 1000).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Jakarta' })
    : '';
  return e ? `${s} – ${e} WIB` : `${s} WIB`;
}

export default function ProdukBulkPage() {
  const [items, setItems] = useState<MpItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [channel, setChannel] = useState<'all' | 'tiktok' | 'shopee'>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [canAct, setCanAct] = useState(false);

  const [bulkMode, setBulkMode] = useState<'price_pct' | 'price_fixed' | 'stock_fixed'>('price_pct');
  const [bulkVal, setBulkVal] = useState<string>('5');
  const [pushing, setPushing] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Pickup Slot Checker
  const [slotChannel, setSlotChannel] = useState<'shopee' | 'tiktok'>('shopee');
  const [slotOrderNo, setSlotOrderNo] = useState('');
  const [slotBusy, setSlotBusy] = useState(false);
  const [slotResult, setSlotResult] = useState<PickupSlotResult | null>(null);
  const [slotErr, setSlotErr] = useState<string | null>(null);

  async function loadCatalog(useCache = false) {
    if (useCache) {
      const cached = getClientCache<{ ok?: boolean; items?: MpItem[] }>('produk:mp-catalog:v1', 60_000);
      if (cached && cached.ok) {
        setItems(cached.items ?? []);
        setLoading(false);
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }
    try {
      const res = await fetch('/api/produk/mp-catalog', { cache: 'no-store' });
      const json = (await res.json()) as { ok: boolean; items?: MpItem[]; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ type: 'err', text: json.error || 'Gagal memuat katalog produk marketplace.' });
      } else {
        setItems(json.items ?? []);
        setClientCache('produk:mp-catalog:v1', json);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadCatalog(true);
    fetchSessionMe()
      .then((u) => {
        const role = u?.role || '';
        const perms = Array.isArray(u?.permissions) ? u.permissions : [];
        setCanAct(
          role === 'owner' ||
            role === 'admin_toko' ||
            role === 'admin_gudang' ||
            (role !== 'viewer' && perms.includes('produk'))
        );
      })
      .catch(() => setCanAct(false));
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items.filter((it) => {
      if (channel !== 'all' && it.channel !== channel) return false;
      if (!q) return true;
      return (
        it.product_name.toLowerCase().includes(q) ||
        it.seller_sku.toLowerCase().includes(q) ||
        it.variant_name.toLowerCase().includes(q) ||
        it.item_id.toLowerCase().includes(q)
      );
    });
  }, [items, channel, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const pageItems = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  const visibleSelectedCount = useMemo(
    () => pageItems.filter((i) => selectedIds.has(i.id)).length,
    [pageItems, selectedIds]
  );

  function computePreviewPrice(currentPrice: number): number | null {
    const v = Number(bulkVal);
    if (!Number.isFinite(v)) return null;
    if (bulkMode === 'price_pct') {
      return Math.max(100, Math.round((currentPrice * (100 + v)) / 100 / 100) * 100);
    }
    if (bulkMode === 'price_fixed') {
      return Math.max(100, Math.round(v));
    }
    return null;
  }

  function toggleOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < 50) next.add(id);
      return next;
    });
  }

  function togglePageVisible() {
    const ids = pageItems.slice(0, 50).map((i) => i.id);
    const allSelected = ids.length > 0 && ids.every((id) => selectedIds.has(id));
    setSelectedIds(allSelected ? new Set() : new Set(ids));
  }

  async function runBulkPush(mode: 'price' | 'stock' | 'status', setActive?: boolean) {
    const targets = pageItems.filter((i) => selectedIds.has(i.id));
    if (targets.length === 0) {
      setToast({ type: 'err', text: 'Pilih minimal 1 variasi dari halaman yang sedang tampil.' });
      return;
    }
    const val = Number(bulkVal);
    if (mode !== 'status' && (!Number.isFinite(val) || (mode === 'stock' && val < 0))) {
      setToast({ type: 'err', text: 'Masukkan angka yang valid terlebih dahulu.' });
      return;
    }
    if (mode === 'price' && bulkMode === 'price_pct' && (val < -50 || val > 300)) {
      setToast({ type: 'err', text: 'Pengaman harga: perubahan persen dibatasi antara -50% s/d +300% per batch.' });
      return;
    }
    if (mode === 'price' && bulkMode === 'price_fixed' && (val < 100 || val > 50_000_000)) {
      setToast({ type: 'err', text: 'Harga tetap harus antara Rp 100 – Rp 50.000.000.' });
      return;
    }
    if (!confirm(`Push perubahan ${mode.toUpperCase()} ke ${targets.length} variasi LIVE di Marketplace sekarang?`)) {
      return;
    }

    setPushing(true);
    setToast(null);
    try {
      const payloadItems = targets.map((it) => ({
        channel: it.channel,
        store_id: it.store_id,
        item_id: it.item_id,
        model_id: it.model_id,
        product_name: it.product_name,
        new_price: mode === 'price' ? computePreviewPrice(it.price) ?? it.price : undefined,
        new_stock: mode === 'stock' ? Math.max(0, Math.floor(val)) : undefined,
        set_active: mode === 'status' ? setActive : undefined,
      }));

      const res = await fetch('/api/produk/mp-push', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ mode, items: payloadItems }),
      });
      const json = (await res.json()) as {
        ok: boolean;
        succeeded?: number;
        failed?: number;
        error?: string;
        results?: Array<{ ok: boolean; error?: string }>;
      };
      const firstErr = json.results?.find((r) => !r.ok)?.error;
      if (!res.ok || !json.ok) {
        setToast({ type: 'err', text: json.error || firstErr || 'Gagal push ke marketplace.' });
      } else if ((json.failed ?? 0) > 0) {
        setToast({
          type: 'err',
          text: `Sebagian berhasil (${json.succeeded ?? 0} sukses, ${json.failed ?? 0} gagal). Contoh: ${firstErr || '-'}`,
        });
        setSelectedIds(new Set());
        void loadCatalog();
      } else {
        setToast({
          type: 'ok',
          text: `Push ${mode.toUpperCase()} sukses 100% (${json.succeeded ?? 0} item) & katalog langsung tersinkron!`,
        });
        setSelectedIds(new Set());
        void loadCatalog();
      }
    } finally {
      setPushing(false);
    }
  }

  async function checkPickupSlots() {
    if (!slotOrderNo.trim()) return;
    setSlotBusy(true);
    setSlotErr(null);
    setSlotResult(null);
    try {
      const res = await fetch(
        `/api/fulfillment/pickup-slots?channel=${slotChannel}&order_no=${encodeURIComponent(slotOrderNo.trim())}`,
        { cache: 'no-store' }
      );
      const json = (await res.json()) as PickupSlotResult;
      if (!res.ok || !json.ok) {
        setSlotErr(json.error || 'Gagal cek slot pickup.');
      } else {
        setSlotResult(json);
      }
    } finally {
      setSlotBusy(false);
    }
  }

  const pickupAvailable = slotResult?.supports_pickup ?? slotResult?.can_pickup ?? false;
  const dropoffAvailable = slotResult?.supports_dropoff ?? slotResult?.can_drop_off ?? false;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#706B61]">
            Kontrol Katalog Live &amp; Logistik
          </p>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-[#171615]">
            Bulk Push Harga, Stok &amp; Status MP
          </h1>
          <p className="mt-1 text-sm text-[#706B61]">
            Simulasikan harga/stok baru secara langsung di tabel, lalu dorong hingga 50 variasi sekaligus ke Shopee &amp; TikTok Shop.
          </p>
        </div>

        <button
          onClick={() => loadCatalog()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 self-start rounded-xl border border-[#E5E1D8] bg-white px-3.5 py-2 text-xs font-semibold text-[#171615] hover:bg-[#F8F6F2] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Muat Ulang ({items.length.toLocaleString('id-ID')} variasi)
        </button>
      </div>

      {toast && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-xs font-medium ${
            toast.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
              : 'border-rose-200 bg-rose-50/70 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'ok' ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <AlertCircle className="h-4 w-4 text-rose-600" />}
            <span>{toast.text}</span>
          </div>
          <button onClick={() => setToast(null)} className="text-[#706B61]"><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Structured Pickup Time Slot Checker */}
      <div className="rounded-2xl border border-[#E5E1D8] bg-white p-4 shadow-xs">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-2.5">
            <div className="flex h-8 w-8 items-center justify-center rounded-xl bg-[#F3F0EA] text-[#171615]">
              <Truck className="h-4 w-4" />
            </div>
            <div>
              <div className="text-xs font-bold text-[#171615]">Cek Jadwal Pickup Time Slot &amp; Opsi Drop-Off</div>
              <div className="text-[11px] text-[#706B61]">Verifikasi slot jemput kurir live sebelum atur pengiriman</div>
            </div>
          </div>

          <div className="flex flex-1 flex-col gap-2 sm:flex-row lg:max-w-xl">
            <select
              value={slotChannel}
              onChange={(e) => setSlotChannel(e.target.value as 'shopee' | 'tiktok')}
              className="rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 text-xs font-semibold text-[#171615]"
            >
              <option value="shopee">Shopee</option>
              <option value="tiktok">TikTok Shop</option>
            </select>
            <input
              value={slotOrderNo}
              onChange={(e) => setSlotOrderNo(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && void checkPickupSlots()}
              placeholder="Nomor pesanan siap kirim..."
              className="flex-1 rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 text-xs text-[#171615] focus:border-[#1C1B19] focus:bg-white focus:outline-none"
            />
            <button
              onClick={checkPickupSlots}
              disabled={slotBusy || !slotOrderNo.trim()}
              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1C1B19] px-4 py-2 text-xs font-semibold text-[#FAF9F6] hover:bg-[#2F2D29] disabled:opacity-40"
            >
              <Clock className="h-3.5 w-3.5" />
              {slotBusy ? 'Mengecek...' : 'Cek Slot'}
            </button>
          </div>
        </div>

        {slotErr && <div className="mt-2.5 text-xs text-rose-700">{slotErr}</div>}

        {slotResult && (
          <div className="mt-3.5 rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] p-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-2 text-xs">
                <span className="rounded-md bg-[#1C1B19] px-2 py-0.5 text-[10px] font-bold uppercase text-[#FAF9F6]">
                  {slotResult.channel}
                </span>
                <span className="font-mono font-bold text-[#171615]">{slotResult.order_no}</span>
                {slotResult.store_name && <span className="text-[#706B61]">· {slotResult.store_name}</span>}
              </div>
              <button onClick={() => setSlotResult(null)} className="text-[#918B80] hover:text-[#171615]">
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 grid gap-2.5 sm:grid-cols-3">
              <div className="rounded-xl border border-[#E5E1D8] bg-white p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">Kurir Pickup</div>
                <div className={`mt-1 text-xs font-bold ${pickupAvailable ? 'text-emerald-700' : 'text-[#918B80]'}`}>
                  {pickupAvailable ? 'Tersedia (Pickup)' : 'Tidak Tersedia'}
                </div>
              </div>
              <div className="rounded-xl border border-[#E5E1D8] bg-white p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">Antar Konter (Drop-Off)</div>
                <div className={`mt-1 text-xs font-bold ${dropoffAvailable ? 'text-emerald-700' : 'text-[#918B80]'}`}>
                  {dropoffAvailable ? 'Tersedia (Drop-Off)' : 'Tidak Tersedia'}
                </div>
              </div>
              <div className="rounded-xl border border-[#E5E1D8] bg-white p-3">
                <div className="text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">Referensi Alamat / Slot</div>
                <div className="mt-1 font-mono text-xs font-bold text-[#171615]">
                  {slotResult.pickup_time_id || (slotResult.pickup_address_id ? `Addr #${slotResult.pickup_address_id}` : slotResult.package_id || 'Standar')}
                </div>
              </div>
            </div>

            {slotResult.pickup_slots && slotResult.pickup_slots.length > 0 && (
              <div className="mt-3">
                <div className="mb-1.5 text-[11px] font-semibold text-[#524F48]">Pilihan Slot Waktu Jemput:</div>
                <div className="flex flex-wrap gap-1.5">
                  {slotResult.pickup_slots.map((sl, i) => (
                    <span
                      key={i}
                      className="rounded-lg border border-[#E5E1D8] bg-white px-2.5 py-1 font-mono text-[11px] text-[#171615]"
                    >
                      {fmtSlotWindow(sl.start_time, sl.end_time)}
                    </span>
                  ))}
                </div>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Bulk Control Console */}
      {canAct ? (
        <div className="rounded-2xl border border-[#1C1B19]/15 bg-[#1C1B19] p-4 text-[#FAF9F6] shadow-sm">
          <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
            <div className="flex items-center gap-3">
              <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-white/10 font-mono text-sm font-bold">
                {visibleSelectedCount}
              </div>
              <div>
                <div className="text-xs font-bold">Variasi Terpilih (Maks 50 / Batch)</div>
                <div className="text-[11px] text-[#BFB8A9]">
                  Preview perubahan harga/stok otomatis muncul di baris yang dicentang
                </div>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <select
                value={bulkMode}
                onChange={(e) => setBulkMode(e.target.value as 'price_pct' | 'price_fixed' | 'stock_fixed')}
                className="rounded-xl border border-white/15 bg-white/10 px-3 py-2 text-xs font-semibold text-white outline-none [&>option]:text-[#171615]"
              >
                <option value="price_pct">Ubah Harga (+/- %)</option>
                <option value="price_fixed">Set Harga Tetap (Rp)</option>
                <option value="stock_fixed">Set Stok Live (Pcs)</option>
              </select>
              <input
                type="number"
                value={bulkVal}
                onChange={(e) => setBulkVal(e.target.value)}
                className="w-24 rounded-xl border border-white/15 bg-white/10 px-3 py-2 font-mono text-xs text-white outline-none focus:border-white/40"
              />
              <button
                onClick={() => runBulkPush(bulkMode === 'stock_fixed' ? 'stock' : 'price')}
                disabled={pushing || visibleSelectedCount === 0}
                className="inline-flex items-center gap-1.5 rounded-xl bg-white px-4 py-2 text-xs font-bold text-[#171615] hover:bg-[#F3F0EA] disabled:opacity-40"
              >
                <Send className="h-3.5 w-3.5" />
                {bulkMode === 'stock_fixed' ? 'Push Stok Live' : 'Push Harga Live'}
              </button>
              <button
                onClick={() => runBulkPush('status', true)}
                disabled={pushing || visibleSelectedCount === 0}
                className="inline-flex items-center gap-1 rounded-xl border border-emerald-400/30 bg-emerald-500/20 px-3 py-2 text-xs font-semibold text-emerald-200 hover:bg-emerald-500/30 disabled:opacity-40"
              >
                <Power className="h-3.5 w-3.5" /> Aktifkan
              </button>
              <button
                onClick={() => runBulkPush('status', false)}
                disabled={pushing || visibleSelectedCount === 0}
                className="inline-flex items-center gap-1 rounded-xl border border-rose-400/30 bg-rose-500/20 px-3 py-2 text-xs font-semibold text-rose-200 hover:bg-rose-500/30 disabled:opacity-40"
              >
                <PowerOff className="h-3.5 w-3.5" /> Nonaktifkan
              </button>
            </div>
          </div>
        </div>
      ) : (
        <div className="rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-4 py-3 text-xs text-[#524F48]">
          Mode Baca Saja — aksi Bulk Push Harga, Stok &amp; Status hanya tersedia untuk <strong className="text-[#171615]">Owner</strong> &amp; <strong className="text-[#171615]">Admin Marketplace</strong>.
        </div>
      )}

      {/* Filter Bar */}
      <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex rounded-xl border border-[#E5E1D8] bg-white p-1 shadow-xs">
          {(['all', 'tiktok', 'shopee'] as const).map((ch) => (
            <button
              key={ch}
              onClick={() => {
                setChannel(ch);
                setPage(1);
                setSelectedIds(new Set());
              }}
              className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                channel === ch ? 'bg-[#1C1B19] text-[#FAF9F6]' : 'text-[#524F48] hover:text-[#171615]'
              }`}
            >
              {ch === 'all' ? 'Semua MP' : ch === 'tiktok' ? 'TikTok Shop' : 'Shopee'}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#918B80]" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
              setSelectedIds(new Set());
            }}
            placeholder="Cari nama produk, variasi, SKU..."
            className="w-full rounded-xl border border-[#E5E1D8] bg-white py-2 pl-9 pr-3 text-xs text-[#171615] focus:border-[#1C1B19] focus:outline-none"
          />
        </div>
      </div>

      {/* Product Table with Live Inline Simulation */}
      <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#EFECE6] bg-[#FAF9F6] text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">
              <tr>
                <th className="w-10 px-4 py-3">
                  <button onClick={togglePageVisible} title="Pilih halaman ini (maks 50)">
                    {visibleSelectedCount > 0 ? <CheckSquare className="h-4 w-4 text-[#171615]" /> : <Square className="h-4 w-4 text-[#C5BEB0]" />}
                  </button>
                </th>
                <th className="px-3 py-3">MP</th>
                <th className="px-3 py-3">Produk &amp; Variasi</th>
                <th className="px-3 py-3">SKU</th>
                <th className="px-3 py-3">Status</th>
                <th className="px-3 py-3 text-right">Stok Live</th>
                <th className="px-4 py-3 text-right">Harga Jual</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F3F0EA]">
              {loading ? (
                Array.from({ length: 8 }).map((_, i) => (
                  <tr key={i}>
                    <td colSpan={7} className="px-4 py-3">
                      <div className="h-7 animate-pulse rounded-lg bg-[#F8F6F2]" />
                    </td>
                  </tr>
                ))
              ) : pageItems.length === 0 ? (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-xs text-[#706B61]">
                    <Package className="mx-auto h-7 w-7 text-[#D4CFC4]" />
                    <div className="mt-2">Tidak ada produk yang cocok.</div>
                  </td>
                </tr>
              ) : (
                pageItems.map((it) => {
                  const checked = selectedIds.has(it.id);
                  const previewPrice = checked && bulkMode !== 'stock_fixed' ? computePreviewPrice(it.price) : null;
                  const previewStock =
                    checked && bulkMode === 'stock_fixed' && Number.isFinite(Number(bulkVal))
                      ? Math.max(0, Math.floor(Number(bulkVal)))
                      : null;
                  return (
                    <tr
                      key={it.id}
                      onClick={() => toggleOne(it.id)}
                      className={`cv-row cursor-pointer transition ${
                        checked ? 'bg-[#F5F2EB]' : 'hover:bg-[#FAF9F6]'
                      }`}
                    >
                      <td className="px-4 py-2.5">
                        {checked ? <CheckSquare className="h-4 w-4 text-[#171615]" /> : <Square className="h-4 w-4 text-[#D4CFC4]" />}
                      </td>
                      <td className="px-3 py-2.5">
                        <span
                          className={`rounded-md px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                            it.channel === 'tiktok'
                              ? 'bg-[#1C1B19] text-[#FAF9F6]'
                              : 'bg-[#FFF0EB] text-[#C2410C]'
                          }`}
                        >
                          {it.channel === 'tiktok' ? 'TT' : 'SH'}
                        </span>
                      </td>
                      <td className="px-3 py-2.5">
                        <div className="flex items-center gap-2.5">
                          {it.image_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img src={it.image_url} alt="" className="h-8 w-8 shrink-0 rounded-lg border border-[#E5E1D8] object-cover" />
                          ) : (
                            <div className="h-8 w-8 shrink-0 rounded-lg bg-[#F3F0EA]" />
                          )}
                          <div className="min-w-0">
                            <div className="line-clamp-1 font-semibold text-[#171615]">{it.product_name}</div>
                            <div className="text-[11px] text-[#706B61]">{it.variant_name || '—'}</div>
                          </div>
                        </div>
                      </td>
                      <td className="px-3 py-2.5 font-mono text-[11px] text-[#524F48]">{it.seller_sku || '—'}</td>
                      <td className="px-3 py-2.5">
                        <span className="rounded-full bg-[#F3F0EA] px-2 py-0.5 text-[10px] font-semibold text-[#524F48]">
                          {it.marketplace_status}
                        </span>
                      </td>
                      <td className="px-3 py-2.5 text-right font-mono tabular-nums">
                        {previewStock !== null ? (
                          <span className="inline-flex items-center gap-1">
                            <span className="text-[#918B80] line-through">{it.stock_qty}</span>
                            <ArrowRight className="h-3 w-3 text-[#706B61]" />
                            <strong className="text-emerald-700">{previewStock}</strong>
                          </span>
                        ) : (
                          <span className="font-bold text-[#171615]">{it.stock_qty}</span>
                        )}
                      </td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">
                        {previewPrice !== null ? (
                          <span className="inline-flex items-center gap-1">
                            <span className="text-[#918B80] line-through">{formatRupiah(it.price)}</span>
                            <ArrowRight className="h-3 w-3 text-[#706B61]" />
                            <strong className="text-emerald-700">{formatRupiah(previewPrice)}</strong>
                          </span>
                        ) : (
                          <span className="font-bold text-[#171615]">{formatRupiah(it.price)}</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        {/* Full Pagination */}
        {!loading && filtered.length > PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-[#EFECE6] bg-[#FAF9F6] px-4 py-3 text-xs text-[#524F48]">
            <span>
              Menampilkan{' '}
              <strong className="font-mono text-[#171615]">
                {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)}
              </strong>{' '}
              dari <strong className="font-mono text-[#171615]">{filtered.length.toLocaleString('id-ID')}</strong> variasi
            </span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => {
                  setPage((p) => Math.max(1, p - 1));
                  setSelectedIds(new Set());
                }}
                disabled={safePage <= 1}
                className="rounded-lg border border-[#E5E1D8] bg-white p-1.5 disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-2 font-mono text-[11px]">
                {safePage} / {totalPages}
              </span>
              <button
                onClick={() => {
                  setPage((p) => Math.min(totalPages, p + 1));
                  setSelectedIds(new Set());
                }}
                disabled={safePage >= totalPages}
                className="rounded-lg border border-[#E5E1D8] bg-white p-1.5 disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
