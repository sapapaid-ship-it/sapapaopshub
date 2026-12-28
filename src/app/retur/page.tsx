'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  RotateCcw,
  RefreshCw,
  Search,
  CheckCircle2,
  ExternalLink,
  Video,
  Image as ImageIcon,
  Download,
  XCircle,
  Check,
  Clock,
  Copy,
  X,
  ChevronLeft,
  ChevronRight,
  AlertCircle,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';

interface UnifiedReturnProduct {
  name: string;
  sku: string;
  variant: string;
  qty: number;
  image_url: string | null;
  refund_amount: number;
}

interface UnifiedReturnItem {
  id: string;
  channel: 'tiktok' | 'shopee';
  store_id: string;
  store_name: string;
  return_id: string;
  order_no: string;
  return_type: string;
  raw_status: string;
  status_bucket: 'action_needed' | 'in_transit' | 'completed' | 'disputed_rejected';
  status_label: string;
  can_approve: boolean;
  can_reject: boolean;
  suggested_tiktok_approve?: string;
  suggested_tiktok_reject?: string;
  buyer_username: string;
  reason: string;
  text_reason: string;
  refund_amount: number;
  tracking_number: string | null;
  courier: string | null;
  create_time: string;
  update_time: string;
  due_date: string | null;
  evidence_images: string[];
  evidence_videos: Array<{ thumbnail_url?: string; video_url: string }>;
  dispute_notes: string[];
  items: UnifiedReturnProduct[];
}

interface ReturResponse {
  ok: boolean;
  can_act: boolean;
  can_see_finance?: boolean;
  days: number;
  stores: Array<{ store_id: string; store_name: string; channel: string; ok: boolean; count: number; error?: string }>;
  summary: {
    total: number;
    action_needed: number;
    in_transit: number;
    completed: number;
    disputed_rejected: number;
    total_refund_amount: number;
    tiktok_count: number;
    shopee_count: number;
  };
  items: UnifiedReturnItem[];
  error?: string;
}

function fmtDateTime(iso: string | null): string {
  if (!iso) return '-';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  });
}

const PAGE_SIZE = 20;

export default function ReturPage() {
  const [days, setDays] = useState<number>(14);
  const [channelFilter, setChannelFilter] = useState<'all' | 'tiktok' | 'shopee'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'action_needed' | 'in_transit' | 'completed' | 'disputed_rejected'>('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ReturResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [lightboxUrl, setLightboxUrl] = useState<string | null>(null);

  const [actionModal, setActionModal] = useState<{ item: UnifiedReturnItem; mode: 'approve' | 'reject' } | null>(null);
  const [rejectComment, setRejectComment] = useState(
    'Produk yang dikirim sudah sesuai deskripsi, ukuran, dan lolos QC gudang sebelum dikemas.'
  );
  const [submitting, setSubmitting] = useState(false);

  async function loadData(targetDays = days, force = false) {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/retur?days=${targetDays}${force ? '&refresh=1' : ''}`, { cache: 'no-store' });
      const json = (await res.json()) as ReturResponse;
      if (!res.ok || !json.ok) {
        setError(json.error || 'Gagal memuat data retur dari marketplace.');
      } else {
        setData(json);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Koneksi gagal.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void loadData(days, false);
    setPage(1);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [days]);

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.items ?? []).filter((it) => {
      if (channelFilter !== 'all' && it.channel !== channelFilter) return false;
      if (statusFilter !== 'all' && it.status_bucket !== statusFilter) return false;
      if (!q) return true;
      return (
        it.return_id.toLowerCase().includes(q) ||
        it.order_no.toLowerCase().includes(q) ||
        it.buyer_username.toLowerCase().includes(q) ||
        (it.tracking_number || '').toLowerCase().includes(q) ||
        it.reason.toLowerCase().includes(q) ||
        it.items.some((p) => p.name.toLowerCase().includes(q) || p.sku.toLowerCase().includes(q))
      );
    });
  }, [data, channelFilter, statusFilter, search]);

  const totalPages = Math.max(1, Math.ceil(filtered.length / PAGE_SIZE));
  const safePage = Math.min(page, totalPages);
  const paginated = filtered.slice((safePage - 1) * PAGE_SIZE, safePage * PAGE_SIZE);

  function copyText(val: string) {
    navigator.clipboard?.writeText(val).catch(() => {});
    setCopiedId(val);
    setTimeout(() => setCopiedId((prev) => (prev === val ? null : prev)), 1400);
  }

  async function executeAction() {
    if (!actionModal) return;
    setSubmitting(true);
    setToast(null);
    try {
      const { item, mode } = actionModal;
      const res = await fetch('/api/retur', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          channel: item.channel,
          store_id: item.store_id,
          return_id: item.return_id,
          action: mode,
          decision: mode === 'approve' ? item.suggested_tiktok_approve : item.suggested_tiktok_reject,
          comment: rejectComment,
        }),
      });
      const json = (await res.json()) as { ok: boolean; message?: string; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ type: 'err', text: json.error || 'Gagal memproses retur.' });
      } else {
        setToast({ type: 'ok', text: json.message || 'Retur berhasil diproses.' });
        setActionModal(null);
        void loadData(days, true);
      }
    } catch (e) {
      setToast({ type: 'err', text: e instanceof Error ? e.message : 'Gagal menghubungi server.' });
    } finally {
      setSubmitting(false);
    }
  }

  function exportCsv() {
    const safeCell = (v: unknown) => {
      let s = String(v ?? '');
      if (/^[\s]*[=+\-@\t\r]/.test(s)) s = `'${s}`;
      return `"${s.replace(/"/g, '""')}"`;
    };
    const header = ['Channel', 'Toko', 'Return ID', 'No Pesanan', 'Status', 'Pembeli', 'Alasan', 'Nominal Refund', 'Resi Retur', 'Tanggal', 'Produk'];
    const rows = filtered.map((it) => [
      it.channel.toUpperCase(),
      it.store_name,
      it.return_id,
      it.order_no,
      it.status_label,
      it.buyer_username,
      `${it.reason}${it.text_reason ? ` - ${it.text_reason}` : ''}`,
      String(it.refund_amount),
      it.tracking_number || '',
      fmtDateTime(it.create_time),
      it.items.map((p) => `${p.qty}x ${p.name} (${p.sku})`).join(' | '),
    ]);
    const csv = [header, ...rows].map((r) => r.map(safeCell).join(',')).join('\n');
    const blob = new Blob(['\ufeff' + csv], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `SAPAPA-Retur-Komplain-${days}Hari.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  const s = data?.summary;
  const showFinance = data?.can_see_finance !== false;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#706B61]">
            Resolusi &amp; Pengembalian
          </p>
          <div className="mt-0.5 flex flex-wrap items-center gap-2.5">
            <h1 className="text-2xl font-bold tracking-tight text-[#171615]">
              Pusat Retur &amp; Komplain
            </h1>
            {data?.stores && data.stores.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5">
                {data.stores.map((st) => (
                  <span
                    key={st.store_id}
                    className="inline-flex items-center gap-1.5 rounded-full border border-[#E5E1D8] bg-white px-2.5 py-0.5 text-[11px] font-medium text-[#524F48]"
                  >
                    <span className={`h-1.5 w-1.5 rounded-full ${st.ok ? 'bg-emerald-600' : 'bg-amber-500'}`} />
                    <span className="uppercase">{st.channel}</span>
                    <span className="font-mono text-[#171615]">{st.count}</span>
                  </span>
                ))}
              </div>
            )}
          </div>
          <p className="mt-1 text-sm text-[#706B61]">
            Tinjau bukti foto &amp; video pembeli, lacak resi pengembalian, lalu setujui atau ajukan banding langsung ke TikTok Shop &amp; Shopee.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-xl border border-[#E5E1D8] bg-[#F3F0EA] p-0.5">
            {[7, 14, 30].map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={`rounded-[10px] px-3 py-1.5 text-xs font-semibold transition ${
                  days === d
                    ? 'bg-[#1C1B19] text-[#FAF9F6] shadow-xs'
                    : 'text-[#524F48] hover:text-[#171615]'
                }`}
              >
                {d}H
              </button>
            ))}
          </div>
          <button
            onClick={() => loadData(days, true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 py-2 text-xs font-semibold text-[#171615] transition hover:bg-[#F8F6F2] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Tarik Live
          </button>
          <button
            onClick={exportCsv}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1B19] px-3.5 py-2 text-xs font-semibold text-[#FAF9F6] transition hover:bg-[#2F2D29] disabled:opacity-40"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
      </div>

      {/* Feedback & Errors */}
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
          <button onClick={() => setToast(null)} className="text-[#706B61] hover:text-[#171615]">
            <X className="h-4 w-4" />
          </button>
        </div>
      )}
      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-xs font-medium text-rose-900">
          {error}
        </div>
      )}

      {/* Architectural Metric Strip */}
      <div className="grid grid-cols-2 divide-y divide-[#EAE6DD] overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
            Total Kasus ({days} Hari)
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#171615]">
            {loading ? '—' : (s?.total ?? 0).toLocaleString('id-ID')}
          </div>
          <div className="mt-1 text-xs text-[#706B61]">
            TikTok <strong className="font-mono text-[#171615]">{s?.tiktok_count ?? 0}</strong> · Shopee{' '}
            <strong className="font-mono text-[#171615]">{s?.shopee_count ?? 0}</strong>
          </div>
        </div>

        <button
          type="button"
          onClick={() => {
            setStatusFilter(statusFilter === 'action_needed' ? 'all' : 'action_needed');
            setPage(1);
          }}
          className={`p-4 text-left transition sm:p-5 ${
            statusFilter === 'action_needed' ? 'bg-rose-50/50' : 'hover:bg-[#FAF9F6]'
          }`}
        >
          <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-rose-700">
            <span className="h-1.5 w-1.5 rounded-full bg-rose-600" />
            Perlu Respon Cepat
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-rose-700">
            {loading ? '—' : s?.action_needed ?? 0}
          </div>
          <div className="mt-1 text-xs text-[#706B61]">Klik untuk filter kasus aktif</div>
        </button>

        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
            Pengiriman Retur
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#171615]">
            {loading ? '—' : s?.in_transit ?? 0}
          </div>
          <div className="mt-1 text-xs text-[#706B61]">
            Selesai <span className="font-mono font-semibold text-emerald-700">{s?.completed ?? 0}</span> · Banding{' '}
            <span className="font-mono font-semibold text-[#524F48]">{s?.disputed_rejected ?? 0}</span>
          </div>
        </div>

        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
            Akumulasi Nilai Refund
          </div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#171615]">
            {loading ? '—' : showFinance ? formatRupiah(s?.total_refund_amount ?? 0) : 'Terproteksi'}
          </div>
          <div className="mt-1 text-xs text-[#706B61]">
            {showFinance ? `Nilai pengajuan ${days} hari terakhir` : 'Nominal khusus Owner & Viewer'}
          </div>
        </div>
      </div>

      {/* Filter Toolbar */}
      <div className="flex flex-col gap-3 rounded-2xl border border-[#E5E1D8] bg-white p-3.5 shadow-xs lg:flex-row lg:items-center lg:justify-between">
        <div className="flex flex-wrap items-center gap-1.5">
          {(['all', 'tiktok', 'shopee'] as const).map((ch) => (
            <button
              key={ch}
              onClick={() => {
                setChannelFilter(ch);
                setPage(1);
              }}
              className={`rounded-xl px-3 py-1.5 text-xs font-semibold transition ${
                channelFilter === ch
                  ? 'bg-[#1C1B19] text-[#FAF9F6]'
                  : 'bg-[#F3F0EA] text-[#524F48] hover:bg-[#EAE5DC]'
              }`}
            >
              {ch === 'all' ? 'Semua Channel' : ch === 'tiktok' ? 'TikTok Shop' : 'Shopee'}
            </button>
          ))}
          <span className="mx-1 hidden h-4 w-px bg-[#E5E1D8] sm:inline-block" />
          {(
            [
              ['all', 'Semua Status'],
              ['action_needed', 'Perlu Respon'],
              ['in_transit', 'Proses Retur'],
              ['completed', 'Selesai'],
              ['disputed_rejected', 'Banding / Batal'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              onClick={() => {
                setStatusFilter(k);
                setPage(1);
              }}
              className={`rounded-xl px-2.5 py-1.5 text-xs font-medium transition ${
                statusFilter === k
                  ? 'border border-[#1C1B19] bg-white font-semibold text-[#171615]'
                  : 'border border-transparent text-[#706B61] hover:bg-[#F8F6F2] hover:text-[#171615]'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="relative w-full lg:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#918B80]" />
          <input
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setPage(1);
            }}
            placeholder="Cari no retur, order, resi, SKU..."
            className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] py-2 pl-9 pr-3 text-xs text-[#171615] placeholder:text-[#918B80] focus:border-[#1C1B19] focus:bg-white focus:outline-none"
          />
        </div>
      </div>

      {/* Case List */}
      <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
        {loading ? (
          <div className="divide-y divide-[#EFECE6]">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="animate-pulse p-5">
                <div className="flex justify-between">
                  <div className="h-4 w-56 rounded bg-[#F1EEE8]" />
                  <div className="h-4 w-28 rounded bg-[#F1EEE8]" />
                </div>
                <div className="mt-3 flex gap-3">
                  <div className="h-12 w-12 rounded-xl bg-[#F1EEE8]" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-2/3 rounded bg-[#F1EEE8]" />
                    <div className="h-3 w-1/3 rounded bg-[#F1EEE8]" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        ) : paginated.length === 0 ? (
          <div className="flex flex-col items-center justify-center px-6 py-14 text-center">
            <RotateCcw className="h-8 w-8 text-[#C5BEB0]" />
            <p className="mt-3 text-sm font-semibold text-[#171615]">Tidak ada kasus retur ditemukan</p>
            <p className="mt-1 text-xs text-[#706B61]">Coba ubah filter status, channel, atau rentang waktu.</p>
          </div>
        ) : (
          <div className="divide-y divide-[#EFECE6]">
            {paginated.map((it) => {
              const accentBorder =
                it.status_bucket === 'action_needed'
                  ? 'border-l-rose-600'
                  : it.status_bucket === 'in_transit'
                    ? 'border-l-amber-500'
                    : it.status_bucket === 'completed'
                      ? 'border-l-emerald-600'
                      : 'border-l-[#C5BEB0]';
              return (
                <div
                  key={it.id}
                  className={`cv-row border-l-[3px] ${accentBorder} p-4 transition hover:bg-[#FCFBF9] sm:px-5`}
                >
                  {/* Top Meta Row */}
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2 text-xs">
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide ${
                          it.channel === 'tiktok'
                            ? 'bg-[#1C1B19] text-[#FAF9F6]'
                            : 'bg-[#FFF0EB] text-[#C2410C] ring-1 ring-[#FDBA74]/50'
                        }`}
                      >
                        {it.channel === 'tiktok' ? 'TikTok' : 'Shopee'}
                      </span>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                          it.status_bucket === 'action_needed'
                            ? 'bg-rose-50 text-rose-700 ring-1 ring-rose-200'
                            : it.status_bucket === 'in_transit'
                              ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
                              : it.status_bucket === 'completed'
                                ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                                : 'bg-[#F3F0EA] text-[#524F48]'
                        }`}
                      >
                        {it.status_label}
                      </span>
                      <button
                        type="button"
                        onClick={() => copyText(it.return_id)}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] text-[#524F48] hover:bg-[#F3F0EA]"
                        title="Salin Return ID"
                      >
                        #{it.return_id}
                        {copiedId === it.return_id ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-2.5 w-2.5 opacity-60" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => copyText(it.order_no)}
                        className="inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 font-mono text-[11px] text-[#706B61] hover:bg-[#F3F0EA]"
                        title="Salin Nomor Pesanan"
                      >
                        Order {it.order_no}
                        {copiedId === it.order_no ? <Check className="h-3 w-3 text-emerald-600" /> : null}
                      </button>
                    </div>

                    <div className="flex items-center gap-3">
                      <span className="inline-flex items-center gap-1 text-[11px] text-[#706B61]">
                        <Clock className="h-3 w-3" />
                        {fmtDateTime(it.create_time)} WIB
                      </span>
                      {showFinance && (
                        <span className="font-mono text-sm font-bold tabular-nums text-[#171615]">
                          {formatRupiah(it.refund_amount)}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Content Grid */}
                  <div className="mt-3 grid gap-4 lg:grid-cols-12">
                    {/* Products */}
                    <div className="space-y-2 lg:col-span-5">
                      {it.items.map((p, idx) => (
                        <div key={idx} className="flex items-start gap-3">
                          {p.image_url ? (
                            // eslint-disable-next-line @next/next/no-img-element
                            <img
                              src={p.image_url}
                              alt=""
                              className="h-11 w-11 shrink-0 rounded-lg border border-[#E5E1D8] object-cover"
                            />
                          ) : (
                            <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-lg bg-[#F3F0EA] text-[#918B80]">
                              <ImageIcon className="h-4 w-4" />
                            </div>
                          )}
                          <div className="min-w-0">
                            <div className="line-clamp-2 text-xs font-semibold leading-snug text-[#171615]">
                              {p.name}
                            </div>
                            <div className="mt-0.5 text-[11px] text-[#706B61]">
                              <span className="font-mono text-[#524F48]">{p.sku}</span>
                              {p.variant ? ` · ${p.variant}` : ''} ·{' '}
                              <span className="font-semibold text-[#171615]">{p.qty} pcs</span>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>

                    {/* Reason + Evidence */}
                    <div className="space-y-1.5 text-xs lg:col-span-5">
                      <div className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[11px]">
                        <span className="text-[#706B61]">
                          Pembeli: <strong className="text-[#171615]">{it.buyer_username}</strong>
                        </span>
                        {it.tracking_number && (
                          <button
                            type="button"
                            onClick={() => copyText(it.tracking_number!)}
                            className="inline-flex items-center gap-1 font-mono text-[#171615] underline decoration-[#D4CFC4] underline-offset-2 hover:decoration-[#171615]"
                          >
                            Resi: {it.tracking_number}
                            {copiedId === it.tracking_number && <Check className="h-3 w-3 text-emerald-600" />}
                          </button>
                        )}
                      </div>
                      <div className="text-xs font-medium text-[#171615]">{it.reason}</div>
                      {it.text_reason && it.text_reason !== it.reason && (
                        <p className="rounded-lg border border-[#EFECE6] bg-[#FAF9F6] px-2.5 py-1.5 text-[11px] leading-relaxed text-[#524F48]">
                          &ldquo;{it.text_reason}&rdquo;
                        </p>
                      )}

                      {(it.evidence_images.length > 0 || it.evidence_videos.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1.5 pt-1">
                          {it.evidence_images.map((url, idx) => (
                            <button
                              key={idx}
                              type="button"
                              onClick={() => setLightboxUrl(url)}
                              className="group relative h-10 w-10 overflow-hidden rounded-lg border border-[#E5E1D8] bg-[#F3F0EA]"
                              title={`Lihat Bukti Foto ${idx + 1}`}
                            >
                              {/* eslint-disable-next-line @next/next/no-img-element */}
                              <img src={url} alt="" className="h-full w-full object-cover transition group-hover:scale-105" />
                            </button>
                          ))}
                          {it.evidence_videos.map((v, idx) => (
                            <a
                              key={idx}
                              href={v.video_url}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex h-10 items-center gap-1.5 rounded-lg border border-[#E5E1D8] bg-[#FAF9F6] px-2.5 text-[11px] font-semibold text-[#171615] hover:bg-[#F1EEE8]"
                            >
                              <Video className="h-3.5 w-3.5 text-rose-600" />
                              Video {idx + 1}
                              <ExternalLink className="h-3 w-3 text-[#918B80]" />
                            </a>
                          ))}
                        </div>
                      )}
                    </div>

                    {/* Actions */}
                    <div className="flex items-center justify-end gap-2 lg:col-span-2 lg:flex-col lg:items-stretch lg:justify-center">
                      {data?.can_act && (it.can_approve || it.can_reject) ? (
                        <>
                          {it.can_approve && (
                            <button
                              onClick={() => setActionModal({ item: it, mode: 'approve' })}
                              className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#1C1B19] px-3 py-2 text-xs font-semibold text-[#FAF9F6] transition hover:bg-[#312F2B]"
                            >
                              <Check className="h-3.5 w-3.5" /> Setujui
                            </button>
                          )}
                          {it.can_reject && (
                            <button
                              onClick={() => setActionModal({ item: it, mode: 'reject' })}
                              className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-rose-200 bg-white px-3 py-2 text-xs font-semibold text-rose-700 transition hover:bg-rose-50"
                            >
                              <XCircle className="h-3.5 w-3.5" /> Banding
                            </button>
                          )}
                        </>
                      ) : (
                        <span className="inline-flex items-center justify-center gap-1 rounded-xl bg-[#F8F6F2] px-3 py-2 text-[11px] font-medium text-[#706B61]">
                          <CheckCircle2 className="h-3.5 w-3.5 text-[#918B80]" />
                          {data?.can_act ? 'Tercatat' : 'Read-Only'}
                        </span>
                      )}
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}

        {/* Pagination */}
        {!loading && filtered.length > PAGE_SIZE && (
          <div className="flex items-center justify-between border-t border-[#EFECE6] bg-[#FAF9F6] px-4 py-3 text-xs text-[#524F48]">
            <span>
              Menampilkan{' '}
              <strong className="font-mono text-[#171615]">
                {(safePage - 1) * PAGE_SIZE + 1}–{Math.min(safePage * PAGE_SIZE, filtered.length)}
              </strong>{' '}
              dari <strong className="font-mono text-[#171615]">{filtered.length}</strong> kasus
            </span>
            <div className="flex items-center gap-1.5">
              <button
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                disabled={safePage <= 1}
                className="inline-flex items-center rounded-lg border border-[#E5E1D8] bg-white px-2.5 py-1.5 font-semibold disabled:opacity-40"
              >
                <ChevronLeft className="h-3.5 w-3.5" />
              </button>
              <span className="px-2 font-mono text-[11px]">
                {safePage} / {totalPages}
              </span>
              <button
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                disabled={safePage >= totalPages}
                className="inline-flex items-center rounded-lg border border-[#E5E1D8] bg-white px-2.5 py-1.5 font-semibold disabled:opacity-40"
              >
                <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Lightbox Modal */}
      {lightboxUrl && (
        <div
          onClick={() => setLightboxUrl(null)}
          className="fixed inset-0 z-50 flex items-center justify-center bg-[#131211]/80 p-4 backdrop-blur-xs"
        >
          <div className="relative max-h-[88vh] max-w-2xl overflow-hidden rounded-2xl bg-white p-2 shadow-2xl">
            <button
              onClick={() => setLightboxUrl(null)}
              className="absolute right-3 top-3 rounded-full bg-[#1C1B19]/80 p-1.5 text-white hover:bg-[#1C1B19]"
            >
              <X className="h-4 w-4" />
            </button>
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={lightboxUrl} alt="Bukti Retur" className="max-h-[82vh] w-auto rounded-xl object-contain" />
          </div>
        </div>
      )}

      {/* Action Modal */}
      {actionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#131211]/55 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-[#E5E1D8] bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between gap-2">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">
                  Konfirmasi Marketplace · {actionModal.item.channel}
                </p>
                <h3 className="mt-0.5 text-base font-bold text-[#171615]">
                  {actionModal.mode === 'approve'
                    ? `Setujui Retur #${actionModal.item.return_id}`
                    : `Tolak / Ajukan Banding #${actionModal.item.return_id}`}
                </h3>
              </div>
              <button onClick={() => setActionModal(null)} className="text-[#918B80] hover:text-[#171615]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <p className="mt-2 text-xs text-[#524F48]">
              Pesanan <span className="font-mono font-semibold text-[#171615]">{actionModal.item.order_no}</span>
              {showFinance ? (
                <>
                  {' '}· Nilai <strong className="font-mono text-[#171615]">{formatRupiah(actionModal.item.refund_amount)}</strong>
                </>
              ) : null}
            </p>
            {actionModal.mode === 'reject' && (
              <div className="mt-4">
                <label className="mb-1.5 block text-xs font-semibold text-[#171615]">
                  Catatan Banding ke Marketplace
                </label>
                <textarea
                  rows={3}
                  value={rejectComment}
                  onChange={(e) => setRejectComment(e.target.value)}
                  className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] p-3 text-xs text-[#171615] focus:border-[#1C1B19] focus:bg-white focus:outline-none"
                />
              </div>
            )}
            <div className="mt-5 flex justify-end gap-2">
              <button
                onClick={() => setActionModal(null)}
                disabled={submitting}
                className="rounded-xl border border-[#E5E1D8] bg-white px-4 py-2 text-xs font-semibold text-[#524F48] hover:bg-[#F8F6F2]"
              >
                Batal
              </button>
              <button
                onClick={executeAction}
                disabled={submitting}
                className={`rounded-xl px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                  actionModal.mode === 'approve' ? 'bg-[#1C1B19] hover:bg-[#312F2B]' : 'bg-rose-700 hover:bg-rose-800'
                }`}
              >
                {submitting ? 'Memproses...' : actionModal.mode === 'approve' ? 'Ya, Setujui Retur' : 'Kirim Banding'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
