'use client';

import { useEffect, useRef, useState, DragEvent } from 'react';
import {
  UploadCloud,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  Loader2,
  Trash2,
  Image as ImageIcon,
  Bot,
  Sparkles,
  Download,
  KeyRound,
  FileText,
  Plus,
} from 'lucide-react';
import type { ParsedMarketplaceRow } from '@/lib/marketplace-parser';
import type { ExtractedPhotoStockItem } from '@/app/api/uploads/photo/process/route';
import { Channel, DocumentUploadRow, UploadDataType } from '@/lib/types';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';

const DATA_TYPE_LABELS: Record<UploadDataType, string> = {
  barang_keluar_marketplace: 'Barang Keluar — Marketplace (Shopee / TikTok / Lazada)',
  barang_keluar_reseller: 'Barang Keluar — Reseller',
  barang_masuk: 'Barang Masuk — Restock / Konveksi',
};

interface CatalogOption {
  id: string;
  sku: string;
  label: string;
  stock_qty: number;
}

function compressPhoto(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const img = new Image();
    const url = URL.createObjectURL(file);
    img.onload = () => {
      try {
        const maxDim = 1400;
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
        if (!ctx) {
          URL.revokeObjectURL(url);
          reject(new Error('Canvas tidak tersedia di browser.'));
          return;
        }
        ctx.drawImage(img, 0, 0, w, h);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.85));
      } catch (err) {
        URL.revokeObjectURL(url);
        reject(err);
      }
    };
    img.onerror = () => {
      URL.revokeObjectURL(url);
      reject(new Error('Gagal membaca file gambar. Gunakan format JPG/PNG/WebP.'));
    };
    img.src = url;
  });
}

export default function UploadExcelPage() {
  const [uploadMode, setUploadMode] = useState<'excel' | 'photo'>('excel');
  const [dataType, setDataType] = useState<UploadDataType>(
    'barang_keluar_marketplace'
  );

  // Excel / PDF State
  const lastRawFileRef = useRef<File | null>(null);
  const [fileName, setFileName] = useState<string>('');
  const [detectedFormatLabel, setDetectedFormatLabel] = useState<string>('');
  const [storeName, setStoreName] = useState<string>('');
  const [detectedChannel, setDetectedChannel] = useState<Channel | 'unknown'>('unknown');
  const [overrideChannel, setOverrideChannel] = useState<Channel | 'auto'>('auto');
  const [rows, setRows] = useState<ParsedMarketplaceRow[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [parsingFile, setParsingFile] = useState(false);
  const [submitting, setSubmitting] = useState(false);

  // Photo & AI Agent State
  const [agentSubMode, setAgentSubMode] = useState<'photo' | 'text'>('photo');
  const [geminiConfigured, setGeminiConfigured] = useState<boolean>(false);
  const [isOwner, setIsOwner] = useState<boolean>(false);
  const [geminiKeyInput, setGeminiKeyInput] = useState('');
  const [savingGeminiKey, setSavingGeminiKey] = useState(false);
  const [photoPreview, setPhotoPreview] = useState<string>('');
  const [photoFileName, setPhotoFileName] = useState<string>('');
  const [photoNotes, setPhotoNotes] = useState<string>('');
  const [quickAgentText, setQuickAgentText] = useState<string>('');
  const [photoHistory, setPhotoHistory] = useState<DocumentUploadRow[]>([]);
  const [processingAgent, setProcessingAgent] = useState<boolean>(false);
  const [applyingAgent, setApplyingAgent] = useState<boolean>(false);

  // Review hasil ekstraksi AI Agent
  const [activeDocId, setActiveDocId] = useState<number | null>(null);
  const [activeDocType, setActiveDocType] = useState<UploadDataType>('barang_masuk');
  const [activeDocDate, setActiveDocDate] = useState<string>('');
  const [activeDocNote, setActiveDocNote] = useState<string>('');
  const [agentItems, setAgentItems] = useState<ExtractedPhotoStockItem[]>([]);
  const [catalogOptions, setCatalogOptions] = useState<CatalogOption[]>([]);

  const [resultMsg, setResultMsg] = useState<{
    type: 'success' | 'error' | 'info';
    text: string;
    detail?: string;
  } | null>(null);

  async function loadPhotoHistory() {
    try {
      const res = await fetch('/api/uploads/photo', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setPhotoHistory(json.uploads ?? []);
        setGeminiConfigured(Boolean(json.gemini_configured));
        setIsOwner(Boolean(json.is_owner));
      }
    } catch {
      // Abaikan jika tabel belum dimigrasi
    }
  }

  useEffect(() => {
    loadPhotoHistory();
  }, []);

  async function parseExcelOrPdfFile(file: File, targetDataType: UploadDataType) {
    setResultMsg(null);
    setFileName(file.name);
    setDetectedFormatLabel('');
    lastRawFileRef.current = file;

    const isPdf =
      file.type === 'application/pdf' ||
      file.name.toLowerCase().endsWith('.pdf');

    setParsingFile(true);
    setRows([]);

    try {
      if (isPdf) {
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
          setDetectedFormatLabel(`Label PDF (${json.total_pages || 1} halaman)`);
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
        return;
      }

      const [buffer, parserMod] = await Promise.all([
        file.arrayBuffer(),
        import('@/lib/marketplace-parser'),
      ]);

      if (targetDataType === 'barang_masuk') {
        const parsedStock = parserMod.parseStockInFile(buffer);
        setDetectedChannel('reseller');
        const fmtLabel =
          parsedStock.detectedFormat === 'size_matrix'
            ? `Matrix Ukuran (Sheet: ${parsedStock.sheetName})`
            : parsedStock.detectedFormat === 'standard_table'
              ? `Tabel Barang Masuk (Sheet: ${parsedStock.sheetName})`
              : parsedStock.detectedFormat === 'free_text'
                ? `Catatan Baris (Sheet: ${parsedStock.sheetName})`
                : 'Tidak Terbaca';
        setDetectedFormatLabel(fmtLabel);
        setRows(parsedStock.rows);

        if (parsedStock.rows.length === 0) {
          setResultMsg({
            type: 'error',
            text: `File "${file.name}" tidak menghasilkan baris Barang Masuk yang valid.`,
            detail:
              parsedStock.headers.length > 0
                ? `Kolom terdeteksi: ${parsedStock.headers.join(', ')}. Pastikan ada kolom Produk/SKU dan Qty/Jumlah (atau kolom ukuran S/M/L/XL) dengan angka > 0, atau download Template Excel Barang Masuk.`
                : 'Sheet kosong atau format tidak dikenali. Gunakan tombol "Download Template Barang Masuk" sebagai contoh format.',
          });
        } else {
          const totalPcs = parsedStock.rows.reduce((s, r) => s + r.qty, 0);
          setResultMsg({
            type: 'success',
            text: `Berhasil membaca ${parsedStock.rows.length} baris Barang Masuk (total +${totalPcs} pcs) — ${fmtLabel}!`,
            detail:
              'Cek preview di bawah (bisa edit Qty/hapus baris) lalu klik "Simpan Barang Masuk (+Stok)".',
          });
        }
        return;
      }

      // Mode Barang Keluar Marketplace / Reseller
      const parsed = parserMod.parseMarketplaceFile(
        buffer,
        overrideChannel === 'auto' ? undefined : overrideChannel
      );
      setDetectedChannel(parsed.detectedChannel);
      setDetectedFormatLabel(
        parsed.detectedChannel !== 'unknown'
          ? `Export ${parsed.detectedChannel.toUpperCase()}`
          : 'Excel / CSV Umum'
      );
      setRows(parsed.rows);

      if (parsed.rows.length === 0) {
        setResultMsg({
          type: 'error',
          text: `Tidak ditemukan baris pesanan valid di file "${file.name}".`,
          detail:
            parsed.headers.length > 0
              ? `Kolom terdeteksi: ${parsed.headers.slice(0, 10).join(', ')}. Jika ini file Barang Masuk/Restock, ubah "Keterangan / Jenis Data" di atas menjadi "Barang Masuk — Restock / Konveksi".`
              : 'Pastikan file Excel/CSV tidak kosong dan berformat valid.',
        });
      } else {
        setResultMsg({
          type: 'success',
          text: `Berhasil membaca ${parsed.rows.length} baris data pesanan dari "${file.name}"!`,
          detail: 'Cek preview di bawah lalu klik "Simpan ke Supabase & Potong Stok".',
        });
      }
    } catch (err) {
      setResultMsg({
        type: 'error',
        text: `Gagal membaca file "${file.name}".`,
        detail:
          err instanceof Error
            ? err.message
            : 'Pastikan file bukan file rusak / terkunci password.',
      });
    } finally {
      setParsingFile(false);
    }
  }

  function handleDataTypeChange(nextType: UploadDataType) {
    setDataType(nextType);
    // Jika user sudah terlanjur pilih file Excel sebelumnya lalu baru ganti Jenis Data ke Barang Masuk, otomatis parse ulang!
    if (uploadMode === 'excel' && lastRawFileRef.current) {
      parseExcelOrPdfFile(lastRawFileRef.current, nextType);
    }
  }

  async function handleDownloadStockInTemplate() {
    const XLSX = await import('xlsx');
    const sample = [
      {
        SKU: 'Barton- L/XL -Cream',
        'Nama Produk': 'Barton',
        Warna: 'Cream',
        Ukuran: 'L/XL',
        Qty: 44,
        Tanggal: getTodayDateWIB(),
        Catatan: 'Restock Konveksi Batch 1',
      },
      {
        SKU: '',
        'Nama Produk': '1986',
        Warna: 'Maroon',
        Ukuran: 'L/XL',
        Qty: 29,
        Tanggal: getTodayDateWIB(),
        Catatan: 'SKU boleh dikosongkan asal Nama Produk + Warna + Ukuran diisi',
      },
    ];
    const ws = XLSX.utils.json_to_sheet(sample);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Barang Masuk');
    XLSX.writeFile(wb, `SAPAPA-Template-Barang-Masuk-${getTodayDateWIB()}.xlsx`);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      if (file.type.startsWith('image/')) {
        setUploadMode('photo');
        setAgentSubMode('photo');
        handlePhotoSelect(file);
      } else {
        parseExcelOrPdfFile(file, dataType);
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
    if (rows.length === 0 || submitting) return;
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
      if (!res.ok || !json.ok) {
        setResultMsg({
          type: 'error',
          text: json.error || `Gagal mengimpor data (HTTP ${res.status}).`,
        });
      } else {
        const s = json.summary;
        const unmatchedNote =
          s.unmatched_skus?.length > 0
            ? `Belum cocok katalog (${s.unmatched_skus.length}): ${s.unmatched_skus.slice(0, 12).join(', ')}`
            : 'Semua SKU cocok & stok terupdate otomatis.';
        setResultMsg({
          type: 'success',
          text: json.message,
          detail:
            dataType === 'barang_masuk'
              ? `SKU Ditambah: ${s.orders_inserted} | Total +${s.stock_deducted_items} pcs | ${unmatchedNote}`
              : `Order Masuk: ${s.orders_inserted} | Duplikat dilewati: ${s.orders_skipped_duplicate} | ${unmatchedNote}`,
        });
        if (dataType === 'barang_masuk') {
          setRows([]);
          setFileName('');
          lastRawFileRef.current = null;
        }
      }
    } catch (err) {
      setResultMsg({
        type: 'error',
        text: 'Terjadi kesalahan jaringan saat menyimpan data.',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSubmitting(false);
    }
  }

  async function handlePhotoSelect(file: File) {
    setResultMsg(null);
    setPhotoFileName(file.name);
    try {
      const compressed = await compressPhoto(file);
      setPhotoPreview(compressed);
    } catch (err) {
      setPhotoPreview('');
      setResultMsg({
        type: 'error',
        text: err instanceof Error ? err.message : 'Gagal membaca file foto.',
      });
    }
  }

  async function runPhotoAgentProcess(payload: {
    document_id?: number;
    file_data_url?: string;
    upload_type: UploadDataType;
    notes?: string;
    raw_text?: string;
  }) {
    setProcessingAgent(true);
    setResultMsg(null);
    try {
      const res = await fetch('/api/uploads/photo/process', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setResultMsg({
          type: 'error',
          text: json.error || 'AI Agent gagal memproses dokumen.',
          detail: json.needs_gemini_key
            ? 'Foto Anda sudah aman tersimpan di Riwayat Foto di bawah. Begitu GEMINI_API_KEY disimpan, klik tombol "Proses AI Agent" pada foto tersebut — atau gunakan tab "Ketik / Paste Teks Cepat" tanpa API key.'
            : undefined,
        });
        return false;
      }

      setActiveDocId(json.document_id ?? null);
      setActiveDocType((json.upload_type as UploadDataType) || payload.upload_type);
      setActiveDocDate(json.document_date || getTodayDateWIB());
      setActiveDocNote(json.summary_note || payload.notes || '');
      setAgentItems(json.items ?? []);
      setCatalogOptions(json.catalog_options ?? []);
      setResultMsg({
        type: 'success',
        text: json.message,
      });
      return true;
    } catch (err) {
      setResultMsg({
        type: 'error',
        text: 'Gagal menghubungi endpoint AI Agent.',
        detail: err instanceof Error ? err.message : undefined,
      });
      return false;
    } finally {
      setProcessingAgent(false);
    }
  }

  async function handlePhotoUploadAndProcess(e: React.FormEvent) {
    e.preventDefault();
    if (!photoPreview || submitting) return;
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
      if (!res.ok || !json.ok) {
        setResultMsg({ type: 'error', text: json.error || 'Gagal upload foto.' });
        return;
      }

      const uploadedId = Number(json.id || 0) || undefined;
      const savedPreview = photoPreview;
      const savedNotes = photoNotes;
      setPhotoPreview('');
      setPhotoFileName('');
      setPhotoNotes('');
      await loadPhotoHistory();

      // Langsung jalankan AI Vision Agent pada foto yang baru diupload!
      await runPhotoAgentProcess({
        document_id: uploadedId,
        file_data_url: savedPreview,
        upload_type: dataType,
        notes: savedNotes,
      });
    } catch {
      setResultMsg({ type: 'error', text: 'Terjadi kesalahan jaringan saat upload foto.' });
    } finally {
      setSubmitting(false);
    }
  }

  async function handleQuickTextParse(e: React.FormEvent) {
    e.preventDefault();
    if (!quickAgentText.trim() || processingAgent) return;
    await runPhotoAgentProcess({
      raw_text: quickAgentText,
      upload_type: dataType,
      notes: photoNotes || 'Input Teks Cepat Agent',
    });
  }

  async function handleSaveGeminiKeyInline(e: React.FormEvent) {
    e.preventDefault();
    if (!geminiKeyInput.trim() || savingGeminiKey) return;
    setSavingGeminiKey(true);
    setResultMsg(null);
    try {
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ gemini_api_key: geminiKeyInput.trim() }),
      });
      const json = await res.json();
      if (json.ok) {
        setGeminiConfigured(true);
        setGeminiKeyInput('');
        setResultMsg({
          type: 'success',
          text: 'GEMINI_API_KEY berhasil disimpan! Sekarang klik tombol "Proses AI Agent" pada foto di bawah.',
        });
      } else {
        setResultMsg({ type: 'error', text: json.error || 'Gagal menyimpan API Key.' });
      }
    } finally {
      setSavingGeminiKey(false);
    }
  }

  async function handleApplyAgentItems() {
    const ready = agentItems.filter((it) => it.variant_id && it.qty > 0);
    if (ready.length === 0 || applyingAgent) return;
    setApplyingAgent(true);
    setResultMsg(null);
    try {
      const res = await fetch('/api/uploads/photo/apply', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          document_id: activeDocId,
          upload_type: activeDocType,
          notes: activeDocNote || activeDocDate,
          items: ready.map((it) => ({
            variant_id: it.variant_id,
            sku: it.sku,
            raw_text: it.raw_text,
            qty: it.qty,
          })),
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        setResultMsg({
          type: 'error',
          text: json.error || 'Gagal menerapkan stok ke database.',
        });
      } else {
        setResultMsg({ type: 'success', text: json.message });
        setAgentItems([]);
        setActiveDocId(null);
        setQuickAgentText('');
        await loadPhotoHistory();
      }
    } catch {
      setResultMsg({ type: 'error', text: 'Terjadi kesalahan jaringan saat menerapkan stok.' });
    } finally {
      setApplyingAgent(false);
    }
  }

  async function handleDeletePhoto(id: number) {
    if (!confirm(`Hapus foto #${id} dari riwayat?`)) return;
    const res = await fetch(`/api/uploads/photo?id=${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (json.ok) {
      if (activeDocId === id) {
        setActiveDocId(null);
        setAgentItems([]);
      }
      loadPhotoHistory();
    } else {
      setResultMsg({ type: 'error', text: json.error || 'Gagal menghapus foto.' });
    }
  }

  function updateAgentRowSku(idx: number, skuOrId: string) {
    const found =
      catalogOptions.find((c) => c.id === skuOrId) ||
      catalogOptions.find((c) => c.sku.toLowerCase() === skuOrId.trim().toLowerCase());
    setAgentItems((prev) =>
      prev.map((row, i) =>
        i === idx
          ? found
            ? {
                ...row,
                variant_id: found.id,
                sku: found.sku,
                current_stock: found.stock_qty,
                confidence: 'exact',
              }
            : { ...row, variant_id: null, sku: skuOrId, confidence: 'unmatched' }
          : row
      )
    );
  }

  const totalNet = rows.reduce((s, r) => s + r.net_amount, 0);
  const totalExcelQty = rows.reduce((s, r) => s + r.qty, 0);
  const readyAgentItems = agentItems.filter((it) => it.variant_id && it.qty > 0);
  const readyAgentPcs = readyAgentItems.reduce((s, it) => s + it.qty, 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          Upload Data (Excel / Sheet / PDF &amp; Foto AI Agent)
        </h1>
        <p className="text-sm text-slate-500">
          Upload data Barang Keluar Marketplace, Barang Keluar Reseller, atau
          Barang Masuk Konveksi via Excel/CSV/Sheet maupun Foto Nota/Buku Catatan
          yang langsung dibaca &amp; dicocokkan SKU oleh AI Agent.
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
              onChange={(e) => handleDataTypeChange(e.target.value as UploadDataType)}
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
                <Bot className="w-4 h-4" />
                Foto / Teks (AI Agent)
              </button>
            </div>
          </div>
        </div>

        {resultMsg && (
          <div
            className={`p-4 rounded-xl border flex items-start gap-3 ${
              resultMsg.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : resultMsg.type === 'info'
                  ? 'bg-sky-50 border-sky-200 text-sky-900'
                  : 'bg-rose-50 border-rose-200 text-rose-900'
            }`}
          >
            {resultMsg.type === 'success' ? (
              <CheckCircle2 className="w-5 h-5 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertCircle
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  resultMsg.type === 'info' ? 'text-sky-600' : 'text-rose-600'
                }`}
              />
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

      {/* MODE 1: UPLOAD EXCEL / CSV / SHEET / PDF */}
      {uploadMode === 'excel' && (
        <>
          <div className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="text-sm font-medium text-slate-700 flex flex-wrap items-center gap-2">
                <span>Deteksi Format:</span>
                <span className="px-2.5 py-0.5 rounded-full text-xs font-semibold bg-indigo-50 text-indigo-700">
                  {detectedFormatLabel
                    ? detectedFormatLabel
                    : overrideChannel !== 'auto'
                      ? `Manual: ${overrideChannel.toUpperCase()}`
                      : detectedChannel === 'unknown'
                        ? dataType === 'barang_masuk'
                          ? 'Mode Barang Masuk (Tabel / Matrix Ukuran / Catatan)'
                          : 'Otomatis (Menunggu File)'
                        : `Terdeteksi: ${detectedChannel.toUpperCase()}`}
                </span>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {dataType === 'barang_masuk' ? (
                  <button
                    type="button"
                    onClick={handleDownloadStockInTemplate}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 text-xs font-semibold hover:bg-emerald-100"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Download Template Barang Masuk
                  </button>
                ) : (
                  <>
                    <input
                      list="sapapa-store-presets"
                      value={storeName}
                      onChange={(e) => setStoreName(e.target.value)}
                      placeholder="Nama Toko (Auto / SAPAPA, By.Fanna)"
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
                  </>
                )}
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
                {dataType === 'barang_masuk'
                  ? 'Seret & lepas Sheet / Excel Barang Masuk (.xlsx / .xls / .csv) di sini'
                  : 'Seret & lepas file Excel (.xlsx / .csv) atau PDF Label Resi (TikTok / Shopee) di sini'}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {dataType === 'barang_masuk'
                  ? 'Mendukung kolom SKU, Produk + Warna + Ukuran, Matrix Ukuran (S/M/L/XL/XXL/L-XL), maupun catatan jumlah (mis. 1+8+34).'
                  : `Jenis data aktif: ${DATA_TYPE_LABELS[dataType]}`}
              </p>

              <label className="mt-4 inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer shadow-xs">
                {parsingFile ? (
                  <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                ) : (
                  <FileSpreadsheet className="w-4 h-4 text-indigo-600" />
                )}
                {parsingFile
                  ? 'Membaca file...'
                  : dataType === 'barang_masuk'
                    ? 'Pilih File Sheet / Excel / CSV Barang Masuk'
                    : 'Pilih File Excel / CSV / PDF Resi'}
                <input
                  type="file"
                  accept={dataType === 'barang_masuk' ? '.xlsx,.xls,.csv' : '.xlsx,.xls,.csv,.pdf'}
                  className="hidden"
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) parseExcelOrPdfFile(f, dataType);
                    e.target.value = '';
                  }}
                />
              </label>

              {fileName && (
                <p className="mt-3 text-xs font-medium text-indigo-600">
                  File terpilih: {fileName} ({rows.length} baris valid
                  {dataType === 'barang_masuk' && totalExcelQty > 0
                    ? ` • Total +${totalExcelQty} pcs`
                    : ''}
                  )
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
                      ? `Mode Barang Masuk: total +${totalExcelQty} pcs akan otomatis dicocokkan ke katalog SKU & menambah stok gudang`
                      : `Estimasi total dana bersih: ${formatRupiah(totalNet)}`}
                  </p>
                </div>

                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => {
                      setRows([]);
                      setFileName('');
                      setDetectedFormatLabel('');
                      lastRawFileRef.current = null;
                      setResultMsg(null);
                    }}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-sm font-medium text-slate-600 hover:bg-slate-100"
                  >
                    <Trash2 className="w-4 h-4" />
                    Bersihkan
                  </button>
                  <button
                    type="button"
                    onClick={handleImportSubmit}
                    disabled={submitting}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60 shadow-xs"
                  >
                    {submitting && <Loader2 className="w-4 h-4 animate-spin" />}
                    {dataType === 'barang_masuk'
                      ? `Simpan Barang Masuk (+${totalExcelQty} pcs)`
                      : 'Simpan ke Supabase & Potong Stok'}
                  </button>
                </div>
              </div>

              <div className="overflow-x-auto max-h-96">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-slate-600 text-xs uppercase sticky top-0">
                    <tr>
                      <th className="px-4 py-3">
                        {dataType === 'barang_masuk' ? 'Ref / Tanggal' : 'No. Pesanan / Ref'}
                      </th>
                      {dataType !== 'barang_masuk' && (
                        <th className="px-4 py-3">Channel</th>
                      )}
                      <th className="px-4 py-3">SKU / Kode</th>
                      <th className="px-4 py-3">Produk</th>
                      {dataType === 'barang_masuk' && (
                        <th className="px-4 py-3">Warna / Ukuran</th>
                      )}
                      <th className="px-4 py-3 text-right">Qty</th>
                      {dataType !== 'barang_masuk' && (
                        <th className="px-4 py-3 text-right">Dana Bersih</th>
                      )}
                      <th className="px-3 py-3 w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {rows.slice(0, 150).map((r, idx) => (
                      <tr key={`${r.order_no}-${idx}`} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-800">
                          <div>{r.order_no}</div>
                          <div className="text-[10px] text-slate-400">{r.order_date}</div>
                        </td>
                        {dataType !== 'barang_masuk' && (
                          <td className="px-4 py-2.5 uppercase text-xs font-semibold text-indigo-600">
                            {dataType === 'barang_keluar_reseller'
                              ? 'reseller'
                              : r.channel}
                          </td>
                        )}
                        <td className="px-4 py-2.5 font-mono text-xs font-semibold">
                          {r.sku}
                        </td>
                        <td className="px-4 py-2.5 text-slate-800 max-w-xs truncate">
                          {r.product_name}
                        </td>
                        {dataType === 'barang_masuk' && (
                          <td className="px-4 py-2.5 text-xs text-slate-600">
                            {[r.color, r.size].filter(Boolean).join(' / ') || '-'}
                          </td>
                        )}
                        <td className="px-4 py-2.5 text-right font-medium">
                          {dataType === 'barang_masuk' ? (
                            <input
                              type="number"
                              min={1}
                              value={r.qty}
                              onChange={(e) => {
                                const q = Math.max(1, Math.round(Number(e.target.value || 1)));
                                setRows((prev) =>
                                  prev.map((row, i) => (i === idx ? { ...row, qty: q } : row))
                                );
                              }}
                              className="w-20 px-2 py-1 rounded-lg border border-slate-200 text-right text-xs font-bold"
                            />
                          ) : (
                            r.qty
                          )}
                        </td>
                        {dataType !== 'barang_masuk' && (
                          <td className="px-4 py-2.5 text-right font-medium text-emerald-700">
                            {formatRupiah(r.net_amount)}
                          </td>
                        )}
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setRows((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-slate-400 hover:text-rose-600"
                            title="Hapus baris ini"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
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

      {/* MODE 2: UPLOAD FOTO & TEKS CEPAT — AI AGENT */}
      {uploadMode === 'photo' && (
        <div className="space-y-6">
          {/* Status AI Vision Gemini + Form Input API Key cepat jika belum dipasang */}
          <div
            className={`rounded-2xl p-4 border flex flex-col sm:flex-row sm:items-center justify-between gap-3 ${
              geminiConfigured
                ? 'bg-emerald-50/70 border-emerald-200'
                : 'bg-amber-50 border-amber-200'
            }`}
          >
            <div className="flex items-start gap-2.5">
              <Sparkles
                className={`w-5 h-5 shrink-0 mt-0.5 ${
                  geminiConfigured ? 'text-emerald-600' : 'text-amber-600'
                }`}
              />
              <div className="text-xs">
                <p className="font-bold text-slate-900">
                  {geminiConfigured
                    ? 'AI Vision Agent Aktif (Gemini Flash)'
                    : 'AI Vision Foto Butuh GEMINI_API_KEY (Gratis dari Google AI Studio)'}
                </p>
                <p className="text-slate-600 mt-0.5">
                  {geminiConfigured
                    ? 'Upload foto nota / catatan tulisan tangan → AI otomatis membaca semua baris barang, menjumlahkan angka (mis. 1+8+34 = 44), dan mencocokkan ke katalog SKU.'
                    : 'Pasang Gemini API Key sekali saja untuk baca foto tulisan tangan otomatis — atau langsung pakai mode "Ketik / Paste Teks Cepat" di bawah tanpa API Key.'}
                </p>
              </div>
            </div>

            {!geminiConfigured && isOwner && (
              <form
                onSubmit={handleSaveGeminiKeyInline}
                className="flex items-center gap-2 shrink-0"
              >
                <div className="relative">
                  <KeyRound className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                  <input
                    type="password"
                    value={geminiKeyInput}
                    onChange={(e) => setGeminiKeyInput(e.target.value)}
                    placeholder="Tempel GEMINI_API_KEY..."
                    className="pl-8 pr-3 py-1.5 rounded-xl border border-amber-300 bg-white text-xs w-52"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingGeminiKey || !geminiKeyInput.trim()}
                  className="px-3 py-1.5 rounded-xl bg-amber-600 hover:bg-amber-700 text-white text-xs font-bold disabled:opacity-50"
                >
                  {savingGeminiKey ? 'Menyimpan...' : 'Aktifkan AI'}
                </button>
              </form>
            )}
          </div>

          {/* Sub-mode Switch: Foto Nota vs Teks Cepat */}
          <div className="bg-white rounded-2xl p-6 border-2 border-emerald-200 shadow-xs space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2 text-base font-bold text-slate-900">
                <Bot className="w-5 h-5 text-emerald-600" />
                AI Agent Pembaca Nota / Catatan ({DATA_TYPE_LABELS[dataType]})
              </div>
              <div className="inline-flex rounded-xl bg-slate-100 p-1 text-xs font-semibold">
                <button
                  type="button"
                  onClick={() => setAgentSubMode('photo')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg ${
                    agentSubMode === 'photo'
                      ? 'bg-white text-emerald-700 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  <ImageIcon className="w-3.5 h-3.5" />
                  Upload Foto Nota / Buku
                </button>
                <button
                  type="button"
                  onClick={() => setAgentSubMode('text')}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg ${
                    agentSubMode === 'text'
                      ? 'bg-white text-indigo-700 shadow-xs'
                      : 'text-slate-600'
                  }`}
                >
                  <FileText className="w-3.5 h-3.5" />
                  Ketik / Paste Teks Cepat
                </button>
              </div>
            </div>

            {agentSubMode === 'photo' ? (
              <form onSubmit={handlePhotoUploadAndProcess} className="space-y-4">
                <div className="flex flex-wrap items-center gap-3">
                  <label className="inline-flex items-center gap-2 px-4 py-2.5 rounded-xl bg-emerald-600 text-white text-sm font-semibold hover:bg-emerald-700 cursor-pointer shadow-xs">
                    <ImageIcon className="w-4 h-4" />
                    Pilih Foto / Ambil dari Kamera
                    <input
                      type="file"
                      accept="image/*"
                      className="hidden"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        if (f) handlePhotoSelect(f);
                        e.target.value = '';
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
                    Keterangan Tambahan (opsional)
                  </label>
                  <input
                    value={photoNotes}
                    onChange={(e) => setPhotoNotes(e.target.value)}
                    placeholder="Misal: Barang masuk Kamis 3 Des konveksi utama"
                    className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm"
                  />
                </div>

                <button
                  type="submit"
                  disabled={!photoPreview || submitting || processingAgent}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {(submitting || processingAgent) && (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  )}
                  {processingAgent
                    ? 'AI Agent sedang membaca foto...'
                    : submitting
                      ? 'Mengupload foto...'
                      : 'Upload & Proses Otomatis dengan AI Agent'}
                </button>
              </form>
            ) : (
              <form onSubmit={handleQuickTextParse} className="space-y-3">
                <p className="text-xs text-slate-500">
                  Tempel catatan barang (1 baris per item) — mendukung penjumlahan seperti{' '}
                  <code className="bg-slate-100 px-1 rounded">1 + 1 + 8 + 34</code> dan baris
                  lanjutan warna tanpa mengulang nama produk. Langsung bekerja tanpa API Key!
                </p>
                <textarea
                  rows={6}
                  value={quickAgentText}
                  onChange={(e) => setQuickAgentText(e.target.value)}
                  placeholder={
                    'Contoh:\nBarton cream L/XL 1 + 1 + 8 + 34\nBarton cream S/M 2\n1986 maroon L/XL 29\nCoat bw S/M 3'
                  }
                  className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 text-sm font-mono focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
                <button
                  type="submit"
                  disabled={!quickAgentText.trim() || processingAgent}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-50"
                >
                  {processingAgent ? (
                    <Loader2 className="w-4 h-4 animate-spin" />
                  ) : (
                    <Sparkles className="w-4 h-4" />
                  )}
                  {processingAgent ? 'Mencocokkan ke Katalog SKU...' : 'Baca & Cocokkan SKU Katalog'}
                </button>
              </form>
            )}
          </div>

          {/* HASIL EKSTRAKSI AI AGENT — REVIEW & TERAPKAN KE STOK */}
          {agentItems.length > 0 && (
            <div className="bg-white rounded-2xl border-2 border-indigo-200 shadow-sm overflow-hidden">
              <div className="px-5 py-4 bg-indigo-50/70 border-b border-indigo-100 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-indigo-950 flex items-center gap-2">
                    <Sparkles className="w-4 h-4 text-indigo-600" />
                    Hasil Baca AI Agent ({agentItems.length} baris • Siap Terapkan:{' '}
                    {readyAgentItems.length} SKU / {readyAgentPcs} pcs)
                  </h2>
                  <p className="text-xs text-indigo-800/80">
                    {activeDocDate && `Tanggal: ${activeDocDate} • `}
                    Periksa kecocokan SKU &amp; Qty di bawah sebelum diterapkan ke stok gudang.
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    onClick={() =>
                      setAgentItems((prev) => [
                        ...prev,
                        {
                          raw_text: 'Tambah manual',
                          product_name: '',
                          color: '',
                          size: '',
                          qty: 1,
                          variant_id: null,
                          sku: '',
                          matched_product_name: '',
                          matched_color: '',
                          matched_size: '',
                          current_stock: 0,
                          confidence: 'unmatched',
                          candidates: [],
                        },
                      ])
                    }
                    className="inline-flex items-center gap-1 px-3 py-2 rounded-xl bg-white border border-indigo-200 text-indigo-700 text-xs font-semibold hover:bg-indigo-50"
                  >
                    <Plus className="w-3.5 h-3.5" />
                    Tambah Baris
                  </button>
                  <button
                    type="button"
                    onClick={handleApplyAgentItems}
                    disabled={readyAgentItems.length === 0 || applyingAgent}
                    className="inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50 shadow-xs"
                  >
                    {applyingAgent && <Loader2 className="w-4 h-4 animate-spin" />}
                    {activeDocType === 'barang_masuk'
                      ? `Terapkan ke Stok (+${readyAgentPcs} pcs)`
                      : `Terapkan Keluar (-${readyAgentPcs} pcs)`}
                  </button>
                </div>
              </div>

              <datalist id="sapapa-agent-catalog-skus">
                {catalogOptions.map((c) => (
                  <option key={c.id} value={c.sku}>
                    {c.label}
                  </option>
                ))}
              </datalist>

              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 uppercase text-[11px]">
                    <tr>
                      <th className="px-4 py-2.5">Catatan Terbaca</th>
                      <th className="px-4 py-2.5">SKU Katalog SAPAPA</th>
                      <th className="px-4 py-2.5">Status</th>
                      <th className="px-4 py-2.5 text-right w-24">Qty</th>
                      <th className="px-3 py-2.5 w-10" />
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {agentItems.map((it, idx) => (
                      <tr key={idx} className="hover:bg-slate-50/70">
                        <td className="px-4 py-2.5">
                          <div className="font-semibold text-slate-900">{it.raw_text}</div>
                          <div className="text-[11px] text-slate-400">
                            {[it.product_name, it.color, it.size].filter(Boolean).join(' • ')}
                          </div>
                        </td>
                        <td className="px-4 py-2.5 min-w-[260px] space-y-1">
                          {it.candidates.length > 0 && (
                            <select
                              value={it.variant_id || ''}
                              onChange={(e) => updateAgentRowSku(idx, e.target.value)}
                              className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-xs font-medium"
                            >
                              <option value="">-- Pilih dari rekomendasi --</option>
                              {it.candidates.map((c) => (
                                <option key={c.variant_id} value={c.variant_id}>
                                  {c.sku} (Stok: {c.stock_qty}) [{c.score}%]
                                </option>
                              ))}
                            </select>
                          )}
                          <input
                            list="sapapa-agent-catalog-skus"
                            value={it.sku}
                            onChange={(e) => updateAgentRowSku(idx, e.target.value)}
                            placeholder="Atau ketik/cari SKU katalog..."
                            className="w-full px-2.5 py-1 rounded-lg border border-slate-200 font-mono text-[11px]"
                          />
                        </td>
                        <td className="px-4 py-2.5">
                          <span
                            className={`inline-flex px-2 py-0.5 rounded-full text-[10px] font-bold ${
                              it.variant_id
                                ? it.confidence === 'exact'
                                  ? 'bg-emerald-100 text-emerald-700'
                                  : it.confidence === 'ambiguous'
                                    ? 'bg-amber-100 text-amber-800'
                                    : 'bg-sky-100 text-sky-700'
                                : 'bg-rose-100 text-rose-700'
                            }`}
                          >
                            {it.variant_id
                              ? it.confidence === 'exact'
                                ? 'Cocok'
                                : it.confidence === 'ambiguous'
                                  ? 'Cek Varian'
                                  : 'Fuzzy Cocok'
                              : 'Pilih SKU'}
                          </span>
                        </td>
                        <td className="px-4 py-2.5 text-right">
                          <input
                            type="number"
                            min={1}
                            value={it.qty}
                            onChange={(e) => {
                              const q = Math.max(1, Math.round(Number(e.target.value || 1)));
                              setAgentItems((prev) =>
                                prev.map((row, i) => (i === idx ? { ...row, qty: q } : row))
                              );
                            }}
                            className="w-20 px-2 py-1 rounded-lg border border-slate-200 text-right font-bold"
                          />
                        </td>
                        <td className="px-3 py-2.5 text-right">
                          <button
                            type="button"
                            onClick={() =>
                              setAgentItems((prev) => prev.filter((_, i) => i !== idx))
                            }
                            className="text-slate-400 hover:text-rose-600"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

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
                      className="w-full h-44 object-cover bg-white"
                    />
                    <div className="p-3 space-y-2 text-xs flex-1 flex flex-col justify-between">
                      <div className="space-y-1">
                        <div className="flex items-center justify-between gap-1">
                          <span className="font-bold text-indigo-700">
                            {DATA_TYPE_LABELS[item.upload_type] || item.upload_type}
                          </span>
                          <span
                            className={`px-2 py-0.5 rounded-full font-semibold shrink-0 ${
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
                        <p className="text-slate-600 truncate">
                          {item.notes || item.file_name}
                        </p>
                        <p className="text-slate-400">Oleh: {item.uploaded_by}</p>
                      </div>

                      <div className="flex items-center gap-2 pt-2 border-t border-slate-200/80">
                        {item.ai_status !== 'processed' && (
                          <button
                            type="button"
                            disabled={processingAgent}
                            onClick={() =>
                              runPhotoAgentProcess({
                                document_id: item.id,
                                upload_type: item.upload_type,
                                notes: item.notes || undefined,
                              })
                            }
                            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-700 text-white font-semibold disabled:opacity-50"
                          >
                            {processingAgent ? (
                              <Loader2 className="w-3.5 h-3.5 animate-spin" />
                            ) : (
                              <Sparkles className="w-3.5 h-3.5" />
                            )}
                            Proses AI Agent
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleDeletePhoto(item.id)}
                          className="p-1.5 rounded-lg border border-slate-200 bg-white text-slate-500 hover:text-rose-600 hover:border-rose-200"
                          title="Hapus foto"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                        </button>
                      </div>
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
