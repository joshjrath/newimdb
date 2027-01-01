import crypto from "node:crypto";
import { getDb, nowIso, type DB } from "../../db";
import { audit } from "../../repo/audit";
import { BridgeError, requireScope, type AuthedConnection } from "./auth";
import { APP_ID, envelopeSchema, IMPORT_DATA, IMPORT_RESOURCES, type Envelope, type ImportResource } from "./protocol";

import { eventHash, type Ack, type AckOutcome } from "../../s5/bridge/ack";

export type InboundOutcome = { event_id: string; status: "applied" | "duplicate" | "skipped" | "conflict"; message?: string; ack?: Ack };
const sha = (s: string) => crypto.createHash("sha256").update(s).digest("hex");
const OUTCOME: Record<InboundOutcome["status"], AckOutcome> = { applied: "accepted", duplicate: "already_applied", skipped: "rejected", conflict: "conflict" };
/** Attach the Sprint 05 per-event acknowledgement: event id, hash of exactly what was received, outcome. */
const withAck = (o: InboundOutcome, raw: unknown): InboundOutcome => ({ ...o, ack: { eventId: o.event_id, payloadHash: eventHash(raw), outcome: OUTCOME[o.status], ...(o.message ? { reason: o.message.slice(0, 200) } : {}) } });

/**
 * Receive one event from a connected app. The caller has already authenticated the connection and
 * verified the signature. Data lands ONLY in bridge_record (imported copies with origin and
 * version); nothing authoritative in this app is written.
 *
 * - Idempotent: the same event_id returns its earlier outcome.
 * - Loop prevention: an event whose lineage already contains entertainment_os is skipped.
 * - Stale writes: an event older than the copy we hold is a conflict and is not applied.
 * - Origin must be the connection's own app (no relaying other apps' data).
 */
export function receiveEvent(c: AuthedConnection, raw: unknown, db: DB = getDb()): InboundOutcome {
  return withAck(receive(c, raw, db), raw);
}
function receive(c: AuthedConnection, raw: unknown, db: DB): InboundOutcome {
  const parsed = envelopeSchema.safeParse(raw);
  if (!parsed.success) throw new BridgeError(400, `Invalid event: ${parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".") || "event"}: ${i.message}`).join("; ")}`, "invalid");
  const e: Envelope = parsed.data;
  const prior = db.prepare(`SELECT status, connection_id, payload_hash FROM bridge_event WHERE event_id = ?`).get(e.event_id) as { status: string; connection_id: number | null; payload_hash: string } | undefined;
  if (prior) {
    if (prior.connection_id !== c.id) throw new BridgeError(409, "event_id already used.", "duplicate");
    // Same id, different content: refused, never applied (Sprint 05).
    if (prior.payload_hash !== sha(JSON.stringify(e))) throw new BridgeError(409, "event_id reused with different content; refused.", "event_id_reuse");
    return { event_id: e.event_id, status: "duplicate", message: `Already received (${prior.status}).` };
  }
  if (!(e.resource in IMPORT_RESOURCES)) throw new BridgeError(404, "Unknown resource.", "resource");
  const res = e.resource as ImportResource;
  requireScope(db, c, IMPORT_RESOURCES[res].scope);
  if (e.origin_app !== c.app) throw new BridgeError(403, "origin_app must be the connected app itself.", "origin");
  const body = JSON.stringify(e);
  const log = (status: string, error: string | null = null) =>
    db.prepare(`INSERT INTO bridge_event (event_id, connection_id, direction, type, resource, resource_id, origin_app, lineage, payload, payload_hash, status, error, attempts, created_at, processed_at) VALUES (?,?, 'in', ?,?,?,?,?,?,?,?,?, 1, ?, ?)`)
      .run(e.event_id, c.id, e.type, res, e.resource_id, e.origin_app, JSON.stringify(e.lineage), e.type === "delete" ? null : JSON.stringify(e.data ?? null).slice(0, 20000), sha(body), status, error, nowIso(), nowIso());
  return db.transaction((): InboundOutcome => {
    if (e.lineage.includes(APP_ID)) {
      log("skipped", "loop: lineage already contains entertainment_os");
      return { event_id: e.event_id, status: "skipped", message: "Loop prevented: this change originated here." };
    }
    const cur = db.prepare(`SELECT id, version, deleted_at FROM bridge_record WHERE origin_app = ? AND origin_id = ? AND kind = ?`).get(e.origin_app, e.resource_id, res) as { id: number; version: string; deleted_at: string | null } | undefined;
    if (cur && e.version < cur.version) {
      log("conflict", `stale: incoming version ${e.version} is older than ${cur.version}`);
      return { event_id: e.event_id, status: "conflict", message: "Older than the copy already held; not applied." };
    }
    const now = nowIso();
    if (e.type === "delete") {
      if (cur) db.prepare(`UPDATE bridge_record SET deleted_at = ?, version = ?, updated_at = ? WHERE id = ?`).run(now, e.version, now, cur.id);
      log("applied");
      return { event_id: e.event_id, status: "applied" };
    }
    const data = IMPORT_DATA[res].safeParse(e.data);
    if (!data.success) {
      log("failed", "invalid data");
      throw new BridgeError(400, `Invalid ${res} data: ${data.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`, "invalid");
    }
    // Received under a granted scope, so it is actively authorised (until that scope is revoked).
    db.prepare(
      `INSERT INTO bridge_record (connection_id, origin_app, origin_id, kind, data, version, received_at, updated_at, scope, authorized) VALUES (?,?,?,?,?,?,?,?,?,1)
       ON CONFLICT(origin_app, origin_id, kind) DO UPDATE SET connection_id = excluded.connection_id, data = excluded.data, version = excluded.version, updated_at = excluded.updated_at, deleted_at = NULL, scope = excluded.scope, authorized = 1`,
    ).run(c.id, e.origin_app, e.resource_id, res, JSON.stringify(data.data), e.version, now, now, IMPORT_RESOURCES[res].scope);
    log("applied");
    return { event_id: e.event_id, status: "applied" };
  })();
}

/** Record that a connected app pulled a feed (sync history + cursor), without storing the data. */
export function recordPull(db: DB, c: AuthedConnection, resource: string, cursor: string | null, next: string | null, items: number) {
  const now = nowIso();
  db.prepare(`INSERT INTO bridge_event (event_id, connection_id, direction, type, resource, resource_id, origin_app, lineage, payload, payload_hash, status, attempts, created_at, processed_at) VALUES (?,?, 'out', 'feed.pull', ?, ?, ?, ?, ?, ?, 'delivered', 1, ?, ?)`)
    .run(`pull:${crypto.randomUUID()}`, c.id, resource, sha(cursor ?? "start").slice(0, 16), APP_ID, JSON.stringify([APP_ID]), JSON.stringify({ items, more: !!next }), sha(`${resource}${cursor}${items}`), now, now);
  if (next) db.prepare(`INSERT INTO bridge_cursor (connection_id, stream, cursor, updated_at) VALUES (?,?,?,?) ON CONFLICT(connection_id, stream) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`).run(c.id, `pull:${resource}`, next, now);
  else db.prepare(`INSERT INTO bridge_cursor (connection_id, stream, cursor, updated_at) VALUES (?,?, 'caught-up', ?) ON CONFLICT(connection_id, stream) DO UPDATE SET cursor = excluded.cursor, updated_at = excluded.updated_at`).run(c.id, `pull:${resource}`, now);
  // Keep history bounded.
  db.prepare(`DELETE FROM bridge_event WHERE connection_id = ? AND type = 'feed.pull' AND id NOT IN (SELECT id FROM bridge_event WHERE connection_id = ? AND type = 'feed.pull' ORDER BY id DESC LIMIT 1000)`).run(c.id, c.id);
  audit(db, "bridge_pull", "bridge_connection", c.id, { resource, items });
}
