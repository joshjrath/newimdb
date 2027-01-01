import { getDb, type DB } from "../../db";
import { listConnections } from "./connections";
import { outboundConfigured } from "./tokens";
import { PROTOCOL_STATUS, PROTOCOL_VERSION } from "./protocol";

type Env = Record<string, string | undefined>;

/** Honest status per connection: what has actually happened, not what might. */
export function bridgeStatus(db: DB = getDb(), env: Env = process.env) {
  const conns = listConnections(db);
  const q = db.prepare(`SELECT direction, status, COUNT(*) n, MAX(created_at) last FROM bridge_event WHERE connection_id = ? GROUP BY direction, status`);
  return {
    protocol: { version: PROTOCOL_VERSION, status: PROTOCOL_STATUS },
    outboundKey: outboundConfigured(env) ? "configured" : "unconfigured",
    connections: conns.map((c) => {
      const ev = q.all(c.id) as { direction: string; status: string; n: number; last: string }[];
      const last = ev.reduce<string | null>((a, e) => (!a || e.last > a ? e.last : a), null);
      const copies = (db.prepare(`SELECT COUNT(*) n FROM bridge_record WHERE connection_id = ? AND deleted_at IS NULL`).get(c.id) as { n: number }).n;
      const expired = c.tokenExpiresAt ? Date.parse(c.tokenExpiresAt) < Date.now() : false;
      const state = c.status === "revoked" ? "revoked" : c.status === "paused" ? "paused" : expired ? "token expired" : last ? "connected" : "waiting for first contact";
      return {
        ...c,
        state,
        lastActivity: last,
        events: ev,
        importedCopies: copies,
        outbound: c.status !== "active" ? "off" : !c.baseUrl ? "pull only" : !c.hasOutboundToken || !outboundConfigured(env) ? "unconfigured" : "ready",
        mock: c.app === "mock",
      };
    }),
  };
}

export function history(connectionId: number | null, page = 1, db: DB = getDb()) {
  const size = 50;
  const where = connectionId ? `WHERE connection_id = ?` : ``;
  const args = connectionId ? [connectionId] : [];
  const total = (db.prepare(`SELECT COUNT(*) n FROM bridge_event ${where}`).get(...args) as { n: number }).n;
  const items = db.prepare(`SELECT id, event_id, connection_id, direction, type, resource, resource_id, origin_app, status, error, attempts, created_at, processed_at FROM bridge_event ${where} ORDER BY id DESC LIMIT ? OFFSET ?`).all(...args, size, (Math.max(1, page) - 1) * size);
  return { total, page, pageSize: size, items };
}

export function importedCopies(connectionId: number, db: DB = getDb()) {
  return db.prepare(`SELECT id, origin_app, origin_id, kind, data, version, received_at, updated_at, deleted_at FROM bridge_record WHERE connection_id = ? ORDER BY updated_at DESC LIMIT 200`).all(connectionId);
}
