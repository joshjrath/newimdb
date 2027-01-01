import { ownerApi } from "@/lib/guard";
import { listPasskeys } from "@/lib/s4/device/passkeys";

export const GET = ownerApi(async () => ({ passkeys: listPasskeys() }));
