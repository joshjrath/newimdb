import { z } from "zod";
import { ownerApi, readJson } from "@/lib/guard";
import { listSubscriptions, revokeSubscription } from "@/lib/s4/device/push";

export const POST = ownerApi(async (req) => {
  const body = await readJson(req, z.object({ id: z.number().int().positive().optional(), endpoint: z.string().max(1000).optional() }).strict());
  revokeSubscription(body);
  return { subscriptions: listSubscriptions() };
});
