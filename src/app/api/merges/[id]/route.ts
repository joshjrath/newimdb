import { z } from "zod";
import { HttpError, ownerApi, readJson } from "@/lib/guard";
import { listMergeLog, resolveConflict } from "@/lib/repo/safeMerge";

const body = z.object({ index: z.number().int().min(0).nullable(), action: z.enum(["use_other", "keep"]) }).strict();

/** Switch one conflict to the other value, or mark it (or all, index null) as reviewed. */
export const POST = ownerApi<{ params: Promise<{ id: string }> }>(async (req, ctx) => {
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id)) throw new HttpError(400, "Bad id.");
  const { index, action } = await readJson(req, body);
  try {
    resolveConflict(id, index, action);
  } catch (e) {
    throw new HttpError(409, (e as Error).message); // nothing was changed or marked resolved
  }
  return { merge: listMergeLog().find((m) => m.id === id) ?? null };
});
