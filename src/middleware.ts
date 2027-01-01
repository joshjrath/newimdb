import { NextResponse, type NextRequest } from "next/server";
import { SESSION_COOKIE } from "./lib/session-cookie";
import { filterCookie } from "./lib/libraryFilters";

const SHELF = /^\/watch\/(movies|tv|anime|all)$/;

/** Library shelves remember their filters (see lib/libraryFilters). */
function rememberFilters(req: NextRequest): NextResponse {
  const { pathname, searchParams } = req.nextUrl;
  const m = pathname.match(SHELF);
  if (!m || req.method !== "GET" || searchParams.get("view")) return NextResponse.next();
  const name = filterCookie(m[1]);
  // Saving happens in the page (RememberFilters): prefetches pass through here too and can't be told apart.
  const saved = req.cookies.get(name)?.value;
  // _rsc is Next's own marker on in-app navigations, not a filter
  if (saved && [...searchParams.keys()].every((k) => k === "_rsc")) {
    const url = req.nextUrl.clone();
    const rsc = searchParams.get("_rsc");
    url.search = `?${saved}${rsc ? `&_rsc=${encodeURIComponent(rsc)}` : ""}`;
    return NextResponse.redirect(url);
  }
  return NextResponse.next();
}

/**
 * The ONLY public pages besides sign-in and shared lists: the Entertainment Profile when you chose
 * to share it. Exact shapes only — /u, its robots check and images, and /p/<43-char token> with its
 * images. Everything else (including /profile, /journal and every /api route) stays owner-only.
 * Access is decided server-side by the pages themselves (profile visibility, link revocation).
 */
const PUBLIC_PROFILE = /^\/(?:u(?:\/robots|\/img\/(?:avatar|banner|poster))?|p\/[A-Za-z0-9_-]{43}(?:\/img\/(?:avatar|banner|poster))?)$/;
export const isPublicProfilePath = (pathname: string) => PUBLIC_PROFILE.test(pathname);

/** /u may be indexed only when public AND you allowed indexing; anything uncertain → noindex. */
async function publicProfile(req: NextRequest): Promise<NextResponse> {
  const res = NextResponse.next();
  if (req.nextUrl.pathname !== "/u") return res;
  let index = false;
  try {
    // Ask this server itself over loopback: never the request's Host header, which a client controls.
    const r = await fetch(`http://127.0.0.1:${process.env.PORT || 3000}/u/robots`, { cache: "no-store", signal: AbortSignal.timeout(1500) });
    index = r.ok && (await r.json()).index === true;
  } catch {
    index = false;
  }
  res.headers.set("X-Robots-Tag", index ? "all" : "noindex, nofollow");
  return res;
}

/**
 * UX only: bounce visitors without a session cookie to /login early.
 * This is NOT the security boundary — every page and API handler validates the
 * session server-side against the database.
 */
export function middleware(req: NextRequest): NextResponse | Promise<NextResponse> {
  const { pathname, search } = req.nextUrl;
  if (isPublicProfilePath(pathname)) return publicProfile(req);
  if (req.cookies.get(SESSION_COOKIE)?.value) return rememberFilters(req);
  if (pathname.startsWith("/api/")) {
    return NextResponse.json({ error: "Sign in required." }, { status: 401, headers: { "Cache-Control": "no-store" } });
  }
  const url = req.nextUrl.clone();
  url.pathname = "/login";
  url.search = pathname === "/" ? "" : `?next=${encodeURIComponent(pathname + search)}`;
  return NextResponse.redirect(url);
}

export const config = {
  matcher: ["/((?!login|api/auth/login|api/health|api/share/|api/bridge/v1/|s/|manifest.webmanifest|icon.png|apple-icon.png|icons/|sw.js|offline|_next/static|_next/image|favicon.ico|robots.txt).*)"],
};
