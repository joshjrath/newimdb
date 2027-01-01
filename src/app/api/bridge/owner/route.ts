import { z } from "zod";
import { HttpError, ownerApi, readJson } from "@/lib/guard";
import { previewImport } from "@/lib/s4/imports/engine";
import { fetchSteamOwnedGames } from "@/lib/s4/imports/status";
import { deliverPending } from "@/lib/s4/bridge/outbox";
import { runSyntheticSync } from "@/lib/s4/bridge/mock";
import { getDb } from "@/lib/db";

/** Owner-only network operations for imports and the Bridge (same-origin, session required). */
const schema = z.discriminatedUnion("action", [
  z.object({ action: z.literal("steam.live") }).strict(),
  z.object({ action: z.literal("bridge.sync"), id: z.number().int().positive() }).strict(),
  z.object({ action: z.literal("bridge.synthetic") }).strict(),
]);

export const POST = ownerApi(async (req) => {
  const a = await readJson(req, schema);
  try {
    if (a.action === "steam.live") return { result: previewImport("steam", await fetchSteamOwnedGames(), { sourceStatus: "live", label: "Steam (live)" }) };
    if (a.action === "bridge.sync") return { result: await deliverPending(a.id, { db: getDb() }) };
    return { result: await runSyntheticSync() };
  } catch (e) {
    const s = (e as { status?: number }).status;
    if (s && s < 500) throw new HttpError(s, (e as Error).message);
    if (s === 502) throw new HttpError(502, (e as Error).message);
    throw e;
  }
});
