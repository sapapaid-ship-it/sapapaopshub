'use client';

import { useEffect, useRef, useState } from 'react';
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
} from 'lucide-react';
import { formatTanggalID } from '@/lib/format';
import {
  COURIER_LIST,
  detectCourier,
  getCourierTrackingUrl,
} from '@/lib/courier-detector';
import {
  ArrivalStatus,
  Channel,
  ResiSummary,
  ReturnRow,
  ReturnStatus,
  ShipmentRow,
  UserRole,
} from '@/lib/types';

interface ScanLogItem {
  id: string;
  tracking_no: string;
  courier: string;
  kind: 'retur_datang' | 'terkirim';
  status: 'success' | 'duplicate' | 'error';
  message: string;
  time: string;
}

function playBeep(type: 'ok' | 'error') {
  try {
    const AudioCtx =
      window.AudioContext ||
      (window as unknown as { webkitAudioContext: typeof AudioContext })
        .webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const osc = ctx.createOscillator();
    const gain = ctx.createGain();
    osc.type = type === 'error' ? 'sawtooth' : 'sine';
    osc.frequency.value = type === 'error' ? 190 : 920;
    gain.gain.value = 0.09;
    osc.connect(gain);
    gain.connect(ctx.destination);
    osc.start();
    osc.stop(ctx.currentTime + (type === 'error' ? 0.28 : 0.09));
  } catch {
    // Abaikan jika browser memblokir audio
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
  const [scanTracking, setScanTracking] = useState('');
  const [bulkText, setBulkText] = useState('');
  const [scanChannel, setScanChannel] = useState<Channel>('shopee');
  const [overrideCourier, setOverrideCourier] = useState<string>('auto');
  const [scannedBy, setScannedBy] = useState('Admin Packing');
  const [scanLogs, setScanLogs] = useState<ScanLogItem[]>([]);
  const [syncing, setSyncing] = useState(false);
  const [bulkSubmitting, setBulkSubmitting] = useState(false);

  // Filter Resi Terkirim
  const [filterDate, setFilterDate] = useState('');
  const [filterChannel, setFilterChannel] = useState<string>('all');
  const [filterCourier, setFilterCourier] = useState<string>('all');
  const [searchShipment, setSearchShipment] = useState('');

  // Scan Kedatangan Retur
  const [returnScanNo, setReturnScanNo] = useState('');
  const [receivedBy, setReceivedBy] = useState('Admin Gudang');
  const [showAddReturn, setShowAddReturn] = useState(false);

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

  const canWriteResi = role === 'owner' || role === 'admin_gudang';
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
  }, []);

  useEffect(() => {
    if (tab === 'shipments' && scanMode === 'rapid' && canWriteResi) {
      scanInputRef.current?.focus();
    }
  }, [tab, scanMode, canWriteResi]);

  async function processRapidBatch(trackingNos: string[]) {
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
      playBeep(hasErrorOrDup && addedShipments.length === 0 ? 'error' : 'ok');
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
        channel: scanChannel,
        courier: overrideCourier,
        scanned_by: scannedBy,
      }),
    });
    const json = await res.json();
    if (!json.ok) {
      playBeep('error');
      setFeedback({ type: 'error', text: json.error || 'Gagal memproses scan.' });
      return;
    }

    const results = (json.results ?? []) as Array<{
      tracking_no: string;
      courier: string;
      kind: 'retur_datang' | 'terkirim';
      status: 'success' | 'duplicate' | 'error';
      message: string;
    }>;

    const newLogs: ScanLogItem[] = results.map((r) => ({
      id: `${Date.now()}-${r.tracking_no}`,
      tracking_no: r.tracking_no,
      courier: r.courier,
      kind: r.kind,
      status: r.status,
      message: r.message,
      time: new Date().toLocaleTimeString('id-ID'),
    }));

    setScanLogs((prev) => [...newLogs.reverse(), ...prev].slice(0, 30));

    const okCount = results.filter((r) => r.status === 'success').length;
    const dupCount = results.filter((r) => r.status !== 'success').length;
    playBeep(dupCount > 0 && okCount === 0 ? 'error' : 'ok');

    if (dupCount > 0) {
      setFeedback({
        type: 'error',
        text:
          results.length === 1
            ? results[0].message
            : `${okCount} berhasil, ${dupCount} duplikat/gagal.`,
      });
    } else {
      setFeedback({
        type: 'success',
        text:
          results.length === 1
            ? results[0].message
            : `${okCount} resi berhasil diproses!`,
      });
    }
    loadResi();
  }

  async function handleRapidSubmit(e: React.FormEvent) {
    e.preventDefault();
    const tn = scanTracking.trim();
    if (!tn) return;
    setScanTracking('');
    await processRapidBatch([tn]);
    scanInputRef.current?.focus();
  }

  async function handleBulkSubmit(e: React.FormEvent) {
    e.preventDefault();
    const lines = Array.from(
      new Set(
        bulkText
          .split(/[\r\n,;]+/)
          .map((l) => l.trim().toUpperCase())
          .filter(Boolean)
      )
    );
    if (lines.length === 0) return;
    if (lines.length > 1000) {
      setFeedback({
        type: 'error',
        text: `Maksimal 1.000 resi per sekali simpan (saat ini ${lines.length} resi unik).`,
      });
      return;
    }
    setBulkSubmitting(true);
    try {
      await processRapidBatch(lines);
      setBulkText('');
    } finally {
      setBulkSubmitting(false);
    }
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
        setFeedback({ type: 'success', text: json.message });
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

  const filteredShipments = shipments.filter((s) => {
    if (filterDate && !s.shipped_at.startsWith(filterDate)) return false;
    if (filterChannel !== 'all' && s.channel !== filterChannel) return false;
    if (filterCourier !== 'all' && s.courier !== filterCourier) return false;
    if (searchShipment) {
      const q = searchShipment.toLowerCase();
      return (
        s.tracking_no.toLowerCase().includes(q) ||
        (s.order_no ?? '').toLowerCase().includes(q)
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
                      Bulk Paste (Hingga 1.000 Resi)
                    </button>
                  </div>

                  <div className="flex items-center gap-2">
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

                {scanMode === 'rapid' ? (
                  <form onSubmit={handleRapidSubmit} className="space-y-3">
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        ref={scanInputRef}
                        required
                        value={scanTracking}
                        onChange={(e) => setScanTracking(e.target.value)}
                        placeholder="Arahkan scanner barcode atau ketik resi lalu tekan Enter..."
                        className="flex-1 px-4 py-3 rounded-xl border-2 border-indigo-300 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-indigo-500"
                      />
                      <button
                        type="submit"
                        className="px-5 py-3 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shrink-0"
                      >
                        Scan / Simpan
                      </button>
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
                    <textarea
                      rows={5}
                      value={bulkText}
                      onChange={(e) => setBulkText(e.target.value)}
                      placeholder={
                        'Tempel hingga 1.000 nomor resi (1 resi per baris), contoh:\nSPXID069812345009\nJP9988776655\nNLID0011223344'
                      }
                      className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-indigo-500"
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
                        {bulkSubmitting ? 'Menyimpan...' : 'Simpan Semua'}
                      </button>
                    </div>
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
                              log.kind === 'retur_datang'
                                ? 'text-amber-300 font-semibold'
                                : 'text-sky-300'
                            }
                          >
                            {log.kind === 'retur_datang'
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
                            {log.status === 'success' ? 'Sukses' : 'Duplikat'}
                          </span>
                        </div>
                      </div>
                    ))
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Filter & Tabel Resi Terkirim */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
              <h3 className="text-base font-bold text-slate-900">
                Daftar Resi Terkirim ({filteredShipments.length})
              </h3>
              <div className="flex flex-wrap gap-2">
                <div className="relative">
                  <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
                  <input
                    value={searchShipment}
                    onChange={(e) => setSearchShipment(e.target.value)}
                    placeholder="Cari no. resi / order..."
                    className="pl-9 pr-3 py-1.5 rounded-xl border border-slate-200 text-sm w-48"
                  />
                </div>
                <input
                  type="date"
                  value={filterDate}
                  onChange={(e) => setFilterDate(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm"
                />
                <select
                  value={filterChannel}
                  onChange={(e) => setFilterChannel(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="all">Semua Channel</option>
                  <option value="shopee">Shopee</option>
                  <option value="tiktok">TikTok</option>
                  <option value="lazada">Lazada</option>
                  <option value="reseller">Reseller</option>
                </select>
                <select
                  value={filterCourier}
                  onChange={(e) => setFilterCourier(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="all">Semua Ekspedisi</option>
                  {COURIER_LIST.map((c) => (
                    <option key={c} value={c}>
                      {c}
                    </option>
                  ))}
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">No. Resi &amp; Order</th>
                    <th className="px-4 py-3">Channel</th>
                    <th className="px-4 py-3">Ekspedisi</th>
                    <th className="px-4 py-3">Status Terakhir Kurir</th>
                    <th className="px-4 py-3">Waktu Scan</th>
                    <th className="px-4 py-3 text-right">Lacak</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredShipments.length === 0 ? (
                    <tr>
                      <td
                        colSpan={6}
                        className="px-4 py-8 text-center text-slate-500"
                      >
                        Belum ada data resi sesuai filter.
                      </td>
                    </tr>
                  ) : (
                    filteredShipments.map((s) => (
                      <tr key={s.id} className="hover:bg-slate-50">
                        <td className="px-4 py-3">
                          <div className="font-mono text-xs font-bold text-slate-900">
                            {s.tracking_no}
                          </div>
                          <div className="text-xs text-slate-500">
                            {s.order_no || '-'}
                          </div>
                        </td>
                        <td className="px-4 py-3 uppercase text-xs font-semibold text-indigo-600">
                          {s.channel}
                        </td>
                        <td className="px-4 py-3 font-medium">{s.courier}</td>
                        <td className="px-4 py-3">
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-sky-100 text-sky-700">
                            {s.delivery_status}
                          </span>
                          {s.courier_last_status && (
                            <div className="text-xs text-slate-600 mt-1">
                              {s.courier_last_status}
                              {s.courier_last_location
                                ? ` (${s.courier_last_location})`
                                : ''}
                            </div>
                          )}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-500">
                          {formatTanggalID(s.shipped_at)}
                        </td>
                        <td className="px-4 py-3 text-right">
                          <a
                            href={getCourierTrackingUrl(s.courier, s.tracking_no)}
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                          >
                            Lacak
                            <ExternalLink className="w-3 h-3" />
                          </a>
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
                <button
                  type="button"
                  onClick={() => setShowAddReturn(!showAddReturn)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                >
                  <Plus className="w-3.5 h-3.5" />
                  Catat Retur Baru
                </button>
              </div>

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
