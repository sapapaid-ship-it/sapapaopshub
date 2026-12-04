'use client';

import { useEffect, useRef, useState } from 'react';
import {
  Award,
  Download,
  Printer,
  RefreshCw,
  Users,
  Wallet,
} from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import { escapeHtml } from '@/lib/number-parser';
import type {
  EmployeePayrollRow,
  HostPayoutSummaryRow,
} from '@/app/api/payroll/route';

export default function PayrollKpiTab() {
  const [month, setMonth] = useState(() => getTodayDateWIB().slice(0, 7));
  const [employees, setEmployees] = useState<EmployeePayrollRow[]>([]);
  const [hosts, setHosts] = useState<HostPayoutSummaryRow[]>([]);
  const [isOwner, setIsOwner] = useState(false);
  const [loading, setLoading] = useState(true);

  // Tarif simulasi payroll (tersimpan di localStorage browser)
  const [dailyRate, setDailyRate] = useState<number>(100000);
  const [bonusPerResi, setBonusPerResi] = useState<number>(200);
  const [lateDeduction, setLateDeduction] = useState<number>(15000);
  const ratesLoadedRef = useRef(false);

  useEffect(() => {
    try {
      const saved = localStorage.getItem('sapapa_payroll_rates');
      if (saved) {
        const parsed = JSON.parse(saved);
        if (Number.isFinite(Number(parsed.dailyRate))) setDailyRate(Number(parsed.dailyRate));
        if (Number.isFinite(Number(parsed.bonusPerResi))) {
          setBonusPerResi(Number(parsed.bonusPerResi));
        }
        if (Number.isFinite(Number(parsed.lateDeduction))) {
          setLateDeduction(Number(parsed.lateDeduction));
        }
      }
    } catch {
      // Abaikan
    } finally {
      ratesLoadedRef.current = true;
    }
  }, []);

  useEffect(() => {
    if (!ratesLoadedRef.current) return;
    try {
      localStorage.setItem(
        'sapapa_payroll_rates',
        JSON.stringify({ dailyRate, bonusPerResi, lateDeduction })
      );
    } catch {
      // Abaikan
    }
  }, [dailyRate, bonusPerResi, lateDeduction]);

  async function loadPayroll(m = month) {
    setLoading(true);
    try {
      const res = await fetch(`/api/payroll?month=${encodeURIComponent(m)}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (json.ok) {
        setEmployees(json.employees ?? []);
        setHosts(json.hosts ?? []);
        setIsOwner(Boolean(json.is_owner));
      }
    } catch {
      // Abaikan error jaringan
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadPayroll(month);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  function calcTakeHome(e: EmployeePayrollRow) {
    const base = e.total_attendance_days * dailyRate;
    const bonus = e.scanned_shipments_count * bonusPerResi;
    const deduct = e.terlambat_days * lateDeduction;
    return {
      base,
      bonus,
      deduct,
      total: Math.max(0, base + bonus - deduct),
    };
  }

  const totalStaffPayroll = employees.reduce((s, e) => s + calcTakeHome(e).total, 0);
  const totalScans = employees.reduce((s, e) => s + e.scanned_shipments_count, 0);
  const totalHostPayout = hosts.reduce((s, h) => s + h.total_payout, 0);
  const totalHostUnpaid = hosts.reduce((s, h) => s + h.unpaid_amount, 0);

  async function handleExportExcel() {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();

    const empRows = employees.map((e) => {
      const pay = calcTakeHome(e);
      return {
        Bulan: month,
        Nama: e.employee_name,
        Role: e.role,
        'Hari Hadir': e.hadir_days,
        Terlambat: e.terlambat_days,
        Izin: e.izin_days,
        Sakit: e.sakit_days,
        'Resi Di-Scan': e.scanned_shipments_count,
        'Retur Diterima': e.scanned_returns_count,
        ...(isOwner
          ? {
              'Gaji Harian': pay.base,
              'Bonus Scan Resi': pay.bonus,
              'Potongan Telat': pay.deduct,
              'Total Take-Home': pay.total,
            }
          : {}),
      };
    });
    const ws1 = XLSX.utils.json_to_sheet(empRows);
    XLSX.utils.book_append_sheet(wb, ws1, 'KPI & Payroll Tim');

    if (isOwner && hosts.length > 0) {
      const hostRows = hosts.map((h) => ({
        Bulan: month,
        Nama: h.name,
        Handle: h.handle || '-',
        Peran: h.role,
        Sesi: h.sessions_count,
        'Total Jam': h.total_hours,
        Konten: h.total_content,
        'Omzet Dihasilkan': h.total_sales,
        'Fee Pokok': h.total_base_fee,
        Komisi: h.total_commission,
        'Total Payout': h.total_payout,
        'Belum Dibayar': h.unpaid_amount,
      }));
      const ws2 = XLSX.utils.json_to_sheet(hostRows);
      XLSX.utils.book_append_sheet(wb, ws2, 'Host & Affiliate');
    }

    XLSX.writeFile(wb, `SAPAPA-Rekap-KPI-Payroll-${month}.xlsx`);
  }

  function handlePrintSlip(e: EmployeePayrollRow) {
    const pay = calcTakeHome(e);
    const w = window.open('', '_blank', 'width=520,height=640');
    if (!w) return;
    w.document.write(`<!doctype html><html><head><title>Slip Gaji ${escapeHtml(e.employee_name)}</title>
      <style>body{font-family:system-ui,sans-serif;padding:24px;color:#0f172a}
      h1{font-size:18px;margin:0 0 4px} .sub{font-size:12px;color:#64748b;margin-bottom:18px}
      table{width:100%;border-collapse:collapse;font-size:13px}
      td{padding:8px 0;border-bottom:1px solid #e2e8f0} td:last-child{text-align:right;font-weight:600}
      .tot td{border-top:2px solid #0f172a;border-bottom:none;font-size:15px;font-weight:800;padding-top:12px}
      </style></head><body>
      <h1>SLIP GAJI &amp; KPI — SAPAPA OPS HUB</h1>
      <div class="sub">Periode: ${escapeHtml(month)} • Nama: <strong>${escapeHtml(e.employee_name)}</strong> (${escapeHtml(e.role)})</div>
      <table>
        <tr><td>Kehadiran (${e.total_attendance_days} hari × ${formatRupiah(dailyRate)})</td><td>${formatRupiah(pay.base)}</td></tr>
        <tr><td>Bonus Produktivitas Scan (${e.scanned_shipments_count} resi × ${formatRupiah(bonusPerResi)})</td><td>+${formatRupiah(pay.bonus)}</td></tr>
        <tr><td>Potongan Keterlambatan (${e.terlambat_days}× × ${formatRupiah(lateDeduction)})</td><td>-${formatRupiah(pay.deduct)}</td></tr>
        <tr><td>Catatan Izin / Sakit</td><td>${e.izin_days} izin / ${e.sakit_days} sakit</td></tr>
        <tr class="tot"><td>TOTAL TAKE-HOME PAY</td><td>${formatRupiah(pay.total)}</td></tr>
      </table>
      <script>window.print();</script></body></html>`);
    w.document.close();
  }

  return (
    <div className="space-y-5">
      {/* Header Filter Bulan & Tarif Payroll */}
      <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs space-y-3">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div>
            <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
              <Award className="w-4 h-4 text-indigo-600" />
              Rekap Produktivitas Tim &amp; Payroll Bulanan
            </h2>
            <p className="text-xs text-slate-500">
              Menggabungkan Absensi Selfie, jumlah resi terkirim &amp; retur yang di-scan per admin, serta fee/komisi Host &amp; Affiliate.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="month"
              value={month}
              onChange={(e) => setMonth(e.target.value)}
              className="px-3 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold bg-white"
            />
            <button
              type="button"
              onClick={() => loadPayroll(month)}
              disabled={loading}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
              Refresh
            </button>
            <button
              type="button"
              onClick={handleExportExcel}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700"
            >
              <Download className="w-3.5 h-3.5" />
              Export Excel
            </button>
          </div>
        </div>

        {isOwner && (
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3 pt-2 border-t border-slate-100 text-xs">
            <label className="block">
              <span className="font-semibold text-slate-600">Tarif Harian / Kehadiran (Rp)</span>
              <input
                type="number"
                min={0}
                value={dailyRate}
                onChange={(e) => setDailyRate(Math.max(0, Number(e.target.value)))}
                className="mt-1 w-full px-3 py-1.5 rounded-xl border border-slate-200 font-bold"
              />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-600">Bonus / Resi Di-Scan (Rp)</span>
              <input
                type="number"
                min={0}
                value={bonusPerResi}
                onChange={(e) => setBonusPerResi(Math.max(0, Number(e.target.value)))}
                className="mt-1 w-full px-3 py-1.5 rounded-xl border border-slate-200 font-bold"
              />
            </label>
            <label className="block">
              <span className="font-semibold text-slate-600">Potongan / Terlambat (Rp)</span>
              <input
                type="number"
                min={0}
                value={lateDeduction}
                onChange={(e) => setLateDeduction(Math.max(0, Number(e.target.value)))}
                className="mt-1 w-full px-3 py-1.5 rounded-xl border border-slate-200 font-bold"
              />
            </label>
          </div>
        )}
      </div>

      {/* KPI Ringkas */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
          <div className="text-[11px] font-semibold text-slate-500 flex items-center gap-1">
            <Users className="w-3.5 h-3.5 text-indigo-600" />
            Anggota Tim Aktif
          </div>
          <div className="text-2xl font-bold text-slate-900 mt-1">{employees.length}</div>
        </div>
        <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
          <div className="text-[11px] font-semibold text-slate-500">Total Resi Di-Scan ({month})</div>
          <div className="text-2xl font-bold text-indigo-700 mt-1">
            {totalScans.toLocaleString('id-ID')}
          </div>
        </div>
        {isOwner && (
          <>
            <div className="bg-white rounded-2xl p-4 border border-emerald-200 shadow-xs">
              <div className="text-[11px] font-semibold text-emerald-700 flex items-center gap-1">
                <Wallet className="w-3.5 h-3.5" />
                Est. Payroll Staf
              </div>
              <div className="text-xl font-bold text-emerald-700 mt-1">
                {formatRupiah(totalStaffPayroll)}
              </div>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-amber-200 shadow-xs">
              <div className="text-[11px] font-semibold text-amber-800">
                Payout Host &amp; Affiliate
              </div>
              <div className="text-xl font-bold text-slate-900 mt-1">
                {formatRupiah(totalHostPayout)}
              </div>
              <div className="text-[11px] text-rose-700 font-semibold">
                Belum dibayar: {formatRupiah(totalHostUnpaid)}
              </div>
            </div>
          </>
        )}
      </div>

      {/* Tabel Produktivitas & Estimasi Payroll Staf */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
          Produktivitas &amp; Kehadiran Tim ({month})
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th className="px-4 py-3">Nama &amp; Role</th>
                <th className="px-4 py-3 text-center">Hadir</th>
                <th className="px-4 py-3 text-center">Telat</th>
                <th className="px-4 py-3 text-center">Izin / Sakit</th>
                <th className="px-4 py-3 text-right">Resi Di-Scan</th>
                <th className="px-4 py-3 text-right">Retur Diterima</th>
                {isOwner && (
                  <>
                    <th className="px-4 py-3 text-right">Est. Take-Home</th>
                    <th className="px-4 py-3 text-right">Slip</th>
                  </>
                )}
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {loading ? (
                <tr>
                  <td colSpan={isOwner ? 8 : 6} className="px-4 py-8 text-center text-xs text-slate-400">
                    Menghitung rekap absensi &amp; scan resi...
                  </td>
                </tr>
              ) : employees.length === 0 ? (
                <tr>
                  <td colSpan={isOwner ? 8 : 6} className="px-4 py-8 text-center text-xs text-slate-400">
                    Belum ada data aktivitas tim di bulan {month}.
                  </td>
                </tr>
              ) : (
                employees.map((e) => {
                  const pay = calcTakeHome(e);
                  return (
                    <tr key={e.employee_name} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{e.employee_name}</div>
                        <div className="text-[11px] text-slate-500">
                          {e.role} {e.username ? `• @${e.username}` : ''}
                        </div>
                      </td>
                      <td className="px-4 py-3 text-center font-bold text-emerald-700">
                        {e.hadir_days} hr
                      </td>
                      <td className="px-4 py-3 text-center font-bold text-amber-700">
                        {e.terlambat_days}×
                      </td>
                      <td className="px-4 py-3 text-center text-xs text-slate-600">
                        {e.izin_days} / {e.sakit_days}
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-indigo-700">
                        {e.scanned_shipments_count.toLocaleString('id-ID')}
                      </td>
                      <td className="px-4 py-3 text-right font-semibold text-slate-700">
                        {e.scanned_returns_count.toLocaleString('id-ID')}
                      </td>
                      {isOwner && (
                        <>
                          <td className="px-4 py-3 text-right whitespace-nowrap">
                            <div className="font-bold text-emerald-700">
                              {formatRupiah(pay.total)}
                            </div>
                            <div className="text-[10px] text-slate-500">
                              Pokok {formatRupiah(pay.base)} + Bonus {formatRupiah(pay.bonus)}
                            </div>
                          </td>
                          <td className="px-4 py-3 text-right">
                            <button
                              type="button"
                              onClick={() => handlePrintSlip(e)}
                              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                            >
                              <Printer className="w-3.5 h-3.5" />
                              Slip
                            </button>
                          </td>
                        </>
                      )}
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </div>

      {/* Tabel Payout Host Live & Affiliate (Khusus Owner) */}
      {isOwner && hosts.length > 0 && (
        <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 font-bold text-sm text-slate-900">
            Rekap Fee &amp; Komisi Host Live / Affiliate ({month})
          </div>
          <div className="overflow-x-auto">
            <table className="w-full text-sm text-left">
              <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                <tr>
                  <th className="px-4 py-3">Nama &amp; Peran</th>
                  <th className="px-4 py-3 text-right">Sesi / Jam</th>
                  <th className="px-4 py-3 text-right">Omzet Dihasilkan</th>
                  <th className="px-4 py-3 text-right">Fee + Komisi</th>
                  <th className="px-4 py-3 text-right">Sisa Belum Bayar</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {hosts.map((h) => (
                  <tr key={`${h.name}-${h.role}`} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-semibold text-slate-900">{h.name}</div>
                      <div className="text-[11px] text-slate-500">
                        {h.role === 'host_live' ? 'Host Live' : 'Affiliate'}{' '}
                        {h.handle ? `• ${h.handle}` : ''}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right text-xs text-slate-700">
                      {h.sessions_count} sesi • {h.total_hours} jam
                    </td>
                    <td className="px-4 py-3 text-right font-semibold text-slate-800">
                      {formatRupiah(h.total_sales)}
                    </td>
                    <td className="px-4 py-3 text-right font-bold text-emerald-700">
                      {formatRupiah(h.total_payout)}
                    </td>
                    <td className="px-4 py-3 text-right font-bold text-rose-700">
                      {h.unpaid_amount > 0 ? formatRupiah(h.unpaid_amount) : 'Lunas'}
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
