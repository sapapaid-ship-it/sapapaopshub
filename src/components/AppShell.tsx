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
} from 'lucide-react';
import { SessionUser, UserRole } from '@/lib/types';
import AssistantChatbox from './AssistantChatbox';

interface NavItem {
  href: string;
  label: string;
  shortLabel: string;
  section: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: UserRole[];
}

const NAV_ITEMS: NavItem[] = [
  {
    href: '/',
    label: 'Beranda Seller',
    shortLabel: 'Beranda',
    section: 'Utama',
    icon: LayoutDashboard,
    roles: ['owner', 'admin_gudang', 'admin_cs'],
  },
  {
    href: '/resi',
    label: 'Pesanan & Resi',
    shortLabel: 'Resi',
    section: 'Pesanan & Pengiriman',
    icon: ScanBarcode,
    roles: ['owner', 'admin_gudang', 'admin_cs'],
  },
  {
    href: '/upload',
    label: 'Upload Data',
    shortLabel: 'Upload',
    section: 'Pesanan & Pengiriman',
    icon: FileSpreadsheet,
    roles: ['owner', 'admin_gudang'],
  },
  {
    href: '/produk',
    label: 'Produk & Kalkulator',
    shortLabel: 'Produk',
    section: 'Katalog & Gudang',
    icon: Calculator,
    roles: ['owner'],
  },
  {
    href: '/stok',
    label: 'Stok & Harga',
    shortLabel: 'Stok',
    section: 'Katalog & Gudang',
    icon: Boxes,
    roles: ['owner', 'admin_gudang', 'admin_cs'],
  },
  {
    href: '/konveksi',
    label: 'Pembelian Konveksi',
    shortLabel: 'Konveksi',
    section: 'Katalog & Gudang',
    icon: Factory,
    roles: ['owner', 'admin_gudang'],
  },
  {
    href: '/operasional',
    label: 'Reseller, Host & Kas',
    shortLabel: 'Ops',
    section: 'Operasional & Tim',
    icon: ClipboardList,
    roles: ['owner', 'admin_cs'],
  },
  {
    href: '/absensi',
    label: 'Absensi Selfie',
    shortLabel: 'Absen',
    section: 'Operasional & Tim',
    icon: Camera,
    roles: ['owner', 'admin_gudang', 'admin_cs'],
  },
  {
    href: '/rekonsiliasi',
    label: 'Rekonsiliasi Mingguan',
    shortLabel: 'Rekon',
    section: 'Keuangan & Admin',
    icon: Scale,
    roles: ['owner', 'admin_gudang'],
  },
  {
    href: '/biaya',
    label: 'Biaya & Iklan Ads',
    shortLabel: 'Ads/Fee',
    section: 'Keuangan & Admin',
    icon: Megaphone,
    roles: ['owner'],
  },
  {
    href: '/keuangan',
    label: 'Laba Rugi & Neraca',
    shortLabel: 'Keuangan',
    section: 'Keuangan & Admin',
    icon: Landmark,
    roles: ['owner'],
  },
  {
    href: '/users',
    label: 'Kelola Tim',
    shortLabel: 'Tim',
    section: 'Keuangan & Admin',
    icon: Users,
    roles: ['owner'],
  },
];

const SECTION_ORDER = [
  'Utama',
  'Pesanan & Pengiriman',
  'Katalog & Gudang',
  'Operasional & Tim',
  'Keuangan & Admin',
];

const ROLE_BADGE: Record<UserRole, { label: string; darkCls: string; lightCls: string }> = {
  owner: {
    label: 'Owner',
    darkCls: 'bg-white/15 text-white border border-white/15',
    lightCls: 'bg-neutral-900 text-white',
  },
  admin_gudang: {
    label: 'Admin Gudang',
    darkCls: 'bg-amber-400/15 text-amber-200 border border-amber-400/20',
    lightCls: 'bg-amber-50 text-amber-800 border border-amber-200',
  },
  admin_cs: {
    label: 'Admin CS',
    darkCls: 'bg-emerald-400/15 text-emerald-200 border border-emerald-400/20',
    lightCls: 'bg-emerald-50 text-emerald-800 border border-emerald-200',
  },
};

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);

  useEffect(() => {
    if (pathname === '/login') return;
    fetch('/api/auth/me', { cache: 'no-store' })
      .then((r) => r.json())
      .then((json) => {
        if (json.ok && json.user) {
          setUser(json.user);
        }
      })
      .catch(() => {});
  }, [pathname]);

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    setUser(null);
    router.push('/login');
    router.refresh();
  }

  if (pathname === '/login') {
    return <>{children}</>;
  }

  const visibleNav = user
    ? NAV_ITEMS.filter((item) => item.roles.includes(user.role))
    : NAV_ITEMS;

  const activeItem =
    visibleNav.find((item) => item.href === pathname) ?? visibleNav[0];
  const badge = user ? ROLE_BADGE[user.role] : null;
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
        {user && (
          <button
            onClick={handleLogout}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-white/10 text-neutral-200 hover:bg-white/15"
          >
            <LogOut className="w-3.5 h-3.5" />
            Keluar
          </button>
        )}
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
            {children}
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
      {/* Floating Agent Chatbox untuk Bantuan Pekerja */}
      <AssistantChatbox userName={user?.full_name} role={user?.role} />
    </div>
  );
}
