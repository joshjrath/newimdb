import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { addFromCatalog } from "@/lib/repo/eco/catalogAdd";

const hit = z.object({
  provider: z.string().max(40), providerId: z.string().max(80), kind: z.enum(["game", "book", "manga", "comic"]), title: z.string().min(1).max(300), subtitle: z.string().max(300).nullable(),
  year: z.number().int().nullable(), posterUrl: z.string().max(2000).nullable(), creators: z.array(z.object({ name: z.string().max(200), role: z.string().max(40) })).max(20), overview: z.string().max(5000).nullable(),
  genres: z.array(z.string().max(60)).max(30), platforms: z.array(z.string().max(40)).max(30), pageCount: z.number().int().nullable(), totalChapters: z.number().int().nullable(), totalVolumes: z.number().int().nullable(),
  publicationStatus: z.string().max(20).nullable(), externalUrl: z.string().max(2000).nullable(), origin: z.enum(["live", "cache", "fixture"]),
});

export const POST = ownerApi(async (req) => {
  const b = await readJson(req, z.object({ hit, status: z.enum(["plan", "watching", "completed"]).optional() }));
  return addFromCatalog(b.hit, { status: b.status });
});
