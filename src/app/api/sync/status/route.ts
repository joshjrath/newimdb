import { ownerApi, readJson } from "@/lib/guard";
import { receiptStatus, syncStatusSchema } from "@/lib/s4/device/sync";

/** The recorded outcome of ops this device is still holding (conflicts, rejections). Applies nothing. */
export const POST = ownerApi(async (req) => {
  const { opIds } = await readJson(req, syncStatusSchema);
  return { outcomes: receiptStatus(opIds) };
});
