'use client';

import { useMemo, useState } from 'react';
import {
  CheckCircle2,
  AlertTriangle,
  HelpCircle,
  UploadCloud,
  Download,
  ClipboardCheck,
  ShieldAlert,
  BarChart3,
  Coins,
  Send,
  AlertCircle,
} from 'lucide-react';
import { detectCourier } from '@/lib/courier-detector';
import {
  canonicalizeTrackingForCourier,
  expandSicepatTrackingVariants,
} from '@/lib/tracking-utils';
import {
  ParsedReturanValidEntry,
  parseReturanValidSheet,
} from '@/lib/sapapa-sheet-parsers';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import { Channel, ReturnRow } from '@/lib/types';

function splitPasteLines(raw: string): string[] {
  return Array.from(
    new Set(
      raw
        .split(/[\r\n,;\t\s]+/)
        .map((s) => s.trim().toUpperCase())
        .filter((s) => s.length >= 6 && /\d/.test(s))
        .map((s) => canonicalizeTrackingForCourier(s))
    )
  );
}

function classifyReasonBucket(reason: string | null | undefined): string {
  const s = String(reason || '').toLowerCase();
  if (/rusak|cacat|bolong|robek|resleting|sleting|kotor|noda|rijek|reject/.test(s)) {
    return 'Produk Cacat / Rijek';
  }
  if (/ukuran|kekecilan|kebesaran|kegedean|terlalu kecil|terlalu besar|size/.test(s)) {
    return 'Salah Ukuran (Pembeli)';
  }
  if (/salah kirim|salah warna|tidak sesuai pesanan|pesan .* dikirim/.test(s)) {
    return 'Salah Kirim Produk/Warna';
  }
  if (/deskripsi|tipis|tidak sesuai gambar|bahan/.test(s)) {
    return 'Tidak Sesuai Deskripsi';
  }
  if (/berubah pikiran|tidak cocok|ga cocok|batal/.test(s)) {
    return 'Berubah Pikiran';
  }
  if (/tidak diterima|belum sampai|hilang|rumah orang/.test(s)) {
    return 'Paket Tidak Diterima / Hilang';
  }
  if (/gagal|rts|cod|ditolak|failed/.test(s)) {
    return 'Pengiriman Gagal (RTS / COD)';
  }
  return 'Lainnya';
}

function isNeedsActionReturn(r: ReturnRow): boolean {
  const st = `${r.marketplace_status || ''} ${r.marketplace_sub_status || ''}`.toLowerCase();
  if (st.includes('to process') || st.includes('perlu diproses') || st.includes('menunggu respon')) {
    return true;
  }
  if (r.return_kind !== 'refund_only' && r.arrival_status === 'sudah_datang' && r.status === 'pending') {
    return true;
  }
  return false;
}

export default function ReturanValidPanel({
  returns,
  canWrite,
  onRefresh,
}: {
  returns: ReturnRow[];
  canWrite: boolean;
  onRefresh: () => Promise<void> | void;
}) {
  const [subTab, setSubTab] = useState<'crossmatch' | 'sku_matrix'>('crossmatch');

  // State Papan Cross-Match "Returan Valid" (Quick Paste per Ekspedisi / Upload Sheet)
  const [pasteShopee, setPasteShopee] = useState('');
  const [pasteJnt, setPasteJnt] = useState('');
  const [pasteNinja, setPasteNinja] = useState('');
  const [pasteLain, setPasteLain] = useState('');
  const [pastePengembalian, setPastePengembalian] = useState('');
  const [uploadedScannedExtra, setUploadedScannedExtra] = useState<ParsedReturanValidEntry[]>([]);
  const [sheetFileLabel, setSheetFileLabel] = useState('');
  const [registeringMissing, setRegisteringMissing] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // State Matriks Qty Retur per SKU (M1–M4) seperti Sheet "Data Returan"
  const [matrixMonth, setMatrixMonth] = useState(getTodayDateWIB().slice(0, 7));
  const [onlyNeedsAction, setOnlyNeedsAction] = useState(false);

  // Indeks semua resi fisik yang sudah di-scan di kantor (dari DB + opsional sheet upload)
  const scannedIndex = useMemo(() => {
    const map = new Map<string, { tracking_no: string; courier: string; arrived_at: string; source: string }>();
    for (const r of returns) {
      if (r.arrival_status === 'sudah_datang' || r.office_scanned) {
        const codes = [r.return_tracking_no, r.original_tracking_no].filter(Boolean) as string[];
        for (const c of codes) {
          for (const v of expandSicepatTrackingVariants(c)) {
            map.set(v.toUpperCase(), {
              tracking_no: c,
              courier: r.courier || detectCourier(c),
              arrived_at: (r.arrived_at || r.office_scanned_at || r.created_at || '').slice(0, 10),
              source: 'Scan Gudang DB',
            });
          }
        }
      }
    }
    for (const sc of uploadedScannedExtra) {
      for (const v of expandSicepatTrackingVariants(sc.tracking_no)) {
        if (!map.has(v.toUpperCase())) {
          map.set(v.toUpperCase(), {
            tracking_no: sc.tracking_no,
            courier: sc.courier,
            arrived_at: sc.arrived_date || '-',
            source: 'Sheet Returan Valid',
          });
        }
      }
    }
    return map;
  }, [returns, uploadedScannedExtra]);

  // Hasil Cross-Match real-time (=ISERROR(MATCH(...)))
  const crossMatch = useMemo(() => {
    const proposals: Array<{
      tracking_no: string;
      group: string;
      courier: string;
      channel: Channel;
      return_kind: 'failed_delivery' | 'customer_return';
    }> = [];
    const seen = new Set<string>();

    const pushGroup = (
      raw: string,
      group: string,
      defaultCourier: string,
      defaultChannel: Channel,
      kind: 'failed_delivery' | 'customer_return'
    ) => {
      for (const tn of splitPasteLines(raw)) {
        if (seen.has(tn)) continue;
        seen.add(tn);
        const det = detectCourier(tn);
        proposals.push({
          tracking_no: tn,
          group,
          courier: det !== 'Lainnya' ? det : defaultCourier,
          channel: tn.startsWith('SPX') || tn.startsWith('SHPE') ? 'shopee' : defaultChannel,
          return_kind: kind,
        });
      }
    };

    pushGroup(pasteShopee, 'Pengajuan Shopee', 'SPX Express', 'shopee', 'failed_delivery');
    pushGroup(pasteJnt, 'Pengajuan J&T', 'J&T Express', 'tiktok', 'failed_delivery');
    pushGroup(pasteNinja, 'Pengajuan Ninja', 'Ninja Xpress', 'tiktok', 'failed_delivery');
    pushGroup(pasteLain, 'Pengajuan Expedisi Lain', 'ID Express', 'shopee', 'failed_delivery');
    pushGroup(pastePengembalian, 'Resi Pengembalian Pembeli', 'J&T Express', 'tiktok', 'customer_return');

    const matched: Array<(typeof proposals)[number] & { arrived_at: string; scan_source: string }> = [];
    const missing: Array<(typeof proposals)[number]> = [];
    const matchedScannedSet = new Set<string>();

    for (const p of proposals) {
      const variants = expandSicepatTrackingVariants(p.tracking_no);
      const hit = variants.map((v) => scannedIndex.get(v.toUpperCase())).find(Boolean);
      if (hit) {
        matched.push({ ...p, arrived_at: hit.arrived_at, scan_source: hit.source });
        matchedScannedSet.add(hit.tracking_no.toUpperCase());
      } else {
        missing.push(p);
      }
    }

    // Orphan scans: ada di scan gudang (unmatched_scan DB atau sheet scan), tapi tidak ada di pengajuan
    const orphans: Array<{ tracking_no: string; courier: string; arrived_at: string; source: string }> = [];
    const orphanSeen = new Set<string>();
    const checkOrphan = (tn: string, courier: string, arrivedAt: string, source: string) => {
      const key = tn.toUpperCase();
      if (orphanSeen.has(key) || matchedScannedSet.has(key)) return;
      orphanSeen.add(key);
      orphans.push({ tracking_no: tn, courier, arrived_at: arrivedAt, source });
    };
    for (const sc of uploadedScannedExtra) {
      checkOrphan(sc.tracking_no, sc.courier, sc.arrived_date || '-', 'Sheet Scan');
    }
    for (const r of returns) {
      if (r.return_kind === 'unmatched_scan' && r.return_tracking_no) {
        checkOrphan(
          r.return_tracking_no,
          r.courier || detectCourier(r.return_tracking_no),
          (r.arrived_at || r.created_at || '').slice(0, 10),
          'DB Unmatched'
        );
      }
    }

    return { total: proposals.length, matched, missing, orphans };
  }, [pasteShopee, pasteJnt, pasteNinja, pasteLain, pastePengembalian, scannedIndex, uploadedScannedExtra, returns]);

  async function handleUploadReturanValidFile(file: File) {
    setFeedback(null);
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseReturanValidSheet(buf);
      const spxList: string[] = [];
      const jntList: string[] = [];
      const ninjaList: string[] = [];
      const lainList: string[] = [];
      for (const e of parsed.pengajuan) {
        if (e.courier === 'SPX Express') spxList.push(e.tracking_no);
        else if (e.courier === 'J&T Express') jntList.push(e.tracking_no);
        else if (e.courier === 'Ninja Xpress') ninjaList.push(e.tracking_no);
        else lainList.push(e.tracking_no);
      }
      setPasteShopee(spxList.join('\n'));
      setPasteJnt(jntList.join('\n'));
      setPasteNinja(ninjaList.join('\n'));
      setPasteLain(lainList.join('\n'));
      setPastePengembalian(parsed.pengembalian.map((e) => e.tracking_no).join('\n'));
      setUploadedScannedExtra(parsed.scanned);
      setSheetFileLabel(
        `${file.name} (Tab: ${parsed.sheetName} · ${parsed.pengajuan.length} pengajuan, ${parsed.pengembalian.length} pengembalian, ${parsed.scanned.length} scan)`
      );
      setFeedback({
        type: 'success',
        text: `Sheet Returan Valid terbaca (${parsed.sheetName}): ${parsed.pengajuan.length + parsed.pengembalian.length} resi pengajuan dicocokkan otomatis!`,
      });
    } catch {
      setFeedback({ type: 'error', text: 'Gagal membaca file Excel Returan Valid.' });
    }
  }

  async function handleRegisterMissingToQueue() {
    if (crossMatch.missing.length === 0) return;
    setRegisteringMissing(true);
    setFeedback(null);
    try {
      const items = crossMatch.missing.map((m) => ({
        return_tracking_no: m.tracking_no,
        original_tracking_no: m.return_kind === 'failed_delivery' ? m.tracking_no : undefined,
        order_no: `RV-${m.tracking_no.slice(-10)}`,
        channel: m.channel,
        return_kind: m.return_kind,
        source_format: 'manual',
        courier: m.courier,
        sku: 'CEK-FISIK',
        qty: 1,
        reason: `Cross-Match Returan Valid (${m.group}) — Belum Datang di Gudang`,
        refund_amount: 0,
        marketplace_status: 'Menunggu Kedatangan / Kandidat Klaim',
      }));

      const res = await fetch('/api/resi', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'bulk_import_returns',
          channel: 'shopee',
          items,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Gagal mendaftarkan ke antrean retur.' });
      } else {
        setFeedback({
          type: 'success',
          text: `${crossMatch.missing.length} resi Belum Datang berhasil didaftarkan ke antrean pelacakan retur & klaim!`,
        });
        await onRefresh();
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal terhubung ke server.' });
    } finally {
      setRegisteringMissing(false);
    }
  }

  async function handleExportCrossMatchExcel() {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        crossMatch.missing.map((m, i) => ({
          No: i + 1,
          Resi: m.tracking_no,
          Ekspedisi: m.courier,
          Kategori: m.group,
          Status: 'BELUM DATANG (KANDIDAT KLAIM)',
        }))
      ),
      'Belum Datang (Klaim)'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        crossMatch.matched.map((m, i) => ({
          No: i + 1,
          Resi: m.tracking_no,
          Ekspedisi: m.courier,
          Kategori: m.group,
          Waktu_Kedatangan: m.arrived_at,
          Status: 'SUDAH DATANG',
        }))
      ),
      'Sudah Datang (Cocok)'
    );
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        crossMatch.orphans.map((o, i) => ({
          No: i + 1,
          Resi: o.tracking_no,
          Ekspedisi: o.courier,
          Waktu_Scan: o.arrived_at,
          Sumber: o.source,
        }))
      ),
      'Datang Tanpa Pengajuan'
    );
    XLSX.writeFile(wb, `Returan_Valid_CrossMatch_${getTodayDateWIB()}.xlsx`);
  }

  // Analitik Pengajuan Retur + Matriks Qty per SKU Mingguan (M1–M4) seperti Sheet "Data Returan"
  const analytics = useMemo(() => {
    const monthReturns = returns.filter((r) => {
      const dt = (r.arrived_at || r.created_at || '').slice(0, 7);
      if (matrixMonth && dt !== matrixMonth) return false;
      if (onlyNeedsAction && !isNeedsActionReturn(r)) return false;
      return true;
    });

    const skuMap = new Map<
      string,
      {
        sku: string;
        m1: number;
        m2: number;
        m3: number;
        m4: number;
        totalQty: number;
        totalRefund: number;
        totalComp: number;
        parcels: number;
      }
    >();
    const reasonMap = new Map<string, { reason: string; count: number; refund: number }>();

    let needsActionCount = 0;
    let refundOnlyCount = 0;
    let totalRefund = 0;
    let totalComp = 0;

    for (const r of monthReturns) {
      if (isNeedsActionReturn(r)) needsActionCount += 1;
      if (r.return_kind === 'refund_only') refundOnlyCount += 1;
      const refund = Number(r.refund_amount || 0);
      const comp = Number(r.compensation_amount || 0);
      totalRefund += refund;
      totalComp += comp;

      const dayNum = Number((r.arrived_at || r.created_at || '').slice(8, 10)) || 1;
      const weekBucket = dayNum <= 7 ? 'm1' : dayNum <= 14 ? 'm2' : dayNum <= 21 ? 'm3' : 'm4';
      const skuKey = (r.sku || 'UNKNOWN').trim().toUpperCase();
      const qty = Math.max(1, Number(r.qty || 1));

      let row = skuMap.get(skuKey);
      if (!row) {
        row = {
          sku: skuKey,
          m1: 0,
          m2: 0,
          m3: 0,
          m4: 0,
          totalQty: 0,
          totalRefund: 0,
          totalComp: 0,
          parcels: 0,
        };
        skuMap.set(skuKey, row);
      }
      row[weekBucket] += qty;
      row.totalQty += qty;
      row.totalRefund += refund;
      row.totalComp += comp;
      row.parcels += 1;

      const bucket = classifyReasonBucket(r.reason);
      const rObj = reasonMap.get(bucket) || { reason: bucket, count: 0, refund: 0 };
      rObj.count += 1;
      rObj.refund += refund;
      reasonMap.set(bucket, rObj);
    }

    return {
      totalParcels: monthReturns.length,
      needsActionCount,
      refundOnlyCount,
      totalRefund,
      totalComp,
      skuRows: Array.from(skuMap.values()).sort((a, b) => b.totalQty - a.totalQty),
      topReasons: Array.from(reasonMap.values()).sort((a, b) => b.count - a.count),
    };
  }, [returns, matrixMonth, onlyNeedsAction]);

  async function handleExportSkuMatrixExcel() {
    const XLSX = await import('xlsx');
    const ws = XLSX.utils.json_to_sheet(
      analytics.skuRows.map((r, i) => ({
        No: i + 1,
        SKU: r.sku,
        'Minggu ke 1': r.m1,
        'Minggu ke 2': r.m2,
        'Minggu ke 3': r.m3,
        'Minggu ke 4': r.m4,
        'Total Qty Retur': r.totalQty,
        'Total Nilai Refund': r.totalRefund,
        'Kompensasi Cair': r.totalComp,
      }))
    );
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, `Data Returan ${matrixMonth}`);
    XLSX.writeFile(wb, `Data_Returan_SKU_${matrixMonth}.xlsx`);
  }

  return (
    <div className="space-y-5">
      {/* Sub-navigation */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="inline-flex rounded-xl border border-[#E6E3DC] bg-white p-1">
          <button
            type="button"
            onClick={() => setSubTab('crossmatch')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              subTab === 'crossmatch'
                ? 'bg-[#141413] text-white'
                : 'text-[#524F48] hover:bg-[#FAF9F7]'
            }`}
          >
            <ClipboardCheck className="w-3.5 h-3.5" />
            Papan Cross-Match Returan Valid
          </button>
          <button
            type="button"
            onClick={() => setSubTab('sku_matrix')}
            className={`inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold transition-colors ${
              subTab === 'sku_matrix'
                ? 'bg-[#141413] text-white'
                : 'text-[#524F48] hover:bg-[#FAF9F7]'
            }`}
          >
            <BarChart3 className="w-3.5 h-3.5" />
            Matriks Retur SKU (M1–M4) &amp; Kompensasi
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`rounded-xl px-4 py-3 text-xs flex items-center gap-2 border ${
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

      {/* SUB-TAB 1: CROSS-MATCH CEPAT "RETURAN VALID" */}
      {subTab === 'crossmatch' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <h3 className="text-sm font-bold text-[#141413]">
                  Cross-Match Cepat &ldquo;Returan Valid&rdquo; (Otomatis =ISERROR(MATCH))
                </h3>
                <p className="text-xs text-[#6B675E] mt-0.5">
                  Tempel daftar resi pengajuan dari Seller Center per ekspedisi atau unggah langsung file Excel <strong>Returan Valid</strong> — otomatis dicocokkan terhadap seluruh hasil scan fisik gudang di database.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold cursor-pointer hover:bg-neutral-800">
                  <UploadCloud className="w-3.5 h-3.5" />
                  Upload Excel Returan Valid
                  <input
                    type="file"
                    accept=".xlsx,.xls,.csv"
                    className="hidden"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      if (f) handleUploadReturanValidFile(f);
                      e.target.value = '';
                    }}
                  />
                </label>
                <button
                  type="button"
                  onClick={handleExportCrossMatchExcel}
                  disabled={crossMatch.total === 0 && crossMatch.orphans.length === 0}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED] disabled:opacity-40"
                >
                  <Download className="w-3.5 h-3.5" />
                  Export 3-Sheet Excel
                </button>
              </div>
            </div>

            {sheetFileLabel && (
              <div className="text-[11px] text-emerald-800 bg-emerald-50 border border-emerald-200 rounded-lg px-3 py-1.5">
                File aktif: <strong>{sheetFileLabel}</strong>
              </div>
            )}

            <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-3">
              {[
                { label: 'Shopee / SPX (Pengajuan)', val: pasteShopee, set: setPasteShopee, ph: 'SPXID06...' },
                { label: 'J&T (JX / JY / JZ)', val: pasteJnt, set: setPasteJnt, ph: 'JX6423...' },
                { label: 'Ninja (NJVTT / NLID)', val: pasteNinja, set: setPasteNinja, ph: 'NJVTT06...' },
                { label: 'Expedisi Lain (ID26 / TG / SHPE / 692)', val: pasteLain, set: setPasteLain, ph: 'ID26...\nTG35...\nSHPE...' },
                { label: 'Resi Pengembalian Pembeli', val: pastePengembalian, set: setPastePengembalian, ph: 'Resi balik pembeli...' },
              ].map((box) => (
                <div key={box.label}>
                  <label className="block text-[11px] font-semibold text-[#524F48] mb-1">
                    {box.label}{' '}
                    <span className="font-mono text-[#6B675E]">({splitPasteLines(box.val).length})</span>
                  </label>
                  <textarea
                    rows={5}
                    value={box.val}
                    onChange={(e) => box.set(e.target.value)}
                    placeholder={box.ph}
                    className="w-full px-2.5 py-2 rounded-xl border border-[#E6E3DC] bg-[#FAF9F7] text-[11px] font-mono focus:bg-white"
                  />
                </div>
              ))}
            </div>
          </div>

          {/* 3 Hasil Cross-Match */}
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
            {/* 1. BELUM DATANG (KANDIDAT KLAIM) */}
            <div className="bg-white rounded-2xl border-2 border-rose-200 overflow-hidden flex flex-col">
              <div className="px-4 py-3 bg-rose-50 border-b border-rose-200 flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <AlertTriangle className="w-4 h-4 text-rose-600" />
                  <div>
                    <h4 className="text-xs font-bold text-rose-900">
                      Belum Datang / Kandidat Klaim ({crossMatch.missing.length})
                    </h4>
                    <p className="text-[10px] text-rose-700">Status TRUE di Returan Valid</p>
                  </div>
                </div>
                {canWrite && crossMatch.missing.length > 0 && (
                  <button
                    type="button"
                    disabled={registeringMissing}
                    onClick={handleRegisterMissingToQueue}
                    className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg bg-rose-600 text-white text-[10px] font-bold hover:bg-rose-700 disabled:opacity-50"
                  >
                    <Send className="w-3 h-3" />
                    {registeringMissing ? 'Simpan...' : 'Simpan Antrean'}
                  </button>
                )}
              </div>
              <div className="max-h-72 overflow-y-auto divide-y divide-[#E6E3DC] text-[11px]">
                {crossMatch.missing.length === 0 ? (
                  <p className="p-4 text-center text-[#6B675E]">
                    Belum ada resi belum datang (paste resi di atas untuk cross-match).
                  </p>
                ) : (
                  crossMatch.missing.slice(0, 200).map((m) => (
                    <div key={m.tracking_no} className="px-3 py-2 flex items-center justify-between gap-2">
                      <div>
                        <p className="font-mono font-bold text-[#141413]">{m.tracking_no}</p>
                        <p className="text-[10px] text-[#6B675E]">{m.group}</p>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-rose-50 text-rose-700 font-semibold text-[10px]">
                        {m.courier}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* 2. SUDAH DATANG (COCOK) */}
            <div className="bg-white rounded-2xl border border-emerald-200 overflow-hidden flex flex-col">
              <div className="px-4 py-3 bg-emerald-50 border-b border-emerald-200 flex items-center gap-2">
                <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                <div>
                  <h4 className="text-xs font-bold text-emerald-900">
                    Cocok / Sudah Datang ({crossMatch.matched.length})
                  </h4>
                  <p className="text-[10px] text-emerald-700">Status FALSE — tervalidasi scan gudang</p>
                </div>
              </div>
              <div className="max-h-72 overflow-y-auto divide-y divide-[#E6E3DC] text-[11px]">
                {crossMatch.matched.length === 0 ? (
                  <p className="p-4 text-center text-[#6B675E]">Belum ada pasangan resi yang cocok.</p>
                ) : (
                  crossMatch.matched.slice(0, 200).map((m) => (
                    <div key={m.tracking_no} className="px-3 py-2 flex items-center justify-between gap-2">
                      <div>
                        <p className="font-mono font-bold text-[#141413]">{m.tracking_no}</p>
                        <p className="text-[10px] text-emerald-700">
                          Datang: {m.arrived_at} · {m.courier}
                        </p>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-emerald-100 text-emerald-800 font-semibold text-[10px]">
                        Valid
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>

            {/* 3. DATANG TANPA PENGAJUAN (ORPHAN) */}
            <div className="bg-white rounded-2xl border border-amber-200 overflow-hidden flex flex-col">
              <div className="px-4 py-3 bg-amber-50 border-b border-amber-200 flex items-center gap-2">
                <HelpCircle className="w-4 h-4 text-amber-700" />
                <div>
                  <h4 className="text-xs font-bold text-amber-950">
                    Datang Tapi Belum di Pengajuan ({crossMatch.orphans.length})
                  </h4>
                  <p className="text-[10px] text-amber-800">Cek fisik / upload ulang laporan marketplace</p>
                </div>
              </div>
              <div className="max-h-72 overflow-y-auto divide-y divide-[#E6E3DC] text-[11px]">
                {crossMatch.orphans.length === 0 ? (
                  <p className="p-4 text-center text-[#6B675E]">Tidak ada resi orphan.</p>
                ) : (
                  crossMatch.orphans.slice(0, 200).map((o) => (
                    <div key={o.tracking_no} className="px-3 py-2 flex items-center justify-between gap-2">
                      <div>
                        <p className="font-mono font-bold text-[#141413]">{o.tracking_no}</p>
                        <p className="text-[10px] text-[#6B675E]">
                          Scan: {o.arrived_at} · {o.source}
                        </p>
                      </div>
                      <span className="px-2 py-0.5 rounded bg-amber-100 text-amber-900 font-semibold text-[10px]">
                        {o.courier}
                      </span>
                    </div>
                  ))
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-TAB 2: MATRIKS QTY RETUR PER SKU (M1-M4) & ANALITIK PENGAJUAN RETUR */}
      {subTab === 'sku_matrix' && (
        <div className="space-y-4">
          {/* Filter + KPI Pengajuan Retur (Perlu Aksi, Dana Saja, Refund vs Kompensasi) */}
          <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div>
                <label className="block text-[10px] font-semibold uppercase text-[#6B675E] mb-1">
                  Periode Bulan
                </label>
                <input
                  type="month"
                  value={matrixMonth}
                  onChange={(e) => setMatrixMonth(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs font-mono bg-[#FAF9F7]"
                />
              </div>
              <label className="mt-4 inline-flex items-center gap-2 text-xs font-semibold text-[#141413] cursor-pointer">
                <input
                  type="checkbox"
                  checked={onlyNeedsAction}
                  onChange={(e) => setOnlyNeedsAction(e.target.checked)}
                />
                Hanya yang &ldquo;Perlu Aksi&rdquo;
              </label>
            </div>
            <button
              type="button"
              onClick={handleExportSkuMatrixExcel}
              disabled={analytics.skuRows.length === 0}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED] disabled:opacity-40"
            >
              <Download className="w-3.5 h-3.5" />
              Export Data Returan (SKU M1–M4)
            </button>
          </div>

          <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
            <div className="bg-white rounded-2xl border border-amber-200 p-4">
              <p className="text-[10px] font-bold uppercase text-amber-800 flex items-center gap-1">
                <ShieldAlert className="w-3.5 h-3.5" /> Perlu Aksi (To Process / Pending)
              </p>
              <p className="text-2xl font-bold font-mono mt-1 text-amber-950">
                {analytics.needsActionCount.toLocaleString('id-ID')}
              </p>
              <p className="text-[11px] text-[#6B675E]">dari {analytics.totalParcels} pengajuan</p>
            </div>
            <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4">
              <p className="text-[10px] font-bold uppercase text-[#6B675E]">Pengajuan Dana Saja (Refund Only)</p>
              <p className="text-2xl font-bold font-mono mt-1 text-[#141413]">
                {analytics.refundOnlyCount.toLocaleString('id-ID')}
              </p>
              <p className="text-[11px] text-[#6B675E]">tanpa resi fisik balik</p>
            </div>
            <div className="bg-white rounded-2xl border border-rose-200 p-4">
              <p className="text-[10px] font-bold uppercase text-rose-700">Total Nilai Refund</p>
              <p className="text-xl font-bold font-mono mt-1 text-rose-800">
                {formatRupiah(analytics.totalRefund)}
              </p>
              <p className="text-[11px] text-[#6B675E]">periode {matrixMonth}</p>
            </div>
            <div className="bg-white rounded-2xl border border-emerald-200 p-4">
              <p className="text-[10px] font-bold uppercase text-emerald-700 flex items-center gap-1">
                <Coins className="w-3.5 h-3.5" /> Kompensasi / Banding Cair
              </p>
              <p className="text-xl font-bold font-mono mt-1 text-emerald-800">
                {formatRupiah(analytics.totalComp)}
              </p>
              <p className="text-[11px] text-emerald-700">
                Recovery:{' '}
                {analytics.totalRefund > 0
                  ? `${((analytics.totalComp / analytics.totalRefund) * 100).toFixed(1)}%`
                  : '0%'}
              </p>
            </div>
          </div>

          {/* Top Alasan Retur */}
          {analytics.topReasons.length > 0 && (
            <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 space-y-2.5">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#141413]">
                Analitik Top Alasan Retur ({matrixMonth})
              </h4>
              <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
                {analytics.topReasons.map((r) => (
                  <div
                    key={r.reason}
                    className="rounded-xl border border-[#E6E3DC] bg-[#FAF9F7] p-3 flex items-center justify-between gap-2"
                  >
                    <div>
                      <p className="text-xs font-bold text-[#141413]">{r.reason}</p>
                      <p className="text-[11px] text-[#6B675E]">{formatRupiah(r.refund)}</p>
                    </div>
                    <span className="px-2 py-1 rounded-lg bg-[#141413] text-white font-mono text-xs font-bold">
                      {r.count}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}

          {/* Tabel Matriks Qty Retur per SKU (Minggu 1 - Minggu 4) seperti Sheet "Data Returan" */}
          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="px-4 py-3 bg-[#FAF9F7] border-b border-[#E6E3DC]">
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#141413]">
                Matriks Qty Barang Retur per SKU — Minggu 1 s/d Minggu 4 ({matrixMonth})
              </h4>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-xs border-collapse">
                <thead>
                  <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[10px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-2.5 px-4 text-left">SKU</th>
                    <th className="py-2.5 px-3 text-right">Minggu 1</th>
                    <th className="py-2.5 px-3 text-right">Minggu 2</th>
                    <th className="py-2.5 px-3 text-right">Minggu 3</th>
                    <th className="py-2.5 px-3 text-right">Minggu 4</th>
                    <th className="py-2.5 px-3 text-right font-bold text-[#141413]">Total Qty</th>
                    <th className="py-2.5 px-3 text-right">Nilai Refund</th>
                    <th className="py-2.5 px-4 text-right">Kompensasi Cair</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC]">
                  {analytics.skuRows.length === 0 ? (
                    <tr>
                      <td colSpan={8} className="py-8 text-center text-[#6B675E]">
                        Belum ada data retur pada bulan {matrixMonth}.
                      </td>
                    </tr>
                  ) : (
                    analytics.skuRows.map((row) => (
                      <tr key={row.sku} className="hover:bg-[#FAF9F7]">
                        <td className="py-2 px-4 font-mono font-bold text-[#141413]">{row.sku}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{row.m1 || '-'}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{row.m2 || '-'}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{row.m3 || '-'}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">{row.m4 || '-'}</td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums font-bold text-rose-700">
                          {row.totalQty} pcs
                        </td>
                        <td className="py-2 px-3 text-right font-mono tabular-nums">
                          {formatRupiah(row.totalRefund)}
                        </td>
                        <td className="py-2 px-4 text-right font-mono tabular-nums text-emerald-700 font-semibold">
                          {row.totalComp > 0 ? formatRupiah(row.totalComp) : '-'}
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
