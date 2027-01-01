import { ownerApi } from "@/lib/guard";
import { listSubscriptions, pushStatus } from "@/lib/s4/device/push";

export const GET = ownerApi(async () => ({ ...pushStatus(), subscriptions: listSubscriptions() }));
