'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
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
  UserCheck,
  Navigation,
  ChevronDown,
  ChevronUp,
  ReceiptText,
} from 'lucide-react';
import { formatRupiah, formatTanggalID } from '@/lib/format';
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

export default function DaftarPesananSellerCenter({
  canWrite,
  onOpenScanner,
  onOpenReturns,
}: {
  canWrite: boolean;
  onOpenScanner?: () => void;
  onOpenReturns?: () => void;
}) {
  const [stage, setStage] = useState<StageKey>('semua');
  const [channel, setChannel] = useState<string>('all');
  const [courier, setCourier] = useState<string>('all');
  const [payment, setPayment] = useState<string>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(30);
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
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [labelDocType, setLabelDocType] = useState<
    'SHIPPING_LABEL' | 'SHIPPING_LABEL_AND_PACKING_SLIP'
  >('SHIPPING_LABEL');
  const [sortResiBySku, setSortResiBySku] = useState(true);
  const [includePicklistCover, setIncludePicklistCover] = useState(true);
  const [showMonitoringDetails, setShowMonitoringDetails] = useState(false);
  const [shippingActionBusy, setShippingActionBusy] = useState<
    'print' | 'arrange' | null
  >(null);
  const abortRef = useRef<AbortController | null>(null);

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(search);
      setPage(1);
    }, 280);
    return () => clearTimeout(t);
  }, [search]);

  const loadOrders = useCallback(async () => {
    abortRef.current?.abort();
    const ctrl = new AbortController();
    abortRef.current = ctrl;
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
        signal: ctrl.signal,
      });
      const json = (await res.json()) as SellerCenterResponse;
      if (json.ok) {
        setData(json);
      }
    } catch (err) {
      if ((err as { name?: string })?.name === 'AbortError') return;
    } finally {
      if (abortRef.current === ctrl) setLoading(false);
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
        await loadOrders();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal menjalankan sync API.' });
      }
    } finally {
      setSyncingAction(null);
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

  async function handleTikTokFulfillmentAction(
    action: 'print_labels' | 'arrange_shipment',
    targetOrders: SellerOrderCard[]
  ) {
    const ttOrderNos = targetOrders
      .filter((o) => o.channel === 'tiktok' && /^\d{8,}$/.test(o.order_no))
      .map((o) => o.order_no);
    if (ttOrderNos.length === 0) {
      setToast({
        type: 'error',
        text: 'Pilih minimal 1 pesanan TikTok Shop terlebih dahulu.',
      });
      return;
    }
    setShippingActionBusy(action === 'print_labels' ? 'print' : 'arrange');
    setToast(null);
    try {
      const res = await fetch('/api/fulfillment/tiktok-ship', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          order_nos: ttOrderNos,
          document_type: labelDocType,
          document_size: 'A6',
          handover_method: 'PICKUP',
          sort_by_sku: sortResiBySku,
          include_picklist_cover: includePicklistCover,
        }),
      });
      const json = await res.json();
      if (json.ok && json.pdf_base64) {
        const binary = atob(json.pdf_base64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        const blob = new Blob([bytes], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        window.open(url, '_blank', 'noopener,noreferrer');
        setToast({
          type: 'success',
          text: json.message || `Berhasil mencetak ${json.merged_count} Label Resi Resmi TikTok A6!`,
        });
      } else if (json.ok) {
        setToast({
          type: 'success',
          text: json.message || 'Atur Pengiriman TikTok selesai.',
        });
        await loadOrders();
      } else {
        setToast({
          type: 'error',
          text: json.message || json.error || 'Gagal memproses Fulfillment TikTok.',
        });
      }
    } catch {
      setToast({
        type: 'error',
        text: 'Terjadi kesalahan jaringan saat menghubungi API Fulfillment TikTok.',
      });
    } finally {
      setShippingActionBusy(null);
    }
  }

  function handlePrintOrders(ordersToPrint: SellerOrderCard[]) {
    if (ordersToPrint.length === 0) return;
    const w = window.open('', '_blank', 'width=820,height=920');
    if (!w) return;

    const orderedList = sortResiBySku
      ? [...ordersToPrint].sort((a, b) => {
          const aMulti = a.items.length > 1 ? '1' : '0';
          const bMulti = b.items.length > 1 ? '1' : '0';
          const aKey = `${aMulti}|${(a.items[0]?.sku || 'ZZZ').toUpperCase()}|${a.order_no}`;
          const bKey = `${bMulti}|${(b.items[0]?.sku || 'ZZZ').toUpperCase()}|${b.order_no}`;
          return aKey.localeCompare(bKey, 'id', { numeric: true });
        })
      : ordersToPrint;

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
            <td style="text-align:right">${formatRupiah(it.unit_price)}</td>
            <td style="text-align:right;font-weight:700">${formatRupiah(it.unit_price * it.qty)}</td>
          </tr>`
          )
          .join('');

        const feeSummaryRows = (ord.fee_breakdown?.items ?? [])
          .map(
            (f) =>
              `<span class="fee-tag">${escapeHtml(f.label)} ${f.pct}% (-${formatRupiah(f.amount)})</span>`
          )
          .join('');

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
              <div class="resi mono">${escapeHtml(ord.shipment?.tracking_no || 'BELUM ADA RESI')}</div>
            </div>
          </div>

          <table>
            <thead>
              <tr><th style="width:28px">#</th><th>SKU &amp; Produk</th><th style="width:48px;text-align:center">Qty</th><th style="width:92px;text-align:right">Harga</th><th style="width:100px;text-align:right">Subtotal</th></tr>
            </thead>
            <tbody>${itemsRows || `<tr><td colspan="5">Total ${ord.total_qty} pcs</td></tr>`}</tbody>
          </table>

          <div class="foot-grid">
            <div class="notes">
              <div><strong>Catatan:</strong> ${escapeHtml(ord.notes || '-')}</div>
              ${feeSummaryRows ? `<div style="margin-top:6px">${feeSummaryRows}</div>` : ''}
            </div>
            <div class="totals">
              <div><span>Harga Pesanan</span><strong>${formatRupiah(ord.gross_amount)}</strong></div>
              <div><span>Potongan (${ord.admin_fee_pct}%)</span><span>-${formatRupiah(ord.admin_fee)}</span></div>
              <div class="net"><span>Est. Dana Cair</span><strong>${formatRupiah(ord.net_amount)}</strong></div>
            </div>
          </div>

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
        .checkbar{margin-top:10px;padding-top:8px;border-top:1px dashed #cbd5e1;display:flex;justify-content:space-between;font-size:10px;font-weight:600;color:#334155;flex-wrap:wrap;gap:6px}
        @media print{body{background:#fff;padding:0}.slip{margin-bottom:12px}}
      </style></head><body>${cardsHtml}<script>window.print();</script></body></html>`);
    w.document.close();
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
      Sumber_Biaya: o.fee_breakdown.source === 'actual_settlement' ? 'Aktual Settlement' : 'Estimasi',
      Pembeli: o.customer_name,
      Pembayaran: o.is_cod ? 'COD' : 'Non-COD',
      Kurir: o.shipment?.courier || '-',
      No_Resi: o.shipment?.tracking_no || '-',
      Item_SKU: o.items.map((it) => `${it.qty}x ${it.sku}`).join(', '),
      Total_Qty: o.total_qty,
      Harga_Katalog_Rp: o.fee_breakdown.catalog_price,
      Diskon_Penjual_Rp: o.fee_breakdown.seller_discount,
      Subsidi_Platform_Rp: o.fee_breakdown.platform_discount,
      Omzet_Pesanan_Rp: o.gross_amount,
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
      Risiko_Pembeli: o.buyer_risk?.label || 'Normal',
    }));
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
  const selectedOrdersOnPage = (data?.orders ?? []).filter((o) =>
    selectedOrderNos.has(o.order_no)
  );
  const allOnPageSelected =
    (data?.orders?.length ?? 0) > 0 &&
    (data?.orders ?? []).every((o) => selectedOrderNos.has(o.order_no));

  return (
    <div className="space-y-5">
      {/* 5 KPI Seller Center Tenang — Warm Stone Soft Gradient + Obsidian Hero */}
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
                <strong className="text-slate-900 tabular-nums">
                  {formatRupiah(data.in_transit_summary.dikirim.omzet)}
                </strong>
                <span className="text-[11px] text-sky-700 font-semibold">
                  ({data.in_transit_summary.dikirim.count} pkt)
                </span>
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
                <strong className="text-slate-900 tabular-nums">
                  {formatRupiah(data.in_transit_summary.perlu_dikirim.omzet)}
                </strong>
                <span className="text-[11px] text-amber-700 font-semibold">
                  ({data.in_transit_summary.perlu_dikirim.count} pkt)
                </span>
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
          {/* Omzet Sedang di Perjalanan (Dikirim) */}
          <div className="xl:col-span-5 bg-white rounded-2xl border border-sky-200/90 p-4 shadow-xs space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-sky-700">
                  <Navigation className="w-3.5 h-3.5" />
                  Omzet Sedang di Perjalanan (Dikirim)
                </div>
                <p className="mt-1 text-2xl font-black text-slate-900 tabular-nums">
                  {formatRupiah(data.in_transit_summary.dikirim.omzet)}
                </p>
                <p className="text-xs text-slate-600 mt-0.5">
                  <strong>{data.in_transit_summary.dikirim.count.toLocaleString('id-ID')} paket</strong>{' '}
                  ({data.in_transit_summary.dikirim.total_pcs.toLocaleString('id-ID')} pcs) • Est. Cair{' '}
                  <strong className="text-indigo-700">
                    {formatRupiah(data.in_transit_summary.dikirim.est_net_cair)}
                  </strong>{' '}
                  • Est. Laba{' '}
                  <strong className="text-emerald-700">
                    {formatRupiah(data.in_transit_summary.dikirim.est_profit_after_ads)}
                  </strong>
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
                  {formatRupiah(data.in_transit_summary.dikirim.cod_omzet)}
                </span>
                <span className="text-[10px] text-amber-800 block">
                  {data.in_transit_summary.dikirim.cod_count} paket (pantau gagal kirim)
                </span>
              </div>
              <div className="p-2 rounded-xl bg-indigo-50/70 border border-indigo-200/70">
                <span className="text-indigo-800 font-bold block">Non-COD di Jalan</span>
                <span className="font-black text-slate-900 text-xs tabular-nums">
                  {formatRupiah(data.in_transit_summary.dikirim.non_cod_omzet)}
                </span>
                <span className="text-[10px] text-indigo-700 block">
                  {data.in_transit_summary.dikirim.non_cod_count} paket (sudah lunas)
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

          {/* Omzet Perlu Dikirim + Breakdown Per Ekspedisi */}
          <div className="xl:col-span-4 bg-white rounded-2xl border border-slate-200/90 p-4 shadow-xs space-y-3">
            <div className="flex items-start justify-between gap-2">
              <div>
                <div className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-wide text-amber-700">
                  <Clock className="w-3.5 h-3.5" />
                  Siap Kirim (Perlu Dikirim)
                </div>
                <p className="mt-1 text-xl font-black text-slate-900 tabular-nums">
                  {formatRupiah(data.in_transit_summary.perlu_dikirim.omzet)}
                </p>
                <p className="text-xs text-slate-600 mt-0.5">
                  <strong>{data.in_transit_summary.perlu_dikirim.count} paket</strong> (
                  {data.in_transit_summary.perlu_dikirim.total_pcs} pcs) • Total Berlangsung:{' '}
                  <strong className="text-indigo-700">
                    {formatRupiah(data.in_transit_summary.total_berlangsung_omzet)}
                  </strong>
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
                Omzet di Jalan Per Ekspedisi (Klik Filter)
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
                        {c.courier}{' '}
                        <span className="text-[10px] text-slate-400">({c.count} pkt)</span>
                      </span>
                      <span className="font-bold text-slate-900 tabular-nums">
                        {formatRupiah(c.omzet)}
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
                <div>
                  • Nilai Barang Retur Pending:{' '}
                  <strong className="text-rose-700">
                    {formatRupiah(data.return_validation_summary?.total_refund_at_risk ?? 0)}
                  </strong>
                </div>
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

      {/* Tab Status Horizontal ala Seller Center */}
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
        <div className="p-4 border-b border-slate-100 space-y-3">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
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
                <option value="reseller">Offline / Reseller</option>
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
                onClick={() => handleSyncApi('orders')}
                disabled={syncingAction !== null}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-gradient-to-b from-[#282623] to-[#151413] hover:from-[#34322E] hover:to-[#1E1D1B] text-[#FAF9F6] text-xs font-semibold shadow-xs disabled:opacity-60 transition-colors"
              >
                <Sparkles className={`w-3.5 h-3.5 ${syncingAction === 'orders' ? 'animate-spin' : ''}`} />
                {syncingAction === 'orders' ? 'Menarik Order…' : 'Sync Order API'}
              </button>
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
                onClick={handleExportExcel}
                disabled={!data?.orders?.length}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E2DDD3] bg-white hover:bg-[#F3F0EA] text-slate-700 text-xs font-semibold disabled:opacity-50"
              >
                <Download className="w-3.5 h-3.5 text-slate-500" />
                Excel
              </button>
              <button
                type="button"
                onClick={loadOrders}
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
                <label
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border border-indigo-200 bg-indigo-50/70 text-[11px] font-bold text-indigo-800 cursor-pointer select-none"
                  title="Otomatis pisahkan & urutkan halaman resi per Barang/Warna/SKU + tambahkan halaman Picklist Ambil Rak di depan"
                >
                  <input
                    type="checkbox"
                    checked={sortResiBySku}
                    onChange={(e) => {
                      setSortResiBySku(e.target.checked);
                      setIncludePicklistCover(e.target.checked);
                    }}
                    className="w-3.5 h-3.5 rounded border-indigo-300 text-indigo-600"
                  />
                  <span>Urut per SKU/Warna + Picklist Rak</span>
                </label>
                <select
                  value={labelDocType}
                  onChange={(e) =>
                    setLabelDocType(
                      e.target.value === 'SHIPPING_LABEL_AND_PACKING_SLIP'
                        ? 'SHIPPING_LABEL_AND_PACKING_SLIP'
                        : 'SHIPPING_LABEL'
                    )
                  }
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 bg-white text-[11px] font-semibold text-slate-700"
                  title="Format Label Resmi Thermal TikTok"
                >
                  <option value="SHIPPING_LABEL">Label Resi A6 (100×150mm)</option>
                  <option value="SHIPPING_LABEL_AND_PACKING_SLIP">Resi + Packing Slip A6</option>
                </select>
                <button
                  type="button"
                  disabled={shippingActionBusy !== null}
                  onClick={() =>
                    handleTikTokFulfillmentAction(
                      'print_labels',
                      selectedOrdersOnPage.length > 0
                        ? selectedOrdersOnPage
                        : (data?.orders ?? []).filter((o) => o.channel === 'tiktok').slice(0, 20)
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-b from-[#282623] to-[#151413] hover:from-[#34322E] hover:to-[#1E1D1B] text-[#FAF9F6] text-xs font-semibold shadow-xs disabled:opacity-60"
                  title="Gabungkan & cetak PDF Label Resi Resmi J&T/GTL langsung dari TikTok API (Thermal 100x150mm)"
                >
                  <Printer className="w-3.5 h-3.5" />
                  {shippingActionBusy === 'print'
                    ? 'Menggabungkan PDF...'
                    : selectedOrdersOnPage.length > 0
                      ? `Cetak Resi Resmi TikTok (${selectedOrdersOnPage.length})`
                      : 'Cetak Resi Resmi (20 Teratas)'}
                </button>
                {canWrite && (stage === 'perlu_dikirim' || stage === 'semua') && (
                  <button
                    type="button"
                    disabled={shippingActionBusy !== null}
                    onClick={() =>
                      handleTikTokFulfillmentAction(
                        'arrange_shipment',
                        selectedOrdersOnPage.length > 0
                          ? selectedOrdersOnPage
                          : (data?.orders ?? [])
                              .filter((o) => o.channel === 'tiktok' && o.stage === 'perlu_dikirim')
                              .slice(0, 20)
                      )
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#D8D2C6] bg-[#F5F3EE] hover:bg-[#EAE5DB] text-slate-800 text-xs font-semibold disabled:opacity-60"
                    title="Request Pickup massal ke TikTok Fulfillment API untuk pesanan Menunggu Pengiriman"
                  >
                    <Truck className="w-3.5 h-3.5 text-slate-600" />
                    {shippingActionBusy === 'arrange'
                      ? 'Mengatur Pickup...'
                      : 'Atur Pengiriman (Pickup)'}
                  </button>
                )}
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
                      <div className="text-[11px] text-slate-500">
                        Nilai: <strong className="text-rose-700">{formatRupiah(ret.refund_amount)}</strong>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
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
                Ubah filter atau klik <strong>Sync Order API</strong> untuk menarik pesanan terbaru.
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
                      {ord.stage !== 'dibatalkan' && ord.channel !== 'reseller' && (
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
                                @{formatRupiah(it.unit_price)} · HPP {formatRupiah(it.unit_hpp * it.qty)}
                              </p>
                            </div>
                          </div>
                        ))
                      ) : (
                        <p className="text-xs text-slate-500 italic">
                          Detail item ({ord.total_qty} pcs)
                        </p>
                      )}

                      {/* Info Diskon / Subsidi Harga Jual Per Pesanan */}
                      {(fb.seller_discount > 0 || fb.platform_discount > 0) && (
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
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        {ord.stage !== 'dibatalkan' && (
                          <button
                            type="button"
                            onClick={() => toggleOrderDetail(ord.id)}
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-semibold transition-colors ${
                              expandAllDetails || expandedDetailIds.has(ord.id)
                                ? 'bg-indigo-600 text-white border-indigo-600'
                                : 'border-indigo-200 bg-indigo-50/70 hover:bg-indigo-100 text-indigo-800'
                            }`}
                            title="Lihat Detail penyelesaian pembayaran persis TikTok Seller Center + HPP & Estimasi Laba"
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
                        {ord.channel === 'tiktok' &&
                          (ord.stage === 'perlu_dikirim' || ord.stage === 'dikirim') && (
                            <button
                              type="button"
                              disabled={shippingActionBusy !== null}
                              onClick={() => handleTikTokFulfillmentAction('print_labels', [ord])}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-semibold disabled:opacity-50"
                              title="Cetak PDF Label Resi Resmi TikTok (Thermal A6 100x150mm)"
                            >
                              <Printer className="w-3 h-3" />
                              Resi Resmi A6
                            </button>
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
                  {ord.stage !== 'dibatalkan' && fb.items && fb.items.length > 0 && (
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

                  {/* Panel "Detail penyelesaian pembayaran" (Persis TikTok Seller Center) + HPP, Biaya Ads & Estimasi Laba */}
                  {ord.stage !== 'dibatalkan' &&
                    (expandAllDetails || expandedDetailIds.has(ord.id)) && (() => {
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
                                      {fb.gmv_max_ads_fee > 0
                                        ? `Tambahan Ads Harian (di luar GMV Max)`
                                        : `Estimasi Biaya Ads (${ord.ads_pct}%)`}
                                    </span>
                                    <span className="font-semibold">
                                      -{formatRupiah(extraAdsDeducted)}
                                    </span>
                                  </div>
                                  {fb.gmv_max_ads_fee > 0 && (
                                    <p className="text-[10px] text-slate-400">
                                      Total beban Ads pesanan: {formatRupiah(ord.ads_cost)} (
                                      {ord.ads_pct}%) — GMV Max {formatRupiah(fb.gmv_max_ads_fee)}{' '}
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
    </div>
  );
}
