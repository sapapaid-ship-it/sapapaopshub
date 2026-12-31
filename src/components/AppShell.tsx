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
  Sun,
  Moon,
  PanelLeftClose,
  PanelLeftOpen,
  Eye,
  Lock,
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
  if (role === 'viewer') {
    return {
      label: label || 'Viewer (Hanya Lihat)',
      darkCls: 'bg-sky-500/20 text-sky-200 border border-sky-400/30',
      lightCls: 'bg-sky-50 text-sky-700 border border-sky-200',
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
  const [theme, setTheme] = useState<'fresh' | 'obsidian'>('fresh');
  const [sidebarCompact, setSidebarCompact] = useState(true);
  const [navigatingTo, setNavigatingTo] = useState<string | null>(null);
  const [viewerNotice, setViewerNotice] = useState<string | null>(null);
  const viewerNoticeTimerRef = useRef<number | null>(null);
  const hoverPrefetchTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setNavigatingTo(null);
  }, [pathname]);

  useEffect(() => {
    try {
      const savedTheme = window.localStorage.getItem('sapapa_theme');
      const nextTheme = savedTheme === 'obsidian' ? 'obsidian' : 'fresh';
      setTheme(nextTheme);
      document.documentElement.dataset.theme = nextTheme;
      const savedCompact = window.localStorage.getItem('sapapa_sidebar_compact');
      if (savedCompact === '0') setSidebarCompact(false);
    } catch {
      // ignore storage errors
    }
  }, []);

  const toggleTheme = () => {
    const next = theme === 'fresh' ? 'obsidian' : 'fresh';
    setTheme(next);
    document.documentElement.dataset.theme = next;
    try {
      window.localStorage.setItem('sapapa_theme', next);
    } catch {
      // ignore
    }
  };

  const toggleSidebarCompact = () => {
    setSidebarCompact((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem('sapapa_sidebar_compact', next ? '1' : '0');
      } catch {
        // ignore
      }
      return next;
    });
  };

  const isFresh = theme === 'fresh';

  const scheduleHoverPrefetch = (href: string) => {
    if (href === pathname) return;
    if (hoverPrefetchTimerRef.current !== null) {
      window.clearTimeout(hoverPrefetchTimerRef.current);
    }
    // Debounce 320ms agar kursor yang hanya melintas di sidebar tidak memicu storm API!
    hoverPrefetchTimerRef.current = window.setTimeout(() => {
      hoverPrefetchTimerRef.current = null;
      prefetchRouteData(href);
    }, 320);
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

  const userPerms = user?.permissions ?? [];
  const isViewer = user?.role === 'viewer';

  // Global Read-Only Guard khusus akun Viewer: cegah seluruh mutasi API & OAuth dari sisi client
  // (lapisan tambahan di atas proteksi Edge middleware.ts & requireRole backend) + tampilkan toast jelas.
  // WAJIB diletakkan SEBELUM early return `if (isPublicStandalonePage)` agar urutan React Hooks selalu konsisten!
  useEffect(() => {
    if (isPublicStandalonePage || !isViewer || typeof window === 'undefined') return;
    const origFetch = window.fetch.bind(window);
    const showNotice = (msg: string) => {
      setViewerNotice(msg);
      if (viewerNoticeTimerRef.current !== null) {
        window.clearTimeout(viewerNoticeTimerRef.current);
      }
      viewerNoticeTimerRef.current = window.setTimeout(() => {
        setViewerNotice(null);
        viewerNoticeTimerRef.current = null;
      }, 3600);
    };

    window.fetch = (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
      try {
        const rawUrl =
          typeof input === 'string'
            ? input
            : input instanceof URL
              ? input.toString()
              : input.url;
        const parsed = new URL(rawUrl, window.location.origin);
        const isSameOriginApi =
          parsed.origin === window.location.origin && parsed.pathname.startsWith('/api/');
        if (isSameOriginApi) {
          const method = (
            init?.method ||
            (typeof input !== 'string' && !(input instanceof URL) ? input.method : 'GET') ||
            'GET'
          ).toUpperCase();
          const isLogout = parsed.pathname === '/api/auth/logout';
          const isMutating = !isLogout && !['GET', 'HEAD', 'OPTIONS'].includes(method);
          const isBlockedGet =
            /^\/api\/integrations\/[^/]+\/(auth|callback)(\/|$)/.test(parsed.pathname) ||
            parsed.pathname === '/api/bot/sheets-export' ||
            (parsed.pathname === '/api/backup/google' && Boolean(parsed.searchParams.get('download')));

          if (isMutating || isBlockedGet) {
            const msg =
              'Mode Viewer (Hanya Lihat): akun ini tidak diizinkan mengubah, menambah, menghapus, atau memicu aksi.';
            showNotice(msg);
            return Promise.resolve(
              new Response(JSON.stringify({ ok: false, error: msg }), {
                status: 403,
                headers: { 'Content-Type': 'application/json' },
              })
            );
          }
        }
      } catch {
        // Fallback ke fetch asli (tetap dijaga oleh middleware.ts di server)
      }
      return origFetch(input, init);
    };

    return () => {
      window.fetch = origFetch;
      if (viewerNoticeTimerRef.current !== null) {
        window.clearTimeout(viewerNoticeTimerRef.current);
        viewerNoticeTimerRef.current = null;
      }
    };
  }, [isViewer, isPublicStandalonePage]);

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

  const canUsePerm = (perm: PermissionKey) => {
    if (user?.role === 'owner' || isViewer) return true;
    if (perm === 'users') return false;
    if (OWNER_ONLY_PERMISSION_SET.has(perm)) {
      return false;
    }
    return userPerms.includes(perm);
  };
  const enabledNavItems = NAV_ITEMS.filter(
    (item) => TENANT_CONFIG.enableKonveksi || item.href !== '/konveksi'
  );
  const visibleNav = user
    ? user.role === 'owner' || isViewer
      ? enabledNavItems
      : enabledNavItems.filter((item) => canUsePerm(item.permKey))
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
    <div className={`min-h-screen flex flex-col md:flex-row bg-transparent ${isFresh ? 'text-slate-900' : 'text-[#171615]'}`}>
      {/* Instant top loading bar saat klik pindah menu agar navigasi terasa responsif seketika */}
      {navigatingTo && navigatingTo !== pathname && (
        <div
          aria-hidden="true"
          className="fixed top-0 inset-x-0 z-[110] h-[2.5px] bg-sky-100 overflow-hidden pointer-events-none print:hidden"
        >
          <div className="h-full w-1/3 bg-sky-600 sapapa-top-loader" />
        </div>
      )}
      {/* Skip to Main Content — Web Interface Guidelines Accessibility */}
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:z-[100] focus:px-4 focus:py-2 focus:rounded-xl focus:bg-sky-600 focus:text-white focus:text-xs focus:font-semibold focus:shadow-lg"
      >
        Langsung ke konten utama
      </a>

      {/* Sidebar Desktop — Supports Fresh Airy Light (default) & Obsidian Velvet + Compact Icon-Rail (84px) / Expanded (256px) */}
      <aside
        aria-label="Navigasi utama"
        className={`hidden md:flex md:flex-col md:fixed md:inset-y-0 transition-[width] duration-200 print:hidden z-30 ${
          sidebarCompact ? 'md:w-[84px]' : 'md:w-64'
        } ${
          isFresh
            ? 'bg-white text-slate-700 border-r border-slate-200/90 shadow-[1px_0_0_rgba(15,23,42,0.02)]'
            : 'bg-[radial-gradient(ellipse_at_top_left,_rgba(255,248,236,0.07),_transparent_52%),linear-gradient(180deg,#1A1917_0%,#141311_55%,#0F0E0D_100%)] text-[#F5F3EE] border-r border-white/[0.06]'
        }`}
      >
        <div
          className={`h-14 border-b flex items-center ${
            sidebarCompact ? 'justify-center px-2' : 'justify-between px-4'
          } ${isFresh ? 'border-slate-200/80' : 'border-white/[0.07]'}`}
        >
          <Link href="/" className="flex items-center gap-2.5 min-w-0">
            <img
              src="/icon.svg"
              alt={TENANT_CONFIG.appName}
              width={34}
              height={34}
              className={`w-8 h-8 rounded-xl shrink-0 shadow-xs ${
                isFresh ? 'ring-1 ring-slate-200' : 'ring-1 ring-white/15'
              }`}
            />
            {!sidebarCompact && (
              <div className="min-w-0">
                <div className="text-[15px] tracking-tight truncate leading-tight" translate="no">
                  <span className={`font-extrabold ${isFresh ? 'text-slate-900' : 'text-white'}`}>
                    {TENANT_CONFIG.brandPrefix}
                  </span>
                  <span className={`font-bold ${isFresh ? 'text-sky-600' : 'text-emerald-400'}`}>
                    {TENANT_CONFIG.brandSuffix}
                  </span>
                </div>
                <p className={`text-[10.5px] truncate ${isFresh ? 'text-slate-400' : 'text-stone-400'}`}>
                  {TENANT_CONFIG.isCommercial ? TENANT_CONFIG.tenantName : 'Omnichannel Seller Center'}
                </p>
              </div>
            )}
          </Link>
          {!sidebarCompact && (
            <button
              type="button"
              onClick={toggleSidebarCompact}
              title="Ringkaskan sidebar (Mode Ikon)"
              aria-label="Ringkaskan sidebar"
              className={`p-1.5 rounded-lg transition-colors ${
                isFresh
                  ? 'text-slate-400 hover:text-slate-700 hover:bg-slate-100'
                  : 'text-stone-400 hover:text-white hover:bg-white/10'
              }`}
            >
              <PanelLeftClose className="w-4 h-4" />
            </button>
          )}
        </div>

        <nav
          className={`flex-1 overflow-y-auto overscroll-contain ${
            sidebarCompact ? 'px-2 py-3 space-y-1.5' : 'px-3 py-4 space-y-5'
          }`}
        >
          {sidebarCompact ? (
            visibleNav.map((item) => {
              const Icon = item.icon;
              const active = pathname === item.href;
              return (
                <Link
                  key={item.href}
                  href={item.href}
                  prefetch={false}
                  title={item.label}
                  onClick={() => {
                    if (item.href !== pathname) setNavigatingTo(item.href);
                  }}
                  onMouseEnter={() => scheduleHoverPrefetch(item.href)}
                  onMouseLeave={cancelHoverPrefetch}
                  aria-current={active ? 'page' : undefined}
                  className={`group flex flex-col items-center justify-center gap-1 px-1 py-2 rounded-xl transition-all duration-100 ${
                    isFresh
                      ? active
                        ? 'bg-sky-50 text-sky-700 font-bold ring-1 ring-sky-200/80 shadow-[0_1px_2px_rgba(2,132,199,0.08)]'
                        : 'text-slate-500 font-medium hover:bg-slate-50 hover:text-slate-900'
                      : active
                        ? 'bg-white/[0.12] text-white font-semibold ring-1 ring-white/15'
                        : 'text-stone-400 font-medium hover:bg-white/[0.06] hover:text-stone-100'
                  }`}
                >
                  <Icon
                    aria-hidden="true"
                    className={`w-[18px] h-[18px] shrink-0 transition-colors ${
                      isFresh
                        ? active
                          ? 'text-sky-600'
                          : 'text-slate-400 group-hover:text-slate-700'
                        : active
                          ? 'text-white'
                          : 'text-stone-500 group-hover:text-stone-200'
                    }`}
                  />
                  <span className="text-[10px] leading-tight text-center truncate w-full px-0.5">
                    {item.shortLabel}
                  </span>
                </Link>
              );
            })
          ) : (
            SECTION_ORDER.map((section) => {
              const items = visibleNav.filter((item) => item.section === section);
              if (items.length === 0) return null;
              return (
                <div key={section} className="space-y-1">
                  <p
                    className={`px-3 text-[10px] font-semibold uppercase tracking-[0.09em] ${
                      isFresh ? 'text-slate-400' : 'text-stone-500'
                    }`}
                  >
                    {section}
                  </p>
                  {items.map((item) => {
                    const Icon = item.icon;
                    const active = pathname === item.href;
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        prefetch={false}
                        onClick={() => {
                          if (item.href !== pathname) setNavigatingTo(item.href);
                        }}
                        onMouseEnter={() => scheduleHoverPrefetch(item.href)}
                        onMouseLeave={cancelHoverPrefetch}
                        aria-current={active ? 'page' : undefined}
                        className={`group flex items-center gap-3 px-3 py-2 rounded-xl text-[13px] transition-colors duration-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-sky-400 ${
                          isFresh
                            ? active
                              ? 'bg-sky-50 text-sky-700 font-bold border border-sky-200/80 shadow-[0_1px_2px_rgba(2,132,199,0.06)]'
                              : 'text-slate-600 font-medium hover:bg-slate-50 hover:text-slate-900 border border-transparent'
                            : active
                              ? 'bg-gradient-to-r from-white/[0.14] via-white/[0.09] to-white/[0.04] text-white font-semibold border border-white/[0.10] shadow-xs'
                              : 'text-stone-400 font-medium hover:bg-white/[0.05] hover:text-stone-100 border border-transparent'
                        }`}
                      >
                        <Icon
                          aria-hidden="true"
                          className={`w-4 h-4 shrink-0 transition-colors duration-150 ${
                            isFresh
                              ? active
                                ? 'text-sky-600'
                                : 'text-slate-400 group-hover:text-slate-700'
                              : active
                                ? 'text-stone-100'
                                : 'text-stone-500 group-hover:text-stone-200'
                          }`}
                        />
                        <span className="truncate flex-1">{item.label}</span>
                        {active && (
                          <span
                            aria-hidden="true"
                            className={`w-1.5 h-1.5 rounded-full shrink-0 ${
                              isFresh ? 'bg-sky-500' : 'bg-stone-200'
                            }`}
                          />
                        )}
                      </Link>
                    );
                  })}
                </div>
              );
            })
          )}
        </nav>

        <div
          className={`p-2.5 border-t ${
            isFresh ? 'border-slate-200/80' : 'border-white/[0.07]'
          }`}
        >
          {sidebarCompact ? (
            <div className="flex flex-col items-center gap-2">
              <button
                type="button"
                onClick={toggleSidebarCompact}
                title="Perlebar sidebar"
                aria-label="Perlebar sidebar"
                className={`p-2 rounded-xl transition-colors ${
                  isFresh
                    ? 'text-slate-500 hover:bg-slate-100 hover:text-slate-900'
                    : 'text-stone-400 hover:bg-white/10 hover:text-white'
                }`}
              >
                <PanelLeftOpen className="w-4 h-4" />
              </button>
              {user && (
                <button
                  type="button"
                  onClick={handleLogout}
                  title={`Keluar (${user.full_name})`}
                  aria-label="Keluar dari akun"
                  className={`p-2 rounded-xl transition-colors ${
                    isFresh
                      ? 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
                      : 'text-slate-400 hover:text-white hover:bg-white/10'
                  }`}
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                </button>
              )}
            </div>
          ) : (
            user && (
              <div
                className={`flex items-center justify-between gap-2 px-2.5 py-2 rounded-xl border ${
                  isFresh
                    ? 'bg-slate-50/90 border-slate-200/80'
                    : 'bg-gradient-to-r from-white/[0.06] to-white/[0.03] border-white/[0.08]'
                }`}
              >
                <div className="flex items-center gap-2.5 min-w-0">
                  <div
                    className={`w-8 h-8 rounded-lg text-xs font-bold flex items-center justify-center shrink-0 ${
                      isFresh
                        ? 'bg-sky-600 text-white shadow-xs'
                        : 'bg-gradient-to-br from-[#3A3732] to-[#1F1E1B] text-[#FAF9F6] ring-1 ring-white/15'
                    }`}
                  >
                    {initials}
                  </div>
                  <div className="min-w-0">
                    <p
                      className={`text-xs font-semibold truncate ${
                        isFresh ? 'text-slate-900' : 'text-white'
                      }`}
                    >
                      {user.full_name}
                    </p>
                    {badge && (
                      <span
                        className={`inline-block mt-0.5 px-1.5 py-0.5 rounded text-[10px] font-medium ${
                          isFresh
                            ? 'bg-sky-50 text-sky-700 border border-sky-200/70'
                            : badge.darkCls
                        }`}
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
                  className={`p-2 rounded-lg transition-colors duration-150 ${
                    isFresh
                      ? 'text-slate-400 hover:text-rose-600 hover:bg-rose-50'
                      : 'text-slate-400 hover:text-white hover:bg-white/10'
                  }`}
                >
                  <LogOut className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>
            )
          )}
        </div>
      </aside>

      {/* Header Mobile */}
      <header
        className={`md:hidden sticky top-0 z-30 px-4 py-3 flex items-center justify-between border-b print:hidden ${
          isFresh
            ? 'bg-white/97 text-slate-900 border-slate-200/90'
            : 'bg-gradient-to-r from-[#1A1917] to-[#121110] text-white border-white/[0.08]'
        }`}
      >
        <div className="flex items-center gap-2.5 min-w-0">
          <img
            src="/icon.svg"
            alt={TENANT_CONFIG.appName}
            width={32}
            height={32}
            className={`w-8 h-8 rounded-lg shrink-0 ${
              isFresh ? 'ring-1 ring-slate-200' : 'ring-1 ring-white/15'
            }`}
          />
          <div className="min-w-0">
            <span className="text-sm block leading-tight tracking-tight truncate" translate="no">
              <span className={`font-extrabold ${isFresh ? 'text-slate-900' : 'text-white'}`}>
                {TENANT_CONFIG.brandPrefix}
              </span>
              <span className={`font-bold ${isFresh ? 'text-sky-600' : 'text-emerald-400'}`}>
                {TENANT_CONFIG.brandSuffix}
              </span>
            </span>
            <span
              className={`text-[11px] block leading-tight truncate ${
                isFresh ? 'text-slate-500' : 'text-stone-400'
              }`}
            >
              {user ? `${user.full_name} (${badge?.label})` : 'Operasional Toko'}
            </span>
          </div>
        </div>
        <div className="flex items-center gap-1.5 shrink-0">
          <button
            type="button"
            onClick={toggleTheme}
            aria-label="Ganti tema tampilan"
            className={`p-2 rounded-lg border transition-colors ${
              isFresh
                ? 'bg-slate-50 text-slate-600 border-slate-200 hover:bg-slate-100'
                : 'bg-white/10 text-stone-200 border-white/10 hover:bg-white/20'
            }`}
          >
            {isFresh ? <Moon className="w-3.5 h-3.5" /> : <Sun className="w-3.5 h-3.5" />}
          </button>
          {!isViewer && (
            <button
              type="button"
              onClick={openAssistant}
              aria-label="Buka Asisten AI"
              className={`inline-flex items-center gap-1 px-2.5 py-2 rounded-lg text-xs font-semibold border transition-colors duration-150 ${
                isFresh
                  ? 'bg-sky-50 text-sky-700 border-sky-200 hover:bg-sky-100'
                  : 'bg-white/12 text-stone-100 hover:bg-white/20 border-white/10'
              }`}
            >
              <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
              AI
            </button>
          )}
          <button
            type="button"
            onClick={openGlobalSearch}
            aria-label="Buka pencarian cepat"
            className={`inline-flex items-center gap-1.5 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors duration-150 ${
              isFresh
                ? 'bg-slate-100 text-slate-700 hover:bg-slate-200'
                : 'bg-white/10 text-slate-100 hover:bg-white/20'
            }`}
          >
            <Search className="w-3.5 h-3.5" aria-hidden="true" />
          </button>
          {user && (
            <button
              type="button"
              onClick={handleLogout}
              aria-label="Keluar dari akun"
              className={`inline-flex items-center gap-1 px-2.5 py-2 rounded-lg text-xs font-medium transition-colors duration-150 ${
                isFresh
                  ? 'bg-slate-100 text-slate-600 hover:bg-rose-50 hover:text-rose-600'
                  : 'bg-white/10 text-slate-200 hover:bg-white/15'
              }`}
            >
              <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            </button>
          )}
        </div>
      </header>

      {/* Content Area + Modern Topbar */}
      <div
        className={`flex-1 flex flex-col min-w-0 transition-[padding] duration-200 print:pl-0 ${
          sidebarCompact ? 'md:pl-[84px]' : 'md:pl-64'
        }`}
      >
        <header
          className={`hidden md:flex sticky top-0 z-20 h-14 px-5 lg:px-7 items-center justify-between gap-4 border-b print:hidden ${
            isFresh
              ? 'bg-white/95 border-slate-200/90'
              : 'bg-[#FAF9F6]/97 border-[#E5E1D8]/90'
          }`}
        >
          {/* Left: Sidebar Toggle + Breadcrumb */}
          <div className="flex items-center gap-2.5 text-xs text-slate-500 min-w-0">
            <button
              type="button"
              onClick={toggleSidebarCompact}
              title={sidebarCompact ? 'Perlebar menu sidebar' : 'Ringkaskan menu sidebar'}
              aria-label={sidebarCompact ? 'Perlebar menu sidebar' : 'Ringkaskan menu sidebar'}
              className="p-1.5 rounded-lg text-slate-500 hover:text-slate-900 hover:bg-slate-100 transition-colors shrink-0"
            >
              {sidebarCompact ? (
                <PanelLeftOpen className="w-4 h-4" />
              ) : (
                <PanelLeftClose className="w-4 h-4" />
              )}
            </button>
            <div className="flex items-center gap-1.5 min-w-0">
              <span className="font-extrabold text-slate-900 shrink-0" translate="no">
                {TENANT_CONFIG.appName}
              </span>
              <ChevronRight className="w-3.5 h-3.5 text-slate-300 shrink-0" aria-hidden="true" />
              <span className="font-bold text-slate-800 truncate">
                {activeItem?.label || 'Beranda'}
              </span>
            </div>
          </div>

          {/* Center: Prominent Command Search Bar */}
          <button
            type="button"
            onClick={openGlobalSearch}
            className={`hidden lg:flex flex-1 max-w-md items-center justify-between gap-3 px-3.5 py-2 rounded-xl border text-xs transition-all duration-150 ${
              isFresh
                ? 'bg-slate-50/90 hover:bg-white border-slate-200 text-slate-500 hover:text-slate-800 hover:border-sky-300'
                : 'bg-white/80 hover:bg-white border-[#E5E1D8] text-slate-500 hover:text-slate-800'
            }`}
            title="Pencarian cepat lintas menu (Ctrl+K)"
          >
            <span className="inline-flex items-center gap-2 truncate">
              <Search className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-hidden="true" />
              <span className="truncate">Cari menu, no. pesanan, resi, atau SKU…</span>
            </span>
            <kbd
              className={`px-1.5 py-0.5 text-[10px] font-mono font-semibold border rounded shrink-0 ${
                isFresh
                  ? 'bg-white border-slate-200 text-slate-500'
                  : 'bg-[#F5F3EE] border-[#E5E1D8] text-slate-600'
              }`}
            >
              Ctrl&nbsp;K
            </kbd>
          </button>

          {/* Right: Theme Switch, AI Assistant, Live Badge & User */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={openGlobalSearch}
              className="lg:hidden inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-slate-50 hover:bg-slate-100 border border-slate-200 text-xs text-slate-600"
              title="Pencarian cepat (Ctrl+K)"
            >
              <Search className="w-3.5 h-3.5" />
            </button>
            <button
              type="button"
              onClick={toggleTheme}
              title={isFresh ? 'Ganti ke tema Obsidian Klasik' : 'Ganti ke tema Fresh Modern'}
              className={`inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl border text-[11px] font-semibold transition-colors ${
                isFresh
                  ? 'bg-slate-50 hover:bg-slate-100 border-slate-200 text-slate-700'
                  : 'bg-white/80 hover:bg-white border-[#E5E1D8] text-slate-700'
              }`}
            >
              {isFresh ? (
                <>
                  <Sun className="w-3.5 h-3.5 text-sky-500" />
                  <span className="hidden xl:inline">Fresh</span>
                </>
              ) : (
                <>
                  <Moon className="w-3.5 h-3.5 text-amber-600" />
                  <span className="hidden xl:inline">Obsidian</span>
                </>
              )}
            </button>
            {isViewer ? (
              <span
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-xl bg-sky-50 border border-sky-200 text-sky-700 text-[11px] font-bold"
                title="Akun Viewer: bisa melihat seluruh fitur tanpa izin ubah/hapus"
              >
                <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Mode Lihat Saja</span>
              </span>
            ) : (
              <button
                type="button"
                onClick={openAssistant}
                className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded-xl text-xs font-semibold shadow-xs transition-colors duration-150 ${
                  isFresh
                    ? 'bg-sky-600 hover:bg-sky-700 text-white'
                    : 'bg-gradient-to-b from-[#292724] to-[#161514] hover:from-[#33312D] hover:to-[#1E1D1B] text-[#FAF9F6]'
                }`}
                title={`Buka Asisten AI ${TENANT_CONFIG.appName}`}
              >
                <Sparkles className="w-3.5 h-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Asisten AI</span>
              </button>
            )}
            {user && badge && (
              <div
                className={`inline-flex items-center gap-2 pl-1.5 pr-2.5 py-1 rounded-full border text-[11px] font-semibold ${
                  isFresh
                    ? 'bg-slate-50 border-slate-200 text-slate-700'
                    : 'bg-white/80 border-[#E5E1D8] text-slate-700'
                }`}
                title={`${user.full_name} — ${badge.label}`}
              >
                <span
                  className={`w-5 h-5 rounded-full text-[10px] font-extrabold flex items-center justify-center ${
                    isFresh ? 'bg-sky-600 text-white' : 'bg-[#1C1B19] text-white'
                  }`}
                >
                  {initials}
                </span>
                <span className="hidden xl:inline">{badge.label}</span>
              </div>
            )}
          </div>
        </header>

        <main id="main-content" className="flex-1 pb-24 md:pb-10 print:pb-0">
          <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6">
            {isViewer && (
              <div
                role="status"
                className="mb-4 rounded-2xl border border-sky-200/90 bg-sky-50/90 px-4 py-2.5 text-xs text-sky-900 flex flex-wrap items-center justify-between gap-2 print:hidden"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-6 h-6 rounded-lg bg-sky-600 text-white flex items-center justify-center shrink-0">
                    <Eye className="w-3.5 h-3.5" aria-hidden="true" />
                  </span>
                  <p className="leading-snug">
                    <strong className="font-bold">Mode Viewer (Hanya Lihat):</strong> Anda dapat membuka dan memantau seluruh menu &amp; data, namun seluruh aksi edit, tambah, hapus, cetak/kirim, dan sinkronisasi terkunci otomatis.
                  </p>
                </div>
                <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full bg-white border border-sky-200 text-[10.5px] font-bold text-sky-700 shrink-0">
                  <Lock className="w-3 h-3" aria-hidden="true" />
                  Read-Only
                </span>
              </div>
            )}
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

      {/* Toast notifikasi Read-Only ketika akun Viewer mencoba aksi ubah/hapus/sync */}
      {viewerNotice && (
        <div
          role="alert"
          className="fixed bottom-20 md:bottom-6 right-4 z-[90] max-w-sm rounded-2xl border border-sky-200 bg-slate-900 text-white px-4 py-3 shadow-xl flex items-start gap-2.5 text-xs print:hidden"
        >
          <Lock className="w-4 h-4 text-sky-400 shrink-0 mt-0.5" aria-hidden="true" />
          <div className="min-w-0 flex-1">
            <p className="font-bold text-sky-300">Aksi Dikunci (Mode Viewer)</p>
            <p className="text-slate-200 mt-0.5 leading-relaxed">{viewerNotice}</p>
          </div>
          <button
            type="button"
            onClick={() => setViewerNotice(null)}
            aria-label="Tutup pemberitahuan"
            className="text-slate-400 hover:text-white p-0.5"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Modal Global Search (hanya di-mount & download chunk saat tombol Cari / Ctrl+K dipakai) */}
      {searchMounted && <GlobalSearchModal hideTrigger />}
      {/* Asisten AI Chatbox (lazy mounted & bebas floating pill agar tidak menutupi tombol aksi!) */}
      {!isViewer && assistantMounted && (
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
