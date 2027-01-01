import { getDb, type DB } from "../../db";
import { listConnections } from "./connections";
import { outboundConfigured } from "./tokens";
import { PROTOCOL_FEATURES, PROTOCOL_STATUS, PROTOCOL_VERSION } from "./protocol";
import { copiesWithState } from "../../s5/bridge/permissions";

type Env = Record<string, string | undefined>;

/** Plain-language explanation for each event status (shown next to sync history rows). */
export const STATUS_EXPLAINED: Record<string, string> = {
  pending: "Waiting to be sent (press Send pending notices now).",
  failed: "Not acknowledged yet; will be retried with backoff.",
  delivered: "Sent (before Sprint 05 this meant an HTTP 2xx; not proof of processing).",
  acknowledged: "The other app confirmed it received exactly this event.",
  already_applied: "The other app already had this event (safe duplicate).",
  rejected: "The other app refused this event; it won't be retried.",
  conflict: "The other app reported a conflict; nothing was overwritten.",
  cancelled: "Never sent: the permission or connection was withdrawn first.",
  suspended: "Held while the connection is paused; resuming releases it if still permitted.",
  applied: "Received from the other app and stored as a separate copy.",
  skipped: "Not applied (e.g. a loop: the change started here).",
};

/** Honest status per connection: what has actually happened, not what might. */
export function bridgeStatus(db: DB = getDb(), env: Env = process.env) {
  const conns = listConnections(db);
  const q = db.prepare(`SELECT direction, status, COUNT(*) n, MAX(created_at) last FROM bridge_event WHERE connection_id = ? GROUP BY direction, status`);
  return {
    protocol: { version: PROTOCOL_VERSION, status: PROTOCOL_STATUS, features: PROTOCOL_FEATURES },
    outboundKey: outboundConfigured(env) ? "configured" : "unconfigured",
    connections: conns.map((c) => {
      const ev = q.all(c.id) as { direction: string; status: string; n: number; last: string }[];
      const last = ev.reduce<string | null>((a, e) => (!a || e.last > a ? e.last : a), null);
      const out = (s: string) => ev.filter((e) => e.direction === "out" && e.status === s).reduce((n, e) => n + e.n, 0);
      const copies = copiesWithState(c.id, db).counts;
      const lastOk = (db.prepare(`SELECT MAX(processed_at) t FROM bridge_event WHERE connection_id = ? AND (status IN ('acknowledged','already_applied','applied') OR type = 'feed.pull')`).get(c.id) as { t: string | null }).t;
      const checkpoints = (db.prepare(`SELECT stream, updated_at, snapshot_complete FROM bridge_cursor WHERE connection_id = ? AND stream LIKE 'feed:%' ORDER BY stream`).all(c.id) as { stream: string; updated_at: string; snapshot_complete: number }[]).map((r) => ({ resource: r.stream.slice(5), acknowledgedAt: r.updated_at, snapshotComplete: !!r.snapshot_complete }));
      const expired = c.tokenExpiresAt ? Date.parse(c.tokenExpiresAt) < Date.now() : false;
      const state = c.status === "revoked" ? "revoked" : c.status === "paused" ? "paused" : expired ? "token expired" : last ? "connected" : "waiting for first contact";
      const outbound = c.status !== "active" ? "off" : !c.baseUrl ? "pull only" : !c.allowedHost ? "host not approved" : !c.hasOutboundToken || !outboundConfigured(env) ? "unconfigured" : "ready";
      return {
        ...c,
        state,
        lastActivity: last,
        lastSuccessfulSync: [c.lastSyncAt, lastOk].filter(Boolean).sort().at(-1) ?? null,
        events: ev,
        queue: { pending: out("pending"), failed: out("failed"), suspended: out("suspended"), cancelled: out("cancelled"), rejected: out("rejected"), conflicts: out("conflict") },
        importedCopies: copies.active + copies.retained + copies.hidden,
        copies,
        checkpoints,
        outbound,
        mock: c.app === "mock",
        /** What this connection is: synthetic (mock), revoked (disconnected), or a real app (live, when configured). */
        provenance: (c.app === "mock" ? "mock" : c.status === "revoked" ? "disconnected" : "live") as "mock" | "disconnected" | "live",
        errorExplained: explainError(c.lastError, outbound),
      };
    }),
  };
}

function explainError(err: string | null, outbound: string): string | null {
  if (outbound === "host not approved") return "This connection was made before hosts needed approval. Press Re-authorise to approve its address; outbound stays blocked until then.";
  if (!err) return null;
  if (/private|local|metadata/i.test(err)) return `${err} Outbound requests only go to public addresses.`;
  if (/approved/i.test(err)) return `${err} Change the address or press Re-authorise.`;
  if (/acknowledg/i.test(err)) return `${err} The other app must confirm each event; unconfirmed ones are retried automatically when you sync.`;
  return err;
}

export interface HistoryRow { id: number; event_id: string; connection_id: number | null; direction: "in" | "out"; type: string; resource: string; resource_id: string; origin_app: string; status: string; error: string | null; attempts: number; created_at: string; processed_at: string | null; scope: string | null; next_attempt_at: string | null; ack: string | null }
export function history(connectionId: number | null, page = 1, db: DB = getDb(), filter: "all" | "waiting" | "problems" | "cancelled" = "all") {
  const size = 50;
  const conds: string[] = [];
  const args: unknown[] = [];
  if (connectionId) (conds.push(`connection_id = ?`), args.push(connectionId));
  if (filter === "waiting") conds.push(`status IN ('pending','failed','suspended')`);
  if (filter === "problems") conds.push(`status IN ('failed','rejected','conflict')`);
  if (filter === "cancelled") conds.push(`status IN ('cancelled','suspended')`);
  const where = conds.length ? `WHERE ${conds.join(" AND ")}` : "";
  const total = (db.prepare(`SELECT COUNT(*) n FROM bridge_event ${where}`).get(...args) as { n: number }).n;
  const items = (db.prepare(`SELECT id, event_id, connection_id, direction, type, resource, resource_id, origin_app, status, error, attempts, created_at, processed_at, scope, next_attempt_at, ack FROM bridge_event ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, size, (Math.max(1, page) - 1) * size) as HistoryRow[]).map((r) => ({ ...r, explained: STATUS_EXPLAINED[r.status] ?? null }));
  return { total, page, pageSize: size, items };
}

/** Copies received from one connection, each labelled active / retained historical / deleted (hidden ones counted only). */
export function importedCopies(connectionId: number, db: DB = getDb()) {
  return copiesWithState(connectionId, db);
}
