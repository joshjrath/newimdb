import { getDb, type DB } from "../../db";
import { audit } from "../../repo/audit";
import { authenticate, BridgeError, requireScope, verifySignature } from "./auth";
import { disconnect } from "./connections";
import { readFeed } from "./feeds";
import { receiveEvent, recordPull } from "./inbound";
import { APP_ID, EXPORT_RESOURCES, IMPORT_RESOURCES, negotiate, PROTOCOL_STATUS, PROTOCOL_VERSION, SUPPORTED_VERSIONS, type ExportResource } from "./protocol";

/**
 * HTTP handlers for /api/bridge/v1/*. These are server-to-server endpoints: authenticated by a
 * per-connection bearer token (never the owner's session cookie), signed for writes, rate limited,
 * HTTPS-only in production, never cached. Only fixed resources exist — no query language, no actions.
 */
const MAX_BODY = 256 * 1024;

function json(body: unknown, status = 200, extra: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", "cache-control": "no-store", "x-bridge-protocol": PROTOCOL_VERSION, ...extra } });
}
function fail(e: unknown) {
  if (e instanceof BridgeError) return json({ error: e.message, code: e.code }, e.status, e.status === 429 ? { "retry-after": "30" } : {});
  const s = (e as { status?: number }).status;
  if (s && s >= 400 && s < 500) return json({ error: (e as Error).message, code: "invalid" }, s);
  console.error("[bridge] unexpected error", e);
  return json({ error: "Server error; nothing was applied.", code: "server" }, 500);
}
function requireHttps(req: Request) {
  if (process.env.NODE_ENV !== "production") return;
  const proto = req.headers.get("x-forwarded-proto") ?? new URL(req.url).protocol.replace(":", "");
  if (proto !== "https") throw new BridgeError(400, "HTTPS required.", "https");
}

/** Unauthenticated version negotiation. Reveals no data and no connection details. */
export function handleHello(req: Request): Response {
  const offered = new URL(req.url).searchParams.get("versions") ?? req.headers.get("x-bridge-protocol");
  const chosen = offered ? negotiate(offered) : PROTOCOL_VERSION;
  return json({
    app: APP_ID,
    protocol: { supported: SUPPORTED_VERSIONS, chosen, status: PROTOCOL_STATUS },
    resources: { export: Object.keys(EXPORT_RESOURCES), import: Object.keys(IMPORT_RESOURCES) },
    auth: "bearer token per connection; writes signed with HMAC-SHA256",
  }, chosen ? 200 : 406);
}

export function handleFeed(req: Request, resource: string, db: DB = getDb()): Response {
  try {
    requireHttps(req);
    const c = authenticate(req.headers, db);
    if (!(resource in EXPORT_RESOURCES)) throw new BridgeError(404, "Unknown resource.", "resource");
    const r = resource as ExportResource;
    if (!(EXPORT_RESOURCES[r].apps as readonly string[]).includes(c.app) && c.app !== "mock") throw new BridgeError(403, "Not available to this app.", "scope");
    requireScope(db, c, EXPORT_RESOURCES[r].scope);
    const u = new URL(req.url);
    const page = readFeed(r, { app: c.app, connectionId: c.id, cursor: u.searchParams.get("cursor"), limit: Number(u.searchParams.get("limit")) || undefined }, db);
    recordPull(db, c, r, u.searchParams.get("cursor"), page.next_cursor, page.items.length);
    return json(page);
  } catch (e) {
    return fail(e);
  }
}

export async function handleEvents(req: Request, db: DB = getDb()): Promise<Response> {
  try {
    requireHttps(req);
    const c = authenticate(req.headers, db);
    if (!(req.headers.get("content-type") ?? "").includes("application/json")) throw new BridgeError(415, "Expected application/json.", "invalid");
    const body = await req.text();
    if (body.length > MAX_BODY) throw new BridgeError(413, "Body too large.", "invalid");
    verifySignature(db, c, req.headers, body);
    let parsed: unknown;
    try {
      parsed = JSON.parse(body);
    } catch {
      throw new BridgeError(400, "Body isn't valid JSON.", "invalid");
    }
    const list = Array.isArray((parsed as { events?: unknown[] })?.events) ? (parsed as { events: unknown[] }).events : [parsed];
    if (list.length > 100) throw new BridgeError(413, "At most 100 events per request.", "invalid");
    const results = list.map((ev) => {
      try {
        return receiveEvent(c, ev, db);
      } catch (e) {
        if (e instanceof BridgeError) return { event_id: String((ev as { event_id?: unknown })?.event_id ?? "").slice(0, 100), status: "rejected" as const, code: e.code, message: e.message };
        throw e;
      }
    });
    return json({ results });
  } catch (e) {
    return fail(e);
  }
}

/** The other app can end the connection from its side (revokes access; imported copies are kept). */
export async function handleDisconnect(req: Request, db: DB = getDb()): Promise<Response> {
  try {
    requireHttps(req);
    const c = authenticate(req.headers, db);
    const body = await req.text();
    verifySignature(db, c, req.headers, body);
    const r = disconnect(c.id, true, db);
    audit(db, "bridge_remote_disconnect", "bridge_connection", c.id, { app: c.app });
    return json({ disconnected: true, ...r });
  } catch (e) {
    return fail(e);
  }
}
