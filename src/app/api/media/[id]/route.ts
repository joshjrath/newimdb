import { HttpError, idParams, ownerApi, readJson } from "@/lib/guard";
import { mediaPatchSchema } from "@/lib/schemas";
import { segmentsForResponse } from "@/lib/spoiler/titlePanels";
import { deleteMediaUndoable, getMediaDetail, requireMedia, updateMedia } from "@/lib/repo/media";

type Ctx = { params: Promise<{ id: string }> };

export const GET = ownerApi<Ctx>(async (req, { params }) => {
  const { id } = await idParams(params);
  requireMedia(id);
  const media = getMediaDetail(id)!;
  // Episode titles/overviews beyond your progress are omitted unless `?spoilers=1`.
  const red = segmentsForResponse(id, media.segments, req);
  return { media: { ...media, segments: red.segments }, hiddenEpisodes: red.hidden };
});

export const PATCH = ownerApi<Ctx>(async (req, { params }) => {
  const { id } = await idParams(params);
  return { media: updateMedia(id, await readJson(req, mediaPatchSchema)) };
});

export const DELETE = ownerApi<Ctx>(async (_req, { params }) => {
  const { id } = await idParams(params);
  const r = deleteMediaUndoable([id]);
  if (!r.deleted) throw new HttpError(404, "Not found.");
  return { deleted: 1, undoToken: r.undoToken };
});
