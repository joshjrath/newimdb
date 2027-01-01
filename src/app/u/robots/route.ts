import { publicApi } from "@/lib/guard";
import { profileRow } from "@/lib/s5/profile/profile";

export const dynamic = "force-dynamic";

/**
 * For the middleware only: whether /u may be indexed by search engines. True only when the profile
 * is public AND you allowed indexing. Reveals nothing else.
 */
export const GET = publicApi(async () => {
  const r = profileRow();
  return { index: r?.visibility === "public" && r.allow_index === 1 };
});
