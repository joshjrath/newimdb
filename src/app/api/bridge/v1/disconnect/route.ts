import { handleDisconnect } from "@/lib/s4/bridge/http";

export const dynamic = "force-dynamic";
/** Ecosystem Bridge (provisional v0.1): the other app ends the connection (signed). */
export const POST = (req: Request) => handleDisconnect(req);
