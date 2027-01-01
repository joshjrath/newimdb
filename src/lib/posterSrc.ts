/** Where the browser loads a poster from: uploads directly, anything else through the private proxy. */
export function posterSrc(url: string | null | undefined): string | null {
  if (!url) return null;
  return url.startsWith("/api/uploads/") ? url : `/api/poster?src=${encodeURIComponent(url)}`;
}
