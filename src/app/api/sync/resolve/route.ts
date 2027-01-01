import { ownerApi, readJson } from "@/lib/guard";
import { runAction } from "@/lib/eco/actions";
import { resolveOp, syncResolveSchema } from "@/lib/s4/device/sync";

/** Settle a sync conflict: keep the server's version, or apply yours as a new deliberate change. Atomic, repeat-safe. */
export const POST = ownerApi(async (req) => {
  const input = await readJson(req, syncResolveSchema);
  return { outcome: resolveOp(input, runAction) };
});
