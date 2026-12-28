'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import Link from 'next/link';
import {
  ScanBarcode,
  AlertTriangle,
  CheckCircle2,
  XCircle,
  Lock,
  Unlock,
  Volume2,
  VolumeX,
  RefreshCw,
  Truck,
  Package,
  Search,
  UploadCloud,
  Download,
  ShieldAlert,
  Sparkles,
  Copy,
  Check,
  Clock,
  RotateCcw,
  Ban,
  ArrowRight,
  FileSpreadsheet,
  X,
} from 'lucide-react';
import { formatRupiah, formatTanggalID } from '@/lib/format';
import { Channel } from '@/lib/types';
import TablePagination from '@/components/TablePagination';
import { getClientCache, getClientCacheAgeMs, setClientCache } from '@/lib/client-cache';

export type HubSection = 'outbound' | 'batal_telat' | 'validasi';

interface WorkflowSummary {
  outbound_today: number;
  printed_pending_count?: number;
  late_cancel_count: number;
  late_cancel_confirmed?: number;
  courier_unscanned_count: number;
  red_validation_count: number;
  red_batal_count: number;
  red_batal_rts_count?: number;
  red_gagal_kirim_count?: number;
  red_retur_count: number;
  red_overdue_7d_count: number;
  green_validation_count: number;
  green_today_count: number;
  total_refund_at_risk_red: number;
}

interface PrintedPendingItem {
  id: string;
  tracking_no: string;
  order_no: string;
  channel: string;
  courier: string;
  printed_at: string | null;
  printed_by: string | null;
  item_summary: string | null;
  customer_name: string | null;
  delivery_status: string;
}

interface OutboundScanItem {
  id: string;
  tracking_no: string;
  order_no: string | null;
  channel: string;
  courier: string;
  delivery_status: string;
  shipped_at: string | null;
  scanned_by: string | null;
  item_summary: string | null;
  customer_name: string | null;
  is_cancelled_alert: boolean;
}

interface LateCancelItem {
  shipment_id: string;
  tracking_no: string;
  order_no: string | null;
  channel: string;
  courier: string;
  customer_name: string | null;
  item_summary: string | null;
  scanned_by: string | null;
  shipped_at: string | null;
  hours_since_scan: number;
  alert_type: 'late_cancel' | 'courier_not_picked_up';
  alert_label: string;
  courier_last_status: string | null;
  issue_tag: string | null;
  validation_color: 'red' | 'green' | 'none';
  return_id: string | null;
}

interface ValidationQueueRow {
  id: string;
  return_no: string;
  order_no: string;
  channel: string;
  variant_id: string | null;
  sku: string;
  qty: number;
  reason: string | null;
  status: string;
  refund_amount: number | null;
  original_tracking_no: string | null;
  return_tracking_no: string | null;
  courier: string | null;
  arrival_status: string;
  arrived_at: string | null;
  received_by: string | null;
  validated_by: string | null;
  validated_at: string | null;
  unboxing_note: string | null;
  return_kind: string | null;
  marketplace_status: string | null;
  item_summary: string | null;
  buyer_username: string | null;
  office_scanned: boolean | null;
  office_scanned_at: string | null;
  source_format: string | null;
  created_at: string;
  color_state: 'red' | 'green';
  approved: boolean;
  category: 'batal_gagal' | 'retur_pembeli';
  validation_bucket?: 'batal_rts' | 'pengiriman_gagal' | 'retur_pembeli';
  days_waiting: number;
  is_overdue_7d: boolean;
}

interface WorkflowResponse {
  ok: boolean;
  summary: WorkflowSummary;
  outbound_today: {
    total: number;
    by_courier: Array<{ courier: string; count: number }>;
    by_channel?: Array<{ channel: string; count: number }>;
    recent_scans: OutboundScanItem[];
  };
  printed_pending?: {
    total: number;
    by_channel: Array<{ channel: string; count: number }>;
    by_courier: Array<{ courier: string; count: number }>;
    items: PrintedPendingItem[];
  };
  late_cancels: LateCancelItem[];
  validation_queue: ValidationQueueRow[];
}

interface OutboundResultCard {
  id: string;
  result: 'ok' | 'cancelled' | 'duplicate' | 'not_found' | 'error';
  double_reason?: 'rescan' | 'double_package_same_order';
  tracking_no: string;
  order_no: string | null;
  channel?: string;
  courier: string;
  is_printed?: boolean;
  item_summary: string | null;
  customer_name: string | null;
  is_cod?: boolean;
  buyer_warning?: string | null;
  message: string;
  time: string;
}

interface ValidationResultCard {
  id: string;
  result: 'approved_green' | 'duplicate' | 'error';
  tracking_no: string;
  order_no: string;
  return_no: string;
  sku: string;
  item_summary: string;
  restocked_qty: number;
  condition?: 'good' | 'damaged';
  message: string;
  time: string;
}

let sharedAudioCtx: AudioContext | null = null;
let cachedIndonesianVoice: SpeechSynthesisVoice | null | undefined = undefined;

function getIndonesianVoice(): SpeechSynthesisVoice | null {
  if (typeof window === 'undefined' || !('speechSynthesis' in window)) return null;
  if (cachedIndonesianVoice !== undefined) return cachedIndonesianVoice;
  const voices = window.speechSynthesis.getVoices();
  if (voices.length > 0) {
    cachedIndonesianVoice =
      voices.find((v) => v.lang.toLowerCase().startsWith('id')) || null;
    return cachedIndonesianVoice;
  }
  return null;
}

if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
  try {
    window.speechSynthesis.onvoiceschanged = () => {
      cachedIndonesianVoice = undefined;
      getIndonesianVoice();
    };
    getIndonesianVoice();
  } catch {
    // Abaikan
  }
}

function getSharedAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!sharedAudioCtx || sharedAudioCtx.state === 'closed') {
      sharedAudioCtx = new AudioCtx();
    }
    if (sharedAudioCtx.state === 'suspended') {
      void sharedAudioCtx.resume();
    }
    return sharedAudioCtx;
  } catch {
    return null;
  }
}

function formatChannelBadge(ch?: string | null): { label: string; cls: string } {
  const c = String(ch || '').toLowerCase();
  if (c === 'shopee') return { label: 'SHOPEE', cls: 'bg-orange-500 text-white' };
  if (c === 'tiktok') return { label: 'TIKTOK SHOP', cls: 'bg-slate-900 text-white' };
  if (c === 'lazada') return { label: 'LAZADA', cls: 'bg-blue-600 text-white' };
  if (c === 'reseller') return { label: 'RESELLER', cls: 'bg-violet-600 text-white' };
  return { label: 'AUTO', cls: 'bg-slate-500 text-white' };
}

function playWarehouseSound(
  kind: 'ok' | 'green' | 'cancel_alarm' | 'duplicate' | 'error',
  soundOn: boolean,
  speech?: string | null
) {
  if (!soundOn) return;
  try {
    const ctx = getSharedAudioContext();
    if (ctx) {
      const now = ctx.currentTime;
      if (kind === 'cancel_alarm') {
        // Sirine keras 4x agar operator langsung berhenti!
        [0, 0.14, 0.28, 0.42].forEach((off, idx) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.value = idx % 2 === 0 ? 440 : 210;
          gain.gain.value = 0.28;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + off);
          osc.stop(now + off + 0.11);
        });
      } else if (kind === 'duplicate') {
        // 3x nada peringatan tegas "DOUBLE! DOUBLE! DOUBLE!"
        [0, 0.13, 0.26].forEach((off) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'square';
          osc.frequency.value = 340;
          gain.gain.value = 0.22;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + off);
          osc.stop(now + off + 0.09);
        });
      } else if (kind === 'green') {
        // Nada naik ceria untuk Approved Hijau!
        [
          { off: 0, f: 660 },
          { off: 0.08, f: 880 },
          { off: 0.16, f: 1175 },
        ].forEach(({ off, f }) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = f;
          gain.gain.value = 0.14;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + off);
          osc.stop(now + off + 0.09);
        });
      } else if (kind === 'ok') {
        // Nada konfirmasi OK cepat & jernih
        [
          { off: 0, f: 880 },
          { off: 0.07, f: 1175 },
        ].forEach(({ off, f }) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = f;
          gain.gain.value = 0.13;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + off);
          osc.stop(now + off + 0.07);
        });
      } else {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = 'sawtooth';
        osc.frequency.value = 180;
        gain.gain.value = 0.2;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + 0.22);
      }
    }
  } catch {
    // Abaikan bila audio context diblokir browser
  }

  if (speech && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(speech);
      u.lang = 'id-ID';
      const idVoice = getIndonesianVoice();
      if (idVoice) u.voice = idVoice;
      u.rate = kind === 'ok' ? 1.25 : 1.15;
      u.volume = 1;
      window.speechSynthesis.speak(u);
    } catch {
      // Abaikan
    }
  }
}

export default function WarehouseScannerHub({
  activeSection,
  onChangeSection,
  onOpenHandover,
  operatorName,
  canWrite,
  onSummaryChange,
  onMutated,
}: {
  activeSection: HubSection;
  onChangeSection: (section: HubSection) => void;
  onOpenHandover?: () => void;
  operatorName: string;
  canWrite: boolean;
  onSummaryChange?: (summary: WorkflowSummary) => void;
  onMutated?: () => void;
}) {
  const [data, setData] = useState<WorkflowResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [toast, setToast] = useState<{ type: 'success' | 'error' | 'info'; text: string } | null>(
    null
  );
  const [copiedText, setCopiedText] = useState<string | null>(null);

  // Common scanner controls
  const [focusLock, setFocusLock] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(true);

  // TAB 1: Outbound Scanner state (100% auto-deteksi marketplace & kurir — tanpa filter!)
  const outboundInputRef = useRef<HTMLInputElement>(null);
  const outboundQueueRef = useRef<Array<{ code: string; forceUnknown?: boolean }>>([]);
  const outboundInFlightCountRef = useRef(0);
  const outboundInFlightCodesRef = useRef<Set<string>>(new Set());
  const lastOutboundSubmitRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const [outboundCode, setOutboundCode] = useState('');
  const [outboundQueueLen, setOutboundQueueLen] = useState(0);
  const [checkLiveTikTok, setCheckLiveTikTok] = useState(true);
  const [lastOutbound, setLastOutbound] = useState<OutboundResultCard | null>(null);
  const [outboundSessionFeed, setOutboundSessionFeed] = useState<OutboundResultCard[]>([]);
  const [printedQueueSearch, setPrintedQueueSearch] = useState('');

  // TAB 2: Cek Ulang Batal Telat state
  const [recheckingLive, setRecheckingLive] = useState(false);
  const [lateFilter, setLateFilter] = useState<'all' | 'late_cancel' | 'courier_not_picked_up'>(
    'all'
  );

  // TAB 3: Validasi Fisik (Merah -> Hijau) state
  const valInputRef = useRef<HTMLInputElement>(null);
  const valQueueRef = useRef<string[]>([]);
  const valInFlightCountRef = useRef(0);
  const valInFlightCodesRef = useRef<Set<string>>(new Set());
  const lastValSubmitRef = useRef<{ code: string; at: number }>({ code: '', at: 0 });
  const bgSyncTimerRef = useRef<number | null>(null);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const [valCode, setValCode] = useState('');
  const [valQueueLen, setValQueueLen] = useState(0);
  const [valCondition, setValCondition] = useState<'good' | 'damaged'>('good');
  const [valAutoRestock, setValAutoRestock] = useState(true);
  const [valNote, setValNote] = useState('');
  const [lastValidation, setLastValidation] = useState<ValidationResultCard | null>(null);
  const [justApprovedId, setJustApprovedId] = useState<string | null>(null);
  const [syncingReturns, setSyncingReturns] = useState(false);
  const [importingList, setImportingList] = useState(false);
  const [showPasteModal, setShowPasteModal] = useState(false);
  const [pasteCancelText, setPasteCancelText] = useState('');
  const [pasteCancelChannel, setPasteCancelChannel] = useState<Channel>('shopee');

  // Filter & pagination for Validation Table
  const [valColorFilter, setValColorFilter] = useState<
    'all' | 'red' | 'green' | 'batal_rts_red' | 'gagal_kirim_red' | 'batal_red' | 'retur_red' | 'overdue_red'
  >('all');
  const [valSearch, setValSearch] = useState('');
  const [valPage, setValPage] = useState(1);
  const [valPageSize, setValPageSize] = useState(30);

  const onSummaryChangeRef = useRef(onSummaryChange);
  onSummaryChangeRef.current = onSummaryChange;

  const loadWorkflow = useCallback(async (silent = false, forceFresh = false) => {
    const cacheKey = 'resi:workflow:full';
    if (!silent && !forceFresh) {
      const cached = getClientCache<WorkflowResponse>(cacheKey, 90_000);
      if (cached && cached.ok) {
        setData(cached);
        setLoading(false);
        onSummaryChangeRef.current?.(cached.summary);
        if (getClientCacheAgeMs(cacheKey) < 20_000) return;
      } else {
        setLoading(true);
      }
    } else if (!silent && forceFresh) {
      setLoading(true);
    }
    try {
      const res = await fetch('/api/resi/workflow', { cache: 'no-store' });
      const json = (await res.json()) as WorkflowResponse;
      if (json.ok) {
        setClientCache(cacheKey, json);
        setData(json);
        onSummaryChangeRef.current?.(json.summary);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadWorkflow(false);
  }, [loadWorkflow]);

  // Debounced background sync (3.5 dtk setelah scan terakhir) — nol spam reload berat di tengah burst scan!
  const scheduleWorkflowSync = useCallback(() => {
    if (bgSyncTimerRef.current) window.clearTimeout(bgSyncTimerRef.current);
    bgSyncTimerRef.current = window.setTimeout(() => {
      bgSyncTimerRef.current = null;
      void loadWorkflow(true).then(() => {
        onMutated?.();
      });
    }, 3500);
  }, [loadWorkflow, onMutated]);

  useEffect(() => {
    return () => {
      if (bgSyncTimerRef.current) window.clearTimeout(bgSyncTimerRef.current);
    };
  }, []);

  // Patch optimistik state lokal untuk scan outbound agar counter & daftar langsung update 0ms!
  const applyLocalOutboundSuccess = useCallback(
    (payload: {
      tracking_no: string;
      order_no: string | null;
      channel: string;
      courier: string;
      item_summary: string | null;
      customer_name: string | null;
      operator: string;
    }) => {
      setData((prev) => {
        if (!prev) return prev;
        const cleanTn = payload.tracking_no.toUpperCase();
        const prevPendingItems = prev.printed_pending?.items ?? [];
        const filteredPending = prevPendingItems.filter(
          (it) =>
            it.tracking_no.toUpperCase() !== cleanTn &&
            (!payload.order_no || it.order_no !== payload.order_no)
        );
        const removedPending = prevPendingItems.length - filteredPending.length;

        const nextSummary: WorkflowSummary = {
          ...prev.summary,
          outbound_today: (prev.summary.outbound_today ?? 0) + 1,
          printed_pending_count: Math.max(
            0,
            (prev.summary.printed_pending_count ?? prevPendingItems.length) - removedPending
          ),
        };

        const existingCourierIdx = prev.outbound_today.by_courier.findIndex(
          (c) => c.courier === payload.courier
        );
        const nextByCourier =
          existingCourierIdx >= 0
            ? prev.outbound_today.by_courier.map((c, idx) =>
                idx === existingCourierIdx ? { ...c, count: c.count + 1 } : c
              )
            : [{ courier: payload.courier, count: 1 }, ...prev.outbound_today.by_courier];
        nextByCourier.sort((a, b) => b.count - a.count);

        const newScanItem: OutboundScanItem = {
          id: `local-${Date.now()}-${cleanTn}`,
          tracking_no: cleanTn,
          order_no: payload.order_no,
          channel: payload.channel,
          courier: payload.courier,
          delivery_status: 'shipped',
          shipped_at: new Date().toISOString(),
          scanned_by: payload.operator,
          item_summary: payload.item_summary,
          customer_name: payload.customer_name,
          is_cancelled_alert: false,
        };

        const nextData: WorkflowResponse = {
          ...prev,
          summary: nextSummary,
          outbound_today: {
            ...prev.outbound_today,
            total: (prev.outbound_today.total ?? 0) + 1,
            by_courier: nextByCourier,
            recent_scans: [
              newScanItem,
              ...prev.outbound_today.recent_scans.filter(
                (r) => r.tracking_no.toUpperCase() !== cleanTn
              ),
            ].slice(0, 120),
          },
          ...(prev.printed_pending
            ? {
                printed_pending: {
                  ...prev.printed_pending,
                  total: Math.max(0, prev.printed_pending.total - removedPending),
                  items: filteredPending,
                },
              }
            : {}),
        };
        setClientCache('resi:workflow:full', nextData);
        onSummaryChangeRef.current?.(nextSummary);
        return nextData;
      });
    },
    []
  );

  // Patch optimistik state lokal untuk validasi fisik (Merah -> Hijau) agar tabel & KPI langsung berubah 0ms!
  const applyLocalValidationGreen = useCallback((returnRow: Record<string, unknown> | undefined) => {
    if (!returnRow?.id) return;
    const rowId = String(returnRow.id);
    const nowIso = new Date().toISOString();
    setData((prev) => {
      if (!prev) return prev;
      const idx = prev.validation_queue.findIndex((r) => r.id === rowId);
      let nextQueue: ValidationQueueRow[];
      const nextSummary: WorkflowSummary = { ...prev.summary };

      if (idx >= 0) {
        const old = prev.validation_queue[idx];
        const wasRed = old.color_state === 'red';
        const updated: ValidationQueueRow = {
          ...old,
          arrival_status: 'sudah_datang',
          arrived_at: String(returnRow.arrived_at || nowIso),
          office_scanned: true,
          office_scanned_at: String(returnRow.office_scanned_at || nowIso),
          received_by: returnRow.received_by ? String(returnRow.received_by) : old.received_by,
          validated_by: returnRow.validated_by ? String(returnRow.validated_by) : old.validated_by,
          validated_at: String(returnRow.validated_at || nowIso),
          status: String(returnRow.status || 'valid_restock'),
          color_state: 'green',
          approved: true,
        };
        nextQueue = [
          updated,
          ...prev.validation_queue.filter((r) => r.id !== rowId),
        ];
        if (wasRed) {
          nextSummary.red_validation_count = Math.max(0, nextSummary.red_validation_count - 1);
          nextSummary.green_validation_count = (nextSummary.green_validation_count ?? 0) + 1;
          nextSummary.green_today_count = (nextSummary.green_today_count ?? 0) + 1;
          nextSummary.total_refund_at_risk_red = Math.max(
            0,
            Math.round((nextSummary.total_refund_at_risk_red ?? 0) - Number(old.refund_amount || 0))
          );
          if (old.is_overdue_7d) {
            nextSummary.red_overdue_7d_count = Math.max(0, nextSummary.red_overdue_7d_count - 1);
          }
          if (old.validation_bucket === 'pengiriman_gagal') {
            nextSummary.red_gagal_kirim_count = Math.max(0, (nextSummary.red_gagal_kirim_count ?? 0) - 1);
            nextSummary.red_batal_count = Math.max(0, nextSummary.red_batal_count - 1);
          } else if (old.validation_bucket === 'batal_rts' || old.category === 'batal_gagal') {
            nextSummary.red_batal_rts_count = Math.max(0, (nextSummary.red_batal_rts_count ?? 0) - 1);
            nextSummary.red_batal_count = Math.max(0, nextSummary.red_batal_count - 1);
          } else {
            nextSummary.red_retur_count = Math.max(0, nextSummary.red_retur_count - 1);
          }
        }
      } else {
        const newRow: ValidationQueueRow = {
          id: rowId,
          return_no: String(returnRow.return_no || '-'),
          order_no: String(returnRow.order_no || '-'),
          channel: String(returnRow.channel || 'tiktok'),
          variant_id: returnRow.variant_id ? String(returnRow.variant_id) : null,
          sku: String(returnRow.sku || 'UNKNOWN'),
          qty: Number(returnRow.qty || 1),
          reason: returnRow.reason ? String(returnRow.reason) : null,
          status: String(returnRow.status || 'valid_restock'),
          refund_amount: Number(returnRow.refund_amount || 0),
          original_tracking_no: returnRow.original_tracking_no ? String(returnRow.original_tracking_no) : null,
          return_tracking_no: returnRow.return_tracking_no ? String(returnRow.return_tracking_no) : null,
          courier: returnRow.courier ? String(returnRow.courier) : null,
          arrival_status: 'sudah_datang',
          arrived_at: String(returnRow.arrived_at || nowIso),
          received_by: returnRow.received_by ? String(returnRow.received_by) : null,
          validated_by: returnRow.validated_by ? String(returnRow.validated_by) : null,
          validated_at: String(returnRow.validated_at || nowIso),
          unboxing_note: returnRow.unboxing_note ? String(returnRow.unboxing_note) : null,
          return_kind: returnRow.return_kind ? String(returnRow.return_kind) : 'batal_gagal_kirim',
          marketplace_status: returnRow.marketplace_status ? String(returnRow.marketplace_status) : null,
          item_summary: returnRow.item_summary ? String(returnRow.item_summary) : null,
          buyer_username: returnRow.buyer_username ? String(returnRow.buyer_username) : null,
          office_scanned: true,
          office_scanned_at: String(returnRow.office_scanned_at || nowIso),
          source_format: returnRow.source_format ? String(returnRow.source_format) : null,
          created_at: String(returnRow.created_at || nowIso),
          color_state: 'green',
          approved: true,
          category: returnRow.return_kind === 'retur_pembeli' ? 'retur_pembeli' : 'batal_gagal',
          validation_bucket: returnRow.return_kind === 'retur_pembeli' ? 'retur_pembeli' : 'batal_rts',
          days_waiting: 0,
          is_overdue_7d: false,
        };
        nextQueue = [newRow, ...prev.validation_queue];
        nextSummary.green_validation_count = (nextSummary.green_validation_count ?? 0) + 1;
        nextSummary.green_today_count = (nextSummary.green_today_count ?? 0) + 1;
      }

      const nextData: WorkflowResponse = {
        ...prev,
        summary: nextSummary,
        validation_queue: nextQueue,
      };
      setClientCache('resi:workflow:full', nextData);
      onSummaryChangeRef.current?.(nextSummary);
      return nextData;
    });
  }, []);

  // Auto-focus lock untuk scanner USB agar operator bisa scan beruntun tanpa pegang mouse!
  useEffect(() => {
    if (!focusLock || !canWrite) return;
    const targetRef =
      activeSection === 'outbound'
        ? outboundInputRef
        : activeSection === 'validasi'
          ? valInputRef
          : null;
    if (!targetRef) return;

    targetRef.current?.focus();

    const onKeyDown = (e: KeyboardEvent) => {
      if (showPasteModal) return;
      const active = document.activeElement as HTMLElement | null;
      const editingOther =
        active &&
        active !== targetRef.current &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT' ||
          active.isContentEditable);
      // Jika fokus sebelumnya tertinggal di tombol / luar input (mis. habis klik Refresh/Tarik Paket),
      // segera tarik fokus balik ke input barcode DAN tangkap karakter pertama agar tidak ada 1 huruf pun yang hilang!
      if (!editingOther && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        if (active !== targetRef.current) {
          e.preventDefault();
          targetRef.current?.focus();
          if (activeSection === 'outbound') {
            setOutboundCode((prev) => prev + e.key);
          } else if (activeSection === 'validasi') {
            setValCode((prev) => prev + e.key);
          }
        }
      }
    };
    const onPointerUp = (e: MouseEvent) => {
      if (showPasteModal) return;
      const clicked = e.target as HTMLElement | null;
      if (clicked?.closest('input, textarea, select, [contenteditable="true"], a')) return;
      // Setelah operator klik tombol (Refresh / Suara / dll.), otomatis kembalikan kursor ke kolom scan
      // agar tembakan scanner berikutnya tidak pernah menekan tombol lain / kehilangan huruf pertama.
      window.setTimeout(() => {
        const cur = document.activeElement as HTMLElement | null;
        const editingOther =
          cur &&
          cur !== targetRef.current &&
          (cur.tagName === 'INPUT' ||
            cur.tagName === 'TEXTAREA' ||
            cur.tagName === 'SELECT' ||
            cur.isContentEditable);
        if (!editingOther) {
          targetRef.current?.focus();
        }
      }, 30);
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('mouseup', onPointerUp, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('mouseup', onPointerUp, true);
    };
  }, [activeSection, focusLock, canWrite, showPasteModal]);

  async function handleCopy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedText(text);
      setTimeout(() => setCopiedText(null), 1400);
    } catch {
      // Abaikan
    }
  }

  // =========================================================================
  // PROCESSOR 1: SCAN OUTBOUND (Resi Terkirim + Live Cancel Alarm)
  // Pipeline paralel hingga 3 resi berbeda sekaligus; resi identik tetap antri ketat (anti-double!)
  // =========================================================================
  const MAX_SCAN_CONCURRENCY = 3;

  const processOutboundQueue = useCallback(() => {
    const updateBadge = () =>
      setOutboundQueueLen(outboundQueueRef.current.length + outboundInFlightCountRef.current);

    while (
      outboundInFlightCountRef.current < MAX_SCAN_CONCURRENCY &&
      outboundQueueRef.current.length > 0
    ) {
      // Ambil item pertama yang kode barcodenya tidak sedang diproses (cegah race double-scan resi sama!)
      const nextIdx = outboundQueueRef.current.findIndex(
        (it) => !outboundInFlightCodesRef.current.has(it.code)
      );
      if (nextIdx === -1) break;

      const [nextItem] = outboundQueueRef.current.splice(nextIdx, 1);
      const code = nextItem.code;
      const forceUnknown = Boolean(nextItem.forceUnknown);
      outboundInFlightCountRef.current += 1;
      outboundInFlightCodesRef.current.add(code);
      updateBadge();

      const nowTime = new Date().toLocaleTimeString('id-ID');

      void (async () => {
        try {
          const res = await fetch('/api/resi/workflow', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'scan_outbound',
              code,
              force_unknown: forceUnknown,
              check_live_tiktok: checkLiveTikTok,
              operator_name: operatorName || 'Admin Gudang',
            }),
          });
          const json = await res.json();
          if (!res.ok || !json.ok) {
            playWarehouseSound('error', soundEnabled, 'Gagal scan resi!');
            const card: OutboundResultCard = {
              id: `${Date.now()}-${Math.random()}`,
              result: 'error',
              tracking_no: code,
              order_no: null,
              courier: '-',
              item_summary: null,
              customer_name: null,
              message: json.error || `Gagal memproses resi ${code}`,
              time: nowTime,
            };
            setLastOutbound(card);
            setOutboundSessionFeed((prev) => [card, ...prev.slice(0, 59)]);
            return;
          }

          const resultType = json.result as 'ok' | 'cancelled' | 'duplicate' | 'not_found';
          if (resultType === 'cancelled') {
            playWarehouseSound(
              'cancel_alarm',
              soundEnabled,
              json.speech || 'Batal! Paket batal!'
            );
            scheduleWorkflowSync();
          } else if (resultType === 'duplicate') {
            playWarehouseSound(
              'duplicate',
              soundEnabled,
              json.speech || 'Double! Double! Double!'
            );
          } else if (resultType === 'not_found') {
            playWarehouseSound(
              'error',
              soundEnabled,
              json.speech || 'Resi tidak ditemukan!'
            );
          } else {
            playWarehouseSound('ok', soundEnabled, json.speech || 'Oke');
            applyLocalOutboundSuccess({
              tracking_no: String(json.tracking_no || code),
              order_no: json.order_no ? String(json.order_no) : null,
              channel: json.channel ? String(json.channel) : 'tiktok',
              courier: String(json.courier || '-'),
              item_summary: json.item_summary ? String(json.item_summary) : null,
              customer_name: json.customer_name ? String(json.customer_name) : null,
              operator: operatorName || 'Admin Gudang',
            });
            scheduleWorkflowSync();
          }

          const card: OutboundResultCard = {
            id: `${Date.now()}-${Math.random()}`,
            result: resultType,
            double_reason: json.double_reason,
            tracking_no: String(json.tracking_no || code),
            order_no: json.order_no ? String(json.order_no) : null,
            channel: json.channel ? String(json.channel) : undefined,
            courier: String(json.courier || '-'),
            is_printed: typeof json.is_printed === 'boolean' ? json.is_printed : undefined,
            item_summary: json.item_summary ? String(json.item_summary) : null,
            customer_name: json.customer_name ? String(json.customer_name) : null,
            is_cod: Boolean(json.is_cod),
            buyer_warning: json.buyer_warning ? String(json.buyer_warning) : null,
            message: String(json.message || ''),
            time: nowTime,
          };
          setLastOutbound(card);
          setOutboundSessionFeed((prev) => [card, ...prev.slice(0, 59)]);
        } catch {
          playWarehouseSound('error', soundEnabled);
          setLastOutbound({
            id: `${Date.now()}-err`,
            result: 'error',
            tracking_no: code,
            order_no: null,
            courier: '-',
            item_summary: null,
            customer_name: null,
            message: `Koneksi gagal saat scan ${code}. Coba tembak ulang.`,
            time: nowTime,
          });
        } finally {
          outboundInFlightCountRef.current = Math.max(0, outboundInFlightCountRef.current - 1);
          outboundInFlightCodesRef.current.delete(code);
          updateBadge();
          if (outboundQueueRef.current.length > 0) {
            processOutboundQueue();
          }
        }
      })();
    }
  }, [
    checkLiveTikTok,
    operatorName,
    soundEnabled,
    applyLocalOutboundSuccess,
    scheduleWorkflowSync,
  ]);

  function enqueueOutboundScan(raw: string, forceUnknown = false) {
    const clean = raw.trim().toUpperCase();
    if (!clean) return;
    // Cegah pantulan hardware scanner USB (CR+LF / Enter+Tab dalam <300ms);
    // tembakan paket double sungguhan (>300ms) tetap 100% masuk & membunyikan alarm DOUBLE!
    const nowMs = Date.now();
    if (
      !forceUnknown &&
      lastOutboundSubmitRef.current.code === clean &&
      nowMs - lastOutboundSubmitRef.current.at < 300
    ) {
      return;
    }
    lastOutboundSubmitRef.current = { code: clean, at: nowMs };
    getSharedAudioContext();
    outboundQueueRef.current.push({ code: clean, forceUnknown });
    setOutboundQueueLen(outboundQueueRef.current.length + outboundInFlightCountRef.current);
    outboundInputRef.current?.focus();
    processOutboundQueue();
  }

  function handleSubmitOutbound(e: React.FormEvent) {
    e.preventDefault();
    const clean = (outboundInputRef.current?.value || outboundCode).trim().toUpperCase();
    if (!clean) return;
    if (outboundInputRef.current) outboundInputRef.current.value = '';
    setOutboundCode('');
    enqueueOutboundScan(clean, false);
  }

  // =========================================================================
  // PROCESSOR 2: CEK ULANG BATAL TELAT LIVE KE TIKTOK & SHOPEE
  // =========================================================================
  async function handleRecheckLateCancelsLive() {
    setRecheckingLive(true);
    setToast(null);
    try {
      const res = await fetch('/api/resi/workflow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'recheck_late_cancels_live' }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({
          type: json.late_cancels_found > 0 ? 'info' : 'success',
          text: json.message,
        });
        if (json.late_cancels_found > 0) {
          playWarehouseSound(
            'cancel_alarm',
            soundEnabled,
            `Perhatian! Ditemukan ${json.late_cancels_found} paket batal telat!`
          );
        }
        await loadWorkflow(true, true);
        onMutated?.();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal cek ulang ke TikTok & Shopee Live.' });
      }
    } catch {
      setToast({ type: 'error', text: 'Koneksi bermasalah saat cek ulang TikTok & Shopee Live.' });
    } finally {
      setRecheckingLive(false);
    }
  }

  // =========================================================================
  // PROCESSOR 3: SCAN VALIDASI FISIK RETUR / BATAL (MERAH -> HIJAU AUTO-APPROVE)
  // Pipeline paralel hingga 3 resi berbeda sekaligus + patch UI lokal 0ms + sync background debounce!
  // =========================================================================
  const processValidationQueue = useCallback(() => {
    const updateBadge = () =>
      setValQueueLen(valQueueRef.current.length + valInFlightCountRef.current);

    while (
      valInFlightCountRef.current < MAX_SCAN_CONCURRENCY &&
      valQueueRef.current.length > 0
    ) {
      const nextIdx = valQueueRef.current.findIndex(
        (c) => !valInFlightCodesRef.current.has(c)
      );
      if (nextIdx === -1) break;

      const [code] = valQueueRef.current.splice(nextIdx, 1);
      valInFlightCountRef.current += 1;
      valInFlightCodesRef.current.add(code);
      updateBadge();

      const nowTime = new Date().toLocaleTimeString('id-ID');

      void (async () => {
        try {
          const res = await fetch('/api/resi/workflow', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'scan_validate_arrival',
              code,
              condition: valCondition,
              auto_restock: valAutoRestock,
              note: valNote.trim() || undefined,
              operator_name: operatorName || 'Admin Gudang',
            }),
          });
          const json = await res.json();
          if (!res.ok || !json.ok) {
            playWarehouseSound('error', soundEnabled, 'Gagal validasi resi!');
            setLastValidation({
              id: `${Date.now()}-${Math.random()}`,
              result: 'error',
              tracking_no: code,
              order_no: '-',
              return_no: '-',
              sku: '-',
              item_summary: '-',
              restocked_qty: 0,
              message: json.error || `Gagal validasi ${code}`,
              time: nowTime,
            });
            return;
          }

          if (json.result === 'duplicate') {
            playWarehouseSound(
              'duplicate',
              soundEnabled,
              json.speech || 'Sudah hijau! Paket ini sudah pernah di-approve!'
            );
            setLastValidation({
              id: `${Date.now()}-${Math.random()}`,
              result: 'duplicate',
              tracking_no: String(json.tracking_no || code),
              order_no: String(json.order_no || '-'),
              return_no: String(json.return_no || '-'),
              sku: String(json.sku || '-'),
              item_summary: String(json.item_summary || '-'),
              restocked_qty: 0,
              message: String(json.message || ''),
              time: nowTime,
            });
          } else {
            playWarehouseSound(
              'green',
              soundEnabled,
              json.speech || 'Approved hijau! Paket datang dan cocok!'
            );
            if (json.return_row?.id) {
              setJustApprovedId(String(json.return_row.id));
              setTimeout(() => setJustApprovedId(null), 6000);
              applyLocalValidationGreen(json.return_row);
            }
            scheduleWorkflowSync();
            setLastValidation({
              id: `${Date.now()}-${Math.random()}`,
              result: 'approved_green',
              tracking_no: String(json.tracking_no || code),
              order_no: String(json.order_no || '-'),
              return_no: String(json.return_no || '-'),
              sku: String(json.sku || '-'),
              item_summary: String(json.item_summary || '-'),
              restocked_qty: Number(json.restocked_qty || 0),
              condition: json.condition === 'damaged' ? 'damaged' : 'good',
              message: String(json.message || ''),
              time: nowTime,
            });
          }
        } catch {
          playWarehouseSound('error', soundEnabled);
          setLastValidation({
            id: `${Date.now()}-err`,
            result: 'error',
            tracking_no: code,
            order_no: '-',
            return_no: '-',
            sku: '-',
            item_summary: '-',
            restocked_qty: 0,
            message: `Koneksi bermasalah saat validasi ${code}.`,
            time: nowTime,
          });
        } finally {
          valInFlightCountRef.current = Math.max(0, valInFlightCountRef.current - 1);
          valInFlightCodesRef.current.delete(code);
          updateBadge();
          if (valQueueRef.current.length > 0) {
            processValidationQueue();
          }
        }
      })();
    }
  }, [
    valCondition,
    valAutoRestock,
    valNote,
    operatorName,
    soundEnabled,
    applyLocalValidationGreen,
    scheduleWorkflowSync,
  ]);

  function enqueueValidationScan(raw: string) {
    const clean = raw.trim().toUpperCase();
    if (!clean) return;
    const nowMs = Date.now();
    if (
      lastValSubmitRef.current.code === clean &&
      nowMs - lastValSubmitRef.current.at < 300
    ) {
      return;
    }
    lastValSubmitRef.current = { code: clean, at: nowMs };
    getSharedAudioContext();
    valQueueRef.current.push(clean);
    setValQueueLen(valQueueRef.current.length + valInFlightCountRef.current);
    valInputRef.current?.focus();
    processValidationQueue();
  }

  function handleSubmitValidation(e: React.FormEvent) {
    e.preventDefault();
    const clean = (valInputRef.current?.value || valCode).trim().toUpperCase();
    if (!clean) return;
    if (valInputRef.current) valInputRef.current.value = '';
    setValCode('');
    enqueueValidationScan(clean);
  }

  async function handleSyncReturnsAndCancels() {
    setSyncingReturns(true);
    setToast(null);
    try {
      const res = await fetch('/api/resi/workflow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_returns_and_cancels' }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({ type: 'success', text: json.message });
        await loadWorkflow(true);
        onMutated?.();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal menarik daftar retur & batal.' });
      }
    } finally {
      setSyncingReturns(false);
    }
  }

  // Upload Excel/CSV Daftar Pesanan Batal / Gagal Kirim / Retur dari Seller Center (Shopee/TikTok/Lazada)
  async function handleUploadCancelledExcel(e: React.ChangeEvent<HTMLInputElement>) {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    setImportingList(true);
    setToast(null);
    try {
      const XLSX = await import('xlsx');
      const ab = await file.arrayBuffer();
      const wb = XLSX.read(ab, { type: 'array' });
      const firstSheet = wb.Sheets[wb.SheetNames[0]];
      const rows = XLSX.utils.sheet_to_json<Record<string, unknown>>(firstSheet, {
        defval: '',
      });

      const pickCol = (row: Record<string, unknown>, patterns: string[]): string => {
        for (const [k, v] of Object.entries(row)) {
          const kl = k.toLowerCase();
          if (patterns.some((p) => kl.includes(p))) {
            const sv = String(v ?? '').trim();
            if (sv && sv !== '-') return sv;
          }
        }
        return '';
      };

      const parsedItems = rows
        .map((row) => {
          const tracking = pickCol(row, [
            'tracking',
            'no. resi',
            'no resi',
            'resi',
            'awb',
            'waybill',
          ]);
          const orderNo = pickCol(row, [
            'order id',
            'no. pesanan',
            'no pesanan',
            'order_no',
            'order number',
          ]);
          const sku = pickCol(row, ['seller sku', 'sku', 'nomor referensi sku', 'produk', 'product name']);
          const reason = pickCol(row, ['alasan', 'reason', 'cancel reason', 'status pesanan', 'order status']);
          const buyer = pickCol(row, ['username', 'pembeli', 'buyer', 'recipient']);
          const courier = pickCol(row, ['opsi pengiriman', 'shipping provider', 'kurir', 'ekspedisi']);
          const qtyRaw = Number(pickCol(row, ['quantity', 'jumlah', 'qty']) || 1);
          const isBuyerReturn =
            reason.toLowerCase().includes('pengembalian') ||
            reason.toLowerCase().includes('return');

          return {
            tracking_no: tracking,
            order_no: orderNo,
            sku: sku || undefined,
            qty: Number.isFinite(qtyRaw) && qtyRaw > 0 ? Math.round(qtyRaw) : 1,
            courier: courier || undefined,
            buyer_username: buyer || undefined,
            reason: reason || `Upload File Batal/Retur (${file.name})`,
            return_kind: isBuyerReturn ? 'retur_pembeli' : 'batal_gagal_kirim',
          };
        })
        .filter((it) => it.tracking_no || it.order_no);

      if (parsedItems.length === 0) {
        setToast({
          type: 'error',
          text: 'Kolom No. Resi / No. Pesanan tidak ditemukan di file Excel/CSV tersebut.',
        });
        return;
      }

      const res = await fetch('/api/resi/workflow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import_cancelled_list',
          items: parsedItems,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({ type: 'success', text: json.message });
        await loadWorkflow(true);
        onMutated?.();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal mengimpor file batal/retur.' });
      }
    } catch {
      setToast({ type: 'error', text: 'Gagal membaca file Excel/CSV.' });
    } finally {
      setImportingList(false);
    }
  }

  async function handleSubmitPasteCancelList() {
    const lines = pasteCancelText
      .split(/[\r\n,;]+/)
      .map((x) => x.trim().toUpperCase())
      .filter((x) => x.length >= 6);
    if (lines.length === 0) return;

    setImportingList(true);
    setToast(null);
    try {
      const items = lines.map((code) => {
        const isOrderId = /^\d{15,22}$/.test(code) || /^\d{6}[A-Z0-9]{8}$/.test(code);
        return {
          tracking_no: isOrderId ? '' : code,
          order_no: isOrderId ? code : '',
          channel: pasteCancelChannel,
          reason: 'Daftar Resi Batal / Gagal Kirim (Paste Manual) — Menunggu Scan Fisik',
          return_kind: 'batal_gagal_kirim',
        };
      });
      const res = await fetch('/api/resi/workflow', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'import_cancelled_list', items }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({ type: 'success', text: json.message });
        setPasteCancelText('');
        setShowPasteModal(false);
        await loadWorkflow(true);
        onMutated?.();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal menyimpan daftar resi batal.' });
      }
    } finally {
      setImportingList(false);
    }
  }

  async function handleExportValidationExcel() {
    const rows = data?.validation_queue ?? [];
    if (rows.length === 0) return;
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    const mapRow = (r: ValidationQueueRow) => ({
      Warna_Status: r.color_state === 'green' ? 'HIJAU (APPROVED DATANG)' : 'MERAH (BELUM DATANG)',
      Kategori: r.category === 'batal_gagal' ? 'Batal / Gagal Kirim (RTS)' : 'Retur Pembeli',
      Channel: r.channel.toUpperCase(),
      No_Retur: r.return_no,
      No_Pesanan: r.order_no,
      Resi_Awal: r.original_tracking_no || '-',
      Resi_Balik: r.return_tracking_no || '-',
      Kurir: r.courier || '-',
      Pembeli: r.buyer_username || '-',
      SKU: r.sku,
      Rincian_Barang: r.item_summary || '-',
      Qty: r.qty,
      Nilai_Rp: Number(r.refund_amount || 0),
      Usia_Menunggu_Hari: r.days_waiting,
      Status_Validasi: r.status,
      Validator: r.validated_by || r.received_by || '-',
      Waktu_Scan_Hijau: r.office_scanned_at || r.arrived_at || '-',
      Alasan: r.reason || '-',
    });
    const redRows = rows.filter((r) => r.color_state === 'red').map(mapRow);
    const greenRows = rows.filter((r) => r.color_state === 'green').map(mapRow);
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(redRows.length ? redRows : [{ Info: 'Semua paket sudah datang!' }]),
      'MERAH Belum Datang'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(greenRows.length ? greenRows : [{ Info: 'Belum ada yang di-approve' }]),
      'HIJAU Approved'
    );
    XLSX.writeFile(wb, `SAPAPA-Validasi-Retur-Batal-${new Date().toISOString().slice(0, 10)}.xlsx`);
  }

  // Filtered lists
  const filteredLateCancels = useMemo(() => {
    const list = data?.late_cancels ?? [];
    if (lateFilter === 'all') return list;
    return list.filter((x) => x.alert_type === lateFilter);
  }, [data, lateFilter]);

  const filteredValidation = useMemo(() => {
    const q = valSearch.trim().toLowerCase();
    return (data?.validation_queue ?? []).filter((r) => {
      if (valColorFilter === 'red' && r.color_state !== 'red') return false;
      if (valColorFilter === 'green' && r.color_state !== 'green') return false;
      if (valColorFilter === 'batal_rts_red' && !(r.color_state === 'red' && r.validation_bucket === 'batal_rts')) {
        return false;
      }
      if (valColorFilter === 'gagal_kirim_red' && !(r.color_state === 'red' && r.validation_bucket === 'pengiriman_gagal')) {
        return false;
      }
      if (valColorFilter === 'batal_red' && !(r.color_state === 'red' && r.category === 'batal_gagal')) {
        return false;
      }
      if (valColorFilter === 'retur_red' && !(r.color_state === 'red' && r.category === 'retur_pembeli')) {
        return false;
      }
      if (valColorFilter === 'overdue_red' && !r.is_overdue_7d) return false;

      if (q) {
        return (
          (r.original_tracking_no ?? '').toLowerCase().includes(q) ||
          (r.return_tracking_no ?? '').toLowerCase().includes(q) ||
          r.order_no.toLowerCase().includes(q) ||
          r.return_no.toLowerCase().includes(q) ||
          r.sku.toLowerCase().includes(q) ||
          (r.item_summary ?? '').toLowerCase().includes(q) ||
          (r.buyer_username ?? '').toLowerCase().includes(q) ||
          (r.courier ?? '').toLowerCase().includes(q)
        );
      }
      return true;
    });
  }, [data, valColorFilter, valSearch]);

  const pagedValidation = useMemo(() => {
    if (valPageSize <= 0) return filteredValidation;
    const safePage = Math.min(valPage, Math.max(1, Math.ceil(filteredValidation.length / valPageSize)));
    const start = (safePage - 1) * valPageSize;
    return filteredValidation.slice(start, start + valPageSize);
  }, [filteredValidation, valPage, valPageSize]);

  useEffect(() => {
    setValPage(1);
  }, [valColorFilter, valSearch]);

  const filteredPrintedPending = useMemo(() => {
    const items = data?.printed_pending?.items ?? [];
    const q = printedQueueSearch.trim().toLowerCase();
    if (!q) return items;
    return items.filter(
      (it) =>
        it.tracking_no.toLowerCase().includes(q) ||
        it.order_no.toLowerCase().includes(q) ||
        it.courier.toLowerCase().includes(q) ||
        it.channel.toLowerCase().includes(q) ||
        (it.item_summary ?? '').toLowerCase().includes(q) ||
        (it.customer_name ?? '').toLowerCase().includes(q)
    );
  }, [data, printedQueueSearch]);

  const summary = data?.summary ?? {
    outbound_today: 0,
    printed_pending_count: 0,
    late_cancel_count: 0,
    late_cancel_confirmed: 0,
    courier_unscanned_count: 0,
    red_validation_count: 0,
    red_batal_count: 0,
    red_retur_count: 0,
    red_overdue_7d_count: 0,
    green_validation_count: 0,
    green_today_count: 0,
    total_refund_at_risk_red: 0,
  };

  return (
    <div className="space-y-5">
      {/* Toast Notification */}
      {toast && (
        <div
          className={`p-3.5 rounded-2xl border flex items-center justify-between gap-3 text-xs sm:text-sm font-semibold ${
            toast.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
              : toast.type === 'info'
                ? 'bg-amber-50 border-amber-300 text-amber-950'
                : 'bg-rose-50 border-rose-300 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'success' ? (
              <CheckCircle2 className="w-4 h-4 shrink-0 text-emerald-600" />
            ) : (
              <AlertTriangle className="w-4 h-4 shrink-0" />
            )}
            <span>{toast.text}</span>
          </div>
          <button type="button" onClick={() => setToast(null)} className="p-1 hover:opacity-70">
            <X className="w-4 h-4" />
          </button>
        </div>
      )}

      {/* ================================================================== */}
      {/* SECTION 1: STASIUN SCAN RESI (AUTO-DETEKSI MARKETPLACE & KURIR)    */}
      {/* ================================================================== */}
      {activeSection === 'outbound' && (
        <div className="space-y-5">
          {/* Counter Hari Ini: Menunggu Validasi (Sudah Diprint) + Tervalidasi OK + Per Ekspedisi */}
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-3">
            <div className="bg-gradient-to-br from-amber-600 to-orange-700 text-white rounded-2xl p-4 shadow-sm">
              <div className="text-[11px] font-semibold text-amber-100 uppercase tracking-wide">
                Sudah Diprint · Belum Scan
              </div>
              <p className="mt-1 text-3xl font-black tabular-nums">
                {summary.printed_pending_count ?? data?.printed_pending?.total ?? 0}
              </p>
              <p className="text-[11px] text-amber-100/90 mt-0.5">
                Perlu validasi scanner gudang
              </p>
            </div>
            <div className="bg-gradient-to-br from-slate-900 to-indigo-950 text-white rounded-2xl p-4 shadow-sm">
              <div className="text-[11px] font-semibold text-indigo-200 uppercase tracking-wide">
                Tervalidasi OK Hari Ini
              </div>
              <p className="mt-1 text-3xl font-black tabular-nums">{summary.outbound_today}</p>
              <p className="text-[11px] text-slate-300 mt-0.5">Lolos scan &amp; siap pickup</p>
            </div>
            {(data?.outbound_today.by_courier ?? []).slice(0, 4).map((c) => (
              <div
                key={c.courier}
                className="bg-white rounded-2xl p-4 border border-slate-200/90 shadow-xs"
              >
                <div className="text-[11px] font-bold text-slate-500 flex items-center gap-1.5 truncate">
                  <Truck className="w-3.5 h-3.5 text-indigo-600 shrink-0" />
                  <span className="truncate">{c.courier}</span>
                </div>
                <p className="mt-1.5 text-2xl font-black text-slate-900 tabular-nums">{c.count}</p>
                <p className="text-[10.5px] text-slate-400">paket OK hari ini</p>
              </div>
            ))}
          </div>

          {/* KARTU SCANNER UTAMA (TANPA FILTER MARKETPLACE — AUTO DETEKSI + SUARA OKE / BATAL / DOUBLE!) */}
          <div className="bg-white rounded-3xl border-2 border-slate-900/90 shadow-sm overflow-hidden">
            <div className="bg-slate-900 text-white px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-xl bg-emerald-500/20 border border-emerald-400/30 flex items-center justify-center">
                  <ScanBarcode className="w-5 h-5 text-emerald-400" />
                </span>
                <div>
                  <h2 className="text-sm sm:text-base font-extrabold tracking-tight">
                    Stasiun Scan Resi Warehouse (Auto-Deteksi Tanpa Filter)
                  </h2>
                  <p className="text-[11px] text-slate-300">
                    Langsung tembak barcode paket yang sudah diprint — otomatis deteksi Marketplace &amp; Jasa Kirim. Suara: <strong>&ldquo;Oke&rdquo;</strong> · <strong>&ldquo;Batal!&rdquo;</strong> · <strong>&ldquo;Double! Double! Double!&rdquo;</strong>
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setCheckLiveTikTok(!checkLiveTikTok)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border transition-colors ${
                    checkLiveTikTok
                      ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-200'
                      : 'bg-white/10 border-white/15 text-slate-300'
                  }`}
                  title="Cek langsung status batal terbaru ke API Shopee & TikTok saat scan"
                >
                  <Sparkles className="w-3.5 h-3.5" />
                  Cek Batal Live Shopee/TikTok: {checkLiveTikTok ? 'ON' : 'OFF'}
                </button>
                <button
                  type="button"
                  onClick={() => setFocusLock(!focusLock)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border ${
                    focusLock
                      ? 'bg-indigo-500/25 border-indigo-400/50 text-indigo-100'
                      : 'bg-white/10 border-white/15 text-slate-300'
                  }`}
                >
                  {focusLock ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                  {focusLock ? 'Fokus Terkunci' : 'Fokus Bebas'}
                </button>
                <button
                  type="button"
                  onClick={() => setSoundEnabled(!soundEnabled)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-bold border ${
                    soundEnabled
                      ? 'bg-emerald-500/20 border-emerald-400/50 text-emerald-100'
                      : 'bg-white/10 border-white/15 text-slate-300'
                  }`}
                >
                  {soundEnabled ? (
                    <Volume2 className="w-3.5 h-3.5" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5" />
                  )}
                  {soundEnabled ? 'Suara ON' : 'Mute'}
                </button>
              </div>
            </div>

            <div className="p-5 space-y-4">
              {/* Input Barcode Besar — TANPA FILTER MARKETPLACE! */}
              <form onSubmit={handleSubmitOutbound} className="space-y-3">
                <div className="flex flex-col md:flex-row gap-2.5">
                  <div className="relative flex-1">
                    <ScanBarcode className="w-6 h-6 text-indigo-600 absolute left-4 top-1/2 -translate-y-1/2" />
                    <input
                      ref={outboundInputRef}
                      value={outboundCode}
                      onChange={(e) => setOutboundCode(e.target.value)}
                      onKeyDown={(e) => {
                        // Dukung semua scanner USB/Bluetooth: Enter, NumpadEnter, maupun Tab suffix!
                        // Baca langsung dari e.currentTarget.value agar scanner super-cepat (1-2ms/char) tidak kehilangan karakter terakhir.
                        const rawVal = (e.currentTarget.value || outboundCode).trim().toUpperCase();
                        if (
                          e.key === 'Enter' ||
                          e.key === 'NumpadEnter' ||
                          (e.key === 'Tab' && rawVal.length >= 5)
                        ) {
                          e.preventDefault();
                          if (rawVal) {
                            e.currentTarget.value = '';
                            setOutboundCode('');
                            enqueueOutboundScan(rawVal, false);
                          }
                        }
                      }}
                      disabled={!canWrite}
                      autoComplete="off"
                      placeholder="LANGSUNG TEMBAK BARCODE RESI PAKET (SHOPEE / TIKTOK / SEMUA KURIR)..."
                      className="w-full pl-12 pr-28 py-4 rounded-2xl border-2 border-indigo-300 focus:border-indigo-600 focus:ring-4 focus:ring-indigo-100 text-base sm:text-lg font-mono font-bold uppercase tracking-wider bg-indigo-50/30 focus:bg-white outline-none transition-all"
                    />
                    {outboundQueueLen > 0 && (
                      <span className="absolute right-3 top-1/2 -translate-y-1/2 px-2.5 py-1 rounded-xl bg-indigo-600 text-white text-xs font-bold animate-pulse">
                        Antrian: {outboundQueueLen}
                      </span>
                    )}
                  </div>
                  <button
                    type="submit"
                    disabled={!canWrite || !outboundCode.trim()}
                    className="px-6 py-4 rounded-2xl bg-indigo-600 hover:bg-indigo-700 text-white font-extrabold text-sm shadow-sm disabled:opacity-50 shrink-0"
                  >
                    Validasi Scan
                  </button>
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-emerald-50 border border-emerald-200 text-emerald-800 font-bold text-[11px]">
                      <Sparkles className="w-3.5 h-3.5 text-emerald-600" />
                      Auto-Deteksi Marketplace &amp; Jasa Kirim Aktif (Tanpa Filter)
                    </span>
                    <span className="text-[11px] text-slate-500">
                      Valid → <strong>&ldquo;Oke&rdquo;</strong> · Batal/RTS → <strong>&ldquo;Batal!&rdquo;</strong> · Double → <strong>&ldquo;Double! Double! Double!&rdquo;</strong>
                    </span>
                  </div>
                  <div className="flex items-center gap-2">
                    <span>
                      Operator: <strong className="text-slate-800">{operatorName || 'Admin Gudang'}</strong>
                    </span>
                    <Link
                      href="/pesanan"
                      className="inline-flex items-center gap-1 text-indigo-600 hover:underline font-bold"
                    >
                      Cetak Resi Urut SKU <ArrowRight className="w-3 h-3" />
                    </Link>
                  </div>
                </div>
              </form>

              {/* HASIL SCAN TERAKHIR — BANNER FULL-WIDTH TIDAK MUNGKIN TERLEWAT! */}
              {lastOutbound && (
                <div
                  className={`rounded-2xl p-4 sm:p-5 border-2 transition-all ${
                    lastOutbound.result === 'cancelled'
                      ? 'bg-rose-600 text-white border-rose-800 shadow-lg shadow-rose-600/30 animate-pulse'
                      : lastOutbound.result === 'duplicate'
                        ? 'bg-amber-500 text-white border-amber-700 shadow-lg shadow-amber-500/30 animate-pulse'
                        : lastOutbound.result === 'not_found'
                          ? 'bg-amber-50 text-amber-950 border-amber-400'
                          : lastOutbound.result === 'ok'
                            ? 'bg-emerald-50 text-emerald-950 border-emerald-400'
                            : 'bg-rose-50 text-rose-900 border-rose-300'
                  }`}
                >
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-start gap-3">
                      <div className="mt-0.5 shrink-0">
                        {lastOutbound.result === 'cancelled' ? (
                          <Ban className="w-9 h-9 text-white" />
                        ) : lastOutbound.result === 'duplicate' ? (
                          <AlertTriangle className="w-9 h-9 text-white" />
                        ) : lastOutbound.result === 'not_found' ? (
                          <AlertTriangle className="w-8 h-8 text-amber-600" />
                        ) : lastOutbound.result === 'ok' ? (
                          <CheckCircle2 className="w-8 h-8 text-emerald-600" />
                        ) : (
                          <XCircle className="w-8 h-8 text-rose-600" />
                        )}
                      </div>
                      <div className="space-y-1">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="text-base sm:text-lg font-black tracking-tight">
                            {lastOutbound.result === 'cancelled'
                              ? 'BATAL! PAKET BATAL / RTS — JANGAN SERAHKAN KE KURIR!'
                              : lastOutbound.result === 'duplicate'
                                ? 'DOUBLE! DOUBLE! DOUBLE! — PAKET SUDAH PERNAH DISCAN OK!'
                                : lastOutbound.result === 'not_found'
                                  ? 'RESI TIDAK DITEMUKAN DI DAFTAR PRINT / DATABASE'
                                  : lastOutbound.result === 'ok'
                                    ? 'OKE! PAKET VALID — SIAP DISERAHKAN KE KURIR'
                                    : 'GAGAL SCAN'}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-lg text-xs font-mono font-bold ${
                              lastOutbound.result === 'cancelled' || lastOutbound.result === 'duplicate'
                                ? 'bg-black/25 text-white'
                                : 'bg-white/80 text-slate-900 border border-slate-200'
                            }`}
                          >
                            {lastOutbound.tracking_no}
                          </span>
                          {lastOutbound.channel && lastOutbound.channel !== 'unknown' && (
                            <span
                              className={`px-2 py-0.5 rounded-lg text-[11px] font-extrabold ${
                                formatChannelBadge(lastOutbound.channel).cls
                              }`}
                            >
                              {formatChannelBadge(lastOutbound.channel).label}
                            </span>
                          )}
                          <span
                            className={`px-2 py-0.5 rounded-lg text-[11px] font-bold ${
                              lastOutbound.result === 'cancelled'
                                ? 'bg-white text-rose-700'
                                : lastOutbound.result === 'duplicate'
                                  ? 'bg-white text-amber-800'
                                  : 'bg-slate-900 text-white'
                            }`}
                          >
                            {lastOutbound.courier}
                          </span>
                          {lastOutbound.is_cod && (
                            <span className="px-2 py-0.5 rounded-lg text-[11px] font-bold bg-amber-500 text-white border border-white/40">
                              COD
                            </span>
                          )}
                        </div>
                        <p
                          className={`text-xs sm:text-sm font-semibold ${
                            lastOutbound.result === 'cancelled'
                              ? 'text-rose-100'
                              : lastOutbound.result === 'duplicate'
                                ? 'text-amber-50'
                                : 'text-slate-700'
                          }`}
                        >
                          {lastOutbound.message}
                        </p>
                        {(lastOutbound.item_summary || lastOutbound.customer_name) && (
                          <div
                            className={`text-xs font-bold flex flex-wrap gap-x-4 gap-y-1 pt-0.5 ${
                              lastOutbound.result === 'cancelled' || lastOutbound.result === 'duplicate'
                                ? 'text-white'
                                : 'text-slate-800'
                            }`}
                          >
                            {lastOutbound.item_summary && (
                              <span>📦 Isi: {lastOutbound.item_summary}</span>
                            )}
                            {lastOutbound.customer_name && (
                              <span>👤 Pembeli: {lastOutbound.customer_name}</span>
                            )}
                            {lastOutbound.order_no && (
                              <span className="font-mono">#{lastOutbound.order_no}</span>
                            )}
                          </div>
                        )}
                        {lastOutbound.buyer_warning && (
                          <div className="mt-1.5 inline-flex items-center gap-1.5 px-2.5 py-1 rounded-xl bg-amber-200/90 text-amber-950 text-xs font-bold">
                            <ShieldAlert className="w-3.5 h-3.5 shrink-0" />
                            <span>{lastOutbound.buyer_warning}</span>
                          </div>
                        )}
                      </div>
                    </div>

                    {lastOutbound.result === 'cancelled' && (
                      <button
                        type="button"
                        onClick={() => {
                          setLastOutbound(null);
                          outboundInputRef.current?.focus();
                        }}
                        className="px-4 py-2.5 rounded-xl bg-white text-rose-700 font-black text-xs shadow-sm hover:bg-rose-50 shrink-0"
                      >
                        Tarik Paket &amp; Lanjut Scan
                      </button>
                    )}
                    {lastOutbound.result === 'duplicate' && (
                      <button
                        type="button"
                        onClick={() => {
                          setLastOutbound(null);
                          outboundInputRef.current?.focus();
                        }}
                        className="px-4 py-2.5 rounded-xl bg-white text-amber-800 font-black text-xs shadow-sm hover:bg-amber-50 shrink-0"
                      >
                        Pisahkan Paket Double
                      </button>
                    )}
                    {lastOutbound.result === 'not_found' && canWrite && (
                      <button
                        type="button"
                        onClick={() => enqueueOutboundScan(lastOutbound.tracking_no, true)}
                        className="px-3.5 py-2 rounded-xl bg-amber-600 hover:bg-amber-700 text-white font-bold text-xs shadow-sm shrink-0"
                      >
                        Catat Manual Tetap Kirim
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>
          </div>

          {/* ANTRIAN RESI SUDAH DIPRINT (MENUNGGU SCAN VALIDASI GUDANG) */}
          <div className="bg-white rounded-2xl border border-amber-200/90 p-4 shadow-xs space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h3 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <Package className="w-4 h-4 text-amber-600" />
                  Antrian Resi Sudah Diprint — Menunggu Scan Validasi ({data?.printed_pending?.total ?? 0})
                </h3>
                <div className="flex flex-wrap items-center gap-1.5 mt-1">
                  {(data?.printed_pending?.by_channel ?? []).map((ch) => (
                    <span
                      key={ch.channel}
                      className={`px-2 py-0.5 rounded-md text-[10px] font-bold ${formatChannelBadge(ch.channel).cls}`}
                    >
                      {formatChannelBadge(ch.channel).label}: {ch.count}
                    </span>
                  ))}
                  {(data?.printed_pending?.by_courier ?? []).slice(0, 5).map((cr) => (
                    <span
                      key={cr.courier}
                      className="px-2 py-0.5 rounded-md bg-slate-100 text-slate-700 border border-slate-200 text-[10px] font-semibold"
                    >
                      {cr.courier}: {cr.count}
                    </span>
                  ))}
                </div>
              </div>
              <div className="flex items-center gap-2">
                <div className="relative">
                  <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    value={printedQueueSearch}
                    onChange={(e) => setPrintedQueueSearch(e.target.value)}
                    placeholder="Cari resi / kurir / SKU..."
                    className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs w-48"
                  />
                </div>
                <button
                  type="button"
                  onClick={() => loadWorkflow(false, true)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl border border-slate-200 text-[11px] font-semibold text-slate-700 hover:bg-slate-50"
                >
                  <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                  Refresh
                </button>
              </div>
            </div>
            {filteredPrintedPending.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-400">
                Semua resi yang sudah diprint telah divalidasi oleh scanner gudang!
              </div>
            ) : (
              <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-2 max-h-64 overflow-y-auto pr-1">
                {filteredPrintedPending.slice(0, 90).map((it) => {
                  const chBadge = formatChannelBadge(it.channel);
                  return (
                    <div
                      key={it.id}
                      className="p-2.5 rounded-xl border border-amber-200/80 bg-amber-50/40 text-xs flex items-start justify-between gap-2"
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-extrabold ${chBadge.cls}`}>
                            {chBadge.label}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-bold text-slate-700">
                            {it.courier}
                          </span>
                          <span className="font-mono font-bold text-slate-900">{it.tracking_no}</span>
                        </div>
                        <p className="text-[11px] text-slate-600 truncate mt-1">
                          {it.item_summary || `#${it.order_no}`}
                        </p>
                      </div>
                      <span className="text-[10px] text-amber-700 font-semibold shrink-0">
                        Belum Scan
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Grid Bawah: Log Scan Sesi Ini + Scan Hari Ini dari DB */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">
                  Log Scan Sesi Ini ({outboundSessionFeed.length})
                </h3>
                {outboundSessionFeed.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setOutboundSessionFeed([])}
                    className="text-[11px] font-semibold text-slate-500 hover:text-slate-800"
                  >
                    Bersihkan Log
                  </button>
                )}
              </div>
              {outboundSessionFeed.length === 0 ? (
                <div className="py-10 text-center text-xs text-slate-400">
                  Siap menerima tembakan USB barcode scanner. Setiap paket langsung tampil di sini.
                </div>
              ) : (
                <div className="space-y-2 max-h-80 overflow-y-auto pr-1">
                  {outboundSessionFeed.map((item) => (
                    <div
                      key={item.id}
                      className={`p-2.5 rounded-xl border text-xs flex items-start justify-between gap-2 ${
                        item.result === 'cancelled'
                          ? 'bg-rose-50 border-rose-300 text-rose-900'
                          : item.result === 'duplicate'
                            ? 'bg-amber-50 border-amber-300 text-amber-900'
                            : item.result === 'ok'
                              ? 'bg-emerald-50/70 border-emerald-200 text-emerald-950'
                              : 'bg-slate-50 border-slate-200 text-slate-700'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap font-bold">
                          <span className="font-mono">{item.tracking_no}</span>
                          {item.channel && item.channel !== 'unknown' && (
                            <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-extrabold ${formatChannelBadge(item.channel).cls}`}>
                              {formatChannelBadge(item.channel).label}
                            </span>
                          )}
                          <span className="px-1.5 py-0.5 rounded bg-white/80 text-[10px] border border-slate-200 text-slate-800">
                            {item.courier}
                          </span>
                          {item.result === 'cancelled' && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px]">
                              BATAL!
                            </span>
                          )}
                          {item.result === 'duplicate' && (
                            <span className="px-1.5 py-0.5 rounded bg-amber-600 text-white text-[10px]">
                              DOUBLE!
                            </span>
                          )}
                          {item.result === 'not_found' && (
                            <span className="px-1.5 py-0.5 rounded bg-slate-700 text-white text-[10px]">
                              TIDAK DITEMUKAN
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] opacity-85 truncate mt-0.5">
                          {item.item_summary || item.message}
                        </p>
                      </div>
                      <span className="text-[10px] font-mono opacity-70 shrink-0">{item.time}</span>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="bg-white rounded-2xl border border-slate-200/90 p-4 shadow-xs space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">
                  Paket Terkirim Hari Ini ({data?.outbound_today.recent_scans.length ?? 0})
                </h3>
                <div className="flex items-center gap-3">
                  {onOpenHandover && (
                    <button
                      type="button"
                      onClick={onOpenHandover}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-[#1C1B19] hover:bg-[#2C2A27] text-white text-[11px] font-semibold"
                    >
                      Berita Acara Kurir <ArrowRight className="w-3 h-3" />
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => loadWorkflow(false, true)}
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-700 hover:underline"
                  >
                    <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} />
                    Refresh
                  </button>
                </div>
              </div>
              <div className="space-y-1.5 max-h-80 overflow-y-auto pr-1">
                {(data?.outbound_today.recent_scans ?? []).length === 0 ? (
                  <div className="py-10 text-center text-xs text-slate-400">
                    Belum ada paket yang discan terkirim hari ini.
                  </div>
                ) : (
                  (data?.outbound_today.recent_scans ?? []).map((s) => (
                    <div
                      key={s.id}
                      className={`p-2.5 rounded-xl border text-xs flex items-center justify-between gap-2 ${
                        s.is_cancelled_alert
                          ? 'bg-rose-50 border-rose-300'
                          : 'bg-slate-50/70 border-slate-200/80'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono font-bold text-slate-900">{s.tracking_no}</span>
                          <span className={`px-1.5 py-0.5 rounded text-[9.5px] font-extrabold ${formatChannelBadge(s.channel).cls}`}>
                            {formatChannelBadge(s.channel).label}
                          </span>
                          <span className="px-1.5 py-0.5 rounded bg-white border border-slate-200 text-[10px] font-semibold text-slate-700">
                            {s.courier}
                          </span>
                          {s.is_cancelled_alert && (
                            <span className="px-1.5 py-0.5 rounded bg-rose-600 text-white text-[10px] font-bold">
                              BATAL — CEK ULANG!
                            </span>
                          )}
                        </div>
                        <p className="text-[11px] text-slate-600 truncate mt-0.5">
                          {s.item_summary || s.order_no || '-'} {s.scanned_by ? `· ${s.scanned_by}` : ''}
                        </p>
                      </div>
                      <span className="text-[10px] text-slate-400 font-mono shrink-0">
                        {s.shipped_at
                          ? new Date(s.shipped_at).toLocaleTimeString('id-ID', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : '-'}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* SECTION 2: CEK ULANG BATAL TELAT & GAGAL SCAN JASA KIRIM           */}
      {/* ================================================================== */}
      {activeSection === 'batal_telat' && (
        <div className="space-y-5">
          {/* Header Action Radar — Warm Stone Gradient Tenang */}
          <div className="bg-gradient-to-br from-white via-[#FAF8F4] to-[#F3EFE7] rounded-3xl border border-[#E5E1D8] p-5 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-1 max-w-2xl">
              <div className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-[#F1EDE5] border border-[#DDD7CB] text-slate-700 text-[11px] font-semibold">
                <AlertTriangle className="w-3.5 h-3.5 text-slate-600" />
                Tahap 3 · Radar Batal Telat &amp; Gagal Scan Jasa Kirim
              </div>
              <h2 className="text-lg font-extrabold text-slate-900">
                Cek Ulang Paket Sudah Scan Gudang tapi Batal Telat / Gagal Scan Kurir
              </h2>
              <p className="text-xs sm:text-sm text-slate-600">
                Jika paket sudah telanjur discan kita lalu notif batal baru masuk (atau tidak ter-scan oleh kurir pickup &gt;4 jam), sistem mendeteksinya otomatis dan mendorong paket batal masuk antrian <strong>Validasi Fisik (Merah → Hijau)</strong>.
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <button
                type="button"
                disabled={recheckingLive || !canWrite}
                onClick={handleRecheckLateCancelsLive}
                className="inline-flex items-center gap-2 px-4 py-3 rounded-2xl bg-gradient-to-b from-[#282623] to-[#151413] hover:from-[#33312D] hover:to-[#1E1D1B] text-[#FAF9F6] text-xs sm:text-sm font-bold shadow-xs disabled:opacity-60 transition-colors"
              >
                <RefreshCw className={`w-4 h-4 ${recheckingLive ? 'animate-spin' : ''}`} />
                {recheckingLive
                  ? 'Mengecek Live TikTok & Shopee...'
                  : 'Cek Ulang Batal Telat (TikTok & Shopee Live)'}
              </button>
              <button
                type="button"
                onClick={() => onChangeSection('validasi')}
                className="inline-flex items-center gap-1.5 px-3.5 py-3 rounded-2xl bg-white hover:bg-[#F3F0EA] border border-[#DFDAD0] text-slate-800 text-xs font-semibold"
              >
                <ScanBarcode className="w-4 h-4 text-slate-600" />
                Buka Validasi Merah → Hijau
              </button>
            </div>
          </div>

          {/* KPI Filter Strip */}
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <button
              type="button"
              onClick={() => setLateFilter('all')}
              className={`text-left rounded-2xl p-4 border-2 transition-all ${
                lateFilter === 'all'
                  ? 'bg-slate-900 text-white border-slate-900'
                  : 'bg-white border-slate-200 hover:border-slate-300'
              }`}
            >
              <div className="text-xs font-bold opacity-80">Total Perlu Dicek Ulang</div>
              <p className="mt-1 text-3xl font-black tabular-nums">{summary.late_cancel_count}</p>
              <p className="text-[11px] opacity-75 mt-0.5">Gabungan batal telat + belum scan kurir</p>
            </button>

            <button
              type="button"
              onClick={() => setLateFilter('late_cancel')}
              className={`text-left rounded-2xl p-4 border-2 transition-all ${
                lateFilter === 'late_cancel'
                  ? 'bg-rose-600 text-white border-rose-700'
                  : 'bg-rose-50/70 border-rose-200 text-rose-950 hover:border-rose-400'
              }`}
            >
              <div className="text-xs font-bold flex items-center gap-1.5">
                <Ban className="w-4 h-4" />
                Batal Telat (Terkonfirmasi)
              </div>
              <p className="mt-1 text-3xl font-black tabular-nums">
                {summary.late_cancel_confirmed ?? 0}
              </p>
              <p className="text-[11px] opacity-80 mt-0.5">
                Sudah scan gudang lalu batal — wajib tarik &amp; scan fisik
              </p>
            </button>

            <button
              type="button"
              onClick={() => setLateFilter('courier_not_picked_up')}
              className={`text-left rounded-2xl p-4 border-2 transition-all ${
                lateFilter === 'courier_not_picked_up'
                  ? 'bg-amber-600 text-white border-amber-700'
                  : 'bg-amber-50/70 border-amber-200 text-amber-950 hover:border-amber-400'
              }`}
            >
              <div className="text-xs font-bold flex items-center gap-1.5">
                <Clock className="w-4 h-4" />
                Belum Discan Kurir (&gt;4 Jam)
              </div>
              <p className="mt-1 text-3xl font-black tabular-nums">
                {summary.courier_unscanned_count}
              </p>
              <p className="text-[11px] opacity-80 mt-0.5">
                Rawan gagal scan pickup / paket tertinggal di gudang
              </p>
            </button>
          </div>

          {/* Tabel Daftar Cek Ulang */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            {filteredLateCancels.length === 0 ? (
              <div className="py-14 px-4 text-center space-y-2">
                <CheckCircle2 className="w-10 h-10 text-emerald-500 mx-auto" />
                <p className="text-sm font-bold text-slate-800">
                  Aman! Tidak ada paket Batal Telat atau Gagal Scan Kurir yang tertunda.
                </p>
                <p className="text-xs text-slate-500">
                  Klik tombol &ldquo;Cek Ulang Batal Telat (TikTok &amp; Shopee Live)&rdquo; kapan saja setelah kurir selesai pickup.
                </p>
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-bold">Jenis Peringatan</th>
                      <th className="text-left px-4 py-3 font-bold">No. Resi &amp; Pesanan</th>
                      <th className="text-left px-4 py-3 font-bold">Kurir &amp; Isi Paket</th>
                      <th className="text-left px-4 py-3 font-bold">Scan Gudang</th>
                      <th className="text-left px-4 py-3 font-bold">Status Validasi Fisik</th>
                      <th className="text-right px-4 py-3 font-bold">Aksi</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {filteredLateCancels.map((row) => (
                      <tr
                        key={row.shipment_id}
                        className={
                          row.alert_type === 'late_cancel'
                            ? 'bg-rose-50/70 hover:bg-rose-100/60 border-l-4 border-l-rose-600'
                            : 'bg-amber-50/50 hover:bg-amber-100/50 border-l-4 border-l-amber-500'
                        }
                      >
                        <td className="px-4 py-3">
                          <span
                            className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-full text-[11px] font-extrabold ${
                              row.alert_type === 'late_cancel'
                                ? 'bg-rose-600 text-white'
                                : 'bg-amber-500 text-white'
                            }`}
                          >
                            {row.alert_type === 'late_cancel' ? 'BATAL TELAT' : 'BELUM SCAN KURIR'}
                          </span>
                          <p className="text-[11px] text-slate-600 mt-1 max-w-xs">
                            {row.alert_label}
                          </p>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-1.5">
                            <span className="font-mono font-extrabold text-slate-900">
                              {row.tracking_no}
                            </span>
                            <button
                              type="button"
                              onClick={() => handleCopy(row.tracking_no)}
                              className="p-1 rounded hover:bg-white text-slate-500"
                              title="Salin resi"
                            >
                              {copiedText === row.tracking_no ? (
                                <Check className="w-3.5 h-3.5 text-emerald-600" />
                              ) : (
                                <Copy className="w-3.5 h-3.5" />
                              )}
                            </button>
                          </div>
                          {row.order_no && (
                            <p className="font-mono text-[11px] text-slate-500">#{row.order_no}</p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded bg-white border border-slate-200 font-bold text-slate-800">
                            {row.courier}
                          </span>
                          <p className="text-[11px] text-slate-700 font-medium mt-1 max-w-xs truncate">
                            {row.item_summary || '-'}
                          </p>
                          {row.customer_name && (
                            <p className="text-[10.5px] text-slate-500">{row.customer_name}</p>
                          )}
                        </td>
                        <td className="px-4 py-3">
                          <div className="font-semibold text-slate-800">
                            {row.scanned_by || 'Tim Gudang'}
                          </div>
                          <div className="text-[11px] text-slate-500">
                            {row.hours_since_scan} jam lalu
                          </div>
                        </td>
                        <td className="px-4 py-3">
                          {row.validation_color === 'green' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-600 text-white text-[11px] font-bold">
                              🟢 HIJAU · Approved
                            </span>
                          ) : row.validation_color === 'red' ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-600 text-white text-[11px] font-bold">
                              🔴 MERAH · Belum Scan Fisik
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-slate-200 text-slate-700 text-[11px] font-semibold">
                              Pantau Pickup Kurir
                            </span>
                          )}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setValCode(row.tracking_no);
                              onChangeSection('validasi');
                            }}
                            className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-[11px] font-bold"
                          >
                            <ScanBarcode className="w-3.5 h-3.5" />
                            Validasi Fisik
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        </div>
      )}

      {/* ================================================================== */}
      {/* SECTION 3: VALIDASI FISIK RETUR, PENGEMBALIAN & BATAL (MERAH->HIJAU) */}
      {/* ================================================================== */}
      {activeSection === 'validasi' && (
        <div className="space-y-5">
          {/* 4 KPI MERAH VS HIJAU — Lembut di Mata namun Jelas Kontrasnya */}
          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            <button
              type="button"
              onClick={() => setValColorFilter('red')}
              className={`text-left rounded-2xl p-4 border transition-all ${
                valColorFilter === 'red'
                  ? 'bg-gradient-to-br from-rose-700 to-rose-800 text-white border-rose-800 shadow-sm'
                  : 'bg-gradient-to-b from-white to-rose-50/60 border-rose-200/90 text-slate-900 hover:border-rose-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold">
                <span className={valColorFilter === 'red' ? 'text-rose-100' : 'text-rose-700'}>
                  🔴 MERAH · BELUM DATANG
                </span>
                <AlertTriangle className={`w-4 h-4 ${valColorFilter === 'red' ? 'text-rose-200' : 'text-rose-500'}`} />
              </div>
              <p className="mt-1.5 text-3xl font-black tabular-nums">
                {summary.red_validation_count}
              </p>
              <p className="text-[11px] opacity-80 mt-0.5 tabular-nums">
                Belum sampai kantor · {formatRupiah(summary.total_refund_at_risk_red)}
              </p>
            </button>

            <button
              type="button"
              onClick={() => setValColorFilter('green')}
              className={`text-left rounded-2xl p-4 border transition-all ${
                valColorFilter === 'green'
                  ? 'bg-gradient-to-br from-emerald-700 to-emerald-800 text-white border-emerald-800 shadow-sm'
                  : 'bg-gradient-to-b from-white to-emerald-50/60 border-emerald-200/90 text-slate-900 hover:border-emerald-300'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-bold">
                <span className={valColorFilter === 'green' ? 'text-emerald-100' : 'text-emerald-700'}>
                  🟢 HIJAU · APPROVED DATANG
                </span>
                <CheckCircle2 className={`w-4 h-4 ${valColorFilter === 'green' ? 'text-emerald-200' : 'text-emerald-600'}`} />
              </div>
              <p className="mt-1.5 text-3xl font-black tabular-nums">
                {summary.green_validation_count}
              </p>
              <p className="text-[11px] opacity-80 mt-0.5">
                Hari ini approved: <strong>+{summary.green_today_count} paket</strong>
              </p>
            </button>

            <button
              type="button"
              onClick={() => setValColorFilter('batal_red')}
              className={`text-left rounded-2xl p-4 border transition-all ${
                valColorFilter === 'batal_red'
                  ? 'bg-gradient-to-br from-[#23211E] to-[#131211] text-white border-[#131211]'
                  : 'bg-gradient-to-b from-white to-[#FAF8F4] border-[#E5E1D8] text-slate-900 hover:border-[#CFC9BC]'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-semibold opacity-80">
                <span>Batal RTS &amp; Pengiriman Gagal</span>
                <Package className="w-4 h-4 opacity-70" />
              </div>
              <p className="mt-1.5 text-3xl font-black tabular-nums">{summary.red_batal_count}</p>
              <p className="text-[11px] opacity-75 mt-0.5">
                Batal RTS: <strong>{summary.red_batal_rts_count ?? 0}</strong> · Gagal Kirim:{' '}
                <strong>{summary.red_gagal_kirim_count ?? 0}</strong> · Retur:{' '}
                <strong>{summary.red_retur_count}</strong>
              </p>
            </button>

            <button
              type="button"
              onClick={() => setValColorFilter('overdue_red')}
              className={`text-left rounded-2xl p-4 border transition-all ${
                valColorFilter === 'overdue_red'
                  ? 'bg-gradient-to-br from-[#23211E] to-[#131211] text-white border-[#131211]'
                  : 'bg-gradient-to-b from-white to-[#FAF8F4] border-[#E5E1D8] text-slate-900 hover:border-[#CFC9BC]'
              }`}
            >
              <div className="flex items-center justify-between text-xs font-semibold opacity-80">
                <span>Overdue &gt;7 Hari (Klaim Kurir)</span>
                <ShieldAlert className="w-4 h-4 opacity-70" />
              </div>
              <p className="mt-1.5 text-3xl font-black tabular-nums">
                {summary.red_overdue_7d_count}
              </p>
              <p className="text-[11px] opacity-75 mt-0.5">
                Merah &gt;7 hari belum datang — segera klaim
              </p>
            </button>
          </div>

          {/* STASIUN SCANNER VALIDASI FISIK — Obsidian Velvet Header Tenang */}
          <div className="bg-white rounded-3xl border border-[#DAD4C8] shadow-sm overflow-hidden">
            <div className="bg-gradient-to-r from-[#1F1E1C] via-[#171615] to-[#11100F] text-[#FAF9F6] px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <span className="w-9 h-9 rounded-xl bg-white/10 border border-white/15 flex items-center justify-center">
                  <ScanBarcode className="w-5 h-5 text-emerald-400" />
                </span>
                <div>
                  <h2 className="text-sm sm:text-base font-bold">
                    Scanner Validasi Fisik Paket Retur, Pengembalian &amp; Batal (Merah → Hijau)
                  </h2>
                  <p className="text-[11px] text-stone-300">
                    Tembak resi paket yang baru datang dari jasa kirim — jika cocok langsung <strong>OTOMATIS APPROVED HIJAU</strong> &amp; stok masuk! Yang belum datang tetap <strong>MERAH</strong>.
                  </p>
                </div>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => setFocusLock(!focusLock)}
                  className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border ${
                    focusLock
                      ? 'bg-white text-slate-900 border-white'
                      : 'bg-white/10 text-stone-200 border-white/20'
                  }`}
                >
                  {focusLock ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
                  {focusLock ? 'Fokus Terkunci' : 'Fokus Bebas'}
                </button>
                <button
                  type="button"
                  onClick={() => setSoundEnabled(!soundEnabled)}
                  className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl text-[11px] font-semibold border bg-white/10 text-stone-200 border-white/20"
                >
                  {soundEnabled ? (
                    <Volume2 className="w-3.5 h-3.5" />
                  ) : (
                    <VolumeX className="w-3.5 h-3.5" />
                  )}
                  {soundEnabled ? 'Suara ON' : 'Mute'}
                </button>
              </div>
            </div>

            <div className="p-5 space-y-4">
              {/* Kondisi Barang + Auto Restock */}
              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setValCondition('good')}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold border-2 transition-all ${
                      valCondition === 'good'
                        ? 'bg-emerald-600 text-white border-emerald-700 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-emerald-50'
                    }`}
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    Kondisi Bagus (Auto-Approve Hijau + Restock)
                  </button>
                  <button
                    type="button"
                    onClick={() => setValCondition('damaged')}
                    className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-extrabold border-2 transition-all ${
                      valCondition === 'damaged'
                        ? 'bg-orange-600 text-white border-orange-700 shadow-xs'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-orange-50'
                    }`}
                  >
                    <AlertTriangle className="w-4 h-4" />
                    Barang Rusak / Cacat (Approve Hijau Tanpa Restock)
                  </button>
                </div>

                {valCondition === 'good' && (
                  <label className="inline-flex items-center gap-2 text-xs font-bold text-slate-700 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={valAutoRestock}
                      onChange={(e) => setValAutoRestock(e.target.checked)}
                      className="w-4 h-4 rounded border-emerald-400 text-emerald-600"
                    />
                    <span>Otomatis tambah stok (+qty) saat scan</span>
                  </label>
                )}
              </div>

              {/* Input Scan Validasi Besar */}
              <form onSubmit={handleSubmitValidation} className="flex flex-col md:flex-row gap-2.5">
                <div className="relative flex-1">
                  <ScanBarcode className="w-6 h-6 text-emerald-600 absolute left-4 top-1/2 -translate-y-1/2" />
                  <input
                    ref={valInputRef}
                    value={valCode}
                    onChange={(e) => setValCode(e.target.value)}
                    onKeyDown={(e) => {
                      // Dukung semua scanner USB/Bluetooth: Enter, NumpadEnter, maupun Tab suffix!
                      const rawVal = (e.currentTarget.value || valCode).trim().toUpperCase();
                      if (
                        e.key === 'Enter' ||
                        e.key === 'NumpadEnter' ||
                        (e.key === 'Tab' && rawVal.length >= 5)
                      ) {
                        e.preventDefault();
                        if (rawVal) {
                          e.currentTarget.value = '';
                          setValCode('');
                          enqueueValidationScan(rawVal);
                        }
                      }
                    }}
                    disabled={!canWrite}
                    autoComplete="off"
                    placeholder="TEMBAK BARCODE RESI RETUR / RESI AWAL / NO. PESANAN PAKET YANG DATANG..."
                    className="w-full pl-12 pr-28 py-4 rounded-2xl border-2 border-emerald-400 focus:border-emerald-600 focus:ring-4 focus:ring-emerald-100 text-base sm:text-lg font-mono font-bold uppercase tracking-wider bg-emerald-50/40 focus:bg-white outline-none transition-all"
                  />
                  {valQueueLen > 0 && (
                    <span className="absolute right-3 top-1/2 -translate-y-1/2 px-2.5 py-1 rounded-xl bg-emerald-600 text-white text-xs font-bold animate-pulse">
                      Antrian: {valQueueLen}
                    </span>
                  )}
                </div>
                <input
                  value={valNote}
                  onChange={(e) => setValNote(e.target.value)}
                  placeholder="Catatan unboxing (opsional)"
                  className="md:w-56 px-3.5 py-3 rounded-2xl border border-slate-200 text-xs"
                />
                <button
                  type="submit"
                  disabled={!canWrite || !valCode.trim()}
                  className="px-6 py-4 rounded-2xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-sm shadow-sm disabled:opacity-50 shrink-0"
                >
                  Approve Hijau
                </button>
              </form>

              {/* Banner Hasil Scan Validasi Terakhir */}
              {lastValidation && (
                <div
                  className={`rounded-2xl p-4 border-2 flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
                    lastValidation.result === 'approved_green'
                      ? 'bg-emerald-600 text-white border-emerald-800 shadow-md shadow-emerald-600/20'
                      : lastValidation.result === 'duplicate'
                        ? 'bg-amber-100 text-amber-950 border-amber-400'
                        : 'bg-rose-50 text-rose-900 border-rose-300'
                  }`}
                >
                  <div className="flex items-start gap-3">
                    {lastValidation.result === 'approved_green' ? (
                      <CheckCircle2 className="w-8 h-8 text-white shrink-0 mt-0.5" />
                    ) : lastValidation.result === 'duplicate' ? (
                      <AlertTriangle className="w-7 h-7 text-amber-600 shrink-0 mt-0.5" />
                    ) : (
                      <XCircle className="w-7 h-7 text-rose-600 shrink-0 mt-0.5" />
                    )}
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-base font-black">
                          {lastValidation.result === 'approved_green'
                            ? '🟢 APPROVED HIJAU — PAKET COCOK & DITERIMA!'
                            : lastValidation.result === 'duplicate'
                              ? 'SUDAH HIJAU SEBELUMNYA (ANTI DOUBLE RESTOCK)'
                              : 'GAGAL VALIDASI'}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-lg font-mono text-xs font-bold ${
                            lastValidation.result === 'approved_green'
                              ? 'bg-black/20 text-white'
                              : 'bg-white text-slate-900 border border-slate-200'
                          }`}
                        >
                          {lastValidation.tracking_no}
                        </span>
                        {lastValidation.restocked_qty > 0 && (
                          <span className="px-2.5 py-0.5 rounded-full bg-white text-emerald-800 text-xs font-black">
                            +{lastValidation.restocked_qty} pcs Masuk Stok!
                          </span>
                        )}
                      </div>
                      <p
                        className={`text-xs sm:text-sm font-semibold mt-0.5 ${
                          lastValidation.result === 'approved_green'
                            ? 'text-emerald-50'
                            : 'text-slate-700'
                        }`}
                      >
                        {lastValidation.message}
                      </p>
                    </div>
                  </div>
                  <span className="text-xs font-mono opacity-80 shrink-0">{lastValidation.time}</span>
                </div>
              )}

              {/* Bar Tarik Data & Upload Daftar Batal/Retur dari Marketplace */}
              <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100">
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    disabled={syncingReturns || !canWrite}
                    onClick={handleSyncReturnsAndCancels}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-600 hover:bg-indigo-700 text-white text-xs font-bold shadow-xs disabled:opacity-60"
                  >
                    <RotateCcw className={`w-3.5 h-3.5 ${syncingReturns ? 'animate-spin' : ''}`} />
                    {syncingReturns ? 'Menarik TikTok & Shopee...' : 'Tarik Retur & Batal (TikTok & Shopee Live)'}
                  </button>

                  <input
                    ref={fileInputRef}
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    onChange={handleUploadCancelledExcel}
                    className="hidden"
                  />
                  <button
                    type="button"
                    disabled={importingList || !canWrite}
                    onClick={() => fileInputRef.current?.click()}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-rose-50 hover:bg-rose-100 border border-rose-200 text-rose-800 text-xs font-bold disabled:opacity-60"
                    title="Upload file Excel/CSV pesanan batal atau pengembalian yang didownload dari Shopee/TikTok/Lazada"
                  >
                    <UploadCloud className="w-3.5 h-3.5" />
                    {importingList
                      ? 'Mengimpor...'
                      : 'Upload Excel Batal/Retur (Shopee/TikTok/Lazada)'}
                  </button>

                  <button
                    type="button"
                    disabled={!canWrite}
                    onClick={() => setShowPasteModal(true)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-bold"
                  >
                    <FileSpreadsheet className="w-3.5 h-3.5" />
                    Tempel Resi Batal
                  </button>
                </div>

                <button
                  type="button"
                  onClick={handleExportValidationExcel}
                  disabled={(data?.validation_queue ?? []).length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-slate-700 text-xs font-bold disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Merah &amp; Hijau (.xlsx)
                </button>
              </div>
            </div>
          </div>

          {/* Filter & Daftar Paket MERAH vs HIJAU */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-100 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-1.5">
                {[
                  {
                    key: 'all' as const,
                    label: `Semua (${(data?.validation_queue ?? []).length})`,
                    cls: 'bg-slate-900 text-white',
                  },
                  {
                    key: 'red' as const,
                    label: `🔴 Merah Belum Datang (${summary.red_validation_count})`,
                    cls: 'bg-rose-600 text-white',
                  },
                  {
                    key: 'green' as const,
                    label: `🟢 Hijau Approved (${summary.green_validation_count})`,
                    cls: 'bg-emerald-600 text-white',
                  },
                  {
                    key: 'batal_rts_red' as const,
                    label: `Batal Sudah RTS (${summary.red_batal_rts_count ?? 0})`,
                    cls: 'bg-rose-800 text-white',
                  },
                  {
                    key: 'gagal_kirim_red' as const,
                    label: `Pengiriman Gagal (${summary.red_gagal_kirim_count ?? 0})`,
                    cls: 'bg-amber-700 text-white',
                  },
                  {
                    key: 'retur_red' as const,
                    label: `Retur Pembeli (${summary.red_retur_count})`,
                    cls: 'bg-indigo-700 text-white',
                  },
                  {
                    key: 'overdue_red' as const,
                    label: `🚨 Overdue >7 Hr (${summary.red_overdue_7d_count})`,
                    cls: 'bg-amber-600 text-white',
                  },
                ].map((f) => (
                  <button
                    key={f.key}
                    type="button"
                    onClick={() => setValColorFilter(f.key)}
                    className={`px-3 py-1.5 rounded-xl text-xs font-bold transition-colors ${
                      valColorFilter === f.key
                        ? f.cls
                        : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                    }`}
                  >
                    {f.label}
                  </button>
                ))}
              </div>

              <div className="relative min-w-[240px]">
                <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                <input
                  value={valSearch}
                  onChange={(e) => setValSearch(e.target.value)}
                  placeholder="Cari resi, no. pesanan, pembeli, SKU..."
                  className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 bg-slate-50/50 focus:bg-white text-xs"
                />
              </div>
            </div>

            {loading ? (
              <div className="py-12 text-center text-xs text-slate-500">
                Memuat daftar validasi retur &amp; paket batal...
              </div>
            ) : pagedValidation.length === 0 ? (
              <div className="py-12 text-center text-xs text-slate-500">
                Tidak ada paket pada filter ini.
              </div>
            ) : (
              <div className="overflow-x-auto">
                <table className="w-full text-xs">
                  <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-bold">Status Warna</th>
                      <th className="text-left px-4 py-3 font-bold">Resi &amp; No. Pesanan</th>
                      <th className="text-left px-4 py-3 font-bold">Jenis &amp; Kurir</th>
                      <th className="text-left px-4 py-3 font-bold">Barang / SKU &amp; Pembeli</th>
                      <th className="text-right px-4 py-3 font-bold">Nilai</th>
                      <th className="text-left px-4 py-3 font-bold">Validasi Fisik Kantor</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-200/70">
                    {pagedValidation.map((row) => {
                      const isGreen = row.color_state === 'green';
                      const isFresh = justApprovedId === row.id;
                      const primaryTrack = row.return_tracking_no || row.original_tracking_no || '-';
                      return (
                        <tr
                          key={row.id}
                          className={`transition-colors ${
                            isGreen
                              ? `bg-emerald-50/90 hover:bg-emerald-100/80 border-l-4 border-l-emerald-600 ${
                                  isFresh ? 'ring-2 ring-inset ring-emerald-500' : ''
                                }`
                              : 'bg-rose-50/90 hover:bg-rose-100/80 border-l-4 border-l-rose-600'
                          }`}
                        >
                          <td className="px-4 py-3 whitespace-nowrap">
                            {isGreen ? (
                              <div className="space-y-1">
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-emerald-600 text-white text-[11px] font-black shadow-xs">
                                  <CheckCircle2 className="w-3.5 h-3.5" />
                                  HIJAU · APPROVED
                                </span>
                                <div className="text-[10.5px] font-bold text-emerald-800">
                                  {row.status === 'valid_damaged'
                                    ? 'Rusak (No Restock)'
                                    : row.status === 'valid_restock'
                                      ? 'Bagus (+Restock)'
                                      : 'Datang (Belum Restock)'}
                                </div>
                              </div>
                            ) : (
                              <div className="space-y-1">
                                <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-rose-600 text-white text-[11px] font-black shadow-xs">
                                  <AlertTriangle className="w-3.5 h-3.5" />
                                  MERAH · BELUM DATANG
                                </span>
                                <div className="text-[10.5px] font-bold text-rose-800">
                                  {row.is_overdue_7d
                                    ? `🚨 Menunggu ${row.days_waiting} hari (Klaim!)`
                                    : `Menunggu ${row.days_waiting} hari`}
                                </div>
                              </div>
                            )}
                          </td>

                          <td className="px-4 py-3">
                            <div className="flex items-center gap-1.5">
                              <span className="font-mono font-extrabold text-slate-900">
                                {primaryTrack}
                              </span>
                              {primaryTrack !== '-' && (
                                <button
                                  type="button"
                                  onClick={() => handleCopy(primaryTrack)}
                                  className="p-0.5 rounded hover:bg-white text-slate-500"
                                >
                                  {copiedText === primaryTrack ? (
                                    <Check className="w-3.5 h-3.5 text-emerald-600" />
                                  ) : (
                                    <Copy className="w-3.5 h-3.5" />
                                  )}
                                </button>
                              )}
                            </div>
                            {row.return_tracking_no &&
                              row.original_tracking_no &&
                              row.return_tracking_no !== row.original_tracking_no && (
                                <div className="text-[10.5px] font-mono text-slate-500">
                                  Awal: {row.original_tracking_no}
                                </div>
                              )}
                            <div className="text-[11px] font-mono text-slate-600 mt-0.5">
                              Order #{row.order_no}
                            </div>
                          </td>

                          <td className="px-4 py-3">
                            <div className="flex flex-wrap items-center gap-1">
                              <span className="px-1.5 py-0.5 rounded bg-slate-900 text-white text-[10px] font-bold uppercase">
                                {row.channel}
                              </span>
                              <span
                                className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                                  row.validation_bucket === 'pengiriman_gagal'
                                    ? 'bg-amber-200 text-amber-950'
                                    : row.validation_bucket === 'batal_rts' || row.category === 'batal_gagal'
                                      ? 'bg-rose-200 text-rose-900'
                                      : 'bg-indigo-100 text-indigo-800'
                                }`}
                              >
                                {row.validation_bucket === 'pengiriman_gagal'
                                  ? 'Pengiriman Gagal'
                                  : row.validation_bucket === 'batal_rts' || row.category === 'batal_gagal'
                                    ? 'Batal Sudah RTS'
                                    : 'Retur Pembeli'}
                              </span>
                            </div>
                            <div className="text-[11px] font-semibold text-slate-700 mt-1">
                              {row.courier || '-'}
                            </div>
                          </td>

                          <td className="px-4 py-3 max-w-xs">
                            <div className="font-bold text-slate-900 truncate">
                              {row.item_summary || `${row.qty}x ${row.sku}`}
                            </div>
                            <div className="text-[11px] text-slate-600 truncate">
                              {row.buyer_username ? `👤 ${row.buyer_username} · ` : ''}
                              {row.reason || '-'}
                            </div>
                          </td>

                          <td className="px-4 py-3 text-right font-bold tabular-nums text-slate-900 whitespace-nowrap">
                            {formatRupiah(Number(row.refund_amount || 0))}
                          </td>

                          <td className="px-4 py-3 whitespace-nowrap">
                            {isGreen ? (
                              <div className="text-[11px] text-emerald-900">
                                <div className="font-bold">
                                  ✓ {row.validated_by || row.received_by || 'Tim Gudang'}
                                </div>
                                <div className="text-emerald-700">
                                  {row.office_scanned_at || row.arrived_at
                                    ? formatTanggalID(row.office_scanned_at || row.arrived_at || '')
                                    : 'Sudah Scan'}
                                </div>
                              </div>
                            ) : (
                              <div className="text-[11px] text-rose-800 font-semibold">
                                Wajib scan barcode saat paket datang
                              </div>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            <div className="p-3 border-t border-slate-100">
              <TablePagination
                totalItems={filteredValidation.length}
                page={valPage}
                pageSize={valPageSize}
                onPageChange={setValPage}
                onPageSizeChange={(n) => {
                  setValPageSize(n);
                  setValPage(1);
                }}
                itemLabel="paket"
              />
            </div>
          </div>
        </div>
      )}

      {/* Modal Tempel Daftar Resi Batal Manual */}
      {showPasteModal && (
        <div className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="bg-white rounded-3xl border border-slate-200 max-w-lg w-full p-5 shadow-xl space-y-4">
            <div className="flex items-center justify-between">
              <div>
                <h3 className="text-base font-extrabold text-slate-900">
                  Tempel Daftar Resi / No. Pesanan Batal
                </h3>
                <p className="text-xs text-slate-500">
                  Setiap resi baru langsung masuk daftar <strong>🔴 MERAH (Belum Datang)</strong> untuk divalidasi saat paket sampai.
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                className="p-1.5 rounded-xl hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="flex items-center gap-2 text-xs">
              <span className="font-semibold text-slate-600">Channel:</span>
              <select
                value={pasteCancelChannel}
                onChange={(e) => setPasteCancelChannel(e.target.value as Channel)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 font-semibold"
              >
                <option value="shopee">Shopee</option>
                <option value="tiktok">TikTok Shop</option>
                <option value="lazada">Lazada</option>
              </select>
            </div>

            <textarea
              rows={7}
              value={pasteCancelText}
              onChange={(e) => setPasteCancelText(e.target.value)}
              placeholder={'Tempel 1 nomor resi atau no. pesanan per baris, contoh:\nJX4512345678\nSPXID061234567890\n583101234567890123'}
              className="w-full p-3 rounded-2xl border border-slate-200 font-mono text-xs focus:ring-2 focus:ring-rose-200 focus:border-rose-400 outline-none"
            />

            <div className="flex justify-end gap-2">
              <button
                type="button"
                onClick={() => setShowPasteModal(false)}
                className="px-4 py-2 rounded-xl border border-slate-200 text-xs font-bold text-slate-600 hover:bg-slate-50"
              >
                Batal
              </button>
              <button
                type="button"
                disabled={importingList || !pasteCancelText.trim()}
                onClick={handleSubmitPasteCancelList}
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-extrabold disabled:opacity-50"
              >
                {importingList ? 'Menyimpan...' : 'Masukkan ke Daftar Merah'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
