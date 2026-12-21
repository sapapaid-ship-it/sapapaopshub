'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Search,
  RefreshCw,
  Copy,
  Check,
  Truck,
  Package,
  CheckCircle2,
  RotateCcw,
  XCircle,
  Clock,
  ExternalLink,
  Download,
  Sparkles,
  ScanBarcode,
  Wallet,
  TrendingUp,
  ShoppingBag,
} from 'lucide-react';
import { formatRupiah, formatTanggalID } from '@/lib/format';
import { getCourierTrackingUrl } from '@/lib/courier-detector';
import TablePagination from '@/components/TablePagination';

type StageKey =
  | 'semua'
  | 'perlu_dikirim'
  | 'dikirim'
  | 'selesai'
  | 'retur'
  | 'dibatalkan';

interface OrderItemRow {
  id: string;
  sku: string;
  product_name: string | null;
  qty: number;
  unit_price: number;
  unit_hpp: number;
  subtotal: number;
}

interface SellerOrderCard {
  id: string;
  order_no: string;
  channel: string;
  store_name: string;
  order_date: string;
  created_at: string;
  customer_name: string;
  customer_phone: string | null;
  order_status: string;
  stage: Exclude<StageKey, 'semua'>;
  is_cod: boolean;
  gross_amount: number;
  total_hpp: number;
  est_profit: number;
  notes: string | null;
  total_qty: number;
  items: OrderItemRow[];
  shipment: {
    id: string;
    tracking_no: string;
    courier: string;
    delivery_status: string;
    shipped_at: string | null;
    scanned_by: string | null;
    courier_last_status: string | null;
  } | null;
  return_info: {
    id: string;
    reason: string | null;
    return_status: string | null;
    arrival_status: string | null;
  } | null;
}

interface SellerCenterResponse {
  ok: boolean;
  orders: SellerOrderCard[];
  counts: Record<StageKey, number>;
  summary: {
    total_omzet: number;
    total_hpp: number;
    est_profit: number;
    total_orders: number;
  };
  couriers: string[];
  stores: string[];
  total: number;
  page: number;
  limit: number;
}

const STAGE_TABS: Array<{
  key: StageKey;
  label: string;
  badgeCls: string;
  activeCls: string;
  icon: React.ComponentType<{ className?: string }>;
}> = [
  {
    key: 'semua',
    label: 'Semua Pesanan',
    badgeCls: 'bg-slate-100 text-slate-700',
    activeCls: 'border-indigo-600 text-indigo-700 bg-indigo-50/60',
    icon: ShoppingBag,
  },
  {
    key: 'perlu_dikirim',
    label: 'Perlu Dikirim',
    badgeCls: 'bg-amber-100 text-amber-800',
    activeCls: 'border-amber-500 text-amber-800 bg-amber-50/70',
    icon: Clock,
  },
  {
    key: 'dikirim',
    label: 'Dikirim',
    badgeCls: 'bg-sky-100 text-sky-800',
    activeCls: 'border-sky-500 text-sky-800 bg-sky-50/70',
    icon: Truck,
  },
  {
    key: 'selesai',
    label: 'Selesai',
    badgeCls: 'bg-emerald-100 text-emerald-800',
    activeCls: 'border-emerald-500 text-emerald-800 bg-emerald-50/70',
    icon: CheckCircle2,
  },
  {
    key: 'retur',
    label: 'Pengembalian / Retur',
    badgeCls: 'bg-orange-100 text-orange-800',
    activeCls: 'border-orange-500 text-orange-800 bg-orange-50/70',
    icon: RotateCcw,
  },
  {
    key: 'dibatalkan',
    label: 'Dibatalkan',
    badgeCls: 'bg-rose-100 text-rose-800',
    activeCls: 'border-rose-500 text-rose-800 bg-rose-50/70',
    icon: XCircle,
  },
];

const STAGE_PILL: Record<
  Exclude<StageKey, 'semua'>,
  { label: string; cls: string }
> = {
  perlu_dikirim: {
    label: 'Perlu Dikirim',
    cls: 'bg-amber-50 text-amber-800 border border-amber-200',
  },
  dikirim: {
    label: 'Sedang Dikirim',
    cls: 'bg-sky-50 text-sky-800 border border-sky-200',
  },
  selesai: {
    label: 'Selesai',
    cls: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
  },
  retur: {
    label: 'Pengembalian / Retur',
    cls: 'bg-orange-50 text-orange-800 border border-orange-200',
  },
  dibatalkan: {
    label: 'Dibatalkan',
    cls: 'bg-rose-50 text-rose-800 border border-rose-200',
  },
};

const CHANNEL_STYLE: Record<string, { label: string; cls: string }> = {
  tiktok: {
    label: 'TikTok Shop',
    cls: 'bg-slate-900 text-white',
  },
  shopee: {
    label: 'Shopee',
    cls: 'bg-orange-500 text-white',
  },
  lazada: {
    label: 'Lazada',
    cls: 'bg-blue-600 text-white',
  },
  reseller: {
    label: 'Reseller',
    cls: 'bg-emerald-600 text-white',
  },
};

export default function DaftarPesananSellerCenter({
  canWrite,
  onOpenScanner,
}: {
  canWrite: boolean;
  onOpenScanner?: () => void;
}) {
  const [stage, setStage] = useState<StageKey>('semua');
  const [channel, setChannel] = useState<string>('all');
  const [courier, setCourier] = useState<string>('all');
  const [payment, setPayment] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);

  const [data, setData] = useState<SellerCenterResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncingApi, setSyncingApi] = useState(false);
  const [updatingOrder, setUpdatingOrder] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 280);
    return () => clearTimeout(t);
  }, [search]);

  const loadOrders = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        stage,
        channel,
        courier,
        payment,
        q: debouncedSearch,
        page: String(page),
        limit: String(pageSize),
      });
      const res = await fetch(`/api/orders/seller-center?${qs.toString()}`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as SellerCenterResponse;
      if (json.ok) {
        setData(json);
      }
    } finally {
      setLoading(false);
    }
  }, [stage, channel, courier, payment, debouncedSearch, page, pageSize]);

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  async function handleCopy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // Abaikan bila clipboard dibatasi
    }
  }

  async function handleSyncMarketplaceNow() {
    setSyncingApi(true);
    setToast(null);
    try {
      const res = await fetch('/api/integrasi/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_orders' }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({ type: 'success', text: json.message || 'Order marketplace tersinkron!' });
        await loadOrders();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal menarik order marketplace.' });
      }
    } finally {
      setSyncingApi(false);
    }
  }

  async function handleUpdateStage(
    orderNo: string,
    targetStage: Exclude<StageKey, 'semua'>
  ) {
    setUpdatingOrder(orderNo);
    setToast(null);
    try {
      const res = await fetch('/api/orders/seller-center', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ order_no: orderNo, target_stage: targetStage }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({
          type: 'success',
          text: `Pesanan ${orderNo} dipindahkan ke ${STAGE_PILL[targetStage].label}.`,
        });
        await loadOrders();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal mengubah status pesanan.' });
      }
    } finally {
      setUpdatingOrder(null);
    }
  }

  async function handleExportExcel() {
    if (!data?.orders?.length) return;
    const XLSX = await import('xlsx');
    const rows = data.orders.map((o) => ({
      Tanggal: o.order_date,
      Channel: o.channel.toUpperCase(),
      Toko: o.store_name,
      No_Pesanan: o.order_no,
      Status: STAGE_PILL[o.stage].label,
      Pembeli: o.customer_name,
      Pembayaran: o.is_cod ? 'COD' : 'Non-COD',
      Kurir: o.shipment?.courier || '-',
      No_Resi: o.shipment?.tracking_no || '-',
      Item_SKU: o.items.map((it) => `${it.qty}x ${it.sku}`).join(', '),
      Total_Qty: o.total_qty,
      Omzet_Rp: o.gross_amount,
      HPP_Rp: o.total_hpp,
      Est_Profit_Rp: o.est_profit,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Daftar Pesanan');
    XLSX.writeFile(wb, `SAPAPA-Pesanan-${stage}.xlsx`);
  }

  const counts = data?.counts ?? {
    semua: 0,
    perlu_dikirim: 0,
    dikirim: 0,
    selesai: 0,
    retur: 0,
    dibatalkan: 0,
  };
  const summary = data?.summary ?? {
    total_omzet: 0,
    total_hpp: 0,
    est_profit: 0,
    total_orders: 0,
  };
  const marginPct =
    summary.total_omzet > 0
      ? ((summary.est_profit / summary.total_omzet) * 100).toFixed(1)
      : '0.0';

  return (
    <div className="space-y-5">
      {/* KPI Ringkas ala Modern Seller Center */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3.5">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Pesanan Ditampilkan</span>
            <span className="w-8 h-8 rounded-xl bg-indigo-50 text-indigo-600 flex items-center justify-center">
              <ShoppingBag className="w-4 h-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            {summary.total_orders.toLocaleString('id-ID')}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">
            {counts.perlu_dikirim} perlu kirim · {counts.dikirim} dikirim · {counts.selesai} selesai
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Total Omzet (Aktif)</span>
            <span className="w-8 h-8 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center">
              <Wallet className="w-4 h-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            {formatRupiah(summary.total_omzet)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">Tidak termasuk pesanan dibatalkan</p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-slate-500">Total HPP Otomatis</span>
            <span className="w-8 h-8 rounded-xl bg-amber-50 text-amber-600 flex items-center justify-center">
              <Package className="w-4 h-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-bold text-slate-900 tabular-nums">
            {formatRupiah(summary.total_hpp)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500">Tautan otomatis Master Katalog SKU</p>
        </div>

        <div className="bg-gradient-to-br from-emerald-600 to-teal-700 text-white rounded-2xl p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-emerald-100">Estimasi Laba Kotor</span>
            <span className="w-8 h-8 rounded-xl bg-white/15 text-white flex items-center justify-center">
              <TrendingUp className="w-4 h-4" />
            </span>
          </div>
          <p className="mt-2 text-2xl font-bold tabular-nums">
            {formatRupiah(summary.est_profit)}
          </p>
          <p className="mt-0.5 text-[11px] text-emerald-100 font-medium">
            Gross Margin {marginPct}% (sebelum biaya admin &amp; ads)
          </p>
        </div>
      </div>

      {/* Tab Status Horizontal ala Shopee / TikTok Seller Center */}
      <div className="bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        <div className="flex overflow-x-auto border-b border-slate-200 bg-slate-50/70 px-2 pt-2 gap-1">
          {STAGE_TABS.map((t) => {
            const Icon = t.icon;
            const active = stage === t.key;
            const count = counts[t.key] ?? 0;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => {
                  setStage(t.key);
                  setPage(1);
                }}
                className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs sm:text-sm font-semibold border-b-2 rounded-t-xl whitespace-nowrap transition-all ${
                  active
                    ? t.activeCls
                    : 'border-transparent text-slate-600 hover:text-slate-900 hover:bg-white/70'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{t.label}</span>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums ${t.badgeCls}`}
                >
                  {count.toLocaleString('id-ID')}
                </span>
              </button>
            );
          })}
        </div>

        {/* Filter & Action Toolbar */}
        <div className="p-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 flex-1">
            <div className="relative flex-1 min-w-[220px] max-w-md">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari No. Pesanan, No. Resi, Pembeli, SKU…"
                className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-slate-50/50 focus:bg-white text-xs sm:text-sm"
              />
            </div>

            <select
              value={channel}
              onChange={(e) => {
                setChannel(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700"
            >
              <option value="all">Semua Channel</option>
              <option value="tiktok">TikTok Shop</option>
              <option value="shopee">Shopee</option>
              <option value="lazada">Lazada</option>
              <option value="reseller">Reseller</option>
            </select>

            <select
              value={courier}
              onChange={(e) => {
                setCourier(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700"
            >
              <option value="all">Semua Kurir</option>
              {(data?.couriers ?? []).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>

            <select
              value={payment}
              onChange={(e) => {
                setPayment(e.target.value);
                setPage(1);
              }}
              className="px-3 py-2 rounded-xl border border-slate-200 text-xs font-medium text-slate-700"
            >
              <option value="all">COD &amp; Non-COD</option>
              <option value="cod">Hanya COD</option>
              <option value="non_cod">Hanya Non-COD</option>
            </select>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={handleSyncMarketplaceNow}
              disabled={syncingApi}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-xs disabled:opacity-60 transition-colors"
            >
              <Sparkles className={`w-3.5 h-3.5 ${syncingApi ? 'animate-spin' : ''}`} />
              {syncingApi ? 'Menarik Order…' : 'Sync Order API'}
            </button>
            {onOpenScanner && (
              <button
                type="button"
                onClick={onOpenScanner}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold transition-colors"
              >
                <ScanBarcode className="w-3.5 h-3.5" />
                Scan Resi
              </button>
            )}
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={!data?.orders?.length}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-xs font-semibold disabled:opacity-50"
            >
              <Download className="w-3.5 h-3.5" />
              Excel
            </button>
            <button
              type="button"
              onClick={loadOrders}
              disabled={loading}
              className="p-2 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 text-slate-600"
              title="Muat ulang daftar pesanan"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
          </div>
        </div>

        {toast && (
          <div
            className={`mx-4 mt-4 px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between ${
              toast.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            <span>{toast.text}</span>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-current opacity-60 hover:opacity-100 ml-3"
            >
              ×
            </button>
          </div>
        )}

        {/* Daftar Kartu Pesanan */}
        <div className="p-4 space-y-3">
          {loading && !data ? (
            <div className="py-16 text-center text-sm text-slate-500">
              Memuat daftar pesanan Seller Center…
            </div>
          ) : !data?.orders?.length ? (
            <div className="py-16 text-center space-y-2">
              <Package className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-700">
                Belum ada pesanan pada tab ini
              </p>
              <p className="text-xs text-slate-500">
                Coba ubah filter atau klik <strong>Sync Order API</strong> untuk menarik pesanan terbaru.
              </p>
            </div>
          ) : (
            data.orders.map((ord) => {
              const chStyle = CHANNEL_STYLE[ord.channel] || {
                label: ord.channel.toUpperCase(),
                cls: 'bg-slate-700 text-white',
              };
              const stPill = STAGE_PILL[ord.stage];
              const trackNo = ord.shipment?.tracking_no || '';
              const trackUrl =
                trackNo && ord.shipment?.courier
                  ? getCourierTrackingUrl(ord.shipment.courier, trackNo)
                  : null;
              const isBusy = updatingOrder === ord.order_no;

              return (
                <div
                  key={ord.id}
                  className="rounded-2xl border border-slate-200/90 bg-white hover:border-indigo-200 hover:shadow-sm transition-all overflow-hidden"
                >
                  {/* Header Strip Kartu Pesanan */}
                  <div className="px-4 py-2.5 bg-slate-50/80 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-bold tracking-wide ${chStyle.cls}`}
                      >
                        {chStyle.label}
                      </span>
                      <span className="font-semibold text-slate-800">{ord.store_name}</span>
                      <span className="text-slate-300">•</span>
                      <button
                        type="button"
                        onClick={() => handleCopy(`ord-${ord.id}`, ord.order_no)}
                        className="inline-flex items-center gap-1 font-mono font-semibold text-slate-700 hover:text-indigo-600"
                        title="Salin Nomor Pesanan"
                      >
                        <span>#{ord.order_no}</span>
                        {copiedId === `ord-${ord.id}` ? (
                          <Check className="w-3 h-3 text-emerald-600" />
                        ) : (
                          <Copy className="w-3 h-3 text-slate-400" />
                        )}
                      </button>
                      <span className="text-slate-300">•</span>
                      <span className="text-slate-500 tabular-nums">
                        {formatTanggalID(ord.order_date)}
                      </span>
                      <span
                        className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                          ord.is_cod
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-indigo-50 text-indigo-700'
                        }`}
                      >
                        {ord.is_cod ? 'COD' : 'Non-COD'}
                      </span>
                    </div>

                    <div className="flex items-center gap-2">
                      <span className="text-slate-600 font-medium">{ord.customer_name}</span>
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${stPill.cls}`}
                      >
                        {stPill.label}
                      </span>
                    </div>
                  </div>

                  {/* Body 3 Kolom: Produk | Logistik & Resi | Keuangan & Aksi */}
                  <div className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                    {/* Kolom 1: Daftar Produk & SKU */}
                    <div className="lg:col-span-5 space-y-2">
                      {ord.items.length > 0 ? (
                        ord.items.map((it) => (
                          <div
                            key={it.id}
                            className="flex items-start justify-between gap-3 text-xs"
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <span className="inline-flex items-center px-2 py-0.5 rounded-md bg-indigo-50 text-indigo-800 font-mono text-[11px] font-bold">
                                  {it.sku}
                                </span>
                                <span className="font-bold text-slate-900">×{it.qty}</span>
                              </div>
                              {it.product_name && (
                                <p className="text-[11px] text-slate-500 mt-0.5 line-clamp-1">
                                  {it.product_name}
                                </p>
                              )}
                            </div>
                            <div className="text-right shrink-0 tabular-nums">
                              <p className="font-semibold text-slate-800">
                                {formatRupiah(it.unit_price * it.qty)}
                              </p>
                              <p className="text-[10px] text-slate-400">
                                HPP {formatRupiah(it.unit_hpp * it.qty)}
                              </p>
                            </div>
                          </div>
                        ))
                      ) : (
                        <p className="text-xs text-slate-500 italic">
                          Detail item tidak tersedia ({ord.total_qty} pcs)
                        </p>
                      )}
                    </div>

                    {/* Kolom 2: Ekspedisi & Nomor Resi */}
                    <div className="lg:col-span-4 lg:border-l lg:border-slate-100 lg:pl-4 space-y-1.5 text-xs">
                      <div className="flex items-center gap-2">
                        <Truck className="w-3.5 h-3.5 text-slate-400 shrink-0" />
                        <span className="font-semibold text-slate-800">
                          {ord.shipment?.courier || 'Menunggu Resi Kurir'}
                        </span>
                      </div>
                      {trackNo ? (
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <button
                            type="button"
                            onClick={() => handleCopy(`trk-${ord.id}`, trackNo)}
                            className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-slate-100 hover:bg-slate-200 font-mono text-[11px] font-semibold text-slate-800"
                          >
                            <span>{trackNo}</span>
                            {copiedId === `trk-${ord.id}` ? (
                              <Check className="w-3 h-3 text-emerald-600" />
                            ) : (
                              <Copy className="w-3 h-3 text-slate-400" />
                            )}
                          </button>
                          {trackUrl && (
                            <a
                              href={trackUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-0.5 text-[11px] font-semibold text-indigo-600 hover:text-indigo-800"
                            >
                              Lacak
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      ) : (
                        <p className="text-[11px] text-amber-700">
                          Nomor resi belum terbit / belum diatur pengiriman di Seller Center.
                        </p>
                      )}
                      {ord.return_info?.reason && (
                        <p className="text-[11px] text-orange-700 font-medium">
                          Alasan Retur: {ord.return_info.reason}
                        </p>
                      )}
                    </div>

                    {/* Kolom 3: Nominal & Tombol Aksi Cepat */}
                    <div className="lg:col-span-3 lg:border-l lg:border-slate-100 lg:pl-4 flex flex-col sm:flex-row lg:flex-col items-start sm:items-center lg:items-end justify-between gap-2">
                      <div className="lg:text-right tabular-nums">
                        <p className="text-sm font-bold text-slate-900">
                          {formatRupiah(ord.gross_amount)}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          HPP {formatRupiah(ord.total_hpp)} ·{' '}
                          <span
                            className={
                              ord.est_profit >= 0
                                ? 'text-emerald-600 font-semibold'
                                : 'text-rose-600 font-semibold'
                            }
                          >
                            +{formatRupiah(ord.est_profit)}
                          </span>
                        </p>
                      </div>

                      {canWrite && (
                        <div className="flex flex-wrap items-center gap-1.5">
                          {ord.stage === 'perlu_dikirim' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleUpdateStage(ord.order_no, 'dikirim')}
                              className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold disabled:opacity-50"
                            >
                              Tandai Dikirim
                            </button>
                          )}
                          {ord.stage === 'dikirim' && (
                            <>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleUpdateStage(ord.order_no, 'selesai')}
                                className="px-2.5 py-1 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-semibold disabled:opacity-50"
                              >
                                Selesai
                              </button>
                              <button
                                type="button"
                                disabled={isBusy}
                                onClick={() => handleUpdateStage(ord.order_no, 'retur')}
                                className="px-2.5 py-1 rounded-lg border border-orange-200 bg-orange-50 hover:bg-orange-100 text-orange-800 text-[11px] font-semibold disabled:opacity-50"
                              >
                                Retur
                              </button>
                            </>
                          )}
                          {ord.stage === 'selesai' && (
                            <button
                              type="button"
                              disabled={isBusy}
                              onClick={() => handleUpdateStage(ord.order_no, 'retur')}
                              className="px-2.5 py-1 rounded-lg border border-orange-200 bg-orange-50 hover:bg-orange-100 text-orange-800 text-[11px] font-semibold disabled:opacity-50"
                            >
                              Catat Pengembalian
                            </button>
                          )}
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              );
            })
          )}
        </div>

        {/* Pagination */}
        {data && data.total > 0 && (
          <div className="px-4 pb-4">
            <TablePagination
              page={page}
              pageSize={pageSize}
              totalItems={data.total}
              onPageChange={setPage}
              onPageSizeChange={(nextSize) => {
                setPageSize(nextSize);
                setPage(1);
              }}
            />
          </div>
        )}
      </div>
    </div>
  );
}
