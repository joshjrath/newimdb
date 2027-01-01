import { idParams, ownerApi, readJson } from "@/lib/guard";
import { structureSchema } from "@/lib/schemas";
import { saveStructure } from "@/lib/repo/media";
import { segmentsForResponse } from "@/lib/spoiler/titlePanels";

type Ctx = { params: Promise<{ id: string }> };

/**
 * Save seasons/cours/specials. The response carries the new structure with the same spoiler
 * redaction as the title page (episode titles/overviews beyond your progress are omitted, with a
 * count), unless the editor explicitly asks with `?spoilers=1`.
 */
export const PUT = ownerApi<Ctx>(async (req, { params }) => {
  const { id } = await idParams(params);
  const r = saveStructure(id, await readJson(req, structureSchema));
  const red = segmentsForResponse(id, r.segments, req);
  return { ...r, segments: red.segments, hiddenEpisodes: red.hidden };
});
