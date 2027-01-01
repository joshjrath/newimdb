import { idParams, ownerApi, readJson } from "@/lib/guard";
import { rewatchSchema } from "@/lib/schemas";
import { deleteRewatch, listRewatches, updateRewatch } from "@/lib/repo/rewatches";

type Ctx = { params: Promise<{ id: string }> };

export const PATCH = ownerApi<Ctx>(async (req, { params }) => {
  const mediaId = updateRewatch((await idParams(params)).id, await readJson(req, rewatchSchema));
  return { rewatches: listRewatches(mediaId) };
});

export const DELETE = ownerApi<Ctx>(async (_req, { params }) => {
  const { mediaId, undoToken } = deleteRewatch((await idParams(params)).id);
  return { rewatches: listRewatches(mediaId), undoToken };
});
