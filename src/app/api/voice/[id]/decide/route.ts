import { z } from "zod";
import { intParam, ownerApi, readJson } from "@/lib/guard";
import { approveAllEligible, decide } from "@/lib/voice/notes";

export const dynamic = "force-dynamic";
type Ctx = { params: Promise<{ id: string }> };

const half = z.number().min(0.5).max(5);
const sections = z.object({ summary: z.array(z.string().max(2000)).max(40), strengths: z.array(z.string().max(2000)).max(40), weaknesses: z.array(z.string().max(2000)).max(40), aspects: z.record(z.string(), z.array(z.string().max(2000)).max(40)) });
const body = z.union([
  z.object({ all: z.literal(true) }),
  z.object({
    suggestion: z.string().max(20),
    action: z.enum(["apply", "dismiss"]),
    edits: z.object({ stars: half.optional(), scores: z.record(z.string(), half.nullable()).optional(), comments: z.record(z.string(), z.string().max(500)).optional(), sections: sections.optional(), text: z.string().max(20_000).optional(), mediaId: z.number().int().positive().optional() }).default({}),
  }),
]);

/** Approve or dismiss one suggestion, or `{ all: true }` to approve every eligible one. */
export const POST = ownerApi<Ctx>(async (req, { params }) => {
  const id = intParam((await params).id);
  const b = await readJson(req, body);
  if ("all" in b) return approveAllEligible(id);
  return decide(id, b.suggestion, b.action, b.edits);
});
