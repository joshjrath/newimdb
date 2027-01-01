import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { getDb } from "@/lib/db";
import { ask, ROUTABLE } from "@/lib/intel/assistant";
import { parse } from "@/lib/intel/assistant/parse";
import { routeWithLlm } from "@/lib/intel/assistant/llm";

const body = z.object({
  question: z.string().max(500),
  context: z
    .object({
      from: z.enum(["home", "title", "queue", "calendar", "insights", "together", "palette", "page"]).optional(),
      mediaId: z.number().int().positive().optional(),
      spaceId: z.number().int().positive().optional(),
    })
    .strict()
    .optional(),
});

/**
 * Ask the Assistant. Read-only: answering never writes anything. The optional external router is
 * consulted only when it's configured AND consented to, and only for questions the local parser
 * couldn't place.
 */
export const POST = ownerApi(async (req) => {
  const { question, context } = await readJson(req, body);
  const db = getDb();
  const local = parse(db, question, context ?? {});
  const route = local.kind === "unknown" ? await routeWithLlm(db, question, ROUTABLE) : null;
  return { answer: ask(question, context ?? {}, { route }, db) };
});
