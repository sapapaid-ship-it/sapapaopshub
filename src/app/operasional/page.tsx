'use client';

import { useEffect, useState } from 'react';
import {
  ShoppingCart,
  RotateCcw,
  Users,
  Wallet,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import {
  CashflowRow,
  HostAffiliateRow,
  ReturnRow,
  ReturnStatus,
  UserRole,
} from '@/lib/types';

interface VariantOption {
  id: string;
  sku: string;
  color: string;
  size: string;
  harga_reseller: number;
  stock_qty: number;
  product_name: string;
}

type TabKey = 'reseller' | 'retur' | 'host' | 'keuangan';

export default function OperasionalPage() {
  const [tab, setTab] = useState<TabKey>('reseller');
  const [variants, setVariants] = useState<VariantOption[]>([]);
  const [returns, setReturns] = useState<ReturnRow[]>([]);
  const [hosts, setHosts] = useState<HostAffiliateRow[]>([]);
  const [cashflow, setCashflow] = useState<CashflowRow[]>([]);
  const [role, setRole] = useState<UserRole>('admin_cs');
  const [isDemo, setIsDemo] = useState(false);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'error'; text: string } | null>(null);

  // Reseller state
  const [resVariantId, setResVariantId] = useState('');
  const [resQty, setResQty] = useState('1');
  const [resName, setResName] = useState('');
  const [resPhone, setResPhone] = useState('');
  const [resNotes, setResNotes] = useState('');

  // Return state
  const [retOrderNo, setRetOrderNo] = useState('');
  const [retChannel, setRetChannel] = useState('shopee');
  const [retSku, setRetSku] = useState('');
  const [retQty, setRetQty] = useState('1');
  const [retReason, setRetReason] = useState('');

  // Host state (sederhana: jam streaming & jumlah konten diupload hari ini)
  const [hostName, setHostName] = useState('');
  const [hostHandle, setHostHandle] = useState('');
  const [hostHours, setHostHours] = useState('2');
  const [hostContentCount, setHostContentCount] = useState('3');
  const [hostNotes, setHostNotes] = useState('');

  // Cashflow state
  const [cfType, setCfType] = useState<'in' | 'out'>('in');
  const [cfCategory, setCfCategory] = useState('Pencairan Marketplace');
  const [cfChannel, setCfChannel] = useState('shopee');
  const [cfAmount, setCfAmount] = useState('');
  const [cfDesc, setCfDesc] = useState('');

  async function loadOps() {
    try {
      const res = await fetch('/api/operations', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setIsDemo(Boolean(json.is_demo));
        setRole(json.role ?? 'admin_cs');
        setVariants(json.variants ?? []);
        setReturns(json.returns ?? []);
        setHosts(json.hosts ?? []);
        setCashflow(json.cashflow ?? []);
        if (!resVariantId && json.variants?.length > 0) {
          setResVariantId(json.variants[0].id);
        }
      }
    } catch (err) {
      console.error(err);
    }
  }

  useEffect(() => {
    loadOps();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function submitAction(payload: Record<string, unknown>, onDone?: () => void) {
    setFeedback(null);
    const res = await fetch('/api/operations', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      onDone?.();
      loadOps();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan data.' });
    }
  }

  async function handleValidateReturn(returnId: string, status: ReturnStatus) {
    setFeedback(null);
    const res = await fetch('/api/operations', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ return_id: returnId, status }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      loadOps();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal memvalidasi retur.' });
    }
  }

  const totalCashIn = cashflow
    .filter((c) => c.flow_type === 'in')
    .reduce((s, c) => s + Number(c.amount), 0);
  const totalCashOut = cashflow
    .filter((c) => c.flow_type === 'out')
    .reduce((s, c) => s + Number(c.amount), 0);

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          Operasional: Reseller, Retur, Host & Keuangan
        </h1>
        <p className="text-sm text-slate-500">
          Input cepat order reseller, validasi paket retur, komisi host live, dan
          rekap kas masuk/keluar.{isDemo && ' (Mode Demo)'}
        </p>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        {[
          { key: 'reseller', label: 'Order Reseller', icon: ShoppingCart },
          ...(role === 'owner'
            ? [
                { key: 'retur', label: 'Retur Valid', icon: RotateCcw },
                { key: 'host', label: 'Data Host & Affiliate', icon: Users },
                { key: 'keuangan', label: 'Kas Masuk / Keluar', icon: Wallet },
              ]
            : []),
        ].map((t) => {
          const Icon = t.icon;
          const active = tab === t.key;
          return (
            <button
              key={t.key}
              onClick={() => {
                setTab(t.key as TabKey);
                setFeedback(null);
              }}
              className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
                active
                  ? 'bg-indigo-600 text-white shadow-xs'
                  : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
              }`}
            >
              <Icon className="w-4 h-4" />
              {t.label}
            </button>
          );
        })}
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center gap-2.5 text-sm ${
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

      {/* TAB 1: ORDER RESELLER */}
      {tab === 'reseller' && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            submitAction(
              {
                type: 'reseller_order',
                variant_id: resVariantId,
                qty: Number(resQty),
                customer_name: resName,
                customer_phone: resPhone,
                notes: resNotes,
              },
              () => {
                setResName('');
                setResPhone('');
                setResNotes('');
              }
            );
          }}
          className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-4 max-w-2xl"
        >
          <h2 className="text-base font-bold text-slate-900">
            Input Cepat Order Reseller (Auto Potong Stok)
          </h2>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Pilih Produk / SKU *
              </label>
              <select
                value={resVariantId}
                onChange={(e) => setResVariantId(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                {variants.map((v) => (
                  <option key={v.id} value={v.id}>
                    {v.sku} — {v.product_name} ({v.color}/{v.size}) • Stok:{' '}
                    {v.stock_qty} • {formatRupiah(v.harga_reseller)}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Jumlah (pcs) *
              </label>
              <input
                type="number"
                min={1}
                required
                value={resQty}
                onChange={(e) => setResQty(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nama Reseller *
              </label>
              <input
                required
                value={resName}
                onChange={(e) => setResName(e.target.value)}
                placeholder="Contoh: Ibu Rina (Bandung)"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                No. WhatsApp
              </label>
              <input
                value={resPhone}
                onChange={(e) => setResPhone(e.target.value)}
                placeholder="0812..."
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Catatan
              </label>
              <input
                value={resNotes}
                onChange={(e) => setResNotes(e.target.value)}
                placeholder="Transfer BCA / COD"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
          </div>
          <button
            type="submit"
            className="px-5 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
          >
            Simpan Order Reseller & Potong Stok
          </button>
        </form>
      )}

      {/* TAB 2: RETUR VALID */}
      {tab === 'retur' && (
        <div className="space-y-6">
          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitAction(
                {
                  type: 'create_return',
                  order_no: retOrderNo,
                  channel: retChannel,
                  sku: retSku,
                  qty: Number(retQty),
                  reason: retReason,
                },
                () => {
                  setRetOrderNo('');
                  setRetSku('');
                  setRetReason('');
                }
              );
            }}
            className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900">
              Catat Paket Retur Masuk
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
              <input
                required
                value={retOrderNo}
                onChange={(e) => setRetOrderNo(e.target.value)}
                placeholder="No. Pesanan"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <select
                value={retChannel}
                onChange={(e) => setRetChannel(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                <option value="shopee">Shopee</option>
                <option value="tiktok">TikTok Shop</option>
                <option value="lazada">Lazada</option>
                <option value="reseller">Reseller</option>
              </select>
              <input
                required
                value={retSku}
                onChange={(e) => setRetSku(e.target.value.toUpperCase())}
                placeholder="SKU (misal KML-SG-L)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm font-mono uppercase"
              />
              <input
                type="number"
                min={1}
                value={retQty}
                onChange={(e) => setRetQty(e.target.value)}
                placeholder="Qty"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <input
                value={retReason}
                onChange={(e) => setRetReason(e.target.value)}
                placeholder="Alasan retur"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
            >
              Tambah ke Antrean Validasi
            </button>
          </form>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200">
              <h3 className="text-base font-bold text-slate-900">
                Daftar Retur & Validasi Gudang
              </h3>
              <p className="text-xs text-slate-500">
                Klik &quot;Valid Restock&quot; jika barang masih bagus — stok otomatis
                kembali ke gudang.
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">No. Retur / Order</th>
                    <th className="px-4 py-3">Channel</th>
                    <th className="px-4 py-3">SKU</th>
                    <th className="px-4 py-3">Qty</th>
                    <th className="px-4 py-3">Alasan</th>
                    <th className="px-4 py-3">Status</th>
                    <th className="px-4 py-3 text-right">Aksi Validasi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {returns.map((r) => (
                    <tr key={r.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3">
                        <div className="font-mono text-xs font-semibold">
                          {r.return_no}
                        </div>
                        <div className="text-xs text-slate-500">{r.order_no}</div>
                      </td>
                      <td className="px-4 py-3 uppercase text-xs font-semibold">
                        {r.channel}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs">{r.sku}</td>
                      <td className="px-4 py-3">{r.qty}</td>
                      <td className="px-4 py-3 text-slate-600">{r.reason || '-'}</td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                            r.status === 'valid_restock'
                              ? 'bg-emerald-100 text-emerald-700'
                              : r.status === 'pending'
                                ? 'bg-amber-100 text-amber-800'
                                : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {r.status}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                        {r.status === 'pending' && (
                          <>
                            <button
                              onClick={() =>
                                handleValidateReturn(r.id, 'valid_restock')
                              }
                              className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-emerald-600 text-white hover:bg-emerald-700"
                            >
                              Valid Restock
                            </button>
                            <button
                              onClick={() =>
                                handleValidateReturn(r.id, 'valid_damaged')
                              }
                              className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-amber-500 text-white hover:bg-amber-600"
                            >
                              Rusak
                            </button>
                            <button
                              onClick={() => handleValidateReturn(r.id, 'rejected')}
                              className="px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-200 text-slate-700 hover:bg-slate-300"
                            >
                              Tolak
                            </button>
                          </>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: HOST (RINGKAS: JAM STREAMING & JUMLAH KONTEN HARIAN) */}
      {tab === 'host' && (
        <div className="space-y-6">
          {/* Ringkasan Hari Ini */}
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div className="bg-white rounded-2xl p-4 border border-slate-200">
              <span className="text-xs font-semibold uppercase text-slate-500">
                Total Jam Streaming Hari Ini ({getTodayDateWIB()})
              </span>
              <p className="mt-1 text-2xl font-bold text-indigo-600">
                {hosts
                  .filter((h) => h.session_date === getTodayDateWIB())
                  .reduce((s, h) => s + Number(h.session_hours || 0), 0)}{' '}
                <span className="text-sm font-medium text-slate-500">jam</span>
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200">
              <span className="text-xs font-semibold uppercase text-slate-500">
                Total Konten Diupload Hari Ini ({getTodayDateWIB()})
              </span>
              <p className="mt-1 text-2xl font-bold text-emerald-600">
                {hosts
                  .filter((h) => h.session_date === getTodayDateWIB())
                  .reduce((s, h) => s + Number(h.content_uploaded_count || 0), 0)}{' '}
                <span className="text-sm font-medium text-slate-500">konten</span>
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitAction(
                {
                  type: 'create_host',
                  name: hostName,
                  handle: hostHandle,
                  role: 'host_live',
                  session_date: getTodayDateWIB(),
                  session_hours: Number(hostHours || 0),
                  content_uploaded_count: Number(hostContentCount || 0),
                  notes: hostNotes,
                },
                () => {
                  setHostName('');
                  setHostHandle('');
                  setHostNotes('');
                }
              );
            }}
            className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900">
              Catat Aktivitas Harian Host (Streaming &amp; Upload Konten)
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Nama Host *
                </label>
                <input
                  required
                  value={hostName}
                  onChange={(e) => setHostName(e.target.value)}
                  placeholder="Nama Host"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Akun / Handle
                </label>
                <input
                  value={hostHandle}
                  onChange={(e) => setHostHandle(e.target.value)}
                  placeholder="@username"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Total Jam Streaming
                </label>
                <input
                  type="number"
                  step="0.5"
                  min="0"
                  value={hostHours}
                  onChange={(e) => setHostHours(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Jumlah Konten Diupload
                </label>
                <input
                  type="number"
                  min="0"
                  value={hostContentCount}
                  onChange={(e) => setHostContentCount(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Catatan
                </label>
                <input
                  value={hostNotes}
                  onChange={(e) => setHostNotes(e.target.value)}
                  placeholder="Opsional"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
            >
              Simpan Data Host Hari Ini
            </button>
          </form>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">Tanggal</th>
                    <th className="px-4 py-3">Nama Host / Akun</th>
                    <th className="px-4 py-3 text-right">Total Jam Streaming</th>
                    <th className="px-4 py-3 text-right">Konten Diupload</th>
                    <th className="px-4 py-3">Catatan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {hosts.map((h) => (
                    <tr key={h.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {h.session_date}
                      </td>
                      <td className="px-4 py-3">
                        <div className="font-semibold text-slate-900">{h.name}</div>
                        <div className="text-xs text-slate-500">{h.handle || '-'}</div>
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-indigo-600">
                        {h.session_hours} jam
                      </td>
                      <td className="px-4 py-3 text-right font-bold text-emerald-600">
                        {h.content_uploaded_count ?? 0} konten
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        {h.notes || '-'}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: KEUANGAN (KAS MASUK / KELUAR) */}
      {tab === 'keuangan' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white rounded-2xl p-4 border border-slate-200">
              <span className="text-xs text-slate-500 font-semibold uppercase">
                Total Kas Masuk
              </span>
              <p className="mt-1 text-xl font-bold text-emerald-600">
                {formatRupiah(totalCashIn)}
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200">
              <span className="text-xs text-slate-500 font-semibold uppercase">
                Total Kas Keluar
              </span>
              <p className="mt-1 text-xl font-bold text-rose-600">
                {formatRupiah(totalCashOut)}
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200">
              <span className="text-xs text-slate-500 font-semibold uppercase">
                Saldo Bersih Tercatat
              </span>
              <p className="mt-1 text-xl font-bold text-slate-900">
                {formatRupiah(totalCashIn - totalCashOut)}
              </p>
            </div>
          </div>

          <form
            onSubmit={(e) => {
              e.preventDefault();
              submitAction(
                {
                  type: 'create_cashflow',
                  flow_date: getTodayDateWIB(),
                  flow_type: cfType,
                  category: cfCategory,
                  channel: cfChannel,
                  amount: Number(cfAmount),
                  description: cfDesc,
                },
                () => {
                  setCfAmount('');
                  setCfDesc('');
                }
              );
            }}
            className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900">
              Catat Transaksi Kas Masuk / Keluar
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-5 gap-3">
              <select
                value={cfType}
                onChange={(e) => setCfType(e.target.value as 'in' | 'out')}
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                <option value="in">Kas Masuk (+)</option>
                <option value="out">Kas Keluar (-)</option>
              </select>
              <input
                required
                value={cfCategory}
                onChange={(e) => setCfCategory(e.target.value)}
                placeholder="Kategori"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <select
                value={cfChannel}
                onChange={(e) => setCfChannel(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                <option value="general">Umum</option>
                <option value="shopee">Shopee</option>
                <option value="tiktok">TikTok</option>
                <option value="lazada">Lazada</option>
                <option value="reseller">Reseller</option>
              </select>
              <input
                type="number"
                required
                value={cfAmount}
                onChange={(e) => setCfAmount(e.target.value)}
                placeholder="Nominal (Rp)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <input
                value={cfDesc}
                onChange={(e) => setCfDesc(e.target.value)}
                placeholder="Keterangan"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
            >
              Simpan Transaksi Kas
            </button>
          </form>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">Tanggal</th>
                    <th className="px-4 py-3">Tipe</th>
                    <th className="px-4 py-3">Kategori</th>
                    <th className="px-4 py-3">Channel</th>
                    <th className="px-4 py-3">Keterangan</th>
                    <th className="px-4 py-3 text-right">Nominal</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {cashflow.map((c) => (
                    <tr key={c.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {c.flow_date}
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`px-2 py-0.5 rounded-full text-xs font-semibold ${
                            c.flow_type === 'in'
                              ? 'bg-emerald-100 text-emerald-700'
                              : 'bg-rose-100 text-rose-700'
                          }`}
                        >
                          {c.flow_type === 'in' ? 'Masuk' : 'Keluar'}
                        </span>
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {c.category}
                      </td>
                      <td className="px-4 py-3 uppercase text-xs text-slate-500">
                        {c.channel}
                      </td>
                      <td className="px-4 py-3 text-slate-600">
                        {c.description || '-'}
                      </td>
                      <td
                        className={`px-4 py-3 text-right font-bold ${
                          c.flow_type === 'in' ? 'text-emerald-600' : 'text-rose-600'
                        }`}
                      >
                        {c.flow_type === 'in' ? '+' : '-'}
                        {formatRupiah(c.amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
