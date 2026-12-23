'use client';

import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  Camera,
  ChevronDown,
  ChevronUp,
  Image as ImageIcon,
  Link2,
  Loader2,
  RefreshCw,
  Sparkles,
  X,
} from 'lucide-react';
import type { VisualProductMatchSuggestion } from '@/lib/product-image-matcher';

interface Props {
  onClose: () => void;
  onApplied: () => void;
}

interface ApiImagesResponse {
  ok: boolean;
  updated_at: string | null;
  stats: {
    products_with_photo: number;
    variants_with_photo: number;
    tiktok_items: number;
    shopee_items: number;
  } | null;
  catalog_total: number;
  unmapped_counts: { shopee: number; tiktok: number };
  master_products_with_hash: number;
  suggestions: VisualProductMatchSuggestion[];
}

export default function VisualPhotoMatcherModal({ onClose, onApplied }: Props) {
  const [data, setData] = useState<ApiImagesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [syncingPhotos, setSyncingPhotos] = useState(false);
  const [applyingKey, setApplyingKey] = useState<string | null>(null);
  const [channelFilter, setChannelFilter] = useState<'all' | 'shopee' | 'tiktok'>('all');
  const [minScore, setMinScore] = useState(90);
  const [expandedKey, setExpandedKey] = useState<string | null>(null);
  const [toast, setToast] = useState<{ type: 'success' | 'error'; text: string } | null>(null);
  const [zoomImg, setZoomImg] = useState<{ url: string; title: string } | null>(null);

  const loadSuggestions = useCallback(async () => {
    setLoading(true);
    try {
      const qs = new URLSearchParams({
        min_score: String(minScore),
        channel: channelFilter,
      });
      const res = await fetch(`/api/produk/images?${qs.toString()}`, { cache: 'no-store' });
      const json = (await res.json()) as ApiImagesResponse;
      if (json.ok) setData(json);
    } finally {
      setLoading(false);
    }
  }, [channelFilter, minScore]);

  useEffect(() => {
    loadSuggestions();
  }, [loadSuggestions]);

  async function handleSyncPhotos() {
    setSyncingPhotos(true);
    setToast(null);
    try {
      const res = await fetch('/api/produk/images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'sync_images', channel: channelFilter, max_new_photos: 60 }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({ type: 'success', text: json.message });
        await loadSuggestions();
        onApplied();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal menarik foto produk.' });
      }
    } catch {
      setToast({ type: 'error', text: 'Koneksi bermasalah saat menarik foto produk.' });
    } finally {
      setSyncingPhotos(false);
    }
  }

  async function handleApplyMatches(matches: VisualProductMatchSuggestion[], busyKey: string) {
    if (matches.length === 0) return;
    setApplyingKey(busyKey);
    setToast(null);
    try {
      const res = await fetch('/api/produk/images', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          action: 'apply_visual_match',
          matches: matches.map((m) => ({
            channel: m.channel,
            marketplace_item_id: m.marketplace_item_id,
            marketplace_title: m.marketplace_title,
            marketplace_image_url: m.marketplace_image_url,
            marketplace_full_url: m.marketplace_full_url,
            master_product_id: m.master_product_id,
            visual_score: m.visual_score,
            variant_pairs: m.variant_pairs,
          })),
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setToast({ type: 'success', text: json.message });
        await loadSuggestions();
        onApplied();
      } else {
        setToast({ type: 'error', text: json.error || 'Gagal menyimpan pemetaan foto.' });
      }
    } catch {
      setToast({ type: 'error', text: 'Koneksi bermasalah saat menyimpan pemetaan.' });
    } finally {
      setApplyingKey(null);
    }
  }

  const suggestions = data?.suggestions ?? [];
  const highConfidenceMatches = useMemo(
    () =>
      suggestions.filter(
        (s) => s.visual_score >= 94 && s.dhash_score >= 92 && s.color_score >= 92
      ),
    [suggestions]
  );

  return (
    <div
      className="fixed inset-0 z-50 bg-black/55 backdrop-blur-xs flex items-center justify-center p-3 sm:p-5"
      onClick={onClose}
    >
      <div
        className="w-full max-w-5xl max-h-[90vh] bg-[#FAF9F7] rounded-3xl border border-[#DFDAD0] shadow-2xl flex flex-col overflow-hidden"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="bg-gradient-to-r from-[#1D1C1A] via-[#151413] to-[#0F0E0D] text-white px-5 py-4 flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <span className="w-10 h-10 rounded-2xl bg-emerald-500/20 border border-emerald-400/35 flex items-center justify-center shrink-0">
              <Camera className="w-5 h-5 text-emerald-400" />
            </span>
            <div className="min-w-0">
              <h2 className="text-sm sm:text-base font-bold truncate">
                Visual Photo Matcher — Sinkronisasi Produk Berdasarkan Foto
              </h2>
              <p className="text-[11px] text-stone-300 truncate">
                Bandingkan foto Shopee &amp; TikTok Shop dengan Master Produk secara visual (dHash + Warna) · Ukuran dipasangkan otomatis.
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-2 rounded-xl bg-white/10 hover:bg-white/20 text-white shrink-0"
            aria-label="Tutup"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        {/* Controls & Stats Bar */}
        <div className="px-5 py-3.5 bg-white border-b border-[#E6E3DC] flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2 text-xs">
            <span className="px-2.5 py-1 rounded-xl bg-emerald-50 border border-emerald-200 text-emerald-800 font-semibold">
              Master Berfoto: {data?.stats?.products_with_photo ?? 0} produk ({data?.stats?.variants_with_photo ?? 0} varian)
            </span>
            <span className="px-2.5 py-1 rounded-xl bg-orange-50 border border-orange-200 text-orange-800 font-semibold">
              Shopee Belum Mapped: {data?.unmapped_counts?.shopee ?? 0}
            </span>
            <span className="px-2.5 py-1 rounded-xl bg-slate-100 border border-slate-200 text-slate-700 font-semibold">
              TikTok Belum Mapped: {data?.unmapped_counts?.tiktok ?? 0}
            </span>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <select
              value={channelFilter}
              onChange={(e) => setChannelFilter(e.target.value as 'all' | 'shopee' | 'tiktok')}
              className="px-2.5 py-1.5 rounded-xl border border-[#DFDAD0] bg-white text-xs font-medium"
            >
              <option value="all">Semua Channel</option>
              <option value="shopee">Shopee Saja</option>
              <option value="tiktok">TikTok Shop Saja</option>
            </select>
            <select
              value={minScore}
              onChange={(e) => setMinScore(Number(e.target.value))}
              className="px-2.5 py-1.5 rounded-xl border border-[#DFDAD0] bg-white text-xs font-medium"
            >
              <option value={94}>Ketat Identik (≥94%)</option>
              <option value={90}>Tinggi (≥90%)</option>
              <option value={85}>Sedang (≥85%)</option>
              <option value={78}>Luas (≥78%)</option>
            </select>
            <button
              type="button"
              disabled={syncingPhotos}
              onClick={handleSyncPhotos}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl border border-[#DFDAD0] bg-white hover:bg-[#F3F0EA] text-xs font-semibold text-[#141413] disabled:opacity-50"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${syncingPhotos ? 'animate-spin' : ''}`} />
              {syncingPhotos ? 'Menarik Foto...' : 'Tarik Foto Baru'}
            </button>
            {highConfidenceMatches.length > 0 && (
              <button
                type="button"
                disabled={applyingKey !== null}
                onClick={() => handleApplyMatches(highConfidenceMatches, 'bulk_high')}
                className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold shadow-xs disabled:opacity-50"
              >
                {applyingKey === 'bulk_high' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Sparkles className="w-3.5 h-3.5" />
                )}
                Auto-Cocokkan {highConfidenceMatches.length} Produk Identik (≥94%)
              </button>
            )}
          </div>
        </div>

        {toast && (
          <div
            className={`mx-5 mt-3 px-4 py-2.5 rounded-xl text-xs font-semibold border ${
              toast.type === 'success'
                ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
                : 'bg-rose-50 border-rose-200 text-rose-800'
            }`}
          >
            {toast.text}
          </div>
        )}

        {/* Info Akurasi Jujur */}
        <div className="mx-5 mt-3 px-3.5 py-2 rounded-xl bg-amber-50/70 border border-amber-200/80 text-[11px] text-amber-900">
          <strong>Cara Kerja Akurasi:</strong> Foto mencocokkan <strong>Model + Warna kain</strong> (tahan perbedaan judul/SKU), lalu <strong>Ukuran (S/M/L/XL/XXL)</strong> dipasangkan otomatis dari label varian. Cek foto kiri ↔ kanan di bawah, lalu klik <strong>Cocokkan &amp; Simpan</strong> untuk verifikasi visual 100% akurat.
        </div>

        {/* Body List */}
        <div className="flex-1 overflow-y-auto p-5 space-y-3">
          {loading ? (
            <div className="py-16 text-center text-xs text-[#6B675E] flex flex-col items-center gap-2">
              <Loader2 className="w-6 h-6 animate-spin text-emerald-600" />
              <span>Membandingkan sidik jari foto (dHash + warna) antar marketplace…</span>
            </div>
          ) : suggestions.length === 0 ? (
            <div className="py-14 text-center bg-white rounded-2xl border border-[#E6E3DC] space-y-2 px-6">
              <ImageIcon className="w-8 h-8 mx-auto text-[#A39E93]" />
              <p className="text-sm font-bold text-[#141413]">
                Tidak ada saran pasangan foto baru pada ambang ≥{minScore}%
              </p>
              <p className="text-xs text-[#6B675E] max-w-md mx-auto">
                Coba turunkan ambang ke <strong>≥74% / ≥65%</strong> jika foto Shopee &amp; TikTok memiliki bingkai promo berbeda, atau klik <strong>Tarik Foto Baru</strong> bila ada produk baru di marketplace.
              </p>
            </div>
          ) : (
            suggestions.map((item) => {
              const rowKey = `${item.channel}:${item.marketplace_item_id}`;
              const isExpanded = expandedKey === rowKey;
              const isBusy = applyingKey === rowKey || applyingKey === 'bulk_high';
              const scoreCls =
                item.visual_score >= 88
                  ? 'bg-emerald-100 text-emerald-800 border-emerald-300'
                  : item.visual_score >= 80
                    ? 'bg-sky-100 text-sky-800 border-sky-300'
                    : 'bg-amber-100 text-amber-800 border-amber-300';

              return (
                <div
                  key={rowKey}
                  className="bg-white rounded-2xl border border-[#E6E3DC] p-4 shadow-2xs space-y-3"
                >
                  <div className="grid grid-cols-1 md:grid-cols-[1fr_auto_1fr_auto] gap-3 items-center">
                    {/* Kiri: Marketplace Item */}
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          setZoomImg({
                            url: item.marketplace_full_url || item.marketplace_image_url,
                            title: `[${item.channel.toUpperCase()}] ${item.marketplace_title}`,
                          })
                        }
                        className="w-16 h-16 rounded-xl overflow-hidden border border-[#E6E3DC] bg-slate-100 shrink-0 hover:ring-2 hover:ring-emerald-500 transition-all"
                        title="Klik untuk perbesar foto"
                      >
                        <img
                          src={item.marketplace_image_url}
                          alt={item.marketplace_title}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      </button>
                      <div className="min-w-0">
                        <div className="flex items-center gap-1.5 mb-0.5">
                          <span
                            className={`px-1.5 py-0.5 rounded text-[10px] font-bold uppercase ${
                              item.channel === 'shopee'
                                ? 'bg-orange-100 text-orange-800 border border-orange-200'
                                : 'bg-slate-900 text-white'
                            }`}
                          >
                            {item.channel === 'shopee' ? 'Shopee' : 'TikTok Shop'}
                          </span>
                          <span className="text-[10px] font-mono text-[#6B675E]">
                            ID {item.marketplace_item_id}
                          </span>
                        </div>
                        <p className="text-xs font-bold text-[#141413] line-clamp-2">
                          {item.marketplace_title}
                        </p>
                        <p className="text-[11px] text-[#6B675E] mt-0.5">
                          {item.marketplace_models_count} variasi belum terpetakan
                        </p>
                      </div>
                    </div>

                    {/* Tengah: Skor Visual */}
                    <div className="flex flex-col items-center justify-center px-2">
                      <span
                        className={`px-2.5 py-1 rounded-full text-xs font-extrabold border ${scoreCls}`}
                      >
                        {item.visual_score}% Mirip
                      </span>
                      <span className="text-[10px] text-[#6B675E] mt-1">
                        Struktur {item.dhash_score}% · Warna {item.color_score}%
                      </span>
                    </div>

                    {/* Kanan: Master Product */}
                    <div className="flex items-center gap-3 min-w-0">
                      <button
                        type="button"
                        onClick={() =>
                          setZoomImg({
                            url: item.master_full_url || item.master_image_url,
                            title: `[MASTER] ${item.master_product_name}`,
                          })
                        }
                        className="w-16 h-16 rounded-xl overflow-hidden border border-emerald-200 bg-slate-100 shrink-0 hover:ring-2 hover:ring-emerald-500 transition-all"
                        title="Klik untuk perbesar foto Master"
                      >
                        <img
                          src={item.master_image_url}
                          alt={item.master_product_name}
                          loading="lazy"
                          className="w-full h-full object-cover"
                        />
                      </button>
                      <div className="min-w-0">
                        <span className="inline-block px-1.5 py-0.5 rounded bg-emerald-50 border border-emerald-200 text-emerald-800 text-[10px] font-bold mb-0.5">
                          MASTER PRODUK
                        </span>
                        <p className="text-xs font-bold text-[#141413] line-clamp-2">
                          {item.master_product_name}
                        </p>
                        <p className="text-[11px] text-[#6B675E] mt-0.5">
                          {item.variant_pairs.length} pasangan varian siap disimpan
                        </p>
                      </div>
                    </div>

                    {/* Aksi */}
                    <div className="flex items-center gap-1.5 justify-end">
                      <button
                        type="button"
                        onClick={() => setExpandedKey(isExpanded ? null : rowKey)}
                        className="px-2.5 py-2 rounded-xl border border-[#DFDAD0] bg-white hover:bg-[#F3F0EA] text-[11px] font-semibold text-[#524F48] inline-flex items-center gap-1"
                      >
                        Varian
                        {isExpanded ? <ChevronUp className="w-3.5 h-3.5" /> : <ChevronDown className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        disabled={isBusy}
                        onClick={() => handleApplyMatches([item], rowKey)}
                        className="px-3.5 py-2 rounded-xl bg-[#141413] hover:bg-neutral-800 text-white text-xs font-bold inline-flex items-center gap-1.5 disabled:opacity-50"
                      >
                        {isBusy ? (
                          <Loader2 className="w-3.5 h-3.5 animate-spin" />
                        ) : (
                          <Link2 className="w-3.5 h-3.5" />
                        )}
                        Cocokkan
                      </button>
                    </div>
                  </div>

                  {/* Detail Pasangan Varian (Warna + Size) */}
                  {isExpanded && (
                    <div className="pt-3 border-t border-[#EFECE4] space-y-1.5">
                      <p className="text-[11px] font-bold text-[#524F48]">
                        Rincian Pasangan Varian ({item.variant_pairs.length}):
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {item.variant_pairs.map((vp, idx) => (
                          <div
                            key={`${vp.marketplace_model_id}-${idx}`}
                            className="flex items-center justify-between gap-2 px-3 py-2 rounded-xl bg-[#FAF9F7] border border-[#E6E3DC] text-[11px]"
                          >
                            <div className="flex items-center gap-2 min-w-0">
                              {vp.marketplace_image_url && (
                                <img
                                  src={vp.marketplace_image_url}
                                  alt={vp.marketplace_sku}
                                  className="w-8 h-8 rounded-lg object-cover border border-[#DFDAD0] shrink-0"
                                />
                              )}
                              <div className="min-w-0">
                                <div className="font-mono font-bold text-[#141413] truncate">
                                  {vp.marketplace_sku || vp.marketplace_model_name}
                                </div>
                                <div className="text-[10px] text-[#6B675E] truncate">
                                  {vp.marketplace_color} / {vp.marketplace_size}
                                </div>
                              </div>
                            </div>
                            <span className="text-[#A39E93] font-bold shrink-0">→</span>
                            <div className="flex items-center gap-2 min-w-0 text-right">
                              <div className="min-w-0">
                                <div className="font-mono font-bold text-emerald-800 truncate">
                                  {vp.master_sku}
                                </div>
                                <div className="text-[10px] text-[#6B675E] truncate">
                                  {vp.master_color} / {vp.master_size}
                                </div>
                              </div>
                              {vp.master_image_url && (
                                <img
                                  src={vp.master_image_url}
                                  alt={vp.master_sku}
                                  className="w-8 h-8 rounded-lg object-cover border border-emerald-200 shrink-0"
                                />
                              )}
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Zoom Lightbox */}
      {zoomImg && (
        <div
          className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-4"
          onClick={() => setZoomImg(null)}
        >
          <div
            className="max-w-lg w-full bg-white rounded-3xl overflow-hidden shadow-2xl"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2">
              <span className="text-xs font-bold text-slate-900 truncate">{zoomImg.title}</span>
              <button
                type="button"
                onClick={() => setZoomImg(null)}
                className="p-1.5 rounded-lg hover:bg-slate-100"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <img src={zoomImg.url} alt={zoomImg.title} className="w-full max-h-[70vh] object-contain bg-slate-50" />
          </div>
        </div>
      )}
    </div>
  );
}
