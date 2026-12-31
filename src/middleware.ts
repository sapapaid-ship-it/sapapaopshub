import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, verifySessionToken } from '@/lib/session-edge';
import { getSubscriptionStatus, TENANT_CONFIG } from '@/lib/tenant-config';

const PUBLIC_PATHS = [
  '/login',
  '/company',
  '/privacy',
  '/terms',
  '/api/auth',
  '/api/bot',
  '/api/cron',
  '/api/webhooks',
  '/api/health',
  '/manifest.json',
  '/icon.svg',
  '/icon-192.png',
  '/icon-512.png',
  '/logo-horizontal.png',
  '/logo-horizontal-dark.png',
  '/logo-horizontal.svg',
  '/logo-primary-light.png',
  '/logo-primary-dark.png',
];

export async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;

  // Izinkan static files, login, auth APIs, dan Bot APIs (yang pakai x-api-key)
  if (
    pathname.startsWith('/_next') ||
    pathname === '/favicon.ico' ||
    PUBLIC_PATHS.some((p) => pathname === p || pathname.startsWith(`${p}/`))
  ) {
    return NextResponse.next();
  }

  const token = req.cookies.get(SESSION_COOKIE_NAME)?.value;
  const user = await verifySessionToken(token);

  if (!user) {
    if (pathname.startsWith('/api/')) {
      return NextResponse.json(
        { ok: false, error: 'Unauthorized: Silakan login terlebih dahulu.' },
        { status: 401 }
      );
    }
    if (pathname === '/' && TENANT_CONFIG.showCompanyLanding) {
      const companyUrl = req.nextUrl.clone();
      companyUrl.pathname = '/company';
      return NextResponse.redirect(companyUrl);
    }
    const loginUrl = req.nextUrl.clone();
    loginUrl.pathname = '/login';
    return NextResponse.redirect(loginUrl);
  }

  // Subscription Expiry Guard (aktif hanya bila SUBSCRIPTION_EXPIRES_AT diatur dan melewati masa tenggang):
  // Pengguna tetap bebas melihat & export seluruh data sendiri (GET), namun aksi tulis (POST/PUT/PATCH/DELETE) dikunci.
  if (
    pathname.startsWith('/api/') &&
    req.method !== 'GET' &&
    req.method !== 'HEAD' &&
    req.method !== 'OPTIONS'
  ) {
    const sub = getSubscriptionStatus();
    if (sub.is_write_locked) {
      return NextResponse.json(
        {
          ok: false,
          code: 'SUBSCRIPTION_EXPIRED',
          error: `Masa aktif langganan berakhir pada ${sub.expires_at}. Data Anda tetap aman & dapat dilihat/diexport. Hubungi admin untuk perpanjangan akses penuh.`,
        },
        { status: 402 }
      );
    }
  }

  // Akun khusus Viewer (Hanya Lihat / Read-Only):
  // 1) BLOKIR TOTAL semua method write/mutate (POST/PUT/PATCH/DELETE)
  // 2) BLOKIR juga endpoint GET yang memicu OAuth/mutasi/unduh dump database penuh
  if (user.role === 'viewer' && pathname.startsWith('/api/')) {
    const isMutatingMethod =
      req.method !== 'GET' && req.method !== 'HEAD' && req.method !== 'OPTIONS';
    const isBlockedViewerGet =
      /^\/api\/integrations\/[^/]+\/(auth|callback)(\/|$)/.test(pathname) ||
      pathname === '/api/bot/sheets-export' ||
      (pathname === '/api/backup/google' && Boolean(req.nextUrl.searchParams.get('download')));
    if (isMutatingMethod || isBlockedViewerGet) {
      return NextResponse.json(
        {
          ok: false,
          error:
            'Forbidden: Akun Viewer bersifat Hanya Lihat (Read-Only) dan tidak diizinkan mengubah, menghapus, atau memicu aksi.',
        },
        { status: 403 }
      );
    }
  }

  // Pembatasan akses halaman & API sekarang dikontrol dinamis oleh app_roles (RBAC)
  // melalui AppShell (UI guard) dan requirePermission/requireRole di masing-masing API route.
  return NextResponse.next();
}

export const config = {
  matcher: [
    '/((?!_next/static|_next/image|favicon.ico|manifest.json|icon.svg|icon-192.png|icon-512.png|logo-horizontal.png|logo-horizontal-dark.png|logo-horizontal.svg|logo-primary-light.png|logo-primary-dark.png).*)',
  ],
};
