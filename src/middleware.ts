import { NextRequest, NextResponse } from 'next/server';
import { SESSION_COOKIE_NAME, verifySessionToken } from '@/lib/session-edge';

const PUBLIC_PATHS = ['/login', '/api/auth', '/api/bot'];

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
    const loginUrl = req.nextUrl.clone();
    loginUrl.pathname = '/login';
    return NextResponse.redirect(loginUrl);
  }

  // Pembatasan akses halaman berdasarkan role
  if (!pathname.startsWith('/api/')) {
    if (user.role === 'admin_gudang') {
      if (
        pathname.startsWith('/biaya') ||
        pathname.startsWith('/users') ||
        pathname.startsWith('/produk') ||
        pathname.startsWith('/operasional') ||
        pathname.startsWith('/keuangan')
      ) {
        return NextResponse.redirect(new URL('/', req.url));
      }
    }

    if (user.role === 'admin_cs') {
      if (
        pathname.startsWith('/biaya') ||
        pathname.startsWith('/users') ||
        pathname.startsWith('/upload') ||
        pathname.startsWith('/produk') ||
        pathname.startsWith('/keuangan')
      ) {
        return NextResponse.redirect(new URL('/', req.url));
      }
    }
  }

  return NextResponse.next();
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'],
};
