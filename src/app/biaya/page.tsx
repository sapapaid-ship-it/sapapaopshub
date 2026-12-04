'use client';

import { useEffect, useState } from 'react';
import {
  Megaphone,
  Settings2,
  TrendingUp,
  CheckCircle2,
  AlertCircle,
  Save,
  KeyRound,
} from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import {
  AdPlatform,
  AdSpendRow,
  MarketplaceFeeSetting,
} from '@/lib/types';

const PLATFORM_LABELS: Record<AdPlatform, string> = {
  shopee_ads: 'Shopee Ads',
  tiktok_ads: 'TikTok Ads',
  meta_ads: 'Meta Ads (IG/FB)',
  lainnya: 'Lainnya',
};

export default function BiayaPage() {
  const [tab, setTab] = useState<'ads' | 'fees' | 'api'>('ads');
  const [adSpends, setAdSpends] = useState<AdSpendRow[]>([]);
  const [feeSettings, setFeeSettings] = useState<MarketplaceFeeSetting[]>([]);

  // Pengaturan API Key (BinderByte & Gemini)
  const [binderbyteInput, setBinderbyteInput] = useState('');
  const [geminiInput, setGeminiInput] = useState('');
  const [apiStatus, setApiStatus] = useState({
    binderbyte_configured: false,
    binderbyte_masked: '',
    gemini_configured: false,
    gemini_masked: '',
  });
  const [savingApi, setSavingApi] = useState(false);
  const [monthSummary, setMonthSummary] = useState({
    total_ads: 0,
    omzet_kotor: 0,
    roas: 0,
  });
  const [isDemo, setIsDemo] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Form Biaya Ads
  const [adDate, setAdDate] = useState(getTodayDateWIB());
  const [platform, setPlatform] = useState<AdPlatform>('shopee_ads');
  const [campaignName, setCampaignName] = useState('');
  const [spendAmount, setSpendAmount] = useState('');
  const [notes, setNotes] = useState('');

  // Filter Ads
  const [filterDate, setFilterDate] = useState('');
  const [filterPlatform, setFilterPlatform] = useState('all');

  async function loadBiaya() {
    try {
      const res = await fetch('/api/biaya', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setIsDemo(Boolean(json.is_demo));
        setAdSpends(json.ad_spends ?? []);
        setFeeSettings(json.fee_settings ?? []);
        if (json.month_summary) setMonthSummary(json.month_summary);
      }
    } catch (err) {
      console.error(err);
    }
  }

  async function loadApiSettings() {
    try {
      const res = await fetch('/api/settings', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setApiStatus({
          binderbyte_configured: Boolean(json.binderbyte_configured),
          binderbyte_masked: json.binderbyte_masked || '',
          gemini_configured: Boolean(json.gemini_configured),
          gemini_masked: json.gemini_masked || '',
        });
      }
    } catch {
      // Abaikan jika gagal
    }
  }

  useEffect(() => {
    loadBiaya();
    loadApiSettings();
  }, []);

  async function handleSaveApiKeys(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSavingApi(true);
    try {
      const payload: Record<string, string> = {};
      if (binderbyteInput.trim()) payload.binderbyte_api_key = binderbyteInput.trim();
      if (geminiInput.trim()) payload.gemini_api_key = geminiInput.trim();
      if (Object.keys(payload).length === 0) {
        setFeedback({
          type: 'error',
          text: 'Masukkan minimal 1 API Key sebelum menyimpan.',
        });
        return;
      }
      const res = await fetch('/api/settings', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setBinderbyteInput('');
        setGeminiInput('');
        loadApiSettings();
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan API Key.' });
      }
    } catch {
      setFeedback({ type: 'error', text: 'Gagal menghubungi server saat menyimpan API Key.' });
    } finally {
      setSavingApi(false);
    }
  }

  async function handleAddAdSpend(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const amount = Number(spendAmount);

    if (isDemo) {
      const newRow: AdSpendRow = {
        id: `ads-${Date.now()}`,
        ad_date: adDate,
        platform,
        product_id: null,
        campaign_name: campaignName || null,
        spend_amount: amount,
        notes: notes || null,
        created_at: new Date().toISOString(),
      };
      setAdSpends((prev) => [newRow, ...prev]);
      setMonthSummary((prev) => {
        const nextTotal = prev.total_ads + amount;
        return {
          ...prev,
          total_ads: nextTotal,
          roas:
            nextTotal > 0
              ? Number((prev.omzet_kotor / nextTotal).toFixed(2))
              : 0,
        };
      });
      setFeedback({
        type: 'success',
        text: `Mode Demo: Biaya ${PLATFORM_LABELS[platform]} (${formatRupiah(amount)}) dicatat.`,
      });
      setCampaignName('');
      setSpendAmount('');
      setNotes('');
      return;
    }

    const res = await fetch('/api/biaya', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        ad_date: adDate,
        platform,
        campaign_name: campaignName,
        spend_amount: amount,
        notes,
      }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      setCampaignName('');
      setSpendAmount('');
      setNotes('');
      loadBiaya();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan biaya ads.' });
    }
  }

  function updateFeeField(
    channel: string,
    field:
      | 'admin_fee_pct'
      | 'extra_program_fee_pct'
      | 'fixed_fee_per_order'
      | 'ops_packing_cost',
    val: string
  ) {
    setFeeSettings((prev) =>
      prev.map((f) =>
        f.channel === channel ? { ...f, [field]: Number(val || 0) } : f
      )
    );
  }

  async function handleSaveFee(fee: MarketplaceFeeSetting) {
    setFeedback(null);
    const res = await fetch('/api/biaya', {
      method: 'PUT',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(fee),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      if (!isDemo) loadBiaya();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan pengaturan.' });
    }
  }

  const filteredAds = adSpends.filter((a) => {
    if (filterDate && a.ad_date !== filterDate) return false;
    if (filterPlatform !== 'all' && a.platform !== filterPlatform) return false;
    return true;
  });

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          Biaya Ads &amp; Pengaturan Biaya Marketplace
        </h1>
        <p className="text-sm text-slate-500">
          Catat pengeluaran iklan harian untuk hitung ROAS real, serta atur
          persentase potongan admin Shopee, TikTok Shop, dan Lazada.
          {isDemo && ' (Mode Demo)'}
        </p>
      </div>

      {/* Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-3">
        <button
          onClick={() => {
            setTab('ads');
            setFeedback(null);
          }}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
            tab === 'ads'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Megaphone className="w-4 h-4" />
          Catat Biaya Ads
        </button>
        <button
          onClick={() => {
            setTab('fees');
            setFeedback(null);
          }}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
            tab === 'fees'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <Settings2 className="w-4 h-4" />
          Pengaturan Biaya Marketplace
        </button>
        <button
          onClick={() => {
            setTab('api');
            setFeedback(null);
          }}
          className={`inline-flex items-center gap-2 px-4 py-2 rounded-xl text-sm font-semibold transition-colors ${
            tab === 'api'
              ? 'bg-indigo-600 text-white shadow-xs'
              : 'bg-white text-slate-600 border border-slate-200 hover:bg-slate-50'
          }`}
        >
          <KeyRound className="w-4 h-4" />
          API Key (Lacak Kurir &amp; AI)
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

      {/* TAB 1: CATAT BIAYA ADS */}
      {tab === 'ads' && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
              <span className="text-xs font-semibold uppercase text-slate-500">
                Total Biaya Ads Bulan Ini
              </span>
              <p className="mt-1 text-2xl font-bold text-rose-600">
                {formatRupiah(monthSummary.total_ads)}
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
              <span className="text-xs font-semibold uppercase text-slate-500">
                Omzet Kotor Bulan Ini
              </span>
              <p className="mt-1 text-2xl font-bold text-slate-900">
                {formatRupiah(monthSummary.omzet_kotor)}
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
              <span className="text-xs font-semibold uppercase text-slate-500 flex items-center gap-1">
                <TrendingUp className="w-4 h-4 text-emerald-600" />
                ROAS Bulan Ini
              </span>
              <p className="mt-1 text-2xl font-bold text-emerald-600">
                {monthSummary.roas}x
              </p>
            </div>
          </div>

          <form
            onSubmit={handleAddAdSpend}
            className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900">
              Input Pengeluaran Iklan Harian
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Tanggal
                </label>
                <input
                  type="date"
                  value={adDate}
                  onChange={(e) => setAdDate(e.target.value)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Platform Ads
                </label>
                <select
                  value={platform}
                  onChange={(e) => setPlatform(e.target.value as AdPlatform)}
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="shopee_ads">Shopee Ads</option>
                  <option value="tiktok_ads">TikTok Ads</option>
                  <option value="meta_ads">Meta Ads</option>
                  <option value="lainnya">Lainnya</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Nama Campaign / Produk
                </label>
                <input
                  value={campaignName}
                  onChange={(e) => setCampaignName(e.target.value)}
                  placeholder="Contoh: GMV Max Kemeja"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Nominal Spend (Rp) *
                </label>
                <input
                  type="number"
                  required
                  min={1}
                  value={spendAmount}
                  onChange={(e) => setSpendAmount(e.target.value)}
                  placeholder="250000"
                  className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">
                  Catatan
                </label>
                <div className="flex gap-2">
                  <input
                    value={notes}
                    onChange={(e) => setNotes(e.target.value)}
                    placeholder="Opsional"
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
            </div>
          </form>

          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <h3 className="text-base font-bold text-slate-900">
                Riwayat Biaya Iklan ({filteredAds.length})
              </h3>
              <div className="flex flex-wrap gap-2">
                <input
                  type="date"
                  value={filterDate}
                  onChange={(e) => setFilterDate(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm"
                />
                <select
                  value={filterPlatform}
                  onChange={(e) => setFilterPlatform(e.target.value)}
                  className="px-3 py-1.5 rounded-xl border border-slate-200 text-sm bg-white"
                >
                  <option value="all">Semua Platform</option>
                  <option value="shopee_ads">Shopee Ads</option>
                  <option value="tiktok_ads">TikTok Ads</option>
                  <option value="meta_ads">Meta Ads</option>
                  <option value="lainnya">Lainnya</option>
                </select>
              </div>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full text-sm text-left">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="px-4 py-3">Tanggal</th>
                    <th className="px-4 py-3">Platform</th>
                    <th className="px-4 py-3">Campaign</th>
                    <th className="px-4 py-3">Catatan</th>
                    <th className="px-4 py-3 text-right">Biaya Iklan</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredAds.map((a) => (
                    <tr key={a.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {a.ad_date}
                      </td>
                      <td className="px-4 py-3 font-semibold text-indigo-700">
                        {PLATFORM_LABELS[a.platform] ?? a.platform}
                      </td>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {a.campaign_name || '-'}
                      </td>
                      <td className="px-4 py-3 text-slate-600">{a.notes || '-'}</td>
                      <td className="px-4 py-3 text-right font-bold text-rose-600">
                        {formatRupiah(a.spend_amount)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PENGATURAN BIAYA MARKETPLACE */}
      {tab === 'fees' && (
        <div className="space-y-4">
          <div className="bg-indigo-50 border border-indigo-200 rounded-2xl p-4 text-sm text-indigo-900">
            Pengaturan di bawah digunakan otomatis oleh <strong>Kalkulator Margin</strong>{' '}
            di halaman Produk &amp; oleh fitur <strong>Upload Excel</strong> apabila file
            export marketplace tidak menyertakan kolom biaya admin.
          </div>

          <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
            {feeSettings.map((fee) => (
              <div
                key={fee.channel}
                className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <h3 className="text-base font-bold uppercase text-slate-900">
                    {fee.channel}
                  </h3>
                  <span className="text-xs font-semibold text-indigo-600 text-right">
                    Total:{' '}
                    {(
                      Number(fee.admin_fee_pct) + Number(fee.extra_program_fee_pct)
                    ).toFixed(2)}
                    % + {formatRupiah(fee.fixed_fee_per_order)}/order
                    {Number(fee.ops_packing_cost || 0) > 0 &&
                      ` + Ops/Pack ${formatRupiah(Number(fee.ops_packing_cost))}`}
                  </span>
                </div>

                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Biaya Admin (%)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={fee.admin_fee_pct}
                      onChange={(e) =>
                        updateFeeField(fee.channel, 'admin_fee_pct', e.target.value)
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Program XTRA (%)
                    </label>
                    <input
                      type="number"
                      step="0.1"
                      value={fee.extra_program_fee_pct}
                      onChange={(e) =>
                        updateFeeField(
                          fee.channel,
                          'extra_program_fee_pct',
                          e.target.value
                        )
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-slate-600 mb-1">
                      Biaya Proses (Rp)
                    </label>
                    <input
                      type="number"
                      value={fee.fixed_fee_per_order}
                      onChange={(e) =>
                        updateFeeField(
                          fee.channel,
                          'fixed_fee_per_order',
                          e.target.value
                        )
                      }
                      className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-semibold text-indigo-700 mb-1">
                      Biaya Operasional + Packing (Rp)
                    </label>
                    <input
                      type="number"
                      min={0}
                      value={fee.ops_packing_cost ?? 0}
                      onChange={(e) =>
                        updateFeeField(
                          fee.channel,
                          'ops_packing_cost',
                          e.target.value
                        )
                      }
                      placeholder="Contoh: 3500"
                      className="w-full px-3 py-2 rounded-xl border border-indigo-200 text-sm font-medium"
                    />
                  </div>
                </div>

                <div className="flex justify-end">
                  <button
                    onClick={() => handleSaveFee(fee)}
                    className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
                  >
                    <Save className="w-4 h-4" />
                    Simpan Pengaturan {fee.channel.toUpperCase()}
                  </button>
                </div>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* TAB 3: PENGATURAN API KEY (BINDERBYTE & GEMINI AI) */}
      {tab === 'api' && (
        <form
          onSubmit={handleSaveApiKeys}
          className="bg-white rounded-2xl p-6 border border-slate-200 shadow-xs space-y-5 max-w-2xl"
        >
          <div>
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <KeyRound className="w-4 h-4" />
              Integrasi API Key (Lacak Resi Otomatis &amp; Asisten AI)
            </h2>
            <p className="text-xs text-slate-500 mt-1">
              Simpan API Key langsung di sini agar halaman <strong>Pesanan &amp; Resi</strong> otomatis menampilkan posisi paket terbaru tanpa perlu klik Lacak.
            </p>
          </div>

          <div className="space-y-4">
            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-slate-800">
                  BinderByte API Key (Lacak Kurir Otomatis)
                </label>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                    apiStatus.binderbyte_configured
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-amber-100 text-amber-800'
                  }`}
                >
                  {apiStatus.binderbyte_configured
                    ? `Aktif (${apiStatus.binderbyte_masked})`
                    : 'Belum Diisi'}
                </span>
              </div>
              <input
                type="password"
                value={binderbyteInput}
                onChange={(e) => setBinderbyteInput(e.target.value)}
                placeholder={
                  apiStatus.binderbyte_configured
                    ? 'Isi API Key baru jika ingin mengganti...'
                    : 'Tempel API Key dari binderbyte.com di sini...'
                }
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm font-mono"
              />
              <p className="text-[11px] text-slate-500">
                Mendukung SPX Express, J&amp;T, JNE, SiCepat, AnterAja, Ninja, ID Express, POS, dll.
              </p>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-2">
              <div className="flex items-center justify-between gap-2">
                <label className="text-xs font-bold text-slate-800">
                  Gemini API Key (Opsional — Upgrade Chatbox Asisten)
                </label>
                <span
                  className={`px-2 py-0.5 rounded-full text-[11px] font-semibold ${
                    apiStatus.gemini_configured
                      ? 'bg-emerald-100 text-emerald-800'
                      : 'bg-slate-200 text-slate-600'
                  }`}
                >
                  {apiStatus.gemini_configured
                    ? `Aktif (${apiStatus.gemini_masked})`
                    : 'Opsional (Mode SOP Aktif)'}
                </span>
              </div>
              <input
                type="password"
                value={geminiInput}
                onChange={(e) => setGeminiInput(e.target.value)}
                placeholder="Opsional: Tempel Gemini API Key untuk jawaban AI bebas..."
                className="w-full px-3.5 py-2.5 rounded-xl border border-slate-200 bg-white text-sm font-mono"
              />
            </div>
          </div>

          <div className="flex justify-end">
            <button
              type="submit"
              disabled={savingApi}
              className="inline-flex items-center gap-1.5 px-5 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 disabled:opacity-60"
            >
              <Save className="w-4 h-4" />
              {savingApi ? 'Menyimpan...' : 'Simpan API Key'}
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
