'use client';

import { useEffect, useState, DragEvent } from 'react';
import {
  UploadCloud,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Trash2,
  Image as ImageIcon,
  Bot,
} from 'lucide-react';
import type { ParsedMarketplaceRow } from '@/lib/marketplace-parser';
import { Channel, DocumentUploadRow, UploadDataType } from '@/lib/types';
import { formatRupiah } from '@/lib/format';

const DATA_TYPE_LABELS: Record<UploadDataType, string> = {
  barang_keluar_marketplace: 'Barang Keluar — Marketplace (Shopee / TikTok / Lazada)',
  barang_keluar_reseller: 'Barang Keluar — Reseller',
  barang_masuk: 'Barang Masuk — Restock / Konveksi',
};

function compressPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      const maxDim = 1280;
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
      resolve(canvas.toDataURL('image/jpeg', 0.8));
    };
    img.onerror = reject;
    img.src = url;
  });
}

export default function UploadExcelPage() {
  const [uploadMode, setUploadMode] = useState<'excel' | 'photo'>('excel');
  const [dataType, setDataType] = useState<UploadDataType>(
    'barang_keluar_marketplace'
  );

  // Excel / PDF State
  const [fileName, setFileName] = useState<string>('');
  const [storeName, setStoreName] = useState<string>('');
  const [detectedChannel, setDetectedChannel] = useState<Channel | 'unknown'>('unknown');
  const [overrideChannel, setOverrideChannel] = useState<Channel | 'auto'>('auto');
  const [rows, setRows] = useState<ParsedMarketplaceRow[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [parsingPdf, setParsingPdf] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Photo State (untuk diolah Agent)
  const [photoPreview, setPhotoPreview] = useState<string>('');
  const [photoFileName, setPhotoFileName] = useState<string>('');
  const [photoNotes, setPhotoNotes] = useState<string>('');
  const [photoHistory, setPhotoHistory] = useState<DocumentUploadRow[]>([]);

  const [resultMsg, setResultMsg] = useState<{
    type: 'success' | 'error';
    text: string;
    detail?: string;
  } | null>(null);

  async function loadPhotoHistory() {
    try {
      const res = await fetch('/api/uploads/photo', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setPhotoHistory(json.uploads ?? []);
      }
    } catch {
      // Abaikan jika tabel belum dimigrasi
    }
  }

  useEffect(() => {
    loadPhotoHistory();
  }, []);

  async function handleFile(file: File) {
    setResultMsg(null);
    setFileName(file.name);

    const isPdf =
      file.type === 'application/pdf' ||
      file.name.toLowerCase().endsWith('.pdf');

    if (isPdf) {
      setParsingPdf(true);
      setRows([]);
      try {
        const fd = new FormData();
        fd.append('file', file);
        fd.append('channel', overrideChannel);
        const res = await fetch('/api/uploads/pdf-label', {
          method: 'POST',
          body: fd,
        });
        const json = await res.json();
        if (!json.ok) {
          setResultMsg({
            type: 'error',
            text: json.error || 'Gagal membaca file PDF label.',
          });
        } else {
          setDetectedChannel(json.detectedChannel || 'unknown');
          setRows(json.rows ?? []);
          if (!storeName && json.rows?.[0]?.store_name) {
            setStoreName(json.rows[0].store_name);
          }
          if (!json.rows || json.rows.length === 0) {
            setResultMsg({
              type: 'error',
              text: 'Tidak ditemukan nomor resi / pesanan di dalam PDF tersebut.',
            });
          } else {
            setResultMsg({
              type: 'success',
              text: `Berhasil membaca ${json.rows.length} pesanan dari ${json.total_pages} halaman PDF!`,
              detail:
                'Silakan cek preview di bawah lalu klik "Simpan ke Supabase & Potong Stok".',
            });
          }
        }
      } catch {
        setResultMsg({
          type: 'error',
          text: 'Terjadi kesalahan saat memproses PDF.',
        });
      } finally {
        setParsingPdf(false);
      }
      return;
    }

    const [buffer, { parseMarketplaceFile }] = await Promise.all([
      file.arrayBuffer(),
      import('@/lib/marketplace-parser'),
    ]);
    const parsed = parseMarketplaceFile(
      buffer,
      overrideChannel === 'auto' ? undefined : overrideChannel
    );
    setDetectedChannel(parsed.detectedChannel);
    setRows(parsed.rows);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      if (file.type.startsWith('image/')) {
        setUploadMode('photo');
        handlePhotoSelect(file);
      } else {
        handleFile(file);
      }
    }
  }

  function applyChannelOverride(val: Channel | 'auto') {
    setOverrideChannel(val);
    if (val !== 'auto' && rows.length > 0) {
      setRows((prev) => prev.map((r) => ({ ...r, channel: val })));
    }
  }

  async function handleImportSubmit() {
    if (rows.length === 0) return;
    setSubmitting(true);
    setResultMsg(null);
    try {
      const res = await fetch('/api/marketplace/import', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          rows: storeName.trim()
            ? rows.map((r) => ({ ...r, store_name: storeName.trim() }))
            : rows,
          data_type: dataType,
          store_name: storeName.trim() || undefined,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setResultMsg({ type: 'error', text: json.error || 'Gagal mengimpor data.' });
      } else {
        const s = json.summary;
        const unmatchedNote =
          s.unmatched_skus?.length > 0
            ? `SKU belum terdaftar: ${s.unmatched_skus.join(', ')}`
            : 'Semua SKU cocok & stok terupdate otomatis.';
        setResultMsg({
          type: 'success',
          text: json.message,
          detail: `Diproses: ${s.orders_inserted} | Duplikat dilewati: ${s.orders_skipped_duplicate} | ${unmatchedNote}`,
        });
      }
    } catch {
      setResultMsg({ type: 'error', text: 'Terjadi kesalahan jaringan.' });
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePhotoSelect(file: File) {
    setResultMsg(null);
    setPhotoFileName(file.name);
    const compressed = await compressPhoto(file);
    setPhotoPreview(compressed);
  }

  async function handlePhotoUpload(e: React.FormEvent) {
    e.preventDefault();
    if (!photoPreview) return;
    setSubmitting(true);
    setResultMsg(null);
    try {
      const res = await fetch('/api/uploads/photo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          upload_type: dataType,
          channel:
            dataType === 'barang_keluar_reseller'
              ? 'reseller'
              : overrideChannel === 'auto'
                ? 'shopee'
                : overrideChannel,
          file_name: photoFileName || `foto-${Date.now()}.jpg`,
          file_data_url: photoPreview,
          notes: photoNotes,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setResultMsg({ type: 'success', text: json.message });
        setPhotoPreview('');
        setPhotoFileName('');
        setPhotoNotes('');
        loadPhotoHistory();
      } else {
        setResultMsg({ type: 'error', text: json.error || 'Gagal upload foto.' });
      }
    } catch {
      setResultMsg({ type: 'error', text: 'Terjadi kesalahan jaringan.' });
    } finally {
      setSubmitting(false);
    }
  }

  const totalNet = rows.reduce((s, r) => s + r.net_amount, 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          Upload Data (Excel &amp; Foto untuk Agent)
        </h1>
        <p className="text-sm text-slate-500">
          Upload data Barang Keluar Marketplace, Barang Keluar Reseller, atau
          Barang Masuk dalam bentuk Excel/CSV maupun Foto Nota/Rekap untuk
          diolah langsung oleh Agent.
        </p>
      </div>

      {/* Pilihan Jenis Data & Mode Upload */}
      <div className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-bold uppercase text-slate-600 mb-1.5">
              Keterangan / Jenis Data *
            </label>
            <select
              value={dataType}
              onChange={(e) => setDataType(e.target.value as UploadDataType)}
              className="w-full px-3.5 py-2.5 rounded-xl border-2 border-indigo-200 text-sm font-semibold bg-white text-slate-800"
            >
              {Object.entries(DATA_TYPE_LABELS).map(([k, label]) => (
                <option key={k} value={k}>
                  {label}
                </option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-bold uppercase text-slate-600 mb-1.5">
              Format File yang Diupload
            </label>
            <div className="grid grid-cols-2 gap-2">
              <button
                type="button"
                onClick={() => {
                  setUploadMode('excel');
                  setResultMsg(null);
                }}
                className={`inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-sm font-semibold border ${
                  uploadMode === 'excel'
                    ? 'bg-indigo-600 text-white border-indigo-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <FileSpreadsheet className="w-4 h-4" />
                Excel / CSV / PDF Resi
              </button>
              <button
                type="button"
                onClick={() => {
                  setUploadMode('photo');
                  setResultMsg(null);
                }}
                className={`inline-flex items-center justify-center gap-2 py-2.5 px-3 rounded-xl text-sm font-semibold border ${
                  uploadMode === 'photo'
                    ? 'bg-emerald-600 text-white border-emerald-600'
                    : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                }`}
              >
                <ImageIcon className="w-4 h-4" />
                Foto (Olahan Agent)
              </button>
            </div>
          </div>
        </div>

        {resultMsg && (
          <div
            className={`p-4 rounded-xl border flex items-start gap-3 ${
              resultMsg.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            {resultMsg.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle className="w-5 h-5 text-rose-600 shrink-0 mt-0.5" />
            )}
            <div className="text-sm">
              <p className="font-semibold">{resultMsg.text}</p>
              {resultMsg.detail && (
                <p className="text-xs mt-1 opacity-90">{resultMsg.detail}</p>
              )}
            </div>
          </div>
        )}
      </div>

      {/* MODE 1: UPLOAD EXCEL / CSV */}
      {uploadMode === 'excel' && (
        <>
          <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-sm font-medium text-slate-700">
                Deteksi Format Kolom:
                <span className="ml-2 px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700 uppercase">
                  {overrideChannel !== 'auto'
                    ? `Manual: ${overrideChannel}`
                    : detectedChannel === 'unknown'
                      ? 'Otomatis (Menunggu File)'
                      : `Terdeteksi: ${detectedChannel}`}
                </span>
              </div>

              <div className="flex items-center gap-2">
                <label className="text-xs font-medium text-slate-500">
                  Paksa Channel:
                </label>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    list="sapapa-store-presets"
                    value={storeName}
                    onChange={(e) => setStoreName(e.target.value)}
                    placeholder="Nama Toko (Auto / mis. SAPAPA, By.Fanna)"
                    className="text-sm border border-slate-200 rounded-xl px-3 py-1.5 bg-white text-slate-700 w-56"
                  />
                  <datalist id="sapapa-store-presets">
                    <option value="SAPAPA" />
                    <option value="By.Fanna" />
                    <option value="your.outwear" />
                  </datalist>
                  <select
                    value={overrideChannel}
                    onChange={(e) =>
                      applyChannelOverride(e.target.value as Channel | 'auto')
                    }
                    className="text-sm border border-slate-200 rounded-xl px-3 py-1.5 bg-white text-slate-700"
                  >
                    <option value="auto">Deteksi Otomatis</option>
                    <option value="shopee">Shopee</option>
                    <option value="tiktok">TikTok Shop</option>
                    <option value="lazada">Lazada</option>
                    <option value="reseller">Reseller</option>
                  </select>
                </div>
              </div>
            </div>

            <div
              onDragOver={(e) => {
                e.preventDefault();
                setIsDragging(true);
              }}
              onDragLeave={() => setIsDragging(false)}
              onDrop={onDrop}
              className={`border-2 border-dashed rounded-2xl p-8 text-center transition-colors ${
                isDragging
                  ? 'border-indigo-500 bg-indigo-50/50'
                  : 'border-slate-300 hover:border-indigo-400 bg-slate-50/50'
              }`}
            >
              <UploadCloud className="w-10 h-10 text-indigo-500 mx-auto mb-3" />
              <p className="text-sm font-semibold text-slate-800">
                Seret &amp; lepas file Excel (.xlsx / .csv) atau PDF Label Resi (TikTok / Shopee) di sini
              </p>
              <p className="text-xs text-slate-500 mt-1">
                Jenis data aktif: <strong>{DATA_TYPE_LABELS[dataType]}</strong>
              </p>

              <label className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer shadow-xs">
                {parsingPdf ? (
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                ) : (
                  <FileSpreadsheet className="w-4 h-4 text-indigo-600" />
                )}
                {parsingPdf
                  ? 'Membaca halaman PDF...'
                  : 'Pilih File Excel / CSV / PDF Resi'}
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv,.pdf"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleFile(f);
                  }}
                />
              </label>

              {fileName && (
                <p className="mt-3 text-xs font-medium text-indigo-600">
                  File terpilih: {fileName} ({rows.length} baris valid)
                </p>
              )}
            </div>
          </div>

          {rows.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900">
                    Preview Data ({rows.length} baris)
                  </h2>
                  <p className="text-xs text-slate-500">
                    {dataType === 'barang_masuk'
                      ? 'Mode Barang Masuk: stok akan otomatis bertambah (+qty)'
                      : `Estimasi total dana bersih: ${formatRupiah(totalNet)}`}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    onClick={() => {
                      setRows([]);
                      setFileName('');
                      setResultMsg(null);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100"
                  >
                    <Trash2 className="w-4 h-4" />
                    Bersihkan
                  </button>
                  <button
                    onClick={handleImportSubmit}
                    disabled={submitting}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60 shadow-xs"
                  >
                    {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                    {dataType === 'barang_masuk'
                      ? 'Simpan Barang Masuk (+Stok)'
                      : 'Simpan ke Supabase & Potong Stok'}
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto max-h-96">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-slate-600 text-xs uppercase sticky top-0">
                    <tr>
                      <th className="px-4 py-3">No. Pesanan / Ref</th>
                      <th className="px-4 py-3">Channel</th>
                      <th className="px-4 py-3">Tanggal</th>
                      <th className="px-4 py-3">SKU</th>
                      <th className="px-4 py-3">Produk</th>
                      <th className="px-4 py-3 text-right">Qty</th>
                      <th className="px-4 py-3 text-right">Dana Bersih</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.slice(0, 100).map((r, idx) => (
                      <tr key={`${r.order_no}-${idx}`} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-800">
                          {r.order_no}
                        </td>
                        <td className="px-4 py-2.5 uppercase text-xs font-semibold text-indigo-600">
                          {dataType === 'barang_keluar_reseller'
                            ? 'reseller'
                            : r.channel}
                        </td>
                        <td className="px-4 py-2.5 text-xs text-slate-600">
                          {r.order_date}
                        </td>
                        <td className="px-4 py-2.5 font-mono text-xs font-semibold">
                          {r.sku}
                        </td>
                        <td className="px-4 py-2.5 text-slate-800 max-w-xs truncate">
                          {r.product_name}
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium">
                          {r.qty}
                        </td>
                        <td className="px-4 py-2.5 text-right font-medium text-emerald-700">
                          {formatRupiah(r.net_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}

      {/* MODE 2: UPLOAD FOTO UNTUK DIOLAH AGENT */}
      {uploadMode === 'photo' && (
        <div className="space-y-6">
          <form
            onSubmit={handlePhotoUpload}
            className="bg-white rounded-2xl p-6 border-2 border-emerald-200 shadow-xs space-y-4"
          >
            <div className="flex items-center gap-2 text-base font-bold text-slate-900">
              <Bot className="w-5 h-5 text-emerald-600" />
              Upload Foto Nota / Resi / Rekap untuk Diolah Langsung oleh Agent
            </div>
            <p className="text-xs text-slate-500">
              Foto yang diupload otomatis tersimpan di Supabase dan bisa langsung
              dibaca &amp; diolah oleh Agent melalui endpoint{' '}
              <code className="font-mono bg-slate-100 px-1.5 py-0.5 rounded">
                GET /api/bot/pending-uploads
              </code>
              .
            </p>

            <div className="flex flex-wrap items-center gap-3">
              <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 cursor-pointer shadow-xs">
                <ImageIcon className="w-4 h-4" />
                Pilih / Foto dari Kamera HP
                <input
                  type="file"
                  accept="image/*"
                  capture="environment"
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handlePhotoSelect(f);
                  }}
                />
              </label>
              {photoFileName && (
                <span className="text-xs font-medium text-emerald-700">
                  Foto terpilih: {photoFileName}
                </span>
              )}
            </div>

            {photoPreview && (
              <div className="space-y-2">
                {/* eslint-disable-next-line @next/next/no-img-element */}
                <img
                  src={photoPreview}
                  alt="Preview Dokumen"
                  className="max-h-72 rounded-2xl border border-slate-200 shadow-xs"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Keterangan Tambahan untuk Agent (opsional)
              </label>
              <input
                value={photoNotes}
                onChange={(e) => setPhotoNotes(e.target.value)}
                placeholder="Misal: Nota restock konveksi 30 pcs KML-OW-M atau rekap order reseller Bu Rina"
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm"
              />
            </div>

            <button
              type="submit"
              disabled={!photoPreview || submitting}
              className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
            >
              {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
              Kirim Foto ke Antrean Agent
            </button>
          </form>

          {/* Galeri Riwayat Foto Upload */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h2 className="text-base font-bold text-slate-900">
                Riwayat Foto Masuk Antrean Agent ({photoHistory.length})
              </h2>
            </div>
            <div className="p-4 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {photoHistory.length === 0 ? (
                <p className="text-sm text-slate-500 col-span-full text-center py-6">
                  Belum ada foto yang diupload.
                </p>
              ) : (
                photoHistory.map((item) => (
                  <div
                    key={item.id}
                    className="rounded-xl border border-slate-200 overflow-hidden bg-slate-50 flex flex-col"
                  >
                    {/* eslint-disable-next-line @next/next/no-img-element */}
                    <img
                      src={item.file_data_url}
                      alt={item.file_name}
                      className="w-full h-40 object-cover bg-white"
                    />
                    <div className="p-3 space-y-1 text-xs flex-1">
                      <div className="flex items-center justify-between gap-1">
                        <span className="font-bold text-indigo-700">
                          {DATA_TYPE_LABELS[item.upload_type] || item.upload_type}
                        </span>
                        <span
                          className={`px-2 py-0.5 rounded-full font-semibold ${
                            item.ai_status === 'processed'
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-amber-100 text-amber-800'
                          }`}
                        >
                          {item.ai_status === 'processed'
                            ? 'Selesai Diolah'
                            : 'Menunggu Agent'}
                        </span>
                      </div>
                      <p className="text-slate-600">{item.notes || item.file_name}</p>
                      <p className="text-slate-400">Oleh: {item.uploaded_by}</p>
                    </div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
