import { getDb, nowIso, type DB } from "../../db";
import { audit } from "../../repo/audit";
import { APP_ID, EXPORT_RESOURCES, IMPORT_RESOURCES, type CounterpartApp } from "../../s4/bridge/protocol";
import type { DataProvenance } from "../contracts";

/**
 * Sprint 05 permission enforcement for the Ecosystem Bridge (owner audit §1.2).
 *
 * The rule: what another app may receive or what this app may use is decided by the permissions
 * as they are NOW, not as they were when something was queued or received.
 *  - Outgoing events are re-checked immediately before delivery (outbox.ts, same transaction that
 *    claims the event). Here, revoking a scope cancels its queued events at once, pausing suspends
 *    them, resuming releases them (or cancels them if the scope has gone in the meantime).
 *  - Imported copies (bridge_record) are used for recommendations, search and planning only while
 *    they are ACTIVELY AUTHORISED: connection active, record authorised, its scope granted right now
 *    (checked live in SQL, so even a missed flag update can't leak). Revoking a scope withdraws
 *    them immediately; what happens to the stored copy is the owner's retention choice
 *    (bridge_connection.retention): keep (a retained historical copy, visible as such), hide (kept
 *    but not shown), delete (removed).
 */
export type Retention = "keep" | "hide" | "delete";
export const RETENTIONS: readonly Retention[] = ["keep", "hide", "delete"];

/** The scope an imported copy of this kind was received under. */
export const importScopeOf = (kind: string): string | null => (IMPORT_RESOURCES as Record<string, { scope: string }>)[kind]?.scope ?? null;
/** The scope an outgoing event for this resource needs. */
export const exportScopeOf = (resource: string): string | null => (EXPORT_RESOURCES as Record<string, { scope: string }>)[resource]?.scope ?? null;
const importKindsFor = (scope: string) => Object.entries(IMPORT_RESOURCES).filter(([, r]) => r.scope === scope).map(([k]) => k);
const exportResourcesFor = (scope: string) => Object.entries(EXPORT_RESOURCES).filter(([, r]) => r.scope === scope).map(([k]) => k);
const inList = (xs: string[]) => (xs.length ? xs.map(() => "?").join(",") : "NULL");

/** Live check: is this scope granted on this connection, and is the connection active? */
export function scopeActive(db: DB, connectionId: number, scope: string): boolean {
  return !!db.prepare(`SELECT 1 FROM bridge_connection c JOIN bridge_scope s ON s.connection_id = c.id AND s.scope = ? AND s.revoked_at IS NULL WHERE c.id = ? AND c.status = 'active'`).get(scope, connectionId);
}

/** Queued outgoing events that are still waiting to go out (never sent, or to be retried). */
const WAITING = `('pending','failed','suspended')`;

/** A scope was granted or revoked. Runs inside setScope's transaction. */
export function onScopeChanged(db: DB, connectionId: number, scope: string, direction: "export" | "import", granted: boolean) {
  if (granted) return { cancelled: 0, withdrawn: 0, deleted: 0 };
  const now = nowIso();
  let cancelled = 0, withdrawn = 0, deleted = 0;
  if (direction === "export") {
    const res = exportResourcesFor(scope);
    cancelled = db
      .prepare(`UPDATE bridge_event SET status = 'cancelled', error = ?, next_attempt_at = NULL, processed_at = ? WHERE connection_id = ? AND direction = 'out' AND status IN ${WAITING} AND (scope = ? OR (scope IS NULL AND resource IN (${inList(res)})))`)
      .run(`Cancelled: permission "${scope}" was revoked before delivery.`, now, connectionId, scope, ...res).changes;
  } else {
    const kinds = importKindsFor(scope);
    withdrawn = db.prepare(`UPDATE bridge_record SET authorized = 0 WHERE connection_id = ? AND authorized = 1 AND (scope = ? OR (scope IS NULL AND kind IN (${inList(kinds)})))`).run(connectionId, scope, ...kinds).changes;
    if (retentionOf(db, connectionId) === "delete") deleted = db.prepare(`DELETE FROM bridge_record WHERE connection_id = ? AND authorized = 0 AND (scope = ? OR (scope IS NULL AND kind IN (${inList(kinds)})))`).run(connectionId, scope, ...kinds).changes;
  }
  if (cancelled || withdrawn || deleted) audit(db, "bridge_scope_revoke_effects", "bridge_connection", connectionId, { scope, cancelled, withdrawn, deleted });
  return { cancelled, withdrawn, deleted };
}

/** Pausing suspends queued events (they are never sent while paused); resuming releases them after a fresh scope check. */
export function onPauseChanged(db: DB, connectionId: number, paused: boolean) {
  const now = nowIso();
  if (paused) {
    const n = db.prepare(`UPDATE bridge_event SET status = 'suspended', error = 'Suspended: the connection is paused.', next_attempt_at = NULL WHERE connection_id = ? AND direction = 'out' AND status IN ('pending','failed')`).run(connectionId).changes;
    return { suspended: n, released: 0, cancelled: 0 };
  }
  const rows = db.prepare(`SELECT id, resource, scope FROM bridge_event WHERE connection_id = ? AND direction = 'out' AND status = 'suspended'`).all(connectionId) as { id: number; resource: string; scope: string | null }[];
  let released = 0, cancelled = 0;
  for (const r of rows) {
    const scope = r.scope ?? exportScopeOf(r.resource);
    const ok = scope != null && !!db.prepare(`SELECT 1 FROM bridge_scope WHERE connection_id = ? AND scope = ? AND revoked_at IS NULL`).get(connectionId, scope);
    if (ok) db.prepare(`UPDATE bridge_event SET status = 'pending', error = NULL, next_attempt_at = NULL WHERE id = ?`).run(r.id), released++;
    else db.prepare(`UPDATE bridge_event SET status = 'cancelled', error = ?, processed_at = ? WHERE id = ?`).run(`Cancelled: permission "${scope ?? r.resource}" was revoked while paused.`, now, r.id), cancelled++;
  }
  return { suspended: 0, released, cancelled };
}

/** Full disconnect: every queued event is cancelled, every copy stops being authorised; retention decides what stays. */
export function onDisconnect(db: DB, connectionId: number, retention: Retention) {
  const now = nowIso();
  const cancelled = db.prepare(`UPDATE bridge_event SET status = 'cancelled', error = 'Cancelled: the connection was revoked.', next_attempt_at = NULL, processed_at = ? WHERE connection_id = ? AND direction = 'out' AND status IN ${WAITING}`).run(now, connectionId).changes;
  db.prepare(`UPDATE bridge_record SET authorized = 0 WHERE connection_id = ?`).run(connectionId);
  const removed = retention === "delete" ? db.prepare(`DELETE FROM bridge_record WHERE connection_id = ?`).run(connectionId).changes : 0;
  const kept = retention === "delete" ? 0 : (db.prepare(`SELECT COUNT(*) n FROM bridge_record WHERE connection_id = ?`).get(connectionId) as { n: number }).n;
  return { cancelled, removed, kept };
}

export function retentionOf(db: DB, connectionId: number): Retention {
  const r = (db.prepare(`SELECT retention FROM bridge_connection WHERE id = ?`).get(connectionId) as { retention?: Retention } | undefined)?.retention;
  return r === "hide" || r === "delete" ? r : "keep";
}

/**
 * The owner's retention choice for copies from this connection once a permission is withdrawn.
 * Changing it to 'delete' removes copies that are already withdrawn (never active ones).
 */
export function setRetention(connectionId: number, retention: Retention, db: DB = getDb()) {
  return db.transaction(() => {
    db.prepare(`UPDATE bridge_connection SET retention = ?, updated_at = ? WHERE id = ?`).run(retention, nowIso(), connectionId);
    const removed = retention === "delete" ? db.prepare(`DELETE FROM bridge_record WHERE connection_id = ? AND authorized = 0`).run(connectionId).changes : 0;
    audit(db, "bridge_retention", "bridge_connection", connectionId, { retention, removed });
    return { retention, removed };
  })();
}

export interface AuthorizedRecord<T = Record<string, unknown>> {
  id: number;
  originApp: CounterpartApp;
  originId: string;
  kind: string;
  data: T;
  version: string;
  receivedAt: string;
  updatedAt: string;
  connectionId: number;
  scope: string;
  /** mock = synthetic counterpart; live = a real connected app. */
  provenance: Extract<DataProvenance, "live" | "mock">;
  state: "active";
}

/** The SQL condition for "actively authorised right now" (alias r = bridge_record, c = bridge_connection). */
export const AUTHORIZED_SQL = `r.deleted_at IS NULL AND r.authorized = 1 AND c.status = 'active'
  AND EXISTS (SELECT 1 FROM bridge_scope s WHERE s.connection_id = c.id AND s.direction = 'import' AND s.revoked_at IS NULL AND s.scope = COALESCE(r.scope, ?))`;

/**
 * Imported copies of one kind that may be used right now (recommendations, search, planning,
 * assistant). Anything withdrawn, from a paused or revoked connection, or whose scope is not
 * granted at this moment is left out. Search and assistant callers: use only this.
 */
export function authorizedBridgeRecords<T = Record<string, unknown>>(kind: string, db: DB = getDb(), limit = 500): AuthorizedRecord<T>[] {
  const scope = importScopeOf(kind);
  if (!scope) return [];
  const rows = db
    .prepare(`SELECT r.id, r.origin_app, r.origin_id, r.kind, r.data, r.version, r.received_at, r.updated_at, r.connection_id, c.app FROM bridge_record r JOIN bridge_connection c ON c.id = r.connection_id WHERE r.kind = ? AND ${AUTHORIZED_SQL} ORDER BY r.updated_at DESC LIMIT ?`)
    .all(kind, scope, limit) as { id: number; origin_app: CounterpartApp; origin_id: string; kind: string; data: string; version: string; received_at: string; updated_at: string; connection_id: number; app: CounterpartApp }[];
  return rows.flatMap((r) => {
    try {
      return [{ id: r.id, originApp: r.origin_app, originId: r.origin_id, kind: r.kind, data: JSON.parse(r.data) as T, version: r.version, receivedAt: r.received_at, updatedAt: r.updated_at, connectionId: r.connection_id, scope, provenance: r.app === "mock" ? ("mock" as const) : ("live" as const), state: "active" as const }];
    } catch {
      return [];
    }
  });
}

export type RecordState = "active" | "retained" | "hidden" | "deleted";
/**
 * Every copy received from one connection, each labelled: actively authorised, a retained
 * historical copy (permission withdrawn, kept by your choice), hidden (kept, not shown), or
 * deleted by the other app (tombstone). Hidden copies are counted but their contents aren't returned.
 */
export function copiesWithState(connectionId: number, db: DB = getDb()) {
  const c = db.prepare(`SELECT id, app, status, retention FROM bridge_connection WHERE id = ?`).get(connectionId) as { id: number; app: CounterpartApp; status: string; retention: Retention } | undefined;
  if (!c) return { items: [], hidden: 0, counts: { active: 0, retained: 0, hidden: 0, deleted: 0 } };
  const rows = db.prepare(`SELECT id, origin_app, origin_id, kind, data, version, scope, authorized, received_at, updated_at, deleted_at FROM bridge_record WHERE connection_id = ? ORDER BY updated_at DESC LIMIT 500`).all(connectionId) as { id: number; origin_app: string; origin_id: string; kind: string; data: string; version: string; scope: string | null; authorized: number; received_at: string; updated_at: string; deleted_at: string | null }[];
  const counts = { active: 0, retained: 0, hidden: 0, deleted: 0 };
  const items: { id: number; originId: string; kind: string; data: unknown; version: string; receivedAt: string; updatedAt: string; state: RecordState; provenance: "live" | "mock" }[] = [];
  for (const r of rows) {
    const scope = r.scope ?? importScopeOf(r.kind);
    const live = r.authorized === 1 && c.status === "active" && scope != null && !!db.prepare(`SELECT 1 FROM bridge_scope WHERE connection_id = ? AND scope = ? AND revoked_at IS NULL`).get(c.id, scope);
    const state: RecordState = r.deleted_at ? "deleted" : live ? "active" : c.retention === "hide" ? "hidden" : "retained";
    counts[state]++;
    if (state === "hidden") continue;
    let data: unknown = null;
    try {
      data = JSON.parse(r.data);
    } catch {}
    items.push({ id: r.id, originId: r.origin_id, kind: r.kind, data, version: r.version, receivedAt: r.received_at, updatedAt: r.updated_at, state, provenance: c.app === "mock" ? "mock" : "live" });
  }
  return { items, hidden: counts.hidden, counts };
}

/**
 * No implicit relay: something that came from (or was derived from) Ash HQ never goes to
 * Specular HQ and vice versa. An outgoing item may carry only its own origin (this app) and,
 * at most, data from the very app it is going to.
 */
export function relayAllowed(target: CounterpartApp, lineage: readonly string[], derivedFrom: readonly string[] = []): boolean {
  if (lineage.length !== 1 || lineage[0] !== APP_ID) return false;
  return derivedFrom.every((a) => a === APP_ID || a === target);
}
