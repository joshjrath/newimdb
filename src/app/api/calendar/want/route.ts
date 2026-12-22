import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { anticipationStats, listAnticipated, mineFor, setAnticipation } from "@/lib/repo/calendar";
import { createMedia, findByProviderIds } from "@/lib/repo/media";
import { addToList } from "@/lib/repo/lists";
import { tmdbMovie } from "@/lib/providers/tmdb";
import type { ProviderDetails } from "@/lib/providers/types";

const day = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
const url = z.string().url().max(2000).nullable().optional();
const wantSchema = z
  .object({
    plannedIn: z.enum(["theater", "streaming"]).nullable().optional(),
    priority: z.number().int().min(0).max(2).optional(),
    note: z.string().max(2000).optional(),
    people: z.array(z.number().int().positive()).max(50).optional(),
  })
  .strict();
const body = wantSchema
  .extend({
    tmdbId: z.number().int().positive(),
    title: z.string().trim().min(1).max(300),
    posterUrl: url,
    backdropUrl: url,
    overview: z.string().max(5000).nullable().optional(),
    genres: z.array(z.string().max(60)).max(30).optional(),
    releaseDate: day.nullable().optional(),
    digitalDate: day.nullable().optional(),
    listIds: z.array(z.number().int().positive()).max(50).optional(),
  })
  .strict();

/** Your want-to-watch list and how it's gone. */
export const GET = ownerApi(async () => ({ items: listAnticipated(), stats: anticipationStats() }));

/** Want to see a release: adds it to your library (Plan to watch) if needed, with who you'll go with. */
export const POST = ownerApi(async (req) => {
  const b = await readJson(req, body);
  let mediaId = findByProviderIds("movie", { tmdbId: b.tmdbId });
  if (!mediaId) {
    let d: ProviderDetails | null = null;
    try {
      d = await tmdbMovie(String(b.tmdbId));
    } catch {
      d = null; // offline or no key: what the calendar already knows is enough
    }
    mediaId = createMedia(
      {
        type: "movie",
        metadata: d?.metadata ?? {
          title: b.title,
          year: b.releaseDate ? Number(b.releaseDate.slice(0, 4)) : null,
          releaseDate: b.releaseDate ?? null,
          overview: b.overview ?? null,
          posterUrl: b.posterUrl ?? null,
          backdropUrl: b.backdropUrl ?? null,
          genres: b.genres ?? [],
          tmdbId: b.tmdbId,
        },
        review: { status: "plan", visibility: "private" },
        segments: [],
      },
      { source: "manual" },
    ).id;
  }
  setAnticipation(mediaId, b);
  if (b.listIds?.length) for (const l of b.listIds) addToList(l, [mediaId]);
  return { mine: mineFor([b.tmdbId])[b.tmdbId] };
});
