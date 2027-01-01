import { ownerApi } from "@/lib/guard";
import { appVersion } from "@/lib/s4/device/version";

/** Session check for devices (401 when signed out) plus the running app version. */
export const GET = ownerApi(async () => ({ ok: true, version: appVersion() }));
