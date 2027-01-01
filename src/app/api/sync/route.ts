import { ownerApi, readJson } from "@/lib/guard";
import { runAction } from "@/lib/eco/actions";
import { applyBatch, syncBatchSchema } from "@/lib/s4/device/sync";

/** Replay Quick Capture made offline. Idempotent per opId; conflicts are returned, never overwritten. */
export const POST = ownerApi(async (req) => {
  const { ops } = await readJson(req, syncBatchSchema);
  return { outcomes: applyBatch(ops, runAction) };
});
