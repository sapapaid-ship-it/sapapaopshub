'use client';

import { useEffect, useState } from 'react';
import { getClientCache, setClientCache } from '@/lib/client-cache';
import { RefreshCw, CheckCircle2, AlertTriangle, ShieldCheck, Award } from 'lucide-react';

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
    error?: string | null;
  } | null;
  error?: string;
}

function shopeeRatingInfo(rating?: number): { label: string; cls: string } {
  if (rating === 4) return { label: 'Sangat Baik · 4/4', cls: 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200' };
  if (rating === 3) return { label: 'Baik · 3/4', cls: 'bg-[#F3F0EA] text-[#171615] ring-1 ring-[#D4CFC4]' };
  if (rating === 2) return { label: 'Perlu Perbaikan · 2/4', cls: 'bg-amber-50 text-amber-800 ring-1 ring-amber-200' };
  if (rating === 1) return { label: 'Berisiko Penalti · 1/4', cls: 'bg-rose-50 text-rose-700 ring-1 ring-rose-200' };
  return { label: 'Aktif', cls: 'bg-[#F3F0EA] text-[#524F48]' };
}

export default function PerformaTokoPage() {
  const [data, setData] = useState<HealthPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  async function load(force = false) {
    if (!force) {
      const cached = getClientCache<HealthPayload>('performa-toko:v1', 90_000);
      if (cached && cached.ok) {
        setData(cached);
        setLoading(false);
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }
    setError(null);
    try {
      const res = await fetch(`/api/performa-toko${force ? '?refresh=1' : ''}`, { cache: 'no-store' });
      const json = (await res.json()) as HealthPayload;
      if (!res.ok || !json.ok) {
        setError(json.error || 'Gagal menarik data kesehatan toko.');
      } else {
        setData(json);
        setClientCache('performa-toko:v1', json);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : 'Koneksi gagal.');
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load(false);
  }, []);

  const shBadge = shopeeRatingInfo(data?.shopee?.overall?.rating);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <p className="text-[11px] font-semibold uppercase tracking-[0.14em] text-[#706B61]">
            Account Health &amp; Operational SLA
          </p>
          <h1 className="mt-0.5 text-2xl font-bold tracking-tight text-[#171615]">
            Kesehatan &amp; Performa Toko
          </h1>
          <p className="mt-1 text-sm text-[#706B61]">
            Radar peringatan dini SLA pengiriman, pembatalan, retur, dan target layanan pembeli Shopee &amp; TikTok Shop.
          </p>
        </div>

        <button
          onClick={() => load(true)}
          disabled={loading}
          className="inline-flex items-center gap-1.5 self-start rounded-xl bg-[#1C1B19] px-4 py-2 text-xs font-semibold text-[#FAF9F6] hover:bg-[#2F2D29] disabled:opacity-50"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${loading ? 'animate-spin' : ''}`} />
          Audit Kesehatan Live
        </button>
      </div>

      {error && (
        <div className="rounded-xl border border-rose-200 bg-rose-50/70 px-4 py-3 text-xs font-medium text-rose-900">
          {error}
        </div>
      )}

      {loading ? (
        <div className="grid gap-5 lg:grid-cols-2">
          {[0, 1].map((k) => (
            <div key={k} className="h-[460px] animate-pulse rounded-2xl border border-[#E5E1D8] bg-white p-6" />
          ))}
        </div>
      ) : (
        <div className="grid gap-5 lg:grid-cols-2">
          {/* SHOPEE SCORECARD */}
          <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
            <div className="flex items-center justify-between gap-3 border-b border-[#EFECE6] p-5">
              <div className="flex items-center gap-3.5">
                {data?.shopee?.shop_logo ? (
                  // eslint-disable-next-line @next/next/no-img-element
                  <img
                    src={data.shopee.shop_logo}
                    alt=""
                    className="h-11 w-11 rounded-xl border border-[#E5E1D8] object-cover"
                  />
                ) : (
                  <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#FFF0EB] text-[#C2410C]">
                    <Award className="h-5 w-5" />
                  </div>
                )}
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-md bg-[#FFF0EB] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#C2410C]">
                      Shopee
                    </span>
                    <h2 className="text-base font-bold text-[#171615]">{data?.shopee?.store_name || 'Shopee'}</h2>
                  </div>
                  <p className="mt-0.5 text-xs text-[#706B61]">
                    Status Akun: <strong className="text-[#171615]">{data?.shopee?.shop_status || 'NORMAL'}</strong>
                  </p>
                </div>
              </div>
              <span className={`rounded-full px-3 py-1 text-xs font-semibold ${shBadge.cls}`}>{shBadge.label}</span>
            </div>

            {data?.shopee?.overall && (
              <div className="grid grid-cols-3 divide-x divide-[#EFECE6] border-b border-[#EFECE6] bg-[#FAF9F6] text-center">
                <div className="py-3.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">Fulfillment Fail</div>
                  <div
                    className={`mt-1 font-mono text-xl font-bold tabular-nums ${
                      (data.shopee.overall.fulfillment_failed || 0) > 0 ? 'text-rose-700' : 'text-emerald-700'
                    }`}
                  >
                    {data.shopee.overall.fulfillment_failed ?? 0}
                  </div>
                </div>
                <div className="py-3.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">Listing Fail</div>
                  <div
                    className={`mt-1 font-mono text-xl font-bold tabular-nums ${
                      (data.shopee.overall.listing_failed || 0) > 0 ? 'text-rose-700' : 'text-emerald-700'
                    }`}
                  >
                    {data.shopee.overall.listing_failed ?? 0}
                  </div>
                </div>
                <div className="py-3.5">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">CS Fail Target</div>
                  <div
                    className={`mt-1 font-mono text-xl font-bold tabular-nums ${
                      (data.shopee.overall.custom_service_failed || 0) > 0 ? 'text-amber-700' : 'text-emerald-700'
                    }`}
                  >
                    {data.shopee.overall.custom_service_failed ?? 0}
                  </div>
                </div>
              </div>
            )}

            <div className="divide-y divide-[#F3F0EA] px-5">
              {(data?.shopee?.metrics ?? []).map((m, idx) => (
                <div key={idx} className="flex items-center justify-between gap-3 py-3 text-xs">
                  <div className="min-w-0">
                    <div className="font-semibold text-[#171615]">{m.label}</div>
                    <div className="mt-0.5 text-[11px] text-[#706B61]">
                      {m.category} · Target <span className="font-mono">{m.target_display}</span>
                      {m.last_display ? ` · Lalu: ${m.last_display}` : ''}
                    </div>
                  </div>
                  <div className="flex shrink-0 items-center gap-2">
                    <span className="font-mono text-sm font-bold tabular-nums text-[#171615]">
                      {m.current_display}
                    </span>
                    {m.passing === true ? (
                      <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                    ) : m.passing === false ? (
                      <AlertTriangle className="h-4 w-4 text-rose-600" />
                    ) : (
                      <span className="h-2 w-2 rounded-full bg-[#D4CFC4]" />
                    )}
                  </div>
                </div>
              ))}
            </div>
          </div>

          {/* TIKTOK SHOP SCORECARD */}
          <div className="overflow-hidden rounded-2xl border border-[#E5E1D8] bg-white shadow-xs">
            <div className="flex items-center justify-between gap-3 border-b border-[#EFECE6] p-5">
              <div className="flex items-center gap-3.5">
                <div className="flex h-11 w-11 items-center justify-center rounded-xl bg-[#1C1B19] text-[#FAF9F6]">
                  <ShieldCheck className="h-5 w-5" />
                </div>
                <div>
                  <div className="flex items-center gap-2">
                    <span className="rounded-md bg-[#1C1B19] px-1.5 py-0.5 text-[10px] font-bold uppercase text-[#FAF9F6]">
                      TikTok Shop
                    </span>
                    <h2 className="text-base font-bold text-[#171615]">{data?.tiktok?.store_name || 'TikTok Shop'}</h2>
                  </div>
                  <p className="mt-0.5 text-xs text-[#706B61]">
                    Audit Exact SLA 30 Hari Terakhir
                  </p>
                </div>
              </div>
              <span
                className={`rounded-full px-3 py-1 text-xs font-semibold ${
                  data?.tiktok?.ok
                    ? 'bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200'
                    : 'bg-amber-50 text-amber-800 ring-1 ring-amber-200'
                }`}
              >
                {data?.tiktok?.ok ? 'Live Terhubung' : 'Perlu Cek Token'}
              </span>
            </div>

            {data?.tiktok && (
              <>
                <div className="grid grid-cols-3 divide-x divide-[#EFECE6] border-b border-[#EFECE6] bg-[#FAF9F6] text-center">
                  <div className="py-3.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">Total Order 30H</div>
                    <div className="mt-1 font-mono text-xl font-bold tabular-nums text-[#171615]">
                      {data.tiktok.total_orders.toLocaleString('id-ID')}
                    </div>
                  </div>
                  <div className="py-3.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">Dibatalkan</div>
                    <div className="mt-1 font-mono text-xl font-bold tabular-nums text-amber-700">
                      {data.tiktok.cancelled_count.toLocaleString('id-ID')}
                    </div>
                  </div>
                  <div className="py-3.5">
                    <div className="text-[10px] font-semibold uppercase tracking-wider text-[#706B61]">Retur 30H</div>
                    <div className="mt-1 font-mono text-xl font-bold tabular-nums text-rose-700">
                      {data.tiktok.return_count.toLocaleString('id-ID')}
                    </div>
                  </div>
                </div>

                <div className="divide-y divide-[#F3F0EA] px-5">
                  {data.tiktok.metrics.map((m, idx) => (
                    <div key={idx} className="flex items-center justify-between gap-3 py-3.5 text-xs">
                      <div className="min-w-0">
                        <div className="font-semibold text-[#171615]">{m.label}</div>
                        <div className="mt-0.5 text-[11px] text-[#706B61]">
                          Target Sehat: <span className="font-mono">{m.target_display}</span>
                        </div>
                      </div>
                      <div className="flex shrink-0 items-center gap-2">
                        <span className="font-mono text-sm font-bold tabular-nums text-[#171615]">
                          {m.current_display}
                        </span>
                        {m.passing ? (
                          <CheckCircle2 className="h-4 w-4 text-emerald-600" />
                        ) : (
                          <AlertTriangle className="h-4 w-4 text-rose-600" />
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
