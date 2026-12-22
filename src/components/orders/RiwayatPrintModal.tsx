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
  arranged_count: number;
  printed_count: number;
  blocked_count: number;
  total_pages: number;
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
}: {
  open: boolean;
  onClose: () => void;
  onSelectOrderNo?: (orderNo: string) => void;
}) {
  const [tab, setTab] = useState<'batches' | 'orders'>('batches');
  const [filter, setFilter] = useState<'all' | 'ops_hub' | 'reprint' | 'seller_center'>('all');
  const [search, setSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [data, setData] = useState<PrintHistoryResponse | null>(null);
  const [expandedBatchIds, setExpandedBatchIds] = useState<Set<string>>(new Set());
  const [copiedKey, setCopiedKey] = useState<string | null>(null);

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
      Sumber: o.source === 'seller_center' ? 'Seller Center (Auto-Sync)' : 'SAPAPA Ops Hub',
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
                  return (
                    <div
                      key={b.id}
                      className="bg-white rounded-2xl border border-[#E5E1D8] p-3.5 shadow-2xs hover:border-[#CFC8BA] transition-colors"
                    >
                      <div className="flex flex-wrap items-start justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-2">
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
                              {b.total_pages} hal.
                            </span>
                          )}
                          {b.blocked_count > 0 && (
                            <span className="px-2 py-0.5 rounded-full bg-amber-50 text-amber-900 border border-amber-200">
                              {b.blocked_count} diblokir
                            </span>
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
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#F0ECE2]">
                    {data!.printed_orders.map((row) => (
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
                      </tr>
                    ))}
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
