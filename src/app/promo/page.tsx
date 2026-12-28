'use client';

import { useEffect, useState } from 'react';
import { Tag, RefreshCw, Plus, StopCircle, Percent, Ticket, Info, CheckCircle2 } from 'lucide-react';
import { formatRupiah } from '@/lib/format';

interface ShopeeVoucher {
  voucher_id: number;
  store_id: string;
  store_name: string;
  voucher_name: string;
  voucher_code: string;
  reward_type: number;
  percentage: number | null;
  discount_amount: number | null;
  max_price: number | null;
  min_basket_price: number;
  usage_quantity: number;
  current_usage: number;
  start_time: string;
  end_time: string;
  status: 'ongoing' | 'upcoming' | 'expired';
}

interface ShopeeDiscount {
  discount_id: number;
  store_id: string;
  store_name: string;
  discount_name: string;
  start_time: string;
  end_time: string;
  status: string;
}

interface TikTokPromo {
  id: string;
  title: string;
  activity_type: string;
  status: string;
  begin_time: string;
  end_time: string;
}

interface PromoPayload {
  ok: boolean;
  can_act: boolean;
  shopee_store_id: string | null;
  vouchers: ShopeeVoucher[];
  discounts: ShopeeDiscount[];
  tiktok_activities: TikTokPromo[];
  tiktok_scope_missing: boolean;
  diagnostics: Array<{ channel: string; store_name: string; ok: boolean; note: string }>;
  error?: string;
}

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('id-ID', {
    day: '2-digit',
    month: 'short',
    year: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    timeZone: 'Asia/Jakarta',
  });
}

export default function PromoPage() {
  const [data, setData] = useState<PromoPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'vouchers' | 'discounts' | 'tiktok'>('vouchers');
  const [toast, setToast] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);
  const [showCreate, setShowCreate] = useState(false);
  const [busy, setBusy] = useState(false);

  const [vName, setVName] = useState('Voucher Hemat Sapapa');
  const [vCode, setVCode] = useState('SP001');
  const [vType, setVType] = useState<1 | 2>(1);
  const [vAmount, setVAmount] = useState(5000);
  const [vPct, setVPct] = useState(10);
  const [vMax, setVMax] = useState(15000);
  const [vMin, setVMin] = useState(60000);
  const [vQty, setVQty] = useState(200);
  const [vDays, setVDays] = useState(14);

  async function load(force = false) {
    setLoading(true);
    try {
      const res = await fetch(`/api/promo${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const json = (await res.json()) as PromoPayload;
      setData(json);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(false);
  }, []);

  async function handleCreateVoucher() {
    if (!data?.shopee_store_id) return;
    setBusy(true);
    setToast(null);
    try {
      const res = await fetch('/api/promo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'create_shopee_voucher',
          store_id: data.shopee_store_id,
          voucher_name: vName,
          voucher_code: vCode,
          reward_type: vType,
          discount_amount: vAmount,
          percentage: vPct,
          max_price: vMax,
          min_basket_price: vMin,
          usage_quantity: vQty,
          duration_days: vDays,
        }),
      });
      const json = (await res.json()) as { ok: boolean; message?: string; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ type: 'err', text: json.error || 'Gagal membuat voucher.' });
      } else {
        setToast({ type: 'ok', text: json.message || 'Voucher Shopee berhasil dibuat!' });
        setShowCreate(false);
        void load(true);
      }
    } finally {
      setBusy(false);
    }
  }

  async function handleEnd(action: 'end_shopee_voucher' | 'end_shopee_discount', storeId: string, id: number, label: string) {
    if (!confirm(`Yakin ingin mengakhiri ${label} sekarang di Shopee?`)) return;
    setBusy(true);
    setToast(null);
    try {
      const res = await fetch('/api/promo', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action,
          store_id: storeId,
          voucher_id: action === 'end_shopee_voucher' ? id : undefined,
          discount_id: action === 'end_shopee_discount' ? id : undefined,
        }),
      });
      const json = (await res.json()) as { ok: boolean; message?: string; error?: string };
      if (!res.ok || !json.ok) {
        setToast({ type: 'err', text: json.error || 'Gagal mengakhiri promo.' });
      } else {
        setToast({ type: 'ok', text: json.message || 'Promo diakhiri.' });
        void load(true);
      }
    } finally {
      setBusy(false);
    }
  }

  const activeVouchers = (data?.vouchers ?? []).filter((v) => v.status === 'ongoing').length;
  const totalVoucherUsage = (data?.vouchers ?? []).reduce((s, v) => s + v.current_usage, 0);
  const activeDiscounts = (data?.discounts ?? []).filter((d) => d.status === 'ongoing').length;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-orange-500/15 text-orange-500">
              <Tag className="h-5 w-5" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Manajemen Promo &amp; Voucher
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Pantau &amp; kelola Voucher Toko, Diskon Produk, dan Promo Marketplace secara live langsung dari Ops Hub.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => load(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Live
          </button>
          {data?.can_act && data.shopee_store_id && (
            <button
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-orange-500 px-3.5 py-2 text-xs font-semibold text-white hover:bg-orange-600"
            >
              <Plus className="h-3.5 w-3.5" />
              Buat Voucher Shopee
            </button>
          )}
        </div>
      </div>

      {toast && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-sm font-medium ${
            toast.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-900/50 dark:bg-emerald-950/40 dark:text-emerald-300'
              : 'border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300'
          }`}
        >
          <span>{toast.text}</span>
          <button onClick={() => setToast(null)} className="text-xs underline">
            Tutup
          </button>
        </div>
      )}

      {/* KPIs */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Voucher Shopee Aktif</span>
            <Ticket className="h-4 w-4 text-orange-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">{activeVouchers}</div>
          <div className="mt-1 text-xs text-slate-500">Total daftar: {data?.vouchers.length ?? 0}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Total Klaim Terpakai</span>
            <CheckCircle2 className="h-4 w-4 text-emerald-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-emerald-600 dark:text-emerald-400">
            {totalVoucherUsage.toLocaleString('id-ID')}x
          </div>
          <div className="mt-1 text-xs text-slate-500">Akumulasi pemakaian voucher</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Promo Diskon Aktif</span>
            <Percent className="h-4 w-4 text-indigo-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-indigo-600 dark:text-indigo-400">{activeDiscounts}</div>
          <div className="mt-1 text-xs text-slate-500">Total campaign: {data?.discounts.length ?? 0}</div>
        </div>
        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="flex items-center justify-between text-xs text-slate-500">
            <span>Promo TikTok Shop</span>
            <Tag className="h-4 w-4 text-slate-500" />
          </div>
          <div className="mt-2 text-2xl font-bold text-slate-900 dark:text-white">
            {data?.tiktok_scope_missing ? 'Scope Off' : data?.tiktok_activities.length ?? 0}
          </div>
          <div className="mt-1 text-xs text-slate-500">
            {data?.tiktok_scope_missing ? 'Menunggu scope Partner Center' : 'Aktivitas promo live'}
          </div>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2 dark:border-slate-800">
        <button
          onClick={() => setTab('vouchers')}
          className={`rounded-lg px-4 py-2 text-xs font-bold ${
            tab === 'vouchers' ? 'bg-orange-500 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          Voucher Shopee ({data?.vouchers.length ?? 0})
        </button>
        <button
          onClick={() => setTab('discounts')}
          className={`rounded-lg px-4 py-2 text-xs font-bold ${
            tab === 'discounts' ? 'bg-indigo-600 text-white' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          Diskon Toko Shopee ({data?.discounts.length ?? 0})
        </button>
        <button
          onClick={() => setTab('tiktok')}
          className={`rounded-lg px-4 py-2 text-xs font-bold ${
            tab === 'tiktok' ? 'bg-slate-900 text-white dark:bg-white dark:text-slate-900' : 'text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800'
          }`}
        >
          Promo TikTok Shop ({data?.tiktok_activities.length ?? 0})
        </button>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          Menarik data promo &amp; voucher live...
        </div>
      ) : tab === 'vouchers' ? (
        <div className="grid gap-3 md:grid-cols-2">
          {(data?.vouchers ?? []).map((v) => {
            const pctUsed = v.usage_quantity > 0 ? Math.min(100, Math.round((v.current_usage / v.usage_quantity) * 100)) : 0;
            return (
              <div
                key={v.voucher_id}
                className="rounded-2xl border border-slate-200 bg-white p-4 shadow-sm dark:border-slate-800 dark:bg-slate-900"
              >
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="flex items-center gap-2">
                      <span className="rounded bg-orange-100 px-2 py-0.5 font-mono text-xs font-bold text-orange-700 dark:bg-orange-950/60 dark:text-orange-300">
                        {v.voucher_code}
                      </span>
                      <span
                        className={`rounded-full px-2 py-0.5 text-[10px] font-bold uppercase ${
                          v.status === 'ongoing'
                            ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300'
                            : v.status === 'upcoming'
                              ? 'bg-blue-100 text-blue-700'
                              : 'bg-slate-100 text-slate-500'
                        }`}
                      >
                        {v.status}
                      </span>
                    </div>
                    <h3 className="mt-1.5 text-sm font-bold text-slate-900 dark:text-white">{v.voucher_name}</h3>
                    <div className="mt-1 text-xs text-slate-500">
                      Potongan:{' '}
                      <strong className="text-slate-800 dark:text-slate-200">
                        {v.reward_type === 2
                          ? `${v.percentage}%${v.max_price ? ` (maks ${formatRupiah(v.max_price)})` : ''}`
                          : formatRupiah(v.discount_amount || 0)}
                      </strong>{' '}
                      · Min. Belanja {formatRupiah(v.min_basket_price)}
                    </div>
                  </div>
                  {data?.can_act && v.status === 'ongoing' && (
                    <button
                      onClick={() => handleEnd('end_shopee_voucher', v.store_id, v.voucher_id, `Voucher ${v.voucher_code}`)}
                      disabled={busy}
                      className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-100 dark:border-rose-900/50 dark:bg-rose-950/40 dark:text-rose-300"
                    >
                      <StopCircle className="h-3.5 w-3.5" /> Akhiri
                    </button>
                  )}
                </div>

                <div className="mt-3">
                  <div className="flex justify-between text-[11px] text-slate-500">
                    <span>Terpakai: {v.current_usage.toLocaleString('id-ID')} / {v.usage_quantity.toLocaleString('id-ID')}</span>
                    <span>{pctUsed}%</span>
                  </div>
                  <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                    <div className="h-full rounded-full bg-orange-500" style={{ width: `${pctUsed}%` }} />
                  </div>
                  <div className="mt-2 text-[11px] text-slate-400">
                    {fmtDate(v.start_time)} — {fmtDate(v.end_time)} WIB
                  </div>
                </div>
              </div>
            );
          })}
        </div>
      ) : tab === 'discounts' ? (
        <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-sm dark:border-slate-800 dark:bg-slate-900">
          <table className="w-full text-left text-xs">
            <thead className="bg-slate-50 text-[11px] uppercase text-slate-500 dark:bg-slate-800/60 dark:text-slate-400">
              <tr>
                <th className="px-4 py-2.5">Nama Promo Diskon</th>
                <th className="px-4 py-2.5">ID</th>
                <th className="px-4 py-2.5">Status</th>
                <th className="px-4 py-2.5">Periode</th>
                <th className="px-4 py-2.5 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
              {(data?.discounts ?? []).map((d) => (
                <tr key={d.discount_id} className="hover:bg-slate-50 dark:hover:bg-slate-800/40">
                  <td className="px-4 py-2.5 font-semibold text-slate-800 dark:text-slate-100">{d.discount_name}</td>
                  <td className="px-4 py-2.5 font-mono text-[11px] text-slate-500">{d.discount_id}</td>
                  <td className="px-4 py-2.5">
                    <span className="rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-bold uppercase text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      {d.status}
                    </span>
                  </td>
                  <td className="px-4 py-2.5 text-slate-500">
                    {fmtDate(d.start_time)} — {fmtDate(d.end_time)}
                  </td>
                  <td className="px-4 py-2.5 text-right">
                    {data?.can_act && d.status === 'ongoing' ? (
                      <button
                        onClick={() => handleEnd('end_shopee_discount', d.store_id, d.discount_id, d.discount_name)}
                        disabled={busy}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-rose-50 px-2.5 py-1 text-[11px] font-semibold text-rose-600 hover:bg-rose-100"
                      >
                        <StopCircle className="h-3 w-3" /> Akhiri
                      </button>
                    ) : (
                      <span className="text-[11px] text-slate-400">-</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rounded-2xl border border-slate-200 bg-white p-6 dark:border-slate-800 dark:bg-slate-900">
          {data?.tiktok_scope_missing ? (
            <div className="flex items-start gap-3 rounded-xl border border-amber-200 bg-amber-50 p-4 text-xs text-amber-800 dark:border-amber-900/50 dark:bg-amber-950/30 dark:text-amber-200">
              <Info className="mt-0.5 h-4 w-4 shrink-0" />
              <div>
                <div className="font-bold">Endpoint Promotion TikTok Shop sudah terpasang — menunggu Scope API</div>
                <p className="mt-1">
                  Aplikasi TikTok Shop saat ini belum diberi scope <code>Seller Promotion</code> di TikTok Shop Partner Center (kode <code>105005</code>). Begitu scope ditambahkan dan toko di-otorisasi ulang di menu Integrasi, daftar promo &amp; flash sale TikTok Shop otomatis tampil di sini.
                </p>
              </div>
            </div>
          ) : (data?.tiktok_activities.length ?? 0) === 0 ? (
            <div className="text-center text-sm text-slate-500">Belum ada aktivitas promo TikTok Shop.</div>
          ) : (
            <div className="space-y-2">
              {data?.tiktok_activities.map((a) => (
                <div key={a.id} className="flex items-center justify-between rounded-xl border border-slate-200 p-3 text-xs dark:border-slate-800">
                  <div>
                    <div className="font-bold text-slate-900 dark:text-white">{a.title}</div>
                    <div className="text-slate-500">{a.activity_type} · {fmtDate(a.begin_time)} — {fmtDate(a.end_time)}</div>
                  </div>
                  <span className="rounded-full bg-emerald-100 px-2.5 py-0.5 text-[10px] font-bold text-emerald-700">{a.status}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create Voucher Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/60 p-4">
          <div className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">Buat Voucher Toko Shopee Baru</h3>
            <div className="mt-3 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold">Nama Voucher</label>
                <input value={vName} onChange={(e) => setVName(e.target.value)} className="w-full rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800" />
              </div>
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="mb-1 block font-semibold">Kode Suffix (maks 5 huruf)</label>
                  <input value={vCode} maxLength={5} onChange={(e) => setVCode(e.target.value.toUpperCase())} className="w-full rounded-lg border border-slate-200 px-3 py-2 font-mono uppercase dark:border-slate-700 dark:bg-slate-800" />
                </div>
                <div>
                  <label className="mb-1 block font-semibold">Tipe Diskon</label>
                  <select value={vType} onChange={(e) => setVType(Number(e.target.value) as 1 | 2)} className="w-full rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800">
                    <option value={1}>Nominal (Rp)</option>
                    <option value={2}>Persentase (%)</option>
                  </select>
                </div>
              </div>
              {vType === 1 ? (
                <div>
                  <label className="mb-1 block font-semibold">Nominal Diskon (Rp)</label>
                  <input type="number" value={vAmount} onChange={(e) => setVAmount(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800" />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2">
                  <div>
                    <label className="mb-1 block font-semibold">Diskon (%)</label>
                    <input type="number" value={vPct} onChange={(e) => setVPct(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800" />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold">Maks Diskon (Rp)</label>
                    <input type="number" value={vMax} onChange={(e) => setVMax(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800" />
                  </div>
                </div>
              )}
              <div className="grid grid-cols-3 gap-2">
                <div>
                  <label className="mb-1 block font-semibold">Min. Belanja</label>
                  <input type="number" value={vMin} onChange={(e) => setVMin(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800" />
                </div>
                <div>
                  <label className="mb-1 block font-semibold">Kuota</label>
                  <input type="number" value={vQty} onChange={(e) => setVQty(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800" />
                </div>
                <div>
                  <label className="mb-1 block font-semibold">Durasi (Hari)</label>
                  <input type="number" value={vDays} onChange={(e) => setVDays(Number(e.target.value))} className="w-full rounded-lg border border-slate-200 px-3 py-2 dark:border-slate-700 dark:bg-slate-800" />
                </div>
              </div>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <button onClick={() => setShowCreate(false)} className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-semibold text-slate-600 dark:border-slate-700 dark:text-slate-300">
                Batal
              </button>
              <button onClick={handleCreateVoucher} disabled={busy} className="rounded-lg bg-orange-500 px-4 py-2 text-xs font-semibold text-white hover:bg-orange-600 disabled:opacity-50">
                {busy ? 'Membuat...' : 'Publikasikan ke Shopee'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
