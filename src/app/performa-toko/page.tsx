'use client';

import { useEffect, useState } from 'react';
import {
  Activity,
  RefreshCw,
  CheckCircle2,
  AlertTriangle,
  ShieldCheck,
  Award,
} from 'lucide-react';

interface MetricRow {
  metric_id?: number;
  metric_name?: string;
  label: string;
  category: string;
  current_display: string;
  last_display?: string;
  target_display: string;
  passing: boolean | null;
}

interface HealthPayload {
  ok: boolean;
  shopee: {
    ok: boolean;
    store_name: string;
    shop_logo?: string | null;
    shop_status?: string;
    overall?: {
      rating?: number;
      fulfillment_failed?: number;
      listing_failed?: number;
      custom_service_failed?: number;
    } | null;
    metrics?: MetricRow[];
    error?: string | null;
  } | null;
  tiktok: {
    ok: boolean;
    store_name: string;
    period_days: number;
    total_orders: number;
    completed_shipped: number;
    pending_active: number;
    cancelled_count: number;
    return_count: number;
    metrics: MetricRow[];
  } | null;
}

function shopeeRatingBadge(rating?: number): { label: string; color: string } {
  if (rating === 4) return { label: 'Sangat Baik (Excellent)', color: 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300' };
  if (rating === 3) return { label: 'Baik (Good)', color: 'bg-blue-100 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300' };
  if (rating === 2) return { label: 'Perlu Perbaikan', color: 'bg-amber-100 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300' };
  if (rating === 1) return { label: 'Berisiko Penalti', color: 'bg-rose-100 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300' };
  return { label: 'Aktif', color: 'bg-slate-100 text-slate-700' };
}

export default function PerformaTokoPage() {
  const [data, setData] = useState<HealthPayload | null>(null);
  const [loading, setLoading] = useState(true);

  async function load(force = false) {
    setLoading(true);
    try {
      const res = await fetch(`/api/performa-toko${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const json = (await res.json()) as HealthPayload;
      setData(json);
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(false);
  }, []);

  const shBadge = shopeeRatingBadge(data?.shopee?.overall?.rating);

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
        <div>
          <div className="flex items-center gap-2">
            <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/15 text-emerald-600">
              <Activity className="h-5 w-5" />
            </div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900 dark:text-white">
              Kesehatan &amp; Performa Toko (Account Health)
            </h1>
          </div>
          <p className="mt-1 text-sm text-slate-500 dark:text-slate-400">
            Dashboard peringatan dini SLA pengiriman, tingkat batal/retur, layanan CS, dan status kesehatan akun Shopee &amp; TikTok Shop.
          </p>
        </div>

        <button
          onClick={() => load(true)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 self-start rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Cek Kesehatan Live
        </button>
      </div>

      {loading ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500 dark:border-slate-800 dark:bg-slate-900">
          Menarik data Account Health &amp; SLA Toko live...
        </div>
      ) : (
        <div className="grid gap-6 lg:grid-cols-2">
          {/* SHOPEE ACCOUNT HEALTH */}
          <div className="rounded-2xl border border-orange-200/80 bg-white p-5 shadow-sm dark:border-orange-900/40 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
              <div className="flex items-center gap-3">
                {data?.shopee?.shop_logo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={data.shopee.shop_logo}
                    alt={data.shopee.store_name}
                    className="h-11 w-11 rounded-xl border border-slate-200 object-cover"
                  />
                ) : (
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-orange-500 text-white">
                    <Award className="h-5 w-5" />
                  </div>
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-orange-500 px-1.5 py-0.5 text-[10px] font-bold text-white">SHOPEE</span>
                    <h2 className="text-base font-bold text-slate-900 dark:text-white">
                      {data?.shopee?.store_name || 'Shopee'}
                    </h2>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    Status Akun: <strong>{data?.shopee?.shop_status || 'NORMAL'}</strong>
                  </div>
                </div>
              </div>
              <span className={`rounded-full px-3 py-1 text-xs font-bold ${shBadge.color}`}>
                {shBadge.label}
              </span>
            </div>

            {data?.shopee?.overall && (
              <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                <div className="rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60">
                  <div className="text-[11px] text-slate-500">Fulfillment Gagal</div>
                  <div
                    className={`mt-1 text-lg font-bold ${
                      (data.shopee.overall.fulfillment_failed || 0) > 0 ? 'text-rose-600' : 'text-emerald-600'
                    }`}
                  >
                    {data.shopee.overall.fulfillment_failed ?? 0}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60">
                  <div className="text-[11px] text-slate-500">Listing Gagal</div>
                  <div
                    className={`mt-1 text-lg font-bold ${
                      (data.shopee.overall.listing_failed || 0) > 0 ? 'text-rose-600' : 'text-emerald-600'
                    }`}
                  >
                    {data.shopee.overall.listing_failed ?? 0}
                  </div>
                </div>
                <div className="rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60">
                  <div className="text-[11px] text-slate-500">CS Gagal Target</div>
                  <div
                    className={`mt-1 text-lg font-bold ${
                      (data.shopee.overall.custom_service_failed || 0) > 0 ? 'text-amber-600' : 'text-emerald-600'
                    }`}
                  >
                    {data.shopee.overall.custom_service_failed ?? 0}
                  </div>
                </div>
              </div>
            )}

            <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
              {(data?.shopee?.metrics ?? []).map((m, idx) => (
                <div key={idx} className="flex items-center justify-between py-2.5 text-xs">
                  <div>
                    <div className="font-semibold text-slate-800 dark:text-slate-100">{m.label}</div>
                    <div className="text-[11px] text-slate-400">
                      {m.category} · Target {m.target_display} {m.last_display ? `· Periode lalu: ${m.last_display}` : ''}
                    </div>
                  </div>
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                      {m.current_display}
                    </span>
                    {m.passing === true ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                    ) : m.passing === false ? (
                      <AlertTriangle className="h-4 w-4 text-rose-500" />
                    ) : null}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* TIKTOK SHOP OPERATIONAL HEALTH */}
          <div className="rounded-2xl border border-slate-200 bg-white p-5 shadow-sm dark:border-slate-800 dark:bg-slate-900">
            <div className="flex items-center justify-between gap-3 border-b border-slate-100 pb-4 dark:border-slate-800">
              <div className="flex items-center gap-3">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-slate-900 text-white dark:bg-slate-700">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded bg-slate-900 px-1.5 py-0.5 text-[10px] font-bold text-white dark:bg-slate-700">
                      TIKTOK SHOP
                    </span>
                    <h2 className="text-base font-bold text-slate-900 dark:text-white">
                      {data?.tiktok?.store_name || 'TikTok Shop'}
                    </h2>
                  </div>
                  <div className="mt-0.5 text-xs text-slate-500">
                    Audit SLA Operasional 30 Hari Terakhir ({(data?.tiktok?.total_orders ?? 0).toLocaleString('id-ID')} pesanan)
                  </div>
                </div>
              </div>
              <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-bold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                Terpantau Live
              </span>
            </div>

            {data?.tiktok && (
              <>
                <div className="mt-4 grid grid-cols-3 gap-2 text-center">
                  <div className="rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60">
                    <div className="text-[11px] text-slate-500">Order 30H</div>
                    <div className="mt-1 text-lg font-bold text-slate-900 dark:text-white">
                      {data.tiktok.total_orders.toLocaleString('id-ID')}
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60">
                    <div className="text-[11px] text-slate-500">Batal (30H)</div>
                    <div className="mt-1 text-lg font-bold text-amber-600">
                      {data.tiktok.cancelled_count.toLocaleString('id-ID')}
                    </div>
                  </div>
                  <div className="rounded-xl bg-slate-50 p-2.5 dark:bg-slate-800/60">
                    <div className="text-[11px] text-slate-500">Retur (30H)</div>
                    <div className="mt-1 text-lg font-bold text-rose-600">
                      {data.tiktok.return_count.toLocaleString('id-ID')}
                    </div>
                  </div>
                </div>

                <div className="mt-4 divide-y divide-slate-100 dark:divide-slate-800">
                  {data.tiktok.metrics.map((m, idx) => (
                    <div key={idx} className="flex items-center justify-between py-3 text-xs">
                      <div>
                        <div className="font-semibold text-slate-800 dark:text-slate-100">{m.label}</div>
                        <div className="text-[11px] text-slate-400">Target Sehat: {m.target_display}</div>
                      </div>
                      <div className="flex items-center gap-2">
                        <span className="font-mono text-sm font-bold text-slate-900 dark:text-white">
                          {m.current_display}
                        </span>
                        {m.passing ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-500" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-rose-500" />
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
