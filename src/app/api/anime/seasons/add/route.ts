import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { addSeasonAnime } from "@/lib/repo/animeSeasons";

const body = z
  .object({
    anilistId: z.number().int().positive(),
    malId: z.number().int().positive().nullable().optional(),
    title: z.string().trim().min(1).max(300),
    coverUrl: z.string().url().max(2000).nullable().optional(),
    description: z.string().max(10000).nullable().optional(),
    genres: z.array(z.string().max(60)).max(40).optional(),
    startDate: z.string().max(10).nullable().optional(),
    episodes: z.number().int().min(0).max(5000).nullable().optional(),
    format: z.string().max(20).nullable().optional(),
    /** Fold the new cour into this series you already have. */
    intoMediaId: z.number().int().positive().nullable().optional(),
    romaji: z.string().max(300).nullable().optional(),
    native: z.string().max(300).nullable().optional(),
    spinoff: z.boolean().optional(),
  })
  .strict();

/** Add a seasonal anime to your list (Plan to watch), or a new cour to a series you have. */
export const POST = ownerApi(async (req) => addSeasonAnime(await readJson(req, body)));
