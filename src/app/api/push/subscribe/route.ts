import { z } from "zod";
import { HttpError, ownerApi, readJson } from "@/lib/guard";
import { listSubscriptions, saveSubscription } from "@/lib/s4/device/push";

export const POST = ownerApi(async (req) => {
  const body = await readJson(req, z.object({ endpoint: z.string().max(1000), keys: z.object({ p256dh: z.string().max(200), auth: z.string().max(100) }).strict(), label: z.string().max(60).optional(), expirationTime: z.number().nullable().optional() }).strict());
  try {
    saveSubscription(body);
  } catch (e) {
    const s = (e as { status?: number }).status;
    if (s) throw new HttpError(s, (e as Error).message);
    throw e;
  }
  return { subscriptions: listSubscriptions() };
});
