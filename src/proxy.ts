import { NextResponse, type NextRequest } from 'next/server';
import { isWorkspacePath, retiredWorkspaceTarget } from '@/lib/app-routes';

// Unknown pages must reach 404 before the dashboard's authentication layout.
export function proxy(request: NextRequest) {
  const pathname = request.nextUrl.pathname;
  const replacement = retiredWorkspaceTarget(pathname);
  if (replacement)
    return NextResponse.redirect(new URL(replacement, request.url));
  if (
    pathname === '/login' ||
    pathname === '/_not-found' ||
    pathname.startsWith('/s/') ||
    isWorkspacePath(pathname.split('/').filter(Boolean))
  ) {
    return NextResponse.next();
  }
  return NextResponse.rewrite(new URL('/_not-found', request.url), {
    status: 404,
  });
}

export const config = {
  matcher: ['/((?!api(?:/|$)|_next(?:/|$)|.*\\.[^/]+$).*)'],
};
