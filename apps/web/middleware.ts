import { NextResponse, type NextRequest } from "next/server";

const COOKIE = "clipsey_session";

function authConfigured() {
  return Boolean(
    (process.env.CLIPSEY_AUTH_SECRET || process.env.AUTH_SECRET) && process.env.CLIPSEY_USERS,
  );
}

function hasSession(request: NextRequest) {
  return Boolean(request.cookies.get(COOKIE)?.value);
}

export function middleware(request: NextRequest) {
  // Auth optional in local/dev until CLIPSEY_USERS is set
  if (!authConfigured()) {
    return NextResponse.next();
  }

  const { pathname } = request.nextUrl;

  // Public static assets (login / SketchArt brand PNGs must load without a session)
  if (
    pathname.startsWith("/brand/") ||
    /\.(?:png|jpe?g|gif|webp|svg|ico|css|js|map|txt|woff2?)$/i.test(pathname)
  ) {
    return NextResponse.next();
  }

  const publicPaths = ["/login", "/api/auth/login", "/api/auth/logout"];
  if (publicPaths.some((p) => pathname === p || pathname.startsWith(`${p}/`))) {
    if (pathname === "/login" && hasSession(request)) {
      return NextResponse.redirect(new URL("/", request.url));
    }
    return NextResponse.next();
  }

  // Cron cadence (GitHub Actions / external scheduler) uses CRON_SECRET, not cookie.
  if (pathname.startsWith("/api/cron/")) {
    const expected = process.env.CRON_SECRET?.trim();
    const header = request.headers.get("authorization") ?? "";
    const bearer = header.toLowerCase().startsWith("bearer ")
      ? header.slice(7).trim()
      : "";
    const alt = request.headers.get("x-cron-secret")?.trim() ?? "";
    if (expected && (bearer === expected || alt === expected)) {
      return NextResponse.next();
    }
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  // Worker callbacks can use shared secret instead of cookie
  if (pathname.startsWith("/api/internal/")) {
    const key = request.headers.get("x-clipsey-worker-key");
    if (key && key === process.env.WORKER_SHARED_SECRET) {
      return NextResponse.next();
    }
  }

  if (!hasSession(request)) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
    }
    const login = new URL("/login", request.url);
    login.searchParams.set("next", pathname);
    return NextResponse.redirect(login);
  }

  return NextResponse.next();
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|brand/|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
