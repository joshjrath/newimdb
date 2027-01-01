import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { findDuplicates, mergeDuplicates } from "@/lib/repo/duplicates";
import { previewMerge } from "@/lib/repo/safeMerge";

/** Titles that are in the library more than once: `certain` (shared id) or name-only suggestions. */
export const GET = ownerApi(async () => ({ groups: findDuplicates() }));

const body = z
  .object({
    /** Only these reviewed groups. Without it, only groups that share an id are merged. */
    groups: z.array(z.object({ keepId: z.number().int().positive(), removeIds: z.array(z.number().int().positive()).min(1).max(50) })).max(500).optional(),
    /** Show what merging one title into another would do, without changing anything. */
    preview: z.object({ keepId: z.number().int().positive(), removeId: z.number().int().positive() }).optional(),
  })
  .strict();

export const POST = ownerApi(async (req) => {
  const b = req.headers.get("content-type")?.includes("application/json") ? await readJson(req, body) : {};
  if (b.preview) return { preview: previewMerge(b.preview.keepId, b.preview.removeId) };
  const result = mergeDuplicates(undefined, b.groups ? { groups: b.groups } : { onlyCertain: true });
  return { result: { ...result, reports: undefined }, groups: findDuplicates() };
});
