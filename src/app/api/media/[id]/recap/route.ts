import { idParams, ownerApi } from "@/lib/guard";
import { getRecap } from "@/lib/repo/recap";

type Ctx = { params: Promise<{ id: string }> };

/** A spoiler-safe recap up to where you stopped (see lib/repo/recap). */
export const GET = ownerApi<Ctx>(async (_req, { params }) => ({ recap: await getRecap((await idParams(params)).id) }));
