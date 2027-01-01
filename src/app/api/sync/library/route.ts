import { HttpError, ownerApi } from "@/lib/guard";
import { offlineLibrary } from "@/lib/s4/device/sync";

/** The minimal offline copy of titles you explicitly chose to keep on this device. */
export const GET = ownerApi(async (req) => {
  const raw = new URL(req.url).searchParams.get("ids") ?? "";
  const ids = raw.split(",").filter(Boolean).map(Number);
  if (!ids.length || ids.length > 200 || ids.some((n) => !Number.isInteger(n) || n <= 0)) throw new HttpError(400, "Give up to 200 title ids.");
  return { items: offlineLibrary(ids) };
});
