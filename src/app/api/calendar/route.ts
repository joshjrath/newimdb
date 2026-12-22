import { ownerApi } from "@/lib/guard";
import { getTimeline } from "@/lib/repo/calendar";
import { rangeDays, RELEASE_REGIONS } from "@/lib/domain/releases";

/** Upcoming movie releases: ?range=week|month|3m|6m|year&region=US */
export const GET = ownerApi(async (req) => {
  const u = new URL(req.url);
  const want = (u.searchParams.get("region") || process.env.WATCH_REGION || "US").toUpperCase();
  const region = RELEASE_REGIONS.some(([c]) => c === want) ? want : "US";
  return getTimeline(region, rangeDays(u.searchParams.get("range") ?? "3m"));
});
