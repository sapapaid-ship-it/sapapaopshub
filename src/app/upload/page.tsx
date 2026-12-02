'use client';

import { useState, DragEvent } from 'react';
import {
  UploadCloud,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Trash2,
} from 'lucide-react';
import {
  ParsedMarketplaceRow,
  parseMarketplaceFile,
} from '@/lib/marketplace-parser';
import { Channel } from '@/lib/types';
import { formatRupiah } from '@/lib/format';

export default function UploadExcelPage() {
  const [fileName, setFileName] = useState<string>('');
  const [detectedChannel, setDetectedChannel] = useState<Channel | 'unknown'>('unknown');
  const [overrideChannel, setOverrideChannel] = useState<Channel | 'auto'>('auto');
  const [rows, setRows] = useState<ParsedMarketplaceRow[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [resultMsg, setResultMsg] = useState<{
    type: 'success' | 'error';
    text: string;
    detail?: string;
  } | null>(null);

  async function handleFile(file: File) {
    setResultMsg(null);
    setFileName(file.name);
    const buffer = await file.arrayBuffer();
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
    if (file) handleFile(file);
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
        body: JSON.stringify({ rows }),
      });
      const json = await res.json();
      if (!json.ok) {
        setResultMsg({ type: 'error', text: json.error || 'Gagal mengimpor data.' });
      } else {
        const s = json.summary;
        const unmatchedNote =
          s.unmatched_skus?.length > 0
            ? `SKU belum terdaftar (stok tidak terpotong): ${s.unmatched_skus.join(', ')}`
            : 'Semua SKU cocok & stok terpotong otomatis.';
        setResultMsg({
          type: 'success',
          text: json.message,
          detail: `Order masuk: ${s.orders_inserted} | Duplikat dilewati: ${s.orders_skipped_duplicate} | ${unmatchedNote}`,
        });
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
          Upload Excel Marketplace
        </h1>
        <p className="text-sm text-slate-500">
          Impor laporan pesanan XLSX/CSV dari Shopee, TikTok Shop, atau Lazada
          tanpa API key. Anti-duplikat otomatis berdasarkan nomor pesanan.
        </p>
      </div>

      {/* Dropzone & Channel Override */}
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
            </select>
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
            Seret & lepas file Excel (.xlsx / .csv) di sini
          </p>
          <p className="text-xs text-slate-500 mt-1">
            Mendukung export Order Shopee, TikTok Shop Seller Center, & Lazada
          </p>

          <label className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer shadow-xs">
            <FileSpreadsheet className="w-4 h-4 text-indigo-600" />
            Pilih File dari Komputer
            <input
              type="file"
              accept=".xlsx,.xls,.csv"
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

      {/* Preview Table */}
      {rows.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
            <div>
              <h2 className="text-base font-bold text-slate-900">
                Preview Data ({rows.length} baris)
              </h2>
              <p className="text-xs text-slate-500">
                Estimasi total dana bersih: {formatRupiah(totalNet)}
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
                Simpan ke Supabase & Potong Stok
              </button>
            </div>
          </div>

          <div className="overflow-x-auto max-h-96">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase sticky top-0">
                <tr>
                  <th className="px-4 py-3">No. Pesanan</th>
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
                      {r.channel}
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
    </div>
  );
}
