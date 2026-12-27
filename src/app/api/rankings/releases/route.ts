import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { getReleaseRanking, setReleaseOrder } from "@/lib/repo/releaseRanking";

const yearSchema = z.coerce.number().int().min(1870).max(2200);
const body = z.object({ year: yearSchema, order: z.array(z.number().int().positive()).max(5000) }).strict();

/** The movies released in a year, ranked by your rating. */
export const GET = ownerApi(async (req) => ({ ranking: getReleaseRanking(yearSchema.parse(new URL(req.url).searchParams.get("year") ?? new Date().getUTCFullYear())) }));

/** Your order for movies tied on rating that year (the whole ranked list, best first). */
export const PUT = ownerApi(async (req) => {
  const b = await readJson(req, body);
  setReleaseOrder(b.year, b.order);
  return { ranking: getReleaseRanking(b.year) };
});
