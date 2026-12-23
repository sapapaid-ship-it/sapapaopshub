'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  PackageCheck,
  Printer,
  Video,
  VideoOff,
  ScanBarcode,
  Truck,
  AlertTriangle,
  Clock,
  CheckCircle2,
  ShieldAlert,
  RefreshCw,
  MapPin,
  Download,
  History,
} from 'lucide-react';
import { getTodayDateWIB } from '@/lib/format';
import { playWarningBeep, playSuccessChime } from '@/lib/audio-alert';

interface PicklistItem {
  sku: string;
  product_name: string;
  color: string;
  size: string;
  rack_location: string;
  total_qty: number;
  stock_qty: number;
  order_count: number;
  shortage: number;
  sample_trackings: string[];
  couriers: Record<string, number>;
}

interface SlaAlertItem {
  tracking_no: string;
  order_no: string | null;
  channel: string;
  store_name: string | null;
  courier: string;
  customer_name: string | null;
  item_summary: string | null;
  age_hours: number;
  severity: 'warning' | 'critical';
  created_at: string;
}

interface PackLookupResult {
  shipment: {
    id: string;
    tracking_no: string;
    order_no: string | null;
    channel: string;
    courier: string;
    store_name: string | null;
    delivery_status: string;
    customer_name: string;
    order_note: string | null;
    item_summary: string | null;
  };
  items: Array<{
    sku: string;
    product_name: string;
    qty: number;
    color: string;
    size: string;
    rack_location: string | null;
  }>;
  risk_alert: {
    is_cod_blacklist: boolean;
    is_vip: boolean;
    reason: string | null;
    past_returns: number;
  };
  already_packed: {
    id: string;
    packer_name: string;
    packed_at: string;
    video_filename: string | null;
  } | null;
}

interface PackingLogRow {
  id: string;
  tracking_no: string;
  order_no: string | null;
  courier: string | null;
  store_name: string | null;
  packer_name: string;
  total_pcs: number;
  video_recorded: boolean;
  video_filename: string | null;
  duration_sec: number;
  packed_at: string;
}

interface ManifestCourierGroup {
  courier: string;
  total_packages: number;
  stores: Record<string, number>;
  channels: Record<string, number>;
  shipments: Array<{
    id: string;
    tracking_no: string;
    order_no: string | null;
    channel: string;
    store_name?: string | null;
    customer_name?: string | null;
    item_summary?: string | null;
    shipped_at: string;
  }>;
}

export default function FulfillmentPage() {
  const [tab, setTab] = useState<'picklist' | 'pack' | 'manifest' | 'sla'>('picklist');
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(null);

  // Picklist & SLA state
  const [pickStatus, setPickStatus] = useState<'pending_scan' | 'shipped_today' | 'all_today'>('pending_scan');
  const [pickChannel, setPickChannel] = useState('all');
  const [pickCourier, setPickCourier] = useState('all');
  const [pickStore, setPickStore] = useState('all');
  const [pickDate, setPickDate] = useState(() => getTodayDateWIB());
  const [pickSearch, setPickSearch] = useState('');
  const [pickLoading, setPickLoading] = useState(true);
  const [picklist, setPicklist] = useState<PicklistItem[]>([]);
  const [slaAlerts, setSlaAlerts] = useState<SlaAlertItem[]>([]);
  const [pickSummary, setPickSummary] = useState({
    total_orders: 0,
    total_skus: 0,
    total_pcs: 0,
    shortage_skus: 0,
    sla_overdue: 0,
    sla_warning: 0,
  });
  const [filterOpts, setFilterOpts] = useState<{ stores: string[]; couriers: string[] }>({
    stores: [],
    couriers: [],
  });

  // Scan-to-Pack & Video Recorder state
  const [scanInput, setScanInput] = useState('');
  const [packLoading, setPackLoading] = useState(false);
  const [activePack, setActivePack] = useState<PackLookupResult | null>(null);
  const [checkedItems, setCheckedItems] = useState<Record<number, boolean>>({});
  const [markShippedOnSave, setMarkShippedOnSave] = useState(true);
  const [packingLogs, setPackingLogs] = useState<PackingLogRow[]>([]);
  const [savingPack, setSavingPack] = useState(false);

  // Webcam / Video Recording refs
  const videoRef = useRef<HTMLVideoElement | null>(null);
  const canvasRef = useRef<HTMLCanvasElement | null>(null);
  const streamRef = useRef<MediaStream | null>(null);
  const recorderRef = useRef<MediaRecorder | null>(null);
  const recordedChunksRef = useRef<Blob[]>([]);
  const drawTimerRef = useRef<number | null>(null);
  const recordStartRef = useRef<number>(0);
  const activePackRef = useRef<PackLookupResult | null>(null);

  const [cameraActive, setCameraActive] = useState(false);
  const [isRecording, setIsRecording] = useState(false);
  const [autoRecordOnScan, setAutoRecordOnScan] = useState(true);
  const [recordElapsedSec, setRecordElapsedSec] = useState(0);
  const [lastVideoUrl, setLastVideoUrl] = useState<{ url: string; filename: string } | null>(null);

  // Manifest state
  const [manifestDate, setManifestDate] = useState(() => getTodayDateWIB());
  const [manifestCourier, setManifestCourier] = useState('all');
  const [manifestLoading, setManifestLoading] = useState(false);
  const [manifestGroups, setManifestGroups] = useState<ManifestCourierGroup[]>([]);
  const [manifestTotal, setManifestTotal] = useState(0);

  useEffect(() => {
    activePackRef.current = activePack;
  }, [activePack]);

  const loadPicklist = useCallback(async () => {
    setPickLoading(true);
    try {
      const qs = new URLSearchParams({
        status: pickStatus,
        channel: pickChannel,
        courier: pickCourier,
        store: pickStore,
        date: pickDate,
      });
      const res = await fetch(`/api/fulfillment/picklist?${qs.toString()}`);
      const json = await res.json();
      if (json.ok) {
        setPicklist(json.picklist ?? []);
        setSlaAlerts(json.sla_alerts ?? []);
        setPickSummary(json.summary ?? {
          total_orders: 0,
          total_skus: 0,
          total_pcs: 0,
          shortage_skus: 0,
          sla_overdue: 0,
          sla_warning: 0,
        });
        setFilterOpts(json.filters ?? { stores: [], couriers: [] });
      }
    } finally {
      setPickLoading(false);
    }
  }, [pickStatus, pickChannel, pickCourier, pickStore, pickDate]);

  const loadPackingLogs = useCallback(async () => {
    try {
      const res = await fetch('/api/fulfillment/pack');
      const json = await res.json();
      if (json.ok) {
        setPackingLogs(json.logs ?? []);
      }
    } catch {
      // ignore
    }
  }, []);

  const loadManifest = useCallback(async () => {
    setManifestLoading(true);
    try {
      const qs = new URLSearchParams({
        date: manifestDate,
        courier: manifestCourier,
      });
      const res = await fetch(`/api/fulfillment/manifest?${qs.toString()}`);
      const json = await res.json();
      if (json.ok) {
        setManifestGroups(json.couriers ?? []);
        setManifestTotal(json.total_packages ?? 0);
      }
    } finally {
      setManifestLoading(false);
    }
  }, [manifestDate, manifestCourier]);

  useEffect(() => {
    loadPicklist();
    loadPackingLogs();
  }, [loadPicklist, loadPackingLogs]);

  useEffect(() => {
    if (tab === 'manifest') {
      loadManifest();
    }
  }, [tab, loadManifest]);

  // Cleanup camera on unmount
  useEffect(() => {
    return () => {
      if (drawTimerRef.current) window.clearInterval(drawTimerRef.current);
      if (recorderRef.current && recorderRef.current.state !== 'inactive') {
        recorderRef.current.stop();
      }
      if (streamRef.current) {
        streamRef.current.getTracks().forEach((t) => t.stop());
      }
    };
  }, []);

  // Elapsed timer when recording
  useEffect(() => {
    if (!isRecording) return;
    const id = window.setInterval(() => {
      setRecordElapsedSec(Math.floor((Date.now() - recordStartRef.current) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [isRecording]);

  async function startCamera() {
    setFeedback(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { width: { ideal: 1280 }, height: { ideal: 720 }, facingMode: 'environment' },
        audio: false,
      });
      streamRef.current = stream;
      if (videoRef.current) {
        videoRef.current.srcObject = stream;
        await videoRef.current.play();
      }
      setCameraActive(true);

      // Mulai loop render watermark ke canvas (20 FPS)
      if (drawTimerRef.current) window.clearInterval(drawTimerRef.current);
      drawTimerRef.current = window.setInterval(() => {
        const video = videoRef.current;
        const canvas = canvasRef.current;
        if (!video || !canvas || video.readyState < 2) return;
        if (canvas.width !== 960 || canvas.height !== 540) {
          canvas.width = 960;
          canvas.height = 540;
        }
        const ctx = canvas.getContext('2d');
        if (!ctx) return;
        ctx.drawImage(video, 0, 0, canvas.width, canvas.height);

        // Burnt-in Watermark Bar untuk bukti sah banding Shopee / TikTok Shop
        ctx.fillStyle = 'rgba(18, 18, 17, 0.82)';
        ctx.fillRect(0, canvas.height - 54, canvas.width, 54);
        ctx.fillStyle = '#FFFFFF';
        ctx.font = 'bold 16px monospace';
        const cur = activePackRef.current?.shipment;
        const nowStr = new Date().toLocaleString('id-ID', {
          day: '2-digit',
          month: '2-digit',
          year: 'numeric',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        });
        const line1 = cur
          ? `SAPAPA.ID PACKING PROOF  |  RESI: ${cur.tracking_no}  |  ORDER: ${cur.order_no || '-'}`
          : 'SAPAPA.ID PACKING CAMERA  |  MENUNGGU SCAN RESI...';
        const line2 = cur
          ? `${cur.courier} (${cur.store_name || 'SAPAPA'})  |  ${nowStr} WIB`
          : `${nowStr} WIB`;
        ctx.fillText(line1, 16, canvas.height - 30);
        ctx.fillStyle = '#FCD34D';
        ctx.font = '13px monospace';
        ctx.fillText(line2, 16, canvas.height - 10);
      }, 50);
    } catch {
      setFeedback({
        type: 'error',
        text: 'Kamera/Webcam tidak dapat diakses. Pastikan izin kamera browser sudah diaktifkan.',
      });
    }
  }

  function stopCamera() {
    if (recorderRef.current && recorderRef.current.state !== 'inactive') {
      recorderRef.current.stop();
    }
    if (drawTimerRef.current) {
      window.clearInterval(drawTimerRef.current);
      drawTimerRef.current = null;
    }
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setCameraActive(false);
    setIsRecording(false);
  }

  function startVideoRecording() {
    if (!cameraActive || !canvasRef.current) return;
    if (recorderRef.current && recorderRef.current.state === 'recording') return;

    try {
      const canvasStream = canvasRef.current.captureStream(20);
      const mime = MediaRecorder.isTypeSupported('video/webm;codecs=vp9')
        ? 'video/webm;codecs=vp9'
        : 'video/webm';
      const recorder = new MediaRecorder(canvasStream, {
        mimeType: mime,
        videoBitsPerSecond: 900_000,
      });
      recordedChunksRef.current = [];
      recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) {
          recordedChunksRef.current.push(ev.data);
        }
      };
      recorder.start(500);
      recorderRef.current = recorder;
      recordStartRef.current = Date.now();
      setRecordElapsedSec(0);
      setIsRecording(true);
    } catch {
      setFeedback({
        type: 'error',
        text: 'Browser tidak mendukung perekaman video WebM.',
      });
    }
  }

  function stopAndExportVideo(trackingNo: string): Promise<{ filename: string; durationSec: number } | null> {
    return new Promise((resolve) => {
      const rec = recorderRef.current;
      if (!rec || rec.state === 'inactive') {
        resolve(null);
        return;
      }
      const durationSec = Math.max(1, Math.round((Date.now() - recordStartRef.current) / 1000));
      rec.onstop = () => {
        setIsRecording(false);
        const blob = new Blob(recordedChunksRef.current, { type: 'video/webm' });
        recordedChunksRef.current = [];
        const wibNow = new Date(Date.now() + 7 * 3600 * 1000);
        const stamp = wibNow.toISOString().slice(0, 19).replace(/[:T]/g, '-');
        const filename = `PACKING_${trackingNo.replace(/[^A-Z0-9]/gi, '')}_${stamp}WIB.webm`;
        const url = URL.createObjectURL(blob);
        setLastVideoUrl((prev) => {
          if (prev?.url) URL.revokeObjectURL(prev.url);
          return { url, filename };
        });

        // Auto-download ke folder Downloads komputer gudang (arsip bukti anti-komplain!)
        const a = document.createElement('a');
        a.href = url;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();

        resolve({ filename, durationSec });
      };
      rec.stop();
    });
  }

  async function handleLookupResi(e?: React.FormEvent) {
    if (e) e.preventDefault();
    const code = scanInput.trim().toUpperCase();
    if (!code) return;

    setPackLoading(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/fulfillment/pack?tracking_no=${encodeURIComponent(code)}`);
      const json = await res.json();
      if (!json.ok) {
        playWarningBeep();
        setActivePack(null);
        setFeedback({ type: 'error', text: json.error || 'Resi tidak ditemukan.' });
        return;
      }

      const result = json as PackLookupResult;
      setActivePack(result);
      setCheckedItems({});
      setScanInput('');

      // Alarm jika resi batal / retur / double-pack / pembeli blacklist COD
      if (
        result.already_packed ||
        result.risk_alert.is_cod_blacklist ||
        result.shipment.delivery_status === 'cancelled' ||
        result.shipment.delivery_status === 'returned'
      ) {
        playWarningBeep();
      } else {
        playSuccessChime();
      }

      if (cameraActive && autoRecordOnScan) {
        startVideoRecording();
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal memeriksa nomor resi.' });
    } finally {
      setPackLoading(false);
    }
  }

  async function handleCompletePack() {
    if (!activePack) return;
    setSavingPack(true);
    setFeedback(null);
    try {
      let videoInfo: { filename: string; durationSec: number } | null = null;
      if (isRecording) {
        videoInfo = await stopAndExportVideo(activePack.shipment.tracking_no);
      }

      const itemsVerified =
        activePack.items.length > 0
          ? activePack.items.map((it) => ({
              sku: it.sku,
              product_name: it.product_name,
              qty: it.qty,
            }))
          : [
              {
                sku: 'ITEM',
                product_name: activePack.shipment.item_summary || 'Paket',
                qty: 1,
              },
            ];

      const res = await fetch('/api/fulfillment/pack', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          tracking_no: activePack.shipment.tracking_no,
          order_no: activePack.shipment.order_no,
          channel: activePack.shipment.channel,
          store_name: activePack.shipment.store_name,
          courier: activePack.shipment.courier,
          items_verified: itemsVerified,
          video_recorded: Boolean(videoInfo),
          video_filename: videoInfo?.filename || null,
          duration_sec: videoInfo?.durationSec || 0,
          mark_shipped: markShippedOnSave,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan verifikasi packing.' });
      } else {
        playSuccessChime();
        setFeedback({
          type: 'success',
          text: `${json.message}${videoInfo ? ` Video "${videoInfo.filename}" otomatis tersimpan.` : ''}`,
        });
        setActivePack(null);
        await Promise.all([loadPackingLogs(), loadPicklist()]);
      }
    } finally {
      setSavingPack(false);
    }
  }

  const filteredPicklist = useMemo(() => {
    const q = pickSearch.trim().toLowerCase();
    if (!q) return picklist;
    return picklist.filter(
      (p) =>
        p.sku.toLowerCase().includes(q) ||
        p.product_name.toLowerCase().includes(q) ||
        p.rack_location.toLowerCase().includes(q) ||
        p.color.toLowerCase().includes(q)
    );
  }, [picklist, pickSearch]);

  function escHtml(val: unknown): string {
    return String(val ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function handlePrintPicklist() {
    const rowsHtml = filteredPicklist
      .map(
        (p, idx) => `
      <tr>
        <td style="text-align:center">${idx + 1}</td>
        <td style="font-weight:700;font-family:monospace">${escHtml(p.rack_location)}</td>
        <td style="font-family:monospace;font-weight:700">${escHtml(p.sku)}</td>
        <td>${escHtml(p.product_name)} (${escHtml(p.color)} / ${escHtml(p.size)})</td>
        <td style="text-align:right;font-weight:800;font-size:14px">${Number(p.total_qty || 0)}</td>
        <td style="text-align:right">${Number(p.stock_qty || 0)}</td>
        <td style="text-align:center;font-size:16px">&#9744;</td>
      </tr>`
      )
      .join('');

    const w = window.open('', '_blank', 'width=900,height=700');
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html><head><title>Picklist Gudang SAPAOPSHUB</title>
      <style>
        body { font-family: Arial, sans-serif; font-size: 12px; color: #111; padding: 18px; }
        h1 { font-size: 17px; margin: 0 0 4px 0; }
        .meta { color: #555; margin-bottom: 14px; font-size: 11px; }
        table { width: 100%; border-collapse: collapse; }
        th, td { border: 1px solid #bbb; padding: 6px 8px; }
        th { background: #f2f2f2; text-align: left; font-size: 11px; }
        @media print { button { display: none; } }
      </style></head><body>
      <button onclick="window.print()" style="margin-bottom:12px;padding:6px 12px;cursor:pointer">Cetak Picklist</button>
      <h1>LEMBAR PICKLIST GUDANG (WAVE PICKING) — SAPAOPSHUB</h1>
      <div class="meta">Tanggal: ${escHtml(pickDate)} | Filter: ${escHtml(pickStatus)} | Total Pesanan: ${Number(pickSummary.total_orders || 0)} | Total SKU: ${filteredPicklist.length} | Total Ambil: <strong>${filteredPicklist.reduce((a, b) => a + b.total_qty, 0)} pcs</strong></div>
      <table>
        <thead><tr><th>No</th><th>Rak</th><th>SKU</th><th>Produk / Warna / Size</th><th>Qty Ambil</th><th>Stok</th><th>Cek</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      </body></html>`);
    w.document.close();
  }

  function handlePrintManifest(group: ManifestCourierGroup) {
    const rowsHtml = group.shipments
      .map(
        (s, idx) => `
      <tr>
        <td style="text-align:center">${idx + 1}</td>
        <td style="font-family:monospace;font-weight:700">${escHtml(s.tracking_no)}</td>
        <td style="font-family:monospace">${escHtml(s.order_no || '-')}</td>
        <td>${escHtml(s.store_name || 'SAPAPA')} (${escHtml(s.channel.toUpperCase())})</td>
        <td>${escHtml(s.customer_name || '-')}</td>
        <td>${escHtml(new Date(s.shipped_at).toLocaleTimeString('id-ID', { hour: '2-digit', minute: '2-digit' }))}</td>
      </tr>`
      )
      .join('');

    const w = window.open('', '_blank', 'width=900,height=700');
    if (!w) return;
    w.document.write(`<!DOCTYPE html><html><head><title>Manifest Serah Terima ${escHtml(group.courier)}</title>
      <style>
        body { font-family: Arial, sans-serif; font-size: 11.5px; color: #111; padding: 20px; }
        h1 { font-size: 16px; margin: 0 0 4px 0; }
        .meta { color: #444; margin-bottom: 12px; }
        table { width: 100%; border-collapse: collapse; margin-bottom: 24px; }
        th, td { border: 1px solid #bbb; padding: 5px 7px; }
        th { background: #f2f2f2; text-align: left; }
        .sigs { display: flex; justify-content: space-between; margin-top: 32px; }
        .sig { width: 220px; text-align: center; }
        .line { margin-top: 56px; border-top: 1px solid #111; padding-top: 4px; font-weight: 700; }
        @media print { button { display: none; } }
      </style></head><body>
      <button onclick="window.print()" style="margin-bottom:12px;padding:6px 12px;cursor:pointer">Cetak Berita Acara</button>
      <h1>MANIFEST SERAH TERIMA PAKET (HANDOVER) — SAPAOPSHUB</h1>
      <div class="meta">Tanggal: <strong>${escHtml(manifestDate)}</strong> | Ekspedisi: <strong>${escHtml(group.courier)}</strong> | Total Paket Diserahkan: <strong>${Number(group.total_packages || 0)} paket</strong></div>
      <table>
        <thead><tr><th>No</th><th>Nomor Resi</th><th>No. Pesanan</th><th>Toko / Channel</th><th>Penerima</th><th>Jam Scan</th></tr></thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="sigs">
        <div class="sig"><div>Diserahkan Oleh (Gudang SAPAPA)</div><div class="line">Admin Gudang</div></div>
        <div class="sig"><div>Diterima Oleh (Kurir ${escHtml(group.courier)})</div><div class="line">Nama &amp; Tanda Tangan Kurir</div></div>
      </div>
      </body></html>`);
    w.document.close();
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#141413]">
            Gudang WMS: Picklist, Video Packing &amp; Manifest
          </h1>
          <p className="text-sm text-[#6B675E] mt-1">
            Alur fulfillment standar omnichannel: ambil barang massal per rak, verifikasi scan-to-pack + rekam video bukti anti-komplain, dan berita acara serah terima kurir.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            loadPicklist();
            loadPackingLogs();
            if (tab === 'manifest') loadManifest();
          }}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Muat Ulang Data
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between gap-3 ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : feedback.type === 'info'
                ? 'bg-blue-50 border-blue-200 text-blue-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline">
            Tutup
          </button>
        </div>
      )}

      {/* KPI Strip */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
        <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4">
          <p className="text-[11px] font-semibold uppercase text-[#6B675E]">Paket di Wave</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-[#141413]">
            {pickSummary.total_orders}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4">
          <p className="text-[11px] font-semibold uppercase text-[#6B675E]">Total Pcs Ambil</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-[#141413]">
            {pickSummary.total_pcs}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4">
          <p className="text-[11px] font-semibold uppercase text-[#6B675E]">SKU Unik</p>
          <p className="mt-1 text-2xl font-bold tabular-nums text-[#141413]">
            {pickSummary.total_skus}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4">
          <p className="text-[11px] font-semibold uppercase text-[#6B675E]">Stok Kurang</p>
          <p
            className={`mt-1 text-2xl font-bold tabular-nums ${
              pickSummary.shortage_skus > 0 ? 'text-rose-700' : 'text-emerald-700'
            }`}
          >
            {pickSummary.shortage_skus}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4">
          <p className="text-[11px] font-semibold uppercase text-[#6B675E]">SLA &gt; 24 Jam</p>
          <p
            className={`mt-1 text-2xl font-bold tabular-nums ${
              pickSummary.sla_overdue > 0 ? 'text-rose-700' : 'text-emerald-700'
            }`}
          >
            {pickSummary.sla_overdue}
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E6E3DC] pb-3">
        {[
          { id: 'picklist', label: `Batch Picklist (${picklist.length} SKU)`, icon: PackageCheck },
          { id: 'pack', label: 'Scan-to-Pack & Video Packing', icon: Video },
          { id: 'manifest', label: 'Manifest Serah Terima Kurir', icon: Truck },
          {
            id: 'sla',
            label: `Monitor SLA & Log Packing (${slaAlerts.length})`,
            icon: Clock,
          },
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
                active
                  ? 'bg-[#141413] text-white'
                  : 'bg-white border border-[#E6E3DC] text-[#524F48] hover:bg-[#F4F2ED]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: BATCH PICKLIST */}
      {tab === 'picklist' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <select
                value={pickStatus}
                onChange={(e) => setPickStatus(e.target.value as typeof pickStatus)}
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white font-semibold"
              >
                <option value="pending_scan">Belum Discan (Pending Scan)</option>
                <option value="shipped_today">Sudah Discan (Shipped)</option>
                <option value="all_today">Semua Pesanan Tanggal Ini</option>
              </select>
              {pickStatus !== 'pending_scan' && (
                <input
                  type="date"
                  value={pickDate}
                  onChange={(e) => setPickDate(e.target.value)}
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
                />
              )}
              <select
                value={pickChannel}
                onChange={(e) => setPickChannel(e.target.value)}
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
              >
                <option value="all">Semua Channel</option>
                <option value="shopee">Shopee</option>
                <option value="tiktok">TikTok Shop</option>
                <option value="lazada">Lazada</option>
                <option value="reseller">Reseller</option>
              </select>
              <select
                value={pickCourier}
                onChange={(e) => setPickCourier(e.target.value)}
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
              >
                <option value="all">Semua Kurir</option>
                {filterOpts.couriers.map((c) => (
                  <option key={c} value={c}>
                    {c}
                  </option>
                ))}
              </select>
              <select
                value={pickStore}
                onChange={(e) => setPickStore(e.target.value)}
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
              >
                <option value="all">Semua Toko</option>
                {filterOpts.stores.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
              <input
                value={pickSearch}
                onChange={(e) => setPickSearch(e.target.value)}
                placeholder="Cari SKU / rak / warna..."
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs w-48"
              />
            </div>

            <button
              type="button"
              disabled={filteredPicklist.length === 0}
              onClick={handlePrintPicklist}
              className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800 disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5" />
              Cetak Lembar Picklist (A4)
            </button>
          </div>

          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[11px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-3 px-4">Lokasi Rak</th>
                    <th className="py-3 px-3">SKU &amp; Produk</th>
                    <th className="py-3 px-3">Warna / Ukuran</th>
                    <th className="py-3 px-3 text-right">Qty Ambil</th>
                    <th className="py-3 px-3 text-right">Stok Sistem</th>
                    <th className="py-3 px-3 text-right">Jml Order</th>
                    <th className="py-3 px-4">Status Stok</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC] text-xs">
                  {pickLoading ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-[#6B675E]">
                        Menghitung daftar ambil barang gudang...
                      </td>
                    </tr>
                  ) : filteredPicklist.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-[#6B675E]">
                        Tidak ada pesanan pada filter ini. Coba ganti filter ke <strong>Sudah Discan (Shipped)</strong> atau <strong>Semua Pesanan</strong>.
                      </td>
                    </tr>
                  ) : (
                    filteredPicklist.map((p) => (
                      <tr key={p.sku} className="hover:bg-[#FAF9F7]">
                        <td className="py-3 px-4">
                          <span className="inline-flex items-center gap-1 px-2 py-1 rounded-lg bg-[#F4F2ED] border border-[#E6E3DC] font-mono text-[11px] font-bold text-[#141413]">
                            <MapPin className="w-3 h-3 text-[#6B675E]" />
                            {p.rack_location}
                          </span>
                        </td>
                        <td className="py-3 px-3">
                          <p className="font-mono font-bold text-[#141413]">{p.sku}</p>
                          <p className="text-[11px] text-[#6B675E]">{p.product_name}</p>
                        </td>
                        <td className="py-3 px-3 text-[#524F48]">
                          {p.color} / <strong>{p.size}</strong>
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-base font-extrabold text-[#141413]">
                          {p.total_qty}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-[#524F48]">
                          {p.stock_qty}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums text-[#6B675E]">
                          {p.order_count}
                        </td>
                        <td className="py-3 px-4">
                          {p.sku === 'UNLINKED' ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-amber-50 text-amber-800 border border-amber-200">
                              Belum Terpetakan
                            </span>
                          ) : p.shortage > 0 ? (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-50 text-rose-700 border border-rose-200">
                              Kurang {p.shortage} pcs!
                            </span>
                          ) : (
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold bg-emerald-50 text-emerald-700 border border-emerald-200">
                              Cukup
                            </span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: SCAN-TO-PACK + VIDEO PACKING PROOF */}
      {tab === 'pack' && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-5">
          {/* Kiri: Scanner & Checklist Item */}
          <div className="lg:col-span-7 space-y-4">
            <form
              onSubmit={handleLookupResi}
              className="bg-white rounded-2xl border-2 border-[#141413] p-4 space-y-3"
            >
              <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <ScanBarcode className="w-4 h-4 text-[#141413]" />
                  <h2 className="text-sm font-bold text-[#141413]">
                    Scan Barcode Resi untuk Verifikasi Packing
                  </h2>
                </div>
                <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[#524F48] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={markShippedOnSave}
                    onChange={(e) => setMarkShippedOnSave(e.target.checked)}
                  />
                  Otomatis ubah status → Shipped
                </label>
              </div>
              <div className="flex gap-2">
                <input
                  autoFocus
                  value={scanInput}
                  onChange={(e) => setScanInput(e.target.value)}
                  placeholder="Arahkan scanner USB ke barcode resi atau ketik resi lalu Enter..."
                  className="flex-1 px-3.5 py-2.5 rounded-xl border border-[#E6E3DC] font-mono text-sm font-semibold focus:outline-none focus:border-[#141413]"
                />
                <button
                  type="submit"
                  disabled={packLoading}
                  className="px-4 py-2.5 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800 disabled:opacity-50"
                >
                  {packLoading ? 'Mencari...' : 'Cek Resi'}
                </button>
              </div>
            </form>

            {activePack ? (
              <div className="bg-white rounded-2xl border border-[#E6E3DC] p-5 space-y-4">
                {/* Alert Merah jika Double-Pack / Blacklist COD / Batal */}
                {activePack.already_packed && (
                  <div className="p-3 rounded-xl bg-amber-50 border border-amber-300 text-amber-900 text-xs flex items-start gap-2">
                    <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>
                      <strong>PERINGATAN DOUBLE PACK!</strong> Resi ini sudah pernah dipacking oleh{' '}
                      <strong>{activePack.already_packed.packer_name}</strong> pada{' '}
                      {new Date(activePack.already_packed.packed_at).toLocaleString('id-ID')}.
                    </div>
                  </div>
                )}

                {activePack.risk_alert.is_cod_blacklist && (
                  <div className="p-3 rounded-xl bg-rose-50 border border-rose-300 text-rose-900 text-xs flex items-start gap-2">
                    <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                    <div>
                      <strong>PEMBELI TERDAFTAR BLACKLIST COD / RISIKO TINGGI!</strong>{' '}
                      {activePack.risk_alert.reason || 'Periksa ulang pesanan sebelum dikirim.'}
                      {activePack.risk_alert.past_returns > 0
                        ? ` (Riwayat ${activePack.risk_alert.past_returns}× retur sebelumnya)`
                        : ''}
                    </div>
                  </div>
                )}

                {(activePack.shipment.delivery_status === 'cancelled' ||
                  activePack.shipment.delivery_status === 'returned') && (
                  <div className="p-3 rounded-xl bg-rose-600 text-white text-xs font-bold flex items-center gap-2">
                    <ShieldAlert className="w-4 h-4 shrink-0" />
                    STOP! PESANAN INI BERSTATUS {activePack.shipment.delivery_status.toUpperCase()} — JANGAN DIKIRIM!
                  </div>
                )}

                <div className="flex flex-wrap items-start justify-between gap-2 pb-3 border-b border-[#E6E3DC]">
                  <div>
                    <p className="text-[11px] font-semibold uppercase text-[#6B675E]">
                      {activePack.shipment.courier} · {activePack.shipment.store_name || 'SAPAPA'} ({activePack.shipment.channel.toUpperCase()})
                    </p>
                    <p className="text-lg font-mono font-extrabold text-[#141413]">
                      {activePack.shipment.tracking_no}
                    </p>
                    <p className="text-xs text-[#524F48]">
                      Order: <span className="font-mono">{activePack.shipment.order_no || '-'}</span> · Penerima:{' '}
                      <strong>{activePack.shipment.customer_name}</strong>
                      {activePack.risk_alert.is_vip && (
                        <span className="ml-1.5 px-1.5 py-0.5 rounded bg-amber-100 text-amber-800 text-[10px] font-bold">
                          VIP BUYER
                        </span>
                      )}
                    </p>
                  </div>
                  <span className="px-2.5 py-1 rounded-full text-[11px] font-bold bg-[#F4F2ED] text-[#141413] uppercase">
                    {activePack.shipment.delivery_status}
                  </span>
                </div>

                {/* Daftar Item Wajib Masuk Paket */}
                <div className="space-y-2">
                  <p className="text-xs font-bold uppercase text-[#524F48]">
                    Checklist Barang Wajib Dimasukkan ke Paket:
                  </p>
                  {activePack.items.length === 0 ? (
                    <div className="p-3 rounded-xl bg-[#FAF9F7] border border-[#E6E3DC] text-xs text-[#524F48]">
                      {activePack.shipment.item_summary || 'Detail item belum terhubung dengan pesanan.'}
                    </div>
                  ) : (
                    activePack.items.map((it, idx) => (
                      <label
                        key={idx}
                        className={`flex items-center justify-between gap-3 p-3 rounded-xl border cursor-pointer transition-colors ${
                          checkedItems[idx]
                            ? 'bg-emerald-50 border-emerald-300'
                            : 'bg-[#FAF9F7] border-[#E6E3DC] hover:border-[#141413]'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <input
                            type="checkbox"
                            checked={Boolean(checkedItems[idx])}
                            onChange={(e) =>
                              setCheckedItems((prev) => ({ ...prev, [idx]: e.target.checked }))
                            }
                            className="w-4 h-4 accent-emerald-700"
                          />
                          <div>
                            <p className="font-mono font-bold text-sm text-[#141413]">{it.sku}</p>
                            <p className="text-xs text-[#524F48]">
                              {it.product_name} — <strong>{it.color}</strong> / <strong>{it.size}</strong>
                              {it.rack_location ? ` · Rak ${it.rack_location}` : ''}
                            </p>
                          </div>
                        </div>
                        <span className="px-3 py-1 rounded-xl bg-[#141413] text-white font-mono text-base font-extrabold tabular-nums">
                          {it.qty}×
                        </span>
                      </label>
                    ))
                  )}
                </div>

                {activePack.shipment.order_note && (
                  <p className="text-xs text-[#524F48] bg-amber-50 border border-amber-200 rounded-xl px-3 py-2">
                    <strong>Catatan Pesanan:</strong> {activePack.shipment.order_note}
                  </p>
                )}

                <div className="flex flex-wrap items-center justify-end gap-2 pt-2 border-t border-[#E6E3DC]">
                  <button
                    type="button"
                    onClick={() => setActivePack(null)}
                    className="px-3.5 py-2.5 rounded-xl border border-[#E6E3DC] text-xs font-semibold text-[#524F48]"
                  >
                    Batalkan
                  </button>
                  <button
                    type="button"
                    disabled={savingPack}
                    onClick={handleCompletePack}
                    className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl bg-emerald-700 text-white text-xs font-bold hover:bg-emerald-800 disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {savingPack
                      ? 'Menyimpan...'
                      : isRecording
                        ? 'Selesai Packing & Unduh Video Bukti'
                        : 'Konfirmasi Packing Selesai'}
                  </button>
                </div>
              </div>
            ) : (
              <div className="bg-white rounded-2xl border border-[#E6E3DC] p-8 text-center space-y-2">
                <ScanBarcode className="w-9 h-9 text-[#6B675E] mx-auto" />
                <p className="text-sm font-semibold text-[#141413]">Siap Scan Resi Berikutnya</p>
                <p className="text-xs text-[#6B675E]">
                  Scan resi untuk melihat detail warna, ukuran, jumlah pcs, peringatan Blacklist COD, dan merekam bukti video packing ber-watermark otomatis.
                </p>
              </div>
            )}
          </div>

          {/* Kanan: Webcam Video Packing Recorder */}
          <div className="lg:col-span-5 space-y-4">
            <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 space-y-3">
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-2">
                  <Video className="w-4 h-4 text-[#141413]" />
                  <h3 className="text-xs font-bold uppercase tracking-wider text-[#141413]">
                    Rekam Video Bukti Packing (Watermark Live)
                  </h3>
                </div>
                {isRecording && (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold animate-pulse">
                    REC {recordElapsedSec}s
                  </span>
                )}
              </div>

              <div className="relative aspect-video rounded-xl overflow-hidden bg-[#121211] border border-[#E6E3DC]">
                <video ref={videoRef} muted playsInline className="hidden" />
                <canvas
                  ref={canvasRef}
                  className={`w-full h-full object-cover ${cameraActive ? 'block' : 'hidden'}`}
                />
                {!cameraActive && (
                  <div className="absolute inset-0 flex flex-col items-center justify-center text-center p-4 text-neutral-300 space-y-2">
                    <VideoOff className="w-8 h-8 opacity-60" />
                    <p className="text-xs font-medium">Kamera Packing Belum Aktif</p>
                    <p className="text-[11px] text-neutral-400 max-w-xs">
                      Aktifkan webcam meja packing agar setiap paket terekam dengan watermark No. Resi &amp; jam WIB (menang banding komplain barang kurang di Shopee/TikTok).
                    </p>
                  </div>
                )}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-2">
                {!cameraActive ? (
                  <button
                    type="button"
                    onClick={startCamera}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800"
                  >
                    <Video className="w-3.5 h-3.5" />
                    Aktifkan Kamera Meja Packing
                  </button>
                ) : (
                  <div className="flex flex-wrap items-center gap-2">
                    {!isRecording ? (
                      <button
                        type="button"
                        onClick={startVideoRecording}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-semibold hover:bg-rose-700"
                      >
                        Mulai Rekam Manual
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() =>
                          stopAndExportVideo(activePack?.shipment.tracking_no || 'MANUAL')
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-neutral-900 text-white text-xs font-semibold"
                      >
                        Stop &amp; Unduh Video
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={stopCamera}
                      className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs font-semibold text-[#524F48]"
                    >
                      Matikan Kamera
                    </button>
                  </div>
                )}

                <label className="inline-flex items-center gap-1.5 text-[11px] text-[#524F48] cursor-pointer">
                  <input
                    type="checkbox"
                    checked={autoRecordOnScan}
                    onChange={(e) => setAutoRecordOnScan(e.target.checked)}
                  />
                  Auto-rekam saat scan
                </label>
              </div>

              {lastVideoUrl && (
                <div className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-emerald-50 border border-emerald-200 text-xs text-emerald-900">
                  <span className="truncate font-mono text-[11px]">{lastVideoUrl.filename}</span>
                  <a
                    href={lastVideoUrl.url}
                    download={lastVideoUrl.filename}
                    className="shrink-0 inline-flex items-center gap-1 font-bold underline"
                  >
                    <Download className="w-3.5 h-3.5" /> Unduh Ulang
                  </a>
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: MANIFEST SERAH TERIMA KURIR */}
      {tab === 'manifest' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs font-semibold text-[#524F48]">Tanggal Serah Terima:</label>
              <input
                type="date"
                value={manifestDate}
                onChange={(e) => setManifestDate(e.target.value)}
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
              />
              <select
                value={manifestCourier}
                onChange={(e) => setManifestCourier(e.target.value)}
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
              >
                <option value="all">Semua Kurir</option>
                {manifestGroups.map((g) => (
                  <option key={g.courier} value={g.courier}>
                    {g.courier} ({g.total_packages})
                  </option>
                ))}
              </select>
            </div>
            <p className="text-xs font-semibold text-[#141413] tabular-nums">
              Total Diserahkan ({manifestDate}): <strong>{manifestTotal} paket</strong>
            </p>
          </div>

          {manifestLoading ? (
            <div className="bg-white rounded-2xl border border-[#E6E3DC] p-8 text-center text-xs text-[#6B675E]">
              Menyusun manifest serah terima kurir...
            </div>
          ) : manifestGroups.length === 0 ? (
            <div className="bg-white rounded-2xl border border-[#E6E3DC] p-8 text-center text-xs text-[#6B675E]">
              Belum ada paket berstatus <strong>Shipped</strong> pada tanggal {manifestDate}.
            </div>
          ) : (
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {manifestGroups.map((g) => (
                <div
                  key={g.courier}
                  className="bg-white rounded-2xl border border-[#E6E3DC] p-4 space-y-3"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-[#141413] flex items-center gap-1.5">
                        <Truck className="w-4 h-4 text-[#141413]" />
                        {g.courier}
                      </h3>
                      <p className="text-xs text-[#6B675E] mt-0.5">
                        {Object.entries(g.stores)
                          .map(([s, c]) => `${s}: ${c}`)
                          .join(' · ')}
                      </p>
                    </div>
                    <span className="px-3 py-1 rounded-xl bg-[#141413] text-white font-mono text-sm font-bold tabular-nums">
                      {g.total_packages} paket
                    </span>
                  </div>

                  <div className="max-h-40 overflow-y-auto rounded-xl bg-[#FAF9F7] border border-[#E6E3DC] p-2.5 space-y-1 text-[11px] font-mono">
                    {g.shipments.slice(0, 30).map((s) => (
                      <div key={s.id} className="flex items-center justify-between text-[#524F48]">
                        <span className="font-semibold text-[#141413]">{s.tracking_no}</span>
                        <span>{s.order_no || '-'}</span>
                      </div>
                    ))}
                    {g.shipments.length > 30 && (
                      <p className="text-center text-[#6B675E] pt-1">
                        +{g.shipments.length - 30} resi lainnya (tercetak lengkap di Berita Acara)
                      </p>
                    )}
                  </div>

                  <button
                    type="button"
                    onClick={() => handlePrintManifest(g)}
                    className="w-full inline-flex items-center justify-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#141413] text-[#141413] text-xs font-bold hover:bg-[#141413] hover:text-white transition-colors"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Cetak Berita Acara &amp; Tanda Tangan Kurir {g.courier}
                  </button>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* TAB 4: SLA MONITOR & PACKING HISTORY */}
      {tab === 'sla' && (
        <div className="space-y-5">
          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E6E3DC] flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#141413] flex items-center gap-1.5">
                <Clock className="w-4 h-4 text-rose-600" />
                Peringatan Batas Kirim / SLA (&gt; 12 Jam Belum Discan)
              </h3>
              <span className="text-xs text-[#6B675E]">{slaAlerts.length} pesanan berisiko</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[11px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-2.5 px-4">Usia Pending</th>
                    <th className="py-2.5 px-3">Resi &amp; Order</th>
                    <th className="py-2.5 px-3">Toko / Kurir</th>
                    <th className="py-2.5 px-3">Pembeli &amp; Item</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC] text-xs">
                  {slaAlerts.length === 0 ? (
                    <tr>
                      <td colSpan={4} className="py-6 text-center text-emerald-700 font-medium">
                        Aman! Tidak ada pesanan pending yang melewati 12 jam.
                      </td>
                    </tr>
                  ) : (
                    slaAlerts.slice(0, 100).map((a) => (
                      <tr key={a.tracking_no} className="hover:bg-[#FAF9F7]">
                        <td className="py-2.5 px-4">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[10px] font-bold font-mono ${
                              a.severity === 'critical'
                                ? 'bg-rose-100 text-rose-800'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {a.age_hours} jam
                          </span>
                        </td>
                        <td className="py-2.5 px-3 font-mono">
                          <div className="font-bold text-[#141413]">{a.tracking_no}</div>
                          <div className="text-[10px] text-[#6B675E]">{a.order_no || '-'}</div>
                        </td>
                        <td className="py-2.5 px-3">
                          {a.store_name || 'SAPAPA'} · <strong>{a.courier}</strong>
                        </td>
                        <td className="py-2.5 px-3 text-[#524F48]">
                          {a.customer_name || '-'} — {a.item_summary || '-'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="px-4 py-3 border-b border-[#E6E3DC] flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#141413] flex items-center gap-1.5">
                <History className="w-4 h-4" />
                Riwayat Verifikasi Packing &amp; Video Bukti
              </h3>
              <span className="text-xs text-[#6B675E]">{packingLogs.length} catatan terakhir</span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[11px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-2.5 px-4">Waktu</th>
                    <th className="py-2.5 px-3">Resi</th>
                    <th className="py-2.5 px-3">Packer</th>
                    <th className="py-2.5 px-3 text-right">Pcs</th>
                    <th className="py-2.5 px-4">Video Bukti</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC] text-xs">
                  {packingLogs.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-6 text-center text-[#6B675E]">
                        Belum ada log verifikasi packing.
                      </td>
                    </tr>
                  ) : (
                    packingLogs.map((l) => (
                      <tr key={l.id} className="hover:bg-[#FAF9F7]">
                        <td className="py-2.5 px-4 font-mono text-[11px] text-[#6B675E]">
                          {new Date(l.packed_at).toLocaleString('id-ID')}
                        </td>
                        <td className="py-2.5 px-3 font-mono font-bold text-[#141413]">
                          {l.tracking_no}
                        </td>
                        <td className="py-2.5 px-3">{l.packer_name}</td>
                        <td className="py-2.5 px-3 text-right font-mono font-bold">{l.total_pcs}</td>
                        <td className="py-2.5 px-4">
                          {l.video_recorded ? (
                            <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 text-[10px] font-bold">
                              <Video className="w-3 h-3" /> {l.video_filename || 'Terekam'} ({l.duration_sec}s)
                            </span>
                          ) : (
                            <span className="text-[#6B675E]">Tanpa video</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
