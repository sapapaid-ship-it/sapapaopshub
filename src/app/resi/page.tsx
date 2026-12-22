'use client';

import { useEffect, useRef, useState } from 'react';
import Link from 'next/link';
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
  Trash2,
  ShieldCheck,
  ShoppingBag,
} from 'lucide-react';
import { formatRupiah, formatTanggalID } from '@/lib/format';
import {
  COURIER_LIST,
  detectCourier,
  getCourierTrackingUrl,
} from '@/lib/courier-detector';
import type {
  ParsedReturnRow,
  ParseReturnResult,
} from '@/lib/marketplace-parser';
import {
  fetchSessionMe,
  getClientCache,
  setClientCache,
} from '@/lib/client-cache';
import TablePagination from '@/components/TablePagination';
import PaketHarianRekapPanel from '@/components/sheets/PaketHarianRekapPanel';
import ReturanValidPanel from '@/components/sheets/ReturanValidPanel';
import StasiunScannerKantor from '@/components/sheets/StasiunScannerKantor';
import WarehouseScannerHub, {
  HubSection,
} from '@/components/resi/WarehouseScannerHub';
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
  unmatched_no_order: number;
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

function isMarketplaceClaimedDelivered(r: ReturnRow): boolean {
  if (r.arrival_status !== 'belum_datang') return false;
  const st = (r.marketplace_status || '').toLowerCase();
  return (
    st.includes('selesai dikirim ke penjual') ||
    st.includes('pengiriman pengembalian barang selesai') ||
    st === 'completed'
  );
}

function isMarketplaceLostOrDamaged(r: ReturnRow): boolean {
  const st = (r.marketplace_status || '').toLowerCase();
  return st.includes('hilang') || st.includes('rusak');
}

interface ReturnScanLogItem {
  id: string;
  tracking_no: string;
  courier: string;
  status: 'matched' | 'recorded_unmatched' | 'duplicate' | 'error';
  message: string;
  time: string;
}

export default function ResiPage() {
  type ResiTab =
    | 'outbound'
    | 'batal_telat'
    | 'validasi'
    | 'scanner'
    | 'shipments'
    | 'returns'
    | 'paket_harian'
    | 'returan_valid';

  const [tab, setTab] = useState<ResiTab>('outbound');
  const [hubSummary, setHubSummary] = useState<{
    outbound_today: number;
    late_cancel_count: number;
    red_validation_count: number;
    green_today_count: number;
  } | null>(null);

  const selectTab = (next: ResiTab) => {
    setTab(next);
    setFeedback(null);
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      url.searchParams.set('tab', next);
      window.history.replaceState({}, '', url.toString());
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return;
    const raw = new URLSearchParams(window.location.search).get('tab');
    const validTabs: ResiTab[] = [
      'outbound',
      'batal_telat',
      'validasi',
      'scanner',
      'shipments',
      'returns',
      'paket_harian',
      'returan_valid',
    ];
    if (raw && validTabs.includes(raw as ResiTab)) {
      setTab(raw as ResiTab);
    }
  }, []);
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
  const [bulkText, setBulkText] = useState('');
  const [scanChannel, setScanChannel] = useState<Channel>('shopee');
  const [overrideCourier, setOverrideCourier] = useState<string>('auto');
  const [scannedBy, setScannedBy] = useState('Admin Packing');
  const [scanLogs, setScanLogs] = useState<ScanLogItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);
  const [bulkProgressText, setBulkProgressText] = useState('');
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
  const [onlyUnmatchedOrder, setOnlyUnmatchedOrder] = useState(false);
  const [searchShipment, setSearchShipment] = useState('');

  // Scan Kedatangan Retur & Upload Retur Marketplace (Mingguan vs Scan Harian Kantor)
  const returnScanInputRef = useRef<HTMLInputElement>(null);
  const [returnScanMode, setReturnScanMode] = useState<'single' | 'bulk'>('single');
  const [returnScanNo, setReturnScanNo] = useState('');
  const [returnBulkScanText, setReturnBulkScanText] = useState('');
  const [scanningReturn, setScanningReturn] = useState(false);
  const [returnScanLogs, setReturnScanLogs] = useState<ReturnScanLogItem[]>([]);
  const [receivedBy, setReceivedBy] = useState('Admin Gudang');
  const [showAddReturn, setShowAddReturn] = useState(false);
  const [showUploadReturns, setShowUploadReturns] = useState(false);
  const [uploadRetChannel, setUploadRetChannel] = useState<Channel>('shopee');
  const [uploadRetFileName, setUploadRetFileName] = useState('');
  const [uploadRetMeta, setUploadRetMeta] = useState<Omit<ParseReturnResult, 'rows'> | null>(null);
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
  const [filterReturnKind, setFilterReturnKind] = useState<string>('all');
  const [filterReturnChannel, setFilterReturnChannel] = useState<string>('all');
  const [onlyDiscrepancy, setOnlyDiscrepancy] = useState(false);
  const [searchReturn, setSearchReturn] = useState('');
  const [shipPage, setShipPage] = useState(1);
  const [shipPageSize, setShipPageSize] = useState(50);
  const [retPage, setRetPage] = useState(1);
  const [retPageSize, setRetPageSize] = useState(50);
  const [userPerms, setUserPerms] = useState<string[]>([]);
  const [bulkReport, setBulkReport] = useState<BulkValidationReport | null>(null);

  // Fitur Koreksi & Hapus Resi / Pesanan (Khusus Owner)
  const [selectedShipIds, setSelectedShipIds] = useState<Set<string>>(new Set());
  const [correctChannel, setCorrectChannel] = useState<'' | Channel>('');
  const [correctStore, setCorrectStore] = useState<string>('');
  const [correctingBulk, setCorrectingBulk] = useState(false);
  const [deleteModal, setDeleteModal] = useState<{
    ids: string[];
    label: string;
    hasOrdersCount: number;
  } | null>(null);
  const [deleteAlsoOrder, setDeleteAlsoOrder] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [deletingResi, setDeletingResi] = useState(false);

  const isOwner = role === 'owner';
  // Selaraskan dengan RBAC server: admin_cs & admin_keuangan hanya read-only di /resi
  const canWriteResi =
    role === 'owner' ||
    role === 'admin_gudang' ||
    (role !== 'admin_cs' && role !== 'admin_keuangan' && userPerms.includes('resi'));
  const liveDetectedCourier =
    overrideCourier !== 'auto'
      ? overrideCourier
      : detectCourier(scanTracking);

  async function loadResi(useCache = false) {
    if (useCache) {
      const cached = getClientCache<{
        is_demo?: boolean;
        shipments?: ShipmentRow[];
        returns?: ReturnRow[];
        summary?: ResiSummary | null;
      }>('resi:data', 90_000);
      if (cached) {
        setIsDemo(Boolean(cached.is_demo));
        setShipments(cached.shipments ?? []);
        setReturns(cached.returns ?? []);
        setSummary(cached.summary ?? null);
      }
    }

    try {
      const [res, meUser] = await Promise.all([
        fetch('/api/resi', { cache: 'no-store' }),
        fetchSessionMe(),
      ]);
      if (meUser) {
        setRole(meUser.role);
        setUserPerms(Array.isArray(meUser.permissions) ? meUser.permissions : []);
        setScannedBy(meUser.full_name || 'Admin Packing');
        setReceivedBy(meUser.full_name || 'Admin Gudang');
      }
      const json = await res.json();
      if (json.ok) {
        setIsDemo(Boolean(json.is_demo));
        setShipments(json.shipments ?? []);
        setReturns(json.returns ?? []);
        setSummary(json.summary ?? null);
        setClientCache('resi:data', json);
      }
    } catch (err) {
      console.error(err);
    }
  }

  useEffect(() => {
    loadResi(true);
    // Auto-sync posisi paket & deteksi batal di background setelah halaman tampil
    // (dibatasi cooldown 5 menit per sesi agar tidak membebani navigasi antar halaman)
    const SYNC_KEY = 'sapapa_last_auto_track_sync';
    const lastSync = Number(sessionStorage.getItem(SYNC_KEY) || '0');
    if (Date.now() - lastSync < 5 * 60_000) return;

    const timer = window.setTimeout(() => {
      sessionStorage.setItem(SYNC_KEY, String(Date.now()));
      fetch('/api/resi/sync-tracking', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ auto: true }),
      })
        .then((r) => r.json())
        .then((json) => {
          if (
            json?.ok &&
            Array.isArray(json.cancelled_trackings) &&
            json.cancelled_trackings.length > 0
          ) {
            setCancelledAlertResi(json.cancelled_trackings.slice(0, 3).join(', '));
            playBeep('cancelled', true);
          }
          if (json?.ok && json?.updated_count > 0) {
            loadResi();
          }
        })
        .catch(() => {});
    }, 2500);
    return () => window.clearTimeout(timer);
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
      return true;
    }

    // Auto-chunk batch besar (400 resi per request) agar 900–3.000 resi anti-timeout & 0 resi terlewat!
    const CHUNK_SIZE = 400;
    const totalChunks = Math.ceil(trackingNos.length / CHUNK_SIZE);
    const allResults: Array<{
      tracking_no: string;
      courier: string;
      kind: 'retur_datang' | 'terkirim' | 'batal' | 'bermasalah';
      status: 'success' | 'duplicate' | 'cancelled' | 'warning' | 'error';
      message: string;
      issue_tag?: string | null;
    }> = [];
    let aggValidSaved = 0;
    let aggSyncedFromPending = 0;
    let aggUnmatchedNoOrder = 0;
    let aggReturDatang = 0;
    let aggProblemCount = 0;
    let aggDuplicateCount = 0;

    try {
      for (let c = 0; c < totalChunks; c++) {
        const start = c * CHUNK_SIZE;
        const chunkNos = trackingNos.slice(start, start + CHUNK_SIZE);
        const chunkEntries = structuredEntries
          ? structuredEntries.slice(start, start + CHUNK_SIZE)
          : undefined;
        if (totalChunks > 1) {
          setBulkProgressText(
            `Memvalidasi batch ${c + 1}/${totalChunks} (${Math.min(start + chunkNos.length, trackingNos.length)}/${trackingNos.length} resi)…`
          );
        }
        const res = await fetch('/api/resi', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            action: 'rapid_scan',
            tracking_nos: chunkNos,
            entries: chunkEntries,
            scan_intent: scanIntent,
            channel: scanChannel,
            courier: overrideCourier,
            scanned_by: scannedBy,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          playBeep('error', soundEnabled);
          setFeedback({
            type: 'error',
            text: String(
              json.error ||
                `Gagal memproses batch ${c + 1}/${totalChunks} (HTTP ${res.status}).`
            ),
          });
          if (allResults.length > 0) loadResi();
          return false;
        }
        const chunkRes = (json.results ?? []) as typeof allResults;
        allResults.push(...chunkRes);
        const vs = json.validation_summary as
          | {
              valid_saved?: number;
              synced_from_pending?: number;
              unmatched_no_order?: number;
              retur_datang?: number;
              problem_count?: number;
              duplicate_count?: number;
            }
          | undefined;
        aggValidSaved += vs?.valid_saved ?? chunkRes.filter((r) => r.status === 'success').length;
        aggSyncedFromPending += vs?.synced_from_pending ?? 0;
        aggUnmatchedNoOrder += vs?.unmatched_no_order ?? 0;
        aggReturDatang += vs?.retur_datang ?? 0;
        aggProblemCount += vs?.problem_count ?? 0;
        aggDuplicateCount += vs?.duplicate_count ?? 0;
      }
    } catch {
      playBeep('error', soundEnabled);
      setFeedback({
        type: 'error',
        text: 'Gagal menghubungi server scan resi. Daftar resi Anda tidak dihapus — silakan coba lagi.',
      });
      if (allResults.length > 0) loadResi();
      return false;
    } finally {
      setBulkProgressText('');
    }

    const results = allResults;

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
      setBulkReport({
        total: results.length,
        valid_saved: aggValidSaved,
        synced_from_pending: aggSyncedFromPending,
        unmatched_no_order: aggUnmatchedNoOrder,
        retur_datang: aggReturDatang,
        problem_count: aggProblemCount || problemItems.length,
        duplicate_count: aggDuplicateCount || dupItems.length,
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

    const syncedCount = aggSyncedFromPending;
    const unmatchedCount = aggUnmatchedNoOrder;

    if (problemItems.length > 0 || dupItems.length > 0) {
      setFeedback({
        type: okCount > 0 ? 'info' : 'error',
        text:
          results.length === 1
            ? results[0].message
            : `Validasi selesai: ${syncedCount} cocok Data Pesanan${unmatchedCount > 0 ? `, ${unmatchedCount} tersimpan (tunggu upload pesanan)` : ''}, ${problemItems.length} bermasalah/batal (pin), ${dupItems.length} duplikat.`,
      });
    } else {
      setFeedback({
        type: 'success',
        text:
          results.length === 1
            ? results[0].message
            : `Semua ${okCount} resi selesai divalidasi (${syncedCount} cocok Data Pesanan${unmatchedCount > 0 ? `, ${unmatchedCount} tunggu upload pesanan` : ''})!`,
      });
    }
    loadResi();
    return true;
  }

  async function handleBulkFileImport(file: File) {
    setFeedback(null);
    try {
      if (file.name.toLowerCase().endsWith('.txt') || file.name.toLowerCase().endsWith('.csv')) {
        const text = await file.text();
        const cleanedLines = text
          .split(/\r?\n/)
          .map((l) => l.split(/[,;\t|]/)[0].replace(/^["']|["']$/g, '').trim())
          .filter((v, idx) => {
            if (!v) return false;
            if (idx === 0 && /^(no\.?\s*resi|resi|tracking|awb|waybill)$/i.test(v)) return false;
            return true;
          });
        setBulkText((prev) =>
          prev.trim()
            ? `${prev.trim()}\n${cleanedLines.join('\n')}`
            : cleanedLines.join('\n')
        );
        setFeedback({
          type: 'info',
          text: `Berhasil memuat ${cleanedLines.length} nomor resi dari "${file.name}". Klik "Validasi & Simpan Resi" untuk mencocokkan dengan Data Pesanan.`,
        });
        return;
      }
      const [ab, XLSX] = await Promise.all([file.arrayBuffer(), import('xlsx')]);
      const wb = XLSX.read(ab, { type: 'array' });
      const ws = wb.Sheets[wb.SheetNames[0]];
      // Perbaiki !ref worksheet bila file Excel marketplace punya metadata range terpotong
      let maxR = 0;
      let maxC = 0;
      for (const k of Object.keys(ws)) {
        if (k.startsWith('!')) continue;
        const pos = XLSX.utils.decode_cell(k);
        if (pos.r > maxR) maxR = pos.r;
        if (pos.c > maxC) maxC = pos.c;
      }
      if (maxR > 0 || maxC > 0) {
        ws['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: 0 }, e: { r: maxR, c: maxC } });
      }
      const rows = XLSX.utils.sheet_to_json<unknown[]>(ws, {
        header: 1,
        defval: '',
        raw: true,
      });
      if (rows.length === 0) return;

      const headerRow = rows[0].map((c) => String(c ?? '').trim().toLowerCase());
      const resiCol = headerRow.findIndex((h) =>
        /resi|tracking|awb|waybill|no\.?\s*pengiriman/.test(h)
      );

      const startIdx = resiCol >= 0 ? 1 : 0;
      const targetCol = resiCol >= 0 ? resiCol : 0;
      const extractedLines: string[] = [];

      for (let i = startIdx; i < rows.length; i++) {
        const r = rows[i];
        const rawCell = r[targetCol];
        let tn = '';
        if (typeof rawCell === 'number' && Number.isFinite(rawCell)) {
          tn = Math.round(rawCell).toFixed(0);
        } else {
          tn = String(rawCell ?? '').trim().toUpperCase();
        }
        if (!tn) continue;
        extractedLines.push(tn);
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
        text: `Berhasil memuat ${extractedLines.length} nomor resi dari "${file.name}". Klik "Validasi & Simpan Resi" untuk mencocokkan dengan Data Pesanan.`,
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
    const tn = scanTracking.trim().toUpperCase();
    if (!tn) return;
    setScanTracking('');
    await processRapidBatch([tn], [{ tracking_no: tn }]);
    scanInputRef.current?.focus();
  }

  async function handleBulkSubmit(e: React.FormEvent) {
    e.preventDefault();
    const rawLines = bulkText
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter(Boolean);

    const trackingList: string[] = [];
    const seen = new Set<string>();

    for (const line of rawLines) {
      // Ambil nomor resi saja (tanpa nama barang / ID pesanan — divalidasi otomatis dari Data Pesanan)
      const tokens = line.includes('\t') || line.includes('|')
        ? [line.split(/\t|\|/)[0]]
        : line.split(/[,;\s]+/);
      for (const part of tokens) {
        const tn = part.replace(/^["']|["']$/g, '').trim().toUpperCase();
        if (!tn || seen.has(tn)) continue;
        seen.add(tn);
        trackingList.push(tn);
      }
    }

    if (trackingList.length === 0) return;
    if (trackingList.length > 3000) {
      setFeedback({
        type: 'error',
        text: `Maksimal 3.000 resi per sekali proses (saat ini ${trackingList.length} resi unik).`,
      });
      return;
    }
    setBulkSubmitting(true);
    try {
      const ok = await processRapidBatch(
        trackingList,
        trackingList.map((tracking_no) => ({ tracking_no }))
      );
      if (ok) {
        setBulkText('');
      }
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

    try {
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
      if (!res.ok || !json.ok) {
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
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menghubungi server saat memperbarui pin.' });
      loadResi();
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

  async function handleExportShipmentsExcel() {
    const XLSX = await import('xlsx');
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

  async function processOfficeReturnScan(trackingNos: string[]) {
    const cleanList = Array.from(
      new Set(
        trackingNos
          .map((t) => t.trim().toUpperCase())
          .filter(Boolean)
      )
    );
    if (cleanList.length === 0) return;

    setScanningReturn(true);
    setFeedback(null);
    const nowTime = new Date().toLocaleTimeString('id-ID');

    try {
      if (isDemo) {
        const logs: ReturnScanLogItem[] = [];
        let hasDup = false;
        const nowIso = new Date().toISOString();
        const newlyAdded: ReturnRow[] = [];

        setReturns((prev) => {
          const next = [...prev];
          for (const tn of cleanList) {
            const idx = next.findIndex(
              (r) =>
                (r.return_tracking_no ?? '').toUpperCase() === tn ||
                (r.original_tracking_no ?? '').toUpperCase() === tn
            );
            if (idx >= 0) {
              const cur = next[idx];
              if (cur.arrival_status === 'sudah_datang' && cur.office_scanned !== false) {
                hasDup = true;
                logs.push({
                  id: `${Date.now()}-${Math.random()}`,
                  tracking_no: tn,
                  courier: cur.courier || detectCourier(tn),
                  status: 'duplicate',
                  message: `DUPLIKAT SCAN! Resi ${tn} sudah pernah discan di kantor.`,
                  time: nowTime,
                });
              } else {
                next[idx] = {
                  ...cur,
                  arrival_status: 'sudah_datang',
                  arrived_at: nowIso,
                  received_by: receivedBy,
                  office_scanned: true,
                  office_scanned_at: nowIso,
                };
                logs.push({
                  id: `${Date.now()}-${Math.random()}`,
                  tracking_no: tn,
                  courier: cur.courier || detectCourier(tn),
                  status: 'matched',
                  message: `VALID SCAN KANTOR! ${tn} (Order ${cur.order_no}) diterima.`,
                  time: nowTime,
                });
              }
            } else {
              const addedRow: ReturnRow = {
                id: `ret-scan-${Date.now()}-${Math.random()}`,
                return_no: `RET-SCAN-${tn.slice(-6)}`,
                order_no: `SCAN-${tn.slice(-8)}`,
                channel: uploadRetChannel,
                variant_id: null,
                sku: 'MENUNGGU-DATA-MP',
                qty: 1,
                reason: 'Scan fisik harian kantor (menunggu data mingguan marketplace)',
                status: 'pending',
                refund_amount: 0,
                validated_by: null,
                validated_at: null,
                notes: 'Scan kantor sebelum file mingguan diupload',
                return_tracking_no: tn,
                original_tracking_no: null,
                courier: detectCourier(tn),
                arrival_status: 'sudah_datang',
                arrived_at: nowIso,
                received_by: receivedBy,
                return_kind: 'unmatched_scan',
                marketplace_status: 'Menunggu Upload Mingguan Marketplace',
                office_scanned: true,
                office_scanned_at: nowIso,
                source_format: 'office_daily_scan',
                created_at: nowIso,
              };
              newlyAdded.push(addedRow);
              logs.push({
                id: `${Date.now()}-${Math.random()}`,
                tracking_no: tn,
                courier: detectCourier(tn),
                status: 'recorded_unmatched',
                message: `TERCATAT SCAN KANTOR! Resi ${tn} disimpan tunggu file mingguan.`,
                time: nowTime,
              });
            }
          }
          return [...newlyAdded, ...next];
        });

        setReturnScanLogs((prev) => [...logs, ...prev].slice(0, 60));
        playBeep(hasDup ? 'duplicate' : 'retur', soundEnabled);
        setFeedback({
          type: hasDup ? 'error' : 'success',
          text:
            logs.length === 1
              ? logs[0].message
              : `Mode Demo: ${logs.length} resi retur selesai discan harian di kantor.`,
        });
        return;
      }

      const res = await fetch('/api/resi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'scan_return_arrival',
          tracking_nos: cleanList,
          received_by: receivedBy,
          channel: uploadRetChannel,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        playBeep('error', soundEnabled);
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal memproses scan kedatangan retur.',
        });
        return false;
      }

      const apiResults = Array.isArray(json.results)
        ? (json.results as Array<{
            tracking_no: string;
            courier: string;
            status: 'matched' | 'recorded_unmatched' | 'duplicate' | 'error';
            message: string;
          }>)
        : [];

      const newLogs: ReturnScanLogItem[] = apiResults.map((r) => ({
        id: `${Date.now()}-${Math.random()}`,
        tracking_no: r.tracking_no,
        courier: r.courier,
        status: r.status,
        message: r.message,
        time: nowTime,
      }));
      setReturnScanLogs((prev) => [...newLogs, ...prev].slice(0, 80));

      const hasError = apiResults.some((r) => r.status === 'error');
      const hasDup = apiResults.some((r) => r.status === 'duplicate');
      if (hasError) {
        playBeep('error', soundEnabled);
      } else if (hasDup && apiResults.length === 1) {
        playBeep('duplicate', soundEnabled);
      } else {
        playBeep('retur', soundEnabled);
      }

      setFeedback({
        type: hasError || (hasDup && apiResults.length === 1) ? 'error' : 'success',
        text: json.message || 'Scan kedatangan retur berhasil diproses.',
      });
      loadResi();
      return true;
    } catch {
      playBeep('error', soundEnabled);
      setFeedback({ type: 'error', text: 'Gagal menghubungi server scan retur.' });
      return false;
    } finally {
      setScanningReturn(false);
    }
  }

  async function handleScanReturnArrival(e: React.FormEvent) {
    e.preventDefault();
    const tracking = returnScanNo.trim().toUpperCase();
    if (!tracking) return;
    setReturnScanNo('');
    await processOfficeReturnScan([tracking]);
    returnScanInputRef.current?.focus();
  }

  async function handleBulkReturnScan(e: React.FormEvent) {
    e.preventDefault();
    const list = returnBulkScanText
      .split(/[\r\n,;\t|]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean);
    if (list.length === 0) return;
    const ok = await processOfficeReturnScan(list);
    if (ok) {
      setReturnBulkScanText('');
    }
  }

  async function handleReturnFileSelect(file: File) {
    setFeedback(null);
    setUploadRetFileName(file.name);
    try {
      const [buffer, { parseMarketplaceReturnsFile }] = await Promise.all([
        file.arrayBuffer(),
        import('@/lib/marketplace-parser'),
      ]);
      const parsed = parseMarketplaceReturnsFile(buffer, uploadRetChannel);
      if (parsed.detectedChannel !== 'unknown') {
        setUploadRetChannel(parsed.detectedChannel);
      }
      setUploadRetMeta({
        detectedChannel: parsed.detectedChannel,
        detectedFormat: parsed.detectedFormat,
        formatLabel: parsed.formatLabel,
        totalRawRows: parsed.totalRawRows,
        groupedParcels: parsed.groupedParcels,
        skippedNonPhysical: parsed.skippedNonPhysical,
        skippedNoTracking: parsed.skippedNoTracking,
      });
      setUploadRetRows(parsed.rows);
      if (parsed.rows.length === 0) {
        setFeedback({
          type: 'error',
          text: 'Tidak ditemukan resi retur/gagal kirim fisik pada file tersebut. Pastikan file berasal dari Shopee atau TikTok Shop.',
        });
      }
    } catch {
      setUploadRetMeta(null);
      setUploadRetRows([]);
      setFeedback({
        type: 'error',
        text: `Gagal membaca file "${file.name}". Pastikan format .xlsx / .xls / .csv valid.`,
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
        return_kind: 'customer_return',
        source_format: 'manual',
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
        text: 'Upload file Excel/CSV retur/failed delivery atau tempel daftar resi terlebih dahulu.',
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
          item_summary: r.item_summary || null,
          qty: r.qty,
          reason: r.reason || null,
          status: 'pending',
          refund_amount: r.refund_amount,
          compensation_amount: r.compensation_amount || 0,
          validated_by: null,
          validated_at: null,
          notes: 'Mode Demo: Data mingguan marketplace (menunggu scan fisik kantor)',
          original_tracking_no: r.original_tracking_no || null,
          return_tracking_no: r.return_tracking_no,
          courier: r.courier || detectCourier(r.return_tracking_no),
          arrival_status: 'belum_datang',
          office_scanned: false,
          return_kind: r.return_kind,
          source_format: r.source_format,
          marketplace_return_no: r.marketplace_return_no || null,
          marketplace_status: r.marketplace_status || null,
          marketplace_sub_status: r.marketplace_sub_status || null,
          buyer_username: r.buyer_username || null,
          created_at: new Date().toISOString(),
        }));
        setReturns((prev) => [...added, ...prev]);
        setFeedback({
          type: 'success',
          text: `Mode Demo: ${added.length} paket dari data mingguan marketplace masuk daftar Belum Datang (wajib scan fisik kantor untuk status Diterima).`,
        });
        setUploadRetRows([]);
        setUploadRetMeta(null);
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
        setUploadRetMeta(null);
        setUploadRetPaste('');
        setUploadRetFileName('');
        setShowUploadReturns(false);
        loadResi();
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal mengimpor data mingguan marketplace.',
        });
      }
    } finally {
      setUploadingReturns(false);
    }
  }

  async function handleExportReturnsExcel() {
    const XLSX = await import('xlsx');
    const rows = filteredReturns.map((r) => ({
      'Jenis':
        r.return_kind === 'failed_delivery'
          ? 'Pengiriman Gagal (RTS)'
          : r.return_kind === 'unmatched_scan'
            ? 'Scan Kantor (Tunggu Upload MP)'
            : 'Pengembalian Pembeli',
      'Channel': r.channel.toUpperCase(),
      'Resi Retur / RTS': r.return_tracking_no || '-',
      'Resi Pengiriman Awal': r.original_tracking_no || '-',
      'No. Pesanan': r.order_no,
      'No. Pengembalian MP': r.marketplace_return_no || '-',
      'Kurir': r.courier || '-',
      'SKU': r.sku,
      'Rincian Barang': r.item_summary || r.sku,
      'Qty': r.qty,
      'Alasan': r.reason || '-',
      'Nilai Refund': Number(r.refund_amount || 0),
      'Kompensasi': Number(r.compensation_amount || 0),
      'Status Marketplace': r.marketplace_status || '-',
      'Sub-Status Marketplace': r.marketplace_sub_status || '-',
      'Validasi Scan Kantor':
        r.arrival_status === 'sudah_datang' && r.office_scanned !== false
          ? 'SUDAH SCAN FISIK KANTOR'
          : r.arrival_status === 'tidak_datang_klaim'
            ? 'KLAIM HILANG / BANDING'
            : 'BELUM SCAN FISIK KANTOR',
      'Selisih Klaim (MP Selesai tapi Belum Scan)': isMarketplaceClaimedDelivered(r)
        ? 'YA - AJUKAN KLAIM'
        : 'TIDAK',
      'Waktu Scan Kantor': r.office_scanned_at || r.arrived_at || '-',
      'Penerima Kantor': r.received_by || '-',
      'Approval Kondisi': r.status,
    }));
    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Tracking Retur & Failed');
    XLSX.writeFile(
      wb,
      `SAPAPA-Retur-Failed-${new Date().toISOString().slice(0, 10)}.xlsx`
    );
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

  async function handleOwnerBulkCorrect() {
    if (!isOwner || selectedShipIds.size === 0) return;
    if (!correctChannel && !correctStore.trim()) {
      setFeedback({
        type: 'error',
        text: 'Pilih Channel baru atau isi Nama Toko baru sebelum klik Terapkan Koreksi.',
      });
      return;
    }
    setCorrectingBulk(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/resi', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'bulk_correct',
          shipment_ids: Array.from(selectedShipIds),
          channel: correctChannel || undefined,
          store_name: correctStore.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setSelectedShipIds(new Set());
        setCorrectChannel('');
        setCorrectStore('');
        loadResi();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal mengoreksi data resi.' });
      }
    } finally {
      setCorrectingBulk(false);
    }
  }

  async function handleOwnerConfirmDelete(e: React.FormEvent) {
    e.preventDefault();
    if (!isOwner || !deleteModal || deleteModal.ids.length === 0 || deletingResi) return;
    setDeletingResi(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/resi', {
        method: 'DELETE',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shipment_ids: deleteModal.ids,
          delete_order: deleteAlsoOrder,
          reason: deleteReason.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setDeleteModal(null);
        setDeleteReason('');
        setDeleteAlsoOrder(false);
        setSelectedShipIds((prev) => {
          const next = new Set(prev);
          for (const id of deleteModal.ids) next.delete(id);
          return next;
        });
        loadResi();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menghapus resi/pesanan.' });
      }
    } finally {
      setDeletingResi(false);
    }
  }

  async function handleOwnerDeleteReturn(r: ReturnRow) {
    if (!isOwner) return;
    if (!confirm(`Koreksi Owner: Hapus data retur ${r.return_tracking_no || r.return_no}?`)) {
      return;
    }
    const res = await fetch('/api/resi', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ return_id: r.id }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      loadResi();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal menghapus retur.' });
    }
  }

  const pinnedCount = shipments.filter((s) => s.is_pinned).length;
  const pendingScanCount = shipments.filter(
    (s) => s.delivery_status === 'pending_scan'
  ).length;
  const unmatchedOrderCount = shipments.filter(
    (s) => s.delivery_status !== 'pending_scan' && !(s.order_no || '').trim()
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
      onlyPinned ||
      onlyUnmatchedOrder
  );

  const filteredShipments = shipments.filter((s) => {
    if (onlyPinned && !s.is_pinned) return false;
    if (
      onlyUnmatchedOrder &&
      (s.delivery_status === 'pending_scan' || Boolean((s.order_no || '').trim()))
    ) {
      return false;
    }
    if (filterDate) {
      // Konversi timestamp UTC shipped_at ke tanggal WIB (+7 jam) agar scan jam 00:00–06:59 WIB tetap masuk tanggal WIB hari itu!
      const dt = new Date(s.shipped_at);
      const shippedDateWib = Number.isNaN(dt.getTime())
        ? String(s.shipped_at || '').slice(0, 10)
        : new Date(dt.getTime() + 7 * 60 * 60 * 1000).toISOString().slice(0, 10);
      if (shippedDateWib !== filterDate) return false;
    }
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

  const discrepancyCount = returns.filter((r) => isMarketplaceClaimedDelivered(r)).length;
  const unmatchedOfficeScanCount = returns.filter(
    (r) => r.return_kind === 'unmatched_scan'
  ).length;
  const belumScanKantorCount = returns.filter(
    (r) => r.arrival_status === 'belum_datang'
  ).length;
  const siapValidasiCount = returns.filter(
    (r) =>
      r.arrival_status === 'sudah_datang' &&
      r.office_scanned !== false &&
      r.status === 'pending'
  ).length;

  const filteredReturns = returns.filter((r) => {
    if (onlyDiscrepancy && !isMarketplaceClaimedDelivered(r)) return false;
    if (filterArrival !== 'all' && r.arrival_status !== filterArrival) return false;
    if (filterStatus !== 'all' && r.status !== filterStatus) return false;
    if (filterReturnChannel !== 'all' && r.channel !== filterReturnChannel) return false;
    if (filterReturnKind !== 'all') {
      const kind = r.return_kind || 'customer_return';
      if (kind !== filterReturnKind) return false;
    }
    if (searchReturn) {
      const q = searchReturn.toLowerCase();
      return (
        (r.return_tracking_no ?? '').toLowerCase().includes(q) ||
        (r.original_tracking_no ?? '').toLowerCase().includes(q) ||
        (r.marketplace_return_no ?? '').toLowerCase().includes(q) ||
        r.order_no.toLowerCase().includes(q) ||
        r.sku.toLowerCase().includes(q) ||
        (r.item_summary ?? '').toLowerCase().includes(q) ||
        (r.buyer_username ?? '').toLowerCase().includes(q) ||
        (r.marketplace_status ?? '').toLowerCase().includes(q)
      );
    }
    return true;
  });

  const courierEntries = Object.entries(summary?.resi_per_kurir ?? {});

  return (
    <div className="space-y-6">
      <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-900 text-white text-[11px] font-bold mb-1.5">
            <ScanBarcode className="w-3.5 h-3.5 text-emerald-400" />
            Stasiun Gudang · Terpisah &amp; 100% Terintegrasi dengan Pesanan
          </div>
          <h1 className="text-2xl font-bold text-slate-900 tracking-tight">
            Resi &amp; Scanner Gudang (Outbound, Batal Telat &amp; Validasi Retur)
          </h1>
          <p className="text-sm text-slate-500">
            Scan paket keluar dengan deteksi batal live, radar gagal scan kurir, dan validasi kedatangan retur/batal <strong>Merah → Hijau</strong> otomatis.{isDemo && ' (Mode Demo)'}
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          <Link
            href="/pesanan"
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs transition-colors"
          >
            <ShoppingBag className="w-4 h-4" />
            Daftar Pesanan &amp; Print Resi Urut SKU
          </Link>
          {canWriteResi && (
            <button
              onClick={handleSyncTracking}
              disabled={syncing}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs sm:text-sm font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-xs"
            >
              <RefreshCw className={`w-4 h-4 ${syncing ? 'animate-spin' : ''}`} />
              Sync Status Kurir
            </button>
          )}
        </div>
      </div>

      {/* Tabs Alur Kerja Gudang Utama + Rekap */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <button
          onClick={() => selectTab('outbound')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all ${
            tab === 'outbound'
              ? 'bg-slate-900 text-white shadow-sm'
              : 'bg-white text-slate-700 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <ScanBarcode className="w-4 h-4 text-emerald-400" />
          <span>1. Scan Resi Terkirim</span>
          {hubSummary && (
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-black tabular-nums ${
                tab === 'outbound' ? 'bg-white/20 text-white' : 'bg-slate-100 text-slate-800'
              }`}
            >
              {hubSummary.outbound_today}
            </span>
          )}
        </button>

        <button
          onClick={() => selectTab('batal_telat')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all ${
            tab === 'batal_telat'
              ? 'bg-amber-600 text-white shadow-sm'
              : 'bg-white text-slate-700 border border-slate-200 hover:bg-amber-50/70'
          }`}
        >
          <AlertTriangle className="w-4 h-4" />
          <span>2. Cek Batal Telat Kurir</span>
          {hubSummary && hubSummary.late_cancel_count > 0 && (
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-black tabular-nums ${
                tab === 'batal_telat' ? 'bg-white text-amber-800' : 'bg-amber-600 text-white'
              }`}
            >
              {hubSummary.late_cancel_count}
            </span>
          )}
        </button>

        <button
          onClick={() => selectTab('validasi')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 rounded-xl text-xs sm:text-sm font-bold transition-all ${
            tab === 'validasi'
              ? 'bg-emerald-600 text-white shadow-sm'
              : 'bg-white text-slate-700 border border-slate-200 hover:bg-emerald-50/70'
          }`}
        >
          <PackageCheck className="w-4 h-4" />
          <span>3. Validasi Retur &amp; Batal (Merah → Hijau)</span>
          {hubSummary && (
            <span
              className={`px-2 py-0.5 rounded-full text-[11px] font-black tabular-nums ${
                hubSummary.red_validation_count > 0
                  ? tab === 'validasi'
                    ? 'bg-rose-500 text-white'
                    : 'bg-rose-600 text-white'
                  : 'bg-emerald-100 text-emerald-800'
              }`}
            >
              {hubSummary.red_validation_count} Merah
            </span>
          )}
        </button>

        <button
          onClick={() => selectTab('shipments')}
          className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-colors ${
            tab === 'shipments'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Layers className="w-4 h-4" />
          Riwayat &amp; Bulk Resi
        </button>

        <button
          onClick={() => selectTab('scanner')}
          className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-colors ${
            tab === 'scanner'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Zap className="w-4 h-4" />
          Scanner F1–F4 Klasik
        </button>

        <button
          onClick={() => selectTab('paket_harian')}
          className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-colors ${
            tab === 'paket_harian'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Truck className="w-4 h-4" />
          Rekap Paket Harian
        </button>

        <button
          onClick={() => selectTab('returan_valid')}
          className={`inline-flex items-center gap-2 px-3.5 py-2.5 rounded-xl text-xs sm:text-sm font-semibold transition-colors ${
            tab === 'returan_valid'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <ShieldCheck className="w-4 h-4" />
          Rekap Returan Valid &amp; SKU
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

      {/* TAB 1–3: WAREHOUSE SCANNER HUB TERINTEGRASI (OUTBOUND / BATAL TELAT / VALIDASI MERAH->HIJAU) */}
      {(tab === 'outbound' || tab === 'batal_telat' || tab === 'validasi') && (
        <WarehouseScannerHub
          activeSection={tab as HubSection}
          onChangeSection={(sec) => selectTab(sec)}
          operatorName={scannedBy}
          canWrite={canWriteResi}
          onSummaryChange={(s) =>
            setHubSummary({
              outbound_today: s.outbound_today,
              late_cancel_count: s.late_cancel_count,
              red_validation_count: s.red_validation_count,
              green_today_count: s.green_today_count,
            })
          }
          onMutated={() => loadResi(false)}
        />
      )}

      {/* TAB 1: STASIUN SCANNER KANTOR 1-LAYAR (KELUAR + RETUR RTS + PENGEMBALIAN PEMBELI) */}
      {tab === 'scanner' && (
        <StasiunScannerKantor
          shipments={shipments}
          returns={returns}
          operatorName={scannedBy}
          canWrite={canWriteResi}
          onSyncBackground={() => loadResi(false)}
        />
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
                      Bulk Upload &amp; Validasi (Hingga 3.000 Resi)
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
                        Scan Kirim (Validasi vs Data Pesanan)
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
                            ? 'MODE VALIDASI BATAL: Scan nomor resi paket yang dibatalkan lalu Enter...'
                            : 'Scan barcode nomor resi saja lalu Enter (ID Pesanan & Nama Barang otomatis dari Data Pesanan)...'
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
                        {scanIntent === 'cancel' ? 'Validasi Batal' : 'Scan / Validasi'}
                      </button>
                    </div>
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2 text-[11px] text-slate-600">
                      Cukup <strong>scan / ketik nomor resi saja</strong> — ID Pesanan, Nama Barang, Toko &amp; Status Batal akan otomatis dicocokkan dengan <strong>Data Pesanan yang di-upload</strong> (baik di-upload sebelum maupun sesudah scan gudang).
                    </div>
                    <div className="flex flex-wrap items-center justify-between text-xs text-slate-500 gap-2">
                      <div>
                        Deteksi Kurir:{' '}
                        <span className="px-2 py-0.5 rounded-full bg-indigo-50 text-indigo-700 font-bold">
                          {liveDetectedCourier}
                        </span>
                        <span className="ml-2 text-slate-400">
                          (Otomatis cek Retur Datang, Batal, Double, atau Cocok Pesanan)
                        </span>
                      </div>
                      <span>Admin: {scannedBy}</span>
                    </div>
                  </form>
                ) : (
                  <form onSubmit={handleBulkSubmit} className="space-y-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-xs font-semibold text-slate-500">
                        Tujuan Bulk:
                      </span>
                      <button
                        type="button"
                        onClick={() => setScanIntent('ship')}
                        className={`px-3 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                          scanIntent === 'ship'
                            ? 'bg-emerald-600 text-white border-emerald-600'
                            : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        Validasi Kirim (Cocokkan Data Pesanan)
                      </button>
                      <button
                        type="button"
                        onClick={() => setScanIntent('cancel')}
                        className={`px-3 py-1 rounded-lg text-xs font-semibold border transition-colors ${
                          scanIntent === 'cancel'
                            ? 'bg-rose-600 text-white border-rose-600'
                            : 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                        }`}
                      >
                        Validasi Batal Massal (+Stok Kembali)
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-indigo-100 bg-indigo-50/50 px-3 py-2 text-xs">
                      <span className="text-indigo-900">
                        <strong>Khusus Nomor Resi Saja:</strong> Tempel hasil scan barcode (1 resi per baris) atau import Excel/TXT resi — sistem otomatis memvalidasi &amp; mencocokkan ID Pesanan + Nama Barang dari <strong>Data Pesanan yang di-upload</strong>.
                      </span>
                      <div className="flex flex-wrap items-center gap-2 shrink-0">
                        <Link
                          href="/upload"
                          className="inline-flex items-center gap-1.5 rounded-lg bg-indigo-600 px-2.5 py-1 text-xs font-semibold text-white hover:bg-indigo-700"
                        >
                          Mass Upload hingga 10 PDF →
                        </Link>
                        <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg bg-white border border-indigo-200 px-2.5 py-1 text-xs font-semibold text-indigo-700 hover:bg-indigo-100">
                          <UploadCloud className="w-3.5 h-3.5" />
                          Import File Daftar Resi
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
                    </div>
                    <textarea
                      rows={5}
                      value={bulkText}
                      onChange={(e) => setBulkText(e.target.value)}
                      placeholder={
                        'Cukup scan / tempel nomor resi saja (1 baris = 1 nomor resi, hingga 3.000 resi — otomatis dibagi per 400 resi):\nSPXID069812345009\nJX6591827364\n006928619929'
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-indigo-500"
                    />
                    <div className="flex items-center justify-between">
                      <span className="text-xs text-slate-500 tabular-nums">
                        Terdeteksi{' '}
                        {
                          bulkText
                            .split(/[\r\n,;\s]+/)
                            .map((l) => l.trim())
                            .filter(Boolean).length
                        }{' '}
                        nomor resi (maks. 3.000/proses)
                      </span>
                      <button
                        type="submit"
                        disabled={bulkSubmitting}
                        className={`px-5 py-2 rounded-xl text-sm font-semibold text-white disabled:opacity-60 ${
                          scanIntent === 'cancel'
                            ? 'bg-rose-600 hover:bg-rose-700'
                            : 'bg-indigo-600 hover:bg-indigo-700'
                        }`}
                      >
                        {bulkSubmitting
                          ? bulkProgressText || 'Memvalidasi Per Resi…'
                          : scanIntent === 'cancel'
                            ? 'Validasi Batal Massal'
                            : 'Validasi & Simpan Resi'}
                      </button>
                    </div>

                    {bulkReport && (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-2 text-xs">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex flex-wrap items-center gap-2 font-semibold">
                            <span className="rounded-full bg-emerald-100 text-emerald-800 px-2.5 py-0.5">
                              ✓ Cocok Data Pesanan: {bulkReport.synced_from_pending}
                            </span>
                            {bulkReport.unmatched_no_order > 0 && (
                              <span className="rounded-full bg-sky-100 text-sky-800 px-2.5 py-0.5">
                                ⏳ Tersimpan (Tunggu Upload Pesanan): {bulkReport.unmatched_no_order}
                              </span>
                            )}
                            {bulkReport.retur_datang > 0 && (
                              <span className="rounded-full bg-indigo-100 text-indigo-800 px-2.5 py-0.5">
                                Retur Datang: {bulkReport.retur_datang}
                              </span>
                            )}
                            <span
                              className={`rounded-full px-2.5 py-0.5 ${
                                bulkReport.problem_count > 0
                                  ? 'bg-rose-100 text-rose-800'
                                  : 'bg-slate-200 text-slate-600'
                              }`}
                            >
                              ⚠ Bermasalah / Batal (Pin): {bulkReport.problem_count}
                            </span>
                            {bulkReport.duplicate_count > 0 && (
                              <span className="rounded-full bg-amber-100 text-amber-800 px-2.5 py-0.5">
                                Duplikat: {bulkReport.duplicate_count}
                              </span>
                            )}
                          </div>
                          <div className="flex items-center gap-3">
                            {bulkReport.unmatched_no_order > 0 && (
                              <button
                                type="button"
                                onClick={() => setOnlyUnmatchedOrder(true)}
                                className="text-xs font-semibold text-sky-700 hover:underline"
                              >
                                Lihat Belum Ada Pesanan →
                              </button>
                            )}
                            {bulkReport.problem_count > 0 && (
                              <button
                                type="button"
                                onClick={() => setOnlyPinned(true)}
                                className="text-xs font-semibold text-rose-700 hover:underline"
                              >
                                Filter Bermasalah →
                              </button>
                            )}
                          </div>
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
                                : log.status === 'warning'
                                  ? 'Peringatan'
                                  : log.status === 'error'
                                    ? 'Format Salah'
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
                  <option value="shipped">Dikirim (Belum Cair)</option>
                  <option value="delivered">Selesai (Uang Masuk)</option>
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
                  onClick={() => setOnlyUnmatchedOrder(!onlyUnmatchedOrder)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                    onlyUnmatchedOrder
                      ? 'bg-sky-600 text-white border-sky-600'
                      : 'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100'
                  }`}
                >
                  Belum Ada Data Pesanan ({unmatchedOrderCount})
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
                      setOnlyUnmatchedOrder(false);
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

            {/* BAR KOREKSI & HAPUS KHUSUS OWNER */}
            {isOwner && selectedShipIds.size > 0 && (
              <div className="px-4 py-3 bg-amber-50 border-b border-amber-200 flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2 text-xs">
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-amber-600 text-white font-bold">
                    <ShieldCheck className="w-3.5 h-3.5" />
                    Koreksi Owner: {selectedShipIds.size} resi dipilih
                  </span>
                  <button
                    type="button"
                    onClick={() =>
                      setSelectedShipIds(new Set(filteredShipments.map((s) => s.id)))
                    }
                    className="text-amber-900 font-semibold hover:underline"
                  >
                    Pilih Semua Hasil Filter ({filteredShipments.length})
                  </button>
                  <button
                    type="button"
                    onClick={() => setSelectedShipIds(new Set())}
                    className="text-slate-600 hover:underline"
                  >
                    Batal Pilih
                  </button>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <select
                    value={correctChannel}
                    onChange={(e) => setCorrectChannel(e.target.value as '' | Channel)}
                    className="px-2.5 py-1.5 rounded-lg border border-amber-300 bg-white text-xs font-semibold"
                  >
                    <option value="">Ubah Channel...</option>
                    <option value="shopee">→ Shopee</option>
                    <option value="tiktok">→ TikTok Shop</option>
                    <option value="lazada">→ Lazada</option>
                    <option value="reseller">→ Reseller</option>
                  </select>
                  <input
                    list="sapapa-owner-store-fix"
                    value={correctStore}
                    onChange={(e) => setCorrectStore(e.target.value)}
                    placeholder="Ubah Toko (mis. SAPAPA)..."
                    className="px-2.5 py-1.5 rounded-lg border border-amber-300 bg-white text-xs w-44"
                  />
                  <datalist id="sapapa-owner-store-fix">
                    <option value="SAPAPA" />
                    <option value="By.Fanna" />
                    <option value="your.outwear" />
                  </datalist>
                  <button
                    type="button"
                    disabled={correctingBulk || (!correctChannel && !correctStore.trim())}
                    onClick={handleOwnerBulkCorrect}
                    className="px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold disabled:opacity-50"
                  >
                    {correctingBulk ? 'Menyimpan...' : 'Terapkan Koreksi'}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      const ids = Array.from(selectedShipIds);
                      const hasOrdersCount = shipments.filter(
                        (s) => selectedShipIds.has(s.id) && Boolean(s.order_no)
                      ).length;
                      setDeleteAlsoOrder(false);
                      setDeleteReason('');
                      setDeleteModal({
                        ids,
                        label: `${ids.length} resi terpilih`,
                        hasOrdersCount,
                      });
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Hapus Resi / Pesanan
                  </button>
                </div>
              </div>
            )}

            {(() => {
              const pagedShipments =
                shipPageSize > 0
                  ? filteredShipments.slice(
                      (Math.min(
                        shipPage,
                        Math.max(1, Math.ceil(filteredShipments.length / shipPageSize))
                      ) -
                        1) *
                        shipPageSize,
                      Math.min(
                        shipPage,
                        Math.max(1, Math.ceil(filteredShipments.length / shipPageSize))
                      ) * shipPageSize
                    )
                  : filteredShipments;
              const allPageSelected =
                pagedShipments.length > 0 &&
                pagedShipments.every((s) => selectedShipIds.has(s.id));

              return (
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    {isOwner && (
                      <th className="px-3 py-3 w-10">
                        <input
                          type="checkbox"
                          checked={allPageSelected}
                          onChange={(e) => {
                            setSelectedShipIds((prev) => {
                              const next = new Set(prev);
                              if (e.target.checked) {
                                for (const s of pagedShipments) next.add(s.id);
                              } else {
                                for (const s of pagedShipments) next.delete(s.id);
                              }
                              return next;
                            });
                          }}
                          title="Pilih semua resi di halaman ini (Koreksi Owner)"
                          className="rounded border-slate-300 text-indigo-600"
                        />
                      </th>
                    )}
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
                        colSpan={isOwner ? 8 : 7}
                        className="px-4 py-8 text-center text-slate-500"
                      >
                        Belum ada data resi sesuai filter.
                      </td>
                    </tr>
                  ) : (
                    pagedShipments.map((s) => (
                      <tr
                        key={s.id}
                        className={`align-top transition-colors ${
                          selectedShipIds.has(s.id)
                            ? 'bg-amber-50/70'
                            : s.is_pinned
                              ? 'bg-rose-50/60 hover:bg-rose-50'
                              : 'hover:bg-slate-50'
                        }`}
                      >
                        {isOwner && (
                          <td className="px-3 py-3">
                            <input
                              type="checkbox"
                              checked={selectedShipIds.has(s.id)}
                              onChange={(e) => {
                                setSelectedShipIds((prev) => {
                                  const next = new Set(prev);
                                  if (e.target.checked) next.add(s.id);
                                  else next.delete(s.id);
                                  return next;
                                });
                              }}
                              className="rounded border-slate-300 text-indigo-600 mt-0.5"
                            />
                          </td>
                        )}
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
                            {isOwner && (
                              <button
                                type="button"
                                onClick={() => {
                                  setDeleteAlsoOrder(false);
                                  setDeleteReason('');
                                  setDeleteModal({
                                    ids: [s.id],
                                    label: `${s.tracking_no}${s.order_no ? ` (Order ${s.order_no})` : ''}`,
                                    hasOrdersCount: s.order_no ? 1 : 0,
                                  });
                                }}
                                className="inline-flex items-center justify-center p-1.5 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-600 hover:text-white transition-colors"
                                title="Koreksi Owner: Hapus Resi / Pesanan"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </div>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
              );
            })()}
            <TablePagination
              totalItems={filteredShipments.length}
              page={shipPage}
              pageSize={shipPageSize}
              onPageChange={setShipPage}
              onPageSizeChange={setShipPageSize}
              itemLabel="resi"
            />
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

      {/* TAB 2: CEK KEDATANGAN RESI RETUR & PENGIRIMAN GAGAL */}
      {tab === 'returns' && (
        <div className="space-y-6">
          {/* Aturan Alur Kerja: Upload Mingguan Marketplace vs Scan Fisik Harian Kantor */}
          <div className="p-4 rounded-2xl bg-indigo-50/70 border border-indigo-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div className="space-y-0.5">
              <div className="text-xs font-bold text-indigo-900 uppercase tracking-wide">
                Alur Validasi Retur &amp; Pengiriman Gagal (Shopee &amp; TikTok)
              </div>
              <p className="text-xs text-indigo-800 leading-relaxed">
                <strong>1. Upload Mingguan Marketplace</strong> hanya mendaftarkan paket retur/gagal kirim ke daftar tunggu (status <strong>Belum Scan Kantor</strong>) &amp; tidak otomatis disetujui diterima.{' '}
                <strong>2. Scan Fisik Harian Kantor</strong> adalah satu-satunya validasi status <strong>Diterima</strong> — paket yang discan sebelum file mingguan diupload akan otomatis direkonsiliasi.
              </p>
            </div>
            <button
              type="button"
              onClick={handleExportReturnsExcel}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold bg-white border border-indigo-200 text-indigo-700 hover:bg-indigo-100 shrink-0"
            >
              <Download className="w-3.5 h-3.5" />
              Export Excel ({filteredReturns.length})
            </button>
          </div>

          {canWriteResi && (
            <div className="bg-white rounded-2xl p-5 border-2 border-emerald-200 shadow-xs space-y-4">
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                    <PackageCheck className="w-5 h-5 text-emerald-600" />
                    Scan Fisik Harian Kantor (Paket Retur &amp; Gagal Kirim Datang)
                  </h2>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Scan setiap paket retur/failed delivery yang tiba hari ini (meskipun file mingguan marketplace belum diupload).
                  </p>
                </div>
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
                    Upload Mingguan Shopee / TikTok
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
                    Catat Manual
                  </button>
                </div>
              </div>

              {showUploadReturns && (
                <div className="p-4 rounded-2xl bg-slate-50 border border-slate-200 space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                    <div>
                      <h3 className="text-sm font-bold text-slate-900">
                        Upload File Mingguan Marketplace (4 Format Auto-Deteksi)
                      </h3>
                      <p className="text-xs text-slate-500">
                        Mendukung: <strong>Shopee Pengiriman Gagal (.xlsx)</strong>, <strong>Shopee Pengembalian (.xls/.xlsx)</strong>, <strong>TikTok Pengembalian (.csv)</strong>, dan <strong>TikTok Pengiriman Gagal (.csv)</strong>. Status diterima tetap menunggu hasil scan fisik kantor!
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
                    <label className="flex flex-col items-center justify-center p-4 rounded-xl border-2 border-dashed border-indigo-300 bg-white hover:bg-indigo-50/40 cursor-pointer text-center">
                      <UploadCloud className="w-6 h-6 text-indigo-500 mb-1" />
                      <span className="text-xs font-semibold text-slate-800">
                        {uploadRetFileName
                          ? `${uploadRetFileName} (${uploadRetRows.length} paket fisik)`
                          : 'Klik untuk pilih file Excel / CSV (.xlsx, .xls, .csv)'}
                      </span>
                      <span className="text-[11px] text-slate-400 mt-0.5">
                        Auto-deteksi Shopee/TikTok, gabung multi-item per resi, &amp; lewati Refund Only / Dibatalkan
                      </span>
                      <input
                        type="file"
                        accept=".xlsx,.xls,.csv"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          if (f) handleReturnFileSelect(f);
                          e.target.value = '';
                        }}
                      />
                    </label>

                    <div>
                      <textarea
                        rows={4}
                        value={uploadRetPaste}
                        onChange={(e) => setUploadRetPaste(e.target.value)}
                        placeholder={
                          'Atau paste langsung resi retur (1 per baris):\nRESI_RETUR | ID_PESANAN | SKU | ALASAN\nContoh: ID262435327741K | 261029UQ4G7PMU | WONDERFULL 81 | Produk tidak lengkap'
                        }
                        className="w-full h-full px-3 py-2 rounded-xl border border-slate-200 bg-white text-xs font-mono"
                      />
                    </div>
                  </div>

                  {uploadRetMeta && (
                    <div className="p-3 rounded-xl bg-white border border-indigo-200 flex flex-wrap items-center justify-between gap-2 text-xs">
                      <div className="space-y-0.5">
                        <div className="font-bold text-indigo-900">
                          Terdeteksi: {uploadRetMeta.formatLabel}
                        </div>
                        <div className="text-slate-600">
                          {uploadRetMeta.totalRawRows} baris mentah &rarr;{' '}
                          <strong className="text-emerald-700">
                            {uploadRetMeta.groupedParcels} paket fisik unik
                          </strong>
                          {uploadRetMeta.skippedNonPhysical > 0 && (
                            <span className="ml-2 text-amber-700">
                              ({uploadRetMeta.skippedNonPhysical} Refund Only / Dibatalkan dilewati)
                            </span>
                          )}
                          {uploadRetMeta.skippedNoTracking > 0 && (
                            <span className="ml-2 text-slate-500">
                              ({uploadRetMeta.skippedNoTracking} tanpa resi dilewati)
                            </span>
                          )}
                        </div>
                      </div>
                      <span className="px-2.5 py-1 rounded-full bg-amber-100 text-amber-900 font-semibold text-[11px]">
                        Status awal: Belum Scan Kantor (kecuali sudah discan harian)
                      </span>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-600">
                      Siap impor &amp; rekonsiliasi:{' '}
                      <strong>
                        {uploadRetRows.length +
                          (uploadRetPaste.trim()
                            ? parseBulkReturnPaste(uploadRetPaste).length
                            : 0)}{' '}
                        paket fisik
                      </strong>
                    </span>
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setShowUploadReturns(false);
                          setUploadRetRows([]);
                          setUploadRetMeta(null);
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
                          ? 'Mengimpor & Rekonsiliasi...'
                          : 'Import Data Mingguan'}
                      </button>
                    </div>
                  </div>
                </div>
              )}

              {/* Mode Switcher Scan Harian: Satuan Barcode Gun vs Paste Massal */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <div className="inline-flex rounded-xl bg-slate-100 p-1">
                  <button
                    type="button"
                    onClick={() => setReturnScanMode('single')}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                      returnScanMode === 'single'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Scan Barcode Satuan (Harian)
                  </button>
                  <button
                    type="button"
                    onClick={() => setReturnScanMode('bulk')}
                    className={`px-3 py-1 rounded-lg text-xs font-semibold transition-colors ${
                      returnScanMode === 'bulk'
                        ? 'bg-emerald-600 text-white shadow-xs'
                        : 'text-slate-600 hover:text-slate-900'
                    }`}
                  >
                    Scan / Paste Massal Harian
                  </button>
                </div>
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <span>Penerima Kantor:</span>
                  <input
                    value={receivedBy}
                    onChange={(e) => setReceivedBy(e.target.value)}
                    placeholder="Nama Penerima"
                    className="w-40 px-2.5 py-1 rounded-lg border border-slate-200 text-xs text-slate-800 font-medium"
                  />
                </div>
              </div>

              {returnScanMode === 'single' ? (
                <form
                  onSubmit={handleScanReturnArrival}
                  className="flex flex-col sm:flex-row gap-3"
                >
                  <input
                    ref={returnScanInputRef}
                    required
                    value={returnScanNo}
                    onChange={(e) => setReturnScanNo(e.target.value)}
                    placeholder="Scan barcode Resi Retur (ID26/JX/TG/CM) atau Resi Awal (SPXID/JY/GTL/0069)..."
                    className="flex-1 px-3.5 py-2.5 rounded-xl border-2 border-emerald-300 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <button
                    type="submit"
                    disabled={scanningReturn}
                    className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60 shrink-0"
                  >
                    {scanningReturn ? 'Memvalidasi...' : 'Validasi Scan Kantor'}
                  </button>
                </form>
              ) : (
                <form onSubmit={handleBulkReturnScan} className="space-y-2">
                  <textarea
                    rows={4}
                    required
                    value={returnBulkScanText}
                    onChange={(e) => setReturnBulkScanText(e.target.value)}
                    placeholder={
                      'Tempel daftar resi paket retur / failed delivery yang datang hari ini di kantor (1 resi per baris):\nSPXID06218959672B\nID262435327741K\nJX4528442254\nJY2465544310'
                    }
                    className="w-full px-3.5 py-2.5 rounded-xl border-2 border-emerald-300 text-xs font-mono uppercase focus:outline-none focus:ring-2 focus:ring-emerald-500"
                  />
                  <div className="flex items-center justify-between">
                    <span className="text-xs text-slate-500">
                      Otomatis cocokkan data marketplace, atau catat sebagai Scan Harian jika file mingguan belum diupload.
                    </span>
                    <button
                      type="submit"
                      disabled={scanningReturn}
                      className="px-4 py-2 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60"
                    >
                      {scanningReturn ? 'Memvalidasi...' : 'Validasi Semua Scan Harian'}
                    </button>
                  </div>
                </form>
              )}

              {/* Log Scan Harian Retur Terbaru */}
              {returnScanLogs.length > 0 && (
                <div className="pt-2 border-t border-slate-100 space-y-1.5">
                  <div className="flex items-center justify-between text-xs font-semibold text-slate-600">
                    <span>Log Scan Fisik Kantor Sesi Ini ({returnScanLogs.length})</span>
                    <button
                      type="button"
                      onClick={() => setReturnScanLogs([])}
                      className="text-[11px] text-slate-400 hover:text-slate-600"
                    >
                      Bersihkan Log
                    </button>
                  </div>
                  <div className="max-h-36 overflow-y-auto space-y-1">
                    {returnScanLogs.slice(0, 12).map((log) => (
                      <div
                        key={log.id}
                        className={`px-3 py-1.5 rounded-lg text-xs flex items-center justify-between gap-2 ${
                          log.status === 'matched'
                            ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                            : log.status === 'recorded_unmatched'
                              ? 'bg-sky-50 text-sky-800 border border-sky-200'
                              : 'bg-rose-50 text-rose-800 border border-rose-200'
                        }`}
                      >
                        <div className="truncate">
                          <span className="font-mono font-bold mr-2">{log.tracking_no}</span>
                          <span>{log.message}</span>
                        </div>
                        <span className="text-[10px] opacity-75 shrink-0">{log.time}</span>
                      </div>
                    ))}
                  </div>
                </div>
              )}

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

          {/* Ringkasan Cepat Rekonsiliasi Marketplace vs Scan Kantor */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => {
                setOnlyDiscrepancy(false);
                setFilterReturnKind('all');
                setFilterArrival(filterArrival === 'belum_datang' ? 'all' : 'belum_datang');
              }}
              className={`p-3.5 rounded-2xl border text-left transition-colors duration-150 tabular-nums ${
                filterArrival === 'belum_datang' && !onlyDiscrepancy
                  ? 'bg-amber-50 border-amber-400 ring-2 ring-amber-200'
                  : 'bg-white border-slate-200 hover:border-amber-300'
              }`}
            >
              <div className="text-[11px] font-semibold text-slate-500">
                Belum Scan Kantor
              </div>
              <div className="text-2xl font-bold text-amber-700 mt-0.5">
                {belumScanKantorCount}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Menunggu paket tiba &amp; discan
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                const next = !onlyDiscrepancy;
                setOnlyDiscrepancy(next);
                if (next) {
                  setFilterArrival('all');
                  setFilterReturnKind('all');
                }
              }}
              className={`p-3.5 rounded-2xl border text-left transition-colors duration-150 tabular-nums ${
                onlyDiscrepancy
                  ? 'bg-rose-50 border-rose-500 ring-2 ring-rose-200'
                  : 'bg-white border-rose-200 hover:border-rose-400'
              }`}
            >
              <div className="text-[11px] font-bold text-rose-700 flex items-center gap-1">
                <AlertTriangle className="w-3.5 h-3.5" />
                Selisih Klaim (MP Selesai!)
              </div>
              <div className="text-2xl font-bold text-rose-700 mt-0.5">
                {discrepancyCount}
              </div>
              <div className="text-[11px] text-rose-600/80 mt-0.5">
                MP bilang selesai, belum scan kantor
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setOnlyDiscrepancy(false);
                setFilterReturnKind('all');
                setFilterArrival('sudah_datang');
                setFilterStatus(filterStatus === 'pending' ? 'all' : 'pending');
              }}
              className={`p-3.5 rounded-2xl border text-left transition-colors duration-150 tabular-nums ${
                filterArrival === 'sudah_datang' && filterStatus === 'pending'
                  ? 'bg-emerald-50 border-emerald-400 ring-2 ring-emerald-200'
                  : 'bg-white border-slate-200 hover:border-emerald-300'
              }`}
            >
              <div className="text-[11px] font-semibold text-slate-500">
                Sudah Scan Kantor (Siap Approve)
              </div>
              <div className="text-2xl font-bold text-emerald-700 mt-0.5">
                {siapValidasiCount}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Tervalidasi fisik, siap restock/rusak
              </div>
            </button>

            <button
              type="button"
              onClick={() => {
                setOnlyDiscrepancy(false);
                setFilterArrival('all');
                setFilterReturnKind(
                  filterReturnKind === 'unmatched_scan' ? 'all' : 'unmatched_scan'
                );
              }}
              className={`p-3.5 rounded-2xl border text-left transition-colors duration-150 tabular-nums ${
                filterReturnKind === 'unmatched_scan'
                  ? 'bg-sky-50 border-sky-400 ring-2 ring-sky-200'
                  : 'bg-white border-slate-200 hover:border-sky-300'
              }`}
            >
              <div className="text-[11px] font-semibold text-slate-500">
                Scan Harian Tunggu File MP
              </div>
              <div className="text-2xl font-bold text-sky-700 mt-0.5">
                {unmatchedOfficeScanCount}
              </div>
              <div className="text-[11px] text-slate-400 mt-0.5">
                Otomatis cocok saat upload mingguan
              </div>
            </button>
          </div>

          {/* Filter & Tabel Retur */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div>
                <h3 className="text-base font-bold text-slate-900">
                  Daftar Retur &amp; Pengiriman Gagal ({filteredReturns.length})
                </h3>
                <p className="text-xs text-slate-500">
                  Status <strong>Diterima</strong> hanya aktif setelah scan manual kantor. Baris merah = marketplace klaim selesai atau &gt;7 hari tapi belum discan fisik di kantor.
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={searchReturn}
                    onChange={(e) => setSearchReturn(e.target.value)}
                    placeholder="Cari resi / order / SKU / pembeli..."
                    className="pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs w-52"
                  />
                </div>
                <select
                  value={filterReturnChannel}
                  onChange={(e) => setFilterReturnChannel(e.target.value)}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  <option value="all">Semua Channel</option>
                  <option value="shopee">Shopee</option>
                  <option value="tiktok">TikTok Shop</option>
                  <option value="lazada">Lazada</option>
                  <option value="reseller">Reseller</option>
                </select>
                <select
                  value={filterReturnKind}
                  onChange={(e) => setFilterReturnKind(e.target.value)}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  <option value="all">Semua Jenis</option>
                  <option value="failed_delivery">Pengiriman Gagal (RTS)</option>
                  <option value="customer_return">Pengembalian Pembeli</option>
                  <option value="unmatched_scan">Scan Kantor (Tunggu File MP)</option>
                </select>
                <select
                  value={filterArrival}
                  onChange={(e) => {
                    setFilterArrival(e.target.value);
                    setOnlyDiscrepancy(false);
                  }}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  <option value="all">Semua Scan Kantor</option>
                  <option value="belum_datang">Belum Scan Kantor</option>
                  <option value="sudah_datang">Sudah Scan Kantor (Diterima)</option>
                  <option value="tidak_datang_klaim">Klaim Hilang / Banding</option>
                </select>
                <select
                  value={filterStatus}
                  onChange={(e) => setFilterStatus(e.target.value)}
                  className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs bg-white"
                >
                  <option value="all">Semua Approval</option>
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
                    <th className="px-4 py-3">Resi &amp; Jenis</th>
                    <th className="px-4 py-3">Barang / SKU &amp; Alasan</th>
                    <th className="px-4 py-3">Status Marketplace</th>
                    <th className="px-4 py-3">Validasi Scan Kantor</th>
                    <th className="px-4 py-3 text-right">Lacak &amp; Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredReturns.length === 0 ? (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-4 py-10 text-center text-xs text-slate-400"
                      >
                        Tidak ada data retur / pengiriman gagal yang cocok dengan filter.
                      </td>
                    </tr>
                  ) : (
                    (retPageSize > 0
                      ? filteredReturns.slice(
                          (Math.min(
                            retPage,
                            Math.max(1, Math.ceil(filteredReturns.length / retPageSize))
                          ) -
                            1) *
                            retPageSize,
                          Math.min(
                            retPage,
                            Math.max(1, Math.ceil(filteredReturns.length / retPageSize))
                          ) * retPageSize
                        )
                      : filteredReturns
                    ).map((r) => {
                      const overdue = isOverdue7Days(r.created_at, r.arrival_status);
                      const claimedDelivered = isMarketplaceClaimedDelivered(r);
                      const mpLost = isMarketplaceLostOrDamaged(r);
                      const isOfficeValidated =
                        r.arrival_status === 'sudah_datang' &&
                        r.office_scanned !== false;
                      const trackNo = r.return_tracking_no || r.original_tracking_no;
                      const kind = r.return_kind || 'customer_return';

                      return (
                        <tr
                          key={r.id}
                          className={
                            claimedDelivered || overdue || mpLost
                              ? 'bg-rose-50/70 hover:bg-rose-100/60'
                              : kind === 'unmatched_scan'
                                ? 'bg-sky-50/40 hover:bg-sky-50/80'
                                : 'hover:bg-slate-50'
                          }
                        >
                          <td className="px-4 py-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <span
                                className={`px-2 py-0.5 rounded-md text-[10px] font-bold uppercase ${
                                  kind === 'failed_delivery'
                                    ? 'bg-amber-100 text-amber-800'
                                    : kind === 'unmatched_scan'
                                      ? 'bg-sky-100 text-sky-800'
                                      : 'bg-indigo-100 text-indigo-800'
                                }`}
                              >
                                {kind === 'failed_delivery'
                                  ? 'Failed Delivery'
                                  : kind === 'unmatched_scan'
                                    ? 'Scan Harian'
                                    : 'Pengembalian'}
                              </span>
                              <span className="font-mono text-xs font-bold text-slate-900">
                                {r.return_tracking_no || r.return_no}
                              </span>
                              {overdue && (
                                <span className="inline-flex items-center gap-0.5 px-1.5 py-0.5 rounded-full text-[10px] font-bold bg-rose-600 text-white">
                                  &gt;7 HARI
                                </span>
                              )}
                            </div>
                            {r.original_tracking_no &&
                              r.original_tracking_no !== r.return_tracking_no && (
                                <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                                  Resi Awal: {r.original_tracking_no}
                                </div>
                              )}
                            <div className="text-[11px] text-slate-600 mt-0.5">
                              Order: <span className="font-medium">{r.order_no}</span> •{' '}
                              <span className="uppercase font-bold text-indigo-600">
                                {r.channel}
                              </span>{' '}
                              • {r.courier || '-'}
                            </div>
                            {r.marketplace_return_no && (
                              <div className="text-[10px] text-slate-400 font-mono">
                                ID Retur MP: {r.marketplace_return_no}
                              </div>
                            )}
                            {r.buyer_username && (
                              <div className="text-[10px] text-slate-500">
                                Pembeli: {r.buyer_username}
                              </div>
                            )}
                          </td>

                          <td className="px-4 py-3 max-w-xs">
                            <div className="text-xs font-semibold text-slate-800 leading-snug">
                              {r.item_summary || r.sku}{' '}
                              <span className="text-indigo-700 font-bold">
                                ({r.qty} pcs)
                              </span>
                            </div>
                            <div className="text-[11px] text-slate-500 mt-0.5 line-clamp-2">
                              {r.reason || '-'}
                            </div>
                            {(Number(r.refund_amount || 0) > 0 ||
                              Number(r.compensation_amount || 0) > 0) && (
                              <div className="flex flex-wrap gap-1.5 mt-1">
                                {Number(r.refund_amount || 0) > 0 && (
                                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-slate-100 text-slate-700">
                                    Nilai: {formatRupiah(Number(r.refund_amount))}
                                  </span>
                                )}
                                {Number(r.compensation_amount || 0) > 0 && (
                                  <span className="text-[10px] font-semibold px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-700">
                                    Kompensasi: {formatRupiah(Number(r.compensation_amount))}
                                  </span>
                                )}
                              </div>
                            )}
                          </td>

                          <td className="px-4 py-3 max-w-[220px]">
                            <div
                              className={`text-xs font-semibold ${
                                mpLost
                                  ? 'text-rose-700'
                                  : claimedDelivered
                                    ? 'text-rose-700'
                                    : 'text-slate-700'
                              }`}
                            >
                              {r.marketplace_status || '-'}
                            </div>
                            {r.marketplace_sub_status && (
                              <div className="text-[11px] text-slate-500 mt-0.5">
                                {r.marketplace_sub_status}
                              </div>
                            )}
                            {claimedDelivered && (
                              <div className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold">
                                <AlertTriangle className="w-3 h-3" />
                                Selisih: Belum Scan Kantor!
                              </div>
                            )}
                            {mpLost && (
                              <div className="mt-1 inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-700 text-white text-[10px] font-bold">
                                <AlertTriangle className="w-3 h-3" />
                                Paket Hilang/Rusak — Klaim!
                              </div>
                            )}
                          </td>

                          <td className="px-4 py-3">
                            <div className="flex flex-col items-start gap-1">
                              <span
                                className={`px-2.5 py-0.5 rounded-full text-[11px] font-bold ${
                                  isOfficeValidated
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : r.arrival_status === 'tidak_datang_klaim'
                                      ? 'bg-rose-100 text-rose-700'
                                      : 'bg-amber-100 text-amber-800'
                                }`}
                              >
                                {isOfficeValidated
                                  ? 'Tervalidasi Scan Kantor'
                                  : r.arrival_status === 'tidak_datang_klaim'
                                    ? 'Klaim Hilang / Banding'
                                    : 'Belum Scan Kantor'}
                              </span>
                              {(r.office_scanned_at || r.arrived_at) && isOfficeValidated && (
                                <div className="text-[10px] text-slate-500">
                                  {formatTanggalID(r.office_scanned_at || r.arrived_at || '')} •{' '}
                                  {r.received_by || 'Kantor'}
                                </div>
                              )}
                              <span
                                className={`px-2 py-0.5 rounded-full text-[10px] font-semibold ${
                                  r.status === 'valid_restock'
                                    ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                    : r.status === 'pending'
                                      ? 'bg-slate-100 text-slate-600'
                                      : 'bg-rose-50 text-rose-700 border border-rose-200'
                                }`}
                              >
                                Approval:{' '}
                                {r.status === 'valid_restock'
                                  ? 'Valid & Restock'
                                  : r.status === 'valid_damaged'
                                    ? 'Valid Rusak'
                                    : r.status === 'rejected'
                                      ? 'Ditolak'
                                      : isOfficeValidated
                                        ? 'Siap Cek Fisik'
                                        : 'Tunggu Scan Kantor'}
                              </span>
                            </div>
                          </td>

                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="inline-flex items-center gap-1">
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
                              {canWriteResi && !isOfficeValidated && (
                                <>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setReturnScanMode('single');
                                      returnScanInputRef.current?.focus();
                                      window.scrollTo({ top: 0, behavior: 'smooth' });
                                      setFeedback({
                                        type: 'info',
                                        text: `Silakan scan barcode fisik resi ${trackNo || r.order_no} pada kotak Scan Fisik Harian Kantor di atas untuk validasi diterima.`,
                                      });
                                    }}
                                    className="px-2 py-1 rounded-lg text-xs font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200 hover:bg-emerald-100"
                                    title="Wajib scan barcode fisik di kantor"
                                  >
                                    Scan Kantor
                                  </button>
                                  {r.arrival_status === 'belum_datang' && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleQuickAction(r.id, {
                                          arrival_status: 'tidak_datang_klaim',
                                        })
                                      }
                                      className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-rose-600 text-white hover:bg-rose-700"
                                    >
                                      Klaim
                                    </button>
                                  )}
                                </>
                              )}
                              {canWriteResi && isOfficeValidated && r.status === 'pending' && (
                                <>
                                  <button
                                    type="button"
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
                                    type="button"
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
                              {isOwner && (
                                <button
                                  type="button"
                                  onClick={() => handleOwnerDeleteReturn(r)}
                                  className="p-1.5 rounded-lg bg-rose-50 text-rose-600 hover:bg-rose-600 hover:text-white transition-colors"
                                  title="Koreksi Owner: Hapus baris retur"
                                >
                                  <Trash2 className="w-3.5 h-3.5" />
                                </button>
                              )}
                            </div>
                          </td>
                        </tr>
                      );
                    })
                  )}
                </tbody>
              </table>
            </div>
            <TablePagination
              totalItems={filteredReturns.length}
              page={retPage}
              pageSize={retPageSize}
              onPageChange={setRetPage}
              onPageSizeChange={setRetPageSize}
              itemLabel="paket retur"
            />
          </div>
        </div>
      )}

      {/* MODAL KONFIRMASI KOREKSI & HAPUS RESI / PESANAN (KHUSUS OWNER) */}
      {isOwner && deleteModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-center justify-center p-4"
          onClick={() => !deletingResi && setDeleteModal(null)}
        >
          <form
            onSubmit={handleOwnerConfirmDelete}
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md bg-white rounded-2xl border border-rose-200 shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 bg-rose-50 border-b border-rose-100 flex items-center justify-between">
              <div className="flex items-center gap-2 text-rose-900 font-bold text-sm">
                <ShieldCheck className="w-5 h-5 text-rose-600" />
                Koreksi Owner — Hapus Resi / Pesanan
              </div>
              <button
                type="button"
                disabled={deletingResi}
                onClick={() => setDeleteModal(null)}
                className="p-1 rounded-lg text-rose-400 hover:bg-rose-100 hover:text-rose-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 text-sm">
              <p className="text-slate-700">
                Anda akan menghapus <strong>{deleteModal.label}</strong>. Aktivitas ini otomatis tercatat di <strong>Audit Log</strong>.
              </p>

              <div className="space-y-2">
                <label className="flex items-start gap-2.5 p-3 rounded-xl border border-slate-200 cursor-pointer hover:bg-slate-50">
                  <input
                    type="radio"
                    name="deleteMode"
                    checked={!deleteAlsoOrder}
                    onChange={() => setDeleteAlsoOrder(false)}
                    className="mt-0.5 text-rose-600"
                  />
                  <div className="text-xs">
                    <span className="font-bold text-slate-900 block">
                      Hapus Nomor Resi Saja
                    </span>
                    <span className="text-slate-500">
                      Cocok untuk menghapus resi salah scan / duplikat / tanpa pesanan. Data pesanan &amp; stok tidak berubah.
                    </span>
                  </div>
                </label>

                <label
                  className={`flex items-start gap-2.5 p-3 rounded-xl border cursor-pointer ${
                    deleteModal.hasOrdersCount > 0
                      ? 'border-rose-200 bg-rose-50/40 hover:bg-rose-50'
                      : 'border-slate-200 opacity-50 cursor-not-allowed'
                  }`}
                >
                  <input
                    type="radio"
                    name="deleteMode"
                    disabled={deleteModal.hasOrdersCount === 0}
                    checked={deleteAlsoOrder}
                    onChange={() => setDeleteAlsoOrder(true)}
                    className="mt-0.5 text-rose-600"
                  />
                  <div className="text-xs">
                    <span className="font-bold text-rose-900 block">
                      Hapus Resi + {deleteModal.hasOrdersCount} Data Pesanan Terkait &amp; Pulihkan Stok
                    </span>
                    <span className="text-rose-700/80">
                      Menghapus pesanan dari laporan omzet &amp; otomatis mengembalikan stok SKU yang sempat terpotong.
                    </span>
                  </div>
                </label>
              </div>

              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Alasan Koreksi (opsional — dicatat di Audit Log)
                </label>
                <input
                  value={deleteReason}
                  onChange={(e) => setDeleteReason(e.target.value)}
                  placeholder="Contoh: Salah upload file / resi duplikat tanpa angka 00"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-xs"
                />
              </div>

              <div className="flex items-center justify-end gap-2 pt-2">
                <button
                  type="button"
                  disabled={deletingResi}
                  onClick={() => setDeleteModal(null)}
                  className="px-4 py-2 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                >
                  Batal
                </button>
                <button
                  type="submit"
                  disabled={deletingResi}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-rose-600 hover:bg-rose-700 text-white disabled:opacity-60"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  {deletingResi ? 'Menghapus...' : 'Konfirmasi Hapus Permanen'}
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* TAB 3: DATA TOTAL PAKET & DASHBOARD PAKET */}
      {tab === 'paket_harian' && (
        <PaketHarianRekapPanel
          canWrite={canWriteResi}
          onImportedShipments={() => loadResi(false)}
        />
      )}

      {/* TAB 4: RETURAN VALID CROSS-MATCH & MATRIKS RETUR SKU (M1-M4) */}
      {tab === 'returan_valid' && (
        <ReturanValidPanel
          returns={returns}
          canWrite={canWriteResi}
          onRefresh={() => loadResi(false)}
        />
      )}
    </div>
  );
}
