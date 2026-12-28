'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import {
  FileText,
  Scale,
  Printer,
  Download,
  Plus,
  Trash2,
  CheckCircle2,
  AlertTriangle,
  AlertCircle,
} from 'lucide-react';
import { formatNumber, formatRupiah, getTodayDateWIB } from '@/lib/format';
import { getClientCache, getClientCacheAgeMs, setClientCache } from '@/lib/client-cache';
const NetMarginStoresPanel = dynamic(
  () => import('@/components/sheets/NetMarginStoresPanel'),
  { ssr: false, loading: () => <div className="py-10 text-center text-xs text-slate-400">Memuat Net Margin…</div> }
);
import {
  BalanceSheetGroup,
  BalanceSheetItem,
  IncomeStatementData,
  InventoryValuation,
} from '@/lib/types';

const GROUP_LABELS: Record<BalanceSheetGroup, string> = {
  aset_kas: 'Aset Lancar — Kas & Rekening Bank',
  aset_piutang_marketplace: 'Aset Lancar — Piutang & Saldo Tertahan Marketplace',
  aset_tetap: 'Aset Tetap — Peralatan & Inventaris',
  kewajiban_utang: 'Kewajiban — Utang Supplier / Konveksi',
  ekuitas_modal: 'Ekuitas — Modal Awal Owner',
  ekuitas_prive: 'Ekuitas — Prive / Penarikan Owner',
};

export default function KeuanganPage() {
  const [tab, setTab] = useState<'laba_rugi' | 'neraca' | 'net_margin'>('laba_rugi');
  const [month, setMonth] = useState(getTodayDateWIB().slice(0, 7));
  const [startDate, setStartDate] = useState('');
  const [endDate, setEndDate] = useState('');
  const [isDemo, setIsDemo] = useState(false);
  const [income, setIncome] = useState<IncomeStatementData | null>(null);
  const [prevIncome, setPrevIncome] = useState<IncomeStatementData | null>(null);
  const [inventory, setInventory] = useState<InventoryValuation>({
    total_inventory_value: 0,
    total_stock_pcs: 0,
    total_skus: 0,
  });
  const [autoBalance, setAutoBalance] = useState({
    konveksi_debt: 0,
    konveksi_unpaid_count: 0,
    marketplace_receivable: 0,
    marketplace_unpaid_orders: 0,
  });
  const [includeAutoBalance, setIncludeAutoBalance] = useState(true);
  const [items, setItems] = useState<BalanceSheetItem[]>([]);
  const [accumulatedProfit, setAccumulatedProfit] = useState(0);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Form Pos Neraca
  const [groupType, setGroupType] = useState<BalanceSheetGroup>('aset_kas');
  const [accountName, setAccountName] = useState('');
  const [amount, setAmount] = useState('');
  const [notes, setNotes] = useState('');

  async function loadKeuangan(useRange = false, forceFresh = false) {
    const params = new URLSearchParams();
    let cacheKey: string;
    if (useRange && startDate && endDate) {
      params.set('start', startDate);
      params.set('end', endDate);
      cacheKey = `keuangan:range:${startDate}:${endDate}`;
    } else {
      params.set('month', month);
      cacheKey = `keuangan:month:${month}`;
    }

    const applyJson = (json: Record<string, unknown>) => {
      setIsDemo(Boolean(json.is_demo));
      setIncome((json.income_statement as IncomeStatementData) ?? null);
      setPrevIncome((json.prev_income_statement as IncomeStatementData | null) ?? null);
      if (json.inventory_valuation) {
        setInventory(json.inventory_valuation as InventoryValuation);
      }
      if (json.auto_balance) {
        setAutoBalance(json.auto_balance as typeof autoBalance);
      }
      setItems((json.balance_sheet_items as BalanceSheetItem[]) ?? []);
      setAccumulatedProfit(Number(json.accumulated_net_profit || 0));
    };

    if (!forceFresh) {
      const cached = getClientCache<Record<string, unknown>>(cacheKey, 180_000);
      if (cached && cached.ok) {
        applyJson(cached);
        if (getClientCacheAgeMs(cacheKey) < 45_000) return;
      }
    }

    try {
      const res = await fetch(`/api/keuangan?${params.toString()}`, {
        cache: 'no-store',
      });
      const json = await res.json();
      if (json.ok) {
        setClientCache(cacheKey, json);
        applyJson(json);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Akses ditolak.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal memuat data keuangan dari server.' });
    }
  }

  useEffect(() => {
    loadKeuangan(false);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month]);

  async function handleAddItem(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const numAmount = Number(amount || 0);

    if (isDemo) {
      setItems((prev) => [
        ...prev,
        {
          id: Date.now(),
          entry_date: getTodayDateWIB(),
          group_type: groupType,
          account_name: accountName,
          amount: numAmount,
          notes: notes || null,
        },
      ]);
      setFeedback({
        type: 'success',
        text: `Mode Demo: Pos neraca "${accountName}" ditambahkan.`,
      });
      setAccountName('');
      setAmount('');
      setNotes('');
      return;
    }

    try {
      const res = await fetch('/api/keuangan', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          group_type: groupType,
          account_name: accountName,
          amount: numAmount,
          notes,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setAccountName('');
        setAmount('');
        setNotes('');
        loadKeuangan(Boolean(startDate && endDate), true);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan pos neraca.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menghubungi server saat menyimpan pos neraca.' });
    }
  }

  async function handleDeleteItem(id: number) {
    if (isDemo) {
      setItems((prev) => prev.filter((i) => i.id !== id));
      return;
    }
    try {
      const res = await fetch(`/api/keuangan?id=${id}`, { method: 'DELETE' });
      const json = await res.json();
      if (json.ok) {
        loadKeuangan(Boolean(startDate && endDate), true);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menghapus pos neraca.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menghubungi server saat menghapus pos neraca.' });
    }
  }

  // Perhitungan Neraca
  const sumGroup = (g: BalanceSheetGroup) =>
    items
      .filter((i) => i.group_type === g)
      .reduce((s, i) => s + Number(i.amount || 0), 0);

  const kasBank = sumGroup('aset_kas');
  const piutangMpManual = sumGroup('aset_piutang_marketplace');
  const piutangMpAuto = includeAutoBalance ? Number(autoBalance.marketplace_receivable || 0) : 0;
  const piutangMp = piutangMpManual + piutangMpAuto;
  const asetTetap = sumGroup('aset_tetap');
  const nilaiStok = Number(inventory.total_inventory_value || 0);
  const totalAset = kasBank + piutangMp + nilaiStok + asetTetap;

  const utangSupplierManual = sumGroup('kewajiban_utang');
  const utangKonveksiAuto = includeAutoBalance ? Number(autoBalance.konveksi_debt || 0) : 0;
  const utangSupplier = utangSupplierManual + utangKonveksiAuto;
  const modalAwal = sumGroup('ekuitas_modal');
  const priveOwner = sumGroup('ekuitas_prive');
  const totalEkuitas = modalAwal + accumulatedProfit - priveOwner;
  const totalKewajibanEkuitas = utangSupplier + totalEkuitas;
  const selisihNeraca = totalAset - totalKewajibanEkuitas;
  const isBalanced = Math.abs(selisihNeraca) < 1;

  function calcMomPct(curr: number, prev: number): number | null {
    if (!prev || prev === 0) return null;
    return Number((((curr - prev) / Math.abs(prev)) * 100).toFixed(1));
  }

  async function handleExportExcel() {
    const XLSX = await import('xlsx');
    const wb = XLSX.utils.book_new();

    if (income) {
      const lrRows = [
        ['LAPORAN LABA RUGI - SAPAOPSHUB'],
        ['Periode', income.period_label],
        [],
        ['PENDAPATAN KOTOR', ''],
        ['Omzet Shopee', income.omzet_shopee],
        ['Omzet TikTok Shop', income.omzet_tiktok],
        ['Omzet Lazada', income.omzet_lazada],
        ['Omzet Reseller', income.omzet_reseller],
        ['Total Pendapatan Kotor', income.pendapatan_kotor],
        ['(-) Potongan Retur Valid', -income.potongan_retur],
        [
          `(-) Beban Pesanan Minus & Ongkir Pengembalian (${income.pesanan_minus_count ?? 0} order)`,
          -(income.beban_pesanan_minus ?? 0),
        ],
        [
          `(+) Kompensasi Kurir & Platform (${income.kompensasi_marketplace_count ?? 0} klaim)`,
          income.kompensasi_marketplace ?? 0,
        ],
        ['(-) Biaya Marketplace', -income.biaya_marketplace],
        ['PENDAPATAN BERSIH', income.pendapatan_bersih],
        ['(-) Total HPP', -income.total_hpp],
        ['LABA KOTOR (GROSS PROFIT)', income.laba_kotor],
        [
          `(-) Biaya Ops & Packing (${(income.total_pcs_sold ?? 0).toLocaleString('id-ID')} pcs)`,
          -(income.biaya_ops_packing ?? 0),
        ],
        ['(-) Biaya Ads / Iklan (incl. PPN 11%)', -income.biaya_ads],
        ['(-) Komisi Host & Affiliate', -income.komisi_host],
        ['(-) Biaya Operasional Lainnya', -income.biaya_operasional],
        ['LABA BERSIH (NET PROFIT)', income.laba_bersih],
        ['Margin Bersih (%)', `${income.margin_bersih_pct}%`],
      ];
      const ws1 = XLSX.utils.aoa_to_sheet(lrRows);
      XLSX.utils.book_append_sheet(wb, ws1, 'Laba Rugi');
    }

    const neracaRows = [
      ['NERACA (BALANCE SHEET) - SAPAOPSHUB'],
      [],
      ['ASET', 'NOMINAL'],
      ['Kas & Rekening Bank', kasBank],
      ['Piutang & Saldo Tertahan Marketplace', piutangMp],
      ['Persediaan Stok Gudang (Otomatis)', nilaiStok],
      ['Aset Tetap', asetTetap],
      ['TOTAL ASET', totalAset],
      [],
      ['KEWAJIBAN & EKUITAS', 'NOMINAL'],
      ['Utang Konveksi / Supplier', utangSupplier],
      ['Modal Awal Owner', modalAwal],
      ['Laba Ditahan (Akumulasi Laba Bersih)', accumulatedProfit],
      ['(-) Prive Owner', -priveOwner],
      ['TOTAL KEWAJIBAN & EKUITAS', totalKewajibanEkuitas],
      ['Selisih Neraca', selisihNeraca],
    ];
    const ws2 = XLSX.utils.aoa_to_sheet(neracaRows);
    XLSX.utils.book_append_sheet(wb, ws2, 'Neraca');

    XLSX.writeFile(wb, `Laporan-Keuangan-SAPAPA-${income?.period_label || month}.xlsx`);
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Laporan Keuangan (Owner)
          </h1>
          <p className="text-sm text-slate-500">
            Laporan Laba Rugi (Income Statement) dan Neraca (Balance Sheet)
            otomatis dari transaksi toko.{isDemo && ' (Mode Demo)'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2 print:hidden">
          <button
            onClick={() => window.print()}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-xs"
          >
            <Printer className="w-4 h-4" />
            Cetak / PDF
          </button>
          <button
            onClick={handleExportExcel}
            className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-semibold bg-emerald-600 text-white hover:bg-emerald-700 shadow-xs"
          >
            <Download className="w-4 h-4" />
            Download Excel
          </button>
        </div>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3 print:hidden">
        <button
          onClick={() => setTab('laba_rugi')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
            tab === 'laba_rugi'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <FileText className="w-4 h-4" />
          Laporan Laba Rugi
        </button>
        <button
          onClick={() => setTab('neraca')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
            tab === 'neraca'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Scale className="w-4 h-4" />
          Neraca (Balance Sheet)
        </button>
        <button
          onClick={() => setTab('net_margin')}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
            tab === 'net_margin'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <FileText className="w-4 h-4" />
          Net Margin 5 Toko &amp; ACOS
        </button>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center gap-2.5 text-sm font-medium ${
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

      {/* TAB 1: LAPORAN LABA RUGI */}
      {tab === 'laba_rugi' && (
        <div className="space-y-4">
          {/* Filter Periode */}
          <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs flex flex-col lg:flex-row lg:items-center justify-between gap-3 print:hidden">
            <div className="flex flex-wrap items-center gap-2">
              <label className="text-xs font-semibold text-slate-600">
                Pilih Bulan:
              </label>
              <input
                type="month"
                value={month}
                onChange={(e) => {
                  setMonth(e.target.value);
                  setStartDate('');
                  setEndDate('');
                }}
                className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm"
              />
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <span className="text-xs text-slate-500">Atau Rentang Tanggal:</span>
              <input
                type="date"
                value={startDate}
                onChange={(e) => setStartDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-sm"
              />
              <span className="text-xs text-slate-400">s/d</span>
              <input
                type="date"
                value={endDate}
                onChange={(e) => setEndDate(e.target.value)}
                className="px-2.5 py-1.5 rounded-xl border border-slate-200 text-sm"
              />
              <button
                onClick={() => loadKeuangan(true, true)}
                className="px-3 py-1.5 rounded-xl text-xs font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
              >
                Terapkan
              </button>
            </div>
          </div>

          {/* Perbandingan Bulan Ini vs Bulan Lalu (MoM) */}
          {income && prevIncome && !startDate && (
            <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
              {[
                {
                  label: 'Omzet Kotor',
                  curr: income.pendapatan_kotor,
                  prev: prevIncome.pendapatan_kotor,
                  goodWhenUp: true,
                },
                {
                  label: 'Total HPP',
                  curr: income.total_hpp,
                  prev: prevIncome.total_hpp,
                  goodWhenUp: false,
                },
                {
                  label: 'Biaya Ads',
                  curr: income.biaya_ads,
                  prev: prevIncome.biaya_ads,
                  goodWhenUp: false,
                },
                {
                  label: 'Laba Bersih',
                  curr: income.laba_bersih,
                  prev: prevIncome.laba_bersih,
                  goodWhenUp: true,
                },
              ].map((m) => {
                const pct = calcMomPct(m.curr, m.prev);
                const isPositive = pct !== null && (m.goodWhenUp ? pct >= 0 : pct <= 0);
                return (
                  <div
                    key={m.label}
                    className="bg-white rounded-2xl p-3.5 border border-slate-200 shadow-xs"
                  >
                    <div className="text-[11px] font-semibold text-slate-500">
                      {m.label} (vs {prevIncome.period_label})
                    </div>
                    <div className="text-lg font-bold text-slate-900 mt-0.5">
                      {formatRupiah(m.curr)}
                    </div>
                    <div className="flex items-center justify-between text-[11px] mt-1">
                      <span className="text-slate-400">
                        Lalu: {formatRupiah(m.prev)}
                      </span>
                      {pct !== null && (
                        <span
                          className={`px-1.5 py-0.5 rounded font-bold ${
                            Math.abs(pct) > 999
                              ? 'bg-indigo-50 text-indigo-700'
                              : isPositive
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-rose-50 text-rose-700'
                          }`}
                          title={Math.abs(pct) > 999 ? `Perubahan aktual: ${pct > 0 ? '+' : ''}${pct}% (basis bulan lalu sangat kecil)` : undefined}
                        >
                          {Math.abs(pct) > 999
                            ? pct > 0
                              ? 'Data Baru (>999%)'
                              : '<-999%'
                            : pct > 0
                              ? `+${pct}%`
                              : `${pct}%`}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}

          {/* Tabel Standar Akuntansi Laba Rugi */}
          {income && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="px-6 py-4 border-b border-slate-200 bg-slate-50">
                <h2 className="text-base font-bold text-slate-900">
                  LAPORAN LABA RUGI — SAPAOPSHUB
                </h2>
                <p className="text-xs text-slate-500">
                  Periode: {income.period_label}
                </p>
              </div>

              <div className="p-6 space-y-2 text-sm">
                <div className="font-bold text-slate-700 uppercase text-xs tracking-wider pb-1">
                  Pendapatan Kotor (Omzet Penjualan)
                </div>
                <div className="flex justify-between pl-4 text-slate-600">
                  <span>• Shopee</span>
                  <span>{formatRupiah(income.omzet_shopee)}</span>
                </div>
                <div className="flex justify-between pl-4 text-slate-600">
                  <span>• TikTok Shop</span>
                  <span>{formatRupiah(income.omzet_tiktok)}</span>
                </div>
                <div className="flex justify-between pl-4 text-slate-600">
                  <span>• Lazada</span>
                  <span>{formatRupiah(income.omzet_lazada)}</span>
                </div>
                <div className="flex justify-between pl-4 text-slate-600">
                  <span>• Reseller</span>
                  <span>{formatRupiah(income.omzet_reseller)}</span>
                </div>
                <div className="flex justify-between font-semibold text-slate-900 pt-2 border-t border-slate-100">
                  <span>Total Pendapatan Kotor</span>
                  <span>{formatRupiah(income.pendapatan_kotor)}</span>
                </div>

                <div className="flex justify-between pl-4 text-rose-600 pt-2">
                  <span>(-) Potongan Retur Valid</span>
                  <span>-{formatRupiah(income.potongan_retur)}</span>
                </div>
                {(income.beban_pesanan_minus ?? 0) > 0 && (
                  <div className="flex justify-between pl-4 text-rose-600">
                    <span>
                      (-) Beban Pesanan Minus &amp; Ongkir Pengembalian{' '}
                      <span className="text-xs text-slate-400">
                        ({(income.pesanan_minus_count ?? 0).toLocaleString('id-ID')} order retur/batal minus
                        {(income.beban_ongkir_pengembalian ?? 0) > 0
                          ? ` · Ongkir Retur/Kirim ${formatRupiah(income.beban_ongkir_pengembalian ?? 0)}`
                          : ''}
                        )
                      </span>
                    </span>
                    <span>-{formatRupiah(income.beban_pesanan_minus ?? 0)}</span>
                  </div>
                )}
                {(income.kompensasi_marketplace ?? 0) > 0 && (
                  <div className="flex justify-between pl-4 text-emerald-700">
                    <span>
                      (+) Kompensasi Kurir &amp; Platform{' '}
                      <span className="text-xs text-slate-400">
                        ({(income.kompensasi_marketplace_count ?? 0).toLocaleString('id-ID')} pencairan klaim logistik/platform)
                      </span>
                    </span>
                    <span>+{formatRupiah(income.kompensasi_marketplace ?? 0)}</span>
                  </div>
                )}
                <div className="flex justify-between pl-4 text-rose-600">
                  <span>(-) Biaya Admin &amp; Layanan Marketplace</span>
                  <span>-{formatRupiah(income.biaya_marketplace)}</span>
                </div>
                <div className="flex justify-between font-bold text-slate-900 pt-2 border-t border-slate-200">
                  <span>(=) Pendapatan Bersih</span>
                  <span>{formatRupiah(income.pendapatan_bersih)}</span>
                </div>

                <div className="flex justify-between pl-4 text-rose-600 pt-2">
                  <span>(-) Harga Pokok Penjualan (HPP + Packing)</span>
                  <span>-{formatRupiah(income.total_hpp)}</span>
                </div>
                <div className="flex justify-between font-bold text-indigo-700 pt-2 border-t border-slate-200 bg-indigo-50/60 px-3 py-2 rounded-xl">
                  <span>(=) Laba Kotor (Gross Profit)</span>
                  <span>{formatRupiah(income.laba_kotor)}</span>
                </div>

                <div className="font-bold text-slate-700 uppercase text-xs tracking-wider pt-4 pb-1">
                  Beban Operasional &amp; Pemasaran
                </div>
                {(income.biaya_ops_packing ?? 0) > 0 && (
                  <div className="flex justify-between pl-4 text-rose-600">
                    <span>
                      (-) Biaya Operasional &amp; Packing / Pcs{' '}
                      {(income.total_pcs_sold ?? 0) > 0 && (
                        <span className="text-xs text-slate-400">
                          ({(income.total_pcs_sold ?? 0).toLocaleString('id-ID')} pcs terjual)
                        </span>
                      )}
                    </span>
                    <span>-{formatRupiah(income.biaya_ops_packing ?? 0)}</span>
                  </div>
                )}
                <div className="flex justify-between pl-4 text-rose-600">
                  <span>
                    (-) Biaya Ads / Iklan{' '}
                    <span className="text-xs text-slate-400">
                      (incl. PPN 11%
                      {(income.biaya_ads_sebelum_ppn ?? 0) > 0
                        ? `: Dasar ${formatRupiah(income.biaya_ads_sebelum_ppn ?? 0)} + PPN ${formatRupiah(income.biaya_ads_ppn ?? 0)}`
                        : ''}
                      )
                    </span>
                  </span>
                  <span>-{formatRupiah(income.biaya_ads)}</span>
                </div>
                <div className="flex justify-between pl-4 text-rose-600">
                  <span>(-) Gaji &amp; Komisi Host Live / Affiliate</span>
                  <span>-{formatRupiah(income.komisi_host)}</span>
                </div>
                <div className="flex justify-between pl-4 text-rose-600">
                  <span>(-) Biaya Operasional Lainnya (Kas Keluar)</span>
                  <span>-{formatRupiah(income.biaya_operasional)}</span>
                </div>

                <div
                  className={`flex justify-between items-center font-bold text-base pt-3 mt-3 border-t-2 border-slate-300 px-4 py-3 rounded-xl ${
                    income.laba_bersih < 0
                      ? 'bg-rose-50 text-rose-800'
                      : 'bg-emerald-50 text-emerald-800'
                  }`}
                >
                  <span>
                    {income.laba_bersih < 0
                      ? '(=) RUGI BERSIH (NET LOSS)'
                      : '(=) LABA BERSIH (NET PROFIT)'}
                  </span>
                  <div className="text-right">
                    <div>{formatRupiah(income.laba_bersih)}</div>
                    <div className="text-xs font-semibold">
                      Margin Bersih: {income.margin_bersih_pct}%
                    </div>
                  </div>
                </div>
              </div>
            </div>
          )}
        </div>
      )}

      {/* TAB 2: NERACA (BALANCE SHEET) */}
      {tab === 'neraca' && (
        <div className="space-y-6">
          {/* Status Keseimbangan Neraca */}
          <div
            className={`p-4 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
              isBalanced
                ? 'bg-emerald-50 border-emerald-200 text-emerald-900'
                : 'bg-amber-50 border-amber-300 text-amber-900'
            }`}
          >
            <div className="flex items-center gap-2.5 text-sm font-semibold">
              {isBalanced ? (
                <CheckCircle2 className="w-5 h-5 text-emerald-600" />
              ) : (
                <AlertTriangle className="w-5 h-5 text-amber-600" />
              )}
              <span>
                Status Neraca:{' '}
                {isBalanced
                  ? 'BALANCE (Total Aset = Total Kewajiban & Ekuitas)'
                  : `TIDAK BALANCE (Selisih ${formatRupiah(selisihNeraca)})`}
              </span>
            </div>
            <span className="text-xs opacity-80">
              Stok Gudang: {formatNumber(inventory.total_stock_pcs)} pcs (
              {inventory.total_skus} SKU)
            </span>
          </div>

          {/* 2 Kolom Neraca: Aset vs Kewajiban & Ekuitas */}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
            {/* SISI ASET */}
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 font-bold text-slate-900">
                ASET (AKTIVA)
              </div>
              <div className="p-5 space-y-4 text-sm flex-1">
                <div>
                  <div className="text-xs font-bold uppercase text-slate-500 mb-1.5">
                    Kas &amp; Rekening Bank
                  </div>
                  {items
                    .filter((i) => i.group_type === 'aset_kas')
                    .map((i) => (
                      <div
                        key={i.id}
                        className="flex items-center justify-between py-1 border-b border-slate-100"
                      >
                        <span>{i.account_name}</span>
                        <div className="flex items-center gap-2">
                          <span className="font-medium">
                            {formatRupiah(i.amount)}
                          </span>
                          <button
                            onClick={() => handleDeleteItem(i.id)}
                            className="text-slate-400 hover:text-rose-600 print:hidden"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                </div>

                <div>
                  <div className="flex items-center justify-between mb-1.5">
                    <div className="text-xs font-bold uppercase text-sky-700">
                      Piutang &amp; Saldo Tertahan Marketplace
                    </div>
                    <label className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-600 cursor-pointer print:hidden">
                      <input
                        type="checkbox"
                        checked={includeAutoBalance}
                        onChange={(e) => setIncludeAutoBalance(e.target.checked)}
                        className="rounded border-slate-300"
                      />
                      Auto-sinkron MP &amp; Konveksi
                    </label>
                  </div>
                  {includeAutoBalance && (
                    <div className="flex items-center justify-between py-1.5 px-3 rounded-xl bg-sky-50 text-sky-900 font-semibold mb-1.5">
                      <span>
                        Saldo Belum Cair Otomatis ({formatNumber(autoBalance.marketplace_unpaid_orders)} order)
                      </span>
                      <span>{formatRupiah(autoBalance.marketplace_receivable)}</span>
                    </div>
                  )}
                  {items
                    .filter((i) => i.group_type === 'aset_piutang_marketplace')
                    .map((i) => (
                      <div
                        key={i.id}
                        className="flex items-center justify-between py-1 border-b border-slate-100"
                      >
                        <span>{i.account_name}</span>
                        <div className="flex items-center gap-2">
                          <span className="font-medium">
                            {formatRupiah(i.amount)}
                          </span>
                          <button
                            onClick={() => handleDeleteItem(i.id)}
                            className="text-slate-400 hover:text-rose-600 print:hidden"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                </div>

                <div>
                  <div className="text-xs font-bold uppercase text-indigo-600 mb-1.5">
                    Persediaan Barang Gudang (Otomatis dari Stok × HPP)
                  </div>
                  <div className="flex items-center justify-between py-1.5 px-3 rounded-xl bg-indigo-50 text-indigo-900 font-semibold">
                    <span>
                      Nilai Persediaan ({formatNumber(inventory.total_stock_pcs)} pcs)
                    </span>
                    <span>{formatRupiah(nilaiStok)}</span>
                  </div>
                </div>

                <div>
                  <div className="text-xs font-bold uppercase text-slate-500 mb-1.5">
                    Aset Tetap
                  </div>
                  {items
                    .filter((i) => i.group_type === 'aset_tetap')
                    .map((i) => (
                      <div
                        key={i.id}
                        className="flex items-center justify-between py-1 border-b border-slate-100"
                      >
                        <span>{i.account_name}</span>
                        <div className="flex items-center gap-2">
                          <span className="font-medium">
                            {formatRupiah(i.amount)}
                          </span>
                          <button
                            onClick={() => handleDeleteItem(i.id)}
                            className="text-slate-400 hover:text-rose-600 print:hidden"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
              <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-900 text-white flex justify-between font-bold">
                <span>TOTAL ASET</span>
                <span>{formatRupiah(totalAset)}</span>
              </div>
            </div>

            {/* SISI KEWAJIBAN & EKUITAS */}
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden flex flex-col">
              <div className="px-5 py-3.5 border-b border-slate-200 bg-slate-50 font-bold text-slate-900">
                KEWAJIBAN &amp; EKUITAS (PASIVA)
              </div>
              <div className="p-5 space-y-4 text-sm flex-1">
                <div>
                  <div className="text-xs font-bold uppercase text-rose-600 mb-1.5">
                    Kewajiban (Utang Supplier / Konveksi)
                  </div>
                  {includeAutoBalance && (
                    <div className="flex items-center justify-between py-1.5 px-3 rounded-xl bg-rose-50 text-rose-900 font-semibold mb-1.5">
                      <span>
                        Sisa Hutang Konveksi Otomatis ({autoBalance.konveksi_unpaid_count} nota aktif)
                      </span>
                      <span>{formatRupiah(autoBalance.konveksi_debt)}</span>
                    </div>
                  )}
                  {items
                    .filter((i) => i.group_type === 'kewajiban_utang')
                    .map((i) => (
                      <div
                        key={i.id}
                        className="flex items-center justify-between py-1 border-b border-slate-100"
                      >
                        <span>{i.account_name}</span>
                        <div className="flex items-center gap-2">
                          <span className="font-medium">
                            {formatRupiah(i.amount)}
                          </span>
                          <button
                            onClick={() => handleDeleteItem(i.id)}
                            className="text-slate-400 hover:text-rose-600 print:hidden"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                </div>

                <div>
                  <div className="text-xs font-bold uppercase text-slate-500 mb-1.5">
                    Ekuitas (Modal &amp; Laba Ditahan)
                  </div>
                  {items
                    .filter((i) => i.group_type === 'ekuitas_modal')
                    .map((i) => (
                      <div
                        key={i.id}
                        className="flex items-center justify-between py-1 border-b border-slate-100"
                      >
                        <span>{i.account_name}</span>
                        <div className="flex items-center gap-2">
                          <span className="font-medium">
                            {formatRupiah(i.amount)}
                          </span>
                          <button
                            onClick={() => handleDeleteItem(i.id)}
                            className="text-slate-400 hover:text-rose-600 print:hidden"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}

                  <div className="flex items-center justify-between py-1.5 px-3 my-1 rounded-xl bg-emerald-50 text-emerald-900 font-semibold">
                    <span>Laba Ditahan (Akumulasi Laba Bersih)</span>
                    <span>{formatRupiah(accumulatedProfit)}</span>
                  </div>

                  {items
                    .filter((i) => i.group_type === 'ekuitas_prive')
                    .map((i) => (
                      <div
                        key={i.id}
                        className="flex items-center justify-between py-1 border-b border-slate-100 text-rose-600"
                      >
                        <span>(-) {i.account_name}</span>
                        <div className="flex items-center gap-2">
                          <span className="font-medium">
                            -{formatRupiah(i.amount)}
                          </span>
                          <button
                            onClick={() => handleDeleteItem(i.id)}
                            className="text-slate-400 hover:text-rose-600 print:hidden"
                          >
                            <Trash2 className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                </div>
              </div>
              <div className="px-5 py-3.5 border-t border-slate-200 bg-slate-900 text-white flex justify-between font-bold">
                <span>TOTAL KEWAJIBAN &amp; EKUITAS</span>
                <span>{formatRupiah(totalKewajibanEkuitas)}</span>
              </div>
            </div>
          </div>

          {/* Form Tambah Pos Neraca */}
          <form
            onSubmit={handleAddItem}
            className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4 print:hidden"
          >
            <h3 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Plus className="w-5 h-5 text-indigo-600" />
              Tambah / Update Pos Neraca Manual
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
              <select
                value={groupType}
                onChange={(e) => setGroupType(e.target.value as BalanceSheetGroup)}
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                {Object.entries(GROUP_LABELS).map(([k, label]) => (
                  <option key={k} value={k}>
                    {label}
                  </option>
                ))}
              </select>
              <input
                required
                value={accountName}
                onChange={(e) => setAccountName(e.target.value)}
                placeholder="Nama Akun (mis. Rekening BRI)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <input
                type="number"
                required
                value={amount}
                onChange={(e) => setAmount(e.target.value)}
                placeholder="Nominal (Rp)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <div className="flex gap-2">
                <input
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Catatan"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
                <button
                  type="submit"
                  className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shrink-0"
                >
                  Simpan
                </button>
              </div>
            </div>
          </form>
        </div>
      )}

      {/* TAB 3: NET MARGIN 5 TOKO & ACOS */}
      {tab === 'net_margin' && <NetMarginStoresPanel />}
    </div>
  );
}
