import { getDb, type DB } from "../../db";
import { audit } from "../../repo/audit";
import { authenticate, BridgeError, requireScope, verifySignature } from "./auth";
import { disconnect } from "./connections";
import { readFeed } from "./feeds";
import { receiveEvent, recordPull } from "./inbound";
import { APP_ID, EXPORT_RESOURCES, IMPORT_RESOURCES, negotiate, PROTOCOL_FEATURES, PROTOCOL_STATUS, PROTOCOL_VERSION, SUPPORTED_VERSIONS, type ExportResource } from "./protocol";
import { acknowledgeCheckpoint, readFeedV2 } from "../../s5/bridge/feeds";
import { eventHash } from "../../s5/bridge/ack";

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
  if (s && s >= 400 && s < 500) return json({ error: (e as Error).message, code: s === 410 ? "cursor_expired" : s === 409 ? "no_checkpoint" : s === 404 ? "resource" : "invalid" }, s);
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
    protocol: { supported: SUPPORTED_VERSIONS, chosen, status: PROTOCOL_STATUS, features: PROTOCOL_FEATURES },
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
    const mode = u.searchParams.get("mode");
    const limit = Number(u.searchParams.get("limit")) || undefined;
    // Sprint 05: change-log feeds (mode=snapshot|changes) and the new resources; plain v0.1 paging otherwise.
    if (mode === "snapshot" || mode === "changes" || r === "goals" || r === "journal_excerpt") {
      const page = readFeedV2(r, { app: c.app, connectionId: c.id, mode: mode === "changes" ? "changes" : "snapshot", cursor: u.searchParams.get("cursor"), since: u.searchParams.get("since"), limit }, db);
      recordPull(db, c, r, u.searchParams.get("cursor"), page.next_cursor, page.items.length + page.tombstones.length);
      return json(page);
    }
    if (mode) throw new BridgeError(400, "mode must be snapshot or changes.", "invalid");
    const page = readFeed(r, { app: c.app, connectionId: c.id, cursor: u.searchParams.get("cursor"), limit }, db);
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
        if (e instanceof BridgeError) {
          const id = String((ev as { event_id?: unknown })?.event_id ?? "").slice(0, 100);
          return { event_id: id, status: "rejected" as const, code: e.code, message: e.message, ack: { eventId: id, payloadHash: eventHash(ev), outcome: "rejected" as const, reason: e.message.slice(0, 200) } };
        }
        throw e;
      }
    });
    // A single-event POST is answered with its acknowledgement at the top level too (Sprint 05).
    const single = !Array.isArray((parsed as { events?: unknown[] })?.events) && results.length === 1 ? results[0].ack : undefined;
    return json({ results, ...(single ?? {}) });
  } catch (e) {
    return fail(e);
  }
}

/**
 * POST /feeds/<resource>/ack { checkpoint } (signed): the counterpart confirms it has processed
 * everything up to this durable checkpoint. It is stored and shown as "last acknowledged".
 */
export async function handleFeedAck(req: Request, resource: string, db: DB = getDb()): Promise<Response> {
  try {
    requireHttps(req);
    const c = authenticate(req.headers, db);
    if (!(resource in EXPORT_RESOURCES)) throw new BridgeError(404, "Unknown resource.", "resource");
    requireScope(db, c, EXPORT_RESOURCES[resource as ExportResource].scope);
    const body = await req.text();
    if (body.length > 4096) throw new BridgeError(413, "Body too large.", "invalid");
    verifySignature(db, c, req.headers, body);
    let cp: unknown;
    try {
      cp = (JSON.parse(body) as { checkpoint?: unknown }).checkpoint;
    } catch {
      throw new BridgeError(400, "Body isn't valid JSON.", "invalid");
    }
    if (typeof cp !== "string" || cp.length > 200) throw new BridgeError(400, "checkpoint required.", "invalid");
    const r = acknowledgeCheckpoint(db, c.id, resource, cp);
    audit(db, "bridge_checkpoint_ack", "bridge_connection", c.id, { resource, acknowledged: r.acknowledged });
    return json(r, r.acknowledged ? 200 : 409);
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
