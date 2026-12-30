'use client';

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ScanBarcode,
  ArrowUpRight,
  ArrowDownLeft,
  RotateCcw,
  Ban,
  Lock,
  Unlock,
  Volume2,
  VolumeX,
  Download,
  Printer,
  CheckCircle2,
  AlertTriangle,
  Truck,
  RefreshCw,
} from 'lucide-react';
import { COURIER_LIST, detectCourier } from '@/lib/courier-detector';
import { canonicalizeTrackingForCourier } from '@/lib/tracking-utils';
import { getTodayDateWIB } from '@/lib/format';
import { escapeHtml } from '@/lib/number-parser';
import { Channel, ReturnRow, ShipmentRow } from '@/lib/types';

export type StationMode = 'outbound' | 'inbound_rts' | 'inbound_customer' | 'cancel';

interface StationScanEntry {
  id: string;
  mode: StationMode;
  tracking_no: string;
  courier: string;
  status: 'ok' | 'duplicate' | 'cancelled' | 'warning' | 'error';
  message: string;
  time: string;
}

const MODE_META: Record<
  StationMode,
  {
    keyHint: string;
    shortLabel: string;
    title: string;
    subtitle: string;
    bannerBg: string;
    border: string;
    btnActive: string;
    placeholder: string;
  }
> = {
  outbound: {
    keyHint: 'F1',
    shortLabel: 'Paket Keluar (Resi Terkirim)',
    title: 'MODE SCAN PAKET KELUAR — RESI TERKIRIM',
    subtitle: 'Tembak barcode semua paket yang diserahkan ke kurir pickup. Otomatis masuk Data Total Paket per ekspedisi.',
    bannerBg: 'bg-[#141413] text-white',
    border: 'border-[#141413]',
    btnActive: 'bg-[#141413] text-white border-[#141413]',
    placeholder: 'TEMBAK BARCODE PAKET KELUAR (SPX / JNT / GTL / JNE / POS / SICEPAT / LAZADA)...',
  },
  inbound_rts: {
    keyHint: 'F2',
    shortLabel: 'Paket Masuk: Retur Gagal Kirim (RTS)',
    title: 'MODE SCAN PAKET MASUK — RETUR GAGAL KIRIM (RTS / COD DITOLAK)',
    subtitle: 'Tembak barcode paket retur gagal kirim yang dibawa kurir ke kantor. Otomatis validasi & catat tanggal kedatangan.',
    bannerBg: 'bg-amber-600 text-white',
    border: 'border-amber-500',
    btnActive: 'bg-amber-600 text-white border-amber-600',
    placeholder: 'TEMBAK BARCODE PAKET RETUR GAGAL KIRIM MASUK KANTOR...',
  },
  inbound_customer: {
    keyHint: 'F3',
    shortLabel: 'Paket Masuk: Pengembalian Pembeli',
    title: 'MODE SCAN PAKET MASUK — PENGEMBALIAN PEMBELI (KOMPLAIN / TUKAR)',
    subtitle: 'Tembak barcode resi balik dari pembeli (ID26 / JX45 / TG35 / SPXID). Terpisah rapi dari Retur RTS.',
    bannerBg: 'bg-indigo-600 text-white',
    border: 'border-indigo-500',
    btnActive: 'bg-indigo-600 text-white border-indigo-600',
    placeholder: 'TEMBAK BARCODE RESI PENGEMBALIAN PEMBELI MASUK KANTOR...',
  },
  cancel: {
    keyHint: 'F4',
    shortLabel: 'Validasi Paket Batal (+Stok)',
    title: 'MODE SCAN VALIDASI PAKET BATAL / CANCEL',
    subtitle: 'Tembak barcode paket yang dibatalkan sebelum dikirim agar ditandai batal & stok dikembalikan.',
    bannerBg: 'bg-rose-600 text-white',
    border: 'border-rose-500',
    btnActive: 'bg-rose-600 text-white border-rose-600',
    placeholder: 'TEMBAK BARCODE PAKET BATAL / CANCEL...',
  },
};

let stationAudioCtx: AudioContext | null = null;
function getStationAudioContext(): AudioContext | null {
  if (typeof window === 'undefined') return null;
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return null;
    if (!stationAudioCtx || stationAudioCtx.state === 'closed') {
      stationAudioCtx = new AudioCtx();
    }
    if (stationAudioCtx.state === 'suspended') {
      void stationAudioCtx.resume();
    }
    return stationAudioCtx;
  } catch {
    return null;
  }
}

function playStationTone(
  kind: 'ok_out' | 'ok_in' | 'duplicate' | 'cancelled' | 'error',
  soundOn: boolean,
  speechText?: string
) {
  if (!soundOn) return;
  try {
    const ctx = getStationAudioContext();
    if (ctx) {
      const now = ctx.currentTime;
      if (kind === 'duplicate' || kind === 'cancelled') {
        [0, 0.13, 0.26].forEach((off) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sawtooth';
          osc.frequency.value = kind === 'cancelled' ? 200 : 270;
          gain.gain.value = 0.2;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + off);
          osc.stop(now + off + 0.1);
        });
      } else if (kind === 'ok_in') {
        [
          { off: 0, f: 740 },
          { off: 0.09, f: 1120 },
        ].forEach(({ off, f }) => {
          const osc = ctx.createOscillator();
          const gain = ctx.createGain();
          osc.type = 'sine';
          osc.frequency.value = f;
          gain.gain.value = 0.12;
          osc.connect(gain);
          gain.connect(ctx.destination);
          osc.start(now + off);
          osc.stop(now + off + 0.08);
        });
      } else {
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = kind === 'error' ? 'sawtooth' : 'sine';
        osc.frequency.value = kind === 'error' ? 180 : 960;
        gain.gain.value = 0.1;
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + (kind === 'error' ? 0.25 : 0.08));
      }
    }
  } catch {
    // Abaikan jika Web Audio diblokir
  }

  if (speechText && typeof window !== 'undefined' && 'speechSynthesis' in window) {
    try {
      window.speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(speechText);
      u.lang = 'id-ID';
      u.rate = 1.2;
      window.speechSynthesis.speak(u);
    } catch {
      // Abaikan
    }
  }
}

function toWibYmd(iso: string | null | undefined): string {
  if (!iso) return '';
  if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
  const ms = new Date(iso).getTime();
  if (Number.isNaN(ms)) return iso.slice(0, 10);
  return new Date(ms + 7 * 3600 * 1000).toISOString().slice(0, 10);
}

export default function StasiunScannerKantor({
  shipments,
  returns,
  operatorName,
  canWrite,
  onSyncBackground,
}: {
  shipments: ShipmentRow[];
  returns: ReturnRow[];
  operatorName: string;
  canWrite: boolean;
  onSyncBackground: () => void;
}) {
  const today = getTodayDateWIB();
  const inputRef = useRef<HTMLInputElement>(null);
  const queueRef = useRef<Array<{ code: string; mode: StationMode }>>([]);
  const processingRef = useRef(false);
  const syncTimerRef = useRef<number | null>(null);

  const [mode, setMode] = useState<StationMode>('outbound');
  const [inputVal, setInputVal] = useState('');
  const [focusLock, setFocusLock] = useState(true);
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [channel, setChannel] = useState<Channel>('shopee');
  const [overrideCourier, setOverrideCourier] = useState<string>('auto');
  const [unboxingNote, setUnboxingNote] = useState('');
  const [pendingQueueCount, setPendingQueueCount] = useState(0);
  const [alertBanner, setAlertBanner] = useState<{
    type: 'duplicate' | 'cancelled' | 'error';
    text: string;
  } | null>(null);
  const [sessionLogs, setSessionLogs] = useState<StationScanEntry[]>([]);

  // Counter lokal real-time tambahan di sesi ini (sebelum background sync selesai)
  const [sessionAddedOutbound, setSessionAddedOutbound] = useState<Array<{ tracking_no: string; courier: string }>>([]);
  const [sessionAddedRts, setSessionAddedRts] = useState<Array<{ tracking_no: string; courier: string }>>([]);
  const [sessionAddedCustomer, setSessionAddedCustomer] = useState<Array<{ tracking_no: string; courier: string }>>([]);

  // Shortcut keyboard F1..F4 + Auto-Focus Lock agar USB Barcode Gun tidak pernah meleset
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'F1') {
        e.preventDefault();
        setMode('outbound');
        inputRef.current?.focus();
        return;
      }
      if (e.key === 'F2') {
        e.preventDefault();
        setMode('inbound_rts');
        inputRef.current?.focus();
        return;
      }
      if (e.key === 'F3') {
        e.preventDefault();
        setMode('inbound_customer');
        inputRef.current?.focus();
        return;
      }
      if (e.key === 'F4') {
        e.preventDefault();
        setMode('cancel');
        inputRef.current?.focus();
        return;
      }

      if (!focusLock || !canWrite) return;
      const active = document.activeElement as HTMLElement | null;
      const isEditingOther =
        active &&
        active !== inputRef.current &&
        (active.tagName === 'INPUT' ||
          active.tagName === 'TEXTAREA' ||
          active.tagName === 'SELECT');
      if (!isEditingOther && e.key.length === 1 && !e.ctrlKey && !e.metaKey && !e.altKey) {
        inputRef.current?.focus();
      }
    };

    window.addEventListener('keydown', handleKeyDown);
    return () => window.removeEventListener('keydown', handleKeyDown);
  }, [focusLock, canWrite]);

  useEffect(() => {
    if (focusLock && canWrite) {
      inputRef.current?.focus();
    }
  }, [mode, focusLock, canWrite]);

  // Debounced background sync (4 detik setelah jeda scan terakhir, nol spam fetch 5.000 baris!)
  const scheduleBackgroundSync = useCallback(() => {
    if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    syncTimerRef.current = window.setTimeout(() => {
      onSyncBackground();
      setSessionAddedOutbound([]);
      setSessionAddedRts([]);
      setSessionAddedCustomer([]);
    }, 4000);
  }, [onSyncBackground]);

  useEffect(() => {
    return () => {
      if (syncTimerRef.current) window.clearTimeout(syncTimerRef.current);
    };
  }, []);

  const processQueue = useCallback(async () => {
    if (processingRef.current) return;
    processingRef.current = true;

    while (queueRef.current.length > 0) {
      const next = queueRef.current.shift()!;
      setPendingQueueCount(queueRef.current.length);

      const canonical = canonicalizeTrackingForCourier(next.code);
      const detCourier =
        overrideCourier !== 'auto' ? overrideCourier : detectCourier(canonical);
      const nowTime = new Date().toLocaleTimeString('id-ID');

      try {
        if (next.mode === 'outbound' || next.mode === 'cancel') {
          const res = await fetch('/api/resi', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'rapid_scan',
              tracking_nos: [canonical],
              scan_intent: next.mode === 'cancel' ? 'cancel' : 'ship',
              channel,
              courier: overrideCourier,
              scanned_by: operatorName || 'Admin Gudang',
            }),
          });
          const json = await res.json();
          const item = (json.results ?? [])[0] as
            | {
                tracking_no: string;
                courier: string;
                kind: string;
                status: 'success' | 'duplicate' | 'cancelled' | 'warning' | 'error';
                message: string;
              }
            | undefined;

          if (!res.ok || !json.ok || !item) {
            playStationTone('error', soundEnabled);
            setAlertBanner({ type: 'error', text: json.error || `Gagal scan ${canonical}` });
            setSessionLogs((prev) => [
              {
                id: `${Date.now()}-${Math.random()}`,
                mode: next.mode,
                tracking_no: canonical,
                courier: detCourier,
                status: 'error',
                message: json.error || 'Gagal menyimpan scan',
                time: nowTime,
              },
              ...prev.slice(0, 99),
            ]);
          } else if (item.status === 'cancelled') {
            playStationTone('cancelled', soundEnabled, 'Batal! Batal! Jangan dikirim!');
            setAlertBanner({ type: 'cancelled', text: item.message });
            setSessionLogs((prev) => [
              {
                id: `${Date.now()}-${Math.random()}`,
                mode: next.mode,
                tracking_no: item.tracking_no,
                courier: item.courier,
                status: 'cancelled',
                message: item.message,
                time: nowTime,
              },
              ...prev.slice(0, 99),
            ]);
          } else if (item.status === 'duplicate') {
            playStationTone('duplicate', soundEnabled, 'Double! Double! Resi sudah pernah di-scan!');
            setAlertBanner({ type: 'duplicate', text: item.message });
            setSessionLogs((prev) => [
              {
                id: `${Date.now()}-${Math.random()}`,
                mode: next.mode,
                tracking_no: item.tracking_no,
                courier: item.courier,
                status: 'duplicate',
                message: item.message,
                time: nowTime,
              },
              ...prev.slice(0, 99),
            ]);
          } else {
            playStationTone('ok_out', soundEnabled);
            setAlertBanner(null);
            if (next.mode === 'outbound' && item.status === 'success') {
              setSessionAddedOutbound((prev) => [
                ...prev,
                { tracking_no: item.tracking_no, courier: item.courier },
              ]);
            }
            setSessionLogs((prev) => [
              {
                id: `${Date.now()}-${Math.random()}`,
                mode: next.mode,
                tracking_no: item.tracking_no,
                courier: item.courier,
                status: item.status === 'success' ? 'ok' : 'warning',
                message: item.message,
                time: nowTime,
              },
              ...prev.slice(0, 99),
            ]);
            scheduleBackgroundSync();
          }
        } else {
          // Mode Paket Masuk: Retur Gagal Kirim (RTS) atau Pengembalian Pembeli
          const incomingKind =
            next.mode === 'inbound_rts' ? 'failed_delivery' : 'customer_return';
          const res = await fetch('/api/resi', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              action: 'scan_return_arrival',
              tracking_no: canonical,
              incoming_kind: incomingKind,
              channel,
              courier: overrideCourier,
              received_by: operatorName || 'Admin Gudang',
              unboxing_note: unboxingNote.trim() || undefined,
            }),
          });
          const json = await res.json();
          const item = (json.results ?? [])[0] as
            | {
                tracking_no: string;
                courier: string;
                status: 'matched' | 'recorded_unmatched' | 'duplicate' | 'error';
                message: string;
              }
            | undefined;

          if (!res.ok || !json.ok || !item) {
            playStationTone('error', soundEnabled);
            setAlertBanner({ type: 'error', text: json.error || `Gagal scan masuk ${canonical}` });
            setSessionLogs((prev) => [
              {
                id: `${Date.now()}-${Math.random()}`,
                mode: next.mode,
                tracking_no: canonical,
                courier: detCourier,
                status: 'error',
                message: json.error || 'Gagal mencatat paket masuk',
                time: nowTime,
              },
              ...prev.slice(0, 99),
            ]);
          } else if (item.status === 'duplicate') {
            playStationTone('duplicate', soundEnabled, 'Double! Resi masuk sudah pernah di-scan!');
            setAlertBanner({ type: 'duplicate', text: item.message });
            setSessionLogs((prev) => [
              {
                id: `${Date.now()}-${Math.random()}`,
                mode: next.mode,
                tracking_no: item.tracking_no,
                courier: item.courier,
                status: 'duplicate',
                message: item.message,
                time: nowTime,
              },
              ...prev.slice(0, 99),
            ]);
          } else {
            playStationTone(
              'ok_in',
              soundEnabled,
              next.mode === 'inbound_rts' ? 'Retur masuk' : 'Pengembalian masuk'
            );
            setAlertBanner(null);
            if (next.mode === 'inbound_rts') {
              setSessionAddedRts((prev) => [
                ...prev,
                { tracking_no: item.tracking_no, courier: item.courier },
              ]);
            } else {
              setSessionAddedCustomer((prev) => [
                ...prev,
                { tracking_no: item.tracking_no, courier: item.courier },
              ]);
            }
            setSessionLogs((prev) => [
              {
                id: `${Date.now()}-${Math.random()}`,
                mode: next.mode,
                tracking_no: item.tracking_no,
                courier: item.courier,
                status: 'ok',
                message: item.message,
                time: nowTime,
              },
              ...prev.slice(0, 99),
            ]);
            scheduleBackgroundSync();
          }
        }
      } catch {
        playStationTone('error', soundEnabled);
        setAlertBanner({ type: 'error', text: `Koneksi bermasalah saat scan ${canonical}` });
      }
    }

    processingRef.current = false;
    setPendingQueueCount(0);
  }, [channel, overrideCourier, operatorName, unboxingNote, soundEnabled, scheduleBackgroundSync]);

  function handleSubmitScan(e: React.FormEvent) {
    e.preventDefault();
    const raw = inputVal.trim().toUpperCase();
    if (!raw) return;
    // Langsung kosongkan input dalam <5ms agar USB scanner bisa langsung menembak paket berikutnya!
    setInputVal('');
    queueRef.current.push({ code: raw, mode });
    setPendingQueueCount(queueRef.current.length);
    inputRef.current?.focus();
    processQueue();
  }

  // Hitung Counter Live Hari Ini dari DB + sesi lokal yang belum tersync
  const todayStats = useMemo(() => {
    const outMap = new Map<string, string>(); // tracking -> courier
    for (const s of shipments) {
      if (s.delivery_status === 'cancelled' || s.delivery_status === 'pending_scan') continue;
      if (toWibYmd(s.shipped_at) === today) {
        outMap.set(s.tracking_no.toUpperCase(), s.courier || detectCourier(s.tracking_no));
      }
    }
    for (const s of sessionAddedOutbound) {
      outMap.set(s.tracking_no.toUpperCase(), s.courier);
    }

    const rtsMap = new Map<string, string>();
    const custMap = new Map<string, string>();
    for (const r of returns) {
      if (r.arrival_status !== 'sudah_datang' && !r.office_scanned) continue;
      const d = toWibYmd(r.arrived_at || r.office_scanned_at || r.created_at);
      if (d !== today) continue;
      const tn = (r.return_tracking_no || r.original_tracking_no || '').toUpperCase();
      if (!tn) continue;
      const c = r.courier || detectCourier(tn);
      if (r.return_kind === 'failed_delivery') rtsMap.set(tn, c);
      else custMap.set(tn, c);
    }
    for (const s of sessionAddedRts) rtsMap.set(s.tracking_no.toUpperCase(), s.courier);
    for (const s of sessionAddedCustomer) custMap.set(s.tracking_no.toUpperCase(), s.courier);

    const groupByCourier = (m: Map<string, string>) => {
      const counts: Record<string, number> = {};
      for (const c of m.values()) counts[c] = (counts[c] || 0) + 1;
      return Object.entries(counts).sort((a, b) => b[1] - a[1]);
    };

    return {
      outboundTotal: outMap.size,
      outboundByCourier: groupByCourier(outMap),
      outboundList: Array.from(outMap.entries()).map(([tracking_no, courier]) => ({ tracking_no, courier })),
      rtsTotal: rtsMap.size,
      rtsByCourier: groupByCourier(rtsMap),
      rtsList: Array.from(rtsMap.entries()).map(([tracking_no, courier]) => ({ tracking_no, courier })),
      custTotal: custMap.size,
      custByCourier: groupByCourier(custMap),
      custList: Array.from(custMap.entries()).map(([tracking_no, courier]) => ({ tracking_no, courier })),
    };
  }, [shipments, returns, today, sessionAddedOutbound, sessionAddedRts, sessionAddedCustomer]);

  async function handleExportTodaySheet() {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();

    // Sheet 1: Format Kolom Per Ekspedisi persis Sheet Scan Resi Harian SAPAPA
    const cols: Record<string, string[]> = {
      'J&T Express': [],
      'SPX Express': [],
      'JNE / Pos Indonesia': [],
      SiCepat: [],
      'Lazada Logistics (LEX)': [],
      'GTL (GoTo Logistics)': [],
      Instant: [],
      'Ninja / Lainnya': [],
    };
    for (const item of todayStats.outboundList) {
      if (item.courier.includes('Instant')) cols.Instant.push(item.tracking_no);
      else if (item.courier.includes('J&T')) cols['J&T Express'].push(item.tracking_no);
      else if (item.courier.includes('SPX')) cols['SPX Express'].push(item.tracking_no);
      else if (item.courier.includes('JNE') || item.courier.includes('Pos')) {
        cols['JNE / Pos Indonesia'].push(item.tracking_no);
      } else if (item.courier.includes('SiCepat')) cols['SiCepat'].push(item.tracking_no);
      else if (item.courier.includes('Lazada')) cols['Lazada Logistics (LEX)'].push(item.tracking_no);
      else if (item.courier.includes('GTL')) cols['GTL (GoTo Logistics)'].push(item.tracking_no);
      else cols['Ninja / Lainnya'].push(item.tracking_no);
    }
    const maxLen = Math.max(1, ...Object.values(cols).map((arr) => arr.length));
    const sheet1Rows = Array.from({ length: maxLen }, (_, idx) => ({
      Tanggal: idx === 0 ? today : '',
      JNT: cols['J&T Express'][idx] || '',
      'Shopee Express': cols['SPX Express'][idx] || '',
      'JNE/Pos Aja': cols['JNE / Pos Indonesia'][idx] || '',
      Sicepat: cols['SiCepat'][idx] || '',
      Lazada: cols['Lazada Logistics (LEX)'][idx] || '',
      GTL: cols['GTL (GoTo Logistics)'][idx] || '',
      Instant: cols.Instant[idx] || '',
      'Ninja / Lainnya': cols['Ninja / Lainnya'][idx] || '',
    }));
    XLSX.utils.book_append_sheet(wb, XLSX.utils.json_to_sheet(sheet1Rows), 'Resi Keluar Hari Ini');

    // Sheet 2: Paket Masuk Retur + Pengembalian Pembeli Hari Ini
    const inboundRows = [
      ...todayStats.rtsList.map((r, i) => ({
        No: i + 1,
        Waktu_Kedatangan: today,
        Jenis_Masuk: 'Retur Gagal Kirim (RTS)',
        Ekspedisi: r.courier,
        No_Resi: r.tracking_no,
      })),
      ...todayStats.custList.map((r, i) => ({
        No: todayStats.rtsList.length + i + 1,
        Waktu_Kedatangan: today,
        Jenis_Masuk: 'Pengembalian Pembeli',
        Ekspedisi: r.courier,
        No_Resi: r.tracking_no,
      })),
    ];
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        inboundRows.length > 0
          ? inboundRows
          : [{ No: '', Waktu_Kedatangan: today, Jenis_Masuk: 'Belum ada paket masuk', Ekspedisi: '', No_Resi: '' }]
      ),
      'Retur & Pengembalian Masuk'
    );

    XLSX.writeFile(wb, `Scan_Kantor_SAPAPA_${today}.xlsx`);
  }

  function handlePrintHandover() {
    const win = window.open('', '_blank', 'width=860,height=720');
    if (!win) return;
    const outRowsHtml = todayStats.outboundByCourier
      .map(
        ([c, n]) =>
          `<tr><td style="padding:6px 10px;border:1px solid #ddd">${escapeHtml(c)}</td><td style="padding:6px 10px;border:1px solid #ddd;text-align:right;font-weight:bold">${n}</td></tr>`
      )
      .join('');
    const inRowsHtml = [
      ...todayStats.rtsByCourier.map(([c, n]) => ({ jenis: 'Retur Gagal Kirim (RTS)', c, n })),
      ...todayStats.custByCourier.map(([c, n]) => ({ jenis: 'Pengembalian Pembeli', c, n })),
    ]
      .map(
        (x) =>
          `<tr><td style="padding:6px 10px;border:1px solid #ddd">${escapeHtml(x.jenis)}</td><td style="padding:6px 10px;border:1px solid #ddd">${escapeHtml(x.c)}</td><td style="padding:6px 10px;border:1px solid #ddd;text-align:right;font-weight:bold">${x.n}</td></tr>`
      )
      .join('');

    win.document.write(`<!doctype html><html><head><title>Serah Terima Scan Kantor ${today}</title></head><body style="font-family:Arial,sans-serif;padding:24px;color:#111">
      <h2 style="margin:0">SAPAPA.ID — BERITA ACARA SCAN PAKET KANTOR</h2>
      <p style="margin:4px 0 18px;font-size:13px;color:#555">Tanggal: <b>${escapeHtml(today)}</b> &nbsp;|&nbsp; Operator: <b>${escapeHtml(operatorName || 'Admin Gudang')}</b></p>
      <h3 style="margin:14px 0 6px;font-size:14px">1. PAKET KELUAR (RESI TERKIRIM) — Total: ${todayStats.outboundTotal} Paket</h3>
      <table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr style="background:#f4f4f4"><th style="padding:6px 10px;border:1px solid #ddd;text-align:left">Ekspedisi</th><th style="padding:6px 10px;border:1px solid #ddd;text-align:right">Jumlah Paket</th></tr></thead><tbody>${outRowsHtml || '<tr><td colspan="2" style="padding:8px;border:1px solid #ddd;text-align:center">0 paket</td></tr>'}</tbody></table>
      <h3 style="margin:18px 0 6px;font-size:14px">2. PAKET MASUK (RETUR RTS: ${todayStats.rtsTotal} | PENGEMBALIAN PEMBELI: ${todayStats.custTotal}) — Total: ${todayStats.rtsTotal + todayStats.custTotal} Paket</h3>
      <table style="width:100%;border-collapse:collapse;font-size:13px"><thead><tr style="background:#f4f4f4"><th style="padding:6px 10px;border:1px solid #ddd;text-align:left">Jenis Masuk</th><th style="padding:6px 10px;border:1px solid #ddd;text-align:left">Ekspedisi</th><th style="padding:6px 10px;border:1px solid #ddd;text-align:right">Jumlah Paket</th></tr></thead><tbody>${inRowsHtml || '<tr><td colspan="3" style="padding:8px;border:1px solid #ddd;text-align:center">0 paket</td></tr>'}</tbody></table>
      <div style="display:flex;justify-content:space-between;margin-top:48px;font-size:13px">
        <div style="text-align:center;width:40%"><p>Diserahkan / Diterima Admin Gudang,</p><br/><br/><p style="border-top:1px solid #333;padding-top:4px">${escapeHtml(operatorName || 'Admin Gudang')}</p></div>
        <div style="text-align:center;width:40%"><p>Kurir Ekspedisi,</p><br/><br/><p style="border-top:1px solid #333;padding-top:4px">( Nama &amp; Tanda Tangan )</p></div>
      </div>
      <script>window.onload=function(){window.print();}</script>
    </body></html>`);
    win.document.close();
  }

  const meta = MODE_META[mode];

  return (
    <div className="space-y-5">
      {/* 1. LIVE COUNTER HARI INI: KELUAR vs RETUR RTS vs PENGEMBALIAN PEMBELI */}
      <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
        {/* Paket Keluar */}
        <div className="bg-white rounded-2xl border-2 border-[#141413] p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#6B675E] flex items-center gap-1.5">
              <ArrowUpRight className="w-4 h-4 text-emerald-600" />
              Paket Keluar Hari Ini ({today})
            </span>
            <span className="text-2xl font-bold font-mono tabular-nums text-[#141413]">
              {todayStats.outboundTotal.toLocaleString('id-ID')}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {todayStats.outboundByCourier.length === 0 ? (
              <span className="text-[11px] text-[#6B675E]">Belum ada paket keluar discan hari ini</span>
            ) : (
              todayStats.outboundByCourier.map(([c, n]) => (
                <span
                  key={c}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-[#FAF9F7] border border-[#E6E3DC] text-[11px] font-semibold text-[#141413]"
                >
                  <Truck className="w-3 h-3 text-emerald-700" />
                  {c}: <strong className="font-mono">{n}</strong>
                </span>
              ))
            )}
          </div>
        </div>

        {/* Paket Masuk: Retur Gagal Kirim (RTS) */}
        <div className="bg-white rounded-2xl border-2 border-amber-300 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-amber-800 flex items-center gap-1.5">
              <ArrowDownLeft className="w-4 h-4 text-amber-600" />
              Masuk: Retur Gagal Kirim (RTS)
            </span>
            <span className="text-2xl font-bold font-mono tabular-nums text-amber-900">
              {todayStats.rtsTotal.toLocaleString('id-ID')}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {todayStats.rtsByCourier.length === 0 ? (
              <span className="text-[11px] text-[#6B675E]">Belum ada retur RTS masuk hari ini</span>
            ) : (
              todayStats.rtsByCourier.map(([c, n]) => (
                <span
                  key={c}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-amber-50 border border-amber-200 text-[11px] font-semibold text-amber-900"
                >
                  {c}: <strong className="font-mono">{n}</strong>
                </span>
              ))
            )}
          </div>
        </div>

        {/* Paket Masuk: Pengembalian Pembeli */}
        <div className="bg-white rounded-2xl border-2 border-indigo-300 p-4 space-y-2.5">
          <div className="flex items-center justify-between">
            <span className="text-[11px] font-bold uppercase tracking-wider text-indigo-800 flex items-center gap-1.5">
              <RotateCcw className="w-4 h-4 text-indigo-600" />
              Masuk: Pengembalian Pembeli
            </span>
            <span className="text-2xl font-bold font-mono tabular-nums text-indigo-900">
              {todayStats.custTotal.toLocaleString('id-ID')}
            </span>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {todayStats.custByCourier.length === 0 ? (
              <span className="text-[11px] text-[#6B675E]">Belum ada pengembalian pembeli masuk hari ini</span>
            ) : (
              todayStats.custByCourier.map(([c, n]) => (
                <span
                  key={c}
                  className="inline-flex items-center gap-1 px-2 py-0.5 rounded-lg bg-indigo-50 border border-indigo-200 text-[11px] font-semibold text-indigo-900"
                >
                  {c}: <strong className="font-mono">{n}</strong>
                </span>
              ))
            )}
          </div>
        </div>
      </div>

      {/* 2. STASIUN SCANNER USB 1-LAYAR (F1–F4 HANDS-FREE) */}
      <div className={`bg-white rounded-2xl border-2 ${meta.border} overflow-hidden shadow-xs`}>
        {/* Mode Switcher Bar */}
        <div className="p-3 bg-[#FAF9F7] border-b border-[#E6E3DC] flex flex-wrap items-center justify-between gap-2">
          <div className="flex flex-wrap gap-1.5">
            {(
              [
                ['outbound', ArrowUpRight],
                ['inbound_rts', ArrowDownLeft],
                ['inbound_customer', RotateCcw],
                ['cancel', Ban],
              ] as const
            ).map(([mKey, Icon]) => {
              const m = MODE_META[mKey];
              const active = mode === mKey;
              return (
                <button
                  key={mKey}
                  type="button"
                  onClick={() => {
                    setMode(mKey);
                    setAlertBanner(null);
                    inputRef.current?.focus();
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border transition-all ${
                    active
                      ? m.btnActive
                      : 'bg-white text-[#524F48] border-[#E6E3DC] hover:bg-[#F4F2ED]'
                  }`}
                >
                  <span className="px-1.5 py-0.5 rounded bg-black/15 text-[10px] font-mono">
                    {m.keyHint}
                  </span>
                  <Icon className="w-3.5 h-3.5" />
                  {m.shortLabel}
                </button>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center gap-1.5">
            <button
              type="button"
              onClick={() => setFocusLock(!focusLock)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold border ${
                focusLock
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-white text-[#6B675E] border-[#E6E3DC]'
              }`}
              title="Kunci fokus agar tembakan scanner USB selalu masuk otomatis"
            >
              {focusLock ? <Lock className="w-3.5 h-3.5" /> : <Unlock className="w-3.5 h-3.5" />}
              {focusLock ? 'Kunci Fokus ON' : 'Kunci Fokus OFF'}
            </button>
            <button
              type="button"
              onClick={() => setSoundEnabled(!soundEnabled)}
              className={`inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold border ${
                soundEnabled
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-white text-[#6B675E] border-[#E6E3DC]'
              }`}
            >
              {soundEnabled ? <Volume2 className="w-3.5 h-3.5" /> : <VolumeX className="w-3.5 h-3.5" />}
              {soundEnabled ? 'Suara ON' : 'Suara OFF'}
            </button>
            <button
              type="button"
              onClick={handleExportTodaySheet}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-[#E6E3DC] text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
            >
              <Download className="w-3.5 h-3.5" />
              Export Sheet Hari Ini
            </button>
            <button
              type="button"
              onClick={handlePrintHandover}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl bg-white border border-[#E6E3DC] text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
            >
              <Printer className="w-3.5 h-3.5" />
              Cetak Serah Terima
            </button>
          </div>
        </div>

        {/* Big Mode Header */}
        <div className={`px-5 py-3.5 flex flex-wrap items-center justify-between gap-2 ${meta.bannerBg}`}>
          <div>
            <h3 className="text-sm font-bold tracking-wide flex items-center gap-2">
              <ScanBarcode className="w-5 h-5" />
              {meta.title}
            </h3>
            <p className="text-xs opacity-90 mt-0.5">{meta.subtitle}</p>
          </div>
          {pendingQueueCount > 0 && (
            <span className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-white/20 text-xs font-mono font-bold">
              <RefreshCw className="w-3.5 h-3.5 animate-spin" />
              Antrean simpan: {pendingQueueCount}
            </span>
          )}
        </div>

        {/* Area Input Barcode Gun */}
        <div className="p-5 space-y-4">
          {alertBanner && (
            <div
              className={`p-3.5 rounded-xl text-white flex items-center justify-between gap-3 animate-pulse ${
                alertBanner.type === 'cancelled'
                  ? 'bg-red-700'
                  : alertBanner.type === 'duplicate'
                    ? 'bg-rose-600'
                    : 'bg-amber-700'
              }`}
            >
              <div className="flex items-center gap-2 text-sm font-bold">
                <AlertTriangle className="w-5 h-5 shrink-0" />
                <span>{alertBanner.text}</span>
              </div>
              <button
                type="button"
                onClick={() => setAlertBanner(null)}
                className="text-xs underline opacity-90 hover:opacity-100"
              >
                Tutup
              </button>
            </div>
          )}

          {canWrite ? (
            <form onSubmit={handleSubmitScan} className="space-y-3">
              <div className="flex flex-col sm:flex-row gap-2.5">
                <input
                  ref={inputRef}
                  value={inputVal}
                  onChange={(e) => setInputVal(e.target.value)}
                  placeholder={meta.placeholder}
                  autoComplete="off"
                  className={`flex-1 px-4 py-3.5 rounded-xl border-2 ${meta.border} text-base font-mono uppercase font-bold focus:outline-none focus:ring-2 focus:ring-offset-1`}
                />
                <button
                  type="submit"
                  className={`px-6 py-3.5 rounded-xl text-sm font-bold shrink-0 ${meta.bannerBg}`}
                >
                  Enter / Simpan
                </button>
              </div>

              <div className="flex flex-wrap items-center gap-3 text-xs text-[#524F48]">
                <div className="flex items-center gap-1.5">
                  <span>Marketplace Default:</span>
                  <select
                    value={channel}
                    onChange={(e) => setChannel(e.target.value as Channel)}
                    className="px-2.5 py-1 rounded-lg border border-[#E6E3DC] bg-white font-semibold"
                  >
                    <option value="shopee">Shopee</option>
                    <option value="tiktok">TikTok Shop</option>
                    <option value="lazada">Lazada</option>
                    <option value="reseller">Reseller</option>
                  </select>
                </div>
                <div className="flex items-center gap-1.5">
                  <span>Kurir:</span>
                  <select
                    value={overrideCourier}
                    onChange={(e) => setOverrideCourier(e.target.value)}
                    className="px-2.5 py-1 rounded-lg border border-[#E6E3DC] bg-white font-semibold"
                  >
                    <option value="auto">Auto-Deteksi Prefix SAPAPA</option>
                    {COURIER_LIST.map((c) => (
                      <option key={c} value={c}>
                        {c}
                      </option>
                    ))}
                  </select>
                </div>
                {(mode === 'inbound_rts' || mode === 'inbound_customer') && (
                  <input
                    value={unboxingNote}
                    onChange={(e) => setUnboxingNote(e.target.value)}
                    placeholder="Catatan kondisi paket masuk (opsional, mis. kemasan robek)..."
                    className="flex-1 min-w-[220px] px-3 py-1 rounded-lg border border-[#E6E3DC] bg-[#FAF9F7] text-xs"
                  />
                )}
              </div>
            </form>
          ) : (
            <div className="p-3 rounded-xl bg-slate-50 border border-slate-200 text-xs text-slate-600">
              Akun Anda bersifat baca-saja untuk modul scanner gudang.
            </div>
          )}

          {/* Live Log Tembakan Scanner Sesi Ini */}
          <div className="border-t border-[#E6E3DC] pt-3">
            <div className="flex items-center justify-between mb-2">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#6B675E]">
                Riwayat Tembakan Scanner Sesi Ini ({sessionLogs.length})
              </h4>
              <button
                type="button"
                onClick={onSyncBackground}
                className="text-[11px] font-semibold text-[#141413] underline"
              >
                Segarkan Tabel Lengkap
              </button>
            </div>
            <div className="max-h-72 overflow-y-auto divide-y divide-[#E6E3DC] rounded-xl border border-[#E6E3DC]">
              {sessionLogs.length === 0 ? (
                <p className="p-6 text-center text-xs text-[#6B675E]">
                  Siap scan! Arahkan USB Barcode Scanner ke paket lalu tembak — tekan <strong>F1</strong> (Keluar), <strong>F2</strong> (Retur RTS), <strong>F3</strong> (Pengembalian Pembeli), atau <strong>F4</strong> (Batal).
                </p>
              ) : (
                sessionLogs.map((log) => (
                  <div
                    key={log.id}
                    className={`px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs ${
                      log.status === 'duplicate' || log.status === 'cancelled' || log.status === 'error'
                        ? 'bg-rose-50/70'
                        : 'bg-white'
                    }`}
                  >
                    <div className="flex items-center gap-2.5">
                      {log.status === 'ok' ? (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0" />
                      ) : (
                        <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                      )}
                      <div>
                        <div className="flex flex-wrap items-center gap-1.5">
                          <span className="font-mono font-bold text-[#141413]">{log.tracking_no}</span>
                          <span className="px-1.5 py-0.5 rounded bg-[#F4F2ED] text-[10px] font-semibold text-[#524F48]">
                            {log.courier}
                          </span>
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              log.mode === 'outbound'
                                ? 'bg-emerald-100 text-emerald-800'
                                : log.mode === 'inbound_rts'
                                  ? 'bg-amber-100 text-amber-900'
                                  : log.mode === 'inbound_customer'
                                    ? 'bg-indigo-100 text-indigo-800'
                                    : 'bg-rose-100 text-rose-800'
                            }`}
                          >
                            {log.mode === 'outbound'
                              ? 'KELUAR'
                              : log.mode === 'inbound_rts'
                                ? 'MASUK RTS'
                                : log.mode === 'inbound_customer'
                                  ? 'MASUK PENGEMBALIAN'
                                  : 'BATAL'}
                          </span>
                        </div>
                        <p className="text-[11px] text-[#524F48] mt-0.5">{log.message}</p>
                      </div>
                    </div>
                    <span className="font-mono text-[10px] text-[#6B675E]">{log.time}</span>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}
