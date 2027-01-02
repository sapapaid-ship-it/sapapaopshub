'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  History,
  X,
  RefreshCw,
  Search,
  Printer,
  Truck,
  ShieldAlert,
  RotateCcw,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Copy,
  Check,
  Download,
  UserCheck,
  Package,
  FileText,
} from 'lucide-react';

interface PrintHistoryBatch {
  id: string;
  created_at: string;
  started_at?: string;
  batch_group_id?: string | null;
  requested_total?: number;
  wave_count?: number;
  actor_name: string;
  actor_username: string;
  actor_role: string;
  action:
    | 'arrange_and_print'
    | 'print_labels'
    | 'arrange_shipment'
    | 'reprint_override'
    | 'print_slip'
    | 'mark_printed'
    | 'mark_unprinted'
    | 'sync_baseline';
  label: string;
  summary: string;
  channel?: 'tiktok' | 'shopee' | 'lazada' | 'mixed' | null;
  arranged_count: number;
  printed_count: number;
  blocked_count: number;
  total_pages: number;
  picklist_pages?: number;
  total_pcs?: number;
  has_resi_pdf?: boolean;
  has_picklist_pdf?: boolean;
  handover_method?: string | null;
  doc_type?: string | null;
  reprint_reason?: string | null;
  order_nos: string[];
  top_skus?: Array<{ sku: string; qty: number; packages: number }>;
}

interface PrintedOrderLog {
  order_no: string;
  printed_at: string;
  printed_by: string;
  print_count: number;
  doc_type: 'label' | 'slip' | 'manual';
  reprint_reason: string | null;
  package_id: string | null;
  source: 'ops_hub' | 'seller_center';
  tracking_no: string | null;
  courier: string;
  delivery_status: string;
  item_summary: string;
  customer_name: string;
  channel: string;
  order_date: string;
  order_status: string;
}

interface PrintHistoryResponse {
  ok: boolean;
  summary: {
    total_batches: number;
    today_batches: number;
    today_arranged: number;
    today_printed_ops: number;
    total_printed_orders: number;
    ops_hub_orders_count: number;
    reprint_orders_count: number;
    auto_sync_sc_count: number;
  };
  batches: PrintHistoryBatch[];
  printed_orders: PrintedOrderLog[];
}

function formatWibDateTime(iso: string | null | undefined): string {
  if (!iso) return '-';
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return String(iso);
  const d = new Date(ms + 7 * 3600 * 1000);
  const dd = String(d.getUTCDate()).padStart(2, '0');
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des'];
  const mm = months[d.getUTCMonth()] || '';
  const hh = String(d.getUTCHours()).padStart(2, '0');
  const mi = String(d.getUTCMinutes()).padStart(2, '0');
  return `${dd} ${mm}, ${hh}:${mi} WIB`;
}

const ACTION_BADGE: Record<
  PrintHistoryBatch['action'],
  { cls: string; icon: React.ComponentType<{ className?: string }> }
> = {
  arrange_and_print: {
    cls: 'bg-[#1C1B19] text-[#FAF9F6] border-[#1C1B19]',
    icon: Printer,
  },
  print_labels: {
    cls: 'bg-emerald-50 text-emerald-900 border-emerald-200',
    icon: Printer,
  },
  arrange_shipment: {
    cls: 'bg-sky-50 text-sky-900 border-sky-200',
    icon: Truck,
  },
  reprint_override: {
    cls: 'bg-amber-50 text-amber-900 border-amber-300',
    icon: ShieldAlert,
  },
  print_slip: {
    cls: 'bg-[#F4F1EA] text-[#2D2A26] border-[#DDD7CB]',
    icon: FileText,
  },
  mark_printed: {
    cls: 'bg-emerald-50/70 text-emerald-800 border-emerald-200',
    icon: CheckCircle2,
  },
  mark_unprinted: {
    cls: 'bg-stone-100 text-stone-700 border-stone-300',
    icon: RotateCcw,
  },
  sync_baseline: {
    cls: 'bg-stone-100 text-stone-700 border-stone-300',
    icon: RefreshCw,
  },
};

export default function RiwayatPrintModal({
  open,
  onClose,
  onSelectOrderNo,
  onRefreshOrders,
}: {
  open: boolean;
  onClose: () => void;
  onSelectOrderNo?: (orderNo: string) => void;
  onRefreshOrders?: () => void;
}) {
  const [tab, setTab] = useState<'batches' | 'orders'>('batches');
  const [filter, setFilter] = useState<'all' | 'ops_hub' | 'reprint' | 'seller_center'>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [data, setData] = useState<PrintHistoryResponse | null>(null);
  const [expandedBatchIds, setExpandedBatchIds] = useState<Set<string>>(new Set());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const [pdfBusyKey, setPdfBusyKey] = useState<string | null>(null);
  const [reprintPrompt, setReprintPrompt] = useState<{
    key: string;
    title: string;
    orderNos: string[];
    reason: string;
  } | null>(null);

  useEffect(() => {
    const t = setTimeout(() => setDebouncedSearch(search.trim()), 260);
    return () => clearTimeout(t);
  }, [search]);

  const loadHistory = useCallback(async () => {
    if (!open) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (debouncedSearch) qs.set('q', debouncedSearch);
      if (filter !== 'all') qs.set('filter', filter);
      qs.set('limit', '200');
      const res = await fetch(`/api/orders/print-history?${qs.toString()}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (!json.ok) {
        setError(json.error || 'Gagal memuat riwayat atur pesanan & print resi.');
      } else {
        setData(json as PrintHistoryResponse);
      }
    } catch {
      setError('Gagal terhubung ke server saat memuat riwayat print.');
    } finally {
      setLoading(false);
    }
  }, [open, debouncedSearch, filter]);

  useEffect(() => {
    if (open) {
      void loadHistory();
    }
  }, [open, loadHistory]);

  if (!open) return null;

  function handleCopy(text: string) {
    if (!text) return;
    void navigator.clipboard.writeText(text);
    setCopiedKey(text);
    setTimeout(() => setCopiedKey((prev) => (prev === text ? null : prev)), 1500);
  }

  function toggleBatchExpand(id: string) {
    setExpandedBatchIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function readCustomResiPrefs(): { enabled: boolean; title?: string; text?: string } {
    try {
      const raw = localStorage.getItem('sapapa_custom_resi_unboxing_v1');
      if (!raw) return { enabled: true };
      const parsed = JSON.parse(raw) as { enabled?: boolean; title?: string; text?: string };
      return {
        enabled: typeof parsed.enabled === 'boolean' ? parsed.enabled : true,
        title: parsed.title || undefined,
        text: parsed.text || undefined,
      };
    } catch {
      return { enabled: true };
    }
  }

  async function executeOpenBatchPdf(params: {
    key: string;
    title: string;
    orderNos: string[];
    allowReprint: boolean;
    reprintReason?: string;
  }) {
    const cleanAll = Array.from(
      new Set(params.orderNos.map((x) => String(x || '').trim()).filter(Boolean))
    );
    const tiktokNos = cleanAll.filter((x) => /^\d{8,}$/.test(x));
    const shopeeNos = cleanAll.filter((x) => !/^\d{8,}$/.test(x) && /^[A-Z0-9]{10,24}$/i.test(x));

    if (tiktokNos.length === 0 && shopeeNos.length === 0) {
      setToast({
        type: 'error',
        text: 'Tidak ada nomor pesanan TikTok/Shopee yang valid pada riwayat ini untuk dibuka PDF-nya.',
      });
      return;
    }

    setPdfBusyKey(params.key);
    setToast(null);
    try {
      const customPrefs = readCustomResiPrefs();
      const CHUNK_SIZE = 25;
      const batchGroupId = `bg_rep_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
      const jobs: Array<{ ch: 'tiktok' | 'shopee'; endpoint: string; docType: string; nos: string[] }> = [];
      for (let i = 0; i < tiktokNos.length; i += CHUNK_SIZE) {
        jobs.push({
          ch: 'tiktok',
          endpoint: '/api/fulfillment/tiktok-ship',
          docType: 'SHIPPING_LABEL',
          nos: tiktokNos.slice(i, i + CHUNK_SIZE),
        });
      }
      for (let i = 0; i < shopeeNos.length; i += CHUNK_SIZE) {
        jobs.push({
          ch: 'shopee',
          endpoint: '/api/fulfillment/shopee-ship',
          docType: 'THERMAL_AIR_WAYBILL',
          nos: shopeeNos.slice(i, i + CHUNK_SIZE),
        });
      }

      let openedAny = false;
      let blockedAny = false;
      const msgs: string[] = [];
      const errs: string[] = [];
      const pdfChunksByCh: Record<'tiktok' | 'shopee', Uint8Array[]> = { tiktok: [], shopee: [] };

      for (const job of jobs) {
        const res = await fetch(job.endpoint, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'print_labels',
            order_nos: job.nos,
            batch_group_id: batchGroupId,
            requested_total: job.ch === 'tiktok' ? tiktokNos.length : shopeeNos.length,
            document_type: job.docType,
            document_size: 'A6',
            sort_by_sku: true,
            include_picklist_cover: job.nos.length > 1,
            include_unboxing_notice: customPrefs.enabled,
            unboxing_title: customPrefs.title,
            unboxing_text: customPrefs.text,
            allow_reprint: params.allowReprint,
            reprint_reason: params.allowReprint ? params.reprintReason : undefined,
          }),
        });
        const json = await res.json();

        if (json.ok && json.pdf_base64) {
          openedAny = true;
          const binary = atob(json.pdf_base64);
          const bytes = new Uint8Array(binary.length);
          for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
          pdfChunksByCh[job.ch].push(bytes);
          if (json.message) msgs.push(json.message);
        } else if (json.double_print_blocked && !params.allowReprint) {
          blockedAny = true;
        } else {
          errs.push(json.error || json.message || 'Gagal membuka PDF resi.');
        }
      }

      for (const chKey of ['tiktok', 'shopee'] as const) {
        const chunks = pdfChunksByCh[chKey];
        if (chunks.length === 0) continue;
        let finalBytes: Uint8Array;
        if (chunks.length === 1) {
          finalBytes = chunks[0];
        } else {
          const { PDFDocument } = await import('pdf-lib');
          const combined = await PDFDocument.create();
          for (const chunkBytes of chunks) {
            const src = await PDFDocument.load(chunkBytes);
            const copied = await combined.copyPages(src, src.getPageIndices());
            for (const pg of copied) combined.addPage(pg);
          }
          finalBytes = await combined.save();
        }
        const safeBuf = new Uint8Array(finalBytes.byteLength);
        safeBuf.set(finalBytes);
        const blob = new Blob([safeBuf], { type: 'application/pdf' });
        const url = URL.createObjectURL(blob);
        window.open(url, '_blank', 'noopener,noreferrer');
      }

      if (openedAny) {
        setReprintPrompt(null);
        setToast({
          type: 'success',
          text: msgs.join(' | ') || 'Berhasil membuka PDF resi.',
        });
        await loadHistory();
        onRefreshOrders?.();
      } else if (blockedAny) {
        setReprintPrompt({
          key: params.key,
          title: params.title,
          orderNos: [...tiktokNos, ...shopeeNos],
          reason: 'PDF gagal terbuka / pop-up diblokir browser',
        });
        setToast({
          type: 'error',
          text: 'Pesanan di batch ini sudah tercatat pernah dicetak. Pilih alasan di bawah untuk membuka PDF secara terkontrol.',
        });
      } else {
        setToast({
          type: 'error',
          text: errs.join(' | ') || 'Gagal membuka PDF resi untuk batch ini.',
        });
      }
    } catch {
      setToast({
        type: 'error',
        text: 'Terjadi kesalahan jaringan saat mengambil PDF resi dari marketplace.',
      });
    } finally {
      setPdfBusyKey(null);
    }
  }

  async function handleExportExcel() {
    if (!data) return;
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const batchRows = data.batches.map((b) => ({
      Waktu_WIB: formatWibDateTime(b.created_at),
      Aksi: b.label,
      Staff: b.actor_name,
      Role: b.actor_role,
      Paket_Diatur: b.arranged_count,
      Label_Dicetak: b.printed_count,
      Diblokir_AntiDoublePrint: b.blocked_count,
      Total_Halaman: b.total_pages,
      Metode: b.handover_method || '-',
      Alasan_Reprint: b.reprint_reason || '-',
      Ringkasan: b.summary,
      Daftar_No_Pesanan: b.order_nos.join(', '),
    }));
    const orderRows = data.printed_orders.map((o) => ({
      Waktu_Print_WIB: formatWibDateTime(o.printed_at),
      No_Pesanan: o.order_no,
      Channel: o.channel.toUpperCase(),
      Pembeli: o.customer_name,
      Kurir: o.courier,
      No_Resi: o.tracking_no || '-',
      Item_SKU: o.item_summary,
      Dicetak_Oleh: o.printed_by,
      Sumber: o.source === 'seller_center' ? 'Seller Center (Auto-Sync)' : 'SAPAOPSHUB',
      Jumlah_Cetak: o.print_count,
      Jenis_Dokumen: o.doc_type,
      Alasan_Cetak_Ulang: o.reprint_reason || '-',
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(batchRows), 'Riwayat Batch');
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(orderRows), 'Log Per Pesanan');
    XLSX.writeFile(wb, `SAPAPA-Riwayat-Atur-Print-Resi.xlsx`);
  }

  const summary = data?.summary ?? {
    total_batches: 0,
    today_batches: 0,
    today_arranged: 0,
    today_printed_ops: 0,
    total_printed_orders: 0,
    ops_hub_orders_count: 0,
    reprint_orders_count: 0,
    auto_sync_sc_count: 0,
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-[#1C1B19]/50 backdrop-blur-[2px] flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] bg-[#FAF9F6] border border-[#DFD9CE] rounded-2xl shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="px-5 py-4 bg-gradient-to-r from-[#1E1D1A] via-[#272521] to-[#1E1D1A] text-[#FAF9F6] flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-9 h-9 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center shrink-0">
              <History className="w-4.5 h-4.5 text-[#F4F1EA]" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold tracking-tight truncate">
                Riwayat Atur Pesanan &amp; Print Resi
              </h2>
              <p className="text-[11px] text-stone-300 truncate">
                Jejak audit batch atur pengiriman, cetak label thermal, cetak ulang terkontrol &amp; status per pesanan
              </p>
            </div>
          </div>
          <div className="flex items-center gap-1.5 shrink-0">
            <button
              type="button"
              onClick={handleExportExcel}
              disabled={!data || (data.batches.length === 0 && data.printed_orders.length === 0)}
              className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-xs font-semibold text-[#FAF9F6] disabled:opacity-40 transition-colors"
              title="Unduh Excel Riwayat Batch & Log Per Pesanan"
            >
              <Download className="w-3.5 h-3.5" />
              <span className="hidden sm:inline">Excel</span>
            </button>
            <button
              type="button"
              onClick={loadHistory}
              disabled={loading}
              className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-[#FAF9F6] disabled:opacity-50 transition-colors"
              title="Muat ulang riwayat"
            >
              <RefreshCw className={`w-4 h-4 ${loading ? 'animate-spin' : ''}`} />
            </button>
            <button
              type="button"
              onClick={onClose}
              className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-[#FAF9F6] transition-colors"
              aria-label="Tutup riwayat"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* 4 KPI Ringkas */}
        <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 px-5 py-3.5 bg-[#F4F1EA]/70 border-b border-[#E5E1D8]">
          <div className="bg-white rounded-xl border border-[#E5E1D8] px-3.5 py-2.5">
            <p className="text-[10.5px] font-semibold text-[#6B675E]">Batch Hari Ini</p>
            <p className="text-lg font-bold text-[#1C1B19] tabular-nums mt-0.5">
              {summary.today_batches.toLocaleString('id-ID')}
              <span className="text-[11px] font-medium text-[#7D786E] ml-1">
                / {summary.total_batches} total
              </span>
            </p>
          </div>
          <div className="bg-white rounded-xl border border-[#E5E1D8] px-3.5 py-2.5">
            <p className="text-[10.5px] font-semibold text-[#6B675E]">Diatur / Print Hari Ini</p>
            <p className="text-lg font-bold text-[#1C1B19] tabular-nums mt-0.5">
              {summary.today_arranged.toLocaleString('id-ID')}
              <span className="text-xs font-normal text-[#7D786E] mx-1">diatur ·</span>
              <span className="text-emerald-700">{summary.today_printed_ops.toLocaleString('id-ID')}</span>
              <span className="text-[11px] font-medium text-[#7D786E] ml-1">print</span>
            </p>
          </div>
          <div className="bg-white rounded-xl border border-[#E5E1D8] px-3.5 py-2.5">
            <p className="text-[10.5px] font-semibold text-[#6B675E]">Tercatat Sudah Print</p>
            <p className="text-lg font-bold text-[#1C1B19] tabular-nums mt-0.5">
              {summary.total_printed_orders.toLocaleString('id-ID')}
              <span className="text-[11px] font-medium text-[#7D786E] ml-1">
                ({summary.ops_hub_orders_count} Ops Hub)
              </span>
            </p>
          </div>
          <div className="bg-white rounded-xl border border-[#E5E1D8] px-3.5 py-2.5">
            <p className="text-[10.5px] font-semibold text-[#6B675E]">Cetak Ulang (&gt;1x)</p>
            <p
              className={`text-lg font-bold tabular-nums mt-0.5 ${
                summary.reprint_orders_count > 0 ? 'text-amber-700' : 'text-emerald-700'
              }`}
            >
              {summary.reprint_orders_count.toLocaleString('id-ID')}
              <span className="text-[11px] font-medium text-[#7D786E] ml-1">pesanan</span>
            </p>
          </div>
        </div>

        {/* Tab & Filter Bar */}
        <div className="px-5 py-3 bg-white border-b border-[#EAE6DD] flex flex-wrap items-center justify-between gap-2.5">
          <div className="inline-flex rounded-xl border border-[#E2DDD3] bg-[#F4F1EA] p-0.5">
            <button
              type="button"
              onClick={() => setTab('batches')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                tab === 'batches'
                  ? 'bg-[#1C1B19] text-[#FAF9F6] shadow-2xs'
                  : 'text-[#524F48] hover:text-[#1C1B19]'
              }`}
            >
              <Printer className="w-3.5 h-3.5" />
              Riwayat Batch ({data?.batches.length ?? 0})
            </button>
            <button
              type="button"
              onClick={() => setTab('orders')}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
                tab === 'orders'
                  ? 'bg-[#1C1B19] text-[#FAF9F6] shadow-2xs'
                  : 'text-[#524F48] hover:text-[#1C1B19]'
              }`}
            >
              <Package className="w-3.5 h-3.5" />
              Log Per Pesanan ({data?.printed_orders.length ?? 0})
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2 flex-1 justify-end min-w-[240px]">
            <div className="flex items-center gap-1">
              {(
                [
                  { k: 'all', label: 'Semua' },
                  { k: 'ops_hub', label: 'Ops Hub' },
                  { k: 'reprint', label: 'Cetak Ulang' },
                  { k: 'seller_center', label: 'Auto-Sync SC' },
                ] as const
              ).map((opt) => (
                <button
                  key={opt.k}
                  type="button"
                  onClick={() => setFilter(opt.k)}
                  className={`px-2.5 py-1 rounded-lg text-[11px] font-semibold border transition-colors ${
                    filter === opt.k
                      ? 'bg-[#2C2A26] text-white border-[#2C2A26]'
                      : 'bg-[#FAF9F6] text-[#524F48] border-[#E2DDD3] hover:bg-[#F3F0EA]'
                  }`}
                >
                  {opt.label}
                </button>
              ))}
            </div>

            <div className="relative flex-1 min-w-[180px] max-w-xs">
              <Search className="w-3.5 h-3.5 text-[#858076] absolute left-2.5 top-1/2 -translate-y-1/2" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari No. Pesanan, Resi, SKU, Staff…"
                className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-[#E2DDD3] bg-[#FAF9F6] focus:bg-white focus:border-[#1C1B19] text-xs"
              />
            </div>
          </div>
        </div>

        {/* Content Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {toast && (
            <div
              className={`p-3 rounded-xl border text-xs font-medium flex items-center justify-between gap-2 ${
                toast.type === 'success'
                  ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                  : 'bg-amber-50 border-amber-200 text-amber-900'
              }`}
            >
              <span>{toast.text}</span>
              <button
                type="button"
                onClick={() => setToast(null)}
                className="text-current opacity-60 hover:opacity-100 shrink-0"
                aria-label="Tutup pesan"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {reprintPrompt && (
            <div className="p-4 rounded-2xl bg-amber-50/90 border border-amber-300 space-y-2.5 shadow-xs">
              <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-2 text-amber-950">
                  <ShieldAlert className="w-4 h-4 text-amber-700 shrink-0" />
                  <div>
                    <p className="text-xs font-bold">
                      Konfirmasi Buka / Cetak Ulang PDF — {reprintPrompt.title} ({reprintPrompt.orderNos.length} pesanan)
                    </p>
                    <p className="text-[11px] text-amber-800">
                      Label akan diberi stempel pengaman <strong>[CETAK ULANG]</strong> di bagian atas &amp; dicatat di log audit agar gudang tidak double packing.
                    </p>
                  </div>
                </div>
                <button
                  type="button"
                  onClick={() => setReprintPrompt(null)}
                  className="p-1 rounded-lg hover:bg-amber-100 text-amber-800"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              </div>
              <div className="flex flex-wrap gap-1.5">
                {[
                  'PDF gagal terbuka / pop-up diblokir browser',
                  'Kertas thermal habis / macet saat cetak',
                  'Resi sebelumnya hanya cetak Slip internal',
                  'Label rusak / tinta pudar',
                ].map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    onClick={() => setReprintPrompt((prev) => (prev ? { ...prev, reason: preset } : null))}
                    className={`px-2.5 py-1 rounded-lg border text-[11px] font-medium transition-colors ${
                      reprintPrompt.reason === preset
                        ? 'bg-[#1C1B19] text-white border-[#1C1B19]'
                        : 'bg-white text-amber-950 border-amber-200 hover:bg-amber-100/60'
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <input
                  type="text"
                  value={reprintPrompt.reason}
                  onChange={(e) =>
                    setReprintPrompt((prev) => (prev ? { ...prev, reason: e.target.value } : null))
                  }
                  placeholder="Tulis alasan buka ulang PDF (min. 3 karakter)..."
                  className="flex-1 min-w-[200px] px-3 py-1.5 rounded-xl border border-amber-300 bg-white text-xs text-[#1C1B19]"
                />
                <button
                  type="button"
                  disabled={pdfBusyKey !== null || reprintPrompt.reason.trim().length < 3}
                  onClick={() =>
                    executeOpenBatchPdf({
                      key: reprintPrompt.key,
                      title: reprintPrompt.title,
                      orderNos: reprintPrompt.orderNos,
                      allowReprint: true,
                      reprintReason: reprintPrompt.reason.trim(),
                    })
                  }
                  className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold disabled:opacity-50"
                >
                  <Printer className="w-3.5 h-3.5" />
                  {pdfBusyKey === reprintPrompt.key
                    ? 'Menggabungkan PDF...'
                    : `Buka PDF Sekarang (${reprintPrompt.orderNos.length})`}
                </button>
              </div>
            </div>
          )}

          {error && (
            <div className="p-3 rounded-xl bg-rose-50 border border-rose-200 text-xs text-rose-800 font-medium">
              {error}
            </div>
          )}

          {loading && !data ? (
            <div className="py-12 text-center text-xs text-[#6B675E]">
              Memuat riwayat atur pengiriman &amp; print resi…
            </div>
          ) : tab === 'batches' ? (
            (data?.batches.length ?? 0) === 0 ? (
              <div className="py-12 text-center bg-white rounded-2xl border border-[#E5E1D8] p-6">
                <History className="w-8 h-8 text-stone-300 mx-auto mb-2" />
                <p className="text-sm font-semibold text-[#1C1B19]">
                  Belum ada riwayat batch yang cocok
                </p>
                <p className="text-xs text-[#6B675E] mt-1">
                  Setiap aksi Atur Pengiriman, Print Resi Massal, Cetak Ulang, dan Reset Print otomatis tercatat di sini.
                </p>
              </div>
            ) : (
              <div className="space-y-2.5">
                {data!.batches.map((b) => {
                  const style = ACTION_BADGE[b.action] || ACTION_BADGE.print_labels;
                  const Icon = style.icon;
                  const expanded = expandedBatchIds.has(b.id);
                  const hasDetails = b.order_nos.length > 0 || (b.top_skus?.length ?? 0) > 0;
                  const printableOrderNos = b.order_nos.filter(
                    (ono) => /^\d{8,}$/.test(ono) || /^[A-Z0-9]{10,24}$/i.test(ono)
                  );
                  const canOpenPdf = printableOrderNos.length > 0;
                  const isArrangeOnly = b.action === 'arrange_shipment' || b.action === 'mark_unprinted';
                  const isBusyThis = pdfBusyKey === b.id;
                  return (
                    <div
                      key={b.id}
                      className="bg-white rounded-2xl border border-[#E5E1D8] p-3.5 shadow-2xs hover:border-[#CFC8BA] transition-colors"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
                          {b.channel && b.channel !== 'mixed' && (
                            <span
                              className={`px-2 py-0.5 rounded-md text-[10px] font-extrabold uppercase ${
                                b.channel === 'shopee'
                                  ? 'bg-orange-500 text-white'
                                  : b.channel === 'lazada'
                                    ? 'bg-blue-600 text-white'
                                    : 'bg-slate-900 text-white'
                              }`}
                            >
                              {b.channel === 'shopee'
                                ? 'Shopee'
                                : b.channel === 'tiktok'
                                  ? 'TikTok'
                                  : b.channel}
                            </span>
                          )}
                          <span
                            className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg border text-[11px] font-bold ${style.cls}`}
                          >
                            <Icon className="w-3.5 h-3.5" />
                            {b.label}
                          </span>
                          <span className="inline-flex items-center gap-1 text-xs font-semibold text-[#1C1B19]">
                            <UserCheck className="w-3.5 h-3.5 text-[#7D786E]" />
                            {b.actor_name}
                          </span>
                          <span className="text-[11px] text-[#7D786E]">
                            · {formatWibDateTime(b.created_at)}
                          </span>
                        </div>

                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-semibold tabular-nums">
                          {(() => {
                            const batchQty =
                              b.action === 'arrange_shipment'
                                ? b.arranged_count
                                : b.printed_count || b.arranged_count || b.order_nos.length;
                            return batchQty > 0 ? (
                              <span className="px-2.5 py-0.5 rounded-full bg-[#1C1B19] text-[#FAF9F6] font-bold">
                                Batch {batchQty} Paket
                                {b.requested_total && b.requested_total > batchQty
                                  ? ` / ${b.requested_total}`
                                  : ''}
                              </span>
                            ) : null;
                          })()}
                          {(b.wave_count ?? 1) > 1 && (
                            <span
                              className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-800 border border-indigo-200"
                              title="Digabung otomatis menjadi 1 PDF utuh dari beberapa gelombang cetak"
                            >
                              {b.wave_count} gelombang → 1 PDF
                            </span>
                          )}
                          {b.arranged_count > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-sky-50 text-sky-900 border border-sky-200">
                              {b.arranged_count} diatur
                            </span>
                          )}
                          {b.printed_count > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-900 border border-emerald-200">
                              {b.printed_count} {b.action === 'mark_unprinted' ? 'direset' : 'diprint'}
                            </span>
                          )}
                          {b.total_pages > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-[#F4F1EA] text-[#3F3C37] border border-[#E2DDD3]">
                              {b.total_pages} hal. resi
                            </span>
                          )}
                          {b.blocked_count > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200">
                              {b.blocked_count} diblokir
                            </span>
                          )}

                          {/* Tombol Buka PDF Resi Tersimpan (1-Klik langsung dari Arsip Storage — otomatis digabung utuh bila multi-gelombang!) */}
                          {b.has_resi_pdf && (
                            <a
                              href={`/api/orders/print-history?pdf=resi&entry_id=${encodeURIComponent(b.id)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-emerald-700 hover:bg-emerald-800 text-white text-[11px] font-bold transition-colors"
                              title="Buka file PDF Resi A6 utuh untuk seluruh paket pada batch ini"
                            >
                              <Printer className="w-3 h-3" />
                              PDF Resi{b.total_pages > 0 ? ` (${b.total_pages})` : ''}
                            </a>
                          )}

                          {/* Tombol Buka PDF Picklist A4 Terpisah (Tersimpan / Generate Otomatis!) */}
                          {b.has_picklist_pdf && (
                            <a
                              href={`/api/orders/print-history?pdf=picklist&entry_id=${encodeURIComponent(b.id)}`}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1C1B19] hover:bg-[#32302C] text-[#FAF9F6] text-[11px] font-bold transition-colors"
                              title="Buka file PDF Picklist Ambil Rak A4 terpisah untuk batch ini"
                            >
                              <FileText className="w-3 h-3" />
                              PDF Picklist
                            </a>
                          )}

                          {/* Fallback Cetak / Cetak Ulang dari API Marketplace (untuk batch Atur Saja atau batch lama tanpa arsip Resi PDF) */}
                          {canOpenPdf && (!b.has_resi_pdf || isArrangeOnly) && (
                            <button
                              type="button"
                              disabled={pdfBusyKey !== null}
                              onClick={() => {
                                if (isArrangeOnly) {
                                  void executeOpenBatchPdf({
                                    key: b.id,
                                    title: `${b.label} (${formatWibDateTime(b.created_at)})`,
                                    orderNos: printableOrderNos,
                                    allowReprint: false,
                                  });
                                } else {
                                  setReprintPrompt({
                                    key: b.id,
                                    title: `${b.label} (${formatWibDateTime(b.created_at)})`,
                                    orderNos: printableOrderNos,
                                    reason: 'PDF gagal terbuka / pop-up diblokir browser',
                                  });
                                }
                              }}
                              className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-lg border text-[11px] font-bold transition-colors disabled:opacity-50 ${
                                isArrangeOnly
                                  ? 'bg-emerald-700 hover:bg-emerald-800 text-white border-emerald-700'
                                  : 'bg-amber-50 hover:bg-amber-100 text-amber-900 border-amber-300'
                              }`}
                              title={
                                isArrangeOnly
                                  ? 'Cetak PDF Label Resi Resmi A6 + Picklist A4 untuk seluruh paket pada batch ini'
                                  : 'Tarik & cetak ulang PDF Label Resi A6 dari API (dengan konfirmasi anti-double-print)'
                              }
                            >
                              <Printer className={`w-3 h-3 ${isBusyThis ? 'animate-pulse' : ''}`} />
                              {isBusyThis
                                ? 'Membuka PDF…'
                                : isArrangeOnly
                                  ? `Cetak PDF (${printableOrderNos.length})`
                                  : `Cetak Ulang (${printableOrderNos.length})`}
                            </button>
                          )}
                        </div>
                      </div>

                      <p className="mt-2 text-xs text-[#3F3C37] leading-relaxed">{b.summary}</p>

                      {b.reprint_reason && (
                        <div className="mt-2 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-50/90 border border-amber-200 text-[11px] font-semibold text-amber-900">
                          <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                          Alasan Cetak Ulang: &ldquo;{b.reprint_reason}&rdquo;
                        </div>
                      )}

                      {hasDetails && (
                        <div className="mt-2.5 pt-2 border-t border-[#F1EDE4]">
                          <button
                            type="button"
                            onClick={() => toggleBatchExpand(b.id)}
                            className="inline-flex items-center gap-1 text-[11px] font-semibold text-[#524F48] hover:text-[#1C1B19]"
                          >
                            {expanded ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                            {expanded
                              ? 'Sembunyikan rincian pesanan & SKU'
                              : `Lihat rincian (${b.order_nos.length} no. pesanan${b.top_skus?.length ? ` · ${b.top_skus.length} SKU` : ''})`}
                          </button>

                          {expanded && (
                            <div className="mt-2.5 space-y-2.5">
                              {b.top_skus && b.top_skus.length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                  {b.top_skus.map((s) => (
                                    <span
                                      key={s.sku}
                                      className="px-2 py-0.5 rounded-lg bg-[#F4F1EA] border border-[#E2DDD3] text-[11px] font-semibold text-[#2D2A26]"
                                    >
                                      {s.qty}x {s.sku}{' '}
                                      <span className="text-[#7D786E] font-normal">
                                        ({s.packages} pkt)
                                      </span>
                                    </span>
                                  ))}
                                </div>
                              )}

                              {b.order_nos.length > 0 && (
                                <div className="flex flex-wrap gap-1.5">
                                  {b.order_nos.map((ono) => (
                                    <div
                                      key={ono}
                                      className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#FAF9F6] border border-[#E5E1D8] text-[11px] font-mono text-[#1C1B19]"
                                    >
                                      {onSelectOrderNo ? (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            onSelectOrderNo(ono);
                                            onClose();
                                          }}
                                          className="hover:underline font-semibold"
                                          title="Filter pesanan ini di Daftar Pesanan"
                                        >
                                          {ono}
                                        </button>
                                      ) : (
                                        <span>{ono}</span>
                                      )}
                                      <button
                                        type="button"
                                        onClick={() => handleCopy(ono)}
                                        className="text-[#858076] hover:text-[#1C1B19]"
                                        title="Salin nomor pesanan"
                                      >
                                        {copiedKey === ono ? (
                                          <Check className="w-3 h-3 text-emerald-600" />
                                        ) : (
                                          <Copy className="w-3 h-3" />
                                        )}
                                      </button>
                                    </div>
                                  ))}
                                </div>
                              )}
                            </div>
                          )}
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )
          ) : (data?.printed_orders.length ?? 0) === 0 ? (
            <div className="py-12 text-center bg-white rounded-2xl border border-[#E5E1D8] p-6">
              <Package className="w-8 h-8 text-stone-300 mx-auto mb-2" />
              <p className="text-sm font-semibold text-[#1C1B19]">
                Tidak ada log pesanan yang cocok
              </p>
            </div>
          ) : (
            <div className="bg-white rounded-2xl border border-[#E5E1D8] overflow-hidden">
              <div className="overflow-x-auto">
                <table className="w-full text-left border-collapse text-xs">
                  <thead>
                    <tr className="bg-[#F4F1EA] border-b border-[#E5E1D8] text-[10.5px] uppercase tracking-wider text-[#524F48]">
                      <th className="py-2.5 px-3 font-bold">Waktu Print</th>
                      <th className="py-2.5 px-3 font-bold">Pesanan &amp; Pembeli</th>
                      <th className="py-2.5 px-3 font-bold">Kurir &amp; Resi</th>
                      <th className="py-2.5 px-3 font-bold">Isi Barang / SKU</th>
                      <th className="py-2.5 px-3 font-bold">Dicetak Oleh</th>
                      <th className="py-2.5 px-3 font-bold text-center">Cetak</th>
                      <th className="py-2.5 px-3 font-bold text-right">PDF</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0ECE2]">
                    {data!.printed_orders.map((row) => {
                      const canOpenSingle =
                        (row.channel === 'tiktok' && /^\d{8,}$/.test(row.order_no)) ||
                        (row.channel === 'shopee' && /^[A-Z0-9]{10,24}$/i.test(row.order_no));
                      return (
                      <tr key={row.order_no} className="hover:bg-[#FAF8F4]">
                        <td className="py-2.5 px-3 whitespace-nowrap text-[11px] font-medium text-[#524F48]">
                          {formatWibDateTime(row.printed_at)}
                        </td>
                        <td className="py-2.5 px-3">
                          <div className="flex items-center gap-1.5">
                            {onSelectOrderNo ? (
                              <button
                                type="button"
                                onClick={() => {
                                  onSelectOrderNo(row.order_no);
                                  onClose();
                                }}
                                className="font-mono font-bold text-[#1C1B19] hover:underline"
                                title="Tampilkan pesanan ini di Daftar Pesanan"
                              >
                                {row.order_no}
                              </button>
                            ) : (
                              <span className="font-mono font-bold text-[#1C1B19]">
                                {row.order_no}
                              </span>
                            )}
                            <button
                              type="button"
                              onClick={() => handleCopy(row.order_no)}
                              className="text-[#858076] hover:text-[#1C1B19]"
                              title="Salin nomor pesanan"
                            >
                              {copiedKey === row.order_no ? (
                                <Check className="w-3 h-3 text-emerald-600" />
                              ) : (
                                <Copy className="w-3 h-3" />
                              )}
                            </button>
                          </div>
                          <p className="text-[11px] text-[#6B675E] truncate max-w-[170px]">
                            {row.customer_name}
                          </p>
                        </td>
                        <td className="py-2.5 px-3 whitespace-nowrap">
                          <p className="font-semibold text-[#1C1B19] text-[11px]">{row.courier}</p>
                          <p className="font-mono text-[10.5px] text-[#6B675E]">
                            {row.tracking_no || '-'}
                          </p>
                        </td>
                        <td className="py-2.5 px-3">
                          <p className="font-semibold text-[#1C1B19] text-[11.5px] max-w-[230px] line-clamp-2">
                            {row.item_summary}
                          </p>
                        </td>
                        <td className="py-2.5 px-3">
                          <span
                            className={`inline-flex items-center px-2 py-0.5 rounded-lg text-[10.5px] font-semibold border ${
                              row.source === 'seller_center'
                                ? 'bg-stone-100 text-stone-700 border-stone-200'
                                : 'bg-emerald-50 text-emerald-900 border-emerald-200'
                            }`}
                          >
                            {row.printed_by}
                          </span>
                          {row.reprint_reason && (
                            <p className="text-[10.5px] text-amber-800 mt-0.5 max-w-[180px] truncate" title={row.reprint_reason}>
                              Alasan: {row.reprint_reason}
                            </p>
                          )}
                        </td>
                        <td className="py-2.5 px-3 text-center whitespace-nowrap">
                          <span
                            className={`inline-flex items-center justify-center px-2 py-0.5 rounded-full text-[11px] font-bold tabular-nums ${
                              row.print_count > 1
                                ? 'bg-amber-100 text-amber-900 border border-amber-300'
                                : 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            }`}
                          >
                            {row.print_count}x
                          </span>
                        </td>
                        <td className="py-2.5 px-3 text-right whitespace-nowrap">
                          {canOpenSingle ? (
                            <button
                              type="button"
                              disabled={pdfBusyKey !== null}
                              onClick={() =>
                                setReprintPrompt({
                                  key: `ord_${row.order_no}`,
                                  title: `Pesanan ${row.order_no}`,
                                  orderNos: [row.order_no],
                                  reason: 'PDF gagal terbuka / pop-up diblokir browser',
                                })
                              }
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg border border-[#DDD7CB] bg-[#FAF9F6] hover:bg-[#F3F0EA] text-[#1C1B19] text-[10.5px] font-semibold disabled:opacity-50"
                              title="Buka ulang PDF Label Resi A6 untuk pesanan ini"
                            >
                              <Printer className="w-3 h-3 text-[#524F48]" />
                              PDF
                            </button>
                          ) : (
                            <span className="text-[10.5px] text-stone-400">-</span>
                          )}
                        </td>
                      </tr>
                    );})}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
