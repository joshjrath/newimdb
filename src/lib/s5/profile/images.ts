import "server-only";
import { getPoster, readUpload, type Image } from "../../files/images";
import { projectedImage } from "./projection";

/**
 * Serve one profile image. Only the current avatar/banner, or artwork of something shown on the
 * profile right now, resolves — never an arbitrary upload (journal attachments, custom posters of
 * titles that aren't shown). Never cached (a revoked link or a removed image stops at once).
 */
export async function profileImageResponse(base: string, slot: string, key: string | null): Promise<Response> {
  const src = ["avatar", "banner", "poster"].includes(slot) ? projectedImage(base, slot, key && /^[0-9a-f]{20}$/.test(key) ? key : null) : null;
  let img: Image | null = null;
  if (src?.startsWith("/api/uploads/")) img = await readUpload(src.slice("/api/uploads/".length));
  else if (src) img = await getPoster(src);
  if (!img) return notFound();
  return new Response(new Uint8Array(img.data), {
    headers: { "Content-Type": img.mime, "Cache-Control": "private, no-store", "X-Content-Type-Options": "nosniff", "X-Robots-Tag": "noindex, nofollow, noimageindex" },
  });
}

export const notFound = (status: 404 | 410 = 404) =>
  new Response(status === 410 ? "This link was revoked." : "Not found.", { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "private, no-store", "X-Robots-Tag": "noindex, nofollow" } });
