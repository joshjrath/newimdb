import { z } from "zod";
import { idParams, ownerApi, readJson } from "@/lib/guard";
import { setWatchDefault } from "@/lib/repo/media";

type Ctx = { params: Promise<{ id: string }> };
const body = z.object({ watchDefault: z.enum(["together", "alone"]) }).strict();

/** Usually watched together, or usually on your own (episodes you've marked keep their mark). */
export const PATCH = ownerApi<Ctx>(async (req, { params }) => {
  const { id } = await idParams(params);
  const { watchDefault } = await readJson(req, body);
  setWatchDefault(id, watchDefault);
  return { watchDefault };
});
