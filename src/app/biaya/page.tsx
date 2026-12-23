'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import {
  Megaphone,
  Settings2,
  TrendingUp,
  CheckCircle2,
  AlertCircle,
  Save,
  KeyRound,
  RefreshCw,
  Sparkles,
  ExternalLink,
  Percent,
} from 'lucide-react';
import { formatRupiah, getTodayDateWIB } from '@/lib/format';
import { getClientCache, getClientCacheAgeMs, setClientCache } from '@/lib/client-cache';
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
    total_marketplace_fees: 0,
    total_affiliate_fees: 0,
    affiliate_pct: 0,
    total_hpp: 0,
    roas: 0,
    acos_pct: 0,
    order_count: 0,
    avg_ads_per_order: 0,
    net_profit_after_ads: 0,
    margin_after_ads_pct: 0,
  });
  const [actualTelemetry, setActualTelemetry] = useState<{
    settled_count: number;
    total_revenue: number;
    platform_commission_pct: number;
    dynamic_commission_pct: number;
    program_cashback_pct: number;
    shipping_program_pct: number;
    pph22_pct?: number;
    other_pct: number;
    avg_fixed_fee: number;
    gmv_max_ads_pct: number;
    affiliate_pct: number;
    non_ads_marketplace_pct: number;
    recommended_admin_pct: number;
    recommended_program_pct: number;
    total_all_fees_pct: number;
  } | null>(null);
  const [actualShopeeTelemetry, setActualShopeeTelemetry] = useState<{
    settled_count: number;
    total_revenue: number;
    platform_commission_pct: number;
    dynamic_commission_pct: number;
    program_cashback_pct: number;
    shipping_program_pct: number;
    pph22_pct?: number;
    other_pct: number;
    avg_fixed_fee: number;
    gmv_max_ads_pct: number;
    affiliate_pct: number;
    non_ads_marketplace_pct: number;
    recommended_admin_pct: number;
    recommended_program_pct: number;
    total_all_fees_pct: number;
  } | null>(null);
  const [orderMarginPreview, setOrderMarginPreview] = useState<
    Array<{
      order_no: string;
      order_date: string;
      channel: string;
      customer_name: string;
      gross_amount: number;
      total_hpp: number;
      marketplace_fee: number;
      marketplace_fee_pct: number;
      fee_source: 'actual_settlement' | 'estimated';
      ads_cost: number;
      ads_source: 'actual' | 'actual_plus_allocated' | 'allocated' | 'none';
      ads_pct: number;
      net_settlement: number;
      net_profit_after_ads: number;
      margin_after_ads_pct: number;
    }>
  >([]);
  const [syncingAds, setSyncingAds] = useState(false);
  const [dailyExtraTiktok, setDailyExtraTiktok] = useState('1750000');
  const [tiktokAdsMode, setTiktokAdsMode] = useState<'total_target' | 'extra_only'>('total_target');
  const [savingDailyExtra, setSavingDailyExtra] = useState(false);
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

  async function loadBiaya(forceFresh = false) {
    const applyBiayaJson = (json: Record<string, unknown>) => {
      setIsDemo(Boolean(json.is_demo));
      setAdSpends((json.ad_spends as AdSpendRow[]) ?? []);
      setFeeSettings((json.fee_settings as MarketplaceFeeSetting[]) ?? []);
      if (json.month_summary) {
        setMonthSummary((prev) => ({ ...prev, ...(json.month_summary as typeof prev) }));
      }
      setActualTelemetry((json.actual_tiktok_telemetry as typeof actualTelemetry) ?? null);
      setActualShopeeTelemetry(
        (json.actual_shopee_telemetry as typeof actualShopeeTelemetry) ?? null
      );
      setOrderMarginPreview(
        (json.order_margin_preview as typeof orderMarginPreview) ?? []
      );
      const cfg = json.daily_extra_ads_config as
        | { tiktok_daily_extra_ads?: number; tiktok_ads_mode?: 'total_target' | 'extra_only' }
        | undefined;
      if (cfg?.tiktok_daily_extra_ads !== undefined) {
        setDailyExtraTiktok(String(cfg.tiktok_daily_extra_ads));
      }
      if (cfg?.tiktok_ads_mode) {
        setTiktokAdsMode(cfg.tiktok_ads_mode);
      }
    };

    if (!forceFresh) {
      const cached = getClientCache<Record<string, unknown>>('biaya:main', 180_000);
      if (cached && cached.ok) {
        applyBiayaJson(cached);
        if (getClientCacheAgeMs('biaya:main') < 45_000) return;
      }
    }

    try {
      const res = await fetch('/api/biaya', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setClientCache('biaya:main', json);
        applyBiayaJson(json);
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
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (tab === 'api') {
      loadApiSettings();
    }
  }, [tab]);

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
      loadBiaya(true);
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
      if (!isDemo) loadBiaya(true);
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan pengaturan.' });
    }
  }

  async function handleSaveDailyExtraAds(e: React.FormEvent) {
    e.preventDefault();
    setSavingDailyExtra(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/biaya', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'save_daily_extra_ads',
          tiktok_daily_extra_ads: Number(dailyExtraTiktok || 0),
          tiktok_ads_mode: tiktokAdsMode,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        await loadBiaya(true);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan tambahan biaya ads harian.' });
      }
    } finally {
      setSavingDailyExtra(false);
    }
  }

  async function handleSyncLiveAdsAndFees() {
    setSyncingAds(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/integrasi/sync', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_finance' }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message || 'Biaya Ads & potongan aktual TikTok berhasil disinkronkan!' });
        await loadBiaya(true);
      } else {
        setFeedback({ type: 'error', text: json.error || 'Gagal sinkronisasi biaya live.' });
      }
    } finally {
      setSyncingAds(false);
    }
  }

  async function handleApplyActualTiktokFee() {
    if (!actualTelemetry) return;
    const currentTt = feeSettings.find((f) => f.channel === 'tiktok');
    const updated: MarketplaceFeeSetting = {
      id: currentTt?.id ?? 'tiktok',
      channel: 'tiktok',
      admin_fee_pct: actualTelemetry.recommended_admin_pct,
      extra_program_fee_pct: actualTelemetry.recommended_program_pct,
      fixed_fee_per_order: actualTelemetry.avg_fixed_fee || 1250,
      ops_packing_cost: currentTt?.ops_packing_cost ?? 0,
    };
    await handleSaveFee(updated);
  }

  async function handleApplyActualShopeeFee() {
    if (!actualShopeeTelemetry) return;
    const currentShp = feeSettings.find((f) => f.channel === 'shopee');
    const updated: MarketplaceFeeSetting = {
      id: currentShp?.id ?? 'shopee',
      channel: 'shopee',
      admin_fee_pct: actualShopeeTelemetry.recommended_admin_pct,
      extra_program_fee_pct: actualShopeeTelemetry.recommended_program_pct,
      fixed_fee_per_order: actualShopeeTelemetry.avg_fixed_fee || 1250,
      ops_packing_cost: currentShp?.ops_packing_cost ?? 0,
    };
    await handleSaveFee(updated);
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

      {/* TAB 1: CATAT BIAYA ADS & MARGIN PER PESANAN */}
      {tab === 'ads' && (
        <div className="space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-indigo-50/70 border border-indigo-200 rounded-2xl p-4">
            <div className="text-xs sm:text-sm text-indigo-950">
              <strong>Auto-Sync Biaya Ads Omnichannel (Shopee Ads V2 Live + TikTok GMV Max):</strong>{' '}
              Spend harian <strong>Shopee Ads (CPC)</strong> dan potongan <strong>Escrow/Finance</strong>{' '}
              ditarik otomatis langsung dari API resmi Shopee &amp; TikTok. Untuk TikTok (di luar GMV Max), sistem memakai target harian Rp 1,5 jt–2,0 jt/hari di bawah atau{' '}
              <Link href="/integrasi" className="underline font-bold text-indigo-700">
                TikTok Marketing API di menu Integrasi
              </Link>
              .
            </div>
            <div className="flex flex-wrap items-center gap-2 shrink-0">
              <Link
                href="/integrasi"
                className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-white hover:bg-indigo-50 text-indigo-700 border border-indigo-300"
              >
                <ExternalLink className="w-3.5 h-3.5" />
                Hubungkan Ads Real-Time
              </Link>
              <button
                type="button"
                onClick={handleSyncLiveAdsAndFees}
                disabled={syncingAds}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2 rounded-xl text-xs font-bold bg-indigo-600 hover:bg-indigo-700 text-white shadow-xs shrink-0 disabled:opacity-60"
              >
                <RefreshCw className={`w-3.5 h-3.5 ${syncingAds ? 'animate-spin' : ''}`} />
                {syncingAds ? 'Menarik Ads Live...' : 'Sync Biaya & Ads Live'}
              </button>
            </div>
          </div>

          {/* Pengaturan Biaya Ads Harian Otomatis (Kisaran Rp 1.500.000 - Rp 2.000.000/hari) */}
          <form
            onSubmit={handleSaveDailyExtraAds}
            className="bg-fuchsia-50/70 border border-fuchsia-200 rounded-2xl p-4 space-y-3"
          >
            <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3">
              <div className="space-y-1 flex-1">
                <div className="text-xs font-bold uppercase text-fuchsia-900">
                  Biaya Ads Harian Otomatis TikTok (Rentang Rp 1.500.000 – Rp 2.000.000 / hari)
                </div>
                <p className="text-xs text-fuchsia-800/90">
                  Pada mode <strong>Target Total Harian</strong>, sistem otomatis melengkapi selisih
                  dari GMV Max settlement agar <strong>total biaya Ads per hari</strong> persis
                  sesuai nominal harian toko Anda (mis. <strong>Rp 1.750.000/hari</strong>), dan
                  langsung diterapkan ke ACOS, ROAS, Laba Rugi, serta Detail Laba per Pesanan.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <select
                  value={tiktokAdsMode}
                  onChange={(e) =>
                    setTiktokAdsMode(
                      e.target.value === 'extra_only' ? 'extra_only' : 'total_target'
                    )
                  }
                  className="px-3 py-2 rounded-xl border border-fuchsia-300 bg-white text-xs font-semibold text-slate-800"
                >
                  <option value="total_target">Target Total Harian (incl. GMV Max)</option>
                  <option value="extra_only">Tambahan di Luar GMV Max</option>
                </select>
                <div className="relative">
                  <span className="absolute left-3 top-1/2 -translate-y-1/2 text-xs font-bold text-slate-400">
                    Rp
                  </span>
                  <input
                    type="number"
                    min={0}
                    step={50000}
                    value={dailyExtraTiktok}
                    onChange={(e) => setDailyExtraTiktok(e.target.value)}
                    className="pl-9 pr-3 py-2 w-40 rounded-xl border border-fuchsia-300 bg-white text-sm font-bold text-slate-900"
                  />
                </div>
                <button
                  type="submit"
                  disabled={savingDailyExtra}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-fuchsia-700 hover:bg-fuchsia-800 text-white text-xs font-bold shadow-xs disabled:opacity-60"
                >
                  <Save className="w-3.5 h-3.5" />
                  {savingDailyExtra ? 'Menyinkronkan...' : 'Simpan & Sinkronkan'}
                </button>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-1.5 text-[11px]">
              <span className="text-fuchsia-800 font-semibold mr-1">Preset Cepat:</span>
              {[
                { label: 'Rp 1,5 jt/hari', val: '1500000' },
                { label: 'Rp 1,75 jt/hari (Tengah)', val: '1750000' },
                { label: 'Rp 2,0 jt/hari', val: '2000000' },
              ].map((p) => (
                <button
                  key={p.val}
                  type="button"
                  onClick={() => setDailyExtraTiktok(p.val)}
                  className={`px-2.5 py-1 rounded-lg border font-bold transition-colors ${
                    dailyExtraTiktok === p.val
                      ? 'bg-fuchsia-700 text-white border-fuchsia-700'
                      : 'bg-white text-fuchsia-800 border-fuchsia-200 hover:bg-fuchsia-100'
                  }`}
                >
                  {p.label}
                </button>
              ))}
            </div>
          </form>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3.5">
            <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
              <span className="text-[11px] font-bold uppercase text-slate-500">
                Total Biaya Ads Bulan Ini (+PPN 11%)
              </span>
              <p className="mt-1 text-xl font-black text-rose-600">
                {formatRupiah(monthSummary.total_ads)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                ACOS: <strong>{monthSummary.acos_pct}%</strong>
                {monthSummary.total_affiliate_fees > 0 && (
                  <>
                    {' '}· Afiliasi:{' '}
                    <strong className="text-violet-700">
                      {formatRupiah(monthSummary.total_affiliate_fees)} ({monthSummary.affiliate_pct}%)
                    </strong>
                  </>
                )}
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
              <span className="text-[11px] font-bold uppercase text-slate-500">
                Omzet Kotor Bulan Ini
              </span>
              <p className="mt-1 text-xl font-black text-slate-900">
                {formatRupiah(monthSummary.omzet_kotor)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                {monthSummary.order_count.toLocaleString('id-ID')} pesanan aktif
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
              <span className="text-[11px] font-bold uppercase text-slate-500 flex items-center gap-1">
                <TrendingUp className="w-3.5 h-3.5 text-emerald-600" />
                ROAS Bulan Ini
              </span>
              <p className="mt-1 text-xl font-black text-emerald-600">
                {monthSummary.roas}x
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Omzet / Total Ads
              </p>
            </div>
            <div className="bg-white rounded-2xl p-4 border border-slate-200 shadow-xs">
              <span className="text-[11px] font-bold uppercase text-slate-500 flex items-center gap-1">
                <Percent className="w-3.5 h-3.5 text-fuchsia-600" />
                Rata-rata Ads / Pesanan
              </span>
              <p className="mt-1 text-xl font-black text-fuchsia-700">
                {formatRupiah(monthSummary.avg_ads_per_order)}
              </p>
              <p className="text-[11px] text-slate-500 mt-0.5">
                Beban iklan per order
              </p>
            </div>
            <div className="bg-emerald-50/70 rounded-2xl p-4 border border-emerald-200 shadow-xs">
              <span className="text-[11px] font-bold uppercase text-emerald-800">
                Laba &amp; Margin Setelah Ads
              </span>
              <p
                className={`mt-1 text-xl font-black ${
                  monthSummary.net_profit_after_ads >= 0 ? 'text-emerald-700' : 'text-rose-700'
                }`}
              >
                {formatRupiah(monthSummary.net_profit_after_ads)}
              </p>
              <p className="text-[11px] font-bold text-emerald-800 mt-0.5">
                Margin Riil: {monthSummary.margin_after_ads_pct}%
              </p>
            </div>
          </div>

          {/* Preview Biaya Ads & Margin Bersih Per Pesanan */}
          {orderMarginPreview.length > 0 && (
            <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
              <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-bold text-slate-900">
                    Cek Biaya Ads &amp; Margin Bersih Per Pesanan (25 Pesanan Terbaru)
                  </h3>
                  <p className="text-xs text-slate-500">
                    Menampilkan potongan marketplace, HPP, <strong>Biaya Ads per pesanan</strong>{' '}
                    (Aktual GMV Max / Alokasi ACOS Harian), serta <strong>Margin Bersih (Rp &amp; %)</strong>.
                  </p>
                </div>
                <Link
                  href="/pesanan"
                  className="inline-flex items-center gap-1 px-3 py-1.5 rounded-xl bg-slate-900 text-white text-xs font-bold hover:bg-slate-800 shrink-0"
                >
                  Lihat Semua di Seller Center
                  <ExternalLink className="w-3 h-3" />
                </Link>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-500 uppercase text-[10px]">
                    <tr>
                      <th className="px-3.5 py-2.5">No. Pesanan &amp; Tgl</th>
                      <th className="px-3.5 py-2.5 text-right">Harga Jual</th>
                      <th className="px-3.5 py-2.5 text-right">Potongan MP</th>
                      <th className="px-3.5 py-2.5 text-right">Biaya Ads</th>
                      <th className="px-3.5 py-2.5 text-right">HPP</th>
                      <th className="px-3.5 py-2.5 text-right">Margin Bersih (Setelah Ads)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {orderMarginPreview.map((ord) => (
                      <tr key={ord.order_no} className="hover:bg-slate-50/70">
                        <td className="px-3.5 py-2.5">
                          <span className="font-mono font-bold text-slate-900 block">
                            #{ord.order_no}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {ord.order_date} • {ord.channel.toUpperCase()} • {ord.customer_name}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 text-right font-bold text-slate-900">
                          {formatRupiah(ord.gross_amount)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <span className="font-semibold text-amber-700 block">
                            -{formatRupiah(ord.marketplace_fee)}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {ord.marketplace_fee_pct}% ({ord.fee_source === 'actual_settlement' ? 'Aktual' : 'Est.'})
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <span className="font-semibold text-fuchsia-700 block">
                            {ord.ads_cost > 0 ? `-${formatRupiah(ord.ads_cost)}` : 'Rp 0'}
                          </span>
                          <span className="text-[10px] text-slate-400">
                            {ord.ads_source === 'actual_plus_allocated'
                              ? `GMV Max + Top-Up (${ord.ads_pct}%)`
                              : ord.ads_source === 'actual'
                                ? `GMV Max Aktual (${ord.ads_pct}%)`
                                : ord.ads_source === 'allocated'
                                  ? `Alokasi ACOS (${ord.ads_pct}%)`
                                  : 'Tanpa Ads'}
                          </span>
                        </td>
                        <td className="px-3.5 py-2.5 text-right text-slate-600">
                          {formatRupiah(ord.total_hpp)}
                        </td>
                        <td className="px-3.5 py-2.5 text-right">
                          <span
                            className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-lg font-extrabold ${
                              ord.net_profit_after_ads >= 0
                                ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                                : 'bg-rose-50 text-rose-700 border border-rose-200'
                            }`}
                          >
                            {ord.net_profit_after_ads >= 0 ? '+' : ''}
                            {formatRupiah(ord.net_profit_after_ads)} ({ord.margin_after_ads_pct}%)
                          </span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}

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
                    <th className="px-4 py-3 text-right">Biaya Iklan (incl. PPN 11%)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredAds.map((a) => {
                    const withPpn = a.spend_amount_with_ppn ?? Math.round(a.spend_amount * 1.11);
                    const ppnVal = a.ppn_amount ?? Math.max(0, withPpn - a.spend_amount);
                    return (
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
                      <td className="px-4 py-3 text-right">
                        <div className="font-bold text-rose-600">
                          {formatRupiah(withPpn)}
                        </div>
                        <div className="text-[11px] text-slate-400">
                          Dasar {formatRupiah(a.spend_amount)} + PPN {formatRupiah(ppnVal)}
                        </div>
                      </td>
                    </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: PENGATURAN BIAYA MARKETPLACE */}
      {tab === 'fees' && (
        <div className="space-y-4">
          {actualTelemetry && (
            <div className="bg-emerald-50 border border-emerald-200 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-sm font-bold text-emerald-950">
                  <Sparkles className="w-4 h-4 text-emerald-600" />
                  Tarif Aktual Toko TikTok Shop (Dari {actualTelemetry.settled_count} Pesanan Settlement Resmi)
                </div>
                <div className="flex flex-wrap gap-2 text-xs text-emerald-900">
                  <span className="px-2 py-0.5 rounded-md bg-white border border-emerald-200 font-semibold">
                    Biaya komisi platform: <strong>{actualTelemetry.platform_commission_pct}%</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white border border-emerald-200 font-semibold">
                    Komisi dinamis: <strong>{actualTelemetry.dynamic_commission_pct}%</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white border border-emerald-200 font-semibold">
                    Program Growth Xtra: <strong>{actualTelemetry.program_cashback_pct}%</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white border border-emerald-200 font-semibold">
                    Ongkir (avg): <strong>{actualTelemetry.shipping_program_pct}%</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white border border-emerald-200 font-semibold">
                    Biaya pemrosesan pesanan: <strong>{formatRupiah(actualTelemetry.avg_fixed_fee)}</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white border border-emerald-200 font-semibold">
                    PPh Pasal 22 dipungut: <strong>{actualTelemetry.pph22_pct ?? actualTelemetry.other_pct}%</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-fuchsia-50 border border-fuchsia-200 text-fuchsia-800 font-semibold">
                    + Variabel GMV Max Ads {actualTelemetry.gmv_max_ads_pct}% &amp; Komisi Afiliasi {actualTelemetry.affiliate_pct}%
                  </span>
                </div>
                <p className="text-[11px] text-emerald-800">
                  Tarif rekomendasi non-ads: Admin <strong>{actualTelemetry.recommended_admin_pct}%</strong> + Program{' '}
                  <strong>{actualTelemetry.recommended_program_pct}%</strong> ={' '}
                  <strong>{actualTelemetry.non_ads_marketplace_pct}% + {formatRupiah(actualTelemetry.avg_fixed_fee)}/order</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={handleApplyActualTiktokFee}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs shrink-0"
              >
                <CheckCircle2 className="w-4 h-4" />
                Terapkan Tarif Aktual TikTok
              </button>
            </div>
          )}

          {actualShopeeTelemetry && (
            <div className="bg-orange-50 border border-orange-200 rounded-2xl p-4 flex flex-col lg:flex-row lg:items-center justify-between gap-4">
              <div className="space-y-1.5">
                <div className="flex items-center gap-2 text-sm font-bold text-orange-950">
                  <Sparkles className="w-4 h-4 text-orange-600" />
                  Tarif Aktual Toko Shopee (Dari {actualShopeeTelemetry.settled_count} Pesanan Escrow Resmi)
                </div>
                <div className="flex flex-wrap gap-2 text-xs text-orange-900">
                  <span className="px-2 py-0.5 rounded-md bg-white border border-orange-200 font-semibold">
                    Biaya Admin Shopee: <strong>{actualShopeeTelemetry.platform_commission_pct}%</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white border border-orange-200 font-semibold">
                    Program XTRA/Layanan: <strong>{actualShopeeTelemetry.program_cashback_pct}%</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white border border-orange-200 font-semibold">
                    Ongkir/Proteksi: <strong>{actualShopeeTelemetry.shipping_program_pct}%</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white border border-orange-200 font-semibold">
                    Biaya pemrosesan: <strong>{formatRupiah(actualShopeeTelemetry.avg_fixed_fee)}</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white border border-orange-200 font-semibold">
                    PPh 22: <strong>{actualShopeeTelemetry.pph22_pct ?? 0}%</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-white border border-orange-200 font-semibold">
                    Teknis/Escrow: <strong>{actualShopeeTelemetry.gmv_max_ads_pct}%</strong>
                  </span>
                  <span className="px-2 py-0.5 rounded-md bg-fuchsia-50 border border-fuchsia-200 text-fuchsia-800 font-semibold">
                    + Komisi Afiliasi AMS {actualShopeeTelemetry.affiliate_pct}%
                  </span>
                </div>
                <p className="text-[11px] text-orange-800">
                  Tarif rekomendasi Shopee: Admin <strong>{actualShopeeTelemetry.recommended_admin_pct}%</strong> + Program/Teknis/PPh{' '}
                  <strong>{actualShopeeTelemetry.recommended_program_pct}%</strong> ={' '}
                  <strong>{actualShopeeTelemetry.non_ads_marketplace_pct}% + {formatRupiah(actualShopeeTelemetry.avg_fixed_fee)}/order</strong>.
                </p>
              </div>
              <button
                type="button"
                onClick={handleApplyActualShopeeFee}
                className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl bg-orange-600 hover:bg-orange-700 text-white text-xs font-bold shadow-xs shrink-0"
              >
                <CheckCircle2 className="w-4 h-4" />
                Terapkan Tarif Aktual Shopee
              </button>
            </div>
          )}

          <div className="bg-indigo-50 border border-indigo-200 rounded-2xl p-4 text-sm text-indigo-900">
            Pengaturan di bawah digunakan otomatis oleh <strong>Daftar Pesanan Seller Center</strong>{' '}
            (untuk pesanan yang belum cair), <strong>Kalkulator Margin Produk</strong>, serta{' '}
            <strong>Upload Excel</strong>. Saat settlement resmi masuk, angka otomatis diganti
            dengan potongan 100% aktual dari marketplace.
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
