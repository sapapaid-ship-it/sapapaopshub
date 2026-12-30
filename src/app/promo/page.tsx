'use client';

import { useEffect, useMemo, useState } from 'react';
import {
  RefreshCw,
  Plus,
  StopCircle,
  Info,
  Copy,
  Check,
  Search,
  X,
  CheckCircle2,
  AlertCircle,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import { getClientCache, setClientCache } from '@/lib/client-cache';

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

const PROMO_WIB_FMT = new Intl.DateTimeFormat('id-ID', {
  day: '2-digit',
  month: 'short',
  year: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  timeZone: 'Asia/Jakarta',
});

function fmtDate(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return PROMO_WIB_FMT.format(d);
}

export default function PromoPage() {
  const [data, setData] = useState<PromoPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [tab, setTab] = useState<'vouchers' | 'discounts' | 'tiktok'>('vouchers');
  const [vStatus, setVStatus] = useState<'all' | 'ongoing' | 'upcoming' | 'expired'>('ongoing');
  const [search, setSearch] = useState('');
  const [copiedCode, setCopiedCode] = useState<string | null>(null);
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
    if (!force) {
      const cached = getClientCache<PromoPayload>('promo:live:v1', 60_000);
      if (cached && cached.ok) {
        setData(cached);
        setLoading(false);
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }
    try {
      const res = await fetch(`/api/promo${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const json = (await res.json()) as PromoPayload;
      if (!res.ok || !json.ok) {
        setToast({ type: 'err', text: json.error || 'Gagal menarik data promo live.' });
      } else {
        setData(json);
        setClientCache('promo:live:v1', json);
      }
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(false);
  }, []);

  function copyCode(code: string) {
    navigator.clipboard?.writeText(code).catch(() => {});
    setCopiedCode(code);
    setTimeout(() => setCopiedCode((p) => (p === code ? null : p)), 1400);
  }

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

  const filteredVouchers = useMemo(() => {
    const q = search.trim().toLowerCase();
    return (data?.vouchers ?? []).filter((v) => {
      if (vStatus !== 'all' && v.status !== vStatus) return false;
      if (!q) return true;
      return v.voucher_name.toLowerCase().includes(q) || v.voucher_code.toLowerCase().includes(q);
    });
  }, [data, vStatus, search]);

  const activeVouchers = (data?.vouchers ?? []).filter((v) => v.status === 'ongoing').length;
  const totalVoucherUsage = (data?.vouchers ?? []).reduce((s, v) => s + v.current_usage, 0);
  const activeDiscounts = (data?.discounts ?? []).filter((d) => d.status === 'ongoing').length;

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#706B61]">
            Kampanye &amp; Insentif Konversi
          </p>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-[#171615]">
            Manajemen Promo &amp; Voucher
          </h1>
          <p className="mt-1 text-sm text-[#706B61]">
            Kelola kuota voucher toko, pantau promo diskon berjalan, dan publikasikan kampanye baru langsung ke marketplace.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            onClick={() => load(true)}
            disabled={loading}
            className="inline-flex items-center gap-1.5 rounded-xl border border-[#E5E1D8] bg-white px-3.5 py-2 text-xs font-semibold text-[#171615] hover:bg-[#F8F6F2] disabled:opacity-50"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
            Refresh Live
          </button>
          {data?.can_act && data.shopee_store_id && (
            <button
              onClick={() => setShowCreate(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#1C1B19] px-4 py-2 text-xs font-semibold text-[#FAF9F6] hover:bg-[#2F2D29]"
            >
              <Plus className="h-3.5 w-3.5" />
              Buat Voucher Shopee
            </button>
          )}
        </div>
      </div>

      {toast && (
        <div
          className={`flex items-center justify-between rounded-xl border px-4 py-3 text-xs font-medium ${
            toast.type === 'ok'
              ? 'border-emerald-200 bg-emerald-50/70 text-emerald-900'
              : 'border-rose-200 bg-rose-50/70 text-rose-900'
          }`}
        >
          <div className="flex items-center gap-2">
            {toast.type === 'ok' ? <CheckCircle2 className="h-4 w-4 text-emerald-600" /> : <AlertCircle className="h-4 w-4 text-rose-600" />}
            <span>{toast.text}</span>
          </div>
          <button onClick={() => setToast(null)} className="text-[#706B61]"><X className="h-4 w-4" /></button>
        </div>
      )}

      {/* Architectural Metric Strip */}
      <div className="grid grid-cols-2 divide-y divide-[#EAE6DD] overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs lg:grid-cols-4 lg:divide-x lg:divide-y-0">
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">Voucher Berjalan</div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#171615]">{loading ? '—' : activeVouchers}</div>
          <div className="mt-1 text-xs text-[#706B61]">Dari {data?.vouchers.length ?? 0} total voucher</div>
        </div>
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">Akumulasi Klaim</div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-emerald-700">
            {loading ? '—' : `${totalVoucherUsage.toLocaleString('id-ID')}x`}
          </div>
          <div className="mt-1 text-xs text-[#706B61]">Voucher dipakai pembeli</div>
        </div>
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">Diskon Toko Aktif</div>
          <div className="mt-1.5 font-mono text-2xl font-bold tabular-nums text-[#171615]">{loading ? '—' : activeDiscounts}</div>
          <div className="mt-1 text-xs text-[#706B61]">Total {data?.discounts.length ?? 0} kampanye</div>
        </div>
        <div className="p-4 sm:p-5">
          <div className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">TikTok Promotion</div>
          <div className="mt-1.5 font-mono text-2xl font-bold text-[#171615]">
            {loading ? '—' : data?.tiktok_scope_missing ? 'Siap' : data?.tiktok_activities.length ?? 0}
          </div>
          <div className="mt-1 text-xs text-[#706B61]">
            {data?.tiktok_scope_missing ? 'Menunggu scope Partner Center' : 'Aktivitas promo aktif'}
          </div>
        </div>
      </div>

      {/* Tabs & Filter Bar */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="inline-flex rounded-xl border border-[#E5E1D8] bg-white p-1 shadow-xs">
          <button
            onClick={() => setTab('vouchers')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              tab === 'vouchers' ? 'bg-[#1C1B19] text-[#FAF9F6]' : 'text-[#524F48] hover:text-[#171615]'
            }`}
          >
            Voucher Shopee ({data?.vouchers.length ?? 0})
          </button>
          <button
            onClick={() => setTab('discounts')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              tab === 'discounts' ? 'bg-[#1C1B19] text-[#FAF9F6]' : 'text-[#524F48] hover:text-[#171615]'
            }`}
          >
            Diskon Toko ({data?.discounts.length ?? 0})
          </button>
          <button
            onClick={() => setTab('tiktok')}
            className={`rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
              tab === 'tiktok' ? 'bg-[#1C1B19] text-[#FAF9F6]' : 'text-[#524F48] hover:text-[#171615]'
            }`}
          >
            TikTok Promo ({data?.tiktok_activities.length ?? 0})
          </button>
        </div>

        {tab === 'vouchers' && (
          <div className="flex flex-wrap items-center gap-2">
            <div className="inline-flex rounded-xl border border-[#E5E1D8] bg-[#F3F0EA] p-0.5">
              {(
                [
                  ['ongoing', 'Berjalan'],
                  ['upcoming', 'Akan Datang'],
                  ['expired', 'Berakhir'],
                  ['all', 'Semua'],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  onClick={() => setVStatus(k)}
                  className={`rounded-[10px] px-2.5 py-1 text-[11px] font-semibold transition ${
                    vStatus === k ? 'bg-white text-[#171615] shadow-xs' : 'text-[#706B61] hover:text-[#171615]'
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <div className="relative w-52">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#918B80]" />
              <input
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Cari kode / nama..."
                className="w-full rounded-xl border border-[#E5E1D8] bg-white py-1.5 pl-8 pr-3 text-xs text-[#171615] focus:border-[#1C1B19] focus:outline-none"
              />
            </div>
          </div>
        )}
      </div>

      {loading ? (
        <div className="grid gap-3 md:grid-cols-2">
          {Array.from({ length: 4 }).map((_, i) => (
            <div key={i} className="h-36 animate-pulse rounded-2xl border border-[#E5E1D8] bg-white p-5" />
          ))}
        </div>
      ) : tab === 'vouchers' ? (
        filteredVouchers.length === 0 ? (
          <div className="rounded-2xl border border-[#E5E1D8] bg-white py-12 text-center text-xs text-[#706B61]">
            Tidak ada voucher pada filter status ini.
          </div>
        ) : (
          <div className="grid gap-3 md:grid-cols-2">
            {filteredVouchers.map((v) => {
              const pctUsed = v.usage_quantity > 0 ? Math.min(100, Math.round((v.current_usage / v.usage_quantity) * 100)) : 0;
              return (
                <div
                  key={v.voucher_id}
                  className="flex flex-col justify-between rounded-2xl border border-[#E5E1D8] bg-white p-5 shadow-xs transition hover:border-[#D4CFC4]"
                >
                  <div className="flex items-start justify-between gap-3">
                    <div className="min-w-0">
                      <div className="flex flex-wrap items-center gap-2">
                        <button
                          type="button"
                          onClick={() => copyCode(v.voucher_code)}
                          className="inline-flex items-center gap-1.5 rounded-lg border border-[#E5E1D8] bg-[#FAF9F6] px-2.5 py-1 font-mono text-xs font-bold tracking-wide text-[#171615] hover:bg-[#F1EEE8]"
                          title="Salin Kode Voucher"
                        >
                          {v.voucher_code}
                          {copiedCode === v.voucher_code ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3 text-[#918B80]" />}
                        </button>
                        <span
                          className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase tracking-wide ${
                            v.status === 'ongoing'
                              ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                              : v.status === 'upcoming'
                                ? 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
                                : 'bg-[#F3F0EA] text-[#706B61]'
                          }`}
                        >
                          {v.status === 'ongoing' ? 'Aktif' : v.status === 'upcoming' ? 'Terjadwal' : 'Selesai'}
                        </span>
                      </div>
                      <h3 className="mt-2 truncate text-sm font-bold text-[#171615]">{v.voucher_name}</h3>
                      <p className="mt-0.5 text-xs text-[#524F48]">
                        Diskon{' '}
                        <strong className="font-mono text-[#171615]">
                          {v.reward_type === 2
                            ? `${v.percentage}%${v.max_price ? ` · maks ${formatRupiah(v.max_price)}` : ''}`
                            : formatRupiah(v.discount_amount || 0)}
                        </strong>{' '}
                        · Min. belanja <span className="font-mono">{formatRupiah(v.min_basket_price)}</span>
                      </p>
                    </div>
                    {data?.can_act && v.status === 'ongoing' && (
                      <button
                        onClick={() => handleEnd('end_shopee_voucher', v.store_id, v.voucher_id, `Voucher ${v.voucher_code}`)}
                        disabled={busy}
                        className="inline-flex shrink-0 items-center gap-1 rounded-xl border border-rose-200 bg-white px-2.5 py-1.5 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                      >
                        <StopCircle className="h-3.5 w-3.5" /> Akhiri
                      </button>
                    )}
                  </div>

                  <div className="mt-4 border-t border-dashed border-[#E5E1D8] pt-3">
                    <div className="flex items-center justify-between text-[11px] text-[#706B61]">
                      <span>
                        Terpakai{' '}
                        <strong className="font-mono text-[#171615]">{v.current_usage.toLocaleString('id-ID')}</strong> /{' '}
                        <span className="font-mono">{v.usage_quantity.toLocaleString('id-ID')}</span>
                      </span>
                      <span className="font-mono font-semibold text-[#171615]">{pctUsed}%</span>
                    </div>
                    <div className="mt-1.5 h-1.5 overflow-hidden rounded-full bg-[#EFECE6]">
                      <div className="h-full rounded-full bg-[#1C1B19] transition-all" style={{ width: `${pctUsed}%` }} />
                    </div>
                    <div className="mt-2 text-[11px] text-[#918B80]">
                      {fmtDate(v.start_time)} — {fmtDate(v.end_time)} WIB
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : tab === 'discounts' ? (
        <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
          <table className="w-full text-left text-xs">
            <thead className="border-b border-[#EFECE6] bg-[#FAF9F6] text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">
              <tr>
                <th className="px-5 py-3">Nama Kampanye Diskon</th>
                <th className="px-4 py-3">ID</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Periode Berlaku</th>
                <th className="px-5 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-[#F3F0EA]">
              {(data?.discounts ?? []).map((d) => (
                <tr key={d.discount_id} className="hover:bg-[#FAF9F6]">
                  <td className="px-5 py-3 font-semibold text-[#171615]">{d.discount_name}</td>
                  <td className="px-4 py-3 font-mono text-[11px] text-[#706B61]">{d.discount_id}</td>
                  <td className="px-4 py-3">
                    <span
                      className={`rounded-full px-2.5 py-0.5 text-[10px] font-semibold uppercase ${
                        d.status === 'ongoing' ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' : 'bg-[#F3F0EA] text-[#706B61]'
                      }`}
                    >
                      {d.status}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-[#524F48]">
                    {fmtDate(d.start_time)} — {fmtDate(d.end_time)}
                  </td>
                  <td className="px-5 py-3 text-right">
                    {data?.can_act && d.status === 'ongoing' ? (
                      <button
                        onClick={() => handleEnd('end_shopee_discount', d.store_id, d.discount_id, d.discount_name)}
                        disabled={busy}
                        className="inline-flex items-center gap-1 rounded-lg border border-rose-200 bg-white px-2.5 py-1 text-[11px] font-semibold text-rose-700 hover:bg-rose-50"
                      >
                        <StopCircle className="h-3 w-3" /> Akhiri
                      </button>
                    ) : (
                      <span className="text-[#918B80]">—</span>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : (
        <div className="rounded-2xl border border-[#E5E1D8] bg-white p-6 shadow-xs">
          {data?.tiktok_scope_missing ? (
            <div className="flex items-start gap-3 rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] p-4 text-xs text-[#524F48]">
              <Info className="mt-0.5 h-4 w-4 shrink-0 text-[#706B61]" />
              <div>
                <div className="font-bold text-[#171615]">Konektor Promotion TikTok Shop Siap Pakai</div>
                <p className="mt-1 leading-relaxed">
                  Endpoint resmi sudah terpasang. Untuk mengaktifkan tarikan promo &amp; flash sale TikTok Shop, tambahkan scope{' '}
                  <code className="rounded bg-[#EFECE6] px-1.5 py-0.5 font-mono text-[11px] text-[#171615]">Seller Promotion</code> di TikTok Shop Partner Center lalu re-otorisasi di menu Integrasi.
                </p>
              </div>
            </div>
          ) : (data?.tiktok_activities.length ?? 0) === 0 ? (
            <div className="py-8 text-center text-xs text-[#706B61]">Belum ada aktivitas promo TikTok Shop aktif.</div>
          ) : (
            <div className="divide-y divide-[#F3F0EA]">
              {data?.tiktok_activities.map((a) => (
                <div key={a.id} className="flex items-center justify-between py-3 text-xs">
                  <div>
                    <div className="font-semibold text-[#171615]">{a.title}</div>
                    <div className="text-[#706B61]">{a.activity_type} · {fmtDate(a.begin_time)} — {fmtDate(a.end_time)}</div>
                  </div>
                  <span className="rounded-full bg-emerald-50 px-2.5 py-0.5 text-[10px] font-semibold text-emerald-700">{a.status}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Create Voucher Modal */}
      {showCreate && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[#131211]/55 p-4 backdrop-blur-xs">
          <div className="w-full max-w-md rounded-2xl border border-[#E5E1D8] bg-white p-6 shadow-2xl">
            <div className="flex items-start justify-between">
              <div>
                <p className="text-[11px] font-semibold uppercase tracking-wider text-[#706B61]">Shopee Voucher</p>
                <h3 className="mt-0.5 text-base font-bold text-[#171615]">Buat Voucher Toko Baru</h3>
              </div>
              <button onClick={() => setShowCreate(false)} className="text-[#918B80] hover:text-[#171615]">
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="mt-4 space-y-3 text-xs">
              <div>
                <label className="mb-1 block font-semibold text-[#171615]">Nama Voucher</label>
                <input value={vName} onChange={(e) => setVName(e.target.value)} className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 text-[#171615] focus:border-[#1C1B19] focus:bg-white focus:outline-none" />
              </div>
              <div className="grid grid-cols-2 gap-2.5">
                <div>
                  <label className="mb-1 block font-semibold text-[#171615]">Kode Suffix (maks 5)</label>
                  <input value={vCode} maxLength={5} onChange={(e) => setVCode(e.target.value.toUpperCase())} className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 font-mono uppercase text-[#171615] focus:border-[#1C1B19] focus:bg-white focus:outline-none" />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[#171615]">Tipe Potongan</label>
                  <select value={vType} onChange={(e) => setVType(Number(e.target.value) as 1 | 2)} className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 text-[#171615] focus:border-[#1C1B19] focus:bg-white focus:outline-none">
                    <option value={1}>Nominal (Rp)</option>
                    <option value={2}>Persentase (%)</option>
                  </select>
                </div>
              </div>
              {vType === 1 ? (
                <div>
                  <label className="mb-1 block font-semibold text-[#171615]">Nominal Diskon (Rp)</label>
                  <input type="number" value={vAmount} onChange={(e) => setVAmount(Number(e.target.value))} className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 font-mono text-[#171615] focus:border-[#1C1B19] focus:bg-white focus:outline-none" />
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-2.5">
                  <div>
                    <label className="mb-1 block font-semibold text-[#171615]">Diskon (%)</label>
                    <input type="number" value={vPct} onChange={(e) => setVPct(Number(e.target.value))} className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 font-mono text-[#171615]" />
                  </div>
                  <div>
                    <label className="mb-1 block font-semibold text-[#171615]">Maks Diskon (Rp)</label>
                    <input type="number" value={vMax} onChange={(e) => setVMax(Number(e.target.value))} className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 font-mono text-[#171615]" />
                  </div>
                </div>
              )}
              <div className="grid grid-cols-3 gap-2.5">
                <div>
                  <label className="mb-1 block font-semibold text-[#171615]">Min. Belanja</label>
                  <input type="number" value={vMin} onChange={(e) => setVMin(Number(e.target.value))} className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 font-mono text-[#171615]" />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[#171615]">Kuota</label>
                  <input type="number" value={vQty} onChange={(e) => setVQty(Number(e.target.value))} className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 font-mono text-[#171615]" />
                </div>
                <div>
                  <label className="mb-1 block font-semibold text-[#171615]">Durasi (Hari)</label>
                  <input type="number" value={vDays} onChange={(e) => setVDays(Number(e.target.value))} className="w-full rounded-xl border border-[#E5E1D8] bg-[#FAF9F6] px-3 py-2 font-mono text-[#171615]" />
                </div>
              </div>
            </div>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setShowCreate(false)} className="rounded-xl border border-[#E5E1D8] bg-white px-4 py-2 text-xs font-semibold text-[#524F48] hover:bg-[#F8F6F2]">
                Batal
              </button>
              <button onClick={handleCreateVoucher} disabled={busy} className="rounded-xl bg-[#1C1B19] px-4 py-2 text-xs font-semibold text-[#FAF9F6] hover:bg-[#2F2D29] disabled:opacity-50">
                {busy ? 'Mempublikasikan...' : 'Publikasikan ke Shopee'}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
