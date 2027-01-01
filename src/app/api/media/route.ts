import { HttpError, ownerApi, readJson } from "@/lib/guard";
import { parseListQuery } from "@/lib/listQuery";
import { createMediaSchema } from "@/lib/schemas";
import { createMedia, findByProviderIds, listMedia } from "@/lib/repo/media";
import { getDb } from "@/lib/db";
import { noteReviewChange, reviewState } from "@/lib/s5/history/hooks";

export const GET = ownerApi(async (req) => listMedia(parseListQuery(new URL(req.url).searchParams, { pageSize: 50 })));

export const POST = ownerApi(async (req) => {
  const input = await readJson(req, createMediaSchema);
  const dup = findByProviderIds(input.type, input.metadata);
  if (dup && new URL(req.url).searchParams.get("allowDuplicate") !== "1") {
    throw new HttpError(409, "This title is already in your library.", { code: "duplicate", existingId: dup });
  }
  const media = createMedia(input);
  // Time Machine: a rating or status you set while adding a title is a real change, recorded now.
  noteReviewChange(getDb(), media.id, { rating: null, status: null, body: "", featured: false }, reviewState(getDb(), media.id), "added to library");
  return { media };
});
