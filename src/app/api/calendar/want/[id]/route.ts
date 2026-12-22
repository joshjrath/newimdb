import { z } from "zod";
import { idParams, ownerApi, readJson } from "@/lib/guard";
import { removeAnticipation, setAnticipation, skipAnticipation } from "@/lib/repo/calendar";

type Ctx = { params: Promise<{ id: string }> };
const patch = z
  .object({
    plannedIn: z.enum(["theater", "streaming"]).nullable().optional(),
    priority: z.number().int().min(0).max(2).optional(),
    note: z.string().max(2000).optional(),
    people: z.array(z.number().int().positive()).max(50).optional(),
    skipped: z.boolean().optional(),
  })
  .strict();

export const PATCH = ownerApi<Ctx>(async (req, { params }) => {
  const { id } = await idParams(params);
  const { skipped, ...rest } = await readJson(req, patch);
  if (Object.keys(rest).length) setAnticipation(id, rest);
  if (skipped !== undefined) skipAnticipation(id, skipped);
  return { ok: true };
});

export const DELETE = ownerApi<Ctx>(async (_req, { params }) => {
  removeAnticipation((await idParams(params)).id);
  return { ok: true };
});
