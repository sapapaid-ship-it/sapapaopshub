'use client';

import { useEffect, useMemo, useState } from 'react';
import Link from 'next/link';
import {
  ArrowRight,
  Clock,
  Flame,
  Package,
  Printer,
  ShoppingBag,
  Store,
  Truck,
  Tv,
  X,
  Zap,
  AlertTriangle,
  Boxes,
  TrendingUp,
  TrendingDown,
  PackageCheck,
} from 'lucide-react';
import { formatNumber, formatRupiah } from '@/lib/format';

export interface HourlyPoint {
  hour: number;
  label: string;
  today_omzet: number;
  yesterday_omzet: number;
  today_orders: number;
  yesterday_orders: number;
}

export interface RecentOrderTickerItem {
  id: string;
  order_no: string;
  channel: string;
  store_name: string;
  item_label: string;
  total_qty: number;
  gross_amount: number;
  created_at: string;
  status: string;
  image_url?: string | null;
}

export interface OrderPipelineSummary {
  stage1_to_process: number;
  stage2_to_print: number;
  stage3_to_pickup: number;
  stage4_shipped: number;
  total_queue: number;
  recommended_stage: 0 | 1 | 2 | 3;
  attention_overdue: number;
  attention_low_stock: number;
}

export interface CommandCenterData {
  cutoff_hour: number;
  is_today: boolean;
  hourly_series: HourlyPoint[];
  yesterday_full_omzet: number;
  yesterday_same_hour_omzet: number;
  yesterday_full_orders: number;
  yesterday_same_hour_orders: number;
  omzet_delta_pct: number | null;
  orders_delta_pct: number | null;
  avg_order_value: number;
  peak_hour_label: string;
  peak_omzet: number;
  peak_orders: number;
  recent_orders: RecentOrderTickerItem[];
  order_pipeline: OrderPipelineSummary;
}

interface CommandCenterHeroProps {
  isOwner: boolean;
  loading: boolean;
  periodLabel: string;
  omzetValue: number;
  ordersCount: number;
  pcsCount: number;
  activeStoresCount: number;
  updatedAt?: string;
  commandCenter?: CommandCenterData;
  tvMode: boolean;
  onCloseTvMode: () => void;
  appName: string;
}

function formatCompactRp(n: number): string {
  const abs = Math.abs(n);
  if (abs >= 1_000_000_000) return `Rp ${(n / 1_000_000_000).toFixed(1).replace('.', ',')} M`;
  if (abs >= 1_000_000) return `Rp ${(n / 1_000_000).toFixed(1).replace('.', ',')} jt`;
  if (abs >= 1_000) return `Rp ${Math.round(n / 1_000)} rb`;
  return `Rp ${Math.round(n)}`;
}

function formatRelativeTime(iso: string, nowMs: number): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return 'baru saja';
  const diffSec = Math.max(0, Math.floor((nowMs - ms) / 1000));
  if (diffSec < 60) return 'baru saja';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin} mnt lalu`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr} jam lalu`;
  const diffDay = Math.floor(diffHr / 24);
  return `${diffDay} hari lalu`;
}

function buildSmoothPath(points: Array<{ x: number; y: number }>): string {
  if (points.length === 0) return '';
  if (points.length === 1) return `M ${points[0].x} ${points[0].y}`;
  let d = `M ${points[0].x.toFixed(1)} ${points[0].y.toFixed(1)}`;
  for (let i = 0; i < points.length - 1; i++) {
    const p0 = points[Math.max(0, i - 1)];
    const p1 = points[i];
    const p2 = points[i + 1];
    const p3 = points[Math.min(points.length - 1, i + 2)];
    const cp1x = p1.x + (p2.x - p0.x) / 6;
    const cp1y = p1.y + (p2.y - p0.y) / 6;
    const cp2x = p2.x - (p3.x - p1.x) / 6;
    const cp2y = p2.y - (p3.y - p1.y) / 6;
    d += ` C ${cp1x.toFixed(1)} ${cp1y.toFixed(1)}, ${cp2x.toFixed(1)} ${cp2y.toFixed(1)}, ${p2.x.toFixed(1)} ${p2.y.toFixed(1)}`;
  }
  return d;
}

function HourlyCurveChart({
  series,
  cutoffHour,
  isToday,
  isOwner,
  peakLabel,
  peakOmzet,
  peakOrders,
}: {
  series: HourlyPoint[];
  cutoffHour: number;
  isToday: boolean;
  isOwner: boolean;
  peakLabel: string;
  peakOmzet: number;
  peakOrders: number;
}) {
  const [hoverHour, setHoverHour] = useState<number | null>(null);
  const W = 420;
  const H = 160;
  const PAD_X = 14;
  const PAD_TOP = 16;
  const PAD_BOT = 24;
  const plotW = W - PAD_X * 2;
  const plotH = H - PAD_TOP - PAD_BOT;

  const { todayPts, yestPts, areaPath, lastTodayPt } = useMemo(() => {
    const safeSeries =
      series.length === 24
        ? series
        : Array.from({ length: 24 }, (_, h) => ({
            hour: h,
            label: `${String(h).padStart(2, '0')}.00`,
            today_omzet: 0,
            yesterday_omzet: 0,
            today_orders: 0,
            yesterday_orders: 0,
          }));

    let maxVal = 1;
    for (const p of safeSeries) {
      const a = isOwner ? p.today_omzet : p.today_orders;
      const b = isOwner ? p.yesterday_omzet : p.yesterday_orders;
      if (a > maxVal) maxVal = a;
      if (b > maxVal) maxVal = b;
    }
    const ceiling = maxVal * 1.15;
    const toX = (h: number) => PAD_X + (h / 23) * plotW;
    const toY = (v: number) => PAD_TOP + plotH - (Math.max(0, v) / ceiling) * plotH;

    const yPts = safeSeries.map((p) => ({
      x: toX(p.hour),
      y: toY(isOwner ? p.yesterday_omzet : p.yesterday_orders),
    }));
    const sliceLimit = isToday ? Math.min(24, cutoffHour + 1) : 24;
    const tPts = safeSeries.slice(0, sliceLimit).map((p) => ({
      x: toX(p.hour),
      y: toY(isOwner ? p.today_omzet : p.today_orders),
    }));

    const line = buildSmoothPath(tPts);
    const baseline = PAD_TOP + plotH;
    const area =
      tPts.length >= 2
        ? `${line} L ${tPts[tPts.length - 1].x.toFixed(1)} ${baseline.toFixed(1)} L ${tPts[0].x.toFixed(1)} ${baseline.toFixed(1)} Z`
        : '';

    return {
      todayPts: tPts,
      yestPts: yPts,
      areaPath: area,
      lastTodayPt: tPts[tPts.length - 1] ?? null,
    };
  }, [series, cutoffHour, isToday, isOwner, plotW, plotH]);

  const hovered = hoverHour !== null ? series[hoverHour] : null;

  return (
    <div className="flex flex-col justify-between h-full">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-1">
        <div className="flex items-center gap-2 text-xs">
          <span className="font-semibold text-slate-600">
            {isOwner ? 'Omzet per jam' : 'Pesanan per jam'}
          </span>
          {(isOwner ? peakOmzet > 0 : peakOrders > 0) && (
            <span className="inline-flex items-center gap-1 rounded-full bg-amber-50 border border-amber-200/80 px-2 py-0.5 text-[11px] font-semibold text-amber-800">
              <Flame className="w-3 h-3 text-amber-500" />
              tersibuk {peakLabel} · {isOwner ? formatCompactRp(peakOmzet) : `${peakOrders} pkt`}
            </span>
          )}
        </div>
        <div className="flex items-center gap-3 text-[11px] text-slate-500">
          <span className="inline-flex items-center gap-1.5 font-medium text-slate-700">
            <span className="w-2.5 h-1 rounded-full bg-sky-500" />
            {isToday ? 'Hari ini' : 'Terpilih'}
          </span>
          <span className="inline-flex items-center gap-1.5">
            <span className="w-2.5 h-0.5 border-t border-dashed border-slate-400" />
            Kemarin
          </span>
        </div>
      </div>

      <div className="relative">
        <svg
          viewBox={`0 0 ${W} ${H}`}
          className="w-full h-[155px] overflow-visible select-none"
          role="img"
          aria-label={isOwner ? 'Grafik omzet per jam' : 'Grafik pesanan per jam'}
        >
          <defs>
            <linearGradient id="sapapaHourlyArea" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stopColor="#0EA5E9" stopOpacity="0.26" />
              <stop offset="100%" stopColor="#0EA5E9" stopOpacity="0.01" />
            </linearGradient>
          </defs>

          {/* Subtle horizontal guide lines */}
          {[0.25, 0.5, 0.75, 1].map((frac) => {
            const y = PAD_TOP + plotH * frac;
            return (
              <line
                key={frac}
                x1={PAD_X}
                x2={W - PAD_X}
                y1={y}
                y2={y}
                stroke="#E2E8F0"
                strokeWidth="1"
                strokeDasharray={frac === 1 ? undefined : '2 3'}
              />
            );
          })}

          {/* Yesterday dashed curve */}
          {yestPts.length > 1 && (
            <path
              d={buildSmoothPath(yestPts)}
              fill="none"
              stroke="#94A3B8"
              strokeWidth="1.6"
              strokeDasharray="4 4"
              strokeLinecap="round"
            />
          )}

          {/* Today filled area & solid curve */}
          {areaPath && <path d={areaPath} fill="url(#sapapaHourlyArea)" />}
          {todayPts.length > 1 && (
            <path
              d={buildSmoothPath(todayPts)}
              fill="none"
              stroke="#0284C7"
              strokeWidth="2.5"
              strokeLinecap="round"
            />
          )}

          {/* Pulsing dot at current hour */}
          {lastTodayPt && (
            <g>
              <circle cx={lastTodayPt.x} cy={lastTodayPt.y} r="7" fill="#0EA5E9" fillOpacity="0.22" />
              <circle cx={lastTodayPt.x} cy={lastTodayPt.y} r="3.8" fill="#0284C7" stroke="#FFFFFF" strokeWidth="1.8" />
            </g>
          )}

          {/* Hover hit zones per hour */}
          {series.map((p) => {
            const x = PAD_X + (p.hour / 23) * plotW;
            const slotW = plotW / 23;
            return (
              <rect
                key={p.hour}
                x={x - slotW / 2}
                y={PAD_TOP}
                width={slotW}
                height={plotH}
                fill="transparent"
                onMouseEnter={() => setHoverHour(p.hour)}
                onMouseLeave={() => setHoverHour(null)}
              />
            );
          })}

          {/* Hover vertical guideline */}
          {hoverHour !== null && (
            <line
              x1={PAD_X + (hoverHour / 23) * plotW}
              x2={PAD_X + (hoverHour / 23) * plotW}
              y1={PAD_TOP}
              y2={PAD_TOP + plotH}
              stroke="#0284C7"
              strokeWidth="1"
              strokeDasharray="2 2"
            />
          )}

          {/* X-axis tick labels */}
          {[0, 6, 12, 18, 23].map((h) => (
            <text
              key={h}
              x={PAD_X + (h / 23) * plotW}
              y={H - 5}
              textAnchor="middle"
              className="fill-slate-400 text-[10px] font-medium tabular-nums"
            >
              {String(h).padStart(2, '0')}
            </text>
          ))}
        </svg>

        {hovered && (
          <div className="pointer-events-none absolute top-1 right-1 rounded-xl bg-slate-900/95 text-white px-2.5 py-1.5 text-[11px] shadow-lg tabular-nums">
            <div className="font-bold text-sky-300">Jam {hovered.label} WIB</div>
            <div>
              {isToday ? 'Hari ini' : 'Terpilih'}:{' '}
              <strong>
                {isOwner ? formatRupiah(hovered.today_omzet) : `${hovered.today_orders} paket`}
              </strong>
            </div>
            <div className="text-slate-300">
              Kemarin:{' '}
              {isOwner ? formatRupiah(hovered.yesterday_omzet) : `${hovered.yesterday_orders} paket`}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function getChannelPill(ch: string) {
  const lower = ch.toLowerCase();
  if (lower === 'shopee') return { letter: 'S', bg: 'bg-orange-500 text-white', dot: 'bg-orange-500' };
  if (lower === 'tiktok') return { letter: 'T', bg: 'bg-slate-900 text-white', dot: 'bg-slate-900' };
  if (lower === 'reseller') return { letter: 'R', bg: 'bg-emerald-600 text-white', dot: 'bg-emerald-500' };
  return { letter: 'L', bg: 'bg-sky-600 text-white', dot: 'bg-sky-500' };
}

export default function CommandCenterHero({
  isOwner,
  loading,
  periodLabel,
  omzetValue,
  ordersCount,
  pcsCount,
  activeStoresCount,
  updatedAt,
  commandCenter,
  tvMode,
  onCloseTvMode,
  appName,
}: CommandCenterHeroProps) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [clockWib, setClockWib] = useState('');

  useEffect(() => {
    const tick = () => {
      const now = Date.now();
      setNowMs(now);
      setClockWib(
        new Intl.DateTimeFormat('id-ID', {
          timeZone: 'Asia/Jakarta',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit',
        }).format(new Date(now))
      );
    };
    tick();
    const id = window.setInterval(tick, tvMode ? 1000 : 15_000);
    return () => window.clearInterval(id);
  }, [tvMode]);

  useEffect(() => {
    if (!tvMode) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onCloseTvMode();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [tvMode, onCloseTvMode]);

  const cc = commandCenter;
  const deltaPct = isOwner ? cc?.omzet_delta_pct ?? null : cc?.orders_delta_pct ?? null;
  const isDeltaPositive = deltaPct !== null && deltaPct >= 0;
  const pipe = cc?.order_pipeline;
  const recentOrders = cc?.recent_orders ?? [];

  const stages = [
    {
      num: 1 as const,
      title: 'Menunggu Diproses',
      subtitle: 'Belum atur pengiriman',
      count: pipe?.stage1_to_process ?? 0,
      cta: 'Atur Pengiriman',
      href: '/pesanan',
      icon: Clock,
      iconCls: 'bg-amber-50 text-amber-600',
    },
    {
      num: 2 as const,
      title: 'Menunggu Dicetak',
      subtitle: 'AWB siap, tinggal cetak',
      count: pipe?.stage2_to_print ?? 0,
      cta: 'Cetak Resi Massal',
      href: '/pesanan',
      icon: Printer,
      iconCls: 'bg-sky-50 text-sky-600',
    },
    {
      num: 3 as const,
      title: 'Siap Scan & Pickup',
      subtitle: 'Sudah cetak, siap serah kurir',
      count: pipe?.stage3_to_pickup ?? 0,
      cta: 'Scan & Kirim',
      href: '/resi',
      icon: PackageCheck,
      iconCls: 'bg-indigo-50 text-indigo-600',
    },
    {
      num: 4 as const,
      title: 'Sedang Dikirim',
      subtitle: 'Dalam perjalanan ke pembeli',
      count: pipe?.stage4_shipped ?? 0,
      cta: 'Tracking Aktif',
      href: '/pesanan',
      icon: Truck,
      iconCls: 'bg-emerald-50 text-emerald-600',
    },
  ];

  const mainGrid = (
    <div className="space-y-4">
      {/* BENTO HERO ROW: 8 col Hero Metric + Hourly Curve | 4 col Live Order Feed */}
      <div className="grid grid-cols-1 xl:grid-cols-12 gap-4">
        {/* LEFT HERO CARD */}
        <div className="xl:col-span-8 bg-white rounded-2xl border border-slate-200/90 p-5 sm:p-6 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-stretch">
            {/* Hero numbers */}
            <div className="lg:col-span-6 flex flex-col justify-between space-y-4">
              <div>
                <div className="flex items-center gap-2">
                  <span className="text-[11px] font-bold uppercase tracking-[0.08em] text-sky-700">
                    {isOwner ? `OMZET ${periodLabel.toUpperCase()}` : `PAKET ${periodLabel.toUpperCase()}`}
                  </span>
                  {loading && (
                    <span className="text-[10px] text-slate-400 animate-pulse">memperbarui…</span>
                  )}
                </div>

                <div className="mt-2 flex items-baseline gap-1.5 tabular-nums">
                  {isOwner ? (
                    <p className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900">
                      {formatRupiah(omzetValue)}
                    </p>
                  ) : (
                    <p className="text-3xl sm:text-4xl font-extrabold tracking-tight text-slate-900">
                      {formatNumber(ordersCount)}{' '}
                      <span className="text-lg font-semibold text-slate-400">paket</span>
                    </p>
                  )}
                </div>

                {/* Comparison delta vs yesterday same hour */}
                <div className="mt-2.5 flex flex-wrap items-center gap-2 text-xs">
                  {deltaPct !== null && (
                    <span
                      className={`inline-flex items-center gap-1 rounded-full px-2.5 py-0.5 font-bold tabular-nums ${
                        isDeltaPositive
                          ? 'bg-emerald-50 text-emerald-700 border border-emerald-200/80'
                          : 'bg-rose-50 text-rose-700 border border-rose-200/80'
                      }`}
                    >
                      {isDeltaPositive ? (
                        <TrendingUp className="w-3.5 h-3.5" />
                      ) : (
                        <TrendingDown className="w-3.5 h-3.5" />
                      )}
                      {isDeltaPositive ? '+' : ''}
                      {deltaPct.toFixed(1).replace('.', ',')}%
                    </span>
                  )}
                  <span className="text-slate-500 tabular-nums">
                    {isOwner
                      ? cc && cc.yesterday_same_hour_omzet > 0
                        ? `vs kemarin jam segini (${formatRupiah(cc.yesterday_same_hour_omzet)})`
                        : 'Pantauan real-time semua channel'
                      : cc && cc.yesterday_same_hour_orders > 0
                        ? `vs kemarin jam segini (${formatNumber(cc.yesterday_same_hour_orders)} paket)`
                        : 'Pantauan real-time antrean gudang'}
                  </span>
                </div>

                {isOwner && cc && (
                  <p className="mt-1.5 text-[11.5px] text-slate-500 tabular-nums">
                    Kemarin sehari penuh{' '}
                    <strong className="text-slate-700">
                      {formatRupiah(cc.yesterday_full_omzet)}
                    </strong>
                    {cc.avg_order_value > 0 && (
                      <> · rata-rata {formatRupiah(cc.avg_order_value)}/pesanan</>
                    )}
                  </p>
                )}
              </div>

              {/* 3 Mini-stats strip */}
              <div className="grid grid-cols-3 gap-3 pt-4 border-t border-slate-100 tabular-nums">
                <div>
                  <div className="flex items-center gap-1 text-[11px] text-slate-500">
                    <ShoppingBag className="w-3.5 h-3.5 text-sky-500" />
                    Pesanan
                  </div>
                  <p className="mt-0.5 text-lg font-extrabold text-slate-900">
                    {formatNumber(ordersCount)}
                  </p>
                </div>
                <div>
                  <div className="flex items-center gap-1 text-[11px] text-slate-500">
                    <Package className="w-3.5 h-3.5 text-emerald-500" />
                    Produk Terjual
                  </div>
                  <p className="mt-0.5 text-lg font-extrabold text-slate-900">
                    {formatNumber(pcsCount)}
                  </p>
                </div>
                <div>
                  <div className="flex items-center gap-1 text-[11px] text-slate-500">
                    <Store className="w-3.5 h-3.5 text-indigo-500" />
                    Toko Aktif
                  </div>
                  <p className="mt-0.5 text-lg font-extrabold text-slate-900">
                    {formatNumber(activeStoresCount)}
                  </p>
                </div>
              </div>
            </div>

            {/* Hourly Bezier Chart */}
            <div className="lg:col-span-6 lg:border-l lg:border-slate-100 lg:pl-6 flex flex-col justify-center">
              <HourlyCurveChart
                series={cc?.hourly_series ?? []}
                cutoffHour={cc?.cutoff_hour ?? 12}
                isToday={cc?.is_today ?? true}
                isOwner={isOwner}
                peakLabel={cc?.peak_hour_label ?? '12.00'}
                peakOmzet={cc?.peak_omzet ?? 0}
                peakOrders={cc?.peak_orders ?? 0}
              />
            </div>
          </div>
        </div>

        {/* RIGHT LIVE ORDER TICKER */}
        <div className="xl:col-span-4 bg-white rounded-2xl border border-slate-200/90 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)] flex flex-col">
          <div className="flex items-center justify-between mb-3">
            <h2 className="text-sm font-bold text-slate-900">Baru masuk</h2>
            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-emerald-700">
              <span className="relative flex h-2 w-2">
                <span className="animate-ping absolute inline-flex h-full w-full rounded-full bg-emerald-400 opacity-75" />
                <span className="relative inline-flex rounded-full h-2 w-2 bg-emerald-500" />
              </span>
              langsung
            </span>
          </div>

          <div className="flex-1 divide-y divide-slate-100">
            {recentOrders.length === 0 ? (
              <div className="py-10 text-center text-xs text-slate-400">
                Belum ada pesanan masuk pada filter ini.
              </div>
            ) : (
              recentOrders.slice(0, 5).map((ord) => {
                const pill = getChannelPill(ord.channel);
                return (
                  <Link
                    key={ord.id}
                    href="/pesanan"
                    className="flex items-center gap-3 py-2.5 first:pt-0.5 last:pb-0 hover:bg-slate-50/80 -mx-2 px-2 rounded-xl transition-colors"
                  >
                    <div className="relative w-10 h-10 shrink-0">
                      {ord.image_url ? (
                        // eslint-disable-next-line @next/next/no-img-element
                        <img
                          src={ord.image_url}
                          alt={ord.item_label}
                          loading="lazy"
                          decoding="async"
                          className="w-10 h-10 rounded-xl border border-slate-200/90 bg-slate-50 object-cover shadow-2xs"
                        />
                      ) : (
                        <div
                          className={`w-10 h-10 rounded-xl ${pill.bg} text-xs font-extrabold flex items-center justify-center shadow-xs`}
                        >
                          {pill.letter}
                        </div>
                      )}
                      {ord.image_url && (
                        <span
                          className={`absolute -bottom-1 -right-1 w-4 h-4 rounded-md ${pill.bg} text-[9px] font-extrabold flex items-center justify-center ring-2 ring-white`}
                        >
                          {pill.letter}
                        </span>
                      )}
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-bold text-slate-900 truncate">
                        {ord.item_label}
                        {ord.total_qty > 1 ? ` ×${ord.total_qty}` : ''}
                      </p>
                      <div className="mt-0.5 flex items-center gap-1.5 text-[11px] text-slate-500 truncate">
                        <span className={`w-1.5 h-1.5 rounded-full ${pill.dot} shrink-0`} />
                        <span className="truncate">{ord.store_name}</span>
                      </div>
                    </div>
                    <div className="text-right shrink-0 tabular-nums">
                      {isOwner && ord.gross_amount > 0 ? (
                        <p className="text-xs font-bold text-slate-900">
                          {formatRupiah(ord.gross_amount)}
                        </p>
                      ) : (
                        <p className="text-[11px] font-semibold text-sky-700">
                          {ord.total_qty} pcs
                        </p>
                      )}
                      <p className="text-[10.5px] text-slate-400">
                        {formatRelativeTime(ord.created_at, nowMs)}
                      </p>
                    </div>
                  </Link>
                );
              })
            )}
          </div>
        </div>
      </div>

      {/* ALUR PESANAN 4-TAHAP + PERLU PERHATIAN */}
      <div className="bg-white rounded-2xl border border-slate-200/90 p-5 shadow-[0_1px_2px_rgba(15,23,42,0.03)]">
        <div className="flex flex-wrap items-center justify-between gap-2 mb-4">
          <div className="flex items-center gap-2.5">
            <div className="w-9 h-9 rounded-xl bg-sky-50 text-sky-600 flex items-center justify-center">
              <Zap className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">Alur Pesanan</h2>
              <p className="text-xs text-slate-500">
                Dari pesanan masuk sampai terkirim ke pembeli
              </p>
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 rounded-full bg-sky-50 border border-sky-200/80 px-3 py-1 text-xs font-bold text-sky-700 tabular-nums">
            <Zap className="w-3.5 h-3.5" />
            {formatNumber(pipe?.total_queue ?? 0)} dalam antrean
          </span>
        </div>

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 tabular-nums">
          {stages.map((st) => {
            const Icon = st.icon;
            const isRecommended = pipe?.recommended_stage === st.num && st.count > 0;
            return (
              <Link
                key={st.num}
                href={st.href}
                className={`group relative rounded-2xl p-4 border transition-all flex flex-col justify-between ${
                  isRecommended
                    ? 'border-amber-400 bg-amber-50/30 shadow-sm ring-1 ring-amber-300/60'
                    : 'border-slate-200/90 bg-white hover:border-sky-300 hover:bg-sky-50/20'
                }`}
              >
                {isRecommended && (
                  <span className="absolute -top-2.5 right-3 inline-flex items-center gap-1 rounded-full bg-amber-400 px-2.5 py-0.5 text-[10px] font-extrabold uppercase tracking-wide text-slate-950 shadow-xs">
                    <Zap className="w-2.5 h-2.5" />
                    Mulai Dari Sini
                  </span>
                )}
                <div className="flex items-center justify-between">
                  <div className={`w-8 h-8 rounded-xl flex items-center justify-center ${st.iconCls}`}>
                    <Icon className="w-4 h-4" />
                  </div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    TAHAP {st.num}
                  </span>
                </div>

                <div className="mt-3">
                  <p className="text-2xl font-extrabold text-slate-900">
                    {formatNumber(st.count)}
                  </p>
                  <p className="mt-0.5 text-xs font-bold text-slate-800">{st.title}</p>
                  <p className="text-[11px] text-slate-500">{st.subtitle}</p>
                </div>

                <div
                  className={`mt-3 pt-2.5 border-t flex items-center justify-between text-[11px] font-bold ${
                    isRecommended
                      ? 'border-amber-200/80 text-amber-800'
                      : 'border-slate-100 text-sky-700 group-hover:text-sky-800'
                  }`}
                >
                  <span>{st.cta}</span>
                  <ArrowRight className="w-3.5 h-3.5 transition-transform group-hover:translate-x-0.5" />
                </div>
              </Link>
            );
          })}

          {/* Kotak ke-5: Perlu Perhatian */}
          <div className="rounded-2xl p-4 border border-dashed border-slate-200 bg-slate-50/70 flex flex-col justify-between space-y-3">
            <div className="text-xs font-bold text-slate-700">Perlu perhatian</div>
            <div className="space-y-2">
              <Link
                href="/retur"
                className="flex items-center gap-2 rounded-xl bg-white border border-slate-200/80 px-3 py-2 text-xs hover:border-amber-300 transition-colors"
              >
                <AlertTriangle
                  className={`w-4 h-4 shrink-0 ${
                    (pipe?.attention_overdue ?? 0) > 0 ? 'text-rose-500' : 'text-slate-400'
                  }`}
                />
                <span className="font-extrabold text-slate-900">
                  {formatNumber(pipe?.attention_overdue ?? 0)}
                </span>
                <span className="text-slate-500 truncate">retur &gt;7 hari</span>
              </Link>
              <Link
                href="/stok"
                className="flex items-center gap-2 rounded-xl bg-white border border-slate-200/80 px-3 py-2 text-xs hover:border-rose-300 transition-colors"
              >
                <Boxes
                  className={`w-4 h-4 shrink-0 ${
                    (pipe?.attention_low_stock ?? 0) > 0 ? 'text-amber-500' : 'text-slate-400'
                  }`}
                />
                <span className="font-extrabold text-slate-900">
                  {formatNumber(pipe?.attention_low_stock ?? 0)}
                </span>
                <span className="text-slate-500 truncate">kekurangan stok</span>
              </Link>
            </div>
            {updatedAt && (
              <p className="text-[10px] text-slate-400">
                Live sync aktif · {clockWib || 'WIB'}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );

  if (tvMode) {
    return (
      <div className="fixed inset-0 z-[70] bg-slate-50 overflow-y-auto p-5 sm:p-8 flex flex-col gap-6">
        <div className="flex flex-wrap items-center justify-between gap-4 border-b border-slate-200 pb-4">
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-xl bg-sky-600 text-white flex items-center justify-center shadow-sm">
              <Tv className="w-5 h-5" />
            </div>
            <div>
              <h1 className="text-xl font-extrabold text-slate-900 tracking-tight">
                {appName} · Mode TV Operasional
              </h1>
              <p className="text-xs text-slate-500">
                Auto-refresh tiap 30 detik · Tekan ESC untuk keluar
              </p>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="inline-flex items-center gap-2 rounded-full bg-emerald-50 border border-emerald-200 px-3.5 py-1.5 text-sm font-bold text-emerald-700 tabular-nums">
              <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 animate-pulse" />
              LIVE · {clockWib} WIB
            </span>
            <button
              type="button"
              onClick={onCloseTvMode}
              className="inline-flex items-center gap-1.5 rounded-xl bg-slate-900 px-4 py-2 text-xs font-bold text-white hover:bg-slate-800"
            >
              <X className="w-4 h-4" />
              Keluar Mode TV
            </button>
          </div>
        </div>
        <div className="max-w-[1600px] w-full mx-auto flex-1 flex flex-col justify-center">
          {mainGrid}
        </div>
      </div>
    );
  }

  return mainGrid;
}
