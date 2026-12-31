'use client';

import { useCallback, useEffect, useState, DragEvent } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  Loader2,
  Megaphone,
  RefreshCw,
  Scale,
  Search,
  UploadCloud,
  XCircle,
  Clock,
  Info,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import { getClientCache, getClientCacheAgeMs, setClientCache } from '@/lib/client-cache';

interface KpiData {
  total_batches: number;
  total_settled_amount: number;
  total_ads_pushed: number;
  open_negative_alerts: number;
  open_negative_amount: number;
  shipped_total: number;
  shipped_paid: number;
  shipped_unpaid: number;
  shipped_cancelled: number;
  shipped_negative: number;
}

interface BatchRow {
  id: string;
  batch_key: string;
  channel: string;
  store_name: string;
  period_start: string;
  period_end: string;
  file_name: string;
  total_rows: number;
  orders_settled_count: number;
  orders_cancelled_count: number;
  orders_negative_alert_count: number;
  orders_negative_refund_count: number;
  adjustments_count: number;
  total_settled_amount: number;
  total_ads_amount: number;
  ads_breakdown: Record<string, number> | null;
  uploaded_by: string;
  created_at: string;
}

interface SettlementItemRow {
  id: string;
  channel: string;
  store_name: string;
  order_no: string | null;
  transaction_date: string | null;
  transaction_type: string;
  category: string;
  settlement_amount: number;
  revenue_amount: number;
  refund_amount: number;
  fee_amount: number;
  description: string | null;
  reason_detail: string | null;
  needs_action: boolean;
  action_status: 'none' | 'open' | 'investigating' | 'disputed' | 'resolved';
  action_note: string | null;
  is_matched_order: boolean;
  is_matched_shipment: boolean;
}

interface SyncRow {
  id: string;
  order_no: string;
  tracking_no: string;
  channel: string;
  store_name: string;
  courier: string;
  shipped_at: string;
  delivery_status: string;
  settlement_status: string;
  settled_amount: number;
  settled_at: string | null;
  settlement_note: string;
}

interface PreviewSummary {
  channel: string;
  store_name: string;
  period_start: string;
  period_end: string;
  file_name: string;
  total_rows: number;
  orders_settled_count: number;
  orders_cancelled_count: number;
  orders_negative_alert_count: number;
  orders_negative_refund_count: number;
  adjustments_count: number;
  total_settled_amount: number;
  total_ads_amount: number;
  total_negative_alert_amount?: number;
  ads_breakdown: Record<string, number>;
}

interface PreviewSampleAlert {
  order_no: string | null;
  settlement_amount: number;
  reason_detail: string;
}

const ACTION_STATUS_LABEL: Record<string, string> = {
  open: 'Belum Ditindak',
  investigating: 'Sedang Dicek',
  disputed: 'Ajukan Banding/CS',
  resolved: 'Selesai',
};

const SETTLEMENT_BADGE: Record<
  string,
  { label: string; cls: string }
> = {
  settled: {
    label: 'Sudah Cair',
    cls: 'bg-emerald-50 text-emerald-700 border-emerald-200',
  },
  unpaid: {
    label: 'Belum Cair',
    cls: 'bg-amber-50 text-amber-700 border-amber-200',
  },
  cancelled_zero: {
    label: 'Batal (Rp 0)',
    cls: 'bg-slate-100 text-slate-600 border-slate-200',
  },
  negative_alert: {
    label: 'MINUS (Take Action!)',
    cls: 'bg-red-50 text-red-700 border-red-300 font-semibold',
  },
  negative_refund: {
    label: 'Retur / Refund',
    cls: 'bg-orange-50 text-orange-700 border-orange-200',
  },
  adjustment: {
    label: 'Penyesuaian',
    cls: 'bg-blue-50 text-blue-700 border-blue-200',
  },
};

export default function RekonsiliasiPage() {
  const [activeTab, setActiveTab] = useState<
    'alerts' | 'sync' | 'adjustments' | 'batches'
  >('alerts');
  const [channelFilter, setChannelFilter] = useState<string>('all');
  const [storeFilter, setStoreFilter] = useState<string>('all');
  const [syncFilter, setSyncFilter] = useState<string>('all');
  const [search, setSearch] = useState<string>('');

  const [loading, setLoading] = useState(true);
  const [needsMigration, setNeedsMigration] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);

  const [kpi, setKpi] = useState<KpiData>({
    total_batches: 0,
    total_settled_amount: 0,
    total_ads_pushed: 0,
    open_negative_alerts: 0,
    open_negative_amount: 0,
    shipped_total: 0,
    shipped_paid: 0,
    shipped_unpaid: 0,
    shipped_cancelled: 0,
    shipped_negative: 0,
  });
  const [stores, setStores] = useState<string[]>(['SAPAPA']);
  const [batches, setBatches] = useState<BatchRow[]>([]);
  const [alerts, setAlerts] = useState<SettlementItemRow[]>([]);
  const [adjustments, setAdjustments] = useState<SettlementItemRow[]>([]);
  const [syncRows, setSyncRows] = useState<SyncRow[]>([]);

  // Upload state
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [storeInput, setStoreInput] = useState<string>('');
  const [isDragging, setIsDragging] = useState(false);
  const [previewing, setPreviewing] = useState(false);
  const [uploading, setUploading] = useState(false);
  const [preview, setPreview] = useState<PreviewSummary | null>(null);
  const [previewAlerts, setPreviewAlerts] = useState<PreviewSampleAlert[]>([]);
  const [uploadMsg, setUploadMsg] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [savingItemId, setSavingItemId] = useState<string | null>(null);
  const [noteDrafts, setNoteDrafts] = useState<Record<string, string>>({});

  const fetchData = useCallback(async (force = false) => {
    const params = new URLSearchParams();
    if (channelFilter !== 'all') params.set('channel', channelFilter);
    if (storeFilter !== 'all') params.set('store', storeFilter);
    if (syncFilter !== 'all') params.set('sync_filter', syncFilter);
    if (search.trim()) params.set('search', search.trim());
    const qs = params.toString();
    const cacheKey = `rekonsiliasi:${qs || 'all'}`;

    const applyJson = (json: Record<string, unknown>) => {
      setNeedsMigration(false);
      setKpi(json.kpi as KpiData);
      setStores((json.stores as string[]) ?? ['SAPAPA']);
      setBatches((json.batches as BatchRow[]) ?? []);
      setAlerts((json.alerts as SettlementItemRow[]) ?? []);
      setAdjustments((json.adjustments as SettlementItemRow[]) ?? []);
      setSyncRows((json.sync_rows as SyncRow[]) ?? []);
    };

    if (!force) {
      const cached = getClientCache<Record<string, unknown>>(cacheKey, 180_000);
      if (cached && cached.ok) {
        applyJson(cached);
        setLoading(false);
        if (getClientCacheAgeMs(cacheKey) < 45_000) return;
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }
    setLoadError(null);
    try {
      const res = await fetch(`/api/rekonsiliasi?${qs}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (!json.ok) {
        if (json.needs_migration) setNeedsMigration(true);
        setLoadError(json.error || 'Gagal memuat data rekonsiliasi.');
      } else {
        setClientCache(cacheKey, json);
        applyJson(json);
      }
    } catch {
      setLoadError('Terjadi kesalahan jaringan saat memuat data.');
    } finally {
      setLoading(false);
    }
  }, [channelFilter, storeFilter, syncFilter, search]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  async function handleSelectFile(file: File) {
    setSelectedFile(file);
    setUploadMsg(null);
    setPreview(null);
    setPreviewAlerts([]);
    setPreviewing(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      if (storeInput.trim()) fd.append('store_name', storeInput.trim());
      fd.append('dry_run', '1');
      const res = await fetch('/api/rekonsiliasi/upload', {
        method: 'POST',
        body: fd,
      });
      const json = await res.json();
      if (!json.ok) {
        setUploadMsg({
          type: 'error',
          text: json.error || 'Format file Excel tidak dikenali.',
        });
      } else {
        setPreview(json.summary);
        setPreviewAlerts(json.sample_alerts ?? []);
        if (!storeInput.trim() && json.summary?.store_name) {
          setStoreInput(json.summary.store_name);
        }
      }
    } catch {
      setUploadMsg({
        type: 'error',
        text: 'Gagal membaca preview file Excel.',
      });
    } finally {
      setPreviewing(false);
    }
  }

  async function handleConfirmUpload() {
    if (!selectedFile) return;
    setUploading(true);
    setUploadMsg(null);
    try {
      const fd = new FormData();
      fd.append('file', selectedFile);
      if (storeInput.trim()) fd.append('store_name', storeInput.trim());
      const res = await fetch('/api/rekonsiliasi/upload', {
        method: 'POST',
        body: fd,
      });
      const json = await res.json();
      if (!json.ok) {
        setUploadMsg({
          type: 'error',
          text: json.error || 'Gagal menyimpan data rekonsiliasi.',
        });
      } else {
        setUploadMsg({
          type: 'success',
          text:
            json.message ||
            'Rekonsiliasi mingguan & push Ads berhasil disimpan!',
        });
        setSelectedFile(null);
        setPreview(null);
        setPreviewAlerts([]);
        await fetchData();
      }
    } catch {
      setUploadMsg({
        type: 'error',
        text: 'Terjadi kesalahan saat mengupload file.',
      });
    } finally {
      setUploading(false);
    }
  }

  function handleDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    const f = e.dataTransfer.files?.[0];
    if (f) handleSelectFile(f);
  }

  async function updateAlertStatus(
    id: string,
    action_status: SettlementItemRow['action_status'],
    action_note?: string
  ) {
    setSavingItemId(id);
    try {
      const res = await fetch('/api/rekonsiliasi', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ id, action_status, action_note }),
      });
      const json = await res.json();
      if (json.ok) {
        setAlerts((prev) =>
          prev.map((a) =>
            a.id === id
              ? { ...a, action_status, action_note: action_note ?? a.action_note }
              : a
          )
        );
      }
    } finally {
      setSavingItemId(null);
    }
  }

  async function exportNegativeAlertsExcel() {
    if (alerts.length === 0) return;
    const XLSX = await import('xlsx');
    const rows = alerts.map((a) => ({
      'No. Pesanan': a.order_no || '-',
      Marketplace: a.channel.toUpperCase(),
      'Nama Toko': a.store_name,
      Tanggal: a.transaction_date || '-',
      'Nominal Minus (Rp)': Number(a.settlement_amount || 0),
      'Penyebab / Rincian Potongan': a.reason_detail || a.description || '-',
      'Sinkron Resi': a.is_matched_shipment ? 'Ada di Resi' : 'Belum di Scan',
      'Status Tindak Lanjut': ACTION_STATUS_LABEL[a.action_status] || a.action_status,
      Catatan: a.action_note || '',
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Pesanan Minus');
    XLSX.writeFile(
      wb,
      `SAPAPA_Pesanan_Minus_${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  }

  // Ringkasan penyebab minus dari daftar alert yang tampil
  const alertSummary = (() => {
    const totalMinus = alerts.reduce(
      (s, a) => s + Number(a.settlement_amount || 0),
      0
    );
    const weightMismatch = alerts.filter((a) =>
      String(a.reason_detail || '').includes('Selisih berat')
    );
    const ongkirLogistik = alerts.filter(
      (a) =>
        String(a.reason_detail || '').includes('Ongkir') &&
        !String(a.reason_detail || '').includes('Selisih berat')
    );
    const shopeeNoDetail = alerts.filter((a) => a.channel === 'shopee');
    return {
      totalMinus,
      weightMismatchCount: weightMismatch.length,
      weightMismatchSum: weightMismatch.reduce(
        (s, a) => s + Number(a.settlement_amount || 0),
        0
      ),
      ongkirLogistikCount: ongkirLogistik.length,
      ongkirLogistikSum: ongkirLogistik.reduce(
        (s, a) => s + Number(a.settlement_amount || 0),
        0
      ),
      shopeeNoDetailCount: shopeeNoDetail.length,
      shopeeNoDetailSum: shopeeNoDetail.reduce(
        (s, a) => s + Number(a.settlement_amount || 0),
        0
      ),
    };
  })();

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-slate-900 flex items-center gap-2">
            <Scale className="h-6 w-6 text-indigo-600" />
            Rekonsiliasi Penghasilan &amp; Ads Mingguan
          </h1>
          <p className="text-sm text-slate-500 mt-0.5">
            Sinkronisasi ID pesanan terkirim vs dibayarkan (Selesai/Batal), deteksi pesanan minus wajib take action, &amp; push data Ads mingguan Shopee/TikTok.
          </p>
        </div>
        <button
          onClick={() => fetchData(true)}
          disabled={loading}
          className="inline-flex items-center gap-2 rounded-lg border border-slate-200 bg-white px-3.5 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50 transition"
        >
          <RefreshCw className={`h-4 w-4 ${loading ? 'animate-spin' : ''}`} />
          Muat Ulang
        </button>
      </div>

      {/* Warning if migration needed */}
      {needsMigration && (
        <div className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-sm text-amber-900 flex items-start gap-3">
          <AlertTriangle className="h-5 w-5 text-amber-600 shrink-0 mt-0.5" />
          <div>
            <p className="font-semibold">Migrasi Database Belum Dijalankan</p>
            <p className="mt-1">{loadError}</p>
          </div>
        </div>
      )}

      {/* Upload Weekly Income Box */}
      <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-slate-900 flex items-center gap-2">
              <FileSpreadsheet className="h-5 w-5 text-emerald-600" />
              Upload Laporan Penghasilan Mingguan (Shopee &amp; TikTok Shop)
            </h2>
            <p className="text-xs text-slate-500 mt-0.5">
              Otomatis mengenali format <strong>Shopee Transaction Report</strong> &amp; <strong>TikTok Detail Pesanan / Laporan</strong>, sinkron status pesanan, tandai pesanan minus tanpa penyebab jelas, dan push biaya Ads mingguan.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <label className="text-xs font-medium text-slate-600">Nama Toko:</label>
            <input
              type="text"
              value={storeInput}
              onChange={(e) => setStoreInput(e.target.value)}
              placeholder="Otomatis / SAPAPA / By.Fanna"
              className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs focus:border-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413]/25 w-48"
            />
          </div>
        </div>

        <div
          onDragOver={(e) => {
            e.preventDefault();
            setIsDragging(true);
          }}
          onDragLeave={() => setIsDragging(false)}
          onDrop={handleDrop}
          className={`rounded-xl border-2 border-dashed p-6 text-center transition ${
            isDragging
              ? 'border-indigo-500 bg-indigo-50/60'
              : 'border-slate-300 bg-slate-50/50 hover:border-indigo-400'
          }`}
        >
          <UploadCloud className="h-8 w-8 text-indigo-500 mx-auto mb-2" />
          <p className="text-sm font-medium text-slate-700">
            Tarik &amp; lepas file Excel Penghasilan Mingguan (.xlsx) ke sini
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Mendukung file besar TikTok (ribuan baris) &amp; Shopee Transaction Report
          </p>
          <label className="mt-3 inline-flex cursor-pointer items-center gap-2 rounded-lg bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 transition">
            {previewing ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Membaca Excel...
              </>
            ) : (
              <>Pilih File Excel (.xlsx)</>
            )}
            <input
              type="file"
              accept=".xlsx,.xls"
              className="hidden"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) handleSelectFile(f);
                e.target.value = '';
              }}
            />
          </label>
        </div>

        {/* Preview Summary */}
        {preview && (
          <div className="rounded-xl border border-indigo-200 bg-indigo-50/40 p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="text-sm font-semibold text-slate-900">
                Preview: <span className="uppercase text-indigo-700">{preview.channel}</span> · Toko{' '}
                <span className="text-indigo-700">{storeInput || preview.store_name}</span> · Periode{' '}
                <span>{preview.period_start} s/d {preview.period_end}</span>
              </div>
              <span className="text-xs text-slate-500">{preview.file_name} ({preview.total_rows} baris)</span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5 text-xs">
              <div className="rounded-lg bg-white p-2.5 border border-slate-200">
                <div className="text-slate-500">Total Cair</div>
                <div className="font-bold text-slate-900 mt-0.5">
                  {formatRupiah(preview.total_settled_amount)}
                </div>
              </div>
              <div className="rounded-lg bg-white p-2.5 border border-emerald-200">
                <div className="text-emerald-600">Pesanan Selesai</div>
                <div className="font-bold text-emerald-700 mt-0.5">
                  {preview.orders_settled_count} pesanan
                </div>
              </div>
              <div className="rounded-lg bg-white p-2.5 border border-slate-200">
                <div className="text-slate-500">Batal / Rp 0</div>
                <div className="font-bold text-slate-700 mt-0.5">
                  {preview.orders_cancelled_count} pesanan
                </div>
              </div>
              <div className="rounded-lg bg-red-50 p-2.5 border border-red-300">
                <div className="text-red-700 font-medium">Minus (Take Action!)</div>
                <div className="font-bold text-red-700 mt-0.5">
                  {preview.orders_negative_alert_count} pesanan
                </div>
                {typeof preview.total_negative_alert_amount === 'number' &&
                  preview.total_negative_alert_amount < 0 && (
                    <div className="text-[11px] font-semibold text-red-600 mt-0.5">
                      {formatRupiah(preview.total_negative_alert_amount)}
                    </div>
                  )}
              </div>
              <div className="rounded-lg bg-white p-2.5 border border-blue-200">
                <div className="text-blue-600">Penyesuaian / Retur</div>
                <div className="font-bold text-blue-700 mt-0.5">
                  {preview.adjustments_count + preview.orders_negative_refund_count} baris
                </div>
              </div>
              <div className="rounded-lg bg-purple-50 p-2.5 border border-purple-200">
                <div className="text-purple-700 font-medium">Ads Mingguan (Push)</div>
                <div className="font-bold text-purple-800 mt-0.5">
                  {formatRupiah(preview.total_ads_amount)}
                </div>
              </div>
            </div>

            {previewAlerts.length > 0 && (
              <div className="rounded-lg border border-red-200 bg-white p-3 space-y-1.5">
                <div className="text-xs font-semibold text-red-700 flex items-center gap-1.5">
                  <AlertTriangle className="h-3.5 w-3.5" />
                  Contoh Pesanan Minus &amp; Penyebabnya ({previewAlerts.length} dari {preview.orders_negative_alert_count}):
                </div>
                <div className="max-h-36 overflow-y-auto divide-y divide-slate-100 text-[11px]">
                  {previewAlerts.slice(0, 6).map((pa, idx) => (
                    <div key={idx} className="py-1.5 flex items-start justify-between gap-3">
                      <div>
                        <span className="font-mono font-semibold text-slate-900">
                          {pa.order_no || '-'}
                        </span>
                        <span className="text-slate-600 ml-2">{pa.reason_detail}</span>
                      </div>
                      <span className="font-bold text-red-600 shrink-0">
                        {formatRupiah(pa.settlement_amount)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
              <div className="text-xs text-slate-600">
                Rincian Ads:{' '}
                {Object.entries(preview.ads_breakdown || {})
                  .filter(([, v]) => v > 0)
                  .map(([k, v]) => `${k.replace(/_/g, ' ')}: ${formatRupiah(v)}`)
                  .join(' · ') || 'Tidak ada potongan Ads'}
              </div>
              <div className="flex items-center gap-2">
                <button
                  onClick={() => {
                    setSelectedFile(null);
                    setPreview(null);
                  }}
                  className="rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
                >
                  Batal
                </button>
                <button
                  onClick={handleConfirmUpload}
                  disabled={uploading}
                  className="inline-flex items-center gap-2 rounded-lg bg-emerald-600 px-4 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-60"
                >
                  {uploading ? (
                    <>
                      <Loader2 className="h-4 w-4 animate-spin" />
                      Menyinkronkan &amp; Push Ads...
                    </>
                  ) : (
                    <>
                      <CheckCircle2 className="h-4 w-4" />
                      Sinkronkan ID Pesanan &amp; Push Ads Mingguan
                    </>
                  )}
                </button>
              </div>
            </div>
          </div>
        )}

        {uploadMsg && (
          <div
            className={`rounded-xl border p-3.5 text-sm flex items-start gap-2.5 ${
              uploadMsg.type === 'success'
                ? 'border-emerald-200 bg-emerald-50 text-emerald-900'
                : 'border-red-200 bg-red-50 text-red-900'
            }`}
          >
            {uploadMsg.type === 'success' ? (
              <CheckCircle2 className="h-5 w-5 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <XCircle className="h-5 w-5 text-red-600 shrink-0 mt-0.5" />
            )}
            <span>{uploadMsg.text}</span>
          </div>
        )}
      </div>

      {/* KPI Strip */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="rounded-2xl border border-red-200 bg-red-50/70 p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-red-700">
              Wajib Take Action (Minus)
            </span>
            <AlertTriangle className="h-4 w-4 text-red-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-red-700">
            {kpi.open_negative_alerts} pesanan
          </div>
          <div className="mt-1 text-xs text-red-600">
            Total potensi rugi: <strong>{formatRupiah(kpi.open_negative_amount)}</strong>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Terkirim vs Sudah Cair
            </span>
            <CheckCircle2 className="h-4 w-4 text-emerald-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900">
            {kpi.shipped_paid} / {kpi.shipped_total}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Belum cair: <strong className="text-amber-600">{kpi.shipped_unpaid}</strong> · Batal:{' '}
            <strong>{kpi.shipped_cancelled}</strong>
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Total Penghasilan Cair
            </span>
            <Scale className="h-4 w-4 text-indigo-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900">
            {formatRupiah(kpi.total_settled_amount)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Dari {kpi.total_batches} batch laporan mingguan
          </div>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold uppercase tracking-wide text-slate-500">
              Ads Mingguan Di-Push
            </span>
            <Megaphone className="h-4 w-4 text-purple-600" />
          </div>
          <div className="mt-2 text-2xl font-bold text-purple-700">
            {formatRupiah(kpi.total_ads_pushed)}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            Otomatis masuk ke tabel Biaya Ads &amp; Laba Rugi
          </div>
        </div>
      </div>

      {/* Filter Bar & Tabs */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-sm overflow-hidden">
        <div className="border-b border-slate-200 p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
          {/* Tabs */}
          <div className="flex flex-wrap gap-1.5">
            <button
              onClick={() => setActiveTab('alerts')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition flex items-center gap-1.5 ${
                activeTab === 'alerts'
                  ? 'bg-red-600 text-white'
                  : 'bg-red-50 text-red-700 hover:bg-red-100'
              }`}
            >
              <AlertTriangle className="h-3.5 w-3.5" />
              Perlu Take Action ({alerts.length})
            </button>
            <button
              onClick={() => setActiveTab('sync')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'sync'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Terkirim vs Dibayarkan ({syncRows.length})
            </button>
            <button
              onClick={() => setActiveTab('adjustments')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'adjustments'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Penyesuaian &amp; Retur ({adjustments.length})
            </button>
            <button
              onClick={() => setActiveTab('batches')}
              className={`rounded-lg px-3 py-1.5 text-xs font-semibold transition ${
                activeTab === 'batches'
                  ? 'bg-indigo-600 text-white'
                  : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
              }`}
            >
              Riwayat Mingguan &amp; Ads ({batches.length})
            </button>
          </div>

          {/* Filters */}
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={storeFilter}
              onChange={(e) => setStoreFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="all">Semua Toko</option>
              {stores.map((s) => (
                <option key={s} value={s}>
                  Toko: {s}
                </option>
              ))}
            </select>
            <select
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs"
            >
              <option value="all">Semua Marketplace</option>
              <option value="shopee">Shopee</option>
              <option value="tiktok">TikTok Shop</option>
            </select>
            <div className="relative">
              <Search className="h-3.5 w-3.5 text-slate-400 absolute left-2.5 top-2" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari No. Pesanan / Resi…"
                className="rounded-lg border border-slate-300 pl-8 pr-3 py-1.5 text-xs w-48 focus:border-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413]/25"
              />
            </div>
          </div>
        </div>

        {/* TAB 1: PERLU TAKE ACTION (PESANAN MINUS TANPA PENYEBAB JELAS) */}
        {activeTab === 'alerts' && (
          <div>
            {alerts.length > 0 && (
              <div className="px-4 py-3 bg-red-50/50 border-b border-red-100 flex flex-wrap items-center justify-between gap-2 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-semibold text-red-800">
                    Total Minus Ditampilkan: {formatRupiah(alertSummary.totalMinus)} ({alerts.length} pesanan)
                  </span>
                  {alertSummary.ongkirLogistikCount > 0 && (
                    <span className="rounded-full bg-white border border-red-200 px-2.5 py-0.5 text-[11px] text-red-700">
                      Ongkir/Logistik TikTok: <strong>{alertSummary.ongkirLogistikCount}</strong> ({formatRupiah(alertSummary.ongkirLogistikSum)})
                    </span>
                  )}
                  {alertSummary.weightMismatchCount > 0 && (
                    <span className="rounded-full bg-amber-50 border border-amber-300 px-2.5 py-0.5 text-[11px] text-amber-800 font-medium">
                      ⚠ Selisih Berat: <strong>{alertSummary.weightMismatchCount}</strong> ({formatRupiah(alertSummary.weightMismatchSum)})
                    </span>
                  )}
                  {alertSummary.shopeeNoDetailCount > 0 && (
                    <span className="rounded-full bg-white border border-orange-200 px-2.5 py-0.5 text-[11px] text-orange-700">
                      Shopee Tanpa Rincian: <strong>{alertSummary.shopeeNoDetailCount}</strong> ({formatRupiah(alertSummary.shopeeNoDetailSum)})
                    </span>
                  )}
                </div>
                <button
                  onClick={exportNegativeAlertsExcel}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-300 bg-white px-3 py-1.5 text-xs font-semibold text-red-700 hover:bg-red-50 transition"
                >
                  <Download className="h-3.5 w-3.5" />
                  Export Excel Pesanan Minus
                </button>
              </div>
            )}
            <div className="overflow-x-auto">
              {alerts.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  <CheckCircle2 className="h-8 w-8 text-emerald-500 mx-auto mb-2" />
                  Tidak ada pesanan minus tanpa penyebab jelas. Upload laporan mingguan Shopee/TikTok di atas untuk mulai memindai.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 font-semibold">No. Pesanan</th>
                      <th className="px-4 py-3 font-semibold">Toko / Channel</th>
                      <th className="px-4 py-3 font-semibold">Tanggal</th>
                      <th className="px-4 py-3 font-semibold text-right">Nominal Minus</th>
                      <th className="px-4 py-3 font-semibold">Rincian Penyebab Minus</th>
                      <th className="px-4 py-3 font-semibold">Sinkron Kirim</th>
                      <th className="px-4 py-3 font-semibold">Tindak Lanjut &amp; Catatan</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {alerts.map((a) => {
                      const draftNote =
                        noteDrafts[a.id] !== undefined
                          ? noteDrafts[a.id]
                          : a.action_note || '';
                      return (
                        <tr
                          key={a.id}
                          className={
                            a.action_status === 'resolved'
                              ? 'bg-slate-50/60 opacity-70'
                              : 'hover:bg-red-50/30'
                          }
                        >
                          <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                            {a.order_no || '-'}
                          </td>
                          <td className="px-4 py-3">
                            <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-2 py-0.5 font-medium text-slate-700 uppercase">
                              {a.channel}
                            </span>
                            <div className="text-[11px] text-slate-500 mt-0.5">
                              {a.store_name}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-slate-600 whitespace-nowrap">
                            {a.transaction_date || '-'}
                          </td>
                          <td className="px-4 py-3 text-right font-bold text-red-600 whitespace-nowrap">
                            {formatRupiah(a.settlement_amount)}
                          </td>
                          <td className="px-4 py-3 max-w-md text-slate-700 leading-relaxed">
                            {a.reason_detail || a.description}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            {a.is_matched_shipment ? (
                              <span className="inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-medium text-emerald-700 border border-emerald-200">
                                <CheckCircle2 className="h-3 w-3" /> Ada di Resi
                              </span>
                            ) : (
                              <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 px-2 py-0.5 text-[11px] text-slate-500">
                                <Clock className="h-3 w-3" /> Belum di Scan
                              </span>
                            )}
                          </td>
                          <td className="px-4 py-3 space-y-1.5 min-w-[200px]">
                            <select
                              disabled={savingItemId === a.id}
                              value={a.action_status}
                              onChange={(e) =>
                                updateAlertStatus(
                                  a.id,
                                  e.target.value as SettlementItemRow['action_status'],
                                  draftNote
                                )
                              }
                              className={`w-full rounded-lg border px-2 py-1 text-xs font-medium ${
                                a.action_status === 'resolved'
                                  ? 'border-emerald-300 bg-emerald-50 text-emerald-700'
                                  : a.action_status === 'disputed'
                                    ? 'border-blue-300 bg-blue-50 text-blue-700'
                                    : 'border-red-300 bg-red-50 text-red-700'
                              }`}
                            >
                              {Object.entries(ACTION_STATUS_LABEL).map(([val, lbl]) => (
                                <option key={val} value={val}>
                                  {lbl}
                                </option>
                              ))}
                            </select>
                            <input
                              type="text"
                              value={draftNote}
                              onChange={(e) =>
                                setNoteDrafts((prev) => ({
                                  ...prev,
                                  [a.id]: e.target.value,
                                }))
                              }
                              onBlur={() => {
                                if (draftNote !== (a.action_note || '')) {
                                  updateAlertStatus(a.id, a.action_status, draftNote);
                                }
                              }}
                              onKeyDown={(e) => {
                                if (e.key === 'Enter') {
                                  (e.target as HTMLInputElement).blur();
                                }
                              }}
                              placeholder="Catatan / No. Tiket CS…"
                              className="w-full rounded-md border border-slate-200 px-2 py-1 text-[11px] text-slate-700 focus:border-indigo-600 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#141413]/25"
                            />
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* TAB 2: TERKIRIM VS DIBAYARKAN */}
        {activeTab === 'sync' && (
          <div>
            <div className="flex flex-wrap items-center gap-1.5 px-4 py-3 bg-slate-50 border-b border-slate-200">
              {[
                { key: 'all', label: `Semua (${kpi.shipped_total})` },
                { key: 'paid', label: `Sudah Cair (${kpi.shipped_paid})` },
                { key: 'unpaid', label: `Belum Cair (${kpi.shipped_unpaid})` },
                { key: 'cancelled', label: `Batal / Rp 0 (${kpi.shipped_cancelled})` },
                { key: 'negative', label: `Minus (${kpi.shipped_negative})` },
              ].map((f) => (
                <button
                  key={f.key}
                  onClick={() => setSyncFilter(f.key)}
                  className={`rounded-full px-3 py-1 text-xs font-medium transition ${
                    syncFilter === f.key
                      ? 'bg-slate-900 text-white'
                      : 'bg-white border border-slate-200 text-slate-600 hover:bg-slate-100'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>
            <div className="overflow-x-auto">
              {syncRows.length === 0 ? (
                <div className="p-10 text-center text-sm text-slate-500">
                  Belum ada data pengiriman yang cocok dengan filter ini.
                </div>
              ) : (
                <table className="w-full text-left text-xs">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-3 font-semibold">No. Pesanan</th>
                      <th className="px-4 py-3 font-semibold">No. Resi &amp; Kurir</th>
                      <th className="px-4 py-3 font-semibold">Toko / Channel</th>
                      <th className="px-4 py-3 font-semibold">Tgl Kirim</th>
                      <th className="px-4 py-3 font-semibold">Status Pembayaran</th>
                      <th className="px-4 py-3 font-semibold text-right">Dibayarkan</th>
                      <th className="px-4 py-3 font-semibold">Catatan Sinkronisasi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {syncRows.map((r) => {
                      const badge =
                        SETTLEMENT_BADGE[r.settlement_status] ||
                        SETTLEMENT_BADGE.unpaid;
                      return (
                        <tr key={r.id} className="hover:bg-slate-50">
                          <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                            {r.order_no}
                          </td>
                          <td className="px-4 py-3">
                            <div className="font-mono text-slate-700">{r.tracking_no}</div>
                            <div className="text-[11px] text-slate-400">{r.courier}</div>
                          </td>
                          <td className="px-4 py-3">
                            <span className="uppercase font-medium text-slate-700">
                              {r.channel}
                            </span>{' '}
                            · <span className="text-slate-500">{r.store_name}</span>
                          </td>
                          <td className="px-4 py-3 text-slate-600">
                            {r.shipped_at ? r.shipped_at.slice(0, 10) : '-'}
                          </td>
                          <td className="px-4 py-3">
                            <span
                              className={`inline-flex rounded-full border px-2.5 py-0.5 text-[11px] ${badge.cls}`}
                            >
                              {badge.label}
                            </span>
                          </td>
                          <td
                            className={`px-4 py-3 text-right font-semibold ${
                              r.settled_amount < 0
                                ? 'text-red-600'
                                : r.settled_amount > 0
                                  ? 'text-emerald-700'
                                  : 'text-slate-400'
                            }`}
                          >
                            {r.settled_amount !== 0
                              ? formatRupiah(r.settled_amount)
                              : '-'}
                          </td>
                          <td className="px-4 py-3 max-w-xs text-slate-500">
                            {r.settlement_note || '-'}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        )}

        {/* TAB 3: PENYESUAIAN & RETUR (ADA ALASAN) */}
        {activeTab === 'adjustments' && (
          <div className="overflow-x-auto">
            {adjustments.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                <Info className="h-8 w-8 text-slate-400 mx-auto mb-2" />
                Belum ada data penyesuaian atau retur.
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Tanggal</th>
                    <th className="px-4 py-3 font-semibold">No. Pesanan</th>
                    <th className="px-4 py-3 font-semibold">Toko / Channel</th>
                    <th className="px-4 py-3 font-semibold">Jenis</th>
                    <th className="px-4 py-3 font-semibold text-right">Nominal</th>
                    <th className="px-4 py-3 font-semibold">Alasan Penyesuaian</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {adjustments.map((adj) => (
                    <tr key={adj.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-slate-600">
                        {adj.transaction_date || '-'}
                      </td>
                      <td className="px-4 py-3 font-mono font-medium text-slate-800">
                        {adj.order_no || '-'}
                      </td>
                      <td className="px-4 py-3">
                        <span className="uppercase font-medium text-slate-700">
                          {adj.channel}
                        </span>{' '}
                        · {adj.store_name}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`rounded-full px-2 py-0.5 text-[11px] font-medium ${
                            adj.category === 'negative_refund'
                              ? 'bg-orange-50 text-orange-700'
                              : 'bg-blue-50 text-blue-700'
                          }`}
                        >
                          {adj.transaction_type}
                        </span>
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-bold ${
                          adj.settlement_amount < 0
                            ? 'text-red-600'
                            : 'text-emerald-700'
                        }`}
                      >
                        {formatRupiah(adj.settlement_amount)}
                      </td>
                      <td className="px-4 py-3 max-w-md text-slate-600">
                        {adj.reason_detail || adj.description}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* TAB 4: RIWAYAT UPLOAD & PUSH ADS MINGGUAN */}
        {activeTab === 'batches' && (
          <div className="overflow-x-auto">
            {batches.length === 0 ? (
              <div className="p-10 text-center text-sm text-slate-500">
                Belum ada riwayat upload laporan mingguan.
              </div>
            ) : (
              <table className="w-full text-left text-xs">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-4 py-3 font-semibold">Periode Mingguan</th>
                    <th className="px-4 py-3 font-semibold">Marketplace &amp; Toko</th>
                    <th className="px-4 py-3 font-semibold">File</th>
                    <th className="px-4 py-3 font-semibold text-right">Selesai / Batal / Minus</th>
                    <th className="px-4 py-3 font-semibold text-right">Total Cair</th>
                    <th className="px-4 py-3 font-semibold text-right">Ads Mingguan Di-Push</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {batches.map((b) => (
                    <tr key={b.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-semibold text-slate-900">
                        {b.period_start} s/d {b.period_end}
                      </td>
                      <td className="px-4 py-3">
                        <span className="uppercase font-semibold text-indigo-700">
                          {b.channel}
                        </span>{' '}
                        · {b.store_name}
                      </td>
                      <td className="px-4 py-3 text-slate-500 max-w-xs truncate">
                        {b.file_name}
                      </td>
                      <td className="px-4 py-3 text-right">
                        <span className="text-emerald-700 font-semibold">
                          {b.orders_settled_count}
                        </span>{' '}
                        / <span className="text-slate-500">{b.orders_cancelled_count}</span> /{' '}
                        <span className="text-red-600 font-bold">
                          {b.orders_negative_alert_count}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-slate-900">
                        {formatRupiah(b.total_settled_amount)}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-purple-700">
                        {formatRupiah(b.total_ads_amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
