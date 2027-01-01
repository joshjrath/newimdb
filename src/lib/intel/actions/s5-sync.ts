import { z } from "zod";
import { def, type Def } from "../../eco/actionKit";
import { listReceipts, receiptStatus, receiptSummary, resolveOp } from "../../s4/device/sync";

/** "server"/"acknowledge" never run an action (and importing the action table here would be circular). */
const noRun = () => {
  throw new Error("Applying a queued change needs the device: use POST /api/sync/resolve.");
};
const opId = z.string().regex(/^[A-Za-z0-9_-]{8,80}$/);

/**
 * Sprint 05 actions: sync area. The server's record of offline changes (receipts with their real
 * outcomes) and settling what's still open from any signed-in browser. "Apply mine" needs the
 * queued op itself, which only the device holds, so it goes through POST /api/sync/resolve.
 */
export const ACTIONS_S5_SYNC: Record<string, Def<z.ZodTypeAny>> = {
  "sync.receipts": def(z.object({ filter: z.enum(["open", "all"]).optional(), limit: z.number().int().min(1).max(500).optional() }).strict(), (a) => ({ receipts: listReceipts(a), summary: receiptSummary() })),
  "sync.status": def(z.object({ opIds: z.array(opId).min(1).max(200) }).strict(), (a) => ({ outcomes: receiptStatus(a.opIds) })),
  "sync.resolve": def(z.object({ opId, choice: z.enum(["server", "acknowledge"]) }).strict(), (a) => resolveOp(a, noRun)),
};
