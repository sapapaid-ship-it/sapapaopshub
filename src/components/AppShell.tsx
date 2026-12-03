'use client';

import { useEffect, useState } from 'react';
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
  Store,
  ChevronRight,
  Scale,
  Factory,
  ShieldAlert,
  Search,
} from 'lucide-react';
import { SessionUser } from '@/lib/types';
import { getPermissionKeyForPath, PermissionKey } from '@/lib/permissions-catalog';
import { clearSessionCache, fetchSessionMe } from '@/lib/client-cache';
import AssistantChatbox from './AssistantChatbox';
import GlobalSearchModal from './GlobalSearchModal';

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
    href: '/resi',
    label: 'Pesanan & Resi',
    shortLabel: 'Resi',
    section: 'Pesanan & Pengiriman',
    icon: ScanBarcode,
  },
  {
    permKey: 'upload',
    href: '/upload',
    label: 'Upload Data',
    shortLabel: 'Upload',
    section: 'Pesanan & Pengiriman',
    icon: FileSpreadsheet,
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
    label: 'Reseller, Host & Kas',
    shortLabel: 'Ops',
    section: 'Operasional & Tim',
    icon: ClipboardList,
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
    label: 'Rekonsiliasi Mingguan',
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
  'Pesanan & Pengiriman',
  'Katalog & Gudang',
  'Operasional & Tim',
  'Keuangan & Admin',
];

function getRoleBadgeStyle(role: string, label?: string) {
  if (role === 'owner') {
    return {
      label: label || 'Owner',
      darkCls: 'bg-white/15 text-white border border-white/15',
      lightCls: 'bg-neutral-900 text-white',
    };
  }
  if (role === 'admin_gudang') {
    return {
      label: label || 'Admin Gudang',
      darkCls: 'bg-amber-400/15 text-amber-200 border border-amber-400/20',
      lightCls: 'bg-amber-50 text-amber-800 border border-amber-200',
    };
  }
  if (role === 'admin_cs') {
    return {
      label: label || 'Admin CS',
      darkCls: 'bg-emerald-400/15 text-emerald-200 border border-emerald-400/20',
      lightCls: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
    };
  }
  return {
    label: label || role.replace(/_/g, ' '),
    darkCls: 'bg-indigo-400/20 text-indigo-200 border border-indigo-400/25',
    lightCls: 'bg-indigo-50 text-indigo-800 border border-indigo-200',
  };
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);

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
    : NAV_ITEMS;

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

  const todayLabel = new Date().toLocaleDateString('id-ID', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  });

  return (
    <div className="min-h-screen flex flex-col md:flex-row bg-[#f6f6f7] text-[#141518]">
      {/* Sidebar Desktop — Seller Center Obsidian Black */}
      <aside className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 bg-[#111214] text-white border-r border-neutral-800/80 print:hidden">
        <div className="px-5 py-4 border-b border-white/10 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-white text-[#111214] flex items-center justify-center shadow-xs shrink-0">
            <Store className="w-5 h-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-sm font-bold tracking-tight text-white truncate">
              SAPAPA Seller Center
            </h1>
            <p className="text-[11px] text-neutral-400 truncate">
              Fashion Multi-Channel Ops
            </p>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-5 overflow-y-auto">
          {SECTION_ORDER.map((section) => {
            const items = visibleNav.filter((item) => item.section === section);
            if (items.length === 0) return null;
            return (
              <div key={section} className="space-y-1">
                <p className="px-3 text-[10px] font-semibold uppercase tracking-wider text-neutral-500">
                  {section}
                </p>
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      className={`flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] font-medium transition-all ${
                        active
                          ? 'bg-white text-[#111214] font-semibold shadow-xs'
                          : 'text-neutral-300 hover:bg-white/8 hover:text-white'
                      }`}
                    >
                      <Icon
                        className={`w-4 h-4 shrink-0 ${
                          active ? 'text-[#111214]' : 'text-neutral-400'
                        }`}
                      />
                      <span className="truncate">{item.label}</span>
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="p-3.5 border-t border-white/10">
          {user && (
            <div className="flex items-center justify-between gap-2 px-2 py-1.5 rounded-xl bg-white/5">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-white text-[#111214] text-xs font-bold flex items-center justify-center shrink-0">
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
                onClick={handleLogout}
                title="Logout"
                className="p-1.5 rounded-lg text-neutral-400 hover:text-white hover:bg-white/10 transition-colors"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Header Mobile — Obsidian Black */}
      <header className="md:hidden sticky top-0 z-30 bg-[#111214] text-white px-4 py-3 flex items-center justify-between border-b border-white/10 print:hidden">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-white text-[#111214] flex items-center justify-center">
            <Store className="w-4 h-4" />
          </div>
          <div>
            <span className="font-bold text-sm block leading-tight">
              SAPAPA Seller Center
            </span>
            <span className="text-[11px] text-neutral-400 block leading-tight">
              {user ? `${user.full_name} (${badge?.label})` : 'Operasional Toko'}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => window.dispatchEvent(new CustomEvent('sapapa:open-search'))}
            aria-label="Cari cepat"
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/10 text-neutral-100 hover:bg-white/20"
          >
            <Search className="w-3.5 h-3.5" />
            Cari
          </button>
          {user && (
            <button
              onClick={handleLogout}
              className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/10 text-neutral-200 hover:bg-white/15"
            >
              <LogOut className="w-3.5 h-3.5" />
              Keluar
            </button>
          )}
        </div>
      </header>

      {/* Content Area + Sticky White Seller Center Topbar */}
      <div className="flex-1 md:pl-64 flex flex-col min-w-0 print:pl-0">
        <header className="hidden md:flex sticky top-0 z-20 h-14 bg-white/95 backdrop-blur border-b border-neutral-200/80 px-6 lg:px-8 items-center justify-between print:hidden">
          <div className="flex items-center gap-2 text-xs text-neutral-500">
            <span className="font-medium text-neutral-400">Seller Center</span>
            <ChevronRight className="w-3.5 h-3.5 text-neutral-300" />
            <span className="font-medium text-neutral-500">
              {activeItem?.section || 'Utama'}
            </span>
            <ChevronRight className="w-3.5 h-3.5 text-neutral-300" />
            <span className="font-semibold text-[#111214]">
              {activeItem?.label || 'Beranda'}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={() => window.dispatchEvent(new CustomEvent('sapapa:open-search'))}
              className="inline-flex items-center gap-2 px-3 py-1.5 rounded-xl bg-slate-100 hover:bg-slate-200/80 border border-slate-200 text-xs text-slate-600 transition-colors"
              title="Pencarian cepat lintas menu (Ctrl+K)"
            >
              <Search className="w-3.5 h-3.5 text-slate-500" />
              <span>Cari resi, order, SKU, PO...</span>
              <kbd className="px-1.5 py-0.5 text-[10px] font-mono font-bold bg-white border border-slate-300 rounded text-slate-500">
                Ctrl K
              </kbd>
            </button>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-emerald-50 border border-emerald-200/70 text-[11px] font-medium text-emerald-800">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-500" />
              Toko Aktif
            </span>
            <span className="text-xs text-neutral-500 font-medium">
              {todayLabel}
            </span>
            {user && badge && (
              <span
                className={`px-2.5 py-1 rounded-full text-[11px] font-semibold ${badge.lightCls}`}
              >
                {badge.label}
              </span>
            )}
          </div>
        </header>

        <main className="flex-1 pb-20 md:pb-8 print:pb-0">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
            {isAccessDenied ? (
              <div className="max-w-md mx-auto mt-12 rounded-2xl border border-rose-200 bg-white p-6 text-center shadow-sm space-y-3">
                <div className="mx-auto w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center">
                  <ShieldAlert className="w-6 h-6" />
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
                    className="inline-flex items-center justify-center rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700"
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

      {/* Bottom Nav Mobile — Crisp White + Black Active */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white/95 backdrop-blur border-t border-neutral-200 flex overflow-x-auto print:hidden">
        {visibleNav.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex-1 min-w-[64px] flex flex-col items-center justify-center py-2 text-[11px] transition-colors ${
                active
                  ? 'text-[#111214] font-bold border-t-2 border-[#111214]'
                  : 'text-neutral-400 font-medium'
              }`}
            >
              <Icon className="w-5 h-5 mb-0.5" />
              <span>{item.shortLabel}</span>
            </Link>
          );
        })}
      </nav>
      {/* Modal Global Search (mounted sekali untuk Desktop Ctrl+K & Mobile Header) */}
      <GlobalSearchModal hideTrigger />
      {/* Floating Agent Chatbox untuk Bantuan Pekerja */}
      <AssistantChatbox userName={user?.full_name} role={user?.role} />
    </div>
  );
}
