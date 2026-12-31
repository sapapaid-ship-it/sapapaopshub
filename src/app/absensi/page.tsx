'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Camera,
  Upload,
  CheckCircle2,
  AlertCircle,
  LogOut,
  Clock,
  UserCheck,
  Award,
} from 'lucide-react';
import { AttendanceRow } from '@/lib/types';
import { getClientCache, getClientCacheAgeMs, setClientCache } from '@/lib/client-cache';
import PayrollKpiTab from '@/components/PayrollKpiTab';

function compressImageToDataUrl(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const maxDim = 480;
      let w = img.width;
      let h = img.height;
      if (w > maxDim || h > maxDim) {
        if (w > h) {
          h = Math.round((h * maxDim) / w);
          w = maxDim;
        } else {
          w = Math.round((w * maxDim) / h);
          h = maxDim;
        }
      }
      const canvas = document.createElement('canvas');
      canvas.width = w;
      canvas.height = h;
      const ctx = canvas.getContext('2d');
      ctx?.drawImage(img, 0, 0, w, h);
      URL.revokeObjectURL(url);
      resolve(canvas.toDataURL('image/jpeg', 0.72));
    };
    img.onerror = reject;
    img.src = url;
  });
}

export default function AbsensiPage() {
  const [activeTab, setActiveTab] = useState<'selfie' | 'payroll'>('selfie');
  const [records, setRecords] = useState<AttendanceRow[]>([]);
  const [isDemo, setIsDemo] = useState(false);
  const [shiftStatus, setShiftStatus] = useState<'hadir' | 'terlambat' | 'izin' | 'sakit'>('hadir');
  const [locationNote, setLocationNote] = useState('Gudang / Toko');
  const [notes, setNotes] = useState('');
  const [selfieDataUrl, setSelfieDataUrl] = useState<string>('');
  const [cameraActive, setCameraActive] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const videoRef = useRef<HTMLVideoElement>(null);
  const streamRef = useRef<MediaStream | null>(null);

  async function loadAbsensi(force = false) {
    const cacheKey = 'absensi:list';
    if (!force) {
      const cached = getClientCache<{ ok?: boolean; is_demo?: boolean; attendances?: AttendanceRow[] }>(cacheKey, 180_000);
      if (cached && cached.ok) {
        setIsDemo(Boolean(cached.is_demo));
        setRecords(cached.attendances ?? []);
        if (getClientCacheAgeMs(cacheKey) < 45_000) return;
      }
    }
    try {
      const res = await fetch('/api/absensi', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setClientCache(cacheKey, json);
        setIsDemo(Boolean(json.is_demo));
        setRecords(json.attendances ?? []);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal memuat absensi.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal memuat data absensi.' });
    }
  }

  useEffect(() => {
    loadAbsensi();
    return () => {
      streamRef.current?.getTracks().forEach((t) => t.stop());
    };
  }, []);

  async function startCamera() {
    setFeedback(null);
    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: 'user' },
      });
      streamRef.current = stream;
      setCameraActive(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 50);
    } catch {
      setFeedback({
        type: 'error',
        text: 'Kamera tidak tersedia atau izin ditolak. Gunakan tombol Upload Foto Selfie di sebelahnya.',
      });
    }
  }

  function captureSelfie() {
    if (!videoRef.current) return;
    const video = videoRef.current;
    const w = 480;
    const h = Math.round((video.videoHeight / (video.videoWidth || 1)) * w) || 360;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    ctx?.drawImage(video, 0, 0, w, h);
    const dataUrl = canvas.toDataURL('image/jpeg', 0.72);
    setSelfieDataUrl(dataUrl);
    streamRef.current?.getTracks().forEach((t) => t.stop());
    streamRef.current = null;
    setCameraActive(false);
  }

  async function handleFileUpload(file: File) {
    const compressed = await compressImageToDataUrl(file);
    setSelfieDataUrl(compressed);
  }

  async function handleCheckIn(e: React.FormEvent) {
    e.preventDefault();
    if (!selfieDataUrl) {
      setFeedback({ type: 'error', text: 'Ambil atau upload foto selfie terlebih dahulu.' });
      return;
    }
    setSubmitting(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/absensi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          shift_status: shiftStatus,
          selfie_data_url: selfieDataUrl,
          location_note: locationNote,
          notes,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setSelfieDataUrl('');
        setNotes('');
        loadAbsensi();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan absensi.' });
      }
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCheckOut(id: number) {
    setFeedback(null);
    const res = await fetch('/api/absensi', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      loadAbsensi();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal absen pulang.' });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Absensi Selfie &amp; Rekap Produktivitas Tim
          </h1>
          <p className="text-sm text-slate-500">
            Catat kehadiran selfie harian, pantau KPI scan resi per admin, dan hitung rekap payroll bulanan.
            {isDemo && ' (Mode Demo)'}
          </p>
        </div>

        <div className="inline-flex rounded-xl bg-slate-100 p-1 border border-slate-200 self-start">
          <button
            type="button"
            onClick={() => setActiveTab('selfie')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === 'selfie'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Camera className="w-4 h-4" />
            Absensi Selfie Harian
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('payroll')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === 'payroll'
                ? 'bg-white text-indigo-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Award className="w-4 h-4" />
            Rekap KPI &amp; Payroll
          </button>
        </div>
      </div>

      {activeTab === 'payroll' ? (
        <PayrollKpiTab />
      ) : (
        <div className="space-y-6">

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center gap-2.5 text-sm font-medium ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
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

      {/* Form Absensi Selfie */}
      <form
        onSubmit={handleCheckIn}
        className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-5 max-w-2xl"
      >
        <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
          <UserCheck className="w-5 h-5 text-indigo-600" />
          Check-In Absensi Hari Ini
        </h2>

        {/* Kamera / Upload Selfie */}
        <div className="space-y-3">
          <div className="flex flex-wrap gap-2">
            <button
              type="button"
              onClick={startCamera}
              className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
            >
              <Camera className="w-4 h-4" />
              Buka Kamera Selfie
            </button>
            <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200 cursor-pointer">
              <Upload className="w-4 h-4" />
              Upload Foto Selfie
              <input
                type="file"
                accept="image/*"
                capture="user"
                className="hidden"
                onChange={(e) => {
                  const f = e.target.files?.[0];
                  if (f) handleFileUpload(f);
                }}
              />
            </label>
          </div>

          {cameraActive && (
            <div className="space-y-2">
              <video
                ref={videoRef}
                playsInline
                muted
                className="w-full max-w-sm rounded-2xl border border-slate-300 bg-black"
              />
              <button
                type="button"
                onClick={captureSelfie}
                className="px-4 py-2 rounded-xl text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700"
              >
                Jepret Foto Sekarang
              </button>
            </div>
          )}

          {selfieDataUrl && (
            <div className="space-y-1">
              <span className="text-xs font-semibold text-emerald-700">
                Preview Selfie Siap Dikirim:
              </span>
              {/* eslint-disable-next-line @next/next/no-img-element */}
              <img
                src={selfieDataUrl}
                alt="Preview Selfie"
                className="w-44 h-44 object-cover rounded-2xl border-2 border-emerald-400 shadow-xs"
              />
            </div>
          )}
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Status Kehadiran
            </label>
            <select
              value={shiftStatus}
              onChange={(e) =>
                setShiftStatus(
                  e.target.value as 'hadir' | 'terlambat' | 'izin' | 'sakit'
                )
              }
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
            >
              <option value="hadir">Hadir</option>
              <option value="terlambat">Terlambat</option>
              <option value="izin">Izin</option>
              <option value="sakit">Sakit</option>
            </select>
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Lokasi / Shift
            </label>
            <input
              value={locationNote}
              onChange={(e) => setLocationNote(e.target.value)}
              placeholder="Gudang / Studio Live / WFH"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Catatan
            </label>
            <input
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Opsional"
              className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
          </div>
        </div>

        <button
          type="submit"
          disabled={submitting}
          className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-60 shadow-xs"
        >
          {submitting ? 'Menyimpan...' : 'Kirim Absen Masuk (Check-In)'}
        </button>
      </form>

      {/* Riwayat Absensi */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <Clock className="w-5 h-5 text-indigo-600" />
          <h2 className="text-base font-bold text-slate-900">
            Riwayat Absensi ({records.length})
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th className="px-4 py-3">Selfie</th>
                <th className="px-4 py-3">Nama &amp; Role</th>
                <th className="px-4 py-3">Tanggal</th>
                <th className="px-4 py-3">Masuk / Pulang</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {records.length === 0 ? (
                <tr>
                  <td colSpan={6} className="px-4 py-8 text-center text-slate-500">
                    Belum ada data absensi.
                  </td>
                </tr>
              ) : (
                records.map((r) => (
                  <tr key={r.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      {r.selfie_data_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={r.selfie_data_url}
                          alt={r.employee_name}
                          className="w-12 h-12 rounded-xl object-cover border border-slate-200"
                        />
                      ) : (
                        <span className="text-xs text-slate-400">-</span>
                      )}
                    </td>
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">
                        {r.employee_name}
                      </div>
                      <div className="text-xs text-slate-500">
                        {r.role} • {r.location_note || '-'}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-xs text-slate-600">
                      {r.attendance_date}
                    </td>
                    <td className="px-4 py-3 text-xs">
                      <div className="text-emerald-700 font-semibold">
                        In:{' '}
                        {new Date(r.check_in_at).toLocaleTimeString('id-ID', {
                          hour: '2-digit',
                          minute: '2-digit',
                        })}
                      </div>
                      <div className="text-slate-500">
                        Out:{' '}
                        {r.check_out_at
                          ? new Date(r.check_out_at).toLocaleTimeString('id-ID', {
                              hour: '2-digit',
                              minute: '2-digit',
                            })
                          : 'Belum pulang'}
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-emerald-100 text-emerald-700 uppercase">
                        {r.shift_status}
                      </span>
                    </td>
                    <td className="px-4 py-3 text-right">
                      {!r.check_out_at && (
                        <button
                          onClick={() => handleCheckOut(r.id)}
                          className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg text-xs font-semibold bg-slate-900 text-white hover:bg-slate-800"
                        >
                          <LogOut className="w-3.5 h-3.5" />
                          Absen Pulang
                        </button>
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
