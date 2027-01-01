import { cookies } from "next/headers";
import { ownerApi } from "@/lib/guard";
import { destroyOtherSessions, listSessions } from "@/lib/auth";
import { SESSION_COOKIE } from "@/lib/session-cookie";

/** Devices signed in to your library. */
export const GET = ownerApi(async () => ({ sessions: listSessions((await cookies()).get(SESSION_COOKIE)?.value) }));

/** Sign out everywhere else. */
export const DELETE = ownerApi(async () => ({ ended: destroyOtherSessions((await cookies()).get(SESSION_COOKIE)?.value) }));
