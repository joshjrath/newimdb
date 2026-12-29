import { HttpError, idParams, ownerApi } from "@/lib/guard";
import { addSeasonAnime } from "@/lib/repo/animeSeasons";
import { getCatalog } from "@/lib/repo/catalog";

type Ctx = { params: Promise<{ id: string }> };

/** Add a catalogue title as Plan to watch. A next part of a series you have goes into that series. */
export const POST = ownerApi<Ctx>(async (req, { params }) => {
  const { id } = await idParams(params);
  const e = getCatalog(id);
  if (!e) throw new HttpError(404, "Not in the catalogue.");
  const into = Number(new URL(req.url).searchParams.get("into")) || null;
  return addSeasonAnime({
    anilistId: e.anilistId,
    malId: e.malId,
    title: e.title,
    romaji: e.romaji,
    native: e.native,
    coverUrl: e.cover,
    description: e.description,
    genres: e.genres,
    startDate: e.year ? `${e.year}` : null,
    episodes: e.episodes,
    format: e.format,
    intoMediaId: into,
  });
});
