'use client';

import { useEffect, useRef, useState } from 'react';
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
  RotateCcw,
  Wallet,
  Tag,
  MessageSquare,
  Activity,
  SlidersHorizontal,
} from 'lucide-react';
import { SessionUser } from '@/lib/types';
import {
  getPermissionKeyForPath,
  OWNER_ONLY_PERMISSION_SET,
  PermissionKey,
} from '@/lib/permissions-catalog';
import {
  clearSessionCache,
  fetchSessionMe,
  getClientCache,
  prefetchRouteData,
} from '@/lib/client-cache';
import { TENANT_CONFIG } from '@/lib/tenant-config';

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
    permKey: 'dashboard',
    href: '/performa-toko',
    label: 'Kesehatan Toko (SLA)',
    shortLabel: 'SLA',
    section: 'Utama',
    icon: Activity,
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
    permKey: 'resi',
    href: '/retur',
    label: 'Retur & Komplain',
    shortLabel: 'Retur',
    section: 'Pesanan & Pengiriman',
    icon: RotateCcw,
  },
  {
    permKey: 'resi',
    href: '/laporan-harian',
    label: 'Daily Report Pengiriman',
    shortLabel: 'Report',
    section: 'Pesanan & Pengiriman',
    icon: ClipboardList,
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
    label: 'Master Produk',
    shortLabel: 'Produk',
    section: 'Katalog & Gudang',
    icon: Calculator,
  },
  {
    permKey: 'produk',
    href: '/produk-bulk',
    label: 'Bulk Push Harga & Stok',
    shortLabel: 'Bulk MP',
    section: 'Katalog & Gudang',
    icon: SlidersHorizontal,
  },
  {
    permKey: 'produk',
    href: '/promo',
    label: 'Promo & Voucher',
    shortLabel: 'Promo',
    section: 'Katalog & Gudang',
    icon: Tag,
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
    href: '/chat-ulasan',
    label: 'Chat & Ulasan Pembeli',
    shortLabel: 'Chat/CS',
    section: 'Operasional & Tim',
    icon: MessageSquare,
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
    permKey: 'keuangan',
    href: '/settlement',
    label: 'Auto-Settlement & Escrow',
    shortLabel: 'Escrow',
    section: 'Keuangan & Admin',
    icon: Wallet,
  },
  {
    permKey: 'rekonsiliasi',
    href: '/rekonsiliasi',
    label: 'Rekonsiliasi & Settlement',
    shortLabel: 'Rekon',
    section: 'Keuangan & Admin',
    icon: Scale,
  },
  {
    permKey: 'biaya',
    href: '/ads',
    label: 'Dashboard Ads',
    shortLabel: 'Ads',
    section: 'Keuangan & Admin',
    icon: Megaphone,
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
      darkCls: 'bg-white/10 text-stone-200 border border-white/15',
      lightCls: 'bg-gradient-to-b from-[#282623] to-[#171614] text-[#FAF9F6] shadow-xs',
    };
  }
  if (role === 'admin_gudang') {
    return {
      label: label || 'Admin Gudang',
      darkCls: 'bg-white/10 text-stone-200 border border-white/15',
      lightCls: 'bg-[#F3F0EA] text-[#3A3833] border border-[#DDD7CB]',
    };
  }
  if (role === 'admin_cs') {
    return {
      label: label || 'Admin CS',
      darkCls: 'bg-white/10 text-stone-200 border border-white/15',
      lightCls: 'bg-[#F3F0EA] text-[#3A3833] border border-[#DDD7CB]',
    };
  }
  return {
    label: label || role.replace(/_/g, ' '),
    darkCls: 'bg-white/10 text-stone-200 border border-white/15',
    lightCls: 'bg-[#F3F0EA] text-[#3A3833] border border-[#DDD7CB]',
  };
}

export default function AppShell({ children }: { children: React.ReactNode }) {
  const pathname = usePathname();
  const router = useRouter();
  const [user, setUser] = useState<SessionUser | null>(null);
  const [sessionLoaded, setSessionLoaded] = useState(false);
  const [todayLabel, setTodayLabel] = useState('');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [assistantMounted, setAssistantMounted] = useState(false);
  const [searchMounted, setSearchMounted] = useState(false);
  const hoverPrefetchTimerRef = useRef<number | null>(null);

  const scheduleHoverPrefetch = (href: string) => {
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current);
    }
    hoverPrefetchTimerRef.current = window.setTimeout(() => {
      hoverPrefetchTimerRef.current = null;
      prefetchRouteData(href);
    }, 140);
  };

  const cancelHoverPrefetch = () => {
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current);
      hoverPrefetchTimerRef.current = null;
    }
  };

  const openGlobalSearch = () => {
    if (!searchMounted) {
      setSearchMounted(true);
      window.setTimeout(() => {
        window.dispatchEvent(new CustomEvent('sapapa:open-search'));
      }, 40);
    } else {
      window.dispatchEvent(new CustomEvent('sapapa:open-search'));
    }
  };

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        openGlobalSearch();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [searchMounted]);

  // Hydrate sesi dari sessionStorage instan pada mount pertama (0ms tanpa flicker menu)
  useEffect(() => {
    const cachedUser = getClientCache<SessionUser>('auth:me', 300_000);
    if (cachedUser) {
      setUser(cachedUser);
      setSessionLoaded(true);
    }
  }, []);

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
        timeZone: 'Asia/Jakarta',
      })
    );
  }, []);

  const isPublicStandalonePage =
    pathname === '/login' ||
    pathname === '/company' ||
    pathname === '/privacy' ||
    pathname === '/terms';

  useEffect(() => {
    if (isPublicStandalonePage) return;
    let active = true;
    fetchSessionMe().then((u) => {
      if (!active) return;
      if (u) setUser((prev) => (prev && prev.id === u.id && prev.role === u.role ? prev : u));
      setSessionLoaded(true);
    });
    return () => {
      active = false;
    };
  }, [isPublicStandalonePage]);

  useEffect(() => {
    if (isPublicStandalonePage) return;
    const matched = NAV_ITEMS.find((item) => item.href === pathname);
    document.title = matched
      ? `${matched.label} — ${TENANT_CONFIG.appName}`
      : TENANT_CONFIG.appName;
  }, [pathname, isPublicStandalonePage]);

  async function handleLogout() {
    await fetch('/api/auth/logout', { method: 'POST' });
    clearSessionCache();
    setUser(null);
    router.push('/login');
    router.refresh();
  }

  if (isPublicStandalonePage) {
    return <>{children}</>;
  }

  const userPerms = user?.permissions ?? [];
  const isViewer = user?.role === 'viewer';
  const canUsePerm = (perm: PermissionKey) => {
    if (user?.role === 'owner') return true;
    if (perm === 'users') return false;
    if (OWNER_ONLY_PERMISSION_SET.has(perm)) {
      return isViewer && userPerms.includes(perm);
    }
    return userPerms.includes(perm);
  };
  const enabledNavItems = NAV_ITEMS.filter(
    (item) => TENANT_CONFIG.enableKonveksi || item.href !== '/konveksi'
  );
  const visibleNav = user
    ? user.role === 'owner'
      ? enabledNavItems
      : enabledNavItems.filter(
          (item) =>
            !(isViewer && item.href === '/produk-bulk') &&
            canUsePerm(item.permKey)
        )
    : enabledNavItems.filter((item) => item.href === '/' || item.href === pathname);

  const MOBILE_PRIMARY_HREFS = ['/', '/pesanan', '/resi', '/stok', '/operasional', '/absensi'];
  const mobilePrimaryNav = visibleNav
    .filter((item) => MOBILE_PRIMARY_HREFS.includes(item.href))
    .slice(0, 4);

  const isDisabledModulePath =
    !TENANT_CONFIG.enableKonveksi && pathname.startsWith('/konveksi');
  const requiredPerm = getPermissionKeyForPath(pathname);
  const isAccessDenied = Boolean(
    isDisabledModulePath ||
      (user &&
        user.role !== 'owner' &&
        requiredPerm &&
        !canUsePerm(requiredPerm))
  );
  const subscription = user?.subscription;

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
    <div className="min-h-screen flex flex-col md:flex-row bg-transparent text-[#171615]">
      {/* Skip to Main Content — Web Interface Guidelines Accessibility */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-xl focus:bg-[#1C1B19] focus:text-white focus:text-xs focus:font-semibold focus:shadow-lg"
      >
        Langsung ke konten utama
      </a>

      {/* Sidebar Desktop — Quiet-Luxury Warm Obsidian Velvet Gradient */}
      <aside
        aria-label="Navigasi utama"
        className="hidden md:flex md:w-64 md:flex-col md:fixed md:inset-y-0 bg-[radial-gradient(ellipse_at_top_left,_rgba(255,248,236,0.07),_transparent_52%),linear-gradient(180deg,#1A1917_0%,#141311_55%,#0F0E0D_100%)] text-[#F5F3EE] border-r border-white/[0.06] print:hidden"
      >
        <div className="px-5 py-4 border-b border-white/[0.07] flex items-center gap-3">
          <img
            src="/icon.svg"
            alt={TENANT_CONFIG.appName}
            width={36}
            height={36}
            className="w-9 h-9 rounded-xl shrink-0 ring-1 ring-white/15 shadow-sm"
          />
          <div className="min-w-0">
            <div className="text-[15px] tracking-tight truncate leading-tight" translate="no">
              <span className="font-extrabold text-white">{TENANT_CONFIG.brandPrefix}</span>
              <span className="font-semibold text-emerald-400">{TENANT_CONFIG.brandSuffix}</span>
            </div>
            <p className="text-[11px] text-stone-400 truncate">
              {TENANT_CONFIG.isCommercial ? TENANT_CONFIG.tenantName : 'Omnichannel Seller Center'}
            </p>
          </div>
        </div>

        <nav className="flex-1 px-3 py-4 space-y-5 overflow-y-auto overscroll-contain">
          {SECTION_ORDER.map((section) => {
            const items = visibleNav.filter((item) => item.section === section);
            if (items.length === 0) return null;
            return (
              <div key={section} className="space-y-1">
                <p className="px-3 text-[10px] font-semibold uppercase tracking-[0.09em] text-stone-500">
                  {section}
                </p>
                {items.map((item) => {
                  const Icon = item.icon;
                  const active = pathname === item.href;
                  return (
                    <Link
                      key={item.href}
                      href={item.href}
                      prefetch={true}
                      onMouseEnter={() => scheduleHoverPrefetch(item.href)}
                      onMouseLeave={cancelHoverPrefetch}
                      onFocus={() => prefetchRouteData(item.href)}
                      aria-current={active ? 'page' : undefined}
                      className={`group flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-stone-400 ${
                        active
                          ? 'bg-gradient-to-r from-white/[0.14] via-white/[0.09] to-white/[0.04] text-white font-semibold border border-white/[0.10] shadow-xs'
                          : 'text-stone-400 font-medium hover:bg-white/[0.05] hover:text-stone-100 border border-transparent'
                      }`}
                    >
                      <Icon
                        aria-hidden="true"
                        className={`w-4 h-4 shrink-0 transition-colors duration-150 ${
                          active
                            ? 'text-stone-100'
                            : 'text-stone-500 group-hover:text-stone-200'
                        }`}
                      />
                      <span className="truncate flex-1">{item.label}</span>
                      {active && (
                        <span
                          aria-hidden="true"
                          className="w-1.5 h-1.5 rounded-full bg-stone-200 shrink-0"
                        />
                      )}
                    </Link>
                  );
                })}
              </div>
            );
          })}
        </nav>

        <div className="p-3.5 border-t border-white/[0.07]">
          {user && (
            <div className="flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl bg-gradient-to-r from-white/[0.06] to-white/[0.03] border border-white/[0.08]">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-gradient-to-br from-[#3A3732] to-[#1F1E1B] text-[#FAF9F6] text-xs font-bold flex items-center justify-center shrink-0 ring-1 ring-white/15">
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

      {/* Header Mobile — Calm Obsidian Velvet */}
      <header className="md:hidden sticky top-0 z-30 bg-gradient-to-r from-[#1A1917] to-[#121110] text-white px-4 py-3 flex items-center justify-between border-b border-white/[0.08] print:hidden">
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/icon.svg"
            alt={TENANT_CONFIG.appName}
            width={32}
            height={32}
            className="w-8 h-8 rounded-lg shrink-0 ring-1 ring-white/15"
          />
          <div className="min-w-0">
            <span className="text-sm block leading-tight tracking-tight truncate" translate="no">
              <span className="font-extrabold text-white">{TENANT_CONFIG.brandPrefix}</span>
              <span className="font-semibold text-emerald-400">{TENANT_CONFIG.brandSuffix}</span>
            </span>
            <span className="text-[11px] text-stone-400 block leading-tight truncate">
              {user ? `${user.full_name} (${badge?.label})` : 'Operasional Toko'}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={openAssistant}
            aria-label="Buka Asisten AI"
            className="inline-flex items-center gap-1 px-2.5 py-2 rounded-lg text-xs font-semibold bg-white/12 text-stone-100 hover:bg-white/20 border border-white/10 transition-colors duration-150"
          >
            <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
            AI
          </button>
          <button
            type="button"
            onClick={openGlobalSearch}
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

      {/* Content Area + Warm Alabaster Topbar (tanpa backdrop-blur berat agar scroll 60fps konstan) */}
      <div className="flex-1 md:pl-64 flex flex-col min-w-0 print:pl-0">
        <header className="hidden md:flex sticky top-0 z-20 h-14 bg-[#FAF9F6]/97 border-b border-[#E5E1D8]/90 px-6 lg:px-8 items-center justify-between gap-4 print:hidden">
          <div className="flex items-center gap-2 text-xs text-slate-500 min-w-0">
            <span className="font-semibold text-slate-900 shrink-0" translate="no">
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
              onClick={openGlobalSearch}
              className="inline-flex items-center gap-2.5 px-3 py-1.5 rounded-xl bg-white/80 hover:bg-white border border-[#E5E1D8] text-xs text-slate-500 hover:text-slate-800 transition-colors duration-150"
              title="Pencarian cepat lintas menu (Ctrl+K)"
            >
              <Search className="w-3.5 h-3.5 text-slate-400" aria-hidden="true" />
              <span>Cari resi, order, SKU, PO…</span>
              <kbd className="px-1.5 py-0.5 text-[10px] font-mono font-semibold bg-[#F5F3EE] border border-[#E5E1D8] rounded text-slate-600">
                Ctrl&nbsp;K
              </kbd>
            </button>
            <button
              type="button"
              onClick={openAssistant}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl bg-gradient-to-b from-[#292724] to-[#161514] hover:from-[#33312D] hover:to-[#1E1D1B] text-[#FAF9F6] text-xs font-semibold shadow-xs transition-colors duration-150"
              title={`Buka Asisten AI ${TENANT_CONFIG.appName}`}
            >
              <Sparkles className="w-3.5 h-3.5 text-stone-300" aria-hidden="true" />
              <span>Asisten AI</span>
            </button>
            <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full bg-white/80 border border-[#E5E1D8] text-[11px] font-semibold text-slate-700">
              <span className="w-1.5 h-1.5 rounded-full bg-emerald-600" aria-hidden="true" />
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
            {subscription?.enforced && subscription.status !== 'active' && (
              <div
                role="alert"
                className={`mb-4 rounded-2xl border px-4 py-3 text-xs sm:text-sm flex flex-wrap items-center justify-between gap-3 print:hidden ${
                  subscription.status === 'expired'
                    ? 'bg-rose-50 border-rose-200 text-rose-900'
                    : subscription.status === 'grace_period'
                      ? 'bg-orange-50 border-orange-200 text-orange-900'
                      : 'bg-amber-50 border-amber-200 text-amber-900'
                }`}
              >
                <div className="min-w-0">
                  <strong className="font-bold">
                    {subscription.status === 'expired'
                      ? 'Masa Aktif Langganan Berakhir (Mode Baca/Export): '
                      : subscription.status === 'grace_period'
                        ? 'Masa Tenggang Langganan: '
                        : `Pengingat Perpanjangan (${subscription.days_left} hari lagi): `}
                  </strong>
                  <span>
                    {subscription.status === 'expired'
                      ? `Berakhir pada ${subscription.expires_at}. Seluruh data Anda tetap aman & dapat diexport. Perpanjang untuk mengaktifkan kembali input/sync.`
                      : `Paket ${subscription.plan_name || TENANT_CONFIG.appName} aktif hingga ${subscription.expires_at}.`}
                  </span>
                </div>
                {TENANT_CONFIG.supportWhatsapp && (
                  <a
                    href={`https://wa.me/${TENANT_CONFIG.supportWhatsapp}?text=${encodeURIComponent(`Halo admin ${TENANT_CONFIG.appName}, saya ingin perpanjang langganan untuk ${TENANT_CONFIG.tenantName}.`)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="shrink-0 inline-flex items-center px-3 py-1.5 rounded-xl bg-[#1C1B19] text-white text-xs font-semibold hover:bg-[#33312D] transition-colors"
                  >
                    Perpanjang via WhatsApp
                  </a>
                )}
              </div>
            )}
            {isAccessDenied ? (
              <div className="max-w-md mx-auto mt-12 rounded-2xl border border-rose-200 bg-white p-6 text-center space-y-3">
                <div className="mx-auto w-12 h-12 rounded-full bg-rose-50 text-rose-600 flex items-center justify-center">
                  <ShieldAlert className="w-6 h-6" aria-hidden="true" />
                </div>
                <h2 className="text-lg font-bold text-slate-900">
                  {isDisabledModulePath ? 'Modul Tidak Aktif pada Paket Ini' : 'Akses Halaman Dibatasi'}
                </h2>
                <p className="text-sm text-slate-500">
                  {isDisabledModulePath ? (
                    <>Modul ini khusus add-on internal dan tidak diaktifkan pada workspace <strong>{TENANT_CONFIG.tenantName}</strong>.</>
                  ) : (
                    <>Role <strong>{badge?.label || user?.role}</strong> tidak memiliki izin untuk membuka halaman ini. Hubungi Owner jika membutuhkan akses.</>
                  )}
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
            ) : !sessionLoaded && requiredPerm && OWNER_ONLY_PERMISSION_SET.has(requiredPerm) ? (
              <div className="py-20 text-center text-xs font-medium text-[#706B61]">
                Memverifikasi hak akses halaman…
              </div>
            ) : (
              children
            )}
          </div>
        </main>
      </div>

      {/* Bottom Nav Mobile — Flex proporsional agar tidak menyisakan ruang kosong untuk role dengan <4 menu */}
      <nav
        aria-label="Navigasi bawah mobile"
        className="md:hidden fixed bottom-0 inset-x-0 z-30 bg-white/98 border-t border-slate-200 flex items-stretch pb-safe print:hidden"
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
              className={`flex-1 min-w-0 min-h-[52px] flex flex-col items-center justify-center py-2 text-[11px] transition-colors duration-150 ${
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
          className={`flex-1 min-w-0 min-h-[52px] flex flex-col items-center justify-center py-2 text-[11px] transition-colors duration-150 ${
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
              <span className="text-sm font-bold text-slate-900">Semua Menu {TENANT_CONFIG.appName}</span>
              <button
                type="button"
                aria-label="Tutup menu"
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

      {/* Modal Global Search (hanya di-mount & download chunk saat tombol Cari / Ctrl+K dipakai) */}
      {searchMounted && <GlobalSearchModal hideTrigger />}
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
