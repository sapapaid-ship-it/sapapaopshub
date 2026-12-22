'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  FileSignature,
  Truck,
  CheckCircle2,
  Clock,
  Camera,
  Download,
  Eye,
  Search,
  RefreshCw,
  Trash2,
  X,
  RotateCcw,
  FileSpreadsheet,
  AlertCircle,
  ShieldCheck,
  Package,
} from 'lucide-react';
import { getTodayDateWIB } from '@/lib/format';

interface CourierShipmentItem {
  id: string;
  tracking_no: string;
  order_no: string | null;
  channel: string;
  item_summary: string | null;
  shipped_at: string | null;
  scanned_by: string | null;
  already_handed_over: boolean;
  handover_no: string | null;
}

interface CourierGroup {
  courier: string;
  total_packages: number;
  handed_over_count: number;
  remaining_count: number;
  channels: Record<string, number>;
  shipments: CourierShipmentItem[];
}

interface HandoverSummaryItem {
  id: string;
  handover_no: string;
  handover_date: string;
  signed_at: string;
  courier: string;
  courier_name: string;
  courier_phone: string | null;
  vehicle_plate: string | null;
  total_bags: number;
  total_packages: number;
  staff_name: string;
  notes: string | null;
  channels: Record<string, number>;
  has_signature: boolean;
  has_photo: boolean;
}

interface HandoverFullDetail extends HandoverSummaryItem {
  tracking_nos: string[];
  signature_data_url: string;
  photo_data_url: string | null;
}

interface HandoverGetResponse {
  ok: boolean;
  date: string;
  total_packages: number;
  total_handed_over: number;
  total_remaining: number;
  couriers: CourierGroup[];
  history: HandoverSummaryItem[];
}

function openPdfFromBase64(base64: string, filename: string) {
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  const blob = new Blob([bytes], { type: 'application/pdf' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.target = '_blank';
  link.rel = 'noopener noreferrer';
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

function formatWibShort(iso: string): string {
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return iso;
  const wib = new Date(ms + 7 * 3600 * 1000).toISOString();
  return `${wib.slice(0, 10)} · ${wib.slice(11, 16)} WIB`;
}

async function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onerror = () => reject(new Error('Gagal membaca file gambar.'));
    reader.onload = () => {
      const img = new Image();
      img.onerror = () => reject(new Error('Format gambar tidak didukung.'));
      img.onload = () => {
        const maxSide = 880;
        const scale = Math.min(1, maxSide / Math.max(img.width, img.height));
        const w = Math.max(1, Math.round(img.width * scale));
        const h = Math.max(1, Math.round(img.height * scale));
        const canvas = document.createElement('canvas');
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext('2d');
        if (!ctx) return reject(new Error('Canvas tidak tersedia.'));
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, w, h);
        ctx.drawImage(img, 0, 0, w, h);
        resolve(canvas.toDataURL('image/jpeg', 0.72));
      };
      img.src = String(reader.result || '');
    };
    reader.readAsDataURL(file);
  });
}

export default function BeritaAcaraKurirPanel({
  operatorName,
  canWrite,
  isOwner,
}: {
  operatorName: string;
  canWrite: boolean;
  isOwner: boolean;
}) {
  const [date, setDate] = useState(getTodayDateWIB());
  const [data, setData] = useState<HandoverGetResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Pencarian cepat bukti serah terima per nomor resi
  const [proofQuery, setProofQuery] = useState('');
  const [searchingProof, setSearchingProof] = useState(false);
  const [proofMatches, setProofMatches] = useState<HandoverFullDetail[] | null>(null);

  // Modal buat Berita Acara + Papan Tanda Tangan Digital
  const [signingCourier, setSigningCourier] = useState<CourierGroup | null>(null);
  const [includeAlreadySigned, setIncludeAlreadySigned] = useState(false);
  const [courierName, setCourierName] = useState('');
  const [courierPhone, setCourierPhone] = useState('');
  const [vehiclePlate, setVehiclePlate] = useState('');
  const [totalBags, setTotalBags] = useState(1);
  const [notes, setNotes] = useState('');
  const [photoDataUrl, setPhotoDataUrl] = useState<string | null>(null);
  const [hasSignature, setHasSignature] = useState(false);
  const [saving, setSaving] = useState(false);
  const [downloadingPdfId, setDownloadingPdfId] = useState<string | null>(null);

  // Modal lihat bukti Berita Acara tersimpan
  const [viewingDetail, setViewingDetail] = useState<HandoverFullDetail | null>(null);
  const [loadingDetailId, setLoadingDetailId] = useState<string | null>(null);
  const [detailTrackFilter, setDetailTrackFilter] = useState('');

  // Signature Pad Canvas Refs
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const drawingRef = useRef(false);
  const lastPtRef = useRef<{ x: number; y: number } | null>(null);
  const photoInputRef = useRef<HTMLInputElement | null>(null);

  const loadData = useCallback(async (targetDate = date) => {
    setLoading(true);
    try {
      const res = await fetch(`/api/resi/handover?date=${encodeURIComponent(targetDate)}`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as HandoverGetResponse;
      if (json.ok) {
        setData(json);
      }
    } finally {
      setLoading(false);
    }
  }, [date]);

  useEffect(() => {
    loadData(date);
  }, [date, loadData]);

  // Setup Signature Canvas saat modal dibuka
  useEffect(() => {
    if (!signingCourier) return;
    const timer = window.setTimeout(() => {
      const canvas = canvasRef.current;
      if (!canvas) return;
      const rect = canvas.getBoundingClientRect();
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      canvas.width = Math.max(300, Math.round(rect.width * dpr));
      canvas.height = Math.max(150, Math.round(rect.height * dpr));
      const ctx = canvas.getContext('2d');
      if (ctx) {
        ctx.scale(dpr, dpr);
        ctx.fillStyle = '#FFFFFF';
        ctx.fillRect(0, 0, rect.width, rect.height);
        ctx.strokeStyle = '#141413';
        ctx.lineWidth = 2.4;
        ctx.lineCap = 'round';
        ctx.lineJoin = 'round';
      }
    }, 60);
    return () => window.clearTimeout(timer);
  }, [signingCourier]);

  function getCanvasPoint(e: React.PointerEvent<HTMLCanvasElement>) {
    const canvas = canvasRef.current;
    if (!canvas) return { x: 0, y: 0 };
    const rect = canvas.getBoundingClientRect();
    return { x: e.clientX - rect.left, y: e.clientY - rect.top };
  }

  function handleSigPointerDown(e: React.PointerEvent<HTMLCanvasElement>) {
    e.preventDefault();
    e.currentTarget.setPointerCapture(e.pointerId);
    drawingRef.current = true;
    const pt = getCanvasPoint(e);
    lastPtRef.current = pt;
    const ctx = canvasRef.current?.getContext('2d');
    if (ctx) {
      ctx.beginPath();
      ctx.arc(pt.x, pt.y, 1.1, 0, Math.PI * 2);
      ctx.fillStyle = '#141413';
      ctx.fill();
    }
    setHasSignature(true);
  }

  function handleSigPointerMove(e: React.PointerEvent<HTMLCanvasElement>) {
    if (!drawingRef.current) return;
    e.preventDefault();
    const ctx = canvasRef.current?.getContext('2d');
    const prev = lastPtRef.current;
    const pt = getCanvasPoint(e);
    if (ctx && prev) {
      ctx.beginPath();
      ctx.moveTo(prev.x, prev.y);
      ctx.lineTo(pt.x, pt.y);
      ctx.stroke();
    }
    lastPtRef.current = pt;
  }

  function handleSigPointerUp() {
    drawingRef.current = false;
    lastPtRef.current = null;
  }

  function clearSignature() {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const ctx = canvas.getContext('2d');
    const rect = canvas.getBoundingClientRect();
    if (ctx) {
      ctx.fillStyle = '#FFFFFF';
      ctx.fillRect(0, 0, rect.width, rect.height);
    }
    setHasSignature(false);
  }

  function openSignModal(group: CourierGroup) {
    setSigningCourier(group);
    setIncludeAlreadySigned(group.remaining_count === 0);
    setCourierName('');
    setCourierPhone('');
    setVehiclePlate('');
    setTotalBags(Math.max(1, Math.ceil((group.remaining_count || group.total_packages) / 60)));
    setNotes('');
    setPhotoDataUrl(null);
    setHasSignature(false);
    setToast(null);
  }

  async function handleSelectPhoto(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    try {
      const compressed = await compressImageToDataUrl(file);
      setPhotoDataUrl(compressed);
    } catch {
      setToast({ type: 'error', text: 'Gagal memproses foto karung pickup.' });
    }
  }

  async function handleSubmitHandover(e: React.FormEvent) {
    e.preventDefault();
    if (!signingCourier) return;
    if (!courierName.trim()) {
      setToast({ type: 'error', text: 'Isi Nama Kurir Penerima terlebih dahulu.' });
      return;
    }
    if (!hasSignature || !canvasRef.current) {
      setToast({ type: 'error', text: 'Minta kurir membubuhkan tanda tangan di kotak terlebih dahulu.' });
      return;
    }

    const targetShipments = includeAlreadySigned
      ? signingCourier.shipments
      : signingCourier.shipments.filter((s) => !s.already_handed_over);

    if (targetShipments.length === 0) {
      setToast({ type: 'error', text: 'Tidak ada paket yang dipilih untuk Berita Acara.' });
      return;
    }

    const channelsCount: Record<string, number> = {};
    for (const s of targetShipments) {
      channelsCount[s.channel] = (channelsCount[s.channel] || 0) + 1;
    }

    const signatureDataUrl = canvasRef.current.toDataURL('image/png');
    setSaving(true);
    setToast(null);
    try {
      const res = await fetch('/api/resi/handover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_handover',
          handover_date: date,
          courier: signingCourier.courier,
          courier_name: courierName.trim(),
          courier_phone: courierPhone.trim() || undefined,
          vehicle_plate: vehiclePlate.trim().toUpperCase() || undefined,
          total_bags: totalBags,
          notes: notes.trim() || undefined,
          staff_name: operatorName || 'Admin Gudang',
          channels: channelsCount,
          tracking_nos: targetShipments.map((s) => s.tracking_no),
          signature_data_url: signatureDataUrl,
          photo_data_url: photoDataUrl || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setToast({ type: 'error', text: json.error || 'Gagal menyimpan Berita Acara.' });
        return;
      }

      if (json.pdf_base64 && json.filename) {
        openPdfFromBase64(json.pdf_base64, json.filename);
      }
      setToast({ type: 'success', text: json.message || 'Berita Acara resmi tersimpan!' });
      setSigningCourier(null);
      await loadData(date);
    } catch {
      setToast({ type: 'error', text: 'Koneksi bermasalah saat menyimpan Berita Acara.' });
    } finally {
      setSaving(false);
    }
  }

  async function handleDownloadPdf(handoverId: string) {
    setDownloadingPdfId(handoverId);
    try {
      const res = await fetch('/api/resi/handover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'generate_pdf', handover_id: handoverId }),
      });
      const json = await res.json();
      if (json.ok && json.pdf_base64) {
        openPdfFromBase64(json.pdf_base64, json.filename || 'Berita-Acara-Kurir.pdf');
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal membuat PDF Berita Acara.' });
      }
    } finally {
      setDownloadingPdfId(null);
    }
  }

  async function handleViewDetail(handoverId: string) {
    setLoadingDetailId(handoverId);
    setDetailTrackFilter('');
    try {
      const res = await fetch(`/api/resi/handover?handover_id=${encodeURIComponent(handoverId)}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (json.ok && json.handover) {
        setViewingDetail(json.handover as HandoverFullDetail);
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal memuat detail Berita Acara.' });
      }
    } finally {
      setLoadingDetailId(null);
    }
  }

  async function handleExportHandoverExcel(detail: HandoverFullDetail) {
    const XLSX = await import('xlsx');
    const rows = (detail.tracking_nos ?? []).map((tn, idx) => ({
      No: idx + 1,
      No_Berita_Acara: detail.handover_no,
      Tanggal: detail.handover_date,
      Waktu_Serah_WIB: formatWibShort(detail.signed_at),
      Ekspedisi: detail.courier,
      Nama_Kurir: detail.courier_name,
      Plat_Kendaraan: detail.vehicle_plate || '-',
      No_Resi: tn,
    }));
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(rows), 'Daftar Resi BA');
    XLSX.writeFile(wb, `${detail.handover_no}.xlsx`);
  }

  async function handleSearchProof(e: React.FormEvent) {
    e.preventDefault();
    const q = proofQuery.trim();
    if (q.length < 3) return;
    setSearchingProof(true);
    try {
      const res = await fetch(
        `/api/resi/handover?search_tracking=${encodeURIComponent(q)}`,
        { cache: 'no-store' }
      );
      const json = await res.json();
      if (json.ok) {
        setProofMatches((json.matches ?? []) as HandoverFullDetail[]);
      }
    } finally {
      setSearchingProof(false);
    }
  }

  async function handleDeleteHandover(item: HandoverSummaryItem) {
    if (!window.confirm(`Hapus Berita Acara ${item.handover_no} (${item.courier_name})?`)) return;
    const res = await fetch(`/api/resi/handover?id=${encodeURIComponent(item.id)}`, {
      method: 'DELETE',
    });
    const json = await res.json();
    if (json.ok) {
      setToast({ type: 'success', text: `Berita Acara ${item.handover_no} dihapus.` });
      await loadData(date);
    } else {
      setToast({ type: 'error', text: json.error || 'Gagal menghapus Berita Acara.' });
    }
  }

  const targetShipmentsInModal = signingCourier
    ? includeAlreadySigned
      ? signingCourier.shipments
      : signingCourier.shipments.filter((s) => !s.already_handed_over)
    : [];

  return (
    <div className="space-y-5">
      {toast && (
        <div
          className={`p-3.5 rounded-2xl border flex items-center justify-between gap-3 text-xs sm:text-sm font-semibold ${
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : 'bg-rose-50 border-rose-300 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertCircle className="w-4 h-4 shrink-0 text-rose-600" />
            )}
            <span>{toast.text}</span>
          </div>
          <button type="button" onClick={() => setToast(null)} className="p-1 hover:opacity-70">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* Header + Pencarian Cepat Bukti Serah Terima Resi Hilang */}
      <div className="bg-gradient-to-br from-white via-[#FAF8F4] to-[#F3EFE7] rounded-3xl border border-[#E5E1D8] p-5 shadow-xs space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="space-y-1">
            <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#F1EDE5] border border-[#DDD7CB] text-slate-700 text-[11px] font-semibold">
              <FileSignature className="w-3.5 h-3.5" />
              Bukti Hukum Serah Terima Ekspedisi (Handover Manifest Digital)
            </div>
            <h2 className="text-lg font-extrabold text-slate-900">
              Berita Acara Serah Terima Kurir + Tanda Tangan Digital &amp; PDF Resmi
            </h2>
            <p className="text-xs sm:text-sm text-slate-600">
              Setiap kali kurir J&amp;T / GTL / SPX pickup paket, minta tanda tangan langsung di layar + foto karung. Jika nanti ada paket <strong>gagal scan kurir / hilang</strong>, bukti PDF bertanda tangan siap klaim dalam 2 detik.
            </p>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            <input
              type="date"
              value={date}
              onChange={(e) => setDate(e.target.value)}
              className="px-3 py-2 rounded-xl border border-[#DDD7CB] bg-white text-xs font-mono font-semibold text-slate-800"
            />
            <button
              type="button"
              onClick={() => loadData(date)}
              disabled={loading}
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#DDD7CB] bg-white hover:bg-[#F3F0EA] text-xs font-semibold text-slate-700"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
          </div>
        </div>

        {/* Lacak Cepat Bukti Serah Terima berdasarkan No. Resi */}
        <form
          onSubmit={handleSearchProof}
          className="flex flex-col sm:flex-row gap-2 pt-3 border-t border-[#E5E1D8]"
        >
          <div className="relative flex-1">
            <Search className="w-4 h-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2" />
            <input
              value={proofQuery}
              onChange={(e) => {
                setProofQuery(e.target.value);
                if (!e.target.value.trim()) setProofMatches(null);
              }}
              placeholder="Cek bukti klaim: ketik/scan No. Resi, No. BA, atau Nama Kurir..."
              className="w-full pl-10 pr-3 py-2.5 rounded-xl border border-[#DFDAD0] bg-white text-xs font-mono focus:border-slate-900 outline-none"
            />
          </div>
          <button
            type="submit"
            disabled={searchingProof || proofQuery.trim().length < 3}
            className="px-4 py-2.5 rounded-xl bg-gradient-to-b from-[#282623] to-[#151413] text-white text-xs font-semibold disabled:opacity-50 shrink-0"
          >
            {searchingProof ? 'Mencari...' : 'Cari Bukti Serah Terima'}
          </button>
        </form>

        {proofMatches !== null && (
          <div className="p-3.5 rounded-2xl bg-white border border-[#DFDAD0] space-y-2.5">
            <div className="flex items-center justify-between text-xs">
              <span className="font-bold text-slate-900">
                Hasil Lacak Bukti untuk &ldquo;{proofQuery.toUpperCase()}&rdquo; ({proofMatches.length} ditemukan)
              </span>
              <button
                type="button"
                onClick={() => {
                  setProofMatches(null);
                  setProofQuery('');
                }}
                className="text-slate-500 hover:text-slate-900 font-semibold"
              >
                Tutup
              </button>
            </div>
            {proofMatches.length === 0 ? (
              <p className="text-xs text-slate-500">
                Belum ditemukan Berita Acara bertanda tangan yang memuat resi tersebut.
              </p>
            ) : (
              <div className="space-y-2">
                {proofMatches.map((m) => (
                  <div
                    key={m.id}
                    className="p-3 rounded-xl bg-[#FAF8F4] border border-[#E5E1D8] flex flex-wrap items-center justify-between gap-3 text-xs"
                  >
                    <div>
                      <div className="font-bold text-slate-900 flex items-center gap-2">
                        <span className="font-mono">{m.handover_no}</span>
                        <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-bold">
                          ✓ BERTANDA TANGAN
                        </span>
                      </div>
                      <p className="text-slate-600 mt-0.5">
                        Kurir: <strong>{m.courier_name}</strong> ({m.courier}
                        {m.vehicle_plate ? ` · ${m.vehicle_plate}` : ''}) ·{' '}
                        {formatWibShort(m.signed_at)} · {m.total_packages} paket
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setViewingDetail(m)}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-white border border-[#DFDAD0] text-slate-800 font-semibold hover:bg-slate-50"
                      >
                        <Eye className="w-3.5 h-3.5" />
                        Lihat TTD &amp; Foto
                      </button>
                      <button
                        type="button"
                        onClick={() => handleDownloadPdf(m.id)}
                        disabled={downloadingPdfId === m.id}
                        className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-900 text-white font-semibold"
                      >
                        <Download className="w-3.5 h-3.5" />
                        PDF Klaim
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>

      {/* 3 KPI Ringkas Tanggal Terpilih */}
      <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
        <div className="bg-gradient-to-b from-white to-[#FAF8F4] rounded-2xl border border-[#E5E1D8] p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-slate-500">
            <span>Total Paket Terkirim ({date})</span>
            <Package className="w-4 h-4 text-slate-500" />
          </div>
          <p className="mt-1.5 text-3xl font-black text-slate-900 tabular-nums">
            {data?.total_packages ?? 0}
          </p>
          <p className="text-[11px] text-slate-500 mt-0.5">
            Dari {data?.couriers.length ?? 0} ekspedisi aktif
          </p>
        </div>

        <div className="bg-gradient-to-b from-white to-emerald-50/50 rounded-2xl border border-emerald-200/80 p-4 shadow-xs">
          <div className="flex items-center justify-between text-xs font-semibold text-emerald-800">
            <span>Sudah Berita Acara (Aman)</span>
            <ShieldCheck className="w-4 h-4 text-emerald-600" />
          </div>
          <p className="mt-1.5 text-3xl font-black text-emerald-900 tabular-nums">
            {data?.total_handed_over ?? 0}
          </p>
          <p className="text-[11px] text-emerald-700 mt-0.5">
            Sudah ditandatangani kurir pickup
          </p>
        </div>

        <div className="bg-gradient-to-br from-[#23211E] via-[#181715] to-[#11100F] text-[#FAF9F6] rounded-2xl p-4 shadow-sm">
          <div className="flex items-center justify-between text-xs font-semibold text-stone-300">
            <span>Menunggu Serah Terima Kurir</span>
            <Clock className="w-4 h-4 text-stone-300" />
          </div>
          <p className="mt-1.5 text-3xl font-black text-white tabular-nums">
            {data?.total_remaining ?? 0}
          </p>
          <p className="text-[11px] text-stone-300 mt-0.5">
            Siap dibuatkan Berita Acara saat kurir datang
          </p>
        </div>
      </div>

      {/* Kartu Per Ekspedisi untuk Buat Berita Acara 1-Klik */}
      <div className="space-y-3">
        <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
          <Truck className="w-4 h-4 text-slate-600" />
          Siap Serah Terima per Ekspedisi ({date})
        </h3>
        {loading ? (
          <div className="bg-white rounded-2xl border border-[#E5E1D8] p-8 text-center text-xs text-slate-500">
            Memuat daftar paket per ekspedisi…
          </div>
        ) : (data?.couriers.length ?? 0) === 0 ? (
          <div className="bg-white rounded-2xl border border-[#E5E1D8] p-10 text-center text-xs text-slate-500">
            Belum ada paket terkirim pada tanggal <strong>{date}</strong>. Scan paket di tab{' '}
            <strong>1. Scan Resi Terkirim</strong> terlebih dahulu.
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-3.5">
            {(data?.couriers ?? []).map((c) => {
              const allDone = c.remaining_count === 0;
              return (
                <div
                  key={c.courier}
                  className="bg-gradient-to-b from-white to-[#FAF8F4] rounded-2xl border border-[#E5E1D8] p-4 shadow-xs flex flex-col justify-between gap-4"
                >
                  <div className="space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-sm font-extrabold text-slate-900 truncate">
                        {c.courier}
                      </span>
                      {allDone ? (
                        <span className="px-2 py-0.5 rounded-full bg-emerald-100 text-emerald-800 text-[10px] font-bold shrink-0">
                          ✓ Semua Sudah BA
                        </span>
                      ) : (
                        <span className="px-2 py-0.5 rounded-full bg-[#EFECE5] text-slate-800 text-[10px] font-bold shrink-0">
                          {c.remaining_count} Belum BA
                        </span>
                      )}
                    </div>

                    <div className="flex items-baseline gap-2">
                      <span className="text-3xl font-black text-slate-900 tabular-nums">
                        {c.total_packages}
                      </span>
                      <span className="text-xs text-slate-500 font-medium">
                        total paket ({c.handed_over_count} sudah BA · {c.remaining_count} sisa)
                      </span>
                    </div>

                    <div className="flex flex-wrap gap-1.5 pt-1">
                      {Object.entries(c.channels).map(([ch, cnt]) => (
                        <span
                          key={ch}
                          className="px-2 py-0.5 rounded-lg bg-white border border-[#E5E1D8] text-[10.5px] font-semibold text-slate-700 uppercase"
                        >
                          {ch}: {cnt}
                        </span>
                      ))}
                    </div>
                  </div>

                  <button
                    type="button"
                    disabled={!canWrite}
                    onClick={() => openSignModal(c)}
                    className={`w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-xl text-xs font-bold transition-colors disabled:opacity-50 ${
                      allDone
                        ? 'bg-white hover:bg-[#F3F0EA] border border-[#DDD7CB] text-slate-800'
                        : 'bg-gradient-to-b from-[#282623] to-[#151413] hover:from-[#34322E] hover:to-[#1E1D1B] text-[#FAF9F6] shadow-xs'
                    }`}
                  >
                    <FileSignature className="w-4 h-4" />
                    {allDone
                      ? 'Buat Berita Acara Ulang / Tambahan'
                      : `Buat Berita Acara & TTD Kurir (${c.remaining_count} Paket)`}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Riwayat Berita Acara Tersimpan */}
      <div className="bg-white rounded-2xl border border-[#E5E1D8] shadow-xs overflow-hidden">
        <div className="px-4 py-3.5 border-b border-[#EFECE5] flex items-center justify-between">
          <div>
            <h3 className="text-sm font-bold text-slate-900">
              Arsip Berita Acara Serah Terima Kurir ({data?.history.length ?? 0})
            </h3>
            <p className="text-[11px] text-slate-500">
              Tersimpan permanen beserta tanda tangan digital &amp; foto karung — siap diunduh kapan saja untuk bukti klaim.
            </p>
          </div>
        </div>

        {(data?.history.length ?? 0) === 0 ? (
          <div className="py-10 px-4 text-center text-xs text-slate-500">
            Belum ada Berita Acara Serah Terima yang disimpan. Klik tombol{' '}
            <strong>Buat Berita Acara &amp; TTD Kurir</strong> di kartu ekspedisi di atas.
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-xs">
              <thead className="bg-[#FAF8F4] border-b border-[#E5E1D8] text-slate-600">
                <tr>
                  <th className="text-left px-4 py-3 font-bold">No. Dokumen &amp; Waktu</th>
                  <th className="text-left px-4 py-3 font-bold">Ekspedisi &amp; Kurir</th>
                  <th className="text-left px-4 py-3 font-bold">Volume Serah</th>
                  <th className="text-left px-4 py-3 font-bold">Staf Gudang &amp; Bukti</th>
                  <th className="text-right px-4 py-3 font-bold">Dokumen</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[#EFECE5]">
                {(data?.history ?? []).map((item) => (
                  <tr key={item.id} className="hover:bg-[#FAF8F4]/80 transition-colors">
                    <td className="px-4 py-3 whitespace-nowrap">
                      <div className="font-mono font-bold text-slate-900">{item.handover_no}</div>
                      <div className="text-[11px] text-slate-500">
                        {formatWibShort(item.signed_at)}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-bold text-slate-900">{item.courier}</div>
                      <div className="text-[11px] text-slate-600">
                        Kurir: <strong>{item.courier_name}</strong>
                        {item.vehicle_plate ? ` · ${item.vehicle_plate}` : ''}
                        {item.courier_phone ? ` · ${item.courier_phone}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3 whitespace-nowrap">
                      <span className="font-bold text-slate-900 tabular-nums">
                        {item.total_packages} paket
                      </span>
                      <span className="text-slate-500"> · {item.total_bags} karung</span>
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-medium text-slate-800">{item.staff_name}</div>
                      <div className="flex items-center gap-1.5 mt-0.5">
                        {item.has_signature && (
                          <span className="px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-semibold">
                            ✓ TTD Digital
                          </span>
                        )}
                        {item.has_photo && (
                          <span className="px-1.5 py-0.5 rounded bg-[#F3F0EA] border border-[#DFDAD0] text-slate-700 text-[10px] font-semibold">
                            ✓ Foto Karung
                          </span>
                        )}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => handleViewDetail(item.id)}
                          disabled={loadingDetailId === item.id}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg border border-[#DFDAD0] bg-white hover:bg-[#F3F0EA] text-slate-800 font-semibold"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          Bukti
                        </button>
                        <button
                          type="button"
                          onClick={() => handleDownloadPdf(item.id)}
                          disabled={downloadingPdfId === item.id}
                          className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg bg-slate-900 hover:bg-slate-800 text-white font-semibold"
                        >
                          <Download className="w-3.5 h-3.5" />
                          {downloadingPdfId === item.id ? 'PDF…' : 'PDF A4'}
                        </button>
                        {isOwner && (
                          <button
                            type="button"
                            onClick={() => handleDeleteHandover(item)}
                            className="p-1.5 rounded-lg text-slate-400 hover:text-rose-600 hover:bg-rose-50"
                            title="Hapus Berita Acara (Owner)"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        )}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* MODAL BUAT BERITA ACARA + PAPAN TANDA TANGAN DIGITAL KURIR */}
      {signingCourier && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
          onClick={() => !saving && setSigningCourier(null)}
        >
          <form
            onSubmit={handleSubmitHandover}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl bg-white rounded-3xl border border-[#DFDAD0] shadow-2xl overflow-hidden my-auto"
          >
            <div className="bg-gradient-to-r from-[#1F1E1C] to-[#131211] text-[#FAF9F6] px-5 py-4 flex items-center justify-between">
              <div>
                <div className="text-[11px] text-stone-300 font-semibold">
                  Berita Acara Serah Terima · {date}
                </div>
                <h3 className="text-base font-bold">
                  {signingCourier.courier} — {targetShipmentsInModal.length} Paket Diserahkan
                </h3>
              </div>
              <button
                type="button"
                disabled={saving}
                onClick={() => setSigningCourier(null)}
                className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[80vh] overflow-y-auto">
              {/* Pilihan cakupan jika sudah ada shift sebelumnya */}
              {signingCourier.handed_over_count > 0 && (
                <label className="flex items-center justify-between gap-3 p-3 rounded-xl bg-[#FAF8F4] border border-[#E5E1D8] text-xs cursor-pointer">
                  <span>
                    Sudah ada <strong>{signingCourier.handed_over_count} paket</strong> masuk BA shift sebelumnya (sisa <strong>{signingCourier.remaining_count} paket</strong>).
                  </span>
                  <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 shrink-0">
                    <input
                      type="checkbox"
                      checked={includeAlreadySigned}
                      onChange={(e) => setIncludeAlreadySigned(e.target.checked)}
                      className="w-4 h-4 rounded"
                    />
                    Sertakan semua ({signingCourier.total_packages})
                  </span>
                </label>
              )}

              {/* Data Kurir */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3 text-xs">
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Nama Kurir Penerima *
                  </label>
                  <input
                    required
                    value={courierName}
                    onChange={(e) => setCourierName(e.target.value)}
                    placeholder="Contoh: Kang Dedi / Asep J&T"
                    className="w-full px-3 py-2.5 rounded-xl border border-[#DDD7CB] focus:border-slate-900 outline-none"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    No. HP Kurir (opsional)
                  </label>
                  <input
                    value={courierPhone}
                    onChange={(e) => setCourierPhone(e.target.value)}
                    placeholder="08xxxxxxxxxx"
                    className="w-full px-3 py-2.5 rounded-xl border border-[#DDD7CB] focus:border-slate-900 outline-none"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Plat Kendaraan Pickup (opsional)
                  </label>
                  <input
                    value={vehiclePlate}
                    onChange={(e) => setVehiclePlate(e.target.value)}
                    placeholder="D 1234 ABC"
                    className="w-full px-3 py-2.5 rounded-xl border border-[#DDD7CB] uppercase font-mono focus:border-slate-900 outline-none"
                  />
                </div>
                <div>
                  <label className="block font-bold text-slate-700 mb-1">
                    Jumlah Karung / Koli *
                  </label>
                  <input
                    type="number"
                    min={1}
                    max={999}
                    required
                    value={totalBags}
                    onChange={(e) => setTotalBags(Math.max(1, Number(e.target.value) || 1))}
                    className="w-full px-3 py-2.5 rounded-xl border border-[#DDD7CB] font-mono font-bold focus:border-slate-900 outline-none"
                  />
                </div>
              </div>

              {/* Foto Karung / Penyerahan (Opsional) */}
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <label className="font-bold text-slate-700">
                    Foto Bukti Karung / Kurir Pickup (Opsional — Rekomendasi Kuat)
                  </label>
                  {photoDataUrl && (
                    <button
                      type="button"
                      onClick={() => setPhotoDataUrl(null)}
                      className="text-rose-600 hover:underline font-semibold"
                    >
                      Hapus Foto
                    </button>
                  )}
                </div>
                <input
                  ref={photoInputRef}
                  type="file"
                  accept="image/*"
                  capture="environment"
                  onChange={handleSelectPhoto}
                  className="hidden"
                />
                {photoDataUrl ? (
                  <div className="flex items-center gap-3 p-2.5 rounded-2xl bg-[#FAF8F4] border border-[#E5E1D8]">
                    <img
                      src={photoDataUrl}
                      alt="Foto karung pickup"
                      className="w-24 h-16 object-cover rounded-xl border border-[#DFDAD0]"
                    />
                    <div className="text-[11px] text-slate-600">
                      <div className="font-bold text-emerald-700">✓ Foto siap masuk PDF Berita Acara</div>
                      <button
                        type="button"
                        onClick={() => photoInputRef.current?.click()}
                        className="mt-1 text-slate-800 underline font-semibold"
                      >
                        Ganti Foto
                      </button>
                    </div>
                  </div>
                ) : (
                  <button
                    type="button"
                    onClick={() => photoInputRef.current?.click()}
                    className="w-full py-3 px-4 rounded-2xl border border-dashed border-[#CFC9BC] bg-[#FAF8F4] hover:bg-[#F3F0EA] text-slate-700 font-semibold inline-flex items-center justify-center gap-2"
                  >
                    <Camera className="w-4 h-4 text-slate-600" />
                    Ambil Foto Kamera HP / Pilih Foto Karung Pickup
                  </button>
                )}
              </div>

              {/* PAPAN TANDA TANGAN DIGITAL KURIR */}
              <div className="space-y-1.5 text-xs">
                <div className="flex items-center justify-between">
                  <label className="font-bold text-slate-800">
                    Tanda Tangan Digital Kurir di Layar *{' '}
                    {hasSignature && (
                      <span className="ml-1 text-emerald-700 font-bold">✓ Terisi</span>
                    )}
                  </label>
                  <button
                    type="button"
                    onClick={clearSignature}
                    className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 font-semibold"
                  >
                    <RotateCcw className="w-3.5 h-3.5" />
                    Hapus Ulang
                  </button>
                </div>
                <div className="relative rounded-2xl border-2 border-[#CFC9BC] bg-white overflow-hidden">
                  <canvas
                    ref={canvasRef}
                    onPointerDown={handleSigPointerDown}
                    onPointerMove={handleSigPointerMove}
                    onPointerUp={handleSigPointerUp}
                    onPointerCancel={handleSigPointerUp}
                    className="w-full h-44 cursor-crosshair block"
                    style={{ touchAction: 'none' }}
                  />
                  {!hasSignature && (
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-xs text-slate-400">
                      Minta kurir tanda tangan di area ini (pakai jari / mouse / stylus)
                    </div>
                  )}
                  <div className="pointer-events-none absolute bottom-5 inset-x-8 border-b border-dashed border-slate-200" />
                </div>
              </div>

              <div className="text-xs">
                <label className="block font-bold text-slate-700 mb-1">
                  Catatan Tambahan (opsional)
                </label>
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Contoh: Pickup sore jam 16.30, semua karung tersegel rapi"
                  className="w-full px-3 py-2 rounded-xl border border-[#DDD7CB] focus:border-slate-900 outline-none"
                />
              </div>
            </div>

            <div className="px-5 py-3.5 bg-[#FAF8F4] border-t border-[#E5E1D8] flex flex-wrap items-center justify-between gap-2">
              <span className="text-[11px] text-slate-600">
                Staf Pengirim: <strong>{operatorName || 'Admin Gudang'}</strong>
              </span>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={saving}
                  onClick={() => setSigningCourier(null)}
                  className="px-4 py-2 rounded-xl border border-[#DDD7CB] bg-white text-xs font-semibold text-slate-700"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={saving || targetShipmentsInModal.length === 0}
                  className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-gradient-to-b from-[#282623] to-[#151413] hover:from-[#34322E] hover:to-[#1E1D1B] text-[#FAF9F6] text-xs font-bold shadow-xs disabled:opacity-50"
                >
                  <FileSignature className="w-4 h-4" />
                  {saving ? 'Menyimpan & Membuat PDF…' : 'Simpan Berita Acara & Unduh PDF Resmi'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* MODAL DETAIL BUKTI BERITA ACARA TERSIMPAN */}
      {viewingDetail && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/60 backdrop-blur-xs flex items-center justify-center p-3 sm:p-4 overflow-y-auto"
          onClick={() => setViewingDetail(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-2xl bg-white rounded-3xl border border-[#DFDAD0] shadow-2xl overflow-hidden my-auto"
          >
            <div className="bg-gradient-to-r from-[#1F1E1C] to-[#131211] text-[#FAF9F6] px-5 py-4 flex items-center justify-between">
              <div>
                <div className="text-[11px] text-stone-300 font-mono">
                  {viewingDetail.handover_no} · {formatWibShort(viewingDetail.signed_at)}
                </div>
                <h3 className="text-base font-bold">
                  {viewingDetail.courier} — {viewingDetail.total_packages} Paket ({viewingDetail.total_bags} Karung)
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setViewingDetail(null)}
                className="p-1.5 rounded-xl bg-white/10 hover:bg-white/20 text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 max-h-[76vh] overflow-y-auto text-xs">
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-2.5 p-3 rounded-2xl bg-[#FAF8F4] border border-[#E5E1D8]">
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-bold block">Kurir</span>
                  <strong className="text-slate-900">{viewingDetail.courier_name}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-bold block">Plat / HP</span>
                  <strong className="text-slate-900 font-mono">
                    {viewingDetail.vehicle_plate || viewingDetail.courier_phone || '-'}
                  </strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-bold block">Staf Gudang</span>
                  <strong className="text-slate-900">{viewingDetail.staff_name}</strong>
                </div>
                <div>
                  <span className="text-[10px] text-slate-500 uppercase font-bold block">Catatan</span>
                  <strong className="text-slate-900">{viewingDetail.notes || '-'}</strong>
                </div>
              </div>

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="p-3 rounded-2xl border border-[#E5E1D8] bg-white space-y-1.5">
                  <div className="text-[10.5px] font-bold uppercase text-slate-500">
                    Tanda Tangan Digital Kurir
                  </div>
                  {viewingDetail.signature_data_url ? (
                    <img
                      src={viewingDetail.signature_data_url}
                      alt="Tanda tangan kurir"
                      className="w-full h-32 object-contain rounded-xl border border-[#EFECE5] bg-white"
                    />
                  ) : (
                    <div className="h-32 flex items-center justify-center text-slate-400">
                      Tidak ada gambar tanda tangan
                    </div>
                  )}
                </div>

                <div className="p-3 rounded-2xl border border-[#E5E1D8] bg-white space-y-1.5">
                  <div className="text-[10.5px] font-bold uppercase text-slate-500">
                    Foto Bukti Karung / Pickup
                  </div>
                  {viewingDetail.photo_data_url ? (
                    <img
                      src={viewingDetail.photo_data_url}
                      alt="Foto karung pickup"
                      className="w-full h-32 object-cover rounded-xl border border-[#EFECE5]"
                    />
                  ) : (
                    <div className="h-32 flex items-center justify-center text-slate-400 bg-[#FAF8F4] rounded-xl">
                      Tidak dilampirkan foto karung
                    </div>
                  )}
                </div>
              </div>

              <div className="space-y-2">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-bold text-slate-900">
                    Daftar Nomor Resi ({viewingDetail.tracking_nos?.length ?? 0})
                  </span>
                  <input
                    value={detailTrackFilter}
                    onChange={(e) => setDetailTrackFilter(e.target.value)}
                    placeholder="Filter nomor resi..."
                    className="px-2.5 py-1 rounded-lg border border-[#DDD7CB] text-[11px] font-mono"
                  />
                </div>
                <div className="max-h-44 overflow-y-auto p-2.5 rounded-2xl bg-[#FAF8F4] border border-[#E5E1D8] grid grid-cols-2 sm:grid-cols-3 gap-1.5 font-mono text-[11px]">
                  {(viewingDetail.tracking_nos ?? [])
                    .filter((t) =>
                      detailTrackFilter
                        ? t.toLowerCase().includes(detailTrackFilter.trim().toLowerCase())
                        : true
                    )
                    .map((tn, idx) => (
                      <div key={tn} className="truncate text-slate-800">
                        <span className="text-slate-400 mr-1">{idx + 1}.</span>
                        {tn}
                      </div>
                    ))}
                </div>
              </div>
            </div>

            <div className="px-5 py-3.5 bg-[#FAF8F4] border-t border-[#E5E1D8] flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => handleExportHandoverExcel(viewingDetail)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#DDD7CB] bg-white hover:bg-[#F3F0EA] text-xs font-semibold text-slate-800"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Export Excel
              </button>
              <button
                type="button"
                onClick={() => handleDownloadPdf(viewingDetail.id)}
                disabled={downloadingPdfId === viewingDetail.id}
                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-bold"
              >
                <Download className="w-3.5 h-3.5" />
                {downloadingPdfId === viewingDetail.id ? 'Menyiapkan PDF…' : 'Unduh PDF Resmi A4'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
