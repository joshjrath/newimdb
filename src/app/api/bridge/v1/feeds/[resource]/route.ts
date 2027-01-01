import { handleFeed } from "@/lib/s4/bridge/http";

export const dynamic = "force-dynamic";
/** Ecosystem Bridge (provisional v0.1): read-only feed for a connected app (bearer token + scope). */
export async function GET(req: Request, ctx: { params: Promise<{ resource: string }> }) {
  return handleFeed(req, (await ctx.params).resource);
}
