'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  RotateCcw,
  RefreshCw,
  Search,
  AlertTriangle,
  CheckCircle2,
  Truck,
  ShieldAlert,
  ExternalLink,
  Video,
  Image as ImageIcon,
  Download,
  XCircle,
  Check,
  Clock,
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

export default function ReturPage() {
  const [days, setDays] = useState<number>(14);
  const [channelFilter, setChannelFilter] = useState<'all' | 'tiktok' | 'shopee'>('all');
  const [statusFilter, setStatusFilter] = useState<'all' | 'action_needed' | 'in_transit' | 'completed' | 'disputed_rejected'>('all');
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<ReturResponse | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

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

  const summary = data?.summary;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-rose-500/15 text-rose-500">
              <RotateCcw className="h-5 w-5" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Pusat Retur &amp; Komplain
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Pantau pengajuan retur/refund live dari TikTok Shop &amp; Shopee, cek bukti foto/video pembeli, serta setujui atau ajukan banding langsung dari 1 layar.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <div className="inline-flex rounded-lg border border-slate-200 bg-white p-1 dark:border-slate-700 dark:bg-slate-900">
            {[7, 14, 30].map((d) => (
              <button
                key={d}
                onClick={() => setDays(d)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition ${
                  days === d
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
                }`}
              >
                {d} Hari
              </button>
            ))}
          </div>
          <button
            onClick={() => loadData(days, true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Tarik Live
          </button>
          <button
            onClick={exportCsv}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <Download className="h-3.5 w-3.5" />
            Export CSV
          </button>
        </div>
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

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50 px-4 py-3 text-sm text-rose-700 dark:border-rose-900/60 dark:bg-rose-950/40 dark:text-rose-300">
          {error}
        </div>
      )}

      {/* Store Live Connection Pills */}
      {data?.stores && data.stores.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {data.stores.map((st) => (
            <div
              key={st.store_id}
              className={`inline-flex items-center gap-2 rounded-full border px-3 py-1 text-xs font-medium ${
                st.ok
                  ? 'border-emerald-200 bg-emerald-50 text-emerald-700 dark:border-emerald-900/40 dark:bg-emerald-950/30 dark:text-emerald-300'
                  : 'border-amber-200 bg-amber-50 text-amber-700 dark:border-amber-900/40 dark:bg-amber-950/30 dark:text-amber-300'
              }`}
            >
              <span className={`h-2 w-2 rounded-full ${st.ok ? 'bg-emerald-500' : 'bg-amber-500'}`} />
              <span className="uppercase">{st.channel}</span> · {st.store_name}:{' '}
              <strong>{st.count} retur</strong>
              {st.error ? <span className="opacity-80">({st.error})</span> : null}
            </div>
          ))}
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Total Pengajuan ({days}H)</span>
            <RotateCcw className="h-4 w-4 text-slate-400" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
            {summary?.total ?? 0}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            TikTok {summary?.tiktok_count ?? 0} · Shopee {summary?.shopee_count ?? 0}
          </div>
        </div>

        <div className="rounded-2xl border border-rose-200 bg-rose-50/60 p-4 shadow-sm dark:border-rose-900/40 dark:bg-rose-950/20">
          <div className="flex items-center justify-between text-xs font-medium text-rose-600 dark:text-rose-400">
            <span>Perlu Respon Cepat</span>
            <AlertTriangle className="h-4 w-4" />
          </div>
          <div className="mt-2 text-2xl font-bold text-rose-700 dark:text-rose-300">
            {summary?.action_needed ?? 0}
          </div>
          <div className="mt-1 text-xs text-rose-600/80 dark:text-rose-400/80">
            Menunggu persetujuan / banding seller
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Dalam Pengiriman Retur</span>
            <Truck className="h-4 w-4 text-amber-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-amber-600 dark:text-amber-400">
            {summary?.in_transit ?? 0}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Selesai: {summary?.completed ?? 0} · Banding/Batal: {summary?.disputed_rejected ?? 0}
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs font-medium text-slate-500">
            <span>Total Nilai Refund</span>
            <ShieldAlert className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
            {formatRupiah(summary?.total_refund_amount ?? 0)}
          </div>
          <div className="mt-1 text-xs text-slate-500">Akumulasi pengajuan {days} hari terakhir</div>
        </div>
      </div>

      {/* Filters */}
      <div className="flex flex-col gap-3 rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900 md:flex-row md:items-center md:justify-between">
        <div className="flex flex-wrap items-center gap-2">
          {(['all', 'tiktok', 'shopee'] as const).map((ch) => (
            <button
              key={ch}
              onClick={() => setChannelFilter(ch)}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                channelFilter === ch
                  ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {ch === 'all' ? 'Semua MP' : ch === 'tiktok' ? 'TikTok Shop' : 'Shopee'}
            </button>
          ))}
          <span className="mx-1 h-4 w-px bg-slate-200 dark:bg-slate-700" />
          {(
            [
              ['all', 'Semua Status'],
              ['action_needed', 'Perlu Tindakan'],
              ['in_transit', 'Proses / Kirim Balik'],
              ['completed', 'Selesai'],
              ['disputed_rejected', 'Banding / Ditolak'],
            ] as const
          ).map(([k, lbl]) => (
            <button
              key={k}
              onClick={() => setStatusFilter(k)}
              className={`rounded-lg px-2.5 py-1.5 text-xs font-semibold transition ${
                statusFilter === k
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300'
              }`}
            >
              {lbl}
            </button>
          ))}
        </div>

        <div className="relative w-full md:w-72">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Cari no pesanan, retur, resi, SKU..."
            className="w-full rounded-lg border border-slate-200 bg-slate-50 py-2 pl-9 pr-3 text-xs text-slate-800 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
          />
        </div>
      </div>

      {/* Returns List */}
      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          Menarik data retur live dari TikTok Shop &amp; Shopee...
        </div>
      ) : filtered.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          Tidak ada data retur untuk filter yang dipilih.
        </div>
      ) : (
        <div className="space-y-3">
          {filtered.map((it) => (
            <div
              key={it.id}
              className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm transition hover:border-slate-300 dark:border-slate-800 dark:bg-slate-900"
            >
              <div className="flex flex-col gap-3 border-b border-slate-100 pb-3 dark:border-slate-800 md:flex-row md:items-center md:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`rounded-md px-2 py-0.5 text-[11px] font-bold uppercase ${
                      it.channel === 'tiktok'
                        ? 'bg-slate-900 text-white dark:bg-slate-700'
                        : 'bg-orange-500 text-white'
                    }`}
                  >
                    {it.channel === 'tiktok' ? 'TikTok Shop' : 'Shopee'}
                  </span>
                  <span
                    className={`rounded-full px-2.5 py-0.5 text-[11px] font-semibold ${
                      it.status_bucket === 'action_needed'
                        ? 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300'
                        : it.status_bucket === 'in_transit'
                          ? 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300'
                          : it.status_bucket === 'completed'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : 'bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-300'
                    }`}
                  >
                    {it.status_label}
                  </span>
                  <span className="font-mono text-xs text-slate-600 dark:text-slate-300">
                    Retur: <strong>{it.return_id}</strong>
                  </span>
                  <span className="font-mono text-xs text-slate-500">Order: {it.order_no}</span>
                </div>

                <div className="flex flex-wrap items-center gap-3 text-xs text-slate-500">
                  <span className="inline-flex items-center gap-1">
                    <Clock className="h-3.5 w-3.5" />
                    {fmtDateTime(it.create_time)} WIB
                  </span>
                  <span className="text-sm font-bold text-rose-600 dark:text-rose-400">
                    {formatRupiah(it.refund_amount)}
                  </span>
                </div>
              </div>

              <div className="mt-3 grid gap-4 lg:grid-cols-12">
                {/* Items */}
                <div className="space-y-2 lg:col-span-6">
                  {it.items.map((p, idx) => (
                    <div key={idx} className="flex items-start gap-3">
                      {p.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={p.image_url}
                          alt={p.name}
                          className="h-12 w-12 shrink-0 rounded-lg border border-slate-200 object-cover dark:border-slate-700"
                        />
                      ) : (
                        <div className="flex h-12 w-12 shrink-0 items-center justify-center rounded-lg bg-slate-100 text-slate-400 dark:bg-slate-800">
                          <ImageIcon className="h-5 w-5" />
                        </div>
                      )}
                      <div className="min-w-0">
                        <div className="line-clamp-2 text-xs font-semibold text-slate-800 dark:text-slate-100">
                          {p.name}
                        </div>
                        <div className="mt-0.5 text-[11px] text-slate-500">
                          SKU: <span className="font-mono">{p.sku}</span>
                          {p.variant ? ` · ${p.variant}` : ''} · <strong>{p.qty} pcs</strong>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>

                {/* Reason + Evidence */}
                <div className="space-y-1.5 text-xs lg:col-span-4">
                  <div>
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Pembeli:</span>{' '}
                    <span className="text-slate-600 dark:text-slate-300">{it.buyer_username}</span>
                  </div>
                  <div>
                    <span className="font-semibold text-slate-700 dark:text-slate-200">Alasan:</span>{' '}
                    <span className="text-slate-700 dark:text-slate-300">{it.reason}</span>
                  </div>
                  {it.text_reason && it.text_reason !== it.reason && (
                    <div className="rounded-lg bg-slate-50 p-2 text-[11px] italic text-slate-600 dark:bg-slate-800/70 dark:text-slate-300">
                      &ldquo;{it.text_reason}&rdquo;
                    </div>
                  )}
                  {it.tracking_number && (
                    <div className="font-mono text-[11px] text-indigo-600 dark:text-indigo-400">
                      Resi Retur: {it.tracking_number} {it.courier ? `(${it.courier})` : ''}
                    </div>
                  )}
                  {(it.evidence_images.length > 0 || it.evidence_videos.length > 0) && (
                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {it.evidence_images.map((url, idx) => (
                        <a
                          key={idx}
                          href={url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium text-indigo-600 hover:bg-indigo-50 dark:border-slate-700 dark:bg-slate-800 dark:text-indigo-300"
                        >
                          <ImageIcon className="h-3 w-3" /> Foto {idx + 1}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      ))}
                      {it.evidence_videos.map((v, idx) => (
                        <a
                          key={idx}
                          href={v.video_url}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-md border border-rose-200 bg-rose-50 px-2 py-1 text-[11px] font-medium text-rose-600 hover:bg-rose-100 dark:border-rose-900/40 dark:bg-rose-950/40 dark:text-rose-300"
                        >
                          <Video className="h-3 w-3" /> Video {idx + 1}
                          <ExternalLink className="h-2.5 w-2.5" />
                        </a>
                      ))}
                    </div>
                  )}
                </div>

                {/* Actions */}
                <div className="flex flex-col justify-center gap-2 lg:col-span-2">
                  {data?.can_act && (it.can_approve || it.can_reject) ? (
                    <>
                      {it.can_approve && (
                        <button
                          onClick={() => setActionModal({ item: it, mode: 'approve' })}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-700"
                        >
                          <Check className="h-3.5 w-3.5" /> Setujui
                        </button>
                      )}
                      {it.can_reject && (
                        <button
                          onClick={() => setActionModal({ item: it, mode: 'reject' })}
                          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-rose-300 bg-rose-50 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-100 dark:border-rose-800 dark:bg-rose-950/40 dark:text-rose-300"
                        >
                          <XCircle className="h-3.5 w-3.5" /> Tolak / Banding
                        </button>
                      )}
                    </>
                  ) : (
                    <div className="flex items-center justify-center gap-1 rounded-lg bg-slate-50 px-2.5 py-2 text-[11px] font-medium text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
                      <CheckCircle2 className="h-3.5 w-3.5 text-slate-400" />
                      {data?.can_act ? 'Tidak perlu aksi' : 'Mode Baca (Viewer)'}
                    </div>
                  )}
                </div>
              </div>
            </div>
          ))}
        </div>
      )}

      {/* Confirm / Dispute Modal */}
      {actionModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              {actionModal.mode === 'approve'
                ? `Setujui Retur #${actionModal.item.return_id}?`
                : `Tolak / Ajukan Banding #${actionModal.item.return_id}?`}
            </h3>
            <p className="mt-1 text-xs text-slate-500">
              Channel: <strong className="uppercase">{actionModal.item.channel}</strong> · Order{' '}
              <span className="font-mono">{actionModal.item.order_no}</span> · Nilai{' '}
              <strong>{formatRupiah(actionModal.item.refund_amount)}</strong>
            </p>
            {actionModal.mode === 'reject' && (
              <div className="mt-3">
                <label className="mb-1 block text-xs font-semibold text-slate-700 dark:text-slate-200">
                  Alasan Penolakan / Banding ke Marketplace
                </label>
                <textarea
                  rows={3}
                  value={rejectComment}
                  onChange={(e) => setRejectComment(e.target.value)}
                  className="w-full rounded-lg border border-slate-200 bg-slate-50 p-2.5 text-xs text-slate-800 focus:border-indigo-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-800 dark:text-slate-100"
                />
              </div>
            )}
            <div className="mt-4 flex justify-end gap-2">
              <button
                onClick={() => setActionModal(null)}
                disabled={submitting}
                className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
              >
                Batal
              </button>
              <button
                onClick={executeAction}
                disabled={submitting}
                className={`rounded-lg px-4 py-2 text-xs font-semibold text-white disabled:opacity-50 ${
                  actionModal.mode === 'approve' ? 'bg-emerald-600 hover:bg-emerald-700' : 'bg-rose-600 hover:bg-rose-700'
                }`}
              >
                {submitting ? 'Memproses...' : actionModal.mode === 'approve' ? 'Ya, Setujui di Marketplace' : 'Kirim Penolakan / Banding'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
