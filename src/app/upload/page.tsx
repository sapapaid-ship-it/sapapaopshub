'use client';

import { useEffect, useRef, useState, DragEvent } from 'react';
import Link from 'next/link';
import {
  UploadCloud,
  FileSpreadsheet,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  ExternalLink,
  Loader2,
  Trash2,
  Image as ImageIcon,
  Bot,
  Sparkles,
  Download,
  KeyRound,
  FileText,
  Plus,
  Volume2,
  VolumeX,
  RefreshCw,
  ShieldAlert,
  Search,
} from 'lucide-react';
import type { ParsedMarketplaceRow } from '@/lib/marketplace-parser';
import type { ExtractedPhotoStockItem } from '@/app/api/uploads/photo/process/route';
import { Channel, DocumentUploadRow, UploadDataType } from '@/lib/types';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import {
  playRejectionVoiceAlert,
  playSuccessChime,
  stopVoiceAlert,
} from '@/lib/audio-alert';
import TablePagination from '@/components/TablePagination';

const MAX_PDF_FILES = 10;

interface SkippedPdfPageReport {
  fileName: string;
  page: number;
  reason: string;
  preview: string;
}

interface PdfFileReport {
  fileName: string;
  status: 'pending' | 'parsing' | 'done' | 'error';
  totalPages: number;
  parsedPages: number;
  rowCount: number;
  uniqueTrackings: number;
  unmatchedCount: number;
  skippedPages: Array<{ page: number; reason: string; preview: string }>;
  error?: string;
}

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
  shopee_price?: number;
  tiktok_price?: number;
  lazada_price?: number;
  reseller_price?: number;
  fix_price?: number;
}

interface RowCandidate {
  variant_id: string;
  sku: string;
  product_name: string;
  color: string;
  size: string;
  stock_qty: number;
  score: number;
}

interface UnmatchedProductNotice {
  key: string;
  sku: string;
  product_name: string;
  count: number;
  total_qty: number;
}

type PreviewUploadRow = ParsedMarketplaceRow & {
  _match_status?: 'exact' | 'fuzzy' | 'ambiguous' | 'unmatched';
  _matched_sku?: string | null;
  _candidates?: RowCandidate[];
  _unmatched_key?: string;
};

function computeUnmatchedKey(r: {
  sku?: string;
  product_name?: string;
  color?: string;
  size?: string;
}): string {
  const skuLabel = String(r.sku || '').trim() || 'UNKNOWN';
  const prodLabel =
    String(r.product_name || '').trim() ||
    [r.color, r.size].filter(Boolean).join(' / ') ||
    skuLabel;
  return (skuLabel !== 'UNKNOWN' ? skuLabel : prodLabel).toUpperCase();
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
  const [rows, setRows] = useState<PreviewUploadRow[]>([]);
  const [isDragging, setIsDragging] = useState(false);
  const [parsingFile, setParsingFile] = useState(false);
  const [parseProgressText, setParseProgressText] = useState('');
  const [pdfFileReports, setPdfFileReports] = useState<PdfFileReport[]>([]);
  const [skippedPageReports, setSkippedPageReports] = useState<SkippedPdfPageReport[]>([]);
  const [checkingCatalog, setCheckingCatalog] = useState(false);
  const [showOnlyUnmatched, setShowOnlyUnmatched] = useState(false);
  const [previewSearch, setPreviewSearch] = useState('');
  const [previewPage, setPreviewPage] = useState(1);
  const [previewPageSize, setPreviewPageSize] = useState(50);
  const [savedUnmatched, setSavedUnmatched] = useState<UnmatchedProductNotice[]>([]);
  const [uploadCatalogOptions, setUploadCatalogOptions] = useState<CatalogOption[]>([]);
  const [batchFixDraft, setBatchFixDraft] = useState<Record<string, string>>({});
  const [soundMuted, setSoundMuted] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [submitProgressText, setSubmitProgressText] = useState('');
  const prevUnmatchedCountRef = useRef<number>(0);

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
    return () => {
      stopVoiceAlert();
    };
  }, []);

  function triggerRejectionSound(unmatchedRowCount: number, uniqueSkuCount: number) {
    const msg = `Perhatian! Data ditolak. Ditemukan ${unmatchedRowCount} baris data atau ${uniqueSkuCount} produk yang belum ada di Master Produk. Mohon lakukan pembetulan S K U terlebih dahulu sebelum menyimpan agar stok tidak salah.`;
    playRejectionVoiceAlert(msg, { muted: soundMuted });
  }

  function applyCatalogOptionToRow(
    row: PreviewUploadRow,
    found: CatalogOption
  ): PreviewUploadRow {
    const unitPrice =
      row.channel === 'tiktok'
        ? found.tiktok_price || found.fix_price || 0
        : row.channel === 'lazada'
          ? found.lazada_price || found.fix_price || 0
          : row.channel === 'reseller'
            ? found.reseller_price || found.fix_price || 0
            : found.shopee_price || found.fix_price || 0;
    const recalcAmount =
      dataType !== 'barang_masuk' && row.gross_amount === 0 && unitPrice > 0
        ? unitPrice * row.qty
        : null;
    return {
      ...row,
      variant_id: found.id,
      sku: found.sku,
      _match_status: 'exact',
      _matched_sku: found.sku,
      ...(recalcAmount !== null
        ? { gross_amount: recalcAmount, net_amount: recalcAmount }
        : {}),
    };
  }

  function handleCorrectUploadRowSku(rowIdx: number, skuOrId: string) {
    const clean = skuOrId.trim();
    const found =
      uploadCatalogOptions.find((c) => c.id === clean) ||
      uploadCatalogOptions.find((c) => c.sku.toLowerCase() === clean.toLowerCase());
    setRows((prev) =>
      prev.map((row, i) => {
        if (i !== rowIdx) return row;
        if (found) return applyCatalogOptionToRow(row, found);
        return {
          ...row,
          variant_id: undefined,
          sku: skuOrId,
          _match_status: 'unmatched',
          _matched_sku: null,
          _unmatched_key: computeUnmatchedKey({ ...row, sku: skuOrId }),
        };
      })
    );
  }

  function handleBatchCorrectUnmatchedGroup(groupKey: string, skuOrId: string) {
    const clean = skuOrId.trim();
    const found =
      uploadCatalogOptions.find((c) => c.id === clean) ||
      uploadCatalogOptions.find((c) => c.sku.toLowerCase() === clean.toLowerCase());
    if (!found) return;
    setRows((prev) =>
      prev.map((row) => {
        if (row._match_status !== 'unmatched') return row;
        const k = row._unmatched_key || computeUnmatchedKey(row);
        if (k !== groupKey) return row;
        return applyCatalogOptionToRow(row, found);
      })
    );
    setBatchFixDraft((prev) => {
      const next = { ...prev };
      delete next[groupKey];
      return next;
    });
  }

  async function verifyRowsAgainstCatalog(
    parsedRows: PreviewUploadRow[],
    opts?: { silentIfClean?: boolean; dataTypeOverride?: UploadDataType }
  ) {
    if (parsedRows.length === 0) return;
    const effectiveDataType = opts?.dataTypeOverride ?? dataType;
    setCheckingCatalog(true);
    try {
      // Proses per batch 400 baris agar 1.000-2.500 baris dari 10 PDF tidak pernah timeout / 413 Vercel!
      const CHUNK = 400;
      const resultMap = new Map<
        number,
        {
          matched: boolean;
          variant_id: string | null;
          matched_sku: string | null;
          confidence: 'exact' | 'fuzzy' | 'ambiguous' | 'unmatched';
          shopee_price?: number;
          tiktok_price?: number;
          lazada_price?: number;
          reseller_price?: number;
          candidates?: RowCandidate[];
        }
      >();
      let loadedCatalogOpts: CatalogOption[] = [];
      let totalUnmatched = 0;
      const uniqueUnmKeys = new Set<string>();

      for (let offset = 0; offset < parsedRows.length; offset += CHUNK) {
        const slice = parsedRows.slice(offset, offset + CHUNK);
        const res = await fetch('/api/marketplace/check-skus', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rows: slice.map((r) => ({
              sku: r.sku,
              product_name: r.product_name,
              color: r.color,
              size: r.size,
              variant_id: r.variant_id,
              qty: r.qty,
            })),
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok || !Array.isArray(json.results)) {
          setResultMsg({
            type: 'error',
            text: json.error || `Gagal mencocokkan SKU batch ${Math.floor(offset / CHUNK) + 1} (HTTP ${res.status}).`,
            detail: 'Klik "Cek Ulang Katalog" sebelum menyimpan.',
          });
          return;
        }
        if (
          loadedCatalogOpts.length === 0 &&
          Array.isArray(json.catalog_options) &&
          json.catalog_options.length > 0
        ) {
          loadedCatalogOpts = json.catalog_options;
        }
        for (const item of json.results) {
          const globalIdx = offset + Number(item.index);
          resultMap.set(globalIdx, item);
          if (!item.matched) {
            totalUnmatched += 1;
            uniqueUnmKeys.add(computeUnmatchedKey(parsedRows[globalIdx]));
          }
        }
      }

      if (loadedCatalogOpts.length > 0) {
        setUploadCatalogOptions(loadedCatalogOpts);
      }

      const nextRows: PreviewUploadRow[] = parsedRows.map((r, idx) => {
        const m = resultMap.get(idx);
        if (!m) return r;
        const nextRow: PreviewUploadRow = {
          ...r,
          variant_id: m.matched ? m.variant_id || r.variant_id : undefined,
          _match_status: m.confidence,
          _matched_sku: m.matched_sku,
          _candidates: m.candidates ?? [],
          _unmatched_key:
            m.confidence === 'unmatched' ? computeUnmatchedKey(r) : undefined,
        };
        if (
          m.matched &&
          effectiveDataType !== 'barang_masuk' &&
          nextRow.gross_amount === 0
        ) {
          const unitP =
            nextRow.channel === 'tiktok'
              ? Number(m.tiktok_price || 0)
              : nextRow.channel === 'lazada'
                ? Number(m.lazada_price || 0)
                : nextRow.channel === 'reseller'
                  ? Number(m.reseller_price || 0)
                  : Number(m.shopee_price || 0);
          if (unitP > 0) {
            nextRow.gross_amount = unitP * nextRow.qty;
            nextRow.net_amount = nextRow.gross_amount;
          }
        }
        return nextRow;
      });
      setRows(nextRows);

      if (totalUnmatched > 0) {
        setShowOnlyUnmatched(nextRows.length > 10);
        setPreviewPage(1);
        setResultMsg({
          type: 'error',
          text: `DATA DITOLAK! ${totalUnmatched} baris (${uniqueUnmKeys.size} produk/SKU) tidak ada di Master Produk.`,
          detail:
            'Mohon lakukan pembetulan SKU langsung pada panel merah / tabel di bawah (atau tambahkan produk di Master Produk lalu klik "Cek Ulang Katalog") sebelum menyimpan.',
        });
        triggerRejectionSound(totalUnmatched, uniqueUnmKeys.size);
      } else {
        setSavedUnmatched([]);
        setShowOnlyUnmatched(false);
        if (!opts?.silentIfClean && !soundMuted) {
          playSuccessChime();
        }
      }
    } catch {
      setResultMsg({
        type: 'error',
        text: 'Gagal menghubungi server pengecekan katalog SKU.',
        detail: 'Periksa koneksi lalu klik "Cek Ulang Katalog" sebelum menyimpan.',
      });
    } finally {
      setCheckingCatalog(false);
    }
  }

  async function handleExportUnmatchedExcel(items: UnmatchedProductNotice[]) {
    if (items.length === 0) return;
    const XLSX = await import('xlsx');
    const data = items.map((it, idx) => ({
      No: idx + 1,
      'SKU Marketplace': it.sku,
      'Nama Produk di Pesanan': it.product_name,
      'Jumlah Baris/Order': it.count,
      'Total Qty (Pcs)': it.total_qty,
      Keterangan: 'Belum ada di Master Produk (/produk) — silakan tambahkan atau samakan SKU',
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'SKU Belum Terdaftar');
    XLSX.writeFile(wb, `SAPAPA-Produk-Belum-Terdaftar-${getTodayDateWIB()}.xlsx`);
  }

  async function parseMultiplePdfFiles(
    selectedFiles: File[],
    opts?: { append?: boolean }
  ) {
    const appendMode = Boolean(opts?.append);
    const pdfsOnly = selectedFiles.filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (pdfsOnly.length === 0) return;

    const existingFileCount = appendMode ? pdfFileReports.length : 0;
    const remainingSlots = Math.max(0, MAX_PDF_FILES - existingFileCount);
    if (remainingSlots === 0) {
      setResultMsg({
        type: 'error',
        text: `Maksimal ${MAX_PDF_FILES} file PDF sekaligus dalam 1 batch upload.`,
        detail: 'Simpan atau bersihkan batch saat ini terlebih dahulu untuk mengupload batch PDF berikutnya.',
      });
      return;
    }

    const cappedNotice =
      pdfsOnly.length > remainingSlots
        ? `Dipilih ${pdfsOnly.length} PDF, hanya ${remainingSlots} file pertama yang diproses (maks. ${MAX_PDF_FILES} PDF/batch).`
        : '';
    const batchFiles = pdfsOnly.slice(0, remainingSlots);

    setResultMsg(null);
    setSavedUnmatched([]);
    setShowOnlyUnmatched(false);
    setPreviewPage(1);
    setParsingFile(true);
    lastRawFileRef.current = batchFiles.length === 1 && !appendMode ? batchFiles[0] : null;

    const initialReports: PdfFileReport[] = batchFiles.map((f) => ({
      fileName: f.name,
      status: 'pending',
      totalPages: 0,
      parsedPages: 0,
      rowCount: 0,
      uniqueTrackings: 0,
      unmatchedCount: 0,
      skippedPages: [],
    }));

    const baseReports = appendMode ? [...pdfFileReports] : [];
    const baseRows = appendMode ? [...rows] : [];
    const baseSkipped = appendMode ? [...skippedPageReports] : [];
    if (!appendMode) {
      setRows([]);
      setSkippedPageReports([]);
    }
    setPdfFileReports([...baseReports, ...initialReports]);

    const seenCrossKeys = new Set<string>(
      baseRows.map(
        (r) =>
          `${r.order_no}|${r.tracking_no || ''}|${r.sku}|${r.product_name}`
      )
    );
    const mergedRows: PreviewUploadRow[] = [...baseRows];
    const mergedSkipped: SkippedPdfPageReport[] = [...baseSkipped];
    const finalReports: PdfFileReport[] = [...baseReports, ...initialReports];
    let hasCatalogOpts = uploadCatalogOptions.length > 0;
    let lastChannel: Channel | 'unknown' = appendMode ? detectedChannel : 'unknown';
    let totalCrossFileDup = 0;
    let totalPagesAll = baseReports.reduce((s, r) => s + r.totalPages, 0);
    let failedFiles = 0;

    try {
      for (let i = 0; i < batchFiles.length; i++) {
        const file = batchFiles[i];
        const reportIdx = baseReports.length + i;
        setParseProgressText(
          `Membaca PDF ${i + 1}/${batchFiles.length}: ${file.name}…`
        );
        finalReports[reportIdx] = { ...finalReports[reportIdx], status: 'parsing' };
        setPdfFileReports([...finalReports]);

        try {
          const fd = new FormData();
          fd.append('file', file);
          fd.append('channel', overrideChannel);
          if (hasCatalogOpts) {
            fd.append('skip_catalog_options', '1');
          }
          const res = await fetch('/api/uploads/pdf-label', {
            method: 'POST',
            body: fd,
          });
          const json = await res.json();
          if (!res.ok || !json.ok) {
            failedFiles += 1;
            finalReports[reportIdx] = {
              ...finalReports[reportIdx],
              status: 'error',
              error: json.error || `Gagal membaca PDF (HTTP ${res.status})`,
            };
          } else {
            if (
              !hasCatalogOpts &&
              Array.isArray(json.catalog_options) &&
              json.catalog_options.length > 0
            ) {
              setUploadCatalogOptions(json.catalog_options);
              hasCatalogOpts = true;
            }
            if (lastChannel === 'unknown' && json.detectedChannel && json.detectedChannel !== 'unknown') {
              lastChannel = json.detectedChannel;
            }
            const rowCands: RowCandidate[][] = Array.isArray(json.row_candidates)
              ? json.row_candidates
              : [];
            const fileRows: PreviewUploadRow[] = (json.rows ?? []).map(
              (r: ParsedMarketplaceRow, rIdx: number) => ({
                ...r,
                _match_status: r.variant_id ? 'exact' : 'unmatched',
                _matched_sku: r.variant_id ? r.sku : null,
                _candidates: rowCands[rIdx] ?? [],
                _unmatched_key: r.variant_id ? undefined : computeUnmatchedKey(r),
              })
            );

            let addedFromFile = 0;
            for (const row of fileRows) {
              const key = `${row.order_no}|${row.tracking_no || ''}|${row.sku}|${row.product_name}`;
              if (seenCrossKeys.has(key)) {
                totalCrossFileDup += 1;
                continue;
              }
              seenCrossKeys.add(key);
              mergedRows.push(row);
              addedFromFile += 1;
            }

            const fileSkipped: Array<{ page: number; reason: string; preview: string }> =
              Array.isArray(json.skipped_pages) ? json.skipped_pages : [];
            for (const sp of fileSkipped) {
              mergedSkipped.push({ fileName: file.name, ...sp });
            }

            const tPages = Number(json.total_pages || 0);
            totalPagesAll += tPages;
            finalReports[reportIdx] = {
              fileName: file.name,
              status: 'done',
              totalPages: tPages,
              parsedPages: Number(json.parsed_pages || 0),
              rowCount: addedFromFile,
              uniqueTrackings: Number(json.unique_tracking_count || 0),
              unmatchedCount: Number(json.unmatched_count || 0),
              skippedPages: fileSkipped,
            };
          }
        } catch (err) {
          failedFiles += 1;
          finalReports[reportIdx] = {
            ...finalReports[reportIdx],
            status: 'error',
            error: err instanceof Error ? err.message : 'Koneksi terputus saat membaca PDF',
          };
        }

        setPdfFileReports([...finalReports]);
        setRows([...mergedRows]);
        setSkippedPageReports([...mergedSkipped]);
      }

      const totalFilesCount = finalReports.length;
      setFileName(
        totalFilesCount === 1
          ? finalReports[0].fileName
          : `${totalFilesCount} file PDF (${finalReports.map((r) => r.fileName).join(', ').slice(0, 80)}${finalReports.map((r) => r.fileName).join(', ').length > 80 ? '…' : ''})`
      );
      setDetectedChannel(lastChannel);
      setDetectedFormatLabel(
        `Mass Label PDF (${totalFilesCount} file • ${totalPagesAll} halaman)`
      );

      const totalUnmatched = mergedRows.filter((r) => r._match_status === 'unmatched').length;
      const uniqueUnmCount = new Set(
        mergedRows
          .filter((r) => r._match_status === 'unmatched')
          .map((r) => r._unmatched_key || computeUnmatchedKey(r))
      ).size;
      const uniqueTrackTotal = new Set(
        mergedRows.map((r) => r.tracking_no).filter(Boolean)
      ).size;

      if (mergedRows.length === 0) {
        setResultMsg({
          type: 'error',
          text: 'Tidak ditemukan nomor resi / pesanan di dalam file PDF yang dipilih.',
          detail:
            failedFiles > 0
              ? `${failedFiles} file gagal dibaca. Periksa detail status per file di bawah.`
              : 'Pastikan PDF label bukan hasil scan foto/gambar tanpa lapisan teks.',
        });
      } else if (totalUnmatched > 0) {
        setShowOnlyUnmatched(mergedRows.length > 10);
        setResultMsg({
          type: 'error',
          text: `DATA DITOLAK! ${totalUnmatched} dari ${mergedRows.length} baris (${uniqueUnmCount} SKU/produk) belum cocok dengan Master Produk.`,
          detail: [
            `Terbaca ${uniqueTrackTotal} resi unik dari ${totalFilesCount} PDF (${totalPagesAll} hal).`,
            mergedSkipped.length > 0 ? `${mergedSkipped.length} halaman dilewati (lihat rincian kuning).` : '',
            totalCrossFileDup > 0 ? `${totalCrossFileDup} baris duplikat lintas PDF dilewati.` : '',
            cappedNotice,
          ]
            .filter(Boolean)
            .join(' '),
        });
        triggerRejectionSound(totalUnmatched, uniqueUnmCount);
      } else {
        if (!soundMuted) playSuccessChime();
        setResultMsg({
          type: mergedSkipped.length > 0 || failedFiles > 0 ? 'info' : 'success',
          text: `Berhasil membaca ${mergedRows.length} baris (${uniqueTrackTotal} resi unik) dari ${totalFilesCount} PDF (${totalPagesAll} halaman) — semua SKU valid!`,
          detail: [
            mergedSkipped.length > 0
              ? `Perhatian: ${mergedSkipped.length} halaman tidak menghasilkan resi (cek panel rincian di bawah).`
              : 'Semua halaman & produk cocok dengan Master Produk! Klik "Simpan ke Supabase & Potong Stok".',
            failedFiles > 0 ? `${failedFiles} file PDF gagal dibaca.` : '',
            totalCrossFileDup > 0 ? `${totalCrossFileDup} duplikat lintas PDF dilewati.` : '',
            cappedNotice,
          ]
            .filter(Boolean)
            .join(' '),
        });
      }
    } finally {
      setParsingFile(false);
      setParseProgressText('');
    }
  }

  async function parseExcelOrPdfFile(
    file: File,
    targetDataType: UploadDataType
  ) {
    const isPdf =
      file.type === 'application/pdf' ||
      file.name.toLowerCase().endsWith('.pdf');
    if (isPdf) {
      await parseMultiplePdfFiles([file], { append: false });
      return;
    }

    setResultMsg(null);
    setSavedUnmatched([]);
    setShowOnlyUnmatched(false);
    setPdfFileReports([]);
    setSkippedPageReports([]);
    setPreviewPage(1);
    setFileName(file.name);
    setDetectedFormatLabel('');
    lastRawFileRef.current = file;

    setParsingFile(true);
    setRows([]);

    try {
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
              'Sedang mencocokkan SKU ke Master Produk... Cek preview di bawah lalu klik "Simpan Barang Masuk (+Stok)".',
          });
          await verifyRowsAgainstCatalog(parsedStock.rows, {
            dataTypeOverride: targetDataType,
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
          detail:
            'Otomatis mencocokkan SKU lintas toko ke Master Produk... Cek preview & notice di bawah sebelum menyimpan.',
        });
        await verifyRowsAgainstCatalog(parsed.rows, {
          dataTypeOverride: targetDataType,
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

  function handleSelectedFiles(fileList: FileList | File[], opts?: { append?: boolean }) {
    const files = Array.from(fileList);
    if (files.length === 0) return;

    const first = files[0];
    if (files.length === 1 && first.type.startsWith('image/')) {
      setUploadMode('photo');
      setAgentSubMode('photo');
      handlePhotoSelect(first);
      return;
    }

    const pdfFiles = files.filter(
      (f) => f.type === 'application/pdf' || f.name.toLowerCase().endsWith('.pdf')
    );
    if (pdfFiles.length > 0 && dataType !== 'barang_masuk') {
      parseMultiplePdfFiles(pdfFiles, { append: opts?.append });
      return;
    }

    parseExcelOrPdfFile(first, dataType);
  }

  function onDrop(e: DragEvent<HTMLDivElement>) {
    e.preventDefault();
    setIsDragging(false);
    if (e.dataTransfer.files && e.dataTransfer.files.length > 0) {
      handleSelectedFiles(e.dataTransfer.files, { append: false });
    }
  }

  function applyChannelOverride(val: Channel | 'auto') {
    setOverrideChannel(val);
    if (val !== 'auto' && rows.length > 0) {
      setRows((prev) => prev.map((r) => ({ ...r, channel: val })));
    }
  }

  async function handleImportSubmit() {
    if (rows.length === 0 || submitting || checkingCatalog) return;

    // TOLAK KETAT DI CLIENT: blokir simpan & bunyikan peringatan suara bila masih ada baris SKU belum terdaftar!
    if (previewUnmatchedRowCount > 0) {
      setShowOnlyUnmatched(true);
      setResultMsg({
        type: 'error',
        text: `PENYIMPANAN DITOLAK! Masih ada ${previewUnmatchedRowCount} baris (${previewUnmatchedList.length} produk/SKU) yang belum cocok dengan Master Produk.`,
        detail:
          'Silakan lakukan pembetulan SKU pada kotak merah / tabel preview (atau hapus baris tidak valid) terlebih dahulu sebelum menyimpan.',
      });
      triggerRejectionSound(previewUnmatchedRowCount, previewUnmatchedList.length);
      return;
    }

    setSubmitting(true);
    setSubmitProgressText('');
    setResultMsg(null);
    setSavedUnmatched([]);
    try {
      const cleanRows = rows.map((r) => {
        const {
          _match_status,
          _matched_sku,
          _candidates,
          _unmatched_key,
          ...rest
        } = r;
        void _match_status;
        void _matched_sku;
        void _candidates;
        void _unmatched_key;
        return storeName.trim() ? { ...rest, store_name: storeName.trim() } : rest;
      });

      // Bagi per batch agar 900–2.500 baris (10 PDF) TIDAK pernah timeout Vercel atau kena limit body 4.5 MB!
      // Kelompokkan berdasarkan order_no agar 1 pesanan multi-item TIDAK pernah terbelah antar batch.
      const rowChunks: (typeof cleanRows)[] = [];
      if (dataType === 'barang_masuk') {
        for (let i = 0; i < cleanRows.length; i += 350) {
          rowChunks.push(cleanRows.slice(i, i + 350));
        }
      } else {
        const byOrder = new Map<string, typeof cleanRows>();
        for (const r of cleanRows) {
          const k = String(r.order_no || '').trim() || `ROW-${byOrder.size}`;
          const list = byOrder.get(k) ?? [];
          list.push(r);
          byOrder.set(k, list);
        }
        const MAX_ORDERS_PER_CHUNK = 300;
        let curChunk: typeof cleanRows = [];
        let curOrderCount = 0;
        for (const items of byOrder.values()) {
          if (curOrderCount >= MAX_ORDERS_PER_CHUNK && curChunk.length > 0) {
            rowChunks.push(curChunk);
            curChunk = [];
            curOrderCount = 0;
          }
          curChunk.push(...items);
          curOrderCount += 1;
        }
        if (curChunk.length > 0) rowChunks.push(curChunk);
      }

      let totalOrdersInserted = 0;
      let totalOrdersSkippedDup = 0;
      let totalStockDeducted = 0;
      let totalAutoMatched = 0;
      let totalPendingScan = 0;
      const savedOrderNos = new Set<string>();

      for (let cIdx = 0; cIdx < rowChunks.length; cIdx++) {
        const chunk = rowChunks[cIdx];
        if (rowChunks.length > 1) {
          setSubmitProgressText(
            `Menyimpan batch ${cIdx + 1}/${rowChunks.length} (${chunk.length} baris)…`
          );
        }
        const res = await fetch('/api/marketplace/import', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({
            rows: chunk,
            data_type: dataType,
            store_name: storeName.trim() || undefined,
          }),
        });
        const json = await res.json();
        if (!res.ok || !json.ok) {
          if (Array.isArray(json.unmatched_details) && json.unmatched_details.length > 0) {
            const list: UnmatchedProductNotice[] = json.unmatched_details.map(
              (u: {
                sku: string;
                product_name: string;
                order_count?: number;
                count?: number;
                total_qty: number;
              }) => ({
                key: computeUnmatchedKey({ sku: u.sku, product_name: u.product_name }),
                sku: u.sku,
                product_name: u.product_name,
                count: Number(u.order_count ?? u.count ?? 1),
                total_qty: Number(u.total_qty ?? 1),
              })
            );
            setSavedUnmatched(list);
            triggerRejectionSound(
              Number(json.unmatched_count || list.length),
              list.length
            );
            if (uploadCatalogOptions.length === 0 && rows.length > 0) {
              verifyRowsAgainstCatalog(rows, { dataTypeOverride: dataType });
            }
          }
          // Jika batch sebelumnya sudah berhasil tersimpan, buang baris yg sudah tersimpan agar klik Simpan ulang tinggal melanjutkan sisanya
          if (savedOrderNos.size > 0 && dataType !== 'barang_masuk') {
            setRows((prev) =>
              prev.filter((r) => !savedOrderNos.has(String(r.order_no || '').trim()))
            );
          }
          setResultMsg({
            type: 'error',
            text:
              json.error ||
              `Gagal mengimpor batch ${cIdx + 1}/${rowChunks.length} (HTTP ${res.status}).`,
            detail:
              totalOrdersInserted > 0
                ? `${totalOrdersInserted} pesanan pada batch sebelumnya sudah tersimpan aman. Perbaiki lalu klik Simpan lagi untuk sisa baris.`
                : undefined,
          });
          return;
        }

        const s = json.summary ?? {};
        totalOrdersInserted += Number(s.orders_inserted || 0);
        totalOrdersSkippedDup += Number(s.orders_skipped_duplicate || 0);
        totalStockDeducted += Number(s.stock_deducted_items || 0);
        totalAutoMatched += Number(s.shipments_auto_matched || 0);
        totalPendingScan += Number(s.shipments_pending_scan || 0);
        for (const r of chunk) {
          if (r.order_no) savedOrderNos.add(String(r.order_no).trim());
        }
      }

      stopVoiceAlert();
      if (!soundMuted) playSuccessChime();
      setResultMsg({
        type: 'success',
        text:
          dataType === 'barang_masuk'
            ? `Barang Masuk berhasil! ${totalOrdersInserted} baris SKU (+${totalStockDeducted} pcs) ditambahkan ke stok gudang.`
            : `Berhasil impor ${totalOrdersInserted} order baru (${totalOrdersSkippedDup} duplikat dilewati)${totalAutoMatched > 0 ? ` • ${totalAutoMatched} resi scan gudang langsung cocok` : ''}${totalPendingScan > 0 ? ` • ${totalPendingScan} resi menunggu scan gudang` : ''}!`,
        detail:
          dataType === 'barang_masuk'
            ? `Diproses dalam ${rowChunks.length} batch • Semua SKU valid & stok terupdate otomatis.`
            : `Diproses dalam ${rowChunks.length} batch • Semua SKU valid & stok terpotong otomatis.`,
      });
      setRows([]);
      setFileName('');
      setDetectedFormatLabel('');
      setPdfFileReports([]);
      setSkippedPageReports([]);
      setShowOnlyUnmatched(false);
      setPreviewSearch('');
      setPreviewPage(1);
      lastRawFileRef.current = null;
    } catch (err) {
      setResultMsg({
        type: 'error',
        text: 'Terjadi kesalahan jaringan saat menyimpan data.',
        detail: err instanceof Error ? err.message : undefined,
      });
    } finally {
      setSubmitting(false);
      setSubmitProgressText('');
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

      const extractedItems: ExtractedPhotoStockItem[] = json.items ?? [];
      setActiveDocId(json.document_id ?? null);
      setActiveDocType((json.upload_type as UploadDataType) || payload.upload_type);
      setActiveDocDate(json.document_date || getTodayDateWIB());
      setActiveDocNote(json.summary_note || payload.notes || '');
      setAgentItems(extractedItems);
      setCatalogOptions(json.catalog_options ?? []);

      const unmAgent = extractedItems.filter((it) => !it.variant_id).length;
      if (unmAgent > 0) {
        setResultMsg({
          type: 'error',
          text: `PERHATIAN: ${unmAgent} dari ${extractedItems.length} baris hasil baca Agent belum cocok dengan Master Produk — mohon betulkan SKU dulu sebelum menerapkan!`,
        });
        triggerRejectionSound(unmAgent, unmAgent);
      } else {
        if (!soundMuted) playSuccessChime();
        setResultMsg({
          type: 'success',
          text: json.message,
        });
      }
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
    if (unmatchedAgentItems.length > 0) {
      setResultMsg({
        type: 'error',
        text: `DATA DITOLAK! Masih ada ${unmatchedAgentItems.length} baris AI Agent yang belum memilih SKU Master Produk. Mohon pilih SKU atau hapus baris tersebut dulu.`,
      });
      triggerRejectionSound(unmatchedAgentItems.length, unmatchedAgentItems.length);
      return;
    }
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
  const unmatchedAgentItems = agentItems.filter((it) => !it.variant_id);

  // Hitung produk belum terdaftar di Master Produk secara live dari preview rows
  const previewUnmatchedList: UnmatchedProductNotice[] = (() => {
    const map = new Map<string, UnmatchedProductNotice>();
    for (const r of rows) {
      if (r._match_status !== 'unmatched') continue;
      const skuLabel = String(r.sku || '').trim() || 'UNKNOWN';
      const prodLabel =
        String(r.product_name || '').trim() ||
        [r.color, r.size].filter(Boolean).join(' / ') ||
        skuLabel;
      const key = r._unmatched_key || computeUnmatchedKey(r);
      const cur = map.get(key) ?? {
        key,
        sku: skuLabel,
        product_name: prodLabel,
        count: 0,
        total_qty: 0,
      };
      cur.count += 1;
      cur.total_qty += r.qty;
      map.set(key, cur);
    }
    return Array.from(map.values()).sort((a, b) => b.total_qty - a.total_qty);
  })();
  const previewUnmatchedRowCount = rows.filter((r) => r._match_status === 'unmatched').length;
  const previewMatchedRowCount = rows.filter(
    (r) => r._match_status && r._match_status !== 'unmatched'
  ).length;
  const activeUnmatchedNotice =
    previewUnmatchedList.length > 0 ? previewUnmatchedList : savedUnmatched;
  const previewSearchLower = previewSearch.trim().toLowerCase();
  const displayedRowsWithIdx = rows
    .map((r, idx) => ({ r, idx }))
    .filter(({ r }) => (!showOnlyUnmatched ? true : r._match_status === 'unmatched'))
    .filter(({ r }) => {
      if (!previewSearchLower) return true;
      return (
        String(r.order_no || '').toLowerCase().includes(previewSearchLower) ||
        String(r.tracking_no || '').toLowerCase().includes(previewSearchLower) ||
        String(r.sku || '').toLowerCase().includes(previewSearchLower) ||
        String(r.product_name || '').toLowerCase().includes(previewSearchLower) ||
        String(r.courier || '').toLowerCase().includes(previewSearchLower)
      );
    });
  const effectivePreviewSize =
    previewPageSize <= 0 ? Math.max(1, displayedRowsWithIdx.length) : previewPageSize;
  const totalPreviewPages = Math.max(
    1,
    Math.ceil(displayedRowsWithIdx.length / effectivePreviewSize)
  );
  const safePreviewPage = Math.min(Math.max(1, previewPage), totalPreviewPages);
  const paginatedPreviewRows = displayedRowsWithIdx.slice(
    (safePreviewPage - 1) * effectivePreviewSize,
    safePreviewPage * effectivePreviewSize
  );
  const uniquePreviewTrackingCount = new Set(
    rows.map((r) => r.tracking_no).filter(Boolean)
  ).size;

  // Jika semua baris bermasalah baru saja selesai dibetulkan (transisi >0 -> 0), hentikan suara peringatan & beri nada sukses!
  useEffect(() => {
    const prev = prevUnmatchedCountRef.current;
    prevUnmatchedCountRef.current = previewUnmatchedRowCount;
    if (prev > 0 && previewUnmatchedRowCount === 0 && rows.length > 0) {
      stopVoiceAlert();
      setSavedUnmatched([]);
      setShowOnlyUnmatched(false);
      if (!soundMuted) playSuccessChime();
      setResultMsg({
        type: 'success',
        text: `Pembetulan selesai! Seluruh ${rows.length} baris kini sudah cocok dengan Master Produk dan siap disimpan.`,
      });
    }
  }, [previewUnmatchedRowCount, rows.length, soundMuted]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Import Excel (Shopee/Manual) &amp; Foto Nota AI OCR
          </h1>
          <p className="text-sm text-slate-500">
            Khusus import Excel sementara (Shopee / Lazada sebelum API aktif) dan scan Foto Nota
            Konveksi/Restock dengan AI Agent.
          </p>
        </div>

        <button
          type="button"
          onClick={() => {
            const next = !soundMuted;
            setSoundMuted(next);
            if (next) stopVoiceAlert();
          }}
          className={`inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border w-fit shrink-0 transition-colors ${
            soundMuted
              ? 'bg-slate-100 text-slate-500 border-slate-200 hover:bg-slate-200'
              : 'bg-indigo-50 text-indigo-700 border-indigo-200 hover:bg-indigo-100'
          }`}
          title="Aktifkan/bisukan peringatan suara otomatis saat data SKU ditolak"
        >
          {soundMuted ? (
            <VolumeX className="w-4 h-4" />
          ) : (
            <Volume2 className="w-4 h-4" />
          )}
          {soundMuted ? 'Suara Peringatan: Bisu' : 'Suara Peringatan: Aktif'}
        </button>
      </div>

      {/* Info: TikTok Shop sudah API Live — tidak perlu upload PDF resi manual lagi */}
      <div className="rounded-2xl bg-emerald-50 border border-emerald-200 p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3 text-xs text-emerald-950">
        <div>
          <strong>TikTok Shop Sudah Terintegrasi API Live (OAuth):</strong> Pesanan, resi, harga
          jual, biaya admin, GMV Max Ads, dan paket retur TikTok kini masuk otomatis —{' '}
          <strong>tidak perlu upload PDF resi manual TikTok lagi</strong> agar data tidak duplikat.
          Gunakan halaman ini khusus untuk <strong>Excel Shopee sementara</strong> atau{' '}
          <strong>Foto Buku Catatan Restock (AI OCR)</strong>.
        </div>
        <Link
          href="/pesanan"
          className="inline-flex items-center gap-1 px-3.5 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-bold shrink-0"
        >
          Buka Pesanan Live
          <ExternalLink className="w-3.5 h-3.5" />
        </Link>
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

        {/* PENOLAKAN KETAT & KOREKSI CEPAT: PRODUK / SKU BELUM ADA DI MASTER PRODUK */}
        {uploadMode === 'excel' && activeUnmatchedNotice.length > 0 && (
          <div className="p-4 rounded-2xl border-2 border-rose-400 bg-rose-50/95 text-rose-950 space-y-3 shadow-xs">
            <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3">
              <div className="flex items-start gap-2.5">
                <ShieldAlert className="w-6 h-6 text-rose-600 shrink-0 mt-0.5 animate-pulse" />
                <div className="space-y-0.5">
                  <h3 className="text-sm font-extrabold text-rose-900">
                    DATA DITOLAK — WAJIB PEMBETULAN ({previewUnmatchedRowCount || activeUnmatchedNotice.reduce((s, u) => s + u.count, 0)} baris / {activeUnmatchedNotice.length} produk belum ada di Master Produk)
                  </h3>
                  <p className="text-xs text-rose-900/90">
                    Penyimpanan dikunci agar tidak salah potong stok. Pilih SKU pengganti langsung di daftar bawah (1 klik untuk semua baris serupa), hapus baris tidak valid di tabel, atau tambahkan produk baru di Master Produk lalu klik <strong>Cek Ulang Katalog</strong>.
                  </p>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    triggerRejectionSound(
                      previewUnmatchedRowCount ||
                        activeUnmatchedNotice.reduce((s, u) => s + u.count, 0),
                      activeUnmatchedNotice.length
                    )
                  }
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-rose-600 text-white text-xs font-bold hover:bg-rose-700 shadow-xs"
                >
                  <Volume2 className="w-3.5 h-3.5" />
                  Putar Suara Peringatan
                </button>
                {rows.length > 0 && (
                  <button
                    type="button"
                    disabled={checkingCatalog}
                    onClick={() => verifyRowsAgainstCatalog(rows)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-rose-300 text-rose-900 text-xs font-bold hover:bg-rose-100 disabled:opacity-50"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 ${checkingCatalog ? 'animate-spin' : ''}`}
                    />
                    Cek Ulang Katalog
                  </button>
                )}
                <button
                  type="button"
                  onClick={() => handleExportUnmatchedExcel(activeUnmatchedNotice)}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-white border border-rose-300 text-rose-900 text-xs font-semibold hover:bg-rose-100"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export Excel
                </button>
                <Link
                  href="/produk"
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 shadow-xs"
                >
                  Tambah di /produk
                  <ExternalLink className="w-3.5 h-3.5" />
                </Link>
              </div>
            </div>

            <div className="max-h-60 overflow-y-auto rounded-xl border border-rose-200 bg-white divide-y divide-rose-100 text-xs">
              {activeUnmatchedNotice.slice(0, 30).map((item, idx) => {
                const draftVal = batchFixDraft[item.key] ?? '';
                const draftValid = Boolean(
                  uploadCatalogOptions.find(
                    (c) =>
                      c.id === draftVal.trim() ||
                      c.sku.toLowerCase() === draftVal.trim().toLowerCase()
                  )
                );
                return (
                  <div
                    key={`${item.key}-${idx}`}
                    className="px-3 py-2.5 flex flex-col lg:flex-row lg:items-center justify-between gap-2"
                  >
                    <div className="min-w-0">
                      <span className="font-mono font-bold text-rose-700">{item.sku}</span>
                      {item.product_name && item.product_name !== item.sku && (
                        <span className="text-slate-600 ml-2 truncate">
                          — {item.product_name}
                        </span>
                      )}
                      <span className="ml-2 inline-flex px-1.5 py-0.5 rounded bg-rose-100 text-rose-800 font-bold text-[10px]">
                        {item.count} baris • {item.total_qty} pcs
                      </span>
                    </div>

                    {rows.length > 0 && uploadCatalogOptions.length > 0 && (
                      <div className="flex items-center gap-1.5 shrink-0">
                        <input
                          list="sapapa-upload-catalog-skus"
                          value={draftVal}
                          onChange={(e) =>
                            setBatchFixDraft((prev) => ({
                              ...prev,
                              [item.key]: e.target.value,
                            }))
                          }
                          placeholder="Ketik/pilih SKU Master Produk pengganti..."
                          className="w-60 px-2.5 py-1.5 rounded-lg border border-rose-300 bg-rose-50/40 font-mono text-[11px] focus:outline-none focus:ring-2 focus:ring-rose-400"
                        />
                        <button
                          type="button"
                          disabled={!draftValid}
                          onClick={() =>
                            handleBatchCorrectUnmatchedGroup(item.key, draftVal)
                          }
                          className="px-2.5 py-1.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold disabled:opacity-40 whitespace-nowrap"
                        >
                          Terapkan ({item.count})
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
              {activeUnmatchedNotice.length > 30 && (
                <div className="px-3 py-1.5 text-[11px] text-rose-800 bg-rose-50/70">
                  + {activeUnmatchedNotice.length - 30} produk lainnya — klik &quot;Export Excel&quot; untuk melihat daftar lengkap.
                </div>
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
                  : `Seret & lepas Excel (.xlsx / .csv) atau hingga ${MAX_PDF_FILES} PDF Label Resi (TikTok / Shopee) sekaligus di sini`}
              </p>
              <p className="text-xs text-slate-500 mt-1">
                {dataType === 'barang_masuk'
                  ? 'Mendukung kolom SKU, Produk + Warna + Ukuran, Matrix Ukuran (S/M/L/XL/XXL/L-XL), maupun catatan jumlah (mis. 1+8+34).'
                  : `Mendukung Mass Upload hingga ${MAX_PDF_FILES} PDF sekaligus (otomatis dipecah aman anti-timeout) • Jenis aktif: ${DATA_TYPE_LABELS[dataType]}`}
              </p>

              <div className="mt-4 flex flex-wrap items-center justify-center gap-2">
                <label className="inline-flex items-center gap-2 px-4 py-2 rounded-xl bg-white border border-slate-200 text-sm font-medium text-slate-700 hover:bg-slate-50 cursor-pointer transition-colors duration-150">
                  {parsingFile ? (
                    <Loader2 className="w-4 h-4 animate-spin text-indigo-600" />
                  ) : (
                    <FileSpreadsheet className="w-4 h-4 text-indigo-600" />
                  )}
                  {parsingFile
                    ? parseProgressText || 'Membaca file…'
                    : dataType === 'barang_masuk'
                      ? 'Pilih File Sheet / Excel / CSV Barang Masuk'
                      : `Pilih Excel / CSV atau hingga ${MAX_PDF_FILES} PDF Resi`}
                  <input
                    type="file"
                    multiple={dataType !== 'barang_masuk'}
                    accept={dataType === 'barang_masuk' ? '.xlsx,.xls,.csv' : '.xlsx,.xls,.csv,.pdf'}
                    className="hidden"
                    disabled={parsingFile}
                    onChange={(e) => {
                      if (e.target.files && e.target.files.length > 0) {
                        handleSelectedFiles(e.target.files, { append: false });
                      }
                      e.target.value = '';
                    }}
                  />
                </label>

                {dataType !== 'barang_masuk' &&
                  pdfFileReports.length > 0 &&
                  pdfFileReports.length < MAX_PDF_FILES && (
                    <label className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-indigo-50 border border-indigo-200 text-sm font-semibold text-indigo-700 hover:bg-indigo-100 cursor-pointer transition-colors duration-150">
                      <Plus className="w-4 h-4" />
                      Tambah PDF Lagi ({pdfFileReports.length}/{MAX_PDF_FILES})
                      <input
                        type="file"
                        multiple
                        accept=".pdf"
                        className="hidden"
                        disabled={parsingFile}
                        onChange={(e) => {
                          if (e.target.files && e.target.files.length > 0) {
                            handleSelectedFiles(e.target.files, { append: true });
                          }
                          e.target.value = '';
                        }}
                      />
                    </label>
                  )}
              </div>

              {fileName && (
                <p className="mt-3 text-xs font-medium text-indigo-600 tabular-nums">
                  File terpilih: {fileName} ({rows.length} baris valid
                  {uniquePreviewTrackingCount > 0 ? ` • ${uniquePreviewTrackingCount} resi unik` : ''}
                  {dataType === 'barang_masuk' && totalExcelQty > 0
                    ? ` • Total +${totalExcelQty} pcs`
                    : ''}
                  )
                </p>
              )}
            </div>

            {/* Ringkasan Per-File untuk Mass Upload PDF (hingga 10 PDF) */}
            {pdfFileReports.length > 0 && (
              <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
                <div className="flex items-center justify-between text-xs font-bold text-slate-800">
                  <span>
                    Status Mass Upload PDF ({pdfFileReports.length}/{MAX_PDF_FILES} file)
                  </span>
                  <span className="text-slate-500 font-medium tabular-nums">
                    Total {pdfFileReports.reduce((s, r) => s + r.totalPages, 0)} halaman •{' '}
                    {uniquePreviewTrackingCount} resi terbaca
                  </span>
                </div>
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                  {pdfFileReports.map((rep, idx) => (
                    <div
                      key={`${rep.fileName}-${idx}`}
                      className={`rounded-xl border px-3 py-2 text-xs flex items-start justify-between gap-2 ${
                        rep.status === 'error'
                          ? 'bg-rose-50 border-rose-200 text-rose-900'
                          : rep.skippedPages.length > 0
                            ? 'bg-amber-50 border-amber-200 text-amber-950'
                            : rep.status === 'done'
                              ? 'bg-white border-emerald-200 text-slate-800'
                              : 'bg-white border-slate-200 text-slate-600'
                      }`}
                    >
                      <div className="min-w-0">
                        <div className="font-semibold truncate flex items-center gap-1.5">
                          <FileText className="w-3.5 h-3.5 shrink-0 text-slate-500" />
                          <span className="truncate">{rep.fileName}</span>
                        </div>
                        <div className="text-[11px] mt-0.5 tabular-nums opacity-85">
                          {rep.status === 'pending' && 'Menunggu antrean…'}
                          {rep.status === 'parsing' && 'Sedang mengekstrak resi…'}
                          {rep.status === 'error' && (rep.error || 'Gagal dibaca')}
                          {rep.status === 'done' && (
                            <>
                              {rep.parsedPages}/{rep.totalPages} hal • {rep.uniqueTrackings} resi ({rep.rowCount} baris)
                              {rep.skippedPages.length > 0 && (
                                <span className="text-amber-800 font-bold">
                                  {' '}• {rep.skippedPages.length} hal gagal
                                </span>
                              )}
                            </>
                          )}
                        </div>
                      </div>
                      {rep.status === 'parsing' && (
                        <Loader2 className="w-3.5 h-3.5 animate-spin text-indigo-600 shrink-0 mt-0.5" />
                      )}
                      {rep.status === 'done' && rep.skippedPages.length === 0 && (
                        <CheckCircle2 className="w-4 h-4 text-emerald-600 shrink-0 mt-0.5" />
                      )}
                      {rep.status === 'done' && rep.skippedPages.length > 0 && (
                        <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
                      )}
                      {rep.status === 'error' && (
                        <AlertCircle className="w-4 h-4 text-rose-600 shrink-0 mt-0.5" />
                      )}
                    </div>
                  ))}
                </div>

                {/* Diagnosa Halaman PDF yang Gagal Dibaca agar TIDAK ADA RESI HILANG DIAM-DIAM */}
                {skippedPageReports.length > 0 && (
                  <div className="rounded-xl border border-amber-300 bg-amber-50 p-3 space-y-1.5 text-xs text-amber-950">
                    <div className="font-bold flex items-center gap-1.5">
                      <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
                      <span>
                        {skippedPageReports.length} Halaman PDF Tidak Menghasilkan Resi (Cek Agar Tidak Ada Resi Terlewat):
                      </span>
                    </div>
                    <div className="max-h-36 overflow-y-auto divide-y divide-amber-200/80 rounded-lg bg-white/90 border border-amber-200">
                      {skippedPageReports.slice(0, 40).map((sp, i) => (
                        <div key={`${sp.fileName}-${sp.page}-${i}`} className="px-2.5 py-1.5 text-[11px]">
                          <span className="font-bold text-amber-900">
                            {sp.fileName} — Hal. {sp.page}:
                          </span>{' '}
                          <span className="text-slate-700">{sp.reason}</span>
                          {sp.preview && (
                            <div className="font-mono text-[10px] text-slate-500 truncate mt-0.5">
                              Teks: &ldquo;{sp.preview}&rdquo;
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>
                )}
              </div>
            )}
          </div>

          {rows.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                <div>
                  <h2 className="text-base font-bold text-slate-900 flex flex-wrap items-center gap-2">
                    <span>Preview Data ({rows.length} baris)</span>
                    {checkingCatalog ? (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-semibold bg-indigo-50 text-indigo-700">
                        <Loader2 className="w-3 h-3 animate-spin" />
                        Mencocokkan Katalog...
                      </span>
                    ) : (
                      <>
                        {previewMatchedRowCount > 0 && (
                          <span className="px-2 py-0.5 rounded-full text-[11px] font-semibold bg-emerald-100 text-emerald-800">
                            ✓ {previewMatchedRowCount} Cocok Katalog
                          </span>
                        )}
                        {previewUnmatchedRowCount > 0 && (
                          <button
                            type="button"
                            onClick={() => setShowOnlyUnmatched((v) => !v)}
                            className={`px-2 py-0.5 rounded-full text-[11px] font-bold border transition-colors ${
                              showOnlyUnmatched
                                ? 'bg-rose-600 text-white border-rose-600'
                                : 'bg-rose-100 text-rose-800 border-rose-200 hover:bg-rose-200'
                            }`}
                          >
                            ⚠ {previewUnmatchedRowCount} Belum di Produk{' '}
                            {showOnlyUnmatched ? '(Filter Aktif)' : '(Klik Filter)'}
                          </button>
                        )}
                      </>
                    )}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {dataType === 'barang_masuk'
                      ? `Mode Barang Masuk: total +${totalExcelQty} pcs akan otomatis dicocokkan ke katalog SKU & menambah stok gudang`
                      : `Estimasi total dana bersih: ${formatRupiah(totalNet)}`}
                  </p>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="search"
                      aria-label="Cari nomor resi, nomor pesanan, atau SKU di preview"
                      value={previewSearch}
                      onChange={(e) => {
                        setPreviewSearch(e.target.value);
                        setPreviewPage(1);
                      }}
                      placeholder="Cari resi / order / SKU…"
                      className="pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs bg-white w-48"
                    />
                  </div>
                  <button
                    type="button"
                    onClick={() => {
                      setRows([]);
                      setFileName('');
                      setDetectedFormatLabel('');
                      setPdfFileReports([]);
                      setSkippedPageReports([]);
                      setSavedUnmatched([]);
                      setShowOnlyUnmatched(false);
                      setPreviewSearch('');
                      setPreviewPage(1);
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
                    disabled={submitting || checkingCatalog}
                    className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold text-white disabled:opacity-60 transition-colors ${
                      previewUnmatchedRowCount > 0
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'bg-indigo-600 hover:bg-indigo-700'
                    }`}
                  >
                    {(submitting || checkingCatalog) && (
                      <Loader2 className="w-4 h-4 animate-spin" />
                    )}
                    {submitting
                      ? submitProgressText || 'Menyimpan…'
                      : previewUnmatchedRowCount > 0
                        ? `Ditolak — Betulkan ${previewUnmatchedRowCount} SKU Dulu`
                        : dataType === 'barang_masuk'
                          ? `Simpan Barang Masuk (+${totalExcelQty} pcs)`
                          : `Simpan ke Supabase (${rows.length} baris)`}
                  </button>
                </div>
              </div>

              <datalist id="sapapa-upload-catalog-skus">
                {uploadCatalogOptions.map((c) => (
                  <option key={c.id} value={c.sku}>
                    {c.label}
                  </option>
                ))}
              </datalist>

              <div className="overflow-x-auto max-h-[480px]">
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
                    {paginatedPreviewRows.map(({ r, idx }) => (
                      <tr
                        key={`${r.order_no}-${r.tracking_no || ''}-${idx}`}
                        className={
                          r._match_status === 'unmatched'
                            ? 'bg-rose-50/50 hover:bg-rose-50'
                            : 'hover:bg-slate-50'
                        }
                      >
                        <td className="px-4 py-2.5 font-mono text-xs text-slate-800">
                          <div>{r.order_no}</div>
                          {r.tracking_no && (
                            <div className="text-[11px] font-semibold text-indigo-700">
                              {r.tracking_no}
                              {r.courier && r.courier !== 'Lainnya' ? (
                                <span className="font-sans font-normal text-slate-500 ml-1">
                                  ({r.courier})
                                </span>
                              ) : null}
                            </div>
                          )}
                          <div className="text-[10px] text-slate-400">{r.order_date}</div>
                        </td>
                        {dataType !== 'barang_masuk' && (
                          <td className="px-4 py-2.5 uppercase text-xs font-semibold text-indigo-600">
                            {dataType === 'barang_keluar_reseller'
                              ? 'reseller'
                              : r.channel}
                          </td>
                        )}
                        <td className="px-4 py-2.5 font-mono text-xs font-semibold min-w-[240px]">
                          {r._match_status === 'unmatched' ? (
                            <div className="space-y-1.5">
                              <div className="text-rose-800 break-all">{r.sku}</div>
                              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded bg-rose-200 text-rose-900 text-[10px] font-sans font-bold">
                                ⛔ DITOLAK — Pilih SKU Pembetulan
                              </span>
                              {r._candidates && r._candidates.length > 0 && (
                                <select
                                  value=""
                                  onChange={(e) => {
                                    if (e.target.value) {
                                      handleCorrectUploadRowSku(idx, e.target.value);
                                    }
                                  }}
                                  className="w-full px-2 py-1 rounded-lg border border-rose-300 bg-white text-[11px] font-sans text-slate-800"
                                >
                                  <option value="">-- Pilih rekomendasi terdekat --</option>
                                  {r._candidates.map((c) => (
                                    <option key={c.variant_id} value={c.variant_id}>
                                      {c.sku} (Stok: {c.stock_qty}) [{c.score}%]
                                    </option>
                                  ))}
                                </select>
                              )}
                              {uploadCatalogOptions.length > 0 && (
                                <input
                                  key={`fix-${r.order_no}-${idx}-${r.sku}`}
                                  list="sapapa-upload-catalog-skus"
                                  defaultValue=""
                                  onChange={(e) => {
                                    const val = e.target.value;
                                    const hit = uploadCatalogOptions.find(
                                      (c) => c.sku.toLowerCase() === val.trim().toLowerCase()
                                    );
                                    if (hit) {
                                      handleCorrectUploadRowSku(idx, hit.id);
                                    }
                                  }}
                                  placeholder="Cari & pilih SKU Master Produk..."
                                  className="w-full px-2 py-1 rounded-lg border border-rose-300 bg-white font-mono text-[11px] text-slate-800"
                                />
                              )}
                            </div>
                          ) : (
                            <>
                              <div>{r.sku}</div>
                              {r._matched_sku &&
                              r._matched_sku.toUpperCase() !==
                                String(r.sku || '').toUpperCase() ? (
                                <span className="inline-flex items-center gap-1 mt-0.5 px-1.5 py-0.5 rounded bg-emerald-100 text-emerald-800 text-[10px] font-sans font-semibold">
                                  ✓ Cocok: {r._matched_sku}
                                </span>
                              ) : r._match_status ? (
                                <span className="inline-flex items-center gap-1 mt-0.5 px-1.5 py-0.5 rounded bg-emerald-50 text-emerald-700 text-[10px] font-sans font-semibold">
                                  ✓ Cocok Katalog
                                </span>
                              ) : null}
                            </>
                          )}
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
              <TablePagination
                totalItems={displayedRowsWithIdx.length}
                page={safePreviewPage}
                pageSize={previewPageSize}
                onPageChange={setPreviewPage}
                onPageSizeChange={setPreviewPageSize}
                itemLabel="baris preview"
              />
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
                    disabled={
                      applyingAgent ||
                      (unmatchedAgentItems.length === 0 && readyAgentItems.length === 0)
                    }
                    className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-bold text-white disabled:opacity-50 shadow-xs transition-colors ${
                      unmatchedAgentItems.length > 0
                        ? 'bg-rose-600 hover:bg-rose-700'
                        : 'bg-emerald-600 hover:bg-emerald-700'
                    }`}
                  >
                    {applyingAgent && <Loader2 className="w-4 h-4 animate-spin" />}
                    {unmatchedAgentItems.length > 0
                      ? `Ditolak — Betulkan ${unmatchedAgentItems.length} SKU Dulu`
                      : activeDocType === 'barang_masuk'
                        ? `Terapkan ke Stok (+${readyAgentPcs} pcs)`
                        : `Terapkan Keluar (-${readyAgentPcs} pcs)`}
                  </button>
                </div>
              </div>

              {unmatchedAgentItems.length > 0 && (
                <div className="px-5 py-3 bg-rose-50 border-b border-rose-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-rose-950">
                  <div className="flex items-center gap-2 font-bold">
                    <AlertTriangle className="w-4 h-4 text-rose-600 shrink-0" />
                    <span>
                      DATA DITOLAK: {unmatchedAgentItems.length} baris belum cocok dengan Master Produk — pilih SKU pengganti atau hapus baris sebelum menerapkan.
                    </span>
                  </div>
                  <div className="flex items-center gap-2 shrink-0">
                    <button
                      type="button"
                      onClick={() =>
                        triggerRejectionSound(
                          unmatchedAgentItems.length,
                          unmatchedAgentItems.length
                        )
                      }
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 text-white font-bold hover:bg-rose-700"
                    >
                      <Volume2 className="w-3 h-3" />
                      Suara Peringatan
                    </button>
                    <Link
                      href="/produk"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-amber-600 text-white font-bold hover:bg-amber-700"
                    >
                      Tambah di /produk
                      <ExternalLink className="w-3 h-3" />
                    </Link>
                  </div>
                </div>
              )}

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
              <TablePagination
                totalItems={displayedRowsWithIdx.length}
                page={safePreviewPage}
                pageSize={previewPageSize}
                onPageChange={setPreviewPage}
                onPageSizeChange={setPreviewPageSize}
                itemLabel="baris preview"
              />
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
