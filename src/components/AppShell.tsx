'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { usePathname, useRouter } from 'next/navigation';
import {
  LayoutDashboard,
  FileSpreadsheet,
  Boxes,
  ClipboardList,
  Sparkles,
  ScanBarcode,
  Calculator,
  Megaphone,
  Users,
  LogOut,
  Landmark,
  Camera,
} from 'lucide-react';
import { SessionUser, UserRole } from '@/lib/types';

interface NavItem {
  href: string;
  label: string;
  shortLabel: string;
  icon: React.ComponentType<{ className?: string }>;
  roles: UserRole[];
}

const NAV_ITEMS: NavItem[] = [
  {
    href: '/',
    label: 'Dashboard',
    shortLabel: 'Beranda',
    icon: LayoutDashboard,
    roles: ['owner', 'admin_gudang', 'admin_cs'],
  },
  {
    href: '/produk',
    label: 'Produk & Margin',
    shortLabel: 'Produk',
    icon: Calculator,
    roles: ['owner'],
  },
  {
    href: '/biaya',
    label: 'Biaya & Ads',
    shortLabel: 'Ads/Fee',
    icon: Megaphone,
    roles: ['owner'],
  },
  {
    href: '/upload',
    label: 'Upload Excel',
    shortLabel: 'Upload',
    icon: FileSpreadsheet,
    roles: ['owner', 'admin_gudang'],
  },
  {
    href: '/stok',
    label: 'Stok & Harga',
    shortLabel: 'Stok',
    icon: Boxes,
    roles: ['owner', 'admin_gudang', 'admin_cs'],
  },
  {
    href: '/resi',
    label: 'Resi & Retur',
    shortLabel: 'Resi',
    icon: ScanBarcode,
    roles: ['owner', 'admin_gudang', 'admin_cs'],
  },
  {
    href: '/absensi',
    label: 'Absensi Selfie',
    shortLabel: 'Absen',
    icon: Camera,
    roles: ['owner', 'admin_gudang', 'admin_cs'],
  },
  {
    href: '/operasional',
    label: 'Reseller & Kas',
    shortLabel: 'Ops',
    icon: ClipboardList,
    roles: ['owner', 'admin_cs'],
  },
  {
    href: '/keuangan',
    label: 'Laporan Keuangan',
    shortLabel: 'Keuangan',
    icon: Landmark,
    roles: ['owner'],
  },
  {
    href: '/users',
    label: 'Kelola User',
    shortLabel: 'User',
    icon: Users,
    roles: ['owner'],
  },
];

const ROLE_BADGE: Record<UserRole, { label: string; cls: string }> = {
  owner: { label: 'Owner', cls: 'bg-indigo-500/20 text-indigo-300' },
  admin_gudang: { label: 'Admin Gudang', cls: 'bg-amber-500/20 text-amber-300' },
  admin_cs: { label: 'Admin CS', cls: 'bg-emerald-500/20 text-emerald-300' },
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

  const badge = user ? ROLE_BADGE[user.role] : null;

  return (
    <div className="min-h-screen flex flex-col md:flex-row">
      {/* Sidebar Desktop */}
      <aside className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 bg-slate-900 text-white print:hidden">
        <div className="px-6 py-5 border-b border-slate-800 flex items-center gap-3">
          <div className="w-9 h-9 rounded-xl bg-indigo-500 flex items-center justify-center shadow-sm">
            <Sparkles className="w-5 h-5 text-white" />
          </div>
          <div>
            <h1 className="text-base font-bold tracking-tight">SAPAPA Ops Hub</h1>
            <p className="text-xs text-slate-400">Fashion Ops Center</p>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-1 overflow-y-auto">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = pathname === item.href;
            return (
              <Link
                key={item.href}
                href={item.href}
                className={`flex items-center gap-3 px-3.5 py-2.5 rounded-xl text-sm font-medium transition-colors ${
                  active
                    ? 'bg-indigo-600 text-white shadow-sm'
                    : 'text-slate-300 hover:bg-slate-800 hover:text-white'
                }`}
              >
                <Icon className="w-4 h-4 shrink-0" />
                <span>{item.label}</span>
              </Link>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-800 space-y-3">
          {user && (
            <div className="flex items-center justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-semibold text-white truncate">
                  {user.full_name}
                </p>
                {badge && (
                  <span
                    className={`inline-block mt-0.5 px-2 py-0.5 rounded-full text-[11px] font-semibold ${badge.cls}`}
                  >
                    {badge.label}
                  </span>
                )}
              </div>
              <button
                onClick={handleLogout}
                title="Logout"
                className="p-2 rounded-xl text-slate-400 hover:text-white hover:bg-slate-800"
              >
                <LogOut className="w-4 h-4" />
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Header Mobile */}
      <header className="md:hidden sticky top-0 z-30 bg-slate-900 text-white px-4 py-3 flex items-center justify-between shadow-sm print:hidden">
        <div className="flex items-center gap-2.5">
          <div className="w-8 h-8 rounded-lg bg-indigo-500 flex items-center justify-center">
            <Sparkles className="w-4 h-4 text-white" />
          </div>
          <div>
            <span className="font-bold text-sm block leading-tight">
              SAPAPA Ops Hub
            </span>
            <span className="text-[11px] text-slate-400 block leading-tight">
              {user ? `${user.full_name} (${badge?.label})` : 'Operasional Toko'}
            </span>
          </div>
        </div>
        {user && (
          <button
            onClick={handleLogout}
            className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-xs font-medium bg-slate-800 text-slate-200"
          >
            <LogOut className="w-3.5 h-3.5" />
            Logout
          </button>
        )}
      </header>

      {/* Main Content */}
      <main className="flex-1 md:pl-64 pb-20 md:pb-8 print:pl-0 print:pb-0">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
          {children}
        </div>
      </main>

      {/* Bottom Nav Mobile */}
      <nav className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white border-t border-slate-200 flex overflow-x-auto">
        {visibleNav.map((item) => {
          const Icon = item.icon;
          const active = pathname === item.href;
          return (
            <Link
              key={item.href}
              href={item.href}
              className={`flex-1 min-w-[60px] flex flex-col items-center justify-center py-2 text-[11px] font-medium ${
                active ? 'text-indigo-600' : 'text-slate-500'
              }`}
            >
              <Icon className="w-5 h-5 mb-0.5" />
              <span>{item.shortLabel}</span>
            </Link>
          );
        })}
      </nav>
    </div>
  );
}
