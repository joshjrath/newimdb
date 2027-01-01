import { HttpError, ownerApi, readJson } from "@/lib/guard";
import { actionSchema, runAction } from "@/lib/eco/actions";

/** The ecosystem screens' writes (see src/lib/eco/actions.ts). Owner only, same-origin only. */
export const POST = ownerApi(async (req) => {
  const { action, args } = await readJson(req, actionSchema);
  try {
    return { result: runAction(action, args) ?? null };
  } catch (e) {
    if ((e as { status?: number }).status === 400) throw new HttpError(400, (e as Error).message);
    throw e;
  }
});
