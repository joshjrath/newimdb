import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { getDb } from "@/lib/db";
import { ask, ROUTABLE, type AskContext } from "@/lib/intel/assistant";
import { parse } from "@/lib/intel/assistant/parse";
import { routeWithLlm } from "@/lib/intel/assistant/llm";

const body = z.object({
  question: z.string().max(500),
  context: z
    .object({
      from: z.enum(["home", "title", "queue", "calendar", "insights", "together", "palette", "page"]).optional(),
      mediaId: z.number().int().positive().optional(),
      spaceId: z.number().int().positive().optional(),
      previous: z
        .object({
          kind: z.enum(ROUTABLE as unknown as [string, ...string[]]),
          mediaIds: z.array(z.number().int().positive()).max(10),
          types: z.array(z.enum(["movie", "tv", "anime", "game", "book", "manga", "comic"])).max(7),
          range: z.object({ from: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), to: z.string().regex(/^\d{4}-\d{2}-\d{2}$/), label: z.string().max(40) }).strict().optional(),
          budgetMin: z.number().int().min(1).max(100000).optional(),
        })
        .strict()
        .optional(),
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
  const { question, context: raw } = await readJson(req, body);
  const context = raw as AskContext | undefined;
  const db = getDb();
  const local = parse(db, question, context ?? {});
  const route = local.kind === "unknown" ? await routeWithLlm(db, question, ROUTABLE) : null;
  return { answer: ask(question, context ?? {}, { route }, db) };
});
