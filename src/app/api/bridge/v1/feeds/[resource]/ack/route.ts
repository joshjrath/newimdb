import { handleFeedAck } from "@/lib/s4/bridge/http";

export const dynamic = "force-dynamic";
/** Ecosystem Bridge (provisional v0.1, Sprint 05 feature "feed-checkpoint-ack"): the counterpart confirms a durable checkpoint (signed). */
export async function POST(req: Request, ctx: { params: Promise<{ resource: string }> }) {
  return handleFeedAck(req, (await ctx.params).resource);
}
