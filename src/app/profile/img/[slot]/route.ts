import { ownerApi } from "@/lib/guard";
import { profileImageResponse } from "@/lib/s5/profile/images";

export const dynamic = "force-dynamic";

/** Images for the owner's "as a visitor sees it" preview: the same projection, owner only. */
export const GET = ownerApi<{ params: Promise<{ slot: string }> }>(async (req, { params }) =>
  profileImageResponse("/profile", (await params).slot, new URL(req.url).searchParams.get("k")),
);
