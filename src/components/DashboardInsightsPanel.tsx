'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  AlertTriangle,
  ArrowRight,
  BellRing,
  Boxes,
  Factory,
  Scale,
  TrendingUp,
  RotateCcw,
  ShieldCheck,
  ShieldAlert,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import { getClientCache, setClientCache } from '@/lib/client-cache';

interface TrendPoint {
  date: string;
  omzet: number;
  admin_fee: number;
  hpp: number;
  ads: number;
  profit_bersih: number;
}

interface InsightsResponse {
  ok: boolean;
  is_demo?: boolean;
  action_center: {
    return_discrepancies: {
      count: number;
      items: Array<{
        id: string;
        order_no: string;
        tracking_no: string;
        channel: string;
        marketplace_status: string;
        refund_amount: number;
      }>;
    };
    negative_settlements: {
      count: number;
      total_minus: number;
      items: Array<{
        id: string;
        order_no: string;
        channel: string;
        store_name: string;
        settlement_amount: number;
        reason_detail: string;
      }>;
    };
    konveksi_due: {
      count: number;
      total_remaining: number;
      items: Array<{
        id: string;
        po_number: string;
        supplier_name: string;
        due_date: string;
        remaining_amount: number;
        is_overdue: boolean;
      }>;
    };
    low_stock_critical: {
      count: number;
      items: Array<{
        sku: string;
        product_name: string;
        color: string;
        size: string;
        stock_qty: number;
        min_stock_alert: number;
      }>;
    };
    unregistered_products?: {
      count: number;
      total_orders: number;
      total_qty: number;
      items: Array<{
        sku: string;
        product_name: string;
        order_count: number;
        total_qty: number;
        latest_order_no: string;
        latest_date: string;
        store_name: string;
      }>;
    };
  };
  trend: {
    start_date: string;
    end_date: string;
    series: TrendPoint[];
  };
  true_roas: {
    omzet: number;
    total_ads: number;
    actual_roas: number;
    margin_before_ads_pct: number;
    break_even_roas: number;
    net_profit_real: number;
    is_profitable_ads: boolean;
  } | null;
}

interface Props {
  startDate: string;
  endDate: string;
  store: string;
}

function formatShortDate(ymd: string): string {
  const parts = ymd.split('-');
  if (parts.length !== 3) return ymd;
  return `${parts[2]}/${parts[1]}`;
}

export default function DashboardInsightsPanel({ startDate, endDate, store }: Props) {
  const [trendDays, setTrendDays] = useState<14 | 30>(14);
  const [data, setData] = useState<InsightsResponse | null>(null);
  const [expandedCard, setExpandedCard] = useState<
    'none' | 'retur' | 'minus' | 'konveksi' | 'stok' | 'unregistered'
  >('none');
  const [hoveredIdx, setHoveredIdx] = useState<number | null>(null);

  useEffect(() => {
    let active = true;
    const qs = new URLSearchParams({
      start_date: startDate,
      end_date: endDate,
      store,
      days: String(trendDays),
    }).toString();
    const cacheKey = `dashboard_insights:${qs}`;
    const cached = getClientCache<InsightsResponse>(cacheKey, 90_000);
    if (cached) setData(cached);

    fetch(`/api/dashboard/insights?${qs}`, { cache: 'no-store' })
      .then((r) => r.json())
      .then((json) => {
        if (active && json?.ok) {
          setData(json);
          setClientCache(cacheKey, json);
        }
      })
      .catch(() => {});

    return () => {
      active = false;
    };
  }, [startDate, endDate, store, trendDays]);

  if (!data) return null;

  const ac = data.action_center;
  const unreg = ac.unregistered_products ?? {
    count: 0,
    total_orders: 0,
    total_qty: 0,
    items: [],
  };
  const totalUrgent =
    ac.return_discrepancies.count +
    ac.negative_settlements.count +
    ac.konveksi_due.count +
    ac.low_stock_critical.count +
    unreg.count;

  const series = data.trend?.series ?? [];
  const maxVal = Math.max(
    1,
    ...series.map((p) => Math.max(p.omzet, p.ads, Math.abs(p.profit_bersih)))
  );
  const chartW = 720;
  const chartH = 210;
  const padL = 12;
  const padR = 12;
  const padT = 16;
  const padB = 28;
  const plotW = chartW - padL - padR;
  const plotH = chartH - padT - padB;
  const stepX = series.length > 0 ? plotW / series.length : plotW;
  const barW = Math.max(6, Math.min(20, stepX * 0.42));

  const profitLinePoints = series
    .map((p, i) => {
      const cx = padL + i * stepX + stepX / 2;
      const clamped = Math.max(0, p.profit_bersih);
      const cy = padT + plotH - (clamped / maxVal) * plotH;
      return `${cx.toFixed(1)},${cy.toFixed(1)}`;
    })
    .join(' ');

  const hoveredPoint = hoveredIdx !== null ? series[hoveredIdx] ?? null : null;

  return (
    <div className="space-y-5">
      {/* 1. ACTION CENTER / RADAR MASALAH HARIAN */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <div
              className={`p-2 rounded-xl ${
                totalUrgent > 0
                  ? 'bg-rose-100 text-rose-700'
                  : 'bg-emerald-100 text-emerald-700'
              }`}
            >
              <BellRing className="w-4 h-4" />
            </div>
            <div>
              <h2 className="text-sm font-bold text-slate-900">
                Action Center — Radar Masalah Wajib Ditindak
              </h2>
              <p className="text-xs text-slate-500">
                {totalUrgent > 0
                  ? `${totalUrgent} item prioritas perlu pengecekan sebelum batas klaim / jatuh tempo terlewat.`
                  : 'Semua indikator aman! Tidak ada selisih klaim, minus, atau tagihan jatuh tempo.'}
              </p>
            </div>
          </div>
          <span
            className={`px-2.5 py-1 rounded-full text-xs font-bold w-fit ${
              totalUrgent > 0
                ? 'bg-rose-50 text-rose-700 border border-rose-200'
                : 'bg-emerald-50 text-emerald-700 border border-emerald-200'
            }`}
          >
            {totalUrgent > 0 ? `${totalUrgent} Perlu Aksi` : 'Semua Aman'}
          </span>
        </div>

        {/* Banner Notice: Pesanan Mengandung Produk Belum Terdaftar di Master Produk */}
        {unreg.count > 0 && (
          <div
            onClick={() =>
              setExpandedCard(
                expandedCard === 'unregistered' ? 'none' : 'unregistered'
              )
            }
            className={`cursor-pointer rounded-xl p-3.5 border-2 border-amber-300 bg-amber-50/90 hover:border-amber-400 transition-all flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
              expandedCard === 'unregistered' ? 'ring-2 ring-amber-300' : ''
            }`}
          >
            <div className="flex items-start gap-2.5">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
              <div className="text-xs">
                <div className="font-bold text-amber-950">
                  {unreg.count} Produk / SKU pada Pesanan Belum Ada di Daftar Master Produk!
                </div>
                <div className="text-amber-900/90 mt-0.5">
                  Terdapat di {unreg.total_orders} pesanan ({unreg.total_qty} pcs) — stok &amp; HPP tidak terpotong otomatis sebelum didaftarkan. Klik untuk lihat daftar SKU.
                </div>
              </div>
            </div>
            <Link
              href="/produk"
              onClick={(e) => e.stopPropagation()}
              className="inline-flex items-center gap-1 px-3 py-1.5 rounded-lg bg-amber-600 text-white text-xs font-bold hover:bg-amber-700 shrink-0 w-fit"
            >
              Tambah di Master Produk <ArrowRight className="w-3.5 h-3.5" />
            </Link>
          </div>
        )}

        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          {/* Card A: Selisih Klaim Retur */}
          <div
            onClick={() =>
              setExpandedCard(expandedCard === 'retur' ? 'none' : 'retur')
            }
            className={`cursor-pointer rounded-xl p-3.5 border transition-all ${
              ac.return_discrepancies.count > 0
                ? 'bg-rose-50/70 border-rose-200 hover:border-rose-400'
                : 'bg-slate-50 border-slate-200'
            } ${expandedCard === 'retur' ? 'ring-2 ring-rose-300' : ''}`}
          >
            <div className="flex items-center justify-between text-xs font-bold text-rose-800">
              <span className="flex items-center gap-1.5">
                <RotateCcw className="w-3.5 h-3.5" />
                Selisih Klaim Retur
              </span>
              <Link
                href="/resi"
                onClick={(e) => e.stopPropagation()}
                className="text-[11px] text-indigo-700 hover:underline inline-flex items-center gap-0.5"
              >
                Buka <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
            <div className="text-2xl font-bold text-slate-900 mt-1">
              {ac.return_discrepancies.count}{' '}
              <span className="text-xs font-normal text-slate-500">paket</span>
            </div>
            <div className="text-[11px] text-slate-600 mt-0.5">
              MP klaim selesai tapi belum scan kantor
            </div>
          </div>

          {/* Card B: Pesanan Minus Rekonsiliasi */}
          <div
            onClick={() =>
              setExpandedCard(expandedCard === 'minus' ? 'none' : 'minus')
            }
            className={`cursor-pointer rounded-xl p-3.5 border transition-all ${
              ac.negative_settlements.count > 0
                ? 'bg-amber-50/70 border-amber-200 hover:border-amber-400'
                : 'bg-slate-50 border-slate-200'
            } ${expandedCard === 'minus' ? 'ring-2 ring-amber-300' : ''}`}
          >
            <div className="flex items-center justify-between text-xs font-bold text-amber-900">
              <span className="flex items-center gap-1.5">
                <Scale className="w-3.5 h-3.5" />
                Pesanan Minus (Rekon)
              </span>
              <Link
                href="/rekonsiliasi"
                onClick={(e) => e.stopPropagation()}
                className="text-[11px] text-indigo-700 hover:underline inline-flex items-center gap-0.5"
              >
                Buka <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
            <div className="text-2xl font-bold text-slate-900 mt-1">
              {ac.negative_settlements.count}{' '}
              <span className="text-xs font-normal text-slate-500">order</span>
            </div>
            <div className="text-[11px] text-rose-700 font-semibold mt-0.5">
              {ac.negative_settlements.total_minus < 0
                ? formatRupiah(ac.negative_settlements.total_minus)
                : 'Tidak ada selisih terbuka'}
            </div>
          </div>

          {/* Card C: Tagihan Konveksi Jatuh Tempo */}
          <div
            onClick={() =>
              setExpandedCard(expandedCard === 'konveksi' ? 'none' : 'konveksi')
            }
            className={`cursor-pointer rounded-xl p-3.5 border transition-all ${
              ac.konveksi_due.count > 0
                ? 'bg-orange-50/70 border-orange-200 hover:border-orange-400'
                : 'bg-slate-50 border-slate-200'
            } ${expandedCard === 'konveksi' ? 'ring-2 ring-orange-300' : ''}`}
          >
            <div className="flex items-center justify-between text-xs font-bold text-orange-900">
              <span className="flex items-center gap-1.5">
                <Factory className="w-3.5 h-3.5" />
                Konveksi Jatuh Tempo
              </span>
              <Link
                href="/konveksi"
                onClick={(e) => e.stopPropagation()}
                className="text-[11px] text-indigo-700 hover:underline inline-flex items-center gap-0.5"
              >
                Buka <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
            <div className="text-2xl font-bold text-slate-900 mt-1">
              {ac.konveksi_due.count}{' '}
              <span className="text-xs font-normal text-slate-500">nota</span>
            </div>
            <div className="text-[11px] text-orange-800 font-semibold mt-0.5">
              {ac.konveksi_due.total_remaining > 0
                ? `Sisa: ${formatRupiah(ac.konveksi_due.total_remaining)}`
                : 'Tidak ada tagihan mendesak'}
            </div>
          </div>

          {/* Card D: Stok Kritis / Restock */}
          <div
            onClick={() =>
              setExpandedCard(expandedCard === 'stok' ? 'none' : 'stok')
            }
            className={`cursor-pointer rounded-xl p-3.5 border transition-all ${
              ac.low_stock_critical.count > 0
                ? 'bg-indigo-50/70 border-indigo-200 hover:border-indigo-400'
                : 'bg-slate-50 border-slate-200'
            } ${expandedCard === 'stok' ? 'ring-2 ring-indigo-300' : ''}`}
          >
            <div className="flex items-center justify-between text-xs font-bold text-indigo-900">
              <span className="flex items-center gap-1.5">
                <Boxes className="w-3.5 h-3.5" />
                Stok Kritis &amp; Restock
              </span>
              <Link
                href="/stok"
                onClick={(e) => e.stopPropagation()}
                className="text-[11px] text-indigo-700 hover:underline inline-flex items-center gap-0.5"
              >
                Restock <ArrowRight className="w-3 h-3" />
              </Link>
            </div>
            <div className="text-2xl font-bold text-slate-900 mt-1">
              {ac.low_stock_critical.count}{' '}
              <span className="text-xs font-normal text-slate-500">SKU</span>
            </div>
            <div className="text-[11px] text-slate-600 mt-0.5">
              Klik untuk lihat SKU &amp; buat PO konveksi
            </div>
          </div>
        </div>

        {/* Detail Cepat saat salah satu kartu diklik */}
        {expandedCard !== 'none' && (
          <div className="p-3.5 rounded-xl bg-slate-50 border border-slate-200 text-xs space-y-2">
            {expandedCard === 'retur' && (
              <>
                <div className="font-bold text-slate-800">
                  5 Paket Terbaru (Marketplace Klaim Selesai tapi Belum Scan Kantor):
                </div>
                {ac.return_discrepancies.items.length === 0 ? (
                  <div className="text-slate-500">Tidak ada selisih retur.</div>
                ) : (
                  <div className="space-y-1">
                    {ac.return_discrepancies.items.map((it) => (
                      <div
                        key={it.id}
                        className="flex items-center justify-between gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-200"
                      >
                        <div>
                          <span className="font-mono font-bold text-slate-900">
                            {it.tracking_no || it.order_no}
                          </span>{' '}
                          <span className="uppercase text-[10px] font-bold text-indigo-600">
                            ({it.channel})
                          </span>{' '}
                          <span className="text-rose-700">— {it.marketplace_status}</span>
                        </div>
                        <span className="font-semibold text-slate-700">
                          {formatRupiah(it.refund_amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {expandedCard === 'minus' && (
              <>
                <div className="font-bold text-slate-800">
                  5 Pesanan Minus Terbesar Belum Di-Take Action:
                </div>
                {ac.negative_settlements.items.length === 0 ? (
                  <div className="text-slate-500">Tidak ada pesanan minus terbuka.</div>
                ) : (
                  <div className="space-y-1">
                    {ac.negative_settlements.items.map((it) => (
                      <div
                        key={it.id}
                        className="flex items-center justify-between gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-200"
                      >
                        <div className="truncate">
                          <span className="font-mono font-bold text-slate-900">
                            {it.order_no}
                          </span>{' '}
                          <span className="text-slate-500">({it.store_name})</span>{' '}
                          <span className="text-slate-600">— {it.reason_detail}</span>
                        </div>
                        <span className="font-bold text-rose-700 shrink-0">
                          {formatRupiah(it.settlement_amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {expandedCard === 'konveksi' && (
              <>
                <div className="font-bold text-slate-800">
                  Tagihan Konveksi Jatuh Tempo ≤ 3 Hari / Lewat:
                </div>
                {ac.konveksi_due.items.length === 0 ? (
                  <div className="text-slate-500">Tidak ada tagihan jatuh tempo dekat.</div>
                ) : (
                  <div className="space-y-1">
                    {ac.konveksi_due.items.map((it) => (
                      <div
                        key={it.id}
                        className="flex items-center justify-between gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-200"
                      >
                        <div>
                          <span className="font-mono font-bold text-slate-900">
                            {it.po_number}
                          </span>{' '}
                          <span>• {it.supplier_name}</span>{' '}
                          <span
                            className={`ml-1 px-1.5 py-0.5 rounded text-[10px] font-bold ${
                              it.is_overdue
                                ? 'bg-rose-100 text-rose-700'
                                : 'bg-amber-100 text-amber-800'
                            }`}
                          >
                            JT: {it.due_date} {it.is_overdue ? '(LEWAT!)' : ''}
                          </span>
                        </div>
                        <span className="font-bold text-orange-700">
                          {formatRupiah(it.remaining_amount)}
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {expandedCard === 'stok' && (
              <>
                <div className="font-bold text-slate-800">SKU Stok Menipis Teratas:</div>
                {ac.low_stock_critical.items.length === 0 ? (
                  <div className="text-slate-500">Semua stok di atas batas minimum.</div>
                ) : (
                  <div className="space-y-1">
                    {ac.low_stock_critical.items.map((it) => (
                      <div
                        key={it.sku}
                        className="flex items-center justify-between gap-2 bg-white px-3 py-1.5 rounded-lg border border-slate-200"
                      >
                        <div>
                          <span className="font-mono font-bold text-indigo-700">
                            {it.sku}
                          </span>{' '}
                          <span>
                            • {it.product_name} ({it.color}/{it.size})
                          </span>
                        </div>
                        <span className="font-bold text-rose-700">
                          Sisa {it.stock_qty} pcs (Min {it.min_stock_alert})
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}

            {expandedCard === 'unregistered' && (
              <>
                <div className="flex items-center justify-between gap-2">
                  <div className="font-bold text-amber-950">
                    Produk / SKU Pesanan yang Belum Terdaftar di Master Produk (Top 10):
                  </div>
                  <Link
                    href="/produk"
                    className="text-indigo-700 font-semibold hover:underline"
                  >
                    Buka Master Produk →
                  </Link>
                </div>
                {unreg.items.length === 0 ? (
                  <div className="text-slate-500">Semua produk pesanan sudah terdaftar di katalog.</div>
                ) : (
                  <div className="space-y-1">
                    {unreg.items.map((it, idx) => (
                      <div
                        key={`${it.sku}-${idx}`}
                        className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 bg-white px-3 py-1.5 rounded-lg border border-amber-200"
                      >
                        <div className="truncate">
                          <span className="font-mono font-bold text-rose-700">
                            {it.sku}
                          </span>{' '}
                          <span className="text-slate-700">• {it.product_name}</span>{' '}
                          <span className="text-[10px] text-slate-400">
                            ({it.store_name} • terakhir {it.latest_date})
                          </span>
                        </div>
                        <span className="font-bold text-amber-900 shrink-0">
                          {it.order_count} baris • {it.total_qty} pcs
                        </span>
                      </div>
                    ))}
                  </div>
                )}
              </>
            )}
          </div>
        )}
      </div>

      {/* 2. GRAFIK TREN HARIAN & TRUE ROAS (BREAK-EVEN ROAS) — KHUSUS OWNER */}
      {data.true_roas && series.length > 0 && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
          {/* Grafik Tren Omzet vs Ads vs Profit */}
          <div className="lg:col-span-2 bg-white rounded-2xl border border-slate-200 shadow-xs p-5 space-y-3">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
              <div>
                <h2 className="text-sm font-bold text-slate-900 flex items-center gap-2">
                  <TrendingUp className="w-4 h-4 text-indigo-600" />
                  Grafik Tren Harian: Omzet vs Biaya Ads vs Profit Bersih
                </h2>
                <p className="text-xs text-slate-500">
                  Periode {data.trend.start_date} s/d {data.trend.end_date} (arahkan kursor ke batang grafik untuk detail harian)
                </p>
              </div>
              <div className="inline-flex rounded-xl bg-slate-100 p-0.5 text-xs">
                <button
                  type="button"
                  onClick={() => setTrendDays(14)}
                  className={`px-2.5 py-1 rounded-lg font-semibold ${
                    trendDays === 14
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  14 Hari
                </button>
                <button
                  type="button"
                  onClick={() => setTrendDays(30)}
                  className={`px-2.5 py-1 rounded-lg font-semibold ${
                    trendDays === 30
                      ? 'bg-indigo-600 text-white'
                      : 'text-slate-600 hover:text-slate-900'
                  }`}
                >
                  30 Hari
                </button>
              </div>
            </div>

            {/* Legenda + Hover Info */}
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                  <span className="w-2.5 h-2.5 rounded-xs bg-indigo-500 inline-block" />
                  Omzet Kotor
                </span>
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                  <span className="w-2.5 h-2.5 rounded-xs bg-rose-400 inline-block" />
                  Biaya Ads
                </span>
                <span className="inline-flex items-center gap-1.5 font-semibold text-slate-700">
                  <span className="w-3 h-0.5 bg-emerald-600 inline-block" />
                  Profit Bersih
                </span>
              </div>
              {hoveredPoint && (
                <div className="px-2.5 py-1 rounded-lg bg-slate-900 text-white font-medium flex flex-wrap gap-2">
                  <span>{hoveredPoint.date}</span>
                  <span>Omzet: {formatRupiah(hoveredPoint.omzet)}</span>
                  <span className="text-rose-300">Ads: {formatRupiah(hoveredPoint.ads)}</span>
                  <span className="text-emerald-300">
                    Profit: {formatRupiah(hoveredPoint.profit_bersih)}
                  </span>
                </div>
              )}
            </div>

            {/* Pure SVG Responsive Chart (0 external chart library overhead!) */}
            <div className="w-full overflow-x-auto">
              <svg
                viewBox={`0 0 ${chartW} ${chartH}`}
                className="w-full h-52 select-none"
                role="img"
                aria-label="Grafik tren harian omzet, iklan ads, dan profit bersih"
              >
                {/* Gridlines horizontal */}
                {[0, 0.25, 0.5, 0.75, 1].map((ratio) => {
                  const y = padT + plotH * (1 - ratio);
                  return (
                    <line
                      key={ratio}
                      x1={padL}
                      x2={chartW - padR}
                      y1={y}
                      y2={y}
                      stroke="#e2e8f0"
                      strokeDasharray={ratio === 0 ? undefined : '3 3'}
                    />
                  );
                })}

                {/* Batang Omzet & Ads per hari */}
                {series.map((p, i) => {
                  const cx = padL + i * stepX + stepX / 2;
                  const omzetH = (p.omzet / maxVal) * plotH;
                  const adsH = (p.ads / maxVal) * plotH;
                  const isHovered = hoveredIdx === i;
                  const showLabel =
                    series.length <= 15 || i % 3 === 0 || i === series.length - 1;

                  return (
                    <g
                      key={p.date}
                      onMouseEnter={() => setHoveredIdx(i)}
                      onMouseLeave={() => setHoveredIdx(null)}
                      className="cursor-pointer"
                    >
                      <rect
                        x={padL + i * stepX}
                        y={padT}
                        width={stepX}
                        height={plotH}
                        fill={isHovered ? '#eef2ff' : 'transparent'}
                      />
                      {/* Omzet Bar */}
                      <rect
                        x={cx - barW * 0.65}
                        y={padT + plotH - omzetH}
                        width={barW}
                        height={Math.max(1, omzetH)}
                        rx={3}
                        fill={isHovered ? '#4338ca' : '#6366f1'}
                        opacity={0.85}
                      />
                      {/* Ads Bar */}
                      <rect
                        x={cx + barW * 0.1}
                        y={padT + plotH - adsH}
                        width={Math.max(4, barW * 0.55)}
                        height={Math.max(0, adsH)}
                        rx={2}
                        fill="#fb7185"
                        opacity={0.9}
                      />
                      {showLabel && (
                        <text
                          x={cx}
                          y={chartH - 8}
                          textAnchor="middle"
                          fontSize="9"
                          fill="#64748b"
                        >
                          {formatShortDate(p.date)}
                        </text>
                      )}
                    </g>
                  );
                })}

                {/* Garis Profit Bersih */}
                {series.length > 1 && (
                  <polyline
                    fill="none"
                    stroke="#059669"
                    strokeWidth="2.5"
                    strokeLinecap="round"
                    strokeLinejoin="round"
                    points={profitLinePoints}
                  />
                )}
                {series.map((p, i) => {
                  const cx = padL + i * stepX + stepX / 2;
                  const cy = padT + plotH - (Math.max(0, p.profit_bersih) / maxVal) * plotH;
                  return (
                    <circle
                      key={`pt-${p.date}`}
                      cx={cx}
                      cy={cy}
                      r={hoveredIdx === i ? 4.5 : 2.8}
                      fill={p.profit_bersih < 0 ? '#e11d48' : '#059669'}
                      stroke="#ffffff"
                      strokeWidth="1.2"
                    />
                  );
                })}
              </svg>
            </div>
          </div>

          {/* Kartu True ROAS vs Break-Even ROAS */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs p-5 flex flex-col justify-between space-y-4">
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-bold text-slate-900">
                  True ROAS vs Break-Even
                </h3>
                <span
                  className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[11px] font-bold ${
                    data.true_roas.is_profitable_ads
                      ? 'bg-emerald-100 text-emerald-700'
                      : 'bg-rose-100 text-rose-700'
                  }`}
                >
                  {data.true_roas.is_profitable_ads ? (
                    <>
                      <ShieldCheck className="w-3.5 h-3.5" />
                      Ads Sehat
                    </>
                  ) : (
                    <>
                      <ShieldAlert className="w-3.5 h-3.5" />
                      Waspada Boncos
                    </>
                  )}
                </span>
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <div className="p-3 rounded-xl bg-indigo-50 border border-indigo-200">
                  <div className="text-[11px] font-semibold text-indigo-700">
                    ROAS Aktual
                  </div>
                  <div className="text-2xl font-bold text-indigo-950 mt-0.5">
                    {data.true_roas.actual_roas > 0
                      ? `${data.true_roas.actual_roas}x`
                      : '-'}
                  </div>
                </div>
                <div className="p-3 rounded-xl bg-amber-50 border border-amber-200">
                  <div className="text-[11px] font-semibold text-amber-800">
                    Break-Even ROAS
                  </div>
                  <div className="text-2xl font-bold text-amber-950 mt-0.5">
                    {data.true_roas.break_even_roas > 0
                      ? `${data.true_roas.break_even_roas}x`
                      : '-'}
                  </div>
                </div>
              </div>

              <div className="space-y-1.5 text-xs pt-1">
                <div className="flex justify-between text-slate-600">
                  <span>Omzet Periode Grafik:</span>
                  <span className="font-bold text-slate-900">
                    {formatRupiah(data.true_roas.omzet)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Total Biaya Ads:</span>
                  <span className="font-bold text-rose-700">
                    {formatRupiah(data.true_roas.total_ads)}
                  </span>
                </div>
                <div className="flex justify-between text-slate-600">
                  <span>Margin Sebelum Ads:</span>
                  <span className="font-bold text-slate-900">
                    {data.true_roas.margin_before_ads_pct}%
                  </span>
                </div>
                <div className="flex justify-between pt-1.5 border-t border-slate-100">
                  <span className="font-semibold text-slate-700">Profit Bersih Real:</span>
                  <span
                    className={`font-bold ${
                      data.true_roas.net_profit_real < 0
                        ? 'text-rose-700'
                        : 'text-emerald-700'
                    }`}
                  >
                    {formatRupiah(data.true_roas.net_profit_real)}
                  </span>
                </div>
              </div>
            </div>

            <div className="p-2.5 rounded-xl bg-slate-50 border border-slate-200 text-[11px] text-slate-600 leading-relaxed flex items-start gap-2">
              <AlertTriangle className="w-3.5 h-3.5 text-amber-600 shrink-0 mt-0.5" />
              <span>
                Agar iklan tidak rugi, <strong>ROAS Aktual</strong> harus di atas{' '}
                <strong>Break-Even ROAS ({data.true_roas.break_even_roas}x)</strong> (1 ÷ Margin sebelum Ads).
              </span>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
