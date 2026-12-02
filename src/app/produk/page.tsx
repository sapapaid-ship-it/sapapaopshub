'use client';

import { useEffect, useState } from 'react';
import {
  Calculator,
  Plus,
  Search,
  Trash2,
  CheckCircle2,
  AlertCircle,
  AlertTriangle,
  Pencil,
} from 'lucide-react';
import { formatRupiah } from '@/lib/format';
import {
  calculateChannelMargin,
  DEFAULT_MARKETPLACE_FEES,
} from '@/lib/margin';
import {
  Channel,
  MarketplaceFeeSetting,
  ProductVariantWithProduct,
} from '@/lib/types';

interface DraftVariant {
  sku: string;
  color: string;
  size: string;
  hpp: string;
  packing_cost: string;
  harga_jual_shopee: string;
  harga_jual_tiktok: string;
  harga_jual_lazada: string;
  harga_reseller: string;
  initial_stock: string;
}

const EMPTY_VARIANT: DraftVariant = {
  sku: '',
  color: '',
  size: 'All Size',
  hpp: '60000',
  packing_cost: '2500',
  harga_jual_shopee: '129000',
  harga_jual_tiktok: '125000',
  harga_jual_lazada: '129000',
  harga_reseller: '95000',
  initial_stock: '20',
};

export default function ProdukMarginPage() {
  const [variants, setVariants] = useState<ProductVariantWithProduct[]>([]);
  const [feeSettings, setFeeSettings] = useState<Record<Channel, MarketplaceFeeSetting>>(
    DEFAULT_MARKETPLACE_FEES
  );
  const [isDemo, setIsDemo] = useState(false);
  const [search, setSearch] = useState('');
  const [showForm, setShowForm] = useState(false);
  const [showCalc, setShowCalc] = useState(true);
  const [calcHpp, setCalcHpp] = useState('65000');
  const [calcPacking, setCalcPacking] = useState('2500');
  const [calcAdsPerPcs, setCalcAdsPerPcs] = useState('5000');
  const [calcTargetMargin, setCalcTargetMargin] = useState('25');
  const [calcPrice, setCalcPrice] = useState('129000');
  const [editingVariant, setEditingVariant] =
    useState<ProductVariantWithProduct | null>(null);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Add Product Multi-Variant Form
  const [productName, setProductName] = useState('');
  const [category, setCategory] = useState('Atasan Wanita');
  const [draftVariants, setDraftVariants] = useState<DraftVariant[]>([
    { ...EMPTY_VARIANT },
  ]);

  async function loadData() {
    try {
      const res = await fetch('/api/produk', { cache: 'no-store' });
      const json = await res.json();
      if (json.ok) {
        setIsDemo(Boolean(json.is_demo));
        setVariants(json.variants ?? []);
        if (Array.isArray(json.fee_settings)) {
          const map = { ...DEFAULT_MARKETPLACE_FEES };
          for (const f of json.fee_settings as MarketplaceFeeSetting[]) {
            map[f.channel] = f;
          }
          setFeeSettings(map);
        }
      }
    } catch (err) {
      console.error(err);
    }
  }

  useEffect(() => {
    loadData();
  }, []);

  function updateDraft(idx: number, field: keyof DraftVariant, val: string) {
    setDraftVariants((prev) =>
      prev.map((item, i) => (i === idx ? { ...item, [field]: val } : item))
    );
  }

  async function handleSaveProduct(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);

    if (isDemo) {
      const added: ProductVariantWithProduct[] = draftVariants.map((d, i) => ({
        id: `var-demo-${Date.now()}-${i}`,
        product_id: `prod-demo-${Date.now()}`,
        product_name: productName,
        category,
        sku: d.sku.toUpperCase(),
        color: d.color || '-',
        size: d.size || 'All Size',
        hpp: Number(d.hpp || 0),
        packing_cost: Number(d.packing_cost || 0),
        harga_jual_shopee: Number(d.harga_jual_shopee || 0),
        harga_jual_tiktok: Number(d.harga_jual_tiktok || 0),
        harga_jual_lazada: Number(d.harga_jual_lazada || 0),
        harga_fix: Number(d.harga_jual_shopee || 0),
        harga_reseller: Number(d.harga_reseller || 0),
        stock_qty: Number(d.initial_stock || 0),
        min_stock_alert: 5,
      }));
      setVariants((prev) => [...added, ...prev]);
      setFeedback({
        type: 'success',
        text: `Mode Demo: Produk "${productName}" (${added.length} varian) ditambahkan.`,
      });
      setProductName('');
      setDraftVariants([{ ...EMPTY_VARIANT }]);
      setShowForm(false);
      return;
    }

    const res = await fetch('/api/produk', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        product_name: productName,
        category,
        variants: draftVariants.map((d) => ({
          sku: d.sku,
          color: d.color,
          size: d.size,
          hpp: Number(d.hpp || 0),
          packing_cost: Number(d.packing_cost || 0),
          harga_jual_shopee: Number(d.harga_jual_shopee || 0),
          harga_jual_tiktok: Number(d.harga_jual_tiktok || 0),
          harga_jual_lazada: Number(d.harga_jual_lazada || 0),
          harga_fix: Number(d.harga_jual_shopee || 0),
          harga_reseller: Number(d.harga_reseller || 0),
          initial_stock: Number(d.initial_stock || 0),
        })),
      }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      setProductName('');
      setDraftVariants([{ ...EMPTY_VARIANT }]);
      setShowForm(false);
      loadData();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal menyimpan produk.' });
    }
  }

  async function handleSaveEdit(e: React.FormEvent) {
    e.preventDefault();
    if (!editingVariant) return;
    setFeedback(null);

    if (isDemo) {
      setVariants((prev) =>
        prev.map((v) => (v.id === editingVariant.id ? editingVariant : v))
      );
      setFeedback({
        type: 'success',
        text: `Mode Demo: Harga & HPP ${editingVariant.sku} diperbarui.`,
      });
      setEditingVariant(null);
      return;
    }

    const res = await fetch('/api/produk', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        variant_id: editingVariant.id,
        hpp: editingVariant.hpp,
        packing_cost: editingVariant.packing_cost ?? 0,
        harga_jual_shopee: editingVariant.harga_jual_shopee ?? editingVariant.harga_fix,
        harga_jual_tiktok: editingVariant.harga_jual_tiktok ?? editingVariant.harga_fix,
        harga_jual_lazada: editingVariant.harga_jual_lazada ?? editingVariant.harga_fix,
        harga_fix: editingVariant.harga_jual_shopee ?? editingVariant.harga_fix,
        harga_reseller: editingVariant.harga_reseller,
      }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      setEditingVariant(null);
      loadData();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal memperbarui varian.' });
    }
  }

  const filtered = variants.filter((v) => {
    const q = search.toLowerCase();
    return (
      !q ||
      v.sku.toLowerCase().includes(q) ||
      v.product_name.toLowerCase().includes(q) ||
      v.color.toLowerCase().includes(q)
    );
  });

  function renderMarginBadge(
    sellingPrice: number,
    hpp: number,
    packing: number,
    channel: Channel
  ) {
    const m = calculateChannelMargin(
      sellingPrice,
      hpp,
      packing,
      feeSettings[channel]
    );
    return (
      <div className="space-y-0.5">
        <div className="font-semibold text-slate-900">
          {formatRupiah(m.sellingPrice)}
        </div>
        <div
          className={`inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[11px] font-bold ${
            m.isLowMargin
              ? 'bg-rose-100 text-rose-700'
              : 'bg-emerald-50 text-emerald-700'
          }`}
        >
          {m.isLowMargin && <AlertTriangle className="w-3 h-3" />}
          {formatRupiah(m.netProfit)} ({m.marginPct}%)
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Master Produk &amp; Kalkulator Margin
          </h1>
          <p className="text-sm text-slate-500">
            Atur HPP, biaya packing, harga jual per channel, dan pantau margin
            bersih (merah jika &lt; 15%).{isDemo && ' (Mode Demo)'}
          </p>
        </div>

        <div className="flex flex-wrap gap-2">
          <button
            onClick={() => setShowCalc(!showCalc)}
            className="inline-flex items-center gap-1.5 px-3.5 py-2.5 rounded-xl text-sm font-semibold bg-white border border-slate-200 text-slate-700 hover:bg-slate-50 shadow-xs"
          >
            <Calculator className="w-4 h-4 text-indigo-600" />
            {showCalc ? 'Sembunyikan Kalkulator' : 'Kalkulator Marketplace'}
          </button>
          <button
            onClick={() => setShowForm(!showForm)}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
          >
            <Plus className="w-4 h-4" />
            {showForm ? 'Tutup Form Produk' : 'Tambah Produk & Multi-Varian'}
          </button>
        </div>
      </div>

      {/* Kalkulator Marketplace Standalone */}
      {showCalc && (
        <div className="bg-white rounded-2xl p-5 border border-indigo-200 shadow-xs space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Calculator className="w-5 h-5 text-indigo-600" />
              Kalkulator Marketplace (Simulasi Profit &amp; Rekomendasi Harga Jual)
            </h2>
            <span className="text-xs text-slate-500">
              Otomatis memakai tarif Admin + XTRA + Biaya Proses + Ops/Packing dari Pengaturan Biaya
            </span>
          </div>

          <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                HPP Produk (Rp)
              </label>
              <input
                type="number"
                value={calcHpp}
                onChange={(e) => setCalcHpp(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Biaya Packing (Rp)
              </label>
              <input
                type="number"
                value={calcPacking}
                onChange={(e) => setCalcPacking(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Est. Ads / Pcs (Rp)
              </label>
              <input
                type="number"
                value={calcAdsPerPcs}
                onChange={(e) => setCalcAdsPerPcs(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-indigo-700 mb-1">
                Simulasi Harga Jual (Rp)
              </label>
              <input
                type="number"
                value={calcPrice}
                onChange={(e) => setCalcPrice(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-indigo-300 text-sm font-semibold"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-emerald-700 mb-1">
                Target Margin (%)
              </label>
              <input
                type="number"
                value={calcTargetMargin}
                onChange={(e) => setCalcTargetMargin(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-emerald-300 text-sm font-semibold"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
            {(['shopee', 'tiktok', 'lazada', 'reseller'] as Channel[]).map((ch) => {
              const fee = feeSettings[ch];
              const opsPackingChannel = Number(fee?.ops_packing_cost || 0);
              const modalTotal =
                Number(calcHpp || 0) +
                Number(calcPacking || 0) +
                Number(calcAdsPerPcs || 0) +
                opsPackingChannel;
              const sim = calculateChannelMargin(
                Number(calcPrice || 0),
                Number(calcHpp || 0),
                Number(calcPacking || 0) + Number(calcAdsPerPcs || 0),
                fee
              );
              const feePct =
                Number(fee?.admin_fee_pct || 0) +
                Number(fee?.extra_program_fee_pct || 0);
              const targetPct = Math.min(80, Math.max(0, Number(calcTargetMargin || 0)));
              const denom = 1 - (feePct + targetPct) / 100;
              const recPrice =
                denom > 0
                  ? Math.ceil(
                      (modalTotal + Number(fee?.fixed_fee_per_order || 0)) /
                        denom /
                        500
                    ) * 500
                  : 0;

              return (
                <div
                  key={ch}
                  className={`p-3.5 rounded-xl border space-y-1.5 text-xs ${
                    sim.isLowMargin
                      ? 'bg-rose-50 border-rose-200'
                      : 'bg-slate-50 border-slate-200'
                  }`}
                >
                  <div className="flex items-center justify-between">
                    <span className="font-bold uppercase text-slate-900">
                      {ch}
                    </span>
                    <span
                      className={`px-2 py-0.5 rounded-full font-bold ${
                        sim.isLowMargin
                          ? 'bg-rose-100 text-rose-700'
                          : 'bg-emerald-100 text-emerald-700'
                      }`}
                    >
                      Margin {sim.marginPct}%
                    </span>
                  </div>
                  <div className="flex justify-between text-slate-600">
                    <span>Potongan MP ({feePct.toFixed(1)}% + {formatRupiah(fee?.fixed_fee_per_order || 0)}):</span>
                    <span className="font-semibold text-rose-600">
                      -{formatRupiah(sim.marketplaceFee)}
                    </span>
                  </div>
                  {opsPackingChannel > 0 && (
                    <div className="flex justify-between text-slate-600">
                      <span>Biaya Ops + Packing:</span>
                      <span className="font-semibold text-amber-700">
                        -{formatRupiah(opsPackingChannel)}
                      </span>
                    </div>
                  )}
                  <div className="flex justify-between text-slate-700">
                    <span>Profit Bersih / pcs:</span>
                    <span className="font-bold text-slate-900">
                      {formatRupiah(sim.netProfit)}
                    </span>
                  </div>
                  <div className="pt-1.5 border-t border-slate-200 flex justify-between text-indigo-700 font-semibold">
                    <span>Saran Harga ({targetPct}%):</span>
                    <span>{formatRupiah(recPrice)}</span>
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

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

      {/* Form Tambah Produk Multi-Varian + Live Kalkulator Margin */}
      {showForm && (
        <form
          onSubmit={handleSaveProduct}
          className="bg-white rounded-2xl p-6 border-2 border-indigo-200 shadow-xs space-y-5"
        >
          <div className="flex items-center justify-between">
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Calculator className="w-5 h-5 text-indigo-600" />
              Tambah Produk Baru + Kalkulator Margin Live
            </h2>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Nama Produk *
              </label>
              <input
                required
                value={productName}
                onChange={(e) => setProductName(e.target.value)}
                placeholder="Contoh: Gamis Crinkle Airflow Premium"
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Kategori
              </label>
              <input
                value={category}
                onChange={(e) => setCategory(e.target.value)}
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
          </div>

          <div className="space-y-4">
            {draftVariants.map((dv, idx) => {
              const hpp = Number(dv.hpp || 0);
              const pack = Number(dv.packing_cost || 0);
              const mShopee = calculateChannelMargin(
                Number(dv.harga_jual_shopee || 0),
                hpp,
                pack,
                feeSettings.shopee
              );
              const mTiktok = calculateChannelMargin(
                Number(dv.harga_jual_tiktok || 0),
                hpp,
                pack,
                feeSettings.tiktok
              );
              const mLazada = calculateChannelMargin(
                Number(dv.harga_jual_lazada || 0),
                hpp,
                pack,
                feeSettings.lazada
              );
              const mReseller = calculateChannelMargin(
                Number(dv.harga_reseller || 0),
                hpp,
                pack,
                feeSettings.reseller
              );

              return (
                <div
                  key={idx}
                  className="p-4 rounded-xl bg-slate-50 border border-slate-200 space-y-3"
                >
                  <div className="flex items-center justify-between">
                    <span className="text-xs font-bold uppercase text-indigo-600">
                      Varian #{idx + 1}
                    </span>
                    {draftVariants.length > 1 && (
                      <button
                        type="button"
                        onClick={() =>
                          setDraftVariants((prev) =>
                            prev.filter((_, i) => i !== idx)
                          )
                        }
                        className="text-xs text-rose-600 hover:underline inline-flex items-center gap-1"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        Hapus Varian
                      </button>
                    )}
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        SKU *
                      </label>
                      <input
                        required
                        value={dv.sku}
                        onChange={(e) =>
                          updateDraft(idx, 'sku', e.target.value.toUpperCase())
                        }
                        placeholder="GMS-BW-L"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm font-mono uppercase"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Warna
                      </label>
                      <input
                        value={dv.color}
                        onChange={(e) => updateDraft(idx, 'color', e.target.value)}
                        placeholder="Broken White"
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Ukuran
                      </label>
                      <input
                        value={dv.size}
                        onChange={(e) => updateDraft(idx, 'size', e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        HPP Produk (Rp)
                      </label>
                      <input
                        type="number"
                        value={dv.hpp}
                        onChange={(e) => updateDraft(idx, 'hpp', e.target.value)}
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Biaya Packing (Rp)
                      </label>
                      <input
                        type="number"
                        value={dv.packing_cost}
                        onChange={(e) =>
                          updateDraft(idx, 'packing_cost', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                  </div>

                  <div className="grid grid-cols-2 sm:grid-cols-5 gap-3">
                    <div>
                      <label className="block text-[11px] font-semibold text-orange-700 mb-1">
                        Harga Shopee
                      </label>
                      <input
                        type="number"
                        value={dv.harga_jual_shopee}
                        onChange={(e) =>
                          updateDraft(idx, 'harga_jual_shopee', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-800 mb-1">
                        Harga TikTok
                      </label>
                      <input
                        type="number"
                        value={dv.harga_jual_tiktok}
                        onChange={(e) =>
                          updateDraft(idx, 'harga_jual_tiktok', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-blue-700 mb-1">
                        Harga Lazada
                      </label>
                      <input
                        type="number"
                        value={dv.harga_jual_lazada}
                        onChange={(e) =>
                          updateDraft(idx, 'harga_jual_lazada', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-emerald-700 mb-1">
                        Harga Reseller
                      </label>
                      <input
                        type="number"
                        value={dv.harga_reseller}
                        onChange={(e) =>
                          updateDraft(idx, 'harga_reseller', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                    <div>
                      <label className="block text-[11px] font-semibold text-slate-600 mb-1">
                        Stok Awal
                      </label>
                      <input
                        type="number"
                        value={dv.initial_stock}
                        onChange={(e) =>
                          updateDraft(idx, 'initial_stock', e.target.value)
                        }
                        className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 bg-white text-sm"
                      />
                    </div>
                  </div>

                  {/* Live Margin Preview */}
                  <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2 border-t border-slate-200">
                    {[
                      { label: 'Shopee', m: mShopee },
                      { label: 'TikTok', m: mTiktok },
                      { label: 'Lazada', m: mLazada },
                      { label: 'Reseller', m: mReseller },
                    ].map(({ label, m }) => (
                      <div
                        key={label}
                        className={`p-2 rounded-lg border text-xs ${
                          m.isLowMargin
                            ? 'bg-rose-50 border-rose-300 text-rose-800'
                            : 'bg-white border-slate-200 text-slate-700'
                        }`}
                      >
                        <div className="font-bold flex items-center justify-between">
                          <span>{label}</span>
                          <span
                            className={
                              m.isLowMargin ? 'text-rose-600' : 'text-emerald-600'
                            }
                          >
                            {m.marginPct}%
                          </span>
                        </div>
                        <div className="text-[11px] text-slate-500 mt-0.5">
                          Pot. MP: -{formatRupiah(m.marketplaceFee)}
                        </div>
                        <div className="font-semibold mt-0.5">
                          Net: {formatRupiah(m.netProfit)}/pcs
                        </div>
                      </div>
                    ))}
                  </div>
                </div>
              );
            })}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3">
            <button
              type="button"
              onClick={() =>
                setDraftVariants((prev) => [...prev, { ...EMPTY_VARIANT }])
              }
              className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-sm font-medium bg-slate-100 text-slate-700 hover:bg-slate-200"
            >
              <Plus className="w-4 h-4" />
              Tambah Varian Warna/Ukuran Lain
            </button>

            <div className="flex gap-2">
              <button
                type="button"
                onClick={() => setShowForm(false)}
                className="px-4 py-2 rounded-xl text-sm text-slate-600 hover:bg-slate-100"
              >
                Batal
              </button>
              <button
                type="submit"
                className="px-5 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700 shadow-xs"
              >
                Simpan Produk &amp; Varian
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Modal Edit Varian */}
      {editingVariant && (
        <form
          onSubmit={handleSaveEdit}
          className="bg-white rounded-2xl p-5 border-2 border-amber-300 shadow-xs space-y-4"
        >
          <h3 className="text-base font-bold text-slate-900">
            Edit HPP &amp; Harga Channel: {editingVariant.sku} (
            {editingVariant.product_name})
          </h3>
          <div className="grid grid-cols-2 sm:grid-cols-6 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                HPP
              </label>
              <input
                type="number"
                value={editingVariant.hpp}
                onChange={(e) =>
                  setEditingVariant({ ...editingVariant, hpp: Number(e.target.value) })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Packing
              </label>
              <input
                type="number"
                value={editingVariant.packing_cost ?? 0}
                onChange={(e) =>
                  setEditingVariant({
                    ...editingVariant,
                    packing_cost: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-orange-700 mb-1">
                Shopee
              </label>
              <input
                type="number"
                value={editingVariant.harga_jual_shopee ?? editingVariant.harga_fix}
                onChange={(e) =>
                  setEditingVariant({
                    ...editingVariant,
                    harga_jual_shopee: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-800 mb-1">
                TikTok
              </label>
              <input
                type="number"
                value={editingVariant.harga_jual_tiktok ?? editingVariant.harga_fix}
                onChange={(e) =>
                  setEditingVariant({
                    ...editingVariant,
                    harga_jual_tiktok: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-blue-700 mb-1">
                Lazada
              </label>
              <input
                type="number"
                value={editingVariant.harga_jual_lazada ?? editingVariant.harga_fix}
                onChange={(e) =>
                  setEditingVariant({
                    ...editingVariant,
                    harga_jual_lazada: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-emerald-700 mb-1">
                Reseller
              </label>
              <input
                type="number"
                value={editingVariant.harga_reseller}
                onChange={(e) =>
                  setEditingVariant({
                    ...editingVariant,
                    harga_reseller: Number(e.target.value),
                  })
                }
                className="w-full px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>
          </div>
          <div className="flex justify-end gap-2">
            <button
              type="button"
              onClick={() => setEditingVariant(null)}
              className="px-4 py-2 rounded-xl text-sm text-slate-600 hover:bg-slate-100"
            >
              Batal
            </button>
            <button
              type="submit"
              className="px-4 py-2 rounded-xl text-sm font-semibold bg-amber-600 text-white hover:bg-amber-700"
            >
              Simpan Perubahan
            </button>
          </div>
        </form>
      )}

      {/* Tabel Master Produk & Margin */}
      <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
        <div className="p-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
          <h2 className="text-base font-bold text-slate-900">
            Daftar Produk &amp; Simulasi Margin ({filtered.length} SKU)
          </h2>
          <div className="relative w-full sm:w-72">
            <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Cari SKU, produk, warna..."
              className="w-full pl-9 pr-3 py-2 rounded-xl border border-slate-200 text-sm"
            />
          </div>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th className="px-4 py-3">SKU &amp; Produk</th>
                <th className="px-4 py-3 text-right">HPP + Pack</th>
                <th className="px-4 py-3">Shopee (Profit / Margin)</th>
                <th className="px-4 py-3">TikTok (Profit / Margin)</th>
                <th className="px-4 py-3">Lazada (Profit / Margin)</th>
                <th className="px-4 py-3">Reseller</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {filtered.map((v) => {
                const pack = v.packing_cost ?? 0;
                return (
                  <tr key={v.id} className="hover:bg-slate-50">
                    <td className="px-4 py-3">
                      <div className="font-mono text-xs font-bold text-indigo-700">
                        {v.sku}
                      </div>
                      <div className="font-medium text-slate-900">
                        {v.product_name}
                      </div>
                      <div className="text-xs text-slate-500">
                        {v.color} / {v.size} • Stok: {v.stock_qty}
                      </div>
                    </td>
                    <td className="px-4 py-3 text-right">
                      <div className="font-semibold text-slate-800">
                        {formatRupiah(v.hpp + pack)}
                      </div>
                      <div className="text-[11px] text-slate-500">
                        ({formatRupiah(v.hpp)} + {formatRupiah(pack)})
                      </div>
                    </td>
                    <td className="px-4 py-3">
                      {renderMarginBadge(
                        v.harga_jual_shopee ?? v.harga_fix,
                        v.hpp,
                        pack,
                        'shopee'
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {renderMarginBadge(
                        v.harga_jual_tiktok ?? v.harga_fix,
                        v.hpp,
                        pack,
                        'tiktok'
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {renderMarginBadge(
                        v.harga_jual_lazada ?? v.harga_fix,
                        v.hpp,
                        pack,
                        'lazada'
                      )}
                    </td>
                    <td className="px-4 py-3">
                      {renderMarginBadge(v.harga_reseller, v.hpp, pack, 'reseller')}
                    </td>
                    <td className="px-4 py-3 text-right">
                      <button
                        onClick={() => setEditingVariant(v)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                      >
                        <Pencil className="w-3.5 h-3.5" />
                        Edit
                      </button>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
