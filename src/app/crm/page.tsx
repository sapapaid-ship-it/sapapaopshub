'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Users,
  Crown,
  ShieldAlert,
  MessageSquareText,
  Ticket,
  Copy,
  Check,
  Plus,
  Trash2,
  Download,
  RefreshCw,
  AlertTriangle,
} from 'lucide-react';
import TablePagination from '@/components/TablePagination';
import { formatRupiah } from '@/lib/format';
import {
  getClientCache,
  getClientCacheAgeMs,
  invalidateClientCache,
  setClientCache,
} from '@/lib/client-cache';

interface CustomerItem {
  customer_key: string;
  customer_name: string;
  phone: string | null;
  channels: string[];
  total_orders: number;
  completed_orders?: number;
  cancelled_orders?: number;
  cod_orders?: number;
  total_spent: number;
  total_returns: number;
  rts_count?: number;
  unscanned_returns?: number;
  refund_total?: number;
  return_cancel_rate_pct?: number;
  risk_level?: 'blacklisted' | 'high' | 'medium' | 'loyal' | 'normal';
  risk_label?: string;
  recent_return_reasons?: string[];
  last_order_date: string | null;
  is_vip: boolean;
  is_cod_blacklist: boolean;
  blacklist_reason: string | null;
  tags: string[];
  notes: string | null;
}

interface QuickReplyItem {
  id: string;
  title: string;
  category: string;
  shortcut: string | null;
  channel_scope: string;
  body: string;
}

interface CsTicketItem {
  id: string;
  ticket_no: string;
  channel: string;
  store_name: string | null;
  customer_name: string;
  order_no: string | null;
  tracking_no: string | null;
  issue_type: string;
  priority: 'low' | 'normal' | 'high' | 'urgent';
  status: 'open' | 'in_progress' | 'waiting_courier' | 'resolved' | 'closed';
  claim_amount: number;
  video_proof_ref: string | null;
  summary: string;
  resolution_note: string | null;
  created_at: string;
}

const TICKET_STATUS_LABEL: Record<string, string> = {
  open: 'Open',
  in_progress: 'Diproses CS',
  waiting_courier: 'Menunggu Kurir',
  resolved: 'Selesai',
  closed: 'Ditutup',
};

export default function CrmPage() {
  const [tab, setTab] = useState<'customers' | 'quick_replies' | 'tickets'>('customers');
  const [loading, setLoading] = useState(true);
  const [migrationRequired, setMigrationRequired] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  const [customers, setCustomers] = useState<CustomerItem[]>([]);
  const [totalFilteredCustomers, setTotalFilteredCustomers] = useState(0);
  const [canSeeFinance, setCanSeeFinance] = useState(false);
  const [summary, setSummary] = useState({
    total_customers: 0,
    repeat_buyers: 0,
    vip_count: 0,
    blacklist_count: 0,
    high_return_risk: 0,
    medium_return_risk: 0,
  });
  const [custFilter, setCustFilter] = useState<
    'all' | 'return_risk' | 'repeat' | 'vip' | 'blacklist'
  >('all');
  const [custSearch, setCustSearch] = useState('');
  const [debouncedSearch, setDebouncedSearch] = useState('');
  const [custPage, setCustPage] = useState(1);
  const [custPageSize, setCustPageSize] = useState(50);
  const [blacklistModal, setBlacklistModal] = useState<{
    cust: CustomerItem;
    reason: string;
  } | null>(null);

  // Quick Reply & Live Variable Preview
  const [quickReplies, setQuickReplies] = useState<QuickReplyItem[]>([]);
  const [qrVars, setQrVars] = useState({ nama_pembeli: 'Kak', no_resi: '', kurir: 'J&T Express' });
  const [copiedQrId, setCopiedQrId] = useState<string | null>(null);
  const [showQrForm, setShowQrForm] = useState(false);
  const [qrForm, setQrForm] = useState({
    title: '',
    category: 'Tanya Stok',
    shortcut: '',
    body: '',
  });

  // CS Tickets
  const [tickets, setTickets] = useState<CsTicketItem[]>([]);
  const [ticketStatusFilter, setTicketStatusFilter] = useState('all');
  const [showTicketForm, setShowTicketForm] = useState(false);
  const [ticketForm, setTicketForm] = useState({
    channel: 'shopee',
    store_name: '',
    customer_name: '',
    order_no: '',
    tracking_no: '',
    issue_type: 'komplain_produk',
    priority: 'normal',
    claim_amount: '',
    video_proof_ref: '',
    summary: '',
  });

  // Manual Blacklist Modal
  const [showManualCust, setShowManualCust] = useState(false);
  const [manualCust, setManualCust] = useState({
    customer_name: '',
    phone: '',
    is_vip: false,
    is_cod_blacklist: true,
    blacklist_reason: '',
    notes: '',
  });

  useEffect(() => {
    const t = setTimeout(() => {
      setDebouncedSearch(custSearch);
      setCustPage(1);
    }, 260);
    return () => clearTimeout(t);
  }, [custSearch]);

  const loadCustomers = useCallback(
    async (forceFresh = false) => {
      const qs = new URLSearchParams({
        filter: custFilter,
        q: debouncedSearch,
        page: String(custPage),
        limit: String(custPageSize > 0 ? custPageSize : 200),
      }).toString();
      const cacheKey = `crm:customers:${qs}`;

      const applyCust = (custRes: Record<string, unknown>) => {
        if (custRes.migration_required) setMigrationRequired(true);
        if (custRes.ok) {
          const list = (custRes.customers as CustomerItem[]) ?? [];
          setCustomers(list);
          setTotalFilteredCustomers(Number(custRes.total_filtered ?? list.length));
          setCanSeeFinance(Boolean(custRes.can_see_finance));
          setSummary(
            (custRes.summary as typeof summary) ?? {
              total_customers: 0,
              repeat_buyers: 0,
              vip_count: 0,
              blacklist_count: 0,
              high_return_risk: 0,
              medium_return_risk: 0,
            }
          );
        }
      };

      if (!forceFresh) {
        const cached = getClientCache<Record<string, unknown>>(cacheKey, 120_000);
        if (cached && cached.ok) {
          applyCust(cached);
          setLoading(false);
          if (getClientCacheAgeMs(cacheKey) < 30_000) return;
        }
      }

      setLoading(true);
      try {
        const custRes = await fetch(`/api/crm/customers?${qs}`, { cache: 'no-store' }).then((r) =>
          r.json()
        );
        if (custRes?.ok) setClientCache(cacheKey, custRes);
        applyCust(custRes);
      } finally {
        setLoading(false);
      }
    },
    [custFilter, debouncedSearch, custPage, custPageSize]
  );

  const loadCs = useCallback(async () => {
    try {
      const csRes = await fetch('/api/crm/cs', { cache: 'no-store' }).then((r) => r.json());
      if (csRes.migration_required) setMigrationRequired(true);
      if (csRes.ok) {
        setQuickReplies(csRes.quick_replies ?? []);
        setTickets(csRes.tickets ?? []);
      }
    } catch {
      // ignore
    }
  }, []);

  const loadAll = useCallback(async () => {
    invalidateClientCache('crm:customers:');
    await Promise.all([loadCustomers(true), loadCs()]);
  }, [loadCustomers, loadCs]);

  useEffect(() => {
    loadCustomers();
  }, [loadCustomers]);

  useEffect(() => {
    loadCs();
  }, [loadCs]);

  async function submitCustomerFlag(
    cust: CustomerItem,
    field: 'is_vip' | 'is_cod_blacklist',
    nextVal: boolean,
    reason?: string
  ) {
    const res = await fetch('/api/crm/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        customer_name: cust.customer_name,
        phone: cust.phone,
        channels: cust.channels,
        is_vip: field === 'is_vip' ? nextVal : cust.is_vip,
        is_cod_blacklist: field === 'is_cod_blacklist' ? nextVal : cust.is_cod_blacklist,
        blacklist_reason:
          field === 'is_cod_blacklist' && nextVal
            ? reason || 'Sering menolak paket COD / retur fiktif'
            : cust.blacklist_reason,
        notes: cust.notes,
      }),
    });
    const json = await res.json();
    if (!json.ok) {
      setFeedback({ type: 'error', text: json.error || 'Gagal memperbarui status pelanggan.' });
    } else {
      setFeedback({
        type: 'success',
        text: `Status "${cust.customer_name}" diperbarui.`,
      });
      invalidateClientCache('crm:customers:');
      await loadCustomers(true);
    }
  }

  function toggleCustomerFlag(
    cust: CustomerItem,
    field: 'is_vip' | 'is_cod_blacklist'
  ) {
    const nextVal = !cust[field];
    if (field === 'is_cod_blacklist' && nextVal) {
      setBlacklistModal({
        cust,
        reason: cust.blacklist_reason || 'Sering menolak paket COD / retur fiktif',
      });
      return;
    }
    void submitCustomerFlag(cust, field, nextVal);
  }

  async function handleSaveManualCustomer(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/crm/customers', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(manualCust),
    });
    const json = await res.json();
    if (!json.ok) {
      setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan profil.' });
    } else {
      setFeedback({ type: 'success', text: `Profil "${manualCust.customer_name}" disimpan.` });
      setShowManualCust(false);
      setManualCust({
        customer_name: '',
        phone: '',
        is_vip: false,
        is_cod_blacklist: true,
        blacklist_reason: '',
        notes: '',
      });
      await loadAll();
    }
  }

  function renderQuickReplyBody(template: string): string {
    return template
      .replace(/\{nama_pembeli\}/gi, qrVars.nama_pembeli || 'Kak')
      .replace(/\{no_resi\}/gi, qrVars.no_resi || '[NO_RESI]')
      .replace(/\{kurir\}/gi, qrVars.kurir || '[KURIR]');
  }

  function copyQuickReply(qr: QuickReplyItem) {
    navigator.clipboard.writeText(renderQuickReplyBody(qr.body));
    setCopiedQrId(qr.id);
    setTimeout(() => setCopiedQrId(null), 1800);
  }

  async function handleSaveQr(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/crm/cs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ kind: 'quick_reply', ...qrForm }),
    });
    const json = await res.json();
    if (!json.ok) {
      setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan template.' });
    } else {
      setFeedback({ type: 'success', text: 'Template balas cepat ditambahkan.' });
      setShowQrForm(false);
      setQrForm({ title: '', category: 'Tanya Stok', shortcut: '', body: '' });
      await loadAll();
    }
  }

  async function handleDeleteQr(id: string) {
    if (id.startsWith('starter-')) return;
    const res = await fetch(`/api/crm/cs?kind=quick_reply&id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    const json = await res.json();
    if (json.ok) {
      setQuickReplies((prev) => prev.filter((q) => q.id !== id));
    }
  }

  async function handleCreateTicket(e: React.FormEvent) {
    e.preventDefault();
    const res = await fetch('/api/crm/cs', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        kind: 'ticket',
        ...ticketForm,
        claim_amount: Number(ticketForm.claim_amount || 0),
      }),
    });
    const json = await res.json();
    if (!json.ok) {
      setFeedback({ type: 'error', text: json.error || 'Gagal membuat tiket CS.' });
    } else {
      setFeedback({ type: 'success', text: `Tiket ${json.ticket?.ticket_no || ''} berhasil dibuat.` });
      setShowTicketForm(false);
      setTicketForm({
        channel: 'shopee',
        store_name: '',
        customer_name: '',
        order_no: '',
        tracking_no: '',
        issue_type: 'komplain_produk',
        priority: 'normal',
        claim_amount: '',
        video_proof_ref: '',
        summary: '',
      });
      await loadAll();
    }
  }

  async function handleUpdateTicketStatus(id: string, status: string) {
    const res = await fetch('/api/crm/cs', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, status }),
    });
    const json = await res.json();
    if (json.ok) {
      setTickets((prev) =>
        prev.map((t) => (t.id === id ? { ...t, status: status as CsTicketItem['status'] } : t))
      );
    }
  }

  // Filter & pagination sudah dikerjakan server-side di /api/crm/customers (hemat 5MB -> ~30KB!)
  const filteredCustomers = customers;
  const pagedCustomers = customers;

  const filteredTickets = useMemo(() => {
    if (ticketStatusFilter === 'all') return tickets;
    return tickets.filter((t) => t.status === ticketStatusFilter);
  }, [tickets, ticketStatusFilter]);

  function exportCustomersCsv() {
    const header = ['Nama Pelanggan', 'HP', 'Channel', 'Total Order', 'Total Belanja', 'Total Retur', 'VIP', 'Blacklist COD', 'Alasan'];
    const lines = [
      header.join(','),
      ...filteredCustomers.map((c) =>
        [
          `"${c.customer_name.replace(/"/g, '""')}"`,
          `"${c.phone || ''}"`,
          `"${c.channels.join(';')}"`,
          c.total_orders,
          c.total_spent,
          c.total_returns,
          c.is_vip ? 'YA' : 'TIDAK',
          c.is_cod_blacklist ? 'YA' : 'TIDAK',
          `"${(c.blacklist_reason || '').replace(/"/g, '""')}"`,
        ].join(',')
      ),
    ];
    const blob = new Blob([lines.join('\n')], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `crm_pelanggan_sapapa_${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold tracking-tight text-[#141413]">
            CRM Pelanggan, Blacklist COD &amp; Pusat CS
          </h1>
          <p className="text-sm text-[#6B675E] mt-1">
            Analisis otomatis pembeli berulang (repeat buyer), penandaan VIP &amp; Blacklist COD terhubung ke meja packing, template balas cepat, serta pelacakan klaim komplain.
          </p>
        </div>
        <button
          type="button"
          onClick={loadAll}
          className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
        >
          <RefreshCw className="w-3.5 h-3.5" />
          Muat Ulang
        </button>
      </div>

      {migrationRequired && (
        <div className="p-4 rounded-2xl bg-amber-50 border border-amber-200 flex items-start gap-2.5 text-xs text-amber-900">
          <AlertTriangle className="w-4 h-4 shrink-0 mt-0.5 text-amber-700" />
          <div>
            Data pelanggan tetap terbaca otomatis dari riwayat pesanan. Untuk menyimpan status <strong>VIP, Blacklist COD, Template CS, dan Tiket Komplain</strong> secara permanen, jalankan <code className="font-mono bg-amber-100 px-1 rounded">migration_omnichannel_v4.sql</code> di Supabase.
          </div>
        </div>
      )}

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border text-xs font-medium flex items-center justify-between ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          <span>{feedback.text}</span>
          <button type="button" onClick={() => setFeedback(null)} className="underline">
            Tutup
          </button>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-5 gap-3.5">
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <p className="text-[11px] font-bold uppercase text-slate-500">Total Pelanggan</p>
          <p className="mt-1 text-2xl font-black tabular-nums text-slate-900">
            {summary.total_customers}
          </p>
        </div>
        <div
          onClick={() => {
            setCustFilter('return_risk');
            setCustPage(1);
          }}
          className="bg-rose-50/70 rounded-2xl border border-rose-200 p-4 shadow-xs cursor-pointer hover:border-rose-400 transition-colors"
          title="Klik untuk melihat pembeli yang pernah / sering retur & batal"
        >
          <p className="text-[11px] font-bold uppercase text-rose-800 flex items-center gap-1">
            <AlertTriangle className="w-3.5 h-3.5" />
            Indikasi Sering Retur
          </p>
          <p className="mt-1 text-2xl font-black tabular-nums text-rose-700">
            {summary.high_return_risk}{' '}
            <span className="text-xs font-bold text-amber-700">
              (+{summary.medium_return_risk} waspada)
            </span>
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <p className="text-[11px] font-bold uppercase text-slate-500">Repeat Buyer (&ge;2×)</p>
          <p className="mt-1 text-2xl font-black tabular-nums text-emerald-700">
            {summary.repeat_buyers}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <p className="text-[11px] font-bold uppercase text-slate-500">Pelanggan VIP</p>
          <p className="mt-1 text-2xl font-black tabular-nums text-amber-700">
            {summary.vip_count}
          </p>
        </div>
        <div className="bg-white rounded-2xl border border-slate-200 p-4 shadow-xs">
          <p className="text-[11px] font-bold uppercase text-slate-500">Blacklist COD</p>
          <p className="mt-1 text-2xl font-black tabular-nums text-rose-700">
            {summary.blacklist_count}
          </p>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap items-center gap-2 border-b border-[#E6E3DC] pb-3">
        {[
          { id: 'customers', label: `Database Pelanggan (${customers.length})`, icon: Users },
          { id: 'quick_replies', label: `Template Balas Cepat CS (${quickReplies.length})`, icon: MessageSquareText },
          { id: 'tickets', label: `Tiket Komplain & Klaim (${tickets.length})`, icon: Ticket },
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.id;
          return (
            <button
              key={t.id}
              type="button"
              onClick={() => setTab(t.id as typeof tab)}
              className={`inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-semibold transition-colors ${
                active
                  ? 'bg-[#141413] text-white'
                  : 'bg-white border border-[#E6E3DC] text-[#524F48] hover:bg-[#F4F2ED]'
              }`}
            >
              <Icon className="w-3.5 h-3.5" />
              {t.label}
            </button>
          );
        })}
      </div>

      {/* TAB 1: CUSTOMERS & BLACKLIST COD */}
      {tab === 'customers' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={custSearch}
                onChange={(e) => {
                  setCustSearch(e.target.value);
                  setCustPage(1);
                }}
                placeholder="Cari nama pembeli / no HP..."
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs w-60"
              />
              {[
                { id: 'all', label: 'Semua' },
                {
                  id: 'return_risk',
                  label: `Indikasi Retur/Batal (${summary.high_return_risk + summary.medium_return_risk})`,
                },
                { id: 'repeat', label: 'Repeat Buyer' },
                { id: 'vip', label: 'VIP' },
                { id: 'blacklist', label: 'Blacklist COD' },
              ].map((f) => (
                <button
                  key={f.id}
                  type="button"
                  onClick={() => {
                    setCustFilter(f.id as typeof custFilter);
                    setCustPage(1);
                  }}
                  className={`px-3 py-1.5 rounded-xl text-xs font-semibold border transition-colors ${
                    custFilter === f.id
                      ? f.id === 'return_risk'
                        ? 'bg-rose-600 text-white border-rose-600'
                        : 'bg-indigo-600 text-white border-indigo-600'
                      : f.id === 'return_risk'
                        ? 'bg-rose-50 text-rose-700 border-rose-200 hover:bg-rose-100'
                        : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
                  }`}
                >
                  {f.label}
                </button>
              ))}
            </div>

            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={exportCustomersCsv}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold text-[#141413] hover:bg-[#F4F2ED]"
              >
                <Download className="w-3.5 h-3.5" /> Export CSV
              </button>
              <button
                type="button"
                onClick={() => setShowManualCust(!showManualCust)}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800"
              >
                <Plus className="w-3.5 h-3.5" /> Tambah Blacklist / VIP
              </button>
            </div>
          </div>

          {showManualCust && (
            <form
              onSubmit={handleSaveManualCustomer}
              className="bg-white border border-[#141413] rounded-2xl p-4 space-y-3"
            >
              <h3 className="text-xs font-bold uppercase text-[#141413]">
                Tambah / Tandai Profil Pelanggan Manual
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  required
                  value={manualCust.customer_name}
                  onChange={(e) => setManualCust({ ...manualCust, customer_name: e.target.value })}
                  placeholder="Nama Pembeli / Username *"
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
                />
                <input
                  value={manualCust.phone}
                  onChange={(e) => setManualCust({ ...manualCust, phone: e.target.value })}
                  placeholder="No. HP / WhatsApp (opsional)"
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
                />
                <input
                  value={manualCust.blacklist_reason}
                  onChange={(e) => setManualCust({ ...manualCust, blacklist_reason: e.target.value })}
                  placeholder="Alasan Blacklist COD / Catatan"
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
                />
              </div>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-4 text-xs">
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={manualCust.is_cod_blacklist}
                      onChange={(e) =>
                        setManualCust({ ...manualCust, is_cod_blacklist: e.target.checked })
                      }
                    />
                    Tandai Blacklist COD (Alarm di Meja Packing)
                  </label>
                  <label className="inline-flex items-center gap-1.5 cursor-pointer">
                    <input
                      type="checkbox"
                      checked={manualCust.is_vip}
                      onChange={(e) => setManualCust({ ...manualCust, is_vip: e.target.checked })}
                    />
                    Tandai Pelanggan VIP
                  </label>
                </div>
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold"
                >
                  Simpan Profil
                </button>
              </div>
            </form>
          )}

          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[11px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-3 px-4">Pelanggan</th>
                    <th className="py-3 px-3">Channel</th>
                    <th className="py-3 px-3 text-right">Order</th>
                    {canSeeFinance && <th className="py-3 px-3 text-right">Total Belanja</th>}
                    <th className="py-3 px-3 text-right">Retur / Batal</th>
                    <th className="py-3 px-3">Indikasi Risiko &amp; Status</th>
                    <th className="py-3 px-4 text-right">Tindakan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC] text-xs">
                  {loading ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-[#6B675E]">
                        Mengagregasi database pelanggan...
                      </td>
                    </tr>
                  ) : pagedCustomers.length === 0 ? (
                    <tr>
                      <td colSpan={7} className="py-8 text-center text-[#6B675E]">
                        Tidak ada pelanggan cocok dengan filter ini.
                      </td>
                    </tr>
                  ) : (
                    pagedCustomers.map((c) => (
                      <tr key={c.customer_key} className="hover:bg-[#FAF9F7]">
                        <td className="py-3 px-4">
                          <p className="font-bold text-[#141413]">{c.customer_name}</p>
                          <p className="text-[11px] text-[#6B675E]">
                            {c.phone || 'Tanpa HP'} {c.last_order_date ? `· Terakhir ${c.last_order_date}` : ''}
                          </p>
                          {c.blacklist_reason && (
                            <p className="text-[11px] text-rose-700 mt-0.5">
                              Alasan: {c.blacklist_reason}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3 uppercase text-[11px] font-semibold text-[#524F48]">
                          {c.channels.join(', ') || '-'}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-bold">
                          {c.total_orders}×
                        </td>
                        {canSeeFinance && (
                          <td className="py-3 px-3 text-right font-mono tabular-nums">
                            {formatRupiah(c.total_spent)}
                          </td>
                        )}
                        <td className="py-3 px-3 text-right font-mono tabular-nums">
                          <span
                            className={`font-bold block ${
                              c.total_returns > 0 ? 'text-rose-700' : 'text-slate-500'
                            }`}
                          >
                            {c.total_returns} Retur
                            {(c.cancelled_orders || 0) > 0 ? ` · ${c.cancelled_orders} Batal` : ''}
                          </span>
                          {(c.return_cancel_rate_pct || 0) > 0 && (
                            <span className="text-[10px] font-bold text-rose-600">
                              Rasio {c.return_cancel_rate_pct}%
                            </span>
                          )}
                        </td>
                        <td className="py-3 px-3 space-y-1">
                          <div className="flex flex-wrap gap-1">
                            {c.is_cod_blacklist && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-600 text-white text-[10px] font-bold">
                                <ShieldAlert className="w-3 h-3" /> Blacklist COD
                              </span>
                            )}
                            {!c.is_cod_blacklist && c.risk_level === 'high' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-rose-100 text-rose-800 border border-rose-300 text-[10px] font-bold">
                                <AlertTriangle className="w-3 h-3" /> {c.risk_label || 'Risiko Tinggi'}
                              </span>
                            )}
                            {!c.is_cod_blacklist && c.risk_level === 'medium' && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 border border-amber-300 text-[10px] font-bold">
                                <AlertTriangle className="w-3 h-3" /> {c.risk_label || 'Waspada Retur'}
                              </span>
                            )}
                            {c.is_vip && (
                              <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-amber-100 text-amber-800 text-[10px] font-bold">
                                <Crown className="w-3 h-3" /> VIP
                              </span>
                            )}
                            {!c.is_cod_blacklist &&
                              !c.is_vip &&
                              c.risk_level === 'loyal' && (
                                <span className="px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200 text-[10px] font-bold">
                                  {c.risk_label || 'Repeat Loyal'}
                                </span>
                              )}
                          </div>
                          {c.recent_return_reasons && c.recent_return_reasons.length > 0 && (
                            <p className="text-[10.5px] text-rose-700 line-clamp-1">
                              Alasan: {c.recent_return_reasons.join('; ')}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-4 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => toggleCustomerFlag(c, 'is_vip')}
                            className={`px-2 py-1 rounded-lg text-[11px] font-semibold border ${
                              c.is_vip
                                ? 'bg-amber-50 border-amber-300 text-amber-800'
                                : 'bg-white border-[#E6E3DC] text-[#524F48] hover:border-[#141413]'
                            }`}
                          >
                            {c.is_vip ? 'Hapus VIP' : 'VIP'}
                          </button>
                          <button
                            type="button"
                            onClick={() => toggleCustomerFlag(c, 'is_cod_blacklist')}
                            className={`px-2 py-1 rounded-lg text-[11px] font-semibold border ${
                              c.is_cod_blacklist
                                ? 'bg-rose-600 border-rose-600 text-white'
                                : 'bg-white border-rose-200 text-rose-700 hover:bg-rose-50'
                            }`}
                          >
                            {c.is_cod_blacklist ? 'Buka Blacklist' : 'Blacklist COD'}
                          </button>
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
            {totalFilteredCustomers > 0 && (
              <TablePagination
                page={custPage}
                pageSize={custPageSize}
                totalItems={totalFilteredCustomers}
                onPageChange={setCustPage}
                onPageSizeChange={(next) => {
                  setCustPageSize(next);
                  setCustPage(1);
                }}
                itemLabel="pelanggan"
              />
            )}
          </div>
        </div>
      )}

      {/* TAB 2: QUICK REPLIES CS */}
      {tab === 'quick_replies' && (
        <div className="space-y-4">
          <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 space-y-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-bold text-[#141413]">
                Isi Variabel Otomatis (Langsung Terisi Saat Klik Salin):
              </p>
              <button
                type="button"
                onClick={() => setShowQrForm(!showQrForm)}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#141413] text-white text-xs font-semibold"
              >
                <Plus className="w-3.5 h-3.5" /> Tambah Template
              </button>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5">
              <input
                value={qrVars.nama_pembeli}
                onChange={(e) => setQrVars({ ...qrVars, nama_pembeli: e.target.value })}
                placeholder="{nama_pembeli}"
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
              />
              <input
                value={qrVars.no_resi}
                onChange={(e) => setQrVars({ ...qrVars, no_resi: e.target.value })}
                placeholder="{no_resi} (mis. JY2455...)"
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
              />
              <input
                value={qrVars.kurir}
                onChange={(e) => setQrVars({ ...qrVars, kurir: e.target.value })}
                placeholder="{kurir} (mis. SPX / J&T)"
                className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
              />
            </div>
          </div>

          {showQrForm && (
            <form
              onSubmit={handleSaveQr}
              className="bg-white border border-[#141413] rounded-2xl p-4 space-y-3"
            >
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <input
                  required
                  value={qrForm.title}
                  onChange={(e) => setQrForm({ ...qrForm, title: e.target.value })}
                  placeholder="Judul Template *"
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
                />
                <input
                  value={qrForm.category}
                  onChange={(e) => setQrForm({ ...qrForm, category: e.target.value })}
                  placeholder="Kategori (Tanya Stok / Retur / Promo)"
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
                />
                <input
                  value={qrForm.shortcut}
                  onChange={(e) => setQrForm({ ...qrForm, shortcut: e.target.value })}
                  placeholder="Shortcut (mis. /promo)"
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                />
              </div>
              <textarea
                required
                rows={3}
                value={qrForm.body}
                onChange={(e) => setQrForm({ ...qrForm, body: e.target.value })}
                placeholder="Isi balasan CS... Gunakan {nama_pembeli}, {no_resi}, {kurir} bila perlu."
                className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold"
                >
                  Simpan Template
                </button>
              </div>
            </form>
          )}

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {quickReplies.map((qr) => (
              <div
                key={qr.id}
                className="bg-white rounded-2xl border border-[#E6E3DC] p-4 flex flex-col justify-between gap-3"
              >
                <div className="space-y-1.5">
                  <div className="flex items-center justify-between gap-2">
                    <div className="flex items-center gap-2">
                      <span className="px-2 py-0.5 rounded-md bg-[#F4F2ED] text-[10px] font-bold text-[#524F48]">
                        {qr.category}
                      </span>
                      <h3 className="text-xs font-bold text-[#141413]">{qr.title}</h3>
                    </div>
                    {qr.shortcut && (
                      <span className="font-mono text-[10px] text-[#6B675E]">{qr.shortcut}</span>
                    )}
                  </div>
                  <p className="text-xs text-[#524F48] whitespace-pre-line bg-[#FAF9F7] border border-[#E6E3DC] rounded-xl p-3">
                    {renderQuickReplyBody(qr.body)}
                  </p>
                </div>

                <div className="flex items-center justify-between">
                  {!qr.id.startsWith('starter-') ? (
                    <button
                      type="button"
                      onClick={() => handleDeleteQr(qr.id)}
                      className="text-rose-600 hover:bg-rose-50 p-1.5 rounded-lg"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                    </button>
                  ) : (
                    <span className="text-[10px] text-[#6B675E]">Template bawaan</span>
                  )}
                  <button
                    type="button"
                    onClick={() => copyQuickReply(qr)}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800"
                  >
                    {copiedQrId === qr.id ? (
                      <>
                        <Check className="w-3.5 h-3.5 text-emerald-400" /> Tersalin!
                      </>
                    ) : (
                      <>
                        <Copy className="w-3.5 h-3.5" /> Salin Balasan
                      </>
                    )}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: CS COMPLAINT & COURIER CLAIM TICKETS */}
      {tab === 'tickets' && (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <select
              value={ticketStatusFilter}
              onChange={(e) => setTicketStatusFilter(e.target.value)}
              className="px-3 py-2 rounded-xl border border-[#E6E3DC] bg-white text-xs font-semibold"
            >
              <option value="all">Semua Status Tiket</option>
              <option value="open">Open</option>
              <option value="in_progress">Diproses CS</option>
              <option value="waiting_courier">Menunggu Kurir</option>
              <option value="resolved">Selesai</option>
            </select>
            <button
              type="button"
              onClick={() => setShowTicketForm(!showTicketForm)}
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold"
            >
              <Plus className="w-3.5 h-3.5" /> Buat Tiket Komplain / Klaim
            </button>
          </div>

          {showTicketForm && (
            <form
              onSubmit={handleCreateTicket}
              className="bg-white border border-[#141413] rounded-2xl p-4 space-y-3"
            >
              <h3 className="text-xs font-bold uppercase text-[#141413]">
                Buat Tiket Komplain Pembeli / Klaim Paket Hilang Kurir
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                <select
                  value={ticketForm.channel}
                  onChange={(e) => setTicketForm({ ...ticketForm, channel: e.target.value })}
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
                >
                  <option value="shopee">Shopee</option>
                  <option value="tiktok">TikTok Shop</option>
                  <option value="lazada">Lazada</option>
                  <option value="reseller">Reseller / WA</option>
                </select>
                <input
                  required
                  value={ticketForm.customer_name}
                  onChange={(e) => setTicketForm({ ...ticketForm, customer_name: e.target.value })}
                  placeholder="Nama Pembeli *"
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
                />
                <input
                  value={ticketForm.tracking_no}
                  onChange={(e) =>
                    setTicketForm({ ...ticketForm, tracking_no: e.target.value.toUpperCase() })
                  }
                  placeholder="Nomor Resi terkait"
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                />
                <select
                  value={ticketForm.issue_type}
                  onChange={(e) => setTicketForm({ ...ticketForm, issue_type: e.target.value })}
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs bg-white"
                >
                  <option value="komplain_produk">Komplain Produk / Salah Kirim</option>
                  <option value="paket_hilang">Klaim Paket Hilang Kurir</option>
                  <option value="paket_rusak">Paket Rusak / Basah di Ekspedisi</option>
                  <option value="banding_retur">Banding Retur Palsu (Video Packing)</option>
                </select>
                <input
                  type="number"
                  min={0}
                  value={ticketForm.claim_amount}
                  onChange={(e) => setTicketForm({ ...ticketForm, claim_amount: e.target.value })}
                  placeholder="Nominal Klaim (Rp)"
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                />
                <input
                  value={ticketForm.video_proof_ref}
                  onChange={(e) => setTicketForm({ ...ticketForm, video_proof_ref: e.target.value })}
                  placeholder="Nama File Video Packing / Link Drive"
                  className="px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs font-mono"
                />
              </div>
              <textarea
                required
                rows={2}
                value={ticketForm.summary}
                onChange={(e) => setTicketForm({ ...ticketForm, summary: e.target.value })}
                placeholder="Ringkasan komplain / kronologi klaim *"
                className="w-full px-3 py-2 rounded-xl border border-[#E6E3DC] text-xs"
              />
              <div className="flex justify-end">
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl bg-[#141413] text-white text-xs font-semibold"
                >
                  Simpan Tiket
                </button>
              </div>
            </form>
          )}

          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-left border-collapse">
                <thead>
                  <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[11px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-3 px-4">Tiket &amp; Tanggal</th>
                    <th className="py-3 px-3">Pembeli &amp; Resi</th>
                    <th className="py-3 px-3">Kronologi &amp; Bukti Video</th>
                    <th className="py-3 px-3 text-right">Klaim</th>
                    <th className="py-3 px-4">Status</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC] text-xs">
                  {filteredTickets.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="py-8 text-center text-[#6B675E]">
                        Belum ada tiket komplain atau klaim kurir.
                      </td>
                    </tr>
                  ) : (
                    filteredTickets.map((t) => (
                      <tr key={t.id} className="hover:bg-[#FAF9F7]">
                        <td className="py-3 px-4">
                          <p className="font-mono font-bold text-[#141413]">{t.ticket_no}</p>
                          <p className="text-[10px] text-[#6B675E]">
                            {new Date(t.created_at).toLocaleDateString('id-ID')} · {t.channel.toUpperCase()}
                          </p>
                        </td>
                        <td className="py-3 px-3">
                          <p className="font-semibold text-[#141413]">{t.customer_name}</p>
                          <p className="font-mono text-[11px] text-[#6B675E]">
                            {t.tracking_no || t.order_no || '-'}
                          </p>
                        </td>
                        <td className="py-3 px-3 max-w-md">
                          <p className="text-[#141413]">{t.summary}</p>
                          {t.video_proof_ref && (
                            <p className="text-[10px] font-mono text-emerald-700 mt-0.5">
                              Bukti: {t.video_proof_ref}
                            </p>
                          )}
                        </td>
                        <td className="py-3 px-3 text-right font-mono tabular-nums font-semibold">
                          {t.claim_amount > 0 ? formatRupiah(t.claim_amount) : '-'}
                        </td>
                        <td className="py-3 px-4">
                          <select
                            value={t.status}
                            onChange={(e) => handleUpdateTicketStatus(t.id, e.target.value)}
                            className="px-2.5 py-1.5 rounded-lg border border-[#E6E3DC] bg-white text-[11px] font-semibold"
                          >
                            {Object.entries(TICKET_STATUS_LABEL).map(([val, lbl]) => (
                              <option key={val} value={val}>
                                {lbl}
                              </option>
                            ))}
                          </select>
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
      {/* Modal Blacklist COD Profesional (Menggantikan window.prompt) */}
      {blacklistModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              await submitCustomerFlag(
                blacklistModal.cust,
                'is_cod_blacklist',
                true,
                blacklistModal.reason.trim()
              );
              setBlacklistModal(null);
            }}
            className="bg-white rounded-2xl border border-[#DDD7CB] shadow-xl max-w-md w-full p-5 space-y-4"
          >
            <div className="flex items-start gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-rose-50 border border-rose-200 flex items-center justify-center text-rose-700 shrink-0">
                <ShieldAlert className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-[#141413]">Tandai Blacklist COD</h3>
                <p className="text-xs text-[#6B675E] mt-0.5">
                  Pembeli <strong>{blacklistModal.cust.customer_name}</strong> akan memicu alarm di Daftar Pesanan &amp; Meja Packing.
                </p>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#3F3C37] mb-1.5">
                Alasan Blacklist COD
              </label>
              <input
                type="text"
                required
                autoFocus
                value={blacklistModal.reason}
                onChange={(e) =>
                  setBlacklistModal((prev) => (prev ? { ...prev, reason: e.target.value } : null))
                }
                placeholder="Mis. Tolak paket COD 2x / retur fiktif"
                className="w-full px-3 py-2 rounded-xl border border-[#DDD7CB] bg-[#FAF9F6] text-xs focus:bg-white focus:border-[#141413] focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#EFECE4]">
              <button
                type="button"
                onClick={() => setBlacklistModal(null)}
                className="px-3.5 py-2 rounded-xl border border-[#DDD7CB] text-xs font-semibold text-[#524F48] hover:bg-[#F4F1EA]"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl bg-rose-600 hover:bg-rose-700 text-white text-xs font-semibold"
              >
                Simpan Blacklist COD
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
