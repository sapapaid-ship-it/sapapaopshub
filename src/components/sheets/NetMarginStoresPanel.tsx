'use client';

import { useCallback, useEffect, useState } from 'react';
import { Download, RefreshCw, TrendingUp } from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';

interface StoreMarginRow {
  key: string;
  store_label: string;
  channel: string;
  order_count: number;
  pcs_sold?: number;
  cancelled_count: number;
  cancelled_value: number;
  cancel_rate_pct: number;
  omzet_kotor: number;
  potongan_marketplace: number;
  refund_retur: number;
  pendapatan_bersih: number;
  hpp: number;
  biaya_ops_packing?: number;
  laba_kotor: number;
  biaya_iklan: number;
  acos_pct: number;
  roas: number;
  laba_bersih: number;
  net_margin_pct: number;
}

interface NetMarginResponse {
  ok: boolean;
  month: string;
  stores: StoreMarginRow[];
  opex: {
    gaji: number;
    host_live: number;
    packaging: number;
    sewa: number;
    lain_lain: number;
    total: number;
  };
  summary: {
    omzet_kotor: number;
    potongan_marketplace: number;
    refund_retur: number;
    hpp: number;
    biaya_ops_packing?: number;
    pcs_sold?: number;
    biaya_iklan: number;
    laba_bersih_marketplace: number;
    net_margin_pct: number;
    paket_batal: number;
    nilai_paket_batal: number;
    laba_bersih_setelah_opex: number;
    net_margin_akhir_pct: number;
  };
}

function marginBadgeClass(pct: number): string {
  if (pct >= 15) return 'bg-emerald-100 text-emerald-800 border-emerald-200';
  if (pct >= 5) return 'bg-amber-100 text-amber-800 border-amber-200';
  return 'bg-rose-100 text-rose-800 border-rose-200';
}

export default function NetMarginStoresPanel() {
  const [month, setMonth] = useState(getTodayDateWIB().slice(0, 7));
  const [loading, setLoading] = useState(true);
  const [data, setData] = useState<NetMarginResponse | null>(null);

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/keuangan/net-margin?month=${encodeURIComponent(month)}`, {
        cache: 'no-store',
      });
      const json = (await res.json()) as NetMarginResponse;
      if (json.ok) setData(json);
    } finally {
      setLoading(false);
    }
  }, [month]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  async function handleExport() {
    if (!data) return;
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(
      wb,
      XLSX.utils.json_to_sheet(
        data.stores.map((s) => ({
          Toko: s.store_label,
          Marketplace: s.channel.toUpperCase(),
          'Jml Pesanan': s.order_count,
          'Paket Batal': s.cancelled_count,
          'Nilai Batal': s.cancelled_value,
          '% Batal': s.cancel_rate_pct,
          'Omzet Kotor': s.omzet_kotor,
          'Potongan Marketplace': s.potongan_marketplace,
          'Refund / Retur': s.refund_retur,
          'Pendapatan Bersih': s.pendapatan_bersih,
          HPP: s.hpp,
          'Pcs Terjual': s.pcs_sold ?? 0,
          'Ops & Packing': s.biaya_ops_packing ?? 0,
          'Laba Kotor': s.laba_kotor,
          'Biaya Iklan': s.biaya_iklan,
          'ACOS %': s.acos_pct,
          ROAS: s.roas,
          'Laba Bersih': s.laba_bersih,
          'Net Margin %': s.net_margin_pct,
        }))
      ),
      `Net Margin ${month}`
    );
    XLSX.writeFile(wb, `Net_Margin_5_Toko_${month}.xlsx`);
  }

  return (
    <div className="space-y-5">
      <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 flex flex-wrap items-center justify-between gap-3">
        <div>
          <h3 className="text-sm font-bold text-[#141413] flex items-center gap-2">
            <TrendingUp className="w-4 h-4 text-emerald-700" />
            Laporan Net Margin &amp; ACOS per 5 Toko SAPAPA ({month})
          </h3>
          <p className="text-xs text-[#6B675E]">
            Target Net Margin: <span className="text-emerald-700 font-semibold">Hijau ≥15%</span> ·{' '}
            <span className="text-amber-700 font-semibold">Kuning 5–15%</span> ·{' '}
            <span className="text-rose-700 font-semibold">Merah &lt;5%</span>
          </p>
        </div>
        <div className="flex items-center gap-2">
          <input
            type="month"
            value={month}
            onChange={(e) => setMonth(e.target.value)}
            className="px-3 py-1.5 rounded-xl border border-[#E6E3DC] text-xs font-mono bg-[#FAF9F7]"
          />
          <button
            type="button"
            onClick={loadData}
            disabled={loading}
            className="p-2 rounded-xl border border-[#E6E3DC] hover:bg-[#F4F2ED]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
          </button>
          <button
            type="button"
            onClick={handleExport}
            disabled={!data}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-[#141413] text-white text-xs font-semibold hover:bg-neutral-800"
          >
            <Download className="w-3.5 h-3.5" />
            Export Excel
          </button>
        </div>
      </div>

      {data && (
        <>
          <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-9 gap-2.5">
            {[
              { label: 'Omzet Kotor', val: formatRupiah(data.summary.omzet_kotor) },
              { label: 'Potongan MP', val: formatRupiah(data.summary.potongan_marketplace) },
              { label: 'HPP', val: formatRupiah(data.summary.hpp) },
              {
                label: 'Ops & Packing',
                val: formatRupiah(data.summary.biaya_ops_packing ?? 0),
              },
              { label: 'Biaya Iklan (+PPN)', val: formatRupiah(data.summary.biaya_iklan) },
              { label: 'Laba Bersih MP', val: formatRupiah(data.summary.laba_bersih_marketplace) },
              { label: 'Net Margin %', val: `${data.summary.net_margin_pct}%` },
              { label: 'Paket Batal', val: `${data.summary.paket_batal} pkt` },
              { label: 'After Opex', val: formatRupiah(data.summary.laba_bersih_setelah_opex) },
            ].map((k) => (
              <div key={k.label} className="bg-white rounded-2xl border border-[#E6E3DC] p-3">
                <p className="text-[10px] font-semibold uppercase text-[#6B675E]">{k.label}</p>
                <p className="text-sm font-bold font-mono tabular-nums text-[#141413] mt-1">
                  {k.val}
                </p>
              </div>
            ))}
          </div>

          {/* Tabel 5 Toko */}
          <div className="bg-white rounded-2xl border border-[#E6E3DC] overflow-hidden">
            <div className="overflow-x-auto">
              <table className="w-full text-[11px] border-collapse">
                <thead>
                  <tr className="bg-[#FAF9F7] border-b border-[#E6E3DC] text-[10px] font-semibold uppercase text-[#6B675E]">
                    <th className="py-2.5 px-3 text-left">Toko</th>
                    <th className="py-2.5 px-2 text-right">Order</th>
                    <th className="py-2.5 px-2 text-right">Batal (% / Rp)</th>
                    <th className="py-2.5 px-2 text-right">Omzet Kotor</th>
                    <th className="py-2.5 px-2 text-right">Potongan MP</th>
                    <th className="py-2.5 px-2 text-right">Retur</th>
                    <th className="py-2.5 px-2 text-right">HPP</th>
                    <th className="py-2.5 px-2 text-right">Ops &amp; Pack</th>
                    <th className="py-2.5 px-2 text-right">Iklan +PPN 11% (ACOS / ROAS)</th>
                    <th className="py-2.5 px-2 text-right">Laba Bersih</th>
                    <th className="py-2.5 px-3 text-right">Net Margin</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[#E6E3DC]">
                  {data.stores.map((s) => (
                    <tr key={s.key} className="hover:bg-[#FAF9F7]">
                      <td className="py-2.5 px-3 font-bold text-[#141413] whitespace-nowrap">
                        {s.store_label}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        {s.order_count.toLocaleString('id-ID')}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-rose-700">
                        {s.cancelled_count} ({s.cancel_rate_pct}%)
                        <div className="text-[10px] text-[#6B675E]">
                          {formatRupiah(s.cancelled_value)}
                        </div>
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums font-semibold">
                        {formatRupiah(s.omzet_kotor)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-amber-800">
                        {formatRupiah(s.potongan_marketplace)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-rose-700">
                        {formatRupiah(s.refund_retur)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        {formatRupiah(s.hpp)}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums text-amber-800">
                        {formatRupiah(s.biaya_ops_packing ?? 0)}
                        {(s.pcs_sold ?? 0) > 0 && (
                          <div className="text-[10px] text-[#6B675E]">
                            {(s.pcs_sold ?? 0).toLocaleString('id-ID')} pcs
                          </div>
                        )}
                      </td>
                      <td className="py-2.5 px-2 text-right font-mono tabular-nums">
                        {formatRupiah(s.biaya_iklan)}
                        <div className="text-[10px] text-[#6B675E]">
                          ACOS {s.acos_pct}% · {s.roas}x
                        </div>
                      </td>
                      <td
                        className={`py-2.5 px-2 text-right font-mono tabular-nums font-bold ${
                          s.laba_bersih >= 0 ? 'text-emerald-700' : 'text-rose-700'
                        }`}
                      >
                        {formatRupiah(s.laba_bersih)}
                      </td>
                      <td className="py-2.5 px-3 text-right">
                        <span
                          className={`inline-block px-2 py-0.5 rounded-full border font-mono font-bold text-[10px] ${marginBadgeClass(
                            s.net_margin_pct
                          )}`}
                        >
                          {s.net_margin_pct}%
                        </span>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>

          {/* Opex di Luar Marketplace */}
          <div className="bg-white rounded-2xl border border-[#E6E3DC] p-4 grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div>
              <h4 className="text-xs font-bold uppercase tracking-wider text-[#141413] mb-2.5">
                Biaya di Luar Marketplace (Opex — {month})
              </h4>
              <div className="divide-y divide-[#E6E3DC] text-xs">
                {[
                  { label: 'Gaji / Karyawan / Bonus', val: data.opex.gaji },
                  { label: 'Host Live & Affiliate', val: data.opex.host_live },
                  { label: 'Packaging / Lakban / Label', val: data.opex.packaging },
                  { label: 'Sewa / Listrik / Internet', val: data.opex.sewa },
                  { label: 'Lain-lain (Transport / Konsumsi / Ops)', val: data.opex.lain_lain },
                ].map((op) => (
                  <div key={op.label} className="py-2 flex items-center justify-between">
                    <span className="text-[#524F48]">{op.label}</span>
                    <span className="font-mono font-semibold text-[#141413]">
                      {formatRupiah(op.val)}
                    </span>
                  </div>
                ))}
                <div className="py-2.5 flex items-center justify-between font-bold text-rose-700">
                  <span>Total Opex</span>
                  <span className="font-mono">{formatRupiah(data.opex.total)}</span>
                </div>
              </div>
            </div>

            <div className="bg-[#FAF9F7] rounded-xl border border-[#E6E3DC] p-4 flex flex-col justify-between space-y-3">
              <div className="space-y-2 text-xs">
                <div className="flex justify-between">
                  <span className="text-[#6B675E]">Laba Bersih Marketplace</span>
                  <span className="font-mono font-bold text-[#141413]">
                    {formatRupiah(data.summary.laba_bersih_marketplace)}
                  </span>
                </div>
                <div className="flex justify-between">
                  <span className="text-[#6B675E]">Total Opex di Luar Marketplace</span>
                  <span className="font-mono font-bold text-rose-700">
                    −{formatRupiah(data.opex.total)}
                  </span>
                </div>
              </div>
              <div className="pt-3 border-t border-[#E6E3DC] flex items-center justify-between">
                <div>
                  <p className="text-[11px] font-bold uppercase text-[#6B675E]">
                    Laba Bersih Setelah Opex
                  </p>
                  <p
                    className={`text-2xl font-bold font-mono mt-0.5 ${
                      data.summary.laba_bersih_setelah_opex >= 0
                        ? 'text-emerald-700'
                        : 'text-rose-700'
                    }`}
                  >
                    {formatRupiah(data.summary.laba_bersih_setelah_opex)}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-[10px] uppercase text-[#6B675E]">Net Margin Akhir</p>
                  <span
                    className={`inline-block mt-1 px-3 py-1 rounded-full border font-mono font-bold text-sm ${marginBadgeClass(
                      data.summary.net_margin_akhir_pct
                    )}`}
                  >
                    {data.summary.net_margin_akhir_pct}%
                  </span>
                </div>
              </div>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
