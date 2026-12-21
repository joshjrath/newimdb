import { idParams, ownerApi, readJson } from "@/lib/guard";
import { rewatchSchema } from "@/lib/schemas";
import { addRewatch, listRewatches } from "@/lib/repo/rewatches";

type Ctx = { params: Promise<{ id: string }> };

export const GET = ownerApi<Ctx>(async (_req, { params }) => ({ rewatches: listRewatches((await idParams(params)).id) }));

/** Log a rewatch. The title stays one entry; this adds a dated watch to it. */
export const POST = ownerApi<Ctx>(async (req, { params }) => {
  const { id } = await idParams(params);
  addRewatch(id, await readJson(req, rewatchSchema));
  return { rewatches: listRewatches(id) };
});
