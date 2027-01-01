import { publicApi } from "@/lib/guard";
import { publicAccess } from "@/lib/s5/profile/profile";
import { notFound, profileImageResponse } from "@/lib/s5/profile/images";

export const dynamic = "force-dynamic";

/** Images of the public profile (/u). Only while the profile is public; only projected images. */
export const GET = publicApi<{ params: Promise<{ slot: string }> }>(async (req, { params }) => {
  const a = publicAccess();
  if (!a.ok) return notFound(a.status);
  return profileImageResponse("/u", (await params).slot, new URL(req.url).searchParams.get("k"));
});
