'use client';

import { useEffect, useState } from 'react';
import dynamic from 'next/dynamic';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  FileSpreadsheet,
  Boxes,
  ClipboardList,
  ScanBarcode,
  Calculator,
  Megaphone,
  Users,
  LogOut,
  Landmark,
  Camera,
  ChevronRight,
  Scale,
  Factory,
  ShieldAlert,
  Search,
  Plug,
  PackageCheck,
  Headphones,
  ShoppingBag,
  Sparkles,
  Menu,
  X,
} from 'lucide-react';
import { SessionUser } from '@/lib/types';
import { getPermissionKeyForPath, PermissionKey } from '@/lib/permissions-catalog';
import { clearSessionCache, fetchSessionMe } from '@/lib/client-cache';

const AssistantChatbox = dynamic(() => import('./AssistantChatbox'), { ssr: false });
const GlobalSearchModal = dynamic(() => import('./GlobalSearchModal'), { ssr: false });

interface NavItem {
  permKey: PermissionKey;
  href: string;
  label: string;
  shortLabel: string;
  section: string;
  icon: React.ComponentType<{ className?: string }>;
}

const NAV_ITEMS: NavItem[] = [
  {
    permKey: 'dashboard',
    href: '/',
    label: 'Beranda Seller',
    shortLabel: 'Beranda',
    section: 'Utama',
    icon: LayoutDashboard,
  },
  {
    permKey: 'resi',
    href: '/pesanan',
    label: 'Daftar Pesanan',
    shortLabel: 'Pesanan',
    section: 'Pesanan & Pengiriman',
    icon: ShoppingBag,
  },
  {
    permKey: 'resi',
    href: '/resi',
    label: 'Resi & Scanner Gudang',
    shortLabel: 'Scanner',
    section: 'Pesanan & Pengiriman',
    icon: ScanBarcode,
  },
  {
    permKey: 'fulfillment',
    href: '/fulfillment',
    label: 'Gudang WMS & Packing',
    shortLabel: 'WMS',
    section: 'Pesanan & Pengiriman',
    icon: PackageCheck,
  },
  {
    permKey: 'upload',
    href: '/upload',
    label: 'Import Excel & Foto OCR',
    shortLabel: 'Import',
    section: 'Pesanan & Pengiriman',
    icon: FileSpreadsheet,
  },
  {
    permKey: 'integrasi',
    href: '/integrasi',
    label: 'Omnichannel & Sync',
    shortLabel: 'Omni',
    section: 'Omnichannel',
    icon: Plug,
  },
  {
    permKey: 'produk',
    href: '/produk',
    label: 'Produk & Kalkulator',
    shortLabel: 'Produk',
    section: 'Katalog & Gudang',
    icon: Calculator,
  },
  {
    permKey: 'stok',
    href: '/stok',
    label: 'Stok & Harga',
    shortLabel: 'Stok',
    section: 'Katalog & Gudang',
    icon: Boxes,
  },
  {
    permKey: 'konveksi',
    href: '/konveksi',
    label: 'Pembelian Konveksi',
    shortLabel: 'Konveksi',
    section: 'Katalog & Gudang',
    icon: Factory,
  },
  {
    permKey: 'operasional',
    href: '/operasional',
    label: 'POS, Reseller & Kas',
    shortLabel: 'POS/Ops',
    section: 'Operasional & Tim',
    icon: ClipboardList,
  },
  {
    permKey: 'crm',
    href: '/crm',
    label: 'CRM & Pusat CS',
    shortLabel: 'CRM/CS',
    section: 'Operasional & Tim',
    icon: Headphones,
  },
  {
    permKey: 'absensi',
    href: '/absensi',
    label: 'Absensi Selfie',
    shortLabel: 'Absen',
    section: 'Operasional & Tim',
    icon: Camera,
  },
  {
    permKey: 'rekonsiliasi',
    href: '/rekonsiliasi',
    label: 'Rekonsiliasi Shopee/Manual',
    shortLabel: 'Rekon',
    section: 'Keuangan & Admin',
    icon: Scale,
  },
  {
    permKey: 'biaya',
    href: '/biaya',
    label: 'Biaya & Iklan Ads',
    shortLabel: 'Ads/Fee',
    section: 'Keuangan & Admin',
    icon: Megaphone,
  },
  {
    permKey: 'keuangan',
    href: '/keuangan',
    label: 'Laba Rugi & Neraca',
    shortLabel: 'Keuangan',
    section: 'Keuangan & Admin',
    icon: Landmark,
  },
  {
    permKey: 'users',
    href: '/users',
    label: 'Kelola Tim & Role',
    shortLabel: 'Tim/Role',
    section: 'Keuangan & Admin',
    icon: Users,
  },
];

const SECTION_ORDER = [
  'Utama',
  'Omnichannel',
  'Pesanan & Pengiriman',
  'Katalog & Gudang',
  'Operasional & Tim',
  'Keuangan & Admin',
];

function getRoleBadgeStyle(role: string, label?: string) {
  if (role === 'owner') {
    return {
      label: label || 'Owner',
      darkCls: 'bg-indigo-500/20 text-indigo-200 border border-indigo-400/30',
      lightCls: 'bg-indigo-600 text-white shadow-xs',
    };
  }
  if (role === 'admin_gudang') {
    return {
      label: label || 'Admin Gudang',
      darkCls: 'bg-amber-400/15 text-amber-200 border border-amber-400/25',
      lightCls: 'bg-amber-50 text-amber-800 border border-amber-200',
    };
  }
  if (role === 'admin_cs') {
    return {
      label: label || 'Admin CS',
      darkCls: 'bg-emerald-400/15 text-emerald-200 border border-emerald-400/25',
      lightCls: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
    };
  }
  return {
    label: label || role.replace(/_/g, ' '),
    darkCls: 'bg-sky-400/20 text-sky-200 border border-sky-400/25',
    lightCls: 'bg-sky-50 text-sky-800 border border-sky-200',
  };
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [todayLabel, setTodayLabel] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [assistantMounted, setAssistantMounted] = useState(false);

  const openAssistant = () => {
    if (!assistantMounted) {
      setAssistantMounted(true);
    } else {
      window.dispatchEvent(new CustomEvent('sapapa:open-assistant'));
    }
  };

  useEffect(() => {
    setTodayLabel(
      new Date().toLocaleDateString('id-ID', {
        weekday: 'short',
        day: 'numeric',
        month: 'short',
        year: 'numeric',
      })
    );
  }, []);

  useEffect(() => {
    if (pathname === '/login') return;
    let active = true;
    fetchSessionMe().then((u) => {
      if (active && u) {
        setUser(u);
      }
    });
    return () => {
      active = false;
    };
  }, [pathname]);

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    clearSessionCache();
    setUser(null);
    router.push('/login');
    router.refresh();
  }

  if (pathname === '/login') {
    return <>{children}</>;
  }

  const userPerms = user?.permissions ?? [];
  const visibleNav = user
    ? user.role === 'owner'
      ? NAV_ITEMS
      : NAV_ITEMS.filter((item) => userPerms.includes(item.permKey))
    : NAV_ITEMS.filter((item) => item.href === '/' || item.href === pathname);

  const MOBILE_PRIMARY_HREFS = ['/', '/pesanan', '/resi', '/produk'];
  const mobilePrimaryNav = visibleNav
    .filter((item) => MOBILE_PRIMARY_HREFS.includes(item.href))
    .slice(0, 4);

  const requiredPerm = getPermissionKeyForPath(pathname);
  const isAccessDenied = Boolean(
    user &&
      user.role !== 'owner' &&
      requiredPerm &&
      !userPerms.includes(requiredPerm)
  );

  const activeItem =
    visibleNav.find((item) => item.href === pathname) ?? visibleNav[0];
  const badge = user ? getRoleBadgeStyle(user.role, user.role_label) : null;
  const initials = (user?.full_name || 'SP')
    .split(' ')
    .map((w) => w[0])
    .join('')
    .slice(0, 2)
    .toUpperCase();

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[#F8FAFC] text-slate-900">
      {/* Skip to Main Content — Web Interface Guidelines Accessibility */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-xl focus:bg-indigo-600 focus:text-white focus:text-xs focus:font-semibold focus:shadow-lg"
      >
        Langsung ke konten utama
      </a>

      {/* Sidebar Desktop — Modern Midnight Seller Center Rail */}
      <aside
        aria-label="Navigasi utama"
        className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 bg-[#0B1120] bg-[radial-gradient(ellipse_at_top_left,_rgba(79,70,229,0.22),_transparent_55%)] text-white border-r border-slate-800/80 print:hidden"
      >
        <div className="px-5 py-4 border-b border-white/[0.08] flex items-center gap-3">
          <img
            src="/icon.svg"
            alt="SAPAPA OPS HUB"
            width={36}
            height={36}
            className="w-9 h-9 rounded-xl shrink-0 ring-1 ring-indigo-400/30 shadow-sm"
          />
          <div className="min-w-0">
            <div className="text-sm font-bold tracking-tight text-white truncate" translate="no">
              SAPAPA OPS HUB
            </div>
            <p className="text-[11px] text-slate-400 truncate">
              Omnichannel Seller Center
            </p>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-5 overflow-y-auto overscroll-contain">
          {SECTION_ORDER.map((section) => {
            const items = visibleNav.filter((item) => item.section === section);
            if (items.length === 0) return null;
            return (
              <div key={section} className="space-y-1">
                <p className="px-3 text-[10px] font-semibold uppercase tracking-[0.09em] text-slate-500">
                  {section}
                </p>
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      aria-current={active ? 'page' : undefined}
                      className={`group flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] transition-all duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400 ${
                        active
                          ? 'bg-indigo-600 text-white font-semibold shadow-sm shadow-indigo-600/30'
                          : 'text-slate-300 font-medium hover:bg-white/[0.06] hover:text-white'
                      }`}
                    >
                      <Icon
                        aria-hidden="true"
                        className={`w-4 h-4 shrink-0 transition-colors duration-150 ${
                          active
                            ? 'text-white'
                            : 'text-slate-400 group-hover:text-indigo-300'
                        }`}
                      />
                      <span className="truncate flex-1">{item.label}</span>
                      {active && (
                        <span
                          aria-hidden="true"
                          className="w-1.5 h-1.5 rounded-full bg-indigo-200 shrink-0"
                        />
                      )}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="p-3.5 border-t border-white/[0.08]">
          {user && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-white/[0.05] border border-white/[0.08]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-indigo-500 to-violet-600 text-white text-xs font-bold flex items-center justify-center shrink-0 shadow-xs">
                  {initials}
                </div>
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-white truncate">
                    {user.full_name}
                  </p>
                  {badge && (
                    <span
                      className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium ${badge.darkCls}`}
                    >
                      {badge.label}
                    </span>
                  )}
                </div>
              </div>
              <button
                type="button"
                onClick={handleLogout}
                title="Keluar dari akun"
                aria-label="Keluar dari akun"
                className="p-2 rounded-lg text-slate-400 hover:text-white hover:bg-white/10 transition-colors duration-150 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-indigo-400"
              >
                <LogOut className="w-4 h-4" aria-hidden="true" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Header Mobile — Midnight Seller Center */}
      <header className="md:hidden sticky top-0 z-30 bg-[#0B1120] text-white px-4 py-3 flex items-center justify-between border-b border-slate-800 print:hidden">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/icon.svg"
            alt="SAPAPA OPS HUB"
            width={32}
            height={32}
            className="w-8 h-8 rounded-lg shrink-0 ring-1 ring-indigo-400/30"
          />
          <div className="min-w-0">
            <span className="font-bold text-sm block leading-tight truncate" translate="no">
              SAPAPA OPS HUB
            </span>
            <span className="text-[11px] text-slate-400 block leading-tight truncate">
              {user ? `${user.full_name} (${badge?.label})` : 'Operasional Toko'}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={openAssistant}
            aria-label="Buka Asisten AI"
            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg text-xs font-semibold bg-indigo-600/90 text-white hover:bg-indigo-500 transition-colors duration-150"
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            AI
          </button>
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('sapapa:open-search'))}
            aria-label="Buka pencarian cepat"
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white/10 text-slate-100 hover:bg-white/20 transition-colors duration-150"
          >
            <Search className="w-3.5 h-3.5" aria-hidden="true" />
            Cari
          </button>
          {user && (
            <button
              type="button"
              onClick={handleLogout}
              aria-label="Keluar dari akun"
              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-white/10 text-slate-200 hover:bg-white/15 transition-colors duration-150"
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
              Keluar
            </button>
          )}
        </div>
      </header>

      {/* Content Area + Frosted Slate-White Topbar */}
      <div className="flex-1 md:pl-64 flex flex-col min-w-0 print:pl-0">
        <header className="hidden md:flex sticky top-0 z-20 h-14 bg-white/85 backdrop-blur-md border-b border-slate-200/80 px-6 lg:px-8 items-center justify-between gap-4 print:hidden">
          <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0">
            <span className="font-semibold text-indigo-600 shrink-0" translate="no">
              Seller Center
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0" aria-hidden="true" />
            <span className="font-medium text-slate-500 truncate">
              {activeItem?.section || 'Utama'}
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0" aria-hidden="true" />
            <span className="font-bold text-slate-900 truncate">
              {activeItem?.label || 'Beranda'}
            </span>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('sapapa:open-search'))}
              className="inline-flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs text-slate-500 hover:text-slate-800 transition-colors duration-150"
              title="Pencarian cepat lintas menu (Ctrl+K)"
            >
              <Search className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              <span>Cari resi, order, SKU, PO…</span>
              <kbd className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-white border border-slate-200 rounded text-slate-600">
                Ctrl&nbsp;K
              </kbd>
            </button>
            <button
              type="button"
              onClick={openAssistant}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-slate-900 hover:bg-slate-800 text-white text-xs font-semibold shadow-xs transition-colors duration-150"
              title="Buka Asisten AI SAPAPA (tidak menutupi tombol di pojok bawah)"
            >
              <Sparkles className="w-3.5 h-3.5 text-indigo-300" aria-hidden="true" />
              <span>Asisten AI</span>
            </button>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200 text-[11px] font-semibold text-emerald-700">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" aria-hidden="true" />
              Toko Aktif
            </span>
            {todayLabel && (
              <span className="text-xs text-slate-500 font-medium tabular-nums">
                {todayLabel}
              </span>
            )}
            {user && badge && (
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${badge.lightCls}`}
              >
                {badge.label}
              </span>
            )}
          </div>
        </header>

        <main id="main-content" className="flex-1 pb-24 md:pb-10 print:pb-0">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
            {isAccessDenied ? (
              <div className="max-w-md mx-auto mt-12 rounded-2xl border border-rose-200 bg-white p-6 text-center space-y-3">
                <div className="mx-auto w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center">
                  <ShieldAlert className="w-6 h-6" aria-hidden="true" />
                </div>
                <h2 className="text-lg font-bold text-slate-900">
                  Akses Halaman Dibatasi
                </h2>
                <p className="text-sm text-slate-500">
                  Role <strong>{badge?.label || user?.role}</strong> tidak memiliki izin untuk membuka halaman ini. Hubungi Owner jika membutuhkan akses.
                </p>
                {visibleNav[0] && (
                  <Link
                    href={visibleNav[0].href}
                    className="inline-flex items-center justify-center rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 transition-colors duration-150"
                  >
                    Kembali ke {visibleNav[0].label}
                  </Link>
                )}
              </div>
            ) : (
              children
            )}
          </div>
        </main>
      </div>

      {/* Bottom Nav Mobile — 4 Menu Inti + Drawer Semua Menu (bersih, tidak overflow horizontal) */}
      <nav
        aria-label="Navigasi bawah mobile"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur-md border-t border-slate-200 grid grid-cols-5 pb-safe print:hidden"
      >
        {mobilePrimaryNav.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => setMobileMenuOpen(false)}
              aria-current={active ? 'page' : undefined}
              className={`min-h-[52px] flex flex-col items-center justify-center py-2 text-[11px] transition-colors duration-150 ${
                active
                  ? 'text-indigo-600 font-bold border-t-2 border-indigo-600'
                  : 'text-slate-400 font-medium hover:text-slate-700'
              }`}
            >
              <Icon className="w-5 h-5 mb-0.5" aria-hidden="true" />
              <span className="truncate max-w-full px-1">{item.shortLabel}</span>
            </Link>
          );
        })}
        <button
          type="button"
          onClick={() => setMobileMenuOpen((v) => !v)}
          className={`min-h-[52px] flex flex-col items-center justify-center py-2 text-[11px] transition-colors duration-150 ${
            mobileMenuOpen
              ? 'text-indigo-600 font-bold border-t-2 border-indigo-600'
              : 'text-slate-500 font-medium hover:text-slate-800'
          }`}
        >
          {mobileMenuOpen ? (
            <X className="w-5 h-5 mb-0.5" aria-hidden="true" />
          ) : (
            <Menu className="w-5 h-5 mb-0.5" aria-hidden="true" />
          )}
          <span>Menu</span>
        </button>
      </nav>

      {/* Drawer Semua Menu Mobile */}
      {mobileMenuOpen && (
        <div
          className="md:hidden fixed inset-0 z-40 bg-slate-900/50 backdrop-blur-xs flex items-end print:hidden"
          onClick={() => setMobileMenuOpen(false)}
        >
          <div
            className="w-full max-h-[78vh] overflow-y-auto bg-white rounded-t-3xl p-4 pb-20 shadow-2xl space-y-4"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between pb-2 border-b border-slate-100">
              <span className="text-sm font-bold text-slate-900">Semua Menu SAPAPA</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-1.5 rounded-xl bg-slate-100 text-slate-600"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            {SECTION_ORDER.map((section) => {
              const items = visibleNav.filter((item) => item.section === section);
              if (items.length === 0) return null;
              return (
                <div key={section} className="space-y-1.5">
                  <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 px-1">
                    {section}
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {items.map((item) => {
                      const Icon = item.icon;
                      const active = pathname === item.href;
                      return (
                        <Link
                          key={item.href}
                          href={item.href}
                          onClick={() => setMobileMenuOpen(false)}
                          className={`flex items-center gap-2 px-3 py-2.5 rounded-xl border text-xs font-semibold ${
                            active
                              ? 'bg-indigo-600 text-white border-indigo-600'
                              : 'bg-slate-50 text-slate-700 border-slate-200/80'
                          }`}
                        >
                          <Icon className="w-4 h-4 shrink-0" />
                          <span className="truncate">{item.label}</span>
                        </Link>
                      );
                    })}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}

      {/* Modal Global Search (lazy loaded, dipicu dari Topbar / Ctrl+K) */}
      <GlobalSearchModal hideTrigger />
      {/* Asisten AI Chatbox (lazy mounted & bebas floating pill agar tidak menutupi tombol aksi!) */}
      {assistantMounted && (
        <AssistantChatbox
          userName={user?.full_name}
          role={user?.role}
          hideFloatingButton
          initialOpen
        />
      )}
    </div>
  );
}
