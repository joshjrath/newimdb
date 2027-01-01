import { publicApi } from "@/lib/guard";
import { tokenAccess } from "@/lib/s5/profile/profile";
import { notFound, profileImageResponse } from "@/lib/s5/profile/images";

export const dynamic = "force-dynamic";

/** Images of an unlisted profile link. A revoked link answers 410 at once. */
export const GET = publicApi<{ params: Promise<{ token: string; slot: string }> }>(async (req, { params }) => {
  const { token, slot } = await params;
  const a = tokenAccess(token);
  if (!a.ok) return notFound(a.status);
  return profileImageResponse(`/p/${token}`, slot, new URL(req.url).searchParams.get("k"));
});
