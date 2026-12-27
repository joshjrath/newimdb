import { ownerApi } from "@/lib/guard";
import { parseSeasonParam, seasonFor } from "@/lib/domain/animeSeasons";
import { getAnimeSeason } from "@/lib/repo/animeSeasons";

/** One anime season (`?season=winter-2027`), matched against your list. */
export const GET = ownerApi(async (req) => {
  const k = parseSeasonParam(new URL(req.url).searchParams.get("season")) ?? seasonFor(new Date());
  return getAnimeSeason(k);
});
