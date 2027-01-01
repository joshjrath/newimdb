import { ownerApi } from "@/lib/guard";
import { listMergeLog } from "@/lib/repo/safeMerge";

/** Every merge and fold, with the values that couldn't be combined. */
export const GET = ownerApi(async (req) => ({ merges: listMergeLog(undefined, { unresolvedOnly: new URL(req.url).searchParams.get("open") === "1" }) }));
