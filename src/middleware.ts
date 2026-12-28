import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, verifySessionToken } from '@/lib/session-edge';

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
    if (pathname === '/') {
      const companyUrl = req.nextUrl.clone();
      companyUrl.pathname = '/company';
      return NextResponse.redirect(companyUrl);
    }
    const loginUrl = req.nextUrl.clone();
    loginUrl.pathname = '/login';
    return NextResponse.redirect(loginUrl);
  }

  // Akun khusus Viewer (Read-Only AI Agent): BLOKIR TOTAL semua method write/mutate (POST/PUT/PATCH/DELETE)!
  if (
    user.role === 'viewer' &&
    pathname.startsWith('/api/') &&
    req.method !== 'GET' &&
    req.method !== 'HEAD' &&
    req.method !== 'OPTIONS'
  ) {
    return NextResponse.json(
      {
        ok: false,
        error: 'Forbidden: Akun Viewer bersifat Read-Only dan tidak diizinkan mengubah atau menghapus data.',
      },
      { status: 403 }
    );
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
