import { handleEvents } from "@/lib/s4/bridge/http";

export const dynamic = "force-dynamic";
/** Ecosystem Bridge (provisional v0.1): signed events from a connected app, stored as separate imported copies. */
export const POST = (req: Request) => handleEvents(req);
