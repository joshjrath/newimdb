import { ownerApi } from "@/lib/guard";
import { parseSeasonParam, seasonFor } from "@/lib/domain/animeSeasons";
import { imdbJobFor, imdbProgressFor } from "@/lib/repo/animeSeasons";

/** How far along a season's IMDb lookup is (`?season=winter-2027`); running: false once it's done. */
export const GET = ownerApi(async (req) => {
  const k = parseSeasonParam(new URL(req.url).searchParams.get("season")) ?? seasonFor(new Date());
  return { running: Boolean(imdbJobFor(k)), progress: imdbProgressFor(k) };
});
