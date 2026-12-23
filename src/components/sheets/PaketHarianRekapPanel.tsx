'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  CalendarDays,
  Download,
  UploadCloud,
  Package,
  AlertTriangle,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Truck,
  FileSpreadsheet,
} from 'lucide-react';
import {
  parseDataTotalPaketSheet,
  parseHorizontalWeeklyResiSheet,
} from '@/lib/sapapa-sheet-parsers';
import { getTodayDateWIB } from '@/lib/format';
import type { TotalPaketCourierKey } from '@/lib/courier-detector';

interface CourierCol {
  key: TotalPaketCourierKey;
  label: string;
}

interface PaketRekapResponse {
  ok: boolean;
  month: string;
  selected_date: string;
  today: string;
  courier_columns: CourierCol[];
  periods: {
    selected: { date: string; packages: number; pcs: number };
    today: { date: string; packages: number; pcs: number };
    yesterday: { date: string; packages: number; pcs: number };
    last_7_days: { from: string; to: string; packages: number; pcs: number };
    this_month: { from: string; to: string; packages: number; pcs: number };
  };
  missing_tracking_orders: number;
  pending_unshipped_packages?: number;
  by_marketplace: Array<{
    channel: string;
    label: string;
    day_pkg: number;
    day_pcs: number;
    month_pkg: number;
    month_pcs: number;
  }>;
  by_courier: Array<{
    key: TotalPaketCourierKey;
    label: string;
    day_pkg: number;
    day_pcs: number;
    month_pkg: number;
    month_pcs: number;
  }>;
  daily_calendar: Array<{
    date: string;
    source: 'live' | 'history' | 'empty';
    counts: Record<TotalPaketCourierKey, number>;
    total_paket: number;
  }>;
  month_totals: {
    counts: Record<TotalPaketCourierKey, number>;
    total_paket: number;
  };
  monthly_trend: Array<{
    month: string;
    total_paket: number;
    live_shipments: number;
    history_recap: number;
  }>;
}

const MONTH_NAMES = [
  'Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun',
  'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des',
];

export default function PaketHarianRekapPanel({
  canWrite,
  onImportedShipments,
}: {
  canWrite: boolean;
  onImportedShipments?: () => void;
}) {
  const today = getTodayDateWIB();
  const [month, setMonth] = useState(today.slice(0, 7));
  const [selectedDate, setSelectedDate] = useState(today);
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<PaketRekapResponse | null>(null);
  const [importing, setImporting] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(
        `/api/resi/paket-rekap?month=${encodeURIComponent(month)}&date=${encodeURIComponent(selectedDate)}`,
        { cache: 'no-store' }
      );
      const json = (await res.json()) as PaketRekapResponse;
      if (json.ok) setData(json);
    } catch {
      setFeedback({ type: 'error', text: 'Gagal memuat Rekap Data Total Paket.' });
    } finally {
      setLoading(false);
    }
  }, [month, selectedDate]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleImportWeeklyResiFile(file: File) {
    setImporting(true);
    setFeedback(null);
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseHorizontalWeeklyResiSheet(buf);
      if (parsed.rows.length === 0) {
        setFeedback({
          type: 'error',
          text: 'Format Sheet Resi Mingguan Horizontal (Tanggal | JNT | Shopee Express | ...) tidak terdeteksi pada file ini.',
        });
        return;
      }
      const res = await fetch('/api/resi/paket-rekap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import_weekly_resi_sheet',
          rows: parsed.rows,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Gagal mengimpor sheet resi mingguan.' });
      } else {
        setFeedback({
          type: 'success',
          text: `${json.message} (${parsed.datesDetected.length} tanggal: ${parsed.datesDetected[0]} s/d ${parsed.datesDetected[parsed.datesDetected.length - 1]})`,
        });
        await loadData();
        onImportedShipments?.();
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal membaca file Excel/CSV resi mingguan.' });
    } finally {
      setImporting(false);
    }
  }

  async function handleImportTotalPaketHistory(file: File) {
    setImporting(true);
    setFeedback(null);
    try {
      const buf = await file.arrayBuffer();
      const parsed = parseDataTotalPaketSheet(buf);
      if (parsed.rows.length === 0) {
        setFeedback({
          type: 'error',
          text: 'Format Sheet Data Total Paket / Paket Harian tidak ditemukan pada file ini.',
        });
        return;
      }
      const res = await fetch('/api/resi/paket-rekap', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'import_total_paket_history',
          rows: parsed.rows,
        }),
      });
      const json = await res.json();
      if (!json.ok) {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan riwayat Data Total Paket.' });
      } else {
        setFeedback({ type: 'success', text: json.message });
        await loadData();
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal membaca file Data Total Paket.' });
    } finally {
      setImporting(false);
    }
  }

  async function handleExportExcel() {
    if (!data) return;
    const XLSX = await import('xlsx');
    const rows = data.daily_calendar.map((d) => {
      const obj: Record<string, string | number> = { Tanggal: d.date, Sumber: d.source };
      for (const col of data.courier_columns) {
        obj[col.label] = d.counts[col.key] || 0;
      }
      obj['Total Paket'] = d.total_paket;
      return obj;
    });
    const totalRow: Record<string, string | number> = {
      Tanggal: `TOTAL ${data.month}`,
      Sumber: '-',
    };
    for (const col of data.courier_columns) {
      totalRow[col.label] = data.month_totals.counts[col.key] || 0;
    }
    totalRow['Total Paket'] = data.month_totals.total_paket;
    rows.push(totalRow);

    const ws = XLSX.utils.json_to_sheet(rows);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, `Total Paket ${data.month}`);
    XLSX.writeFile(wb, `Data_Total_Paket_${data.month}.xlsx`);
  }

  const maxTrend = Math.max(1, ...(data?.monthly_trend.map((m) => m.total_paket) ?? [1]));

  return (
    <div className="space-y-5">
      {/* Toolbar Filter + Impor Sheet SAPAPA */}
      <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-3">
          <div>
            <label className="block text-[10px] font-semibold uppercase text-[#6B675E] mb-1">
              Bulan Kalender Paket
            </label>
            <input
              type="month"
              value={month}
              onChange={(e) => {
                const nextM = e.target.value;
                setMonth(nextM);
                if (nextM && selectedDate.slice(0, 7) !== nextM) {
                  setSelectedDate(`${nextM}-01`);
                }
              }}
              className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs font-mono bg-[#FAF9F7]"
            />
          </div>
          <div>
            <label className="block text-[10px] font-semibold uppercase text-[#6B675E] mb-1">
              Tanggal Dashboard Live
            </label>
            <input
              type="date"
              value={selectedDate}
              onChange={(e) => {
                setSelectedDate(e.target.value);
                if (e.target.value.slice(0, 7) !== month) {
                  setMonth(e.target.value.slice(0, 7));
                }
              }}
              className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs font-mono bg-[#FAF9F7]"
            />
          </div>
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="mt-4 inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Segarkan
          </button>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {canWrite && (
            <>
              <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold cursor-pointer hover:bg-neutral-800">
                <UploadCloud className="w-3.5 h-3.5" />
                {importing ? 'Memproses...' : 'Impor Sheet Resi Mingguan'}
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  disabled={importing}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleImportWeeklyResiFile(f);
                    e.target.value = '';
                  }}
                />
              </label>
              <label className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-emerald-300 bg-emerald-50 text-emerald-800 text-xs font-semibold cursor-pointer hover:bg-emerald-100">
                <FileSpreadsheet className="w-3.5 h-3.5" />
                Impor Riwayat Data Total Paket
                <input
                  type="file"
                  accept=".xlsx,.xls,.csv"
                  className="hidden"
                  disabled={importing}
                  onChange={(e) => {
                    const f = e.target.files?.[0];
                    if (f) handleImportTotalPaketHistory(f);
                    e.target.value = '';
                  }}
                />
              </label>
            </>
          )}
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={!data}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
          >
            <Download className="w-3.5 h-3.5" />
            Export Excel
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

      {/* 1. DASHBOARD PAKET TERKIRIM (LIVE) — 5 Periode + Alert Order Belum Ada Resi */}
      {data && (
        <>
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
            {[
              {
                label: `Tgl Dipilih (${data.periods.selected.date})`,
                pkg: data.periods.selected.packages,
                pcs: data.periods.selected.pcs,
                accent: 'border-[#141413] bg-[#141413] text-white',
                subClass: 'text-neutral-300',
              },
              {
                label: 'Hari Ini',
                pkg: data.periods.today.packages,
                pcs: data.periods.today.pcs,
                accent: 'border-[#E6E3DC] bg-white text-[#141413]',
                subClass: 'text-[#6B675E]',
              },
              {
                label: 'Kemarin',
                pkg: data.periods.yesterday.packages,
                pcs: data.periods.yesterday.pcs,
                accent: 'border-[#E6E3DC] bg-white text-[#141413]',
                subClass: 'text-[#6B675E]',
              },
              {
                label: '7 Hari Terakhir',
                pkg: data.periods.last_7_days.packages,
                pcs: data.periods.last_7_days.pcs,
                accent: 'border-[#E6E3DC] bg-white text-[#141413]',
                subClass: 'text-[#6B675E]',
              },
              {
                label: `Bulan ${data.month}`,
                pkg: data.periods.this_month.packages,
                pcs: data.periods.this_month.pcs,
                accent: 'border-emerald-200 bg-emerald-50 text-emerald-950',
                subClass: 'text-emerald-700',
              },
            ].map((card) => (
              <div key={card.label} className={`rounded-2xl border p-3.5 ${card.accent}`}>
                <p className={`text-[10px] font-semibold uppercase tracking-wider ${card.subClass}`}>
                  {card.label}
                </p>
                <p className="text-2xl font-bold font-mono tabular-nums mt-1">
                  {card.pkg.toLocaleString('id-ID')}
                </p>
                <p className={`text-[11px] mt-0.5 ${card.subClass}`}>
                  paket · {card.pcs.toLocaleString('id-ID')} pcs
                </p>
              </div>
            ))}
            <div
              className={`rounded-2xl border p-3.5 ${
                (data.pending_unshipped_packages ?? 0) + data.missing_tracking_orders > 0
                  ? 'border-amber-300 bg-amber-50 text-amber-950'
                  : 'border-[#E6E3DC] bg-white text-[#141413]'
              }`}
            >
              <p className="text-[10px] font-semibold uppercase tracking-wider text-amber-800 flex items-center gap-1">
                <AlertTriangle className="w-3 h-3" /> Antrian Belum Kirim
              </p>
              <p className="text-2xl font-bold font-mono tabular-nums mt-1">
                {((data.pending_unshipped_packages ?? 0) + data.missing_tracking_orders).toLocaleString('id-ID')}
              </p>
              <p className="text-[11px] text-amber-800 mt-0.5 tabular-nums">
                Siap Pickup: {(data.pending_unshipped_packages ?? 0).toLocaleString('id-ID')} · Belum Resi: {data.missing_tracking_orders.toLocaleString('id-ID')}
              </p>
            </div>
          </div>

          {/* 2. Breakdown Berdampingan: Per Marketplace & Per Ekspedisi */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
              <div className="px-4 py-3 bg-[#FAF9F7] border-b border-[#E6E3DC] flex items-center gap-2">
                <Package className="w-4 h-4 text-[#141413]" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#141413]">
                  Paket Terkirim per Marketplace
                </h3>
              </div>
              <table className="w-full text-xs">
                <thead>
                  <tr className="border-b border-[#E6E3DC] text-[10px] uppercase text-[#6B675E] bg-[#FAF9F7]/60">
                    <th className="py-2 px-4 text-left">Marketplace</th>
                    <th className="py-2 px-3 text-right">Paket ({selectedDate.slice(5)})</th>
                    <th className="py-2 px-3 text-right">Pcs</th>
                    <th className="py-2 px-3 text-right">Paket Bulan Ini</th>
                    <th className="py-2 px-4 text-right">Pcs Bulan Ini</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC]">
                  {data.by_marketplace.map((m) => (
                    <tr key={m.channel} className="hover:bg-[#FAF9F7]">
                      <td className="py-2 px-4 font-semibold text-[#141413]">{m.label}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums">{m.day_pkg.toLocaleString('id-ID')}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums text-[#6B675E]">{m.day_pcs.toLocaleString('id-ID')}</td>
                      <td className="py-2 px-3 text-right font-mono tabular-nums font-bold">{m.month_pkg.toLocaleString('id-ID')}</td>
                      <td className="py-2 px-4 text-right font-mono tabular-nums text-[#6B675E]">{m.month_pcs.toLocaleString('id-ID')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
              <div className="px-4 py-3 bg-[#FAF9F7] border-b border-[#E6E3DC] flex items-center gap-2">
                <Truck className="w-4 h-4 text-[#141413]" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#141413]">
                  Paket Terkirim per Ekspedisi (12 Kolom SAPAPA)
                </h3>
              </div>
              <div className="max-h-64 overflow-y-auto">
                <table className="w-full text-xs">
                  <thead className="sticky top-0 bg-[#FAF9F7]">
                    <tr className="border-b border-[#E6E3DC] text-[10px] uppercase text-[#6B675E]">
                      <th className="py-2 px-4 text-left">Ekspedisi</th>
                      <th className="py-2 px-3 text-right">Paket ({selectedDate.slice(5)})</th>
                      <th className="py-2 px-4 text-right">Paket Bulan Ini</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E6E3DC]">
                    {data.by_courier.map((c) => (
                      <tr key={c.key} className="hover:bg-[#FAF9F7]">
                        <td className="py-1.5 px-4 font-medium text-[#141413]">{c.label}</td>
                        <td className="py-1.5 px-3 text-right font-mono tabular-nums">{c.day_pkg.toLocaleString('id-ID')}</td>
                        <td className="py-1.5 px-4 text-right font-mono tabular-nums font-bold">{c.month_pkg.toLocaleString('id-ID')}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          </div>

          {/* 3. Tren 12 Bulan (Jan–Des) */}
          <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-bold uppercase tracking-wider text-[#141413]">
                Tren Total Paket 12 Bulan ({month.slice(0, 4)})
              </h3>
              <span className="text-xs font-mono font-bold text-emerald-700">
                Total Tahun:{' '}
                {data.monthly_trend
                  .reduce((s, m) => s + m.total_paket, 0)
                  .toLocaleString('id-ID')}{' '}
                paket
              </span>
            </div>
            <div className="grid grid-cols-6 sm:grid-cols-12 gap-2 items-end h-28 pt-2">
              {data.monthly_trend.map((m, idx) => {
                const pct = Math.max(4, Math.round((m.total_paket / maxTrend) * 100));
                const isCurrent = m.month === month;
                return (
                  <button
                    key={m.month}
                    type="button"
                    onClick={() => {
                      setMonth(m.month);
                      if (selectedDate.slice(0, 7) !== m.month) {
                        setSelectedDate(`${m.month}-01`);
                      }
                    }}
                    className="flex flex-col items-center gap-1 group"
                    title={`${MONTH_NAMES[idx]}: ${m.total_paket.toLocaleString('id-ID')} paket`}
                  >
                    <span className="text-[9px] font-mono text-[#6B675E] group-hover:text-[#141413]">
                      {m.total_paket > 0
                        ? m.total_paket >= 1000
                          ? `${(m.total_paket / 1000).toFixed(1)}k`
                          : m.total_paket
                        : '-'}
                    </span>
                    <div className="w-full bg-[#F4F2ED] rounded-t-lg h-16 flex items-end overflow-hidden">
                      <div
                        style={{ height: `${m.total_paket > 0 ? pct : 0}%` }}
                        className={`w-full rounded-t-lg transition-all ${
                          isCurrent ? 'bg-[#141413]' : 'bg-emerald-600/80 group-hover:bg-emerald-700'
                        }`}
                      />
                    </div>
                    <span
                      className={`text-[10px] font-semibold ${
                        isCurrent ? 'text-[#141413] underline' : 'text-[#6B675E]'
                      }`}
                    >
                      {MONTH_NAMES[idx]}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>

          {/* 4. REKAP KALENDER HARIAN "DATA TOTAL PAKET" (Tgl 1–31 × Ekspedisi) */}
          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="px-4 py-3 bg-[#FAF9F7] border-b border-[#E6E3DC] flex flex-wrap items-center justify-between gap-2">
              <div className="flex items-center gap-2">
                <CalendarDays className="w-4 h-4 text-[#141413]" />
                <h3 className="text-xs font-bold uppercase tracking-wider text-[#141413]">
                  Rekap Kalender Harian Data Total Paket — {data.month}
                </h3>
              </div>
              <span className="text-[11px] text-[#6B675E]">
                Hanya paket terkirim / sudah pickup kurir (antrian Perlu Dikirim &amp; batal tidak ikut terhitung)
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[10px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-2.5 px-3 text-left sticky left-0 bg-[#FAF9F7]">Tanggal</th>
                    {data.courier_columns.map((col) => (
                      <th key={col.key} className="py-2.5 px-2 text-right whitespace-nowrap">
                        {col.label}
                      </th>
                    ))}
                    <th className="py-2.5 px-3 text-right font-bold text-[#141413]">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC]">
                  {data.daily_calendar.map((row) => (
                    <tr
                      key={row.date}
                      className={`${
                        row.date === selectedDate
                          ? 'bg-emerald-50/70 font-semibold'
                          : row.total_paket === 0
                            ? 'text-neutral-400'
                            : 'hover:bg-[#FAF9F7]'
                      }`}
                    >
                      <td className="py-1.5 px-3 font-mono whitespace-nowrap sticky left-0 bg-inherit">
                        {row.date}
                        {row.source === 'history' && (
                          <span className="ml-1.5 text-[9px] px-1 py-0.5 rounded bg-amber-100 text-amber-800">
                            sheet
                          </span>
                        )}
                      </td>
                      {data.courier_columns.map((col) => {
                        const v = row.counts[col.key] || 0;
                        return (
                          <td
                            key={col.key}
                            className="py-1.5 px-2 text-right font-mono tabular-nums"
                          >
                            {v > 0 ? v.toLocaleString('id-ID') : '-'}
                          </td>
                        );
                      })}
                      <td className="py-1.5 px-3 text-right font-mono tabular-nums font-bold text-[#141413]">
                        {row.total_paket.toLocaleString('id-ID')}
                      </td>
                    </tr>
                  ))}
                </tbody>
                <tfoot>
                  <tr className="bg-[#141413] text-white font-mono font-bold text-xs">
                    <td className="py-2.5 px-3 sticky left-0 bg-[#141413]">TOTAL {data.month}</td>
                    {data.courier_columns.map((col) => (
                      <td key={col.key} className="py-2.5 px-2 text-right tabular-nums">
                        {(data.month_totals.counts[col.key] || 0).toLocaleString('id-ID')}
                      </td>
                    ))}
                    <td className="py-2.5 px-3 text-right tabular-nums text-emerald-300">
                      {data.month_totals.total_paket.toLocaleString('id-ID')}
                    </td>
                  </tr>
                </tfoot>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
