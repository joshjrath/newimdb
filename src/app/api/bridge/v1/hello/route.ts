import { handleHello } from "@/lib/s4/bridge/http";

export const dynamic = "force-dynamic";
/** Ecosystem Bridge (provisional v0.1): version negotiation. No data, no auth. */
export const GET = (req: Request) => handleHello(req);
