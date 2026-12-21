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
  Printer,
  Percent,
  Megaphone,
  BadgeCheck,
} from 'lucide-react';
import { formatRupiah, formatTanggalID } from '@/lib/format';
import { getCourierTrackingUrl } from '@/lib/courier-detector';
import { escapeHtml } from '@/lib/number-parser';
import type { OrderFeeBreakdown } from '@/lib/marketplace-fees';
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
    total_admin_fee: number;
    avg_fee_pct: number;
    total_net_settlement: number;
    total_hpp: number;
    total_ads: number;
    acos_pct: number;
    roas: number;
    est_profit: number;
    net_profit_after_ads: number;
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
    activeCls: 'border-indigo-600 text-indigo-700 bg-indigo-50/70',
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
  const [selectedOrderNos, setSelectedOrderNos] = useState<Set<string>>(new Set());

  const [data, setData] = useState<SellerCenterResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncingAction, setSyncingAction] = useState<'orders' | 'finance' | null>(null);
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

  async function handleSyncApi(kind: 'orders' | 'finance') {
    setSyncingAction(kind);
    setToast(null);
    try {
      const res = await fetch('/api/integrasi/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: kind === 'orders' ? 'sync_orders' : 'sync_finance',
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

  function handlePrintOrders(ordersToPrint: SellerOrderCard[]) {
    if (ordersToPrint.length === 0) return;
    const w = window.open('', '_blank', 'width=820,height=920');
    if (!w) return;

    const cardsHtml = ordersToPrint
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
      Biaya_Ads_GMVMax_Rp: o.fee_breakdown.gmv_max_ads_fee,
      Komisi_Affiliate_Rp: o.fee_breakdown.affiliate_commission,
      Total_Potongan_Rp: o.admin_fee,
      Potongan_Persen: o.admin_fee_pct,
      Dana_Cair_Rp: o.net_amount,
      HPP_Rp: o.total_hpp,
      Laba_Bersih_Rp: o.est_profit,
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
      {/* 5 KPI Seller Center Modern: Omzet | Potongan % | Dana Cair | Biaya Ads | Net Profit */}
      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-5 gap-3">
        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-500">Omzet Aktual ({summary.total_orders})</span>
            <span className="w-7 h-7 rounded-lg bg-indigo-50 text-indigo-600 flex items-center justify-center">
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

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-500">Biaya Admin &amp; Program</span>
            <span className="w-7 h-7 rounded-lg bg-amber-50 text-amber-600 flex items-center justify-center">
              <Percent className="w-3.5 h-3.5" />
            </span>
          </div>
          <p className="mt-1.5 text-xl font-bold text-amber-700 tabular-nums">
            -{formatRupiah(summary.total_admin_fee)}
          </p>
          <p className="mt-0.5 text-[11px] font-semibold text-amber-700">
            Rata-rata {summary.avg_fee_pct}% dari omzet
          </p>
        </div>

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-500">Dana Cair Bersih</span>
            <span className="w-7 h-7 rounded-lg bg-sky-50 text-sky-600 flex items-center justify-center">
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

        <div className="bg-white rounded-2xl border border-slate-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-slate-500">Biaya Iklan / Ads</span>
            <span className="w-7 h-7 rounded-lg bg-fuchsia-50 text-fuchsia-600 flex items-center justify-center">
              <Megaphone className="w-3.5 h-3.5" />
            </span>
          </div>
          <p className="mt-1.5 text-xl font-bold text-fuchsia-700 tabular-nums">
            -{formatRupiah(summary.total_ads)}
          </p>
          <p className="mt-0.5 text-[11px] text-slate-500 tabular-nums">
            ACOS {summary.acos_pct}% · ROAS {summary.roas}x
          </p>
        </div>

        <div className="bg-gradient-to-br from-indigo-600 to-violet-700 text-white rounded-2xl p-4 shadow-sm">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-semibold text-indigo-100">Laba Bersih Riil</span>
            <span className="w-7 h-7 rounded-lg bg-white/15 text-white flex items-center justify-center">
              <TrendingUp className="w-3.5 h-3.5" />
            </span>
          </div>
          <p className="mt-1.5 text-xl font-bold tabular-nums">
            {formatRupiah(summary.net_profit_after_ads)}
          </p>
          <p className="mt-0.5 text-[11px] text-indigo-100 font-medium">
            Dana Cair − HPP − Ads
          </p>
        </div>
      </div>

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
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-semibold shadow-xs disabled:opacity-60 transition-colors"
              >
                <Sparkles className={`w-3.5 h-3.5 ${syncingAction === 'orders' ? 'animate-spin' : ''}`} />
                {syncingAction === 'orders' ? 'Menarik Order…' : 'Sync Order API'}
              </button>
              <button
                type="button"
                onClick={() => handleSyncApi('finance')}
                disabled={syncingAction !== null}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-violet-200 bg-violet-50 hover:bg-violet-100 text-violet-800 text-xs font-semibold disabled:opacity-60"
                title="Tarik rincian potongan aktual & GMV Max Ads dari TikTok Finance API"
              >
                <Percent className={`w-3.5 h-3.5 ${syncingAction === 'finance' ? 'animate-spin' : ''}`} />
                {syncingAction === 'finance' ? 'Sync Biaya…' : 'Sync Biaya & Ads'}
              </button>
              {onOpenScanner && (
                <button
                  type="button"
                  onClick={onOpenScanner}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold"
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

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() =>
                    handlePrintOrders(
                      selectedOrdersOnPage.length > 0
                        ? selectedOrdersOnPage
                        : (data?.orders ?? []).slice(0, 10)
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-semibold shadow-xs"
                >
                  <Printer className="w-3.5 h-3.5" />
                  {selectedOrdersOnPage.length > 0
                    ? `Print Pesanan Terpilih (${selectedOrdersOnPage.length})`
                    : `Print 10 Pesanan Teratas`}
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

                    <div className="flex items-center gap-2">
                      <span className="text-slate-600 font-medium">{ord.customer_name}</span>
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
                      {ord.return_info?.reason && (
                        <p className="text-[11px] text-orange-700 font-medium">
                          Retur: {ord.return_info.reason}
                        </p>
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
                        <div className="flex items-center justify-between lg:justify-end gap-2 text-xs pt-0.5 border-t border-slate-100">
                          <span className="text-slate-600 font-medium">Dana Cair:</span>
                          <span className="font-bold text-indigo-700">
                            {formatRupiah(ord.net_amount)}
                          </span>
                        </div>
                        <div className="flex items-center justify-between lg:justify-end gap-2 text-[11px]">
                          <span className="text-slate-500">
                            HPP {formatRupiah(ord.total_hpp)} · Laba:
                          </span>
                          <span
                            className={
                              ord.est_profit >= 0
                                ? 'text-emerald-600 font-bold'
                                : 'text-rose-600 font-bold'
                            }
                          >
                            {ord.est_profit >= 0 ? '+' : ''}
                            {formatRupiah(ord.est_profit)}
                          </span>
                        </div>
                      </div>

                      <div className="flex flex-wrap items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handlePrintOrders([ord])}
                          className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border border-slate-200 bg-white hover:bg-slate-50 text-slate-700 text-[11px] font-semibold"
                          title="Cetak slip pesanan & packing"
                        >
                          <Printer className="w-3 h-3" />
                          Print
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

                  {/* Rincian Biaya Admin / Program / Ads / Affiliate (%) Strip */}
                  {ord.stage !== 'dibatalkan' && fb.items && fb.items.length > 0 && (
                    <div className="px-4 py-2 bg-slate-50/60 border-t border-slate-100 flex flex-wrap items-center gap-1.5">
                      <span className="text-[10px] font-bold uppercase tracking-wide text-slate-400 mr-1">
                        Rincian Potongan:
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
