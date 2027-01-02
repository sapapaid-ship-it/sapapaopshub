'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import dynamic from 'next/dynamic';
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
  Printer,
  Percent,
  Megaphone,
  BadgeCheck,
  AlertTriangle,
  ShieldAlert,
  ShieldCheck,
  UserCheck,
  Navigation,
  ChevronDown,
  ChevronUp,
  ReceiptText,
  LayoutList,
  LayoutGrid,
  ArrowUpDown,
  PrinterCheck,
  History,
  FileSpreadsheet,
} from 'lucide-react';
const RiwayatPrintModal = dynamic(
  () => import('@/components/orders/RiwayatPrintModal'),
  { ssr: false }
);
import { formatJamID, formatRupiah, formatTanggalID } from '@/lib/format';
import {
  getClientCache,
  getClientCacheAgeMs,
  invalidateClientCache,
  prefetchClientJson,
  setClientCache,
} from '@/lib/client-cache';
import { getCourierTrackingUrl } from '@/lib/courier-detector';
import { escapeHtml } from '@/lib/number-parser';
import type { OrderFeeBreakdown } from '@/lib/marketplace-fees';
import type { BuyerRiskAssessment } from '@/lib/buyer-risk';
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
  image_url?: string | null;
  full_image_url?: string | null;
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
  sub_status?: 'awaiting_shipment' | 'awaiting_collection' | null;
  is_cod: boolean;
  print_info?: {
    is_printed: boolean;
    printed_at: string | null;
    printed_by: string | null;
    print_count: number;
    doc_type: 'label' | 'slip' | 'manual' | null;
  };
  gross_amount: number;
  admin_fee: number;
  admin_fee_pct: number;
  net_amount: number;
  total_hpp: number;
  est_profit: number;
  ads_cost: number;
  ads_source: 'actual' | 'actual_plus_allocated' | 'allocated' | 'none';
  ads_pct: number;
  net_profit_after_ads: number;
  margin_after_ads_pct: number;
  days_in_transit: number;
  buyer_risk: BuyerRiskAssessment;
  fee_breakdown: OrderFeeBreakdown;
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
    return_no: string;
    reason: string | null;
    return_status: string | null;
    return_kind: string | null;
    marketplace_status: string | null;
    return_tracking_no: string | null;
    arrival_status: string | null;
    office_scanned: boolean;
    refund_amount: number;
  } | null;
}

interface PendingPhysicalReturnRow {
  id: string;
  return_no: string;
  order_no: string;
  channel: string;
  sku: string;
  qty: number;
  item_summary: string;
  buyer_username: string;
  original_tracking_no: string | null;
  return_tracking_no: string | null;
  courier: string;
  reason: string;
  return_kind: string;
  marketplace_status: string;
  arrival_status: string;
  office_scanned: boolean;
  refund_amount: number;
  created_at: string;
}

interface SellerCenterResponse {
  ok: boolean;
  can_see_profit?: boolean;
  orders: SellerOrderCard[];
  counts: Record<StageKey, number>;
  summary: {
    total_omzet: number;
    total_admin_fee: number;
    total_affiliate_fee?: number;
    avg_affiliate_pct?: number;
    avg_fee_pct: number;
    total_net_settlement: number;
    total_hpp: number;
    total_ads: number;
    acos_pct: number;
    roas: number;
    est_profit: number;
    net_profit_after_ads: number;
    margin_after_ads_pct: number;
    total_orders: number;
  };
  in_transit_summary?: {
    perlu_dikirim: {
      count: number;
      total_pcs: number;
      omzet: number;
      est_net_cair: number;
      est_profit_after_ads: number;
      cod_count: number;
      cod_omzet: number;
      non_cod_count: number;
      non_cod_omzet: number;
    };
    dikirim: {
      count: number;
      total_pcs: number;
      omzet: number;
      est_net_cair: number;
      est_profit_after_ads: number;
      cod_count: number;
      cod_omzet: number;
      non_cod_count: number;
      non_cod_omzet: number;
      age_0_2d: number;
      age_3_5d: number;
      age_over_5d: number;
      by_courier: Array<{ courier: string; count: number; omzet: number; pcs: number }>;
    };
    total_berlangsung_omzet: number;
    total_berlangsung_cair: number;
  };
  return_validation_summary?: {
    total_returns: number;
    need_physical_scan: number;
    scanned_need_restock: number;
    validated_restock: number;
    rts_cancelled_count: number;
    total_refund_at_risk: number;
  };
  pending_physical_returns?: PendingPhysicalReturnRow[];
  print_counts?: { all: number; unprinted: number; printed: number };
  auto_sync_sc_print?: boolean;
  sub_status_counts?: { all: number; awaiting_shipment: number; awaiting_collection: number };
  content_counts?: { all: number; single: number; multi: number };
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
    activeCls: 'border-slate-900 text-slate-900 bg-white',
    icon: ShoppingBag,
  },
  {
    key: 'perlu_dikirim',
    label: 'Perlu Dikirim',
    badgeCls: 'bg-slate-100 text-slate-700',
    activeCls: 'border-slate-900 text-slate-900 bg-white',
    icon: Clock,
  },
  {
    key: 'dikirim',
    label: 'Dikirim',
    badgeCls: 'bg-slate-100 text-slate-700',
    activeCls: 'border-slate-900 text-slate-900 bg-white',
    icon: Truck,
  },
  {
    key: 'selesai',
    label: 'Selesai',
    badgeCls: 'bg-slate-100 text-slate-700',
    activeCls: 'border-slate-900 text-slate-900 bg-white',
    icon: CheckCircle2,
  },
  {
    key: 'retur',
    label: 'Pengembalian / Retur',
    badgeCls: 'bg-slate-100 text-slate-700',
    activeCls: 'border-slate-900 text-slate-900 bg-white',
    icon: RotateCcw,
  },
  {
    key: 'dibatalkan',
    label: 'Dibatalkan',
    badgeCls: 'bg-slate-100 text-slate-700',
    activeCls: 'border-slate-900 text-slate-900 bg-white',
    icon: XCircle,
  },
];

const STAGE_PILL: Record<Exclude<StageKey, 'semua'>, { label: string; cls: string }> = {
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
  tiktok: { label: 'TikTok Shop', cls: 'bg-slate-900 text-white' },
  shopee: { label: 'Shopee', cls: 'bg-orange-500 text-white' },
  lazada: { label: 'Lazada', cls: 'bg-blue-600 text-white' },
  reseller: { label: 'Offline / Reseller', cls: 'bg-emerald-600 text-white' },
};

const FEE_CAT_PILL: Record<string, string> = {
  admin: 'bg-slate-100 text-slate-700 border-slate-200',
  program: 'bg-indigo-50 text-indigo-700 border-indigo-200',
  shipping: 'bg-sky-50 text-sky-700 border-sky-200',
  ads: 'bg-fuchsia-50 text-fuchsia-700 border-fuchsia-200',
  affiliate: 'bg-violet-50 text-violet-700 border-violet-200',
  fixed: 'bg-amber-50 text-amber-800 border-amber-200',
  tax: 'bg-rose-50 text-rose-700 border-rose-200',
};

type PeriodKey = 'today' | '7d' | '30d' | 'all';

const PERIOD_OPTIONS: Array<{ key: PeriodKey; label: string; hint: string }> = [
  { key: 'today', label: 'Hari Ini', hint: 'Pesanan hari ini + semua Perlu Dikirim' },
  { key: '7d', label: '7 Hari', hint: '7 hari terakhir + semua Perlu Dikirim (tercepat)' },
  { key: '30d', label: '30 Hari', hint: '30 hari terakhir + semua Perlu Dikirim' },
  { key: 'all', label: 'Semua', hint: 'Seluruh arsip riwayat pesanan' },
];

const CLIENT_CACHE_TTL_MS = 120_000;
const CLIENT_FRESH_SKIP_MS = 30_000;

function getDisplayTrackingNo(trackingNo?: string | null): string {
  const tn = String(trackingNo || '').trim();
  if (!tn) return '';
  if (tn.startsWith('SHP-') || tn.startsWith('TT-') || tn.startsWith('ORD-')) return '';
  return tn;
}

function clearSellerCenterClientCache() {
  invalidateClientCache('seller-center:');
}

export default function DaftarPesananSellerCenter({
  canWrite,
  onOpenScanner,
  onOpenReturns,
}: {
  canWrite: boolean;
  onOpenScanner?: () => void;
  onOpenReturns?: () => void;
}) {
  const [period, setPeriod] = useState<PeriodKey>('7d');
  const [stage, setStage] = useState<StageKey>('semua');
  const [channel, setChannel] = useState<string>('all');
  const [courier, setCourier] = useState<string>('all');
  const [payment, setPayment] = useState<string>('all');
  const [printStatus, setPrintStatus] = useState<'all' | 'unprinted' | 'printed'>('all');
  const [subStatus, setSubStatus] = useState<'all' | 'awaiting_shipment' | 'awaiting_collection'>(
    'all'
  );
  const [contentFilter, setContentFilter] = useState<'all' | 'single' | 'multi'>('all');
  const [sortMode, setSortMode] = useState<'newest' | 'oldest' | 'sku' | 'amount_desc'>('newest');
  const [viewMode, setViewMode] = useState<'table' | 'cards'>('table');
  const [markingPrintBusy, setMarkingPrintBusy] = useState(false);
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);
  const [selectedOrderNos, setSelectedOrderNos] = useState<Set<string>>(new Set());
  const [expandedDetailIds, setExpandedDetailIds] = useState<Set<string>>(new Set());
  const [expandAllDetails, setExpandAllDetails] = useState(false);

  const toggleOrderDetail = (id: string) => {
    setExpandedDetailIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const [data, setData] = useState<SellerCenterResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncingAction, setSyncingAction] = useState<'orders' | 'finance' | 'returns' | null>(null);
  const [updatingOrder, setUpdatingOrder] = useState<string | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const [massBatchLimit, setMassBatchLimit] = useState<number>(200);
  const [batchProgress, setBatchProgress] = useState<{
    currentWave: number;
    totalWaves: number;
    channelLabel: string;
    processedSoFar: number;
    targetTotal: number;
    isUnlimited?: boolean;
    failedSoFar: number;
  } | null>(null);
  const [labelDocType, setLabelDocType] = useState<
    'SHIPPING_LABEL' | 'SHIPPING_LABEL_AND_PACKING_SLIP'
  >('SHIPPING_LABEL');
  const [sortResiBySku, setSortResiBySku] = useState(true);
  const [includePicklistCover, setIncludePicklistCover] = useState(true);
  const [includeUnboxingNotice, setIncludeUnboxingNotice] = useState(true);
  const [unboxingTitle, setUnboxingTitle] = useState('PERHATIAN — WAJIB VIDEO UNBOXING');
  const [unboxingText, setUnboxingText] = useState(
    'Rekam VIDEO UNBOXING utuh tanpa jeda/edit dari awal buka paket hingga label resi & isi terlihat jelas. Komplain kekurangan/kerusakan tanpa video unboxing tidak dapat diproses. Terima kasih — SAPAPA.ID'
  );
  const [showCustomResiModal, setShowCustomResiModal] = useState(false);
  const [showPrintHistoryModal, setShowPrintHistoryModal] = useState(false);
  const [showMonitoringDetails, setShowMonitoringDetails] = useState(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('sapapa_custom_resi_unboxing_v1');
      if (saved) {
        const parsed = JSON.parse(saved) as {
          enabled?: boolean;
          title?: string;
          text?: string;
        };
        if (typeof parsed.enabled === 'boolean') setIncludeUnboxingNotice(parsed.enabled);
        if (parsed.title) setUnboxingTitle(parsed.title);
        if (parsed.text) setUnboxingText(parsed.text);
      }
      const savedBatch = localStorage.getItem('sapapa_mass_batch_limit_v1');
      if (savedBatch !== null) {
        const num = Number(savedBatch);
        if (Number.isFinite(num) && num >= 0) setMassBatchLimit(num);
      }
    } catch {
      // ignore storage errors
    }
  }, []);

  function saveCustomResiPrefs(next: { enabled: boolean; title: string; text: string }) {
    try {
      localStorage.setItem('sapapa_custom_resi_unboxing_v1', JSON.stringify(next));
    } catch {
      // ignore storage errors
    }
  }
  const [shippingActionBusy, setShippingActionBusy] = useState<
    'arrange_and_print' | 'print' | 'arrange' | null
  >(null);
  const [handoverMethod, setHandoverMethod] = useState<'PICKUP' | 'DROP_OFF'>('PICKUP');
  const [printGuardReport, setPrintGuardReport] = useState<{
    action: 'arrange_and_print' | 'print_labels' | 'arrange_shipment';
    requestedCount: number;
    failed: Array<{
      order_no: string;
      channel: 'tiktok' | 'shopee';
      stage: 'arrange' | 'print';
      reason: string;
      tracking_no?: string | null;
    }>;
    blocked: Array<{
      order_no: string;
      code: string;
      reason: string;
      printed_by?: string | null;
      printed_at?: string | null;
      print_count?: number;
    }>;
    remainingUnprinted: number | null;
    arrangedCount: number;
    mergedCount: number;
    pdfUrl?: string | null;
    pdfFilename?: string | null;
    channelPdfs?: Array<{
      channel: 'tiktok' | 'shopee';
      label: string;
      count: number;
      totalPcs: number;
      resiUrl: string;
      resiFilename: string;
      picklistUrl: string | null;
      picklistFilename: string | null;
    }>;
    popupBlocked?: boolean;
  } | null>(null);
  const [reprintModal, setReprintModal] = useState<{
    orders: SellerOrderCard[];
    reason: string;
  } | null>(null);
  const printInFlightRef = useRef(false);
  const abortRef = useRef<AbortController | null>(null);
  const tabPrefetchTimerRef = useRef<number | null>(null);

  const buildQueryString = useCallback(
    (overrides?: Partial<{
      period: PeriodKey;
      stage: StageKey;
      channel: string;
      courier: string;
      payment: string;
      print_status: 'all' | 'unprinted' | 'printed';
      sub_status: 'all' | 'awaiting_shipment' | 'awaiting_collection';
      content: 'all' | 'single' | 'multi';
      sort: 'newest' | 'oldest' | 'sku' | 'amount_desc';
      q: string;
      page: number;
      limit: number;
    }>) =>
      new URLSearchParams({
        period: overrides?.period ?? period,
        stage: overrides?.stage ?? stage,
        channel: overrides?.channel ?? channel,
        courier: overrides?.courier ?? courier,
        payment: overrides?.payment ?? payment,
        print_status: overrides?.print_status ?? printStatus,
        sub_status: overrides?.sub_status ?? subStatus,
        content: overrides?.content ?? contentFilter,
        sort: overrides?.sort ?? sortMode,
        q: overrides?.q ?? debouncedSearch,
        page: String(overrides?.page ?? page),
        limit: String(overrides?.limit ?? pageSize),
      }).toString(),
    [
      period,
      stage,
      channel,
      courier,
      payment,
      printStatus,
      subStatus,
      contentFilter,
      sortMode,
      debouncedSearch,
      page,
      pageSize,
    ]
  );

  const scheduleViewPrefetch = useCallback(
    (overrides: Parameters<typeof buildQueryString>[0]) => {
      if (tabPrefetchTimerRef.current !== null) {
        window.clearTimeout(tabPrefetchTimerRef.current);
      }
      tabPrefetchTimerRef.current = window.setTimeout(() => {
        tabPrefetchTimerRef.current = null;
        const nextQs = buildQueryString(overrides);
        prefetchClientJson(
          `seller-center:${nextQs}`,
          `/api/orders/seller-center?${nextQs}`,
          CLIENT_FRESH_SKIP_MS
        );
      }, 110);
    },
    [buildQueryString]
  );

  const cancelViewPrefetch = useCallback(() => {
    if (tabPrefetchTimerRef.current !== null) {
      window.clearTimeout(tabPrefetchTimerRef.current);
      tabPrefetchTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 180);
    return () => clearTimeout(t);
  }, [search]);

  const loadOrders = useCallback(
    async (opts?: { forceFresh?: boolean }) => {
      abortRef.current?.abort();
      const ctrl = new AbortController();
      abortRef.current = ctrl;

      const qs = buildQueryString();
      const cacheKey = `seller-center:${qs}`;

      if (opts?.forceFresh) {
        clearSellerCenterClientCache();
      } else {
        const cached = getClientCache<SellerCenterResponse>(cacheKey, CLIENT_CACHE_TTL_MS);
        if (cached) {
          setData(cached);
          // Jika masih segar (< 30 detik), langsung tampil instan tanpa re-fetch ke server
          if (getClientCacheAgeMs(cacheKey) < CLIENT_FRESH_SKIP_MS) {
            setLoading(false);
            return;
          }
        }
      }

      setLoading(true);
      try {
        const res = await fetch(`/api/orders/seller-center?${qs}`, {
          cache: 'no-store',
          signal: ctrl.signal,
        });
        const json = (await res.json()) as SellerCenterResponse;
        if (json.ok) {
          setClientCache(cacheKey, json);
          setData(json);
        }
      } catch (err) {
        if ((err as { name?: string })?.name === 'AbortError') return;
      } finally {
        if (abortRef.current === ctrl) setLoading(false);
      }
    },
    [buildQueryString]
  );

  useEffect(() => {
    loadOrders();
  }, [loadOrders]);

  // Jika user mencari nomor resi / pesanan di tab tertentu (mis. Perlu Dikirim / Belum Print)
  // dan hasilnya 0 pada tab itu padahal ada di tab lain (Dikirim/Selesai/Dibatalkan), otomatis alihkan ke tab "Semua"!
  useEffect(() => {
    const qTrim = debouncedSearch.trim();
    if (qTrim.length < 3 || !data || loading) return;
    if (
      data.orders.length === 0 &&
      (data.counts?.semua ?? 0) > 0 &&
      (stage !== 'semua' || printStatus !== 'all' || subStatus !== 'all')
    ) {
      setStage('semua');
      setPrintStatus('all');
      setSubStatus('all');
      setPage(1);
    }
  }, [debouncedSearch, data, loading, stage, printStatus, subStatus]);

  // Helper reload paksa segar setelah aksi tulis (Sync, Print, Ubah Status)
  const reloadFresh = useCallback(() => loadOrders({ forceFresh: true }), [loadOrders]);

  async function handleCopy(key: string, value: string) {
    try {
      await navigator.clipboard.writeText(value);
      setCopiedId(key);
      setTimeout(() => setCopiedId(null), 1500);
    } catch {
      // Abaikan bila clipboard dibatasi
    }
  }

  async function handleSyncApi(kind: 'orders' | 'finance' | 'returns') {
    setSyncingAction(kind);
    setToast(null);
    try {
      const actionMap = {
        orders: 'sync_orders',
        finance: 'sync_finance',
        returns: 'sync_returns',
      } as const;
      const res = await fetch('/api/integrasi/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: actionMap[kind],
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({
          type: 'success',
          text: json.message || 'Sinkronisasi marketplace selesai!',
        });
        await reloadFresh();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal menjalankan sync API.' });
      }
    } finally {
      setSyncingAction(null);
    }
  }

  async function handleMarkPrintStatus(
    orderNos: string[],
    action: 'mark_printed' | 'mark_unprinted',
    docType: 'label' | 'slip' | 'manual' = 'manual',
    silent = false
  ) {
    if (orderNos.length === 0) return;
    if (action === 'mark_unprinted' && !silent) {
      const ok = window.confirm(
        `PERINGATAN ANTI DOUBLE PRINT\n\nReset ${orderNos.length} pesanan kembali ke status BELUM DIPRINT?\n\nSetelah direset, label resi pesanan ini dapat dicetak ulang kembali. Pastikan fisik paketnya BELUM dipacking / resinya memang rusak agar tidak terjadi double kirim!`
      );
      if (!ok) return;
    }
    setMarkingPrintBusy(true);
    if (!silent) setToast(null);

    // OPTIMISTIC UI (0ms): langsung ubah badge print di layar agar terasa seketika tanpa menunggu jaringan!
    const targetSet = new Set(orderNos);
    const nowIso = new Date().toISOString();
    const prevSnapshot = data;
    setData((prev) => {
      if (!prev) return prev;
      let deltaPrinted = 0;
      const nextOrders = prev.orders.map((ord) => {
        if (!targetSet.has(ord.order_no)) return ord;
        const wasPrinted = Boolean(ord.print_info?.is_printed);
        if (action === 'mark_printed' && !wasPrinted) deltaPrinted += 1;
        else if (action === 'mark_unprinted' && wasPrinted) deltaPrinted -= 1;
        return {
          ...ord,
          print_info:
            action === 'mark_printed'
              ? {
                  is_printed: true,
                  printed_at: nowIso,
                  printed_by: 'Anda',
                  print_count: (ord.print_info?.print_count ?? 0) + 1,
                  doc_type: docType,
                }
              : {
                  is_printed: false,
                  printed_at: null,
                  printed_by: null,
                  print_count: 0,
                  doc_type: null,
                },
        };
      });
      return {
        ...prev,
        orders: nextOrders,
        print_counts: prev.print_counts
          ? {
              ...prev.print_counts,
              printed: Math.max(0, prev.print_counts.printed + deltaPrinted),
              unprinted: Math.max(0, prev.print_counts.unprinted - deltaPrinted),
            }
          : prev.print_counts,
      };
    });

    try {
      const res = await fetch('/api/orders/seller-center', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action, order_nos: orderNos, doc_type: docType }),
      });
      const json = await res.json();
      if (json.ok) {
        if (!silent) {
          setToast({
            type: 'success',
            text:
              json.message ||
              (action === 'mark_printed'
                ? `${orderNos.length} pesanan ditandai SUDAH DIPRINT.`
                : `${orderNos.length} pesanan dikembalikan ke BELUM DIPRINT.`),
          });
        }
        await reloadFresh();
      } else {
        if (prevSnapshot) setData(prevSnapshot);
        if (!silent) {
          setToast({ type: 'error', text: json.error || 'Gagal memperbarui status print.' });
        }
      }
    } catch {
      if (prevSnapshot) setData(prevSnapshot);
    } finally {
      setMarkingPrintBusy(false);
    }
  }

  async function handleSyncBaselineReadyPickupPrinted() {
    const ok = window.confirm(
      `Samakan status print dengan TikTok/Shopee Seller Center?\n\nSeluruh pesanan "Siap Pickup (Ada Resi)" yang belum tercatat akan ditandai Sudah Diprint sekaligus. Pesanan baru yang masuk setelah ini akan otomatis tampil Belum Diprint.`
    );
    if (!ok) return;
    setMarkingPrintBusy(true);
    setToast(null);
    try {
      const res = await fetch('/api/orders/seller-center', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'mark_all_ready_pickup_printed',
          channel,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({
          type: 'success',
          text: json.message || 'Baseline print berhasil disamakan.',
        });
        await reloadFresh();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal menyamakan status print.' });
      }
    } finally {
      setMarkingPrintBusy(false);
    }
  }

  async function handleToggleAutoSyncScPrint(nextEnabled: boolean) {
    setMarkingPrintBusy(true);
    setToast(null);
    try {
      const res = await fetch('/api/orders/seller-center', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'toggle_auto_sync_sc_print',
          enabled: nextEnabled,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({
          type: 'success',
          text: json.message || 'Pengaturan Auto-Sync Print Seller Center diperbarui.',
        });
        await reloadFresh();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal memperbarui Auto-Sync Print.' });
      }
    } finally {
      setMarkingPrintBusy(false);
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
        await reloadFresh();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal mengubah status pesanan.' });
      }
    } finally {
      setUpdatingOrder(null);
    }
  }

  async function handleTikTokFulfillmentAction(
    action: 'arrange_and_print' | 'print_labels' | 'arrange_shipment',
    targetOrders: Array<Pick<SellerOrderCard, 'order_no' | 'channel' | 'stage' | 'print_info'>>,
    opts?: {
      autoSelectUnprintedBatch?: boolean;
      batchLimit?: number;
      allowReprint?: boolean;
      reprintReason?: string;
    }
  ) {
    // Kunci sinkron mencegah klik ganda cepat pada mouse/touchscreen
    if (printInFlightRef.current) return;

    const autoBatch = Boolean(opts?.autoSelectUnprintedBatch);
    const allowReprint = Boolean(opts?.allowReprint);
    const wantsPrint = action !== 'arrange_shipment';

    let eligibleOrders = targetOrders.filter(
      (o) =>
        (o.channel === 'tiktok' && /^\d{8,}$/.test(o.order_no)) ||
        (o.channel === 'shopee' && /^[A-Z0-9]{10,24}$/i.test(o.order_no))
    );

    const clientBlockedDuplicates: Array<{
      order_no: string;
      code: string;
      reason: string;
      printed_by?: string | null;
      printed_at?: string | null;
      print_count?: number;
    }> = [];

    if (!autoBatch) {
      if (eligibleOrders.length === 0) {
        setToast({
          type: 'error',
          text: 'Pilih minimal 1 pesanan TikTok Shop atau Shopee terlebih dahulu.',
        });
        return;
      }

      // Validasi ketatnya Anti-Double-Print di sisi UI sebelum menembak API
      if (wantsPrint && !allowReprint) {
        const unprintedOnly: Array<Pick<SellerOrderCard, 'order_no' | 'channel' | 'stage' | 'print_info'>> = [];
        const alreadyPrintedList: SellerOrderCard[] = [];

        for (const o of eligibleOrders) {
          if (o.stage === 'dibatalkan' || o.stage === 'retur') {
            clientBlockedDuplicates.push({
              order_no: o.order_no,
              code: 'CANCELLED_OR_RETURNED',
              reason: 'Pesanan berstatus Dibatalkan / Retur — diblokir otomatis dari cetak resi.',
            });
            continue;
          }
          if (o.print_info?.is_printed) {
            if ('id' in o) alreadyPrintedList.push(o as SellerOrderCard);
            const pTime = o.print_info.printed_at
              ? new Date(o.print_info.printed_at).toLocaleString('id-ID', {
                  day: '2-digit',
                  month: '2-digit',
                  hour: '2-digit',
                  minute: '2-digit',
                })
              : '-';
            clientBlockedDuplicates.push({
              order_no: o.order_no,
              code: 'ALREADY_PRINTED',
              reason: `Sudah dicetak ${o.print_info.print_count || 1}x oleh ${o.print_info.printed_by || 'Tim Gudang'} (${pTime}) — otomatis dilewati agar tidak double print.`,
              printed_by: o.print_info.printed_by,
              printed_at: o.print_info.printed_at,
              print_count: o.print_info.print_count,
            });
            continue;
          }
          unprintedOnly.push(o);
        }

        // Jika SEMUA yang dipilih sudah pernah diprint, wajib buka modal Konfirmasi Cetak Ulang Terkontrol!
        if (unprintedOnly.length === 0 && alreadyPrintedList.length > 0) {
          setReprintModal({ orders: alreadyPrintedList, reason: '' });
          return;
        }
        if (unprintedOnly.length === 0) {
          setPrintGuardReport({
            action,
            requestedCount: targetOrders.length,
            failed: [],
            blocked: clientBlockedDuplicates,
            remainingUnprinted: null,
            arrangedCount: 0,
            mergedCount: 0,
          });
          setToast({
            type: 'error',
            text: 'BLOKIR ANTI DOUBLE PRINT: Tidak ada pesanan aktif yang belum diprint pada pilihan Anda.',
          });
          return;
        }
        eligibleOrders = unprintedOnly;
      }
    }

    const ttOrderNos = eligibleOrders.filter((o) => o.channel === 'tiktok').map((o) => o.order_no);
    const shOrderNos = eligibleOrders.filter((o) => o.channel === 'shopee').map((o) => o.order_no);
    const rawRequestedBatch = Number(opts?.batchLimit ?? massBatchLimit);
    const isUnlimitedBatch = autoBatch && Number.isFinite(rawRequestedBatch) && rawRequestedBatch === 0;
    const requestedTotal = autoBatch
      ? isUnlimitedBatch
        ? 9999
        : Math.max(1, Number.isFinite(rawRequestedBatch) ? rawRequestedBatch : 200)
      : ttOrderNos.length + shOrderNos.length;

    const CHUNK_SIZE = 25; // 25 paket/chunk agar tiap sub-batch selesai ~15-22 dtk (anti-timeout 60 dtk Vercel), lalu otomatis digabung jadi 1 PDF utuh!
    const playNotifySound = (kind: 'warning' | 'success') => {
      try {
        const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
        if (!AudioCtx) return;
        const ctx = new AudioCtx();
        const freqs = kind === 'warning' ? [440, 330] : [587, 880];
        freqs.forEach((f, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = kind === 'warning' ? 'triangle' : 'sine';
          osc.frequency.value = f;
          gain.gain.value = 0.06;
          osc.connect(gain);
          gain.connect(ctx.destination);
          const start = ctx.currentTime + idx * 0.14;
          osc.start(start);
          osc.stop(start + 0.12);
        });
      } catch {
        // Abaikan jika audio diblokir browser
      }
    };

    const base64ToUint8 = (b64: string): Uint8Array => {
      const binary = atob(b64);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return bytes;
    };

    printInFlightRef.current = true;
    setShippingActionBusy(
      action === 'arrange_and_print'
        ? 'arrange_and_print'
        : action === 'print_labels'
          ? 'print'
          : 'arrange'
    );
    setToast(null);
    setPrintGuardReport(null);

    try {
      const mergedBlocked = [...clientBlockedDuplicates];
      const mergedFailed: Array<{
        order_no: string;
        channel: 'tiktok' | 'shopee';
        stage: 'arrange' | 'print';
        reason: string;
        tracking_no?: string | null;
      }> = [];
      const seenFailedOrderNos = new Set<string>();
      const pushFailed = (item: {
        order_no: string;
        channel: 'tiktok' | 'shopee';
        stage: 'arrange' | 'print';
        reason: string;
        tracking_no?: string | null;
      }) => {
        if (!item.order_no || seenFailedOrderNos.has(item.order_no)) return;
        seenFailedOrderNos.add(item.order_no);
        mergedFailed.push(item);
      };

      type PicklistItemRow = {
        sku: string;
        product_name: string;
        color: string;
        size: string;
        variant_label?: string;
        rack_location: string;
        total_qty: number;
        package_count: number;
      };
      const perChannelAcc: Record<
        'tiktok' | 'shopee',
        {
          resiChunks: Uint8Array[];
          picklistChunks: Uint8Array[];
          picklistRows: PicklistItemRow[];
          count: number;
          totalPcs: number;
        }
      > = {
        tiktok: { resiChunks: [], picklistChunks: [], picklistRows: [], count: 0, totalPcs: 0 },
        shopee: { resiChunks: [], picklistChunks: [], picklistRows: [], count: 0, totalPcs: 0 },
      };
      let totalArranged = 0;
      let totalMerged = 0;
      let totalMarked = 0;
      let remCountSum: number | null = null;
      const errorMsgs: string[] = [];
      let anyOk = false;
      let anyBlocked = false;

      // 1 batch_group_id per klik aksi Atur/Cetak agar seluruh sub-batch 25-an otomatis tergabung
      // menjadi 1 baris batch utuh di Riwayat Print sesuai jumlah yang diatur (mis. 50 / 100 / 200 paket)!
      const batchGroupId = `bg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;

      const executeSingleChunk = async (params: {
        ch: 'tiktok' | 'shopee';
        endpoint: string;
        orderNos: string[];
        isAuto: boolean;
        chunkLimit: number;
        excludeOrderNos?: string[];
      }) => {
        const res = await fetch(params.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action,
            order_nos: params.isAuto ? [] : params.orderNos,
            exclude_order_nos: params.excludeOrderNos ?? [],
            auto_select_unprinted_batch: params.isAuto,
            batch_limit: params.chunkLimit,
            batch_group_id: batchGroupId,
            requested_total: isUnlimitedBatch ? undefined : requestedTotal,
            sub_status_filter:
              action === 'arrange_shipment' && params.isAuto ? 'awaiting_shipment' : subStatus,
            courier_filter: courier,
            document_type: params.ch === 'shopee' ? 'THERMAL_AIR_WAYBILL' : labelDocType,
            document_size: 'A6',
            handover_method: handoverMethod,
            sort_by_sku: sortResiBySku,
            include_picklist_cover: includePicklistCover,
            include_unboxing_notice: includeUnboxingNotice,
            unboxing_title: unboxingTitle,
            unboxing_text: unboxingText,
            allow_reprint: allowReprint,
            reprint_reason: opts?.reprintReason || undefined,
          }),
        });

        let json: Record<string, unknown> = {};
        try {
          json = (await res.json()) as Record<string, unknown>;
        } catch {
          json = {
            ok: false,
            error: `Server mengembalikan respons tidak valid (HTTP ${res.status}).`,
          };
        }

        if (Array.isArray(json.blocked_duplicates)) {
          mergedBlocked.push(
            ...(json.blocked_duplicates as typeof mergedBlocked)
          );
        }
        if (Array.isArray(json.failed_orders)) {
          for (const f of json.failed_orders as Array<{
            order_no: string;
            channel?: 'tiktok' | 'shopee';
            stage?: 'arrange' | 'print';
            reason?: string;
            tracking_no?: string | null;
          }>) {
            pushFailed({
              order_no: String(f.order_no || ''),
              channel: f.channel || params.ch,
              stage: f.stage || (action === 'arrange_shipment' ? 'arrange' : 'print'),
              reason: f.reason || 'Gagal memproses pesanan di API marketplace.',
              tracking_no: f.tracking_no ?? null,
            });
          }
        } else if (Array.isArray(json.results)) {
          for (const r of json.results as Array<{
            order_nos?: string[];
            arranged?: boolean;
            label_ok?: boolean;
            error?: string;
            tracking_no?: string | null;
          }>) {
            const isFailed = action === 'arrange_shipment' ? !r.arranged : !r.label_ok;
            if (isFailed && Array.isArray(r.order_nos)) {
              for (const ono of r.order_nos) {
                pushFailed({
                  order_no: String(ono),
                  channel: params.ch,
                  stage: action === 'arrange_shipment' ? 'arrange' : 'print',
                  reason: r.error || `Gagal ${action === 'arrange_shipment' ? 'atur pengiriman' : 'cetak label'} ${params.ch.toUpperCase()}.`,
                  tracking_no: r.tracking_no ?? null,
                });
              }
            }
          }
        }

        const processedOrderNos: string[] = [];
        if (Array.isArray(json.results)) {
          for (const r of json.results as Array<{ order_nos?: string[]; order_no?: string }>) {
            if (Array.isArray(r.order_nos)) {
              for (const ono of r.order_nos) {
                if (ono) processedOrderNos.push(String(ono));
              }
            } else if (r.order_no) {
              processedOrderNos.push(String(r.order_no));
            }
          }
        }
        if (Array.isArray(json.order_nos)) {
          for (const ono of json.order_nos as string[]) {
            if (ono) processedOrderNos.push(String(ono));
          }
        }

        if (json.double_print_blocked) anyBlocked = true;

        const chunkMerged = Number(json.merged_count || 0);
        const chunkArranged = Number(json.arranged_count || 0);
        const chunkMarked = Number(json.marked_printed_count || 0);
        const chunkRem =
          typeof json.remaining_unprinted_count === 'number'
            ? (json.remaining_unprinted_count as number)
            : null;

        if (json.ok && typeof json.pdf_base64 === 'string' && json.pdf_base64.length > 0) {
          anyOk = true;
          const acc = perChannelAcc[params.ch];
          acc.resiChunks.push(base64ToUint8(json.pdf_base64));
          acc.count += chunkMerged;
          if (typeof json.picklist_pdf_base64 === 'string' && json.picklist_pdf_base64.length > 0) {
            acc.picklistChunks.push(base64ToUint8(json.picklist_pdf_base64));
          }
          if (Array.isArray(json.picklist_summary)) {
            for (const row of json.picklist_summary as PicklistItemRow[]) {
              acc.picklistRows.push(row);
              acc.totalPcs += Number(row.total_qty || 0);
            }
          } else if (typeof json.total_pcs === 'number') {
            acc.totalPcs += Number(json.total_pcs || 0);
          }
          totalArranged += chunkArranged;
          totalMerged += chunkMerged;
          totalMarked += chunkMarked;
        } else if (json.ok) {
          anyOk = true;
          totalArranged += chunkArranged;
        } else {
          const errStr = String(
            json.error || json.message || `Gagal memproses Fulfillment ${params.ch.toUpperCase()} (HTTP ${res.status}).`
          );
          if (!json.no_unprinted_orders) {
            errorMsgs.push(errStr);
            // Jika seluruh chunk gagal (mis. HTTP 500/timeout) dan tidak ada detail per-order, tandai order di chunk ini gagal!
            if (!params.isAuto && !Array.isArray(json.failed_orders) && !json.double_print_blocked) {
              const blockedSet = new Set(mergedBlocked.map((b) => b.order_no));
              for (const ono of params.orderNos) {
                if (!blockedSet.has(ono)) {
                  pushFailed({
                    order_no: ono,
                    channel: params.ch,
                    stage: action === 'arrange_shipment' ? 'arrange' : 'print',
                    reason: errStr,
                  });
                }
              }
            }
          }
        }

        return {
          ok: Boolean(json.ok),
          chunkMerged,
          chunkArranged,
          chunkRem,
          noUnprinted: Boolean(json.no_unprinted_orders),
          processedOrderNos,
        };
      };

      if (autoBatch) {
        const channelsToRun: Array<{ ch: 'tiktok' | 'shopee'; endpoint: string; label: string }> =
          channel === 'shopee'
            ? [{ ch: 'shopee', endpoint: '/api/fulfillment/shopee-ship', label: 'Shopee' }]
            : channel === 'tiktok'
              ? [{ ch: 'tiktok', endpoint: '/api/fulfillment/tiktok-ship', label: 'TikTok' }]
              : [
                  { ch: 'tiktok', endpoint: '/api/fulfillment/tiktok-ship', label: 'TikTok' },
                  { ch: 'shopee', endpoint: '/api/fulfillment/shopee-ship', label: 'Shopee' },
                ];

        const estWavesTotal = isUnlimitedBatch
          ? 0
          : Math.max(1, Math.ceil(requestedTotal / CHUNK_SIZE));
        const maxSafetyLoops = isUnlimitedBatch
          ? 120
          : Math.max(20, Math.ceil(requestedTotal / 15) + 8);
        let waveCounter = 0;
        let budgetLeft = requestedTotal;

        for (const chCfg of channelsToRun) {
          let lastRemForChannel: number | null = null;
          let safetyLoops = 0;
          const excludedForChannel = new Set<string>();
          while (budgetLeft > 0 && safetyLoops < maxSafetyLoops) {
            safetyLoops += 1;
            waveCounter += 1;
            const take = Math.min(CHUNK_SIZE, budgetLeft);
            setBatchProgress({
              currentWave: waveCounter,
              totalWaves: isUnlimitedBatch ? 0 : Math.max(estWavesTotal, waveCounter),
              channelLabel: chCfg.label,
              processedSoFar: wantsPrint ? totalMerged : totalArranged,
              targetTotal: requestedTotal,
              isUnlimited: isUnlimitedBatch,
              failedSoFar: mergedFailed.length,
            });
            const prevFailedCount = mergedFailed.length;
            const prevBlockedCount = mergedBlocked.length;
            const res = await executeSingleChunk({
              ch: chCfg.ch,
              endpoint: chCfg.endpoint,
              orderNos: [],
              isAuto: true,
              chunkLimit: take,
              excludeOrderNos: Array.from(excludedForChannel),
            });
            // Kumpulkan SEMUA order dari wave ini (berhasil, gagal, maupun diblokir)
            // agar wave berikutnya TIDAK PERNAH memilih ulang order yang sama (anti-double-print lintas wave)!
            for (const ono of res.processedOrderNos) {
              if (ono) excludedForChannel.add(ono);
            }
            for (const f of mergedFailed.slice(prevFailedCount)) {
              if (f.order_no) excludedForChannel.add(f.order_no);
            }
            for (const b of mergedBlocked.slice(prevBlockedCount)) {
              if (b.order_no) excludedForChannel.add(b.order_no);
            }
            const newlyExcluded =
              mergedFailed.length - prevFailedCount + (mergedBlocked.length - prevBlockedCount);
            lastRemForChannel = res.chunkRem;
            const progress = wantsPrint ? res.chunkMerged : res.chunkArranged;
            if (progress > 0) {
              budgetLeft -= progress;
            }
            if (
              res.noUnprinted ||
              (progress === 0 && newlyExcluded === 0) ||
              (res.chunkRem !== null && res.chunkRem <= 0)
            ) {
              break;
            }
          }
          if (lastRemForChannel !== null) {
            remCountSum = (remCountSum ?? 0) + lastRemForChannel;
          }
        }
      } else {
        // Mode Pilihan Manual (bisa 50, 100, 150+ pesanan sekaligus!) -> otomatis dipecah per 35 & digabung jadi 1 PDF!
        const chunkJobs: Array<{ ch: 'tiktok' | 'shopee'; endpoint: string; label: string; orderNos: string[] }> = [];
        for (let i = 0; i < ttOrderNos.length; i += CHUNK_SIZE) {
          chunkJobs.push({
            ch: 'tiktok',
            endpoint: '/api/fulfillment/tiktok-ship',
            label: 'TikTok',
            orderNos: ttOrderNos.slice(i, i + CHUNK_SIZE),
          });
        }
        for (let i = 0; i < shOrderNos.length; i += CHUNK_SIZE) {
          chunkJobs.push({
            ch: 'shopee',
            endpoint: '/api/fulfillment/shopee-ship',
            label: 'Shopee',
            orderNos: shOrderNos.slice(i, i + CHUNK_SIZE),
          });
        }

        for (let idx = 0; idx < chunkJobs.length; idx++) {
          const cj = chunkJobs[idx];
          setBatchProgress({
            currentWave: idx + 1,
            totalWaves: chunkJobs.length,
            channelLabel: cj.label,
            processedSoFar: wantsPrint ? totalMerged : totalArranged,
            targetTotal: requestedTotal,
            failedSoFar: mergedFailed.length,
          });
          await executeSingleChunk({
            ch: cj.ch,
            endpoint: cj.endpoint,
            orderNos: cj.orderNos,
            isAuto: false,
            chunkLimit: cj.orderNos.length,
          });
        }
      }

      // Bangun 2 FILE PDF TERPISAH (PDF Resi + PDF Picklist A4) PER MARKETPLACE (TikTok sendiri, Shopee sendiri)!
      const stamp = new Date(Date.now() + 7 * 3600 * 1000)
        .toISOString()
        .slice(0, 16)
        .replace(/[:T]/g, '-');
      const channelPdfs: Array<{
        channel: 'tiktok' | 'shopee';
        label: string;
        count: number;
        totalPcs: number;
        resiUrl: string;
        resiFilename: string;
        picklistUrl: string | null;
        picklistFilename: string | null;
      }> = [];

      const mergeByteChunks = async (chunks: Uint8Array[]): Promise<Uint8Array> => {
        if (chunks.length === 1) return chunks[0];
        const { PDFDocument } = await import('pdf-lib');
        const combined = await PDFDocument.create();
        for (const chunkBytes of chunks) {
          const src = await PDFDocument.load(chunkBytes);
          const copied = await combined.copyPages(src, src.getPageIndices());
          for (const pg of copied) combined.addPage(pg);
        }
        return combined.save();
      };

      for (const chKey of ['tiktok', 'shopee'] as const) {
        const acc = perChannelAcc[chKey];
        if (acc.resiChunks.length === 0) continue;
        const chLabel = chKey === 'shopee' ? 'Shopee' : 'TikTok Shop';
        const chSlug = chKey === 'shopee' ? 'Shopee' : 'TikTok';

        const mergedResiBytes = await mergeByteChunks(acc.resiChunks);
        const safeResiBuf = new Uint8Array(mergedResiBytes.byteLength);
        safeResiBuf.set(mergedResiBytes);
        const resiUrl = URL.createObjectURL(new Blob([safeResiBuf], { type: 'application/pdf' }));
        const resiFilename = `SAPAPA-Resi-${chSlug}-${acc.count}Paket-${stamp}.pdf`;

        let picklistUrl: string | null = null;
        let picklistFilename: string | null = null;
        if (acc.picklistChunks.length === 1 && acc.resiChunks.length === 1) {
          const plBytes = acc.picklistChunks[0];
          const safePlBuf = new Uint8Array(plBytes.byteLength);
          safePlBuf.set(plBytes);
          picklistUrl = URL.createObjectURL(new Blob([safePlBuf], { type: 'application/pdf' }));
          picklistFilename = `SAPAPA-Picklist-${chSlug}-${acc.count}Paket-${stamp}.pdf`;
        } else if (acc.picklistRows.length > 0 && includePicklistCover) {
          // Multi-wave (>35 paket): gabungkan seluruh baris picklist jadi 1 file PDF Picklist A4 utuh per marketplace!
          const aggMap = new Map<string, PicklistItemRow>();
          for (const r of acc.picklistRows) {
            const k = `${r.rack_location || '-'}|${r.product_name}|${r.variant_label || `${r.color || ''}|${r.size || ''}`}|${r.sku}`;
            const prev = aggMap.get(k);
            if (prev) {
              prev.total_qty += Number(r.total_qty || 0);
              prev.package_count += Number(r.package_count || 0);
            } else {
              aggMap.set(k, { ...r });
            }
          }
          const { buildStandalonePicklistPdfBytes } = await import('@/lib/thermal-label-stamp');
          const built = await buildStandalonePicklistPdfBytes({
            picklistSummary: Array.from(aggMap.values()),
            mergedCount: acc.count,
            channelLabel: chLabel.toUpperCase(),
            allowReprint,
            sortBySku: sortResiBySku,
          });
          const safePlBuf = new Uint8Array(built.bytes.byteLength);
          safePlBuf.set(built.bytes);
          picklistUrl = URL.createObjectURL(new Blob([safePlBuf], { type: 'application/pdf' }));
          picklistFilename = `SAPAPA-Picklist-${chSlug}-${acc.count}Paket-${stamp}.pdf`;
        } else if (acc.picklistChunks.length > 0) {
          const plBytes = await mergeByteChunks(acc.picklistChunks);
          const safePlBuf = new Uint8Array(plBytes.byteLength);
          safePlBuf.set(plBytes);
          picklistUrl = URL.createObjectURL(new Blob([safePlBuf], { type: 'application/pdf' }));
          picklistFilename = `SAPAPA-Picklist-${chSlug}-${acc.count}Paket-${stamp}.pdf`;
        }

        channelPdfs.push({
          channel: chKey,
          label: chLabel,
          count: acc.count,
          totalPcs: acc.totalPcs,
          resiUrl,
          resiFilename,
          picklistUrl,
          picklistFilename,
        });
      }

      const finalPdfUrl = channelPdfs[0]?.resiUrl ?? null;
      const finalPdfFilename = channelPdfs[0]?.resiFilename ?? null;
      let popupBlocked = false;

      // Auto-buka tab Resi PDF pertama (dan tombol seluruh PDF Resi + Picklist per marketplace selalu tampil di panel atas!)
      if (channelPdfs.length === 1) {
        const winResi = window.open(channelPdfs[0].resiUrl, '_blank', 'noopener,noreferrer');
        if (!winResi) popupBlocked = true;
      } else if (channelPdfs.length > 1) {
        const winFirst = window.open(channelPdfs[0].resiUrl, '_blank', 'noopener,noreferrer');
        if (!winFirst) popupBlocked = true;
      }

      const shouldShowReport =
        channelPdfs.length > 0 ||
        mergedFailed.length > 0 ||
        mergedBlocked.length > 0 ||
        popupBlocked ||
        (remCountSum !== null && remCountSum > 0);

      if (anyOk) {
        setSelectedOrderNos(new Set());
        setReprintModal(null);
        if (shouldShowReport) {
          setPrintGuardReport({
            action,
            requestedCount: requestedTotal,
            failed: mergedFailed,
            blocked: mergedBlocked,
            remainingUnprinted: remCountSum,
            arrangedCount: totalArranged,
            mergedCount: totalMerged,
            pdfUrl: finalPdfUrl,
            pdfFilename: finalPdfFilename,
            channelPdfs,
            popupBlocked,
          });
        }

        if (mergedFailed.length > 0) {
          playNotifySound('warning');
          setToast({
            type: 'warning',
            text: `PERHATIAN: ${wantsPrint ? `${totalMerged} resi berhasil dicetak` : `${totalArranged} pesanan berhasil diatur`}, namun ${mergedFailed.length} pesanan GAGAL diproses! Cek daftar merah di bawah & klik "Coba Ulang".${popupBlocked ? ' (Popup diblokir browser — klik tombol Buka PDF di bawah!)' : ''}`,
          });
        } else if (popupBlocked) {
          playNotifySound('warning');
          setToast({
            type: 'warning',
            text: `${totalMerged} Resi + Picklist siap diunduh per marketplace, namun browser memblokir tab otomatis — klik tombol Buka PDF Resi & Picklist di panel bawah!`,
          });
        } else {
          playNotifySound('success');
          setToast({
            type: 'success',
            text: wantsPrint
              ? `Siap cetak! Dibuat PDF Resi & PDF Picklist terpisah untuk ${channelPdfs.map((c) => `${c.label} (${c.count} pkt)`).join(' + ')}${totalArranged > 0 ? ` · ${totalArranged} baru diatur pengiriman` : ''}${totalMarked ? ` · ${totalMarked} terkunci Sudah Diprint` : ''}. Klik tombol Buka PDF Picklist / Resi di panel bawah.`
              : `Atur Pengiriman selesai: ${totalArranged} paket berhasil dijadwalkan & nomor resi diperbarui.`,
          });
        }
        await reloadFresh();
      } else {
        playNotifySound('warning');
        if (mergedFailed.length > 0 || mergedBlocked.length > 0 || anyBlocked) {
          setPrintGuardReport({
            action,
            requestedCount: requestedTotal,
            failed: mergedFailed,
            blocked: mergedBlocked,
            remainingUnprinted: remCountSum,
            arrangedCount: totalArranged,
            mergedCount: 0,
            pdfUrl: null,
            pdfFilename: null,
          });
        }
        setToast({
          type: 'error',
          text:
            mergedFailed.length > 0
              ? `GAGAL (${mergedFailed.length} pesanan): ${mergedFailed[0].reason}`
              : errorMsgs.join(' | ') || 'Gagal memproses Fulfillment Marketplace.',
        });
        if (anyBlocked || mergedFailed.length > 0) await reloadFresh();
      }
    } catch (err) {
      playNotifySound('warning');
      setToast({
        type: 'error',
        text: `Terjadi kesalahan jaringan saat menghubungi API Fulfillment Marketplace${err instanceof Error ? `: ${err.message}` : '.'}`,
      });
    } finally {
      setBatchProgress(null);
      printInFlightRef.current = false;
      setShippingActionBusy(null);
    }
  }

  function handlePrintOrders(ordersToPrint: SellerOrderCard[]) {
    if (ordersToPrint.length === 0) return;

    // Validasi ketat anti-double-print juga pada Slip Internal
    const activeOrders = ordersToPrint.filter(
      (o) => o.stage !== 'dibatalkan' && o.stage !== 'retur'
    );
    if (activeOrders.length === 0) {
      setToast({
        type: 'error',
        text: 'BLOKIR DOUBLE PRINT: Pesanan berstatus Dibatalkan / Retur tidak dapat dicetak Slip Packing.',
      });
      return;
    }

    const unprintedSlip = activeOrders.filter((o) => !o.print_info?.is_printed);
    const alreadyPrintedSlip = activeOrders.filter((o) => o.print_info?.is_printed);
    let finalOrders = activeOrders;

    if (alreadyPrintedSlip.length > 0 && unprintedSlip.length > 0) {
      const okOnlyNew = window.confirm(
        `ANTI DOUBLE PRINT SLIP INTERNAL\n\nDari ${activeOrders.length} pesanan terpilih:\n• ${alreadyPrintedSlip.length} pesanan SUDAH PERNAH DIPRINT (akan dilewati otomatis)\n• ${unprintedSlip.length} pesanan BELUM DIPRINT\n\nLanjutkan cetak HANYA ${unprintedSlip.length} pesanan yang belum diprint?`
      );
      if (!okOnlyNew) return;
      finalOrders = unprintedSlip;
    } else if (alreadyPrintedSlip.length > 0 && unprintedSlip.length === 0) {
      const firstP = alreadyPrintedSlip[0];
      const okReprintSlip = window.confirm(
        `PERINGATAN ANTI DOUBLE PRINT!\n\n${alreadyPrintedSlip.length} pesanan ini SUDAH PERNAH DIPRINT sebelumnya (mis. #${firstP.order_no} oleh ${firstP.print_info?.printed_by || 'Tim Gudang'}, ${firstP.print_info?.print_count || 1}x).\n\nYakin ingin mencetak ulang Slip Internal?`
      );
      if (!okReprintSlip) return;
      finalOrders = alreadyPrintedSlip;
    }

    const w = window.open('', '_blank', 'width=820,height=920');
    if (!w) {
      setToast({
        type: 'error',
        text: 'Pop-up cetak diblokir browser! Izinkan pop-up untuk situs ini lalu klik Cetak Slip lagi.',
      });
      return;
    }

    const orderedList = sortResiBySku
      ? [...finalOrders].sort((a, b) => {
          const aMulti = a.items.length > 1 ? '1' : '0';
          const bMulti = b.items.length > 1 ? '1' : '0';
          const aKey = `${aMulti}|${(a.items[0]?.sku || 'ZZZ').toUpperCase()}|${a.order_no}`;
          const bKey = `${bMulti}|${(b.items[0]?.sku || 'ZZZ').toUpperCase()}|${b.order_no}`;
          return aKey.localeCompare(bKey, 'id', { numeric: true });
        })
      : finalOrders;

    const cardsHtml = orderedList
      .map((ord) => {
        const chLabel = (CHANNEL_STYLE[ord.channel]?.label || ord.channel.toUpperCase());
        const itemsRows = ord.items
          .map(
            (it, i) => `
          <tr>
            <td style="text-align:center">${i + 1}</td>
            <td><strong>${escapeHtml(it.sku)}</strong><br/><span style="color:#64748b;font-size:10px">${escapeHtml(it.product_name || '-')}</span></td>
            <td style="text-align:center;font-weight:800;font-size:14px">${it.qty}</td>
            ${
              canSeeProfit
                ? `<td style="text-align:right">${formatRupiah(it.unit_price)}</td>
            <td style="text-align:right;font-weight:700">${formatRupiah(it.unit_price * it.qty)}</td>`
                : ''
            }
          </tr>`
          )
          .join('');

        const feeSummaryRows = canSeeProfit
          ? (ord.fee_breakdown?.items ?? [])
              .map(
                (f) =>
                  `<span class="fee-tag">${escapeHtml(f.label)} ${f.pct}% (-${formatRupiah(f.amount)})</span>`
              )
              .join('')
          : '';

        return `
        <section class="slip">
          <div class="slip-hdr">
            <div>
              <div class="brand">SAPAPA.ID — SLIP PESANAN &amp; PACKING</div>
              <div class="meta">${escapeHtml(chLabel)} • <strong>${escapeHtml(ord.store_name)}</strong> • Tgl ${escapeHtml(ord.order_date)}</div>
            </div>
            <div style="text-align:right">
              <span class="badge ${ord.is_cod ? 'cod' : 'noncod'}">${ord.is_cod ? 'COD' : 'NON-COD'}</span>
              <span class="badge st">${escapeHtml(STAGE_PILL[ord.stage].label)}</span>
            </div>
          </div>

          <div class="info-grid">
            <div>
              <div class="lbl">No. Pesanan</div>
              <div class="val mono">#${escapeHtml(ord.order_no)}</div>
              <div class="lbl" style="margin-top:6px">Penerima</div>
              <div class="val">${escapeHtml(ord.customer_name)} ${ord.customer_phone ? `(${escapeHtml(ord.customer_phone)})` : ''}</div>
            </div>
            <div class="resi-box">
              <div class="lbl">Ekspedisi &amp; No. Resi</div>
              <div class="courier">${escapeHtml(ord.shipment?.courier || 'Menunggu Kurir')}</div>
              <div class="resi mono">${escapeHtml(getDisplayTrackingNo(ord.shipment?.tracking_no) || 'BELUM ADA RESI')}</div>
            </div>
          </div>

          <table>
            <thead>
              <tr><th style="width:28px">#</th><th>SKU &amp; Produk</th><th style="width:48px;text-align:center">Qty</th>${canSeeProfit ? '<th style="width:92px;text-align:right">Harga</th><th style="width:100px;text-align:right">Subtotal</th>' : ''}</tr>
            </thead>
            <tbody>${itemsRows || `<tr><td colspan="${canSeeProfit ? 5 : 3}">Total ${ord.total_qty} pcs</td></tr>`}</tbody>
          </table>

          <div class="foot-grid">
            <div class="notes">
              <div><strong>Catatan:</strong> ${escapeHtml(ord.notes || '-')}</div>
              ${feeSummaryRows ? `<div style="margin-top:6px">${feeSummaryRows}</div>` : ''}
            </div>
            <div class="totals">
              ${
                canSeeProfit
                  ? `<div><span>Harga Pesanan</span><strong>${formatRupiah(ord.gross_amount)}</strong></div>
              <div><span>Potongan (${ord.admin_fee_pct}%)</span><span>-${formatRupiah(ord.admin_fee)}</span></div>
              <div class="net"><span>Est. Dana Cair</span><strong>${formatRupiah(ord.net_amount)}</strong></div>`
                  : `<div class="net"><span>Total Item</span><strong>${ord.total_qty} pcs</strong></div>`
              }
            </div>
          </div>

          ${
            includeUnboxingNotice
              ? `<div class="unboxing-box">
            <div class="unboxing-hdr">${escapeHtml(unboxingTitle)}</div>
            <div class="unboxing-body">${escapeHtml(unboxingText)}</div>
          </div>`
              : ''
          }

          <div class="checkbar">
            <span>[ &nbsp; ] Cek Warna &amp; Size</span>
            <span>[ &nbsp; ] Cek Qty (${ord.total_qty} pcs)</span>
            <span>[ &nbsp; ] QC Jahitan</span>
            <span>[ &nbsp; ] Scan Resi</span>
            <span>Packer: ____________</span>
          </div>
        </section>`;
      })
      .join('');

    w.document.write(`<!doctype html><html><head><title>Print Pesanan SAPAPA (${ordersToPrint.length})</title>
      <style>
        *{box-sizing:border-box}
        body{font-family:system-ui,-apple-system,sans-serif;margin:0;padding:18px;color:#0f172a;background:#f8fafc;font-size:12px}
        .slip{background:#fff;border:1.5px solid #0f172a;border-radius:10px;padding:16px;margin-bottom:16px;page-break-inside:avoid}
        .slip-hdr{display:flex;justify-content:space-between;align-items:flex-start;border-bottom:1.5px solid #cbd5e1;padding-bottom:8px;margin-bottom:10px}
        .brand{font-weight:800;font-size:14px;letter-spacing:0.3px}
        .meta{font-size:11px;color:#475569;margin-top:2px}
        .badge{display:inline-block;padding:2px 8px;border-radius:999px;font-weight:700;font-size:10px;margin-left:4px}
        .badge.cod{background:#fef3c7;color:#92400e;border:1px solid #f59e0b}
        .badge.noncod{background:#eef2ff;color:#3730a3;border:1px solid #c7d2fe}
        .badge.st{background:#f1f5f9;color:#334155;border:1px solid #cbd5e1}
        .info-grid{display:grid;grid-template-columns:1.1fr 1fr;gap:12px;margin-bottom:10px}
        .lbl{font-size:10px;text-transform:uppercase;color:#64748b;font-weight:700}
        .val{font-size:12px;font-weight:700;color:#0f172a}
        .mono{font-family:ui-monospace,Consolas,monospace}
        .resi-box{background:#f8fafc;border:1px dashed #64748b;border-radius:8px;padding:8px 10px;text-align:right}
        .courier{font-size:12px;font-weight:800;color:#0f172a}
        .resi{font-size:15px;font-weight:900;letter-spacing:0.5px;margin-top:2px}
        table{width:100%;border-collapse:collapse;margin-top:6px}
        th{background:#f1f5f9;text-align:left;padding:6px 8px;font-size:10px;text-transform:uppercase;border-bottom:1px solid #cbd5e1}
        td{padding:6px 8px;border-bottom:1px solid #e2e8f0;vertical-align:top}
        .foot-grid{display:grid;grid-template-columns:1.4fr 1fr;gap:12px;margin-top:10px;align-items:start}
        .notes{font-size:11px;color:#475569}
        .fee-tag{display:inline-block;font-size:9px;padding:2px 5px;margin:2px 3px 0 0;border-radius:4px;background:#f1f5f9;color:#334155;border:1px solid #e2e8f0}
        .totals{background:#f8fafc;border:1px solid #e2e8f0;border-radius:8px;padding:8px 10px}
        .totals div{display:flex;justify-content:space-between;padding:2px 0;font-size:11px}
        .totals .net{border-top:1px solid #cbd5e1;margin-top:4px;padding-top:4px;font-size:12px;color:#047857}
        .unboxing-box{margin-top:10px;border:1.5px solid #0f172a;border-radius:6px;overflow:hidden}
        .unboxing-hdr{background:#0f172a;color:#fff;font-weight:800;font-size:10px;text-align:center;padding:4px 8px;letter-spacing:0.4px}
        .unboxing-body{padding:6px 10px;font-size:10.5px;line-height:1.4;color:#0f172a;text-align:center}
        .checkbar{margin-top:10px;padding-top:8px;border-top:1px dashed #cbd5e1;display:flex;justify-content:space-between;font-size:10px;font-weight:600;color:#334155;flex-wrap:wrap;gap:6px}
        @media print{body{background:#fff;padding:0}.slip{margin-bottom:12px}}
      </style></head><body>${cardsHtml}<script>window.print();</script></body></html>`);
    w.document.close();
    // Otomatis tandai pesanan yang dicetak Slip-nya sebagai Sudah Diprint & bersihkan centang agar tidak double print
    setSelectedOrderNos(new Set());
    void handleMarkPrintStatus(
      finalOrders.map((o) => o.order_no),
      'mark_printed',
      'slip',
      true
    );
  }

  async function handleExportExcel() {
    if (!data?.orders?.length) return;
    const XLSX = await import('xlsx');
    const rows = data.orders.map((o) => {
      const baseRow: Record<string, string | number> = {
        Tanggal: o.order_date,
        Channel: o.channel.toUpperCase(),
        Toko: o.store_name,
        No_Pesanan: o.order_no,
        Status: STAGE_PILL[o.stage].label,
        Status_Print: o.print_info?.is_printed ? 'Sudah Diprint' : 'Belum Diprint',
        Waktu_Print: o.print_info?.printed_at || '-',
        Pembeli: o.customer_name,
        Pembayaran: o.is_cod ? 'COD' : 'Non-COD',
        Kurir: o.shipment?.courier || '-',
        No_Resi: getDisplayTrackingNo(o.shipment?.tracking_no) || '-',
        Item_SKU: o.items.map((it) => `${it.qty}x ${it.sku}`).join(', '),
        Total_Qty: o.total_qty,
        Risiko_Pembeli: o.buyer_risk?.label || 'Normal',
      };
      if (!canSeeProfit) return baseRow;
      return {
        ...baseRow,
        Omzet_Pesanan_Rp: o.gross_amount,
        Sumber_Biaya: o.fee_breakdown.source === 'actual_settlement' ? 'Aktual Settlement' : 'Estimasi',
        Harga_Katalog_Rp: o.fee_breakdown.catalog_price,
        Diskon_Penjual_Rp: o.fee_breakdown.seller_discount,
        Subsidi_Platform_Rp: o.fee_breakdown.platform_discount,
        Komisi_Admin_Rp: o.fee_breakdown.platform_commission,
        Komisi_Dinamis_Rp: o.fee_breakdown.dynamic_commission,
        Biaya_Program_Rp: o.fee_breakdown.program_cashback_fee,
        Program_Ongkir_Rp: o.fee_breakdown.shipping_program_fee,
        Biaya_Proses_Rp: o.fee_breakdown.fixed_process_fee,
        Biaya_Ads_PerPesanan_Rp: o.ads_cost,
        Sumber_Ads: o.ads_source,
        Komisi_Affiliate_Rp: o.fee_breakdown.affiliate_commission,
        Total_Potongan_Rp: o.admin_fee,
        Potongan_Persen: o.admin_fee_pct,
        Dana_Cair_Rp: o.net_amount,
        HPP_Rp: o.total_hpp,
        Laba_Setelah_Ads_Rp: o.net_profit_after_ads,
        Margin_Setelah_Ads_Persen: o.margin_after_ads_pct,
      };
    });
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Pesanan Seller Center');
    XLSX.writeFile(wb, `SAPAPA-Pesanan-SellerCenter-${stage}.xlsx`);
  }

  function toggleSelectOrder(orderNo: string) {
    setSelectedOrderNos((prev) => {
      const next = new Set(prev);
      if (next.has(orderNo)) next.delete(orderNo);
      else next.add(orderNo);
      return next;
    });
  }

  function toggleSelectAllPage() {
    const pageNos = (data?.orders ?? []).map((o) => o.order_no);
    if (pageNos.length === 0) return;
    const allSelected = pageNos.every((no) => selectedOrderNos.has(no));
    setSelectedOrderNos((prev) => {
      const next = new Set(prev);
      if (allSelected) {
        pageNos.forEach((no) => next.delete(no));
      } else {
        pageNos.forEach((no) => next.add(no));
      }
      return next;
    });
  }

  const counts = data?.counts ?? {
    semua: 0,
    perlu_dikirim: 0,
    dikirim: 0,
    selesai: 0,
    retur: 0,
    dibatalkan: 0,
  };
  const printCounts = data?.print_counts ?? { all: 0, unprinted: 0, printed: 0 };
  const autoSyncScPrint = data?.auto_sync_sc_print ?? true;
  const subStatusCounts = data?.sub_status_counts ?? {
    all: 0,
    awaiting_shipment: 0,
    awaiting_collection: 0,
  };
  const contentCounts = data?.content_counts ?? { all: 0, single: 0, multi: 0 };
  const summary = data?.summary ?? {
    total_omzet: 0,
    total_admin_fee: 0,
    avg_fee_pct: 0,
    total_net_settlement: 0,
    total_hpp: 0,
    total_ads: 0,
    acos_pct: 0,
    roas: 0,
    est_profit: 0,
    net_profit_after_ads: 0,
    margin_after_ads_pct: 0,
    total_orders: 0,
  };
  const canSeeProfit = Boolean(data?.can_see_profit);
  const selectedOrdersOnPage = useMemo(
    () => (data?.orders ?? []).filter((o) => selectedOrderNos.has(o.order_no)),
    [data?.orders, selectedOrderNos]
  );
  const allOnPageSelected = useMemo(
    () =>
      (data?.orders?.length ?? 0) > 0 &&
      (data?.orders ?? []).every((o) => selectedOrderNos.has(o.order_no)),
    [data?.orders, selectedOrderNos]
  );

  return (
    <div className="space-y-5">
      {/* 5 KPI Seller Center Tenang — Owner: Profit/Margin/Ads | Tim Operasional: Status & Antrian Cetak */}
      {canSeeProfit ? (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
          <div className="bg-gradient-to-b from-white to-[#FAF8F4] rounded-2xl border border-[#E5E1D8] p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-500">Omzet Aktual ({summary.total_orders})</span>
              <span className="w-7 h-7 rounded-lg bg-[#F3F0EA] text-slate-700 flex items-center justify-center">
                <ShoppingBag className="w-3.5 h-3.5" />
              </span>
            </div>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              {formatRupiah(summary.total_omzet)}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              HPP {formatRupiah(summary.total_hpp)}
            </p>
          </div>

          <div className="bg-gradient-to-b from-white to-[#FAF8F4] rounded-2xl border border-[#E5E1D8] p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-500">Biaya Admin &amp; Program</span>
              <span className="w-7 h-7 rounded-lg bg-[#F3F0EA] text-slate-700 flex items-center justify-center">
                <Percent className="w-3.5 h-3.5" />
              </span>
            </div>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              -{formatRupiah(summary.total_admin_fee)}
            </p>
            <p className="mt-0.5 text-[11px] font-medium text-slate-500">
              Rata-rata {summary.avg_fee_pct}% dari omzet
            </p>
            {(summary.total_affiliate_fee ?? 0) > 0 && (
              <p className="mt-0.5 text-[10.5px] font-medium text-slate-600 tabular-nums">
                Termasuk Afiliasi -{formatRupiah(summary.total_affiliate_fee ?? 0)} (
                {summary.avg_affiliate_pct ?? 0}%)
              </p>
            )}
          </div>

          <div className="bg-gradient-to-b from-white to-[#FAF8F4] rounded-2xl border border-[#E5E1D8] p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-500">Dana Cair Bersih</span>
              <span className="w-7 h-7 rounded-lg bg-[#F3F0EA] text-slate-700 flex items-center justify-center">
                <Wallet className="w-3.5 h-3.5" />
              </span>
            </div>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              {formatRupiah(summary.total_net_settlement)}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Masuk saldo setelah potongan
            </p>
          </div>

          <div className="bg-gradient-to-b from-white to-[#FAF8F4] rounded-2xl border border-[#E5E1D8] p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-500">Biaya Iklan / Ads</span>
              <span className="w-7 h-7 rounded-lg bg-[#F3F0EA] text-slate-700 flex items-center justify-center">
                <Megaphone className="w-3.5 h-3.5" />
              </span>
            </div>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              -{formatRupiah(summary.total_ads)}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              ACOS {summary.acos_pct}% · ROAS {summary.roas}x
            </p>
          </div>

          <div className="bg-gradient-to-br from-[#23211E] via-[#181715] to-[#11100F] text-[#FAF9F6] rounded-2xl p-4 shadow-sm border border-white/10">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-stone-300">Laba Bersih Riil</span>
              <span className="w-7 h-7 rounded-lg bg-white/10 text-stone-100 flex items-center justify-center">
                <TrendingUp className="w-3.5 h-3.5" />
              </span>
            </div>
            <p className="mt-1.5 text-xl font-bold tabular-nums text-white">
              {formatRupiah(summary.net_profit_after_ads)}
            </p>
            <p className="mt-0.5 text-[11px] text-stone-300 font-medium">
              Margin Riil: {summary.margin_after_ads_pct ?? 0}% (Cair − HPP − Ads)
            </p>
          </div>
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
          <div className="bg-gradient-to-b from-white to-[#FAF8F4] rounded-2xl border border-[#E5E1D8] p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-500">Total Pesanan</span>
              <span className="w-7 h-7 rounded-lg bg-[#F3F0EA] text-slate-700 flex items-center justify-center">
                <ShoppingBag className="w-3.5 h-3.5" />
              </span>
            </div>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              {counts.semua.toLocaleString('id-ID')}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              Sudah Print: {printCounts.printed.toLocaleString('id-ID')} · Belum:{' '}
              {printCounts.unprinted.toLocaleString('id-ID')}
            </p>
          </div>

          <div className="bg-gradient-to-br from-[#23211E] via-[#181715] to-[#11100F] text-[#FAF9F6] rounded-2xl p-4 shadow-sm border border-white/10">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-stone-300">Perlu Dikirim</span>
              <span className="w-7 h-7 rounded-lg bg-white/10 text-stone-100 flex items-center justify-center">
                <Clock className="w-3.5 h-3.5" />
              </span>
            </div>
            <p className="mt-1.5 text-xl font-bold tabular-nums text-white">
              {counts.perlu_dikirim.toLocaleString('id-ID')} paket
            </p>
            <p className="mt-0.5 text-[11px] text-stone-300 font-medium tabular-nums">
              Belum Print: {printCounts.unprinted} · Siap Pickup: {subStatusCounts.awaiting_collection}
            </p>
          </div>

          <div className="bg-gradient-to-b from-white to-[#FAF8F4] rounded-2xl border border-[#E5E1D8] p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-500">Sedang Dikirim</span>
              <span className="w-7 h-7 rounded-lg bg-[#F3F0EA] text-slate-700 flex items-center justify-center">
                <Truck className="w-3.5 h-3.5" />
              </span>
            </div>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              {counts.dikirim.toLocaleString('id-ID')} paket
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              Di jalan: {(data?.in_transit_summary?.dikirim.total_pcs ?? 0).toLocaleString('id-ID')} pcs
            </p>
          </div>

          <div className="bg-gradient-to-b from-white to-[#FAF8F4] rounded-2xl border border-[#E5E1D8] p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-500">Pesanan Selesai</span>
              <span className="w-7 h-7 rounded-lg bg-[#F3F0EA] text-slate-700 flex items-center justify-center">
                <CheckCircle2 className="w-3.5 h-3.5" />
              </span>
            </div>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              {counts.selesai.toLocaleString('id-ID')}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500">
              Diterima pembeli &amp; selesai
            </p>
          </div>

          <div className="bg-gradient-to-b from-white to-[#FAF8F4] rounded-2xl border border-[#E5E1D8] p-4 shadow-xs">
            <div className="flex items-center justify-between">
              <span className="text-[11px] font-semibold text-slate-500">Retur &amp; Dibatalkan</span>
              <span className="w-7 h-7 rounded-lg bg-[#F3F0EA] text-slate-700 flex items-center justify-center">
                <RotateCcw className="w-3.5 h-3.5" />
              </span>
            </div>
            <p className="mt-1.5 text-xl font-bold text-slate-900 tabular-nums">
              {(counts.retur + counts.dibatalkan).toLocaleString('id-ID')}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
              Retur: {counts.retur} · Batal: {counts.dibatalkan}
            </p>
          </div>
        </div>
      )}

      {/* PANEL MONITORING RINCI (RINGKAS 1 BARIS BY DEFAULT AGAR PESANAN LANGSUNG TERLIHAT!) */}
      {data?.in_transit_summary && (
        <div className="space-y-3">
          <div className="bg-white rounded-2xl border border-slate-200/90 px-4 py-2.5 shadow-xs flex flex-wrap items-center justify-between gap-3 text-xs">
            <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5">
              <button
                type="button"
                onClick={() => {
                  setStage('dikirim');
                  setPage(1);
                }}
                className="inline-flex items-center gap-1.5 hover:text-sky-700"
              >
                <Navigation className="w-3.5 h-3.5 text-sky-600" />
                <span className="text-slate-500 font-medium">Di Jalan:</span>
                {canSeeProfit ? (
                  <>
                    <strong className="text-slate-900 tabular-nums">
                      {formatRupiah(data.in_transit_summary.dikirim.omzet)}
                    </strong>
                    <span className="text-[11px] text-sky-700 font-semibold">
                      ({data.in_transit_summary.dikirim.count} pkt)
                    </span>
                  </>
                ) : (
                  <>
                    <strong className="text-slate-900 tabular-nums">
                      {data.in_transit_summary.dikirim.count.toLocaleString('id-ID')} pkt
                    </strong>
                    <span className="text-[11px] text-sky-700 font-semibold">
                      ({data.in_transit_summary.dikirim.total_pcs.toLocaleString('id-ID')} pcs)
                    </span>
                  </>
                )}
              </button>

              <button
                type="button"
                onClick={() => {
                  setStage('perlu_dikirim');
                  setPage(1);
                }}
                className="inline-flex items-center gap-1.5 hover:text-amber-700"
              >
                <Clock className="w-3.5 h-3.5 text-amber-600" />
                <span className="text-slate-500 font-medium">Siap Kirim:</span>
                {canSeeProfit ? (
                  <>
                    <strong className="text-slate-900 tabular-nums">
                      {formatRupiah(data.in_transit_summary.perlu_dikirim.omzet)}
                    </strong>
                    <span className="text-[11px] text-amber-700 font-semibold">
                      ({data.in_transit_summary.perlu_dikirim.count} pkt)
                    </span>
                  </>
                ) : (
                  <>
                    <strong className="text-slate-900 tabular-nums">
                      {data.in_transit_summary.perlu_dikirim.count.toLocaleString('id-ID')} pkt
                    </strong>
                    <span className="text-[11px] text-amber-700 font-semibold">
                      ({data.in_transit_summary.perlu_dikirim.total_pcs.toLocaleString('id-ID')} pcs)
                    </span>
                  </>
                )}
              </button>

              {onOpenReturns && (
                <button
                  type="button"
                  onClick={onOpenReturns}
                  className="inline-flex items-center gap-1.5 hover:underline"
                  title="Mencakup pengajuan retur pada order selesai + batal RTS yang belum discan fisik di kantor"
                >
                  <RotateCcw className="w-3.5 h-3.5 text-rose-600" />
                  <span className="text-slate-500 font-medium">Antrian Fisik Retur/RTS:</span>
                  <strong className="text-rose-700 tabular-nums">
                    {data.return_validation_summary?.need_physical_scan ?? 0} Merah
                  </strong>
                </button>
              )}
            </div>

            <button
              type="button"
              onClick={() => setShowMonitoringDetails((v) => !v)}
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-xl bg-slate-100 hover:bg-slate-200 text-slate-700 text-[11px] font-bold shrink-0"
            >
              {showMonitoringDetails ? (
                <>
                  Ringkas Monitoring <ChevronUp className="w-3.5 h-3.5" />
                </>
              ) : (
                <>
                  Detail COD, Kurir &amp; Retur <ChevronDown className="w-3.5 h-3.5" />
                </>
              )}
            </button>
          </div>

          {showMonitoringDetails && (
        <div className="grid grid-cols-1 xl:grid-cols-12 gap-3.5">
          {/* Paket / Omzet Sedang di Perjalanan (Dikirim) */}
          <div className="xl:col-span-5 bg-white rounded-2xl border border-sky-200/90 p-4 shadow-xs space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-sky-700">
                  <Navigation className="w-3.5 h-3.5" />
                  {canSeeProfit
                    ? 'Omzet Sedang di Perjalanan (Dikirim)'
                    : 'Paket Sedang di Perjalanan (Dikirim)'}
                </div>
                <p className="mt-1 text-2xl font-black text-slate-900 tabular-nums">
                  {canSeeProfit
                    ? formatRupiah(data.in_transit_summary.dikirim.omzet)
                    : `${data.in_transit_summary.dikirim.count.toLocaleString('id-ID')} paket`}
                </p>
                <p className="text-xs text-slate-600 mt-0.5">
                  {canSeeProfit ? (
                    <>
                      <strong>{data.in_transit_summary.dikirim.count.toLocaleString('id-ID')} paket</strong>{' '}
                      ({data.in_transit_summary.dikirim.total_pcs.toLocaleString('id-ID')} pcs) • Est. Cair{' '}
                      <strong className="text-indigo-700">
                        {formatRupiah(data.in_transit_summary.dikirim.est_net_cair)}
                      </strong>{' '}
                      • Est. Laba{' '}
                      <strong className="text-emerald-700">
                        {formatRupiah(data.in_transit_summary.dikirim.est_profit_after_ads)}
                      </strong>
                    </>
                  ) : (
                    <>
                      Total{' '}
                      <strong>
                        {data.in_transit_summary.dikirim.total_pcs.toLocaleString('id-ID')} pcs
                      </strong>{' '}
                      sedang dalam pengiriman ekspedisi
                    </>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStage('dikirim');
                  setPage(1);
                }}
                className="px-2.5 py-1 rounded-lg bg-sky-50 hover:bg-sky-100 text-sky-800 text-[11px] font-bold shrink-0"
              >
                Lihat Paket
              </button>
            </div>

            <div className="grid grid-cols-2 gap-2 text-[11px] pt-2 border-t border-slate-100">
              <div className="p-2 rounded-xl bg-amber-50/70 border border-amber-200/70">
                <span className="text-amber-800 font-bold block">COD di Jalan</span>
                <span className="font-black text-slate-900 text-xs tabular-nums">
                  {canSeeProfit
                    ? formatRupiah(data.in_transit_summary.dikirim.cod_omzet)
                    : `${data.in_transit_summary.dikirim.cod_count.toLocaleString('id-ID')} paket`}
                </span>
                <span className="text-[10px] text-amber-800 block">
                  {canSeeProfit
                    ? `${data.in_transit_summary.dikirim.cod_count} paket (pantau gagal kirim)`
                    : 'Pantau potensi gagal kirim'}
                </span>
              </div>
              <div className="p-2 rounded-xl bg-indigo-50/70 border border-indigo-200/70">
                <span className="text-indigo-800 font-bold block">Non-COD di Jalan</span>
                <span className="font-black text-slate-900 text-xs tabular-nums">
                  {canSeeProfit
                    ? formatRupiah(data.in_transit_summary.dikirim.non_cod_omzet)
                    : `${data.in_transit_summary.dikirim.non_cod_count.toLocaleString('id-ID')} paket`}
                </span>
                <span className="text-[10px] text-indigo-700 block">
                  {canSeeProfit
                    ? `${data.in_transit_summary.dikirim.non_cod_count} paket (sudah lunas)`
                    : 'Pembayaran sudah lunas'}
                </span>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] font-semibold">
              <span className="text-slate-500">Usia di Jalan:</span>
              <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                0–2 hr: {data.in_transit_summary.dikirim.age_0_2d}
              </span>
              <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200">
                3–5 hr: {data.in_transit_summary.dikirim.age_3_5d}
              </span>
              <span
                className={`px-2 py-0.5 rounded-full border ${
                  data.in_transit_summary.dikirim.age_over_5d > 0
                    ? 'bg-rose-100 text-rose-800 border-rose-300 font-bold'
                    : 'bg-slate-50 text-slate-500 border-slate-200'
                }`}
              >
                &gt;5 hr Rawan: {data.in_transit_summary.dikirim.age_over_5d}
              </span>
            </div>
          </div>

          {/* Paket / Omzet Perlu Dikirim + Breakdown Per Ekspedisi */}
          <div className="xl:col-span-4 bg-white rounded-2xl border border-slate-200/90 p-4 shadow-xs space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-amber-700">
                  <Clock className="w-3.5 h-3.5" />
                  Siap Kirim (Perlu Dikirim)
                </div>
                <p className="mt-1 text-xl font-black text-slate-900 tabular-nums">
                  {canSeeProfit
                    ? formatRupiah(data.in_transit_summary.perlu_dikirim.omzet)
                    : `${data.in_transit_summary.perlu_dikirim.count.toLocaleString('id-ID')} paket`}
                </p>
                <p className="text-xs text-slate-600 mt-0.5">
                  {canSeeProfit ? (
                    <>
                      <strong>{data.in_transit_summary.perlu_dikirim.count} paket</strong> (
                      {data.in_transit_summary.perlu_dikirim.total_pcs} pcs) • Total Berlangsung:{' '}
                      <strong className="text-indigo-700">
                        {formatRupiah(data.in_transit_summary.total_berlangsung_omzet)}
                      </strong>
                    </>
                  ) : (
                    <>
                      <strong>
                        {data.in_transit_summary.perlu_dikirim.total_pcs.toLocaleString('id-ID')} pcs
                      </strong>{' '}
                      • Total Berlangsung:{' '}
                      <strong className="text-indigo-700">
                        {(
                          data.in_transit_summary.perlu_dikirim.count +
                          data.in_transit_summary.dikirim.count
                        ).toLocaleString('id-ID')}{' '}
                        paket
                      </strong>
                    </>
                  )}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setStage('perlu_dikirim');
                  setPage(1);
                }}
                className="px-2.5 py-1 rounded-lg bg-amber-50 hover:bg-amber-100 text-amber-800 text-[11px] font-bold shrink-0"
              >
                Proses
              </button>
            </div>

            <div className="pt-2 border-t border-slate-100 space-y-1.5">
              <div className="text-[10.5px] font-bold uppercase text-slate-400">
                {canSeeProfit
                  ? 'Omzet di Jalan Per Ekspedisi (Klik Filter)'
                  : 'Paket di Jalan Per Ekspedisi (Klik Filter)'}
              </div>
              {data.in_transit_summary.dikirim.by_courier.length === 0 ? (
                <p className="text-xs text-slate-400">Belum ada paket sedang dikirim.</p>
              ) : (
                <div className="space-y-1 max-h-24 overflow-y-auto pr-1">
                  {data.in_transit_summary.dikirim.by_courier.slice(0, 5).map((c) => (
                    <button
                      key={c.courier}
                      type="button"
                      onClick={() => {
                        setStage('dikirim');
                        setCourier(c.courier);
                        setPage(1);
                      }}
                      className="w-full flex items-center justify-between text-xs px-2 py-1 rounded-lg hover:bg-slate-50 transition-colors"
                    >
                      <span className="font-semibold text-slate-700 truncate">
                        {c.courier}
                        {canSeeProfit && (
                          <>
                            {' '}
                            <span className="text-[10px] text-slate-400">({c.count} pkt)</span>
                          </>
                        )}
                      </span>
                      <span className="font-bold text-slate-900 tabular-nums">
                        {canSeeProfit
                          ? formatRupiah(c.omzet)
                          : `${c.count.toLocaleString('id-ID')} pkt · ${c.pcs.toLocaleString('id-ID')} pcs`}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Alert Validasi Fisik Retur / Batal / Gagal Kirim */}
          <div className="xl:col-span-3 bg-gradient-to-br from-orange-50 to-rose-50/70 rounded-2xl border border-orange-200 p-4 shadow-xs flex flex-col justify-between gap-3">
            <div>
              <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-orange-800">
                <RotateCcw className="w-3.5 h-3.5" />
                Validasi Fisik Retur &amp; Gagal
              </div>
              <p className="mt-1 text-2xl font-black text-rose-700 tabular-nums">
                {data.return_validation_summary?.need_physical_scan ?? 0}{' '}
                <span className="text-xs font-bold text-rose-700">paket belum scan</span>
              </p>
              <div className="mt-1.5 space-y-0.5 text-[11px] text-slate-700">
                <div>
                  • Total Retur/RTS Tercatat:{' '}
                  <strong>{data.return_validation_summary?.total_returns ?? 0}</strong> (
                  {data.return_validation_summary?.rts_cancelled_count ?? 0} Batal/RTS)
                </div>
                <div>
                  • Sudah Scan (Siap Restock):{' '}
                  <strong className="text-indigo-700">
                    {data.return_validation_summary?.scanned_need_restock ?? 0}
                  </strong>{' '}
                  • Restock Selesai:{' '}
                  <strong className="text-emerald-700">
                    {data.return_validation_summary?.validated_restock ?? 0}
                  </strong>
                </div>
                {canSeeProfit && (
                  <div>
                    • Nilai Barang Retur Pending:{' '}
                    <strong className="text-rose-700">
                      {formatRupiah(data.return_validation_summary?.total_refund_at_risk ?? 0)}
                    </strong>
                  </div>
                )}
              </div>
            </div>
            <div className="flex flex-wrap gap-1.5">
              <button
                type="button"
                onClick={() => handleSyncApi('returns')}
                disabled={syncingAction !== null}
                className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-[11px] font-bold disabled:opacity-60"
              >
                <RefreshCw className={`w-3 h-3 ${syncingAction === 'returns' ? 'animate-spin' : ''}`} />
                {syncingAction === 'returns' ? 'Sync...' : 'Sync Retur'}
              </button>
              {onOpenReturns && (
                <button
                  type="button"
                  onClick={onOpenReturns}
                  className="flex-1 inline-flex items-center justify-center gap-1 px-2.5 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold"
                >
                  <ScanBarcode className="w-3 h-3" />
                  Validasi Fisik
                </button>
              )}
            </div>
          </div>
        </div>
          )}
        </div>
      )}

      {/* Tab Status Horizontal ala Seller Center + Pemilih Periode Cepat */}
      <div className="relative bg-white rounded-2xl border border-slate-200/80 shadow-xs overflow-hidden">
        {/* Garis progres 2px ultra-halus saat background refresh (tanpa meredupkan/mengosongkan tabel) */}
        {loading && data && (
          <div className="absolute top-0 inset-x-0 h-[2.5px] bg-[#EFECE4] overflow-hidden z-10 pointer-events-none">
            <div className="h-full w-1/3 bg-[#1C1B19] sapapa-top-loader" />
          </div>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-200 bg-slate-50/70 px-2 pt-2">
          <div className="flex overflow-x-auto gap-1">
            {STAGE_TABS.map((t) => {
              const Icon = t.icon;
              const active = stage === t.key;
              const count = counts[t.key] ?? 0;
              return (
                <button
                  key={t.key}
                  type="button"
                  onMouseEnter={() =>
                    !active && scheduleViewPrefetch({ stage: t.key, page: 1 })
                  }
                  onMouseLeave={cancelViewPrefetch}
                  onClick={() => {
                    setStage(t.key);
                    if (t.key !== 'perlu_dikirim' && t.key !== 'semua') {
                      setSubStatus('all');
                    }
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

          <div className="flex items-center gap-1.5 pb-1.5 pr-1 shrink-0">
            <div className="inline-flex items-center rounded-xl border border-[#E2DDD3] bg-white p-0.5 shadow-2xs">
              {PERIOD_OPTIONS.map((p) => {
                const isAct = period === p.key;
                return (
                  <button
                    key={p.key}
                    type="button"
                    title={p.hint}
                    onMouseEnter={() =>
                      !isAct && scheduleViewPrefetch({ period: p.key, page: 1 })
                    }
                    onMouseLeave={cancelViewPrefetch}
                    onClick={() => {
                      setPeriod(p.key);
                      setPage(1);
                    }}
                    className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                      isAct
                        ? 'bg-[#1C1B19] text-[#FAF9F6] shadow-2xs'
                        : 'text-[#524F48] hover:text-[#1C1B19] hover:bg-[#F4F1EA]'
                    }`}
                  >
                    {p.label}
                  </button>
                );
              })}
            </div>
            {loading && data && (
              <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-stone-100 text-stone-600 text-[10.5px] font-semibold">
                <RefreshCw className="w-3 h-3 animate-spin" />
                Memuat
              </span>
            )}
          </div>
        </div>

        {/* Filter & Action Toolbar — Persis TikTok Seller Center Kelola Pesanan */}
        <div className="p-4 border-b border-[#EAE6DD] bg-gradient-to-b from-white to-[#FAF9F6] space-y-3">
          {/* Baris 1: Status Label (Belum Diprint / Sudah Diprint) + Sub-Status + Urutkan + Mode Tampilan */}
          <div className="flex flex-wrap items-center justify-between gap-2.5">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[11px] font-semibold text-[#6B675E] mr-1">
                Status Label:
              </span>
              {[
                { key: 'all' as const, label: 'Semua', count: printCounts.all },
                { key: 'unprinted' as const, label: 'Belum Diprint', count: printCounts.unprinted },
                { key: 'printed' as const, label: 'Sudah Diprint', count: printCounts.printed },
              ].map((opt) => {
                const active = printStatus === opt.key;
                return (
                  <button
                    key={opt.key}
                    type="button"
                    onMouseEnter={() =>
                      !active && scheduleViewPrefetch({ print_status: opt.key, page: 1 })
                    }
                    onMouseLeave={cancelViewPrefetch}
                    onClick={() => {
                      setPrintStatus(opt.key);
                      setPage(1);
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                      active
                        ? 'bg-[#1C1B19] text-[#FAF9F6] border-[#1C1B19] shadow-2xs'
                        : 'bg-white text-[#3F3C37] border-[#E2DDD3] hover:bg-[#F4F1EA]'
                    }`}
                  >
                    {opt.key === 'unprinted' && (
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          active ? 'bg-amber-300' : opt.count > 0 ? 'bg-amber-500' : 'bg-slate-300'
                        }`}
                      />
                    )}
                    {opt.key === 'printed' && (
                      <CheckCircle2
                        className={`w-3.5 h-3.5 ${active ? 'text-emerald-300' : 'text-emerald-600'}`}
                      />
                    )}
                    <span>{opt.label}</span>
                    <span
                      className={`px-1.5 py-0.2 rounded-full text-[10.5px] font-bold tabular-nums ${
                        active ? 'bg-white/15 text-white' : 'bg-[#F3F0EA] text-[#524F48]'
                      }`}
                    >
                      {opt.count.toLocaleString('id-ID')}
                    </span>
                  </button>
                );
              })}

              {(stage === 'perlu_dikirim' || stage === 'semua') && subStatusCounts.all > 0 && (
                <>
                  <span className="h-4 w-px bg-[#E2DDD3] mx-1 hidden sm:inline-block" />
                  {[
                    {
                      key: 'awaiting_shipment' as const,
                      label: 'Menunggu Pengiriman',
                      count: subStatusCounts.awaiting_shipment,
                    },
                    {
                      key: 'awaiting_collection' as const,
                      label: 'Siap Pickup (Ada Resi)',
                      count: subStatusCounts.awaiting_collection,
                    },
                  ].map((opt) => {
                    const active = subStatus === opt.key;
                    return (
                      <button
                        key={opt.key}
                        type="button"
                        onClick={() => {
                          setSubStatus(active ? 'all' : opt.key);
                          setPage(1);
                        }}
                        className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11.5px] font-semibold border transition-colors ${
                          active
                            ? 'bg-[#2C2A26] text-white border-[#2C2A26]'
                            : 'bg-[#FAF9F6] text-[#524F48] border-[#E5E1D8] hover:bg-[#F3F0EA]'
                        }`}
                      >
                        <span>{opt.label}</span>
                        <span
                          className={`tabular-nums font-bold ${
                            active ? 'text-stone-200' : 'text-[#1C1B19]'
                          }`}
                        >
                          ({opt.count.toLocaleString('id-ID')})
                        </span>
                      </button>
                    );
                  })}
                  {canWrite && (
                    <button
                      type="button"
                      disabled={markingPrintBusy}
                      onClick={() => handleToggleAutoSyncScPrint(!autoSyncScPrint)}
                      className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold transition-colors disabled:opacity-50 ${
                        autoSyncScPrint
                          ? 'border-emerald-200 bg-emerald-50/70 hover:bg-emerald-100/80 text-emerald-900'
                          : 'border-[#E2DDD3] bg-[#FAF9F6] hover:bg-[#F3F0EA] text-[#524F48]'
                      }`}
                      title="Saat AKTIF, pesanan Siap Pickup yang diatur langsung di web TikTok Seller Center otomatis ditandai Sudah Diprint agar angka selalu sinkron & bebas double print (pesanan dari tombol Atur Saja / Reset Print tetap terjaga di Belum Diprint)."
                    >
                      <span
                        className={`w-1.5 h-1.5 rounded-full ${
                          autoSyncScPrint ? 'bg-emerald-500' : 'bg-stone-400'
                        }`}
                      />
                      Auto-Sync Print SC: {autoSyncScPrint ? 'ON' : 'OFF'}
                    </button>
                  )}
                  {canWrite &&
                    subStatusCounts.awaiting_collection > printCounts.printed &&
                    printCounts.unprinted > 0 && (
                      <button
                        type="button"
                        disabled={markingPrintBusy}
                        onClick={handleSyncBaselineReadyPickupPrinted}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-amber-200 bg-amber-50/80 hover:bg-amber-100 text-amber-900 text-[11px] font-semibold transition-colors disabled:opacity-50"
                        title="Tandai sekaligus semua pesanan Siap Pickup (yang sudah punya resi) sebagai Sudah Diprint agar sinkron dengan resi yang terlanjur dicetak di Seller Center"
                      >
                        <PrinterCheck className="w-3.5 h-3.5" />
                        Samakan &quot;Siap Pickup&quot; = Sudah Print
                      </button>
                    )}
                </>
              )}
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[#E2DDD3] bg-white text-xs text-[#3F3C37]">
                <ArrowUpDown className="w-3.5 h-3.5 text-[#7D786E]" />
                <select
                  value={sortMode}
                  onChange={(e) => {
                    setSortMode(e.target.value as typeof sortMode);
                    setPage(1);
                  }}
                  aria-label="Urutkan pesanan"
                  className="bg-transparent text-xs font-semibold text-[#1C1B19] focus:outline-none cursor-pointer"
                >
                  <option value="newest">Urut: Terbaru</option>
                  <option value="oldest">Urut: Terlama (Prioritas)</option>
                  <option value="sku">Urut: SKU / Produk A–Z</option>
                  {canSeeProfit && (
                    <option value="amount_desc">Urut: Nominal Tertinggi</option>
                  )}
                </select>
              </div>

              <div className="inline-flex rounded-xl border border-[#E2DDD3] bg-[#F4F1EA] p-0.5">
                <button
                  type="button"
                  onClick={() => setViewMode('table')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                    viewMode === 'table'
                      ? 'bg-[#1C1B19] text-[#FAF9F6] shadow-2xs'
                      : 'text-[#524F48] hover:text-[#1C1B19]'
                  }`}
                  title="Tampilan Tabel Ringkas ala TikTok Seller Center"
                >
                  <LayoutList className="w-3.5 h-3.5" />
                  Tabel
                </button>
                <button
                  type="button"
                  onClick={() => setViewMode('cards')}
                  className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-[11px] font-semibold transition-colors ${
                    viewMode === 'cards'
                      ? 'bg-[#1C1B19] text-[#FAF9F6] shadow-2xs'
                      : 'text-[#524F48] hover:text-[#1C1B19]'
                  }`}
                  title="Tampilan Kartu Rinci"
                >
                  <LayoutGrid className="w-3.5 h-3.5" />
                  Kartu
                </button>
              </div>
            </div>
          </div>

          {/* Baris 2: Pencarian + Filter Channel/Kurir/Konten/Pembayaran + Sync & Ekspor */}
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2 flex-1">
              <div className="relative flex-1 min-w-[210px] max-w-sm">
                <Search className="w-4 h-4 text-[#858076] absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={search}
                  onChange={(e) => setSearch(e.target.value)}
                  placeholder="Cari No. Pesanan, No. Resi, Pembeli, SKU…"
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-[#E2DDD3] bg-white focus:border-[#1C1B19] text-xs sm:text-sm"
                />
              </div>

              <select
                value={channel}
                onChange={(e) => {
                  setChannel(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-[#E2DDD3] bg-white text-xs font-medium text-[#2D2A26]"
              >
                <option value="all">Semua Channel</option>
                <option value="tiktok">TikTok Shop</option>
                <option value="shopee">Shopee</option>
                <option value="lazada">Lazada</option>
                <option value="reseller">Offline / Reseller</option>
              </select>

              <select
                value={courier}
                onChange={(e) => {
                  setCourier(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-[#E2DDD3] bg-white text-xs font-medium text-[#2D2A26]"
              >
                <option value="all">Semua Kurir</option>
                {(data?.couriers ?? []).map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>

              <select
                value={contentFilter}
                onChange={(e) => {
                  setContentFilter(e.target.value as typeof contentFilter);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-[#E2DDD3] bg-white text-xs font-medium text-[#2D2A26]"
              >
                <option value="all">Konten Pesanan ({contentCounts.all})</option>
                <option value="single">1 Produk ({contentCounts.single})</option>
                <option value="multi">Multi-Produk / &gt;1 pcs ({contentCounts.multi})</option>
              </select>

              <select
                value={payment}
                onChange={(e) => {
                  setPayment(e.target.value);
                  setPage(1);
                }}
                className="px-3 py-2 rounded-xl border border-[#E2DDD3] bg-white text-xs font-medium text-[#2D2A26]"
              >
                <option value="all">COD &amp; Non-COD</option>
                <option value="cod">Hanya COD</option>
                <option value="non_cod">Hanya Non-COD</option>
              </select>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={() => handleSyncApi('orders')}
                disabled={syncingAction !== null}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gradient-to-b from-[#282623] to-[#151413] hover:from-[#34322E] hover:to-[#1E1D1B] text-[#FAF9F6] text-xs font-semibold shadow-xs disabled:opacity-60 transition-colors"
              >
                <Sparkles className={`w-3.5 h-3.5 ${syncingAction === 'orders' ? 'animate-spin' : ''}`} />
                {syncingAction === 'orders' ? 'Menarik Order…' : 'Sync Order API'}
              </button>
              {canSeeProfit && (
                <button
                  type="button"
                  onClick={() => handleSyncApi('finance')}
                  disabled={syncingAction !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E2DDD3] bg-white hover:bg-[#F3F0EA] text-slate-700 text-xs font-semibold disabled:opacity-60"
                  title="Tarik rincian potongan aktual & GMV Max Ads dari TikTok Finance API"
                >
                  <Percent className={`w-3.5 h-3.5 text-slate-500 ${syncingAction === 'finance' ? 'animate-spin' : ''}`} />
                  {syncingAction === 'finance' ? 'Sync Biaya…' : 'Sync Biaya & Ads'}
                </button>
              )}
              <button
                type="button"
                onClick={() => handleSyncApi('returns')}
                disabled={syncingAction !== null}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E2DDD3] bg-white hover:bg-[#F3F0EA] text-slate-700 text-xs font-semibold disabled:opacity-60"
                title="Tarik paket Retur, Refund & Gagal Kirim/Batal untuk validasi fisik kantor"
              >
                <RotateCcw className={`w-3.5 h-3.5 text-slate-500 ${syncingAction === 'returns' ? 'animate-spin' : ''}`} />
                {syncingAction === 'returns' ? 'Sync Retur…' : 'Sync Retur & Gagal'}
              </button>
              <button
                type="button"
                onClick={() => setShowPrintHistoryModal(true)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#DDD7CB] bg-[#F4F1EA] hover:bg-[#EAE5DA] text-[#1C1B19] text-xs font-semibold transition-colors"
                title="Lihat riwayat Atur Pengiriman, Print Resi Massal, Cetak Ulang & Log Per Pesanan"
              >
                <History className="w-3.5 h-3.5 text-[#524F48]" />
                Riwayat Print
              </button>
              <button
                type="button"
                onClick={handleExportExcel}
                disabled={!data?.orders?.length}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E2DDD3] bg-white hover:bg-[#F3F0EA] text-slate-700 text-xs font-semibold disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                Excel
              </button>
              <button
                type="button"
                onClick={() => reloadFresh()}
                disabled={loading}
                className="p-2 rounded-xl border border-[#E2DDD3] bg-white hover:bg-[#F3F0EA] text-slate-600"
                title="Muat ulang daftar pesanan"
              >
                <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
              </button>
            </div>
          </div>

          {/* Bulk Selection & Print Pesanan Bar */}
          {(data?.orders?.length ?? 0) > 0 && (
            <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
              <label className="inline-flex items-center gap-2 font-semibold text-slate-700 cursor-pointer select-none">
                <input
                  type="checkbox"
                  checked={allOnPageSelected}
                  onChange={toggleSelectAllPage}
                  className="w-4 h-4 rounded border-slate-300 text-indigo-600"
                />
                <span>
                  Pilih Semua di Halaman Ini ({selectedOrdersOnPage.length} dipilih)
                </span>
              </label>

              <div className="flex flex-wrap items-center gap-2">
                {selectedOrdersOnPage.length > 0 && (
                  <>
                    <button
                      type="button"
                      disabled={markingPrintBusy}
                      onClick={() =>
                        handleMarkPrintStatus(
                          selectedOrdersOnPage.map((o) => o.order_no),
                          'mark_printed',
                          'manual'
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-emerald-200 bg-emerald-50 hover:bg-emerald-100 text-emerald-900 text-[11px] font-semibold disabled:opacity-50"
                    >
                      <PrinterCheck className="w-3.5 h-3.5" />
                      Tandai Sudah Print ({selectedOrdersOnPage.length})
                    </button>
                    <button
                      type="button"
                      disabled={markingPrintBusy}
                      onClick={() =>
                        handleMarkPrintStatus(
                          selectedOrdersOnPage.map((o) => o.order_no),
                          'mark_unprinted'
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-[#DDD7CB] bg-white hover:bg-[#F4F1EA] text-[#524F48] text-[11px] font-semibold disabled:opacity-50"
                    >
                      Reset Belum Print
                    </button>
                  </>
                )}
                <label
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[#DDD7CB] bg-[#F4F1EA] text-[11px] font-semibold text-[#2D2A26] cursor-pointer select-none"
                  title="Otomatis urutkan halaman resi per Barang/Warna/SKU + buat file PDF Picklist A4 terpisah per marketplace"
                >
                  <input
                    type="checkbox"
                    checked={sortResiBySku}
                    onChange={(e) => {
                      setSortResiBySku(e.target.checked);
                      setIncludePicklistCover(e.target.checked);
                    }}
                    className="w-3.5 h-3.5 rounded border-[#BDB7AC] text-[#1C1B19]"
                  />
                  <span>Urut SKU/Warna + PDF Picklist Terpisah</span>
                </label>
                <label
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[#DDD7CB] bg-[#F4F1EA] text-[11px] font-semibold text-[#2D2A26] cursor-pointer select-none"
                  title="Tambahkan kotak teks WAJIB VIDEO UNBOXING di bagian ruang kosong bawah Label Resi A6 & Slip Internal"
                >
                  <input
                    type="checkbox"
                    checked={includeUnboxingNotice}
                    onChange={(e) => {
                      const nextVal = e.target.checked;
                      setIncludeUnboxingNotice(nextVal);
                      saveCustomResiPrefs({
                        enabled: nextVal,
                        title: unboxingTitle,
                        text: unboxingText,
                      });
                    }}
                    className="w-3.5 h-3.5 rounded border-[#BDB7AC] text-[#1C1B19]"
                  />
                  <span>Teks Wajib Video Unboxing</span>
                </label>
                <button
                  type="button"
                  onClick={() => setShowCustomResiModal((v) => !v)}
                  className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold transition-colors ${
                    showCustomResiModal
                      ? 'bg-[#1C1B19] text-[#FAF9F6] border-[#1C1B19]'
                      : 'border-[#DDD7CB] bg-white hover:bg-[#F4F1EA] text-[#524F48]'
                  }`}
                  title="Ubah kalimat Custom Resi (Wajib Video Unboxing) yang dicetak di bagian kosong bawah label"
                >
                  Edit Teks Resi
                </button>
                <select
                  value={handoverMethod}
                  onChange={(e) =>
                    setHandoverMethod(e.target.value === 'DROP_OFF' ? 'DROP_OFF' : 'PICKUP')
                  }
                  className="px-2.5 py-1.5 rounded-xl border border-[#E2DDD3] bg-white text-[11px] font-semibold text-[#2D2A26]"
                  title="Metode serah terima paket saat Atur Pengiriman Massal ke Marketplace (TikTok & Shopee)"
                >
                  <option value="PICKUP">Serah Terima: Pickup</option>
                  <option value="DROP_OFF">Serah Terima: Drop-Off</option>
                </select>
                <select
                  value={labelDocType}
                  onChange={(e) =>
                    setLabelDocType(
                      e.target.value === 'SHIPPING_LABEL_AND_PACKING_SLIP'
                        ? 'SHIPPING_LABEL_AND_PACKING_SLIP'
                        : 'SHIPPING_LABEL'
                    )
                  }
                  className="px-2.5 py-1.5 rounded-xl border border-[#E2DDD3] bg-white text-[11px] font-semibold text-[#2D2A26]"
                  title="Format Label Resmi Thermal Marketplace (TikTok & Shopee)"
                >
                  <option value="SHIPPING_LABEL">Label Resi A6 (100×150mm)</option>
                  <option value="SHIPPING_LABEL_AND_PACKING_SLIP">Resi + Packing Slip A6</option>
                </select>
                <select
                  value={massBatchLimit}
                  onChange={(e) => {
                    const v = Number(e.target.value);
                    const next = Number.isFinite(v) && v >= 0 ? v : 200;
                    setMassBatchLimit(next);
                    try {
                      localStorage.setItem('sapapa_mass_batch_limit_v1', String(next));
                    } catch {
                      // ignore storage errors
                    }
                  }}
                  className="px-2.5 py-1.5 rounded-xl border border-[#E2DDD3] bg-white text-[11px] font-semibold text-[#2D2A26]"
                  title="Jumlah maksimal pesanan saat klik Cetak Massal otomatis (otomatis dibagi per 35 & digabung menjadi 1 PDF utuh per marketplace — bisa hingga 500, 1.000, atau Semua Tanpa Batas!)"
                >
                  <option value={50}>Batch: 50 Resi</option>
                  <option value={100}>Batch: 100 Resi</option>
                  <option value={200}>Batch: 200 Resi</option>
                  <option value={300}>Batch: 300 Resi</option>
                  <option value={500}>Batch: 500 Resi</option>
                  <option value={1000}>Batch: 1.000 Resi</option>
                  <option value={0}>Batch: Semua (Tanpa Batas)</option>
                </select>
                {(() => {
                  const selectedMp = selectedOrdersOnPage.filter(
                    (o) => o.channel === 'tiktok' || o.channel === 'shopee'
                  );
                  const selectedMpUnprinted = selectedMp.filter(
                    (o) => !o.print_info?.is_printed && o.stage !== 'dibatalkan' && o.stage !== 'retur'
                  );
                  const allSelectedAlreadyPrinted =
                    selectedMp.length > 0 && selectedMpUnprinted.length === 0;
                  return (
                    <button
                      type="button"
                      disabled={shippingActionBusy !== null}
                      onClick={() => {
                        if (selectedOrdersOnPage.length > 0) {
                          handleTikTokFulfillmentAction('arrange_and_print', selectedOrdersOnPage);
                        } else {
                          handleTikTokFulfillmentAction('arrange_and_print', [], {
                            autoSelectUnprintedBatch: true,
                            batchLimit: massBatchLimit,
                          });
                        }
                      }}
                      className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl text-xs font-semibold shadow-xs disabled:opacity-60 transition-colors ${
                        allSelectedAlreadyPrinted
                          ? 'bg-amber-600 hover:bg-amber-700 text-white'
                          : 'bg-gradient-to-b from-[#282623] to-[#151413] hover:from-[#34322E] hover:to-[#1E1D1B] text-[#FAF9F6]'
                      }`}
                      title="1-Klik Massal (TikTok & Shopee): bisa 50, 200, 500, 1.000, hingga Semua Tanpa Batas! Otomatis dipecah per 35 paket agar aman & digabung menjadi 1 file PDF utuh per marketplace."
                    >
                      <Printer className="w-3.5 h-3.5" />
                      {shippingActionBusy === 'arrange_and_print' || shippingActionBusy === 'print'
                        ? batchProgress
                          ? batchProgress.isUnlimited
                            ? `Gelombang ${batchProgress.currentWave} · ${batchProgress.channelLabel} (${batchProgress.processedSoFar} resi)...`
                            : `Gelombang ${batchProgress.currentWave}/${batchProgress.totalWaves} (${batchProgress.processedSoFar}/${batchProgress.targetTotal})...`
                          : 'Atur Pengiriman & Gabung PDF...'
                        : selectedOrdersOnPage.length > 0
                          ? allSelectedAlreadyPrinted
                            ? `Cetak Ulang Terkontrol (${selectedMp.length})`
                            : `Atur Pengiriman & Print Resi (${selectedMpUnprinted.length})`
                          : massBatchLimit === 0
                            ? 'Atur Pengiriman & Print Semua'
                            : `Atur Pengiriman & Print Massal (Max ${massBatchLimit})`}
                    </button>
                  );
                })()}
                {canWrite &&
                  (stage === 'perlu_dikirim' || stage === 'semua') &&
                  subStatusCounts.awaiting_shipment > 0 && (
                    <button
                      type="button"
                      disabled={shippingActionBusy !== null}
                      onClick={() => {
                        if (selectedOrdersOnPage.length > 0) {
                          handleTikTokFulfillmentAction('arrange_shipment', selectedOrdersOnPage);
                        } else {
                          handleTikTokFulfillmentAction('arrange_shipment', [], {
                            autoSelectUnprintedBatch: true,
                            batchLimit: massBatchLimit,
                          });
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-[#D8D2C6] bg-[#F5F3EE] hover:bg-[#EAE5DB] text-slate-700 text-[11px] font-semibold disabled:opacity-60"
                      title="Hanya Request Pickup/Drop-Off tanpa mencetak PDF resi sekarang"
                    >
                      <Truck className="w-3.5 h-3.5 text-slate-600" />
                      {shippingActionBusy === 'arrange' ? 'Mengatur...' : 'Atur Saja'}
                    </button>
                  )}
                {canSeeProfit && (
                  <button
                    type="button"
                    onClick={() => {
                      const next = !expandAllDetails;
                      setExpandAllDetails(next);
                      if (!next) setExpandedDetailIds(new Set());
                    }}
                    className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold transition-colors ${
                      expandAllDetails
                        ? 'bg-[#1C1B19] text-white border-[#1C1B19]'
                        : 'bg-white text-slate-700 border-[#E2DDD3] hover:bg-[#F3F0EA]'
                    }`}
                  >
                    <ReceiptText className="w-3.5 h-3.5" />
                    {expandAllDetails ? 'Ringkas Detail Biaya' : 'Buka Semua Detail Penyelesaian'}
                  </button>
                )}
                <button
                  type="button"
                  onClick={() =>
                    handlePrintOrders(
                      selectedOrdersOnPage.length > 0
                        ? selectedOrdersOnPage
                        : (data?.orders ?? []).slice(0, 10)
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#E2DDD3] bg-white hover:bg-[#F3F0EA] text-slate-700 text-xs font-semibold"
                >
                  <Printer className="w-3.5 h-3.5 text-slate-500" />
                  {selectedOrdersOnPage.length > 0
                    ? `Slip Internal (${selectedOrdersOnPage.length})`
                    : `Slip Internal (10)`}
                </button>
              </div>
            </div>
          )}
        </div>

        {showCustomResiModal && (
          <div className="mx-4 mt-3 p-4 rounded-2xl border border-[#DDD7CB] bg-gradient-to-b from-white to-[#FAF8F4] space-y-3 text-xs">
            <div className="flex items-center justify-between gap-2">
              <div>
                <p className="font-bold text-[#1C1B19]">
                  Custom Teks Resi — Kotak Wajib Video Unboxing
                </p>
                <p className="text-[11px] text-[#6B675E]">
                  Dicetak otomatis di area kosong bagian bawah Label Resi Resmi A6 (J&amp;T, GTL, dll) &amp; Slip Internal tanpa menutupi barcode.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowCustomResiModal(false)}
                className="px-2.5 py-1 rounded-lg border border-[#DDD7CB] bg-white text-[11px] font-semibold text-[#524F48] hover:bg-[#F4F1EA]"
              >
                Tutup
              </button>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-12 gap-3">
              <div className="md:col-span-4">
                <label className="block text-[10.5px] font-semibold text-[#524F48] mb-1">
                  Judul Banner Hitam
                </label>
                <input
                  value={unboxingTitle}
                  maxLength={64}
                  onChange={(e) => {
                    const val = e.target.value;
                    setUnboxingTitle(val);
                    saveCustomResiPrefs({
                      enabled: includeUnboxingNotice,
                      title: val,
                      text: unboxingText,
                    });
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-[#DDD7CB] bg-white text-xs font-semibold text-[#1C1B19]"
                />
              </div>
              <div className="md:col-span-8">
                <label className="block text-[10.5px] font-semibold text-[#524F48] mb-1">
                  Isi Pesan di Ruang Kosong Resi
                </label>
                <textarea
                  rows={2}
                  value={unboxingText}
                  maxLength={320}
                  onChange={(e) => {
                    const val = e.target.value;
                    setUnboxingText(val);
                    saveCustomResiPrefs({
                      enabled: includeUnboxingNotice,
                      title: unboxingTitle,
                      text: val,
                    });
                  }}
                  className="w-full px-3 py-2 rounded-xl border border-[#DDD7CB] bg-white text-xs text-[#1C1B19]"
                />
              </div>
            </div>
            <div className="flex items-center justify-between pt-1">
              <span className="text-[10.5px] text-[#7D786E]">
                Otomatis tersimpan di browser perangkat ini · Mode Thermal Hitam-Putih tajam
              </span>
              <button
                type="button"
                onClick={() => {
                  const defT = 'PERHATIAN — WAJIB VIDEO UNBOXING';
                  const defB =
                    'Rekam VIDEO UNBOXING utuh tanpa jeda/edit dari awal buka paket hingga label resi & isi terlihat jelas. Komplain kekurangan/kerusakan tanpa video unboxing tidak dapat diproses. Terima kasih — SAPAPA.ID';
                  setUnboxingTitle(defT);
                  setUnboxingText(defB);
                  setIncludeUnboxingNotice(true);
                  saveCustomResiPrefs({ enabled: true, title: defT, text: defB });
                }}
                className="text-[11px] font-semibold text-[#524F48] hover:text-[#1C1B19] underline"
              >
                Reset ke Default
              </button>
            </div>
          </div>
        )}

        {batchProgress && (
          <div className="mx-4 mt-3 px-4 py-3 rounded-2xl border border-[#DDD7CB] bg-[#FAF9F6] text-xs space-y-2">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 font-bold text-[#1C1B19]">
                <RefreshCw className="w-4 h-4 animate-spin text-[#1C1B19]" />
                <span>
                  Memproses Gelombang {batchProgress.currentWave}/{batchProgress.totalWaves} ({batchProgress.channelLabel}) — otomatis digabung menjadi 1 PDF utuh…
                </span>
              </div>
              <div className="flex items-center gap-2 text-[11px] font-semibold tabular-nums">
                <span className="text-emerald-700">
                  Selesai: {batchProgress.processedSoFar}/{batchProgress.targetTotal}
                </span>
                {batchProgress.failedSoFar > 0 && (
                  <span className="px-2 py-0.5 rounded-full bg-rose-100 text-rose-800">
                    Gagal: {batchProgress.failedSoFar}
                  </span>
                )}
              </div>
            </div>
            <div className="w-full h-1.5 rounded-full bg-[#EAE5DB] overflow-hidden">
              <div
                className="h-full bg-[#1C1B19] transition-all duration-300"
                style={{
                  width: `${Math.min(100, Math.max(8, Math.round((batchProgress.currentWave / Math.max(1, batchProgress.totalWaves)) * 100)))}%`,
                }}
              />
            </div>
          </div>
        )}

        {toast && (
          <div
            className={`mx-4 mt-4 px-3.5 py-2.5 rounded-xl border text-xs font-semibold flex items-center justify-between gap-3 ${
              toast.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : toast.type === 'warning'
                  ? 'bg-amber-50 border-amber-300 text-amber-950'
                  : 'bg-rose-50 border-rose-300 text-rose-900'
            }`}
          >
            <div className="flex items-center gap-2">
              {toast.type === 'warning' || toast.type === 'error' ? (
                <AlertTriangle className="w-4 h-4 shrink-0" />
              ) : (
                <CheckCircle2 className="w-4 h-4 shrink-0" />
              )}
              <span>{toast.text}</span>
            </div>
            <button
              type="button"
              onClick={() => setToast(null)}
              className="text-current opacity-60 hover:opacity-100 ml-3 shrink-0"
            >
              ×
            </button>
          </div>
        )}

        {/* Laporan Hasil Atur Pesanan & Cetak Resi (Gagal Print/Atur + Anti-Double-Print + Buka PDF + Retry 1-Klik) */}
        {printGuardReport && (
          <div
            className={`mx-4 mt-3 rounded-2xl border p-4 text-xs space-y-3 ${
              printGuardReport.failed.length > 0
                ? 'border-rose-300 bg-rose-50/40'
                : 'border-[#DDD7CB] bg-[#FAF9F6]'
            }`}
          >
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                {printGuardReport.failed.length > 0 ? (
                  <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                ) : printGuardReport.blocked.length > 0 ? (
                  <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
                ) : (
                  <ShieldCheck className="w-4 h-4 text-emerald-700 shrink-0" />
                )}
                <span className="font-bold text-[#1C1B19]">
                  Laporan Atur Pesanan &amp; Cetak Resi
                  {printGuardReport.mergedCount > 0
                    ? ` · ${printGuardReport.mergedCount} resi tercetak`
                    : ''}
                  {printGuardReport.arrangedCount > 0
                    ? ` · ${printGuardReport.arrangedCount} diatur pengiriman`
                    : ''}
                  {printGuardReport.failed.length > 0
                    ? ` · ${printGuardReport.failed.length} GAGAL`
                    : ''}
                  {printGuardReport.blocked.length > 0
                    ? ` · ${printGuardReport.blocked.length} diblokir`
                    : ''}
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                {(!printGuardReport.channelPdfs || printGuardReport.channelPdfs.length === 0) &&
                  printGuardReport.pdfUrl &&
                  printGuardReport.mergedCount > 0 && (
                    <>
                      <a
                        href={printGuardReport.pdfUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold"
                      >
                        <ExternalLink className="w-3.5 h-3.5" />
                        Buka PDF ({printGuardReport.mergedCount} Resi)
                      </a>
                      <a
                        href={printGuardReport.pdfUrl}
                        download={printGuardReport.pdfFilename || 'SAPAPA-Resi.pdf'}
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-[#DDD7CB] bg-white hover:bg-[#F4F1EA] text-[#1C1B19] text-[11px] font-semibold"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Download PDF
                      </a>
                    </>
                  )}
                {printGuardReport.remainingUnprinted !== null &&
                  printGuardReport.remainingUnprinted > 0 && (
                    <button
                      type="button"
                      disabled={shippingActionBusy !== null}
                      onClick={() =>
                        handleTikTokFulfillmentAction('arrange_and_print', [], {
                          autoSelectUnprintedBatch: true,
                          batchLimit: massBatchLimit,
                        })
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#1C1B19] hover:bg-[#312F2B] text-[#FAF9F6] text-[11px] font-bold disabled:opacity-60"
                    >
                      <Printer className="w-3.5 h-3.5" />
                      Lanjut Batch Berikutnya (Sisa {printGuardReport.remainingUnprinted})
                    </button>
                  )}
                <button
                  type="button"
                  onClick={() => setPrintGuardReport(null)}
                  className="px-2 py-1 rounded-lg border border-[#DDD7CB] bg-white text-[11px] font-semibold text-[#524F48] hover:bg-[#F4F1EA]"
                >
                  Tutup
                </button>
              </div>
            </div>

            {/* 2 File PDF Terpisah per Marketplace: PDF Resi A6 + PDF Picklist A4 */}
            {printGuardReport.channelPdfs && printGuardReport.channelPdfs.length > 0 && (
              <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                {printGuardReport.channelPdfs.map((cp) => (
                  <div
                    key={cp.channel}
                    className="rounded-xl border border-[#DDD7CB] bg-white p-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5"
                  >
                    <div className="flex items-center gap-2">
                      <span
                        className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase ${
                          cp.channel === 'shopee'
                            ? 'bg-orange-500 text-white'
                            : 'bg-slate-900 text-white'
                        }`}
                      >
                        {cp.label}
                      </span>
                      <div className="text-[11.5px] font-bold text-[#1C1B19] tabular-nums">
                        {cp.count} paket
                        {cp.totalPcs > 0 ? ` · ${cp.totalPcs} pcs` : ''}
                      </div>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <a
                        href={cp.resiUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold"
                      >
                        <Printer className="w-3.5 h-3.5" />
                        PDF Resi ({cp.count})
                      </a>
                      <a
                        href={cp.resiUrl}
                        download={cp.resiFilename}
                        title={`Download ${cp.resiFilename}`}
                        className="inline-flex items-center p-1.5 rounded-lg border border-[#DDD7CB] bg-[#FAF9F6] hover:bg-[#EFECE4] text-[#1C1B19]"
                      >
                        <Download className="w-3.5 h-3.5" />
                      </a>
                      {cp.picklistUrl && (
                        <>
                          <a
                            href={cp.picklistUrl}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-[#1C1B19] hover:bg-[#32302C] text-[#FAF9F6] text-[11px] font-bold"
                          >
                            <FileSpreadsheet className="w-3.5 h-3.5" />
                            PDF Picklist
                          </a>
                          <a
                            href={cp.picklistUrl}
                            download={cp.picklistFilename || `SAPAPA-Picklist-${cp.channel}.pdf`}
                            title={`Download ${cp.picklistFilename || 'Picklist PDF'}`}
                            className="inline-flex items-center p-1.5 rounded-lg border border-[#DDD7CB] bg-[#FAF9F6] hover:bg-[#EFECE4] text-[#1C1B19]"
                          >
                            <Download className="w-3.5 h-3.5" />
                          </a>
                        </>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            )}

            {printGuardReport.failed.length > 0 && (
              <div className="rounded-xl border border-rose-300 bg-white overflow-hidden">
                <div className="px-3 py-2 bg-rose-100/80 border-b border-rose-200 flex flex-wrap items-center justify-between gap-2">
                  <span className="font-bold text-rose-950 text-[11.5px]">
                    Pesanan Gagal Atur Pengiriman / Gagal Cetak Resi ({printGuardReport.failed.length})
                  </span>
                  <div className="flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => {
                        const txt = printGuardReport.failed
                          .map((f) => `[${f.channel.toUpperCase()}] #${f.order_no} (${f.stage === 'arrange' ? 'Gagal Atur' : 'Gagal Print'}): ${f.reason}`)
                          .join('\n');
                        handleCopy('failed-list', txt);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-rose-300 bg-white hover:bg-rose-50 text-rose-900 text-[10.5px] font-semibold"
                    >
                      {copiedId === 'failed-list' ? <Check className="w-3 h-3" /> : <Copy className="w-3 h-3" />}
                      {copiedId === 'failed-list' ? 'Tersalin' : 'Salin Daftar Gagal'}
                    </button>
                    <button
                      type="button"
                      disabled={shippingActionBusy !== null}
                      onClick={() => {
                        const retryOrders = printGuardReport.failed.map((f) => ({
                          order_no: f.order_no,
                          channel: f.channel,
                          stage: 'perlu_dikirim' as const,
                          print_info: undefined,
                        }));
                        handleTikTokFulfillmentAction(printGuardReport.action, retryOrders);
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-[10.5px] font-bold disabled:opacity-60"
                    >
                      <RefreshCw className="w-3 h-3" />
                      Coba Ulang {printGuardReport.failed.length} Pesanan Gagal
                    </button>
                  </div>
                </div>
                <div className="max-h-48 overflow-y-auto divide-y divide-rose-100">
                  {printGuardReport.failed.map((f, idx) => (
                    <div
                      key={`${f.order_no}-${idx}`}
                      className="px-3 py-2 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                    >
                      <div className="flex items-center gap-1.5 shrink-0">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold uppercase ${
                            f.channel === 'shopee'
                              ? 'bg-orange-500 text-white'
                              : 'bg-slate-900 text-white'
                          }`}
                        >
                          {f.channel === 'shopee' ? 'Shopee' : 'TikTok'}
                        </span>
                        <span className="px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 text-[9.5px] font-bold">
                          {f.stage === 'arrange' ? 'Gagal Atur' : 'Gagal Print'}
                        </span>
                        <button
                          type="button"
                          onClick={() => handleCopy(`fail-${f.order_no}`, f.order_no)}
                          className="font-mono font-bold text-rose-950 hover:underline inline-flex items-center gap-1"
                          title="Salin nomor pesanan"
                        >
                          #{f.order_no}
                          {copiedId === `fail-${f.order_no}` ? (
                            <Check className="w-3 h-3 text-emerald-600" />
                          ) : (
                            <Copy className="w-3 h-3 opacity-40" />
                          )}
                        </button>
                      </div>
                      <span className="text-rose-900 flex-1 min-w-[200px]">{f.reason}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {printGuardReport.blocked.length > 0 && (
              <div className="max-h-36 overflow-y-auto rounded-xl border border-amber-200 bg-amber-50/70 divide-y divide-amber-200/60">
                {printGuardReport.blocked.slice(0, 15).map((b, idx) => (
                  <div
                    key={`${b.order_no}-${idx}`}
                    className="px-3 py-1.5 flex flex-wrap items-center justify-between gap-2 text-[11px]"
                  >
                    <span className="font-mono font-bold text-amber-950">#{b.order_no}</span>
                    <span className="text-amber-900 flex-1">{b.reason}</span>
                  </div>
                ))}
                {printGuardReport.blocked.length > 15 && (
                  <div className="px-3 py-1 text-[10.5px] font-semibold text-amber-800">
                    +{printGuardReport.blocked.length - 15} pesanan lainnya juga dilindungi dari double print.
                  </div>
                )}
              </div>
            )}
          </div>
        )}

        {/* Daftar Antrean Paket Retur / Batal / Gagal Kirim Menunggu Validasi Fisik (tampil di tab Retur & Dibatalkan) */}
        {(stage === 'retur' || stage === 'dibatalkan') &&
          (data?.pending_physical_returns?.length ?? 0) > 0 && (
            <div className="mx-4 mt-4 rounded-2xl border border-orange-200 bg-orange-50/70 overflow-hidden">
              <div className="px-4 py-3 bg-orange-100/70 border-b border-orange-200 flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-orange-700 shrink-0" />
                  <span className="text-xs font-bold text-orange-950">
                    Antrean Paket Retur &amp; Batal/Gagal Kirim Menunggu Validasi Scan Fisik Kantor (
                    {data?.return_validation_summary?.need_physical_scan ?? 0} paket)
                  </span>
                </div>
                {onOpenReturns && (
                  <button
                    type="button"
                    onClick={onOpenReturns}
                    className="px-3 py-1 rounded-lg bg-orange-600 hover:bg-orange-700 text-white text-[11px] font-bold"
                  >
                    Buka Menu Validasi Fisik &amp; Restock →
                  </button>
                )}
              </div>
              <div className="max-h-72 overflow-y-auto divide-y divide-orange-200/60 bg-white">
                {(data?.pending_physical_returns ?? []).slice(0, 20).map((ret) => (
                  <div
                    key={ret.id}
                    className="px-4 py-2.5 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs hover:bg-orange-50/40"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span
                          className={`px-1.5 py-0.5 rounded text-[10px] font-black uppercase ${
                            ret.return_kind === 'batal_gagal_kirim'
                              ? 'bg-rose-100 text-rose-800'
                              : 'bg-orange-100 text-orange-800'
                          }`}
                        >
                          {ret.return_kind === 'batal_gagal_kirim' ? 'BATAL / RTS' : 'RETUR PEMBELI'}
                        </span>
                        <span className="font-mono font-bold text-slate-900">#{ret.order_no}</span>
                        <span className="text-slate-400">•</span>
                        <span className="font-semibold text-slate-700">{ret.buyer_username}</span>
                        <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 border border-rose-200 text-[10px] font-bold">
                          Belum Scan Fisik
                        </span>
                      </div>
                      <div className="text-[11px] text-slate-600">
                        <strong>{ret.item_summary}</strong> • Alasan: {ret.reason}
                      </div>
                    </div>
                    <div className="sm:text-right shrink-0 space-y-0.5">
                      <div className="font-mono text-[11px] font-bold text-indigo-700">
                        {ret.courier}: {ret.return_tracking_no || ret.original_tracking_no || 'Menunggu Resi Retur'}
                      </div>
                      {canSeeProfit && (
                        <div className="text-[11px] text-slate-500">
                          Nilai: <strong className="text-rose-700">{formatRupiah(ret.refund_amount)}</strong>
                        </div>
                      )}
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

        {/* Daftar Pesanan — Default: Tabel Seller Center Ringkas (Persis TikTok) | Toggle: Kartu Rinci */}
        <div className={viewMode === 'table' ? 'p-0' : 'p-4 space-y-3'}>
          {loading && !data ? (
            <div className="py-16 text-center text-sm text-slate-500">
              Memuat daftar pesanan Seller Center…
            </div>
          ) : !data?.orders?.length ? (
            <div className="py-16 text-center space-y-2">
              <Package className="w-10 h-10 text-slate-300 mx-auto" />
              <p className="text-sm font-semibold text-slate-700">
                Belum ada pesanan pada filter ini
              </p>
              <p className="text-xs text-slate-500">
                Ubah filter Status Label / Kurir atau klik <strong>Sync Order API</strong> untuk menarik pesanan terbaru.
              </p>
            </div>
          ) : viewMode === 'table' ? (
            <div className="overflow-x-auto">
              <div className="px-4 py-2 bg-[#FAF9F6] border-b border-[#EFECE4] flex items-center justify-between text-[11px] text-[#6B675E]">
                <span>
                  Menampilkan <strong className="text-[#1C1B19]">{data.total.toLocaleString('id-ID')}</strong> pesanan ditemukan
                  {printStatus === 'unprinted'
                    ? ' · Filter: Belum Diprint'
                    : printStatus === 'printed'
                      ? ' · Filter: Sudah Diprint'
                      : ''}
                </span>
                <span className="hidden sm:inline">
                  {canSeeProfit ? (
                    <>
                      Klik <strong>Detail Biaya</strong> untuk melihat rincian potongan &amp; margin bersih per pesanan
                    </>
                  ) : (
                    <>
                      Gunakan <strong>Resi A6</strong> / <strong>✓ Print</strong> untuk melacak status cetak label pesanan
                    </>
                  )}
                </span>
              </div>
              <table className="w-full text-left border-collapse min-w-[980px]">
                <thead>
                  <tr className="bg-[#FAF9F6] border-b border-[#E5E1D8] text-[11px] font-semibold text-[#6B675E]">
                    <th className="py-3 pl-4 pr-2 w-9">
                      <input
                        type="checkbox"
                        checked={allOnPageSelected}
                        onChange={toggleSelectAllPage}
                        aria-label="Pilih semua pesanan"
                        className="w-4 h-4 rounded border-[#CFC9BC] text-[#1C1B19] cursor-pointer"
                      />
                    </th>
                    <th className="py-3 px-2.5">Pesanan</th>
                    <th className="py-3 px-2.5">Pembeli</th>
                    <th className="py-3 px-2.5">Produk</th>
                    <th className="py-3 px-2.5">Status Pesanan &amp; Label</th>
                    <th className="py-3 px-2.5">Metode Pengiriman</th>
                    <th className="py-3 px-2.5 text-right">
                      {canSeeProfit ? 'Total & Margin' : 'Qty & Bayar'}
                    </th>
                    <th className="py-3 pl-2.5 pr-4 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#EFECE4] text-xs bg-white">
                  {data.orders.map((ord) => {
                    const chStyle = CHANNEL_STYLE[ord.channel] || {
                      label: ord.channel.toUpperCase(),
                      cls: 'bg-slate-700 text-white',
                    };
                    const stPill = STAGE_PILL[ord.stage];
                    const trackNo = getDisplayTrackingNo(ord.shipment?.tracking_no);
                    const trackUrl =
                      trackNo && ord.shipment?.courier
                        ? getCourierTrackingUrl(ord.shipment.courier, trackNo)
                        : null;
                    const isBusy = updatingOrder === ord.order_no;
                    const isSelected = selectedOrderNos.has(ord.order_no);
                    const fb = ord.fee_breakdown;
                    const isPrinted = Boolean(ord.print_info?.is_printed);
                    const isExpanded = expandAllDetails || expandedDetailIds.has(ord.id);
                    const printedTimeShort = formatJamID(ord.print_info?.printed_at);
                    const createdTimeShort = formatJamID(ord.created_at);
                    const stageLabelText =
                      ord.stage === 'perlu_dikirim'
                        ? ord.sub_status === 'awaiting_collection'
                          ? 'Siap Pickup'
                          : 'Menunggu Pengiriman'
                        : stPill.label;

                    return [
                      <tr
                        key={ord.id}
                        className={`cv-row align-top transition-colors ${
                          isSelected ? 'bg-[#F6F3EC]' : 'hover:bg-[#FAF9F6]'
                        }`}
                      >
                        <td className="py-3.5 pl-4 pr-2">
                          <input
                            type="checkbox"
                            checked={isSelected}
                            onChange={() => toggleSelectOrder(ord.order_no)}
                            aria-label={`Pilih pesanan ${ord.order_no}`}
                            className="w-4 h-4 rounded border-[#CFC9BC] text-[#1C1B19] cursor-pointer mt-0.5"
                          />
                        </td>

                        {/* Kolom 1: Pesanan */}
                        <td className="py-3.5 px-2.5 whitespace-nowrap">
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleCopy(`ord-${ord.id}`, ord.order_no)}
                              className="inline-flex items-center gap-1 font-mono font-bold text-[#1C1B19] hover:underline"
                              title="Salin Nomor Pesanan"
                            >
                              <span>{ord.order_no}</span>
                              {copiedId === `ord-${ord.id}` ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3 text-[#9C968B]" />
                              )}
                            </button>
                          </div>
                          <div className="text-[11px] text-[#7D786E] mt-0.5 tabular-nums">
                            {formatTanggalID(ord.order_date)}
                            {createdTimeShort ? ` ${createdTimeShort}` : ''}
                          </div>
                          <div className="flex items-center gap-1 mt-1.5">
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold tracking-wide ${chStyle.cls}`}
                            >
                              {chStyle.label}
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[9.5px] font-bold border ${
                                ord.is_cod
                                  ? 'bg-amber-50 text-amber-800 border-amber-200'
                                  : 'bg-[#F4F1EA] text-[#524F48] border-[#E5E1D8]'
                              }`}
                            >
                              {ord.is_cod ? 'COD' : 'Non-COD'}
                            </span>
                          </div>
                        </td>

                        {/* Kolom 2: Pembeli */}
                        <td className="py-3.5 px-2.5 max-w-[160px]">
                          <div className="font-semibold text-[#1C1B19] truncate">
                            {ord.customer_name}
                          </div>
                          <div className="flex flex-wrap gap-1 mt-1">
                            {ord.buyer_risk?.risk_level === 'blacklisted' && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-rose-600 text-white text-[9.5px] font-bold">
                                <ShieldAlert className="w-2.5 h-2.5" />
                                BLACKLIST
                              </span>
                            )}
                            {ord.buyer_risk?.risk_level === 'high' && (
                              <span
                                title={`Retur/Batal ${ord.buyer_risk.return_cancel_rate_pct}%`}
                                className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-rose-50 text-rose-800 border border-rose-200 text-[9.5px] font-bold"
                              >
                                <AlertTriangle className="w-2.5 h-2.5" />
                                Sering Retur
                              </span>
                            )}
                            {ord.buyer_risk?.risk_level === 'medium' && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-amber-50 text-amber-800 border border-amber-200 text-[9.5px] font-semibold">
                                Pernah Retur
                              </span>
                            )}
                            {ord.buyer_risk?.risk_level === 'loyal' && (
                              <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[9.5px] font-semibold">
                                <UserCheck className="w-2.5 h-2.5" />
                                Loyal
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Kolom 3: Produk */}
                        <td className="py-3.5 px-2.5 max-w-[260px]">
                          <div className="text-[11px] font-semibold text-[#2D2A26] mb-1">
                            {ord.items.length > 0 ? ord.items.length : 1} produk
                            {ord.total_qty > 1 ? ` · ${ord.total_qty} pcs` : ''}
                          </div>
                          {ord.items.length > 0 ? (
                            <div className="space-y-1">
                              {ord.items.slice(0, 2).map((it) => (
                                <div key={it.id} className="leading-tight">
                                  <span className="inline-flex items-center px-1.5 py-0.5 rounded bg-[#F4F1EA] border border-[#E5E1D8] font-mono text-[10.5px] font-bold text-[#1C1B19]">
                                    {it.sku}
                                  </span>{' '}
                                  <span className="font-bold text-[#1C1B19]">×{it.qty}</span>
                                  {it.product_name && (
                                    <p className="text-[10.5px] text-[#7D786E] truncate max-w-[240px] mt-0.5">
                                      {it.product_name}
                                    </p>
                                  )}
                                </div>
                              ))}
                              {ord.items.length > 2 && (
                                <p className="text-[10px] font-semibold text-[#6B675E]">
                                  +{ord.items.length - 2} SKU lainnya
                                </p>
                              )}
                            </div>
                          ) : (
                            <p className="text-[11px] text-[#7D786E] italic">
                              {ord.total_qty} pcs
                            </p>
                          )}
                        </td>

                        {/* Kolom 4: Status Pesanan & Label Print */}
                        <td className="py-3.5 px-2.5 whitespace-nowrap">
                          <div className="font-bold text-[#1C1B19] text-xs">{stageLabelText}</div>
                          <div className="mt-1.5 flex flex-col items-start gap-1">
                            {isPrinted ? (
                              <span
                                title={`Dicetak oleh ${ord.print_info?.printed_by || 'Tim'} · ${ord.print_info?.print_count || 1}x`}
                                className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200"
                              >
                                <PrinterCheck className="w-3 h-3" />
                                {ord.print_info?.printed_by === 'Sudah Terkirim'
                                  ? 'Sudah Diprint (Terkirim)'
                                  : `Sudah Diprint${printedTimeShort ? ` · ${printedTimeShort}` : ''}${(ord.print_info?.print_count ?? 1) > 1 ? ` (${ord.print_info?.print_count}x)` : ''}`}
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                                <span className="w-1.5 h-1.5 rounded-full bg-amber-500" />
                                Belum Diprint
                              </span>
                            )}
                            {(ord.stage === 'dikirim' || ord.stage === 'perlu_dikirim') && (
                              <span className="text-[10px] text-[#7D786E]">
                                {ord.days_in_transit === 0
                                  ? 'Hari ini'
                                  : `${ord.days_in_transit} hr ${ord.stage === 'dikirim' ? 'di jalan' : 'menunggu'}`}
                              </span>
                            )}
                          </div>
                        </td>

                        {/* Kolom 5: Metode Pengiriman */}
                        <td className="py-3.5 px-2.5 whitespace-nowrap">
                          <div className="font-semibold text-[#1C1B19]">
                            {ord.shipment?.courier || 'Menunggu Kurir'}
                          </div>
                          {trackNo ? (
                            <div className="flex items-center gap-1.5 mt-1">
                              <button
                                type="button"
                                onClick={() => handleCopy(`trk-${ord.id}`, trackNo)}
                                className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-[#F4F1EA] hover:bg-[#EAE5DB] font-mono text-[10.5px] font-semibold text-[#2D2A26]"
                              >
                                <span>{trackNo}</span>
                                {copiedId === `trk-${ord.id}` ? (
                                  <Check className="w-3 h-3 text-emerald-600" />
                                ) : (
                                  <Copy className="w-3 h-3 text-[#9C968B]" />
                                )}
                              </button>
                              {trackUrl && (
                                <a
                                  href={trackUrl}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="text-[10.5px] font-semibold text-[#524F48] hover:text-[#1C1B19] inline-flex items-center gap-0.5"
                                >
                                  Lacak
                                  <ExternalLink className="w-2.5 h-2.5" />
                                </a>
                              )}
                            </div>
                          ) : (
                            <p className="text-[10.5px] text-amber-700 mt-0.5">Belum ada resi</p>
                          )}
                          {ord.return_info && (
                            <div className="mt-1">
                              <span
                                className={`inline-flex items-center px-1.5 py-0.5 rounded text-[9.5px] font-bold ${
                                  ord.return_info.office_scanned
                                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                                }`}
                              >
                                {ord.return_info.office_scanned ? '✓ Retur Masuk' : '⚠ Retur Belum Scan'}
                              </span>
                            </div>
                          )}
                        </td>

                        {/* Kolom 6: Total & Margin (Owner) / Qty & Bayar (Operasional — bebas omzet!) */}
                        <td className="py-3.5 px-2.5 text-right whitespace-nowrap tabular-nums">
                          {canSeeProfit ? (
                            <>
                              <div className="font-bold text-[#1C1B19] text-[13px]">
                                {formatRupiah(ord.gross_amount)}
                              </div>
                              {ord.stage !== 'dibatalkan' && (
                                <>
                                  <div className="text-[10.5px] text-[#6B675E] mt-0.5">
                                    Cair <strong className="text-[#2D2A26]">{formatRupiah(ord.net_amount)}</strong>
                                  </div>
                                  <div className="mt-1">
                                    <span
                                      className={`inline-block px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                        ord.net_profit_after_ads >= 0
                                          ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                          : 'bg-rose-50 text-rose-700 border border-rose-200'
                                      }`}
                                    >
                                      {ord.net_profit_after_ads >= 0 ? '+' : ''}
                                      {formatRupiah(ord.net_profit_after_ads)} ({ord.margin_after_ads_pct}%)
                                    </span>
                                  </div>
                                </>
                              )}
                            </>
                          ) : (
                            <div className="space-y-0.5">
                              <div className="font-bold text-[#1C1B19] text-[12.5px]">
                                {ord.total_qty} pcs
                              </div>
                              <div className="text-[10.5px] text-[#7D786E]">
                                {ord.is_cod ? 'COD' : 'Non-COD'}
                              </div>
                            </div>
                          )}
                        </td>

                        {/* Kolom 7: Aksi Cepat */}
                        <td className="py-3.5 pl-2.5 pr-4 text-right whitespace-nowrap">
                          <div className="flex flex-col items-end gap-1">
                            <div className="flex items-center gap-1">
                              {(ord.channel === 'tiktok' || ord.channel === 'shopee') &&
                                (ord.stage === 'perlu_dikirim' || ord.stage === 'dikirim') && (
                                  isPrinted ? (
                                    <button
                                      type="button"
                                      disabled={shippingActionBusy !== null}
                                      onClick={() => setReprintModal({ orders: [ord], reason: '' })}
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[10.5px] font-bold disabled:opacity-50"
                                      title="Sudah pernah diprint — butuh konfirmasi alasan cetak ulang agar tidak double packing"
                                    >
                                      <ShieldAlert className="w-3 h-3 text-amber-700" />
                                      Cetak Ulang ({ord.print_info?.print_count ?? 1}x)
                                    </button>
                                  ) : (
                                    <button
                                      type="button"
                                      disabled={shippingActionBusy !== null}
                                      onClick={() =>
                                        handleTikTokFulfillmentAction(
                                          ord.stage === 'perlu_dikirim' &&
                                            ord.sub_status === 'awaiting_shipment'
                                            ? 'arrange_and_print'
                                            : 'print_labels',
                                          [ord]
                                        )
                                      }
                                      className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#1C1B19] hover:bg-[#312F2B] text-[#FAF9F6] text-[10.5px] font-semibold disabled:opacity-50"
                                      title={
                                        ord.stage === 'perlu_dikirim' &&
                                        ord.sub_status === 'awaiting_shipment'
                                          ? `1-Klik: Atur Pengiriman ke ${ord.channel === 'shopee' ? 'Shopee' : 'TikTok'} + langsung cetak Label Resi A6`
                                          : `Cetak PDF Label Resi Resmi ${ord.channel === 'shopee' ? 'Shopee' : 'TikTok'} A6`
                                      }
                                    >
                                      <Printer className="w-3 h-3" />
                                      {ord.stage === 'perlu_dikirim' &&
                                      ord.sub_status === 'awaiting_shipment'
                                        ? 'Atur & Print'
                                        : 'Resi A6'}
                                    </button>
                                  )
                                )}
                              <button
                                type="button"
                                disabled={markingPrintBusy}
                                onClick={() =>
                                  handleMarkPrintStatus(
                                    [ord.order_no],
                                    isPrinted ? 'mark_unprinted' : 'mark_printed',
                                    'manual'
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#DDD7CB] bg-white hover:bg-[#F4F1EA] text-[#3F3C37] text-[10.5px] font-semibold disabled:opacity-50"
                                title={
                                  isPrinted
                                    ? 'Kembalikan ke status Belum Diprint'
                                    : 'Tandai pesanan ini Sudah Diprint secara manual'
                                }
                              >
                                {isPrinted ? 'Reset Print' : '✓ Print'}
                              </button>
                            </div>
                            <div className="flex items-center gap-1">
                              {canSeeProfit && ord.stage !== 'dibatalkan' && (
                                <button
                                  type="button"
                                  onClick={() => toggleOrderDetail(ord.id)}
                                  className={`inline-flex items-center gap-0.5 px-2 py-0.5 rounded-md border text-[10px] font-semibold ${
                                    isExpanded
                                      ? 'bg-[#1C1B19] text-white border-[#1C1B19]'
                                      : 'bg-[#FAF9F6] text-[#524F48] border-[#E5E1D8] hover:bg-[#F4F1EA]'
                                  }`}
                                >
                                  Detail Biaya
                                  {isExpanded ? (
                                    <ChevronUp className="w-3 h-3" />
                                  ) : (
                                    <ChevronDown className="w-3 h-3" />
                                  )}
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => handlePrintOrders([ord])}
                                className="px-2 py-0.5 rounded-md border border-[#E5E1D8] bg-white hover:bg-[#F4F1EA] text-[#524F48] text-[10px] font-semibold"
                              >
                                Slip
                              </button>
                              {canWrite && ord.stage === 'perlu_dikirim' && (
                                <button
                                  type="button"
                                  disabled={isBusy}
                                  onClick={() => handleUpdateStage(ord.order_no, 'dikirim')}
                                  className="px-2 py-0.5 rounded-md border border-sky-200 bg-sky-50 hover:bg-sky-100 text-sky-800 text-[10px] font-semibold disabled:opacity-50"
                                >
                                  Dikirim
                                </button>
                              )}
                            </div>
                          </div>
                        </td>
                      </tr>,
                      canSeeProfit && ord.stage !== 'dibatalkan' && isExpanded ? (
                        <tr key={`${ord.id}-detail`} className="bg-[#FAF9F6]">
                          <td colSpan={8} className="px-5 py-4 border-t border-[#E5E1D8]">
                            {(() => {
                              const extraAdsDeducted = Math.max(
                                0,
                                ord.ads_cost - Number(fb.gmv_max_ads_fee || 0)
                              );
                              const grossProfitAfterHpp = ord.net_amount - ord.total_hpp;
                              const hppPct =
                                ord.gross_amount > 0
                                  ? Number(((ord.total_hpp / ord.gross_amount) * 100).toFixed(1))
                                  : 0;
                              const grossProfitPct =
                                ord.gross_amount > 0
                                  ? Number(((grossProfitAfterHpp / ord.gross_amount) * 100).toFixed(1))
                                  : 0;
                              return (
                                <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs tabular-nums">
                                  <div className="lg:col-span-7 bg-white rounded-xl border border-[#E5E1D8] p-4 space-y-2">
                                    <div className="flex items-center justify-between border-b border-[#EFECE4] pb-2">
                                      <span className="text-xs font-bold text-[#1C1B19]">
                                        Detail Penyelesaian Pembayaran (#{ord.order_no})
                                      </span>
                                      <span className="px-2 py-0.5 rounded-full text-[10px] font-semibold bg-[#F4F1EA] text-[#524F48]">
                                        {fb.source === 'actual_settlement'
                                          ? '✓ Aktual Settlement'
                                          : 'Estimasi Tarif Toko'}
                                      </span>
                                    </div>
                                    <div className="flex items-center justify-between font-bold text-[#1C1B19]">
                                      <span>Total Pendapatan</span>
                                      <span>{formatRupiah(fb.seller_revenue || ord.gross_amount)}</span>
                                    </div>
                                    <div className="pt-1.5 border-t border-[#EFECE4] space-y-1">
                                      <div className="flex items-center justify-between font-bold text-[#1C1B19]">
                                        <span>Total Biaya ({fb.total_fees_pct}%)</span>
                                        <span className="text-rose-700">
                                          {ord.admin_fee > 0 ? `-${formatRupiah(ord.admin_fee)}` : 'Rp 0'}
                                        </span>
                                      </div>
                                      {fb.items.map((item) => (
                                        <div
                                          key={item.key}
                                          className="flex items-center justify-between text-[#524F48] pl-3"
                                        >
                                          <span>
                                            {item.label}{' '}
                                            <span className="text-[10px] text-[#858076]">({item.pct}%)</span>
                                          </span>
                                          <span>-{formatRupiah(item.amount)}</span>
                                        </div>
                                      ))}
                                    </div>
                                    <div className="pt-2 border-t border-[#E5E1D8] flex items-center justify-between font-bold text-[#1C1B19]">
                                      <span>Total Penyelesaian (Dana Cair)</span>
                                      <span>{formatRupiah(ord.net_amount)}</span>
                                    </div>
                                  </div>

                                  <div className="lg:col-span-5 bg-white rounded-xl border border-[#E5E1D8] p-4 flex flex-col justify-between gap-3">
                                    <div className="space-y-1.5">
                                      <div className="text-xs font-bold text-[#1C1B19] border-b border-[#EFECE4] pb-2">
                                        HPP, Ads &amp; Estimasi Laba Bersih
                                      </div>
                                      <div className="flex items-center justify-between text-[#524F48]">
                                        <span>Dana Cair</span>
                                        <strong className="text-[#1C1B19]">{formatRupiah(ord.net_amount)}</strong>
                                      </div>
                                      <div className="flex items-center justify-between text-[#524F48]">
                                        <span>HPP Produk ({hppPct}%)</span>
                                        <span className="text-rose-700 font-semibold">
                                          -{formatRupiah(ord.total_hpp)}
                                        </span>
                                      </div>
                                      <div className="flex items-center justify-between text-[#524F48] pt-1 border-t border-dashed border-[#E5E1D8]">
                                        <span>Laba Kotor ({grossProfitPct}%)</span>
                                        <strong className="text-[#1C1B19]">
                                          {grossProfitAfterHpp >= 0 ? '+' : ''}
                                          {formatRupiah(grossProfitAfterHpp)}
                                        </strong>
                                      </div>
                                      {ord.ads_cost > 0 && (
                                        <div className="flex items-center justify-between text-[#524F48]">
                                          <span>
                                            {fb.gmv_max_ads_fee > 0
                                              ? 'Tambahan Ads Harian'
                                              : `Alokasi Ads (${ord.ads_pct}%)`}
                                          </span>
                                          <span className="font-semibold text-amber-800">
                                            -{formatRupiah(extraAdsDeducted)}
                                          </span>
                                        </div>
                                      )}
                                    </div>

                                    <div
                                      className={`rounded-xl p-3 border flex items-center justify-between ${
                                        ord.net_profit_after_ads >= 0
                                          ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                                          : 'bg-rose-50 border-rose-200 text-rose-900'
                                      }`}
                                    >
                                      <div>
                                        <div className="text-[10px] font-bold uppercase tracking-wide">
                                          Laba Bersih Riil
                                        </div>
                                        <div className="text-[11px]">
                                          Margin <strong>{ord.margin_after_ads_pct}%</strong>
                                        </div>
                                      </div>
                                      <div className="text-sm font-black">
                                        {ord.net_profit_after_ads >= 0 ? '+' : ''}
                                        {formatRupiah(ord.net_profit_after_ads)}
                                      </div>
                                    </div>
                                  </div>
                                </div>
                              );
                            })()}
                          </td>
                        </tr>
                      ) : null,
                    ];
                  })}
                </tbody>
              </table>
            </div>
          ) : (
            data.orders.map((ord) => {
              const chStyle = CHANNEL_STYLE[ord.channel] || {
                label: ord.channel.toUpperCase(),
                cls: 'bg-slate-700 text-white',
              };
              const stPill = STAGE_PILL[ord.stage];
              const trackNo = getDisplayTrackingNo(ord.shipment?.tracking_no);
              const trackUrl =
                trackNo && ord.shipment?.courier
                  ? getCourierTrackingUrl(ord.shipment.courier, trackNo)
                  : null;
              const isBusy = updatingOrder === ord.order_no;
              const isSelected = selectedOrderNos.has(ord.order_no);
              const fb = ord.fee_breakdown;

              return (
                <div
                  key={ord.id}
                  className={`rounded-2xl border bg-white transition-all overflow-hidden ${
                    isSelected
                      ? 'border-indigo-500 ring-2 ring-indigo-500/15'
                      : 'border-slate-200/90 hover:border-indigo-200 hover:shadow-sm'
                  }`}
                >
                  {/* Header Strip */}
                  <div className="px-4 py-2.5 bg-slate-50/80 border-b border-slate-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex flex-wrap items-center gap-2">
                      <input
                        type="checkbox"
                        checked={isSelected}
                        onChange={() => toggleSelectOrder(ord.order_no)}
                        aria-label={`Pilih pesanan ${ord.order_no}`}
                        className="w-4 h-4 rounded border-slate-300 text-indigo-600 cursor-pointer"
                      />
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
                      {ord.print_info?.is_printed ? (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-800 border border-emerald-200">
                          <PrinterCheck className="w-3 h-3" />
                          Sudah Diprint
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                          Belum Diprint
                        </span>
                      )}
                      {canSeeProfit && ord.stage !== 'dibatalkan' && ord.channel !== 'reseller' && (
                        <span
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            fb.source === 'actual_settlement'
                              ? 'bg-emerald-100 text-emerald-800'
                              : 'bg-slate-100 text-slate-600'
                          }`}
                        >
                          {fb.source === 'actual_settlement' && (
                            <BadgeCheck className="w-3 h-3" />
                          )}
                          {fb.source === 'actual_settlement' ? 'Biaya Aktual' : 'Estimasi Biaya'}
                        </span>
                      )}
                    </div>

                    <div className="flex flex-wrap items-center gap-1.5">
                      <span className="text-slate-700 font-semibold">{ord.customer_name}</span>
                      {ord.buyer_risk?.risk_level === 'blacklisted' && (
                        <span
                          title={ord.buyer_risk.blacklist_reason || 'Blacklist COD'}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-extrabold"
                        >
                          <ShieldAlert className="w-3 h-3" />
                          BLACKLIST COD
                        </span>
                      )}
                      {ord.buyer_risk?.risk_level === 'high' && (
                        <span
                          title={
                            ord.buyer_risk.recent_return_reasons.length > 0
                              ? `Riwayat retur: ${ord.buyer_risk.recent_return_reasons.join('; ')}`
                              : 'Pembeli sering retur/batal di toko'
                          }
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 text-[10px] font-bold"
                        >
                          <AlertTriangle className="w-3 h-3" />
                          {ord.buyer_risk.label} ({ord.buyer_risk.return_cancel_rate_pct}%)
                        </span>
                      )}
                      {ord.buyer_risk?.risk_level === 'medium' && (
                        <span
                          title={ord.buyer_risk.recent_return_reasons.join('; ') || 'Pernah retur/batal'}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-bold"
                        >
                          <AlertTriangle className="w-3 h-3" />
                          {ord.buyer_risk.label}
                        </span>
                      )}
                      {ord.buyer_risk?.risk_level === 'loyal' && (
                        <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-semibold">
                          <UserCheck className="w-3 h-3" />
                          {ord.buyer_risk.label}
                        </span>
                      )}
                      {(ord.stage === 'dikirim' || ord.stage === 'perlu_dikirim') && (
                        <span
                          className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                            ord.days_in_transit > 5
                              ? 'bg-rose-100 text-rose-800 border border-rose-200'
                              : ord.days_in_transit >= 3
                                ? 'bg-amber-50 text-amber-800 border border-amber-200'
                                : 'bg-sky-50 text-sky-700'
                          }`}
                        >
                          {ord.days_in_transit === 0
                            ? 'Hari ini'
                            : `${ord.days_in_transit} hr ${ord.stage === 'dikirim' ? 'di jalan' : 'tunggu'}`}
                        </span>
                      )}
                      <span
                        className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${stPill.cls}`}
                      >
                        {stPill.label}
                      </span>
                    </div>
                  </div>

                  {/* Body 3 Kolom */}
                  <div className="p-4 grid grid-cols-1 lg:grid-cols-12 gap-4 items-center">
                    {/* Kolom 1: Daftar Produk & Harga Jual Per Pesanan */}
                    <div className="lg:col-span-5 space-y-2.5">
                      {ord.items.length > 0 ? (
                        ord.items.map((it) => (
                          <div
                            key={it.id}
                            className="flex items-start justify-between gap-3 text-xs"
                          >
                            <div className="flex items-start gap-2.5 min-w-0">
                              {it.image_url ? (
                                <a
                                  href={it.full_image_url || it.image_url}
                                  target="_blank"
                                  rel="noreferrer"
                                  title={`Lihat foto ${it.product_name || it.sku}`}
                                  className="shrink-0 block rounded-xl overflow-hidden border border-slate-200 bg-slate-50 hover:ring-2 hover:ring-sky-400 transition-shadow"
                                >
                                  {/* eslint-disable-next-line @next/next/no-img-element */}
                                  <img
                                    src={it.image_url}
                                    alt={it.product_name || it.sku}
                                    loading="lazy"
                                    decoding="async"
                                    className="w-11 h-11 object-cover"
                                  />
                                </a>
                              ) : (
                                <div className="w-11 h-11 rounded-xl border border-slate-200 bg-slate-100/80 text-slate-400 flex items-center justify-center shrink-0">
                                  <Package className="w-4 h-4" />
                                </div>
                              )}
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
                            </div>
                            {canSeeProfit && (
                              <div className="text-right shrink-0 tabular-nums">
                                <p className="font-semibold text-slate-800">
                                  {formatRupiah(it.unit_price * it.qty)}
                                </p>
                                <p className="text-[10px] text-slate-400">
                                  @{formatRupiah(it.unit_price)} · HPP {formatRupiah(it.unit_hpp * it.qty)}
                                </p>
                              </div>
                            )}
                          </div>
                        ))
                      ) : (
                        <p className="text-xs text-slate-500 italic">
                          Detail item ({ord.total_qty} pcs)
                        </p>
                      )}

                      {/* Info Diskon / Subsidi Harga Jual Per Pesanan (Owner Only) */}
                      {canSeeProfit && (fb.seller_discount > 0 || fb.platform_discount > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1 text-[10px] tabular-nums">
                          {fb.catalog_price > ord.gross_amount && (
                            <span className="text-slate-400 line-through">
                              Katalog {formatRupiah(fb.catalog_price)}
                            </span>
                          )}
                          {fb.seller_discount > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-50 text-rose-700 font-semibold">
                              Diskon Toko -{formatRupiah(fb.seller_discount)}
                            </span>
                          )}
                          {fb.platform_discount > 0 && (
                            <span className="px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 font-semibold">
                              Voucher Platform +{formatRupiah(fb.platform_discount)}
                            </span>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Kolom 2: Ekspedisi & Nomor Resi */}
                    <div className="lg:col-span-3 lg:border-l lg:border-slate-100 lg:pl-4 space-y-1.5 text-xs">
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
                          Resi belum terbit / menunggu atur pengiriman.
                        </p>
                      )}
                      {ord.return_info && (
                        <div className="pt-1 space-y-1">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[10px] font-bold ${
                              ord.return_info.office_scanned
                                ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}
                          >
                            {ord.return_info.office_scanned
                              ? '✓ Sudah Scan Fisik Kantor'
                              : '⚠ Perlu Validasi Fisik (Belum Scan)'}
                          </span>
                          {ord.return_info.return_tracking_no && (
                            <p className="text-[10.5px] font-mono text-indigo-700 font-semibold">
                              Resi Retur: {ord.return_info.return_tracking_no}
                            </p>
                          )}
                          {ord.return_info.reason && (
                            <p className="text-[11px] text-orange-700 font-medium">
                              Alasan: {ord.return_info.reason}
                            </p>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Kolom 3: Keuangan Seller Center (Omzet -> Potongan % -> Dana Cair -> Net Profit) + Aksi */}
                    <div className="lg:col-span-4 lg:border-l lg:border-slate-100 lg:pl-4 flex flex-col items-start lg:items-end justify-between gap-2">
                      <div className="w-full lg:text-right tabular-nums space-y-0.5">
                        {canSeeProfit ? (
                          <>
                            <div className="flex items-center justify-between lg:justify-end gap-2">
                              <span className="text-[11px] text-slate-500">Harga Pesanan:</span>
                              <span className="text-sm font-bold text-slate-900">
                                {formatRupiah(ord.gross_amount)}
                              </span>
                            </div>
                            {ord.stage !== 'dibatalkan' && ord.admin_fee > 0 && (
                              <div className="flex items-center justify-between lg:justify-end gap-2 text-[11px]">
                                <span className="text-amber-700">
                                  Potongan ({ord.admin_fee_pct}%):
                                </span>
                                <span className="font-semibold text-amber-700">
                                  -{formatRupiah(ord.admin_fee)}
                                </span>
                              </div>
                            )}
                            {ord.stage !== 'dibatalkan' && ord.stage !== 'retur' && ord.ads_cost > 0 && (
                              <div className="flex items-center justify-between lg:justify-end gap-2 text-[11px]">
                                <span className="text-fuchsia-700">
                                  {ord.ads_source === 'actual_plus_allocated'
                                    ? `Ads GMV+TopUp (${ord.ads_pct}%):`
                                    : ord.ads_source === 'actual'
                                      ? `Ads GMV Max (${ord.ads_pct}%):`
                                      : `Alokasi Ads (${ord.ads_pct}%):`}
                                </span>
                                <span className="font-semibold text-fuchsia-700">
                                  -{formatRupiah(ord.ads_cost)}
                                </span>
                              </div>
                            )}
                            <div className="flex items-center justify-between lg:justify-end gap-2 text-xs pt-0.5 border-t border-slate-100">
                              <span className="text-slate-600 font-medium">Dana Cair:</span>
                              <span className="font-bold text-indigo-700">
                                {formatRupiah(ord.net_amount)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between lg:justify-end gap-2 text-[11px]">
                              <span className="text-slate-500">
                                HPP {formatRupiah(ord.total_hpp)} · Margin:
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded-md font-extrabold ${
                                  ord.net_profit_after_ads >= 0
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : 'bg-rose-50 text-rose-700 border border-rose-200'
                                }`}
                              >
                                {ord.net_profit_after_ads >= 0 ? '+' : ''}
                                {formatRupiah(ord.net_profit_after_ads)} ({ord.margin_after_ads_pct}%)
                              </span>
                            </div>
                          </>
                        ) : (
                          <div className="flex items-center justify-between lg:justify-end gap-2 text-[11px] text-slate-500">
                            <span>Total Item:</span>
                            <span className="font-semibold text-slate-700">
                              {ord.total_qty} pcs
                            </span>
                          </div>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {canSeeProfit && ord.stage !== 'dibatalkan' && (
                          <button
                            type="button"
                            onClick={() => toggleOrderDetail(ord.id)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                              expandAllDetails || expandedDetailIds.has(ord.id)
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-indigo-800'
                            }`}
                            title="Lihat Detail penyelesaian pembayaran persis Seller Center + HPP & Estimasi Laba"
                          >
                            <ReceiptText className="w-3 h-3" />
                            Detail Biaya
                            {expandAllDetails || expandedDetailIds.has(ord.id) ? (
                              <ChevronUp className="w-3 h-3" />
                            ) : (
                              <ChevronDown className="w-3 h-3" />
                            )}
                          </button>
                        )}
                        {(ord.channel === 'tiktok' || ord.channel === 'shopee') &&
                          (ord.stage === 'perlu_dikirim' || ord.stage === 'dikirim') && (
                            ord.print_info?.is_printed ? (
                              <button
                                type="button"
                                disabled={shippingActionBusy !== null}
                                onClick={() => setReprintModal({ orders: [ord], reason: '' })}
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 text-[11px] font-bold disabled:opacity-50"
                                title="Sudah pernah diprint — butuh konfirmasi alasan cetak ulang"
                              >
                                <ShieldAlert className="w-3 h-3 text-amber-700" />
                                Cetak Ulang ({ord.print_info?.print_count ?? 1}x)
                              </button>
                            ) : (
                              <button
                                type="button"
                                disabled={shippingActionBusy !== null}
                                onClick={() =>
                                  handleTikTokFulfillmentAction(
                                    ord.stage === 'perlu_dikirim' &&
                                      ord.sub_status === 'awaiting_shipment'
                                      ? 'arrange_and_print'
                                      : 'print_labels',
                                    [ord]
                                  )
                                }
                                className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold disabled:opacity-50"
                                title={`1-Klik Atur Pengiriman & Cetak Label Resi Resmi ${ord.channel === 'shopee' ? 'Shopee' : 'TikTok'} A6`}
                              >
                                <Printer className="w-3 h-3" />
                                {ord.stage === 'perlu_dikirim' &&
                                ord.sub_status === 'awaiting_shipment'
                                  ? 'Atur & Print A6'
                                  : 'Resi Resmi A6'}
                              </button>
                            )
                          )}
                        <button
                          type="button"
                          onClick={() => handlePrintOrders([ord])}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold"
                          title="Cetak slip pesanan & packing"
                        >
                          <Printer className="w-3 h-3" />
                          Slip
                        </button>
                        <button
                          type="button"
                          disabled={markingPrintBusy}
                          onClick={() =>
                            handleMarkPrintStatus(
                              [ord.order_no],
                              ord.print_info?.is_printed ? 'mark_unprinted' : 'mark_printed',
                              'manual'
                            )
                          }
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-[#DDD7CB] bg-[#FAF9F6] hover:bg-[#F4F1EA] text-[#3F3C37] text-[11px] font-semibold disabled:opacity-50"
                        >
                          {ord.print_info?.is_printed ? 'Reset Print' : '✓ Tandai Print'}
                        </button>
                        {canWrite && ord.stage === 'perlu_dikirim' && (
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleUpdateStage(ord.order_no, 'dikirim')}
                            className="px-2.5 py-1 rounded-lg bg-sky-600 hover:bg-sky-700 text-white text-[11px] font-semibold disabled:opacity-50"
                          >
                            Tandai Dikirim
                          </button>
                        )}
                        {canWrite && ord.stage === 'dikirim' && (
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
                        {canWrite && ord.stage === 'selesai' && (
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
                    </div>
                  </div>

                  {/* Rincian Biaya Strip (klik untuk buka Detail Penyelesaian Pembayaran penuh) */}
                  {canSeeProfit && ord.stage !== 'dibatalkan' && fb.items && fb.items.length > 0 && (
                    <div
                      onClick={() => toggleOrderDetail(ord.id)}
                      role="button"
                      tabIndex={0}
                      onKeyDown={(e) => {
                        if (e.key === 'Enter' || e.key === ' ') {
                          e.preventDefault();
                          toggleOrderDetail(ord.id);
                        }
                      }}
                      className="px-4 py-2 bg-slate-50/60 hover:bg-slate-100/70 border-t border-slate-100 flex flex-wrap items-center gap-1.5 cursor-pointer transition-colors"
                    >
                      <span className="text-[10px] font-bold uppercase tracking-wide text-slate-400 mr-1">
                        Rincian Biaya:
                      </span>
                      {fb.items.map((item) => (
                        <span
                          key={item.key}
                          className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10px] font-semibold tabular-nums ${
                            FEE_CAT_PILL[item.category] || FEE_CAT_PILL.admin
                          }`}
                        >
                          <span>{item.label}</span>
                          <span className="opacity-75">{item.pct}%</span>
                          <span>(-{formatRupiah(item.amount)})</span>
                        </span>
                      ))}
                    </div>
                  )}

                  {/* Panel "Detail penyelesaian pembayaran" (Persis Seller Center) + HPP, Biaya Ads & Estimasi Laba */}
                  {canSeeProfit &&
                    ord.stage !== 'dibatalkan' &&
                    (expandAllDetails || expandedDetailIds.has(ord.id)) && (() => {
                      const tiktokGmvInFees =
                        ord.channel === 'tiktok' ? Number(fb.gmv_max_ads_fee || 0) : 0;
                      const extraAdsDeducted = Math.max(0, ord.ads_cost - tiktokGmvInFees);
                      const grossProfitAfterHpp = ord.net_amount - ord.total_hpp;
                      const hppPct =
                        ord.gross_amount > 0
                          ? Number(((ord.total_hpp / ord.gross_amount) * 100).toFixed(1))
                          : 0;
                      const grossProfitPct =
                        ord.gross_amount > 0
                          ? Number(((grossProfitAfterHpp / ord.gross_amount) * 100).toFixed(1))
                          : 0;
                      return (
                        <div className="px-4 py-4 bg-slate-50/90 border-t border-slate-200 grid grid-cols-1 lg:grid-cols-12 gap-4 text-xs tabular-nums">
                          {/* Kiri: Detail penyelesaian pembayaran persis TikTok Seller Center */}
                          <div className="lg:col-span-7 bg-white rounded-xl border border-slate-200 p-4 space-y-2.5 shadow-2xs">
                            <div className="flex items-center justify-between border-b border-slate-100 pb-2">
                              <span className="text-sm font-bold text-slate-900">
                                Detail penyelesaian pembayaran
                              </span>
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-bold ${
                                  fb.source === 'actual_settlement'
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : 'bg-slate-100 text-slate-600 border border-slate-200'
                                }`}
                              >
                                {fb.source === 'actual_settlement'
                                  ? '✓ Aktual Settlement'
                                  : 'Estimasi Tarif Toko'}
                              </span>
                            </div>

                            {/* Total Pendapatan */}
                            <div className="space-y-1">
                              <div className="flex items-center justify-between font-bold text-slate-900">
                                <span>Total Pendapatan</span>
                                <span>{formatRupiah(fb.seller_revenue || ord.gross_amount)}</span>
                              </div>
                              <div className="flex items-center justify-between text-slate-600 pl-3">
                                <span>Subtotal setelah diskon penjual</span>
                                <span>{formatRupiah(fb.seller_revenue || ord.gross_amount)}</span>
                              </div>
                              {fb.seller_discount > 0 && (
                                <div className="flex items-center justify-between text-[11px] text-slate-400 pl-3">
                                  <span>
                                    Harga katalog {formatRupiah(fb.catalog_price)} · Diskon penjual
                                  </span>
                                  <span>-{formatRupiah(fb.seller_discount)}</span>
                                </div>
                              )}
                            </div>

                            {/* Total Biaya + Breakdown line-by-line */}
                            <div className="pt-2 border-t border-slate-100 space-y-1.5">
                              <div className="flex items-center justify-between font-bold text-slate-900">
                                <span>
                                  Total Biaya{' '}
                                  <span className="text-[11px] font-semibold text-amber-700">
                                    ({fb.total_fees_pct}%)
                                  </span>
                                </span>
                                <span className="text-rose-700">
                                  {ord.admin_fee > 0 ? `-${formatRupiah(ord.admin_fee)}` : 'Rp 0'}
                                </span>
                              </div>
                              {fb.items.map((item) => (
                                <div
                                  key={item.key}
                                  className="flex items-center justify-between text-slate-600 pl-3"
                                >
                                  <span>
                                    {item.label}{' '}
                                    <span className="text-[10.5px] text-slate-400">
                                      ({item.pct}%)
                                    </span>
                                  </span>
                                  <span className="font-medium text-slate-800">
                                    -{formatRupiah(item.amount)}
                                  </span>
                                </div>
                              ))}
                            </div>

                            {/* Total Penyelesaian */}
                            <div className="pt-2 border-t border-slate-200 flex items-center justify-between font-extrabold text-indigo-800 text-[13px]">
                              <span>Total Penyelesaian (Dana Cair)</span>
                              <span>{formatRupiah(ord.net_amount)}</span>
                            </div>
                          </div>

                          {/* Kanan: Tambahan HPP, Biaya Ads Harian & Estimasi Laba Bersih */}
                          <div className="lg:col-span-5 bg-white rounded-xl border border-slate-200 p-4 flex flex-col justify-between gap-3 shadow-2xs">
                            <div className="space-y-2">
                              <div className="text-sm font-bold text-slate-900 border-b border-slate-100 pb-2">
                                Tambahan HPP &amp; Estimasi Laba
                              </div>
                              <div className="flex items-center justify-between text-slate-700">
                                <span>Total Penyelesaian (Dana Cair)</span>
                                <span className="font-bold text-indigo-700">
                                  {formatRupiah(ord.net_amount)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-slate-700">
                                <span>
                                  HPP Produk{' '}
                                  <span className="text-[10.5px] text-slate-400">({hppPct}%)</span>
                                </span>
                                <span className="font-semibold text-rose-700">
                                  -{formatRupiah(ord.total_hpp)}
                                </span>
                              </div>
                              <div className="flex items-center justify-between text-slate-700 pt-1.5 border-t border-dashed border-slate-200">
                                <span>
                                  Laba Kotor (Sebelum Ads Luar){' '}
                                  <span className="text-[10.5px] text-slate-400">
                                    ({grossProfitPct}%)
                                  </span>
                                </span>
                                <span
                                  className={`font-bold ${
                                    grossProfitAfterHpp >= 0 ? 'text-slate-900' : 'text-rose-700'
                                  }`}
                                >
                                  {grossProfitAfterHpp >= 0 ? '+' : ''}
                                  {formatRupiah(grossProfitAfterHpp)}
                                </span>
                              </div>
                              {ord.ads_cost > 0 && (
                                <div className="space-y-0.5">
                                  <div className="flex items-center justify-between text-fuchsia-800">
                                    <span>
                                      {tiktokGmvInFees > 0
                                        ? `Tambahan Ads Harian (di luar GMV Max)`
                                        : ord.channel === 'shopee'
                                          ? `Alokasi Biaya Shopee Ads (${ord.ads_pct}%)`
                                          : `Estimasi Biaya Ads (${ord.ads_pct}%)`}
                                    </span>
                                    <span className="font-semibold">
                                      -{formatRupiah(extraAdsDeducted)}
                                    </span>
                                  </div>
                                  {tiktokGmvInFees > 0 && (
                                    <p className="text-[10px] text-slate-400">
                                      Total beban Ads pesanan: {formatRupiah(ord.ads_cost)} (
                                      {ord.ads_pct}%) — GMV Max {formatRupiah(tiktokGmvInFees)}{' '}
                                      sudah termasuk di Total Biaya.
                                    </p>
                                  )}
                                </div>
                              )}
                            </div>

                            <div
                              className={`rounded-xl p-3 border flex items-center justify-between ${
                                ord.net_profit_after_ads >= 0
                                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                                  : 'bg-rose-50 border-rose-200 text-rose-900'
                              }`}
                            >
                              <div>
                                <div className="text-[10.5px] font-bold uppercase tracking-wide opacity-80">
                                  Estimasi Laba Bersih
                                </div>
                                <div className="text-[11px] opacity-80">
                                  Margin bersih: <strong>{ord.margin_after_ads_pct}%</strong> dari
                                  omzet
                                </div>
                              </div>
                              <div className="text-base font-black">
                                {ord.net_profit_after_ads >= 0 ? '+' : ''}
                                {formatRupiah(ord.net_profit_after_ads)}
                              </div>
                            </div>
                          </div>
                        </div>
                      );
                    })()}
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

      {/* Modal Konfirmasi Cetak Ulang Terkontrol (Anti-Double-Print Ketat) */}
      {reprintModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <div className="bg-white rounded-2xl border border-[#DDD7CB] shadow-xl max-w-lg w-full overflow-hidden">
            <div className="px-5 py-3.5 bg-amber-50 border-b border-amber-200 flex items-start gap-2.5">
              <ShieldAlert className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" />
              <div className="flex-1 min-w-0">
                <h3 className="text-sm font-bold text-amber-950">
                  Peringatan Anti-Double-Print — Konfirmasi Cetak Ulang
                </h3>
                <p className="text-[11.5px] text-amber-900 mt-0.5">
                  {reprintModal.orders.length} pesanan berikut <strong>SUDAH PERNAH DIPRINT</strong> sebelumnya. Pastikan fisik paketnya belum dipacking agar tidak terjadi kirim ganda!
                </p>
              </div>
            </div>

            <div className="p-5 space-y-4 text-xs">
              <div className="max-h-40 overflow-y-auto rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] divide-y divide-[#ECE8DF]">
                {reprintModal.orders.map((ord) => (
                  <div key={ord.id} className="px-3 py-2 flex items-center justify-between gap-2">
                    <div className="min-w-0">
                      <div className="font-mono font-bold text-[#1C1B19]">#{ord.order_no}</div>
                      <div className="text-[11px] text-[#6B675E] truncate">
                        {ord.customer_name} · {ord.shipment?.courier || '-'} ({getDisplayTrackingNo(ord.shipment?.tracking_no) || 'Belum ada resi'})
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <span className="inline-block px-2 py-0.5 rounded-full bg-amber-100 text-amber-900 font-bold text-[10px]">
                        Sudah {ord.print_info?.print_count ?? 1}x
                      </span>
                      <div className="text-[10px] text-[#7D786E] mt-0.5">
                        Oleh {ord.print_info?.printed_by || 'Tim Gudang'}
                      </div>
                    </div>
                  </div>
                ))}
              </div>

              <div className="space-y-1.5">
                <label className="block font-semibold text-[#1C1B19]">
                  Alasan Cetak Ulang <span className="text-rose-600">*</span>
                </label>
                <div className="flex flex-wrap gap-1.5">
                  {[
                    'Kertas thermal macet / habis',
                    'Label sobek / rusak saat tempel',
                    'Hasil print pudar / barcode tidak terbaca',
                  ].map((preset) => (
                    <button
                      key={preset}
                      type="button"
                      onClick={() =>
                        setReprintModal((prev) => (prev ? { ...prev, reason: preset } : null))
                      }
                      className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                        reprintModal.reason === preset
                          ? 'bg-[#1C1B19] text-white border-[#1C1B19]'
                          : 'bg-[#FAF9F6] text-[#524F48] border-[#E2DDD3] hover:bg-[#F3F0EA]'
                      }`}
                    >
                      {preset}
                    </button>
                  ))}
                </div>
                <input
                  type="text"
                  value={reprintModal.reason}
                  onChange={(e) =>
                    setReprintModal((prev) => (prev ? { ...prev, reason: e.target.value } : null))
                  }
                  placeholder="Tulis alasan cetak ulang (minimal 3 karakter)..."
                  className="w-full mt-1 px-3 py-2 rounded-xl border border-[#DDD7CB] bg-white text-xs text-[#1C1B19] focus:border-[#1C1B19] focus:outline-none"
                />
                <p className="text-[10.5px] text-[#6B675E]">
                  Label hasil cetak ulang akan otomatis diberi stempel hitam <strong>[CETAK ULANG #N]</strong> di bagian atas resi &amp; dicatat dalam Audit Log.
                </p>
              </div>

              <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#EFECE4]">
                <button
                  type="button"
                  onClick={() => setReprintModal(null)}
                  className="px-3.5 py-2 rounded-xl border border-[#DDD7CB] bg-white hover:bg-[#F4F1EA] text-[#3F3C37] text-xs font-semibold"
                >
                  Batal (Aman)
                </button>
                <button
                  type="button"
                  disabled={
                    shippingActionBusy !== null || reprintModal.reason.trim().length < 3
                  }
                  onClick={() =>
                    handleTikTokFulfillmentAction('print_labels', reprintModal.orders, {
                      allowReprint: true,
                      reprintReason: reprintModal.reason.trim(),
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold disabled:opacity-50"
                >
                  <Printer className="w-3.5 h-3.5" />
                  {shippingActionBusy !== null
                    ? 'Memproses...'
                    : `Ya, Cetak Ulang Terkontrol (${reprintModal.orders.length})`}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {showPrintHistoryModal && (
        <RiwayatPrintModal
          open={showPrintHistoryModal}
          onClose={() => setShowPrintHistoryModal(false)}
          onRefreshOrders={() => {
            void reloadFresh();
          }}
          onSelectOrderNo={(orderNo) => {
            setStage('semua');
            setPrintStatus('all');
            setSubStatus('all');
            setSearch(orderNo);
            setPage(1);
          }}
        />
      )}
    </div>
  );
}
