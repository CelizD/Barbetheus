import { NextResponse, type NextRequest } from 'next/server';
import { isMvpRouteAvailable, resolveProductProfile } from '@/shared/feature-flags/product-profile';

export function middleware(request: NextRequest) {
  const profile = resolveProductProfile(process.env.BARBETHEUS_PRODUCT_PROFILE);
  const path = request.nextUrl.pathname;

  if (profile !== 'mvp' || isMvpRouteAvailable(path, request.method)) {
    return NextResponse.next();
  }

  const headers = { 'Cache-Control': 'no-store' };
  if (path === '/api/v1' || path.startsWith('/api/v1/')) {
    const candidate = request.headers.get('x-request-id');
    const requestId =
      candidate && /^[a-zA-Z0-9._-]{8,128}$/.test(candidate) ? candidate : crypto.randomUUID();
    const english = request.headers.get('accept-language')?.toLowerCase().startsWith('en');
    return NextResponse.json(
      {
        error: {
          code: 'NOT_FOUND',
          message: english
            ? 'Not available in this product version.'
            : 'No disponible en esta versión.',
          details: [],
          requestId,
        },
      },
      { status: 404, headers: { ...headers, 'X-Request-Id': requestId } },
    );
  }
  return new NextResponse('No disponible en esta versión de BARBETHEUS.', {
    status: 404,
    headers,
  });
}

export const config = {
  matcher: [
    '/api/v1/:path*',
    '/onboarding/:path*',
    '/marketplace/:path*',
    '/kiosk/:path*',
    '/tv/:path*',
    '/book/:path*',
    '/billing/:path*',
  ],
};
