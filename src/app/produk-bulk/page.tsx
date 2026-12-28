'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  SlidersHorizontal,
  RefreshCw,
  Search,
  Send,
  Power,
  PowerOff,
  Clock,
  CheckSquare,
  Square,
  Truck,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';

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

export default function ProdukBulkPage() {
  const [items, setItems] = useState<MpItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [channel, setChannel] = useState<'all' | 'tiktok' | 'shopee'>('all');
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<Set<string>>(new Set());
  const [canAct, setCanAct] = useState(false);

  // Bulk values
  const [bulkMode, setBulkMode] = useState<'price_pct' | 'price_fixed' | 'stock_fixed'>('price_pct');
  const [bulkVal, setBulkVal] = useState<string>('5');
  const [pushing, setPushing] = useState(false);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  // Pickup Slot Checker
  const [slotChannel, setSlotChannel] = useState<'shopee' | 'tiktok'>('shopee');
  const [slotOrderNo, setSlotOrderNo] = useState('');
  const [slotBusy, setSlotBusy] = useState(false);
  const [slotResult, setSlotResult] = useState<Record<string, unknown> | null>(null);
  const [slotErr, setSlotErr] = useState<string | null>(null);

  async function loadCatalog() {
    setLoading(true);
    try {
      const res = await fetch('/api/produk/mp-catalog', { cache: 'no-store' });
      const json = (await res.json()) as { ok: boolean; items?: MpItem[] };
      setItems(json.items ?? []);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadCatalog();
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((r) => r.json())
      .then((j: { ok?: boolean; user?: { role?: string } }) => {
        const role = j?.user?.role || '';
        setCanAct(role === 'owner' || role === 'admin_toko');
      })
      .catch(() => setCanAct(false));
  }, []);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return items
      .filter((it) => {
        if (channel !== 'all' && it.channel !== channel) return false;
        if (!q) return true;
        return (
          it.product_name.toLowerCase().includes(q) ||
          it.seller_sku.toLowerCase().includes(q) ||
          it.variant_name.toLowerCase().includes(q) ||
          it.item_id.toLowerCase().includes(q)
        );
      })
      .slice(0, 120);
  }, [items, channel, search]);

  function toggleOne(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else if (next.size < 50) next.add(id);
      return next;
    });
  }

  function toggleAllVisible() {
    const visibleIds = filtered.slice(0, 50).map((i) => i.id);
    const allSelected = visibleIds.length > 0 && visibleIds.every((id) => selectedIds.has(id));
    if (allSelected) {
      setSelectedIds(new Set());
    } else {
      setSelectedIds(new Set(visibleIds));
    }
  }

  async function runBulkPush(mode: 'price' | 'stock' | 'status', setActive?: boolean) {
    // Hanya push item yang sedang terlihat di filter agar tidak sengaja mengubah produk tersembunyi
    const targets = filtered.filter((i) => selectedIds.has(i.id));
    if (targets.length === 0) {
      setToast({ type: 'err', text: 'Pilih minimal 1 variasi dari daftar yang sedang tampil.' });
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
    if (
      !confirm(
        `Yakin ingin PUSH perubahan ${mode.toUpperCase()} ke ${targets.length} variasi LIVE di Marketplace sekarang?`
      )
    ) {
      return;
    }

    setPushing(true);
    setToast(null);
    try {
      const payloadItems = targets.map((it) => {
        let newPrice = it.price;
        if (bulkMode === 'price_pct') {
          newPrice = Math.max(100, Math.round((it.price * (100 + val)) / 100 / 100) * 100);
        } else if (bulkMode === 'price_fixed') {
          newPrice = Math.max(100, Math.round(val));
        }
        return {
          channel: it.channel,
          store_id: it.store_id,
          item_id: it.item_id,
          model_id: it.model_id,
          product_name: it.product_name,
          new_price: mode === 'price' ? newPrice : undefined,
          new_stock: mode === 'stock' ? Math.max(0, Math.floor(val)) : undefined,
          set_active: mode === 'status' ? setActive : undefined,
        };
      });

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
          text: `Sebagian berhasil (${json.succeeded ?? 0} sukses, ${json.failed ?? 0} gagal). Contoh error: ${firstErr || '-'}`,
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
      const json = (await res.json()) as Record<string, unknown>;
      if (!res.ok || !json.ok) {
        setSlotErr(String(json.error || 'Gagal cek slot pickup.'));
      } else {
        setSlotResult(json);
      }
    } finally {
      setSlotBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-indigo-500/15 text-indigo-600">
              <SlidersHorizontal className="h-5 w-5" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Bulk Edit Harga, Stok &amp; Status Marketplace
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Ubah harga jual, push stok real-time, atau aktifkan/nonaktifkan hingga 50 produk sekaligus ke Shopee &amp; TikTok Shop, plus cek Pickup Time Slot kurir.
          </p>
        </div>

        <button
          onClick={() => loadCatalog()}
          disabled={loading}
          className="inline-flex items-center gap-1.5 self-start rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Muat Ulang Katalog
        </button>
      </div>

      {toast && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm font-medium ${
            toast.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300'
          }`}
        >
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} className="text-xs underline">
            Tutup
          </button>
        </div>
      )}

      {/* Pickup Time Slot Checker Card */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="flex items-center gap-2 text-xs font-bold text-slate-800 dark:text-slate-100">
          <Truck className="h-4 w-4 text-indigo-500" />
          Cek Jadwal Pickup Time Slot &amp; Opsi Drop-Off / Pickup Kurir (Live API)
        </div>
        <div className="mt-2.5 flex flex-col gap-2 sm:flex-row">
          <select
            value={slotChannel}
            onChange={(e) => setSlotChannel(e.target.value as 'shopee' | 'tiktok')}
            className="rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-800"
          >
            <option value="shopee">Shopee</option>
            <option value="tiktok">TikTok Shop</option>
          </select>
          <input
            value={slotOrderNo}
            onChange={(e) => setSlotOrderNo(e.target.value)}
            placeholder="Masukkan nomor pesanan Siap Kirim untuk cek slot jemput kurir..."
            className="flex-1 rounded-lg border border-slate-200 bg-slate-50 px-3 py-2 text-xs dark:border-slate-700 dark:bg-slate-800 dark:text-white"
          />
          <button
            onClick={checkPickupSlots}
            disabled={slotBusy || !slotOrderNo.trim()}
            className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-slate-900 px-4 py-2 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 dark:bg-indigo-600"
          >
            <Clock className="h-3.5 w-3.5" />
            {slotBusy ? 'Mengecek...' : 'Cek Slot Pickup'}
          </button>
        </div>
        {slotErr && <div className="mt-2 text-xs text-rose-600">{slotErr}</div>}
        {slotResult && (
          <pre className="mt-2.5 max-h-40 overflow-auto rounded-xl bg-slate-950 p-3 text-[11px] text-emerald-300">
            {JSON.stringify(slotResult, null, 2)}
          </pre>
        )}
      </div>

      {/* Bulk Action Bar */}
      {canAct ? (
      <div className="rounded-2xl border border-indigo-200 bg-indigo-50/50 p-4 dark:border-indigo-900/50 dark:bg-indigo-950/20">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="text-xs font-bold text-indigo-900 dark:text-indigo-200">
            Terpilih: <span className="text-base">{selectedIds.size}</span> / 50 variasi
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={bulkMode}
              onChange={(e) => setBulkMode(e.target.value as 'price_pct' | 'price_fixed' | 'stock_fixed')}
              className="rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold dark:border-slate-700 dark:bg-slate-900"
            >
              <option value="price_pct">Ubah Harga Persen (+/- %)</option>
              <option value="price_fixed">Set Harga Tetap (Rp)</option>
              <option value="stock_fixed">Set Stok Live (Pcs)</option>
            </select>
            <input
              type="number"
              value={bulkVal}
              onChange={(e) => setBulkVal(e.target.value)}
              placeholder="Nilai"
              className="w-28 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-mono dark:border-slate-700 dark:bg-slate-900"
            />
            <button
              onClick={() => runBulkPush(bulkMode === 'stock_fixed' ? 'stock' : 'price')}
              disabled={pushing || selectedIds.size === 0}
              className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {bulkMode === 'stock_fixed' ? 'Push Stok Live' : 'Push Harga Live'}
            </button>
            <button
              onClick={() => runBulkPush('status', true)}
              disabled={pushing || selectedIds.size === 0}
              className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
            >
              <Power className="h-3.5 w-3.5" /> Aktifkan
            </button>
            <button
              onClick={() => runBulkPush('status', false)}
              disabled={pushing || selectedIds.size === 0}
              className="inline-flex items-center gap-1 rounded-lg bg-rose-600 px-3 py-2 text-xs font-semibold text-white hover:bg-rose-700 disabled:opacity-50"
            >
              <PowerOff className="h-3.5 w-3.5" /> Nonaktifkan
            </button>
          </div>
        </div>
      </div>
      ) : (
        <div className="rounded-2xl border border-amber-200 bg-amber-50/70 px-4 py-3 text-xs font-medium text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
          Mode Baca Saja — aksi Bulk Push Harga, Stok &amp; Status ke Marketplace hanya tersedia untuk <strong>Owner</strong> dan <strong>Admin Marketplace</strong>.
        </div>
      )}

      {/* Filters */}
      <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex gap-2">
          {(['all', 'tiktok', 'shopee'] as const).map((ch) => (
            <button
              key={ch}
              onClick={() => setChannel(ch)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${
                channel === ch ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {ch === 'all' ? 'Semua MP' : ch === 'tiktok' ? 'TikTok Shop' : 'Shopee'}
            </button>
          ))}
        </div>

        <div className="relative w-full sm:w-80">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari nama produk, variasi, SKU..."
            className="w-full rounded-lg border border-slate-200 bg-white py-2 pl-9 pr-3 text-xs dark:border-slate-700 dark:bg-slate-900 dark:text-white"
          />
        </div>
      </div>

      {/* Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
              <tr>
                <th className="w-10 px-4 py-2.5">
                  <button onClick={toggleAllVisible} title="Pilih maks 50 tampil">
                    {selectedIds.size > 0 ? <CheckSquare className="h-4 w-4 text-indigo-600" /> : <Square className="h-4 w-4" />}
                  </button>
                </th>
                <th className="px-4 py-2.5">MP</th>
                <th className="px-4 py-2.5">Produk &amp; Variasi</th>
                <th className="px-4 py-2.5">SKU</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5 text-right">Stok</th>
                <th className="px-4 py-2.5 text-right">Harga Jual</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {filtered.map((it) => {
                const checked = selectedIds.has(it.id);
                return (
                  <tr
                    key={it.id}
                    onClick={() => toggleOne(it.id)}
                    className={`cursor-pointer transition ${
                      checked ? 'bg-indigo-50/60 dark:bg-indigo-950/30' : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                    }`}
                  >
                    <td className="px-4 py-2">
                      {checked ? <CheckSquare className="h-4 w-4 text-indigo-600" /> : <Square className="h-4 w-4 text-slate-300" />}
                    </td>
                    <td className="px-4 py-2">
                      <span
                        className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase text-white ${
                          it.channel === 'tiktok' ? 'bg-slate-900 dark:bg-slate-700' : 'bg-orange-500'
                        }`}
                      >
                        {it.channel}
                      </span>
                    </td>
                    <td className="px-4 py-2">
                      <div className="flex items-center gap-2.5">
                        {it.image_url && (
                          // eslint-disable-next-line @next/next/no-img-element
                          <img src={it.image_url} alt="" className="h-8 w-8 rounded object-cover" />
                        )}
                        <div className="min-w-0">
                          <div className="line-clamp-1 font-semibold text-slate-800 dark:text-slate-100">{it.product_name}</div>
                          <div className="text-[11px] text-slate-500">{it.variant_name || '-'}</div>
                        </div>
                      </div>
                    </td>
                    <td className="px-4 py-2 font-mono text-[11px] text-slate-500">{it.seller_sku || '-'}</td>
                    <td className="px-4 py-2">
                      <span className="rounded-full bg-slate-100 px-2 py-0.5 text-[10px] font-semibold text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                        {it.marketplace_status}
                      </span>
                    </td>
                    <td className="px-4 py-2 text-right font-mono font-bold">{it.stock_qty}</td>
                    <td className="px-4 py-2 text-right font-mono font-bold text-emerald-600 dark:text-emerald-400">
                      {formatRupiah(it.price)}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
