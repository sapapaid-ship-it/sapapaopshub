'use client';

import { useEffect, useMemo, useRef, useState } from 'react';
import { useRouter } from 'next/navigation';
import {
  Search,
  X,
  ScanBarcode,
  RotateCcw,
  Boxes,
  Factory,
  ArrowRight,
  Loader2,
  CornerDownLeft,
} from 'lucide-react';
import type { GlobalSearchItem } from '@/app/api/search/route';

const QUICK_ROUTES = [
  { label: 'Beranda & Action Center', href: '/' },
  { label: 'Daftar Pesanan (Seller Center & Print Resi)', href: '/pesanan' },
  { label: 'Resi & Scanner Gudang (Outbound, Batal Telat, Retur)', href: '/resi' },
  { label: 'Validasi Fisik Retur & Batal (Merah → Hijau)', href: '/resi?tab=validasi' },
  { label: 'Master Produk, Edit Massal & Penjualan Produk', href: '/produk' },
  { label: 'Stok, Smart Restock PO & Opname', href: '/stok' },
  { label: 'Pembelian Konveksi (PDF Nota)', href: '/konveksi' },
  { label: 'Rekonsiliasi Penghasilan Mingguan', href: '/rekonsiliasi' },
  { label: 'Order Reseller Multi-SKU & Kas', href: '/operasional' },
  { label: 'Absensi Selfie & Rekap Payroll KPI', href: '/absensi' },
  { label: 'Laba Rugi & Neraca Otomatis', href: '/keuangan' },
  { label: 'Kelola Tim, Role & Audit Log', href: '/users' },
];

export default function GlobalSearchModal({
  hideTrigger = false,
}: {
  hideTrigger?: boolean;
} = {}) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState('');
  const [results, setResults] = useState<GlobalSearchItem[]>([]);
  const [loading, setLoading] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);

  // Shortcut Ctrl+K / Cmd+K + custom event trigger dari header desktop & mobile
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        setOpen((prev) => !prev);
      } else if (e.key === 'Escape') {
        setOpen(false);
      }
    };
    const onOpenSearch = () => setOpen(true);
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('sapapa:open-search', onOpenSearch);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('sapapa:open-search', onOpenSearch);
    };
  }, []);

  useEffect(() => {
    if (open) {
      setActiveIndex(0);
      const timer = window.setTimeout(() => inputRef.current?.focus(), 40);
      return () => window.clearTimeout(timer);
    } else {
      setQuery('');
      setResults([]);
      setActiveIndex(0);
    }
  }, [open]);

  // Debounced live search 220ms
  useEffect(() => {
    const q = query.trim();
    if (q.length < 2) {
      setResults([]);
      setLoading(false);
      return;
    }
    let active = true;
    setLoading(true);
    const timer = window.setTimeout(() => {
      fetch(`/api/search?q=${encodeURIComponent(q)}`, { cache: 'no-store' })
        .then((r) => r.json())
        .then((json) => {
          if (active && json?.ok) {
            setResults(json.results ?? []);
            setActiveIndex(0);
          }
        })
        .catch(() => {})
        .finally(() => {
          if (active) setLoading(false);
        });
    }, 220);

    return () => {
      active = false;
      window.clearTimeout(timer);
    };
  }, [query]);

  function navigateTo(href: string) {
    setOpen(false);
    router.push(href);
  }

  const filteredMenus = useMemo(
    () =>
      query.trim()
        ? QUICK_ROUTES.filter((r) =>
            r.label.toLowerCase().includes(query.trim().toLowerCase())
          )
        : QUICK_ROUTES.slice(0, 6),
    [query]
  );

  // Daftar flat seluruh opsi yang dapat dipilih dengan panah ↑ / ↓ + Enter
  const flatTargets = useMemo(() => {
    const dbTargets = query.trim().length >= 2 ? results.map((r) => r.href) : [];
    const menuTargets = filteredMenus.map((m) => m.href);
    return [...dbTargets, ...menuTargets];
  }, [query, results, filteredMenus]);

  function handleInputKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (flatTargets.length === 0) return;
    if (e.key === 'ArrowDown') {
      e.preventDefault();
      setActiveIndex((prev) => (prev + 1) % flatTargets.length);
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      setActiveIndex((prev) => (prev - 1 + flatTargets.length) % flatTargets.length);
    } else if (e.key === 'Enter') {
      e.preventDefault();
      const target = flatTargets[activeIndex] ?? flatTargets[0];
      if (target) navigateTo(target);
    }
  }

  function renderCatIcon(cat: GlobalSearchItem['category']) {
    if (cat === 'resi') return <ScanBarcode className="w-4 h-4 text-indigo-600 shrink-0" aria-hidden="true" />;
    if (cat === 'retur') return <RotateCcw className="w-4 h-4 text-amber-600 shrink-0" aria-hidden="true" />;
    if (cat === 'konveksi') return <Factory className="w-4 h-4 text-orange-600 shrink-0" aria-hidden="true" />;
    return <Boxes className="w-4 h-4 text-emerald-600 shrink-0" aria-hidden="true" />;
  }

  const dbCount = query.trim().length >= 2 ? results.length : 0;

  return (
    <>
      {!hideTrigger && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white hover:bg-slate-50 border border-slate-200 text-xs text-slate-600 transition-colors duration-150"
          title="Pencarian cepat lintas menu (Ctrl+K)"
        >
          <Search className="w-3.5 h-3.5 text-slate-500" aria-hidden="true" />
          <span className="hidden sm:inline">Cari resi, order, SKU, PO…</span>
          <kbd className="hidden md:inline-block px-1.5 py-0.5 text-[10px] font-mono font-bold bg-slate-50 border border-slate-200 rounded text-slate-600">
            Ctrl&nbsp;K
          </kbd>
        </button>
      )}

      {open && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Pencarian cepat lintas menu"
          className="fixed inset-0 z-50 bg-[#121211]/55 backdrop-blur-[2px] flex items-start justify-center pt-[10vh] px-4 overscroll-contain"
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full max-w-xl bg-white rounded-2xl border border-[#E6E3DC] shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 px-4 py-3.5 border-b border-slate-200 focus-within:bg-[#FAF9F7]/60 transition-colors duration-150">
              <Search className="w-4 h-4 text-[#141413] shrink-0" aria-hidden="true" />
              <input
                ref={inputRef}
                type="search"
                name="global_search"
                autoComplete="off"
                spellCheck={false}
                aria-label="Cari nomor resi, ID pesanan, kode SKU, nama konveksi, atau menu"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                onKeyDown={handleInputKeyDown}
                placeholder="Ketik nomor resi, ID pesanan, kode SKU, nama konveksi, atau menu…"
                className="flex-1 text-sm text-slate-900 placeholder:text-slate-400 bg-transparent focus:outline-none"
              />
              {loading && (
                <Loader2 className="w-4 h-4 text-slate-500 animate-spin shrink-0" aria-hidden="true" />
              )}
              <button
                type="button"
                onClick={() => setOpen(false)}
                aria-label="Tutup pencarian cepat"
                className="p-1.5 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700 transition-colors duration-150"
              >
                <X className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>

            <div
              className="max-h-[60vh] overflow-y-auto overscroll-contain p-2 space-y-3"
              aria-live="polite"
            >
              {query.trim().length >= 2 && (
                <div>
                  <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400">
                    Hasil Database ({results.length})
                  </div>
                  {results.length === 0 && !loading ? (
                    <div className="px-3 py-5 text-xs text-slate-500 text-center">
                      Tidak ada resi, retur, SKU, atau PO yang cocok dengan &ldquo;{query}&rdquo;.
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {results.map((item, idx) => {
                        const isSelected = activeIndex === idx;
                        return (
                          <button
                            key={item.id}
                            type="button"
                            onMouseEnter={() => setActiveIndex(idx)}
                            onClick={() => navigateTo(item.href)}
                            className={`w-full px-3 py-2 rounded-xl flex items-center justify-between gap-2 text-left transition-colors duration-150 ${
                              isSelected ? 'bg-[#F4F2ED]' : 'hover:bg-[#F4F2ED]/70'
                            }`}
                          >
                            <div className="flex items-center gap-2.5 min-w-0">
                              {renderCatIcon(item.category)}
                              <div className="min-w-0">
                                <div className="text-xs font-mono font-bold text-slate-900 truncate">
                                  {item.title}
                                </div>
                                <div className="text-[11px] text-slate-500 truncate">
                                  {item.subtitle}
                                </div>
                              </div>
                            </div>
                            <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-white border border-slate-200 text-slate-600 shrink-0">
                              {item.badge}
                            </span>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              )}

              {filteredMenus.length > 0 && (
                <div>
                  <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-[0.08em] text-slate-400">
                    Lompat Cepat ke Menu
                  </div>
                  <div className="space-y-0.5">
                    {filteredMenus.map((m, idx) => {
                      const flatIdx = dbCount + idx;
                      const isSelected = activeIndex === flatIdx;
                      return (
                        <button
                          key={m.href}
                          type="button"
                          onMouseEnter={() => setActiveIndex(flatIdx)}
                          onClick={() => navigateTo(m.href)}
                          className={`w-full px-3 py-2 rounded-xl flex items-center justify-between text-xs font-medium text-slate-700 transition-colors duration-150 ${
                            isSelected ? 'bg-[#F4F2ED] text-[#141413]' : 'hover:bg-[#F4F2ED]/70'
                          }`}
                        >
                          <span className="truncate">{m.label}</span>
                          <ArrowRight className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            <div className="px-4 py-2 bg-[#FAF9F7] border-t border-slate-200 flex items-center justify-between text-[11px] text-slate-500">
              <div className="flex items-center gap-3">
                <span className="inline-flex items-center gap-1">
                  <kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px]">↑↓</kbd>
                  Navigasi
                </span>
                <span className="inline-flex items-center gap-1">
                  <kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px] inline-flex items-center">
                    <CornerDownLeft className="w-2.5 h-2.5" aria-hidden="true" />
                  </kbd>
                  Buka
                </span>
              </div>
              <span className="inline-flex items-center gap-1">
                <kbd className="px-1.5 py-0.5 rounded bg-white border border-slate-200 font-mono text-[10px]">Esc</kbd>
                Tutup
              </span>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
