'use client';

import { useEffect, useRef, useState } from 'react';
import * as XLSX from 'xlsx';
import {
  ScanBarcode,
  PackageCheck,
  Search,
  AlertTriangle,
  CheckCircle2,
  AlertCircle,
  Plus,
  Truck,
  ExternalLink,
  RefreshCw,
  Layers,
  Zap,
  Download,
  Pencil,
  X,
  MapPin,
  Pin,
  UploadCloud,
  Volume2,
  VolumeX,
} from 'lucide-react';
import { formatRupiah, formatTanggalID } from '@/lib/format';
import {
  COURIER_LIST,
  detectCourier,
  getCourierTrackingUrl,
} from '@/lib/courier-detector';
import {
  ParsedReturnRow,
  parseMarketplaceReturnsFile,
} from '@/lib/marketplace-parser';
import {
  ArrivalStatus,
  Channel,
  DeliveryStatus,
  ResiSummary,
  ReturnRow,
  ReturnStatus,
  ShipmentRow,
  UserRole,
} from '@/lib/types';

const DELIVERY_STATUS_META: Record<
  DeliveryStatus,
  { label: string; badgeClass: string }
> = {
  pending_scan: {
    label: 'Belum Di-Scan / Pending',
    badgeClass: 'bg-neutral-200 text-neutral-800',
  },
  delivered: {
    label: 'Selesai (Uang Masuk)',
    badgeClass: 'bg-emerald-100 text-emerald-700',
  },
  shipped: {
    label: 'Dikirim (Belum Cair)',
    badgeClass: 'bg-sky-100 text-sky-700',
  },
  returned: {
    label: 'Diretur (Pengembalian)',
    badgeClass: 'bg-amber-100 text-amber-800',
  },
  cancelled: {
    label: 'Dibatalkan',
    badgeClass: 'bg-rose-100 text-rose-700',
  },
};

const ISSUE_TAG_OPTIONS = [
  'Pengembalian Bermasalah',
  'Paket Retur Belum Sampai',
  'Barang Rusak / Kurang',
  'Salah Kirim / Komplain',
  'COD Ditolak / RTS',
  'Klaim Ekspedisi',
];

interface ScanLogItem {
  id: string;
  tracking_no: string;
  courier: string;
  kind: 'retur_datang' | 'terkirim' | 'batal' | 'bermasalah';
  status: 'success' | 'duplicate' | 'cancelled' | 'warning' | 'error';
  message: string;
  issue_tag?: string | null;
  time: string;
}

interface BulkValidationReport {
  total: number;
  valid_saved: number;
  synced_from_pending: number;
  retur_datang: number;
  problem_count: number;
  duplicate_count: number;
  problems: Array<{
    tracking_no: string;
    courier: string;
    status: string;
    issue_tag?: string | null;
    message: string;
  }>;
}

function speakAlert(text: string) {
  try {
    if (typeof window === 'undefined' || !('speechSynthesis' in window)) return;
    window.speechSynthesis.cancel();
    const utter = new SpeechSynthesisUtterance(text);
    utter.lang = 'id-ID';
    utter.rate = 1.15;
    utter.pitch = 1.05;
    utter.volume = 1;
    window.speechSynthesis.speak(utter);
  } catch {
    // Abaikan jika browser tidak mendukung speechSynthesis
  }
}

function playBeep(
  type: 'ok' | 'duplicate' | 'cancelled' | 'error' | 'retur',
  soundEnabled = true
) {
  if (!soundEnabled) return;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (AudioCtx) {
      const ctx = new AudioCtx();
      const now = ctx.currentTime;

      if (type === 'duplicate' || type === 'cancelled') {
        // 3 bunyi buzzer keras cepat sebelum suara "Double! Double! Double!" atau "Batal! Batal! Batal!"
        [0, 0.14, 0.28].forEach((offset) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.value = type === 'cancelled' ? 210 : 260;
          gain.gain.value = 0.18;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + offset);
          osc.stop(now + offset + 0.11);
        });
      } else if (type === 'retur') {
        [
          { offset: 0, freq: 780 },
          { offset: 0.11, freq: 1080 },
        ].forEach(({ offset, freq }) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = freq;
          gain.gain.value = 0.1;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + offset);
          osc.stop(now + offset + 0.09);
        });
      } else {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type === 'error' ? 'sawtooth' : 'sine';
        osc.frequency.value = type === 'error' ? 190 : 920;
        gain.gain.value = 0.09;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + (type === 'error' ? 0.28 : 0.09));
      }
    }
  } catch {
    // Abaikan jika browser memblokir audio
  }

  if (type === 'duplicate') {
    speakAlert('Double! Double! Double! Resi sudah pernah di-scan!');
  } else if (type === 'cancelled') {
    speakAlert('Batal! Batal! Batal! Pesanan dibatalkan, jangan dikirim!');
  } else if (type === 'retur') {
    speakAlert('Paket retur datang');
  }
}

function isOverdue7Days(createdAt: string, arrivalStatus: ArrivalStatus): boolean {
  if (arrivalStatus !== 'belum_datang') return false;
  const createdMs = new Date(createdAt).getTime();
  if (Number.isNaN(createdMs)) return false;
  return Date.now() - createdMs > 7 * 24 * 60 * 60 * 1000;
}

export default function ResiPage() {
  const [tab, setTab] = useState<'shipments' | 'returns'>('shipments');
  const [shipments, setShipments] = useState<ShipmentRow[]>([]);
  const [returns, setReturns] = useState<ReturnRow[]>([]);
  const [summary, setSummary] = useState<ResiSummary | null>(null);
  const [role, setRole] = useState<UserRole>('admin_cs');
  const [isDemo, setIsDemo] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
  } | null>(null);

  // Rapid Scan & Bulk Paste State
  const scanInputRef = useRef<HTMLInputElement>(null);
  const [scanMode, setScanMode] = useState<'rapid' | 'bulk'>('rapid');
  const [scanIntent, setScanIntent] = useState<'ship' | 'cancel'>('ship');
  const [scanTracking, setScanTracking] = useState('');
  const [scanOrderNo, setScanOrderNo] = useState('');
  const [scanItemSummary, setScanItemSummary] = useState('');
  const [scanOrderNote, setScanOrderNote] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [scanChannel, setScanChannel] = useState<Channel>('shopee');
  const [overrideCourier, setOverrideCourier] = useState<string>('auto');
  const [scannedBy, setScannedBy] = useState('Admin Packing');
  const [scanLogs, setScanLogs] = useState<ScanLogItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [duplicateAlertResi, setDuplicateAlertResi] = useState<string | null>(null);
  const [cancelledAlertResi, setCancelledAlertResi] = useState<string | null>(null);

  // Edit Rincian Pesanan per Resi
  const [editingShipment, setEditingShipment] = useState<ShipmentRow | null>(null);
  const [editOrderNo, setEditOrderNo] = useState('');
  const [editItemSummary, setEditItemSummary] = useState('');
  const [editOrderNote, setEditOrderNote] = useState('');
  const [editDeliveryStatus, setEditDeliveryStatus] =
    useState<DeliveryStatus>('shipped');
  const [editIsPinned, setEditIsPinned] = useState(false);
  const [editIssueTag, setEditIssueTag] = useState('');
  const [savingEdit, setSavingEdit] = useState(false);

  // Filter Resi Terkirim (9 kriteria lengkap)
  const [filterDate, setFilterDate] = useState('');
  const [filterStore, setFilterStore] = useState<string>('all');
  const [filterChannel, setFilterChannel] = useState<string>('all');
  const [filterCourier, setFilterCourier] = useState<string>('all');
  const [filterDeliveryStatus, setFilterDeliveryStatus] = useState<string>('all');
  const [filterColor, setFilterColor] = useState<string>('');
  const [onlyPinned, setOnlyPinned] = useState(false);
  const [searchShipment, setSearchShipment] = useState('');

  // Scan Kedatangan Retur & Upload Retur Marketplace
  const [returnScanNo, setReturnScanNo] = useState('');
  const [receivedBy, setReceivedBy] = useState('Admin Gudang');
  const [showAddReturn, setShowAddReturn] = useState(false);
  const [showUploadReturns, setShowUploadReturns] = useState(false);
  const [uploadRetChannel, setUploadRetChannel] = useState<Channel>('shopee');
  const [uploadRetFileName, setUploadRetFileName] = useState('');
  const [uploadRetRows, setUploadRetRows] = useState<ParsedReturnRow[]>([]);
  const [uploadRetPaste, setUploadRetPaste] = useState('');
  const [uploadingReturns, setUploadingReturns] = useState(false);

  // Form Tambah Retur Baru
  const [newRetOrderNo, setNewRetOrderNo] = useState('');
  const [newRetChannel, setNewRetChannel] = useState<Channel>('shopee');
  const [newRetOrigTrack, setNewRetOrigTrack] = useState('');
  const [newRetTrack, setNewRetTrack] = useState('');
  const [newRetCourier, setNewRetCourier] = useState('SPX Express');
  const [newRetSku, setNewRetSku] = useState('');
  const [newRetQty, setNewRetQty] = useState('1');
  const [newRetReason, setNewRetReason] = useState('');

  // Filter Retur
  const [filterArrival, setFilterArrival] = useState<string>('all');
  const [filterStatus, setFilterStatus] = useState<string>('all');
  const [searchReturn, setSearchReturn] = useState('');
  const [userPerms, setUserPerms] = useState<string[]>([]);
  const [bulkReport, setBulkReport] = useState<BulkValidationReport | null>(null);

  const canWriteResi =
    role === 'owner' || role === 'admin_gudang' || userPerms.includes('resi');
  const liveDetectedCourier =
    overrideCourier !== 'auto'
      ? overrideCourier
      : detectCourier(scanTracking);

  async function loadResi() {
    try {
      const [res, meRes] = await Promise.all([
        fetch('/api/resi', { cache: 'no-store' }),
        fetch('/api/auth/me', { cache: 'no-store' }),
      ]);
      const json = await res.json();
      const meJson = await meRes.json();
      if (meJson.ok && meJson.user) {
        setRole(meJson.user.role);
        setUserPerms(Array.isArray(meJson.user.permissions) ? meJson.user.permissions : []);
        setScannedBy(meJson.user.full_name || 'Admin Packing');
        setReceivedBy(meJson.user.full_name || 'Admin Gudang');
      }
      if (json.ok) {
        setIsDemo(Boolean(json.is_demo));
        setShipments(json.shipments ?? []);
        setReturns(json.returns ?? []);
        setSummary(json.summary ?? null);
      }
    } catch (err) {
      console.error(err);
    }
  }

  useEffect(() => {
    loadResi();
    // Auto-sync posisi paket & deteksi batal secara senyap di background (cooldown 30 menit per resi)
    fetch('/api/resi/sync-tracking', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ auto: true }),
    })
      .then((r) => r.json())
      .then((json) => {
        if (json?.ok && Array.isArray(json.cancelled_trackings) && json.cancelled_trackings.length > 0) {
          setCancelledAlertResi(json.cancelled_trackings.slice(0, 3).join(', '));
          playBeep('cancelled', true);
        }
        if (json?.ok && json?.updated_count > 0) {
          loadResi();
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (tab === 'shipments' && scanMode === 'rapid' && canWriteResi) {
      scanInputRef.current?.focus();
    }
  }, [tab, scanMode, canWriteResi]);

  async function processRapidBatch(
    trackingNos: string[],
    structuredEntries?: Array<{
      tracking_no: string;
      order_no?: string;
      item_summary?: string;
      order_note?: string;
    }>
  ) {
    if (trackingNos.length === 0) return;
    setFeedback(null);

    // Dalam Mode Demo, cek juga duplikat terhadap state `shipments` saat ini
    if (isDemo) {
      const newLogs: ScanLogItem[] = [];
      const addedShipments: ShipmentRow[] = [];
      const updatedReturnIds = new Set<string>();
      let hasErrorOrDup = false;

      for (const raw of trackingNos) {
        const tn = raw.trim().toUpperCase();
        if (!tn) continue;
        const courier =
          overrideCourier !== 'auto' ? overrideCourier : detectCourier(tn);

        const matchedRet = returns.find(
          (r) =>
            (r.return_tracking_no ?? '').toUpperCase() === tn ||
            (r.original_tracking_no ?? '').toUpperCase() === tn
        );
        if (matchedRet) {
          updatedReturnIds.add(matchedRet.id);
          newLogs.push({
            id: `${Date.now()}-${Math.random()}`,
            tracking_no: tn,
            courier: matchedRet.courier || courier,
            kind: 'retur_datang',
            status: 'success',
            message: `Retur ${matchedRet.return_no} ditandai SUDAH DATANG`,
            time: new Date().toLocaleTimeString('id-ID'),
          });
          continue;
        }

        const isDup =
          shipments.some((s) => s.tracking_no.toUpperCase() === tn) ||
          addedShipments.some((s) => s.tracking_no.toUpperCase() === tn);
        if (isDup) {
          hasErrorOrDup = true;
          newLogs.push({
            id: `${Date.now()}-${Math.random()}`,
            tracking_no: tn,
            courier,
            kind: 'terkirim',
            status: 'duplicate',
            message: `DUPLIKAT! ${tn} sudah tercatat`,
            time: new Date().toLocaleTimeString('id-ID'),
          });
          continue;
        }

        const newShp: ShipmentRow = {
          id: `shp-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`,
          tracking_no: tn,
          order_no: null,
          channel: scanChannel,
          courier,
          shipped_at: new Date().toISOString(),
          scanned_by: scannedBy,
          delivery_status: 'shipped',
          notes: null,
          created_at: new Date().toISOString(),
        };
        addedShipments.push(newShp);
        newLogs.push({
          id: `${Date.now()}-${Math.random()}`,
          tracking_no: tn,
          courier,
          kind: 'terkirim',
          status: 'success',
          message: `Resi terkirim (${courier}) tersimpan`,
          time: new Date().toLocaleTimeString('id-ID'),
        });
      }

      if (addedShipments.length > 0) {
        setShipments((prev) => [...addedShipments, ...prev]);
        setSummary((prev) => {
          if (!prev) return prev;
          const nextPerKurir = { ...prev.resi_per_kurir };
          for (const s of addedShipments) {
            nextPerKurir[s.courier] = (nextPerKurir[s.courier] || 0) + 1;
          }
          return {
            ...prev,
            total_resi_hari_ini: prev.total_resi_hari_ini + addedShipments.length,
            resi_per_kurir: nextPerKurir,
          };
        });
      }
      if (updatedReturnIds.size > 0) {
        setReturns((prev) =>
          prev.map((r) =>
            updatedReturnIds.has(r.id)
              ? {
                  ...r,
                  arrival_status: 'sudah_datang',
                  arrived_at: new Date().toISOString(),
                  received_by: scannedBy,
                }
              : r
          )
        );
      }

      setScanLogs((prev) => [...newLogs.reverse(), ...prev].slice(0, 30));
      const dupLog = newLogs.find((l) => l.status === 'duplicate');
      if (dupLog) {
        setDuplicateAlertResi(dupLog.tracking_no);
        playBeep('duplicate', soundEnabled);
      } else if (updatedReturnIds.size > 0) {
        setDuplicateAlertResi(null);
        playBeep('retur', soundEnabled);
      } else {
        setDuplicateAlertResi(null);
        playBeep(hasErrorOrDup ? 'error' : 'ok', soundEnabled);
      }
      if (hasErrorOrDup) {
        setFeedback({
          type: 'error',
          text:
            trackingNos.length === 1
              ? newLogs[0]?.message || 'Resi duplikat!'
              : `${addedShipments.length} resi tersimpan, ada resi duplikat yang dilewati.`,
        });
      } else {
        setFeedback({
          type: 'success',
          text:
            trackingNos.length === 1
              ? newLogs[0]?.message || 'Berhasil!'
              : `${addedShipments.length + updatedReturnIds.size} resi berhasil diproses!`,
        });
      }
      return;
    }

    const res = await fetch('/api/resi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'rapid_scan',
        tracking_nos: trackingNos,
        entries: structuredEntries,
        scan_intent: scanIntent,
        channel: scanChannel,
        courier: overrideCourier,
        scanned_by: scannedBy,
      }),
    });
    const json = await res.json();
    if (!json.ok) {
      playBeep('error', soundEnabled);
      setFeedback({ type: 'error', text: json.error || 'Gagal memproses scan.' });
      return;
    }

    const results = (json.results ?? []) as Array<{
      tracking_no: string;
      courier: string;
      kind: 'retur_datang' | 'terkirim' | 'batal' | 'bermasalah';
      status: 'success' | 'duplicate' | 'cancelled' | 'warning' | 'error';
      message: string;
      issue_tag?: string | null;
    }>;

    const newLogs: ScanLogItem[] = results.map((r) => ({
      id: `${Date.now()}-${r.tracking_no}`,
      tracking_no: r.tracking_no,
      courier: r.courier,
      kind: r.kind,
      status: r.status,
      message: r.message,
      issue_tag: r.issue_tag,
      time: new Date().toLocaleTimeString('id-ID'),
    }));

    setScanLogs((prev) => [...newLogs.reverse(), ...prev].slice(0, 40));

    const okCount = results.filter((r) => r.status === 'success').length;
    const cancelledItems = results.filter((r) => r.status === 'cancelled');
    const problemItems = results.filter(
      (r) =>
        r.status === 'cancelled' ||
        r.status === 'warning' ||
        r.status === 'error'
    );
    const dupItems = results.filter((r) => r.status === 'duplicate');
    const hasRetur = results.some(
      (r) => r.kind === 'retur_datang' && r.status === 'success'
    );

    if (results.length > 1 || scanMode === 'bulk') {
      const vs = json.validation_summary;
      setBulkReport({
        total: vs?.total ?? results.length,
        valid_saved: vs?.valid_saved ?? okCount,
        synced_from_pending: vs?.synced_from_pending ?? 0,
        retur_datang: vs?.retur_datang ?? 0,
        problem_count: vs?.problem_count ?? problemItems.length,
        duplicate_count: vs?.duplicate_count ?? dupItems.length,
        problems: [...problemItems, ...dupItems].map((p) => ({
          tracking_no: p.tracking_no,
          courier: p.courier,
          status: p.status,
          issue_tag: p.issue_tag,
          message: p.message,
        })),
      });
    }

    if (cancelledItems.length > 0) {
      setCancelledAlertResi(
        cancelledItems.map((c) => c.tracking_no).slice(0, 3).join(', ')
      );
      setDuplicateAlertResi(null);
      playBeep('cancelled', soundEnabled);
    } else if (dupItems.length > 0 && problemItems.length === 0) {
      setDuplicateAlertResi(dupItems.map((d) => d.tracking_no).slice(0, 3).join(', '));
      setCancelledAlertResi(null);
      playBeep('duplicate', soundEnabled);
    } else if (hasRetur) {
      setDuplicateAlertResi(null);
      setCancelledAlertResi(null);
      playBeep('retur', soundEnabled);
    } else {
      setDuplicateAlertResi(null);
      setCancelledAlertResi(null);
      playBeep(problemItems.length > 0 && okCount === 0 ? 'error' : 'ok', soundEnabled);
    }

    if (problemItems.length > 0 || dupItems.length > 0) {
      setFeedback({
        type: okCount > 0 ? 'info' : 'error',
        text:
          results.length === 1
            ? results[0].message
            : `Validasi selesai: ${okCount} resi valid tersimpan, ${problemItems.length} bermasalah (ditandai pin), ${dupItems.length} duplikat dilewati.`,
      });
    } else {
      setFeedback({
        type: 'success',
        text:
          results.length === 1
            ? results[0].message
            : `Semua ${okCount} resi lolos validasi & tersimpan!`,
      });
    }
    loadResi();
  }

  async function handleBulkFileImport(file: File) {
    setFeedback(null);
    try {
      if (file.name.toLowerCase().endsWith('.txt') || file.name.toLowerCase().endsWith('.csv')) {
        const text = await file.text();
        setBulkText((prev) => (prev.trim() ? `${prev.trim()}\n${text.trim()}` : text.trim()));
        setFeedback({
          type: 'info',
          text: `File "${file.name}" dimuat ke kotak Bulk Upload. Klik "Upload & Validasi Per Resi" untuk memproses.`,
        });
        return;
      }
      const ab = await file.arrayBuffer();
      const wb = XLSX.read(ab, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, { header: 1, defval: '' });
      if (rows.length === 0) return;

      const headerRow = rows[0].map((c) => String(c ?? '').trim().toLowerCase());
      const resiCol = headerRow.findIndex((h) =>
        /resi|tracking|awb|waybill|no\.?\s*pengiriman/.test(h)
      );
      const orderCol = headerRow.findIndex((h) =>
        /pesanan|order\s*id|order\s*no/.test(h)
      );
      const itemCol = headerRow.findIndex((h) => /barang|produk|sku|item/.test(h));
      const noteCol = headerRow.findIndex((h) => /catatan|note/.test(h));

      const startIdx = resiCol >= 0 ? 1 : 0;
      const targetCol = resiCol >= 0 ? resiCol : 0;
      const extractedLines: string[] = [];

      for (let i = startIdx; i < rows.length; i++) {
        const r = rows[i];
        const tn = String(r[targetCol] ?? '').trim();
        if (!tn) continue;
        const parts = [
          tn,
          orderCol >= 0 ? String(r[orderCol] ?? '').trim() : '',
          itemCol >= 0 ? String(r[itemCol] ?? '').trim() : '',
          noteCol >= 0 ? String(r[noteCol] ?? '').trim() : '',
        ];
        while (parts.length > 1 && !parts[parts.length - 1]) parts.pop();
        extractedLines.push(parts.join(' | '));
      }

      if (extractedLines.length === 0) {
        setFeedback({
          type: 'error',
          text: `Tidak ditemukan nomor resi di file "${file.name}".`,
        });
        return;
      }

      setBulkText((prev) =>
        prev.trim()
          ? `${prev.trim()}\n${extractedLines.join('\n')}`
          : extractedLines.join('\n')
      );
      setFeedback({
        type: 'info',
        text: `Berhasil memuat ${extractedLines.length} baris resi dari "${file.name}". Klik "Upload & Validasi Per Resi" untuk memvalidasi satu per satu.`,
      });
    } catch {
      setFeedback({
        type: 'error',
        text: `Gagal membaca file "${file.name}". Pastikan format Excel/CSV valid.`,
      });
    }
  }

  async function handleRapidSubmit(e: React.FormEvent) {
    e.preventDefault();
    const tn = scanTracking.trim();
    if (!tn) return;
    const entry = {
      tracking_no: tn.toUpperCase(),
      order_no: scanOrderNo.trim() || undefined,
      item_summary: scanItemSummary.trim() || undefined,
      order_note: scanOrderNote.trim() || undefined,
    };
    setScanTracking('');
    setScanOrderNo('');
    setScanItemSummary('');
    setScanOrderNote('');
    await processRapidBatch([entry.tracking_no], [entry]);
    scanInputRef.current?.focus();
  }

  async function handleBulkSubmit(e: React.FormEvent) {
    e.preventDefault();
    const rawLines = bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const structured: Array<{
      tracking_no: string;
      order_no?: string;
      item_summary?: string;
      order_note?: string;
    }> = [];
    const seen = new Set<string>();

    for (const line of rawLines) {
      // Dukung format tabel (Tab / Pipe): RESI | ID PESANAN | NAMA BARANG | CATATAN
      if (line.includes('\t') || line.includes('|')) {
        const cols = line.split(/\t|\|/).map((c) => c.trim());
        const tn = (cols[0] || '').toUpperCase();
        if (!tn || seen.has(tn)) continue;
        seen.add(tn);
        structured.push({
          tracking_no: tn,
          order_no: cols[1] || undefined,
          item_summary: cols[2] || undefined,
          order_note: cols[3] || undefined,
        });
      } else {
        for (const part of line.split(/[,;]+/)) {
          const tn = part.trim().toUpperCase();
          if (!tn || seen.has(tn)) continue;
          seen.add(tn);
          structured.push({ tracking_no: tn });
        }
      }
    }

    if (structured.length === 0) return;
    if (structured.length > 1000) {
      setFeedback({
        type: 'error',
        text: `Maksimal 1.000 resi per sekali simpan (saat ini ${structured.length} resi unik).`,
      });
      return;
    }
    setBulkSubmitting(true);
    try {
      await processRapidBatch(
        structured.map((s) => s.tracking_no),
        structured
      );
      setBulkText('');
    } finally {
      setBulkSubmitting(false);
    }
  }

  function openEditShipment(s: ShipmentRow) {
    setEditingShipment(s);
    setEditOrderNo(s.order_no || '');
    setEditItemSummary(s.item_summary || '');
    setEditOrderNote(s.order_note || '');
    setEditDeliveryStatus(s.delivery_status || 'shipped');
    setEditIsPinned(Boolean(s.is_pinned));
    setEditIssueTag(s.issue_tag || '');
  }

  async function handleTogglePin(s: ShipmentRow) {
    const nextPinned = !Boolean(s.is_pinned);
    const nextTag = nextPinned
      ? s.issue_tag || 'Pengembalian Bermasalah'
      : null;

    // Optimistic update agar responsif seketika
    setShipments((prev) =>
      prev
        .map((row) =>
          row.id === s.id
            ? { ...row, is_pinned: nextPinned, issue_tag: nextTag }
            : row
        )
        .sort((a, b) => Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned)))
    );

    if (isDemo) {
      setFeedback({
        type: 'success',
        text: nextPinned
          ? `Mode Demo: Resi ${s.tracking_no} di-pin sebagai pesanan bermasalah.`
          : `Mode Demo: Pin pada resi ${s.tracking_no} dilepas.`,
      });
      return;
    }

    const res = await fetch('/api/resi', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        shipment_id: s.id,
        is_pinned: nextPinned,
        issue_tag: nextTag,
      }),
    });
    const json = await res.json();
    if (!json.ok) {
      setFeedback({ type: 'error', text: json.error || 'Gagal memperbarui pin.' });
      loadResi();
    } else {
      setFeedback({
        type: 'success',
        text: nextPinned
          ? `Resi ${s.tracking_no} ditandai & di-pin di atas tabel.`
          : `Pin pada resi ${s.tracking_no} dilepas.`,
      });
    }
  }

  async function handleSaveShipmentEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingShipment) return;
    setSavingEdit(true);
    setFeedback(null);
    try {
      if (isDemo) {
        setShipments((prev) =>
          prev
            .map((s) =>
              s.id === editingShipment.id
                ? {
                    ...s,
                    order_no: editOrderNo.trim() || null,
                    item_summary: editItemSummary.trim() || null,
                    order_note: editOrderNote.trim() || null,
                    delivery_status: editDeliveryStatus,
                    is_pinned: editIsPinned,
                    issue_tag: editIssueTag.trim() || null,
                  }
                : s
            )
            .sort((a, b) => Number(Boolean(b.is_pinned)) - Number(Boolean(a.is_pinned)))
        );
        setFeedback({
          type: 'success',
          text: `Mode Demo: Rincian resi ${editingShipment.tracking_no} diperbarui.`,
        });
        setEditingShipment(null);
        return;
      }

      const res = await fetch('/api/resi', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shipment_id: editingShipment.id,
          order_no: editOrderNo,
          item_summary: editItemSummary,
          order_note: editOrderNote,
          delivery_status: editDeliveryStatus,
          is_pinned: editIsPinned,
          issue_tag: editIssueTag,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setEditingShipment(null);
        loadResi();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan rincian resi.' });
      }
    } finally {
      setSavingEdit(false);
    }
  }

  function handleExportShipmentsExcel() {
    const rows = filteredShipments.map((s) => ({
      'No. Resi': s.tracking_no,
      'ID Pesanan': s.order_no || '-',
      'Nama Pembeli': s.customer_name || '-',
      'Nama Toko': s.store_name || 'SAPAPA',
      'Pin Bermasalah': s.is_pinned ? 'DI-PIN' : '-',
      'Kategori Masalah': s.issue_tag || '-',
      'Nama Barang': s.item_summary || '-',
      'Catatan Pesanan': s.order_note || '-',
      'Status Pesanan':
        DELIVERY_STATUS_META[s.delivery_status]?.label || s.delivery_status,
      Marketplace: s.channel.toUpperCase(),
      'Jasa Kirim': s.courier,
      'Lokasi Terakhir': s.courier_last_location || '-',
      'Status Kurir Terakhir': s.courier_last_status || '-',
      'Admin Packing': s.scanned_by || '-',
      'Waktu Scan': formatTanggalID(s.shipped_at),
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Rincian Pesanan per Resi');
    XLSX.writeFile(
      wb,
      `SAPAPA-Rincian-Pesanan-Resi-${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  }

  async function handleSyncTracking() {
    setSyncing(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/resi/sync-tracking', { method: 'POST' });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Gagal sync tracking.' });
      } else if (json.configured === false) {
        setFeedback({ type: 'info', text: json.message });
      } else {
        if (Array.isArray(json.cancelled_trackings) && json.cancelled_trackings.length > 0) {
          setCancelledAlertResi(json.cancelled_trackings.slice(0, 3).join(', '));
          playBeep('cancelled', soundEnabled);
          setFeedback({ type: 'error', text: json.message });
        } else {
          setFeedback({ type: 'success', text: json.message });
        }
        if (!isDemo) loadResi();
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menghubungi server tracking.' });
    } finally {
      setSyncing(false);
    }
  }

  async function handleScanReturnArrival(e: React.FormEvent) {
    e.preventDefault();
    const tracking = returnScanNo.trim().toUpperCase();
    if (!tracking) return;
    setReturnScanNo('');
    await processRapidBatch([tracking]);
  }

  async function handleReturnFileSelect(file: File) {
    setFeedback(null);
    setUploadRetFileName(file.name);
    const buffer = await file.arrayBuffer();
    const parsed = parseMarketplaceReturnsFile(buffer, uploadRetChannel);
    setUploadRetRows(parsed.rows);
    if (parsed.rows.length === 0) {
      setFeedback({
        type: 'error',
        text: 'Tidak ditemukan kolom Resi Retur / No. Pesanan pada file tersebut. Anda juga bisa pakai mode Paste di bawah.',
      });
    }
  }

  function parseBulkReturnPaste(text: string): ParsedReturnRow[] {
    const out: ParsedReturnRow[] = [];
    const seen = new Set<string>();
    for (const rawLine of text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (!line) continue;
      const cols = line.split(/\t|\|/).map((c) => c.trim());
      const retTrack = (cols[0] || '').toUpperCase();
      if (!retTrack || seen.has(retTrack)) continue;
      seen.add(retTrack);
      out.push({
        return_tracking_no: retTrack,
        order_no: cols[1] || `ORD-${retTrack.slice(-8)}`,
        channel: uploadRetChannel,
        sku: (cols[2] || 'UNKNOWN').toUpperCase(),
        qty: 1,
        reason: cols[3] || 'Upload Resi Retur Marketplace',
        refund_amount: 0,
      });
    }
    return out;
  }

  async function handleImportReturnsSubmit() {
    const pasteRows = uploadRetPaste.trim()
      ? parseBulkReturnPaste(uploadRetPaste)
      : [];
    const combined = [...uploadRetRows, ...pasteRows];
    if (combined.length === 0) {
      setFeedback({
        type: 'error',
        text: 'Upload file Excel/CSV retur atau tempel daftar resi retur terlebih dahulu.',
      });
      return;
    }

    setUploadingReturns(true);
    setFeedback(null);
    try {
      if (isDemo) {
        const added: ReturnRow[] = combined.map((r, i) => ({
          id: `ret-imp-${Date.now()}-${i}`,
          return_no: `RET-IMP-${i + 1}`,
          order_no: r.order_no,
          channel: r.channel,
          variant_id: null,
          sku: r.sku,
          qty: r.qty,
          reason: r.reason || null,
          status: 'pending',
          refund_amount: r.refund_amount,
          validated_by: null,
          validated_at: null,
          notes: 'Mode Demo: Diimpor dari retur marketplace',
          original_tracking_no: r.original_tracking_no || null,
          return_tracking_no: r.return_tracking_no,
          courier: r.courier || detectCourier(r.return_tracking_no),
          arrival_status: 'belum_datang',
          created_at: new Date().toISOString(),
        }));
        setReturns((prev) => [...added, ...prev]);
        setFeedback({
          type: 'success',
          text: `Mode Demo: ${added.length} resi retur marketplace berhasil diimpor & siap di-scan saat paket datang!`,
        });
        setUploadRetRows([]);
        setUploadRetPaste('');
        setUploadRetFileName('');
        setShowUploadReturns(false);
        return;
      }

      const res = await fetch('/api/resi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'bulk_import_returns',
          channel: uploadRetChannel,
          returns: combined,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setUploadRetRows([]);
        setUploadRetPaste('');
        setUploadRetFileName('');
        setShowUploadReturns(false);
        loadResi();
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal mengimpor resi retur marketplace.',
        });
      }
    } finally {
      setUploadingReturns(false);
    }
  }

  async function handleCreateReturn(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);

    if (isDemo) {
      const newRow: ReturnRow = {
        id: `ret-${Date.now()}`,
        return_no: `RET-${Date.now().toString().slice(-6)}`,
        order_no: newRetOrderNo.trim(),
        channel: newRetChannel,
        variant_id: null,
        sku: newRetSku.trim().toUpperCase() || 'UNKNOWN',
        qty: Math.max(1, Number(newRetQty || 1)),
        reason: newRetReason,
        status: 'pending',
        refund_amount: 0,
        validated_by: null,
        validated_at: null,
        notes: null,
        original_tracking_no: newRetOrigTrack.trim().toUpperCase() || null,
        return_tracking_no: newRetTrack.trim().toUpperCase() || null,
        courier: newRetCourier,
        arrival_status: 'belum_datang',
        created_at: new Date().toISOString(),
      };
      setReturns((prev) => [newRow, ...prev]);
      setFeedback({
        type: 'success',
        text: `Mode Demo: Retur ${newRow.return_no} dicatat (belum datang).`,
      });
      setShowAddReturn(false);
      setNewRetOrderNo('');
      setNewRetOrigTrack('');
      setNewRetTrack('');
      setNewRetSku('');
      setNewRetReason('');
      return;
    }

    const res = await fetch('/api/resi', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        action: 'create_return',
        order_no: newRetOrderNo,
        channel: newRetChannel,
        original_tracking_no: newRetOrigTrack,
        return_tracking_no: newRetTrack,
        courier: newRetCourier,
        sku: newRetSku,
        qty: Number(newRetQty),
        reason: newRetReason,
      }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      setShowAddReturn(false);
      setNewRetOrderNo('');
      setNewRetOrigTrack('');
      setNewRetTrack('');
      setNewRetSku('');
      setNewRetReason('');
      loadResi();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal mencatat retur.' });
    }
  }

  async function handleQuickAction(
    returnId: string,
    payload: { arrival_status?: ArrivalStatus; status?: ReturnStatus }
  ) {
    setFeedback(null);
    if (isDemo) {
      setReturns((prev) =>
        prev.map((r) => {
          if (r.id !== returnId) return r;
          const next = { ...r, ...payload };
          if (payload.arrival_status === 'sudah_datang' && !r.arrived_at) {
            next.arrived_at = new Date().toISOString();
            next.received_by = receivedBy;
          }
          if (
            (payload.status === 'valid_restock' ||
              payload.status === 'valid_damaged') &&
            r.arrival_status === 'belum_datang'
          ) {
            next.arrival_status = 'sudah_datang';
            next.arrived_at = new Date().toISOString();
          }
          return next;
        })
      );
      setFeedback({
        type: 'success',
        text:
          payload.status === 'valid_restock'
            ? 'Mode Demo: Retur valid & stok otomatis kembali!'
            : 'Mode Demo: Status retur diperbarui.',
      });
      return;
    }

    const res = await fetch('/api/resi', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        return_id: returnId,
        ...payload,
        received_by: receivedBy,
      }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      loadResi();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal memperbarui retur.' });
    }
  }

  const pinnedCount = shipments.filter((s) => s.is_pinned).length;
  const pendingScanCount = shipments.filter(
    (s) => s.delivery_status === 'pending_scan'
  ).length;
  const availableStores = Array.from(
    new Set([
      'SAPAPA',
      'By.Fanna',
      'your.outwear',
      ...shipments
        .map((s) => (s.store_name || '').trim())
        .filter(Boolean),
    ])
  ).sort();

  const hasActiveFilter = Boolean(
    searchShipment ||
      filterDate ||
      filterStore !== 'all' ||
      filterChannel !== 'all' ||
      filterCourier !== 'all' ||
      filterDeliveryStatus !== 'all' ||
      filterColor ||
      onlyPinned
  );

  const filteredShipments = shipments.filter((s) => {
    if (onlyPinned && !s.is_pinned) return false;
    if (filterDate && !s.shipped_at.startsWith(filterDate)) return false;
    if (filterStore !== 'all' && (s.store_name || 'SAPAPA') !== filterStore) {
      return false;
    }
    if (filterChannel !== 'all' && s.channel !== filterChannel) return false;
    if (filterCourier !== 'all' && s.courier !== filterCourier) return false;
    if (filterDeliveryStatus !== 'all' && s.delivery_status !== filterDeliveryStatus) {
      return false;
    }
    if (filterColor) {
      const c = filterColor.toLowerCase();
      const itemBlob = [
        s.item_summary ?? '',
        ...(s.items ?? []).map((it) => `${it.sku} ${it.product_name}`),
      ]
        .join(' ')
        .toLowerCase();
      if (!itemBlob.includes(c)) return false;
    }
    if (searchShipment) {
      const q = searchShipment.toLowerCase();
      const itemsText = (s.items ?? [])
        .map((it) => `${it.sku} ${it.product_name}`)
        .join(' ')
        .toLowerCase();
      return (
        s.tracking_no.toLowerCase().includes(q) ||
        (s.order_no ?? '').toLowerCase().includes(q) ||
        (s.customer_name ?? '').toLowerCase().includes(q) ||
        (s.store_name ?? '').toLowerCase().includes(q) ||
        s.channel.toLowerCase().includes(q) ||
        s.courier.toLowerCase().includes(q) ||
        (s.item_summary ?? '').toLowerCase().includes(q) ||
        itemsText.includes(q) ||
        (s.order_note ?? '').toLowerCase().includes(q) ||
        (s.issue_tag ?? '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const filteredReturns = returns.filter((r) => {
    if (filterArrival !== 'all' && r.arrival_status !== filterArrival) return false;
    if (filterStatus !== 'all' && r.status !== filterStatus) return false;
    if (searchReturn) {
      const q = searchReturn.toLowerCase();
      return (
        (r.return_tracking_no ?? '').toLowerCase().includes(q) ||
        (r.original_tracking_no ?? '').toLowerCase().includes(q) ||
        r.order_no.toLowerCase().includes(q) ||
        r.sku.toLowerCase().includes(q)
      );
    }
    return true;
  });

  const courierEntries = Object.entries(summary?.resi_per_kurir ?? {});

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Resi Terkirim &amp; Tracking Kedatangan Retur
          </h1>
          <p className="text-sm text-slate-500">
            Rapid Batch Scan USB/Bulk Paste, auto-deteksi ekspedisi &amp; jenis
            resi, serta pelacakan status kurir.{isDemo && ' (Mode Demo)'}
          </p>
        </div>

        {canWriteResi && (
          <button
            onClick={handleSyncTracking}
            disabled={syncing}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-xs"
          >
            <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
            Sync Status Kurir
          </button>
        )}
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <button
          onClick={() => {
            setTab('shipments');
            setFeedback(null);
          }}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
            tab === 'shipments'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <ScanBarcode className="w-4 h-4" />
          Resi Terkirim (Rapid Scan &amp; Rekap)
        </button>
        <button
          onClick={() => {
            setTab('returns');
            setFeedback(null);
          }}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
            tab === 'returns'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <PackageCheck className="w-4 h-4" />
          Cek Kedatangan Resi Retur
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center gap-2.5 text-sm font-medium ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : feedback.type === 'info'
                ? 'bg-indigo-50 border-indigo-200 text-indigo-800'
                : 'bg-rose-50 border-rose-300 text-rose-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* TAB 1: RESI TERKIRIM */}
      {tab === 'shipments' && (
        <div className="space-y-6">
          {/* Ringkasan Kurir Hari Ini */}
          <div className="grid grid-cols-2 sm:grid-cols-4 lg:grid-cols-6 gap-3">
            <div className="bg-indigo-600 text-white rounded-2xl p-4 shadow-xs col-span-2 sm:col-span-1">
              <span className="text-xs font-medium opacity-85">Total Hari Ini</span>
              <p className="mt-1 text-2xl font-bold">
                {summary?.total_resi_hari_ini ?? 0}
              </p>
            </div>
            {courierEntries.map(([kurir, count]) => (
              <div
                key={kurir}
                className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs"
              >
                <span className="text-xs font-semibold text-slate-500 flex items-center gap-1">
                  <Truck className="w-3.5 h-3.5 text-indigo-500" />
                  {kurir}
                </span>
                <p className="mt-1 text-2xl font-bold text-slate-900">{count}</p>
              </div>
            ))}
          </div>

          {/* Area Rapid Batch Scan & Bulk Paste */}
          {canWriteResi && (
            <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
              <div className="lg:col-span-2 bg-white rounded-2xl p-5 border-2 border-indigo-200 shadow-xs space-y-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setScanMode('rapid')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold ${
                        scanMode === 'rapid'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      <Zap className="w-3.5 h-3.5" />
                      Rapid Scan USB
                    </button>
                    <button
                      type="button"
                      onClick={() => setScanMode('bulk')}
                      className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold ${
                        scanMode === 'bulk'
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 text-slate-600'
                      }`}
                    >
                      <Layers className="w-3.5 h-3.5" />
                      Bulk Upload &amp; Validasi (Hingga 1.000 Resi)
                    </button>
                  </div>

                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setSoundEnabled(!soundEnabled)}
                      className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold border ${
                        soundEnabled
                          ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                          : 'bg-slate-100 text-slate-500 border-slate-200'
                      }`}
                      title="Aktifkan/Matikan Suara Alarm Anti-Double"
                    >
                      {soundEnabled ? (
                        <Volume2 className="w-3.5 h-3.5" />
                      ) : (
                        <VolumeX className="w-3.5 h-3.5" />
                      )}
                      {soundEnabled ? 'Suara ON' : 'Suara OFF'}
                    </button>
                    <button
                      type="button"
                      onClick={() => playBeep('duplicate', true)}
                      className="px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-amber-50 text-amber-800 border border-amber-200 hover:bg-amber-100"
                      title="Tes suara alarm anti-double"
                    >
                      Tes Double
                    </button>
                    <button
                      type="button"
                      onClick={() => playBeep('cancelled', true)}
                      className="px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-rose-50 text-rose-700 border border-rose-200 hover:bg-rose-100"
                      title="Tes suara alarm resi batal"
                    >
                      Tes Batal
                    </button>
                    <select
                      value={scanChannel}
                      onChange={(e) => setScanChannel(e.target.value as Channel)}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs bg-white"
                    >
                      <option value="shopee">Shopee</option>
                      <option value="tiktok">TikTok Shop</option>
                      <option value="lazada">Lazada</option>
                      <option value="reseller">Reseller</option>
                    </select>
                    <select
                      value={overrideCourier}
                      onChange={(e) => setOverrideCourier(e.target.value)}
                      className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs bg-white"
                    >
                      <option value="auto">Kurir: Auto-Deteksi</option>
                      {COURIER_LIST.map((c) => (
                        <option key={c} value={c}>
                          {c}
                        </option>
                      ))}
                    </select>
                  </div>
                </div>

                {cancelledAlertResi && (
                  <div className="p-3.5 rounded-xl bg-red-700 text-white flex items-center justify-between gap-3 animate-pulse border-2 border-red-300">
                    <div className="flex items-center gap-2.5 text-sm font-bold">
                      <AlertTriangle className="w-5 h-5 shrink-0" />
                      <span>
                        BATAL! BATAL! BATAL! Resi {cancelledAlertResi} berstatus DIBATALKAN — JANGAN DIKIRIM!
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setCancelledAlertResi(null)}
                      className="p-1 rounded-lg hover:bg-white/20"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {duplicateAlertResi && (
                  <div className="p-3.5 rounded-xl bg-rose-600 text-white flex items-center justify-between gap-3 animate-pulse">
                    <div className="flex items-center gap-2.5 text-sm font-bold">
                      <AlertTriangle className="w-5 h-5 shrink-0" />
                      <span>
                        DOUBLE! DOUBLE! DOUBLE! Resi {duplicateAlertResi} sudah pernah di-scan — JANGAN KIRIM DOBEL!
                      </span>
                    </div>
                    <button
                      type="button"
                      onClick={() => setDuplicateAlertResi(null)}
                      className="p-1 rounded-lg hover:bg-white/20"
                    >
                      <X className="w-4 h-4" />
                    </button>
                  </div>
                )}

                {scanMode === 'rapid' ? (
                  <form onSubmit={handleRapidSubmit} className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-500">
                        Tujuan Scan:
                      </span>
                      <button
                        type="button"
                        onClick={() => {
                          setScanIntent('ship');
                          scanInputRef.current?.focus();
                        }}
                        className={`px-3 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                          scanIntent === 'ship'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        Scan Kirim (Sync PDF → Terkirim)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setScanIntent('cancel');
                          scanInputRef.current?.focus();
                        }}
                        className={`px-3 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                          scanIntent === 'cancel'
                            ? 'bg-rose-600 text-white border-rose-600'
                            : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                        }`}
                      >
                        Scan Validasi Batal / Cancel (+Stok Kembali)
                      </button>
                    </div>
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        ref={scanInputRef}
                        required
                        value={scanTracking}
                        onChange={(e) => setScanTracking(e.target.value)}
                        placeholder={
                          scanIntent === 'cancel'
                            ? 'MODE VALIDASI BATAL: Scan resi paket yang dibatalkan lalu Enter...'
                            : 'Arahkan scanner barcode atau ketik resi lalu tekan Enter...'
                        }
                        className={`flex-1 px-4 py-3 rounded-xl border-2 text-sm font-mono uppercase focus:outline-none focus:ring-2 ${
                          scanIntent === 'cancel'
                            ? 'border-rose-400 bg-rose-50/40 focus:ring-rose-500'
                            : 'border-indigo-300 focus:ring-indigo-500'
                        }`}
                      />
                      <button
                        type="submit"
                        className={`px-5 py-3 rounded-xl text-sm font-semibold text-white shrink-0 ${
                          scanIntent === 'cancel'
                            ? 'bg-rose-600 hover:bg-rose-700'
                            : 'bg-indigo-600 hover:bg-indigo-700'
                        }`}
                      >
                        {scanIntent === 'cancel' ? 'Validasi Batal' : 'Scan / Simpan'}
                      </button>
                    </div>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
                      <input
                        value={scanOrderNo}
                        onChange={(e) => setScanOrderNo(e.target.value)}
                        placeholder="ID Pesanan (opsional)"
                        className="px-3 py-2 rounded-xl border border-slate-200 text-xs"
                      />
                      <input
                        value={scanItemSummary}
                        onChange={(e) => setScanItemSummary(e.target.value)}
                        placeholder="Nama Barang / SKU & Qty (opsional)"
                        className="px-3 py-2 rounded-xl border border-slate-200 text-xs"
                      />
                      <input
                        value={scanOrderNote}
                        onChange={(e) => setScanOrderNote(e.target.value)}
                        placeholder="Catatan Pesanan / Pembeli (opsional)"
                        className="px-3 py-2 rounded-xl border border-slate-200 text-xs"
                      />
                    </div>
                    <div className="flex flex-wrap items-center justify-between text-xs text-slate-500 gap-2">
                      <div>
                        Deteksi Kurir:{' '}
                        <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-bold">
                          {liveDetectedCourier}
                        </span>
                        <span className="ml-2 text-slate-400">
                          (Otomatis cek apakah resi Retur Datang atau Terkirim)
                        </span>
                      </div>
                      <span>Admin: {scannedBy}</span>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleBulkSubmit} className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3 py-2 text-xs">
                      <span className="text-indigo-900">
                        <strong>Validasi Otomatis Per-Resi:</strong> Resi valid langsung tersimpan; jika ada resi batal/format salah/kurir tak dikenal, <strong>hanya resi bermasalah yang ditandai Pin</strong>.
                      </span>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-white border border-indigo-200 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100 shrink-0">
                        <UploadCloud className="w-3.5 h-3.5" />
                        Import Excel / CSV Resi
                        <input
                          type="file"
                          accept=".xlsx,.xls,.csv,.txt"
                          className="hidden"
                          onChange={(e) => {
                            const f = e.target.files?.[0];
                            if (f) handleBulkFileImport(f);
                            e.target.value = '';
                          }}
                        />
                      </label>
                    </div>
                    <textarea
                      rows={5}
                      value={bulkText}
                      onChange={(e) => setBulkText(e.target.value)}
                      placeholder={
                        'Tempel hingga 1.000 resi (1 per baris), atau klik "Import Excel / CSV Resi" di atas:\nNO_RESI [Tab/|] ID_PESANAN [Tab/|] NAMA_BARANG [Tab/|] CATATAN\nContoh:\nSPXID069812345009 | 261203ABCD01 | Barton Cream L/XL (x1) | Packing bubble wrap'
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-slate-500">
                        Terdeteksi{' '}
                        {
                          bulkText
                            .split(/[\r\n,;]+/)
                            .map((l) => l.trim())
                            .filter(Boolean).length
                        }{' '}
                        baris resi (maks. 1.000/batch)
                      </span>
                      <button
                        type="submit"
                        disabled={bulkSubmitting}
                        className="px-5 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60"
                      >
                        {bulkSubmitting
                          ? 'Memvalidasi Per Resi...'
                          : 'Upload & Validasi Per Resi'}
                      </button>
                    </div>

                    {bulkReport && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 font-semibold">
                            <span className="rounded-full bg-emerald-100 text-emerald-800 px-2.5 py-0.5">
                              ✓ Valid Tersimpan: {bulkReport.valid_saved}
                            </span>
                            <span
                              className={`rounded-full px-2.5 py-0.5 ${
                                bulkReport.problem_count > 0
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-slate-200 text-slate-600'
                              }`}
                            >
                              ⚠ Bermasalah (Pin): {bulkReport.problem_count}
                            </span>
                            {bulkReport.duplicate_count > 0 && (
                              <span className="rounded-full bg-amber-100 text-amber-800 px-2.5 py-0.5">
                                Duplikat: {bulkReport.duplicate_count}
                              </span>
                            )}
                          </div>
                          {bulkReport.problem_count > 0 && (
                            <button
                              type="button"
                              onClick={() => setOnlyPinned(true)}
                              className="text-xs font-semibold text-rose-700 hover:underline"
                            >
                              Filter Hanya Resi Bermasalah →
                            </button>
                          )}
                        </div>
                        {bulkReport.problems.length > 0 && (
                          <div className="max-h-36 overflow-y-auto rounded-lg border border-rose-200 bg-white divide-y divide-rose-100">
                            {bulkReport.problems.map((p, idx) => (
                              <div
                                key={`${p.tracking_no}-${idx}`}
                                className="px-2.5 py-1.5 flex items-start justify-between gap-2 text-[11px]"
                              >
                                <div>
                                  <span className="font-mono font-bold text-rose-800">
                                    {p.tracking_no}
                                  </span>
                                  {p.issue_tag && (
                                    <span className="ml-1.5 rounded bg-rose-50 border border-rose-200 px-1.5 py-0.5 text-[10px] font-semibold text-rose-700">
                                      {p.issue_tag}
                                    </span>
                                  )}
                                  <div className="text-slate-600 mt-0.5">{p.message}</div>
                                </div>
                                <span className="text-[10px] text-slate-400 shrink-0">
                                  {p.courier}
                                </span>
                              </div>
                            ))}
                          </div>
                        )}
                      </div>
                    )}
                  </form>
                )}
              </div>

              {/* Log Live Scan */}
              <div className="bg-slate-900 text-white rounded-2xl p-4 flex flex-col max-h-72">
                <div className="text-xs font-bold uppercase tracking-wider text-slate-400 mb-2 flex items-center justify-between">
                  <span>Log Scan Live</span>
                  <span>{scanLogs.length} item</span>
                </div>
                <div className="flex-1 overflow-y-auto space-y-2 pr-1">
                  {scanLogs.length === 0 ? (
                    <p className="text-xs text-slate-500 py-6 text-center">
                      Belum ada scan di sesi ini.
                    </p>
                  ) : (
                    scanLogs.map((log) => (
                      <div
                        key={log.id}
                        className={`p-2 rounded-xl text-xs border ${
                          log.status === 'success'
                            ? 'bg-emerald-950/50 border-emerald-700/50'
                            : 'bg-rose-950/60 border-rose-700/60'
                        }`}
                      >
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-mono font-bold truncate">
                            {log.tracking_no}
                          </span>
                          <span className="text-[10px] px-1.5 py-0.5 rounded bg-slate-800 text-slate-200 shrink-0">
                            {log.courier}
                          </span>
                        </div>
                        <div className="flex items-center justify-between mt-1 text-[11px]">
                          <span
                            className={
                              log.kind === 'batal'
                                ? 'text-rose-300 font-bold'
                                : log.kind === 'retur_datang'
                                  ? 'text-amber-300 font-semibold'
                                  : 'text-sky-300'
                            }
                          >
                            {log.kind === 'batal'
                              ? 'DIBATALKAN'
                              : log.kind === 'retur_datang'
                                ? 'RETUR DATANG'
                                : 'TERKIRIM'}
                          </span>
                          <span
                            className={
                              log.status === 'success'
                                ? 'text-emerald-300'
                                : 'text-rose-300 font-bold'
                            }
                          >
                            {log.status === 'success'
                              ? 'Sukses'
                              : log.status === 'cancelled'
                                ? 'BATAL!'
                                : 'Duplikat'}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Filter & Tabel Resi Terkirim + Rincian Catatan Pesanan */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Rincian Catatan Pesanan per Resi ({filteredShipments.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Menampilkan No. Resi, ID Pesanan, Nama Barang, dan Catatan Pesanan (otomatis dari Upload Excel maupun input manual).
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <div className="relative flex-1 min-w-[240px]">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={searchShipment}
                    onChange={(e) => setSearchShipment(e.target.value)}
                    placeholder="Cari No. Pesanan, Pembeli, Resi, Barang, SKU, Warna..."
                    className="pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 text-sm w-full"
                  />
                </div>
                <input
                  type="date"
                  value={filterDate}
                  onChange={(e) => setFilterDate(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm"
                />
                <select
                  value={filterStore}
                  onChange={(e) => setFilterStore(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white font-medium"
                >
                  <option value="all">Semua Toko</option>
                  {availableStores.map((st) => (
                    <option key={st} value={st}>
                      Toko: {st}
                    </option>
                  ))}
                </select>
                <select
                  value={filterChannel}
                  onChange={(e) => setFilterChannel(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="all">Semua Marketplace</option>
                  <option value="shopee">Shopee</option>
                  <option value="tiktok">TikTok Shop</option>
                  <option value="lazada">Lazada</option>
                  <option value="reseller">Reseller</option>
                </select>
                <select
                  value={filterCourier}
                  onChange={(e) => setFilterCourier(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="all">Semua Jasa Kirim</option>
                  {COURIER_LIST.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
                <input
                  list="sapapa-color-presets"
                  value={filterColor}
                  onChange={(e) => setFilterColor(e.target.value)}
                  placeholder="Filter Warna..."
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm w-36 bg-white"
                />
                <datalist id="sapapa-color-presets">
                  <option value="Hitam" />
                  <option value="Putih" />
                  <option value="Maroon" />
                  <option value="Cream" />
                  <option value="Abu Misty" />
                  <option value="Abu Muda" />
                  <option value="Navy" />
                  <option value="Denim" />
                  <option value="Dusty" />
                  <option value="Kopi" />
                  <option value="Beige" />
                  <option value="Moka" />
                  <option value="Mint" />
                </datalist>
                <select
                  value={filterDeliveryStatus}
                  onChange={(e) => setFilterDeliveryStatus(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white font-medium"
                >
                  <option value="all">Semua Status</option>
                  <option value="pending_scan">Belum Di-Scan / Pending</option>
                  <option value="shipped">Dikirim</option>
                  <option value="delivered">Selesai</option>
                  <option value="returned">Diretur (Pengembalian)</option>
                  <option value="cancelled">Dibatalkan</option>
                </select>
                <button
                  type="button"
                  onClick={() =>
                    setFilterDeliveryStatus(
                      filterDeliveryStatus === 'pending_scan' ? 'all' : 'pending_scan'
                    )
                  }
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                    filterDeliveryStatus === 'pending_scan'
                      ? 'bg-neutral-900 text-white border-neutral-900'
                      : 'bg-neutral-100 text-neutral-800 border-neutral-300 hover:bg-neutral-200'
                  }`}
                >
                  Belum Di-Scan / Sisa ({pendingScanCount})
                </button>
                <button
                  type="button"
                  onClick={() => setOnlyPinned(!onlyPinned)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                    onlyPinned
                      ? 'bg-rose-600 text-white border-rose-600'
                      : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                  }`}
                >
                  <Pin className="w-3.5 h-3.5" />
                  Di-Pin / Bermasalah ({pinnedCount})
                </button>
                {hasActiveFilter && (
                  <button
                    type="button"
                    onClick={() => {
                      setSearchShipment('');
                      setFilterDate('');
                      setFilterStore('all');
                      setFilterChannel('all');
                      setFilterCourier('all');
                      setFilterDeliveryStatus('all');
                      setFilterColor('');
                      setOnlyPinned(false);
                    }}
                    className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-600 hover:bg-slate-200"
                  >
                    <X className="w-3.5 h-3.5" />
                    Reset Filter
                  </button>
                )}
                <button
                  type="button"
                  onClick={handleExportShipmentsExcel}
                  disabled={filteredShipments.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Excel
                </button>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">No. Resi &amp; ID Pesanan</th>
                    <th className="px-4 py-3">Nama Barang</th>
                    <th className="px-4 py-3">Catatan Pesanan</th>
                    <th className="px-4 py-3">Channel &amp; Ekspedisi</th>
                    <th className="px-4 py-3">Status Kurir</th>
                    <th className="px-4 py-3">Waktu Scan</th>
                    <th className="px-4 py-3 text-right">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredShipments.length === 0 ? (
                    <tr>
                      <td
                        colSpan={7}
                        className="px-4 py-8 text-center text-slate-500"
                      >
                        Belum ada data resi sesuai filter.
                      </td>
                    </tr>
                  ) : (
                    filteredShipments.map((s) => (
                      <tr
                        key={s.id}
                        className={`align-top transition-colors ${
                          s.is_pinned
                            ? 'bg-rose-50/60 hover:bg-rose-50'
                            : 'hover:bg-slate-50'
                        }`}
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            {s.is_pinned && (
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                                <Pin className="w-2.5 h-2.5" />
                                DI-PIN
                              </span>
                            )}
                            <span className="font-mono text-xs font-bold text-slate-900">
                              {s.tracking_no}
                            </span>
                          </div>
                          <div className="text-xs text-indigo-700 font-medium mt-0.5">
                            ID: {s.order_no || '-'}
                          </div>
                          {s.customer_name && (
                            <div className="text-[11px] text-slate-600 mt-0.5">
                              Pembeli: <span className="font-medium text-slate-800">{s.customer_name}</span>
                            </div>
                          )}
                          {s.issue_tag && (
                            <div className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 text-[10px] font-semibold">
                              <AlertTriangle className="w-3 h-3" />
                              {s.issue_tag}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 max-w-xs">
                          {s.item_summary ? (
                            <div className="text-xs text-slate-800 font-medium leading-relaxed">
                              {s.item_summary}
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400 italic">
                              Belum ada rincian barang
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 max-w-xs">
                          {s.order_note ? (
                            <div className="inline-block px-2 py-1 rounded-lg bg-amber-50 border border-amber-200 text-amber-900 text-xs">
                              {s.order_note}
                            </div>
                          ) : (
                            <span className="text-xs text-slate-400">-</span>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="uppercase text-[11px] font-bold text-indigo-600">
                            {s.channel}
                            {s.store_name && (
                              <span className="ml-1.5 px-1.5 py-0.5 rounded bg-neutral-100 text-neutral-700 normal-case font-semibold text-[10px]">
                                {s.store_name}
                              </span>
                            )}
                          </div>
                          <div className="text-xs font-medium text-slate-700 mt-0.5">
                            {s.courier}
                          </div>
                        </td>
                        <td className="px-4 py-3 max-w-xs">
                          <span
                            className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                              DELIVERY_STATUS_META[s.delivery_status]?.badgeClass ||
                              'bg-slate-100 text-slate-700'
                            }`}
                          >
                            {DELIVERY_STATUS_META[s.delivery_status]?.label ||
                              s.delivery_status}
                          </span>
                          {s.settlement_status === 'settled' &&
                            Number(s.settled_amount || 0) > 0 && (
                              <div className="mt-1 inline-flex items-center gap-1 rounded-md bg-emerald-50 border border-emerald-200 px-1.5 py-0.5 text-[10px] font-bold text-emerald-700">
                                Uang Masuk: {formatRupiah(Number(s.settled_amount))}
                                {s.settled_at ? ` (${s.settled_at})` : ''}
                              </div>
                            )}
                          {s.settlement_status === 'negative_alert' && (
                            <div className="mt-1 inline-flex items-center gap-1 rounded-md bg-rose-50 border border-rose-300 px-1.5 py-0.5 text-[10px] font-bold text-rose-700">
                              Minus: {formatRupiah(Number(s.settled_amount || 0))} (Take Action)
                            </div>
                          )}
                          {s.courier_last_location && (
                            <div className="flex items-center gap-1 text-xs font-semibold text-slate-800 mt-1.5">
                              <MapPin className="w-3.5 h-3.5 text-rose-500 shrink-0" />
                              <span>{s.courier_last_location}</span>
                            </div>
                          )}
                          {s.courier_last_status && (
                            <div className="text-[11px] text-slate-500 mt-0.5 leading-snug">
                              {s.courier_last_status}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500 whitespace-nowrap">
                          {formatTanggalID(s.shipped_at)}
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap">
                          <div className="inline-flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => handleTogglePin(s)}
                              className={`inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold transition-colors ${
                                s.is_pinned
                                  ? 'bg-rose-600 text-white hover:bg-rose-700'
                                  : 'bg-slate-100 text-slate-600 hover:bg-rose-50 hover:text-rose-700'
                              }`}
                              title={
                                s.is_pinned
                                  ? 'Lepas Pin Pesanan Bermasalah'
                                  : 'Pin / Tandai Pesanan Bermasalah'
                              }
                            >
                              <Pin className="w-3 h-3" />
                              {s.is_pinned ? 'Pinned' : 'Pin'}
                            </button>
                            <button
                              type="button"
                              onClick={() => openEditShipment(s)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100"
                              title="Edit ID Pesanan, Nama Barang & Catatan"
                            >
                              <Pencil className="w-3 h-3" />
                              Catatan
                            </button>
                            <a
                              href={getCourierTrackingUrl(s.courier, s.tracking_no)}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                            >
                              Lacak
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          {/* Modal Edit Rincian Pesanan per Resi */}
          {editingShipment && (
            <div className="fixed inset-0 z-50 bg-slate-900/50 flex items-center justify-center p-4">
              <form
                onSubmit={handleSaveShipmentEdit}
                className="bg-white rounded-2xl border border-slate-200 shadow-xl w-full max-w-lg p-5 space-y-4"
              >
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-base font-bold text-slate-900">
                      Edit Rincian Pesanan per Resi
                    </h3>
                    <p className="text-xs font-mono text-indigo-600">
                      {editingShipment.tracking_no} ({editingShipment.courier})
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setEditingShipment(null)}
                    className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100"
                  >
                    <X className="w-4 h-4" />
                  </button>
                </div>

                <div className="space-y-3">
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        ID Pesanan / No. Order
                      </label>
                      <input
                        value={editOrderNo}
                        onChange={(e) => setEditOrderNo(e.target.value)}
                        placeholder="Contoh: 261203ABCD9011"
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-semibold text-slate-700 mb-1">
                        Status Pesanan
                      </label>
                      <select
                        value={editDeliveryStatus}
                        onChange={(e) =>
                          setEditDeliveryStatus(e.target.value as DeliveryStatus)
                        }
                        className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white font-medium"
                      >
                        <option value="pending_scan">Belum Di-Scan / Pending</option>
                        <option value="shipped">Dikirim (Belum Cair)</option>
                        <option value="delivered">Selesai (Uang Masuk)</option>
                        <option value="returned">Diretur (Pengembalian)</option>
                        <option value="cancelled">Dibatalkan</option>
                      </select>
                    </div>
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Nama Barang / Rincian SKU &amp; Qty
                    </label>
                    <textarea
                      rows={2}
                      value={editItemSummary}
                      onChange={(e) => setEditItemSummary(e.target.value)}
                      placeholder="Contoh: Barton- L/XL -Cream (x1); Pixel- L -Hitam (x2)"
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-700 mb-1">
                      Catatan Pesanan / Pembeli
                    </label>
                    <textarea
                      rows={3}
                      value={editOrderNote}
                      onChange={(e) => setEditOrderNote(e.target.value)}
                      placeholder="Contoh: Minta warna sesuai pesanan, jangan kirim random, tambah bubble wrap..."
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div className="p-3 rounded-xl bg-rose-50/70 border border-rose-200 space-y-2.5">
                    <label className="flex items-center gap-2 text-xs font-bold text-rose-900 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={editIsPinned}
                        onChange={(e) => {
                          setEditIsPinned(e.target.checked);
                          if (e.target.checked && !editIssueTag) {
                            setEditIssueTag('Pengembalian Bermasalah');
                          }
                        }}
                        className="rounded border-rose-300"
                      />
                      <Pin className="w-3.5 h-3.5 text-rose-600" />
                      Pin / Tandai Pesanan Bermasalah (selalu muncul di atas tabel)
                    </label>
                    <div>
                      <label className="block text-[11px] font-semibold text-rose-800 mb-1">
                        Kategori Masalah / Pengembalian
                      </label>
                      <select
                        value={editIssueTag}
                        onChange={(e) => {
                          setEditIssueTag(e.target.value);
                          if (e.target.value) setEditIsPinned(true);
                        }}
                        className="w-full px-3 py-1.5 rounded-xl border border-rose-200 text-xs bg-white"
                      >
                        <option value="">Normal (Tidak Bermasalah)</option>
                        {ISSUE_TAG_OPTIONS.map((opt) => (
                          <option key={opt} value={opt}>
                            {opt}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>

                <div className="flex justify-end gap-2 pt-2">
                  <button
                    type="button"
                    onClick={() => setEditingShipment(null)}
                    className="px-4 py-2 rounded-xl text-sm font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                  >
                    Batal
                  </button>
                  <button
                    type="submit"
                    disabled={savingEdit}
                    className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60"
                  >
                    {savingEdit ? 'Menyimpan...' : 'Simpan Rincian'}
                  </button>
                </div>
              </form>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: CEK KEDATANGAN RESI RETUR */}
      {tab === 'returns' && (
        <div className="space-y-6">
          {canWriteResi && (
            <div className="bg-white rounded-2xl p-5 border-2 border-emerald-200 shadow-xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                  <PackageCheck className="w-5 h-5 text-emerald-600" />
                  Scan Kedatangan Paket Retur di Gudang
                </h2>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setShowUploadReturns(!showUploadReturns);
                      setShowAddReturn(false);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    Upload Resi Retur Marketplace
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowAddReturn(!showAddReturn);
                      setShowUploadReturns(false);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Catat Retur Manual
                  </button>
                </div>
              </div>

              {showUploadReturns && (
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Upload Excel / CSV atau Paste Resi Retur dari Marketplace
                      </h3>
                      <p className="text-xs text-slate-500">
                        Impor daftar pengembalian dari Shopee / TikTok / Lazada — otomatis masuk daftar <strong>Belum Datang</strong> dan langsung sinkron saat paket fisik di-scan di gudang.
                      </p>
                    </div>
                    <select
                      value={uploadRetChannel}
                      onChange={(e) => setUploadRetChannel(e.target.value as Channel)}
                      className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs bg-white font-semibold"
                    >
                      <option value="shopee">Shopee</option>
                      <option value="tiktok">TikTok Shop</option>
                      <option value="lazada">Lazada</option>
                      <option value="reseller">Reseller</option>
                    </select>
                  </div>

                  <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                    <label className="flex flex-col items-center justify-center p-4 rounded-xl border-2 border-dashed border-slate-300 bg-white hover:bg-slate-50 cursor-pointer text-center">
                      <UploadCloud className="w-6 h-6 text-slate-500 mb-1" />
                      <span className="text-xs font-semibold text-slate-800">
                        {uploadRetFileName
                          ? `${uploadRetFileName} (${uploadRetRows.length} resi retur)`
                          : 'Klik untuk pilih file Excel / CSV Retur (.xlsx / .csv)'}
                      </span>
                      <span className="text-[11px] text-slate-400 mt-0.5">
                        Auto-deteksi kolom Resi Pengembalian, No. Pesanan, SKU &amp; Alasan
                      </span>
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleReturnFileSelect(f);
                        }}
                      />
                    </label>

                    <div>
                      <textarea
                        rows={4}
                        value={uploadRetPaste}
                        onChange={(e) => setUploadRetPaste(e.target.value)}
                        placeholder={
                          'Atau paste langsung resi retur (1 per baris / dari Excel):\nRESI_RETUR | ID_PESANAN | SKU | ALASAN\nContoh: SPXRET00112233 | 261203ABCD | BARTON-L/XL-CREAM | Salah ukuran'
                        }
                        className="w-full h-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono"
                      />
                    </div>
                  </div>

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-600">
                      Siap impor:{' '}
                      <strong>
                        {uploadRetRows.length +
                          (uploadRetPaste.trim()
                            ? parseBulkReturnPaste(uploadRetPaste).length
                            : 0)}{' '}
                        resi retur
                      </strong>
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShowUploadReturns(false);
                          setUploadRetRows([]);
                          setUploadRetPaste('');
                          setUploadRetFileName('');
                        }}
                        className="px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-slate-200 text-slate-600 hover:bg-slate-100"
                      >
                        Tutup
                      </button>
                      <button
                        type="button"
                        disabled={uploadingReturns}
                        onClick={handleImportReturnsSubmit}
                        className="px-4 py-2 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60"
                      >
                        {uploadingReturns
                          ? 'Mengimpor...'
                          : 'Import & Sinkronkan Retur'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              <form
                onSubmit={handleScanReturnArrival}
                className="flex flex-col sm:flex-row gap-3"
              >
                <input
                  required
                  value={returnScanNo}
                  onChange={(e) => setReturnScanNo(e.target.value)}
                  placeholder="Scan / ketik Resi Retur atau Resi Awal untuk tandai SUDAH DATANG..."
                  className="flex-1 px-3.5 py-2.5 rounded-xl border border-emerald-300 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-emerald-500"
                />
                <input
                  value={receivedBy}
                  onChange={(e) => setReceivedBy(e.target.value)}
                  placeholder="Penerima Gudang"
                  className="sm:w-44 px-3 py-2.5 rounded-xl border border-slate-200 text-sm"
                />
                <button
                  type="submit"
                  className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shrink-0"
                >
                  Tandai Sudah Datang
                </button>
              </form>

              {showAddReturn && (
                <form
                  onSubmit={handleCreateReturn}
                  className="pt-4 border-t border-slate-200 grid grid-cols-1 sm:grid-cols-4 gap-3"
                >
                  <input
                    required
                    value={newRetOrderNo}
                    onChange={(e) => setNewRetOrderNo(e.target.value)}
                    placeholder="No. Pesanan *"
                    className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                  <input
                    value={newRetTrack}
                    onChange={(e) => setNewRetTrack(e.target.value.toUpperCase())}
                    placeholder="No. Resi Retur"
                    className="px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono uppercase"
                  />
                  <input
                    value={newRetOrigTrack}
                    onChange={(e) =>
                      setNewRetOrigTrack(e.target.value.toUpperCase())
                    }
                    placeholder="Resi Awal (Pengiriman)"
                    className="px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono uppercase"
                  />
                  <select
                    value={newRetCourier}
                    onChange={(e) => setNewRetCourier(e.target.value)}
                    className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                  >
                    {COURIER_LIST.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                  <select
                    value={newRetChannel}
                    onChange={(e) => setNewRetChannel(e.target.value as Channel)}
                    className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                  >
                    <option value="shopee">Shopee</option>
                    <option value="tiktok">TikTok Shop</option>
                    <option value="lazada">Lazada</option>
                    <option value="reseller">Reseller</option>
                  </select>
                  <input
                    required
                    value={newRetSku}
                    onChange={(e) => setNewRetSku(e.target.value.toUpperCase())}
                    placeholder="SKU *"
                    className="px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono uppercase"
                  />
                  <input
                    type="number"
                    min={1}
                    value={newRetQty}
                    onChange={(e) => setNewRetQty(e.target.value)}
                    placeholder="Qty"
                    className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
                  />
                  <div className="flex gap-2">
                    <input
                      value={newRetReason}
                      onChange={(e) => setNewRetReason(e.target.value)}
                      placeholder="Alasan retur"
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                    <button
                      type="submit"
                      className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shrink-0"
                    >
                      Simpan
                    </button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* Filter & Tabel Retur */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Daftar Tracking Retur ({filteredReturns.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Baris merah menandakan retur belum datang &gt; 7 hari (segera
                  ajukan klaim/banding ke marketplace).
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={searchReturn}
                    onChange={(e) => setSearchReturn(e.target.value)}
                    placeholder="Cari resi / order / SKU..."
                    className="pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 text-sm w-48"
                  />
                </div>
                <select
                  value={filterArrival}
                  onChange={(e) => setFilterArrival(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="all">Semua Kedatangan</option>
                  <option value="belum_datang">Belum Datang</option>
                  <option value="sudah_datang">Sudah Datang</option>
                  <option value="tidak_datang_klaim">Tidak Datang / Klaim</option>
                </select>
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="all">Semua Validasi</option>
                  <option value="pending">Pending</option>
                  <option value="valid_restock">Valid Restock</option>
                  <option value="valid_damaged">Valid Rusak</option>
                  <option value="rejected">Ditolak</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">Resi Retur / Order</th>
                    <th className="px-4 py-3">SKU &amp; Qty</th>
                    <th className="px-4 py-3">Kedatangan Fisik</th>
                    <th className="px-4 py-3">Validasi</th>
                    <th className="px-4 py-3 text-right">Lacak &amp; Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredReturns.map((r) => {
                    const overdue = isOverdue7Days(r.created_at, r.arrival_status);
                    const trackNo = r.return_tracking_no || r.original_tracking_no;
                    return (
                      <tr
                        key={r.id}
                        className={
                          overdue
                            ? 'bg-rose-50/80 hover:bg-rose-100/70'
                            : 'hover:bg-slate-50'
                        }
                      >
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono text-xs font-bold text-slate-900">
                              {r.return_tracking_no || r.return_no}
                            </span>
                            {overdue && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-bold bg-rose-600 text-white">
                                <AlertTriangle className="w-3 h-3" />
                                &gt;7 HARI!
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 mt-0.5">
                            Order: {r.order_no} ({r.channel.toUpperCase()} •{' '}
                            {r.courier || '-'})
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-mono text-xs font-semibold">
                            {r.sku} ({r.qty} pcs)
                          </div>
                          <div className="text-xs text-slate-500">
                            {r.reason || '-'}
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                              r.arrival_status === 'sudah_datang'
                                ? 'bg-emerald-100 text-emerald-700'
                                : r.arrival_status === 'tidak_datang_klaim'
                                  ? 'bg-rose-100 text-rose-700'
                                  : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            {r.arrival_status === 'sudah_datang'
                              ? 'Sudah Datang'
                              : r.arrival_status === 'tidak_datang_klaim'
                                ? 'Klaim Hilang'
                                : 'Belum Datang'}
                          </span>
                          {r.arrived_at && (
                            <div className="text-[11px] text-slate-500 mt-1">
                              {formatTanggalID(r.arrived_at)} ({r.received_by})
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                              r.status === 'valid_restock'
                                ? 'bg-emerald-100 text-emerald-700'
                                : r.status === 'pending'
                                  ? 'bg-slate-100 text-slate-700'
                                  : 'bg-rose-100 text-rose-700'
                            }`}
                          >
                            {r.status}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right space-x-1 whitespace-nowrap">
                          {trackNo && (
                            <a
                              href={getCourierTrackingUrl(
                                r.courier || 'Lainnya',
                                trackNo
                              )}
                              target="_blank"
                              rel="noreferrer"
                              className="inline-flex items-center gap-1 px-2 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                            >
                              Lacak
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                          {canWriteResi && r.arrival_status === 'belum_datang' && (
                            <>
                              <button
                                onClick={() =>
                                  handleQuickAction(r.id, {
                                    arrival_status: 'sudah_datang',
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-sky-600 text-white hover:bg-sky-700"
                              >
                                Tandai Datang
                              </button>
                              <button
                                onClick={() =>
                                  handleQuickAction(r.id, {
                                    arrival_status: 'tidak_datang_klaim',
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700"
                              >
                                Klaim
                              </button>
                            </>
                          )}
                          {canWriteResi && r.status === 'pending' && (
                            <>
                              <button
                                onClick={() =>
                                  handleQuickAction(r.id, {
                                    status: 'valid_restock',
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700"
                              >
                                Valid &amp; Restock
                              </button>
                              <button
                                onClick={() =>
                                  handleQuickAction(r.id, {
                                    status: 'valid_damaged',
                                  })
                                }
                                className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-500 text-white hover:bg-amber-600"
                              >
                                Rusak
                              </button>
                            </>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
