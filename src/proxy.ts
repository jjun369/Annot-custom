import { NextRequest, NextResponse } from 'next/server';

export function proxy(request: NextRequest) {
  const expectedToken = process.env.PAGEDOCK_DESKTOP_TOKEN;
  if (!expectedToken) return NextResponse.next();

  const providedToken = request.headers.get('x-pagedock-desktop-token');
  if (providedToken === expectedToken) return NextResponse.next();
  const origin = process.env.PAGEDOCK_TAURI_ORIGIN;
  if (origin && request.headers.get('host') === new URL(origin).host
    && request.cookies.get('pagedock_tauri')?.value === expectedToken) {
    const site = request.headers.get('sec-fetch-site');
    const source = request.headers.get('origin');
    const safeMethod = request.method === 'GET' || request.method === 'HEAD';
    if ((!site || site === 'same-origin' || site === 'none')
      && (source === origin || source === null && safeMethod)) return NextResponse.next();
  }

  return new NextResponse('PageDock desktop access only', { status: 403 });
}

export const config = {
  matcher: ['/((?!_next/static|_next/image|favicon.ico|pagedock-mark.svg).*)'],
};
