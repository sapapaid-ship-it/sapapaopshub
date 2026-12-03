'use client';

import { useEffect, useRef, useState } from 'react';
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
} from 'lucide-react';
import type { GlobalSearchItem } from '@/app/api/search/route';

const QUICK_ROUTES = [
  { label: 'Beranda & Action Center', href: '/' },
  { label: 'Pesanan, Resi & Retur Kantor', href: '/resi' },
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
      setTimeout(() => inputRef.current?.focus(), 40);
    } else {
      setQuery('');
      setResults([]);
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

  const filteredMenus = query.trim()
    ? QUICK_ROUTES.filter((r) =>
        r.label.toLowerCase().includes(query.trim().toLowerCase())
      )
    : QUICK_ROUTES.slice(0, 6);

  function renderCatIcon(cat: GlobalSearchItem['category']) {
    if (cat === 'resi') return <ScanBarcode className="w-4 h-4 text-indigo-600 shrink-0" />;
    if (cat === 'retur') return <RotateCcw className="w-4 h-4 text-amber-600 shrink-0" />;
    if (cat === 'konveksi') return <Factory className="w-4 h-4 text-orange-600 shrink-0" />;
    return <Boxes className="w-4 h-4 text-emerald-600 shrink-0" />;
  }

  return (
    <>
      {!hideTrigger && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 border border-slate-200 text-xs text-slate-600 transition-colors"
          title="Pencarian cepat lintas menu (Ctrl+K)"
        >
          <Search className="w-3.5 h-3.5 text-slate-500" />
          <span className="hidden sm:inline">Cari resi, order, SKU, PO...</span>
          <kbd className="hidden md:inline-block px-1.5 py-0.5 text-[10px] font-mono font-bold bg-white border border-slate-300 rounded text-slate-500">
            Ctrl K
          </kbd>
        </button>
      )}

      {open && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-[1px] flex items-start justify-center pt-[10vh] px-4"
          onClick={() => setOpen(false)}
        >
          <div
            className="w-full max-w-xl bg-white rounded-2xl border border-slate-200 shadow-2xl overflow-hidden"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center gap-2.5 px-4 py-3 border-b border-slate-200">
              <Search className="w-4 h-4 text-indigo-600 shrink-0" />
              <input
                ref={inputRef}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Ketik nomor resi, ID pesanan, kode SKU, nama konveksi, atau menu..."
                className="flex-1 text-sm text-slate-900 placeholder:text-slate-400 focus:outline-none"
              />
              {loading && <Loader2 className="w-4 h-4 text-indigo-500 animate-spin" />}
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="p-1 rounded-lg text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="max-h-[60vh] overflow-y-auto p-2 space-y-3">
              {query.trim().length >= 2 && (
                <div>
                  <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Hasil Database ({results.length})
                  </div>
                  {results.length === 0 && !loading ? (
                    <div className="px-3 py-4 text-xs text-slate-400 text-center">
                      Tidak ada resi, retur, SKU, atau PO yang cocok dengan &ldquo;{query}&rdquo;.
                    </div>
                  ) : (
                    <div className="space-y-0.5">
                      {results.map((item) => (
                        <button
                          key={item.id}
                          type="button"
                          onClick={() => navigateTo(item.href)}
                          className="w-full px-3 py-2 rounded-xl hover:bg-indigo-50 flex items-center justify-between gap-2 text-left transition-colors"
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
                          <span className="px-2 py-0.5 rounded-full text-[10px] font-bold uppercase bg-slate-100 text-slate-600 shrink-0">
                            {item.badge}
                          </span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {filteredMenus.length > 0 && (
                <div>
                  <div className="px-2.5 py-1 text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    Lompat Cepat ke Menu
                  </div>
                  <div className="space-y-0.5">
                    {filteredMenus.map((m) => (
                      <button
                        key={m.href}
                        type="button"
                        onClick={() => navigateTo(m.href)}
                        className="w-full px-3 py-2 rounded-xl hover:bg-slate-100 flex items-center justify-between text-xs font-medium text-slate-700"
                      >
                        <span>{m.label}</span>
                        <ArrowRight className="w-3.5 h-3.5 text-slate-400" />
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          </div>
        </div>
      )}
    </>
  );
}
