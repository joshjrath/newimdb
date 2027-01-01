import { ownerApi } from "@/lib/guard";
import { search, SEARCH_KINDS, type SearchKind } from "@/lib/s4/search";

/**
 * Global search (owner only, never cached). `?q=` free text (treated as words, not query syntax),
 * `?kinds=media,character` to filter, `?limit=`. Spoiler and permission checks run on the server.
 */
export const GET = ownerApi(async (req) => {
  const u = new URL(req.url);
  const q = (u.searchParams.get("q") ?? "").slice(0, 200);
  const kinds = (u.searchParams.get("kinds") ?? "").split(",").filter((k): k is SearchKind => (SEARCH_KINDS as readonly string[]).includes(k));
  const limit = Math.min(Math.max(Number(u.searchParams.get("limit")) || 40, 1), 100);
  return search(q, { kinds, limit });
});
