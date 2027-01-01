import { idParams, ownerApi, readJson } from "@/lib/guard";
import { assessmentSchema } from "@/lib/schemas";
import { setAssessment } from "@/lib/repo/media";
import { redactEpisode, revealRequested } from "@/lib/spoiler/titlePanels";

type Ctx = { params: Promise<{ id: string; episodeId: string }> };

/**
 * Returns only the updated episode; the client already holds the rest of the show. Its title and
 * overview are omitted when the spoiler rule withholds them (`withheld: true`; e.g. you just marked
 * an episode beyond your progress unwatched), unless `?spoilers=1` explicitly asks to reveal.
 */
export const PATCH = ownerApi<Ctx>(async (req, { params }) => {
  const { id, episodeId } = await idParams(params);
  const episode = setAssessment(id, episodeId, await readJson(req, assessmentSchema));
  if (revealRequested(req)) return { episode, withheld: false };
  return redactEpisode(id, episode);
});
