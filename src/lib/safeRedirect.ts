/**
 * Where to send someone after signing in. Only a path on this site is allowed: it must start
 * with a single "/", contain no backslash or control characters (browsers treat "/\\evil.com"
 * as another site), and still resolve to this origin. Anything else falls back to home.
 */
export function safeNextPath(next: string | null | undefined, fallback = "/"): string {
  if (!next || typeof next !== "string" || next.length > 2000) return fallback;
  if (!next.startsWith("/") || next.startsWith("//") || /[\\\u0000-\u001f\u007f]/.test(next)) return fallback;
  try {
    const base = "http://same.origin";
    const u = new URL(next, base);
    if (u.origin !== base) return fallback;
    return u.pathname + u.search + u.hash;
  } catch {
    return fallback;
  }
}
