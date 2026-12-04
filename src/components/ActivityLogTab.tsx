'use client';

import { useEffect, useState } from 'react';
import { Download, History, RefreshCw, Search } from 'lucide-react';
import { formatTanggalID } from '@/lib/format';
import TablePagination from '@/components/TablePagination';

interface ActivityLogRow {
  id: number;
  actor_username: string;
  actor_name: string;
  actor_role: string;
  module: string;
  action: string;
  target_id: string | null;
  summary: string;
  metadata?: Record<string, unknown>;
  created_at: string;
}

const MODULE_BADGE: Record<string, string> = {
  produk: 'bg-indigo-100 text-indigo-800',
  restock: 'bg-sky-100 text-sky-800',
  opname: 'bg-emerald-100 text-emerald-800',
  retur: 'bg-amber-100 text-amber-800',
  resi: 'bg-violet-100 text-violet-800',
  konveksi: 'bg-orange-100 text-orange-800',
  users: 'bg-rose-100 text-rose-800',
  roles: 'bg-pink-100 text-pink-800',
};

export default function ActivityLogTab() {
  const [logs, setLogs] = useState<ActivityLogRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [moduleFilter, setModuleFilter] = useState('all');
  const [search, setSearch] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(50);

  async function loadLogs(mod = moduleFilter) {
    setLoading(true);
    try {
      const qs = new URLSearchParams({ module: mod, limit: '250' }).toString();
      const res = await fetch(`/api/activity-logs?${qs}`, { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setLogs(json.logs ?? []);
      }
    } catch {
      // Abaikan error jaringan
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    loadLogs(moduleFilter);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [moduleFilter]);

  const filtered = logs.filter((l) => {
    const q = search.trim().toLowerCase();
    if (!q) return true;
    return (
      l.actor_name.toLowerCase().includes(q) ||
      l.actor_username.toLowerCase().includes(q) ||
      l.summary.toLowerCase().includes(q) ||
      (l.target_id ?? '').toLowerCase().includes(q) ||
      l.action.toLowerCase().includes(q)
    );
  });

  const paged =
    pageSize > 0
      ? filtered.slice(
          (Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize))) - 1) *
            pageSize,
          Math.min(page, Math.max(1, Math.ceil(filtered.length / pageSize))) * pageSize
        )
      : filtered;

  async function handleExportExcel() {
    const XLSX = await import('xlsx');
    const data = filtered.map((l) => ({
      Waktu: formatTanggalID(l.created_at),
      Nama: l.actor_name,
      Username: l.actor_username,
      Role: l.actor_role,
      Modul: l.module,
      Aksi: l.action,
      Target: l.target_id || '-',
      Ringkasan: l.summary,
    }));
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, 'Audit Log Aktivitas');
    XLSX.writeFile(
      wb,
      `SAPAPA-Audit-Log-${new Date().toISOString().slice(0, 10)}.xlsx`
    );
  }

  return (
    <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
      <div className="p-4 border-b border-slate-200 flex flex-col lg:flex-row lg:items-center justify-between gap-3">
        <div>
          <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
            <History className="w-4 h-4 text-indigo-600" />
            Audit Log Aktivitas Tim ({filtered.length})
          </h2>
          <p className="text-xs text-slate-500">
            Rekaman otomatis setiap perubahan penting: edit massal harga/HPP, stock opname, draft PO restock, validasi retur, serta ubah user &amp; role.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <select
            value={moduleFilter}
            onChange={(e) => {
              setModuleFilter(e.target.value);
              setPage(1);
            }}
            className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-xs font-semibold bg-white"
          >
            <option value="all">Semua Modul</option>
            <option value="produk">Produk &amp; Edit Massal</option>
            <option value="opname">Stock Opname</option>
            <option value="restock">Smart Restock / PO</option>
            <option value="retur">Retur &amp; Scan Kantor</option>
            <option value="users">Akun Tim</option>
            <option value="roles">Role &amp; Hak Akses</option>
          </select>
          <div className="relative w-52">
            <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => {
                setSearch(e.target.value);
                setPage(1);
              }}
              placeholder="Cari pelaku / ringkasan..."
              className="w-full pl-8 pr-3 py-1.5 rounded-xl border border-slate-200 text-xs"
            />
          </div>
          <button
            type="button"
            onClick={() => loadLogs(moduleFilter)}
            disabled={loading}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh
          </button>
          <button
            type="button"
            onClick={handleExportExcel}
            disabled={filtered.length === 0}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-xl text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <Download className="w-3.5 h-3.5" />
            Excel
          </button>
        </div>
      </div>

      <div className="overflow-x-auto">
        <table className="w-full text-sm text-left">
          <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
            <tr>
              <th className="px-4 py-3">Waktu</th>
              <th className="px-4 py-3">Pelaku</th>
              <th className="px-4 py-3">Modul &amp; Aksi</th>
              <th className="px-4 py-3">Ringkasan Aktivitas</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-slate-100">
            {loading ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-xs text-slate-400">
                  Memuat audit log aktivitas tim...
                </td>
              </tr>
            ) : paged.length === 0 ? (
              <tr>
                <td colSpan={4} className="px-4 py-10 text-center text-xs text-slate-400">
                  Belum ada log aktivitas tercatat. Setiap edit massal produk, stock opname, validasi retur, atau ubah role akan muncul di sini otomatis.
                </td>
              </tr>
            ) : (
              paged.map((l) => (
                <tr key={l.id} className="hover:bg-slate-50">
                  <td className="px-4 py-2.5 text-xs text-slate-500 whitespace-nowrap">
                    {formatTanggalID(l.created_at)}
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <div className="text-xs font-semibold text-slate-900">
                      {l.actor_name}
                    </div>
                    <div className="text-[10px] text-slate-500">
                      @{l.actor_username} • {l.actor_role}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 whitespace-nowrap">
                    <span
                      className={`px-2 py-0.5 rounded-full text-[10px] font-bold uppercase ${
                        MODULE_BADGE[l.module] || 'bg-slate-100 text-slate-700'
                      }`}
                    >
                      {l.module}
                    </span>
                    <div className="text-[11px] font-mono text-slate-500 mt-0.5">
                      {l.action}
                      {l.target_id ? ` • ${l.target_id}` : ''}
                    </div>
                  </td>
                  <td className="px-4 py-2.5 text-xs text-slate-800">{l.summary}</td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>
      <TablePagination
        totalItems={filtered.length}
        page={page}
        pageSize={pageSize}
        onPageChange={setPage}
        onPageSizeChange={setPageSize}
        itemLabel="log"
      />
    </div>
  );
}
